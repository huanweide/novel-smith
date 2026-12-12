/**
 * 悬浮 3D 的几何回归门（2026-12-12）。
 *
 * 为什么需要它：jsdom 没有布局与绘制，断言 style.transform 会在
 * 「<a> 是 display:inline、transform 被浏览器忽略」时依然全绿——
 * 这正是用户连续几轮"没有悬浮态"而测试全通的原因。
 *
 * 这个脚本用真实 Chrome + 真实鼠标，断言悬停后卡片的
 * getBoundingClientRect 真的变窄（3D 透视的必然结果）。
 * 用法：node tools/hover-geometry-check.mjs [url]
 * 失败时退出码 1，可直接进 CI。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.argv[2] || "http://localhost:3001/";
const port = 9800 + Math.floor(Math.random() * 150);
const profile = mkdtempSync(join(tmpdir(), "hover-geo-"));

const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--window-size=1440,900",
  "about:blank",
], { stdio: "ignore" });

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  throw new Error("chrome 没起来");
}

const url = await wsUrl();
const ws = new WebSocket(url);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const myId = ++id;
  pending.set(myId, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)));
  ws.send(JSON.stringify({ id: myId, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const s = (m, p) => send(m, p, sessionId);

await s("Page.enable");
await s("Runtime.enable");
await s("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s("Page.navigate", { url: URL });
await sleep(3500);

const evaluate = async (expression) => {
  const r = await s("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result.value;
};

const before = await evaluate(`(() => { const el = document.querySelector('.yb-term'); const r = el.getBoundingClientRect(); const k = document.querySelector('.yb-knob').getBoundingClientRect(); return JSON.stringify({ w: r.width, h: r.height, x: r.x, y: r.y, display: getComputedStyle(el).display, knobOff: Math.round((k.x + k.width / 2) - (r.x + r.width / 2)) }); })()`);
const b = JSON.parse(before);

// 真实鼠标：先回中心再走到右缘（避免"直接出现"不触发 pointermove）
await s("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2), buttons: 0 });
await sleep(120);
await s("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(b.x + b.w * 0.92), y: Math.round(b.y + b.h * 0.4), buttons: 0 });
await sleep(900);

const after = await evaluate(`(() => { const el = document.querySelector('.yb-term'); const r = el.getBoundingClientRect(); return JSON.stringify({ w: r.width, h: r.height, x: r.x, y: r.y, deg: el.style.getPropertyValue('--yb-deg'), lift: el.style.getPropertyValue('--yb-lift') }); })()`);
const a = JSON.parse(after);

// 透视下"变窄"不是可靠判据：靠近观察者的一侧会被放大，AABB 甚至可能变宽。
// 真正可靠的判据是"渲染几何真的变了"——布局没动过，几何一变只能是 transform 生效。
const delta = Math.abs(a.w - b.w) + Math.abs(a.h - b.h) + Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const checks = [
  ["卡片不是行内盒（transform 才有可能生效）", b.display !== "inline"],
  ["悬停后渲染几何真的变了（3D 生效）", delta > 3],
  ["姿态变量已写入", parseFloat(a.deg) > 8],
  ["旋钮在卡片顶部居中（行内盒会让它贴左边）", Math.abs(b.knobOff) <= 4],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) failed++;
}
console.log(`几何变化 ${delta.toFixed(1)}px（宽 ${b.w.toFixed(1)}→${a.w.toFixed(1)}，高 ${b.h.toFixed(1)}→${a.h.toFixed(1)}），deg=${a.deg}，lift=${a.lift}，旋钮偏移 ${b.knobOff}px`);

ws.close();
chrome.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(failed === 0 ? 0 : 1);

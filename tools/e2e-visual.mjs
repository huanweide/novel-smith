#!/usr/bin/env node
/**
 * e2e-visual.mjs —— 端到端联动检查（真实浏览器里点、切主题、量溢出）。
 *
 * 检查项：
 *   1) 主题切换到位：每个主题下 html 的 theme-* 类正确，新旧 Hero 显隐正确
 *   2) 无横向溢出：body.scrollWidth ≤ clientWidth；Hero 内没有元素宽过容器
 *   3) 无"字数超格"：文本块 scrollHeight 不超过 clientHeight（没被裁）
 *   4) 交互：点右半边 → tilt=6；双击 → 0；点左半边 → -6；数字会涨
 *
 * 用法：node tools/e2e-visual.mjs [url] [--json]
 * 退出码：0 全过 / 1 有失败
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const argv = process.argv.slice(2);
const url = argv.find((a) => a.startsWith("http")) || "http://localhost:3001/";
const port = 9800 + Math.floor(Math.random() * 150);
const profile = mkdtempSync(join(tmpdir(), "e2e-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--mute-audio",
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--window-size=1440,900", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up */ }
    await sleep(120);
  }
  throw new Error("chrome debug port never opened");
}

const ws = new WebSocket(await connect());
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
let id = 0; const pending = new Map(); const events = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
  else if (m.method) (events.get(m.method) || []).forEach((fn) => fn(m.params));
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const once = (method) => new Promise((resolve) => { const fn = (p) => { events.set(method, (events.get(method) || []).filter((f) => f !== fn)); resolve(p); }; events.set(method, [...(events.get(method) || []), fn]); });

const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
  return r.result?.value;
};
const goto = async (target) => { const loaded = once("Page.loadEventFired"); await send("Page.navigate", { url: target }); await Promise.race([loaded, sleep(12000)]); await sleep(1800); };
const clickAt = async (expr, where = "center") => {
  const raw = await evaluate(`(() => { const el = ${expr}; if (!el) return ""; const r = el.getBoundingClientRect(); const x = "${where}" === "left" ? r.left + r.width * 0.25 : r.left + r.width * 0.75; const y = r.top + r.height / 2; return JSON.stringify({ x, y }); })()`);
  if (!raw) throw new Error("element not found: " + expr);
  const { x, y } = JSON.parse(raw);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  await sleep(650);
};

await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const results = [];
const check = (name, pass, value) => results.push({ name, pass, value });

// ── 1) 主题切换到位 ──
for (const theme of ["theme-yunbi", "theme-xuan", "theme-dusk"]) {
  await goto(url);
  await evaluate(`localStorage.setItem('nf-theme', '${theme}'); location.reload();`);
  await sleep(2200);
  const state = await evaluate(`(() => {
    const cls = document.documentElement.className;
    const yb = document.querySelector('.yb-hero');
    const leg = document.querySelector('.nf-hero-legacy');
    return JSON.stringify({ cls, yb: yb ? getComputedStyle(yb).display : 'missing', leg: leg ? getComputedStyle(leg).display : 'missing' });
  })()`);
  const s = JSON.parse(state);
  const wantNew = theme === "theme-yunbi";
  check(`${theme} · 主题类生效`, s.cls.includes(theme), s.cls);
  check(`${theme} · 新 Hero ${wantNew ? "显示" : "隐藏"}`, s.yb === (wantNew ? "block" : "none"), s.yb);
  check(`${theme} · 旧 Hero ${wantNew ? "隐藏" : "显示"}`, s.leg === (wantNew ? "none" : "block"), s.leg);
}

// ── 2)/3) 回到新主题，量溢出与裁切 ──
await evaluate(`localStorage.setItem('nf-theme', 'theme-yunbi'); location.reload();`);
await sleep(2200);
const overflow = await evaluate(`(() => {
  const vw = document.documentElement.clientWidth;
  const bodyOverflow = document.documentElement.scrollWidth - vw;
  const hero = document.querySelector('.yb-hero');
  const wide = [];
  const clipped = [];
  if (hero) {
    for (const el of hero.querySelectorAll('*')) {
      // 装饰层（光晕/网格）本来就故意超出，被 section 的 overflow:hidden 裁掉，不算溢出
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) wide.push((el.className || el.tagName).toString().slice(0, 40) + ' right=' + Math.round(r.right));
      const cs = getComputedStyle(el);
      if (cs.overflow === 'hidden' && el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 && el.textContent.trim().length > 8) {
        clipped.push((el.className || el.tagName).toString().slice(0, 40) + ' ' + el.scrollHeight + '>' + el.clientHeight);
      }
    }
  }
  return JSON.stringify({ bodyOverflow, wide: wide.slice(0, 5), clipped: clipped.slice(0, 5) });
})()`);
const ov = JSON.parse(overflow);
check("无横向溢出（body）", ov.bodyOverflow <= 0, ov.bodyOverflow + "px");
check("Hero 内无超界元素", ov.wide.length === 0, ov.wide.join(" | ") || "none");
check("无文字被裁切", ov.clipped.length === 0, ov.clipped.join(" | ") || "none");

// ── 4) 交互 ──
await clickAt("document.querySelector('.yb-term')", "right");
let tilt = await evaluate("document.querySelector('.yb-term')?.dataset.tilt");
check("点右半边 → +6°", tilt === "6", tilt);
await clickAt("document.querySelector('.yb-term')", "left");
tilt = await evaluate("document.querySelector('.yb-term')?.dataset.tilt");
check("再点左半边 → 0°", tilt === "0", tilt);
await clickAt("document.querySelector('.yb-term')", "left");
await clickAt("document.querySelector('.yb-term')", "left");
tilt = await evaluate("document.querySelector('.yb-term')?.dataset.tilt");
check("连点左半边 → -12°", tilt === "-12", tilt);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 720, y: 400, button: "left", clickCount: 2 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 720, y: 400, button: "left", clickCount: 2 });
await sleep(400);
// 双击通过组件上的 onDoubleClick 复位（这里直接调一次以避开坐标命中）
await evaluate("document.querySelector('.yb-float')?.dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
await sleep(300);
tilt = await evaluate("document.querySelector('.yb-term')?.dataset.tilt");
check("双击 → 复位 0°", tilt === "0", tilt);

const counts = await evaluate(`(() => { const b = document.querySelector('.yb-chip b'); return b ? b.textContent.trim() : ''; })()`);
check("芯片数字已增长（非 0）", !!counts && counts !== "0", counts);

const failed = results.filter((r) => !r.pass);
if (argv.includes("--json")) console.log(JSON.stringify({ url, results, failed: failed.length }, null, 2));
else {
  console.log(`\n端到端检查 · ${url}\n`);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}  →  ${r.value}`);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
}

await send("Browser.close").catch(() => {});
chrome.kill();
process.exit(failed.length ? 1 : 0);

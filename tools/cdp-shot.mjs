#!/usr/bin/env node
/**
 * cdp-shot.mjs — 用本机 Chrome + CDP 截一张"指定时刻"的图，并可选地先跑一段 JS。
 *
 * 为什么不直接用 measure.mjs：它只能拍动画结束后的稳定帧；这里要拍 300ms 的进场中帧、
 * 要 hover、要读参考站的 computed style。所以自己起 Chrome，用 CDP 说话。
 *
 * 用法：
 *   node tools/cdp-shot.mjs <url> <out.png> [--w 1440] [--h 900] [--wait 1200] [--full] [--eval "..." ] [--hover "selector"] [--json]
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const argv = process.argv.slice(2);
const [url, out] = argv;
const flag = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes("--" + k);

if (!url || !out) { console.error("usage: cdp-shot.mjs <url> <out.png> [--w 1440] [--h 900] [--wait 1200] [--full] [--eval expr] [--hover sel]"); process.exit(1); }

const W = Number(flag("w", 1440));
const H = Number(flag("h", 900));
const WAIT = Number(flag("wait", 1200));
const EVAL = flag("eval", null);
const HOVER = flag("hover", null);
const CLICK_AT = flag("click-at", null); // "selector:left|right|center"

const port = 9300 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), "cdp-shot-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
  "--disable-extensions", "--mute-audio",
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  `--window-size=${W},${H}`, "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPort() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return await r.json();
    } catch { /* not up yet */ }
    await sleep(120);
  }
  throw new Error("chrome debug port never opened");
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = new Map();
    ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        (this.events.get(msg.method) || []).forEach((fn) => fn(msg.params));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  once(method) {
    return new Promise((resolve) => {
      const fn = (params) => { const arr = this.events.get(method) || []; this.events.set(method, arr.filter((f) => f !== fn)); resolve(params); };
      this.events.set(method, [...(this.events.get(method) || []), fn]);
    });
  }
}

await waitPort();
// 直接连页面 target，省掉 session 转发
let pageWs = null;
for (let i = 0; i < 60 && !pageWs; i++) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (page) pageWs = page.webSocketDebuggerUrl; else await sleep(100);
}
if (!pageWs) throw new Error("no page target");
const ws = new WebSocket(pageWs);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
const cdp = new CDP(ws);

await cdp.send("Page.enable");
await cdp.send("Runtime.enable");
await cdp.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });

const loaded = cdp.once("Page.loadEventFired");
await cdp.send("Page.navigate", { url });
await Promise.race([loaded, sleep(15000)]);
await sleep(WAIT);

if (HOVER) {
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: `(() => { const el = document.querySelector(${JSON.stringify(HOVER)}); if (!el) return "no-el"; const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`,
    returnByValue: true,
  });
  if (result.value && result.value !== "no-el") {
    const { x, y } = JSON.parse(result.value);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await sleep(600);
  }
}

if (CLICK_AT) {
  const [sel, where] = CLICK_AT.split(":");
  const expr = `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return "no-el"; const r = el.getBoundingClientRect(); const off = ${JSON.stringify(where || "center")}; const x = off === "left" ? r.left + r.width * 0.25 : off === "right" ? r.left + r.width * 0.75 : r.left + r.width / 2; const y = r.top + r.height / 2; return JSON.stringify({ x, y }); })()`;
  const { result } = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true });
  if (result.value && result.value !== "no-el") {
    const { x, y } = JSON.parse(result.value);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
    await sleep(700);
  }
}

// 真实鼠标移动（CDP 级），用来验证 hover 态而不是合成事件
const MOUSE = flag("mouse", null);
if (MOUSE) {
  const [mx, my] = MOUSE.split(",").map(Number);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mx, y: my, buttons: 0 });
  await sleep(500);
}

let evalOut = null;
let evalErr = null;
if (EVAL) {
  const r = await cdp.send("Runtime.evaluate", { expression: EVAL, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) evalErr = r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || "");
  evalOut = r.result?.value ?? null;
}

// 需要"先改 localStorage 再刷新"时用：eval 设值 → reload → 等主题脚本跑完 → 截图
if (has("reload")) {
  await cdp.send("Page.reload", { ignoreCache: true });
  await sleep(WAIT + 800);
}

const shot = await cdp.send("Page.captureScreenshot", {
  format: "png",
  captureBeyondViewport: has("full"),
  ...(has("full") ? { clip: await (async () => {
    const { result } = await cdp.send("Runtime.evaluate", { expression: "JSON.stringify({w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight})", returnByValue: true });
    const { w, h } = JSON.parse(result.value);
    return { x: 0, y: 0, width: w, height: h, scale: 1 };
  })() } : {}),
});
writeFileSync(out, Buffer.from(shot.data, "base64"));

if (has("json")) console.log(JSON.stringify({ out, eval: evalOut, evalErr }, null, 2));
else console.log(out);

await cdp.send("Browser.close").catch(() => {});
chrome.kill();
process.exit(0);

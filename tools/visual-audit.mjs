#!/usr/bin/env node
/**
 * visual-audit.mjs —— 用数字验收版式，而不是"我看着还行"。
 *
 * 量的是几何与排版，不是像素色差：
 *   1) 旋钮中心 X 与卡片中心 X 是否重合（钟表对中）
 *   2) 旋钮底边与卡片顶边的间距（应贴合，≤2px）
 *   3) 卡片旋转轴心是否 = 旋钮中心（这样转动时旋钮只自转、卡片像盖子在下面摆）
 *   4) 左栏与终端之间的实际空隙 = 栅格 gap（40）
 *   5) 终端宽度、标题/正文字号与行高、关键文字对比度
 *
 * 用法：node tools/visual-audit.mjs [url] [--w 1440] [--h 900] [--json]
 * 退出码：0 全部通过；1 有断言失败（可直接接进 CI）。
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const argv = process.argv.slice(2);
const url = argv.find((a) => a.startsWith("http")) || "http://localhost:3001/";
const flag = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const W = Number(flag("w", 1440));
const H = Number(flag("h", 900));
const port = 9500 + Math.floor(Math.random() * 300);
const profile = mkdtempSync(join(tmpdir(), "va-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--mute-audio",
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--window-size=${W},${H}`, "about:blank",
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

const wsUrl = await connect();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
let id = 0; const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });

await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url });
await sleep(3200);

const expr = `(() => {
  const q = (s) => document.querySelector(s);
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
  const term = q('.yb-term'), knob = q('.yb-knob'), copy = q('.yb-copy'), inner = q('.yb-inner'), float = q('.yb-float');
  const subEl = q('.yb-sub'), h1El = q('.yb-title'), ctaEl = q('.yb-cta');
  // 真实文字右缘：块盒宽度会被 max-width 撑满，量不出来"看起来空多少"，所以取文本 Range 的 last rect
  const textRight = (el) => {
    const r = document.createRange(); r.selectNodeContents(el);
    const rects = Array.from(r.getClientRects());
    return rects.length ? Math.max(...rects.map((x) => x.right)) : el.getBoundingClientRect().right;
  };
  const h1Right = textRight(h1El);
  if (!term || !knob) return JSON.stringify({ error: 'hero not found' });
  const cs = getComputedStyle(term), ks = getComputedStyle(knob);
  const h1 = q('.yb-title'), sub = q('.yb-sub');
  const lum = (hex) => {
    const m = hex.match(/\\d+(\\.\\d+)?/g).map(Number);
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]);
  };
  const bg = 'rgb(2, 6, 23)';
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  return JSON.stringify({
    card: box(term), knob: box(knob), copy: box(copy), inner: box(inner), float: box(float),
    sub: box(subEl), h1: box(h1El), cta: box(ctaEl), subTextRight: textRight(subEl), h1TextRight: h1Right,
    gridGap: parseFloat(getComputedStyle(inner).columnGap),
    termStyle: { transform: cs.transform, origin: cs.transformOrigin, radius: cs.borderRadius, bg: cs.backgroundColor },
    knobStyle: { bg: ks.backgroundColor, radius: ks.borderRadius },
    type: {
      h1: { size: parseFloat(getComputedStyle(h1).fontSize), lh: parseFloat(getComputedStyle(h1).lineHeight), weight: getComputedStyle(h1).fontWeight, family: getComputedStyle(h1).fontFamily.split(',')[0] },
      sub: { size: parseFloat(getComputedStyle(sub).fontSize), lh: parseFloat(getComputedStyle(sub).lineHeight), color: getComputedStyle(sub).color, ratio: +ratio(getComputedStyle(sub).color, bg).toFixed(2) },
      body: (() => { const el = q('.yb-line'); const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), lh: parseFloat(s.lineHeight), color: s.color, ratio: +ratio(s.color, 'rgb(30, 41, 59)').toFixed(2) }; })(),
      chip: (() => { const el = q('.yb-chip b'); const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), color: s.color, ratio: +ratio(s.color, 'rgb(30, 41, 59)').toFixed(2) }; })(),
    },
  });
})()`;

const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
if (exceptionDetails) { console.error(exceptionDetails.text); process.exit(2); }
const d = JSON.parse(result.value);
if (d.error) { console.error(d.error); process.exit(2); }

const round = (v) => Math.round(v * 10) / 10;
const knobOffsetX = round(d.knob.cx - d.card.cx);
const knobToCard = round(d.card.y - d.knob.bottom);
const gap = round(d.gridGap);
const origin = d.termStyle.origin.split(" ").map((s) => parseFloat(s));
const visualGap = round(d.card.x - d.subTextRight);
const originIsKnob = Math.abs(origin[0] - (d.knob.cx - d.card.x)) <= 1 && Math.abs(origin[1]) <= 1;

const checks = [
  { name: "旋钮与卡片水平居中 (±0.5px)", value: knobOffsetX, pass: Math.abs(knobOffsetX) <= 0.5 },
  { name: "旋钮贴住卡片顶边 (0–2px)", value: knobToCard, pass: knobToCard >= -1 && knobToCard <= 2 },
  { name: "旋转轴心 = 旋钮中心 (x 一致, y 在顶边)", pass: originIsKnob, value: d.termStyle.origin },
  { name: "网格列间距 = 40 (±1px)", value: gap, pass: Math.abs(gap - 40) <= 1 },
  { name: "文字实际右缘到卡片 ≤ 150px（视觉空隙）", value: visualGap, pass: visualGap <= 150 && visualGap >= 24 },
  { name: "终端宽度在 540–600", value: round(d.card.w), pass: d.card.w >= 540 && d.card.w <= 600 },
  { name: "标题 ≥ 38px", value: d.type.h1.size, pass: d.type.h1.size >= 38 },
  { name: "副文行高 ≥ 1.7", value: round(d.type.sub.lh / d.type.sub.size), pass: d.type.sub.lh / d.type.sub.size >= 1.7 },
  { name: "副文对比度 ≥ 4.5", value: d.type.sub.ratio, pass: d.type.sub.ratio >= 4.5 },
  { name: "终端正文对比度 ≥ 4.5", value: d.type.body.ratio, pass: d.type.body.ratio >= 4.5 },
  { name: "芯片数字对比度 ≥ 4.5", value: d.type.chip.ratio, pass: d.type.chip.ratio >= 4.5 },
];

if (argv.includes("--json")) {
  console.log(JSON.stringify({ url, viewport: [W, H], checks, metrics: { knobOffsetX, knobToCard, gap, visualGap, origin, cardW: round(d.card.w), type: d.type } }, null, 2));
} else {
  console.log(`\n视觉校验 · ${url} · ${W}×${H}\n`);
  for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}  →  ${c.value}`);
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`\n${checks.length - failed}/${checks.length} 通过`);
}

await send("Browser.close").catch(() => {});
chrome.kill();
process.exit(checks.every((c) => c.pass) ? 0 : 1);

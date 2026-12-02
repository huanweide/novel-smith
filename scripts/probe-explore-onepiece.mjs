/**
 * 讨论模式实跑探针 v2（2026-12-01）：海贼王世界，四轮，验五件事。
 *   ① 出卡速度：从发消息到第一张卡上屏的毫秒数（用户令「卡出现太慢」）
 *   ② 角色细节：人物卡是否带名字/身份/处境
 *   ③ 垃圾信息：标题是否是「补充说明」「下一步」这类非设定
 *   ④ 变化/改编：用户中途改设定（云海飞艇版），模型照改不硬顶
 *   ⑤ 地图：地图卡能不能推出地理层级（建本时地图不空）
 *
 * 用法：node scripts/probe-explore-onepiece.mjs [outfile]
 * 只读接口，不写库。
 */
import fs from "node:fs";

const BASE = process.env.PROBE_BASE || "http://127.0.0.1:3001";
const OUT = process.argv[2] || "C:/Users/Administrator/AppData/Local/Temp/onepiece-probe.json";

const GARBAGE = /^(补充|说明|备注|下一步|建议|总结|提示|可选|其他|其他选项|方案|思路|参考|注意|小贴士)/;
const GENERIC = /^(主角|玩家|角色|人物|世界观|设定|地图|势力|体系)$/;

async function turn(message, { adopted = [], currentStep = "opening", history = [] } = {}) {
  const t0 = Date.now();
  const res = await fetch(`${BASE}/api/explore/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, adopted, currentStep, history, stream: true }),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let event = "";
  let reply = "";
  const live = [];
  let cards = null;
  let firstTokenMs = null;
  let firstCardMs = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (line.startsWith("event: ")) { event = line.slice(7).trim(); continue; }
      if (!line.startsWith("data: ")) continue;
      let p;
      try { p = JSON.parse(line.slice(6)); } catch { continue; }
      if (event === "token") {
        if (firstTokenMs == null) firstTokenMs = Date.now() - t0;
        reply += String(p.text || "");
      } else if (event === "card") {
        if (firstCardMs == null) firstCardMs = Date.now() - t0;
        live.push(p.card);
      } else if (event === "cards") {
        cards = Array.isArray(p.cards) ? p.cards : null;
      } else if (event === "error") {
        throw new Error(p.error || "生成失败");
      }
    }
  }

  const finalCards = cards || live;
  return {
    message,
    ms: Date.now() - t0,
    firstTokenMs,
    firstCardMs,
    reply,
    cards: finalCards,
    liveCount: live.length,
  };
}

function auditCard(c) {
  const title = (c.title || "").trim();
  const content = (c.content || "").trim();
  const issues = [];
  if (GARBAGE.test(title)) issues.push("垃圾标题");
  if (GENERIC.test(title)) issues.push("泛称标题");
  if (content.length < 20) issues.push("内容过短");
  if (/(建议|可以考虑|不妨|下一步)/.test(content)) issues.push("建议腔");
  if (!c.kind) issues.push("缺kind");
  if (c.kind === "character" && !/(身份|地位|头衔|担任|统领|团长|大将|中将|四皇|是)/.test(content)) issues.push("人物卡缺身份");
  if (/ADOPT|ADROP/i.test(title + content)) issues.push("机器标记泄漏");
  return { title, kind: c.kind || "?", len: content.length, issues, content };
}

/** 与 geo-chain.ts 的 chainsFromMapCards 同义（探针独立实现，避免依赖构建产物） */
function chainsFromMapCards(cards) {
  const out = [];
  for (const c of cards) {
    const head = String(c.title || "").split(/[—–\-·•：:|｜（(《]/)[0].trim();
    if (head.length < 2 || head.length > 8 || /[。！？；，、的]/.test(head)) continue;
    const re = /(?:^|\s)(?:\d{1,2}[.、)）]|[·•])\s*([^\s]{1,40})/g;
    let m;
    while ((m = re.exec(String(c.content || "")))) {
      const name = (m[1] || "").split(/[（(：:，,。；;—–·]/)[0].trim();
      if (name.length < 2 || /^\d/.test(name)) continue;
      out.push(`${head} › ${name}`);
    }
  }
  return [...new Set(out)];
}

const run = async () => {
  const turns = [];
  let adopted = [];
  let history = [];

  const steps = [
    { msg: "我想做《海贼王》那种世界：一片几乎没有陆地的大海，恶魔果实、霸气、海军本部、四皇、伟大航路。先给我世界的基本盘。", step: "opening" },
    { msg: "地图：从东海出发到伟大航路终点，路上要经过哪些关键海域和岛？给我一条能用的路线。", step: "map" },
    { msg: "多来几个具体的人——海军这边和四皇手下各两个，要有名字、身份、他现在在干什么、跟谁有仇。", step: "factions" },
    { msg: "我想做个改编版：海是云海，船是靠风帆和蒸汽的飞艇，海军变成「云上议会」。前面聊的东海、伟大航路都保留，帮我改。", step: "worldview" },
  ];

  for (const s of steps) {
    const r = await turn(s.msg, { adopted, currentStep: s.step, history });
    const audit = r.cards.map(auditCard);
    turns.push({ step: s.step, ...r, audit });
    history = [...history, { role: "user", content: s.msg }, { role: "assistant", content: r.reply }];
    adopted = [
      ...adopted,
      ...r.cards.map((c, i) => ({
        id: `a_${turns.length}_${i}`, step: s.step, title: c.title, content: c.content, kind: c.kind, timestamp: Date.now(),
      })),
    ];
    console.log(`\n=== [${s.step}] 总 ${r.ms}ms / 首字 ${r.firstTokenMs}ms / 首卡 ${r.firstCardMs}ms，卡 ${r.cards.length} 张（流中单张 ${r.liveCount}） ===`);
    for (const a of audit) console.log(`  · [${a.kind}] ${a.title}（${a.len}字）${a.issues.length ? " ⚠ " + a.issues.join("/") : ""}`);
    console.log(`  正文：${r.reply.slice(0, 120).replace(/\n/g, " ")}`);
  }

  const all = turns.flatMap((t) => t.audit);
  const mapCards = adopted.filter((a) => a.step === "map");
  const chains = chainsFromMapCards(mapCards);
  const summary = {
    turns: turns.length,
    cards: all.length,
    byKind: all.reduce((m, a) => ({ ...m, [a.kind]: (m[a.kind] || 0) + 1 }), {}),
    firstCardMs: turns.map((t) => t.firstCardMs),
    avgFirstCardMs: Math.round(turns.reduce((s, t) => s + (t.firstCardMs ?? t.ms), 0) / turns.length),
    garbage: all.filter((a) => a.issues.includes("垃圾标题") || a.issues.includes("建议腔")).length,
    noKind: all.filter((a) => a.issues.includes("缺kind")).length,
    short: all.filter((a) => a.issues.includes("内容过短")).length,
    charNoRole: all.filter((a) => a.issues.includes("人物卡缺身份")).length,
    markupLeak: all.filter((a) => a.issues.includes("机器标记泄漏")).length,
    avgLen: Math.round(all.reduce((s, a) => s + a.len, 0) / (all.length || 1)),
    mapChains: chains.length,
    mapChainSample: chains.slice(0, 8),
  };
  fs.writeFileSync(OUT, JSON.stringify({ summary, turns }, null, 1));
  console.log(`\n=== 汇总 ===\n${JSON.stringify(summary, null, 1)}\n→ ${OUT}`);
};

run().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});

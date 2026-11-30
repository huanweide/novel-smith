/**
 * agent-saga-experience-probe.mjs —— 「个人体验」采样器（不是冒烟，不下判断）
 *
 * 目的：把一局游戏本完整走一遍，记录每一步的**耗时 / 字数 / 选项 / 反馈条数**，
 * 以及正文前 80 字与选项原文——这些是"体感"能落到纸面的东西，
 * 光看代码判断不了"等多久算久""选项像不像人写的"。
 *
 * 跑完不删本（末尾打印 sagaId），留给浏览器做视觉核对；最后手动或 --clean 删。
 *
 * 用法：node scripts/agent-saga-experience-probe.mjs [--clean]
 */

import { jsonPost, jsonGet, readSSE, doneOf, narrOf, stateOf, extOf } from "./lib/game-mvp.mjs";

const CLEAN = process.argv.includes("--clean");
const rows = [];
const t0 = Date.now();
const now = () => ((Date.now() - t0) / 1000).toFixed(1);

function note(stage, ok, ms, data = {}) {
  rows.push({ stage, ok, ms, ...data });
  const bits = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${v}`)
    .join(" / ");
  console.log(`${ok ? "ok  " : "FAIL"} ${String(ms).padStart(6)}ms  ${stage}  ${bits}`);
}

const cards = [
  { name: "沈砚", role: "主角", background: "边城药铺学徒，话少，先看后动，手上常年有药味。" },
  { name: "苏问渠", role: "配角", background: "三更茶楼的茶博士，认出城里每一张生面孔。" },
  { name: "陆沉舟", role: "配角", background: "镇武司校尉，办案只认证据，不信鬼神。" },
];
const lore = [
  { title: "三更茶楼", content: "临江渡口往东第三间的两层茶楼，夜里也点灯。掌柜姓周，柜台上摆着一只缺口铜壶。", category: "geography", keys: ["三更茶楼", "茶楼"] },
  { title: "借命案", content: "半年内死了七个商人，都是四十上下、无伤而一夜衰老。镇武司限期破案。", category: "history", keys: ["借命案"] },
  { title: "归字铜牌", content: "铜牌背面刻「归」字，边角磨圆，像是被人摩挲过很多年。", category: "item", keys: ["归字铜牌"] },
];

let sagaId = null;
let chapterId = null;
let sessionId = null;

try {
  // 0. 建本
  let t = Date.now();
  const created = await jsonPost("/api/game/saga", {
    mode: "explore",
    title: `体验采样-${Date.now().toString().slice(-6)}`,
    synopsis: "临江渡的借命案牵出借寿邪术，沈砚以药铺学徒的身份查下去。",
    playAsName: "沈砚",
    chapterTitle: "第一章 夜里抬进来的人",
    outline: "【本章目标】查清第一个死者的死因。【章尾悬念】铜牌上的「归」字是谁刻的？",
    characters: cards,
    lore,
  });
  sagaId = created.data?.saga?.id;
  const detail = await jsonGet(`/api/game/saga/${sagaId}`);
  chapterId = detail.data?.saga?.chapters?.[0]?.id;
  note("建本+首章", !!sagaId && !!chapterId, Date.now() - t, { saga: sagaId?.slice(-6) });

  // 1. 开局（出发前写的那句 concept 也带上，模拟真实路径）
  t = Date.now();
  const boot = await readSSE("/api/game/start", {
    sagaId,
    sagaChapterId: chapterId,
    concept: "从打烊后有人拍门、抬进来一个还有气的人写起。",
  });
  const bd = doneOf(boot.events);
  sessionId = bd?.sessionId;
  const bootNarr = bd?.narrative || narrOf(boot.events);
  note("开局", !!sessionId && bootNarr.length > 100, Date.now() - t, {
    字: bootNarr.length,
    选项: (bd?.options || []).length,
    实体: (bd?.newEntities || []).length,
    物品: (bd?.items || []).length,
    地点: bd?.places?.current || "无",
  });
  console.log(`\n  开场首段：${bootNarr.slice(0, 80)}…\n  选项：${(bd?.options || []).map((o) => o.text).join(" | ")}\n`);

  // 2. 点选项（第 2 轮）
  const opt2 = (bd?.options || [])[1] || (bd?.options || [])[0];
  t = Date.now();
  const r2 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "option",
    actionText: `选择：${opt2?.text || "继续"}`,
    selectedOption: opt2?.index,
  });
  const d2 = doneOf(r2.events);
  note("点选项一轮", !!d2, Date.now() - t, {
    字: (d2?.narrative || narrOf(r2.events)).length,
    选项: (d2?.options || []).length,
    实体: (d2?.newEntities || []).length,
    物品变动: (d2?.itemChanges || []).length,
    发现: (d2?.discoveries || []).length,
  });

  // 3. 自由输入（第 3 轮）——玩家真会这么说话
  t = Date.now();
  const r3 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "custom",
    actionText: "我把铜牌翻过来看背面，问苏问渠认不认得这个字。",
  });
  const d3 = doneOf(r3.events);
  note("自由输入一轮", !!d3, Date.now() - t, {
    字: (d3?.narrative || narrOf(r3.events)).length,
    选项: (d3?.options || []).length,
    实体: (d3?.newEntities || []).length,
    尝试: d3?.attemptLabel || "-",
  });

  // 4. 快捷动作（观察）
  t = Date.now();
  const r4 = await readSSE("/api/game/action", { sessionId, actionType: "observe", actionText: "观察四周" });
  const d4 = doneOf(r4.events);
  note("快捷动作·观察", !!d4, Date.now() - t, { 字: (d4?.narrative || narrOf(r4.events)).length, 探查: d4?.inspectBrief ? "有" : "无" });

  // 5. 世界层：递帖
  t = Date.now();
  const soc = await jsonPost("/api/game/world/social", {
    sessionId, action: "call", verb: "befriend", with: "苏问渠", text: "往后有事好找你。",
  });
  note("世界层·递帖", soc.data?.ok === true, Date.now() - t, { note: (soc.data?.note || soc.data?.error || "").slice(0, 40) });

  // 6. 世界层：探索（生成一个秘境）
  t = Date.now();
  const disc = await jsonPost("/api/game/world/place", { sessionId, action: "discover", kind: "secret" });
  note("世界层·生成秘境", disc.data?.ok === true, Date.now() - t, { 名: disc.data?.asset?.name || disc.data?.error || "" });

  // 7. 聊天一句（微信式）
  t = Date.now();
  const chat = await readSSE("/api/game/world/chat", { sessionId, with: "苏问渠", text: "这块牌子你见过吗？" });
  // 聊天回话走 token 流（done 只带元信息），按累积取
  const chatText = narrOf(chat.events);
  note("聊天一句", !!chatText, Date.now() - t, { 字: (chatText || "").length });

  // 8. 权威态
  const sum = await stateOf(sessionId);
  const ext = await extOf(sessionId);
  note("权威态读数", true, 0, {
    轮: sum.currentRound,
    字: sum.totalWords,
    背包: (sum.items || []).length,
    实体: (sum.entities || []).length,
    地点: (ext.places?.known || []).length,
    时辰: ext.clock ? `第${ext.clock.day}天·${ext.clock.period}段` : "无",
    关系: Object.keys(ext.links?.bonds || ext.relations || {}).length,
  });

  // 9. 结束本章（含 AI 收尾）
  t = Date.now();
  const end = await jsonPost("/api/game/end", { sessionId }, 240000);
  note("结束本章", end.data?.success === true, Date.now() - t, {
    总字: end.data?.totalWords,
    收尾: (end.data?.endingNarrative || "").length,
    状态: end.data?.status || "-",
  });

  // 10. 开下一章（前情继承）
  t = Date.now();
  const next = await jsonPost(`/api/game/saga/${sagaId}/chapter`, {});
  note("开下一章", next.data?.ok === true, Date.now() - t, { 章: next.data?.chapter?.title || next.data?.error || "" });

  // 11. 下一章开局（看是否记得上一章）
  const ch2 = next.data?.chapter?.id;
  if (ch2) {
    t = Date.now();
    const boot2 = await readSSE("/api/game/start", { sagaId, sagaChapterId: ch2 });
    const b2 = doneOf(boot2.events);
    const n2 = b2?.narrative || narrOf(boot2.events);
    note("下一章开局", !!b2, Date.now() - t, { 字: n2.length, 记得铜牌: /铜牌|归/.test(n2) ? "是" : "否" });
    console.log(`\n  下一章首段：${n2.slice(0, 80)}…\n`);
  }
} catch (e) {
  console.log("EXCEPTION", e?.message);
} finally {
  const total = ((Date.now() - t0) / 1000).toFixed(1);
  const modelMs = rows.reduce((s, r) => s + (r.ms || 0), 0);
  console.log(`\n===== 汇总 =====`);
  console.log(`总耗时 ${total}s（其中模型往返 ${(modelMs / 1000).toFixed(1)}s，${rows.filter((r) => r.ms > 500).length} 次昂贵调用）`);
  console.log(`失败项：${rows.filter((r) => !r.ok).map((r) => r.stage).join("、") || "无"}`);
  console.log(`sagaId=${sagaId}`);
  if (CLEAN && sagaId) {
    const del = await fetch(`http://127.0.0.1:3001/api/game/saga/${sagaId}`, { method: "DELETE" });
    console.log(`已删除测试本：${del.status}`);
  }
}

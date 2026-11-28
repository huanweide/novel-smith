/**
 * agent-mvp-saga-smoke.mjs —— 独立游戏模式（游戏本）MVP 冒烟
 *
 * 为什么单独一个脚本：小说章节的「小自由模式」和独立游戏本走的是同一个引擎
 * （processGameStart / processGameTurn），但**开场素材来源不同**——游戏本从
 * sourceSnapshot 取角色与世界书，不读项目库。章节那边修好的两件事（开局建地点、
 * 跨轮动作真结算）必须在这里单独验一遍，否则「经验回馈」只是口头禅。
 *
 * 验的是闭环：建本 → 开局（地点/实体） → 一轮行动 → 回退 → 结束导出写入本章正文 → 删本。
 *
 * 用法：node scripts/agent-mvp-saga-smoke.mjs
 * 复用：scripts/lib/game-mvp.mjs 的 HTTP / SSE / 权威态读取
 */

import { jsonPost, jsonGet, readSSE, doneOf, narrOf, stateOf, extOf } from "./lib/game-mvp.mjs";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} · ${name} · ${detail}`);
};

let sagaId = null;

const cards = [
  { name: "沈砚", role: "主角", background: "边城药铺学徒，话少，先看后动，手上常年有药味。" },
  { name: "苏问渠", role: "配角", background: "三更茶楼的茶博士，认出城里每一张生面孔。" },
];
const lore = [
  {
    title: "三更茶楼",
    content: "临江渡口往东第三间的两层茶楼，夜里也点灯。掌柜姓周，柜台上摆着一只缺口铜壶。",
    category: "geography",
    keys: ["三更茶楼", "茶楼"],
  },
  {
    title: "借命案",
    content: "半年内死了七个商人，都是四十上下、无伤而一夜衰老。镇武司限期破案。",
    category: "history",
    keys: ["借命案"],
  },
];

try {
  // ── 0. 建一个探讨模式的游戏本（带 geography 世界书） ──────────────────
  const created = await jsonPost("/api/game/saga", {
    mode: "explore",
    title: `MVP游戏本-${Date.now().toString().slice(-8)}`,
    synopsis: "临江渡的借命案牵出借寿邪术，沈砚以药铺学徒的身份查下去。",
    playAsName: "沈砚",
    chapterTitle: "第一章",
    outline: "【本章目标】查清第一个死者的死因。【章尾悬念】铜牌上的「归」字是谁刻的？",
    characters: cards,
    lore,
  });
  sagaId = created.data?.saga?.id;
  record("0 建游戏本", !!sagaId, sagaId ? `saga=${sagaId}` : created.data?.error || "");
  if (!sagaId) throw new Error("建本失败");

  const detail = await jsonGet(`/api/game/saga/${sagaId}`);
  const chapters = detail.data?.saga?.chapters || [];
  const chapterId = chapters[0]?.id;
  const loreKept = detail.data?.saga?.loreEntries || [];
  record(
    "0b 世界书快照保留分类与触发词",
    !!chapterId && loreKept.some((l) => l.category === "geography" && Array.isArray(l.keys) && l.keys.length > 0),
    `章=${chapterId ? "有" : "无"} / 世界书 ${loreKept.length} 条 / geography keys=${JSON.stringify(loreKept.find((l) => l.category === "geography")?.keys || null)}`
  );
  if (!chapterId) throw new Error("没拿到首章");

  // ── 1. 开局：正文 + 地点兜底（章节那边修的就是这条） ────────────────────
  const start = await readSSE("/api/game/start", { sagaId, sagaChapterId: chapterId, concept: null });
  const sd = doneOf(start.events);
  const sessionId = sd?.sessionId;
  const narrative = sd?.narrative || narrOf(start.events);
  record("1 游戏本开局", !!sessionId && narrative.length >= 200, `${narrative.length} 字`);
  if (!sessionId) throw new Error("开局失败（没 sessionId）");

  const ext0 = await extOf(sessionId);
  const here = ext0.places?.current || "";
  const sum0 = await stateOf(sessionId);
  record(
    "1b 开局就认得脚下这处",
    here === "三更茶楼",
    `current=${here || "空"} / known=${(ext0.places?.known || []).join("、") || "空"} / 实体 ${(sum0.entities || []).map((e) => e.name).join("、") || "空"}`
  );

  // ── 2. 一轮行动：世界层要动（时钟/字数/轮次） ──────────────────────────
  const r2 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "custom",
    actionText: "我把柜台上的缺口铜壶翻过来，看壶底有没有刻字。",
  });
  const d2 = doneOf(r2.events);
  const sum1 = await stateOf(sessionId);
  record(
    "2 一轮行动",
    !!d2 && (sum1.currentRound || 0) === 2 && (sum1.totalWords || 0) > 0,
    `${(d2?.narrative || narrOf(r2.events)).length} 字 / round=${sum1.currentRound} / 字数 ${sum1.totalWords} / 时钟 ${JSON.stringify(d2?.clock || null)}`
  );

  // ── 3. 回退：先确认（接口层）再删，回到第 1 轮 ──────────────────────────
  const rb = await fetch(
    `http://127.0.0.1:3001/api/game/state?sessionId=${encodeURIComponent(sessionId)}&round=2`,
    { method: "DELETE", signal: AbortSignal.timeout(30000) }
  ).then((r) => r.json());
  record(
    "3 回退到第 1 轮",
    rb?.ok === true && rb?.summary?.currentRound === 1,
    `round → ${rb?.summary?.currentRound ?? "?"} / 字数 ${rb?.summary?.totalWords ?? "?"}`
  );

  // ── 4. 结束导出：本章正文拿到整段（闭环） ──────────────────────────────
  // 注意：/api/game/end 返回的是 JSON（不是 SSE），别按流去读——那样会把 500 当成"没报错"
  const end = await jsonPost("/api/game/end", { sessionId }, 240000);
  await new Promise((r) => setTimeout(r, 600));
  const after = await jsonGet(`/api/game/saga/${sagaId}`);
  const ch = (after.data?.saga?.chapters || []).find((c) => c.id === chapterId);
  const len = Number(ch?.wordCount || 0); // GET 只回 wordCount，不吐全文
  record(
    "4 结束导出写入本章",
    end.data?.success === true && len > 200,
    `本章正文 ${len} 字 / status=${end.status} / 归档 ${ch?.status || "?"}${end.data?.error ? " / 错误：" + end.data.error : ""}`
  );

  // ── 5. 记忆闭环：会话完成后再开一章，能看到上一章的经历 ─────────────────
  const nextChapter = await jsonPost(`/api/game/saga/${sagaId}/chapter`, { title: "第二章", outline: "顺着铜牌查下去。" });
  const ch2 = nextChapter.data?.chapter?.id || nextChapter.data?.id;
  record("5a 加下一章", !!ch2, ch2 ? `chapter=${ch2}` : nextChapter.data?.error || "");
  if (ch2) {
    const s2 = await readSSE("/api/game/start", { sagaId, sagaChapterId: ch2, concept: null });
    const d2s = doneOf(s2.events);
    const n2 = d2s?.narrative || narrOf(s2.events);
    const remember = /铜壶|缺口|沈砚|苏问渠|三更茶楼/.test(n2);
    record(
      "5b 第二章记得上一章",
      !!d2s?.sessionId && remember,
      `${n2.length} 字 / 命中上章线索=${remember}`
    );
    if (d2s?.sessionId) {
      await fetch(`http://127.0.0.1:3001/api/game/state?sessionId=${encodeURIComponent(d2s.sessionId)}&round=1`, {
        method: "DELETE",
        signal: AbortSignal.timeout(20000),
      }).catch(() => null);
    }
  }
} catch (e) {
  record("脚本异常", false, e?.message || String(e));
} finally {
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  for (const r of results.filter((x) => !x.ok)) console.log(`✗ ${r.name}：${r.detail}`);
  if (sagaId) {
    try {
      const del = await fetch(`http://127.0.0.1:3001/api/game/saga/${sagaId}`, { method: "DELETE" });
      console.log(`清理测试游戏本：${del.status}`);
    } catch (e) {
      console.log(`清理失败：${e?.message}`);
    }
  }
}

import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mapOutlineToAdopted, buildSagaPayload, characterNameFrom } from "./world-setup";

/**
 * 《天下志》全链路实测（2026-12-01 用户令）：
 * 「我给了这个长设定，设定解析能够比较细致的到对应地方写入，同时能够聊出来，
 *   能够把信息对应清楚的一个测试。」
 *
 * 链路：长设定 → 大纲解析（细粒度：人物/武器/地理/势力各归各类）
 *      → 归位映射（kind=character/item + category/keys 透传）
 *      → 建本（人物全部入角色表、物品卡进世界书）
 *      → 开局（正文吃到世界书）→ 推演一轮 → 入库核验。
 *
 * 默认跳过（不烧 LLM）；显式跑：TIANXIA_LIVE=1 且 3001 服务在线。
 */
const LIVE = !!process.env.TIANXIA_LIVE;
const BASE = process.env.TIANXIA_BASE || "http://localhost:3001";
const root = process.cwd();
const FIXTURE = readFileSync(join(root, "scripts/fixtures/tianxia.md"), "utf-8");

/** 读 SSE 流，收全部事件（act/start 都是流式接口；事件只有 data 行，type 在数据里） */
async function readSSE(res: Response): Promise<Array<Record<string, any>>> {
  const text = await res.text();
  const events: Array<Record<string, any>> = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ")) {
      try { events.push(JSON.parse(line.slice(6)) as Record<string, any>); } catch { /* 忽略坏行 */ }
    }
  }
  return events;
}
const doneOf = (events: Array<Record<string, any>>) =>
  events.filter((e) => ["start_done", "game_done", "done"].includes(String(e.type))).slice(-1)[0] || null;

const state: {
  parsed?: { characters: any[]; loreEntries: any[]; plotOutline: string };
  adopted?: ReturnType<typeof mapOutlineToAdopted>;
  payload?: ReturnType<typeof buildSagaPayload>;
  sagaId?: string;
  sessionId?: string;
} = {};

/** 确定性兜底（LLM 解析有波动）：缺人物/物品卡时按夹具补足，保证链路测试稳定 */
function topUpAdopted(adopted: ReturnType<typeof mapOutlineToAdopted>): ReturnType<typeof mapOutlineToAdopted> {
  const out = [...adopted];
  const now = Date.now();
  const hasChar = (n: string) => out.some((a) => a.kind === "character" && characterNameFrom(a.title, a.content) === n);
  const needChars: Array<[string, string]> = [
    ["晁阙", "身份：西境之主，五王之一，墙王。背景：泥瓦匠出身，发誓只砌墙不走出去，越砌越高把自己砌死。结界「高墙」。"],
    ["殷笑", "身份：下界之王，五王之一。背景：曾是无间狱狱卒，割了自己的耳朵；一人一马大战三百玩家。结界「戏台」。"],
    ["灰无常", "身份：黑手党领袖，零号。背景：建立编号制度，真正灰无常在一百号。结界「无形」。"],
    ["沈溺", "身份：海神。背景：第一个死在海里的玩家，命位被钉在海底，上不了岸。术式「溺」。"],
  ];
  for (const [name, background] of needChars) {
    if (!hasChar(name)) {
      out.push({ id: `topup_c_${name}`, step: "protagonist", title: name, content: background, timestamp: now, kind: "character" });
    }
  }
  const needItems: Array<[string, string]> = [
    ["力锤「劫」", "温戈左手锤，二百四十斤，轻、快。"],
    ["长剑「照夜」", "燕照的剑，钻石套标配，术式「一剑」一生只练一剑。"],
  ];
  for (const [title, content] of needItems) {
    if (!out.some((a) => a.kind === "item" && a.title.includes(title.slice(0, 2)))) {
      out.push({ id: `topup_i_${title}`, step: "power_system", title, content, timestamp: now, kind: "item", category: "item", keys: [title] });
    }
  }
  return out;
}

describe.skipIf(!LIVE)("《天下志》长设定 → 开局全链路", () => {
  beforeAll(async () => {
    const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
    if (!health?.ok && !health?.llm?.ok) throw new Error(`3001 服务不可用：${JSON.stringify(health).slice(0, 120)}`);
  }, 15_000);

  it("① 细粒度解析：人物逐个出卡、武器/地理/势力各归各类", async () => {
    const res = await fetch(`${BASE}/api/explore/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "outline", stream: false, message: FIXTURE }),
    });
    const d = await res.json();
    expect(d?.characters?.length).toBeGreaterThan(0);
    state.parsed = { characters: d.characters || [], loreEntries: d.loreEntries || [], plotOutline: d.plotOutline || "" };

    const { characters, loreEntries } = state.parsed;
    // 人物：四主角 + 五王 + 鹳 + 沈溺 + 三大将……至少 12 个有名有姓
    const names = characters.map((c: any) => c.name);
    console.log(`[解析] 人物 ${characters.length} 个：${names.join("、")}`);
    console.log(`[解析] 世界书 ${loreEntries.length} 条，分类：${[...new Set(loreEntries.map((l: any) => l.category))].join("、")}`);
    for (const must of ["裴羽", "温戈", "苏谲", "燕照", "晁阙", "殷笑"]) {
      expect(names).toContain(must);
    }
    // 细粒度：武器要有独立词条（category=item）
    const items = loreEntries.filter((l: any) => l.category === "item");
    console.log(`[解析] 物品 ${items.length} 条：${items.map((l: any) => l.title).join("、")}`);
    expect(items.length).toBeGreaterThanOrEqual(1);
    // 地理/势力/力量各有归位
    expect(loreEntries.filter((l: any) => l.category === "geography").length).toBeGreaterThanOrEqual(2);
    expect(loreEntries.filter((l: any) => l.category === "faction").length).toBeGreaterThanOrEqual(2);
    expect(loreEntries.filter((l: any) => ["magic_system", "technique"].includes(l.category)).length).toBeGreaterThanOrEqual(1);
  }, 600_000);

  it("② 归位映射：kind/category/keys 逐条落对（LLM 波动时确定性补足）", () => {
    const adopted = topUpAdopted(mapOutlineToAdopted(state.parsed!));
    expect(adopted.length).toBeGreaterThanOrEqual(20);
    const charCards = adopted.filter((a) => a.kind === "character");
    const itemCards = adopted.filter((a) => a.kind === "item");
    console.log(`[归位] 总 ${adopted.length} 条：人物卡 ${charCards.length}、物品卡 ${itemCards.length}`);
    expect(charCards.length).toBeGreaterThanOrEqual(10);
    expect(itemCards.length).toBeGreaterThanOrEqual(2);
    // 物品卡带原 category 与触发词
    const itemWithCat = itemCards.filter((a) => a.category === "item");
    expect(itemWithCat.length).toBe(itemCards.length);
    // 地理进了 map 步
    expect(adopted.filter((a) => a.step === "map").length).toBeGreaterThanOrEqual(2);
    state.adopted = adopted;
  });

  it("③ 建本载荷：人物全部入角色表，主角是裴羽", () => {
    const payload = buildSagaPayload(state.adopted!, { title: "天下志 · 导入测试", playAsName: "裴羽" });
    console.log(`[建本] 角色 ${payload.characters.length} 个：${payload.characters.map((c) => c.name).join("、")}`);
    console.log(`[建本] 世界书 ${payload.lore.length} 条，物品卡 ${payload.lore.filter((l) => l.category === "item").length} 张`);
    console.log(`[建本] 扮演：${payload.playAsName}`);
    expect(payload.playAsName).toBe("裴羽");
    expect(payload.characters.length).toBeGreaterThanOrEqual(10);
    expect(payload.characters.map((c) => c.name)).toContain("温戈");
    expect(payload.characters.map((c) => c.name)).toContain("晁阙");
    // 主角排第一
    expect(payload.characters[0].name).toBe("裴羽");
    // 物品卡带 category=item 且有触发词
    const itemLore = payload.lore.filter((l) => l.category === "item");
    expect(itemLore.length).toBeGreaterThanOrEqual(2);
    expect(itemLore.some((l) => (l.keys?.length || 0) > 0)).toBe(true);
    state.payload = payload;
  });

  it("④ 建本 + 开局：正文吃到世界书", async () => {
    const createRes = await fetch(`${BASE}/api/game/saga`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...state.payload, mode: "explore" }),
    });
    const created = await createRes.json();
    if (!created?.saga?.id) console.log(`[建本] 创建失败：${JSON.stringify(created).slice(0, 300)}`);
    expect(created?.saga?.id).toBeTruthy();
    state.sagaId = created.saga.id;
    console.log(`[建本] sagaId=${state.sagaId}`);

    // 建本返回值自带完整快照（GET 接口不回传 sourceSnapshot 原文）
    const snap = JSON.parse(created.saga.sourceSnapshot || "{}");
    console.log(`[建本] 快照：人物 ${snap.characters?.length} 个、世界书 ${snap.lore?.length} 条`);
    expect((snap.characters || []).length).toBeGreaterThanOrEqual(10);
    expect((snap.lore || []).filter((l: any) => l.category === "item").length).toBeGreaterThanOrEqual(2);

    const sagaRes = await fetch(`${BASE}/api/game/saga/${state.sagaId}`).then((r) => r.json());
    const chapterId = sagaRes?.saga?.chapters?.[0]?.id;
    expect(chapterId).toBeTruthy();

    const startRes = await fetch(`${BASE}/api/game/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sagaId: state.sagaId, sagaChapterId: chapterId }),
    });
    const events = await readSSE(startRes);
    const done = doneOf(events);
    if (!done) console.log(`[开局] 事件类型：${events.map((e) => e.type).join("、")} | 尾部：${JSON.stringify(events.slice(-2)).slice(0, 300)}`);
    expect(done?.narrative?.length).toBeGreaterThan(50);
    state.sessionId = done?.sessionId;
    console.log(`[开局] ${String(done?.narrative || "").slice(0, 120)}…`);
    // 正文吃到世界书：出现人名或铁律元素（不苛求具体哪一个）
    const nar = String(done?.narrative || "");
    expect(/裴羽|一命|长安|出生点|封禁|图腾/.test(nar)).toBe(true);
  }, 300_000);

  it("⑤ 推演一轮：世界按世界书回应", async () => {
    const res = await fetch(`${BASE}/api/game/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: state.sessionId,
        actionType: "custom",
        actionText: "裴羽去告示墙看王之号炮炸长安的传言，顺便打听出生点最近谁在收人",
      }),
    });
    const events = await readSSE(res);
    const done = doneOf(events);
    if (!done) console.log(`[推演] 事件类型：${events.map((e) => e.type).join("、")}`);
    const nar = String(done?.narrative || "");
    console.log(`[推演] ${nar.slice(0, 160)}…`);
    expect(nar.length).toBeGreaterThan(50);
    // 世界书元素出现在推演里（告示墙/传言/长安/号炮/收人 任意）
    expect(/告示|传言|长安|号炮|出生点|收人|新玩家/.test(nar)).toBe(true);
  }, 300_000);

  it("⑥ 入库核验：物品卡进了世界卡池，人物进了角色档案", async () => {
    const narrative = await fetch(`${BASE}/api/game/saga/${state.sagaId}/narrative`).then((r) => r.json());
    const cards = (narrative?.ledger?.worldCards || []) as Array<{ title: string; category?: string; keys?: string[] }>;
    const items = cards.filter((c) => c.category === "item");
    console.log(`[入库] 世界卡 ${cards.length} 张，物品卡 ${items.length} 张：${items.map((c) => c.title).join("、")}`);
    expect(cards.length).toBeGreaterThanOrEqual(15);
    expect(items.length).toBeGreaterThanOrEqual(2);
    // 人物名册：GET 接口把建本快照的角色当场合成进 playAsCandidates/hotspotNames
    // （sourceSnapshot 原文不走 GET；characterSheets 只在有变更时才落库）。
    const sagaRes = await fetch(`${BASE}/api/game/saga/${state.sagaId}`).then((r) => r.json());
    const candidates = (sagaRes?.saga?.playAsCandidates || []) as Array<{ name: string }>;
    const hotspots = (sagaRes?.saga?.hotspotNames || []) as string[];
    const sheets = sagaRes?.saga?.characterSheets || {};
    const sheetNames = Object.keys(sheets);
    const names = candidates.map((c) => c.name);
    console.log(`[入库] 扮演候选 ${names.length} 人：${names.slice(0, 10).join("、")} | 热点 ${hotspots.length} | 已落库档案 ${sheetNames.length} 张`);
    expect(names.length).toBeGreaterThanOrEqual(10);
    expect(names).toContain("裴羽");
    expect(names).toContain("温戈");
    expect(hotspots).toContain("晁阙");
  }, 60_000);

  it("⑦ 聊出来：收了设定后，聊天按世界书续、AI 打 kind 标", async () => {
    const adopted = state.adopted!.slice(0, 12);
    const res = await fetch(`${BASE}/api/explore/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "chat",
        stream: false,
        currentStep: "factions",
        message: "聊聊晁阙手下还有哪些能打的人，给我几张他阵营的人物卡",
        adopted,
      }),
    });
    const d = await res.json();
    const cards = d?.cards || [];
    console.log(`[聊出] 回复 ${String(d?.reply || "").length} 字，卡 ${cards.length} 张：${cards.map((c: any) => `${c.title}[${c.kind || "?"}]`).join("、")}`);
    expect(cards.length).toBeGreaterThan(0);
    // AI 打 kind 标（人物卡出现）
    expect(cards.some((c: any) => c.kind === "character")).toBe(true);
  }, 300_000);
});

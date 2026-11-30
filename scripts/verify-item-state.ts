/**
 * 只读验证：物品状态接进语义层（2026-11-30 补）。
 *
 * 验的是那个缺口：建词条那一刻填了「完好」，正文后来把刀砍断了，
 * 词条还停在完好——「用填表来更新状态」只做了建表那一半。
 *
 * 三步都走真的：
 *   ① 真调 LLM 抽变更单（同一段正文里还带着人、地、势的变化，顺带验分流）；
 *   ② 过三道防幻觉闸（原文对不上 / 名字不认识 / 不可逆的事没写成完成式）；
 *   ③ 拿真实返回值走 `applyItemCardChanges`，看 state 有没有变、版本有没有 +1、
 *      哪些进了 `relooked`（该重画的）。
 *
 * 不写库、不调生图。用法：
 *   node_modules/.bin tsx scripts/verify-item-state.ts
 */
import { completeText } from "@/core/llm/client";
import {
  buildSemanticPrompt,
  parseSemanticChanges,
  applyItemCardChanges,
  type SemanticScope,
} from "@/core/game/narrative/semantic";
import { describeAppearance } from "@/core/game/item-cards";
import type { SagaWorldCard } from "@/core/game/narrative/types";

/** 真机场景：刀在恶斗里断了，同一段正文里人跑了、渡口还着了火 */
const NARRATIVE = [
  "镇武司的人在临江渡口布下三道卡，火把把雪照成一片昏黄。",
  "沈观澜把照夜刀横在身前，刀锋贴着风，冷得像一块浸在井里的铁。",
  "对方三把刀同时压下来，他侧身让开两把，第三把磕在刀脊上。",
  "照夜刀从中间断成两截，半截刀尖翻着跟头插进雪里，断口泛着新茬的白。",
  "老黄从堤下把他拖走，头也不回地往北去了。",
  "天亮时渡口的栈桥烧成了焦木，集市散了。",
].join("\n");

const SCOPE: SemanticScope = {
  people: ["沈观澜", "老黄"],
  places: ["临江渡"],
  items: ["照夜刀"],
  factions: ["镇武司"],
};

/** 引擎上一轮建好的词条（外观五格填满，状态是完好的） */
const OLD_CARD = {
  id: "wc_item_zhanyedao",
  title: "照夜刀",
  category: "item",
  keys: ["照夜刀"],
  content: "沈观澜的佩刀，刀身窄而直，出鞘无声。",
  depth: 3,
  enabled: true,
  reviewStatus: "approved",
  createdRound: 4,
  source: "item",
  itemId: "wc_item_zhanyedao",
  aliases: [],
  appearance: {
    form: "三尺直刀",
    material: "不明青钢",
    look: "刀身泛青",
    marks: "刀脊无纹",
    state: "完好",
  },
  avatarVersion: 1,
  vital: true,
} as unknown as SagaWorldCard;

async function main() {
  console.log("── 正文 ──");
  console.log(NARRATIVE.split("\n").map((s) => "  " + s).join("\n"));

  const t0 = Date.now();
  const raw = await completeText(buildSemanticPrompt(SCOPE), `正文：\n${NARRATIVE}`, {
    maxTokens: 500,
    temperature: 0,
  });
  const ms = Date.now() - t0;

  console.log(`\n── 抽取原始输出（${ms}ms）──`);
  console.log(raw.trim().split("\n").map((s) => "  " + s).join("\n"));

  const { changes, rejected } = parseSemanticChanges(raw, SCOPE, NARRATIVE);
  console.log("\n── 过闸 ──");
  console.log("  通过:", changes.length, "｜丢弃:", rejected.length);
  for (const c of changes) console.log(`  ✓ ${c.kind}｜${c.who}｜${c.field} → ${c.to}`);
  for (const r of rejected) console.log(`  ✗ [${r.reason}] ${r.line.slice(0, 60)}`);

  const items = changes.filter((c) => c.kind === "item");
  if (!items.length) {
    console.log("\n❌ 没抽出任何物品变化——正文写得很明确，这就是漏。");
    return;
  }

  const before = (OLD_CARD as any).appearance;
  const r = applyItemCardChanges({ cards: [OLD_CARD], changes: items, round: 12 });
  const after = (r.cards[0] as any).appearance;

  console.log("\n── 落到词条 ──");
  console.log("  改前:", describeAppearance(before), "｜版本", (OLD_CARD as any).avatarVersion);
  console.log("  改后:", describeAppearance(after), "｜版本", (r.cards[0] as any).avatarVersion);
  console.log("  生效:", r.applied.length, "｜该重画:", r.relooked.length, "｜装不下:", r.overflow.length);

  const changed = JSON.stringify(before) !== JSON.stringify(after);
  console.log(changed ? "\n✅ 词条跟着正文变了" : "\n❌ 词条没变——它还是上一章的样子");
  if (!changed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

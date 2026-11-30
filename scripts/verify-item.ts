/**
 * 只读验证：物品词条三步（2026-11-30）。
 *
 * 1. 真调 LLM：给一段"布裂开、众人惊叹"的正文，看它会不会
 *    ① 判值得建卡 ② 自己补出外观 ③ 判关键 ④ 认出这跟旧词条是同一件（REPLACES）
 * 2. 用真实返回值走一遍 `upsertItemCard`：新建 → 改名覆盖，确认只有一条、旧名进别名。
 *
 * 不写库、不调生图。用法：node_modules/.bin tsx scripts/verify-item.ts
 */
import { completeText } from "@/core/llm/client";
import {
  buildItemCardPrompt,
  parseItemCardAnswer,
  itemEvidenceOf,
  upsertItemCard,
  describeAppearance,
} from "@/core/game/item-cards";
import type { SagaWorldCard } from "@/core/game/narrative/types";

/** 真机场景：一开始只是"裹着的剑"，这一章露出真容 */
const NARRATIVE = [
  "沈观澜把那卷旧布放在案上，一层层解开。",
  "布帛落地的瞬间，一道冷光从缝里漏出来，屋里的灯焰猛地一矮。",
  "露出来的是一柄三尺长剑，剑身泛着霜白，剑脊上密密刻着云雷纹，锋口未损。",
  "老黄退后半步，喉头动了一下：这……这是风龙剑？前朝刀圣的佩剑，怎么会在这儿。",
  "沈观澜握住剑柄，掌心一阵刺骨的凉，剑鸣如远雷。",
].join("\n");

/** 之前已经建过的旧词条（引擎上一章建的） */
const OLD_CARD = {
  id: "wc_item_demo",
  title: "裹布的长剑",
  category: "item",
  keys: ["裹布的长剑"],
  content: "一把用旧布裹着的长剑，看不出材质。",
  depth: 3,
  enabled: true,
  reviewStatus: "approved",
  createdRound: 3,
  source: "item",
  itemId: "wc_item_demo",
  aliases: [],
  appearance: { state: "裹着旧布" },
  avatarVersion: 1,
} as SagaWorldCard;

async function main() {
  const name = "风龙剑";
  const evidence = itemEvidenceOf(NARRATIVE, name);
  console.log("── 证据句（原句，不摘要）──");
  console.log(evidence.split("\n").map((s) => "  " + s).join("\n"));

  const prompt = buildItemCardPrompt({
    name,
    owner: "主角",
    evidence,
    synopsis: "三垣江湖：皇朝与武林并立，刀圣遗物散落人间",
    // 真实引擎会带上已有词条名——没有它模型填不出 REPLACES
    existing: ["裹布的长剑", "配好的药", "半张残页"],
  });
  const t0 = Date.now();
  const raw = await completeText(
    [
      "你是这部小说的道具记录员。按用户给的格式回答，只输出那几行。",
      prompt,
    ].join("\n\n"),
    "按格式输出。",
    { maxTokens: 320, temperature: 0.3 }
  );
  const ms = Date.now() - t0;

  console.log(`\n── 模型原始输出（${ms}ms）──`);
  console.log(raw.trim().split("\n").map((s) => "  " + s).join("\n"));

  const judged = parseItemCardAnswer(raw);
  console.log("\n── 解析结果 ──");
  console.log("  值得建词条:", judged.worth);
  console.log("  关键物品:", judged.vital);
  console.log("  外观:", describeAppearance(judged.appearance) || "（空）");
  console.log("  正文:", judged.content || "（空）");
  console.log("  覆盖旧词条:", judged.replaces || "（没有——会当成新的一件）");

  if (!judged.worth) {
    console.log("\n模型判了不值得，三步验证到此为止。");
    return;
  }

  // ── 走一遍新建 + 改名覆盖 ──
  const created = upsertItemCard([], {
    name,
    owner: "主角",
    content: judged.content,
    appearance: judged.appearance,
    vital: judged.vital,
    round: 9,
  });
  console.log(`\n① 首见 → ${created.action}，共 ${created.cards.length} 张`);

  const upgraded = upsertItemCard([OLD_CARD], {
    name,
    owner: "主角",
    content: judged.content,
    appearance: judged.appearance,
    vital: judged.vital,
    replaces: judged.replaces || OLD_CARD.title,
    round: 9,
  });
  console.log(`② 改名 → ${upgraded.action}，共 ${upgraded.cards.length} 张`);
  console.log("   title:", upgraded.card.title);
  console.log("   aliases:", JSON.stringify(upgraded.card.aliases));
  console.log("   appearance:", describeAppearance(upgraded.card.appearance));
  console.log("   版本:", upgraded.card.avatarVersion);
  console.log(
    upgraded.cards.length === 1 ? "   ✅ 覆盖而不是新增" : "   ❌ 多出了一条——用户要的正是不要这个"
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

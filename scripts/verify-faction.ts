/**
 * 势力容器只读验证（2026-11-30）。
 *
 * 单测证明的是「解析器会改那一栏」，证明不了「模型真会吐出势力变更」，
 * 也证明不了「吐出来的名字和正文对得上」。这里真调一次模型：
 *   ① 吐不吐 `CHANGE|faction|…`；
 *   ② 新势力的名字是不是正文里那几个字（不是自己起的好名字）；
 *   ③ 落到卡上之后，其余栏有没有被压掉。
 *
 * **只读**：不写数据库、不改存档。跑完即弃。
 *
 * 用法：node_modules/.bin/tsx scripts/verify-faction.ts
 */
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import {
  applyFactionChanges,
  buildSemanticPrompt,
  parseSemanticChanges,
  type SemanticScope,
  type WorldCardLike,
} from "../src/core/game/narrative/semantic";

const narrative = `天机阁的匾额是后半夜摘下来的。摘匾的人没说话，把两块木板靠在门边就走了。
天亮时阁里只剩空屋，几十年的卷宗堆在院里，被雨淋成一团纸浆。
渡口那边换了人。黑水帮在栈桥上插了自己的旗，往来的船家靠岸先交三十文，不交就扣船。
老周想问一句从前是谁管这儿，被人瞪了一眼，把话咽了回去。`;

const scope: SemanticScope = {
  people: ["沈观澜", "林舟", "老周"],
  places: ["临江渡", "虞城"],
  items: ["铜牌"],
  factions: ["天机阁", "绣衣司"],
};

const cards: WorldCardLike[] = [
  {
    id: "wc_tianji",
    title: "天机阁",
    category: "faction",
    keys: ["天机阁"],
    content: "【类型】宗门\n【宗旨】掌天下耳目\n【活动区域】京畿\n【眼下处境】与朝廷相安",
    depth: 2,
    enabled: true,
    reviewStatus: "approved",
    createdRound: 1,
    source: "import",
  },
];

async function main() {
  console.log("=== 正文 ===");
  console.log(narrative.trim());
  console.log("\n=== 已知势力 ===", scope.factions.join("、"));

  const config = await getEffectiveConfig();
  const client = createLLMClient(config) as any;
  console.log("=== 模型 ===", config.writerModel);

  const t0 = Date.now();
  const answer = await client.chat({
    model: config.writerModel,
    messages: [
      { role: "system", content: buildSemanticPrompt(scope) },
      { role: "user", content: `正文：\n${narrative}` },
    ],
    temperature: 0,
    maxTokens: 600,
    role: "writer",
  });
  const raw = typeof answer?.content === "string" ? answer.content : "";
  console.log(`\n=== 原始输出（${Date.now() - t0}ms）===`);
  console.log(raw.trim() || "（空）");

  const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
  console.log(`\n=== 收下 ${changes.length} 条 ===`);
  for (const c of changes) {
    console.log(`  ${c.kind} | ${c.who} | ${c.field} | ${c.from || "-"} → ${c.to}`);
  }
  console.log(`\n=== 丢弃 ${rejected.length} 条 ===`);
  for (const r of rejected) console.log(`  [${r.reason}] ${r.line}`);

  const out = applyFactionChanges({ cards, changes, round: 12 });
  console.log(`\n=== 落到势力卡 ${out.applied.length} 条 ===`);
  for (const c of out.cards) {
    console.log(`  【${c.title}】${c.reviewStatus === "pending" ? "（待审，未进提示词）" : ""}`);
    for (const line of String(c.content).split("\n")) console.log(`    ${line}`);
  }
  console.log(`\n=== 仍装不下的 ${out.overflow.length} 条（进章纲）===`);
  for (const c of out.overflow) console.log(`  ${c.who} · ${c.field} → ${c.to}`);

  process.exit(0);
}

main().catch((e) => {
  console.error("验证失败：", e);
  process.exit(1);
});

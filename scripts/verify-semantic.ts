/**
 * 语义层只读验证（2026-11-30）。
 *
 * 目的：单测只能证明「解析器认得格式」，证明不了「模型会按格式吐」。
 * 这里真调一次模型，喂一段含变化的正文，看：
 *   ① 它到底吐不吐 CHANGE 行；
 *   ② 吐出来的能不能过三道闸；
 *   ③ 哪几条被丢了、为什么。
 *
 * **只读**：不写任何数据库、不改存档。跑完即弃。
 *
 * 用法：node_modules/.bin/tsx scripts/verify-semantic.ts
 */
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import { buildSemanticPrompt, parseSemanticChanges, type SemanticScope } from "../src/core/game/narrative/semantic";

const narrative = `火光烧了整夜。天亮时，渡口只剩焦木，河面上漂着一层黑灰。
他站在坡上看了很久，把刀从鞘里抽出来，埋进土里。
"往后我姓陈。"他对身后的人说。`;

const scope: SemanticScope = {
  people: ["沈观澜", "林舟"],
  places: ["临江渡", "虞城"],
  items: ["铜牌"],
  factions: [],
};

async function main() {
  console.log("=== 正文 ===");
  console.log(narrative.trim());
  console.log("\n=== 已知实体 ===");
  console.log(JSON.stringify(scope, null, 0));

  const config = await getEffectiveConfig();
  const client = createLLMClient(config) as any;
  console.log("\n=== 模型 ===", config.writerModel);

  const t0 = Date.now();
  const answer = await client.chat({
    model: config.writerModel,
    messages: [
      { role: "system", content: buildSemanticPrompt(scope) },
      { role: "user", content: `正文：\n${narrative}` },
    ],
    temperature: 0,
    maxTokens: 500,
    role: "writer",
  });
  const raw = typeof answer?.content === "string" ? answer.content : "";
  console.log(`\n=== 原始输出（${Date.now() - t0}ms）===`);
  console.log(raw.trim() || "（空）");

  const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
  console.log(`\n=== 收下 ${changes.length} 条 ===`);
  for (const c of changes) {
    console.log(`  ${c.kind} | ${c.who} | ${c.field} | ${c.from || "-"} → ${c.to}  ｜依据：${c.evidence}`);
  }
  console.log(`\n=== 丢弃 ${rejected.length} 条 ===`);
  for (const r of rejected) console.log(`  [${r.reason}] ${r.line}`);

  const places = changes.filter((c) => c.kind === "place");
  console.log(`\n=== 会落到地点账的 ${places.length} 条 ===`);
  for (const c of places) console.log(`  ${c.who} → ${c.to}`);

  process.exit(0);
}

main().catch((e) => {
  console.error("验证失败：", e);
  process.exit(1);
});

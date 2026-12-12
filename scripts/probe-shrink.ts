/**
 * 弱依据自审收窄探针（2026-12-03）。
 *
 * 验证的问题：一条「原文只支撑一半」的设定，能不能**被 AI 自己改成真的**
 * （而不是被丢掉，也不是标出来等人审——产品里没人审）。
 *
 * 跑法：
 *   "/c/Program Files/nodejs/node.exe" node_modules/tsx/dist/cli.mjs scripts/probe-shrink.ts
 */
import { getSettings } from "../src/lib/llm";
import { buildGroundIndex, buildShrinkPrompt, judgeEntry, mergeShrunk } from "../src/lib/import/grounding";
import { callStableJson, checkWorldEntries } from "../src/lib/import/stable-json";

const SOURCE = `铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。沈砚蹲在炉边拉风箱，火舌一寸寸舔上铁坯。
“沈砚，镇水司的人又来了。”阿箬从巷口跑进来，“这回带了黑铁令，说要封你的炉。”
赵屠从巷子另一头踱过来：“镇水司要的是这炉，不是你这条命。”
灰江的水从巷尾漫上来，腥气混着煤烟。黑铁令一旦贴上炉门，铁砧巷就不再姓沈了。
黑铁令是块巴掌大的铁牌，牌面上铸着一条盘起来的江蛟。领头的司吏说，三日之内把炉交出来。
阿箬说：“他们不敢明着杀你，是因为灰江的堤还要你修。可堤一修完，你就没用了。”`;

/** 真依据之外掺了数字/关系/因果，目标是落在 weak 而不是 fabricated */
const WEAK = [
  {
    title: "镇水司",
    content: "能带黑铁令上门封炉的衙门，司吏领头办事，也管灰江的堤；掌印官姓周，手下有三百水勇，下设十二水寨。",
  },
  {
    title: "铁砧巷",
    content: "灰江东岸的巷子，巷口有一家铁匠铺，炉子三年没灭过；共七十三户人家，每年向镇水司纳铁三千斤。",
  },
  {
    title: "灰江",
    content: "铁砧巷东边的江，水从巷尾漫上来，腥气混着煤烟，堤还要沈砚修；三年前发过大水，淹没了两岸的田。",
  },
];

async function main() {
  const cfg = await getSettings();
  const idx = buildGroundIndex(SOURCE);

  console.log("── 收窄前 ──");
  const weakOnly: typeof WEAK = [];
  for (const w of WEAK) {
    const g = judgeEntry(w, idx);
    console.log(`${w.title}｜${g.verdict}｜覆盖 ${Math.round(g.claim.informative * 100)}%｜${w.content.length} 字`);
    if (g.verdict === "weak") weakOnly.push(w);
  }
  if (weakOnly.length === 0) {
    console.log("✗ 没有 weak 条目；本探针只验证自审收窄，fabricated 应直接剔除。请调整样本。");
    return;
  }

  const prompt = buildShrinkPrompt({
    weak: weakOnly.map((w) => ({ ...w, why: judgeEntry(w, idx).why })),
    evidence: SOURCE,
  });

  const run = await callStableJson({
    call: async ({ temperature }) => {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({
          model: cfg.model,
          temperature,
          messages: [
            { role: "system", content: "你是一部中文长篇小说的结构分析师。只输出 JSON，不输出多余文本。" },
            { role: "user", content: prompt },
          ],
        }),
      });
      if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const data = (await res.json()) as { choices: { message: { content: string } }[] };
      const text = data.choices[0]?.message?.content ?? "{}";
      const m = text.match(/\{[\s\S]*\}/);
      return JSON.parse(m ? m[0] : "{}");
    },
    validate: checkWorldEntries,
    attempts: 1,
  });

  if (!run.ok) {
    console.log("✗ 收窄调用失败：", run.reasons);
    return;
  }

  const base = weakOnly.map((w) => ({ title: w.title, content: w.content }));
  const r = mergeShrunk(
    base,
    run.value.map((e) => ({ title: e.title, content: e.content })),
  );

  console.log(`\n── 模型原始返回 ${run.value.length} 条 ──`);
  for (const e of run.value) console.log(`${e.title}｜${e.content}`);

  console.log(`\n── 收窄后（${r.rewritten} 条改过，${r.shrunk} 条写短，${r.rejected} 条被拒）──`);
  for (const e of r.merged) {
    const g = judgeEntry(e, idx);
    console.log(`${e.title}｜${g.verdict}｜覆盖 ${Math.round(g.claim.informative * 100)}%｜${e.content.length} 字`);
    console.log(`  ${e.content}`);
  }
}

void main();

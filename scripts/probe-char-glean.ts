/**
 * 角色补漏定点探针（2026-12-03）。
 *
 * 为什么单独写：probe-refine 真跑时模型把关系写全了，`charGleaned` 是空数组——
 * 分支没被触发等于没验证。这里直接构造「模型偷懒的那种档案」（关系 1 条、台词 0 句），
 * 让提示词只对真实证据跑一次补漏，看它能不能真补出原文里有、档案里没有的关系与原话。
 *
 * 跑法：
 *   "/c/Program Files/nodejs/node.exe" node_modules/tsx/dist/cli.mjs scripts/probe-char-glean.ts
 */
import { getSettings } from "../src/lib/llm";
import { gatherCharacterEvidence } from "../src/lib/import/evidence";
import { buildCharacterGleanPrompt, mergeCharacterGlean, shouldGleanCharacter } from "../src/lib/import/glean";
import { callStableJson, checkCharacterGlean } from "../src/lib/import/stable-json";

const CHAPTERS = [
  {
    title: "第一章 铁砧巷",
    content: `　　铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。沈砚蹲在炉边拉风箱，火舌一寸寸舔上铁坯，他手腕上的旧疤在光里泛红。
　　“沈砚，镇水司的人又来了。”阿箬从巷口跑进来，裙角沾着泥，“这回带了黑铁令，说要封你的炉。”
　　沈砚没抬头，风箱的节奏也没变：“封炉，得先问我这锤答不答应。”
　　赵屠从巷子另一头踱过来，腰上挂着屠刀，皮围裙上全是干了的血印：“小沈，识相点。镇水司要的是这炉，不是你这条命。”
　　“赵叔，”沈砚站起来，把铁锤横在膝上，“三年前你也是这么劝我爹的。”
　　赵屠的脸抽了一下，没接话。`,
  },
  {
    title: "第二章 黑铁令",
    content: `　　黑铁令是块巴掌大的铁牌，牌面上铸着一条盘起来的江蛟。镇水司的人把它按在炉门上，铁与铁碰出一声闷响。
　　“沈砚，你有三日。”领头的司吏说，“三日之内把炉交出来，镇水司保你在衙里做个铁作。”
　　阿箬在门后攥着衣角：“他们不敢明着杀你，是因为灰江的堤还要你修。可堤一修完，你就没用了。”
　　沈砚把黑铁令揭下来，翻过来，牌背刻着一个小小的“监”字。“这不是镇水司的令。”他说，“镇水司的铁牌，背面刻的是‘水’。这块是监造司的。”
　　阿箬愣住：“监造司？那不是管漕运的衙门？”
　　“管漕运，也管铸钱。”沈砚把铁牌丢进炉里。`,
  },
];

/** 模拟「模型偷懒」的首轮档案：关系只写一条、台词一句没引 */
const FIRST = {
  relationships: [{ name: "赵屠", relation: "邻居", note: "" }],
  dialogueStyle: { description: "话少，声音平", examples: [] },
};

async function main() {
  const cfg = await getSettings();
  const evidence = gatherCharacterEvidence(CHAPTERS, "沈砚");
  console.log(`证据 ${evidence.length} 字；缺角判定：${shouldGleanCharacter(FIRST) ? "需要补漏" : "不需要"}`);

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
            {
              role: "user",
              content: buildCharacterGleanPrompt({
                name: "沈砚",
                existingRelations: FIRST.relationships.map((r) => r.name),
                existingExamples: FIRST.dialogueStyle.examples.length,
                evidence,
              }),
            },
          ],
        }),
      });
      if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const data = (await res.json()) as { choices: { message: { content: string } }[] };
      const text = data.choices[0]?.message?.content ?? "{}";
      const m = text.match(/\{[\s\S]*\}/);
      return JSON.parse(m ? m[0] : "{}");
    },
    validate: checkCharacterGlean,
    attempts: 1,
  });

  if (!run.ok) {
    console.log("✗ 补漏调用失败：", run.reasons);
    return;
  }

  const m = mergeCharacterGlean(FIRST, run.value);
  console.log(`\n补到：+${m.addedRel} 关系 / +${m.addedExample} 台词`);
  console.log("关系：");
  for (const r of m.merged.relationships) console.log(`  · ${r.name}｜${r.relation}｜${r.note}`);
  console.log("原话：");
  for (const e of m.merged.dialogueStyle.examples) console.log(`  · ${e}`);
  console.log(`\n主体字段是否被动过：${Object.keys(m.merged).sort().join(",") === "dialogueStyle,relationships" ? "没有（只回关系与台词）" : "被动了"}`);
}

void main();

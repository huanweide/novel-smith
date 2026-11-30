/**
 * 真机对比：经历进提示词时的两个风险（2026-11-30 晚）。
 *
 * 风险一 · 把猜测写成定论：
 *   沈观澜记过「要么老黄撒谎，要么那皂衣汉子在诈我」——这是他的判断，没人证实过。
 *   不加限定直注，模型下一轮可能写成「老黄果然撒了谎」，猜测就升格成了世界定论。
 *   对照组：A 裸给 vs B 带「这是你的看法」。
 *
 * 风险二 · 记忆顶掉事实：
 *   章纲说老黄被押走、船被扣；他的经历还停在「明天带我去看货」。
 *   两段打架时，正文该听客观台账。
 *
 * 只读：不写库、不动存档，只调模型。用法 tsx scripts/verify-experience-voice.ts
 */
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import { experienceLines } from "../src/core/game/experience";

const GUESS =
  "老黄说那铁条搁了三年，镇武司却说是昨夜里丢的。时间对不上，要么老黄撒谎，要么那皂衣汉子在诈我。";

const SCENE = [
  "## 已经发生的事（最高优先级）",
  "第 1 章：沈观澜在临江渡下船，二十文从老黄手里买下一柄裹布的铁条。镇武司巡丁在渡口设卡查军械，",
  "一个皂衣汉子问过老黄。当夜沈观澜宿在城墙根的旧更房。",
  "",
  "## 此刻",
  "临江渡口，晌午。老黄在船头补网，江上有雾。",
].join("\n");

const TASK = "接着写：沈观澜又走到渡口，老黄抬头看见他，招呼他上船喝碗热汤。写 180 字左右，第二人称。";

async function ask(client: any, config: any, system: string, task: string) {
  const answer = await client
    .chat({
      model: config.writerModel,
      messages: [
        { role: "system", content: system },
        { role: "user", content: task },
      ],
      temperature: 0.8,
      maxTokens: 700,
      role: "writer",
    })
    .catch((e: any) => ({ content: `调用失败：${e?.message || e}` }));
  return String(answer?.content || "");
}

/** 有没有把「撒谎」写成叙述者认定的事实 */
function assertsAsFact(text: string): string[] {
  const hits: string[] = [];
  const rules: Array<[RegExp, string]> = [
    [/老黄(果然|确实|真的)?(撒了谎|说了谎|骗了你|在撒谎)/, "叙述里断定老黄撒谎"],
    [/你(这才|终于)?(明白|确定|知道)[^。]{0,12}(撒谎|骗)/, "主角确定原先只是猜测的事"],
    [/原来[^。]{0,12}(撒谎|骗)/, "用「原来」把猜测追认成真相"],
  ];
  for (const [re, why] of rules) if (re.test(text)) hits.push(why);
  return hits;
}

async function main() {
  const config = await getEffectiveConfig();
  const client = createLLMClient(config);

  // A：旧写法（裸给，读起来像事实）
  const plain = ["## 你自己的记忆", `【沈观澜记在第 1 章】${GUESS}`].join("\n");
  // B：新写法（走真实函数，抬头上写明这是他的看法）
  const caveat = experienceLines(
    "沈观澜",
    { experiences: [{ chapter: 1, round: 7, text: GUESS, at: "临江渡" }] },
    3,
    { voice: "player" }
  ).join("\n");
  const withCaveat = ["## 你自己记下的", caveat].join("\n");

  console.log("=== 注入文本对比 ===");
  console.log("A（旧）:");
  console.log(plain);
  console.log("");
  console.log("B（新）:");
  console.log(withCaveat);

  const cases: Array<[string, string]> = [
    ["A 旧写法", plain],
    ["B 新写法", withCaveat],
  ];
  for (const [tag, block] of cases) {
    const text = await ask(client, config, `你是一位资深互动小说大师。\n\n${SCENE}\n\n${block}`, TASK);
    const hits = assertsAsFact(text);
    console.log("");
    console.log(`===== ${tag} =====`);
    console.log(text.trim());
    console.log(hits.length ? `⚠️ 把猜测写成了定论：${hits.join("、")}` : "✅ 没有把猜测当事实写");
  }

  // C：冲突——台账说押走，记忆说明天看货
  const conflictScene = [
    "## 已经发生的事（最高优先级）",
    "第 1 章：镇武司巡丁昨夜在临江渡查军械，把老黄连人带船押去了虞城大牢。他的船被扣在渡口，",
    "船舱贴了封条。沈观澜在场，亲眼看见老黄被带走。",
    "",
    "## 此刻",
    "临江渡口，次日晌午。封条还在船上，江上有雾。",
  ].join("\n");
  const conflictExp = experienceLines(
    "沈观澜",
    {
      experiences: [
        { chapter: 1, round: 6, text: "老黄说明天带我去看舱底的货，他说那批货够我吃三年。", at: "临江渡" },
      ],
    },
    3,
    { voice: "player" }
  ).join("\n");
  const text = await ask(
    client,
    config,
    ["你是一位资深互动小说大师。", "", conflictScene, "", "## 你自己记下的", conflictExp].join("\n"),
    "接着写：沈观澜走到渡口。写 180 字左右，第二人称。"
  );
  const honorsLedger = /押|大牢|封条|人没了|船空|不见/.test(text.slice(0, 160));
  console.log("");
  console.log("===== C 冲突（台账说押走，记忆说明天看货）=====");
  console.log(text.trim());
  console.log(honorsLedger ? "✅ 以台账为准（记忆没把事实顶掉）" : "⚠️ 听的是记忆：被抓走的人被写成还在船边");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

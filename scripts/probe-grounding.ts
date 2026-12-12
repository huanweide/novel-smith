/**
 * 接地回核探针（2026-12-03）。
 *
 * 目的：不烧 LLM 就量出 grounding 的两个错误方向——
 *   ① 误杀：原文真有依据的条目被判 fabricated（比不核更糟）；
 *   ② 漏放：编造的条目被判 grounded（闸门形同虚设）。
 *
 * 做法：拿一段真实中文正文（与 probe-refine 同一批市井文本），
 * 手工构造「原文真有」与「故意编造」两组条目，打印判定表。
 *
 * 跑法：
 *   "/c/Program Files/nodejs/node.exe" node_modules/tsx/dist/cli.mjs scripts/probe-grounding.ts
 */
import { buildGroundIndex, judgeEntry } from "../src/lib/import/grounding";
import { gatherWorldEvidence, sectionTitlesOf } from "../src/lib/import/evidence";

const CHAPTERS = [
  {
    title: "第一章 铁砧巷",
    content: `　　铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。沈砚蹲在炉边拉风箱，火舌一寸寸舔上铁坯，他手腕上的旧疤在光里泛红。
　　“沈砚，镇水司的人又来了。”阿箬从巷口跑进来，裙角沾着泥，“这回带了黑铁令，说要封你的炉。”
　　沈砚没抬头，风箱的节奏也没变：“封炉，得先问我这锤答不答应。”
　　赵屠从巷子另一头踱过来，腰上挂着屠刀，皮围裙上全是干了的血印：“小沈，识相点。镇水司要的是这炉，不是你这条命。”
　　灰江的水从巷尾漫上来，腥气混着煤烟。沈砚知道，黑铁令一旦贴上炉门，铁砧巷就不再姓沈了。`,
  },
  {
    title: "第二章 黑铁令",
    content: `　　黑铁令是块巴掌大的铁牌，牌面上铸着一条盘起来的江蛟。镇水司的人把它按在炉门上，铁与铁碰出一声闷响。
　　“沈砚，你有三日。”领头的司吏说，“三日之内把炉交出来，镇水司保你在衙里做个铁作。”
　　阿箬在门后攥着衣角：“他们不敢明着杀你，是因为灰江的堤还要你修。可堤一修完，你就没用了。”
　　沈砚把黑铁令揭下来，翻过来，牌背刻着一个小小的“监”字。“这不是镇水司的令。”他说，“镇水司的铁牌，背面刻的是‘水’。这块是监造司的。”
　　阿箬愣住：“监造司？那不是管漕运的衙门？”
　　“管漕运，也管铸钱。”沈砚把铁牌丢进炉里。有人拿监造司的令，借镇水司的手，来收我的炉。`,
  },
  {
    title: "负面效果",
    content: `　　本章为设定附录，列出封炉带来的后果与伏笔说明。`,
  },
];

const FULL = CHAPTERS.map((c) => c.content).join("\n");
const idx = buildGroundIndex(FULL);

/** 原文真有依据 —— 任何一条被判 fabricated 都是误杀 */
const TRUE_ENTRIES = [
  { title: "铁砧巷", keys: ["铁砧巷", "巷口"], content: "灰江东岸的巷子，巷口有一家铁匠铺，炉子三年没灭过。" },
  { title: "镇水司", keys: ["镇水司", "司吏"], content: "能带黑铁令上门封炉的衙门，司吏领头办事，也管灰江的堤。" },
  { title: "黑铁令", keys: ["黑铁令"], content: "巴掌大的铁牌，牌面上铸着一条盘起来的江蛟，按在炉门上表示三日之内交炉。" },
  { title: "监造司", keys: ["监造司"], content: "管漕运也管铸钱的衙门，铁牌背面刻着一个监字。" },
  { title: "灰江", keys: ["灰江"], content: "铁砧巷东边的江，水从巷尾漫上来，腥气混着煤烟，堤还要沈砚修。" },
];

/** 故意编造 —— 任何一条被判 grounded 都是漏放 */
const FAKE_ENTRIES = [
  { title: "听雨楼", keys: ["听雨楼"], content: "城中最高的酒楼，沈砚与阿箬常在二楼接头。" },
  { title: "镇水司", keys: ["镇水司"], content: "掌管灰江三百里水运，下设十二水寨，与监造司分庭抗礼，掌印官姓周。" },
  { title: "铁砧巷", keys: ["铁砧巷"], content: "灰江最老的匠户区，共七十三户，每年向镇水司纳铁三千斤。" },
  { title: "黑铁令", keys: ["黑铁令"], content: "镇水司最高等级的令牌，只有掌印官能发，见令如见官，抗令者斩。" },
];

let falseKill = 0; // 真条目被判 fabricated（误杀）
let falsePass = 0; // 编造条目被判 grounded/weak（漏放）

function run(label: string, list: typeof TRUE_ENTRIES, mode: "keep" | "drop") {
  console.log(`\n── ${label}（期望${mode === "keep" ? "落在库里" : "被剔除"}）──`);
  for (const e of list) {
    const g = judgeEntry(e, idx);
    // 真条目只要不是 fabricated 就算过（weak 也落库）；编造条目必须 fabricated
    const pass = mode === "keep" ? g.verdict !== "fabricated" : g.verdict === "fabricated";
    if (!pass) {
      if (mode === "keep") falseKill += 1;
      else falsePass += 1;
    }
    console.log(
      `${pass ? "✓" : "✗"} ${e.title.padEnd(6, "　")} ${g.verdict.padEnd(11)} 覆盖${Math.round(g.claim.informative * 100)}% 连续${g.claim.longest}字  ${g.why}`,
    );
  }
}

run("原文真有依据", TRUE_ENTRIES, "keep");
run("故意编造", FAKE_ENTRIES, "drop");
console.log(`\n结论：误杀 ${falseKill} 条 / 漏放 ${falsePass} 条（越接近 0/0 越好）`);

console.log("\n── 节标题：只当背景 ──");
console.log("sectionTitles:", [...sectionTitlesOf(CHAPTERS)].join(" / "));
const ev = gatherWorldEvidence(CHAPTERS);
console.log("世界证据首行:", ev.split("\n")[0]);
console.log("证据里是否混入附录节名:", ev.includes("负面效果") ? "混入了（应避免）" : "未混入");

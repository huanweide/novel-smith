/**
 * 真机探针：统一解析 → 同人卡组装 → 开局闸门 → 渐进解锁 一整条链。
 * 只读，不写库。跑法：
 *   node node_modules/tsx/dist/cli.mjs scripts/probe-unlock.ts
 */
import { buildParsedBundle } from "../src/core/parsing/unified";
import { assembleFanficCards } from "../src/lib/fanfic/cards";
import { isOpeningKnown, isRevealUnlocked } from "../src/core/parsing/reveal";

const text = [
  "第一章 角色介绍",
  "克莱恩·莫雷蒂：主角，廷根市值夜者，开局就在廷根。性格谨慎，习惯先算代价再动手。",
  "邓恩·史密斯：廷根值夜者小队队长，总是忘事但出任务可靠。",
  "奥黛丽·霍尔：鲁恩王国贵族小姐，开局位置贝克兰德，尚未与克莱恩碰面。后期成为心理炼金会评议团委员。",
  "第二章 力量体系",
  "序列0真神是后期才有的位格，开局无人知晓。非凡者靠扮演法消化魔药。",
  "第三章 势力",
  "黑夜教会是廷根的正神教会，值夜者隶属黑夜教会。廷根的廷根小队由黑夜教会供养。",
  "塔罗会由克莱恩创立，最终成为序列0诡秘之主的核心组织。",
  "塔罗会的聚会每周一次，地点在灰雾之上。",
].join("\n");

const bundle = buildParsedBundle(text);
const cards = assembleFanficCards({
  presetOn: false,
  bundle,
  // 与 /fanfic 页同一条路：三卡走 chars/lore（带 reveal 标记），bundle 只补地图/时间线/故事线
  importedCharacters: bundle.characters.map((c) => ({
    name: c.name,
    role: c.role,
    background: c.background,
    storyLine: (c as { storyLine?: string }).storyLine,
    reveal: bundle.reveal[`char:${c.name}`],
    present: bundle.reveal[`char:${c.name}`]?.knownAtStart === true,
    selected: true,
  })),
  importedLore: bundle.loreEntries.map((l) => ({
    title: l.title,
    category: l.category,
    keys: l.keys,
    content: l.content,
    reveal: bundle.reveal[`lore:${l.title}`],
    selected: true,
  })),
});

const chars = cards.filter((c) => c.kind === "character");
const world = cards.filter((c) => c.kind !== "character");
console.log(`角色池 ${chars.length} 人：${chars.map((c) => c.title).join("、")}`);
console.log(
  `世界条目 ${world.length} 条：${world.map((c) => `${c.title}${isOpeningKnown(c) ? "（开局）" : "（后期）"}`).join("、")}`,
);

const show = (label: string, round: number, recent: string) => {
  console.log(`\n── ${label}（round=${round}）──`);
  for (const c of cards) {
    const known = isOpeningKnown(c);
    const unlocked = isRevealUnlocked(c, { round, recentText: recent });
    console.log(
      `  ${unlocked ? "放行" : "封存"}  ${c.kind === "character" ? "人  " : "世界"} · ${c.title}${known ? "（开局可知）" : ""}`,
    );
  }
};

show("第 0 轮（开局，处境只有廷根）", 0, "廷根 值夜者 克莱恩·莫雷蒂");
show("第 3 轮，只提廷根", 3, "你在廷根的巷子里等邓恩");
show("第 3 轮，走进塔罗会据点", 3, "你推开塔罗会据点的门");
show("第 3 轮，到了贝克兰德并遇见奥黛丽", 3, "你到了贝克兰德，街上有人喊奥黛丽·霍尔");
show("第 12 轮，仍只在廷根", 12, "你在廷根的巷子里等邓恩");
show("第 12 轮，推门进塔罗会", 12, "你推开塔罗会据点的门");

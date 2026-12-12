import type { GameEntity } from "./types";

/**
 * 模型没给可解析选项时的兜底（2026-12-06 QA）。
 * 旧实现固定“继续探索/观察/交谈”，在灰狼与纸鹤搜山的场景里非常出戏。
 * 这里只使用已经落库的地点/人物/物品名，不编造新角色或新任务。
 */
export function buildFallbackOptions(input: {
  narrative?: string;
  entities?: Array<Pick<GameEntity, "name" | "type"> | { name: string; type: string }>;
  place?: string;
}): Array<{ index: number; text: string }> {
  const narrative = String(input.narrative || "");
  const entities = Array.isArray(input.entities) ? input.entities : [];
  const people = entities
    .filter((e) => e.type === "character" && e.name && narrative.includes(e.name))
    .map((e) => e.name)
    .slice(0, 2);
  const place = String(input.place || "").trim();
  const items = entities
    .filter((e) => e.type === "item" && e.name && narrative.includes(e.name))
    .map((e) => e.name)
    .slice(0, 1);

  const options: string[] = [];
  if (people[0]) options.push(`留意${people[0]}的动向，先与${people[0]}周旋`);
  if (place) options.push(`在${place}附近找一处隐蔽处，观察动静`);
  if (items[0]) options.push(`检查并收好${items[0]}，再决定下一步`);
  options.push("屏住呼吸观察四周，等局势先变化");
  options.push("沿当前道路继续向前，离开这片是非之地");

  return options.slice(0, 4).map((text, i) => ({ index: i + 1, text }));
}

/**
 * 战斗收束后的选项。开战前的攻击/闪避选项此时已经作废，
 * 这里按“左方占优 / 右方占优 / 未分胜负”给四条处理后事的行动。
 */
export function buildPostBattleOptions(input: {
  left: string[];
  right: string[];
  outcome: "left" | "right" | "draw";
}): Array<{ index: number; text: string }> {
  const right = input.right[0] || "对手";
  const options = input.outcome === "left"
    ? [
        `查看${right}的伤势与反应，问清这场冲突的来由`,
        "取回被夺走的物品，清点现场与此行收获",
        "与同行者会合，立刻离开这片是非之地",
        "先找安全处处理伤口，防备余下的追兵",
      ]
    : input.outcome === "right"
      ? [
          `按住伤势，观察${right}接下来想做什么`,
          "护住随身物品，寻找脱身或求援的机会",
          "向同行者示意，准备一起撤离",
          "暂不逞强，先记住对方的招式与破绽",
        ]
      : [
          `与${right}把话说明，避免再次动手`,
          "收拾散落的物品，处理各自的伤势",
          "与同行者商量去向，尽快离开这里",
          "戒备四周，防止有人趁乱插手",
        ];
  return options.map((text, i) => ({ index: i + 1, text }));
}

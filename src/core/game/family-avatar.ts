/**
 * 孩子的阶段立绘 key。
 * 不能只用角色名：1/8/18 岁要各留一张图，否则年龄变化后会覆盖童年像。
 */
export function familyAvatarName(childId: string, stage: "child" | "youth" | "adult"): string {
  return `__family_avatar__${childId}__${stage}`;
}

export function familyStagePrompt(input: {
  name: string;
  age: number;
  stage: "child" | "youth" | "adult";
  sex: "男" | "女";
  parents?: string[];
  worldBrief?: string;
}): string {
  const stageText = input.stage === "child"
    ? `${input.age} 岁左右的幼童，脸带稚气，身形幼小`
    : input.stage === "youth"
      ? `${input.age} 岁左右的少年/少女，五官开始长开，仍带青涩`
      : `${input.age} 岁的成年人物，神态成熟，身形和五官已长定`;
  const safeSex = input.sex === "男" ? "男孩/男性" : "女孩/女性";
  return [
    `为游戏角色「${input.name}」绘制竖版 3:4 半身立绘。`,
    `${stageText}；${safeSex}，衣着得体，符合仙侠/古风世界。`,
    input.parents?.length ? `父母为 ${input.parents.join("、")}，可在眉宇间保留相似感。` : "",
    input.worldBrief ? `世界基调：${input.worldBrief.slice(0, 180)}。` : "",
    "不要露骨、不要裸体、不要性感化；不要文字、水印、边框。",
  ].filter(Boolean).join("");
}

/**
 * 立绘提示词精炼（一次轻 LLM 调用，只改提示词，不碰数据）
 *
 * 2026-11-29 从 `api/game/saga/[sagaId]/characters/avatar/route.ts` 提出来：
 * 小说侧角色卡也要画头像，两条链路必须用**同一份**精炼逻辑——
 * 各写一份，迟早出现"游戏里的立绘带背景、小说里的立绘是白底"这种漂移。
 *
 * 判据：档案里常不写"女""二十出头"，规则读不出来，模型能读出来；
 * 但任何失败都必须回退到确定性提示词，生图链路不因这一步而断。
 */
import { completeText } from "./client";

export interface PortraitSheetLike {
  name?: string;
  role?: string;
  title?: string;
  appearance?: string;
  personality?: string;
  background?: string;
  age?: string;
  gender?: string;
}

export async function refinePortraitPrompt(sheet: PortraitSheetLike, draft: string): Promise<string> {
  try {
    const facts = [
      `角色名：${sheet?.name || "未知"}`,
      `身份：${sheet?.role || "不详"}${sheet?.title ? ` · ${sheet.title}` : ""}`,
      sheet?.gender && sheet.gender !== "未知" ? `性别：${sheet.gender}` : "",
      sheet?.age && sheet.age !== "未知" ? `年龄：${sheet.age}` : "",
      `外貌：${sheet?.appearance || "档案未填，按名字与身份合理推断"}`,
      `性格：${sheet?.personality || "不详"}`,
      `背景：${(sheet?.background || "不详").slice(0, 120)}`,
    ]
      .filter(Boolean)
      .join("\n");
    const refined = await completeText(
      [
        "你是插画师的提示词作者。根据中文小说角色档案改写一句中文人物立绘提示词。",
        "五要素必须齐全且明确：①画面背景场景 ②性别与大致年龄段（档案没写也要按名字身份推断，不许含糊）③外貌 ④身份与服饰 ⑤气质神色。",
        "只输出一句提示词本身，不要解释、不要分点、不要引号，60–110 字。",
      ].join(""),
      `${facts}\n\n初稿（供参考，可改写得更准，尤其补全性别年龄与背景）：${draft}`,
      { maxTokens: 160, temperature: 0.4 },
    );
    const t = (refined || "").trim().replace(/^["「]|["」]$/g, "");
    return t.length >= 30 && t.length <= 180 ? t : draft;
  } catch {
    return draft;
  }
}

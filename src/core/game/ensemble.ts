/**
 * 叙事体制（2026-12-01）：主角制 / 群像制。
 *
 * 用户定调：「现在重点是应该也支持第三人称扮演……如果是群像故事，第三人称故事，
 * 我希望可以去设置还有兼容」。群像的重点是**多视角**——镜头可以跟任何人
 * （包括反派），不框定某一个主角的所见所想；主角死了也不该是换镜头的唯一理由。
 *
 * 兼容策略（关键）：**字段不换、语义升级**——playAsName 从「固定主角」变成
 * 「当前镜头位的人」。引擎里 32 个消费点（意图池过滤/物品归属/经历注入/好感账）
 * 全部跟着镜头位走，不需要大改：
 *   · 主角制（老本，默认）：一切照旧，换人只走死亡闸门。
 *   · 群像制：playAsName 可空、可随时换（PATCH，无闸门、不切章）；
 *     first（沉浸一人称）在群像里没有意义——按 third 演；
 *     third 而没有跟随的人时——退到 god 的群像契约（全知多线），不让模型
 *     对着空「主角」名硬写。
 */

export type NarrativeMode = "first" | "third" | "god";

/**
 * 算出**本轮真正生效**的叙事档位。
 *
 * @param mode      本上选的档位（沉浸/小说/上帝）
 * @param ensemble  是否群像制
 * @param playAsName 当前镜头位的人（可空）
 *
 * 映射表：
 *   主角制        → 原样（first/third/god 都照旧）
 *   群像 + first  → third（沉浸一人称在群像里没有"此身"可代入）
 *   群像 + third  → 有跟随的人 → third；没有 → god（全知群像兜底）
 *   群像 + god    → god
 */
export function effectiveNarrativeMode(
  mode: NarrativeMode | undefined,
  ensemble: boolean | undefined,
  playAsName: string | null | undefined,
): NarrativeMode {
  const raw = mode || "first";
  if (!ensemble) return raw;
  // 群像里 first（一人称沉浸）没有「此身」可代入——按小说镜头演
  const m: NarrativeMode = raw === "first" ? "third" : raw;
  // 小说镜头而没有人可跟随 → 全知群像兜底，不许对着空「主角」名硬写
  if (m === "third" && !(playAsName || "").trim()) return "god";
  return m;
}

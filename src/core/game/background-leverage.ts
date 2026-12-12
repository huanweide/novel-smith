/**
 * 角色卡 → 事实摘要（2026-12-05 重写）
 *
 * 曾经这里有一层正则身份分档（皇室/高层/平民）并直接给成功率加减与上下限。
 * 用户否决了这种做法：
 *   「它不能是一种简单的函数，而是要由大语言模型 Agent 去判断这个整体事件。
 *     在推进它的成功率时，就应该去考虑这个事件到底是什么事件。」
 *   「我要是外星人去偷窃地球行不行？你能检测出来吗？」
 *
 * 正则永远列不全身份与设定（外星人、器灵、龙裔、AI、借尸还魂……），
 * 分类还会把「皇子去偷钱袋」这种身份帮不上忙的事件算错。
 * 所以判断权全部交还检定官（roll-arbiter 的一次 LLM 调用）：
 * 它读完整档案 + 行动 + 情境，自己判断事件性质与身份是否用得上。
 *
 * 这个文件只负责**把角色卡整理成可读的事实**，不参与任何判断。
 */

/** 角色卡 → 给检定官看的一段硬事实摘要（身份/称号/势力/境界/背景/本事/兵刃/招式/伤势/体力/精神） */
export function sheetBrief(s: any): string {
  if (!s) return "";
  return [
    s.role ? `身份：${s.role}` : "",
    s.title ? `称号：${s.title}` : "",
    s.faction ? `势力：${s.faction}` : "",
    s.realm ? `境界/修为：${s.realm}` : "",
    s.background ? `背景：${String(s.background).slice(0, 260)}` : "",
    Array.isArray(s.abilities) && s.abilities.length ? `本事：${s.abilities.slice(0, 8).join("、")}` : "",
    Array.isArray(s.weapons) && s.weapons.length ? `兵刃：${s.weapons.slice(0, 8).join("、")}` : "",
    Array.isArray(s.moves) && s.moves.length ? `招式：${s.moves.slice(0, 10).join("、")}` : "",
    s.status?.injury ? `伤势：${s.status.injury}` : "",
    typeof s.status?.hp === "number" ? `体力：${s.status.hp}/100` : "",
    typeof s.status?.spirit === "number" ? `精神：${s.status.spirit}/100` : "",
  ].filter(Boolean).join("；");
}

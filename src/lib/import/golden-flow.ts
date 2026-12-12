/**
 * 导入检测「黄金逻辑」—— 从 2026-12-02 真机链路沉淀的纯规则（零 LLM / 零 IO / 可单测）。
 *
 * 为什么沉淀成一份：小说工作区与游戏模式都要「导入 → 检测 → 合并 → 填表」，
 * 以前两边各写各的判定，结果同一个文本在小说里走「自动检测」、在游戏里走「快速导入」。
 * 这里只放判据与合并策略，不涉及任何网络或数据库；UI 只消费结果。
 *
 * 三条判据：
 *   1. 文本类型：章节标记 ≥2 → 书稿；编号人名 ≥2 → 角色清单；设定提示词 → 设定文本；兜底书稿。
 *   2. 合并：按名字归一化比对，已有且非空的内容一律保留（作者的文字不许被检测覆盖），
 *      只补空白与新增——这与「再次填表」的幂等策略同源。
 *   3. 摘要：检测出什么、新增什么、跳过什么，必须能逐条展示，不能只给一个「成功」。
 */

export type ImportKind = "manuscript" | "roster" | "settings";

const CHAPTER_RE = /第[0-9一二三四五六七八九十百千零两]+[章节回卷]/g;
const ROSTER_RE = /^\s*\d+[.、．,，]\s*[\u4e00-\u9fa5]{2,4}\s*(?:[:：\-\s]|$)/gm;
const SETTING_HINT_RE = /世界观|角色卡|人物设定|设定集|设定文本|势力|功法|境界体系|金手指/;

/** 判断粘贴文本属于哪一类导入（决定默认入口，用户仍可手动改） */
export function detectImportKind(text: string): ImportKind {
  if (!text || typeof text !== "string") return "manuscript";
  const chapters = text.match(CHAPTER_RE)?.length ?? 0;
  if (chapters >= 2) return "manuscript";
  const roster = text.match(ROSTER_RE)?.length ?? 0;
  if (roster >= 2) return "roster";
  if (SETTING_HINT_RE.test(text)) return "settings";
  return "manuscript"; // 兜底按正文处理：宁可多走一次 LLM，也别把正文当设定丢掉
}

/** 名字归一化：去空白与常见标点，大小写无关（中英混排时有用） */
export function normalizeAssetName(name: string): string {
  return (name ?? "").replace(/[\s，,。.、·:：；;「」“”'"]/g, "").toLowerCase();
}

export interface MergeResult<T> {
  /** 真正新增的条目 */
  added: T[];
  /** 已存在（内容受保护）被跳过的名字 */
  skipped: string[];
}

/**
 * 合并检测结果与已有资产：已有内容不覆盖，只新增缺失项。
 * 「中途加角色 / 加设定 / 补充设定」都走这一条，保证重复检测不会把作者手改冲掉。
 */
export function mergeAssets<T extends { name: string }>(existing: T[], incoming: T[]): MergeResult<T> {
  const seen = new Set((existing ?? []).map((x) => normalizeAssetName(x.name)).filter(Boolean));
  const added: T[] = [];
  const skipped: string[] = [];
  for (const item of incoming ?? []) {
    const key = normalizeAssetName(item.name);
    if (!key || seen.has(key)) {
      skipped.push(item.name);
      continue;
    }
    seen.add(key);
    added.push(item);
  }
  return { added, skipped };
}

export interface ImportChecklist {
  kind: ImportKind;
  chapterCount: number;
  rosterCount: number;
  /** 已有资产里被这次文本命中、可补充的空项数量 */
  namedExisting: number;
}

/** 给 UI 的摘要：让用户一眼看到「这次会导入什么」，而不是只有一个成功提示 */
export function buildImportChecklist(text: string, existingNames: string[]): ImportChecklist {
  const kind = detectImportKind(text);
  const rosterNames = (text.match(ROSTER_RE) ?? [])
    .map((line) => line.replace(/^\s*\d+[.、．,，]\s*/, "").trim())
    .filter(Boolean);
  const normalizedExisting = new Set(existingNames.map(normalizeAssetName));
  return {
    kind,
    chapterCount: text.match(CHAPTER_RE)?.length ?? 0,
    rosterCount: rosterNames.length,
    namedExisting: rosterNames.filter((n) => normalizedExisting.has(normalizeAssetName(n))).length,
  };
}

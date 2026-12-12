/**
 * 导入提炼 → 建草稿卡的唯一入口（深模块）。
 *
 * 为什么要有它：2026-12-12 的架构测绘发现，「extractAssets → summarizeAssets → seedAssets」
 * 这段在两条路上各写了一遍，而且第二遍（/api/import/novel/assets，用户手动重跑提炼）
 * **漏传了 chapters** —— seedAssets 拿不到正文就只能建空壳卡，
 * 「按世界观补人」在重跑这条路上静默失效，界面也看不出错。
 *
 * 现在两条路都走这里：口径只有一处（提及门槛、是否带正文），
 * 想改「提炼完到底建什么卡」只改这个文件。
 */
import { extractAssets, summarizeAssets, type ExtractedAssets } from "./extract-assets";
import { seedAssets, type SeedAssetsResult } from "./seed-assets";
import type { ParsedChapter } from "./types";

/** 短篇的判定线：少于这么多章按短篇放宽（三章样章里名字常常只出现两三次） */
export const SHORT_NOVEL_CHAPTERS = 20;

/**
 * 人物提及门槛：短篇 2 次、长书 5 次。
 * 三处调用点此前各写一遍三元表达式，改一处忘两处就等于没改。
 */
export function minCharacterMentionsFor(chapterCount: number): number {
  return chapterCount < SHORT_NOVEL_CHAPTERS ? 2 : 5;
}

export interface ExtractSeedOptions {
  projectId: string;
  /** 导入来源节点 id，写进角色卡 background 作为溯源 */
  importSourceKey?: string | null;
  /** 只预览不建卡（/api/import/novel/assets 的 dryRun） */
  dryRun?: boolean;
  /** 覆盖默认提及门槛（后台任务想更宽松时用） */
  minCharacterMentions?: number;
  maxCharacters?: number;
  maxLore?: number;
}

export interface ExtractSeedResult {
  preview: ReturnType<typeof summarizeAssets>;
  assets: ExtractedAssets;
  /** dryRun 时为 null */
  seeded: SeedAssetsResult | null;
}

/**
 * 提炼正文 → 生成 pending 草稿卡。
 *
 * 关键不变量：**chapters 一定要传给 seedAssets**。
 * 没有正文，「按世界观补人」只能建空壳；宁可这里多传一份引用，也不要在调用方各写一遍。
 */
export async function extractAndSeedAssets(
  chapters: ParsedChapter[],
  options: ExtractSeedOptions,
): Promise<ExtractSeedResult> {
  const assets = extractAssets(chapters, {
    minCharacterMentions: options.minCharacterMentions ?? minCharacterMentionsFor(chapters.length),
    ...(options.maxCharacters ? { maxCharacters: options.maxCharacters } : {}),
    ...(options.maxLore ? { maxLore: options.maxLore } : {}),
  });
  const preview = summarizeAssets(assets);

  if (options.dryRun) {
    return { preview, assets, seeded: null };
  }

  const seeded = await seedAssets({
    projectId: options.projectId,
    assets,
    importSourceKey: options.importSourceKey ?? null,
    chapters,
  });
  return { preview, assets, seeded };
}

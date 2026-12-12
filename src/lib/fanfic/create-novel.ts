/**
 * 同人 → 小说模式（2026-12-02）
 *
 * 复用现有两条已验证的链路，不新写后端：
 *   ① POST /api/explore/create    —— 建项目 + 全局提示词 + 风格卡 + 默认写作规则
 *   ② POST /api/explore/adopt-batch —— 角色卡 / 世界书按「求同存异」合并落库
 *
 * 之所以不把卡片塞进 ① 的 adopted：那条路会把人物也写成世界书词条
 * （stepToCategory(protagonist) = custom），小说模式里就变成"有词条没角色卡"。
 * 拆开走 ②，角色进角色卡、其余进世界书，与工作台导入同一套合并逻辑。
 */
import { DEFAULT_BUILD_CONFIG, type BuildConfig } from "@/core/explore/types";
import { FANFIC_DEFAULT_OPENING } from "@/core/game/fanfic-preset";
import type { AdoptedItem } from "@/core/explore/types";
import { splitCardsForNovel } from "./cards";

export interface CreateFanficNovelOptions {
  config: BuildConfig;
  cards: AdoptedItem[];
  /** 开局节点：写进第一章大纲，进工作台第一眼就知道从哪开始 */
  openingNode?: string;
  /** 故事方向：作为项目简介与第一章大纲的补充 */
  direction?: string;
}

export interface FanficNovelResult {
  ok: boolean;
  projectId?: string;
  error?: string;
}

/** 同人设定 → 小说项目的构建配置（页面只收集它关心的几项） */
export function buildFanficConfig(input: {
  title: string;
  playAs: string;
  direction: string;
  presetOn: boolean;
  customRoles?: Array<{ name: string; description: string }>;
}): BuildConfig {
  const customs = (input.customRoles ?? []).filter((r) => r.name.trim());
  return {
    ...DEFAULT_BUILD_CONFIG,
    novelName: input.title.trim() || "同人小说",
    protagonistName: input.playAs.trim(),
    direction: input.direction.trim(),
    genre: input.presetOn ? "蒸汽奇幻" : "同人",
    powerSystem: input.presetOn ? "序列途径（22 条途径，序列 9→1，扮演法消化魔药）" : "",
    goldenFinger: customs.map((c) => `${c.name}：${c.description}`).join("\n").slice(0, 500),
    forceOriginalNames: true,
    autoGenerateStoryline: true,
    autoConstructNewMain: true,
    stitchPace: "steady",
    storylineStyle: "creative",
    storylineAutomation: "auto",
  };
}

/**
 * 开局节点 → 第一章大纲（纯函数，可单测）。
 * 留空也必须产出一章：不填就是「第一章时间线」——否则写作台进去是空的。
 */
export function buildOpeningOutline(openingNode?: string, direction?: string): string {
  const raw = openingNode?.trim() || FANFIC_DEFAULT_OPENING;
  // 描述性文字里的「第N章」会被建项目的大纲解析当成新章标记（真机实锤：
  // 默认开局生成出「第一章」空壳 + 「第一章：时间线…」两章）。这里去掉行首章号，
  // 其余「第N章」在「第」后加空格，使其不再命中标记正则。
  const cleaned = raw
    .replace(/^第\s*[0-9一二三四五六七八九十百千零两]+\s*章\s*[:：]?\s*/, "")
    .replace(/^[·、，,。:：\s]+/, "")
    .replace(/第(?=\s*[0-9一二三四五六七八九十百千零两]+\s*章)/g, "第 ");
  const head = `第一章：${cleaned || "开篇"}。原作脉络仅作参照，主角的行动可以提前、阻止或彻底改变后续走向。`;
  return direction?.trim() ? `${head}\n方向：${direction.trim()}` : head;
}

export async function createFanficNovel(opts: CreateFanficNovelOptions): Promise<FanficNovelResult> {
  try {
    const { characters, loreEntries } = splitCardsForNovel(opts.cards, opts.config.protagonistName);

    // 开局节点 → 第一章大纲（留空 = 第一章时间线，保证写作台里有第一章可写）
    const outlineSource = buildOpeningOutline(opts.openingNode, opts.direction);

    const createRes = await fetch("/api/explore/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: opts.config,
        adopted: [],
        mode: "direct",
        rawOutlineText: outlineSource,
      }),
    });
    const createData = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !createData?.projectId) {
      return { ok: false, error: createData?.error || `建项目失败（HTTP ${createRes.status}）` };
    }
    const projectId = createData.projectId as string;

    const adoptRes = await fetch("/api/explore/adopt-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        characters,
        loreEntries,
        plotOutline: opts.openingNode?.trim() || "",
      }),
    });
    const adoptData = await adoptRes.json().catch(() => ({}));
    if (!adoptRes.ok) {
      // 项目已建成、卡片没写成：如实报错并带回 projectId，用户还能进去手动补
      return {
        ok: false,
        projectId,
        error: adoptData?.error || `角色/世界书写入失败（HTTP ${adoptRes.status}）`,
      };
    }

    return { ok: true, projectId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "网络错误" };
  }
}

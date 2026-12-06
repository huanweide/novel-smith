/**
 * 叙事账本 → 提示词上下文
 *
 * 抄 `src/core/pipeline/outline-context.ts:formatStorylines` 的信息结构：
 *   【剧情线：X】（主线/支线）→ 三要素/七要素 → 线索集 → 时间轴（先发生 → 后导致）
 * 再加上游戏本特有的：待收伏笔、已确认世界卡、当前 6 阶段、跨章编年。
 *
 * 为什么必须注入：只把系统画在左抽屉里，AI 写下一轮时根本不知道有这条主线、
 * 有这条没收的伏笔 —— 那就只是「展示」不是「协同」。注入后，AI 会在合适时机
 * 让伏笔自然结果、让故事线继续长，这才接上用户要的「实时演算触发伏笔」。
 *
 * 三条克制：
 *   · 只写**已发生**与**待收束**，不写「接下来应该发生什么」（不派任务）；
 *   · 未确认的世界卡不注入（待审闸门，防止 AI 随口名词变成设定）；
 *   · 有体量上限，超过就截断——提示词是有限预算。
 */

import { WORLD_CATEGORY_LABELS } from "@/lib/world-category-classifier";
import { formatStage, stageOf } from "./worldline";
import { computePayoffStats } from "./foreshadow";
import { selectCardsForContext } from "./worldcard";
import { aggregatedClues, computeStorylineProgress, timelineOf } from "./storyline";
import { CAUSAL_STATUS_LABEL, collectCausalItems, type CausalItem } from "./causal-view";
import type { CausalitySeed } from "../types";
import type { NarrativeLedger, SagaStoryline } from "./types";
import { formatHistoryForPrompt, selectHistoryForPrompt } from "../world-history";

function fmtLine(line: SagaStoryline, storylines: SagaStoryline[]): string {
  const typeLabel = line.type === "main" ? "主线" : "支线";
  const out: string[] = [`【剧情线：${line.title}】（${typeLabel}）`];
  if (line.description) out.push(`  简述：${line.description}`);
  // 涉及人物（2026-11-29）：这条线到底牵扯谁——不写就没人在正文里认得出来
  if (line.cast?.length) out.push(`  涉及人物：${line.cast.slice(0, 6).join("、")}`);

  // 要素：只报已填的，不把空占位塞给模型
  const keys = line.type === "main"
    ? ["origin", "process", "result"]
    : ["desire", "obstacle", "action", "result", "twist", "turn", "ending"];
  const label: Record<string, string> = {
    origin: "起因", process: "经过", result: "结果",
    desire: "欲望", obstacle: "阻碍", action: "行动", twist: "意外", turn: "转折", ending: "结局",
  };
  const filled = keys
    .map((k) => ({ k, v: (line.sevenElements?.[k] || "").trim() }))
    .filter((x) => x.v);
  if (filled.length > 0) {
    out.push(`  ${line.type === "main" ? "三要素" : "七要素"}：${filled.map((x) => `${label[x.k]}=${x.v}`).join("；")}`);
  }
  if (line.type === "main") {
    const p = computeStorylineProgress(line);
    out.push(`  要素进度：${p.label}`);
  }

  const clues = aggregatedClues(storylines, line.id);
  if (clues.length > 0) {
    out.push(`  线索集：${clues.slice(-6).map((c) => `[${c.tag || "未分类"}]${c.content}`).join("；")}`);
  }

  const timeline = timelineOf(line).slice(-8);
  if (timeline.length > 0) {
    out.push(`  时间轴（已发生，先发生 → 后导致）：`);
    for (const e of timeline) {
      out.push(`    · ${e.title || e.content}${e.tag ? `（${e.tag}）` : ""}`);
    }
  }
  /**
   * 发展脉络（2026-11-29）：**还没发生**的走向，只给参考。
   * 措辞必须写死「可以偏离」——否则它就从"参考"变成了派任务，
   * 和「自由＝知道此刻能做什么，不是让玩家照着大纲走」相冲突。
   * 同样不许据此写结局：结局要由故事自己长出来。
   */
  if (line.beats?.length) {
    out.push(`  发展脉络（还没发生，只作走向参考，可以偏离；不要据此提前写结局）：`);
    out.push(`    ${line.beats.map((b) => b.title).join(" → ")}`);
  }
  return out.join("\n");
}

/** 没归线的一组（用一个不可能撞上真实 lineId 的键） */
const UNLINED = "__unlined__";

/**
 * 因果与伏笔，按故事线分组（2026-11-29）。
 *
 * 为什么要分组：原来提示词里「因果脉络」与「待收伏笔」是相邻两段、说的是同一句话，
 * 而且都不说这是哪条线的账——模型只能在任意场景随手兑现。分组后它看到的是
 * 「这条线还欠着什么」，兑现才有地方落。
 */
export function formatCausalityByLine(
  items: CausalItem[],
  storylines: SagaStoryline[],
  stats?: { payoffRate: number },
): string {
  const open = items.filter((i) => i.status !== "done" && i.status !== "void");
  const closed = items.filter((i) => i.status === "done" || i.status === "void");
  if (open.length === 0 && closed.length === 0) return "";

  const titleOf = (id: string) => storylines.find((s) => s.id === id)?.title || "";
  const groups = new Map<string, CausalItem[]>();
  for (const it of open) {
    const title = it.lineId ? titleOf(it.lineId) : "";
    const key = title || UNLINED;
    const list = groups.get(key) || [];
    list.push(it);
    groups.set(key, list);
  }

  const head = stats
    ? `## 因果与伏笔（${open.length} 条还没了，收束率 ${Math.round(stats.payoffRate * 100)}%）`
    : `## 因果与伏笔（${open.length} 条还没了）`;
  const lines: string[] = [head];
  for (const [key, list] of groups) {
    lines.push(key === UNLINED ? "【还没归到线上】" : `【线：${key}】还欠着：`);
    for (const it of list) {
      const round = it.plantedRound ? `（第${it.plantedRound}轮种下）` : "";
      lines.push(`- [${CAUSAL_STATUS_LABEL[it.status]}] 关于「${it.subject}」：${it.description}${round}`);
    }
  }
  if (open.length > 0) {
    lines.push("以上「因」尚未兑现，请在合适的剧情时机让其自然结果；不必本轮，可延后。不要生硬点破。");
  }
  if (closed.length > 0) {
    lines.push(`已经了了的（只作连贯参考，不要重提）：${closed.slice(-8).map((c) => c.subject).join("、")}`);
  }
  return lines.join("\n");
}

/** 完整上下文；账本为空时返回空串（调用方据此跳过注入，不污染 prompt） */
export function buildNarrativeContext(
  ledger: NarrativeLedger | null | undefined,
  opts: {
    chapterIndex?: number;
    totalChapters?: number;
    /** 本轮文本（玩家行动 + 最近正文）：depth≥3 的卡要在里面被提到才会注入 */
    text?: string;
    /** 世界卡注入上限（默认 14） */
    maxCards?: number;
    /**
     * 跳过世界设定段（2026-11-28）。
     * 游戏本路径已由 `worldLore` 单独注入同一批卡（见 core/game/lore-source），
     * 这里再灌一遍就是同一段设定写两次——白烧 token，还可能两处口径不一致。
     */
    skipWorldCards?: boolean;
    /**
     * 因果种子（2026-11-29）：信封里的那批原始种子。
     * 账本只存伏笔（commitments），种子在信封的另一个键里；不传就只能显示伏笔那一半，
     * 玩家在工作台记的因就漏进不了提示词。
     */
    seeds?: CausalitySeed[];
  } = {},
): string {
  if (!ledger) return "";
  const sections: string[] = [];

  const activeLines = (ledger.storylines || []).filter((s) => s.status === "active");
  if (activeLines.length > 0) {
    sections.push("## 故事线（已发生的事，不是待办任务）");
    for (const line of activeLines.slice(0, 6)) sections.push(fmtLine(line, ledger.storylines));
  }

  /**
   * 因果与伏笔（2026-11-29 合一）。
   *
   * 原来这里是「待收伏笔」一段，而 prompt 模板在它上面还挨着一段 `{causalitySection}`
   * （因果种子）——两段说的是同一句「尚未兑现，请在合适时机结果」，数据却各存一份。
   * 现在合成一段，按故事线分组：模型看到的是「这条线还欠着什么」，而不是散装清单。
   */
  const causalItems = collectCausalItems(ledger.commitments, opts.seeds, ledger.storylines);
  const causalText = formatCausalityByLine(
    causalItems,
    ledger.storylines,
    computePayoffStats(ledger.commitments),
  );
  if (causalText) sections.push(causalText);
  // 2026-11-26：不再全量灌 20 张——常驻（depth≤2）每轮都带，
  // 触发（depth≥3）只有本轮文本提到才带。选卡逻辑见 selectCardsForContext。
  // 2026-11-28：素材池整库继承后常驻条目变多（地理/势力/种族各几十条），
  // 常驻自己也要留出触发位，否则"这轮真提到的那条"永远挤不进来。
  const maxCards = opts.maxCards ?? 14;
  const cards = opts.skipWorldCards
    ? []
    : selectCardsForContext(ledger.worldCards, opts.text || "", {
        max: maxCards,
        residentMax: Math.max(3, Math.floor(maxCards * 0.65)), // 14 → 9
      });
  if (cards.length > 0) {
    // 按 15 类分组，抄 sync-global-prompt 的注入口径
    const grouped = new Map<string, string[]>();
    for (const c of cards) {
      const k = WORLD_CATEGORY_LABELS[c.category] || c.category;
      const list = grouped.get(k) || [];
      list.push(`${c.title}${c.content ? `：${c.content.slice(0, 80)}` : ""}`);
      grouped.set(k, list);
    }
    sections.push(`## 世界设定（玩家已确认 · 本轮相关 ${cards.length} 条）`);
    for (const [k, list] of grouped) sections.push(`### ${k}（${list.length}条）\n${list.join("\n")}`);
  }

  const family = ledger.family;
  if (family && (family.pregnancies.some((p) => p.status === "active") || family.children.length > 0)) {
    const lines: string[] = ["## 家室与子嗣（已发生的家庭事实，不要擅自改写年龄与亲属关系）"];
    for (const p of family.pregnancies.filter((p) => p.status === "active")) {
      lines.push(`- ${p.mother} 正怀着孩子，双亲为 ${p.parents.join(" 与 ")}；预计第 ${p.dueDay} 日前后生产。不要提前写成已经出生。`);
    }
    for (const c of family.children.slice(-12)) {
      lines.push(`- ${c.name || "尚未取名的孩子"}：${c.sex}，${c.age} 岁，${c.parents.join(" 与 ")}的孩子，出生于第 ${c.birthDay} 日。`);
    }
    sections.push(lines.join("\n"));
  }

  const mainLine = activeLines.find((s) => s.type === "main") || activeLines[0] || null;
  const history = selectHistoryForPrompt(ledger.history || [], {
    text: opts.text,
    line: mainLine,
  });
  const historyText = formatHistoryForPrompt(history);
  if (historyText) sections.push(historyText);

  // 章节顺序与摘要由「往期章纲 + 最近六轮正文」负责；这里不再把 chronicle 再写一遍。
  // 导演建议只在工作台展示，并由玩家主动填入行动框；不再每轮自动注入，
  // 否则同一条建议填入行动后会在提示词里出现两次。

  const stage = stageOf(opts.chapterIndex ?? 0, opts.totalChapters ?? 1);
  sections.push(formatStage(stage));

  return sections.join("\n\n");
}

/** 给进度条 / 页签头部用的一句话摘要 */
export function narrativeSummary(ledger: NarrativeLedger | null | undefined): string {
  if (!ledger) return "尚无故事线";
  const lines = (ledger.storylines || []).filter((s) => s.status === "active").length;
  const stats = computePayoffStats(ledger.commitments);
  const pendingCards = (ledger.worldCards || []).filter((c) => c.reviewStatus === "pending").length;
  return `${lines} 条故事线 · ${stats.pending + stats.partial} 条待收伏笔 · ${pendingCards} 张世界卡待确认`;
}

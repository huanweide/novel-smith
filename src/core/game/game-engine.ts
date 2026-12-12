/**
 * 游戏模式 —— 核心引擎
 *
 * 职责：
 * 1. 加载游戏会话上下文（章纲、角色、世界观、历史轮次、背包）
 * 2. 调用 LLM 流式生成叙事
 * 3. 解析 AI 输出（叙事/选项/实体/物品/进度）
 * 4. 管理背包和实体状态
 * 5. 结束导出时：检查章尾悬念钩子 → 生成结尾 → 拼接正文 → 保存为 StoryNode.content
 */

import { prisma } from "@/lib/prisma";
import { withNodeLockGen } from "@/lib/game-lock";
import { assertNodeUnchanged, OptimisticLockError } from "@/lib/optimistic-lock";
import { getApprovedCharacters, getApprovedLore } from "@/lib/approved-cards";
import { getEffectiveConfig, createLLMClient, completeText } from "@/core/llm/client";
import { evaluateConfirmEligibility, applyConfirm } from "@/core/confirm-guard";
import { STATUS_COMPLETED, STATUS_CONFIRMED, STATUS_DRAFTING } from "@/core/story-status";
import { buildGameSystemPrompt, buildActionPrompt, buildPlayerActionGrounding, parseGameOutput, buildPersonaContract, buildPersonaRoundAnchor, buildDirectorContract, buildDirectorRoundAnchor, isConfrontationalAction } from "./game-prompts";
import { combatConstraint } from "./combat";
import { arbitrateRoll, computeAdjustments, nextRollStats, judgeRoll, rateLabel, type RollStats } from "./roll-arbiter";
import { sheetBrief } from "./background-leverage";
import { readBattles } from "./battle-store";
import { buildFallbackOptions } from "./fallback-options";
import type { GameActionInput, GameTurnOutput, GameSessionContext, GameEntity, GameItem, GameOption, GameSessionSummary, CausalitySeed } from "./types";
import { validateStateProposal } from "./state-proposal";
// R9 自由度扩展：因果链 / 声明事实 / 目标 / 扩展态容器
import { extractCausalitySeeds, markSeedTriggered, mergeSeeds } from "./causality-ledger";
import { addDeclaredFact } from "./declare-fact";
import { causalityOnly, EXT_CAPS, parseExtensions, serializeExtensions, mergeExtensions, inheritCrossChapterMemory } from "./session-extensions";
import { buildStyleBlocks, channelsForAction, normalizeGameStyle } from "./style-channels";
import { injectNarrativeStyle, narrativeStyleFromConfig } from "./narrative-style";
// 自由模式三件套：动词表 / 好感账 / 拾取门槛
import { BASE_VERBS, inferVerb } from "./verbs";
// 世界层（2026-11-15）：真实时钟 / 地点账 / 后果三行。三件都是逻辑事，不含世界常识。
import { advanceClock, applyNarrativeTimeShift, describeClock, extractNarrativeTimeShift, normalizeClock, resolveOpeningClock, type WorldClock } from "./world-clock";
import {
  normalizePlaces, registerPlace, travelTo, detectTravelIntent, type PlaceState,
} from "./place-ledger";
import { buildConsequenceLines } from "./world-tick";
// 世界事件簿（2026-11-17）：推演出来的不是预言，是既成事实——玩家到了那儿，正文必须知道。
// 信息差在这里算：谁知道、知道多少，不是所有人共享。
import {
  appendEvents, buildAssetIndex, normalizeWorldEvents, planWorldTick, renderWorldFacts, selectKnownEvents,
  EMPTY_ASSETS, type WorldEvent,
} from "./world-events";
// 「与此同时」（2026-11-27）：把每拍世界自己长出来的事挑一条给玩家看见，
// 否则即时演算只发生在后台——事件簿里有，正文里没有，玩家感觉世界是静止的。
import { describeWorldBeat } from "./world-beat";
import { effectiveNarrativeMode } from "./ensemble";
import { describeMarkHint, normalizeMarks, unseenMarksHere } from "./npc-marks";
import { EMPTY_SIM, setRelation } from "./world-sim";
// 社会交互（2026-11-17 夜）：玩家与 NPC 共用一批交互函数——引擎每轮让 NPC 自己动。
import { bondsFromSheets, detectBond, seedBondLinks } from "./world-social";
import type { BondKind } from "./world-contacts";
import { runSocialRound } from "./world-social-round";
import { applyNpcMessages, buildRelayBatchPrompt, parseRelayBatchAnswer } from "./world-relay";
import { expireOffers, matchFulfilledOffers } from "./world-offer";
import { establishRumor, promotableRumors } from "./world-rumor";
import { buildChatRecallBlock, buildUndercurrentsBlock } from "./world-chat-recall";
import { activeHeat } from "./chat-delta";
import { appendEvent, buildMemorySummaryPrompt, cleanMemoryText, lastKnownPlaceOf } from "./world-memory";
import { detectPlayerIntent, settledSince } from "./world-actions";
import { buildNarrationVoiceBlock } from "./role-voice";
import { extractDestination } from "./jev";
import { applyRelations, describeChange, type RelationChange, type RelationMap } from "./relation-ledger";
import { gateLoot, lootNotice, classifyItemCategory, dropDisposalDuplicates, isUniqueItem } from "./item-gate";
import { recoveredPlayerItemChanges } from "./item-recovery";
import { markDead, shouldAdmitCard, looksLikePersonName } from "./character-admission";
import { advancePursuit, normalizePursuit, normalizeWorldSettings, pursuitItem, seedPursuit, shouldLive } from "./npc-line";
// 只取截断函数：它是纯函数，主流程每轮都要用（不能走动态 import 那条路）
import { squeezeForNpc } from "./npc-turn";
import { focusCandidateFromPursuit, pickFocusCandidates } from "./npc-scene";
import { deriveMood, judgeDeed, moodToPromptLine, normalizeMood } from "./npc-mind";
import { unseenHiddenPicks } from "./item-visibility";
import {
  buildBatchPrompt, emptyFields, indexBatch, mergeFilled, peopleFromNarrative, pickFilled,
} from "./sheet-autofill";
import { autoAvatarEnabled, autoItemImageEnabled, autoPlaceImageEnabled, generateAvatarFor, generateItemImage, generatePlaceImage } from "./avatar-service";
/**
 * 物品词条（2026-11-30）：关键物品由 LLM 自行预设外观，同一件东西改名就地覆盖。
 * 判据全在 `item-cards.ts`：代码只挡指代/泛称/消耗品，其余交给模型。
 */
import {
  buildItemCardPrompt,
  handoverLooksDone,
  isItemCandidate,
  itemEvidenceOf,
  parseItemCardAnswer,
  upsertItemCard,
} from "./item-cards";
// 探查分层：看一眼不是全知道；观察为默认，修为/背景都按确定性事实判
import {
  isInspectChannel, inspectPower, inspectVerdict, buildInspectDirective,
  inspectBrief, isCultivationWorld, compareCultivation, type InspectChannel,
} from "./inspect";
// 尝试律：结算只认正文证据（RESULT|），不认玩家输入的动作文本
import {
  resolveAttempt, toRelationOutcome, itemSettlementAllowed,
  deathSettlementAllowed, attemptLabel, attemptHint,
} from "./attempt";
// 叙事系统移植：账本信封 / 提示词上下文 / 每轮协同推进
import { readNarrative, writeEnvelope, envelopeSeeds } from "./narrative/ledger";
import { ingestChapterHistory, ingestFamilyHistory, buildRuleDirectorAdvice } from "./world-history";
import { advanceFamilyTime, gateDualCultivation, mergeFamilyLedgers, recordDualAttempt, resolveConceptions } from "./family-life";
import { noteNpcChapter } from "./narrative/storyline";
import { buildNarrativeContext } from "./narrative/context";
import { playerSafeLedger, playerSafeSeeds } from "./narrative/visibility";
import { applyOpeningPlan } from "./opening-seeds";
import { selectByDepthKeys, withLoreDepth, type DepthKeyItem } from "./narrative/worldcard";
import { isOpeningKnown, isRevealUnlocked } from "../parsing/reveal";
import { buildLoreTicketText, type LoreTicketState } from "./narrative/lore-ticket";
// 世界素材池（2026-11-28）：账本里的世界卡是唯一来源，账本空才现场从素材构造
import { cardsFromMaterials, mergeMaterials } from "./materials";
import { pickSagaLore } from "./lore-source";
import { buildPlaceTree } from "./place-tree";
import { estimateTravel, travelDirective } from "./travel";
import { parseGeoChain } from "./geo-chain";
import type { SagaWorldCard } from "./narrative/types";
import { materialsForSaga } from "@/lib/materials";
import { ensureEntityCards } from "./entity-cards";
import { rescueEntitiesFromNarrative, rescuePlaceFromNarrative } from "./entity-rescue";
import { syncRound, capDiscoveries, toRoundSignals, type NarrativeDiscovery } from "./narrative/sync";
// 语义层（2026-11-30）：正文 → 变更单 → 四个容器。第一步只接地点状态。
import { applyFactionChanges, applyItemCardChanges, applySemanticChanges, buildSemanticPrompt, cardNamesFrom, parseSemanticChanges, placeMoodLine, type SemanticChange } from "./narrative/semantic";
// 章纲 / 长期记忆（2026-11-30）：表格子装不下的，靠这一层记住
import {
  appendExperience,
  buildExperiencePrompt,
  parseExperiences,
  experienceLines,
  type ExperiencePerson,
} from "./experience";
import {
  buildCompactPrompt,
  buildDigestPrompt,
  canAcceptCompact,
  cleanDigest,
  describeKnownState,
  digestMemorySection,
  looksCopied,
  shouldWriteDigest,
  pickCompact,
  DIGEST_COMPACT_TARGET,
  DIGEST_SOFT_MAX,
} from "./narrative/digest";
import type { DiscoveryKind } from "./discovery-view";

/**
 * 探查分层上下文（2026-11-15 用户口径）：把「这一眼能看见什么」写成提示词硬约束。
 *
 * 判据：探查不再是卡内一键吐清单的黑箱，而是走**普通正文回合**——过程写在正文里，
 * 可见范围由确定性规则定，LLM 只负责把「怎么看的」写好看，无权决定信息种类。
 *  · 观察（默认）：只给主观印象；· 打听：只给公开身份且带来源；
 *  · 感知：世界有修为体系且自己更高才给一句相对判断；
 *  · 追底细：极小概率 + 已有碎片才给一条，否则明写没查到。
 */
async function buildInspectTurnContext(
  input: GameActionInput,
  ctx: GameSessionContext,
  session: any
): Promise<{ block: string; brief: string } | null> {
  if (!isInspectChannel(input.inspectChannel) || !session?.sagaId) return null;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: session.sagaId },
    select: { characterSheets: true, relations: true, playAsName: true, projectId: true },
  });
  if (!saga) return null;

  const sheets: Record<string, any> =
    saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
      ? (saga.characterSheets as Record<string, any>)
      : {};
  /**
   * 观察对象（2026-11-27 真机第二层）：原来只从 **actionText** 里找人名——
   * 而快捷动作「观察」的文本就是「观察」两个字，正文里站着苏问渠也不算，
   * 于是探查分层永远不触发（传了 inspectChannel 也没用）。
   * 现在补一条：从**上一轮正文**里找出现的角色卡名（排除玩家自己）。
   * 仍然只在"有条目、且正文真提到"时才认，不从泛称猜。
   */
  const lastNarrative = (ctx.previousTurns || [])
    .slice(-1)
    .map((t) => (t as { narrative?: string })?.narrative || "")
    .join("");
  const targetName =
    (input.target || "").trim() ||
    ctx.characters.find(
      (c) => c.name && c.name !== saga.playAsName && (input.actionText || "").includes(c.name)
    )?.name ||
    ctx.characters.find(
      (c) => c.name && c.name !== saga.playAsName && lastNarrative.includes(c.name)
    )?.name ||
    "";
  if (!targetName) return null;

  const player = (saga.playAsName && sheets[saga.playAsName]) || {};
  const target = sheets[targetName] || {};
  const relations = (saga.relations && typeof saga.relations === "object" ? saga.relations : {}) as Record<string, any>;
  const level = Number(relations[targetName]?.level ?? 0);
  const abilities: string[] = Array.isArray(player.abilities) ? player.abilities.map(String) : [];
  const power = inspectPower(abilities, level);
  const d100 = 1 + Math.floor(Math.random() * 100);
  const verdict = inspectVerdict(d100, power.rate);

  // 世界有没有修为体系：从世界书 + 项目梗概里找确定性关键词，不靠模型猜
  let worldText = ctx.worldLore.map((l) => `${l.title} ${l.content}`).join("\n");
  if (saga.projectId) {
    const proj = await prisma.project.findUnique({
      where: { id: saga.projectId },
      select: { synopsis: true },
    }).catch(() => null);
    worldText += "\n" + (proj?.synopsis || "");
  }
  const sheetText = (s: any) => [
    s?.role, s?.title,
    s?.status ? (typeof s.status === "string" ? s.status : JSON.stringify(s.status)) : "",
    s?.background, ...(Array.isArray(s?.abilities) ? s.abilities : []),
  ].filter(Boolean).join(" ");
  const selfRank = compareCultivation(sheetText(player), sheetText(target));
  const revealed = target.revealed || {};
  const knownFragments = Array.isArray(revealed.fragments) ? revealed.fragments.length : 0;

  const opts = {
    channel: input.inspectChannel as InspectChannel,
    targetName, power, verdict,
    cultivationWorld: isCultivationWorld(worldText),
    selfRank,
    knownFragments,
  };
  return { block: buildInspectDirective(opts), brief: inspectBrief(opts) };
}

// 物品变动输入（含可选 owner，用于背包按 name+owner 隔离，阿游 P1）。
interface ItemChangeRequest {
  operation: string;
  name: string;
  quantity?: number;
  owner?: string;
  /** 模型若显式给了分类就用它；没给由 classifyItemCategory 按名字判（见 applyItemChanges） */
  category?: string;
}

const DEFAULT_OWNER = "主角";

/**
 * 自动推演节奏：**每轮走一拍**（2026-11-27 从 3 改成 1）。
 *
 * 用户定调「开放世界文字冒险游戏 · **即时演算**」——世界不是隔几轮才响应一次的东西，
 * 它跟时钟一样，你说一句话它就往前走一步。
 * 之前 3 轮一拍的顾虑是"刷屏"，但那是**面板问题不是算力问题**：
 *   · 这一整条链是纯函数、零模型调用（deriveIntents → tickWorld → 分级 → 入簿），成本可忽略；
 *   · 真正会上屏的只有 describeWorldBeat 挑出来的 1 条（同地/熟人/天下事才出），
 *     其余只进右栏「推演」，没有刷屏风险；
 *   · 事件簿有 MAX_EVENTS=200 与分级兜底，越跑越不会失控。
 * 面板仍可改（extensions.tickEveryRounds，0 = 关）。
 */
const DEFAULT_TICK_EVERY = 1;

/**
 * 章末收束那一轮的 `playerAction` 标记（2026-11-28）。
 *
 * 它是**一轮真正的正文**，不是旁注：收尾要能刷新后仍在、回看时看得见。
 * 用固定串而不是"第十四轮"之类，是为了让重复收束能就地更新而不是叠轮次。
 * 前端 `ENDED_TURN_LABEL` 与它必须一字不差（有单测钉住）。
 */
export const ENDING_TURN_LABEL = "本章收束";

/** 确定性种子（FNV-1a）：同一存档 → 同一推演序列，撤回/回放都能对上。禁 Date.now。 */
function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * 这件东西是不是**玩家自己的**（2026-11-27 夜）。
 *
 * 为什么需要：`items` 里现在也装 NPC 的东西（他自己那条线办完事会落到他手上）。
 * 一旦混在一起，「随身物品总账」和"他手上有没有东西"就会把别人的刀算成你的，
 * 检定会偏强、送礼会误判。所以凡是"按玩家口径"读物品，都必须过这一道。
 *
 * 历史口径：早期条目没有 owner，或写成「主角」——都算玩家的。
 */
export function isPlayerOwnedItem(it: GameItem, playerName: string): boolean {
  const o = String(it?.owner || "").trim();
  const me = String(playerName || "").trim();
  if (!o || o === "主角" || o === "玩家" || o === "你") return true;
  return !!me && o === me;
}

// 按 (name, owner) 二元组应用背包变动，保证主角与 NPC 同名物品互不干扰（阿游 P1）。
// 纯函数：深拷贝每一项再修改，绝不改动入参（便于单测与并发安全）。
export function applyItemChanges(
  prevItems: GameItem[],
  changes: ItemChangeRequest[],
  round: number
): GameItem[] {
  let updatedItems: GameItem[] = prevItems.map((i) => ({ ...i }));
  const matches = (i: GameItem, name: string, owner: string) =>
    i.name === name && (i.owner || DEFAULT_OWNER) === owner;

  for (const change of changes) {
    const owner = change.owner || DEFAULT_OWNER;
    if (change.operation === "gain") {
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) {
        const category = updatedItems[idx].category || change.category || classifyItemCategory(change.name);
        const unique = isUniqueItem(change.name, category);
        updatedItems[idx] = {
          ...updatedItems[idx],
          // 令牌/任务信物/装备是同一件：借出、归还、重复“获得”都不应叠成两件。
          quantity: unique ? Math.max(1, updatedItems[idx].quantity) : updatedItems[idx].quantity + (change.quantity || 1),
          category,
          owner: updatedItems[idx].owner || owner,
        };
      } else {
        updatedItems.push({
          name: change.name,
          quantity: change.quantity || 1,
          // 2026-11-27：以前硬编码 "other"，于是背包里所有东西都归"其他"，
          // 网格的类别色边与筛选全成摆设。模型给了分类就用，没给按名字判（确定性）。
          category: change.category || classifyItemCategory(change.name),
          source: `第${round}轮获得`,
          acquiredRound: round,
          owner,
        });
      }
    } else if (change.operation === "consume") {
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) {
        const q = updatedItems[idx].quantity - (change.quantity || 1);
        if (q <= 0) {
          updatedItems.splice(idx, 1);
        } else {
          updatedItems[idx] = { ...updatedItems[idx], quantity: q };
        }
      }
    } else if (change.operation === "equip") {
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) updatedItems[idx] = { ...updatedItems[idx], equipped: true };
    } else if (change.operation === "unequip") {
      // 阿游 P1-1：脱下/解下类。仅清 equipped 标记，物品仍在背包（不删）。
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) updatedItems[idx] = { ...updatedItems[idx], equipped: false };
    } else if (change.operation === "discard") {
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) {
        const q = updatedItems[idx].quantity - (change.quantity || 1);
        if (q <= 0) {
          updatedItems.splice(idx, 1);
        } else {
          updatedItems[idx] = { ...updatedItems[idx], quantity: q };
        }
      }
    } else if (change.operation === "destroy") {
      // 阿游 P1-1：损毁/摧毁类。从背包移除该物品（按数量递减，归零即移除）。
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) {
        const q = updatedItems[idx].quantity - (change.quantity || 1);
        if (q <= 0) {
          updatedItems.splice(idx, 1);
        } else {
          updatedItems[idx] = { ...updatedItems[idx], quantity: q };
        }
      }
    } else if (change.operation === "transfer") {
      // P1 万物可交互：归属转移。CI|转移|物品名|数量|新归属——
      // change.owner = 新归属者；原持有者从账里按物品名查（同名多人时取持量>0 且非新归属的第一人）。
      const prevOwnerEntry = updatedItems.find(
        (i) => i.name === change.name && (i.owner || DEFAULT_OWNER) !== owner && i.quantity > 0
      );
      // 1) 原持有者扣减
      if (prevOwnerEntry) {
        const idx = updatedItems.findIndex((i) => i === prevOwnerEntry);
        const q = updatedItems[idx].quantity - (change.quantity || 1);
        if (q <= 0) {
          updatedItems.splice(idx, 1);
        } else {
          updatedItems[idx] = { ...updatedItems[idx], quantity: q };
        }
      }
      // 2) 新归属者入账（已有则加量并保留 acquiredRound，无则新建——damage 状态随物走）
      const destIdx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (destIdx >= 0) {
        updatedItems[destIdx] = { ...updatedItems[destIdx], quantity: updatedItems[destIdx].quantity + (change.quantity || 1) };
      } else {
        updatedItems.push({
          name: change.name,
          quantity: change.quantity || 1,
          category: prevOwnerEntry?.category || "other",
          source: `第${round}轮${prevOwnerEntry ? `来自${prevOwnerEntry.owner || DEFAULT_OWNER}` : "转移"}`,
          acquiredRound: round,
          owner,
          damaged: prevOwnerEntry?.damaged,
        });
      }
    } else if (change.operation === "damage") {
      // P1：受损但仍存在（区别于 destroy 移除）——后续可修复，也可能藏着内情。
      const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
      if (idx >= 0) updatedItems[idx] = { ...updatedItems[idx], damaged: true };
    } else if (change.operation === "skip") {
      // 阿游 P1-1：流转/出售类（典当/抵押/出售经 OP_MAP 归一）。安全跳过，不改动背包。
      // 直接 no-op 返回成功（无告警，属预期行为）。
    } else {
      // 阿游 P1-1 修复：收窄兜底，不再对一切未知动词无脑 gain（原 else→gain 反向坑）。
      // 仅当操作确属「获得/得到/获取」类动词才兜底 gain（避免静默丢物）；
      // 其余真正未知动词 → 告警并安全跳过（不污染背包计数）。
      const SAFE_SKIP = new Set([
        "出售", "售卖", "交换", "交易", "卖出", "买出", "当掉", "典当", "抵押", "典押",
      ]);
      const GAIN_LIKE = new Set([
        "获得", "得到", "获取", "收下", "赢得", "缴获", "收到", "得手", "到手",
        "拾取", "捡到", "取得", "拾起", "拿",
      ]);
      if (SAFE_SKIP.has(change.operation)) {
        console.warn(`[applyItemChanges] 已知流转操作「${change.operation}」跳过入库（不计入背包）：${change.name}`);
      } else if (GAIN_LIKE.has(change.operation)) {
        const idx = updatedItems.findIndex((i) => matches(i, change.name, owner));
        if (idx >= 0) {
          updatedItems[idx] = {
            ...updatedItems[idx],
            quantity: updatedItems[idx].quantity + (change.quantity || 1),
            owner: updatedItems[idx].owner || owner,
          };
        } else {
          updatedItems.push({
            name: change.name,
            quantity: change.quantity || 1,
            category: "other",
            source: `第${round}轮获得`,
            acquiredRound: round,
            owner,
          });
        }
      } else {
        console.warn(
          `[applyItemChanges] 未知操作「${change.operation}」，无明确获得语义→安全跳过（不污染背包）：${change.name}`
        );
      }
    }
  }
  return updatedItems;
}

// ─── 会话管理 ──────────────────────────────────────────────────

/** 创建或恢复游戏会话 */
export async function ensureGameSession(
  projectId: string,
  nodeId: string,
  originalContentSnapshot?: string | null,
) {
  let session = await prisma.gameSession.findUnique({
    where: { projectId_nodeId: { projectId, nodeId } },
    include: { states: { orderBy: { round: "asc" } } },
  });

  if (!session) {
    // 检查 node 是否存在
    const node = await prisma.storyNode.findUnique({ where: { id: nodeId } });
    if (!node) throw new Error(`章节节点 ${nodeId} 不存在`);

    // IMP-001 快照修复：以「作者进入游戏那一刻」的 node.content 拍原正文快照作为第 0 段前置。
    // 若传了 preservedSnapshot（来自上一局会话），则复用同一份原正文，保证跨 reset 不变、二次导出不堆叠。
    const snapshot =
      originalContentSnapshot && originalContentSnapshot.length > 0
        ? originalContentSnapshot
        : (node.content || "");

    session = await prisma.gameSession.create({
      data: {
        projectId,
        nodeId,
        status: "active",
        currentRound: 0,
        totalWords: 0,
        maxWords: 3000,
        plotProgress: 0,
        originalContentSnapshot: snapshot,
      },
      include: { states: { orderBy: { round: "asc" } } },
    });
  }

  return session;
}

/**
 * 游戏本：创建或恢复某章的会话（一章一局）。
 * 与 ensureGameSession 平行：node 会话绑小说章节，saga 会话绑 GameSagaChapter。
 */
export async function ensureSagaSession(sagaId: string, sagaChapterId: string) {
  let session = await prisma.gameSession.findFirst({
    where: { sagaChapterId },
    include: { states: { orderBy: { round: "asc" } } },
  });
  // 世界档案：新建要用它落骨架，复用也要（老存档可能还没落过）
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { projectId: true, sourceSnapshot: true },
  });
  if (!saga) throw new Error(`游戏本 ${sagaId} 不存在`);
  if (!session) {
    const chapter = await prisma.gameSagaChapter.findUnique({ where: { id: sagaChapterId } });
    if (!chapter || chapter.sagaId !== sagaId) throw new Error(`游戏本章节 ${sagaChapterId} 不存在`);
    /**
     * 跨章记忆继承（2026-11-26）：一章一个新会话，此前 extensions 从零开始——
     * 换章后老黄像刚认识你、说好的话不算数、传音关系也没了。
     * 从同游戏本**上一个会话**搬「属于人的那部分」，地点/局势/因果种子留旧章。
     */
    // 只继承当前章的**上一章**。按 createdAt 取最新会话会在补开旧章时
    // 误继承更晚章节的位置/时辰/关系，造成时间线倒灌。
    const currentChapter = await prisma.gameSagaChapter.findFirst({
      where: { id: sagaChapterId, sagaId },
      select: { index: true },
    });
    const prevChapter = currentChapter ? await prisma.gameSagaChapter.findFirst({
      where: { sagaId, index: { lt: currentChapter.index } },
      orderBy: { index: "desc" },
      select: { id: true },
    }) : null;
    const prev = prevChapter ? await prisma.gameSession.findFirst({
      where: { sagaChapterId: prevChapter.id },
      orderBy: { createdAt: "desc" },
      select: { extensions: true },
    }).catch(() => null) : null;
    const base = prev?.extensions
      ? { ...parseExtensions(null), ...inheritCrossChapterMemory(prev.extensions) }
      : parseExtensions(null);

    /**
     * 前置地理骨架落地（2026-11-28）。
     *
     * 建本时写下的「东荒 › 天神州 › 天临城」在这里第一次变成真实的地点关系——
     * 开局第一次打开地图就是三层，不用等玩家走到、也不用等正文恰好提到上一层。
     * 只登记**骨架**，不设 `current`：人还没动，"此刻在哪"该由第一轮正文决定。
     */
    let seededPlaces = false;
    try {
      const snap = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : null;
      const geo = parseGeoChain(snap?.geoChain);
      if (geo.names.length) {
        const inherit = normalizePlaces(base.places);
        base.places = normalizePlaces({
          current: inherit.current,
          // 骨架地名排在已知清单前面：它们是"这个世界本来就有"的地方，不是听说的
          known: [...geo.names, ...inherit.known],
          visits: inherit.visits,
          parents: { ...geo.parents, ...(inherit.parents || {}) },
        });
        seededPlaces = true;
      }
    } catch {
      // 快照坏了就当前置设定没写——地图退回"走到才长"，不影响开局
    }

    const carried = prev?.extensions || seededPlaces ? serializeExtensions(base as any) : undefined;
    session = await prisma.gameSession.create({
      data: {
        projectId: saga.projectId,
        nodeId: null,
        sagaId,
        sagaChapterId,
        status: "active",
        currentRound: 0,
        totalWords: 0,
        maxWords: 3000,
        plotProgress: 0,
        originalContentSnapshot: chapter.content || "",
        ...(carried ? { extensions: carried as any } : {}),
      },
      include: { states: { orderBy: { round: "asc" } } },
    });
  }
  /**
   * 前置骨架补齐（2026-11-28）：不只是"新建那一刻"要落。
   *
   * 真机踩到：建本时写了 geoChain，可这一局是我在改造前开的——places 里永远没有那三层，
   * 后面怎么刷都不会补。判据改成"**还没有骨架就补**"（幂等），
   * 老存档、建本时漏写、跨章新会话，三种情况都能自己长回来。
   */
  session = await ensureGeoSeeded(session, saga.sourceSnapshot);
  return session;
}

/**
 * 把 `sourceSnapshot.geoChain` 落成 places 里的父子关系（幂等）。
 *
 * 有骨架就不动：玩家后来拆过、改过的地方，不该被每次开局重置回原样。
 * 只补骨架，不动 current——"此刻在哪"由正文决定，不由设定决定。
 */
async function ensureGeoSeeded<T extends { id: string; extensions: unknown }>(
  session: T,
  sourceSnapshot: string | null | undefined,
): Promise<T> {
  const places = normalizePlaces(parseExtensions(session.extensions).places);
  if (Object.keys(places.parents || {}).length > 0) return session;
  let geo;
  try {
    const snap = sourceSnapshot ? JSON.parse(sourceSnapshot) : null;
    geo = parseGeoChain(snap?.geoChain);
  } catch {
    return session;
  }
  if (!geo.names.length) return session;

  const next = normalizePlaces({
    // 从旧账摊开再补骨架：states（此刻样子）/ avatars（地点图）不跟着重建走丢
    //（真机踩过：这里整包重建，骨架一补，玩家攒下的地点状态全没了）
    ...places,
    current: places.current,
    // 骨架地名排在前面：它们是"这个世界本来就有"的地方，不是听说的
    known: [...geo.names, ...places.known],
    visits: places.visits,
    parents: { ...geo.parents, ...(places.parents || {}) },
  });
  const extensions = mergeExtensions(session.extensions, { places: next });
  await prisma.gameSession.update({ where: { id: session.id }, data: { extensions: extensions as any } });
  return { ...session, extensions } as T;
}

/** 游戏本：重开某章（清轮次重建会话，与 resetGameSession 语义对齐） */
export async function resetSagaChapterSession(sagaId: string, sagaChapterId: string) {
  const existing = await prisma.gameSession.findFirst({ where: { sagaChapterId } });
  if (existing) {
    await prisma.gameState.deleteMany({ where: { sessionId: existing.id } });
    await prisma.gameSession.delete({ where: { id: existing.id } });
  }
  return ensureSagaSession(sagaId, sagaChapterId);
}

/** 获取会话摘要（返回给前端） */
export async function getSessionSummary(sessionId: string): Promise<GameSessionSummary> {
  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    include: { states: { orderBy: { round: "asc" } } },
  });
  if (!session) throw new Error(`游戏会话 ${sessionId} 不存在`);

  const allNarrative = session.states.map((s) => s.narrative).filter(Boolean).join("\n\n");
  // 合并实体并按 name 去重（取末轮快照，阿游 P1-2），避免跨轮重复累积导致实体面板数据膨胀。
  const entityMap = new Map<string, GameEntity>();
  for (const s of session.states) {
    for (const e of (s.entities as unknown as any[]) || []) {
      if (e?.name) entityMap.set(e.name, e as GameEntity);
    }
  }
  const entities = Array.from(entityMap.values());
  const items = session.states.length > 0
    ? ((session.states[session.states.length - 1].items as unknown as any[]) || []) as GameItem[]
    : [];
  const lastState = session.states[session.states.length - 1];
  const lastOptions = lastState ? (lastState.options as unknown as GameOption[]) : [];
  // 尝试律回执：从 extensions.attempts 按轮次取回，刷新后照样上屏
  const rawExt = (session.extensions && typeof session.extensions === "object" && !Array.isArray(session.extensions))
    ? (session.extensions as Record<string, any>)
    : {};
  const attempts: Record<string, any> =
    rawExt.attempts && typeof rawExt.attempts === "object" ? rawExt.attempts : {};

  return {
    id: session.id,
    projectId: session.projectId,
    nodeId: session.nodeId,
    sagaId: session.sagaId,
    sagaChapterId: session.sagaChapterId,
    status: session.status,
    currentRound: session.currentRound,
    totalWords: session.totalWords,
    maxWords: session.maxWords,
    plotProgress: session.plotProgress,
    entities,
    items,
    lastOptions,
    allNarrative,
    // 世界层：真实时钟与地点账随摘要回传，刷新后不用再从轮次取模猜时辰
    clock: normalizeClock(rawExt.clock),
    places: normalizePlaces(rawExt.places),
    turns: session.states.map((s) => ({
      round: s.round,
      playerAction: s.playerAction,
      narrative: s.narrative,
      options: (s.options as unknown as GameOption[]) || [],
      ...(attempts[String(s.round)] || {}),
    })),
  };
}

// ─── 上下文加载 ────────────────────────────────────────────────

/**
 * 关系上下文：把「好感账本现值」与「玩家定义关系」挂到角色上下文上。
 *
 * 此前 relations 只写不读——AI 根本不知道自己跟玩家演到什么交情了，
 * 好感 +40 之后 AI 依旧按陌生人演，玩家会觉得「我白处了」。
 * relationNote（人物卡「定义关系」）同理：玩家亲口定下「这是我师妹」，
 * AI 必须按师妹的分寸演，而不是自己猜。
 */
function attachRelations<T extends { name: string }>(
  list: T[],
  relations: unknown,
  sheets: unknown,
): Array<T & { relationLevel?: number; relationReason?: string; relationNote?: string }> {
  const rel = (relations && typeof relations === "object" && !Array.isArray(relations)
    ? relations
    : {}) as Record<string, { level?: number; reason?: string }>;
  const sh = (sheets && typeof sheets === "object" && !Array.isArray(sheets)
    ? sheets
    : {}) as Record<string, { relationNote?: string }>;
  return list.map((c) => {
    const r = rel[c.name];
    const rawNote = sh[c.name]?.relationNote;
    const note = typeof rawNote === "string" ? rawNote.trim() : "";
    if (!r && !note) return c;
    return {
      ...c,
      ...(r && Number.isFinite(r.level)
        ? { relationLevel: r.level, ...(typeof r.reason === "string" && r.reason ? { relationReason: r.reason } : {}) }
        : {}),
      ...(note ? { relationNote: note } : {}),
    };
  });
}

/**
 * 游戏本的世界卡池 —— **唯一**的世界设定来源（2026-11-28）。
 *
 * 判据不是"账本里有几张卡"，而是"素材搬过没有"（有没有 `source: "import"` 的卡）。
 * 真机踩到过：老存档账本里有 7 张游玩中自动登记的卡，若按"非空就只认账本"，
 * 这个本子会从"12 条世界书"直接掉成"7 张空壳"——设定全没了还不报错。
 *
 * 所以：搬过 → 只认账本；没搬过 → 素材与账本**合并**（账本里玩家手改的优先，素材补空缺）。
 * 合并不写库：老本子不会因为这次改造掉设定，"要不要固化"留给玩家点「再导一次」。
 */
async function sagaCardPool(
  saga: { projectId?: string | null; causality?: unknown } | null | undefined,
  snap: unknown,
): Promise<{ cards: SagaWorldCard[]; from: "ledger" | "materials" }> {
  const ledger = readNarrative(saga?.causality);
  const cards = ledger.worldCards || [];
  const hasImported = cards.some((c) => c.source === "import");
  if (hasImported) return { cards, from: "ledger" };

  const bundle = await materialsForSaga({ projectId: saga?.projectId ?? null, snapshot: snap });
  const incoming = cardsFromMaterials(bundle).cards;
  if (!cards.length) return { cards: incoming, from: "materials" };
  const merged = mergeMaterials(cards, incoming);
  return { cards: merged.cards, from: "materials" };
}

/**
 * 世界书 geography 条目里作者亲手写的地名（keys）。
 *
 * 同一处只留最长写法：「三更茶楼 / 茶楼」两个都进池，世界事件就会一会儿写全名
 * 一会儿写简称（真机：「陆沉舟在茶楼收拾行李」和「在临江渡」混在同一本簿子里）。
 * 简称仍可用于**识别**（detectTravelIntent 用全表），只是不用于**命名**。
 *
 * 抽成函数是因为它现在有两处要用（2026-11-28）：判定"走不走得动"，
 * 以及组提示词前算"这一趟有多远"。两处各写一份，迟早一处多一条、一处少一条。
 */
function geoWordsOf(worldLore: Array<{ category?: string; keys?: unknown }> | null | undefined): string[] {
  const raw = Array.from(
    new Set(
      (worldLore || [])
        .filter((l) => l?.category === "geography")
        .flatMap((l) => (Array.isArray(l.keys) ? (l.keys as unknown[]) : []))
        .filter((k): k is string => typeof k === "string" && k.trim().length >= 2)
    )
  );
  return raw.filter((w) => !raw.some((o) => o !== w && o.endsWith(w)));
}

async function loadGameContext(session: any): Promise<GameSessionContext> {
  // ── 游戏本（Saga）路径：不绑小说章节，章纲/正文来自 GameSagaChapter，
  //    角色/世界书等长期资产在派生本下实时取项目现值（跨模式共享），从零新建用前传快照。──
  if (session.sagaChapterId && !session.nodeId) {
    const [chapter, saga, states, chapterCount, pastDigests] = await Promise.all([
      prisma.gameSagaChapter.findUnique({ where: { id: session.sagaChapterId } }),
      prisma.gameSaga.findUnique({ where: { id: session.sagaId! } }),
      prisma.gameState.findMany({
        where: { sessionId: session.id },
        orderBy: { round: "asc" },
      }),
      prisma.gameSagaChapter.count({ where: { sagaId: session.sagaId! } }),
      /**
       * 往期章纲（2026-11-30 · 长期记忆最高权重）。
       *
       * 用户口径：「每章长期记忆就有了」。这里取的是**每一章收束时写的总结**，
       * 全量注入提示词最前面——它是"已经发生的事实"，不是设定、不是参考。
       * 只取已归档且写过的：正在写的那一章没有章纲（它还没发生完）。
       */
      prisma.gameSagaChapter.findMany({
        where: { sagaId: session.sagaId!, status: "archived", digest: { not: "" } },
        select: { index: true, title: true, digest: true },
        orderBy: { index: "asc" },
      }),
    ]);
    if (!chapter || !saga) throw new Error("游戏本或章节不存在");

    /**
     * 上一章记忆兜底（2026-12-05 用户令）：
     * 收尾时章纲是后台写的，玩家可能几秒内就进了下一章——第一次组 prompt 时
     * 上一章的 digest 还没落库，于是「第一章和第二章没有记忆的公园」。
     * 这里发现上一章缺纪要就当场补写一次，再重新读取；保证下一章第一轮就接得上。
     */
    let digests = pastDigests;
    if (digests.length === 0) {
      const lastArchived = await prisma.gameSagaChapter.findFirst({
        where: { sagaId: session.sagaId!, status: "archived" },
        orderBy: { index: "desc" },
        select: { id: true, digest: true },
      }).catch(() => null);
      if (lastArchived && !String(lastArchived.digest || "").trim()) {
        await writeChapterDigest(lastArchived.id).catch(() => {});
        digests = await prisma.gameSagaChapter.findMany({
          where: { sagaId: session.sagaId!, status: "archived", digest: { not: "" } },
          select: { index: true, title: true, digest: true },
          orderBy: { index: "asc" },
        }).catch(() => []);
      }
    }

    // 叙事账本：从 saga.causality 信封读出（零迁移，老存档裸数组 → 空账本）。
    // 注入提示词让 AI 知道当前主线、未收伏笔、已确认世界设定与阶段——
    // 只看 UI 不注入，等于系统没协同。
    const sagaMeta = {
      // 数据库章号从 1 起；叙事账本/阶段/历史索引统一从 0 起。
      // 这里曾经直接传 chapter.index，导致第 3 章的摘要覆盖第 2 章。
      chapterIndex: Math.max(0, (chapter.index || 1) - 1),
      chapterTitle: chapter.title,
      totalChapters: Math.max(1, chapterCount),
      ...(saga.gameTime ? { worldTime: saga.gameTime } : {}),
    };
    /**
     * 触发票据（2026-11-26，2026-11-27 补处境）：depth≥3 的世界卡只有关键词命中才注入。
     * load 阶段还拿不到"玩家这轮要做什么"，所以用「当前处境 + 最近两轮的正文与行动」当票据——
     * 处境（在哪/身边有谁/身上有什么）保证玩家说「往东走」时，脚下的地方与眼前的人仍被注入。
     */
    const sagaPlace = parseExtensions(session.extensions).places?.current || "";
    const recentText = buildLoreTicketText(states as unknown as LoreTicketState[], { place: sagaPlace });
    const ledgerSaga = readNarrative(saga.causality);
    const isGodView = saga.narrativeMode === "god";
    const promptLedger = isGodView ? ledgerSaga : playerSafeLedger(ledgerSaga, {
      chapterIndex: sagaMeta.chapterIndex,
    });
    const promptSeeds = isGodView
      ? envelopeSeeds(saga.causality) as CausalitySeed[]
      : playerSafeSeeds(envelopeSeeds(saga.causality) as CausalitySeed[], ledgerSaga);
    const narrativeContext = buildNarrativeContext(promptLedger, {
      ...sagaMeta,
      text: recentText,
      // 世界设定统一由下面的 worldLore 注入（同一批卡），这里不再写第二遍
      skipWorldCards: true,
      seeds: promptSeeds,
    });

    let snap: any = {};
    try { snap = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {}; } catch { /* 坏快照当空 */ }

    // 人物：派生本取项目现值，独立本用前传快照
    const characters = saga.projectId
      ? await getApprovedCharacters(prisma, saga.projectId, { take: 20 })
      : ((snap.characters || []) as any[]);

    /**
     * 角色卡 → 叙事人物表（2026-12-05 用户令）。
     *
     * 病根：玩家在「角色卡」面板改的是 `saga.characterSheets`，而这里的人物原来只来自
     * 项目角色/前传快照——于是「我是九皇子」只进了骰子，正文推演里的 NPC 照旧拿
     * 普通人的口气说话。用户原话：「推演不合理」。
     *
     * 现在同名卡以角色卡为准（身份/称号/背景）；玩家卡即使项目里没有也补进来，
     * 保证视角契约拿到的就是玩家写在角色卡上的身份。
     */
    const sagaSheets: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? (saga.characterSheets as Record<string, any>)
        : {};
    // role 可能只写着「玩家扮演/主角」——那不是身份，称号才是。身份必须能被叙事模型看见。
    const roleOf = (s: any, fallback = ""): string => {
      const raw = String(s?.role || "").trim();
      if (raw && !/^(玩家扮演|玩家|主角|角色|人物|protagonist)$/i.test(raw)) return raw;
      return String(s?.title || "").trim() || raw || fallback;
    };
    const charsWithSheets = characters.map((c: any) => {
      const s = sagaSheets[c?.name];
      if (!s || typeof s !== "object") return c;
      return {
        ...c,
        role: roleOf(s, c.role),
        background: [s.background, s.title ? `称号：${s.title}` : ""].filter(Boolean).join("；") || c.background,
      };
    });
    for (const [name, s] of Object.entries(sagaSheets)) {
      if (!s || typeof s !== "object") continue;
      if (charsWithSheets.some((c: any) => c?.name === name)) continue;
      const isPlayer = name === saga.playAsName || (s as any).isPlayer;
      if (!isPlayer) continue;
      charsWithSheets.push({
        name,
        role: roleOf(s, "主角"),
        currentStatus: "alive",
        background: [(s as any).background, (s as any).title ? `称号：${(s as any).title}` : ""].filter(Boolean).join("；"),
        isPlayer: true,
      });
    }

    /**
     * 世界设定只有**一条**来源：账本里的世界卡（玩家在「世界」面板看到、能改的那批）。
     *
     * 2026-11-28 之前这里是「项目世界书 + 账本世界卡」两路同时灌：玩家在面板上改一张卡，
     * AI 用的还是项目里那条旧的；同一段设定还可能被写两遍。改造后派生本彻底自足——
     * 小说项目后来改了，也不会隔着屏幕把玩家正在玩的世界改掉（快照冻结的语义）。
     */
    const pool = await sagaCardPool(saga, snap);
    const loreSagaAll = pickSagaLore(pool.cards, [], recentText).cards;
    /**
     * 全量四类名字（2026-11-30）：语义抽取的认名清单。
     * 用 `pool.cards`（完整池）而不是 `loreSagaAll`（本轮注入子集）——
     * 差一个名字，就是「NPC 灭了那座城」这条永远抽不出来。
     */
    const cardNames = cardNamesFrom(pool.cards);

    // 合并实体（去重）
    const entityMap = new Map<string, GameEntity>();
    for (const s of states) {
      for (const e of (s.entities as unknown as any[]) || []) {
        if (!entityMap.has(e.name)) entityMap.set(e.name, e as GameEntity);
      }
    }
    const latestItems: GameItem[] = states.length > 0
      ? ((states[states.length - 1].items as unknown as any[]) || [])
      : [];

    return {
      bookName: snap.bookName || saga.title,
      chapterTitle: chapter.title,
      outline: chapter.outline ?? null,
      existingContent: (chapter.content || "").trim() || null,
      characters: attachRelations(
        charsWithSheets.map((c: any) => ({
          name: c.name,
          role: c.role,
          currentStatus: c.currentStatus,
          briefDescription: c.background?.slice(0, 200) || "",
        })),
        saga.relations,
        saga.characterSheets,
      ),
      worldLore: loreSagaAll.map((l: { title: string; content: string; keys?: unknown; category?: string }) => ({ title: l.title, content: l.content, keys: l.keys, category: l.category })),
      /** 全量四类名字，给语义抽取认名用（不是本轮注入的那几条） */
      cardNames,
      previousTurns: states.map((s: { round: number; playerAction: string; narrative: string }) => ({
        round: s.round,
        playerAction: s.playerAction,
        narrative: s.narrative,
      })),
      entities: Array.from(entityMap.values()),
      items: latestItems,
      currentRound: session.currentRound,
      totalWords: session.totalWords,
      maxWords: session.maxWords,
      plotProgress: session.plotProgress,
      // 叙事视点：first 第二人称亲历 | third 第三人称小说镜头 | god 群像上帝/GM
      // 2026-12-01：群像制（ensemble）下经 effectiveNarrativeMode 映射——
      // 引擎与提示词只认生效档位，32 个 playAsName 消费点跟着「镜头位」走。
      narrativeMode: effectiveNarrativeMode(
        ((saga as any).narrativeMode || "first") as "first" | "third" | "god",
        !!(saga as any).ensemble,
        saga.playAsName,
      ),
      ensemble: !!(saga as any).ensemble,
      playAsName: saga.playAsName ?? null,
      narrativeContext,
      sagaMeta,
      // 暗账（P1 谎言与伪装）：未揭露的真相注入 prompt（仅 AI 可见），跨章持久
      secretLedger: (() => {
        try { return JSON.parse(saga.secretLedger || "[]"); } catch { return []; }
      })(),
      // R9：因果种子跨章继承（saga.causality 存裸数组）+ 本会话扩展态（声明事实/目标）。
      // 两者都必须注入，否则玩家「声明过的设定」到下一轮就忘了——那比没有这个功能更伤。
      ...(() => {
        const ext = parseExtensions(session.extensions);
        return {
          causalitySeeds: isGodView
            ? mergeSeeds(causalityOnly(saga.causality), ext.causality)
            : mergeSeeds(
                promptSeeds,
                (ext.causality || []).filter((s) => promptSeeds.some((p) => p.id === s.id)),
              ),
          declaredFacts: ext.declaredFacts,
          goals: ext.goals,
        };
      })(),
      /**
       * 你自己记下的经历（2026-11-30）。
       *
       * ⚠️ 这一字段曾经**声明了、模板占了位、替换函数也读了，唯独没人赋值**——
       * 可选字段不会让类型检查报错，所以「玩家自己的经历进主提示词」从上线起一直没生效。
       * 这是静默失效的第五种形态：**可选字段 + 无人赋值 = 永远空串，编译器不吭声**。
       * 接线守卫测试钉的就是这一行（`experience.test.ts`）。
       *
       * 检索键给「脚下这地方 + 在场的人 + 身上的东西」：经历攒到二十条后，
       * 按时间取最近三条会全是别处的旧账。取最近 3 条，相关的优先。
       */
      playerExpSection: (() => {
        const who = String(saga.playAsName || "").trim();
        if (!who) return "";
        const sheet = (saga.characterSheets as any)?.[who];
        const lines = experienceLines(who, sheet, 3, {
          relevantTo: [
            sagaPlace,
            ...Array.from(entityMap.keys()),
            ...latestItems.map((i) => String(i?.name || "")),
          ],
          voice: "player",
        });
        return lines.length
          ? [
              "## 你自己记下的（你亲手写的，别写成别人的口吻）",
              lines.join("\n"),
              "若与「已经发生的事」或「此刻」对不上，以那两节为准——记忆会偏，世界不会。",
            ].join("\n")
          : "";
      })(),
      /**
       * 往期章纲（长期记忆，最高权重）——没有就是空串，模板里那一节整段消失。
       *
       * 2026-11-30 晚重构（用户判断：「记不记忆差别大不大，要分三类看」）：
       * 原来是「按 6000 字预算从最近往前挑，装不下就静默丢」——第 9 章之后的读者
       * 完全不知道前面发生过什么，而丢掉的没有索引也没有告示。
       * 现在是三层：上一章全文 + 没结的账 + **按名字从更早的章里捞片段**。
       *
       * 检索键只给"这一轮真会出场的东西"：脚下这地方、在场的实体、身上的物品。
       * 不拿全量世界卡当键——那等于把整本书再检索一遍，捞回来一堆不相干的旧账。
       */
      memorySection: digestMemorySection(digests, {
        recent: 1,
        names: [
          sagaPlace,
          ...Array.from(entityMap.keys()),
          ...latestItems.map((i) => String(i?.name || "")).filter(Boolean),
        ],
      }),
    };
  }

  // ── 章节节点路径（小说项目内开游戏，原逻辑）──
  const projectId = session.projectId as string;
  const nodeId = session.nodeId as string;
  const [project, node, characters, loreAll, states] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId } }),
    prisma.storyNode.findUnique({ where: { id: nodeId } }),
    getApprovedCharacters(prisma, projectId, { take: 20 }),
    /**
     * 世界书全量取（上限 200 条防极端），**不用 take:15 直接截断**（2026-11-27）。
     *
     * 此前这里 `take: 15`：第 16 条起的世界设定无论本轮提没提到都进不了提示词，
     * 而 depth 注释写着"≤2 常驻"，实际也没人按它筛 —— 于是"设定页写了，AI 用不上"。
     * 现在与小说正文（babylore recall 的 forcedLore + 关键词绿灯）、游戏本
     * （selectCardsForContext）三处共用同一套选法：常驻全带，其余命中才带。
     */
    getApprovedLore(prisma, projectId, {
      take: 200,
      // insertionOrder 语义是"越大越靠前"（0-100），必须降序——升序会把总纲（100）排到最后，
      // 命中为空时的兜底就会补进一堆最不重要的条目。
      orderBy: [{ insertionOrder: "desc" }, { title: "asc" }],
    }),
    prisma.gameState.findMany({
      where: { sessionId: session.id },
      orderBy: { round: "asc" },
    }),
  ]);

  if (!project || !node) throw new Error("项目或章节节点不存在");

  // 合并实体（去重）
  const entityMap = new Map<string, GameEntity>();
  for (const s of states) {
    for (const e of (s.entities as unknown as any[]) || []) {
      if (!entityMap.has(e.name)) entityMap.set(e.name, e as GameEntity);
    }
  }

  // 最新背包状态
  const latestItems: GameItem[] = states.length > 0
    ? ((states[states.length - 1].items as unknown as any[]) || [])
    : [];

  /**
   * 世界书选卡（2026-11-27）：常驻条目（depth ≤ 2）每轮都带，
   * 其余只有关键词命中才带——与游戏本、小说正文同口径。
   * 关键词 = 当前处境（在哪/身边有谁/身上有什么）+ 最近两轮正文：
   * 玩家说「往东走」时一个专有名词都没有，只靠正文会把设定全关在门外。
   */
  const loreNodePlace = parseExtensions(session.extensions).places?.current || "";
  const loreTicket = buildLoreTicketText(states as unknown as LoreTicketState[], { place: loreNodePlace });
  // fallback 3：一条都没命中时（玩家说「往东走」）按 insertionOrder 补总纲级底色，不给白板
  // 同人信息差（2026-12-03 改为渐进解锁）：后期卡不是永久封存，玩家在处境/最近两轮正文里
  // 触到它（地名、人名、势力名出现）就放行；终局卡另需回合达到下限。
  // 开局那一轮仍走严格闸门（见 startGame 的 openingLorePool）——开局不该被剧透。
  const loreRound = states.length > 0 ? Number(states[states.length - 1]!.round ?? states.length) : 0;
  const loreForText = loreAll
    .filter((l) =>
      isRevealUnlocked(l as { title?: unknown; keys?: unknown; content?: unknown }, {
        round: loreRound,
        recentText: loreTicket,
      }),
    )
    // 类型 → 常驻：力量体系/律令这类「忘了就写错」的设定每轮都带，其余提到才带。
    .map((l) => withLoreDepth(l as { category?: unknown; depth?: unknown } & typeof l));
  const lorePicked = selectByDepthKeys(loreForText, loreTicket, { max: 15, fallback: 3 });

  return {
    bookName: project.name,
    chapterTitle: node.title,
    outline: node.outline ?? null,
    existingContent: (node.content || "").trim() || null, // v0.46.58：本章已有正文
    characters: characters.map((c: { name: string; role: string; currentStatus: string; background?: string }) => ({
      name: c.name,
      role: c.role,
      currentStatus: c.currentStatus,
      briefDescription: c.background?.slice(0, 100) || "",
    })),
    worldLore: lorePicked.map((l: { title: string; content: string; keys?: unknown; category?: string }) => ({ title: l.title, content: l.content, keys: l.keys, category: l.category })),
    previousTurns: states.map((s: { round: number; playerAction: string; narrative: string }) => ({
      round: s.round,
      playerAction: s.playerAction,
      narrative: s.narrative,
    })),
    entities: Array.from(entityMap.values()),
    items: latestItems,
    currentRound: session.currentRound,
    totalWords: session.totalWords,
    maxWords: session.maxWords,
    plotProgress: session.plotProgress,
    // R9：章节节点路径同样承载扩展态（schema 注释指明这是主路径）
    ...(() => {
      const ext = parseExtensions(session.extensions);
      return { causalitySeeds: ext.causality, declaredFacts: ext.declaredFacts, goals: ext.goals };
    })(),
  };
}

/** 出生性别只用于一次性的确定性抽取；结果会随孩子记录持久化。 */
function stableFamilySeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ─── 核心游戏循环 ──────────────────────────────────────────────

/**
 * 处理一个游戏回合——流式版本
 * 返回一个 AsyncGenerator，逐 token 产出 SSE 事件
 */
export async function* processGameTurn(input: GameActionInput, signal?: AbortSignal): AsyncGenerator<{
  type: string;
  content?: string;
  narrative?: string;
  options?: GameOption[];
  newEntities?: GameEntity[];
  itemChanges?: { operation: string; name: string; quantity: number }[];
  /** 称号：进「名号」分类，不进背包（"天下第一"不是一件东西） */
  titles?: string[];
  /** 本轮好感变化，界面直接读 */
  relationChanges?: RelationChange[];
  /** 发现提示：物品 / 称号 / 关系 / 伏笔 / 世界卡 / 里程碑 / 时辰。章末可归档，不归档则消失 */
  discoveries?: Array<{ kind: DiscoveryKind; text: string }>;
  plotProgress?: number;
  wordCount?: number;
  /** P0-4 跑团检定：骰面事件（含检定官明细） */
  d100?: number;
  tier?: string;
  label?: string;
  successRate?: number;
  reasons?: string[];
  /** 文风监测（2026-12-11）：本轮**真的拼进提示词**的通道，不是配置回显 */
  channels?: string[];
  /** 叙事文风（小说模式移植）落在哪一档、几块、几字——0 块＝没设 */
  narrativeLayer?: string;
  narrativeBlocks?: number;
  narrativeChars?: number;
  /** 尝试律回执：本轮结果档位与说明（未定＝没结算，界面须明确显示） */
  attemptOutcome?: string;
  attemptLabel?: string;
  attemptNote?: string;
  attemptHint?: string;
  /** 后果三行（你 / 世 / 时）与真实世界状态，跨刷新由 extensions 恢复 */
  youLines?: string[];
  worldLines?: string[];
  /** 「与此同时」：本轮世界自己长出来的一件事（正文后一行旁白） */
  worldBeat?: string[];
  timeLine?: string;
  clock?: WorldClock;
  places?: PlaceState;
  /** 本轮新出生的孩子 id，供前端只对新出生弹一次提醒。 */
  familyBirths?: string[];
  /** 探查分层回执：探查力明细 + 「只看表象」口径 */
  inspectBrief?: string;
  error?: string;
}> {
  // 1. 加载会话和上下文
  let session = await prisma.gameSession.findUnique({
    where: { id: input.sessionId },
    include: { states: { orderBy: { round: "asc" } } },
  });
  if (!session) {
    yield { type: "error", error: "游戏会话不存在" };
    return;
  }
  if (session.status !== "active") {
    yield { type: "error", error: "游戏已结束" };
    return;
  }
  /**
   * 前置地理骨架补齐（2026-11-28）：**走一步就补**。
   *
   * 真机踩到：建本时写了 `geoChain`，可这一局是改造前开的——places 里永远没有那三层，
   * 找遍 `ensureSagaSession` 也没用（那条路只有"建会话那一刻"走）。
   * 判据改成幂等：没有骨架就补，有就不动。老存档走一步自己就长回来了。
   */
  if (session.sagaId) {
    const placesNow = normalizePlaces(parseExtensions(session.extensions).places);
    if (Object.keys(placesNow.parents || {}).length === 0) {
      const world = await prisma.gameSaga.findUnique({
        where: { id: session.sagaId },
        select: { sourceSnapshot: true },
      }).catch(() => null);
      session = await ensureGeoSeeded(session, world?.sourceSnapshot);
    }
  }

  // FIX-3：按 nodeId/saga 串行化同目标的并发回合，避免两个并发请求都读到旧状态、
  // 后写覆盖先写导致游戏状态（轮次/背包/实体）丢失。不同目标之间仍并行。
  const lockKey = session.nodeId ?? `saga:${session.sagaId}`;
  yield* withNodeLockGen(lockKey, () => runLockedTurn(input, signal, session));
}

/**
 * processGameTurn 的实际回合逻辑。已在 withNodeLockGen 持锁期间执行，
 * 因此同一 node 的并发回合严格排队、互不打断（不同 node 仍并行）。
 */
async function* runLockedTurn(
  input: GameActionInput,
  signal: AbortSignal | undefined,
  session: any,
): AsyncGenerator<{
  type: string;
  content?: string;
  narrative?: string;
  options?: GameOption[];
  newEntities?: GameEntity[];
  itemChanges?: { operation: string; name: string; quantity: number }[];
  /** 称号：进「名号」分类，不进背包（"天下第一"不是一件东西） */
  titles?: string[];
  /** 本轮好感变化，界面直接读 */
  relationChanges?: RelationChange[];
  /** 发现提示：物品 / 称号 / 关系 / 伏笔 / 世界卡 / 里程碑 / 时辰。章末可归档，不归档则消失 */
  discoveries?: Array<{ kind: DiscoveryKind; text: string }>;
  plotProgress?: number;
  wordCount?: number;
  /** P0-4 跑团检定：骰面事件（含检定官明细） */
  d100?: number;
  tier?: string;
  label?: string;
  successRate?: number;
  reasons?: string[];
  /** 文风监测（2026-12-11）：本轮**真的拼进提示词**的通道，不是配置回显 */
  channels?: string[];
  /** 叙事文风（小说模式移植）落在哪一档、几块、几字——0 块＝没设 */
  narrativeLayer?: string;
  narrativeBlocks?: number;
  narrativeChars?: number;
  /** 尝试律回执：本轮结果档位与说明（未定＝没结算，界面须明确显示） */
  attemptOutcome?: string;
  attemptLabel?: string;
  attemptNote?: string;
  attemptHint?: string;
  /** 后果三行（你 / 世 / 时）与真实世界状态，跨刷新由 extensions 恢复 */
  youLines?: string[];
  worldLines?: string[];
  /** 「与此同时」：本轮世界自己长出来的一件事（正文后一行旁白） */
  worldBeat?: string[];
  timeLine?: string;
  clock?: WorldClock;
  places?: PlaceState;
  familyBirths?: string[];
  /** 探查分层回执：探查力明细 + 「只看表象」口径 */
  inspectBrief?: string;
  error?: string;
}> {
  // R9 声明事实：玩家行使「作者权」直接确立一条世界事实。
  // 时机必须在组装提示词**之前**入账——否则本轮 AI 写的仍是「没有这条事实」的世界，
  // 玩家会看到自己刚声明的设定被无视，这比没有这个功能更伤。
  if (input.actionType === "declare") {
    const text = (input.declareText || input.actionText || "").trim();
    const prev = parseExtensions(session.extensions);
    const res = addDeclaredFact(prev.declaredFacts, text, session.currentRound);
    if (res.error) {
      yield { type: "error", error: res.error };
      return;
    }
    const next = { ...prev, declaredFacts: res.facts };
    await prisma.gameSession.update({
      where: { id: session.id },
      data: { extensions: serializeExtensions(next) as any },
    });
    // 会话对象是本地副本：同步过去，本轮上下文立即生效
    session.extensions = next;
  }

  const ctx = await loadGameContext(session);

  // 世界层：把「此刻」作为**状态**注入提示词，而不是让模型凭感觉写时辰/地点。
  // 不注入的话，玩家界面显示「第三日·暮 / 鬼市」，正文却写「清晨他还在东市」——
  // 看得见的状态与读到的故事打架，比没有状态更伤。
  // 老存档没有 clock/places 键时，normalize* 会给出开局值，不炸、不猜。
  const extNow = (session.extensions && typeof session.extensions === "object" && !Array.isArray(session.extensions))
    ? (session.extensions as Record<string, any>)
    : {};
  const placesForNow = normalizePlaces(extNow.places);
  ctx.worldNow = {
    clock: describeClock(normalizeClock(extNow.clock)),
    place: placesForNow.current,
    known: placesForNow.known,
    usedItems: input.worldOp?.item ? [input.worldOp.item] : [],
    // 这地方现在什么样（语义层写的）——空串就不加，见 game-prompts 的注入
    placeMood: placeMoodLine(placesForNow),
  };

  /**
   * 世界事实注入（2026-11-17）：用户原话——「推演一个宗门被毁灭了、屠光了，
   * 那么真到了那地方，你不能正文 LLM 完全不知道」。
   *
   * 这里只注入**这个人该知道**的部分：
   *  - 事件地点 = 此刻所在 → 此处所见（到了就知道，这是那条原话的实现）；
   *  - 全局 / 有认识的人在事发地 → 听说（能让人提起，但不许写成亲眼见过）；
   *  - 其余 → 一个字都不给。信息差是真的，不是给玩家全知的装饰。
   */
  {
    const viewerName = (ctx.playAsName || "").trim();
    const discoveredEvents = normalizeWorldEvents(extNow.worldEvents);
    if (discoveredEvents.length > 0) {
      const acquaintances = Array.from(new Set([
        ...ctx.characters.map((c) => c.name),
        ...ctx.entities.filter((e) => e.type === "character").map((e) => e.name),
      ].filter((n): n is string => !!n && n !== viewerName)));
      ctx.worldFacts = renderWorldFacts(selectKnownEvents(
        discoveredEvents,
        { name: viewerName, place: ctx.worldNow.place || "", acquaintances },
        {
          atRound: session.currentRound,
          maxItems: 8,
          budgetChars: 700,
          // 「认识的人在事发地」是传闻渠道：knownBy 里得有玩家认识的人，才算他可能听说
          witnessPlaces: discoveredEvents.map((e) => e.place).filter(Boolean),
        }
      ));
    }
  }

  // 第 1 期 + 第 2 期：主剧情传音召回（<=400字）与世界暗流参考素材（<=200字）
  {
    const extParsed = parseExtensions(session.extensions);
    const names = Array.from(new Set([
      ...ctx.characters.map((c) => c.name),
      ...(extParsed.chatMemos || []).map((m) => m.npc),
      ...(extParsed.promises || []).flatMap((p) => [p.by, p.to]),
      ...(extParsed.threads || []).filter((t) => t.kind === "dm").map((t) => t.with),
    ].filter(Boolean)));
    ctx.chatRecall = buildChatRecallBlock({
      events: extParsed.npcEvents,
      promises: extParsed.promises,
      memos: extParsed.chatMemos,
      threads: extParsed.threads,
      names,
      playerName: (ctx.playAsName || "").trim(),
      round: session.currentRound,
    });
    ctx.undercurrents = buildUndercurrentsBlock({
      intents: extParsed.undercurrents,
      actions: extParsed.actions,
      offers: extParsed.offers,
      promises: extParsed.promises,
      round: session.currentRound,
    });
  }

  // 2. 组装提示词
  // 视角契约（三档）：first/third 扮演镜头角色；god 不扮演任何人，注入导演契约（三重契约之①②）
  let personaBlock = "";
  let personaAnchor = "";
  const narrativeMode = ctx.narrativeMode || "first";
  if (session.sagaId) {
    if (narrativeMode === "god") {
      personaBlock = buildDirectorContract(ctx.characters.map((c) => c.name));
      // 空过轮没有导演输入，不再重复「玩家输入=编排」的轮锚
      personaAnchor = input.actionType === "pass" ? "" : `${buildDirectorRoundAnchor()}\n\n`;
    } else {
      const saga = await prisma.gameSaga.findUnique({
        where: { id: session.sagaId },
        select: { playAsCharacterId: true, playAsName: true },
      });
      const target = (saga?.playAsCharacterId || saga?.playAsName)
        ? ctx.characters.find((c) => c.name === saga!.playAsName)
        : undefined;
      if (target) {
        personaBlock = buildPersonaContract({
          name: target.name,
          role: target.role,
          briefDescription: target.briefDescription,
          otherNames: ctx.characters.filter((c) => c.name !== target.name).map((c) => c.name),
          person: narrativeMode === "third" ? "third" : "second",
        });
        // 空过轮没有作者指令，不加「本轮作者指令」的轮锚；正文按小说模式自然续写
        personaAnchor = input.actionType === "pass" ? "" : `${buildPersonaRoundAnchor(target.name)}\n\n`;
      }
    }
  }
  const voiceBlock = buildNarrationVoiceBlock(
    typeof extNow.voicePrompt === "string" ? extNow.voicePrompt : ""
  );
  /**
   * 攻防文风（2026-12-11）：按本轮行动类型挑通道注入。
   *
   * 为什么不并进 voiceBlock：voice 是「怎么说话」，style 是「怎么描写」。
   * 混成一段之后，玩家改「打斗要写实一点」会把说话方式也一起顶掉。
   * 战斗一定攻防两段同时带——一轮里双方各出手一次，攻与防是同时发生的两类描写。
   */
  const styleCfg = normalizeGameStyle(extNow.gameStyle);
  const styleChannels = channelsForAction(input.actionType || "custom", input.actionText || "");
  const styleBlock = buildStyleBlocks(styleCfg, styleChannels);
  const basePrompt = personaBlock ? `${personaBlock}\n\n${buildGameSystemPrompt(ctx)}` : buildGameSystemPrompt(ctx);
  let systemPrompt = voiceBlock ? `${basePrompt}\n\n${voiceBlock}` : basePrompt;
  // 阿游 P1-1：从上一轮 states 取出所选选项文本，让 prompt 显式承接分支
  let selectedOptionText: string | undefined;
  if (input.selectedOption != null && session.states.length > 0) {
    const lastState = session.states[session.states.length - 1] as any;
    const opts = (lastState?.options || []) as any[];
    const hit = opts.find((o: any) => o?.index === input.selectedOption);
    if (hit) selectedOptionText = hit.text;
  }
  /**
   * 这一趟有多远（2026-11-28）。
   *
   * 必须在**组 prompt 之前**算：模型要在这一轮就知道"这一路是上街还是出远门"，
   * 否则它只会写"他去了青州"，把三日路程省成一行字。
   *
   * 两条路都要算，漏一条就等于漏了玩家最常用的那条：
   *   ① 点地图格子 → `input.travelTo`（目标明确）
   *   ② 自己打字「我去青州」→ 靠 detectTravelIntent 认（**这才是主要路径**）
   * 只做 ① 的时候真机踩到过：点格子的远行会写路上，打字的远行一句"次日到了"就过去了。
   */
  const travelNote = (() => {
    const now = parseExtensions(session.extensions).places;
    const poolNames = Array.from(new Set([...(now?.known || []), ...geoWordsOf(ctx.worldLore)]));
    if (!poolNames.length) return { note: "", spokenTo: "" };
    const explicit = input.travelTo?.trim() || "";
    const spoken = explicit
      ? ""
      : detectTravelIntent(input.actionText || "", poolNames, now?.current || "");
    const to = explicit || spoken;
    if (!to) return { note: "", spokenTo: "" };
    const noteTree = buildPlaceTree([...poolNames, to], now?.parents || null);
    return { note: travelDirective(estimateTravel(noteTree, now?.current || "", to)), spokenTo: spoken };
  })();
  /**
   * 口头出行也要有「已经动身」那句（2026-11-28）。
   *
   * 点地图格子时 `input.travelTo` 非空，提示词会自动带上「玩家已动身去X，不要写他还留在原地」。
   * 但玩家**自己打字**说「我去青州」时这个字段是空的——引擎照样把 `places.current` 改了，
   * 提示词却只说"这一路多远"，于是模型可能写成"他决定去青州，收拾行装"：
   * 存档里人已经在青州了，正文里他还在收拾——下一轮开始就自相矛盾。
   */
  let userPromptBase = buildActionPrompt({
    ...input,
    selectedOptionText,
    travelNote: travelNote.note,
    ...(travelNote.spokenTo ? { travelTo: travelNote.spokenTo } : {}),
  });
  /**
   * 最近战事（2026-12-05 用户令）：
   * 「战斗的过程本质是上下文的封装——不能让上下文忘记战斗的过程。」
   * 战斗记录独立存放，正文模型默认看不到；这里把最近 1-2 场的收束与最后两轮摘要
   * 作为「已经发生的事实」注入。正在打的战斗也会显示「仍在进行」，
   * 但前端闸门会阻止在战斗未收束时继续正文。
   */
  let battleMemory = "";
  if (session.sagaId) {
    try {
      const battleRows = await readBattles(session.sagaId);
      const recentBattles = battleRows
        .filter((b) => b.rounds.length > 0 || b.result)
        .slice(-2)
        .map((b) => {
          const tail = b.rounds.slice(-2).map((r) => String(r.narration || "")).join("\n").slice(-700);
          const state = b.status === "active" ? "仍在进行" : b.status === "exited" ? "已停手" : "已结束";
          return `【${b.title}｜${state}${b.result ? `：${b.result}` : ""}】\n${tail}`;
        });
      if (recentBattles.length) {
        battleMemory = `\n\n【最近战事——已经发生的事实，正文必须记得，不得当作没打过】\n${recentBattles.join("\n\n")}`;
      }
    } catch { /* 战斗记录读不到不影响正文 */ }
  }
  // 上帝/GM：玩家输入是导演编排（而非某角色言行），显式标注，避免 AI 当成角色台词
  if (narrativeMode === "god") {
    userPromptBase = `【导演编排｜上帝视角】\n${userPromptBase}${battleMemory}`;
  } else if (input.actionType !== "pass") {
    // 玩家这一轮的言行必须先被演出来（2026-12-05 真机：台词被当成已发生、接话人错位）。
    // 上帝模式不适用（输入是编排），空过轮也没有作者指令——都只按小说续写推进。
    userPromptBase = `${buildPlayerActionGrounding()}\n\n${userPromptBase}${battleMemory}`;
  } else {
    userPromptBase = `${userPromptBase}${battleMemory}`;
  }

  // 骰子检定（P0-4 + 检定官进阶 + 两段式）：saga 跑团模式下，对抗类行动先由检定官裁定
  // 动态成功率（能力对比/情境修正/连胜连败/重复惩罚），再掷 d100 定结果，AI 只演不判。
  // 两段式：前端已掷骰（preRolled，含重骰后的最终结果）→ 引擎直接采用，不再重掷。
  let rollBlock = "";
  if (session.sagaId) {
    const sagaRoll = await prisma.gameSaga.findUnique({
      where: { id: session.sagaId },
      select: { rollMode: true, rollStats: true, playAsName: true, projectId: true, characterSheets: true },
    });

    /**
     * 实力悬殊的硬约束（2026-11-28）。
     *
     * 用户原话：「我发帖申请切磋，可能完全见不到，或者被拒绝的语义，或者被暴打」。
     * 「被暴打」如果只写在提示词里，模型九成会写成苦战惨胜——那样更好看。
     * 所以差到一定程度就上硬约束：只允许一档结果。
     *
     * 判据在 core/game/combat：**认不出境界就返回 null，一个字都不注入**。
     * 作者自造的境界名（「域界巅峰」）不在通用表里，宁可放开让模型演，
     * 也不能拿一张错的表把叙事锁死。
     */
    if (input.target && isConfrontationalAction(input.actionType, input.actionText)) {
      const sheets = (sagaRoll?.characterSheets || {}) as Record<string, any>;
      // 用 saga 上记的主角名，不用后面才声明的 playerName（作用域在更深处）
      const me = String(sagaRoll?.playAsName || "").trim();
      const mine = me ? sheets[me]?.realm || "" : "";
      const theirs = sheets[input.target]?.realm || "";
      const c = combatConstraint({ mine, theirs });
      if (c?.line) userPromptBase += `\n\n${c.line}`;
    }

    /**
     * 事件裁决结果优先：前端已经投过骰（preRolled），就必须注入正文——
     * 不能再拿关键词表拦一道。否则「让太监传话」这类投了骰的事件
     * 到引擎这里会被当成普通行动，骰子白投、正文也不知道大方向。
     */
    const hasPreRoll = !!(input.preRolled && typeof input.preRolled.d100 === "number" && typeof input.preRolled.successRate === "number");
    if (narrativeMode !== "god" && sagaRoll?.rollMode === "tabletop" && !input.skipRoll && (hasPreRoll || isConfrontationalAction(input.actionType, input.actionText))) {
      // 行动指纹（重复检测）
      const actionKey = `${input.actionType}|${(input.actionText || "").slice(0, 40)}|${input.target ?? ""}`;
      const prevStats: RollStats = (sagaRoll.rollStats as any) || { winStreak: 0, loseStreak: 0, lastKey: "", repeatCount: 0 };

      let d100: number;
      let finalRate: number;
      let reasons: string[];
      // 事件级信息：这件事是什么、分几步、成败含义（正文本轮只推进第一段）
      let eventGist = String(input.actionText || "").slice(0, 120);
      let eventStages: string[] = [];
      let eventStakes = "";

      if (hasPreRoll) {
        // 两段式第二段：采用前端掷定的结果
        d100 = input.preRolled!.d100;
        finalRate = Math.max(1, Math.min(99, Math.round(input.preRolled!.successRate)));
        reasons = input.preRolled!.reasons || [];
        if (input.preRolled!.eventGist) eventGist = input.preRolled!.eventGist;
        if (Array.isArray(input.preRolled!.stages)) eventStages = input.preRolled!.stages;
        if (input.preRolled!.stakes) eventStakes = input.preRolled!.stakes;
      } else {
        // 旧路径（无预掷）：检定官在本请求内裁定+掷骰
        const adjustments = computeAdjustments(prevStats, actionKey);

        // 背景硬事实（2026-12-05）：完整档案交给检定官，由它按**事件性质**判断
        // 身份是否用得上（皇子下令 vs 皇子偷窃，结论不同；外星人这类设定也不会被漏掉）。
        // 与 /api/game/roll 第一段同一套口径。
        const sheets = (sagaRoll?.characterSheets && typeof sagaRoll.characterSheets === "object" && !Array.isArray(sagaRoll.characterSheets))
          ? (sagaRoll.characterSheets as Record<string, any>)
          : {};
        const meName = String(sagaRoll?.playAsName || "").trim();
        const meSheet = meName ? sheets[meName] : null;
        const targetSheet = input.target ? sheets[input.target] : null;

        // 检定官上下文：角色档案（含身份/兵刃/招式）+ 装备 + 最近叙事
        const personaBrief = sheetBrief(meSheet)
          || (personaBlock
            ? personaBlock.slice(0, 400) // 契约块里已含扮演角色要点
            : (ctx.characters.find((c) => c.role === "protagonist")?.briefDescription ?? ""));
        /**
         * 这里必须用 `ctx.playAsName`，不能用下面第 1686 行才声明的 `playerName`
         * （2026-11-30 真跑抓到）：桌面掷骰模式里这条 filter 一执行就
         * `ReferenceError: Cannot access 'playerName' before initialization`——
         * 每场战斗都 0.0s 挂掉，HTTP 层只回一句「服务器内部错误」。
         * 变量声明位置决定这一行是否活着，与「声明位置决定功能是否存在」同一个坑。
         */
        const itemsBrief = ctx.items
          .filter((i) => isPlayerOwnedItem(i, ctx.playAsName || "你"))
          .map((i) => `${i.name}×${i.quantity}${i.equipped ? "（已装备）" : ""}${i.bound ? `（${i.bound}）` : ""}${i.effect?.atk ? `（攻+${i.effect.atk}）` : ""}`)
          .join("、");
        const recentNarrative = ctx.previousTurns.slice(-2).map((t) => t.narrative).join("\n") || ctx.existingContent?.slice(-400) || "";

        const verdict = await arbitrateRoll({
          actionText: input.actionText,
          actionType: input.actionType,
          target: input.target,
          personaBrief,
          backgroundBrief: personaBrief,
          targetBrief: sheetBrief(targetSheet),
          sceneBrief: [
            ctx.entities?.length ? `上一刻在场：${ctx.entities.slice(0, 10).map((e: any) => e.name).filter(Boolean).join("、")}` : "",
            ctx.sagaMeta?.worldTime ? `游戏内时间：${ctx.sagaMeta.worldTime}` : "",
          ].filter(Boolean).join("；"),
          chapterBrief: [
            ctx.chapterTitle ? `本章：${ctx.chapterTitle}` : "",
            ctx.outline ? `章纲：${String(ctx.outline).slice(0, 400)}` : "",
          ].filter(Boolean).join("\n"),
          recentActions: ctx.previousTurns.slice(-3).map((t) => `第${t.round}轮玩家意图：${String(t.playerAction || "").slice(0, 120)}`).join("\n"),
          recentNarrative,
          itemsBrief,
          adjustments,
        });
        d100 = 1 + Math.floor(Math.random() * 100);
        // 成功率与事件性上下限都在检定官内部完成（按整件事判断，不按身份分类表）
        finalRate = verdict.finalRate;
        reasons = verdict.reasons;
        eventGist = verdict.eventGist || eventGist;
        eventStages = verdict.stages || [];
        eventStakes = verdict.stakes || "";
      }

      const judged = judgeRoll(d100, finalRate);
      /**
       * 事件走向检定（2026-12-05 用户令）：
       * 骰子裁的是「这件事的大方向」，不是某一句台词、某一个环节。
       * 但正文绝不能一步到位——上奏只写到父皇知悉，求人只写到对方表态。
       */
      const tierLine = judged.key === "critical_success"
        ? "这件事意外地顺，还带出一点额外的助力"
        : judged.key === "success"
          ? "这件事整体走向顺利，阻力没有真正挡住"
          : judged.key === "partial"
            ? "这件事能往前推，但会露出代价、破绽或留下尾巴"
            : judged.key === "fail"
              ? "这件事被挡了回来：对方不接、不办，或者条件谈不拢"
              : "这件事弄巧成拙，当场出现难堪或反噬";
      rollBlock = [
        `\n\n【事件走向检定——判的是这件事的大方向，不是某句台词】`,
        eventGist ? `这件事是：${eventGist}` : ``,
        eventStages.length > 0 ? `现实阶段：${eventStages.join(" → ")}。本轮只推进到第一段，不许一步到位。` : `现实阶段：本轮只推进到第一个真实反应，不许一步到位。`,
        `检定：d100=${d100}，整体成功率=${finalRate}%（${rateLabel(finalRate)}）→ ${judged.label}。`,
        eventStakes ? `成败含义：${eventStakes}` : ``,
        reasons.length > 0 ? `判定依据：${reasons.join("；")}。` : ``,
        `要求：${tierLine}。正文先写主角以什么身份、什么语气把意图说出来或做出来，再写对方按自己的立场、人设与利益如何回应（答应、犹豫、讨价还价、拒绝并给出理由），以及在场其他人的反应。**本轮不得宣布整件事办完**：上奏只写到父皇知悉并表态，求人只写到对方回应，提亲只写到对方家里接不接。后续阶段留给下一轮。`,
      ].filter(Boolean).join("\n");

      yield {
        type: "roll",
        d100,
        tier: judged.key,
        label: judged.label,
        successRate: finalRate,
        reasons,
      };

      // 更新动态状态（防退化三件套的记忆；重骰后的最终结果为准；保留重骰次数）
      const nextStats = { ...nextRollStats(prevStats, actionKey, judged.success), rerollsLeft: prevStats.rerollsLeft };
    await prisma.gameSaga.update({
        where: { id: session.sagaId },
        data: { rollStats: nextStats as any },
      }).catch(() => {});
    }
  }
  // 探查分层：只有该回合并没有别的事、且玩家明确选了通道时才注入可见性硬规则
  const inspectTurn = await buildInspectTurnContext(input, ctx, session);

  /**
   * 世界标记的第一眼（2026-11-27）——整套「暗流」的落点。
   *
   * 有人给你挂了赏格，但**没人告诉你**。你只会在走进那座城时觉得有点不对：
   * 告示墙今天围了几个人，看见你走近，话就停了。
   * 用**这一轮开始时所在的地方**判（告示贴在城里，你走进来才看得见）。
   *
   * 渐进揭示：先是环境异常；第二轮还在原地，才看清上面的字。
   * 都不用玩家点——但要他待得住。走开了，就等于永远不知道。
   */
  const extSnapshot = (session.extensions && typeof session.extensions === "object" && !Array.isArray(session.extensions))
    ? (session.extensions as Record<string, any>)
    : {};
  const marksHere = unseenMarksHere(normalizeMarks(extSnapshot.worldMarks), normalizePlaces(extSnapshot.places).current);
  const markHere = marksHere[0];
  const markHint = markHere
    ? session.currentRound + 1 >= markHere.since + 1
      ? `你又路过那张告示。这回看清了上面的字：${markHere.notice}`
      : describeMarkHint(markHere, { place: normalizePlaces(extSnapshot.places).current })
    : "";

  /**
   * 叙事文风（小说模式移植，2026-12-11）。
   *
   * 数据源就是小说模式那一份：`Project.llmConfig` 里的 styleTemplateId /
   * customStyleNotes / customForbiddenPatterns / styleInjectionLayer。
   * 游戏模式不另存、不另设概念——工坊套用、模板、层级在小说模式怎么改，这里就怎么生效。
   *
   * 层级按酒馆 depth 语义落到两条消息上（system / 本轮 action），
   * 不硬套 PromptContext.forcedLore：游戏模式的提示词不是它拼的，套了就是改了个没人读的对象。
   * 没有 projectId 的世界＝读不到配置＝不注入，也不报错。
   */
  let narrativeInfo: ReturnType<typeof injectNarrativeStyle> | null = null;
  let finalSystemPrompt = systemPrompt;
  let narrativeAction = personaAnchor + userPromptBase + rollBlock + (inspectTurn?.block || "") +
    (markHint
      ? `\n\n【可观察事实｜只许这样写】${markHint}\n（不许写"你被通缉了""有人要害你""赏格"这类结论，也不要解释是谁干的。只写你看见的这几件事——要不要停下来看，是玩家自己的选择。）`
      : "");
  if (session.sagaId) {
    const styleRow = await prisma.gameSaga
      .findUnique({ where: { id: session.sagaId }, select: { projectId: true } })
      .catch(() => null);
    if (styleRow?.projectId) {
      /**
       * 两处一起读（2026-12-12）：`llmConfig` 给模板与笔记，`StyleCard` 给量化规格。
       * 创意工坊套用后十二项规格落在 StyleCard，正文链路若只读 llmConfig，
       * 就只有一段散文进提示词——这就是「文风怎么这么短」的根子。
       */
      const [proj, card] = await Promise.all([
        prisma.project
          .findUnique({ where: { id: styleRow.projectId }, select: { llmConfig: true } })
          .catch(() => null),
        prisma.styleCard
          .findFirst({ where: { projectId: styleRow.projectId }, orderBy: { updatedAt: "desc" } })
          .catch(() => null),
      ]);
      const injected = injectNarrativeStyle(
        { system: systemPrompt, action: narrativeAction },
        {
          ...narrativeStyleFromConfig((proj?.llmConfig || {}) as Record<string, unknown>),
          card: (card || null) as never,
        },
      );
      if (injected.blocks > 0) {
        finalSystemPrompt = injected.system;
        narrativeAction = injected.action;
        narrativeInfo = injected;
      }
    }
  }

  /**
   * 攻防笔法始终放在最后：它比总体文风更具体，离生成最近。
   * 真机教训（尝试律那条）：模型会整块忽略长 system prompt 的尾随段。
   */
  const userPrompt = narrativeAction + (styleBlock.text ? `\n\n${styleBlock.text}` : "");

  /**
   * 监测（2026-12-11）：把**真的拼进去了**的通道与层级报给前端。
   * 报 applied 而不是配置——配置里有、拼的时候被预算截掉，那是真故障；
   * 界面若照配置回显「已注入」，等于帮着一起骗人。
   */
  if (styleBlock.applied.length || narrativeInfo) {
    yield {
      type: "style",
      channels: styleBlock.applied,
      narrativeLayer: narrativeInfo?.layer,
      narrativeBlocks: narrativeInfo?.blocks,
      narrativeChars: narrativeInfo?.chars,
    };
  }

  // 3. 获取 LLM 配置并创建客户端
  const llmConfig = await getEffectiveConfig();
  const client = createLLMClient(llmConfig);
  // 4. 流式生成
  const messages = [
    { role: "system" as const, content: finalSystemPrompt },
    { role: "user" as const, content: userPrompt },
  ];

  let fullResponse = "";
  try {
    const stream = client.chatStream({
      model: llmConfig.writerModel,
      messages,
      temperature: 0.85,
      // 轻回合只写过场：预算压到 900（推理链仍吃预算）；正戏保留 4096
      maxTokens: input.light ? 900 : 4096,
      signal, // 阿游 P1-1：把前端透传的 abort 信号转发到底层 fetch，停止后 LLM 真正中断、灭 token 浪费
    });
    for await (const chunk of stream) {
      // 流式期用户停止：abort 信号透传进来后立即放弃本轮，停止消费并准备丢弃提交（阿游 P0-1）
      if (signal?.aborted) return;
      if (chunk.content) {
        fullResponse += chunk.content;
        yield { type: "token", content: chunk.content };
      }
    }
  } catch (err: any) {
    // 用户主动停止（abort）不是失败：优雅放弃本轮，不污染回放/对账
    if (err?.name === "AbortError" || signal?.aborted) return;
    yield { type: "error", error: `LLM 调用失败：${err?.message ?? err}` };
    return;
  }

  // 空流保护（阿游 P1-2）：若 LLM 返回 0 个 chunk，fullResponse 为空。
  // 此时不解析、不提交，直接 return 跳过 $transaction，
  // 避免产生「空叙事幻影轮次」污染回放——与 Round7 P0-2 自愈一致。
  if (!fullResponse.trim()) {
    yield { type: "error", error: "LLM 返回为空，本轮未提交" };
    return;
  }

  // 5. 解析输出
  const parsed = parseGameOutput(fullResponse);
  const wordCount = parsed.narrative.length;

  // 尝试律：本轮结果档位。上帝档是作者权例外（编排即成事实），但模型明写的
  // RESULT| 行优先级最高——它自己判了受阻，就不能被档位覆盖成得手。
  const attempt =
    narrativeMode === "god" && parsed.attempt.source !== "result_line"
      ? resolveAttempt(fullResponse, parsed.itemChanges, true)
      : parsed.attempt;

  let finalOptions = parsed.options;

  // 6. R7：模型只提案，应用层校验后才落库（防幻觉状态污染世界）
  const proposal = validateStateProposal({
    itemChanges: parsed.itemChanges as any,
    newEntities: parsed.newEntities as any,
  });
  if (proposal.rejected.length > 0) {
    console.warn("[game/state-proposal] 已拒绝异常状态提案:", proposal.rejected);
  }
  const acceptedItemChanges = proposal.accepted.itemChanges as ItemChangeRequest[];
  const acceptedNewEntities = proposal.accepted.newEntities;

  // 拾取门槛：无价值杂物不进背包（捡树枝生火只该发生在正文里），称号进 titles 不进 items。
  // 只拦 gain——消耗/丢弃/损毁必须照常过闸，否则背包里的东西删不掉。
  const lootGate = gateLoot(acceptedItemChanges);
  const keptSet = new Set(lootGate.keep);
  // 尝试律：本轮没落定（或这一步被拦下），就不许有东西「已经到手」。
  // 旧的写法只要模型打了 CI|获得 就入账，哪怕正文写「手刚伸过去就被喝止」——
  // 玩家选了「偷」就等于偷到，正是要修的黑箱。消耗/丢弃/损坏不受影响（不是获取）。
  //
  // 2026-11-30 真跑补：纯交易（买下、收下、接过）不掷骰，`outcome` 恒为 undecided，
  // 于是一整条 `IC|gain` 被挡——正文里有这把刀、背包里没有、物品词条也建不起来。
  // 现在放行条件多了第二条：**正文自己写了成交**（`handoverLooksDone`）。
  // 被拦下（blocked）仍然一律不放——那是真的没到手。
  const lootSettled = itemSettlementAllowed(attempt.outcome);
  let storedItemChanges = acceptedItemChanges.filter((c) => {
    if (!keptSet.has(c)) return false;
    if (c.operation !== "gain" && c.operation !== "transfer") return true;
    if (lootSettled) return true;
    if (attempt.outcome === "blocked") return false;
    return handoverLooksDone(parsed.narrative, c.name);
  });

  const newRound = session.currentRound + 1;

  // R9 因果链：AI 本轮埋下的「因」入库，明确兑现的「果」销账。
  // 与 states 放在同一个事务里写，避免「正文进去了、因果丢了」的半截态。
  const extBefore = parseExtensions(session.extensions);
  const plantedSeeds = extractCausalitySeeds(parsed.causality, newRound);
  const causalityChanged = plantedSeeds.length > 0 || parsed.causalityDone.length > 0;
  const settledSeeds = causalityChanged
    ? markSeedTriggered(mergeSeeds(extBefore.causality, plantedSeeds), parsed.causalityDone, newRound)
    : extBefore.causality;
  const extNext = { ...extBefore, causality: settledSeeds };
  const rawExt = (session.extensions && typeof session.extensions === "object" && !Array.isArray(session.extensions))
    ? (session.extensions as Record<string, any>)
    : {};

  // ─── 世界层（2026-11-15）：三件逻辑事先算后写，零模型调用 ───
  // ① 过了多久：任何行动至少推进一段；额外段数来自动作代价（数据），不是引擎对世界的假设。
  const prevClock = normalizeClock(rawExt.clock);
  const prevPlaces = normalizePlaces(rawExt.places);
  const verbCost = BASE_VERBS[inferVerb(input.actionType, input.actionText || "")]?.costPeriods ?? 0;
  const inputCost = Number(input.costPeriods);
  const periods = 1 + (Number.isFinite(inputCost) ? Math.max(0, Math.trunc(inputCost)) : verbCost);
  const actionClock = advanceClock(prevClock, periods);
  const narrativeTimeShift = extractNarrativeTimeShift(parsed.narrative);
  const nextClock = applyNarrativeTimeShift(actionClock, narrativeTimeShift);

  // ② 在不在这：点地图格子是真移动，位置写进存档，不是只往输入框打一行字。
  /**
   * 世界书里写下的地名（geography 的 keys）——这一局从一开始就"认得"的地方。
   *
   * 它同时喂两处，缺一处都会掉档：
   *   ① 走不走得动（detectTravelIntent：玩家写得出的地名就该到得了）；
   *   ② **世界有没有舞台**（planWorldTick 的 assets.places）——
   *      真机踩到：开局模型没打 `NE|location`、正文也没命中地名时 `places` 为空，
   *      `deriveIntents` 直接 `if (!places.length) return []`，于是四轮世界一件事都没发生，
   *      「即时演算」变成一句空话。世界书里写过的地方，世界本来就知道。
   */
  const geoWords = geoWordsOf(ctx.worldLore);
  const travel = input.travelTo?.trim() ? travelTo(prevPlaces, input.travelTo, newRound) : null;
  let nextPlaces = travel ? travel.next : prevPlaces;
  // 玩家随口提到的地名也留下（确定性抽取，只认「去/前往 X」这类明确说法，不从正文猜）
  const heard = extractDestination(input.actionText || "", nextPlaces.known, true);
  if (heard) nextPlaces = registerPlace(nextPlaces, heard);
  /**
   * 「往 X 走」也算出发（2026-11-27）。
   *
   * 上面那条只认「去 / 前往 / 赶往」，玩家写「我出门往三更茶楼走」时地点一动不动，
   * 账上一直停在上一处——开放世界的"我在哪"不跟随，后面的同地事件、探索、据点全错位。
   * 候选不只 known：世界书里 geography 的 keys 一并算（**写得出来就该认得**）。
   * 仅当本轮没有显式 travelTo 时才自动走。
   */
  if (!travel) {
    const saidTo = detectTravelIntent(
      input.actionText || "",
      [...nextPlaces.known, ...geoWords],
      nextPlaces.current
    );
    if (saidTo) {
      const walked = travelTo(nextPlaces, saidTo, newRound);
      if (walked.moved) nextPlaces = walked.next;
    }
  }
  for (const ne of acceptedNewEntities) {
    if (ne.type === "location" && ne.name) nextPlaces = registerPlace(nextPlaces, ne.name);
  }
  /**
   * 地点兜底（2026-11-27）：此前只认「去/前往 X」与模型打的 `NE|location`，
   * 玩家点「看四周」永远建立不了位置（真机实证：跑到第 3 轮，places.current 还是空）。
   * 从正文里认**作者写进世界书 geography 的 keys**；当前位置空着才设，已有就只登记不瞬移。
   */
  const placeRescue = rescuePlaceFromNarrative({
    narrative: parsed.narrative,
    lore: ctx.worldLore,
    current: nextPlaces.current,
    known: nextPlaces.known,
  });
  if (placeRescue.current) {
    nextPlaces = travelTo(nextPlaces, placeRescue.current, newRound).next;
  }
  for (const w of placeRescue.register) {
    if (w !== nextPlaces.current) nextPlaces = registerPlace(nextPlaces, w);
  }

  if (finalOptions.length < 2) {
    finalOptions = buildFallbackOptions({
      narrative: parsed.narrative,
      entities: [...ctx.entities, ...acceptedNewEntities],
      place: nextPlaces.current,
    });
  }

  // ③ 有没有：玩家对**自己背包**的处置权是「承认」，不是「向世界索要结果」，
  // 所以不受尝试律管，引擎先扣；模型只写后果。防双扣：模型若也打了同名的 CI|消耗/丢弃，去掉那条。
  const usedItemNames: string[] = [];
  if (input.worldOp?.item) {
    const name = String(input.worldOp.item).trim().slice(0, 40);
    if (name) {
      const deterministic = {
        operation: input.worldOp.kind === "discard" ? "discard" : "consume",
        name,
        quantity: 1,
        ...(input.worldOp.owner ? { owner: input.worldOp.owner } : {}),
      };
      storedItemChanges = [
        // 玩家亲手「用掉/扔掉」时，模型对同一件东西的处置回执全是噪音：
        // 扣减已经由引擎做了，再留一条 equip（先装备再消耗）只会让玩家看到「装备/消耗」两行。
        ...dropDisposalDuplicates(storedItemChanges, name),
        deterministic,
      ];
      usedItemNames.push(name);
    }
  }

  // 后果三行：你 / 世 / 时。「世」只从结构化差异推导，不编剧情；没变化就不写那一行。
  const consequences = buildConsequenceLines({
    prevClock,
    nextClock,
    periods,
    prevPlaces,
    nextPlaces,
    round: newRound,
    itemChanges: storedItemChanges,
    usedItemNames,
    seeds: settledSeeds.map((s) => ({
      description: s.description,
      plantedRound: s.plantedRound,
      triggered: s.triggered,
      triggeredRound: s.triggeredRound,
    })),
    travel: travel
      ? { from: travel.from, to: travel.to, isNew: travel.isNew, moved: travel.moved }
      : undefined,
    attempt: {
      outcome: attempt.outcome,
      label: attemptLabel(attempt.outcome),
      note: attempt.note,
      hint: attemptHint(attempt.outcome),
    },
  });

  // 尝试律：本轮回执必须跨刷新还在。否则前端 load() 用摘要重建 turns 时会把它丢掉，
  // 玩家一刷新就看不见「本轮未落定」，结算又变回黑箱（真机实测踩到）。
  // 存进 session.extensions 的 attempts 字典（按轮次），零迁移、不污染正文。
  const attemptReceipt = {
    attemptLabel: attemptLabel(attempt.outcome),
    attemptNote: attempt.note,
    attemptHint: attemptHint(attempt.outcome),
    inspectBrief: inspectTurn?.brief,
    youLines: consequences.you,
    worldLines: consequences.world,
    timeLine: consequences.time,
    /** 本轮「与此同时」那一条（tick 之后才填，见下方 describeWorldBeat） */
    worldBeat: [] as string[],
  };
  const worldLog = Array.isArray(rawExt.worldLog)
    ? [...rawExt.worldLog.filter((x: unknown) => typeof x === "string"), ...consequences.world].slice(-20)
    : consequences.world;

  /**
   * 世界自动推演（2026-11-17）：**不看玩家也在往前走**。
   *
   * 为什么必须有这一步：上一轮的推演结果只活在面板的 useState 里（面板上写着「刷新即逝」），
   * 等于世界根本没发生过任何事——玩家走到那儿，正文一无所知。用户要的「具备现实影响」，
   * 前提是它得先落进存档。
   *
   * 三条硬约束：
   *  ① 零模型调用：全是确定性纯函数，同一存档同一轮 → 同一结果，可回放核对；
   *  ② 意图池只从**已声明的势力/地点**派生（deriveIntents），不凭空捏一个宗门然后灭掉它；
   *  ③ 分级由证据决定：村口老人死了不记，势力/地点 + 终结义才记 major。
   */
  const worldAssets = buildAssetIndex({
    entities: ctx.entities,
    people: ctx.characters.map((c) => c.name),
    // 地点舞台：去过/听说的 + 世界书写下的地理。少了后一半，开局没打位置时世界就整天不推演。
    places: Array.from(new Set([...nextPlaces.known, nextPlaces.current, ...geoWords])).filter(Boolean),
  });
  const tickEvery = Number.isFinite(Number(rawExt.tickEveryRounds))
    ? Math.max(0, Math.trunc(Number(rawExt.tickEveryRounds)))
    : DEFAULT_TICK_EVERY;
  const tick = planWorldTick({
    prevSim: extBefore.sim || EMPTY_SIM,
    prevEvents: extBefore.worldEvents ? normalizeWorldEvents(extBefore.worldEvents) : [],
    assets: worldAssets.factions.length || worldAssets.places.length ? worldAssets : EMPTY_ASSETS,
    round: newRound,
    seed: stableSeed(session.id || session.sagaId || "saga"),
    every: tickEvery,
    // 势力缺席时由有名有姓的人兜底（开局模型常不输出实体，只认势力世界就永远不动）
    people: ctx.characters
      .map((c) => c.name)
      .filter((n) => !!n && n !== ctx.playAsName && n !== "主角"),
    // 敌对关系来自好感账本：欠到 -30 以下，世界才可能把它演成"找上门"。
    hostile: ctx.characters
      .filter((c) => typeof c.relationLevel === "number" && c.relationLevel <= -30)
      .slice(0, 3)
      .map((c) => ({ a: c.name, b: ctx.playAsName || "你", level: c.relationLevel! })),
  });

  /**
   * 「与此同时」（2026-11-27，配合「即时演算」定调）。
   *
   * tick 每轮都走（DEFAULT_TICK_EVERY=1），但算出来的事原本只进事件簿：
   * 正文里模型未必引用，玩家跑五轮世界换了三次当家人他一次都不知道。
   * 这里挑一条**跟他有关系**的（同地 / 熟人 / 天下事）跟在正文后，
   * 其余仍只进右栏「推演」——只在面板里，不打扰读正文。
   */
  const worldBeat = describeWorldBeat(tick.fresh, {
    place: nextPlaces.current,
    people: [...ctx.characters.map((c) => c.name), ctx.playAsName || ""].filter(Boolean),
    // 只按本轮正文是否点名判断在场；不能把已经离开的人永久锁在原地。
    presentNames: ctx.characters
      .map((c) => c.name)
      .filter((name) => !!name && String(parsed.narrative || "").includes(name)),
    limit: 1,
  });
  if (worldBeat.length) {
    // 显式三条都同步：不能依赖"consequences.world 与 attemptReceipt.worldLines 是同一引用"
    // 这种隐式事实（worldLog 就因此拿的是副本，改一处漏两处）。
    consequences.world = [...consequences.world, ...worldBeat];
    attemptReceipt.worldLines = consequences.world;
    attemptReceipt.worldBeat = worldBeat;
  }

  // 每轮一份快照：DELETE 撤回时能真回到上一轮的时钟与地点，而不是「正文退了、时间没退」。
  const prevHistory = (rawExt.worldHistory && typeof rawExt.worldHistory === "object" && !Array.isArray(rawExt.worldHistory))
    ? (rawExt.worldHistory as Record<string, unknown>)
    : {};
  const historyEntries = Object.entries(prevHistory)
    .filter(([k]) => /^\d+$/.test(k) && Number(k) < newRound)
    .slice(-199);
  const worldHistory = Object.fromEntries([
    ...historyEntries,
    [String(newRound), { clock: nextClock, places: nextPlaces }],
  ]) as Record<string, { clock?: WorldClock; places?: PlaceState; family?: any }>;

  /**
   * 社会交互（2026-11-17 夜）：**NPC 自己会动，而且走的是玩家那批函数**。
   *
   * 用户定调：「所有角色（含 NPC 与 NPC、NPC 与玩家）均通过同一交互页面和交互函数」。
   * 所以这里不另写一套 NPC 行为，只把现场喂给 `runSocialRound`：
   *   谁的动机够 → 先递帖（默认流程）→ 通了才传音 → 配额内一回合最多几件。
   *
   * 在场判定沿用场景层那条铁律：**上一段正文里出现过他的名字，才算在跟前**。
   * 不猜坐标、不假设同城，所以在场的人才能切磋/送礼/动手，远处的人只能递帖传音。
   */
  const playerName = ctx.playAsName || "你";
  const presentNames = ctx.characters
    .map((c) => c.name)
    .filter((n) => !!n && n !== playerName && String(parsed.narrative || "").includes(n));
  const bondEdges = [
    ...ctx.characters
      .map((c) => ({
        a: c.name,
        b: playerName,
        bond: detectBond(c.relationNote || c.relationReason || ""),
      }))
      .filter((x): x is { a: string; b: string; bond: BondKind } => !!x.bond),
    ...(extBefore.links || [])
      .filter((l) => !!l.bond)
      .map((l) => ({ a: l.a, b: l.b, bond: l.bond as BondKind })),
  ];
  const seededLinks = seedBondLinks({
    links: extBefore.links,
    bonds: bondEdges,
    round: newRound,
  });
  const social = runSocialRound({
    round: newRound,
    seed: stableSeed(`${session.id}-social`),
    playerName,
    here: nextPlaces.current || "",
    people: Array.from(new Set([...ctx.characters.map((c) => c.name), ...presentNames])).filter(
      (n) => !!n && n !== playerName
    ),
    placeOf: (name) =>
      name === playerName || presentNames.includes(name) ? nextPlaces.current || "" : lastKnownPlaceOf(extBefore.npcEvents, name),
    grudges: (extBefore.moods || [])
      .map((m) => ({ npc: m.name, heat: activeHeat(extBefore.moods, m.name, newRound), round: m.round }))
      .filter((g) => g.heat >= 6),
    worldContext: {
      inBattle: input.actionType === "combat",
      tension: input.actionType === "combat" ? "high" : "low",
    },
    npcEvents: extBefore.npcEvents,
    pendingInbound: extBefore.pendingInbound,
    bonds: bondEdges,
    links: seededLinks.links,
    threads: extBefore.threads,
    actions: extBefore.actions,
    relations: tick.sim.relations,
    playerRelations: Object.fromEntries(
      ctx.characters
        .filter((c) => typeof c.relationLevel === "number")
        .map((c) => [c.name, c.relationLevel as number])
    ),
    events: (tick.events || []).slice(-8).map((e) => ({ text: e.text, place: e.place, round: e.round })),
    budget: extBefore.agentBudget,
    // 「我手上有东西」——不能数到别人头上去（2026-11-27：items 里也有 NPC 的）
    hasItem: ctx.items.some((i) => isPlayerOwnedItem(i, playerName)),
  });

  // 玩家自己起的「要花时间的事」（P0-c）：正文里说「我去杀苏绾」→ 落 PendingAction，
  // 第一轮只摸时机，绝不写「他死了」。判据在 detectPlayerIntent 里（只认明确动词+已知人名）。
  const playerIntent = detectPlayerIntent({
    text: input.actionText || "",
    known: ctx.characters.map((c) => c.name).filter(Boolean),
    actor: playerName,
    round: newRound,
    seed: stableSeed(`${session.id}-player-intent`),
    place: nextPlaces.current || "",
  });
  const mergedActions = playerIntent
    ? [...(social.actions || []).filter((a) => a.id !== playerIntent.id), playerIntent]
    : social.actions;

  // 世界流水：玩家不看面板也知道"有人来找过我"（正文之外的世行）
  /**
   * 「起了头」的行动真到点了（2026-11-27）：送礼扣物、切磋/交手记情分。
   *
   * 真机踩到：送礼结算成 done，面板念「东西交到对方手上了」，包里那件东西却还在，
   * 情分也没动——文字说成了、账没动，就是假分量。这里把结算后的机械后果补齐：
   *   · 只认玩家自己起的（NPC 的账由 NPC 那条路记，别替他们结算两次）；
   *   · 只认 waiting → done/failed 的变化（settledSince），历史里翻到的不重复扣。
   */
  const settledAll = settledSince(extBefore.actions || [], mergedActions || []);
  let npcEventsForWrite = extBefore.npcEvents || [];
  let heardForWrite = extBefore.heard || [];
  if (social.relaySeeds?.length) {
    try {
      const pr = buildRelayBatchPrompt(social.relaySeeds);
      const rawRelay = await completeText(pr.system, pr.user, { temperature: 0.7, maxTokens: 320 }).catch(() => "");
      const relayedMsgs = parseRelayBatchAnswer(rawRelay, newRound);
      if (relayedMsgs.length) {
        const applied = applyNpcMessages({
          messages: relayedMsgs,
          heard: heardForWrite,
          events: npcEventsForWrite,
          round: newRound,
          seed: stableSeed(`${session.id}-relay`),
        });
        heardForWrite = applied.heard;
        npcEventsForWrite = applied.events;
      }
    } catch { /* 传话变形失败静默降级，不阻塞主回合 */ }
  }
  for (const e of settledAll) {
    if (e.ok && e.kind === "travel") {
      const act = (mergedActions || []).find((a) => a.id === e.id)
        || (mergedActions || []).find((a) => a.actor === e.actor && a.kind === "travel");
      const dest = act?.place || nextPlaces.current || "";
      if (dest) {
        npcEventsForWrite = appendEvent(npcEventsForWrite, {
          line: `${e.actor}到了${dest}`,
          kind: "move",
          who: [e.actor],
          knownBy: [e.actor],
          round: newRound,
          seed: stableSeed(`${session.id}-move-${e.actor}`),
        });
      }
    }
  }
  const settledActs = settledAll.filter((e) => e.actor === playerName);
  let socialRelations = social.relations || [];
  const settledLines: string[] = [];
  for (const e of settledActs) {
    if (!e.ok) continue;
    if (e.kind === "gift" && e.subject) {
      storedItemChanges = [
        ...dropDisposalDuplicates(storedItemChanges, e.subject),
        { operation: "consume" as const, name: e.subject, quantity: 1, owner: "主角" },
      ];
      settledLines.push(`你把${e.subject}交给了${e.target || "他"}`);
    } else if (e.kind === "spar" || e.kind === "fight") {
      settledLines.push(`你跟${e.target || "他"}${e.kind === "spar" ? "切磋" : "交手"}完了${e.ok ? "，各自心里有了数" : "，没占到便宜"}`);
    }
    if (e.delta && e.target) {
      const cur =
        socialRelations.find(
          (r) => (r.a === playerName && r.b === e.target) || (r.a === e.target && r.b === playerName)
        )?.level ?? 0;
      socialRelations = setRelation(
        { ...tick.sim, relations: socialRelations },
        playerName,
        e.target,
        cur + e.delta
      ).relations;
    }
  }

  /**
   * NPC 的动作终于落地了（2026-11-27）。
   *
   * 上面那一行原来直接 `.filter((e) => e.actor === playerName)` —— NPC 起的跨轮动作
   * **永远结算不到自己头上**：他下杀手、送礼、结交，全都停在计划里。
   * 于是「NPC 和玩家用同一套接口」只是句口号：同一个 PendingAction 表，
   * 玩家的能兑现，NPC 的不能。
   *
   * 现在拆两路，**用同一张表、同一套判据**，只是后果的去处不同：
   *   · 玩家那路：扣物、写「你」的行、涨情分（照旧）；
   *   · NPC 那路：只改世界——生死、情分、事件簿。不进正文，不通知玩家。
   *     他杀了谁，你可能二十回合后才知道，也可能永远不知道。
   */
  const npcKilled: Array<{ by: string; victim: string; place: string }> = [];
  /** 他这条线这一轮落下来的东西（进正文侧不写，只给回执/日志） */
  const npcLineLines: string[] = [];
  /**
   * 他自己办成的事（2026-11-27）：冲谁办的，办成就是一条世界事实。
   * `knownBy` 只有他——玩家不在其中，所以他摸你的底，你可能一辈子不知道。
   */
  const npcDeedEvents: WorldEvent[] = [];
  for (const e of settledAll) {
    if (e.actor === playerName) continue;
    if (!e.ok) continue;
    if (e.kind === "kill" && e.target) {
      npcKilled.push({ by: e.actor, victim: e.target, place: nextPlaces.current || "" });
    }
    if (e.delta && e.target) {
      const cur =
        socialRelations.find(
          (r) => (r.a === e.actor && r.b === e.target) || (r.a === e.target && r.b === e.actor)
        )?.level ?? 0;
      socialRelations = setRelation(
        { ...tick.sim, relations: socialRelations },
        e.actor,
        e.target,
        cur + e.delta
      ).relations;
    }
  }

  /**
   * 死了就是死了：和玩家杀人走同一个 markDead（幂等，第一次死在第几轮就永远第几轮）。
   * 事件 scope=local、knownBy 只写当事人——**不含玩家**，
   * 于是 `awarenessOf` 自然给 unknown：没人告诉他，他就不知道。
   */
  /**
   * 角色卡：一次读、一次写（2026-11-27 夜）
   *
   * 原来只有"有人被 NPC 杀了"才写卡。现在多了一样**每轮都要写**的东西：
   * 他自己那条线（`npc-line.ts`）。
   *
   * 判据：零模型、每轮推进、**不管玩家在不在场**。他手上那件事办成时，
   * 东西直接进 `storedItemChanges`（owner = 他），于是角色卡的「个人背包」
   * 里就真有了——不是记一句"他拿到了一把刀"。
   */
  let sheetsDirty = false;
  /**
   * 表里装不下的变更——留给本章章纲（用户：「填表没有的，总结章纲」）。
   *
   * **必须在 `if (session.sagaId)` 外面声明**：抽取在块内 push，落库（`extForWrite`）
   * 与章纲写入在块外读。第一版把它写在块内，结果 push 进了一个块外看不见的数组，
   * 「填表没有的进章纲」从未生效——编译器一报「找不到这个名字」才露出来。
   */
  const semanticOverflow: SemanticChange[] = [];
  /**
   * 这一轮的账本只读一次（2026-11-30）：抽取要势力名录，结算要写回。
   * 中间没有任何对 `causality` 的写入，所以一份快照就够——
   * 分开读会把同一份大 JSON 解析两遍，正是本项目反复踩过的浪费。
   */
  const turnLedgerRaw = session.sagaId
    ? (
        await prisma.gameSaga.findUnique({
          where: { id: session.sagaId },
          select: { causality: true },
        })
      )?.causality
    : undefined;
  let turnLedger = readNarrative(turnLedgerRaw);
  /** 势力变更单：抽取先攒着，等主流程读到账本再一起落（同一轮只解析一次） */
  const semanticFactionChanges: SemanticChange[] = [];
  /** 物品变更单：跟势力同一个理由——要账本里的物品卡，账本那拍才写回 */
  const semanticItemChanges: SemanticChange[] = [];
  /**
   * 账本那一拍才定下来的、仍然装不下的（势力字段名不像字段名等）。
   *
   * 必须单独一栏：`extMerged`（extensions 合并）在势力应用**之前**就去算了，
   * 后来 push 进 `semanticOverflow` 的这批没人再读——那是「静默失效」的老毛病。
   * 这批在函数末尾补写一次 extensions，才算真的落库。
   */
  const semanticLateOverflow: SemanticChange[] = [];
  if (session.sagaId) {
    const sagaRow = await prisma.gameSaga.findUnique({
      where: { id: session.sagaId },
      select: { characterSheets: true, sourceSnapshot: true, worldSettings: true },
    });
    /* 世界开关（2026-11-27）：全开 = 角色卡上的每个人都过日子；关掉 = 只有自己开了 live 的人动 */
    const worldSettings = normalizeWorldSettings(sagaRow?.worldSettings);
    const sheetsMap: Record<string, any> =
      sagaRow?.characterSheets && typeof sagaRow.characterSheets === "object"
        ? { ...(sagaRow.characterSheets as Record<string, any>) }
        : {};

    // 名单不能只看 characterSheets（真机踩到）：角色卡接口 GET 会把「建本时的角色」
    // 和「项目角色卡」**当场合成**成初始壳返回，但从不写库——所以库里常常只有玩家本人一张。
    // 只看库 = 全世界只有玩家在过日子。这里按同一份来源把名单补齐（读，不写）。
    let snapChars: any[] = [];
    try {
      const snap = sagaRow?.sourceSnapshot ? JSON.parse(sagaRow.sourceSnapshot) : null;
      snapChars = Array.isArray(snap?.characters) ? snap.characters : [];
    } catch { /* 坏快照就当没有 */ }
    const roster: Record<string, Record<string, any>> = { ...sheetsMap };
    for (const c of snapChars) {
      const n = typeof c?.name === "string" ? c.name.trim() : "";
      if (!n || roster[n]) continue;
      roster[n] = {
        name: n,
        ...(typeof c.role === "string" && c.role ? { role: c.role } : {}),
        ...(typeof c.background === "string" && c.background ? { background: c.background } : {}),
        // 关系也要带过来（真机踩到）：不然"他和谁有仇"这条动机在建本时就丢了，
        // 有仇的人一辈子不会起心，世界安静得像没人。
        ...(Array.isArray(c.relations) && c.relations.length ? { relations: c.relations } : {}),
      };
    }

    // ① 死了就是死了：和玩家杀人走同一个 markDead（幂等）
    for (const k of npcKilled) {
      sheetsMap[k.victim] = markDead(sheetsMap[k.victim] || { name: k.victim }, newRound);
      sheetsDirty = true;
    }

    /**
     * ② 这一轮正文里点到谁身上的**藏着的东西**，就算玩家看见了（2026-11-27 用户定）。
     *
     * 「语义物品」：不是靠界面翻他的背包，是正文里写到的那件东西才算数。
     * 模型写在正文里，说明它已经检索到了；这里只负责把它记进"你已知"，
     * 之后角色卡的「个人背包」才会显示——没被写到的，连"还有几件"都不提示。
     */
    const seenPicks = unseenHiddenPicks({
      narrative: String(parsed.narrative || ""),
      items: ctx.items,
      playerName,
      known: Object.fromEntries(
        Object.entries(sheetsMap).map(([n, s]) => [
          n,
          Array.isArray((s as any)?.revealed?.inventory)
            ? ((s as any).revealed.inventory as Array<{ name?: string }>).map((x) => String(x?.name || ""))
            : [],
        ])
      ),
    });
    for (const pick of seenPicks) {
      const s = sheetsMap[pick.owner] || { name: pick.owner };
      const rev = s.revealed && typeof s.revealed === "object" ? s.revealed : {};
      const inv = Array.isArray(rev.inventory) ? rev.inventory.slice(-20) : [];
      if (inv.some((x: any) => String(x?.name || "") === pick.name)) continue;
      rev.inventory = [...inv, { name: pick.name, desc: "你在正文里看见了它", round: newRound }];
      s.revealed = rev;
      sheetsMap[pick.owner] = s;
      sheetsDirty = true;
    }

    // ② 他自己的日子：起心 → 推进 → 办成
    for (const [who, raw] of Object.entries(roster)) {
      if (!shouldLive({ name: who, sheet: raw, settings: worldSettings, playerName })) continue;
      const sheet = raw as Record<string, any> | null;
      if (!sheet) continue;

      /**
       * 一并把卡建出来（2026-11-27 用户当场定）：
       * 「可以一并建立角色卡，npc 角色的行动也可丰满其角色卡」。
       * 原来这些人的卡只活在 GET 的临时合成里——库里没有，于是他的行动无处可写。
       * 现在：名单上的人先有卡，卡上再长他的事。**卡是地基，不是展示品。**
       */
      if (!sheetsMap[who]) {
        sheetsMap[who] = { ...sheet, createdAt: new Date().toISOString() };
        sheetsDirty = true;
      }

      const pursuit = normalizePursuit(sheet.pursuit);

      /**
       * 心境（2026-11-27）：一等数据，不是装饰。
       *
       * 用户举的例子——嘴上说不救，心里焦得自己去救了——这一层必须先存在，
       * 模型才有东西可演。这里只做**推导**（不花模型）：压着什么事、手上办到几成、
       * 跟谁有牵。下一拍写正文时，`moodToPromptLine` 会把它翻成可演的动作倾向。
       */
      const tie = socialRelations.find(
        (r) => (r.a === who && r.b === playerName) || (r.a === playerName && r.b === who)
      )?.level;
      const mood = deriveMood({
        burden: typeof sheet.burden === "string" ? sheet.burden : "",
        tie: typeof tie === "number" ? Math.abs(tie) : 0,
        progress: pursuit ? pursuit.step / Math.max(1, pursuit.of) : 0,
      });
      if (JSON.stringify(sheet.mood || null) !== JSON.stringify(mood)) {
        sheet.mood = mood;
        sheetsDirty = true;
      }
      if (!pursuit) {
        /**
         * 刚办完事的人不会立刻起新心（真机踩到：老陈的刀打完，下一轮又开始打刀，无限刷）。
         * 歇三拍——这不是省成本，是"人办完一件事要缓一缓"。
         */
        const lastRound = Number(sheet.lastAct?.round) || 0;
        if (lastRound > 0 && newRound - lastRound < 3) continue;

        // 起心这一轮不推进——他刚开始办，不可能一上手就办成
        const seeded = seedPursuit({
          name: who,
          role: typeof sheet.role === "string" ? sheet.role : "",
          title: typeof sheet.title === "string" ? sheet.title : "",
          background: typeof sheet.background === "string" ? sheet.background : "",
          relations: Array.isArray(sheet.relations) ? sheet.relations : [],
          place: typeof sheet.status?.location === "string" ? sheet.status.location : "",
          round: newRound,
        });
        if (!seeded) continue;
        sheet.pursuit = seeded;
        sheet.lastAct = { line: `他起了一个念头：${seeded.what}。`, round: newRound };
        sheetsMap[who] = sheet;
        sheetsDirty = true;
        continue;
      }

      const adv = advancePursuit(pursuit, newRound);
      sheet.lastAct = { line: adv.line, round: newRound };
      if (adv.done) {
        /**
         * 「他也会失败」（2026-11-27）：不是 step 到 of 就自动成。
         * 走同一套语义判定 `judgeDeed`——他要办的事有多难、对方多防备、他多大本钱。
         * 不成也有不成的内容：这件事没办下来，他还会再起心。
         */
        const verdict = judgeDeed({
          actor: who,
          what: pursuit.what,
          force: 50,
          guard: 40,
          round: newRound,
          seed: stableSeed(`${who}|${pursuit.what}|${pursuit.since}`),
        });

        if (verdict.band === "foiled") {
          // 没办成：不产出，从头再来（他也不是神）
          sheet.lastAct = { line: `${pursuit.what}——没办成。${verdict.line}`, round: newRound };
          sheet.pursuit = { ...pursuit, step: 1, since: newRound };
          sheetsMap[who] = sheet;
          sheetsDirty = true;
          continue;
        }

        delete sheet.pursuit;
        const born = adv.yield ? pursuitItem({ ...pursuit, yield: adv.yield }, newRound) : null;
        // 同名的不给他第二件：手上已经有一把一样的刀，再打一把不是"过日子"，是刷装备。
        const dup = born
          ? ctx.items.some((i) => i.name === born.name && String(i.owner || "") === who)
          : false;
        if (born && !dup) {
          /**
           * 东西从谁手上来的（`yield.from`）就走 `transfer`——**他拿的是别人的东西**，
           * 世界上的物件没有凭空多出一件。这是"他的行动改世界"的最小落点。
           */
          storedItemChanges = [
            ...storedItemChanges,
            pursuit.yield?.from
              ? { operation: "transfer" as const, name: born.name, quantity: 1, owner: who }
              : { operation: "gain" as const, name: born.name, quantity: 1, owner: who },
          ];
          npcLineLines.push(
            pursuit.yield?.from
              ? `${who}从${pursuit.yield.from}那儿拿走了${born.name}`
              : `${who}弄到了一件东西：${born.name}`
          );
        } else if (dup) {
          npcLineLines.push(`${who}又做了一件一样的东西，没往家里拿`);
        }

        // 他冲谁办的事，办成就是一条世界事实（只有他自己知道）
        if (pursuit.target && pursuit.target !== who) {
          npcDeedEvents.push({
            id: `npc-deed-${who}-${pursuit.target}-${newRound}`,
            tick: 0,
            round: newRound,
            scope: "local",
            place: pursuit.place || "",
            text: `${who}把${pursuit.target}的底摸清了。`,
            // 不能是 minor：`appendEvents` 只收 notable / major，
            // 写 minor 等于"什么也没发生"（真机：办成了，簿子上找不到）。
            importance: "notable",
            knownBy: [who],
            source: `npc:${who}`,
          });
        }
        /**
         * 行动丰厚他的卡（2026-11-27 用户当场定）：
         * 办成的事记成一条「事迹」，卡上看得见——以后跟他说话、他再做事，这是他的经历。
         * 只留最近 8 条：卡不是流水账。
         */
        if (pursuit.what) {
          const prevDeeds = Array.isArray(sheet.deeds) ? sheet.deeds : [];
          sheet.deeds = [
            ...prevDeeds,
            { round: newRound, text: `${pursuit.what}——办成了。` },
          ].slice(-8);
        }
      } else if (adv.pursuit) {
        sheet.pursuit = adv.pursuit;
      }
      sheetsMap[who] = sheet;
      sheetsDirty = true;
    }

    /**
     * 语义抽取（2026-11-30）：正文写完了，世界跟着变。
     *
     * 用户原话：「他灭了 A 城……那么就会发生」。不做这一步的话，那句话只留在
     * NPC 自己的传记里，玩家走到临江渡照样有集市——模型照着**世界数据**写，
     * 不照着自己上一轮写出来的正文写。
     *
     * 三道闸在 `parseSemanticChanges` 里：原文对不上、名字不认识、不可逆的事
     * 写成「眼看要」——整条丢弃。所以抽错不会污染世界，只会少变一次。
     *
     * 失败静默：世界少变一次可以忍，把玩家这一轮拖垮不能忍。
     */
    if (worldSettings.semanticExtract) {
      const t0 = Date.now();
      try {
        const scope = {
          people: Array.from(
            new Set([
              ...Object.keys(sheetsMap).filter((n) => n && n !== playerName),
              // 世界卡里的角色（作者写好的那批人）也要能认——他们时常还没被拍成卡
              ...(ctx.cardNames?.people || []).filter((n) => n !== playerName),
            ])
          ),
          /**
           * 地名清单必须带上**世界书地理键**（`geoWords`）。
           *
           * 只给 `known` 会漏掉最要命的一种：混世魔王灭了玩家没去过的 A 城——
           * A 城不在 `places.known` 里（玩家没去过），于是这一条抽不出来，
           * 世界没变，而且**一声不响**。这正是「世界不记得」的静默失效版。
           */
          places: Array.from(
            new Set(
              [
                ...(nextPlaces.known || []),
                nextPlaces.current,
                ...geoWords,
                // 世界卡里的地名全带上（2026-11-30 用户：「语义层获取的是世界卡信息」）。
                // 只给 known + 本轮注入的 geoWords 会漏掉最难的一种：
                // NPC 灭了玩家没去过、这一轮又没被注入的城。
                ...(ctx.cardNames?.places || []),
              ].filter(Boolean)
            )
          ),
          items: Array.from(
            new Set([
              ...(ctx.items || []).map((i) => String(i?.name || "")).filter(Boolean),
              ...(ctx.cardNames?.items || []),
              // 本轮新出现的物品也要给语义层认名机会，否则“漏报 CI → 永远不在清单 → 补不回背包”。
              ...acceptedItemChanges.map((c) => c.name).filter(Boolean),
              ...acceptedNewEntities
                .filter((e) => e.type === "item" || e.type === "object")
                .map((e) => e.name)
                .filter(Boolean),
            ])
          ),
          /**
           * 势力名录：账本里 faction 卡的卡名 + 世界卡里的势力（2026-11-30）。
           *
           * 之前这里留空是怕模型乱写，代价是「他灭了天机阁」永远抽不出来。
           * 现在两头都堵上了：这里的清单给已知的，`parseSemanticChanges` 只额外放行
           * **正文里字面出现过**的新名字——既不瞎编，也不瞎漏。
           */
          factions: Array.from(
            new Set([
              ...turnLedger.worldCards
                .filter((c) => c.category === "faction")
                .map((c) => String(c.title || "").trim())
                .filter(Boolean),
              ...(ctx.cardNames?.factions || []),
            ])
          ),
        };
        const answer = await (client as any)
          .chat({
            model: llmConfig.writerModel,
            messages: [
              { role: "system", content: buildSemanticPrompt(scope) },
              { role: "user", content: `正文：\n${parsed.narrative}` },
            ],
            temperature: 0,
            maxTokens: 500,
            role: "writer",
          })
          .catch(() => null);
        const raw = typeof answer?.content === "string" ? answer.content : "";
        if (raw.trim()) {
          const { changes, rejected } = parseSemanticChanges(raw, scope, parsed.narrative);
          if (rejected.length) {
            console.warn(
              `[game/semantic] 丢弃 ${rejected.length} 条（${rejected.map((r) => r.reason).join(",")}）`
            );
          }
          if (changes.length) {
            // 持有者明确转为玩家、但 CI 漏报/被过滤的物品，在这里补入背包。
            // 只补当前账上没有的名字；数量固定 1，避免同一条 CHANGE 每轮重复累加。
            const recovered = recoveredPlayerItemChanges({
              changes,
              playerName,
              knownItemNames: scope.items,
              existingNames: ctx.items.map((i) => i.name),
              blocked: attempt.outcome === "blocked",
            });
            if (recovered.length) {
              storedItemChanges = [...storedItemChanges, ...recovered];
              console.log(`[game/item-recovery] 正文持有关系补账：${recovered.map((c) => c.name).join("、")}`);
            }
            const out = applySemanticChanges({
              places: nextPlaces,
              sheets: sheetsMap,
              changes,
              round: newRound,
              by: playerName,
            });
            nextPlaces = out.places;
            // 人物卡只回写被改的那几张（applyPersonChanges 是浅拷贝，未改的仍是原引用）
            for (const [who, card] of Object.entries(out.sheets)) {
              if (sheetsMap[who] && sheetsMap[who] !== card) {
                sheetsMap[who] = card;
                sheetsDirty = true;
              }
            }
            /**
             * 表装不下的，交给章纲（用户 2026-11-30：「填表没有的，总结章纲」）。
             * 这里**不许静默丢**——丢了就等于那句话从没发生过。
             *
             * 势与物在这里分流：它们都要写账本，而账本的写回在同步步（`syncRound`）
             * 那一拍，所以先攒着，到那儿一起应用，本章只读一次账本。
             */
            for (const c of out.overflow) {
              if (c.kind === "faction") semanticFactionChanges.push(c);
              else if (c.kind === "item") semanticItemChanges.push(c);
              else semanticOverflow.push(c);
            }
            if (out.applied.length) {
              console.log(
                `[game/semantic] 世界变了（${Date.now() - t0}ms）：` +
                  out.applied.map((c) => `${c.who}·${c.field}→${c.to}`).join("；")
              );
            }
          }
        }
      } catch {
        /* 抽取失败不影响本轮 */
      }
    }

    /**
     * 玩家这一轮，所有活着的人都要留下一笔（2026-11-30）。
     *
     * 用户原话：「玩家正文生成完，信息为玩家去了虞城并且该 npc 跟着，
     * 那么 npc 视角他不能不记得或者没发生」。所以这一步**不看他这一拍有没有被拍**——
     * 只要他有自己的日子（`shouldLive` 通过、没死），世界发生过的事他就得知道。
     *
     * 存原文而不是摘要：摘要把「虞城」压成「出了趟门」，而那两个字正是不能丢的。
     * 只留最近 4 轮——够他接得上话，又不至于把卡撑爆。
     * 同轮重复进来（重试/重放）不重复记。
     */
    const turnRecord = {
      round: newRound,
      at: nextPlaces.current || "",
      text: squeezeForNpc(parsed.narrative, 600),
    };
    /**
     * 感知门不能反：先发生，再决定他知不知道。
     *
     * 一律同步＝他是全知的——玩家独自潜入密室，远在临州的人也会知道，
     * 下一章他就会说出自己不该知道的事。所以判据只有两条，且**取宽**：
     *   · 同地（他就在这儿，看得见）
     *   · 正文点了他名（他跟着、他参与了、他就在场）
     * 宁可多给也不能少给——少给就是用户点名的「不记得」。
     *
     * 记忆与生章共用这一条：他不知道的事，不许进他的记忆，也不许进他的提示词。
     */
    const knowsThisTurn = (who: string, sheet: any): boolean => {
      if (!who) return false;
      if (String(parsed.narrative || "").includes(who)) return true;
      const hisPlace = typeof sheet?.status?.location === "string" ? sheet.status.location : "";
      return !!turnRecord.at && hisPlace === turnRecord.at;
    };

    let witnessedAdded = 0;
    for (const [who, s] of Object.entries(sheetsMap) as Array<[string, any]>) {
      if (!s || typeof s !== "object") continue;
      if (!shouldLive({ name: who, sheet: s, settings: worldSettings, playerName })) continue;
      if (!knowsThisTurn(who, s)) continue;
      const arr: any[] = Array.isArray(s.witnessed) ? s.witnessed : [];
      if (arr.some((w: any) => Number(w?.round) === newRound)) continue;
      s.witnessed = [...arr, turnRecord].slice(-4);
      witnessedAdded++;
    }
    if (witnessedAdded) sheetsDirty = true;

    if (sheetsDirty) {
    await prisma.gameSaga.update({
        where: { id: session.sagaId },
        data: { characterSheets: sheetsMap as any },
      });
    }

    /**
     * 这一拍镜头给谁（2026-11-27：可以全开，只要是角色卡）。
     *
     * 挑法不再只是"进度最高"：同处一地、正朝这边来、跟玩家有牵、事情快办成、
     * 太久没被拍——分别加权（口径在 `npc-scene.ts`，有 25 项单测钉着）。
     *
     * `chaptersPerRound` 是**物理上限**（一次请求能跑几次生成），不是内容上限：
     * 没被拍的照走零模型推进，只是这一拍没有正文。
     * fire-and-forget：玩家已经拿到自己的正文，他们的章在后台写；失败也不影响玩家。
     */
    const focusList = Object.entries(sheetsMap)
      .filter(([who, s]: [string, any]) =>
        shouldLive({ name: who, sheet: s, settings: worldSettings, playerName }) && !!s?.pursuit
      )
      .map(([who, s]: [string, any]) => {
        const tie = socialRelations.find(
          (r) => (r.a === who && r.b === playerName) || (r.a === playerName && r.b === who)
        )?.level;
        const chapters = Array.isArray(s?.chapters) ? s.chapters : [];
        return focusCandidateFromPursuit({
          name: who,
          pursuit: normalizePursuit(s?.pursuit),
          place: typeof s?.status?.location === "string" ? s.status.location : undefined,
          tie: typeof tie === "number" ? Math.abs(tie) : undefined,
          lastChapterRound: chapters.length
            ? Number(chapters[chapters.length - 1]?.round) || undefined
            : undefined,
        });
      });
    const queue = pickFocusCandidates(
      focusList,
      { playerPlace: nextPlaces.current || undefined, round: newRound },
      worldSettings.chaptersPerRound
    );
    for (const c of queue) {
      void writeNpcChapter({
        sagaId: session.sagaId,
        playerName,
        name: c.name,
        round: newRound,
        // 先玩家再 NPC：玩家正文此刻已成型。但只有**他知情**时才给他——
        // 他在别处过自己的日子，就没道理知道玩家这轮干了什么（感知门不能反）。
        playerTurnText: knowsThisTurn(c.name, sheetsMap[c.name]) ? parsed.narrative : undefined,
      }).catch(() => {});
    }
  }
  const npcKillEvents: WorldEvent[] = npcKilled.map((k) => ({
    id: `npc-kill-${k.by}-${k.victim}-${newRound}`,
    tick: 0,
    round: newRound,
    scope: "local" as const,
    place: k.place,
    text: `${k.victim}没了。${k.place ? `就在${k.place}。` : ""}`,
    importance: "major" as const,
    knownBy: [k.by] as string[],
    source: `action:${k.by}`,
  }));

  const socialLines = [...social.fresh, ...settledLines, ...social.severed.map((s) => `${s.by}断了与${s.other}的传音`)].slice(-6);
  const worldLogWithSocial = [...worldLog, ...socialLines].slice(-20);

  const extForWrite = serializeExtensions({
    ...extNext,
    clock: nextClock,
    places: nextPlaces,
    worldLog: worldLogWithSocial,
    worldHistory,
    // 推演结果落库：不落的话，下一轮提示词里就没有"这世界发生过什么"，
    // 玩家走进废墟，模型还在写香火鼎盛。
    sim: { ...tick.sim, relations: socialRelations },
    // NPC 杀人也上簿（2026-11-27）：knownBy 只有凶手，玩家不在其中——
    // 于是他不走到那儿、没人告诉他，就永远不会知道。
    // 他自己办成的事（摸谁的底）同理：玩家不知道，但世界记着。
    worldEvents: npcKillEvents.length || npcDeedEvents.length
      ? appendEvents(normalizeWorldEvents(tick.events), [...npcKillEvents, ...npcDeedEvents])
      : tick.events,
    tickEveryRounds: tickEvery,
    attempts: { ...(rawExt.attempts || {}), [String(newRound)]: attemptReceipt },
    // 社会交互：与社交接口写同一批键（links / threads / actions / drives / socialLog），
    // 所以面板上看到的和存档里的是同一份，不会出现「面板有、刷新就没」。
    links: social.links,
    threads: social.threads,
    actions: mergedActions,
    drives: social.drives,
    socialLog: social.log,
    npcEvents: npcEventsForWrite,
    heard: heardForWrite,
    undercurrents: social.intents || [],
    offers: expireOffers(matchFulfilledOffers(extBefore.offers, storedItemChanges, playerName).offers, newRound),
    itemRumors: extBefore.itemRumors,
    rumorPromotedChapter: extBefore.rumorPromotedChapter,
    pendingInbound: social.pendingInbound,
    /**
     * 表外变更落库（2026-11-30）：这是「填表没有的，总结章纲」的中间站。
     * 抽取当场交出的 `overflow` 若只留在函数里，收束时那个函数早退出了——
     * 之前它就是这么丢的：push 进了一个没人读的数组。
     * 上限 30 条，按章累积；跨章不继承（章纲已经记住它了）。
     */
    ...(semanticOverflow.length
      ? {
          overflow: [
            ...(rawExt.overflow || []),
            ...semanticOverflow.map((c) => ({
              round: newRound,
              kind: c.kind,
              who: c.who,
              field: c.field,
              to: c.to,
            })),
          ].slice(-EXT_CAPS.overflow),
        }
      : {}),
  });
  let updatedItems = applyItemChanges(ctx.items, storedItemChanges, newRound);

  // 合并实体
  const existingEntities = ctx.entities;
  const acceptedEntities = acceptedNewEntities.filter(
    (ne) => !existingEntities.find((e) => e.name === ne.name)
  );
  /**
   * 实体兜底（2026-11-27）：模型漏写 `===新实体===` 时（真机实证：三垣江湖第一章
   * 跑满 3 轮，正文里苏问渠/灰袍年轻人全在，落库 entities=0），把正文里出现的
   * **项目角色名**直接补进账。只补人物——地名不从正文猜，猜出来就是假牌。
   */
  const rescuedEntities = rescueEntitiesFromNarrative({
    narrative: parsed.narrative,
    existing: [...existingEntities, ...acceptedEntities],
    knownCharacters: ctx.characters,
    playerName: ctx.playAsName || "",
    limit: 4,
  });
  const newEntities = [...acceptedEntities, ...rescuedEntities];
  const allEntities = [
    ...existingEntities,
    ...newEntities.map((ne) => ({
      ...ne,
      firstSeenRound: session.currentRound + 1,
    })),
  ];

  // 持久化前最终核对 abort：若用户已在流式期停止（signal 透传，阿游 P0-1），
  // 此处丢弃本轮——不提交 gameState/session，不创建孤儿世界卡词条，与「停止=放弃本轮」语义一致，
  // 后端权威态停在 N，前端 abort 后 GET /api/game/state 对账读到 N，前后端不再错位。
  if (signal?.aborted) {
    return;
  }

  // 6.5 世界卡物品联动：游戏新获得的物品，若无对应 item 类世界书词条则自动补充（保留已有物品词条）
  // 批量查询去重（FIX-10 低风险项）：把循环内 N 次 findMany 合并为 1 次。
  const gainItems = storedItemChanges
    .filter((c) => c.operation === "gain")
    .map((c) => ({ name: c.name, owner: (c as any).owner || "主角" }));
  // 2026-11-26 收敛：游戏本（saga）有自己的一本账——syncRound 会把 gain 物品登记成
  // SagaWorldCard(category:"item")，"设定"页与注入都读它。再往小说世界书写一份，
  // 只会得到一批永远 pending、游戏界面又看不见的词条（自产自销，纯污染）。
  // 只有「小说章节游戏」（node 路径）没有 saga 账本，才需要写小说世界书当唯一账本。
  if (gainItems.length > 0 && !session.sagaId) {
    await ensureItemLorebooks(session.projectId, gainItems);
  }

  /**
   * 实体回流（2026-11-27）：node 路径没有 saga 账本，新出现的人/势力/地点此前只活在
   * gameState.entities 里——退出这局就查无此人，小说侧名录里没有他、下一章的游戏里也没有。
   * 现在落成小说资产（人物卡 / 世界书词条），一律 pending，作者点确认才算数。
   * 失败不阻断本轮：正文已经生成并要落库，回流是附加动作。
   */
  if (!session.sagaId && newEntities.length > 0) {
    await ensureEntityCards(session.projectId, newEntities as GameEntity[]).catch((e: unknown) => {
      console.warn("[game] 实体回流失败（不影响本轮）", e instanceof Error ? e.message : e);
    });
  }

  /**
   * 新角色自动建卡（2026-11-27 用户定）
   *
   * 用户原话：「LLM 自己做出现正文一个新角色（普通 NPC 没必要），其大致角色卡、
   * 亲密关系、势力、背景都是有的……不需要专门来这里填充角色卡。」
   *
   * 原来这里只有 `!session.sagaId`（章节模式）才建卡——游戏本里冒出来的人
   * 只活在 gameState.entities，退出就查无此人。现在游戏本也建，而且**建的时候就把
   * 大概的样子长出来**（一次调用补一批），玩家点开角色卡看到的就是个像样的人。
   *
   * fire-and-forget：正文已经给玩家了，卡在后台长；失败不影响这一轮。
   */
  if (session.sagaId && newEntities.length > 0) {
    void ensureSagaCards(session.sagaId, newEntities as Array<{ name: string; type?: string; description?: string }>)
      .catch((e: unknown) => {
        console.warn("[game] 游戏本建卡失败（不影响本轮）", e instanceof Error ? e.message : e);
      });
  }
  // 已有角色卡的头像补齐（2026-12-05 用户令）：不靠「新建角色」才画，
  // 每轮后台最多补 3 张；纯称号/无名者由准入过滤掉。
  if (session.sagaId) {
    void ensureMissingAvatars(session.sagaId, 3).catch((e: unknown) => {
      console.warn("[game] 补齐角色头像失败（不影响本轮）", e instanceof Error ? e.message : e);
    });
  }

  // 第 6 期：传闻升格真实物品（推进一拍零模型段，每拍 cap 1，每章安全阀 cap 2）
  {
    const toPromote = promotableRumors(extForWrite.itemRumors, {
      chapterEstablished: extForWrite.rumorPromotedChapter || 0,
      capPerChapter: 2,
      capPerTick: 1,
    });
    if (toPromote.length) {
      let nextRumors = extForWrite.itemRumors || [];
      let nextWorldEvents = extForWrite.worldEvents || [];
      let promotedCount = extForWrite.rumorPromotedChapter || 0;
      for (const rm of toPromote) {
        const res = establishRumor({
          rumor: rm,
          worldCards: turnLedger.worldCards,
          items: updatedItems,
          worldEvents: nextWorldEvents,
          round: newRound,
        });
        turnLedger = { ...turnLedger, worldCards: res.worldCards };
        updatedItems = res.items;
        nextWorldEvents = res.worldEvents;
        nextRumors = nextRumors.map((x) => (x.name === rm.name ? res.rumor : x));
        promotedCount += 1;
      }
      extForWrite.itemRumors = nextRumors;
      extForWrite.worldEvents = nextWorldEvents;
      extForWrite.rumorPromotedChapter = promotedCount;
    }
  }

  // 7. 持久化本轮状态
  const newTotalWords = session.totalWords + wordCount;
  const finalProgress = parsed.plotProgress > 0 ? parsed.plotProgress : session.plotProgress;

  // 7→8 两步写包进事务：避免「gameState 已落库、session 未更新」之间断流留下孤儿态（阿游 P0-2）。
  // 提交时机：仅在解析成功、即将产出 game_done 的这一步提交；流式 token 阶段不落库，
  // 故不存在「流式中间提前提交」。若用户停止/断网，后端已提交的权威态由前端 abort 后
  // GET /api/game/state 对账回拉覆盖（reconcileFromSummary），自愈前后端错位。
  // Round12 A1：gameState 现已落库 @@unique([sessionId, round])（schema.prisma:376），
  // 并发/重试写入同 round 会抛 P2002。改用 upsert：存在则更新、不存在则创建，幂等且不抛错，
  // 与下方 gameSession.update 同处一事务，保持原子性、不留孤儿态。
  // 写前重读（2026-11-21 并发 bug 修复）：模型调用几十秒期间，玩家可能在聊天窗写
  // chatMemos/chatRead，或面板改了推演节奏。extForWrite 派生自请求开始那份快照，
  // 整份写回会静默吞掉这些。只覆盖引擎本轮真正负责的键，其余以最新快照为底。
  const freshExt = await prisma.gameSession.findUnique({
    where: { id: session.id }, select: { extensions: true },
  });
  const extMerged = mergeExtensions(freshExt?.extensions ?? rawExt, {
    causality: extForWrite.causality,
    declaredFacts: extForWrite.declaredFacts,
    goals: extForWrite.goals,
    clock: extForWrite.clock,
    places: extForWrite.places,
    worldLog: extForWrite.worldLog,
    worldHistory: extForWrite.worldHistory,
    sim: extForWrite.sim,
    worldEvents: extForWrite.worldEvents,
    tickEveryRounds: extForWrite.tickEveryRounds,
    attempts: extForWrite.attempts,
    links: extForWrite.links,
    threads: extForWrite.threads,
    actions: extForWrite.actions,
    drives: extForWrite.drives,
    socialLog: extForWrite.socialLog,
    npcEvents: extForWrite.npcEvents,
    heard: extForWrite.heard,
    undercurrents: extForWrite.undercurrents,
    offers: extForWrite.offers,
    itemRumors: extForWrite.itemRumors,
    rumorPromotedChapter: extForWrite.rumorPromotedChapter,
    pendingInbound: extForWrite.pendingInbound,
  });

  await prisma.$transaction([
    prisma.gameState.upsert({
      where: { sessionId_round: { sessionId: session.id, round: newRound } },
      create: {
        sessionId: session.id,
        round: newRound,
        playerAction:
          input.selectedOption != null
            ? `选择选项${input.selectedOption}${selectedOptionText ? `：${selectedOptionText}` : ""}`
            : (input.actionText || ACTION_TYPE_LABELS[input.actionType] || "自定义行动"),
        narrative: parsed.narrative,
        options: finalOptions as any,
        entities: allEntities as any,
        items: updatedItems as any,
        plotProgress: finalProgress,
        wordCount,
      },
      update: {
        playerAction:
          input.selectedOption != null
            ? `选择选项${input.selectedOption}${selectedOptionText ? `：${selectedOptionText}` : ""}`
            : (input.actionText || ACTION_TYPE_LABELS[input.actionType] || "自定义行动"),
        narrative: parsed.narrative,
        options: finalOptions as any,
        entities: allEntities as any,
        items: updatedItems as any,
        plotProgress: finalProgress,
        wordCount,
      },
    }),
    prisma.gameSession.update({
      where: { id: session.id },
      data: {
        currentRound: newRound,
        totalWords: newTotalWords,
        plotProgress: finalProgress,
        // 每轮都写：attempts 回执要跨刷新可见（因果没变也要写）
        extensions: extMerged as any,
      },
    }),
  ]);

  // 地点自动生图（2026-12-02 用户令「任何地点 LLM 有默认外貌先推演出来」）：
  // 开关在设置里（autoPlaceImage，默认关——画图烧额度，由玩家按类决定）。
  // 这一轮「动身去了」和「新冒出来的」地方各画一张，一次最多 2 张、串行防 429；
  // 失败就算了——玩家随时可以在地图上手动画。
  void (async () => {
    try {
      if (!(await autoPlaceImageEnabled()) || !session.sagaId) return;
      const targets = Array.from(
        new Set(
          [
            travel?.to || "",
            ...acceptedNewEntities.filter((e) => e.type === "location" && e.name).map((e) => String(e.name).trim()),
          ].filter(Boolean)
        )
      ).slice(0, 2);
      for (const name of targets) {
        await generatePlaceImage({ sessionId: session.id, name }).catch(() => null);
      }
    } catch {
      /* 自动画地点图失败不影响任何东西 */
    }
  })();

  // R9 跨章：游戏本同步存一份因果到 saga.causality，下一章开局继承
  // （章节会话各自独立，不同步就等于每章因果清零）。
  //
  // 2026-11-14 叙事系统移植：这里从「整列覆盖为裸数组」改成「读旧信封 → 协同推进 → 写回」。
  // 原来直接写 settledSeeds 会冲掉同一个信封里的叙事账本（故事线/伏笔/世界卡/编年），
  // 也会让非因果变化轮的跨章种子丢失。现在每轮都推进一次账本，五套系统共用这次演算。
  let narrativeDiscoveries: NarrativeDiscovery[] = [];
  let familyAdvancedBirthIds: string[] = [];
  if (session.sagaId) {
    /**
     * 账本不在这里再查一次（2026-11-30）：causality 上面抽取那一步已取过（`turnLedgerRaw`）。
     * worldSettings 还是要读——这一块在 `if (session.sagaId)` 之外，拿不到那层的作用域。
     */
    const prevSaga = await prisma.gameSaga.findUnique({
      where: { id: session.sagaId },
      // worldSettings 只为了拿「线的走法」（2026-11-29）：工作台选的那一档决定
      // 本轮允不允许自己开新线、多容易开；它不影响正文。
      select: { worldSettings: true },
    });
    const prevRaw = turnLedgerRaw;
    /**
     * 势力落到账本（2026-11-30）：新势力建**待审**卡，已有卡只改那一栏。
     *
     * 为什么放在这里而不是抽取当场：账本这一拍才写回，抽取时手里的还是一份只读快照。
     * 落完再把结果交给 `syncRound`，否则这次变更会被随后的整份写回盖掉——
     * 那正是「后台写卡覆盖主流程进度」同一个坑。
     */
    let ledgerForSync = turnLedger;
    if (semanticFactionChanges.length) {
      const fac = applyFactionChanges({
        cards: ledgerForSync.worldCards,
        changes: semanticFactionChanges,
        round: newRound,
      });
      if (fac.applied.length) {
        ledgerForSync = { ...ledgerForSync, worldCards: fac.cards };
        console.log(
          `[game/semantic] 势力变了：` + fac.applied.map((c) => `${c.who}·${c.field}→${c.to}`).join("；")
        );
      }
      // 仍然落不下的（字段名不像字段名、值为空）进章纲，不丢
      // ——注意是 `semanticLateOverflow`：`extMerged` 已经算过了，写进 `semanticOverflow`
      // 就是又一次「push 进没人读的数组」，末尾补写那次 extensions 才是它的落点。
      if (fac.overflow.length) semanticLateOverflow.push(...fac.overflow);
    }
    /**
     * 物品状态落到词条（2026-11-30 补）。
     *
     * 缺口：建词条那一刻填了「裹着布」，正文后来写「布裂开、刀身发青」，
     * 词条还停在裹着布——用户说的「用填表来更新状态」只做了建表那一半。
     *
     * 三条边界：
     *   · **只改已存在的词条**（`findItemCard` 认卡名/别名/触发词）。没词条的物品
     *     不在这里建卡：那要走 `isItemCandidate` 硬闸 + LLM 判"值不值得"，否则杂物会堆进来。
     *   · **填不进五格的（持有者、来历）追加成【】一行**，插最前面——注入只读前 150 字。
     *   · **外观真变了才重画**：`relooked` 只收形制/材质/颜色/纹样这四格的变化
     *     （「断口」这类 state 变化太频繁，每次都重画是烧钱）。开关走 `autoAvatar`。
     */
    if (semanticItemChanges.length) {
      const it = applyItemCardChanges({
        cards: ledgerForSync.worldCards,
        changes: semanticItemChanges,
        round: newRound,
      });
      if (it.applied.length) {
        ledgerForSync = { ...ledgerForSync, worldCards: it.cards };
        console.log(
          `[game/semantic] 物品变了：` + it.applied.map((c) => `${c.who}·${c.field}→${c.to}`).join("；")
        );
      }
      if (it.overflow.length) semanticLateOverflow.push(...it.overflow);
      if (it.relooked.length && session.sagaId) {
        const on = await autoAvatarEnabled();
        if (on) {
          for (const card of it.relooked) {
            if (card.vital) {
              void generateItemImage({ sagaId: session.sagaId, cardId: card.id }).catch(() => {});
            }
          }
        }
      }
    }
    /**
     * 物品词条（2026-11-30）。
     *
     * 用户口径：「关键物品需要 LLM 自行预设……LLM 有自己默认会去补充外形信息……
     * 根据上下文等信息，自我填充清楚，不需要根据语义，也是可设置默认生图」。
     *
     * 三步，顺序不能换：
     *   ① 代码硬闸（`isItemCandidate`）：指代「他的剑」、泛称「一把刀」、消耗品「一包药」
     *      直接挡掉，零成本。这些永远不该有词条——用户：「最好不需要在这个单剑建立词条-怕乱」。
     *   ② LLM 一次判定：值不值得建 / 长什么样 / 要不要画图。三件事一起问，
     *      因为它们在同一个上下文里才自洽；拆三次既费钱又会互相打架。
     *   ③ `upsertItemCard`：同一件东西只会有一条。改名（裹布的剑 → 神龙剑）时
     *      旧名进 aliases、外观与正文就地覆盖、版本 +1 让旧图作废。
     *
     * 每轮最多两件：一轮捡十样东西时不值得为记账花十次调用。
     * 放在 `syncRound` 之前：账本这一拍才写回，写早了会被整份写回盖掉。
     */
    {
      const candidates = storedItemChanges
        .filter((c) => c.operation === "gain" || c.operation === "transfer")
        .filter((c) => isItemCandidate(c.name).ok)
        .slice(0, 2);
      /**
       * 开关：`worldSettings` 作用域在 `if (session.sagaId)` 块内，这里读不到，
       * 所以**只在真有候选物品时**才查一次——没捡东西的回合零开销。
       * 查不到（自由模式 / 老库）按默认开：默认值不该被一次读不到就悄悄降级成关。
       */
      const itemGateOn =
        candidates.length > 0
          ? session.sagaId
            ? normalizeWorldSettings(
                (
                  await prisma.gameSaga.findUnique({
                    where: { id: session.sagaId },
                    select: { worldSettings: true },
                  })
                )?.worldSettings
              ).itemCards
            : normalizeWorldSettings(undefined).itemCards
          : false;
      for (const change of itemGateOn ? candidates : []) {
        try {
          const answer = await (client as any)
            .chat({
              model: llmConfig.writerModel,
              messages: [
                {
                  role: "user",
                  content: buildItemCardPrompt({
                    name: change.name,
                    owner: change.owner,
                      // 原句进去，不摘要：「众人惊叹」这种信号一摘要就没了
                      evidence: itemEvidenceOf(parsed.narrative, change.name),
                      synopsis: ctx.bookName,
                      /**
                       * 已有物品词条名（2026-11-30 真机）：不给这份清单，
                       * 模型永远填不出 REPLACES，「露出真容」就会被当成新的一件。
                       */
                      existing: ledgerForSync.worldCards
                        .filter((c) => c.category === "item")
                        .map((c) => String(c.title || "").trim())
                        .filter(Boolean),
                  }),
                },
              ],
              temperature: 0.3,
              maxTokens: 260,
              role: "writer",
            })
            .catch(() => null);
          const raw = typeof answer?.content === "string" ? answer.content : "";
          if (!raw.trim()) continue;
          const judged = parseItemCardAnswer(raw);
          if (!judged.worth) continue;

          const up = upsertItemCard(ledgerForSync.worldCards, {
            name: change.name,
            owner: change.owner,
            content: judged.content,
            appearance: judged.appearance,
            vital: judged.vital,
            aura: judged.aura,
            appendDetail: true,
            // 「这件东西原来叫什么」——改名的唯一通路，只有 LLM 看得出来
            replaces: judged.replaces,
            round: newRound,
          });
          ledgerForSync = { ...ledgerForSync, worldCards: up.cards };
          if (judged.bound || judged.effectAtk) {
            updatedItems = updatedItems.map((it) =>
              it.name === change.name && (!change.owner || (it.owner || "主角") === change.owner)
                ? {
                    ...it,
                    ...(judged.bound ? { bound: judged.bound } : {}),
                    ...(judged.effectAtk ? { effect: { ...(it.effect || {}), atk: judged.effectAtk } } : {}),
                  }
                : it
            );
          }
          console.log(`[game/item] ${up.action}：${change.name}（关键=${judged.vital}）`);

          /**
           * 关键物品画一张（后台，不阻塞这一轮）。
           * 开关走 `AppSettings.autoAvatar`——用户要的是"可设置默认生图"，
           * 和角色卡共用一个总闸，别让玩家在两处分别关。
           */
          if (judged.vital && session.sagaId && (await autoItemImageEnabled())) {
            void generateItemImage({ sagaId: session.sagaId, cardId: up.card.id }).catch(() => {});
          }
        } catch {
          /* 建词条失败不影响这一轮 */
        }
      }
    }

    // 胶水逻辑抽成纯函数（toRoundSignals），可单测，不需跑 LLM 回合验证
    const sync = syncRound(ledgerForSync, toRoundSignals({
      round: newRound,
      narrative: parsed.narrative,
      playerAction: input.actionText || "",
      newEntities,
      gainedItemNames: storedItemChanges
        .filter((c) => c.operation === "gain")
        .map((c) => c.name),
      titleNames: lootGate.titles.map((c) => c.name),
      plantedSeeds,
      settledSeeds,
      meta: ctx.sagaMeta,
      // 线自己长（2026-11-29）：走法来自工作台；候选专名来自角色名录——
      // 只统计新实体永远等不到第二轮的证据（第二轮它就不新了）。
      lineStyle: normalizeWorldSettings(prevSaga?.worldSettings).lineStyle,
      knownNames: (ctx.characters || []).map((c) => c.name).filter(Boolean),
      playerName: ctx.playAsName || "",
      // 这一拍（2026-11-29）：时间轴从此有东西可挂，不再只有因果/称号才记
      beat: parsed.beat,
    }));
    narrativeDiscoveries = capDiscoveries(sync.discoveries);
    // 信封写回：保留因果种子 + 叙事账本，老存档的其它键也原样保留
    // 家庭时间与叙事账本同一拍写回：怀孕到期、孩子满岁不依赖打开家庭面板。
    // 性别只在出生那一刻随机一次并随孩子持久化；重复推进不会重新抽签。
    // 生成期间玩家可能在家庭面板取名/改设置：写回前重读最新家庭账并合并，
    // 不能用回合开始时的旧快照把这些修改覆盖。
    const latestFamilyRaw = (await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { causality: true } }))?.causality;
    const latestFamily = readNarrative(latestFamilyRaw).family;
    let familyForTurn = mergeFamilyLedgers(latestFamily, ledgerForSync.family);
    const familySheets = (await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { characterSheets: true } }))
      ?.characterSheets as Record<string, any> | null;
    // 只接受模型对“自愿完成/被拒”的结算凭据；玩家点过双修按钮不等于已经发生。
    for (const mark of parsed.familyMarks || []) {
      if (mark.kind !== "dual" || mark.outcome !== "completed") continue;
      const targetName = mark.target || "";
      const meName = ctx.playAsName || "";
      const a = familySheets?.[meName];
      const b = familySheets?.[targetName];
      const gate = gateDualCultivation(
        { name: meName, age: a?.age, gender: a?.gender || a?.sex },
        { name: targetName, age: b?.age, gender: b?.gender || b?.sex },
      );
      if (!gate.ok || !gate.mother) continue;
      const recorded = recordDualAttempt(familyForTurn, {
        parents: [meName, targetName],
        mother: gate.mother,
        round: newRound,
        day: nextClock.day,
      });
      familyForTurn = recorded.family;
    }
    const conceptionResolved = resolveConceptions(familyForTurn, {
      round: newRound,
      day: nextClock.day,
      chapter: ctx.sagaMeta?.chapterIndex || 1,
      random: (id) => stableFamilySeed(`${session.sagaId}:conceive:${id}`) / 4294967296,
    });
    familyForTurn = conceptionResolved.family;
    if (conceptionResolved.conceived.length) {
      narrativeDiscoveries.push(...conceptionResolved.conceived.map((p) => ({ kind: "event" as const, text: `${p.mother} 有孕了，预计第 ${p.dueDay} 日生产` })));
    }
    const currentChapterIndex = ctx.sagaMeta?.chapterIndex ?? 0;
    const currentChapterNumber = currentChapterIndex + 1;
    const familyAdvanced = advanceFamilyTime({
      ledger: familyForTurn,
      day: nextClock.day,
      // 家庭账的 chapter 是给玩家看的 1 基章号，和账本内部的 0 基索引分开。
      chapter: currentChapterNumber,
      round: newRound,
      elapsedYears: narrativeTimeShift.years || 0,
      timeAdvanced: narrativeTimeShift.vagueYears || narrativeTimeShift.days > 0,
      timeKey: `turn:${currentChapterNumber}:${newRound}`,
      sexForChild: () => (stableFamilySeed(`${session.sagaId}:${newRound}:${nextClock.day}`) % 2 === 0 ? "男" : "女"),
    });
    familyAdvancedBirthIds = familyAdvanced.births.map((c) => c.id);
    if (familyAdvanced.births.length || familyAdvanced.stageChanges.length) {
      narrativeDiscoveries.push(...familyAdvanced.discoveries.map((text) => ({ kind: "event" as const, text })));
    }
    // 只用本轮模型给出的 BEAT 作为当前章索引，不再从整个 chronicle 里取摘要：
    // 旧档可能存在章号错位，取到别章的代表句会把错误内容写进本章。
    // 完整章节摘要仍在收束时由章纲生成，之后可从「导入/核对章节纪要」补齐。
    const ingestedChapter = ingestChapterHistory(sync.ledger.history || [], {
      chapterIndex: currentChapterIndex,
      chapterTitle: ctx.sagaMeta?.chapterTitle || "本章",
      summary: parsed.beat || "",
      day: nextClock.day,
      round: newRound,
    });
    const historyWithFamily = ingestFamilyHistory(ingestedChapter.events, familyAdvanced.family);
    const ledgerWithFamily = {
      ...sync.ledger,
      family: familyAdvanced.family,
      history: historyWithFamily,
      director: buildRuleDirectorAdvice(
        { ...sync.ledger, family: familyAdvanced.family, history: historyWithFamily },
        { chapterIndex: currentChapterIndex, round: sync.ledger.updatedRound },
      ),
    };
    const envelope = writeEnvelope(prevRaw, settledSeeds, ledgerWithFamily);
    await prisma.gameSaga.update({
      where: { id: session.sagaId },
      data: { causality: envelope as any },
    });

    // 世界扩展态在家庭结算前已随回合落库；这里必须把本轮家庭快照单独补进去，
    // 否则 DELETE 撤回时读不到 family，年龄/出生记录无法随正文回退。
    const familyHistorySession = await prisma.gameSession.findUnique({
      where: { id: session.id }, select: { extensions: true },
    });
    const familyHistoryExt = parseExtensions(familyHistorySession?.extensions);
    familyHistoryExt.worldHistory = {
      ...(familyHistoryExt.worldHistory || {}),
      [String(newRound)]: {
        ...(familyHistoryExt.worldHistory?.[String(newRound)] || { clock: nextClock, places: nextPlaces }),
        family: familyAdvanced.family,
      },
    };
    await prisma.gameSession.update({
      where: { id: session.id },
      data: { extensions: serializeExtensions(familyHistoryExt) as any },
    });

    // 长岁同步已有角色卡；尚未取名/入卡的孩子只留在家庭账，不建无名卡。
    if (familyAdvanced.agedChildren.length) {
      const freshSaga = await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { characterSheets: true } });
      const sheets: Record<string, any> = freshSaga?.characterSheets && typeof freshSaga.characterSheets === "object"
        ? { ...(freshSaga.characterSheets as Record<string, any>) } : {};
      let sheetsChanged = false;
      for (const child of familyAdvanced.agedChildren) {
        if (!child.name || !sheets[child.name]) continue;
        sheets[child.name] = {
          ...sheets[child.name],
          age: String(child.age),
          family: { ...(sheets[child.name].family || {}), stage: child.stage, age: child.age },
          updatedAt: new Date().toISOString(),
        };
        sheetsChanged = true;
      }
      if (sheetsChanged) await prisma.gameSaga.update({ where: { id: session.sagaId }, data: { characterSheets: sheets } });
    }

    /**
     * 账本那一拍才定下来的表外变更，到这里补写一次 extensions。
     *
     * 为什么要第二次写：`extMerged` 在势力/物品应用**之前**就算好了（它要跟着
     * 主流程那次 `gameSession.update` 一起原子落库，不能拆），而势力字段名不合法、
     * 物品没词条这类"仍然装不下"的条目，是应用之后才知道的。
     * 不补这次写，它们就停在内存里——正是「push 进没人读的数组」那个老坑。
     *
     * 合并用 `mergeExtensions` 而不是覆盖：`extMerged` 里已经有抽取当场那批 overflow，
     * 这里只在后面追加，不会把它们冲掉。
     */
    if (semanticLateOverflow.length) {
      const withOverflow = mergeExtensions(extMerged, {
        overflow: [
          ...(extMerged.overflow || []),
          ...semanticLateOverflow.map((c) => ({
            round: newRound,
            kind: c.kind,
            who: c.who,
            field: c.field,
            to: c.to,
          })),
        ].slice(-EXT_CAPS.overflow),
      });
      await prisma.gameSession.update({
        where: { id: session.id },
        data: { extensions: withOverflow as any },
      });
    }
  }

  // P1 暗账：TRICK 合并写入 saga.secretLedger（跨章持久的伏笔账，仅 AI 可见）。
  // 按 name+owner 去重：同一伪装重复输出只记一次；REVEAL 销账（真相已揭露，移除该条避免重复注入/重复揭露）。
  if (session.sagaId && (parsed.newTricks.length > 0 || parsed.newReveals.length > 0)) {
    const saga = await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { secretLedger: true } });
    let ledger: Array<{ name: string; owner: string; truth: string; round: number }> = [];
    try { ledger = JSON.parse(saga?.secretLedger || "[]"); } catch { /* 坏账当空 */ }
    let changed = false;
    for (const t of parsed.newTricks) {
      if (!ledger.find((s) => s.name === t.name && s.owner === t.owner)) {
        ledger.push({ name: t.name, owner: t.owner, truth: t.truth, round: newRound });
        changed = true;
      }
    }
    for (const r of parsed.newReveals) {
      const before = ledger.length;
      ledger = ledger.filter((s) => !(s.name === r.name && (!r.owner || s.owner === r.owner)));
      if (ledger.length !== before) changed = true;
    }
    if (changed) {
    await prisma.gameSaga.update({ where: { id: session.sagaId }, data: { secretLedger: JSON.stringify(ledger) } });
    }
  }

  // 好感度账：把"关系会变"真正写进 saga.relations。
  // 此前该字段只有 saga-map 在读、全仓无人写，所以地图上的关系线永远是空的。
  // 规则全确定性（见 relation-ledger.ts）：四动词 × 三结果查表，目击者按 0.3 折算，上下限 ±100。
  let relationChanges: RelationChange[] = [];
  if (session.sagaId) {
    // 目标：优先用显式 target；否则从行动文本里认一个在场人名（认不出就不记，不瞎猜）。
    // 实体层认不出时兜底到人物卡名录（ctx.characters）——实测踩坑：模型没吐 CI 实体标记时
    // entities 全空，玩家在人物卡点「切磋」却静默不入账，好感账本成了摆设。
    // 名录是确定性事实（前传快照/项目角色卡），不依赖模型行为。
    let target = (input.target || "").trim();
    if (!target) {
      const text = input.actionText || "";
      const hit =
        (ctx.entities || []).find(
          (e) => e.type === "character" && e.name && e.name !== ctx.playAsName && text.includes(e.name)
        ) ||
        (ctx.characters || []).find((c) => c.name && c.name !== ctx.playAsName && text.includes(c.name));
      if (hit) target = hit.name;
    }
    // 尝试律：结算只认正文里的证据。旧实现用 inferVerb(玩家输入文本) +
    // outcomeFromTurn(无骰恒 success) 直接入账——点「偷」就等于偷到、点「杀」人就死，
    // 与正文写了什么毫无关系，正是「选择即结果」的黑箱。现在未定档一律不结算。
    const verb = inferVerb(input.actionType, input.actionText || "");
    const outcome = toRelationOutcome(attempt.outcome);
    if (target && outcome) {
      const sagaRel = await prisma.gameSaga.findUnique({
        where: { id: session.sagaId },
        select: { relations: true, characterSheets: true },
      });
      const applied = applyRelations((sagaRel?.relations || null) as RelationMap | null, [
        { verb, outcome, target },
      ]);
      if (applied.changes.length > 0) {
    await prisma.gameSaga.update({
          where: { id: session.sagaId },
          data: { relations: applied.next as any },
        });
        relationChanges = applied.changes;
      }

      // 死亡退场：名录排序垫后、卡永远打得开（死人留下的线索往往比活人多）。
      // 硬闸门（2026-11-15 用户口径「不能判定完我就已经死了」）：只有正文里
      // 明写 RESULT|丧命 才允许标死，且动词必须是 kill。绝不从「杀」字或骰面推导。
      if (verb === "kill" && deathSettlementAllowed(attempt.outcome)) {
        const sheetsMap: Record<string, any> =
          sagaRel?.characterSheets && typeof sagaRel.characterSheets === "object"
            ? { ...(sagaRel.characterSheets as Record<string, any>) }
            : {};
        sheetsMap[target] = markDead(sheetsMap[target], newRound);
    await prisma.gameSaga.update({
          where: { id: session.sagaId },
          data: { characterSheets: sheetsMap as any },
        });
      }
    }
  }

  // P1 世界卡联动（回合路径补齐，与开局路径 ensureItemLorebook 对齐）：
  // 回合内获得/转移的物品同步建/更新世界书词条（归属随剧情流动），长期资产跨模式共享。
  if (session.projectId) {
    // 只给真正入账的变动建词条：被尝试律拦下的「还没到手」不该凭空出现在世界书里
    for (const change of storedItemChanges) {
      if (change.operation === "gain") {
        await ensureItemLorebook(session.projectId, change.name, change.owner || "主角");
      } else if (change.operation === "transfer") {
        // 转移：为新归属建/更新词条（原持有者词条保留历史，不删——揭露伏笔时可翻旧账）
        await ensureItemLorebook(session.projectId, change.name, change.owner || "主角");
      }
    }
  }

  // 9. 产出完整回合结果
  yield {
    type: "game_done",
    narrative: parsed.narrative,
    options: finalOptions,
    newEntities,
    // 只回传真正入库的变动：杂物不进背包，前端也就不会弹"获得 树枝"
    itemChanges: storedItemChanges.map((c) => ({
      operation: c.operation,
      name: c.name,
      quantity: c.quantity ?? 1,
      // 不能只回传名字：NPC 独立行动也会产生物品变动，丢掉 owner 后
      // 前端会按默认“主角”入账，把别人的残页短暂显示进我的背包。
      ...(c.owner ? { owner: c.owner } : {}),
      ...(c.category ? { category: c.category } : {}),
    })),
    // 称号与"发现"提示：让玩家看见被系统读出去的东西（章末可归档，不归档则消失）
    titles: lootGate.titles.map((t) => t.name),
    relationChanges,
    discoveries: [
      ...lootGate.keep
        .filter((c) => c.operation === "gain")
        .map((c) => ({ kind: "item" as const, text: lootNotice(c, "item") })),
      ...lootGate.titles.map((c) => ({ kind: "title" as const, text: lootNotice(c, "title") })),
      ...relationChanges.map((c) => ({ kind: "relation" as const, text: describeChange(c) })),
      // 叙事系统协同产出：伏笔种下/回收、世界卡登记、里程碑、跨阶段。
      // 与物品/称号/关系一样逐条上屏，不同颜色、错开出现、不用点确定。
      ...narrativeDiscoveries.map((d) => ({ kind: d.kind, text: d.text })),
    ],
    plotProgress: finalProgress,
    wordCount,
    // 尝试律回执：结算透明上屏（不是弹窗宣判）。未定档明确告诉玩家
    // 「好感/物品/生死都没结算，事情还能继续」，杜绝静默失效与黑箱。
    attemptOutcome: attempt.outcome,
    attemptLabel: attemptLabel(attempt.outcome),
    attemptNote: attempt.note,
    attemptHint: attemptHint(attempt.outcome),
    inspectBrief: inspectTurn?.brief,
    youLines: consequences.you,
    worldLines: consequences.world,
    /** 「与此同时」：本轮世界自己长出来的一件事（正文后一行旁白；没有就不给） */
    worldBeat,
    timeLine: consequences.time,
    clock: nextClock,
    places: nextPlaces,
    /** 本轮新出生的孩子 id：前端只对新出生弹一次取名提醒。 */
    familyBirths: familyAdvancedBirthIds,
  };
}

/**
 * 世界卡物品联动：确保某物品在世界书中有对应 item 类词条。
 * 已有则保留；无则补充创建（记录归属），使背包物品与世界卡双向打通。
 */
// 世界卡物品联动：确保某物品在世界书中有对应 item 类词条。
// 已有则保留；无则补充创建（记录归属），使背包物品与世界卡双向打通。
// Round12 A4b：去重维度加 owner——主角与同名 NPC 物品各建独立词条，避免共用世界卡丢失归属。
export async function ensureItemLorebook(projectId: string, itemName: string, owner: string) {
  if (!itemName || itemName.length < 2) return;
  const candidates = await prisma.lorebookEntry.findMany({
    where: { projectId, category: "item", title: itemName },
  });
  // 仅在「同 title 且同归属 owner」的词条缺失时才新建，否则保留已有（归属已被该 owner 占用）。
  const ownerTag = `归属：${owner}`;
  const owned = candidates.find((e) => (e.content || "").includes(ownerTag));
  if (owned) return;
  await prisma.lorebookEntry.create({
    data: {
      projectId,
      title: itemName,
      category: "item",
      keys: [itemName],
      content: `[游戏获得] 物品「${itemName}」，归属：${owner}。`,
      insertionOrder: 60,
      enabled: true,
      relatedEntryIds: [],
      reviewStatus: "pending",
    },
  });
}

/**
 * 批量世界卡物品联动（FIX-10 低风险项）：把循环内 N 次 findMany 合并为 1 次。
 * 与 ensureItemLorebook 语义一致——按 (name, owner) 去重，仅缺「同归属」词条时新建。
 */
export async function ensureItemLorebooks(
  projectId: string,
  items: { name: string; owner: string }[],
) {
  if (items.length === 0) return;
  const distinctNames = Array.from(new Set(items.map((i) => i.name)));
  const existing = await prisma.lorebookEntry.findMany({
    where: { projectId, category: "item", title: { in: distinctNames } },
    select: { title: true, content: true },
  });
  for (const it of items) {
    if (!it.name || it.name.length < 2) continue;
    const ownerTag = `归属：${it.owner}`;
    const owned = existing.find(
      (e) => e.title === it.name && (e.content || "").includes(ownerTag),
    );
    if (owned) continue;
    await prisma.lorebookEntry.create({
      data: {
        projectId,
        title: it.name,
        category: "item",
        keys: [it.name],
        content: `[游戏获得] 物品「${it.name}」，归属：${it.owner}。`,
        insertionOrder: 60,
        enabled: true,
        relatedEntryIds: [],
        reviewStatus: "pending",
      },
    });
  }
}

// 类型标签（避免跨文件导入问题）
const ACTION_TYPE_LABELS: Record<string, string> = {
  observe: "观察",
  dialogue: "对话",
  combat: "战斗",
  explore: "探索",
  use_item: "使用物品",
  rest: "休息",
  option: "选择选项",
  custom: "自定义行动",
};

/**
 * 上一章还留在身上的东西（跨章背包继承，2026-11-27）。
 *
 * 一章一个新 GameSession，背包存在 `GameState.items` 里——换章就清零。
 * 找同一游戏本里 index 比当前小、已归档的最近几章，取**最后一轮**的 items：
 * 那是"离章那一刻身上还有什么"的权威快照（用掉/丢掉的不在里面）。
 */
/** 只留能带走的：有名字、数量为正（脏存档不能让新章背包里躺一行空白） */
export function keepInheritableItems(raw: unknown): any[] {
  const items = Array.isArray(raw) ? (raw as any[]) : [];
  return items.filter(
    (it) => it && typeof it.name === "string" && it.name.trim() && Number(it.quantity ?? 1) > 0
  );
}

async function inheritPreviousChapterItems(sagaId: string, currentChapterId: string): Promise<any[]> {
  const chapters = await prisma.gameSagaChapter.findMany({
    where: { sagaId, id: { not: currentChapterId }, status: "archived" },
    orderBy: { index: "desc" },
    take: 3,
    select: { id: true },
  });
  for (const ch of chapters) {
    const sess = await prisma.gameSession.findFirst({
      where: { sagaChapterId: ch.id },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (!sess) continue;
    const last = await prisma.gameState.findFirst({
      where: { sessionId: sess.id },
      orderBy: { round: "desc" },
      select: { items: true },
    });
    const kept = keepInheritableItems(last?.items);
    if (kept.length > 0) return kept;
  }
  return [];
}

/**
 * 开始游戏（流式）——复用与 processGameTurn 相同的 SSE 事件协议
 * 逐 token 产出 {type:"token"}，最后产出 {type:"start_done"}。
 * 这样「开始游戏」期间前端即可实时看到开场叙事逐字流出，不再空等整段生成完。
 */
export async function* processGameStart(
  input: {
    projectId?: string;
    nodeId?: string;
    /** 游戏本（Saga）模式：与 nodeId 二选一 */
    sagaId?: string;
    sagaChapterId?: string;
    concept?: string | null;
  },
  signal?: AbortSignal
): AsyncGenerator<{
  type: string;
  content?: string;
  sessionId?: string;
  narrative?: string;
  options?: GameOption[];
  newEntities?: GameEntity[];
  itemChanges?: { operation: string; name: string; quantity: number }[];
  /** 称号：进「名号」分类，不进背包（"天下第一"不是一件东西） */
  titles?: string[];
  /** 本轮好感变化，界面直接读，不必再算一遍 */
  relationChanges?: RelationChange[];
  /** 发现提示：物品 / 称号 / 关系 / 伏笔 / 世界卡 / 里程碑 / 时辰。章末可归档，不归档则消失 */
  discoveries?: Array<{ kind: DiscoveryKind; text: string }>;
  items?: GameItem[];
  plotProgress?: number;
  wordCount?: number;
  totalWords?: number;
  currentRound?: number;
  /** 开场登记的位置（书口「此身」直接读，免得正文写了地方、界面上写着「所在未详」） */
  places?: PlaceState;
  /** 跨章开场时新出生的孩子 id。 */
  familyBirths?: string[];
  error?: string;
}> {
  // 1. 创建或重置会话（双模式：小说章节 node / 游戏本 sagaChapter）
  const isSaga = !!(input.sagaId && input.sagaChapterId);
  const session = isSaga
    ? await resetSagaChapterSession(input.sagaId!, input.sagaChapterId!)
    : await resetGameSession(input.projectId!, input.nodeId!);

  // 2. 加载上下文（双模式）
  let bookName: string;
  let chapterTitle: string;
  let chapterOutline: string | null;
  let existingContent: string;
  let characters: Array<{ name: string; role: string; currentStatus: string; background?: string }>;
  let loreEntries: Array<{ title: string; content: string; category?: string; keys?: unknown; depth?: number; insertionOrder?: number }>;
  let sagaPlayAs: { playAsCharacterId: string | null; playAsName: string | null } | null = null;
  let sagaNarrativeMode: "first" | "third" | "god" = "first";
  let sagaEnsemble = false;
  // 关系上下文来源（isSaga 分支填充；项目路径无 saga，恒为空 = 不注入关系行）
  let sagaRelSrc: unknown = null;
  let sagaSheetsSrc: unknown = null;
  let personaBlock = "";
  let sagaSynopsis = "";
  let sagaChapterIndex = 0;
  let sagaChapterCount = 1;
  /** 开场也要吃小说模式的文风配置（模板/笔记/层级），projectId 出 if 块要用 */
  let sagaProjectId = "";

  if (isSaga) {
    const [chapter, saga] = await Promise.all([
      prisma.gameSagaChapter.findUnique({ where: { id: input.sagaChapterId! } }),
      prisma.gameSaga.findUnique({ where: { id: input.sagaId! } }),
    ]);
    if (!chapter || !saga) {
      yield { type: "error", error: "游戏本或章节不存在" };
      return;
    }
    sagaPlayAs = { playAsCharacterId: saga.playAsCharacterId, playAsName: saga.playAsName };
    sagaProjectId = saga.projectId || "";
    sagaNarrativeMode = effectiveNarrativeMode(
      ((saga as any).narrativeMode || "first") as "first" | "third" | "god",
      !!(saga as any).ensemble,
      saga.playAsName,
    );
    sagaEnsemble = !!(saga as any).ensemble;
    sagaRelSrc = saga.relations;
    sagaSheetsSrc = saga.characterSheets;
    let snap: any = {};
    try { snap = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {}; } catch { /* 坏快照当空 */ }
    sagaSynopsis = typeof snap.synopsis === "string" ? snap.synopsis : "";
    sagaChapterIndex = chapter.index;
    sagaChapterCount = await prisma.gameSagaChapter.count({ where: { sagaId: input.sagaId! } });
    // 人物：派生本取项目现值，独立本用前传快照。
    // 世界设定不再从这里取——第 2026-11-28 起只认账本里的世界卡（见 sagaCardPool），
    // 否则开局用的是一套设定、后面几轮用的是另一套，玩家改了面板却看不出变化。
    characters = saga.projectId
      ? await getApprovedCharacters(prisma, saga.projectId, { take: 20 })
      : ((snap.characters || []) as any[]);
    bookName = snap.bookName || saga.title;
    chapterTitle = chapter.title;
    chapterOutline = chapter.outline ?? null;
    existingContent = (chapter.content || "").trim();
    loreEntries = (await sagaCardPool(saga, snap)).cards;
  } else {
    const [project, node, nodeCharacters, nodeLore] = await Promise.all([
      prisma.project.findUnique({ where: { id: input.projectId! } }),
      prisma.storyNode.findUnique({ where: { id: input.nodeId! } }),
      getApprovedCharacters(prisma, input.projectId!, { take: 20 }),
      getApprovedLore(prisma, input.projectId!, {
        take: 200,
        orderBy: [{ insertionOrder: "desc" }, { title: "asc" }],
      }),
    ]);

    if (!project || !node) {
      yield { type: "error", error: "项目或章节不存在" };
      return;
    }
    // #123 软删防复活：已移入回收站的节点不允许开始游戏，避免污染 tombstone
    if (node.deletedAt) {
      yield { type: "error", error: "该节点已被删除（回收站），无法开始游戏。如需操作请先从回收站恢复" };
      return;
    }
    bookName = project.name;
    chapterTitle = node.title;
    chapterOutline = node.outline ?? null;
    existingContent = (node.content || "").trim();
    characters = nodeCharacters;
    loreEntries = nodeLore;
  }

  /**
   * 开局的世界书选卡（2026-11-27）：第 0 轮还没有历史正文，
   * 票据用「章节纲 + 玩家设定的概念 + 前传简介 + 原正文开头」——
   * 这四样正好是"这一局要讲什么"，比裸取前 15 条贴得多。
   * fallback 5：开局什么都没有时，底色多给几条（总纲/地理/货币/主线/侠道）。
   */
  const openingTicket = [
    chapterOutline || "",
    (input.concept || "").trim(),
    sagaSynopsis,
    (existingContent || "").slice(0, 800),
  ].filter(Boolean).join("\n");
  // 开局只放行「开局可知」的设定：终局形态、后期组织、后期人物不能提前进入正文。
  // 后期卡仍留在作者窗与全量素材池，玩家推进到那一段再按脉络自然引出。
  const openingLorePool = loreEntries
    .filter((l) => isOpeningKnown(l as { keys?: unknown; content?: unknown }))
    // 类型 → 常驻：力量体系/律令开局也带够，别等玩家先说出「序列」才给规则。
    .map((l) => withLoreDepth(l as { category?: unknown; depth?: unknown } & typeof l));
  const openingLore = selectByDepthKeys(openingLorePool as unknown as Array<DepthKeyItem & { content: string }>, openingTicket, {
    max: 15,
    fallback: 5,
  });
  /**
   * 地名词表必须全带（2026-11-27，独立游戏本真机踩到）：geography 条目既没 depth、
   * 开场票据里又未必提到那个地名时会被选卡筛掉，于是开局 `places.current` 空，
   * 探索 / 据点整层在第一轮没法用。这里把 geography 无条件并入（与回合路径同口径）。
   */
  const openingPickedTitles = new Set(openingLore.map((l) => l.title));
  const openingGeoLore = openingLorePool.filter(
    (l) => l.category === "geography" && l.title && !openingPickedTitles.has(l.title)
  );
  const openingLoreAll = [...openingLore, ...openingGeoLore].slice(0, 20);

  /**
   * 跨章物品继承（2026-11-27）——必须在组 prompt **之前**查。
   *
   * 原因是背包会进「随身物品总账」那一段提示词：如果等 LLM 回来才查，
   * 开局这一轮的模型根本不知道你身上带着上一章的铜牌，于是既不写它、也不让你用。
   */
  const inheritedItems = isSaga
    ? await inheritPreviousChapterItems(input.sagaId!, input.sagaChapterId!)
    : [];

  // 新章会话已经继承上一章的目标与玩家声明事实；开场提示词必须读到它们。
  // 否则即使数据库里留着，第一章开场仍会按“没有目标/事实”生成。
  const openingCarriedExt = isSaga ? parseExtensions(session.extensions) : null;

  // 3. 组装起始提示词
  // 开场与普通回合共用同一本账：古代史、主线、伏笔、家庭事实不能等第一轮结束才出现。
  let openingNarrativeContext = "";
  let openingMemorySection = "";
  let openingCausalitySeeds: CausalitySeed[] = [];
  if (isSaga) {
    const openingSagaRow = await prisma.gameSaga.findUnique({
      where: { id: input.sagaId! },
      select: { causality: true, narrativeMode: true },
    });
    if (openingSagaRow) {
      const openingChapterIndex = Math.max(0, sagaChapterIndex - 1);
      // 章纲里明确写出的主线/未解事项，在开场前就进入账本。
      // 只补空缺，不覆盖玩家已经建好的线；重复开场幂等。
      const planned = applyOpeningPlan(readNarrative(openingSagaRow.causality), chapterOutline || "", {
        round: 1,
        chapterIndex: openingChapterIndex,
      });
      const openingLedgerAll = planned.ledger;
      if (planned.addedLines || planned.addedCommitments) {
    await prisma.gameSaga.update({
          where: { id: input.sagaId! },
          data: { causality: writeEnvelope(openingSagaRow.causality, envelopeSeeds(openingSagaRow.causality), openingLedgerAll) as any },
        });
      }
      const openingGod = openingSagaRow.narrativeMode === "god";
      const openingLedger = openingGod ? openingLedgerAll : playerSafeLedger(openingLedgerAll, { chapterIndex: openingChapterIndex });
      const allSeeds = envelopeSeeds(openingSagaRow.causality) as CausalitySeed[];
      openingCausalitySeeds = openingGod ? allSeeds : playerSafeSeeds(allSeeds, openingLedgerAll);
      openingNarrativeContext = buildNarrativeContext(openingLedger, {
        chapterIndex: openingChapterIndex,
        totalChapters: Math.max(1, sagaChapterCount),
        text: openingTicket,
        skipWorldCards: true,
        seeds: openingCausalitySeeds,
      });
      const archivedRows = await prisma.gameSagaChapter.findMany({
        where: { sagaId: input.sagaId!, status: "archived", digest: { not: "" } },
        select: { index: true, title: true, digest: true },
        orderBy: { index: "asc" },
      });
      if (archivedRows.length) {
        // 与普通回合同一套长期记忆：上一章完整纪要，更早的按开场相关文本召回。
        openingMemorySection = digestMemorySection(archivedRows, {
          recent: 1,
          names: [openingTicket],
        });
      }
    }
  }
  const ctx = {
    bookName,
    chapterTitle,
    outline: chapterOutline,
    existingContent: existingContent || null,
    characters: attachRelations(
      characters.map((c: { name: string; role: string; currentStatus: string; background?: string }) => ({
        name: c.name,
        role: c.role,
        currentStatus: c.currentStatus,
        briefDescription: c.background?.slice(0, 100) || "",
      })),
      sagaRelSrc,
      sagaSheetsSrc,
    ),
    worldLore: openingLoreAll.map((l: { title: string; content: string; keys?: unknown; category?: string }) => ({ title: l.title, content: l.content, keys: l.keys, category: l.category })),
    previousTurns: [] as any[],
    entities: [] as any[],
    // 身上带着的东西要在开场就告诉模型（上一章留存的也算）
    items: inheritedItems.map((it) => ({
      name: it.name,
      quantity: it.quantity ?? 1,
      category: it.category || "other",
      owner: it.owner || "主角",
      source: "上一章留存",
    })) as any[],
    currentRound: 0,
    totalWords: existingContent.length,
    maxWords: 3000,
    plotProgress: 0,
    narrativeMode: sagaNarrativeMode,
    ensemble: sagaEnsemble,
    playAsName: sagaPlayAs?.playAsName ?? null,
    // 因果种子走 GameSaga 总账；目标与玩家声明事实随上一章继承。
    causalitySeeds: openingCausalitySeeds,
    narrativeContext: openingNarrativeContext,
    memorySection: openingMemorySection,
    sagaMeta: {
      chapterIndex: Math.max(0, sagaChapterIndex - 1),
      chapterTitle,
      totalChapters: Math.max(1, sagaChapterCount),
    },
    declaredFacts: openingCarriedExt?.declaredFacts || [],
    goals: openingCarriedExt?.goals || [],
    chatRecall: buildChatRecallBlock({
      events: openingCarriedExt?.npcEvents,
      promises: openingCarriedExt?.promises,
      memos: openingCarriedExt?.chatMemos,
      threads: openingCarriedExt?.threads,
      names: Array.from(new Set([
        ...characters.map((c: any) => c.name),
        ...(openingCarriedExt?.chatMemos || []).map((m) => m.npc),
        ...(openingCarriedExt?.promises || []).flatMap((p) => [p.by, p.to]),
        ...(openingCarriedExt?.threads || []).filter((t) => t.kind === "dm").map((t) => t.with),
      ].filter(Boolean))),
      playerName: (sagaPlayAs?.playAsName || "").trim(),
      round: 0,
    }),
  };

  const systemPromptBase = buildGameSystemPrompt(ctx);
  const userPromptBase = existingContent
    ? `【开始游戏】本章已有正文 ${existingContent.length} 字。请从现有正文的结尾自然续接，为游戏开场：简短承接上一段情节，然后给出 3-4 个编号选项让玩家选择接下来的行动。`
    : chapterOutline
      ? `【开始游戏】根据章纲，为本章写一个开场。从"${chapterOutline.slice(0, 80)}..."开始，生成精彩的入场叙事。记住在叙事结束后给出 3-4 个编号选项。`
      : `【开始游戏】为本章写一个精彩的开场。描述场景、氛围和角色的初始状态，然后给出 3-4 个编号选项。`;
  // 开场也算正文：玩家设了「正文叙事」笔法，第一段就该按他的写法写。
  // 同正文链路，钉在 user 消息末尾（长 system 的尾随段会被整块忽略）。
  const openingStyleText = buildStyleBlocks(normalizeGameStyle(openingCarriedExt?.gameStyle), ["narrative"]).text;
  const userPrompt = (sagaNarrativeMode === "god"
    ? `${userPromptBase}\n\n（上帝视角：开场用全知群像写，不设「你」；给出的 3-4 个编号选项要写成「接下来可以怎么编排」的方向，例如：把镜头切到某人／让某事发生／同时推进两条线。）`
    : userPromptBase) + (openingStyleText ? `\n\n${openingStyleText}` : "");

  // 视角契约（三档）：first/third 需要扮演者；god 不扮演任何人，注入导演契约
  let personaName: string | null = null;
  if (isSaga) {
    if (sagaNarrativeMode === "god") {
      personaBlock = buildDirectorContract(characters.map((c: any) => c.name));
    } else {
      const target = characters.find(
        (c: any) => c.id === (sagaPlayAs?.playAsCharacterId ?? null) || c.name === sagaPlayAs?.playAsName
      );
      if (target) {
        personaName = target.name;
        personaBlock = buildPersonaContract({
          name: target.name,
          role: target.role,
          briefDescription: target.background || "",
          otherNames: characters.filter((c: any) => c.name !== target.name).map((c: any) => c.name),
          person: sagaNarrativeMode === "third" ? "third" : "second",
        });
      }
    }
  }
  const unknownPlayerBlock = isSaga && !sagaPlayAs?.playAsName && !sagaPlayAs?.playAsCharacterId && sagaNarrativeMode !== "god"
    ? `【扮演者未指定——严禁把 NPC 当成“你”】\n这一局还没有确定玩家扮演谁。章纲/前传简介里出现的人物（包括其中受伤、盗物、被追杀的人）都是独立 NPC，不是“你”。不得把他们的姓名、境界、伤势、物品、亲属关系或经历自动写成玩家的经历。\n请用第二人称写一个无名外来者/旁观者进入当前场景，先与这些 NPC 发生接触；玩家的身份与背景保持未知，等玩家后续行动或补录角色卡再确定。若必须给玩家一个临时处境，只能写与章纲不冲突的普通身份，不得照搬任何 NPC 的档案。`
    : "";
  const continuityBlock = isSaga && sagaChapterIndex > 1
    ? `【跨章事实纪律】\n上一章的正文、章纲与战斗记录是已经发生的事实。不得新增上一章没有发生的物品得失、伤残、杀意或“昨夜交手”。尤其：若前文只写短匕/金疮药，就不能凭空说“法器被打落”；若战斗记录没有某人参战，就不能把他写进同一场交手。需要新变故时，只能在本轮当面发生，并给出因果。`
    : "";
  const systemPrompt = [personaBlock, unknownPlayerBlock, continuityBlock, systemPromptBase].filter(Boolean).join("\n\n");

  // 前情提要（连续扮演的命脉）：saga 已归档章节的结尾部分自动注入开场，
  // 玩家点「继续下一章」后无缝续玩——不需要任何手动导入/复制。
  let sagaRecap = "";
  if (isSaga) {
    const archived = await prisma.gameSagaChapter.findMany({
      where: { sagaId: input.sagaId!, status: "archived" },
      orderBy: { index: "asc" },
    });
    if (archived.length > 0) {
      const parts = archived
        .slice(-3, -1)
        .map((c) => `《${c.title}》（结尾）：…${(c.content || "").slice(-500)}`);
      sagaRecap = parts.length
        ? `\n\n【前情提要——更早章节的结尾，本章开场必须自然承接这些情节，不得凭空重启】\n${parts.join("\n\n")}`
        : "";
    }
  }

  // 三重契约之②：每轮 user prompt 头部重申视角锚（防长上下文漂移）
  const personaAnchor = personaName ? `${buildPersonaRoundAnchor(personaName)}\n\n` : "";

  // 世界观前置（从零新建的游戏本）：用户创建时输入的设定，作为开场的硬前置
  const sagaWorldSeed = isSaga && !chapterOutline && sagaSynopsis
    ? `\n\n【世界观前置——本次扮演的世界与身份设定，开场必须遵循，不得另起炉灶】\n${sagaSynopsis}`
    : "";

  const finalUserPrompt = `${personaAnchor}${
    input.concept
      ? `${userPrompt}${sagaRecap}${sagaWorldSeed}\n\n【构思参考】玩家已采用以下开场构思，请据此展开本章开场叙事，自然融入而非照抄原文：${input.concept}`
      : `${userPrompt}${sagaRecap}${sagaWorldSeed}`
  }`;

  // 4. 调用 LLM（流式，逐 token 产出）
  /**
   * 叙事文风（小说模式移植，2026-12-11）：开场也吃 Project.llmConfig 那一份，
   * 层级照酒馆 depth 语义落到 system 或本轮 action。读不到项目＝不注入。
   */
  let openingSystem = systemPrompt;
  let openingUserFinal = finalUserPrompt;
  if (sagaProjectId) {
    // 与正文链路同源：模板/笔记来自 llmConfig，量化规格来自 StyleCard
    const [proj, card] = await Promise.all([
      prisma.project
        .findUnique({ where: { id: sagaProjectId }, select: { llmConfig: true } })
        .catch(() => null),
      prisma.styleCard
        .findFirst({ where: { projectId: sagaProjectId }, orderBy: { updatedAt: "desc" } })
        .catch(() => null),
    ]);
    const inj = injectNarrativeStyle(
      { system: systemPrompt, action: finalUserPrompt },
      {
        ...narrativeStyleFromConfig((proj?.llmConfig || {}) as Record<string, unknown>),
        card: (card || null) as never,
      },
    );
    if (inj.blocks > 0) {
      openingSystem = inj.system;
      openingUserFinal = inj.action;
    }
  }
  const llmConfig = await getEffectiveConfig();
  const client = createLLMClient(llmConfig);
  const messages = [
    { role: "system" as const, content: openingSystem },
    { role: "user" as const, content: openingUserFinal },
  ];

  let fullResponse = "";
  try {
    const stream = client.chatStream({
      model: llmConfig.writerModel,
      messages,
      temperature: 0.85,
      maxTokens: 4096,
      signal,
    });
    for await (const chunk of stream) {
      if (signal?.aborted) return;
      if (chunk.content) {
        fullResponse += chunk.content;
        yield { type: "token", content: chunk.content };
      }
    }
  } catch (err: any) {
    if (err?.name === "AbortError" || signal?.aborted) return;
    yield { type: "error", error: `LLM 调用失败：${err?.message ?? err}` };
    return;
  }

  if (!fullResponse.trim()) {
    yield { type: "error", error: "LLM 返回为空，开场未生成" };
    return;
  }

  // 5. 解析
  const parsed = parseGameOutput(fullResponse);
  const wordCount = parsed.narrative.length;

  let finalOptions = parsed.options;

  // R7：开场同样走状态提案校验，模型不得直接改世界
  const openingProposal = validateStateProposal({
    itemChanges: parsed.itemChanges as any,
    newEntities: parsed.newEntities as any,
  });
  if (openingProposal.rejected.length > 0) {
    console.warn("[game/state-proposal] 开场已拒绝异常状态提案:", openingProposal.rejected);
  }
  /**
   * 实体兜底（2026-11-27，开局这条路也要接）：真机实证——开场正文里写着
   * 「身后苏问渠的目光正隔着柜台落过来」，模型却没打 ===新实体===，
   * 于是第一轮的人物面板与牌全是空的。只补人物，地名不从正文猜。
   */
  const acceptedOpening = openingProposal.accepted.newEntities;
  const rescuedOpening = rescueEntitiesFromNarrative({
    narrative: parsed.narrative,
    existing: acceptedOpening,
    knownCharacters: characters.map((c) => ({
      name: c.name,
      role: c.role,
      briefDescription: c.background?.slice(0, 120) || "",
    })),
    playerName: ctx.playAsName || "",
    limit: 4,
  });
  const entities = [...acceptedOpening, ...rescuedOpening].map((ne) => ({
    ...ne,
    firstSeenRound: 1,
  }));

  // 跨章连续：开局沿用先前往返的时辰与地点档案；正文写出新位置时再覆盖 current。
  const openingExtBefore = parseExtensions(session.extensions);
  const openingTimeShift = extractNarrativeTimeShift(parsed.narrative);
  const openingClock = resolveOpeningClock(parsed.narrative, openingExtBefore.clock);
  const inheritedPlaces = normalizePlaces(openingExtBefore.places);
  const initialItems: any[] = [];
  for (const it of inheritedItems) {
    initialItems.push({ ...it, source: "上一章留存", acquiredRound: 0 });
  }
  for (const change of openingProposal.accepted.itemChanges) {
    if (change.operation === "gain") {
      const dup = initialItems.findIndex(
        (x) => x.name === change.name && (x.owner || "主角") === (change.owner || "主角")
      );
      const row = {
        name: change.name,
        quantity: change.quantity,
        category: change.category || classifyItemCategory(change.name),
        owner: change.owner || "主角",
        source: "开场获得",
        acquiredRound: 1,
      };
      if (dup >= 0) initialItems[dup] = row;
      else initialItems.push(row);
    }
  }

  for (const item of initialItems) {
    // 世界卡物品联动：仅派生本（有项目）联动；从零新建无项目可挂
    if (session.projectId) {
      await ensureItemLorebook(session.projectId, item.name, item.owner || "主角");
    }
  }

  // 用户中途停止：丢弃本轮，不提交空会话态
  if (signal?.aborted) return;

  // 6. 保存第一轮状态
  await prisma.gameState.create({
    data: {
      sessionId: session.id,
      round: 1,
      playerAction: "开始游戏",
      narrative: parsed.narrative,
      options: finalOptions as any,
      entities: entities as any,
      items: initialItems as any,
      plotProgress: parsed.plotProgress > 0 ? parsed.plotProgress : 5,
      wordCount,
    },
  });

  // 开场登记位置：模型给了 location 实体，就以**正文里最早出现的那个**为「此刻所在」。
  // 真机踩到：正文明写「三楼 302」，书口却显示「所在未详」——开场只登记了实体和物品，从没登记位置。
  // 没有 location 实体就留空：「所在未详」比猜一个地方更诚实。
  const openingLocations = entities
    .filter((e) => String(e.type) === "location" && e.name)
    .map((e) => String(e.name));
  let openingPlaces: PlaceState = normalizePlaces(inheritedPlaces);
  for (const name of openingLocations) openingPlaces = registerPlace(openingPlaces, name);
  const firstSeen = openingLocations
    .map((n) => ({ n, i: String(parsed.narrative || "").indexOf(n) }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i)[0];
  if (firstSeen) {
    openingPlaces = {
      ...openingPlaces,
      current: firstSeen.n,
      visits: { ...openingPlaces.visits, [firstSeen.n]: 1 },
    };
  }

  /**
   * 地点兜底（2026-11-27，开局这条路）：模型没打 `NE|location` 时，开场正文里写着的
   * **世界书地名**也该算「此刻所在」。真机踩到：开场 500 字里明写「三更茶楼」，
   * `places.current` 却是空，书口显示"所在未详"，探索与据点整层在第一轮没法用。
   * 规则与回合路径同一条（rescuePlaceFromNarrative）：只在空着时设，已有就只补 known。
   */
  const openingPlaceRescue = rescuePlaceFromNarrative({
    narrative: parsed.narrative,
    lore: ctx.worldLore,
    current: openingPlaces.current,
    known: openingPlaces.known,
  });
  for (const w of openingPlaceRescue.register) openingPlaces = registerPlace(openingPlaces, w);
  if (openingPlaceRescue.current) {
    openingPlaces = {
      ...openingPlaces,
      current: openingPlaceRescue.current,
      visits: { ...openingPlaces.visits, [openingPlaceRescue.current]: 1 },
    };
  }

  /**
   * 模型给了简称、正文给的是全称（真机：`NE|location 茶楼`，正文写「三更茶楼」）：
   * 以全称为准。地点账上的名字必须跟玩家刚读到的词是同一个，
   * 否则地图按钮写着「茶楼」，而他那段正文里根本没有"茶楼"这两个字。
   */
  if (openingPlaces.current) {
    const canonical = rescuePlaceFromNarrative({
      narrative: parsed.narrative,
      lore: ctx.worldLore,
      current: "",
      known: [],
    }).current;
    const short = openingPlaces.current;
    if (canonical && canonical !== short && canonical.includes(short)) {
      openingPlaces = {
        ...openingPlaces,
        current: canonical,
        known: Array.from(new Set([...openingPlaces.known, canonical])),
        visits: { ...openingPlaces.visits, [canonical]: openingPlaces.visits?.[short] ?? 1 },
      };
    }
  }

  // 跨章开场可能明确写了“三年后”。时钟已校准时，同步孕期/年龄，避免孩子仍停在旧岁。
  let openingFamilyBirthIds: string[] = [];
  let openingFamily: ReturnType<typeof advanceFamilyTime>["family"] | null = null;
  if (isSaga) {
    const openingSaga = await prisma.gameSaga.findUnique({ where: { id: input.sagaId! }, select: { causality: true } });
    const openingLedger = readNarrative(openingSaga?.causality);
    const openingAdvanced = advanceFamilyTime({
      ledger: openingLedger.family,
      day: openingClock.day,
      chapter: sagaChapterIndex,
      round: 1,
      elapsedYears: openingTimeShift.years || 0,
      timeAdvanced: openingTimeShift.vagueYears || openingTimeShift.days > 0 || openingClock.day > normalizeClock(openingExtBefore.clock).day,
      timeKey: `opening:${sagaChapterIndex}:1`,
      sexForChild: () => (stableFamilySeed(`${input.sagaId}:opening:${openingClock.day}`) % 2 === 0 ? "男" : "女"),
    });
    openingFamily = openingAdvanced.family;
    openingFamilyBirthIds = openingAdvanced.births.map((c) => c.id);
    const beforeAges = (openingLedger.family?.children || []).map((c) => `${c.id}:${c.age}`).join("|");
    const afterAges = openingAdvanced.family.children.map((c) => `${c.id}:${c.age}`).join("|");
    const familyTimeChanged = beforeAges !== afterAges
      || openingAdvanced.births.length > 0
      || openingAdvanced.family.pregnancies.some((p, i) => p.status !== (openingLedger.family?.pregnancies[i]?.status ?? p.status));
    if (familyTimeChanged) {
      const envelope = writeEnvelope(openingSaga?.causality, envelopeSeeds(openingSaga?.causality), {
        ...openingLedger,
        family: openingAdvanced.family,
      });
    await prisma.gameSaga.update({ where: { id: input.sagaId! }, data: { causality: envelope as any } });
    }
  }

  if (finalOptions.length < 2) {
    finalOptions = buildFallbackOptions({
      narrative: parsed.narrative,
      entities,
      place: openingPlaces.current,
    });
    // GameState 已在地点账计算前创建；兜底选项生成后同步回同一轮。
    await prisma.gameState.updateMany({
      where: { sessionId: session.id, round: 1 },
      data: { options: finalOptions as any },
    });
  }

  await prisma.gameSession.update({
    where: { id: session.id },
    data: {
      currentRound: 1,
      totalWords: wordCount,
      plotProgress: parsed.plotProgress > 0 ? parsed.plotProgress : 5,
      extensions: serializeExtensions({
        // 以继承副本为底，只覆盖本章因果与世界层；整份重建会把上一章的
        // goals / declaredFacts / links / heard / npcEvents / worldEvents 再次抹掉。
        ...openingExtBefore,
        // 只重置本章因果；目标和玩家确立的事实是长期资产，不能在首次开局再清一次。
        causality: [],
        clock: openingClock,
        places: openingPlaces,
        // 开局即第 1 轮：回退接口要读 worldHistory[1]。不写这份快照，
        // 撤回第 2 轮时只能退回第 2 轮的当前位置，造成“人已经撤回、地图没撤回”。
        worldHistory: {
          "1": {
            clock: openingClock,
            places: openingPlaces,
            ...(isSaga && openingFamily ? { family: openingFamily } : {}),
          },
        },
        /**
         * 开局亲缘（2026-11-17 夜）：用户定调「若开局已存在亲属关系则默认互为好友」。
         * 判据只取人物卡里玩家自己写下的关系串（relation / relationNote），
         * 不猜"这两个姓氏一样应该是兄弟"——那是编。
         * 没写关系串就一条都不建：开局就通一堆人，等于把"加好友"这件事取消了。
         */
        links: seedBondLinks({
          links: openingExtBefore.links || [],
          bonds: bondsFromSheets({
            sheets: sagaSheetsSrc,
            playerName: sagaPlayAs?.playAsName || "",
          }),
          round: 1,
        }).links,
      }) as any,
    },
  });

  // 7. 产出开场结果
  yield {
    type: "start_done",
    sessionId: session.id,
    narrative: parsed.narrative,
    options: finalOptions,
    newEntities: entities,
    itemChanges: parsed.itemChanges,
    items: initialItems,
    plotProgress: parsed.plotProgress > 0 ? parsed.plotProgress : 5,
    totalWords: wordCount,
    currentRound: 1,
    places: openingPlaces,
    familyBirths: openingFamilyBirthIds,
  };
}

// ─── 结束并导出 ────────────────────────────────────────────────

/**
 * 结束游戏，将累积正文保存为章节内容
 *
 * 流程：
 * 1. 检查章纲是否有"章尾悬念"钩子
 * 2. 有钩子 → 用钩子生成结尾叙事
 * 3. 无钩子 → 生成自然收尾
 * 4. 拼接所有叙事 + 结尾 → 保存 StoryNode.content
 * 5. 标记会话完成
 */
export async function endGameAndExport(sessionId: string): Promise<{
  nodeId: string | null;
  projectId: string | null;
  /** 游戏本（Saga）模式：归档目标章节 */
  sagaChapterId: string | null;
  finalContent: string;
  /** 本次结束本章时 AI 新写的收尾段（前端用它即时上屏，不必等重新拉全章） */
  endingNarrative: string;
  totalWords: number;
  status: string;
  autoConfirmed: boolean;
  autoFilled: boolean;
  qualityScore: number | null;
  /** v3.1.133 对比模式：作者进入游戏时刻的原正文快照（供导出后二选一保留） */
  originalContent: string;
  /** 收尾时自动起的章名（玩家自己改过名、或风格设为 off 时为空） */
  chapterTitle?: string;
  /** 收尾后备好的下一章章号（游戏本模式才有） */
  nextChapterIndex?: number;
}> {
  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    include: {
      states: { orderBy: { round: "asc" } },
      node: true,
      sagaChapter: true,
    },
  });
  if (!session) throw new Error("游戏会话不存在");
  if (session.status !== "active") throw new Error("游戏已结束");

  const isSaga = !!(session.sagaChapterId && !session.nodeId);
  // #123 软删防复活：已移入回收站的节点不允许导出游戏叙事，避免污染 tombstone
  if (!isSaga && session.node?.deletedAt) {
    throw new Error("该节点已被删除（回收站），无法导出游戏。如需操作请先从回收站恢复");
  }

  // 1. 拼接已有叙事
  // IMP-001 修复：游戏导出须保留写作原正文作为第 0 段前置，否则已有正文章节开启游戏并导出后
  // 原正文被游戏轮次整体覆盖（数据丢失）。
  // 关键：必须以「作者进入游戏时刻」的原正文快照（session.originalContentSnapshot）为前置，
  // 而非实时 session.node.content —— 后者在首次导出后已被改写为「原正文+游戏轮次」，
  // 若再次导出会把它当成原正文重复前置，造成堆叠损坏。快照跨 reset 复用，保证多次导出前置同一份原正文。
  // saga 模式：前置 = 游戏本章收束前的既有正文（chapter.content，会话创建时已快照同值）。
  const originalContent = isSaga
    ? session.sagaChapter?.content || session.originalContentSnapshot || ""
    : session.originalContentSnapshot || session.node?.content || "";
  const existingNarrative = [
    originalContent,
    ...session.states.map((s) => s.narrative),
  ]
    .filter(Boolean)
    .join("\n\n");

  // 2. 检查章尾悬念钩子
  const outline = isSaga
    ? session.sagaChapter?.outline ?? null
    : session.node?.outline ?? null;
  let endingHook: string | null = null;
  if (outline) {
    // 匹配 【章尾悬念】：... 或 - **【章尾悬念】**：...
    const hookMatch = outline.match(/【章尾悬念】(?:：|:)\s*(.+?)(?:\n|$)/);
    if (hookMatch) {
      endingHook = hookMatch[1].trim();
    }
  }

  // 收尾口径必须跟当前叙事视点一致，否则上帝/第三人称收尾突然变回「你」会跳戏
  let endingPersonaRule = "";
  /**
   * 章名（2026-11-29 用户：「每章自动给章名（可自定义选择风格）」）。
   *
   * 不额外调一次模型——收尾这次本来就在写正文，让它顺带交三个候选。
   * 风格存在 saga.worldSettings.chapterTitleStyle，玩家改风格只影响之后收的章。
   */
  let titleStyle = "classic";
  if (isSaga) {
    const book = await prisma.gameSaga.findUnique({
      where: { id: session.sagaChapter!.sagaId },
      select: { narrativeMode: true, playAsName: true, worldSettings: true },
    });
    const emode = book?.narrativeMode || "first";
    const elens = (book?.playAsName || "主角").trim();
    endingPersonaRule = emode === "god"
      ? "本章收尾用全知群像口径：不设「你」，交代各方人物此刻各自的状态、去向或心事，像群像剧落幕。"
      : emode === "third"
        ? `本章收尾用第三人称写「${elens}」（${elens}／他／她），不要用「你」。`
        : "本章收尾用第二人称「你」写主角。";
    const ws = (book?.worldSettings || {}) as Record<string, unknown>;
    titleStyle = typeof ws.chapterTitleStyle === "string" ? ws.chapterTitleStyle : "classic";
  }

  /** 章名风格：只影响"叫什么"，不影响正文怎么写 */
  const TITLE_STYLE_RULE: Record<string, string> = {
    classic: "章名走旧小说回目的味道：四到七个字，可用意象（如「雪夜叩门」「灯下无书」），不要写成一句话，不带标点。",
    plain: "章名白描：直接写这一章真正发生的那件事（如「北门城楼」「交割盐引」），四到七个字，不修饰、不抒情。",
    suspense: "章名留悬念：点出这一章里那个没说破的东西（如「他没说那把钥匙」），四到七个字，不解释。",
    off: "",
  };
  const titleRule = titleStyle === "off"
    ? ""
    : `\n\n${TITLE_STYLE_RULE[titleStyle] || TITLE_STYLE_RULE.classic}
正文写完后，另起一行，只输出三个章名候选，格式严格如下（不要引号、不要解释、不要编号）：
#章名# 候选1｜候选2｜候选3`;

  // 3. 调用 LLM 生成结尾
  const llmConfig = await getEffectiveConfig();
  const client = createLLMClient(llmConfig);

  let endingPrompt: string;
  if (endingHook) {
    endingPrompt = `${endingPersonaRule}

本章即将结束。章纲预定了一个章节结尾的悬念钩子：

【章尾悬念】：${endingHook}

请基于此钩子，结合前面已完成的剧情，生成 2-3 段叙事为本章收尾。保留悬念感和余韵，但也要给本章一个完整的收束。不要出现任何游戏标记（NE/CI/PROGRESS/选项编号）。像正常小说章节一样自然收尾。`;
  } else {
    endingPrompt = `${endingPersonaRule}

本章即将结束。请基于前面已完成的剧情，生成 2-3 段叙事为本章收尾。可以是：
- 环境的淡出描写
- 角色的内心独白
- 时间的过渡提示
- 情绪的沉淀收束

要求：自然、有画面感、像正常小说章节一样收尾。不要出现任何游戏标记。`;
  }
  // 章名要求挂在两种收尾口径之后：有钩子也好、没钩子也好，都要交三个候选
  if (titleRule) endingPrompt += titleRule;

  const messages = [
    {
      role: "system" as const,
      content: `你是专业小说写手。前面正文已完成，现在需要写章尾收束段落。\n\n前面正文：\n${existingNarrative.slice(-800)}`,
    },
    { role: "user" as const, content: endingPrompt },
  ];

  let endingNarrative = "";
  try {
    const stream = client.chatStream({
      model: llmConfig.writerModel,
      messages,
      temperature: 0.8,
      // N1 修复：章尾收束段在推理模型下 400 预算会全被思考链吃光，抬到 2500
      maxTokens: 4096,
    });
    for await (const chunk of stream) {
      if (chunk.content) {
        endingNarrative += chunk.content;
      }
    }
  } catch {
    // 如果 LLM 调用失败，用一个简单的收尾
    // 2026-11-29：不再写「本章完」——章是停顿，不是全书结束
    endingNarrative = "\n\n——本章收束——";
  }

  // 剥出章名候选（只认行首独立那一行；模型偶尔会把它混进正文中间，那种不动）
  let titleCandidates: string[] = [];
  const nameLine = endingNarrative.match(/^[ \t]*[#＃]章名[#＃][ \t]*(.+)$/m);
  if (nameLine) {
    titleCandidates = nameLine[1]
      .split(/[｜|、,，/]/)
      .map((s) => s.trim().replace(/^[「『"'“]|[」』"'”]$/g, ""))
      .filter((s) => s.length > 0 && s.length <= 20)
      .slice(0, 3);
    // 章名那行不能留在正文里——玩家读到最后突然看到「#章名# 雪夜叩门｜灯下无书」
    endingNarrative = endingNarrative.replace(nameLine[0], "").replace(/\n{3,}/g, "\n\n").trimEnd();
  }

  // 4. 拼接最终内容（纯正文，无游戏标记）
  const finalContent = (existingNarrative + "\n\n" + endingNarrative).trim();
  const finalWordCount = finalContent.length;

  // 5. 落库（双模式）：
  //  - node 模式：轻确认导出，与正式章节确认流程完全统一（Round1 遗留边界 #519）——
  //    先评估质量分并落 drafting，再按项目「智能审阅」开关走自动确认（Round1 #519）。
  //  - saga 模式：归档进 GameSagaChapter（content + archived）——游戏本是自足创作空间，
  //    不碰小说项目任何数据；确认/定稿在游戏本自己的回流动作里做。
  let autoConfirmed = false;
  let autoFilled = false;
  let qualityScore: number | null = null;

  // 章名候选与下一章：在 saga 分支里产生，返回给前端即时上屏
  let endingAutoTitle: string | undefined;
  let nextChapterIndex: number | undefined;

  if (isSaga) {
    const el = evaluateConfirmEligibility(
      { content: finalContent, qualityScore: null },
      [],
      true,
    );
    qualityScore = el.score ?? null;
    /**
     * 章名只在"还是占位名"时才覆盖（2026-11-29）。
     * 玩家自己改过的名字不许被模型顶掉——他写「雪夜叩门」是件作品，
     * 模型给的是建议，不是判决。
     */
    const placeholderTitle = /^\s*(未命名章节|第\s*\d+\s*章)?\s*$/.test(session.sagaChapter?.title || "");
    const autoTitle = titleCandidates[0] && placeholderTitle ? titleCandidates[0] : undefined;
    endingAutoTitle = autoTitle;

    await prisma.gameSagaChapter.update({
      where: { id: session.sagaChapterId! },
      data: {
        content: finalContent,
        status: "archived",
        ...(autoTitle ? { title: autoTitle } : {}),
      },
    });

    // 章尾可能单独写“三年后”，也要校准时钟并执行三章无变化保底。
    try {
      const endingShift = extractNarrativeTimeShift(endingNarrative);
      // session 是回合开始时的旧快照；必须读回合落库后的最新扩展态，
      // 否则本轮已推进的日期会被章尾校准时钟覆盖回去。
      const endingSession = await prisma.gameSession.findUnique({
        where: { id: sessionId },
        select: { extensions: true },
      });
      const endingExt = parseExtensions(endingSession?.extensions);
      const endingClock = applyNarrativeTimeShift(normalizeClock(endingExt.clock), endingShift);
      const endingChapterIndex = session.sagaChapter?.index || 1;
      const endingTimeKey = `ending:${endingChapterIndex}:0`;
      const endingSaga = await prisma.gameSaga.findUnique({
        where: { id: session.sagaId! },
        select: { causality: true, characterSheets: true },
      });
      if (endingSaga) {
        const endingLedger = readNarrative(endingSaga.causality);
        const endingFamily = advanceFamilyTime({
          ledger: endingLedger.family,
          day: endingClock.day,
          chapter: endingChapterIndex,
          round: Math.max(session.currentRound || 0, session.states.length || 0) + 1,
          elapsedYears: endingShift.years || 0,
          timeAdvanced: endingShift.vagueYears || endingShift.days > 0,
          timeKey: endingTimeKey,
          chapterClosed: true,
        });
        const envelope = writeEnvelope(endingSaga.causality, envelopeSeeds(endingSaga.causality), {
          ...endingLedger,
          family: endingFamily.family,
        });
    await prisma.gameSaga.update({ where: { id: session.sagaId! }, data: { causality: envelope as any } });
        if (endingFamily.agedChildren.length) {
          const sheets: Record<string, any> = endingSaga.characterSheets && typeof endingSaga.characterSheets === "object"
            ? { ...(endingSaga.characterSheets as Record<string, any>) } : {};
          for (const child of endingFamily.agedChildren) {
            if (!child.name || !sheets[child.name]) continue;
            sheets[child.name] = {
              ...sheets[child.name],
              age: String(child.age),
              family: { ...(sheets[child.name].family || {}), stage: child.stage, age: child.age },
              updatedAt: new Date().toISOString(),
            };
          }
    await prisma.gameSaga.update({ where: { id: session.sagaId! }, data: { characterSheets: sheets } });
        }
        if (endingClock.day > normalizeClock(endingExt.clock).day) {
          // 写回前再读一次，保留收尾期间其他面板/聊天写入的扩展态。
          const freshSession = await prisma.gameSession.findUnique({ where: { id: sessionId }, select: { extensions: true } });
          const latestExt = parseExtensions(freshSession?.extensions);
          const latestClock = normalizeClock(latestExt.clock);
          const clockToWrite = endingClock.day >= latestClock.day ? endingClock : latestClock;
          await prisma.gameSession.update({
            where: { id: sessionId },
            data: { extensions: serializeExtensions({ ...latestExt, clock: clockToWrite }) as any },
          });
        }
      }
    } catch (familyError) {
      console.warn("[game/family] 章末时间结算失败，不影响章节归档", familyError);
    }

    /**
     * 章纲（2026-11-30）：归档之后在后台总结这一章发生了什么。
     *
     * 不阻塞玩家：玩家点「结束本章」是为了看收尾，不是为了等第二次模型调用。
     * 总结失败也不影响归档——下一章顶多记忆薄一点，不会报错。
     */
    void writeChapterDigest(session.sagaChapterId!).catch(() => {});
    /**
     * 各自记一条经历（2026-11-30 深夜）。和章纲并行发，都是后台、都不阻塞玩家。
     * 章纲是客观台账，经历是"他自己记的那一条"——两件事，两条链，互不依赖。
     */
    void writeChapterExperiences(session.sagaChapterId!).catch(() => {});

    /**
     * 收尾也要落成一轮（2026-11-28 用户：「能回看上一章」）。
     *
     * 病根：收尾段只拼进了 `chapter.content`，没进 GameState。
     * 而正文界面是拿 `states` 渲染的——**刷新一次收尾就不见了**，
     * 章节正文里却在：两处各说各的。归档章回看必须看得到收尾，
     * 否则「看完收尾自己去第二章」这件事根本发生不了。
     *
     * 顺带把 currentRound 推到这一轮：state 摘要若还停在收尾前，
     * 回看页面会显示「第 14 轮」却把第 15 轮（收束）的正文画在下面。
     */
    const lastState = session.states.length ? session.states[session.states.length - 1] : null;
    const tailText = String(endingNarrative || "").trim();
    if (tailText) {
      // 重复收束不叠轮次：上一轮已经是「本章收束」就地更新
      const alreadyEnded = lastState?.playerAction === ENDING_TURN_LABEL;
      const endingRound = alreadyEnded
        ? lastState!.round
        : Math.max(session.currentRound || 0, lastState?.round ?? 0) + 1;
      await prisma.gameState.upsert({
        where: { sessionId_round: { sessionId, round: endingRound } },
        create: {
          sessionId,
          round: endingRound,
          playerAction: ENDING_TURN_LABEL,
          narrative: tailText,
          options: [],
          // 收尾不改家底：沿用最后一轮，否则背包/实体在回看时突然清空
          entities: (lastState?.entities ?? []) as any,
          items: (lastState?.items ?? []) as any,
          plotProgress: lastState?.plotProgress ?? 0,
          wordCount: tailText.length,
        },
        update: { playerAction: ENDING_TURN_LABEL, narrative: tailText },
      });
      // 字数一起加上：收尾是正文的一部分，不计进去顶栏就会显示「第 2 轮 · 369 字」
      // 而正文明明有 692 字——玩家不会去核对，只会觉得数字坏了。
      // 重复收束（alreadyEnded）是就地更新，不能再加一遍。
      const tailWords = alreadyEnded ? (session.totalWords || 0) : (session.totalWords || 0) + tailText.length;
      await prisma.gameSession.update({
        where: { id: sessionId },
        data: { currentRound: endingRound, totalWords: tailWords },
      });
    }

    /**
     * 自动备好下一章（2026-11-29 用户选的第一条：「自动建下一章，停在出发前」）。
     *
     * 「每一章只是一次停顿，东西自然是保留的」——所以收尾不该读成"故事结束"。
     * 这里只**建章**，不切会话、不写正文、不烧模型：
     * 人还停在本章读收尾，目录里已经能看见第 N+1 章「未开始」；
     * 点「继续下一程」就坐过去（openNextChapter 已建则直接坐进去）。
     */
    const nextIndex = (session.sagaChapter?.index ?? 0) + 1;
    if (nextIndex > 0) {
      nextChapterIndex = nextIndex;
      const nextExists = await prisma.gameSagaChapter.findFirst({
        where: { sagaId: session.sagaChapter!.sagaId, index: nextIndex },
        select: { id: true },
      });
      if (!nextExists) {
        try {
          await prisma.gameSagaChapter.create({
            data: { sagaId: session.sagaChapter!.sagaId, index: nextIndex, title: `第${nextIndex}章` },
          });
        } catch (e: any) {
          // 前端 ensureNextChapter 可能同时创建同一章；唯一约束冲突 = 已经有人建好，
          // 收尾不能因此报失败，更不能继续 max+1 再补一章。
          if (e?.code !== "P2002") throw e;
        }
      }
    }
  } else {
    const nodeId = session.nodeId!;
    const nodeForConfirm = session.node;
    const el = evaluateConfirmEligibility(
      { content: finalContent, qualityScore: null },
      [],
      true,
    );
    qualityScore = el.score ?? null;
    const proj = await prisma.project.findUnique({
      where: { id: session.projectId! },
      select: { autoConfirmEnabled: true },
    });
    const autoConfirmOn = proj?.autoConfirmEnabled ?? true;

    // FIX-4 乐观并发校验：导出写回前确认本节点自会话开始以来没被并发修改，
    // 变了就中止导出（抛错由 /api/game/end 路由收敛为错误响应），避免覆盖并发编辑。
    try {
      await assertNodeUnchanged(prisma as any, nodeId, {
        revisionCount: session.node?.revisionCount,
        updatedAt: session.node?.updatedAt,
      });
    } catch (oe) {
      if (oe instanceof OptimisticLockError) {
        throw new OptimisticLockError(
          `游戏导出中止：章节在游戏进行期间被并发修改（${oe.message}），为避免覆盖你的编辑，已取消本次导出。`
        );
      }
      throw oe;
    }

    await prisma.storyNode.update({
      where: { id: nodeId },
      data: {
        content: finalContent,
        wordCount: finalWordCount,
        status: STATUS_DRAFTING,
        qualityScore: el.score ?? null,
      },
    });

    if (autoConfirmOn && el.eligible) {
      try {
        const fillMsg = await applyConfirm({
          id: nodeId,
          projectId: session.projectId!,
          content: finalContent,
          order: nodeForConfirm?.order ?? 0,
        });
        autoConfirmed = true;
        // IMP-003：记录导出是否真的回填了设定库，供前端给出明确提示（避免静默改动世界观）
        autoFilled = typeof fillMsg === "string" && fillMsg.includes("已执行");
      } catch (acErr) {
        console.error("[game-light-confirm] 自动确认失败，保持 drafting：", acErr);
      }
    }
    // 非自动确认或不达标 → 维持 drafting，由用户在确认栏手动定稿（与正式章节一致）
  }

  // 6. 标记会话完成
  await prisma.gameSession.update({
    where: { id: sessionId },
    data: { status: "completed" },
  });

  return {
    nodeId: session.nodeId,
    projectId: session.projectId,
    sagaChapterId: session.sagaChapterId,
    finalContent,
    endingNarrative,
    totalWords: finalWordCount,
    status: isSaga ? "archived" : autoConfirmed ? STATUS_CONFIRMED : STATUS_DRAFTING,
    autoConfirmed,
    autoFilled,
    qualityScore,
    originalContent,
    ...(endingAutoTitle ? { chapterTitle: endingAutoTitle } : {}),
    ...(nextChapterIndex ? { nextChapterIndex } : {}),
  };
}

/**
 * 清除旧会话（重新开始游戏时用）
 */
export async function resetGameSession(projectId: string, nodeId: string) {
  // R2-013 修复：每次「开局 / 重置游戏会话」都重拍作者「当前正在编辑」的实时 node.content 为原正文快照，
  // 确保快照始终 == 工作区真实正文，避免作者润色游戏导出章节后重开游戏时，手动编辑被首次入游的旧快照无声覆盖；
  // 同时消除两局语境错位（C0 旧快照与 C1 实时内容来源不同一）。
  // 注意：endGameAndExport 仍用快照作前置（防「同会话重复导出」的堆叠逻辑不变），此处只是把快照来源刷新为实时正文。
  // 取舍（遗留风险）：若作者「导出后未手动编辑」就直接重开游戏，上一局的游戏正文会被并入新快照基线
  // （即旧游戏输出现在成为新局的「原正文前置」），跨多次重开会持续累积；这与 IMP-001「重开即丢弃旧游戏输出、回到纯净原正文」的语义不同。
  const node = await prisma.storyNode.findUnique({ where: { id: nodeId } });
  const freshSnapshot = node?.content || "";

  const existing = await prisma.gameSession.findUnique({
    where: { projectId_nodeId: { projectId, nodeId } },
  });
  if (existing) {
    await prisma.gameState.deleteMany({ where: { sessionId: existing.id } });
    await prisma.gameSession.delete({ where: { id: existing.id } });
  }
  return ensureGameSession(projectId, nodeId, freshSnapshot);
}

// ── 他的一章（2026-11-27 夜）────────────────────────────────────────────────
//
// 用户原话：「把他等同于主视角的 LLM 生成，完全同流……全部启用，除了不选择，
// 包括其生成完是他经历的部分，丰满其个人经历（本质是填表经历）。」
//
// 所以这里**不新造管线**：同一个 `parseGameOutput`、同一套物品账、同一张卡。
// 只换两样：输入是他的处境（不是玩家打字），输出进他的章（不是玩家的正文流）。

/** 一章存他卡上，最多留 12 章（卡不是无底洞）。 */
export const NPC_CHAPTER_CAP = 12;

export interface NpcChapter {
  title: string;
  round: number;
  text: string;
}

/**
 * 给「他」写一章。
 *
 * 触发条件（两条同时成立才写）：
 *   ① 他手上有事在办（没有事的日子不配正文——这就是「不行动就不生成」的机械判据）；
 *   ② 他没有死、不是玩家。
 *
 * 失败一律静默：他这一章丢了不影响世界状态（零模型那一路还在推），
 * 但**绝不能拖垮玩家的回合**。
 */
export async function writeNpcChapter(input: {
  sagaId: string;
  playerName: string;
  name: string;
  round: number;
  /** 世界一两句（从世界书里挑，没有就不给） */
  worldBrief?: string;
  /**
   * 玩家这一轮刚发生的正文。
   *
   * 用户口径（2026-11-30）：先玩家再 NPC 生成；NPC 视角不能「不记得或者没发生」。
   * 所以这一段是**硬事实**，不是背景——他的章里出现矛盾的描写就是 bug。
   * 允许他写动身前夕、也允许写抵达之后，不要求与玩家同一刻（不做时序推理）。
   */
  playerTurnText?: string;
}): Promise<NpcChapter | null> {
  const { sagaId, playerName, name, round } = input;
  if (!sagaId || !name || name === playerName) return null;

  try {
    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true },
    });
    const sheets: Record<string, any> =
      saga?.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};
    const sheet = sheets[name];
    if (!sheet || sheet.dead) return null;

    const pursuit = normalizePursuit(sheet.pursuit);
    if (!pursuit) return null;

    // 他自己身上的东西（owner = 他），不是玩家的背包
    const session = await prisma.gameSession.findFirst({
      where: { sagaId },
      orderBy: { createdAt: "desc" },
      select: { id: true, extensions: true },
    });
    // 世界时间：他的章不能自己跳到明天（玩家那边可能还是晌午）
    let nowLine = "";
    try {
      const ext = parseExtensions(session?.extensions);
      if (ext?.clock) nowLine = describeClock(normalizeClock(ext.clock));
    } catch { /* 时钟坏了就不给，不编一个 */ }
    const items: GameItem[] = session
      ? (((
          await prisma.gameState.findFirst({
            where: { sessionId: session.id },
            orderBy: { round: "desc" },
            select: { items: true },
          })
        )?.items as unknown) as GameItem[]) || []
      : [];
    const hisItems = items.filter((i) => String(i.owner || "") === name);

    const know: string[] = [];
    if (Array.isArray(sheet.relations)) {
      for (const r of sheet.relations) {
        if (r?.name && r?.relation) know.push(`${r.name}是他的${r.relation}`);
      }
    }
    if (typeof sheet.status?.location === "string" && sheet.status.location) {
      know.push(`他这会儿在${sheet.status.location}`);
    }
    /**
     * 他自己记得的事（玩家走过哪、干了什么）——只取最近两条。
     *
     * 他不需要记得玩家二十轮前买过一碗面；但他必须记得上一轮自己被带着去了虞城。
     * 这份记录由主流程统一写（所有活着的角色都有），这里只读。
     */
    if (Array.isArray(sheet.witnessed)) {
      for (const w of sheet.witnessed.slice(-2)) {
        if (w?.text) {
          know.push(
            `第${w.round}轮${w.at ? `在${w.at}` : ""}：${squeezeForNpc(String(w.text), 240)}`
          );
        }
      }
    }
    /**
     * 他自己写下的经历（2026-11-30 深夜）。
     *
     * 和上面那段的分工：witnessed 是「他看见的画面」，这一段是「他自己记下来的话」。
     * 前者是原料，后者带他的立场与口气——写他的独白时，后者才是他要顺着说的。
     *
     * 检索键给「他此刻在那儿 + 玩家名字」：经历攒到二十条时，按时间取最近两条
     * 很可能全跟眼前无关；他要顺着说的那条可能是十章前记的。
     */
    for (const line of experienceLines(name, sheet, 2, {
      relevantTo: [String(sheet.status?.location || ""), playerName],
      voice: "npc",
    })) {
      know.push(line);
    }
    const chapters: NpcChapter[] = Array.isArray(sheet.chapters) ? sheet.chapters : [];
    const last = chapters[chapters.length - 1];

    const { buildNpcSystemPrompt, parseNpcTurn } = await import("./npc-turn");
    const config = await getEffectiveConfig();
    const client = createLLMClient(config);

    const system = buildNpcSystemPrompt({
      name,
      role: typeof sheet.role === "string" ? sheet.role : "",
      title: typeof sheet.title === "string" ? sheet.title : "",
      personality: typeof sheet.personality === "string" ? sheet.personality : "",
      speech: typeof sheet.speech === "string" ? sheet.speech : "",
      place: typeof sheet.status?.location === "string" ? sheet.status.location : "",
      items: hisItems,
      pursuit,
      burden: typeof sheet.burden === "string" ? sheet.burden : "",
      moodLine: sheet.mood ? moodToPromptLine(normalizeMood(sheet.mood), name) : "",
      knowledge: know,
      lastTail: last?.text ? String(last.text).slice(-160) : "",
      worldBrief: input.worldBrief,
      now: nowLine || undefined,
      playerName,
      justHappened: input.playerTurnText ? squeezeForNpc(input.playerTurnText, 900) : undefined,
      round,
    });

    const answer = await (client as any)
      .chat({
        model: config.writerModel,
        messages: [
          { role: "system", content: system },
          { role: "user", content: "写他这一章。" },
        ],
        temperature: 0.85,
        maxTokens: 1400,
        role: "writer",
      })
      .catch(() => null);

    const raw = typeof answer?.content === "string" ? answer.content : "";
    if (!raw.trim()) return null;

    const parsed = parseNpcTurn(raw, playerName);
    if (!parsed.narrative.trim()) return null;

    const chapter: NpcChapter = {
      title: parsed.chapterTitle,
      round,
      text: parsed.narrative.slice(0, 900),
    };

    // 他的东西进出：同一个 applyItemChanges，owner 是他
    let nextItems = items;
    if (parsed.itemChanges.length) {
      nextItems = applyItemChanges(
        items,
        parsed.itemChanges.map((c) => ({ ...c, owner: name })),
        round
      );
    }

    // ① 章进他的卡（跨章保留）② 事迹补一条 ③ 他这一章见到的人补进卡
    const nextSheet: Record<string, any> = { ...sheet };
    nextSheet.chapters = [...chapters, chapter].slice(-NPC_CHAPTER_CAP);
    nextSheet.lastAct = { line: `第${round}轮 · ${chapter.title}`, round };
    // 事迹只记"办成了什么"（零模型那一路写的），章本身在 chapters 里——不重复记一遍
    if (parsed.newEntities.length) {
      const relations = Array.isArray(nextSheet.relations) ? nextSheet.relations : [];
      const known = new Set(relations.map((r: any) => r?.name));
      for (const e of parsed.newEntities.slice(0, 4)) {
        if (known.has(e.name) || e.name === playerName) continue;
        relations.push({ name: e.name, relation: e.description || "见过一面" });
      }
      nextSheet.relations = relations.slice(-20);
    }
    sheets[name] = nextSheet;

    /**
     * 写回前再读一次（真机踩到）：这是 fire-and-forget 的后台写，
     * 主流程在同一时间也在写这张卡（推进 pursuit、写 lastAct）。
     * 直接写回旧快照会把刚推进的进度**退回去**——第 3 轮卡在 2/4 就是这么来的。
     * 所以只贴自己那三个字段（chapters / lastAct / relations），其余一律用最新的。
     */
    const fresh = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true, causality: true },
    });
    const freshMap: Record<string, any> =
      fresh?.characterSheets && typeof fresh.characterSheets === "object"
        ? { ...(fresh.characterSheets as Record<string, any>) }
        : {};
    const target = freshMap[name] || {};
    freshMap[name] = {
      ...target,
      chapters: nextSheet.chapters,
      lastAct: nextSheet.lastAct,
      ...(nextSheet.relations ? { relations: nextSheet.relations } : {}),
    };

    /**
     * 他这一章撞见的人，要**在世上多一行**——不能只挂在他自己的关系栏里。
     *
     * 真机（2026-11-28）：他在章里遇到一个没打过交道的人，模型按 `NE|` 标了，
     * 解析也过了，但上面那段只 push 进「他的 relations」——角色卡库没有这一行。
     * 于是三件事同时坏掉：交往页认不得这个人（`knownNames = Object.keys(sheets)`）、
     * 名录里找不到他、下一轮他也不会再出现（`shouldLive` 遍历的是角色卡）。
     * 用户要的「a 去与没听过的人展开一段 llm 推演」就断在这里：
     * 推演发生了，人却没留下。
     *
     * 准入仍走同一道门（`shouldAdmitCard`）：无名无姓的不立卡。
     */
    const minted: string[] = [];
    for (const e of parsed.newEntities.slice(0, 4)) {
      const nm = String(e?.name || "").trim();
      if (!nm || nm === playerName || freshMap[nm]) continue;
      if (!shouldAdmitCard(nm, { hasBrief: !!(e?.description && e.description.trim()) })) continue;
      freshMap[nm] = {
        name: nm,
        ...(e.type ? { role: String(e.type).slice(0, 20) } : {}),
        ...(e.description ? { background: String(e.description).slice(0, 200) } : {}),
        updatedAt: new Date().toISOString(),
      };
      minted.push(nm);
    }
    if (minted.length) {
      console.log(`[npc-turn] ${name} 这一章见了 ${minted.join("、")}，已立卡`);
    }

    /**
     * 他这一章也是**世界的一条暗线**（2026-11-29）。
     *
     * 用户原话：「支线不一定与主角有关……可能是暗线，只会默默出结果，
     * 可能主角一直不知道，已经结束皇子已经夺权成功了」。
     * 所以这里不只写他的卡，还把他的章记进叙事账本的一条 hidden 线：
     * 上帝视角打开「故事」能看见他走到哪一步，普通视角看不到（不剧透）。
     * 零模型：不额外调用，只用这一章已经写出来的文字。
     */
    const ledger = readNarrative(fresh?.causality);
    const noted = noteNpcChapter(
      ledger.storylines,
      { name, title: chapter.title, text: chapter.text, round },
      round,
    );

    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: {
        characterSheets: freshMap as any,
        ...(noted.added
          ? {
              causality: writeEnvelope(
                fresh?.causality,
                envelopeSeeds(fresh?.causality),
                { ...ledger, storylines: noted.storylines, updatedRound: round },
              ) as any,
            }
          : {}),
      },
    });

    // 物品写回最新那一轮（独立一次写，避免和主流程抢同一行）
    if (nextItems !== items && session) {
      const latest = await prisma.gameState.findFirst({
        where: { sessionId: session.id },
        orderBy: { round: "desc" },
        select: { id: true },
      });
      if (latest) {
        await prisma.gameState.update({ where: { id: latest.id }, data: { items: nextItems as any } });
      }
    }

    return chapter;
  } catch {
    return null;
  }
}

// ── 章纲 / 长期记忆（2026-11-30）──────────────────────────────────────────
//
// 用户原话：「填表没有的，总结章纲，每章长期记忆就有了」。
//
// 为什么要在章收束后单独总结一次：语义层只能填有格子的东西（地点/人物/物品）。
// 「城里人开始不信官府」「两个人在门口对视了一眼，谁都没先开口」这类，
// 没有字段可填——不记进章纲，下一章 AI 就真的不知道。

/**
 * 给一章写章纲。**后台跑**，不阻塞玩家点「结束本章」。
 *
 * 纪律（用户 2026-11-30）：
 *   · 只增不删：`shouldWriteDigest` 挡住"已有章纲被换成更短的"；
 *   · 写回前再查一次——这一趟跑了几十秒，期间可能已经有人写过（和 NPC 写卡同一个坑）；
 *   · 失败静默：总结不出来不影响归档，下一章顶多记忆薄一点。
 */
export async function writeChapterDigest(
  chapterId: string
): Promise<{ written: boolean; reason?: string }> {
  try {
    const chapter = await prisma.gameSagaChapter.findUnique({
      where: { id: chapterId },
      select: { id: true, sagaId: true, index: true, title: true, content: true, digest: true },
    });
    if (!chapter) return { written: false, reason: "missing" };

    const gate = shouldWriteDigest({ content: chapter.content, existing: chapter.digest });
    if (!gate.yes) return { written: false, reason: gate.reason };

    /**
     * 表外变更（2026-11-30）：抽取当场落进 `extensions.overflow`，
     * 收束后在这里读出来，作为"必须写进纪要"的清单交给模型。
     * 这一跳断了，用户那句「填表没有的，总结章纲」就永远不成立。
     */
    const sess = await prisma.gameSession.findFirst({
      where: { sagaChapterId: chapterId },
      orderBy: { createdAt: "desc" },
      select: { extensions: true },
    });
    const sessExt = parseExtensions(sess?.extensions);
    const chatHighlights = Array.from(new Set([
      ...(sessExt.chatMemos || []).filter((m) => m.weight === "notable").map((m) => `${m.npc}：${m.fact}`),
      ...(sessExt.npcEvents || [])
        .filter((e) => e.weight === "notable" && (e.kind === "talk" || e.kind === "promise"))
        .map((e) => e.line),
    ])).slice(-12);
    const overflow = (parseExtensions(sess?.extensions).overflow || []).map((o) => ({
      who: o.who,
      field: o.field,
      to: o.to,
    }));

    /**
     * 表里已经记了什么，摊开给模型看（2026-11-30 晚真机）。
     *
     * 只写「表格已经记了的不要再写」没有用：模型不知道表里到底有哪几条，
     * 于是保守地全写一遍——真机里新提示词下还是出现了「买下锈铁条／二十文／设卡」。
     * 把账本摊开，它才知道哪些真的不用写。
     */
    const sagaForState = await prisma.gameSaga.findUnique({ where: { id: chapter.sagaId } });
    let snapForState: any = {};
    try {
      snapForState = sagaForState?.sourceSnapshot ? JSON.parse(sagaForState.sourceSnapshot) : {};
    } catch {
      /* 坏快照当空 */
    }
    /**
     * 卡从**素材池**取，不是从账本取（2026-11-30 晚真机踩到）：
     * `readNarrative(ext).worldCards` 只有引擎自己建的那几张，独立本里是 0，
     * 于是「表里已记」整段是空的——模型只好把状态再写一遍。
     * 玩家在「世界」面板看到的那批卡（导入的素材 + 引擎建的）才是真账本。
     */
    const statePool = sagaForState ? await sagaCardPool(sagaForState as any, snapForState) : { cards: [] };
    const knownState = describeKnownState({
      places: (parseExtensions(sess?.extensions).places?.states || {}) as Record<string, { brief?: string; round?: number }>,
      sheets: (sagaForState?.characterSheets as Record<string, any>) || null,
      cards: statePool.cards as any[],
    });

    const config = await getEffectiveConfig();
    const client = createLLMClient(config);
    const answer = await (client as any)
      .chat({
        model: config.writerModel,
        messages: [
          {
            role: "system",
            content: buildDigestPrompt({
              index: chapter.index,
              title: chapter.title,
              content: chapter.content,
              overflow,
              knownState,
              chatHighlights: Array.from(new Set([
                ...(sessExt.chatMemos || []).filter((m) => m.weight === "notable").map((m) => `${m.npc}：${m.fact}`),
                ...(sessExt.npcEvents || [])
                  .filter((e) => e.weight === "notable" && (e.kind === "talk" || e.kind === "promise"))
                  .map((e) => e.line),
              ])).slice(-12),
            }),
          },
          { role: "user", content: "写这一章的章纲。" },
        ],
        temperature: 0.3,
        maxTokens: 800,
        role: "writer",
      })
      .catch(() => null);

    let digest = cleanDigest(typeof answer?.content === "string" ? answer.content : "");
    if (!digest) return { written: false, reason: "empty" };

    /**
     * 抄正文就重来一次（2026-11-30 真跑抓到）。
     *
     * 现场：正文 4903 字，章纲 890 字，切成 12 字一段**全部能在正文里原样找到**。
     * 提示词写「150–300 字、不许照抄」它照样抄了开头八百多字，
     * 于是"长期记忆"成了正文复述——下一章注入它，等于什么都没记。
     *
     * 这类质量要求只能靠检测兜底：判抄 → 用 strict 提示词重试一次 →
     * 还抄就不写（宁可这一章没有章纲，也不要把正文当记忆灌进下一章）。
     */
    if (looksCopied(digest, chapter.content)) {
      console.warn(`[game/digest] 第 ${chapter.index} 章章纲在抄正文（${digest.length} 字），重试一次`);
      const retry = await (client as any)
        .chat({
          model: config.writerModel,
          messages: [
            { role: "system", content: buildDigestPrompt({ index: chapter.index, title: chapter.title, content: chapter.content, overflow, knownState, chatHighlights: Array.from(new Set([...(sessExt.chatMemos || []).filter((m) => m.weight === "notable").map((m) => `${m.npc}：${m.fact}`), ...(sessExt.npcEvents || []).filter((e) => e.weight === "notable" && (e.kind === "talk" || e.kind === "promise")).map((e) => e.line)])).slice(-12) }, { strict: true }) },
            { role: "user", content: "写这一章的章纲。" },
          ],
          temperature: 0.2,
          maxTokens: 700,
          role: "writer",
        })
        .catch(() => null);
      const again = cleanDigest(typeof retry?.content === "string" ? retry.content : "");
      if (again && !looksCopied(again, chapter.content)) digest = again;
      else {
        return { written: false, reason: "copied" };
      }
      console.log(`[game/digest] 第 ${chapter.index} 章章纲重写后 ${digest.length} 字`);
    }

    /**
     * 压短（2026-11-30 用户：「压缩章纲，保住有用的记忆信息即可」）。
     *
     * 为什么要两道：提示词里已经写着「150–300 字」，真机交上来 777 字——
     * 跟「不许照抄」是同一类事，**质量要求只能靠检测兜底**。
     * 只压字数又会丢记忆（砍掉「崩口里嵌着东西」，下一章就接不上），
     * 所以判据不是字数，是 `canAcceptCompact` 那四条：
     *   不是空的 / 没砍过头 / 真压下来了 / **原版的专名一个没少**。
     *
     * 专名清单来自这一局的世界卡（人名/地名/物名/势力名）——
     * 账本里没有的名字（正文临时提一句的）不参与判定，免得把「三十文」也当必须保留。
     */
    if (digest.length > DIGEST_SOFT_MAX) {
      const known = readNarrative(sess?.extensions).worldCards
        .map((c) => String(c?.title || "").trim())
        .filter((t) => t.length >= 2 && t.length <= 12)
        .slice(0, 60);

      const runCompact = async (keep: string[], reject?: { length: number; reason: string }, temp = 0.2) => {
        const ans = await (client as any)
          .chat({
            model: config.writerModel,
            messages: [
              {
                role: "system",
                content: buildCompactPrompt({ digest, keep, target: DIGEST_COMPACT_TARGET, reject }),
              },
              { role: "user", content: "压缩这份纪要。" },
            ],
            temperature: temp,
            maxTokens: 600,
            role: "writer",
          })
          .catch(() => null);
        return cleanDigest(typeof ans?.content === "string" ? ans.content : "");
      };

      const before = digest.length;
      /**
       * 最多试三次（2026-11-30 真机）：同一个提示词，一章压到 128 字、另一章只压到 744 字，
       * 模型对字数没概念。单次定生死会让「明明能压」的章白白保留原版。
       * 每次把上一版的问题告诉它，它才有个具体的东西要超过。
       */
      const WHY: Record<string, string> = {
        no_gain: "比原版只短了不到两成，等于没压",
        too_long: "字数还超上限，写成了正文的缩短版",
        lost_names: "把专名换成了「某人」「船家」这类泛称",
        narrative: "还是正文的口气（满篇「你」），要写成台账：谁 · 做了什么 · 结果",
        too_short: "砍得太狠，事情本身都删没了",
        empty: "没有输出",
      };
      const attempts: string[] = [];
      let reject: { length: number; reason: string } | undefined;
      let keep = known;
      for (let i = 0; i < 4; i++) {
        // 温度随尝试往上抬：同一段话 0.2 时它认定"压不下去"，0.4 时常就敢删了
        const t = await runCompact(keep, reject, 0.2 + i * 0.13);
        attempts.push(t);
        const v = canAcceptCompact({ original: digest, compacted: t, names: known });
        if (v.ok) break;
        reject = { length: t.length, reason: WHY[v.why || "empty"] || "不合格" };
        keep = Array.from(new Set([...(v.missing || []), ...known])).slice(0, 40);
      }

      const picked = pickCompact(attempts, digest, known);
      if (picked.why === "accepted" || picked.why === "partial") {
        digest = picked.text;
        console.log(
          `[game/digest] 第 ${chapter.index} 章章纲压短：${before} → ${digest.length} 字${
            picked.why === "partial" ? "（次优：专名全在，压短三成以上）" : ""
          }`
        );
      } else {
        // 宁可这一章长一点，也不要把线悄悄压没（纪律：删除长期记忆不解释）
        console.warn(`[game/digest] 第 ${chapter.index} 章压缩未通过（${picked.why}），保留原版 ${before} 字`);
      }
    }

    // 写回前重读：这几十秒里可能已经有人写过（和 NPC 写卡同一个坑）
    const fresh = await prisma.gameSagaChapter.findUnique({
      where: { id: chapterId },
      select: { digest: true },
    });
    if (String(fresh?.digest || "").trim().length >= 120) {
      return { written: false, reason: "kept" };
    }

    if (chatHighlights.length && !digest.includes("【传音要事】")) {
      digest = `${digest.trim()}\n【传音要事】${chatHighlights.slice(0, 2).join("；").slice(0, 72)}`;
    }
    await prisma.gameSagaChapter.update({ where: { id: chapterId }, data: { digest } });
    console.log(`[game/digest] 第 ${chapter.index} 章章纲已写（${digest.length} 字）`);
    return { written: true };
  } catch {
    return { written: false, reason: "error" };
  }
}

/**
 * 个人经历（2026-11-30 深夜）。
 *
 * 用户口径：「当成经历……按照他们人设自己总结经历的样子，有一定日记的效果但不要太长，
 * 小事情不记，达到 LLM 有记忆（明确是谁的经历总结）」。
 *
 * 和章纲的分工：章纲是**客观台账**（第三人称，所有人共用一份）；
 * 经历是**他自己记的那一条**（第一人称，只给他本人看）。
 * 和 `witnessed` 的分工：那是看见的原文（原料），这是写过一遍的（成品）。
 *
 * 为什么要这一层：玩家要的"这个人记得我"，原文给不了——
 * 原文是所有人看到的同一幅画面，只有他自己写的那句才带他的口气与立场。
 */
export async function writeChapterExperiences(
  chapterId: string
): Promise<{ written: boolean; people?: string[]; reason?: string }> {
  try {
    const chapter = await prisma.gameSagaChapter.findUnique({
      where: { id: chapterId },
      select: { id: true, sagaId: true, index: true, title: true, content: true },
    });
    if (!chapter) return { written: false, reason: "missing" };
    if (String(chapter.content || "").length < 300) return { written: false, reason: "too_short" };

    const saga = await prisma.gameSaga.findUnique({
      where: { id: chapter.sagaId },
      select: { characterSheets: true, playAsName: true },
    });
    const sheets = (saga?.characterSheets as Record<string, any>) || {};

    /**
     * 谁值得写：这一章**在场**的人。
     * 判据用 witnessed 有没有本章的条目——那是主流程按感知门写的，不是这里猜的。
     * 一章最多 6 个，按轮次新的优先：一次调用写所有人已经够贵，不能按卡数涨。
     */
    const people: ExperiencePerson[] = [];
    for (const [name, sheet] of Object.entries(sheets) as Array<[string, any]>) {
      if (!sheet || typeof sheet !== "object") continue;
      if (sheet.dead === true) continue;
      const seen = (Array.isArray(sheet.witnessed) ? sheet.witnessed : [])
        .slice(-2)
        .map((w: any) => String(w?.text || "").trim())
        .filter(Boolean);
      if (!seen.length) continue;
      const persona =
        [sheet.role, sheet.background, sheet.personality]
          .map((x) => String(x || "").trim())
          .filter(Boolean)
          .join("；")
          .slice(0, 120) || "在这部书里出现过的一个人";
      people.push({ name, persona, seen });
    }
    people.sort((a, b) => b.seen.length - a.seen.length);

    /**
     * 玩家自己也要有一条：他要看的是"我这章记下了什么"。
     * 他没在 characterSheets 里（多数独立本没有主角卡），就用正文最后一段当"他看见的"。
     */
    const playerName = String(saga?.playAsName || "").trim();
    if (playerName && !people.some((p) => p.name === playerName)) {
      people.push({
        name: playerName,
        persona: "这本书的主角，玩家扮演；经历用第一人称，像他自己的随身记",
        seen: [String(chapter.content).slice(-600)],
      });
    }
    if (!people.length) return { written: false, reason: "nobody" };

    const config = await getEffectiveConfig();
    const client = createLLMClient(config);
    const answer = await (client as any)
      .chat({
        model: config.writerModel,
        messages: [
          {
            role: "system",
            content: buildExperiencePrompt({
              chapterIndex: chapter.index,
              chapterTitle: chapter.title,
              content: chapter.content,
              people: people.slice(0, 6),
            }),
          },
          { role: "user", content: "写他们各自的经历。" },
        ],
        temperature: 0.7,
        maxTokens: 900,
        role: "writer",
      })
      .catch(() => null);

    const raw = typeof answer?.content === "string" ? answer.content : "";
    const { recorded, dropped } = parseExperiences(raw, people.map((p) => p.name));
    const names = Object.keys(recorded);
    if (!names.length) {
      console.log(`[game/experience] 第 ${chapter.index} 章没人有经历（${JSON.stringify(dropped)}）`);
      return { written: false, reason: "empty" };
    }

    /**
     * 落库前重读：这几十秒里主流程可能刚写过 characterSheets（和写章纲同一个坑）。
     * 只贴自己那几个字段，不整份覆盖。
     */
    const fresh = await prisma.gameSaga.findUnique({
      where: { id: chapter.sagaId },
      select: { characterSheets: true },
    });
    const target = (fresh?.characterSheets as Record<string, any>) || {};
    const round = 0; // 经历的轮次由 witnessed 的最后一条给，拿不到就记 0
    for (const name of names) {
      /**
       * 主角多数时候没有角色卡（独立本从零开局），这里是**空壳**。
       * 空壳也得有 name：少了它，前端按名字取到一张没有名字的卡，
       * 界面上就变成「一张有经历、但不知道是谁的卡」。
       */
      const sheet: any = { ...(target[name] || sheets[name] || {}) };
      if (!sheet.name) sheet.name = name;
      const lastSeen = Array.isArray(sheet.witnessed) ? sheet.witnessed[sheet.witnessed.length - 1] : null;
      target[name] = appendExperience(sheet, {
        round: Number(lastSeen?.round) || round,
        chapter: chapter.index,
        text: recorded[name],
        at: String(lastSeen?.at || "") || undefined,
      });
    }
    // 第 1 期过章提炼：把本章 notable 传音/聊天并入前 3 位 NPC 的 sheet.memory
    try {
      const sessForChat = await prisma.gameSession.findFirst({
        where: { sagaChapterId: chapterId },
        orderBy: { createdAt: "desc" },
        select: { extensions: true },
      });
      const extChat = parseExtensions(sessForChat?.extensions);
      const memos = (extChat.chatMemos || []).filter((m) => m.weight === "notable");
      const npcEvs = extChat.npcEvents || [];
      const chatNpcNames = Array.from(new Set([
        ...memos.map((m) => m.npc),
        ...npcEvs.filter((e) => e.weight === "notable" && (e.kind === "talk" || e.kind === "promise")).flatMap((e) => e.who),
      ])).filter((n) => !!n && n !== playerName && !!target[n]).slice(0, 3);
      for (const npcName of chatNpcNames) {
        const chatLines = [
          ...memos.filter((m) => m.npc === npcName).map((m) => m.fact),
          ...npcEvs.filter((e) => e.weight === "notable" && (e.kind === "talk" || e.kind === "promise") && e.who.includes(npcName)).map((e) => e.line),
        ].slice(-6);
        if (!chatLines.length) continue;
        const sumAns = await (client as any)
          .chat({
            model: config.writerModel,
            messages: [
              {
                role: "user",
                content: buildMemorySummaryPrompt({
                  name: npcName,
                  events: npcEvs,
                  previous: typeof target[npcName]?.memory === "string" ? target[npcName].memory : undefined,
                  chatLines,
                }),
              },
            ],
            temperature: 0.4,
            maxTokens: 200,
            role: "writer",
          })
          .catch(() => null);
        const memText = cleanMemoryText(typeof sumAns?.content === "string" ? sumAns.content : "");
        if (memText) {
          target[npcName] = { ...(target[npcName] || { name: npcName }), memory: memText };
        }
      }
    } catch { /* 聊天记忆提炼失败不影响本章经历 */ }
    await prisma.gameSaga.update({
      where: { id: chapter.sagaId },
      data: { characterSheets: target as any },
    });
    console.log(`[game/experience] 第 ${chapter.index} 章记下 ${names.length} 人的经历：${names.join("、")}`);
    return { written: true, people: names };
  } catch {
    return { written: false, reason: "error" };
  }
}


// ── 新角色自动建卡（2026-11-27）────────────────────────────────────────────
//
// 用户原话：「LLM 自己做出现正文一个新角色（普通 NPC 没必要），其大致角色卡、
// 亲密关系、势力、背景都是有的……不需要专门来这里填充角色卡。」
//
// 判据分两层：
//   ① **谁值得建卡**：有名有姓、且正文给了他一句描述（`worthACard`）；
//   ② **建成什么样**：一次 LLM 调用补一批，字段只补空白。

/**
 * 补齐已有角色卡的头像（2026-12-05 用户令）。
 *
 * 原来自动头像只挂在「本轮新建角色」上，建本时就有的卡永远轮不到；
 * 用户开着 autoAvatar 却看不到图。这里每轮后台扫一遍，最多补 3 张；
 * 纯称号/泛称（将军、小丁、店小二）不画——他们本来就不该有卡。
 */
export async function ensureMissingAvatars(sagaId: string, max = 3): Promise<string[]> {
  try {
    if (!(await autoAvatarEnabled())) return [];
    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true },
    });
    const sheets =
      saga?.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? (saga.characterSheets as Record<string, any>)
        : {};
    const missing = Object.entries(sheets)
      .filter(([name, s]) =>
        !!s && typeof s === "object" && !(s as any).dead && !(s as any).avatarVersion && looksLikePersonName(name)
      )
      .map(([name]) => name)
      .slice(0, max);
    const done: string[] = [];
    for (const name of missing) {
      const r = await generateAvatarFor({ sagaId, name, skipRefine: true }).catch((e) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "生成失败",
      }));
      if (r.ok) done.push(name);
      else console.warn("[auto-avatar] 补画失败", name, (r as any).error);
    }
    return done;
  } catch (e) {
    console.warn("[auto-avatar] 补齐头像失败（不影响正文）", e instanceof Error ? e.message : e);
    return [];
  }
}

export async function ensureSagaCards(
  sagaId: string,
  entities: Array<{ name: string; type?: string; description?: string }>
): Promise<Array<{ name: string; created: boolean }>> {
  const people = peopleFromNarrative(entities);
  if (!people.length) return [];

  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { characterSheets: true, sourceSnapshot: true, projectId: true },
  });
  if (!saga) return [];

  const sheets: Record<string, any> =
    saga.characterSheets && typeof saga.characterSheets === "object"
      ? { ...(saga.characterSheets as Record<string, any>) }
      : {};

  const out: Array<{ name: string; created: boolean }> = [];
  const needFill: Array<{ name: string; hint: string }> = [];

  for (const p of people) {
    if (sheets[p.name]) {
      // 已经有卡：只补空白
      if (emptyFields(sheets[p.name] as any).length) needFill.push(p);
      continue;
    }
    /**
     * 准入这道门以前只挡「玩家点出来的人」，**自动补卡这条路一直在门外面**：
     * 真机（2026-11-28）里「小字」「小的」「那小厮」清掉之后又长回来三次，
     * 每次都是这里直接建壳——`looksLikeDescription` 根本没被问到。
     * 现在所有入口都过同一道门（补扫、NE|、兜底）。
     */
    if (!shouldAdmitCard(p.name, { hasBrief: !!(p.hint && p.hint.trim()) })) continue;
    // 新建：先给一个"壳"（名字 + 正文里那一句，当临时来历）
    sheets[p.name] = {
      name: p.name,
      background: p.hint.slice(0, 200),
      createdAt: new Date().toISOString(),
    };
    out.push({ name: p.name, created: true });
    needFill.push(p);
  }

  // 写壳（先落库，模型失败也不至于查无此人）
  if (out.length) {
    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: { characterSheets: sheets as any },
    });

    /**
     * 新角色自动画一张脸（2026-11-27 用户定）。
     *
     * 开关在设置里（`AppSettings.autoAvatar`），2026-11-29 起**默认开**（用户定）。
     * 串行画：一次并发四张图容易把服务商打回 429，而且玩家也看不出四张同时在画。
     * 失败就算了：这一张没画成，玩家可以在卡上点「重画」。
     */
    void (async () => {
      try {
        if (!(await autoAvatarEnabled())) return;
        for (const r of out) {
          await generateAvatarFor({ sagaId, name: r.name, skipRefine: true }).catch(() => null);
        }
      } catch { /* 自动画头像失败不影响任何东西 */ }
    })();
  }

  /**
   * 老卡也顺带补（2026-11-27 真机）：
   * 只补"这一轮冒出来的人"，会让建本时就有的卡永远停在没有势力/境界的状态——
   * 玩家点开一看还是半张空表。每轮顺手补 3 个字段空的，几轮下来就都齐了。
   */
  if (needFill.length < 5) {
    for (const [n, s] of Object.entries(sheets)) {
      if (needFill.length >= 5) break;
      if (needFill.some((p) => p.name === n)) continue;
      if (!s || typeof s !== "object" || (s as any).dead) continue;
      if (!emptyFields(s as any).length) continue;
      needFill.push({ name: n, hint: "" });
    }
  }

  if (!needFill.length) return out;

  // 世界上下文：项目梗概优先，没有就用快照里的书名 + 总纲
  let synopsis = "";
  let globalPrompt = "";
  if (saga.projectId) {
    const proj = await prisma.project
      .findUnique({ where: { id: saga.projectId }, select: { synopsis: true, globalPrompt: true } })
      .catch(() => null);
    synopsis = (proj?.synopsis || "").slice(0, 500);
    globalPrompt = (proj?.globalPrompt || "").slice(0, 800);
  }
  if (!synopsis && saga.sourceSnapshot) {
    try {
      const snap = JSON.parse(saga.sourceSnapshot);
      synopsis = [snap?.bookName, snap?.synopsis].filter(Boolean).join(" · ").slice(0, 500);
    } catch { /* 坏快照就当没有 */ }
  }

  const config = await getEffectiveConfig();
  const client = createLLMClient(config);
  const raw = await (client as any)
    .chat({
      model: config.writerModel,
      messages: [
        {
          role: "system",
          content: "你是专业小说角色设计师。只输出 JSON 数组，不要任何解释。内容原创、贴合给定世界观、每条都短。",
        },
        { role: "user", content: buildBatchPrompt({ people: needFill, synopsis, globalPrompt }) },
      ],
      temperature: 0.7,
      maxTokens: 1600,
    })
    .catch(() => null);

  const text = typeof (raw as any)?.content === "string" ? (raw as any).content : "";
  const byName = indexBatch(text, needFill.map((p) => p.name));
  if (!Object.keys(byName).length) return out;

  for (const p of needFill) {
    const filled = byName[p.name];
    if (!filled) continue;
    const cur = sheets[p.name] || { name: p.name };
    // 壳里的 background 是正文那句临时描述——补上真的来历就该换掉它
    const isPlaceholder = String(cur.background || "").trim() === p.hint.trim().slice(0, 200);
    const base = isPlaceholder ? { ...cur, background: "" } : cur;
    sheets[p.name] = mergeFilled(base as any, pickFilled(filled, emptyFields(base as any)));
  }

  await prisma.gameSaga.update({
    where: { id: sagaId },
    data: { characterSheets: sheets as any },
  });
  return out;
}

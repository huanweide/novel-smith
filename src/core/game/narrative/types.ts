/**
 * 游戏本 · 叙事账本类型（移植自小说模式，2026-11-14）
 *
 * 「能抄的直接抄、不自己做」——字段名刻意与小说系统对齐，这样
 * `computeStorylineProgress` / `groupStorylinesByMain` / `buildCausalChain` /
 * `completeStorylineElements` / `computePlotEventAdoptions` 可以**直接复用**，
 * 不产生第二份真相。
 *
 * 抄自：prisma/schema.prisma（Storyline / StorylineEvent / PendingCommitment / LorebookEntry）
 *      src/core/storyline/complete.ts、src/lib/storyline-progress.ts
 * 详见 docs/internal/游戏本叙事系统移植-决策表.md
 *
 * 三条铁律（与游戏本自由度一致）：
 *   1. 不写「世界常识」——这里只有记录结构，没有任何「什么时候能做什么」的判定；
 *   2. 不预设结局——`ending` 永远不自动填；
 *   3. 不造主线任务——故事线由**已发生的事**长出来，玩家也可手动加。
 */

import type { WorldCategory } from "@/lib/world-category-classifier";

// ─── 故事线 ────────────────────────────────────────────────────

export type SagaLineType = "main" | "side";
/** 统一漂移：不抄小说系统里定义了却全链路未用的 paused，也不抄历史残留的 thread */
export type SagaLineStatus = "active" | "completed" | "abandoned";
/**
 * 明线 / 暗线（2026-11-29 用户：「支线不一定与主角有关……可能是暗线，
 * 只会默默出结果，可能主角一直不知道」）。
 *
 *   open   明线：玩家在「故事」页看得见
 *   hidden 暗线：主角不知道，**只有上帝/GM 视角**能看见（和 secretLedger 同一条规矩）
 *
 * 可选字段：老存档没有它，归一化时按 open 补——不写迁移。
 */
export type SagaLineVisibility = "open" | "hidden";
/** 这条线是谁开的：引擎自然长出 / 玩家自己开 / AI 出草稿后确认 / NPC 过日子长出 */
export type SagaLineOrigin = "auto" | "player" | "ai" | "npc";

/**
 * 线的走法（2026-11-29 用户在工作台可选）。
 *
 * 用户原话：「在工作台，可选择倾向，多线交汇（倾向于自我开展多线并行，暗线等），
 * 慢节奏（少线，多支线），核心主线（沿着主线推进，合理构造支线）」。
 *
 * 它**不是**叙事判据，只是「线长得多快」的一个参数：
 *   weave 每条线更容易开（同一主题两轮就成线），也更愿意开与主角无关的暗线；
 *   slow  门槛最高，只开旁线，宁可把事都挂在已有线上；
 *   core  门槛居中，优先往自动主线「眼前这条路」上挂，只有明显与它无关才开旁线。
 *
 * 默认 core：先把故事讲清楚，热闹是玩家主动选的，不是默认塞给他的。
 */
export type SagaLineStyle = "weave" | "slow" | "core";

/** 发展脉络的一条节拍：**还没发生**的规划，不参与进度计算 */
export interface SagaLineBeat {
  title: string;
  content?: string;
}

/** 抄 StorylineEvent.kind：里程碑 / 普通事件 / 线索集（CLUE 不进时间轴因果链） */
export type SagaEventKind = "MILESTONE" | "EVENT" | "CLUE";

/** 抄 StorylineEvent.role：剧情推进点 / 卡点阻碍 / 分支选择点 */
export type SagaNarrativeRole = "advance" | "probe" | "vote";

export interface SagaLineEvent {
  id: string;
  kind: SagaEventKind;
  /** CLUE 的归类标签；MILESTONE 存阶段名 */
  tag: string;
  title: string;
  content: string;
  /** 浮点时间轴，抄 StorylineEvent.position（不绑章节号） */
  position: number;
  role?: SagaNarrativeRole;
  round: number;
  /** 抄 StorylineEvent.sourceRefs；computePlotEventAdoptions 靠它去重 */
  sourceRefs: Array<{ type: string; ref: string }>;
}

export interface SagaStoryline {
  id: string;
  type: SagaLineType;
  /** 支线挂主线，主线为 null（抄 Storyline.parentId） */
  parentId?: string | null;
  title: string;
  description: string;
  status: SagaLineStatus;
  order: number;
  /**
   * 主线三要素 origin/process/result；支线七要素 desire…ending。
   * 名字必须叫 sevenElements —— computeStorylineProgress 按这个键读。
   */
  sevenElements: Record<string, string>;
  events: SagaLineEvent[];
  createdRound: number;
  updatedRound: number;
  /** 最近一次有实质推进的 0 基章序；旧档没有时由事件或当前章兜底。 */
  lastAdvancedChapter?: number;
  /** 明线/暗线（可选：老存档归一化时补 open） */
  visibility?: SagaLineVisibility;
  /** 来源（可选）：auto 引擎自然生长 / player 玩家开 / ai 草稿确认 / npc 他过日子长出 */
  origin?: SagaLineOrigin;
  /**
   * 涉及人物（专名，≤8）。起线时由 LLM 给，之后引擎从真实事件里补——
   * 用户要的是「这条线牵扯到谁」，不是再读一遍正文。
   */
  cast?: string[];
  /**
   * 发展脉络（2026-11-29）：**还没发生**的规划节拍，3-6 条。
   *
   * 为什么不塞进 events：events 是「已经发生」，参与进度、因果链、跨章编年；
   * 把规划混进去会让进度虚高、让 AI 以为那件事已经写过了。
   * beats 只做两件事：工作台上给玩家看「这条线打算怎么走」，以及注入提示词当走向参考。
   * 铁律照旧——**不写结局**。
   */
  beats?: SagaLineBeat[];
}

// ─── 伏笔（PendingCommitment 五状态机）─────────────────────────

export type SagaCommitmentStatus =
  | "pending"
  | "detected"
  | "partially_fulfilled"
  | "fulfilled"
  | "voided";

/** 抄 PendingCommitment.statusHistory 的审计链：能看到「什么时候、因为什么」 */
export interface SagaStatusHistoryEntry {
  from: SagaCommitmentStatus | "none";
  to: SagaCommitmentStatus;
  trigger: string;
  round: number;
  details: string;
}

export interface SagaCommitment {
  id: string;
  description: string;
  /** causality=由因果种子自动登记（协同点）；player/ai/import 为其它来源 */
  source: "causality" | "player" | "ai" | "import";
  priority: "high" | "medium" | "low";
  status: SagaCommitmentStatus;
  /** fulfillmentRatio：0 / 0.5 / 1 */
  ratio: number;
  /** 闭环条件：命中任一即视为兑现 */
  closureConditions: string[];
  entityIds: string[];
  statusHistory: SagaStatusHistoryEntry[];
  plantedRound: number;
  detectedRound?: number;
  fulfilledRound?: number;
  voidedRound?: number;
  voidReason?: string;
  /** 兑现时的正文片段 */
  snippet?: string;
  /** 后续发展思路（写作参考，可手填） */
  developmentHint?: string;
  /** 协同：这条伏笔来自哪颗因果种子；兑现时反查销账 */
  linkedSeedId?: string;
  /**
   * 归到哪条故事线（2026-11-29）。
   * 与 CausalitySeed.lineId 同源：种子种下时就带过来，手动埋的伏笔也可以直接指定。
   * 提示词据此按线分组——「这条线还欠着什么」，模型才知道该在哪条线上还。
   */
  lineId?: string;
}

// ─── 世界卡（LorebookEntry 15 类）───────────────────────────────

export interface SagaWorldCard {
  id: string;
  title: string;
  category: WorldCategory;
  keys: string[];
  content: string;
  /** 注入深度 0-4；depth<=2 常驻，>=3 关键词触发 */
  depth: number;
  enabled: boolean;
  /** 自动登记默认待审；玩家确认后才进提示词（抄 WorldPanel 的审批闸门） */
  reviewStatus: "pending" | "approved";
  createdRound: number;
  source: "entity" | "item" | "title" | "player" | "import";

  // ── 物品词条（2026-11-30）：只对 category === "item" 有意义 ──────────────
  /**
   * 身份线。**名字可以变，它不变**——「裹布的剑」露出真容是「神龙剑」时，
   * 靠它认出这是同一件东西，词条就地覆盖而不是多出一条。
   */
  itemId?: string;
  /** 旧名与俗称（改名时自动累积）。检索同时认 title / aliases / keys，换名不失忆 */
  aliases?: string[];
  /**
   * 外观五要素（LLM 自我填充，也可以玩家改）。
   * 可空——先建词条、外观后补是常态：曹操的神锋剑一开始没人见过它长什么样。
   */
  appearance?: {
    form?: string;
    material?: string;
    look?: string;
    marks?: string;
    state?: string;
  };
  /** 关键物品（有异能/任务目标/会升级）：自动画外观图；普通物品等玩家点 */
  vital?: boolean;
  /** 生图版本：改名或换外观时 +1，前端据此失效缓存（同角色卡 avatarVersion） */
  avatarVersion?: number;
  /** 第 6 期：物品气运与禁忌（玩家真正获得时由物品卡判定产生） */
  aura?: string;
  /** 玩家手写的生图提示词（同角色卡 avatarPrompt） */
  avatarPrompt?: string;
}

// ─── 世界线（一本游戏本 = 一条世界线；跨章编年时间轴）───────────

/**
 * 世界编年史事件（2026-12-06）。
 * agoYears=300 表示“距今约三百年”；agoYears=0 表示当前时间线。
 * 与按章保存的 SagaChronicleEntry 分工：这里可记录开场前的古代史，也可收录当前大事。
 */
export interface SagaHistoryEvent {
  id: string;
  title: string;
  detail: string;
  /** 距当前故事时间的年数，0=现在；未知时用 null，并退回章号/游戏日排序。 */
  agoYears: number | null;
  /** 可选的绝对纪年，如“太初三年”；没有就不硬编。 */
  era?: string;
  category: "main" | "world" | "character" | "family" | "other";
  importance: "major" | "normal";
  chapterIndex?: number;
  day?: number;
  lineId?: string;
  commitmentId?: string;
  participants: string[];
  source: "player" | "ai" | "chapter" | "family" | "world";
  sourceRef?: string;
  /** 章节自动索引的短摘要；完整章纲仍在章节表里。 */
  chapterSummary?: string;
  /** 本章分轮大事；同一轮重放更新同一条，不覆盖前几轮。 */
  chapterBeats?: Array<{ round: number; text: string }>;
  createdAt: number;
  updatedAt: number;
}

/** 剧情推进 Agent 的当前判断；是建议，不是已经发生的事实。 */
export interface StoryDirectorAdvice {
  summary: string;
  pace: "slow" | "steady" | "push";
  mainLineId?: string;
  nextMove: string;
  /** 建议在本轮/近两章回应的伏笔，不自动销账。 */
  focusCommitmentIds: string[];
  avoid: string[];
  generatedAt: number;
  source: "rules" | "ai";
}

export interface SagaChronicleEntry {
  id: string;
  /** 0-based 章序 */
  chapterIndex: number;
  chapterTitle: string;
  /** 书中世界时间标记（抄 StoryNode.worldTime） */
  worldTime?: string;
  /** 代表句（抄 buildTimelineDigest 的「第N章《标题》：代表句」） */
  summary: string;
  keyEvents: string[];
  createdRound: number;
}

// ─── 家室与子嗣（2026-12-06）──────────────────────────────────

export type FamilyStage = "child" | "youth" | "adult";

export interface FamilyAttempt {
  id: string;
  parents: [string, string];
  mother: string;
  round: number;
  day: number;
  checkAfterRound: number;
  status: "pending" | "conceived" | "none";
}

export interface Pregnancy {
  id: string;
  mother: string;
  parents: [string, string];
  conceivedDay: number;
  dueDay: number;
  status: "active" | "born";
}

export interface FamilyChild {
  id: string;
  /** 出生后、起名前为空；确认名字后才创建人物卡。 */
  name: string | null;
  parents: [string, string];
  mother: string;
  sex: "男" | "女";
  birthDay: number;
  birthChapter: number;
  birthRound: number;
  age: number;
  stage: FamilyStage;
  named: boolean;
  cardCreated: boolean;
  omen?: boolean;
  /** 三章停滞保底额外加的岁；与游戏日折算分开，避免重复计算。 */
  bonusYears?: number;
}

export interface FamilyEvent {
  id: string;
  type: "attempt" | "pregnancy" | "birth" | "naming" | "stage" | "year" | "companion";
  day: number;
  chapter: number;
  round: number;
  text: string;
  childId?: string;
  /** 架空纪年/年份；无法从正文确认时留空，不拿游戏日硬套。 */
  year?: number;
  /** 年度大事的标题；与 text 分工：标题短，正文是具体发生的事。 */
  title?: string;
}

/**
 * 年龄时钟：真实游戏日、明确跨年与“三章无时间变化”保底共用一份进度。
 * 所有字段都只增不减，防止回合重放、章节重开或手动刷新重复长岁。
 */
export interface FamilyTimeState {
  /** 已结算到的游戏日。 */
  day: number;
  /** 已由正文明确结算的年份跨度（不是当前架空年号）。 */
  elapsedYears: number;
  /** 最近一次检测到时间变化的章序（1-based）。 */
  lastChangeChapter: number;
  /** 最近一次保底长岁的章序；同一章只结算一次。 */
  lastFallbackChapter: number;
  /** 已执行过保底的连续章数锚点，避免重放同一章重复计数。 */
  lastObservedChapter: number;
  /** 上一次观察时的游戏日，用来判断本章是否真的没有时间推进。 */
  observedDay: number;
  /** 已记录的最大章序；旧档首次接入时从当前章开始，不追溯补发年龄。 */
  initialized: boolean;
  /** 每个正文结算点已入账的年数；重放只补差额，键如 turn:3:8。 */
  yearJumps: Record<string, number>;
}

export interface FamilySettings {
  pregnancyDays: number;
  conceptionChance: number;
  conceptionCheckRounds: number;
  autoAgeEnabled: boolean;
  autoBirthEnabled: boolean;
  autoAvatarEnabled: boolean;
}

export interface FamilyLedger {
  version: 1;
  attempts: FamilyAttempt[];
  pregnancies: Pregnancy[];
  children: FamilyChild[];
  events: FamilyEvent[];
  settings: FamilySettings;
  /** 年龄与章节停滞保底的进度；旧档读取时补默认值。 */
  time: FamilyTimeState;
}

// ─── 账本 ──────────────────────────────────────────────────────

export interface NarrativeLedger {
  version: 1;
  storylines: SagaStoryline[];
  commitments: SagaCommitment[];
  worldCards: SagaWorldCard[];
  chronicle: SagaChronicleEntry[];
  /** 跨时代世界编年史；旧账本没有时为空。 */
  history?: SagaHistoryEvent[];
  /** 剧情推进 Agent 最近一次建议。 */
  director?: StoryDirectorAdvice;
  updatedRound: number;
  /** 上一轮算出的 6 阶段 key，用来判断「是否跨阶段」才弹浮体（不额外建列） */
  stageKey?: string;
  /** 家室/孕育/年龄；旧账本没有这个键，按需创建。 */
  family?: FamilyLedger;
}

/**
 * 提示词预算封顶（不是数据库限制）：超出时保留较新 / 未收束的。
 *
 * worldCards 从 60 提到 400（2026-11-28）：世界卡不再是"游玩中随手登记的几条"，
 * 而是**作者已写好的整个素材池**（世界书条目 + 结构化表格行整库继承）。
 * 60 条会把一本写了一百多条设定的书砍掉一半，而且是静默砍——玩家只会觉得"我写的怎么没了"。
 * 池子大不影响 token：一轮最多注入 14 条，选取由 selectByDepthKeys 负责。
 */
export const NARRATIVE_CAPS = {
  /**
   * 从 12 提到 30（2026-11-29）：线开始「自己长」之后，一个中局本子
   * 有十几条线是常态（NPC 各一条暗线 + 玩家开的 + 引擎长出来的）。
   * 12 会把刚长出来的线挤掉，甚至砍掉自动主线「眼前这条路」。
   * 淘汰规则见 ledger.trimStorylines：自动主线永不被砍，玩家线优先于引擎线。
   */
  storylines: 30,
  eventsPerLine: 60,
  commitments: 40,
  worldCards: 400,
  chronicle: 30,
} as const;

/**
 * 信封：`saga.causality` 从「裸数组」升级成可容纳叙事账本的对象。
 * 老存档（裸数组）与 session 三件套 `{causality,declaredFacts,goals}` 都照旧可读——
 * `parseExtensions` 只读 causality 键、忽略未知键，天然兼容。
 */
export interface SagaNarrativeEnvelope {
  causality: unknown[];
  narrative: NarrativeLedger;
  [key: string]: unknown;
}

/** 15 类世界卡的纸本中文栏目名（抄 worldPanelData.WORLD_MODULES，不 import 组件层、不带 emoji） */
export const WORLD_MODULE_LABELS: Record<WorldCategory, string> = {
  geography: "地理地图",
  faction: "势力阵营",
  item: "物品列表",
  magic_system: "力量体系",
  technique: "功法体系",
  creature: "生物种族",
  culture: "文化风俗",
  history: "历史背景",
  law: "规则法则",
  currency: "货币体系",
  character_relationship: "角色关系",
  custom: "特殊设定",
  fate_system: "命运体系",
  physics: "物理列表",
  public_system: "公开体制",
};

/** 注入深度中文（抄 worldPanelData.DEPTH_LABEL） */
export const DEPTH_LABEL: Record<number, string> = {
  0: "常驻·强效",
  1: "常驻·指令上",
  2: "常驻·系统",
  3: "触发·默认",
  4: "触发·深层",
};

/** 伏笔五状态中文（抄 foreshadowing/list 的分组口径） */
export const COMMITMENT_STATUS_LABEL: Record<SagaCommitmentStatus, string> = {
  pending: "已埋未收",
  detected: "已察觉",
  partially_fulfilled: "部分收",
  fulfilled: "已收",
  voided: "已作废",
};

/** 故事线类型/状态中文（抄 StorylineWorkbench 下拉） */
// 2026-11-29：「支线」改称「旁线」——用户说「故事线不是真正主线支线」，
// 这两个字读起来像在派任务；"旁"只是位置，不是等级。
export const LINE_TYPE_LABEL: Record<SagaLineType, string> = { main: "主线", side: "旁线" };
export const LINE_STATUS_LABEL: Record<SagaLineStatus, string> = {
  active: "活跃中",
  completed: "已完结",
  abandoned: "已废弃",
};

/** 三种走法的中文与一句说明（工作台三选一，选了立刻生效） */
export const LINE_STYLE_LABEL: Record<SagaLineStyle, string> = {
  weave: "多线交汇",
  slow: "慢节奏",
  core: "核心主线",
};
export const LINE_STYLE_HINT: Record<SagaLineStyle, string> = {
  weave: "多线并行，允许暗线，同时推进多条故事",
  slow: "少开新线，已有线索慢速推进",
  core: "沿主线推进，仅当内容明显无关时另开旁线",
};

/** 事件类别中文（抄 StorylineWorkbench 时间轴兜底标题） */
export const EVENT_KIND_LABEL: Record<SagaEventKind, string> = {
  MILESTONE: "里程碑",
  EVENT: "事件",
  CLUE: "线索",
};

/** 叙事角色中文（抄 outline-context 的 [推进点]/[卡点]/[分支选择点]） */
export const NARRATIVE_ROLE_LABEL: Record<SagaNarrativeRole, string> = {
  advance: "推进点",
  probe: "卡点",
  vote: "分支",
};

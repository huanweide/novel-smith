/**
 * 工作区共享数据结构（最底层纯类型，零运行时依赖）
 *
 * 为什么单独一层（2026-11-29）：
 * 这些 interface 原先住在 `src/components/workspace/types.ts`，于是出现
 * 「领域层向 UI 层借类型」——`core/workspace-derive.ts` 与 `lib/character-filter.ts`
 * 都 import 了 `@/components/workspace/types`。编译期不报错（`import type` 会被擦除），
 * 但依赖图上是反的：底层认识上层，等于把 UI 目录变成了必须存在的公共契约。
 *
 * 判据（可复用到任何项目）：**类型没有依赖，就该住在最底层**；
 * 一旦它放在上层，所有下层都会向上伸手，那层就拆不掉了。
 *
 * 本文件只允许零依赖：不 import 任何模块。需要运行时函数（如 categoryLabel）
 * 就留在原处，不要为了"看起来整齐"把有依赖的东西塞进纯类型层。
 */

export interface ProjectData {
  id: string;
  name: string;
  genre: string[];
  synopsis: string;
  toneKeywords: string[];
  characters: CharacterData[];
  lorebookEntries: LorebookData[];
  storyNodes: StoryNodeData[];
  storylines?: StorylineData[];
  styleCard?: {
    styleDescription?: string;
    povType?: string;
    narrativeDistance?: string;
    dialogueRatio?: number;
    descriptionRatio?: number;
    actionRatio?: number;
    innerThoughtRatio?: number;
    tonalMarkers?: Record<string, number>;
    lexicalFeatures?: Record<string, number>;
    avgSentenceLength?: number;
  } | null;
  /** 探讨模式布置配置（结构化保存，含 plotStructure/forceOriginalNames/autoGenerateStoryline 等） */
  buildConfig?: Record<string, unknown> | null;
  /** 确认流程：整本交付完成时间戳（null=未整体确认交付） */
  confirmedAt: string | null;
  /** Round3：智能审阅（auto-confirm）开关，默认开 */
  autoConfirmEnabled?: boolean;
  /** v1.1.0：全书智能交付自动执行开关，默认开 */
  autoDeliverEnabled?: boolean;
  /** v1.8.23：摘要大纲——项目级聚合（时间线 + 故事线），被写作/章纲上下文读取 */
  timelineDigest?: string;
  storylineDigest?: string;
}

export interface CharacterData {
  id: string;
  name: string;
  aliases?: string[];
  role: string;
  age: string;
  gender: string;
  appearance?: Record<string, unknown>;
  personality: string[] | Record<string, unknown>;
  background?: string;
  storyLine?: string;
  abilities?: string[];
  hiddenMotives?: string[];
  relationships?: Record<string, unknown>[];
  dialogueStyle?: Record<string, unknown>;
  timeline?: { age: number; event: string; era: string }[];
  arcProgress?: string;
  currentStatus: string;
  tags?: string[];
  reviewStatus?: string; // 自动填表待审：pending=待确认 approved=已确认（v1.6.24 审批闭环）
  /** 立绘版本号（2026-11-29）：0 = 没画过；>0 时前端用它做图片缓存失效 */
  avatarVersion?: number;
}

export interface LorebookData {
  id: string;
  title: string;
  category: string;
  keys: string[];
  content: string;
  enabled: boolean;
  depth: number;   // 注入深度 0-4（酒馆 depth 迁移）
  reviewStatus?: string; // 自动填表待审：pending=待确认 approved=已确认
}

export interface StoryNodeData {
  id: string;
  title: string;
  type: string;
  status: string;
  outline: string | null;
  content: string | null;
  wordCount: number;
  order: number;
  parentId: string | null;
  activeCharacters: string[];
  // FE-N8 乐观锁版本号：每次成功保存 +1，保存时携带以检测并发冲突
  editVersion: number;
  // FE-N6 时间线：书中世界时间标记（自由文本），用于按时间轴排序视图
  worldTime: string | null;
  // v2.9.0：写作质量分（0–100）。经 /api/generate/audit/book POST persist 回写 StoryNode.qualityScore；null=未体检
  qualityScore?: number | null;
  // v3.1.68：本地过审自检分（AI痕迹指数 0–100，越高越像 AI 写的）。经「过审自检」面板保存回写 StoryNode.humanizeScore；null=未自检
  humanizeScore?: number | null;
}

export interface StorylineData {
  id: string; projectId: string;
  type: "main" | "side" | "thread"; parentId?: string | null;
  title: string; order: number; status: string; description: string;
  desire: string; obstacle: string; action: string; result: string;
  twist: string; turn: string; ending: string;
  chapterBindings: { element: string; chapterId: string; note: string }[];
}

export interface ReviewIssue {
  type: string;
  severity: string;
  description: string;
  location?: string | null;
  suggestion?: string | null;
}

/**
 * SSE 流式事件（传输协议）。
 *
 * 注意：这个 interface 有 60 多个可选字段，是「所有事件塞一个壳」的历史产物。
 * 2026-11-29 整理时**没有拆**它——拆成判别联合要改 100+ 处生产与消费点，
 * 而收益只是类型更漂亮。这里只做搬迁，不改形状。
 * 拆它的前置条件：先有事件名 → 载荷的注册表，再逐类收窄。
 */
export interface SSEEvent {
  type: string;
  content: string;
  severity?: string;
  code?: string;
  hint?: string;
  passed?: boolean;
  issues?: ReviewIssue[];
  usage?: { completionTokens: number; totalTokens: number };
  nodeId?: string;
  status?: string;
  // 本地蒸馏事件
  stats?: { totalElapsedMs: number; entityCount: number; stateChangeCount: number; foreshadowCount: number; consistencyIssueCount: number };
  stateChanges?: Array<{ type: string; description: string }>;
  foreshadowEvents?: Array<{ type: string; description: string }>;
  consistencyIssues?: Array<{ type: string; description: string; severity: string }>;
  newEntities?: Array<{ name: string; type: string; confidence: number }>;
  // 伏笔更新
  created?: string[];
  updated?: string[];
  // 实体自动创建
  skipped?: string;
  matches?: Array<{ word: string; locations: string[] }>;
  totalMatches?: number;
  // 废词扫描 v3
  qualityScore?: number;
  fuzzyDensity?: number;
  bySeverity?: Record<string, number>;
  byCategory?: Record<string, number>;
  // R5 流式实时演算 / R4' 自优化决策（后端 SSE 下发）
  wordCount?: number;
  paragraphCount?: number;
  dialogueRatio?: number;
  longParagraphRatio?: number;
  factHits?: number;
  factMisses?: string[];
  forbiddenHits?: number;
  pacingHint?: string;
  reasons?: string[];
  temperature?: number;
  memoryBudget?: number;
  authorOverride?: boolean;
  // 逻辑自查
  summary?: string;
  // 宝宝流自动填表
  ok?: boolean;
  operations?: number;
  applied?: number;
  error?: string;
  // 宝宝流记忆召回列表
  items?: Array<{ source: string; title: string; content: string }>;
  // #124：精修预算上限提醒
  kind?: string;
  ceiling?: number;
  existingLen?: number;
  requested?: number;
  budgetCapped?: boolean;
  budgetCeiling?: number;
  newLen?: number;
  mode?: string;
}

"use client";

/**
 * 游戏本详情（F6 跑团化 P0-1a + 两段式骰子 + 完整游戏面板）
 * 章节体系（一章一局）+ 游戏循环（流式开场 / 选项 / 行动 / 收束归档）。
 * 骰子两段式：对抗行动先掷骰（悬浮动画+可重骰），点「继续」才生成叙事——动画不阻塞页面操作。
 *
 * 面板移植（与旧游戏模式同源引擎，数据来自同一套 GameSession）：
 * - 左栏：情节进度（轮次）/ 角色 / 势力
 * - 右栏：正文进度 / 背包（四类分组+新物品高亮+音效+使用装备）/ 世界（世界观+世界书+章纲）
 * - 及时演算：token 流中 NE|/CI| 标记实时解析，发现/物品变动即时上屏（不再等轮末）
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icons";
import { CharacterSheetPanel } from "@/components/game/saga/CharacterSheetPanel";
import { GameAssistantPanel } from "@/components/game/saga/GameAssistantPanel";
import { FreedomSection } from "@/components/game/saga/FreedomSection";
import { FreedomGoals } from "@/components/game/saga/FreedomGoals";
import { FamilyPanel } from "@/components/game/saga/FamilyPanel";
import type { FamilyChild } from "@/core/game/narrative/types";
import { DEFAULT_EXTENDED, EXTENDED_SLOT_COUNT, type ExtendedAction } from "@/core/game/verbs";
import { PersonPanel } from "@/components/game/saga/PersonPanel";
import { BattleStage } from "@/components/game/saga/BattleStage";
import type { BattleRecord } from "@/core/game/battle-types";
import { detectAutoBattle } from "@/core/game/battle-auto";
import { RollTracePanel } from "@/components/game/saga/RollTracePanel";
import { ChatCenter } from "@/components/game/saga/ChatCenter";
import { SocialPanel } from "@/components/game/saga/SocialPanel";
import { VoicePromptPanel } from "@/components/game/saga/VoicePromptPanel";
import { GameStylePanel } from "@/components/game/saga/GameStylePanel";
import { StoryWorkbench } from "@/components/game/saga/StoryWorkbench";
import { CausalityDrawerPanel } from "@/components/game/saga/CausalityDrawerPanel";
import { WorldWorkbench } from "@/components/game/saga/WorldWorkbench";
import type { WorldCategory } from "@/lib/world-category-classifier";
import { resolveClickTarget } from "@/core/game/card-target";
import { parseDiscovery, staggerDelays, type DiscoveryKind } from "@/core/game/discovery-view";
import { NameGlyph, Figure } from "@/components/game/NameGlyph";
import { checkActionInput, shouldSendOnKey } from "@/core/game/action-input";
import { SagaMapPanel } from "@/components/game/saga/SagaMapPanel";
import { ChapterRecapCard, type ChapterRecapData } from "@/components/game/saga/ChapterRecapCard";
import { ImportWizard } from "@/components/editor/ImportWizard";
import { ChapterExportCompare } from "@/components/game/saga/ChapterExportCompare";
import { Button } from "@/components/ui/button";
import { LoadingDots } from "@/components/ui/States";
import { Modal } from "@/components/ui/Modal";
import { FloatingLayer } from "@/components/ui/floating-layer";
import { confirmDialog, promptDialog, toastError, toastSuccess, toastInfo, toastSubtle } from "@/components/ui/toast";
// 事件裁决交给检定官（/api/game/roll）：前端只排除「明显不是事件」的日常推进类型。
import { gameAudio } from "@/components/game/saga/game-audio";
import { DiceCubes3D } from "@/components/game/saga/DiceCubes3D";
import { DiceGauge } from "@/components/game/saga/DiceToss";
import { explainRoll } from "@/core/game/roll-explain";
import { applyFrontendItemChanges, isLocalPlayerItem } from "@/core/game/reconcile";
import { shouldEnterCompare } from "@/lib/compare-mode";
import { normalizeClock, type WorldClock } from "@/core/game/world-clock";
import { WorldPushPanel } from "@/components/game/saga/WorldPushPanel";
import { normalizePlaces, type PlaceState } from "@/core/game/place-ledger";
import { isGenericName } from "@/core/game/character-admission";
import { scanRepeatedAddresses, addressBrief } from "@/core/game/semantic-names";
import { resolveSemanticTarget } from "@/core/game/semantic-alias";
import { groupAddresses } from "@/core/game/semantic-identity";
import {
  buildHotspotIndex,
  hotspotNamesByLength,
  HOTSPOT_LABEL,
  type HotspotKind,
} from "@/core/game/hotspot-index";

interface SagaChapter {
  id: string;
  index: number;
  title: string;
  outline: string | null;
  /** 章纲：收束后后台总结的「这一章实际发生了什么」，未写好时为 null */
  digest?: string | null;
  status: string; // active | archived
  wordCount: number;
  sessionId: string | null;
  sessionStatus: string | null;
  sessionRound: number;
  sessionWords: number;
  /** 最后一局的更新时间（进本时按它选"接着玩哪一章"） */
  sessionUpdatedAt?: string | null;
}
interface SagaDetail {
  id: string;
  title: string;
  projectId: string | null;
  sourceBookName: string | null;
  synopsis: string;
  loreEntries: Array<{ title: string; content: string; category?: string; keys?: string[] }>;
  /**
   * 卡名 → 类别（2026-11-30）：账本世界卡的标题与类别，**只有这两样**。
   * 正文里点一个名字，靠它判断该开哪张卡——是势力就开势力卡，不是一律开人物面板。
   */
  /** 世界卡索引（2026-11-30）：标题 / 类别 / 触发词。触发词让「照夜刀」能找到「逆刃刀魂（金手指）」 */
  /**
   * 世界卡索引（2026-11-30）：标题 / 类别 / 触发词 / 物品专用四件。
   * 物品那四件（aliases / avatarVersion / cardId）是给「物品栏显示外观图」用的：
   * 背包里的名字要靠 aliases 对到词条，图片接口要靠 cardId 取文件。
   */
  cardIndex?: Array<{
    title: string;
    category: string;
    keys?: string[];
    aliases?: string[];
    avatarVersion?: number;
    cardId?: string;
  }>;
  /** 热点名候选（P1）：项目/快照全部角色卡名——NE| 漏打时正文人名仍可点 */
  hotspotNames: string[];
  /** 别名定向索引：{name, aliases, background, notes}，只认显式证据，绝不靠字猜 */
  sheetAliases: Array<{ name: string; aliases?: string[]; background?: string; notes?: string }>;
  playAsCharacterId: string | null;
  playAsName: string | null;
  /** 叙事视点：first 第二人称亲历 | third 第三人称小说镜头 | god 群像上帝/GM */
  narrativeMode: string;
  /** 叙事体制（2026-12-01）：true=群像制——无固定主角，playAsName 是可空可换的镜头位 */
  ensemble?: boolean;
  /** 暗线账本：仅上帝/GM 视角返回真相（其他视角为空数组） */
  secretLedger: Array<{ name: string; owner: string; truth: string; round: number }>;
  /** 好感账：{ 人名: { level, reason } }。此前只有 saga-map 在读，界面从不显示 */
  relations?: Record<string, { level: number; reason: string }>;
  /** 主角是否已死（服务端权威，换人闸门） */
  protagonistDead?: boolean;
  rollMode: string;
  rollDifficulty: string;
  /** 世界开关（含章名风格）：目录抽屉那一行「章名 古典/白描/悬念」读它 */
  worldSettings?: {
    allLive?: boolean;
    chaptersPerRound?: number;
    chapterTitleStyle?: "classic" | "plain" | "suspense" | "off";
    /** 线的走法（2026-11-29）：故事线工作台三选一 */
    lineStyle?: "weave" | "slow" | "core";
  };
  /** 角色卡档案是否已填（false 时出发前把「调整角色卡」标出来） */
  hasCharacterSheets?: boolean;
  myVitals?: { hp: number | null; spirit: number | null; injury?: string };
  playAsCandidates: Array<{ id: string | null; name: string; role: string; brief: string }>;
  chapters: SagaChapter[];
}
interface GameOption { index: number; text: string; }
/** 背包物品（与引擎 applyItemChanges 产物同形） */
interface GItem {
  name: string;
  quantity: number;
  category?: string; // consumable | equipment | quest | currency | other
  source?: string;
  owner?: string;
  equipped?: boolean;
  damaged?: boolean; // P1：受损（仍存在，可修复/藏内情）
  /** 第几轮到手（0 = 上一章留存）。章末回顾靠它分出「本程新增」 */
  acquiredRound?: number;
}
/** 场景实体（角色/势力/地点/生物） */
interface GEntity { name: string; type: string; description: string; }
interface TurnRec {
  round: number;
  playerAction: string;
  narrative: string;
  /** 尝试律回执：本轮结算档位（未定＝好感/物品/生死都没动），贴在正文下给玩家看 */
  attemptLabel?: string;
  attemptNote?: string;
  attemptHint?: string;
  /** 探查分层回执：探查力明细 + 「只看表象」口径 */
  inspectBrief?: string;
  /** 系统态字段：只供「世界推演」面板消费，正文一律不渲染 */
  youLines?: string[];
  worldLines?: string[];
  timeLine?: string;
  /**
   * 「与此同时」：本轮世界自己长出来的一件事。
   * **这条是例外，要在正文后渲染**——它不是结算单（获得 / 好感 / 时间），是内容
   * （城南漕帮换了当家人）。即时演算如果只写进侧栏面板，玩家感觉不到世界在动。
   */
  worldBeat?: string[];
}
/** 两段式骰子浮层状态 */
interface DiceState {
  rolling: boolean;
  /**
   * 玩家按停时已经落定的点数（2026-12-11）。
   * 点数在行动发出那一刻就掷好了，按停只是提前揭晓，不能重新掷——
   * 否则「按停」就成了再抽一次，胜负由手速决定。
   */
  earlyD100?: number | null;
  /** 裁决官超时：点数已定、成败未定，给「重新裁决」出口，不让玩家对着空骰盅干等 */
  error?: string;
  result: {
    d100: number;
    label: string;
    successRate: number;
    reasons: string[];
    rerollsLeft: number;
    rerollMax: number;
    /** 裁决官理解的整件事（不是某个中间环节） */
    eventGist?: string;
    /** 这件事的现实阶段：本轮只推进第一段 */
    stages?: string[];
    /** 成败分别意味着什么 */
    stakes?: string;
    note?: string;
  } | null;
}

/** 抽屉标题：每个书脊入口只回答一件事，目录不再混入事件、伏笔或世界。 */
const DRAWER_TITLES = {
  toc: "章 目",
  plot: "事 件",
  causality: "伏 笔",
  freedom: "自 在",
} as const;
type LeftTab = keyof typeof DRAWER_TITLES;
const RIGHT_TABS = [
  { key: "text", label: "正文", icon: "file" },
  { key: "backpack", label: "背包", icon: "backpack" },
  // 「本局」而不是「世界」：设定本身在书脊「世」里改，这里只回答"这一局在讲什么"
  { key: "world", label: "本局", icon: "globe" },
  { key: "map", label: "地图", icon: "map" },
] as const;
/**
 * 阅读设置（第 23 项）：字号 / 行距各三档。
 * 只存本机（localStorage），不写服务端——这是读者的眼睛，不是世界的设定。
 * 值经 CSS 变量 --nv-prose-size / --nv-prose-leading 落到正文容器上，
 * 不在每处 <p> 上写 inline px（否则散、也改不干净）。
 */
const READING_SIZES = [
  { key: "s", label: "小", px: 16 },
  { key: "m", label: "中", px: 18 },
  { key: "l", label: "大", px: 20 },
] as const;
const READING_LEADINGS = [
  { key: "tight", label: "紧", value: 1.75 },
  { key: "normal", label: "中", value: 1.98 },
  { key: "loose", label: "松", value: 2.2 },
] as const;
type ReadingSize = (typeof READING_SIZES)[number]["key"];
type ReadingLeading = (typeof READING_LEADINGS)[number]["key"];
const QUICK_ACTIONS = [
  // 观察要带 inspectChannel（2026-11-27）：探查分层（能看到什么/看不到什么）此前只有
  // 「点人名开卡 → 打量」那条深路会传，最常用的这颗按钮从来不传 —— 于是它永远没有回执。
  { type: "observe", label: "观察", icon: "search", desc: "观察环境/人物", inspectChannel: "observe" as const },
  { type: "dialogue", label: "对话", icon: "message", desc: "与角色交谈" },
  { type: "combat", label: "战斗", icon: "sword", desc: "进入战斗" },
  { type: "explore", label: "探索", icon: "map", desc: "探索新区域" },
  { type: "use_item", label: "使用物品", icon: "backpack", desc: "使用背包物品" },
  { type: "rest", label: "休息", icon: "moon", desc: "休息恢复" },
];
/** 上帝/GM 的导演编排项：点击把半成品编排填进输入框，补一句就发（不直接消耗一轮） */
const GM_ACTIONS = [
  { fill: "【推进时间】时间推进到 ", icon: "hourglass", label: "推进时间", desc: "让时间/局势向前走一段" },
  { fill: "【切换镜头】把镜头切到 ", icon: "eye", label: "切镜头", desc: "把镜头交给另一个人或另一个地方" },
  { fill: "【制造意外】突然发生：", icon: "sparkles", label: "制造意外", desc: "在当下抛出一个变故" },
  { fill: "【旁人视角】与此同时，另一边：", icon: "user", label: "旁人视角", desc: "写此刻别人在做什么" },
  { fill: "【多线并行】两条线同时推进：", icon: "gitBranch", label: "多线并行", desc: "同一轮里推进两条线索" },
];

/**
 * 万物可交互（语义热点）：把叙事中的实体/物品/地名渲染为可点击热点。
 *
 * 2026-11-27 改（用户："物品、人物等不能完美检索区分度"）：
 * 原来所有名字共用一个朱色下划线，人和物长得一样，地点根本没进名单。
 * 现在按类型上色 + 换线型（色与线双编码，不靠颜色一种通道）：
 *   人物 朱/实线 · 地点 黛蓝/虚线 · 物品 赭/点线 · 势力 墨绿/波浪 · 设定 灰/点线。
 */
function renderHotspots(
  text: string,
  index: Map<string, HotspotKind>,
  onPick: (name: string) => void
) {
  if (!text) return null;
  const uniq = hotspotNamesByLength(index);
  if (uniq.length === 0) return text;
  const escaped = uniq.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const parts = text.split(new RegExp(`(${escaped})`, "g"));
  // 同一段里同名只强调第一次（2026-11-27）：真机一个本里「老黄」被标了 57 次，
  // 满屏下划线反而看不出重点。重复出现仍然可点，只是不再画线。
  const seen = new Set<string>();
  return parts.map((p, i) => {
    if (i % 2 !== 1) return <span key={i}>{p}</span>;
    const kind = index.get(p) || "other";
    const first = !seen.has(p);
    seen.add(p);
    return (
      <button
        key={i}
        onClick={() => onPick(p)}
        title={`点击查看「${p}」（${HOTSPOT_LABEL[kind]}）`}
        data-kind={kind}
        className={`game-hotspot game-hotspot-${kind}${first ? "" : " game-hotspot-dim"} mx-px px-0.5 underline underline-offset-[3px] transition-opacity hover:opacity-80`}
      >
        {p}
      </button>
    );
  });
}

/**
 * 流式显示截断：结构区块（===新实体/角色物品变动/暗线===、【情节进度】）都在正文之后，
 * 出现即截断——暗线（TRICK|…）绝不能在流式期闪现给玩家（轮末 parse 只对落库正文生效）。
 */
/** 汉字数字（页码用）：37 → 三十七 */
const CN_DIGIT = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function cnNum(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "〇";
  if (n < 10) return CN_DIGIT[n];
  if (n < 20) return "十" + (n % 10 ? CN_DIGIT[n % 10] : "");
  if (n < 100) return CN_DIGIT[Math.floor(n / 10)] + "十" + (n % 10 ? CN_DIGIT[n % 10] : "");
  return String(n);
}
// 旧「十二时辰 = round % 12」已删：第 1 轮与第 13 轮都显示「子时」，时间会倒流。
// 现在书口显示后端权威的 WorldClock（第 N 日 · 晨/午/暮/夜），见 world-clock.ts。

function hideStructBlocks(raw: string) {
  // 流式显示冻结锚：=== 段头 /【情节进度】/ 全部记账标记（RESULT CAUSE NE CI TRICK REVEAL）。
  // 模型漏写段头、把标记写进正文流时也不再闪现（轮末 parseGameOutput 另做行内截断兜底）。
  const idx = raw.search(/(===|【情节进度|(?:RESULT|CAUSE_DONE|CAUSE|NE|CI|TRICK|REVEAL)\s*\|)/);
  return idx >= 0 ? raw.slice(0, idx) : raw;
}

function SagaDetailInner() {
  const { sagaId } = useParams<{ sagaId: string }>();
  const router = useRouter();

  const [saga, setSaga] = useState<SagaDetail | null>(null);
  // 统一导入入口（2026-12-02）：与小说工作区同一个 ImportWizard，导入后同步进本游戏本。
  const [showImport, setShowImport] = useState(false);
  const [notFound, setNotFound] = useState(false);
  // 轻量游戏循环状态
  const [activeChapter, setActiveChapter] = useState<SagaChapter | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "generating" | "playing">("idle");
  /**
   * 本程会话已收束（2026-12-01）。
   * 后端对已归档的局会回「游戏已结束」——过去这句直接弹 toast，玩家不知道
   * 错在哪、该去哪（错的是话术：结束的是**这一章**，不是这本书）。
   * 现在截获它：置 idle + 顶部横幅（带「去下一章」按钮）。
   * 归档章正常恢复不会置它；只有"界面还以为在玩、后端已经收束"的 desync 才会亮。
   */
  const [sessionEnded, setSessionEnded] = useState(false);
  /** 正在结束本章（AI 写收尾中）—— 用来给按钮单独显示进度，不与普通回合生成混淆 */
  const [endingChapter, setEndingChapter] = useState(false);
  /**
   * 章末回顾（第 19 项）：跑完一章，玩家得知道自己这一程干了什么。
   *
   * 四项数据，全部来自**本程真实产生过的状态**，拿不到就少显示一项，绝不补零不编：
   *   · 轮次/字数 —— 本程轮次 + `end` 返回的 totalWords；
   *   · 新增物品 —— 背包里 `acquiredRound >= 1` 的（0 是上一章留存，不算本程）；
   *   · 关系变化 —— 每轮 SSE 回执里的 `relationChanges`（引擎真入账的增量）累计；
   *   · 大事     —— `extensions.worldEvents` 里 importance=major 且轮次在本程内的。
   */
  const [chapterReview, setChapterReview] = useState<ChapterRecapData | null>(null);
  /**
   * 导出对比（第 20 项）：结束接口把两份正文都给了（originalContent / finalContent），
   * 覆盖是破坏性动作，由玩家在里面落定；决定完再弹回顾卡，两层不叠。
   */
  const [exportCompare, setExportCompare] = useState<null | {
    original: string;
    next: string;
    chapterId: string | null;
    recap: ChapterRecapData;
  }>(null);
  const [exportBusy, setExportBusy] = useState(false);
  /** 回写原正文失败时的说明（停在对比卡上，玩家可改选另一版） */
  const [exportError, setExportError] = useState<string | null>(null);
  /**
   * 本程好感增量账：{ 人名: 累计 delta }。
   * 引擎每轮在 done 事件里回传 `relationChanges`（RelationChange[]，含 delta），
   * 但**不落库逐轮**——刷新就没了。所以这里在内存里累计，刷新后这一项就不显示（宁可少一项）。
   */
  const relationDeltasRef = useRef<Map<string, number>>(new Map());
  const [narrative, setNarrative] = useState("");
  const [streamed, setStreamed] = useState("");
  /**
   * 待定轮（2026-11-26）：玩家一提交行动就立刻渲染「你的选择 + 流式正文」占位块，
   * 不等 done。此前选择只在 done 回调里写进 turns——正文先出现、选择后出现，
   * 两次 DOM 重排导致闪动 + 丢聚焦。占位块与正式 turn 同 id，填充时不跳。
   */
  const [pendingTurn, setPendingTurn] = useState<{ round: number; playerAction: string } | null>(null);
  /**
   * 语义检测到的名字（2026-11-26）：NE| 一到就记下来，Permanent 于本次会话——
   * 即使 entities 在下一轮被后端快照覆盖、或这个人没建卡，正文里的名字仍可点。
   * 上一轮只写 entities，resume/换轮就没了，"老黄老黄点不了"的根因。
   */
  const [detectedNames, setDetectedNames] = useState<string[]>([]);
  const [options, setOptions] = useState<GameOption[]>([]);
  const [customInput, setCustomInput] = useState("");
  // 从地图独立页「前往」回来：目的地（含提示词）填回输入框（2026-12-02）。
  // 发送仍由玩家按回车——回合机器（掷骰/演算/回执）只此一家，不从 URL 里偷偷发。
  // 用完即清 URL：刷新、分享链接都不会再带着这个动作。
  const gotoPrefilledRef = useRef(false);
  useEffect(() => {
    if (gotoPrefilledRef.current) return;
    const gotoText = (new URLSearchParams(window.location.search).get("goto") || "").trim();
    if (!gotoText) return;
    gotoPrefilledRef.current = true;
    setCustomInput(gotoText);
    toastInfo("目的地已填进输入框——要不要补一句怎么去？回车出发");
    window.history.replaceState(null, "", window.location.pathname);
    // 视线跟着去输入栏（2026-12-02 用户令：地图点「前往」回来不许停在页面开头）：
    // 等正文区渲染稳定再定位，聚焦不滚动（scrollIntoView 已把输入框带到中央）
    setTimeout(() => {
      const el = [...document.querySelectorAll("textarea, input")].find(
        (x) => ((x as HTMLInputElement).placeholder || "").includes("决定下一步")
      ) as HTMLInputElement | HTMLTextAreaElement | undefined;
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus({ preventScroll: true });
      }
    }, 700);
  }, []);
  /**
   * 出发前写的「开场方式」（2026-11-27）。
   * 游戏本原先点「开始本章」直接调模型，玩家没有一处能说"我想从哪儿开始"。
   * 这个值会作为 concept 传进 /api/game/start，引擎会把它并进开局的世界书选卡票据。
   */
  const [openingIdea, setOpeningIdea] = useState("");
  /** 被判定层拦下：在左栏说清楚，不进正文（拒绝写成剧情最难看） */
  const [blocked, setBlocked] = useState<{ reason: string; alternatives: string[] } | null>(null);
  const [chapterTitle, setChapterTitle] = useState("");
  /** 世界改名（2026-11-26）：就地编辑 saga.title，PATCH 后端已支持。 */
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const saveTitle = async () => {
    const next = titleDraft.trim();
    if (!next || next === saga?.title) { setEditingTitle(false); return; }
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      if (!res.ok) throw new Error("改名失败");
      await load();
      setEditingTitle(false);
      toastSuccess(`世界已改名：${next}`);
    } catch (e: any) { toastError(e.message || "改名失败"); }
  };
  const [chapterOutline, setChapterOutline] = useState("");
  const [showNewChapter, setShowNewChapter] = useState(false);
  // 骰子结果卡（跑团模式，P0-4 + 检定官明细）
  const [rollInfo, setRollInfo] = useState<{ d100: number; label: string; successRate?: number; reasons?: string[] } | null>(null);
  const [showRollTrace, setShowRollTrace] = useState(false);
  // 两段式骰子浮层（悬浮动画 + 重骰 + 继续）
  const [dice, setDice] = useState<DiceState | null>(null);
  /** 声音关闭提示：一次会话只提一次 */
  const mutedHintRef = useRef(false);
  /** 3000 字自动收尾：记已收尾过的章节 id，同一章只触发一次 */
  const autoEndRef = useRef<string | null>(null);
  /** 超字数提示：同一章只提醒一次，给玩家「为什么马上要收尾」的迹象 */
  const endHintRef = useRef<string | null>(null);
  const prevModalOpenRef = useRef(false);
  // ── 战斗 / 切磋模块（2026-12-05）：独立于正文流，结束后以卡片接在正文最后 ──
  const [battles, setBattles] = useState<BattleRecord[]>([]);
  const [activeBattle, setActiveBattle] = useState<BattleRecord | null>(null);
  const activeBattleRef = useRef<BattleRecord | null>(null);
  const autoBattleRoundsRef = useRef<Set<number>>(new Set());
  useEffect(() => { activeBattleRef.current = activeBattle; }, [activeBattle]);
  const loadBattles = useCallback(async () => {
    try {
      const r = await fetch(`/api/game/battle?sagaId=${encodeURIComponent(sagaId)}`);
      const d = await r.json().catch(() => ({}));
      if (Array.isArray(d.battles)) {
        // 最新在前：「战录」打开最近一场，正文末尾的卡片也是新战斗靠前
        const rows = (d.battles as BattleRecord[]).slice().sort((a, b) => String(b.createdAt || "") .localeCompare(String(a.createdAt || "")));
        setBattles(rows);
      }
    } catch { /* 战斗记录读不到不影响正文 */ }
  }, [sagaId]);
  useEffect(() => { void loadBattles(); }, [loadBattles]);
  const startBattle = async (rightName: string, opts?: { leftName?: string; openingNarrative?: string; triggerRound?: number; sessionId?: string; mode?: "battle" | "spar" }) => {
    const right = String(rightName || "").trim();
    if (!right) return;
    const left = String(opts?.leftName || saga?.playAsName || "").trim()
      || String(saga?.relations ? Object.keys(saga.relations)[0] || "" : "");
    if (!left) { toastError("还没有可出战的主角"); return; }
    if (left === right) { toastError("换一个人切磋"); return; }
    try {
      const res = await fetch("/api/game/battle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start", sagaId, left: [left], right: [right], mode: opts?.mode || "spar", hpPercent: 60,
          ...(opts?.openingNarrative ? { openingNarrative: opts.openingNarrative.slice(0, 3000) } : {}),
          ...(opts?.triggerRound != null ? { triggerRound: opts.triggerRound } : {}),
          ...(opts?.sessionId || sessionId ? { sessionId: opts?.sessionId || sessionId } : {}),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.battle) throw new Error(d.error || "开战失败");
      setActiveBattle(d.battle as BattleRecord);
      void loadBattles();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "开战失败");
    }
  };
  /**
   * 自动接战（2026-12-05 用户令）：正文里谁打起来，就把这一场接进战斗舞台。
   * 优先玩家 vs 目标；玩家不在场时，取正文里同时出现的两个有名有姓的人。
   * 正文已经写出的这一场作为第一轮开场白，不重新打一遍。
   */
  const maybeAutoBattle = async (done: any, roundNo: number, actionType: string, actionText: string, extra?: any) => {
    if (activeBattleRef.current) return;
    if (autoBattleRoundsRef.current.has(roundNo)) return;
    const narrative = String(done?.narrative || "").trim();
    if (!narrative) return;
    const knownNames = [
      ...Object.keys((saga?.relations as any) || {}),
      ...(entities || []).map((e: any) => e?.name).filter(Boolean),
      ...(done?.newEntities || []).map((e: any) => e?.name).filter(Boolean),
    ];
    const pair = detectAutoBattle({
      narrative,
      actionType,
      actionText,
      playAsName: saga?.playAsName || undefined,
      target: extra?.target,
      knownNames,
    });
    if (!pair) return;
    autoBattleRoundsRef.current.add(roundNo);
    /**
     * 不硬拉（2026-12-05 用户令）：
     * 检测到战斗只是「可以进入战斗推演」，由玩家确认；
     * 不进入就按正文正常继续，绝不把人强拽进战斗界面。
     */
    const enter = await confirmDialog({
      title: "进入战斗推演？",
      description: `检测到「${pair.left} vs ${pair.right}」已经在正文里动起手。进入后按双方本事自动推演，过程写进这一轮正文；不进入就照常往下走。`,
      confirmText: "进入战斗",
      cancelText: "不进入",
    });
    if (!enter) {
      toastInfo("已跳过战斗推演，正文照常继续");
      return;
    }
    toastInfo(`进入战斗：${pair.left} vs ${pair.right}`);
    void startBattle(pair.right, {
      leftName: pair.left,
      openingNarrative: narrative,
      triggerRound: roundNo,
      sessionId: sessionId || undefined,
      mode: /(切磋|比武|比试|过招|试招|拆招|点到为止)/.test(actionText) ? "spar" : "battle",
    });
  };

  /**
   * 战录（2026-12-05 用户令）：不再从顶栏任意指定角色开打——
   * 切磋入口在人物卡（有档案才打得起来），正文里打起来会自动接战，
   * 顶栏只负责「回看已发生的战斗」。
   */
  const openLastBattle = () => {
    // 有未收束的战斗先回战斗里——那是当前上下文，不能绕过去
    const live = battles.find((b) => b.status === "active");
    const target = live || (battles.length > 0 ? battles[0] : null);
    if (target) {
      setActiveBattle(target);
      // 舞台内联在正文流里；只 setActiveBattle 不会移动视口，玩家会以为“战录”没反应。
      window.setTimeout(() => {
        const el = document.querySelector(`[data-battle-id="${CSS.escape(target.id)}"]`)
          || document.querySelector("[data-battle-stage]");
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
      return;
    }
    toastInfo("还没有战斗记录——正文里真打起来会自动接入战斗舞台");
  };
  const streamRef = useRef<AbortController | null>(null);
  /** 本次骰子已掷出的点数：提交时随请求带走，按停只揭晓不重掷 */
  const earlyD100Ref = useRef<number | null>(null);
  /** 玩家是否已按停：裁决回来后立刻落定，不再补走动画等待 */
  const stoppedRef = useRef(false);
  /** 输入法组合态（2026-11-28）：compositionstart→end 之间的 Enter 不是发送键 */
  const composingRef = useRef(false);
  /** 正文滚动容器：生成时不打扰，生成完只跳到新内容的开头 */
  const narrativeRef = useRef<HTMLDivElement | null>(null);
  /** 位置跳转（隐藏式）：章节轮次一多就找不到刚看的那段 */
  const [showIndex, setShowIndex] = useState(false);
  // 阅读设置（第 23 项）：字号 / 行距三档，存本机，经 CSS 变量作用在正文上
  const [readingSize, setReadingSize] = useState<ReadingSize>("m");
  const [readingLeading, setReadingLeading] = useState<ReadingLeading>("normal");
  const [showReading, setShowReading] = useState(false);
  // 专注模式（第 24 项）：Ctrl/Cmd + . 收起两侧栏，只留正文与输入
  const [zen, setZen] = useState(false);
  // 纸本皮肤：左抽屉（目录/情节/自由）· 右抽屉（背包/世界/地图）
  const [showLeftDrawer, setShowLeftDrawer] = useState(false);
  /** 故事线工作台（2026-11-29）：照小说模式的整页模态，不塞在 392px 抽屉里 */
  const [storyOpen, setStoryOpen] = useState(false);
  /** 从哪个入口进来（故事 / 因果），决定工作台落在哪个页签（2026-11-29） */
  const [storyTab, setStoryTab] = useState<"elements" | "causal">("elements");
  /** 世界卡工作台（2026-11-29）：同上，15 板块 + 卡片 + 编辑三栏装不进抽屉 */
  const [worldOpen, setWorldOpen] = useState(false);
  /** 家庭/孕育/子嗣：从「自」或「互动」进入，复用同一面板。 */
  const [familyOpen, setFamilyOpen] = useState(false);
  /** 出生提醒：只提示，不自动跳章、不自动推进时间；刷新后仍可在家室账找到待起名孩子。 */
  const [newbornNotice, setNewbornNotice] = useState<FamilyChild[]>([]);
  /** 从抽屉的板块速览点进来时带的路由（点「地理」就直接落在那一栏） */
  const [worldFocus, setWorldFocus] = useState<WorldCategory | null>(null);
  /** 从正文点进来的那个名字（2026-11-30）：有卡就展开，没卡就把新建摊开、标题填好 */
  const [worldFocusName, setWorldFocusName] = useState<string | null>(null);
  /* 超大屏（≥1700）目录默认落座（2026-11-28）：
     那个宽度下 720 版心两侧会各空出三四百像素，用户的原话是"右侧根本没占满"。
     目录本来就有内容（章 / 情节 / 人物），让它填在左边，比留白强；
     落座形态是静态列，不是弹窗，关掉也随时能关（点 ✕ 或按目）。
     只在挂载后判断一次——SSR 没有 window，写进初始值会水合不一致。 */
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth >= 1700) setShowLeftDrawer(true);
  }, []);
  const [showRightDrawer, setShowRightDrawer] = useState(false);
  /** 世界推演：独立的一扇窗，默认收起——可看可不看，不打扰扮演中的人 */
  const [showPushDrawer, setShowPushDrawer] = useState(false);
  // 往来（聊天中心）：微信式的一整块，独立于世界推演
  const [showChat, setShowChat] = useState(false);
  const [chatWith, setChatWith] = useState<string | undefined>(undefined);
  const [chatBadge, setChatBadge] = useState(0);
  // 交互（动作页）：战斗/切磋/递帖/销毁与 NPC 自主行动共用同一批函数
  const [showSocial, setShowSocial] = useState(false);
  // 说话方式 / 叙事语气：玩家可自定义，默认=我们的规则+那个人的人设
  const [showVoice, setShowVoice] = useState(false);
  /**
   * 攻防文风（2026-12-11）：四条通道的笔法。
   * styleApplied 是引擎**真的拼进提示词**的那几段（SSE 回报），用来做监测显示——
   * 不按配置猜：配置有、拼丢了才是真故障，界面必须看得出来。
   */
  const [showStyle, setShowStyle] = useState(false);
  const [styleApplied, setStyleApplied] = useState<string[]>([]);
  const [socialWith, setSocialWith] = useState<string | undefined>(undefined);

  // 未读徽标：书口那个红点要真，不能靠"感觉有消息"。
  // 20 秒拉一次概览（只读，不推进任何东西）；聊天中心开着时不打扰。
  useEffect(() => {
    if (status !== "playing" || !sessionId || showChat) return;
    let alive = true;
    const pull = async () => {
      try {
        const r = await fetch(`/api/game/world/thread?sessionId=${encodeURIComponent(sessionId)}`);
        const d = await r.json().catch(() => null);
        if (!alive || !d?.ok) return;
        const unread = ((d.sessions || []) as Array<{ unread?: number }>)
          .reduce((sum, x) => sum + (x.unread || 0), 0);
        setChatBadge(unread + ((d.incoming || []) as unknown[]).length);
      } catch {
        /* 拉不到就保持旧值，不闪 */
      }
    };
    void pull();
    const timer = setInterval(pull, 20000);
    return () => { alive = false; clearInterval(timer); };
  }, [status, sessionId, showChat]);
  const [showQuickBar, setShowQuickBar] = useState(false);
  // 扩展按键：6 格自定义即时行为，存浏览器本地（这是玩家的键盘，不是世界的设定）
  const [extSlots, setExtSlots] = useState<ExtendedAction[]>(DEFAULT_EXTENDED);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("nv-ext-slots-v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === EXTENDED_SLOT_COUNT) setExtSlots(parsed);
      }
    } catch { /* 坏数据当默认 */ }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("nv-ext-slots-v1", JSON.stringify(extSlots));
    } catch { /* 无痕模式忽略 */ }
  }, [extSlots]);

  // 阅读设置 / 专注模式：进页面先读本机记忆。坏数据、隐私模式一律回默认，不报错。
  useEffect(() => {
    try {
      const raw = localStorage.getItem("nv-saga-reading");
      if (raw) {
        const v = JSON.parse(raw) as { size?: string; leading?: string };
        if (READING_SIZES.some((s) => s.key === v.size)) setReadingSize(v.size as ReadingSize);
        if (READING_LEADINGS.some((s) => s.key === v.leading)) setReadingLeading(v.leading as ReadingLeading);
      }
      if (localStorage.getItem("nv-saga-zen") === "1") setZen(true);
    } catch { /* 坏数据当默认 */ }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("nv-saga-reading", JSON.stringify({ size: readingSize, leading: readingLeading }));
    } catch { /* 无痕模式忽略 */ }
  }, [readingSize, readingLeading]);

  useEffect(() => {
    try {
      localStorage.setItem("nv-saga-zen", zen ? "1" : "0");
    } catch { /* 无痕模式忽略 */ }
  }, [zen]);

  // 字号 px / 行距倍数 → CSS 变量值
  const readingPx = READING_SIZES.find((s) => s.key === readingSize)?.px ?? 18;
  const readingLh = READING_LEADINGS.find((s) => s.key === readingLeading)?.value ?? 1.98;

  /** 进专注前先收掉所有浮窗，否则「只留正文」是假的 */
  const toggleZen = useCallback(() => {
    const next = !zen;
    setZen(next);
    if (next) {
      setShowLeftDrawer(false);
      setShowRightDrawer(false);
      setShowPushDrawer(false);
      setShowChat(false);
      setShowSocial(false);
      setShowVoice(false);
      setShowReading(false);
      toastSubtle("专注模式 · Ctrl/Cmd + . 退出");
    } else {
      toastSubtle("已退出专注模式");
    }
  }, [zen]);

  // 快捷键：Ctrl/Cmd + . 切换专注；Esc 收起阅读面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "." || e.code === "Period")) {
        e.preventDefault();
        toggleZen();
      } else if (e.key === "Escape" && showReading) {
        setShowReading(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleZen, showReading]);

  // ── 游戏面板状态（移植自旧游戏模式，数据源 = 同一引擎的 SSE 事件）──
  const [round, setRound] = useState(0);
  const [totalWords, setTotalWords] = useState(0);
  const [plotProgress, setPlotProgress] = useState(0);
  const [entities, setEntities] = useState<GEntity[]>([]);
  const [items, setItems] = useState<GItem[]>([]);
  const [turns, setTurns] = useState<TurnRec[]>([]);
  /** 真实世界时钟 / 地点账：从后端权威摘要恢复，刷新后不靠轮次取模猜 */
  const [clock, setClock] = useState<WorldClock>({ day: 1, period: 0 });
  const [places, setPlaces] = useState<PlaceState>({ current: "", known: [], visits: {} });
  const [leftTab, setLeftTab] = useState<LeftTab>("toc");
  const [rightTab, setRightTab] = useState<"text" | "backpack" | "world" | "map">("text");

  /**
   * 城里的动静（2026-11-27）。
   *
   * 有人给你挂了赏格、立了规矩、记了账——**没有人告诉你**。
   * 只有你走到那个地方，右栏才会出现一条：告示墙今天围了几个人。
   * 想看清写的什么，自己点「凑近看」。
   * 不在本地的一律不出现（接口就只返回本地的），所以这个入口不是"通缉令查询器"。
   */
  const [marksHere, setMarksHere] = useState<
    Array<{ id: string; kind: string; place: string; since: number; seen: boolean; amount: number; hint: string; notice: string }>
  >([]);
  const [openMark, setOpenMark] = useState<string | null>(null);
  /* 原来这里是「全部 / 主角 / 同伴」三档筛选（backpackFilter）。2026-11-28 用户定：
     行囊页只看自己的背包，别人的背包去他的角色卡里看——三档没有存在的理由，删掉。
     只留下按门类的那一排（消耗/装备/任务/货币），那是看东西的维度，不是看人的。 */
  /** 背包类别筛选（2026-11-26 鬼谷式网格）：按物的门类看，而不是按归属 */
  const [backpackCat, setBackpackCat] = useState<"all" | "consumable" | "equipment" | "quest" | "currency">("all");
  /** 点开的单件物品详情（2026-11-26）：格子太小放不下来历，点开看 */
  const [itemDetail, setItemDetail] = useState<GItem | null>(null);
  // 物品详情浮层：ESC 关闭（遮罩点击已支持）
  useEffect(() => {
    if (!itemDetail) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setItemDetail(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [itemDetail]);
  /** 详情永远读**当前**背包里的那一件——用掉/丢掉之后自动关，不显示已经不存在的物 */
  const detailItem = useMemo(() => {
    if (!itemDetail) return null;
    return items.find((i) => i.name === itemDetail.name && (i.owner || "主角") === (itemDetail.owner || "主角")) || null;
  }, [itemDetail, items]);
  const [showTutorial, setShowTutorial] = useState(false);
  /** 墨灵管家（2026-12-05）：入口在左下角工具坞，面板状态由页面统一管理 */
  const [assistantOpen, setAssistantOpen] = useState(false);

  // 发现提示（及时演算）+ 新物品高亮 + 粒子 + 音效
  const discoveryIdRef = useRef(0);
  const [discoveries, setDiscoveries] = useState<Array<{ id: number; label: string; kind?: DiscoveryKind }>>([]);
  const [newItemKeys, setNewItemKeys] = useState<Set<string>>(new Set());
  const newItemKeysRef = useRef<Set<string>>(new Set());
  // 及时演算扫描缓冲：token 流按行解析 NE|/CI| 标记（不完整行留在缓冲）
  const markBufRef = useRef("");
  const firedMarksRef = useRef<Set<string>>(new Set());

  const load = useCallback(async (): Promise<SagaDetail | null> => {
    try {
      const res = await fetch(`/api/game/saga/${sagaId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "加载失败");
      setSaga(data.saga);
      // 角色卡面板**不再自动弹**（2026-11-27 第三次改）。
      // 前两次：ref 挡不住刷新 → 改 localStorage；出发前页又和它叠印 → 只在"有可恢复局"时弹。
      // 但真机一眼就看出问题：最常用的路径恰恰是"继续玩"，一进来整页被遮罩压暗、
      // 半透明面板把正文盖住，读都读不了。入口已经够了（出发前的「角色卡」、顶栏「扮演：沈砚」、
      // 左栏同伴列表），自动弹只剩打扰。这里保留 localStorage 记忆逻辑以清掉旧标记。
      const promptKey = `novel-smith:sheet-prompted:${sagaId}`;
      if (typeof window !== "undefined" && localStorage.getItem(promptKey) !== "1") {
        try { localStorage.setItem(promptKey, "1"); } catch { /* ignore */ }
      }
      return data.saga as SagaDetail;
    } catch {
      setNotFound(true);
      return null;
    }
  }, [sagaId]);

  /**
   * 「游戏已结束」截获（2026-12-01）。
   *
   * 触发：玩家在"界面以为在玩、后端已经收束"的章里点了行动——后端回「游戏已结束」。
   * 过去只弹一句 toast：不解释（结束的是这一章不是这本书）、不给路（没有按钮），
   * 玩家只能原地点一次错一次。
   * 现在做三件事：置回看态、刷新并**同步这一章的真实状态**（归档横幅连着
   * 「去第 N+1 章」按钮一起出现）、toast 说人话。
   */
  const markSessionEnded = async () => {
    setSessionEnded(true);
    setPendingTurn(null);
    setStatus("idle");
    const fresh = await load();
    const c = activeChapter;
    if (c && fresh) {
      const hit = fresh.chapters.find((x) => x.id === c.id);
      if (hit) setActiveChapter((prev) => (prev && prev.id === hit.id ? { ...prev, ...hit } : prev));
    }
  };
  /** 后端那句「游戏已结束」是识别键：正文行动/掷骰两条路都从这里认 */
  const isSessionEndedError = (msg: unknown) => String(msg || "").includes("游戏已结束");

  useEffect(() => { load(); }, [load]);

  /**
   * 城里的动静：每轮结束后拉一次（接口只返回本地的，所以别处的事这里永远看不到）。
   * 拉不到就当没有——这个入口不该因为网络问题冒红字打扰读正文。
   */
  useEffect(() => {
    let alive = true;
    if (!sessionId) {
      setMarksHere([]);
      return;
    }
    fetch(`/api/game/world/marks?sessionId=${encodeURIComponent(sessionId)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setMarksHere(d?.ok ? d.marks || [] : []);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [sessionId, round]);

  /**
   * 自动落到某一章（2026-11-27）。
   *
   * 原先进游戏本，中栏是「游戏本已就绪 · 从左侧选一章」的空台——可左边明明列着章节，
   * 玩家还得再点一次章卡、再点「开始本章」，三跳才见到第一句话。
   * 现在：有玩到一半的章就**让给下面那条「接着玩」**（它会把进度整份拉回来），
   * 没有才落到第一个未归档章——**只落到「出发前」，不自动烧一次模型**。
   */
  const autoPickedRef = useRef(false);
  useEffect(() => {
    if (!saga || autoPickedRef.current || activeChapter) return;
    const live = saga.chapters.filter((c) => c.status !== "archived");
    if (live.length === 0) {
      // 全部章都收束了（2026-12-01 用户令「点开就默认是在下一章」）：
      // 自动备好下一章——只建一行章记录、落在出发前，**不烧模型**；
      // 写不写、什么时候写仍由玩家点。第一章都还没有（空书）就不动手。
      if (saga.chapters.length > 0) {
        autoPickedRef.current = true;
        void openNextChapter(saga.chapters[saga.chapters.length - 1].index);
      }
      return;
    }
    // 有可恢复的局就别抢：resumeChapter 会把轮次、背包、地点一起拉回来
    if (live.some((c) => c.sessionId && c.sessionRound > 0)) return;
    autoPickedRef.current = true;
    setActiveChapter(live[0]);
  }, [saga, activeChapter]);

  // 骰子滚动期：木击声跟着翻滚节奏响（不知道结果——等它落定的爽感）
  useEffect(() => {
    if (!dice?.rolling) return;
    const t = setInterval(() => gameAudio.rollTick(), 90);
    return () => clearInterval(t);
  }, [dice?.rolling]);

  // 已超 3000 字：进入/刷新时给一次明确提示（下一轮行动会自动收尾）
  useEffect(() => {
    if (status !== "playing" || !activeChapter) return;
    const key = activeChapter.id;
    if (totalWords < 3000 || endHintRef.current === key) return;
    endHintRef.current = key;
    toastInfo("本章已超过 3000 字：再行动一轮会自动收尾归档，也可以点「结束本章」立即收尾");
  }, [status, totalWords, activeChapter]);

  // 战斗状态联动切曲：进入战斗切战鼓，退出回到常规曲目（全站音乐条接管播放，离开游戏不断歌）
  useEffect(() => {
    gameAudio.setMode(activeBattle ? "battle" : "game");
    return () => {
      gameAudio.setMode("game");
    };
  }, [activeBattle]);
  useEffect(() => {
    const anyModal = showChat || showSocial || familyOpen;
    if (anyModal && !prevModalOpenRef.current) {
      gameAudio.playSfx("modal");
    }
    prevModalOpenRef.current = anyModal;
  }, [showChat, showSocial, familyOpen]);

  /**
   * 视觉验收用：?demo=dice 直接摆一张落定的检定卡。
   * 不影响正常对局（正常 dice 只在掷骰时出现）；用于截图/评审仪式感。
   */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search);
    if (q.get("demo") !== "dice") return;
    setDice({
      rolling: false,
      result: {
        d100: 27,
        label: "成功",
        successRate: 65,
        reasons: ["序列 9 · 占卜家 · 灵性 +8", "夜色掩护 · +10", "对手已有戒备 · −15"],
        rerollsLeft: 1,
        rerollMax: 2,
      },
    });
  }, []);

  // 物品获得提示音：走统一音频引擎（同样受限频保护，不吵）
  const playItemChime = useCallback(() => {
    gameAudio.discoverChime("item");
  }, []);

  /**
   * 正文右侧「检索到的信息」浮体（2026-11-26 升级）：一条一色，显示 4 秒后自己消失。
   * 三类来源都走这里：NE| 新角色（角色卡）、CI| 物品、协同层伏笔/世界卡。
   * 限流 6 条——一次涌十来个会盖住正文；旧条先出，新条在后（不准挤掉正文焦点）。
   */
  const fireDiscovery = useCallback((label: string, kind?: DiscoveryKind) => {
    // 发现类轻音效：限频在音频引擎里做（1.5 秒内只响一次），不吵
    if (kind) gameAudio.discoverChime(kind === "item" ? "item" : kind === "relation" ? "person" : "insight");
    const id = ++discoveryIdRef.current;
    setDiscoveries((prev) => [...prev, { id, label, kind }].slice(-6));
    // 显示一会后可消失：4 秒（略长于旧 3.2s，够读完一行，又不留残影）
    setTimeout(() => setDiscoveries((prev) => prev.filter((d) => d.id !== id)), 4000);
  }, []);

  // 点一下立即收起：发现提示不该是不可消散的强制世界态出口
  const dismissDiscovery = useCallback((id: number) => {
    setDiscoveries((prev) => prev.filter((d) => d.id !== id));
  }, []);

  // 新物品高亮 + 音效 + 自动切到背包页
  const flagNewItems = useCallback((prevItems: GItem[], nextItems: GItem[]) => {
    const prevKeys = new Set(prevItems.map((i) => `${i.name}|${i.owner || "主角"}`));
    const added = nextItems.filter((i) => !prevKeys.has(`${i.name}|${i.owner || "主角"}`));
    if (added.length === 0) return;
    playItemChime();
    for (const it of added) {
      const key = `${it.name}|${it.owner || "主角"}`;
      newItemKeysRef.current = new Set(newItemKeysRef.current).add(key);
      setNewItemKeys(new Set(newItemKeysRef.current));
      setTimeout(() => {
        newItemKeysRef.current = new Set([...newItemKeysRef.current].filter((k) => k !== key));
        setNewItemKeys(new Set(newItemKeysRef.current));
      }, 2600);
    }
    setRightTab("backpack");
  }, [playItemChime]);

  /**
   * 语义检测到的新角色 → 落一张空壳角色卡（2026-11-25）。
   * 此前正文实体的 characterSheets 落库只有「死亡」一条路，新角色从不落卡——
   * 玩家在正文里点了、聊了，换章就丢，永远攒不下"我认识的人"。
   * 幂等：PATCH 是合并语义（未填字段保留），已存在的卡只刷新不覆盖；
   * 泛称（店小二/老者）不建卡——正文里仍可互动，只是名录里没有他。
   */
  /**
   * 初步档案队列（2026-11-26 用户："不能任何人都是白板"）。
   * 新角色落卡后，按正文里关于他的那段话，生成一份"至少像个活人"的底子：
   * 身份 / 外貌 / 性格 / 说话方式 / 能力。
   * 三条闸门：① 只对新卡（PATCH 返回 created）跑；② 每卡只跑一次；
   * ③ 串行 + 队列上限 6 —— 一篇里冒出五个新人也不会同时炸五次模型。
   * 失败静默：卡还在，玩家仍可手动「一键填充」。
   */
  const presetSettledRef = useRef<Set<string>>(new Set());
  const presetQueueRef = useRef<Array<{ sid: string; name: string; brief: string }>>([]);
  const presetRunningRef = useRef(false);
  const pumpPreset = useCallback(async () => {
    if (presetRunningRef.current) return;
    presetRunningRef.current = true;
    try {
      while (presetQueueRef.current.length) {
        const job = presetQueueRef.current.shift()!;
        try {
          await fetch(`/api/game/saga/${encodeURIComponent(job.sid)}/characters/autofill`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: job.name,
              prompt: `这是正文里刚出现的人。按下面这段正文给他一份初步档案（身份、外貌、性格、说话方式、能力），简短具体，不编造与正文冲突的事实：\n${job.brief.slice(0, 500)}`,
            }),
          });
        } catch { /* 预设失败不影响游玩 */ }
      }
    } finally {
      presetRunningRef.current = false;
    }
  }, []);

  const persistDetectedCharacter = useCallback(async (
    sid: string, name: string, type: string, desc: string,
    extra?: { aliases?: string[] },
  ) => {
    const cnType = ["角色", "人物", "反派", "主角"].includes(type);
    if (!cnType && type !== "character") return false; // 势力/地点不建人物卡
    if (isGenericName(name)) return false;
    const patch: Record<string, unknown> = {};
    if (desc) patch.background = desc.slice(0, 160);
    // 别名写进主卡（2026-11-26）：黄老九 的卡上记着 老黄/老九/黄叔，
    // 之后正文点到任一称呼都定向到这张卡，不再拆成几个人。
    if (extra?.aliases?.length) patch.aliases = [...new Set(extra.aliases)];
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sid)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, patch }),
      });
      const data = await res.json().catch(() => null);
      // 新卡 → 排队做初步档案（已有的卡不重复烧模型）
      if (data?.created && !presetSettledRef.current.has(name) && presetQueueRef.current.length < 6) {
        presetSettledRef.current.add(name);
        presetQueueRef.current.push({ sid, name, brief: desc || "" });
        void pumpPreset();
      }
      return !!data?.created;
    } catch { return false; /* 落卡失败不影响游玩：entities 里仍可点，下次会再试 */ }
  }, [pumpPreset]);

  // ── 及时演算核心：token 流中实时解析 NE|/CI| 标记行 ──
  // 引擎输出约定：NE|实体名|类型|简要描述；CI|获得|物品名|数量|归属（可选）；CI|消耗/装备/丢弃|物品名|数量
  const scanGameMarks = useCallback((chunk: string) => {
    markBufRef.current += chunk;
    const lines = markBufRef.current.split("\n");
    markBufRef.current = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trim();
      if (line.startsWith("NE|")) {
        const parts = line.split("|").map((s) => s.trim());
        const name = parts[1];
        const type = parts[2] || "实体";
        const desc = parts.slice(3).join("|").trim();
        if (!name || firedMarksRef.current.has(`NE|${name}`)) continue;
        firedMarksRef.current.add(`NE|${name}`);
        // type 用引擎的英文枚举（character/faction），中文「角色」会导致下游过滤永远为空。
        const kind = type === "角色" || type === "人物" || type === "character"
          ? "character"
          : type === "势力" || type === "faction" ? "faction" : type;
        // 角色 → 明确说"角色卡"（用户在意的"角色卡新定义实时落成"）；
        // 势力/地点仍按"发现X"提示，不冒充角色。
        fireDiscovery(kind === "character" ? `角色卡·${name}` : `发现${type}·${name}`, kind === "character" ? "world" : undefined);
        // 语义检测到的实体立刻进 entities：正文里这个人当场就能点开角色卡，
        // 不必等轮末落库（此前 NE| 只冒个浮体，entities 要到 done 才有——
        // 玩家看着正文里刚出现的人名却点不动，"语义点击功能去哪了"的根因之一）。
        setEntities((prev) => prev.some((e) => e.name === name)
          ? prev
          : [...prev, { name, type: kind, description: desc } as GEntity]);
        // 名字常驻：下一轮/换章/resume 后正文里的人名仍可点，不随 entities 清空
        setDetectedNames((prev) => prev.includes(name) ? prev : [...prev, name]);
        // 有名的新角色同步落角色卡（空壳，档案字段留空等填/等引擎补）——
        // 不落卡就只在本次会话里活着，换章即丢，玩家永远攒不下"我认识的人"。
        // 泛称（店小二）由 characters API 的准入挡掉，这里不重复判定。
        void persistDetectedCharacter(sagaId, name, type, desc);
      } else if (line.startsWith("CI|")) {
        const parts = line.split("|").map((s) => s.trim());
        const op = parts[1];
        const name = parts[2];
        if (!name || !op) continue;
        const key = `CI|${op}|${name}`;
        if (firedMarksRef.current.has(key)) continue;
        firedMarksRef.current.add(key);
        if (op === "获得") {
          // 物品与后端世界卡同源：引擎 done 时把 gain 物品登记为 item 类世界卡
          // （sync.ts registerCard category:"item"），这里即时反馈"已入册"不造假。
          fireDiscovery(`获得物品·${name}（已入世界卡）`);
          const ownKey = `${name}|${parts[4] || parts[3] || "主角"}`;
          newItemKeysRef.current = new Set(newItemKeysRef.current).add(ownKey);
          setNewItemKeys(new Set(newItemKeysRef.current));
          setTimeout(() => {
            newItemKeysRef.current = new Set([...newItemKeysRef.current].filter((k) => k !== ownKey));
            setNewItemKeys(new Set(newItemKeysRef.current));
          }, 2600);
          playItemChime();
        } else if (op === "转移") {
          fireDiscovery(`${name} → ${parts[3] || "?"}`);
        } else if (op === "损坏") {
          fireDiscovery(`${name} 损坏了`);
        } else if (op === "消耗" || op === "丢弃") {
          fireDiscovery(`失去物品·${name}`);
        } else if (op === "装备") {
          fireDiscovery(`装备·${name}`);
        }
      }
    }
  }, [fireDiscovery, playItemChime]);

  // ── SSE 通用消费（start / action 共用）：token 增量渲染 + 及时演算 + done 回调 ──
  const consumeSSE = useCallback(async (res: Response, onDone: (data: any) => void) => {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let streamedText = "";
    let done: any = null;
    // 新一轮开始先清掉上一轮的文风回报：留着旧值，等于屏幕上说「本轮用了攻防」而其实没有
    setStyleApplied([]);
    while (true) {
      const { done: eof, value } = await reader.read();
      if (eof) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const event = JSON.parse(line.slice(6));
          if (event.type === "token") {
            streamedText += event.content || "";
            setStreamed(hideStructBlocks(streamedText)); // 及时演算扫描用完整文本，显示用截断文本
            scanGameMarks(event.content || "");
          } else if (event.type === "roll") {
            setRollInfo({ d100: event.d100, label: event.label, successRate: event.successRate, reasons: event.reasons });
          } else if (event.type === "style") {
            // 引擎回报「真的拼进去了」的通道（不是配置回显）
            setStyleApplied(Array.isArray(event.channels) ? event.channels : []);
          } else if (event.type === "start_done" || event.type === "game_done") {
            done = event;
          } else if (event.type === "error") {
            throw new Error(event.content || event.error || "未知错误");
          }
        } catch (e: any) {
          if (e.message && !e.message.includes("JSON")) throw e;
        }
      }
    }
    if (!done) throw new Error("未收到结果");
    /**
     * 好感增量在这里累计（第 19 项）：引擎每轮回传 relationChanges，但服务端不存逐轮账，
     * 刷新后即消失。放在 onDone 之前统一收，开场与行动两条路径都覆盖到。
     */
    if (Array.isArray((done as any).relationChanges)) {
      for (const c of (done as any).relationChanges as Array<{ name?: string; delta?: number }>) {
        const name = (c?.name || "").trim();
        const delta = Number(c?.delta) || 0;
        if (!name || !delta) continue;
        relationDeltasRef.current.set(name, (relationDeltasRef.current.get(name) || 0) + delta);
      }
    }
    onDone(done);
  }, [scanGameMarks]);

  // ── 开始本章（开场叙事；saga 模式 start 会重置本章会话，从头开局）──
  const startChapter = async (chapter: SagaChapter, concept?: string) => {
    setActiveChapter(chapter);
    setSessionEnded(false);
    setStatus("generating");
    setPendingTurn(null);
    setNarrative("");
    setStreamed("");
    setOptions([]);
    setRollInfo(null); setShowRollTrace(false);
    setEntities([]);
    setItems([]);
    setTurns([]);
    setRound(0);
    setClock({ day: 1, period: 0 });
    setPlaces({ current: "", known: [], visits: {} });
    setTotalWords(0);
    setPlotProgress(0);
    markBufRef.current = "";
    firedMarksRef.current = new Set();
    // 新的一程：本程好感账清零（start 会重置会话，旧增量不属于这一章）
    relationDeltasRef.current = new Map();
    const controller = new AbortController();
    streamRef.current = controller;
    try {
      const res = await fetch("/api/game/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sagaId,
          sagaChapterId: chapter.id,
          // 出发前写的那句开场：引擎会并进开局票据（决定取哪几条世界设定），
          // 不写就按章纲与世界观自己开。
          ...(concept && concept.trim() ? { concept: concept.trim() } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "未知错误" }));
        throw new Error(err.error || "开场失败");
      }
      await consumeSSE(res, (done) => {
        setSessionId(done.sessionId);
        setStatus("playing");
        /**
         * 开局成功要把 sessionId / sessionRound 写回 activeChapter（2026-11-28）。
         * 不写的话这份对象永远停在「未开局」，切章再切回来就走「出发前」分支——
         * 明明写到第 3 轮，界面却在问「开场方式」。
         */
        setActiveChapter((prev) => (prev
          ? { ...prev, sessionId: done.sessionId, sessionRound: done.currentRound || 1, sessionWords: done.totalWords || 0 }
          : prev));
        setNarrative(done.narrative || "");
        setOptions(done.options || []);
        setStreamed("");
        setRound(done.currentRound || 1);
        setTotalWords(done.totalWords || 0);
        setPlotProgress(done.plotProgress || 0);
        setEntities(done.newEntities || []);
        setItems(done.items ?? []);
        // 开场就把「我此刻在哪」落到书口：正文明写在哪儿，这里就该显示哪儿
        if (done.places) setPlaces(normalizePlaces(done.places));
        if (Array.isArray(done.familyBirths) && done.familyBirths.length) {
          void fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family`, { cache: "no-store" })
            .then((r) => r.ok ? r.json() : null)
            .then((d) => {
              const ids = new Set(done.familyBirths);
              const fresh = (d?.family?.children || []).filter((c: FamilyChild) => !c.named && ids.has(c.id));
              if (fresh.length) setNewbornNotice(fresh.slice(-3));
            })
            .catch(() => {});
        }
        setTurns([{ round: 1, playerAction: "开始本章", narrative: done.narrative || "" }]);
        gameAudio.playSfx("story");
        load(); // 刷新章节列表（会话状态）
      });
    } catch (e: any) {
      if (e.name !== "AbortError") toastError(e.message || "开场失败");
      setStatus("idle");
    }
  };

  // ── 一句话建世界之后落到哪 ──
  // 原来：门厅带 ?fresh=1 进来就**立刻开场**（一次模型调用），绕过任何准备。
  // 2026-11-27 改：只把参数抹掉，落到「出发前」——刚写下的世界观、要扮演谁、这一章讲什么
  // 全摆在同一屏，还能补一句开场意图。少一次"白烧模型"，多一次确认。
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStartedRef.current || !saga) return;
    let fresh = false;
    try {
      fresh = new URLSearchParams(window.location.search).get("fresh") === "1";
    } catch { /* ignore */ }
    if (!fresh) return;
    autoStartedRef.current = true;
    // 抹掉参数：刷新不会再走一遍这条路由逻辑
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("fresh");
      window.history.replaceState({}, "", url.toString());
    } catch { /* ignore */ }
  }, [saga]);

  // ── 行动入口（两段式分流）：跑团+对抗 → 先掷骰（动画+可重骰），点「继续」才叙事 ──
  const pendingActionRef = useRef<{
    actionType: string;
    actionText: string;
    selectedOption?: number;
    extra?: {
    target?: string;
    targetItem?: string;
    inspectChannel?: string;
    worldOp?: { kind: "use" | "discard"; item: string; owner?: string };
    travelTo?: string;
    costPeriods?: number;
  };
  } | null>(null);

  const act = async (
    actionType: string,
    actionText: string,
    selectedOption?: number,
    extra?: {
    target?: string;
    targetItem?: string;
    inspectChannel?: string;
    worldOp?: { kind: "use" | "discard"; item: string; owner?: string };
    travelTo?: string;
    costPeriods?: number;
  }
  ): Promise<boolean> => {
    // 掷骰请求与动画期间 status 仍是 playing；pending 占位是同步设置的第二道锁，
    // 防止重复回车/连点把原行动覆盖掉。
    if (!sessionId || status !== "playing" || pendingActionRef.current) return false;
    const liveBattle = battles.find((b) => b.status === "active");
    if (liveBattle) {
      toastInfo(`「${liveBattle.title}」还没收束——先打完或停手，再继续正文（可点上方「战录」回去）`);
      return false;
    }
    // 上帝/GM 视角不掷骰：没有"我在冒险"，编排里的成败由 AI 按戏剧性演（也避免上帝给自己作弊）
    // 日常推进（选项/观察/休息/空过）不送裁决；其余行动交给裁决官判断「这件事该不该有骰子」，
    // 不再用关键词表决定——「让太监去传话」这种不含打斗词的事件同样可能值得投。
    // declare=作者权声明事实，不可被骰子否定；其余日常推进也不送裁决
    const routine = actionType === "option" || actionType === "observe" || actionType === "rest" || actionType === "pass" || actionType === "declare";
    if (saga?.narrativeMode !== "god" && saga?.rollMode === "tabletop" && !routine) {
      pendingActionRef.current = { actionType, actionText, selectedOption, extra };
      setDice({ rolling: true, result: null });
      void doRoll(false);
      return true;
    }
    return runAction(actionType, actionText, selectedOption, undefined, extra);
  };

  /**
   * 输入框那一下的发送（2026-11-28）。
   *
   * 用户原话：「正文包括括号就发不出去了」。根因不在模型，在输入框——
   * `<input onKeyDown Enter>` 没判输入法组合态，打「（」时上屏用的 Enter
   * 被当成发送，于是只发出半个括号，白烧一次调用。
   *
   * 所以这里三件事：组合态里绝不算发送（判断在 shouldSendOnKey）、
   * 只剩标点就不发且**内容留在框里**（不替玩家清空）、通过时原文照发（含括号）。
   */
  const submitCustom = () => {
    const v = checkActionInput(customInput);
    if (!v.ok) {
      if (v.reason) toastInfo(v.reason);
      return;
    }
    const sent = v.text;
    setCustomInput("");
    void act("custom", sent).then((accepted) => {
      // 被战斗闸门/地点可达性拦下时恢复原话；若玩家已经写了新草稿，绝不覆盖。
      if (!accepted) setCustomInput((prev) => (prev.trim() ? prev : sent));
    });
  };

  /** 书脊入口：换页不重新开窗；再点当前页则收起，和右上角 ✕ 等价。 */
  const selectLeftTab = (tab: LeftTab) => {
    if (showLeftDrawer && leftTab === tab) {
      setShowLeftDrawer(false);
      return;
    }
    setLeftTab(tab);
    setShowLeftDrawer(true);
    setShowRightDrawer(false);
  };

  /** 替代行动填回主输入框：抽屉必须让开，并把光标送到真正能发送的地方。 */
  const focusCustomAction = () => {
    setShowLeftDrawer(false);
    window.setTimeout(() => {
      const input = document.querySelector<HTMLTextAreaElement>("textarea.zm-input");
      if (!input) return;
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }, 120);
  };

  // ── 事件裁决（第一段）：/api/game/roll 先判「这件事值不值得投骰」，再给整体走向 ──
  const doRoll = async (isReroll: boolean, keepD100 = false) => {
    const p = pendingActionRef.current;
    if (!p) return;
    const startedAt = Date.now();
    // 点数在行动发出时就定好：按停只是提前揭开骰盅，不改变这一掷。
    // 服务端也会收到同一个数（forcedD100），屏幕上的点数与成败判定必须是同一次。
    if (!keepD100) {
      earlyD100Ref.current = 1 + Math.floor(Math.random() * 100);
      stoppedRef.current = false;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    gameAudio.rollStart();
    // 没声音多半是总开关被关了（存本机）——掷骰时提醒一次，别让人对着哑巴界面猜
    if (gameAudio.getMuted() && !mutedHintRef.current) {
      mutedHintRef.current = true;
      toastSubtle("没有声音：顶栏「乐 · 关」被关着，点一下就开");
    }
    try {
      const res = await fetch("/api/game/roll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sagaId,
          sessionId,
          actionType: p.actionType,
          actionText: p.actionText,
          target: p.extra?.target,
          isReroll,
          forcedD100: earlyD100Ref.current,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "掷骰失败");
      if (data.skipped) {
        // 必成/必败/纯流程：裁决官判定不需要骰子，正文直接推进。
        // 先释放占位，否则下一轮会被误判为“还有行动在掷骰”。
        pendingActionRef.current = null;
        setDice(null);
        if (data.eventGist) toastInfo(`此事无需检定：${data.eventGist}`);
        await runAction(p.actionType, p.actionText, p.selectedOption, undefined, p.extra, true);
        return;
      }
      // 滚动动画至少走一小段再定格；玩家已经按停就不再补等动画，裁决一到立刻落定。
      const wait = stoppedRef.current ? 0 : Math.max(620, 950 - (Date.now() - startedAt));
      setTimeout(() => {
        gameAudio.rollReveal(String(data.label || ""));
        setDice({
          rolling: false,
          earlyD100: null,
          error: undefined,
          result: {
            d100: data.d100,
            label: data.label,
            successRate: data.successRate,
            reasons: data.reasons || [],
            rerollsLeft: data.rerollsLeft,
            rerollMax: data.rerollMax,
            eventGist: data.eventGist,
            stages: Array.isArray(data.stages) ? data.stages : [],
            stakes: data.stakes,
            note: data.note,
          },
        });
      }, wait);
    } catch (e: any) {
      if (isSessionEndedError(e?.message)) {
        pendingActionRef.current = null;
        void markSessionEnded();
        toastSuccess("本章已收束——想接着走，点上方「去下一章」");
        return;
      }
      // 按停之后点数已经落定：无论超时还是失败都留住骰卡，给「重新裁决」出口。
      // 直接 setDice(null) 会让玩家白按一次，行动还留在待处理里，下一次点什么都会被它挡住。
      if (stoppedRef.current && earlyD100Ref.current !== null) {
        setDice({
          rolling: false,
          earlyD100: earlyD100Ref.current,
          error: controller.signal.aborted
            ? "裁决官没有按时回复。点数已经落定，重新裁决即可看到成败。"
            : `裁决官没能给出结论：${e.message || "未知原因"}。点数已经落定，重新裁决即可。`,
          result: null,
        });
        return;
      }
      toastError(e.message || "掷骰失败");
      pendingActionRef.current = null;
      setDice(null);
    } finally {
      clearTimeout(timeout);
    }
  };

  /** 按停骰子：停下动画、揭开已经掷好的点数；成败仍由裁决官核对 */
  const stopDice = () => {
    if (!dice?.rolling || earlyD100Ref.current === null) return;
    stoppedRef.current = true;
    setDice({ rolling: false, earlyD100: earlyD100Ref.current, error: undefined, result: null });
  };

  /** 重新裁决：沿用已经落定的点数，不重掷，胜负不由按键时机决定 */
  const retryRoll = () => {
    if (earlyD100Ref.current === null) return;
    setDice({ rolling: false, earlyD100: earlyD100Ref.current, error: undefined, result: null });
    void doRoll(false, true);
  };

  // ── 重骰：消耗次数重掷 ──
  const reroll = async () => {
    setDice({ rolling: true, result: null });
    await doRoll(true);
  };

  // ── 继续（第二段）：带预掷结果生成叙事 ──
  const continueAfterRoll = async () => {
    const p = pendingActionRef.current;
    const d = dice?.result;
    if (!p || !d) return;
    pendingActionRef.current = null;
    setDice(null);
    await runAction(
      p.actionType,
      p.actionText,
      p.selectedOption,
      {
        d100: d.d100,
        successRate: d.successRate,
        reasons: d.reasons,
        eventGist: d.eventGist,
        stages: d.stages,
        stakes: d.stakes,
      },
      p.extra,
    );
  };

  // ── 执行行动（第二段本体）──
  const runAction = async (
    actionType: string,
    actionText: string,
    selectedOption: number | undefined,
    preRolled: { d100: number; successRate: number; reasons?: string[]; eventGist?: string; stages?: string[]; stakes?: string } | undefined,
    extra?: {
    target?: string;
    targetItem?: string;
    inspectChannel?: string;
    worldOp?: { kind: "use" | "discard"; item: string; owner?: string };
    travelTo?: string;
    costPeriods?: number;
  },
    /** 裁决官已判定无需投骰：告诉引擎不要再用关键词补掷一次 */
    skipRoll?: boolean,
  ): Promise<boolean> => {
    if (!sessionId || status !== "playing") return false;
    /**
     * 战斗闸门（2026-12-05 用户令）：战斗是本程上下文的一部分，
     * 没收束（打完/停手并留下收手正文）就不许继续推正文——否则上下文会忘记战斗过程。
     */
    const liveBattle = battles.find((b) => b.status === "active");
    if (liveBattle) {
      // 只拦「已确认进入、但还没收束」的战斗；不把人强拽进界面
      toastInfo(`「${liveBattle.title}」还没收束——先打完或停手，再继续正文（可点上方「战录」回去）`);
      return false;
    }
    let requestAccepted = false;
    setBlocked(null);
    setStatus("generating");
    setStreamed("");
    // 选择先行：玩家按下行动的这一刻就把"你的选择"钉在正文里，
    // 后面的流式正文挂在它下面——视口结构从一开始就定好，不再二次重排。
    setPendingTurn({ round: round + 1, playerAction: actionText });
    setRollInfo(null); setShowRollTrace(false);
    const controller = new AbortController();
    streamRef.current = controller;
    const prevItems = items;
    try {
      const res = await fetch("/api/game/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, actionType, actionText, selectedOption, preRolled, ...(skipRoll ? { skipRoll: true } : {}), ...(extra || {}) }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "未知错误" }));
        // 判定层拦下（409）：这类拒绝写在界面上，不写进正文
        if (res.status === 409 && (err as any)?.reason) {
          setPendingTurn(null); // 被拦下：没有这一轮，撤掉占位
          setBlocked({
            reason: (err as any).reason as string,
            alternatives: Array.isArray((err as any).alternatives) ? (err as any).alternatives : [],
          });
          setStatus("playing");
          return false;
        }
        throw new Error(err.error || "行动失败");
      }
      requestAccepted = true;
      await consumeSSE(res, (done) => {
        const newRound = round + 1;
        setStatus("playing");
        setPendingTurn(null); // 占位块交给正式 turn，结构不变只换内容
        setNarrative((prev) => (prev ? `${prev}\n\n${done.narrative}` : done.narrative));
        setOptions(done.options || []);
        setStreamed("");
        setRound(newRound);
        // 后端权威状态：时钟与地点不靠前端推算，刷新/撤回都以后端为准
        if (done.clock) setClock(normalizeClock(done.clock));
        if (done.places) setPlaces(normalizePlaces(done.places));
        const nextWords = totalWords + (done.wordCount || 0);
        setTotalWords((w) => w + (done.wordCount || 0));
        setActiveChapter((prev) => prev ? {
          ...prev,
          sessionRound: newRound,
          sessionWords: nextWords,
          wordCount: nextWords,
        } : prev);
        /**
         * 3000 字自动收尾（2026-12-05 用户令）：
         * 「我都运行了 28 轮了，还是没有任何下一章或者停止的迹象」——
         * 到线就不再多写：自动写收尾、归档、起章名，然后引导去下一章。
         */
        const chapterKey = activeChapter?.id || "session";
        if (nextWords >= 3000 && autoEndRef.current !== chapterKey) {
          autoEndRef.current = chapterKey;
          toastInfo("本章已到 3000 字——自动收尾归档，起好章名后去下一章");
          window.setTimeout(() => { void endChapter(true); }, 800);
        }
        if (done.plotProgress) setPlotProgress(done.plotProgress);
        // 实体合并去重（与旧游戏模式同逻辑）
        setEntities((prev) => {
          const merged = [...prev];
          for (const ne of done.newEntities || []) {
            if (!merged.find((e) => e.name === ne.name)) merged.push(ne);
          }
          return merged;
        });
        // 生成完成兜底落卡（2026-11-26）：模型漏打 NE| 时，后端 newEntities 里
        // 仍可能出现新角色——这里补一次落卡，保证"生成完成后也落成卡面信息"。
        // NE| 已处理过的（firedMarksRef）跳过，不重复 PATCH。
        for (const ne of done.newEntities || []) {
          if (!ne?.name || firedMarksRef.current.has(`NE|${ne.name}`)) continue;
          void persistDetectedCharacter(sagaId, ne.name, ne.type || "", ne.description || "");
        }
        // 背包增量更新（纯函数不可变，与引擎 applyItemChanges 同语义）
        const updated = applyFrontendItemChanges(prevItems as any, done.itemChanges || [], newRound) as unknown as GItem[];
        setItems(updated);
        flagNewItems(prevItems, updated);
        // 发现提示：物品 / 称号 / 关系变化，逐条上屏（错开 120ms，一条一条来）
        const disc = (done as any).discoveries;
        if (Array.isArray(disc)) {
          disc.forEach((d: any, i: number) => {
            if (d?.text) window.setTimeout(() => fireDiscovery(d.text as string, d.kind), i * 120);
          });
        }
        // 正文里已经打起来了 → 先问玩家要不要进入战斗推演（不硬拉）
        void maybeAutoBattle(done, newRound, actionType, actionText, extra);
        // 本轮若有孩子出生，打开非阻断提醒；名字仍由玩家回家室面板确认。
        void fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family`, { cache: "no-store" })
          .then((r) => r.ok ? r.json() : null)
          .then((d) => {
            const unnamed = (d?.family?.children || []).filter((c: FamilyChild) => !c.named);
            const bornIds = new Set<string>((done as any)?.familyBirths || []);
            const fresh = unnamed.filter((c: FamilyChild) => bornIds.has(c.id));
            // 只在本轮确有出生时主动弹；旧的待起名孩子留在家庭面板，不每轮重复打扰。
            if (fresh.length) setNewbornNotice(fresh.slice(-3));
          })
          .catch(() => {});
        setTurns((prev) => [...prev, {
          round: newRound,
          playerAction: actionText,
          narrative: done.narrative || "",
          attemptLabel: done.attemptLabel,
          attemptNote: done.attemptNote,
          attemptHint: done.attemptHint,
          inspectBrief: done.inspectBrief,
          youLines: done.youLines,
          worldLines: done.worldLines,
          worldBeat: done.worldBeat,
          timeLine: done.timeLine,
        }]);
        // 生成完毕：这一轮的开头如果在视野里（玩家正跟着流式读），就**不动**——
        // 生成途中一直在跟随底部，正文落地时玩家已经读到那儿了，再跳一次就是「瞬移」；
        // 只有这一轮整段都不在视野（玩家中途翻走了）才把开头带回眼前，而且是平滑的。
        setTimeout(() => {
          const el = document.getElementById(`turn-${newRound}`);
          if (!el) return;
          const r = el.getBoundingClientRect();
          const inView = r.top < window.innerHeight && r.bottom > 0;
          if (!inView) el.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 80);
        gameAudio.playSfx("story");
        load();
      });
      return true;
    } catch (e: any) {
      setPendingTurn(null);
      if (e.name !== "AbortError" && isSessionEndedError(e?.message)) {
        // 「游戏已结束」＝这一章的会话已收束（不是整本书完了）。
        // 不再裸报错：停到回看态，顶部横幅带「去下一章」按钮，toast 说人话。
        void markSessionEnded();
        toastSuccess("本章已收束——想接着走，点上方「去下一章」");
        return requestAccepted;
      }
      if (e.name !== "AbortError") toastError(e.message || "行动失败");
      setStatus("playing");
      // 已收到成功响应后，流式中断不保留草稿，避免重发造成重复行动；
      // 连接前就失败/被拒时返回 false，让玩家原话留在输入框里。
      return requestAccepted;
    }
  };

  // ── 回退上一轮（后悔药）：删本轮 gameState 并回滚会话，用后端权威摘要整体覆盖 ──
  const rollbackLastRound = async () => {
    if (!sessionId || round <= 1 || status !== "playing") return;
    if (
      !(await confirmDialog({
        title: `撤回第 ${round} 轮？`,
        description: "该轮叙事、物品与实体变动将一并删除，回退后可换一个行动重来。",
        confirmText: "撤回本轮",
        cancelText: "保留",
        danger: true,
      }))
    )
      return;
    setStatus("generating");
    try {
      const res = await fetch(`/api/game/state?sessionId=${encodeURIComponent(sessionId)}&round=${round}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "回退失败");
      const sm = data.summary;
      setRound(sm.currentRound || 0);
      setTotalWords(sm.totalWords || 0);
      setActiveChapter((prev) => prev ? {
        ...prev,
        sessionRound: sm.currentRound || 0,
        sessionWords: sm.totalWords || 0,
        wordCount: sm.totalWords || 0,
      } : prev);
      setPlotProgress(sm.plotProgress || 0);
      setClock(normalizeClock(sm.clock));
      setPlaces(normalizePlaces(sm.places));
      setItems((sm.items || []) as GItem[]);
      setEntities((sm.entities || []) as GEntity[]);
      setNarrative(sm.narrative || "");
      setOptions((sm.options || []) as GameOption[]);
      setTurns((prev) => prev.filter((t) => t.round <= (sm.currentRound || 0)));
      setStreamed("");
      toastSuccess(`已回退到第 ${sm.currentRound} 轮，换一个行动重来`);
      setStatus("playing");
    } catch (e: any) {
      toastError(e.message || "回退失败");
      setStatus("playing");
    }
  };

  // ── 重掷上一轮（2026-12-02 用户令「执行一轮后可撤回，也可重roll」）：
  // 撤回掉这一轮，再把玩家原话原样重发——同一行动要一个不一样的走向。
  // 走的是同一套行动机器（该掷骰还掷骰），不另起第二条生成路。
  const rerollLastRound = async () => {
    if (!sessionId || round <= 1 || status !== "playing") return;
    const last = turns[turns.length - 1];
    const redoText = (last?.playerAction || "").trim();
    if (!redoText) {
      toastInfo("这一轮没存到你的原话，重掷不了");
      return;
    }
    if (
      !(await confirmDialog({
        title: `重掷第 ${round} 轮？`,
        description: `撤回这一轮，然后用你的原话「${redoText.slice(0, 24)}${redoText.length > 24 ? "…" : ""}」重新推演——世界会给出一个不一样的走向，物品与关系变动一并重来。`,
        confirmText: "重掷",
        cancelText: "保留",
        danger: true,
      }))
    )
      return;
    setStatus("generating");
    try {
      const res = await fetch(`/api/game/state?sessionId=${encodeURIComponent(sessionId)}&round=${round}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "回退失败");
      const sm = data.summary;
      setRound(sm.currentRound || 0);
      setTotalWords(sm.totalWords || 0);
      setActiveChapter((prev) => prev ? {
        ...prev,
        sessionRound: sm.currentRound || 0,
        sessionWords: sm.totalWords || 0,
        wordCount: sm.totalWords || 0,
      } : prev);
      setPlotProgress(sm.plotProgress || 0);
      setClock(normalizeClock(sm.clock));
      setPlaces(normalizePlaces(sm.places));
      setItems((sm.items || []) as GItem[]);
      setEntities((sm.entities || []) as GEntity[]);
      setTurns((prev) => prev.filter((t) => t.round <= (sm.currentRound || 0)));
      setStreamed("");
      setStatus("playing");
      void act("custom", redoText);
    } catch (e: any) {
      toastError(e.message || "重掷失败");
      setStatus("playing");
    }
  };

  // ── 正文编辑（P1）：逐轮直接修改游戏内叙事，PATCH 落库后用权威摘要覆盖 ──
  const [editingRound, setEditingRound] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // ── 角色交互（P1 自由操作）：点人/点热点 → 交互菜单（行动即模板，后果由 AI 演）──
  const [interactChar, setInteractChar] = useState<string | null>(null);
  // 角色卡 / 个人界面
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetName, setSheetName] = useState<string | null>(null);
  // 案头（2026-11-27）：电脑端右栏那一列要列出来的「我身上的东西」
  const myItemsList = useMemo(
    () => items.filter((i) => isLocalPlayerItem(i, saga?.playAsName)),
    [items, saga?.playAsName],
  );
  /**
   * 案头「人事」（2026-11-28）：好感账里够分量的几条，按亲疏绝对值排。
   *
   * 为什么只留 |level| >= 10：这条栏的定位是「每轮扫一眼」，
   * 把擦肩而过（±1、±2）的人也列上来，就等于给了一张没用的名单——
   * 那样它跟角色卡重复，还把人挤到看不见。
   * 正负各取，先排亲的再排疏的：人在江湖，先知道谁能托付。
   */
  const ties = useMemo(() => {
    const rel = saga?.relations || {};
    return Object.entries(rel)
      .map(([name, v]) => ({ name, level: v?.level ?? 0, reason: v?.reason || "" }))
      .filter((r) => Math.abs(r.level) >= 10)
      .sort((a, b) => b.level - a.level)
      .slice(0, 4);
  }, [saga?.relations]);
  const [showGive, setShowGive] = useState(false); // 赠予：展开主角物品选择
  const interactWith = (name: string, actionType: string, text: string, extra?: Record<string, unknown>) => {
    setInteractChar(null);
    setShowGive(false);
    // target 显式带上：引擎结算好感时用它，不从正文里猜人名
    void act(actionType, text, undefined, { target: name, ...(extra || {}) } as any);
  };
  const saveEdit = async () => {
    if (editingRound == null || !sessionId) return;
    setSavingEdit(true);
    try {
      const res = await fetch("/api/game/state", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, round: editingRound, narrative: editDraft }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "保存失败");
      const sm = data.summary;
      setTotalWords(sm.totalWords || 0);
      setNarrative(sm.narrative || "");
      setItems((sm.items || []) as GItem[]);
      setEntities((sm.entities || []) as GEntity[]);
      setTurns((prev) => prev.map((t) => (t.round === editingRound ? { ...t, narrative: editDraft } : t)));
      setEditingRound(null);
      toastSuccess(`第 ${editingRound} 轮正文已更新`);
    } catch (e: any) {
      toastError(e.message || "保存失败");
    } finally {
      setSavingEdit(false);
    }
  };

  // ── 继续本章（退出后再进来不丢进度）：GET /api/game/state 拉权威摘要整体恢复 ──
  // 与「重开本章」（start 会重置会话）严格区分——这是敢退出的前提。
  const resumeChapter = async (chapter: SagaChapter) => {
    if (!chapter.sessionId) return;
    setActiveChapter(chapter);
    setSessionEnded(false);
    setStatus("generating");
    setStreamed("");
    // 换到另一章：内存里的好感增量属于上一局，留着会算到这一章头上
    relationDeltasRef.current = new Map();
    try {
      const res = await fetch(`/api/game/state?sessionId=${encodeURIComponent(chapter.sessionId)}`);
      const data = await res.json();
      if (!res.ok || !data.ok || !data.summary) throw new Error(data.error || "恢复进度失败");
      const sm = data.summary;
      setSessionId(chapter.sessionId);
      setRound(sm.currentRound || 0);
      setTotalWords(sm.totalWords || 0);
      // 战录会直接补写 GameState/GameSession；resumeChapter 拉回权威字数后，
      // 也要同步当前章对象，否则右栏仍读开战前的 activeChapter.sessionWords。
      setActiveChapter((prev) => prev && prev.id === chapter.id ? {
        ...prev,
        sessionRound: sm.currentRound || 0,
        sessionWords: sm.totalWords || 0,
        wordCount: sm.totalWords || prev.wordCount,
      } : prev);
      setPlotProgress(sm.plotProgress || 0);
      setNarrative(sm.narrative || "");
      setClock(normalizeClock(sm.clock));
      setPlaces(normalizePlaces(sm.places));
      setItems((sm.items || []) as GItem[]);
      setEntities((sm.entities || []) as GEntity[]);
      setOptions((sm.options || []) as GameOption[]);
      setTurns((sm.turns || []).map((t: any) => ({
        round: t.round, playerAction: t.playerAction, narrative: t.narrative || "",
        attemptLabel: t.attemptLabel, attemptNote: t.attemptNote,
        attemptHint: t.attemptHint, inspectBrief: t.inspectBrief,
        youLines: t.youLines, worldLines: t.worldLines, worldBeat: t.worldBeat, timeLine: t.timeLine,
      })));
      /**
       * 归档章进来是**回看**，不是继续玩（2026-11-28）。
       * idle 才是只读态：行动框不渲染，只留一条「本章已收束」的说明。
       * 若这里给 playing，玩家会在已归档的章里继续打字，后端回一句「游戏已结束」——
       * 界面允许、后端拒绝，是最难解释的一种不一致。
       */
      setStatus(chapter.status === "archived" ? "idle" : "playing");
    } catch (e: any) {
      toastError(e.message || "恢复进度失败");
      setStatus("idle");
    }
  };

  // ── 接着玩（2026-11-26）：进本自动恢复上次进度章节，不停在空列表等手动点 ──
  // 与 ?fresh=1（强制开新章）互斥：fresh 优先。用 ref 保证只自动恢复一次，
  // 玩家手动切章后不再抢回来。resumeChapter 定义在前，这里引用才合法。
  const autoResumedRef = useRef(false);
  useEffect(() => {
    if (autoResumedRef.current || !saga || activeChapter) return;
    let fresh = false;
    try { fresh = new URLSearchParams(window.location.search).get("fresh") === "1"; } catch { /* ignore */ }
    if (fresh) return; // 开新章路径自己处理
    // 按"最后玩的时间"选，不按轮次多寡（2026-11-27）：
    // 第 2 章玩了 6 轮、第 3 章刚开 1 轮时，玩家最后玩的是第 3 章 —— 按轮次排会把他送回第 2 章。
    const at = (c: SagaChapter) => Date.parse(c.sessionUpdatedAt || "") || 0;
    const resumable = [...saga.chapters]
      .filter((c) => c.sessionId && c.sessionRound > 0 && c.status !== "archived")
      .sort((a, b) => at(b) - at(a))[0];
    if (!resumable) return;
    autoResumedRef.current = true;
    void resumeChapter(resumable);
  }, [saga, activeChapter, resumeChapter]);

  /**
   * 章纲是**收束后**在后台写的（2026-11-30），页面内存里那份数据可能是几秒前的快照。
   * 所以进入归档章回看时，若还没有章纲就补拉几次；拿到即停。
   *
   * 补拉三次、间隔六秒：后台总结正常三到五秒，慢了也就十几秒。
   * 补不到就不显示——空着说明这一章正文太短不值得总结，不是坏了。
   */
  const digestTriedRef = useRef("");
  useEffect(() => {
    const c = activeChapter;
    if (!c || c.status !== "archived" || c.digest) return;
    if (digestTriedRef.current === c.id) return;
    digestTriedRef.current = c.id;
    void (async () => {
      for (let i = 0; i < 3; i++) {
        if (i) await new Promise((r) => setTimeout(r, 6000));
        try {
          const res = await fetch(`/api/game/saga/${sagaId}/chapter/${c.id}`);
          if (!res.ok) continue;
          const d = (await res.json())?.chapter?.digest;
          if (!d) continue;
          setActiveChapter((prev) => (prev && prev.id === c.id ? { ...prev, digest: d } : prev));
          return;
        } catch {
          /* 补拉失败不影响回看 */
        }
      }
    })();
  }, [activeChapter, sagaId]);

  /**
   * 收束本章之后**不自动开下一章**（2026-11-28 用户：「用户看完收尾自己去第二章」）。
   *
   * 旧行为是「收尾 + 建章 + 立刻开始写」一气做完：玩家还没读完收尾，
   * 屏幕已经跳进第二章的开场；而且这一跳要花一次模型调用，玩家没点头就花了。
   * 现在只做「备好下一章」——新章建出来、停在出发前，写不写、什么时候写由玩家点。
   */
  const openNextChapter = async (index: number, opts: { create?: boolean } = {}) => {
    setChapterReview(null);
    setSessionEnded(false);
    const existing = saga?.chapters.find((c) => c.index === index + 1);
    if (existing) {
      // 已经建过：直接坐进去（出发前，不烧模型）
      setActiveChapter(existing);
      setSessionId(null);
      setStatus("idle");
      setTurns([]);
      setRound(0);
      return;
    }
    if (opts.create === false) return;
    try {
      const res = await fetch(`/api/game/saga/${sagaId}/chapter`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "开新章失败");
      setActiveChapter({ ...data.chapter, wordCount: 0, sessionRound: 0, sessionWords: 0, sessionId: null, sessionStatus: null });
      setSessionId(null);
      setStatus("idle");
      setTurns([]);
      setRound(0);
      await load();
      toastSuccess(`第 ${index + 1} 章已备好——写一句就开`);
    } catch (e: any) {
      toastError(e.message || "开新章失败");
    }
  };

  /**
   * 静默创建下一章（2026-12-05 用户令）：
   * 本章收尾后自动把下一章建好，但**不切过去**——玩家要先看完收尾，
   * 再由人物志旁边的「前往下一章」自己跳。
   */
  const ensureNextChapter = async (currentIndex: number) => {
    if (saga?.chapters.some((c) => c.index === currentIndex + 1)) return;
    try {
      const res = await fetch(`/api/game/saga/${sagaId}/chapter`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentIndex,
          ...(activeChapter?.id ? { currentChapterId: activeChapter.id } : {}),
        }),
      });
      if (res.ok) await load();
    } catch { /* 建章失败不挡收尾展示，玩家仍可手动去下一章 */ }
  };

  /** 后台等本章记忆整理完（章纲落库），最多约 30 秒 */
  const waitForDigest = async (chapterId?: string): Promise<string> => {
    if (!chapterId) return "";
    for (let i = 0; i < 12; i++) {
      const d = await load();
      const ch = d?.chapters?.find((c) => c.id === chapterId);
      const dg = String(ch?.digest || "").trim();
      if (dg) {
        // 把纪要回填到当前章节对象，避免每次点「前往下一章」都重新等
        setActiveChapter((prev) => (prev && prev.id === chapterId ? { ...prev, digest: dg } : prev));
        return dg;
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    return "";
  };

  /** 前往目前进度的最新一章（不是固定 index+1）；没有更新的章才创建 */
  const goLatestChapter = async () => {
    const current = activeChapter?.index || 1;
    // 本章记忆还没整理完就先等——否则下一章第一轮会接不上（2026-12-05 用户令）
    if (!String(activeChapter?.digest || "").trim()) {
      toastInfo("正在整理本章记忆，稍等几秒再进下一章…");
      await waitForDigest(activeChapter?.id);
    }
    const chapters = saga?.chapters || [];
    const maxIdx = chapters.reduce((m, c) => Math.max(m, c.index), current);
    const targetIdx = maxIdx > current ? maxIdx : current + 1;
    const target = chapters.find((c) => c.index === targetIdx);
    if (target) {
      setChapterReview(null);
      setSessionEnded(false);
      setActiveChapter(target);
      setSessionId(null);
      setStatus("idle");
      setTurns([]);
      setRound(0);
      return;
    }
    await openNextChapter(current);
  };

  // ── 结束本章：AI 自动写收尾（2-3 段，按当前视角口径）→ 归档本章（想停下来时用）──
  const endChapter = async (auto = false) => {
    if (!sessionId) return;
    // 换掉原生 confirm（2026-11-27）：全站其余破坏性动作都走同一套纸本弹窗，
    // 这里弹系统框会突然变成操作系统语言，也挡不住误点「继续下一章」。
    // auto=true：字数到线自动收尾，不再多问一次。
    if (
      !auto &&
      !(await confirmDialog({
        title: "结束本章？",
        description:
          "AI 会先为这一章写 2-3 段收尾（自然落幕），然后归档。归档后仍可在左侧回看正文，也能继续本章或开新章。",
        confirmText: "结束本章",
        cancelText: "再写一会儿",
      }))
    )
      return;
    setEndingChapter(true);
    setStatus("generating");
    // 结束成功后会 setSessionId(null)，回顾/对比还要用它取世界事件，先留住
    const endingSessionId = sessionId;
    const endingRounds = round;
    const endingChapter = activeChapter;
    try {
      const res = await fetch("/api/game/end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: endingSessionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "收束失败");
      // 收尾段即时上屏：作为「本章收束」一条轮次留在正文里（同时已落库到章节 content）
      if (data.endingNarrative) {
        setTurns((prev) => [...prev, { round: (prev[prev.length - 1]?.round ?? round) + 1, playerAction: "本章收束", narrative: data.endingNarrative }]);
        // 轮次跟上：收尾本身是新一轮正文。不推的话顶栏写「969 字 ／ 1 轮」，
        // 而正文里明明摆着「第 2 轮 本章收束」——同一屏两个数，玩家只会觉得坏了。
        setRound((prev) => Math.max(prev, endingRounds + 1));
      }
      if (data.totalWords) setTotalWords(data.totalWords);
      // 归档也要把轮次补上：它是回看时「这一章玩了多少轮」的唯一依据
      setActiveChapter((prev) => (prev
        ? {
            ...prev,
            // 收尾时模型顺带给的章名（2026-11-29）：不给的话标题要等下次 load 才变，
            // 而玩家此刻正盯着这一页——名字当场换，才算"这一章叫这个名字"。
            title: (data as { chapterTitle?: string }).chapterTitle || prev.title,
            status: "archived",
            wordCount: data.totalWords || prev.wordCount,
            sessionRound: Math.max(prev.sessionRound || 0, endingRounds),
            sessionWords: data.totalWords || prev.sessionWords,
            sessionId: endingSessionId,
          }
        : prev));
      setSessionId(null);

      /**
       * 章末回顾（第 19 项）：不是一句 toast 就完事。
       * 四项都只读已有状态，一项没有就不渲染那一行。
       */
      // 1) 新增物品：acquiredRound >= 1 才是本程拿到的（0 = 上一章留存）
      const gained = new Map<string, number>();
      for (const it of items) {
        if ((it.acquiredRound ?? 0) < 1) continue;
        const name = (it.name || "").trim();
        if (!name) continue;
        gained.set(name, (gained.get(name) || 0) + Math.max(1, it.quantity || 1));
      }
      const recapItems = [...gained.entries()].slice(0, 5).map(([name, quantity]) => ({ name, quantity }));

      // 2) 关系：本程 SSE 回执里 engine 真入账的增量（刷新过的会话这里会是空的 → 少显示一行）
      const recapRelations = [...relationDeltasRef.current.entries()]
        .filter(([, delta]) => delta !== 0)
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
        .slice(0, 5)
        .map(([name, delta]) => ({ name, delta }));

      // 3) 大事：事件簿里 major 且落在本程轮次内的最后三条（按时间顺序展示）
      let recapEvents: string[] = [];
      try {
        const er = await fetch(`/api/game/extensions?sessionId=${encodeURIComponent(endingSessionId)}`);
        const ed = await er.json();
        const evs = ((ed?.extensions?.worldEvents || []) as Array<{ text?: string; importance?: string; round?: number }>)
          .filter((e) => e && e.importance === "major" && (e.round ?? 0) >= 1 && String(e.text || "").trim());
        recapEvents = evs.slice(-3).map((e) => String(e.text).trim());
      } catch {
        // 事件簿拿不到就不显示这一项——不补零、不猜
        recapEvents = [];
      }

      const recap: ChapterRecapData = {
        chapterIndex: endingChapter?.index,
        chapterTitle: (data as { chapterTitle?: string }).chapterTitle || endingChapter?.title,
        rounds: endingRounds,
        words: data.totalWords || totalWords,
        items: recapItems,
        relations: recapRelations,
        events: recapEvents,
      };

      /**
       * 导出对比（第 20 项）：后端把两份正文都给了。
       * 判据用全站唯一的 shouldEnterCompare（原有内容非空且新内容非空）——
       * 空章首次收束没有对照物，直接给回顾卡，不拿一张空纸让人选。
       */
      const originalContent = typeof data.originalContent === "string" ? data.originalContent : "";
      const finalContent = typeof data.finalContent === "string" ? data.finalContent : "";
      // 自动收尾绝不能把收尾正文挡在对比面板后面——玩家要先读完收尾
      if (!auto && shouldEnterCompare(originalContent, finalContent) && originalContent.trim() !== finalContent.trim()) {
        setExportError(null);
        setExportCompare({ original: originalContent, next: finalContent, chapterId: data.sagaChapterId || null, recap });
      } else {
        setChapterReview(recap);
        // 收尾不是"故事结束"（2026-11-29）：下一章已经备好了，只是还没开笔。
        // 2026-12-01：指引对准真按钮——正文顶部横幅上那颗「去第 N 章」，
        // 过去叫「继续下一程」，界面上根本没有叫这个的按钮。
        const nextIdx = (data as { nextChapterIndex?: number }).nextChapterIndex;
        toastSuccess(
          nextIdx
            ? `收尾写好了，本章归档。第 ${nextIdx} 章已备好——想接着走，点上方「去第 ${nextIdx} 章」`
            : "AI 已为本章写好收尾，本章已归档",
        );
      }
      setStatus("idle");
      // 自动把下一章建好，但不切过去——玩家看完收尾自己点「前往下一章」
      void ensureNextChapter(endingChapter?.index || activeChapter?.index || 1);
      // 后台等章纲落库并刷新章节数据，玩家点「前往下一章」时不必干等
      void waitForDigest(endingChapter?.id);
      load();
    } catch (e: any) {
      toastError(e.message || "收束失败");
      setStatus("playing");
    } finally {
      setEndingChapter(false);
    }
  };

  /**
   * 章名风格（2026-11-29 用户：「每章自动给章名（可自定义选择风格）」）。
   * 只改这一个开关：后端会把其余世界开关合并保留，不会顺手把"全开"冲回默认。
   */
  const [titleStyleBusy, setTitleStyleBusy] = useState(false);
  const setTitleStyle = async (style: "classic" | "plain" | "suspense" | "off") => {
    if (!saga) return;
    setTitleStyleBusy(true);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world: { chapterTitleStyle: style } }),
      });
      if (!res.ok) throw new Error("没存上");
      await load();
      toastSuccess(style === "off" ? "不再自动起章名，仍叫「第 N 章」。" : "往后收的章，按这个味道起名。");
    } catch (e: any) {
      toastError(e?.message || "没存上");
    } finally {
      setTitleStyleBusy(false);
    }
  };

  /**
   * 对比落定（第 20 项）：
   *  - 「用游戏写的」= 后端已经写进去的那份，什么都不用做；
   *  - 「保留原正文」= 把 originalContent 回写进本章，再刷新章节字数。
   * 回写失败就**停在这张卡上**并如实报错（让玩家改选「用游戏写的」），绝不假装成功。
   */
  const keepOriginalContent = async () => {
    const target = exportCompare;
    if (!target || exportBusy) return;
    if (!target.chapterId) {
      setExportError("拿不到本章 id，无法回写。可先用「用游戏写的」收下这一章。");
      return;
    }
    setExportBusy(true);
    setExportError(null);
    try {
      /**
       * 走 `PATCH .../chapter`（body 里带 chapterId），不是 `.../chapter/{id}`：
       * 后者是给"改标题/章纲"用的，`status === "archived"` 会被 400 挡掉，
       * 而这里要改的恰恰是刚归档的那一章。前者白名单只有 content。
       */
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/chapter`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chapterId: target.chapterId, content: target.original }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || "回写原正文失败");
      }
      setExportCompare(null);
      setChapterReview(target.recap);
      toastSuccess("已保留本章原正文");
      void load();
    } catch (e: any) {
      // 不关弹窗：玩家还能改选「用游戏写的」，不会两头落空
      setExportError(e?.message || "回写原正文失败");
    } finally {
      setExportBusy(false);
    }
  };

  const keepExportedContent = () => {
    const target = exportCompare;
    if (!target || exportBusy) return;
    setExportCompare(null);
    setChapterReview(target.recap);
    toastSuccess("已收下游戏写的正文");
  };

  // ── 新章 ──
  const createChapter = async () => {
    try {
      const res = await fetch(`/api/game/saga/${sagaId}/chapter`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: chapterTitle.trim() || undefined, outline: chapterOutline.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "新建失败");
      /**
       * 多开会话是允许的（有人想同时推两条线），但必须说一声——
       * 真机踩到：建了新章，旧章仍 active，左目录里两章都写"第 N 轮"，
       * 玩家以为进度错乱。这里点名哪一章还开着，并给出切回的路。
       */
      const stillOpen = (saga?.chapters || []).filter(
        (c) => c.status !== "archived" && c.sessionRound > 0 && c.id !== data.chapter?.id
      );
      if (stillOpen.length > 0) {
        toastInfo(
          `第 ${stillOpen.map((c) => `${c.index} 章（第 ${c.sessionRound} 轮）`).join("、")} 还开着，左「目」目录可切回`
        );
      } else {
        toastSuccess("新章已建");
      }
      setShowNewChapter(false);
      setChapterTitle("");
      setChapterOutline("");
      load();
    } catch (e: any) {
      toastError(e.message || "新建失败");
    }
  };

  const renameChapter = async (c: SagaChapter) => {
    const t = prompt("修改章节名", c.title);
    if (!t || !t.trim()) return;
    await fetch(`/api/game/saga/${sagaId}/chapter/${c.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: t.trim() }),
    });
    load();
  };

  // ── 换视角（2026-11-26）：死亡闸门 + 两分支 + 自动切下一章 ──
  // 主角活着不许换人（服务端也拦）；死后可选「接受死亡转目送」或「扮演凶手等他人」。
  // 换完必须切下一章才继续叙事——视角变了，旧的这一章是死者的最后记忆，不该接着演。
  const doSwitchView = async (mode: "accept-death" | "take-over", target?: string) => {
    setStatus("generating");
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/switch-view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, target }),
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || "换视角失败");
      toastSuccess(mode === "accept-death"
        ? "主角已死——转为目送视角，故事继续"
        : `现在扮演「${target}」——下一章从 TA 的视角开始`);

      // 收束当前章（死者最后一章）→ 建下一章 → 用新视角开场
      if (sessionId) {
        try { await fetch("/api/game/end", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }); } catch { /* 收束失败不挡换人 */ }
      }
      const cres = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/chapter`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
      });
      const cdata = await cres.json();
      setSheetOpen(false);
      setInteractChar(null);
      await load();
      if (cres.ok && cdata.chapter) {
        setActiveChapter(null);
        await startChapter({ ...cdata.chapter, wordCount: 0, sessionRound: 0, sessionWords: 0, sessionId: null, sessionStatus: null });
      }
    } catch (e: any) {
      toastError(e.message || "换视角失败");
      setStatus("playing");
    }
  };

  // 旧的 setPlayAs（随时 PATCH playAsName 瞬间换人）已删除——2026-11-26：
  // 那是绕过死亡闸门的后门。换人统一走 doSwitchView（服务端闸门 + 下一章）。

  // ── 叙事视点（三档）：第一人称亲历 / 第三人称小说镜头 / 群像上帝·GM ──
  const setNarrativeMode = async (mode: string) => {
    try {
      const res = await fetch(`/api/game/saga/${sagaId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ narrativeMode: mode }),
      });
      if (!res.ok) throw new Error("切换失败");
      const label = mode === "god" ? "上帝：写什么就成为事实，荒诞无上限" : mode === "third" ? "小说：镜头跟随，不合剧情时转成波折" : "沉浸：受距离与条件约束，成败真算";
      if (mode === "god") setLeftTab("plot"); // 暗线账本在「情节」页，切过去就能看见
      toastSuccess(label);
      load();
    } catch (e: any) {
      toastError(e.message || "切换失败");
    }
  };

  /**
   * 群像制开关（2026-12-01）。
   *
   * 群像=多视角：没有固定主角，playAsName 语义升级为「当前镜头位的人」——
   * 可空（跟上帝一样全知）、可随时换（不设死亡闸门、不切章）。
   * 开群像时若档位还停在「沉浸」（一人称要有一个"此身"才能代入），
   * 顺同一个请求把档位拨到「小说」——两个 PATCH 合一个，不留中间态。
   */
  const setEnsemble = async (on: boolean) => {
    try {
      const body: Record<string, unknown> = { ensemble: on };
      if (on && (saga?.narrativeMode || "first") === "first") body.narrativeMode = "third";
      const res = await fetch(`/api/game/saga/${sagaId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("切换失败");
      toastSuccess(on
        ? "群像制：没有固定主角，镜头可随时跟随任何人（包括反派）"
        : "已回到主角制：一人称沉浸扮演回归");
      load();
    } catch (e: any) {
      toastError(e.message || "切换失败");
    }
  };

  /** 群像制下换镜头：随时可换，PATCH 一次就生效（下一轮正文从新人续写），不切章 */
  const setCameraPerson = async (name: string) => {
    try {
      const res = await fetch(`/api/game/saga/${sagaId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playAsName: name || null }),
      });
      if (!res.ok) throw new Error("切换失败");
      toastSuccess(name ? `镜头转向「${name}」——下一轮从 TA 那边写` : "已转回群像（不固定跟随）");
      load();
    } catch (e: any) {
      toastError(e.message || "切换失败");
    }
  };

  const deleteChapter = async (c: SagaChapter) => {
    if (
      !(await confirmDialog({
        title: `删除第 ${c.index} 章「${c.title}」？`,
        description: `该章的全部轮次${c.status === "archived" ? "与正文" : ""}会一并删除，不可恢复。`,
        confirmText: "删除",
        cancelText: "保留",
        danger: true,
      }))
    )
      return;
    await fetch(`/api/game/saga/${sagaId}/chapter/${c.id}`, { method: "DELETE" });
    if (activeChapter?.id === c.id) { setActiveChapter(null); setSessionId(null); setStatus("idle"); }
    load();
  };

  // 语义热点候选（P1 万物可交互）：场景实体 + 背包物品 + 角色卡名兜底（详情 API 全量返回，含待审）。
  // 实测 LLM 偶尔漏打 NE| 标记——角色卡名兜底保证正文里的人名必然可点。
  // 正文补扫（2026-11-26）：模型漏打 NE| 时，老黄这类反复出现的固定称呼
  // 从已落库正文里捞出来当热点——只让可点，不建卡（点开走语义降级）。
  const knownForScan = [
    ...entities.map((e) => e.name), ...detectedNames,
    ...(saga?.hotspotNames || []), ...items.map((i) => i.name),
  ];
  const scannedAddresses = useMemo(() =>
    scanRepeatedAddresses(turns.map((t) => t.narrative), knownForScan),
    // turns 变化才重扫；knownForScan 每轮新数组，用长度+内容做稳定 key
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turns, knownForScan.join("|")]);
  const scannedBrief = (name: string) =>
    addressBrief(turns.map((t) => t.narrative), name);

  /**
   * 补扫到的固定称呼 → 自动落空壳角色卡（2026-11-26 用户："这个时候老黄应该有卡"）。
   * 之前补扫只让正文可点、不建卡——玩家点开"老黄"看到的是"路人·尚未建卡"，
   * 反复出现十次的人攒不进名录。现在与 NE| 检测统一走同一条落卡函数（幂等合并）。
   * 三道保险：① 补扫本身已过构词+名词后缀+STOP_WORDS；② persistDetectedCharacter
   * 再挡泛称；③ settledRef 记名字，一个名字只落一次，不每轮重复 PATCH。
   * 落卡不可靠也不影响游玩——落失败仍能点、仍走语义降级。
   */
  /**
   * 称呼归组（2026-11-26 修「老黄=老九」）：补扫只会产出「老黄」「老九」这种两字，
   * 全名要靠正文里的显式证据拼回来——「我黄老九」自报、「那个黄老九」同段拼字。
   * 归组后：主名（黄老九）建一张卡并写上 aliases，简称不再各建一张。
   * 正文里每个称呼仍然可点（hotspotNames 用原始 scannedAddresses），点任一都定向到主卡。
   */
  const addressGroups = useMemo(() =>
    groupAddresses(turns.map((t) => t.narrative), scannedAddresses),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turns, scannedAddresses]);

  const scanCardSettledRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const g of addressGroups) {
      const key = g.primary;
      if (scanCardSettledRef.current.has(key)) continue;
      scanCardSettledRef.current.add(key);
      void persistDetectedCharacter(sagaId, g.primary, "character", scannedBrief(g.primary), {
        aliases: g.aliases,
      });
      // 右侧信息流同步显示"从正文收录成卡"——用户要的"被精准收集"要看得见
      if (!isGenericName(g.primary)) {
        const aliasNote = g.aliases.length ? `（又名${g.aliases.slice(0, 3).join("/")}）` : "（正文收录）";
        fireDiscovery(`角色卡·${g.primary}${aliasNote}`, "world");
      }
    }
    // scannedAddresses 用 turns 做稳定 key；scannedBrief 每次新函数，故意不进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressGroups, sagaId]);

  /**
   * 可点词典（2026-11-27）：名字 → 类型。
   *
   * 原来是一个纯字符串数组，人和物共用一个样式，地名压根不在里面。
   * 现在四类各有自己的色与线型；来源按可靠度分四层（后写的覆盖先写的）：
   *   人物名单（角色卡 / 语义检测 / 归组别名） < 世界书（category 定类） < 会话实体 < 背包物品
   */
  const hotspotIndex = buildHotspotIndex({
    characters: [
      ...detectedNames, // 语义检测到的名字常驻，换轮不丢
      ...addressGroups.flatMap((g) => [g.primary, ...g.aliases]),
      ...(saga?.hotspotNames || []),
    ],
    /**
     * 世界卡两路合流（2026-11-30）：建本时的世界书快照 + 账本里长出来的卡。
     * 后者是运行时的真相（新势力、新地点都在账本里），不并进来等于
     * 只认开盘那天的世界，后面长出来的一律当路人。
     */
    lore: [...(saga?.loreEntries || []), ...(saga?.cardIndex || [])],
    entities,
    items,
  });

  // 语义检测统计只作后台机制，不上屏（2026-11-26 用户："这个玩意是后台的，不放前台"）。
  // 玩家能看见的只有「一会儿就消失的彩色浮体」——那是世界的回执，不是系统的仪表盘。

  /**
   * 打开一个人（2026-11-28）：先问「这是不是我自己」。
   *
   * 正文里主角的名字也是热点，点它原本会开出「对自己辱骂/偷自己东西」那一类面板。
   * 主角只有一个入口——他自己的角色卡。别人走交互面板。
   */
  /**
   * 卡名索引（2026-11-30）：账本世界卡的标题、类别、触发词。
   *
   * 触发词是必须的：世界卡是一堆卡，正文里的名字常只写在触发词里——
   * 「照夜刀」在「逆刃刀魂（金手指）」的 keys 里，「临江渡」在「九域三十六州地理」的 keys 里。
   * 只拿标题匹配，这两个都找不到，于是每次点都新建一张重复卡。
   * 仍然不带正文——主响应每轮都拉。
   */
  const cardIndex = useMemo(
    () =>
      (saga?.cardIndex || [])
        .map((c) => ({
          title: String(c.title || "").trim(),
          category: String(c.category || ""),
          keys: (Array.isArray(c.keys) ? c.keys : []).map((k) => String(k || "").trim()).filter(Boolean),
        }))
        .filter((c) => c.title && c.category),
    [saga?.cardIndex]
  );

  /**
   * 背包物名 → 物品卡（2026-11-30）。
   *
   * 三个键都登记：标题、别名、触发词。因为背包里的名字不一定等于卡名——
   * 物品改名后旧名只活在 aliases 里（「裹布的剑」→「神龙剑」），
   * 只按标题查，改名那次以后背包里那把剑就再也对不上词条，图也就不显示了。
   */
  const itemCardByName = useMemo(() => {
    const m = new Map<string, NonNullable<SagaDetail["cardIndex"]>[number]>();
    for (const c of saga?.cardIndex || []) {
      if (c.category !== "item") continue;
      for (const raw of [c.title, ...(c.aliases || []), ...(c.keys || [])]) {
        const k = String(raw || "").trim();
        if (k && !m.has(k)) m.set(k, c);
      }
    }
    return m;
  }, [saga?.cardIndex]);

  /**
   * 物品外观图（2026-11-30）。
   *
   * 用户：「物品也都有外貌介绍用于生图，物品栏同样显示」。
   * 图落盘在服务端，这里只负责「有没有图 / 版本几 / 点一下画一张」。
   *
   * 失败要说话：生图失败最常见的原因是没配 Key，静默的话玩家只会觉得"坏了"。
   */
  const [itemDrawing, setItemDrawing] = useState(false);
  const [itemDrawErr, setItemDrawErr] = useState<string | null>(null);
  const detailItemCard = detailItem ? itemCardByName.get(detailItem.name) : undefined;
  const drawItemImage = useCallback(
    async (name: string) => {
      const card = itemCardByName.get(String(name || "").trim());
      if (!card?.cardId || itemDrawing) return;
      setItemDrawing(true);
      setItemDrawErr(null);
      try {
        const r = await fetch(`/api/game/saga/${sagaId}/items/image`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cardId: card.cardId, generate: true }),
        });
        const j = await r.json().catch(() => ({}));
        if (j?.ok) await load();
        else setItemDrawErr(String(j?.error || "生成失败"));
      } catch (e: any) {
        setItemDrawErr(e?.message || "生成失败");
      } finally {
        setItemDrawing(false);
      }
    },
    [itemCardByName, itemDrawing, sagaId, load]
  );

  const openSomeone = useCallback(
    (name: string) => {
      const me = saga?.playAsName || "";
      if (me && name === me) {
        setSheetName(me);
        setSheetOpen(true);
        return;
      }
      /**
       * 先判类别再开卡（2026-11-30）。
       *
       * 原来这里无条件 `setInteractChar`——不管点的是人是地是物是势，一律开人物面板。
       * 于是点「镇武司」（一个势力）出来「路人·镇武司」，还带着五层属性、交谈、套话，
       * 而它根本没有这些。改法不是给人物面板加判断，是**先问这张卡是什么**。
       *
       * 第二版（同日傍晚）：**落到那一张卡**，不是只切板块。
       * `resolveClickTarget` 会返回命中的卡名——点「照夜刀」回来的 title 是
       * 「逆刃刀魂（金手指）」，点「临江渡」回来的是「九域三十六州地理」。
       * 有 title 就展开那张卡；没有才把玩家点的名字当新建标题。
       */
      const target = resolveClickTarget({
        name,
        hotspotKind: hotspotIndex.get(name),
        isKnownPerson: (saga?.hotspotNames || []).includes(name),
        /**
         * 背包里的东西是硬证据（2026-11-30 用户：「包括物品都需要有对应」）。
         * 刚捡的「铜钱」不在任何卡里、后缀表也认不出（「钱」不是物件后缀），
         * 没有这一条就会落到人物面板，问一枚铜钱什么脾气。
         */
        isKnownItem: items.some((i) => i.name === name),
        cards: [...(saga?.loreEntries || []), ...cardIndex],
      });
      if (target.kind === "card") {
        setWorldFocus(target.category);
        setWorldFocusName(target.title || name);
        setWorldOpen(true);
        return;
      }
      setInteractChar(name);
    },
    [saga?.playAsName, saga?.hotspotNames, saga?.loreEntries, cardIndex, hotspotIndex, items]
  );

  /**
   * 正文点到名字 → 定向（2026-11-26）。
   * 先查**本地归组**（刚扫出来的，不用等落卡刷新），再退回服务端卡上的 aliases。
   * 两处都没有证据就原样打开，走 semanticBrief 语义降级——绝不靠「老黄像黄老九」硬并。
   */
  const pickHotspot = useCallback((raw: string) => {
    const local = addressGroups.find((g) => g.primary === raw || g.aliases.includes(raw));
    const target = local
      ? local.primary
      : resolveSemanticTarget(raw, saga?.sheetAliases || []).target;
    openSomeone(target);
  }, [addressGroups, saga?.sheetAliases, openSomeone]);

  // 换人闸门（2026-11-26）：服务端权威判定主角是否已死，前端不自行猜。
  // 引擎只在正文明写 RESULT|丧命 且动词 kill 时才写这个标记——不从"死"字或骰面猜。
  const protagonistDead = !!saga?.protagonistDead;

  if (notFound) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center">
        <p className="text-sm text-[var(--nv-text-secondary)]">游戏本不存在或已删除</p>
        <Button onClick={() => router.push("/gamesaga")} className="btn-ghost mt-4 rounded-xl px-4 py-2 text-sm">返回游戏本</Button>
      </div>
    );
  }
  if (!saga) {
    return <div className="flex justify-center py-20"><LoadingDots label="加载游戏本" /></div>;
  }

  const activeChapterOutline = activeChapter?.outline || null;

  return (
      <div
      data-game-theme="paper"
      className={`game-root relative flex h-screen flex-col overflow-hidden bg-[var(--nv-void)] text-[var(--nv-text-secondary)] font-sans${zen ? " nv-zen" : ""}`}
    >
      {/* 阅读设置与专注模式的全部样式改动都收在这里（不改 globals.css）：
          - 正文只吃两个 CSS 变量，默认值兜底；
          - 专注时只收起书脊与书口两栏，正文与输入列不动。 */}
      <style>{`
        .nv-saga-body .zm-prose {
          font-size: var(--nv-prose-size, 19px);
          line-height: var(--nv-prose-leading, 2.02);
        }
        .nv-zen .zm-spine,
        .nv-zen .zm-edge { display: none; }
      `}</style>

      {/* 渲染填表 · 正文右侧「检索到的信息」：一条一色（物品朱/线索靛/角色卡金褐…），
          显示 4 秒后自己消失，不用点确定。骰盘打开时整体让位淡出，不与投掷动画抢戏。 */}
      {discoveries.length > 0 && (
        <div className="zm-float-stack" data-dice={dice ? "1" : "0"}>
          {discoveries.map((d, i) => {
            const dv = parseDiscovery(d.label, d.kind ? { kind: d.kind } : undefined);
            return (
              <div
                key={d.id}
                className={`zm-float ${dv.kind}`}
                style={{ animationDelay: `${staggerDelays(discoveries.length)[i] || 0}ms` }}
                onClick={() => dismissDiscovery(d.id)}
                title="点一下收起"
              >
                <span className="zm-float-cat">{dv.cat}</span>
                <span className="zm-float-text">{dv.text}</span>
                {dv.sub && <span className="zm-float-sub">{dv.sub}</span>}
              </div>
            );
          })}
        </div>
      )}

      {/* 顶栏：纸本薄条（不是暗色玻璃） */}
      <div className="relative z-40 mb-0 flex shrink-0 items-center justify-between gap-3 border-b border-[var(--nv-border-2)] px-4 py-1.5">
        <div className="flex min-w-0 items-center gap-3">
          {/* 退出游戏：用户反馈「进去退不出去」——从 16px 图标改为带文字的明显按钮 */}
          <button
            onClick={async () => {
              // 退出不丢进度，但也没收束——两件事说清楚，别让人以为"退出即保存正文"
              if (status === "playing") {
                const go = await confirmDialog({
                  title: "退出这一程？",
                  description:
                    "现在离开不会丢进度，从游戏本列表点回来还能接着玩；但这一程要等「结束本章」才会写进章节正文。",
                  confirmText: "退出",
                  cancelText: "继续玩",
                });
                if (!go) return;
              }
              router.push("/gamesaga");
            }}
            className="zm-topctl"
            title="退出游戏模式，返回游戏本列表（进度已保存）"
          >
            <Icon name="arrowLeft" size={13} /> 退出
          </button>
          {/* 地图独立页（2026-12-02 用户令「外接也有一个前端入口」）：
              不用钻行囊抽屉，顶栏直达；与抽屉里那份窄栏摘要同一个去处 */}
          <button
            onClick={() =>
              router.push(`/gamesaga/${sagaId}/map${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ""}`)
            }
            className="zm-topctl"
            title="地图：看世界全貌、前往别处、给地点画图（独立页）"
          >
            <Icon name="map" size={13} /> 地图
          </button>
          {/*
            导入（2026-12-12 改）：
            · 原来只有「派生自小说项目」的本才有导入按钮，从零开的局根本没有入口；
            · 现在按钮常在。有关联项目 → 四档全开（抽卡同步进本，第四档落游戏章节）；
              没有项目 → 只开「章节 · 逐章放入」，整本书按章直接进这一本。
          */}
          <button
            onClick={() => setShowImport(true)}
            className="zm-topctl"
            title="导入书稿：按章切分后放进这一本；有小说项目时还能抽取角色与世界观并同步进来，已有内容不覆盖"
          >
            <Icon name="download" size={13} /> 导入
          </button>
          {showImport && (
            <ImportWizard
              projectId={saga?.projectId ?? sagaId}
              initialMode={saga?.projectId ? "auto" : "chapters"}
              allowedModes={saga?.projectId ? undefined : ["chapters"]}
              existingNames={[
                ...(saga?.hotspotNames ?? []),
                ...(saga?.loreEntries ?? []).map((l) => l.title),
              ]}
              chapterApi={async (payload) => {
                const r = await fetch(`/api/game/saga/${sagaId}/chapters/import`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ ...payload, title: saga?.title }),
                });
                const d = await r.json().catch(() => ({}));
                return d && typeof d === "object" ? d : {};
              }}
              onClose={() => setShowImport(false)}
              onImported={async () => {
                setShowImport(false);
                if (!saga?.projectId) {
                  toastSuccess("章节已按序放进这一本");
                  await load();
                  return;
                }
                try {
                  const r = await fetch(`/api/game/saga/${sagaId}/sync-import`, { method: "POST" });
                  const d = await r.json().catch(() => ({}));
                  if (!r.ok) {
                    toastError(d.error || "同步到游戏本失败");
                  } else {
                    toastSuccess(
                      `已同步：角色 ${d.addedCharacters ?? 0} · 设定 ${d.addedLore ?? 0} · 世界卡 ${d.addedWorldCards ?? 0}`,
                    );
                    await load();
                  }
                } catch {
                  toastError("同步到游戏本失败（网络错误）");
                }
              }}
            />
          )}
          <div className="min-w-0">
            {/* 用户反馈：原 text-lg 粗黑太大太丑——书名收成一行小楷（书脊口径），信息行缩到 10px */}
            {editingTitle ? (
              <input
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void saveTitle()}
                onKeyDown={(e) => { if (e.key === "Enter") void saveTitle(); if (e.key === "Escape") setEditingTitle(false); }}
                style={{ fontFamily: "var(--zm-kai)" }}
                className="w-full border-b border-[var(--zm-zhu)] bg-transparent text-[15px] font-semibold leading-tight tracking-wide text-[var(--nv-text-primary)] outline-none"
                aria-label="世界名称"
              />
            ) : (
              <h1
                onClick={() => { setTitleDraft(saga.title); setEditingTitle(true); }}
                title="点击给这个世界改名"
                style={{ fontFamily: "var(--zm-kai)" }}
                className="truncate text-[15px] font-semibold leading-tight tracking-wide text-[var(--nv-text-primary)] cursor-pointer hover:text-[var(--zm-zhu)]"
              >{saga.title}</h1>
            )}
            <p className="truncate text-[11px] leading-tight text-[var(--nv-text-tertiary)]">
              {saga.sourceBookName ? `${saga.projectId ? "前传" : "世界书"}：《${saga.sourceBookName}》 · ` : ""}{saga.chapters.length} 章
              {saga.narrativeMode === "god"
                ? " · 上帝视角（不扮演任何人）"
                : saga.ensemble
                  ? ` · 群像多视角${saga.playAsName ? ` · 跟随 ${saga.playAsName}` : ""}`
                  : saga.playAsName
                    ? ` · ${saga.narrativeMode === "third" ? "跟随" : "扮演"} ${saga.playAsName}`
                    : ""}
              {activeChapter ? ` · 第 ${round} 轮 · ${totalWords} 字` : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {/* 玩法教程（本页直达） */}
          <button onClick={() => setShowTutorial(true)} className="zm-topctl" title="怎么玩：模式区别 / 背包世界 / 发现提示">
            <Icon name="lightbulb" size={12} /> 指引
          </button>
          {/* 三档玩法：差别在「世界怎么回应你」，不是人称。
              群像制（2026-12-01）下没有「沉浸一人称」——没有固定此身可代入，选项收起；
              老本开着群像又停在沉浸档的，小说档亮着（引擎已映射为小说演）。 */}
          <div
            className="zm-seg"
            title="沉浸（推荐）：以角色身份行动，受距离与条件约束，成败据实结算；小说：第三人称镜头，不合剧情时转为波折而非拒绝；上帝：不扮演任何角色，所述即为事实"
          >
            {([
              ...(saga.ensemble ? [] : [{ v: "first", label: "沉浸", icon: "user" }] as const),
              { v: "third", label: "小说", icon: "book" },
              { v: "god", label: "上帝", icon: "eye" },
            ] as const).map((m) => {
              const on = (saga.narrativeMode || "first") === m.v || (saga.ensemble && m.v === "third" && (saga.narrativeMode || "first") === "first");
              return (
                <button
                  key={m.v}
                  onClick={() => { if (!on) setNarrativeMode(m.v); }}
                  className={on ? (m.v === "god" ? "on-god" : "on") : ""}
                >
                  <Icon name={m.icon as IconName} size={11} /> {m.label}
                </button>
              );
            })}
          </div>
          {/* 叙事体制（2026-12-01）：主角制/群像制。群像=多视角，无固定主角，
              镜头可随时跟随任何人——多反派视角、主角死了镜头自然挪走，都不用走闸门。 */}
          <button
            onClick={() => void setEnsemble(!saga.ensemble)}
            className={`zm-topctl${saga.ensemble ? " text-[var(--nv-creative)]" : ""}`}
            title={saga.ensemble
              ? "群像制（开）：无固定主角，镜头可随时跟随任何人。点这里关掉，回到主角制。"
              : "群像制（关）：固定一个主角此身。点这里开群像——多视角故事、多反派视角、主角中途退场都不受此身限制。"}
          >
            <Icon name="users" size={11} /> {saga.ensemble ? "群像·开" : "群像"}
          </button>
          {/* 交互模式开关（P0-4）：自由叙事 / 跑团检定 */}
          <select
            value={saga.rollMode || "free"}
            onChange={async (e) => {
              const mode = e.target.value;
              try {
                const res = await fetch(`/api/game/saga/${sagaId}`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ rollMode: mode }),
                });
                if (!res.ok) throw new Error();
                toastSuccess(mode === "tabletop" ? "跑团检定已开启：对抗行动将掷骰定结果" : "已切换为自由叙事模式");
                gameAudio.playSfx("story");
        load();
              } catch {
                toastError("切换失败");
              }
            }}
            title="自由叙事=AI 裁决一切；跑团检定=对抗行动掷骰定结果，AI 只演不判"
            className="zm-topctl"
          >
            <option value="free">自由叙事（无骰子）</option>
            <option value="tabletop">跑团检定（对抗掷骰）</option>
          </select>
          {/* 战录：切磋入口在人物卡（⚔），正文打起来自动接战；这里只回看 */}
          <button
            onClick={openLastBattle}
            className="zm-topctl"
            title="战斗记录：回看已经打过的战斗与切磋推演"
          >
            <Icon name="swords" size={11} /> 战录{battles.length > 0 ? ` ${battles.length}` : ""}
          </button>
          {/* 重骰难度档：简单=无限重骰 / 困难=3 次 / 真实=不可重骰 */}
          {saga.rollMode === "tabletop" && (
            <select
              value={saga.rollDifficulty || "hard"}
              onChange={async (e) => {
                try {
                  const res = await fetch(`/api/game/saga/${sagaId}`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ rollDifficulty: e.target.value }),
                  });
                  if (!res.ok) throw new Error();
                  const label = e.target.value === "easy" ? "简单（无限重骰）" : e.target.value === "real" ? "真实（不可重骰）" : "困难（3 次重骰）";
                  toastSuccess(`难度已调为${label}`);
                  gameAudio.playSfx("story");
        load();
                } catch {
                  toastError("切换失败");
                }
              }}
              title="简单=无限重骰；困难=每章 3 次重骰；真实=骰出什么是什么，不能重骰"
              className="zm-topctl"
            >
              <option value="easy">难度：简单</option>
              <option value="hard">难度：困难</option>
              <option value="real">难度：真实</option>
            </select>
          )}
          {/* 扮演选择（2026-11-26 重做）：活着锁死，只有主角死亡判定成立才准换视角。
              此前这里随时可下拉换人＝瞬间换人 bug，与"换人就是换视角、要切下一章"冲突。 */}
          {saga.narrativeMode !== "god" && saga.playAsCandidates.length > 0 && !saga.ensemble && (
            <select
              value={saga.playAsName || ""}
              onChange={(e) => {
                if (!protagonistDead) return;
                void doSwitchView("take-over", e.target.value);
              }}
              disabled={!protagonistDead}
              title={protagonistDead
                ? "主角已死——选一个角色，从 TA 的视角开始下一章"
                : "换人锁定：主角死亡判定成立后才可换视角（在角色卡走死亡抉择）"}
              className="zm-topctl"
            >
              <option value={saga.playAsName || ""}>
                {protagonistDead ? "选择接替者…" : `扮演：${saga.playAsName || "主角"}（在世·锁定）`}
              </option>
              {protagonistDead && saga.playAsCandidates.filter((c) => c.name !== saga.playAsName).map((c) => (
                <option key={c.name} value={c.name}>接替：{c.name}{c.role ? `（${c.role}）` : ""}</option>
              ))}
            </select>
          )}
          {/* 群像制（2026-12-01）：同一个位置换成「跟随」——没有死亡闸门、没有「锁定」字样，
              随时可换、可空（空=纯群像全知）。 misunderstanding 的根源就是给群像标一个「锁定」的人。 */}
          {saga.ensemble && saga.narrativeMode !== "god" && saga.playAsCandidates.length > 0 && (
            <select
              value={saga.playAsName || ""}
              onChange={(e) => void setCameraPerson(e.target.value)}
              title="镜头位：这一段正文以谁为重心。随时可换，可空（空=纯群像全知，不固定跟随任何人）"
              className="zm-topctl"
            >
              <option value="">镜头：群像（不固定跟随）</option>
              {saga.playAsCandidates.map((c) => (
                <option key={c.name} value={c.name}>
                  {`镜头：${c.name}${c.role ? `（${c.role}）` : ""}${c.name === saga.playAsName ? " · 当前" : ""}`}
                </option>
              ))}
            </select>
          )}
          <button onClick={() => setShowNewChapter((v) => !v)} className="zm-topctl">
            <Icon name="plus" size={12} /> 新章
          </button>
        </div>
      </div>

      {showNewChapter && (
        <div className="relative z-10 mx-4 mb-3 space-y-2 rounded-none border border-[var(--zm-rule)] bg-[var(--nv-surface-2)]/40 p-4">
          <input value={chapterTitle} onChange={(e) => setChapterTitle(e.target.value)} placeholder="章节名（留空自动「第N章」）" className="zm-field" />
          <textarea value={chapterOutline} onChange={(e) => setChapterOutline(e.target.value)} placeholder="本章章纲（可选：想让这一章发生什么）" rows={3} className="zm-field" />
          <div className="flex gap-2">
            <Button onClick={createChapter} className="btn-primary rounded-none px-4 py-1.5 text-xs">建章</Button>
            <Button onClick={() => setShowNewChapter(false)} className="btn-ghost rounded-none px-4 py-1.5 text-xs">取消</Button>
          </div>
        </div>
      )}

      <div className="relative z-10 flex min-h-0 flex-1">
        {/* 左栏：章节 + 情节/角色/势力 */}
        {/* 书脊：常驻。这一栏回答「我在这本书的哪儿」 */}
        <aside className="zm-spine">
          <div className="zm-spine-brand">NS</div>
          <div className="zm-spine-name" title={saga.title}>{saga.title.replace(/^游戏本\s*[·・]\s*/, "").slice(0, 12)}</div>
          <div className="zm-spine-vol">卷 一</div>
          <div className="zm-scale" title={`共 ${saga.chapters.length} 章`}>
            {/* 章号刻度要能看出"玩过 / 没开始"（2026-11-27）：多开章节时，
                光一根横线分不出哪章在跑，玩家会以为进度丢了 */}
            {saga.chapters.map((c) => (
              <i
                key={c.id}
                className={`${activeChapter?.id === c.id ? "on" : ""}${c.sessionRound > 0 ? " played" : ""}`}
                title={`第 ${c.index} 章 · ${
                  c.status === "archived" ? `已收束 · ${c.wordCount} 字` : c.sessionRound > 0 ? `第 ${c.sessionRound} 轮` : "未开始"
                }`}
              />
            ))}
          </div>
          <div className="zm-spine-tools" role="navigation" aria-label="游戏本快捷入口">
            <button
              type="button"
              className={showLeftDrawer && leftTab === "plot" ? "on" : ""}
              onClick={() => selectLeftTab("plot")}
              title="事 · 本轮进度 / 暗线 / 行动记录"
            >
              事
            </button>
            <button
              type="button"
              className={sheetOpen ? "on" : ""}
              onClick={() => { setShowLeftDrawer(false); setSheetName(saga.playAsName || null); setSheetOpen(true); }}
              title="人 · 角色卡 / 人物志 / 背包"
            >
              人
            </button>
            <button
              type="button"
              className={showLeftDrawer && leftTab === "causality" ? "on" : ""}
              onClick={() => selectLeftTab("causality")}
              title="伏 · 因果与伏笔：记录 / 了结 / 生成故事线"
            >
              伏
            </button>
            <button
              type="button"
              className={storyOpen ? "on" : ""}
              onClick={() => { setShowLeftDrawer(false); setStoryTab("elements"); setStoryOpen(true); }}
              title="线 · 故事线工作台：总纲 / 时间轴 / 线索"
            >
              线
            </button>
            <button
              type="button"
              className={worldOpen ? "on" : ""}
              onClick={() => { setShowLeftDrawer(false); setWorldFocus(null); setWorldFocusName(null); setWorldOpen(true); }}
              title="世 · 世界设定 / 世界卡工作台"
            >
              世
            </button>
          </div>
          <button
            className={`zm-spine-btn${showLeftDrawer && leftTab === "toc" ? " on" : ""}`}
            onClick={() => selectLeftTab("toc")}
            title="目 · 只看章节目录"
          >
            目
          </button>
          <button
            type="button"
            className={`zm-seal${showLeftDrawer && leftTab === "freedom" ? " on" : ""}`}
            onClick={() => selectLeftTab("freedom")}
            title="在此 · 打开当前处境、即时行动与自由目标"
            aria-label="在此：打开当前处境与自由行动"
            aria-expanded={showLeftDrawer && leftTab === "freedom"}
          >
            {saga.narrativeMode === "god" ? "目送" : saga.narrativeMode === "third" ? "旁观" : "在此"}
          </button>
        </aside>

        {showLeftDrawer && (
          <FloatingLayer>
            <div className="zm-mask" onClick={() => setShowLeftDrawer(false)} />
            <div className="zm-drawer">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--nv-border-2)] px-4 py-2.5">
                <span className="text-[11px] tracking-[0.3em] text-[var(--nv-text-tertiary)]">
                  {DRAWER_TITLES[leftTab] || "章 目"}
                </span>
                <button onClick={() => setShowLeftDrawer(false)} className="text-sm text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]" aria-label="关闭侧栏">✕</button>
              </div>
          {leftTab === "toc" && (
          <>
          {/* 章节目录（2026-11-29 重做）：从"每章一张卡片 + 一颗全宽按钮"压成一行一章。
              旧版一章要 78px，三章就吃掉抽屉三分之一，下面世界素材只剩两行能看
              ——用户说的「显示不全」，一半是这里挤出来的。
              现在一行约 26px：章号 / 章名 / 状态；点行就进去（归档章是只读回看）。 */}
          <div className="zm-chaps" style={{ maxHeight: "31%" }}>
            {saga.chapters.map((c) => {
              const isActive = activeChapter?.id === c.id;
              const archived = c.status === "archived";
              const started = !!c.sessionId && c.sessionRound > 0;
              return (
                <div key={c.id} className={`zm-chap${isActive ? " on" : ""}${archived ? " done" : ""}`}>
                  <button
                    className="zm-chap-row"
                    disabled={status === "generating"}
                    onClick={() => {
                      if (isActive) return;
                      if (started || archived) resumeChapter(c);
                      else startChapter(c);
                    }}
                    title={archived ? `回看第 ${c.index} 章（只读）` : started ? `回第 ${c.index} 章，接着上次` : `进第 ${c.index} 章（出发前）`}
                  >
                    <span className="zm-chap-no">{c.index}</span>
                    <span className="zm-chap-t">{c.title}</span>
                    <span className="zm-chap-m">
                      {archived ? "已收束" : started ? `第 ${c.sessionRound} 轮` : "未开始"}
                    </span>
                  </button>
                  <span className="zm-chap-ops">
                    {started && !archived && (
                      <button
                        onClick={() => { if (confirm(`重开第 ${c.index} 章？本章已有 ${c.sessionRound} 轮进度将被清空（建议先接着玩）`)) startChapter(c); }}
                        title="清空本章进度，从开场重来（不可撤回）"
                      >
                        <Icon name="history" size={10} />
                      </button>
                    )}
                    <button onClick={() => renameChapter(c)} title="改名"><Icon name="pencil" size={10} /></button>
                    <button onClick={() => deleteChapter(c)} title="删除"><Icon name="trash" size={10} /></button>
                  </span>
                </div>
              );
            })}
          </div>
          {/* 章名风格（2026-11-29）：收尾时模型顺带给三个候选，这里定它往哪个味道走。
              「不起」= 仍叫「第 N 章」；玩家自己改过的名字不会被覆盖。 */}
          <div className="zm-chapset">
            <span className="zm-chapset-k">章名</span>
            {(["classic", "plain", "suspense", "off"] as const).map((st) => (
              <button
                key={st}
                className={(saga.worldSettings?.chapterTitleStyle || "classic") === st ? "on" : ""}
                disabled={titleStyleBusy}
                onClick={() => void setTitleStyle(st)}
                title={
                  st === "classic" ? "旧小说回目的味道：雪夜叩门、灯下无书"
                    : st === "plain" ? "白描：直接写这一章发生的那件事"
                      : st === "suspense" ? "悬念：点出那个没说破的东西"
                        : "不起名，仍叫「第 N 章」"
                }
              >
                {{ classic: "古典", plain: "白描", suspense: "悬念", off: "不起" }[st]}
              </button>
            ))}
          </div>
          </>
          )}
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-3 text-xs">
            {/* 目录页只放章目与卷末小账——情节、人物、因果、故事、自由各走各的面板 */}
            {leftTab === "toc" && (
              <div className="zm-toc-end">
                <span>卷 一</span>
                <span>共 {saga.chapters.length} 章</span>
                <span>
                  {activeChapter
                    ? `${(activeChapter.sessionRound > 0 ? (activeChapter as any).sessionWords : activeChapter.wordCount) || 0} 字`
                    : "未开局"}
                </span>
              </div>
            )}
            {leftTab === "plot" && (
              <div>
                {/* 上帝/GM：暗线账本（全知特权的可视证据）——放在默认的情节页，进来就能看见 */}
                {saga.narrativeMode === "god" && (
                  <div className="mb-3 rounded-xl border border-[var(--nv-creative)]/25 bg-[var(--nv-creative-soft)]/40 p-2">
                    <p className="mb-1 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                      <Icon name="eye" size={12} className="text-[var(--nv-creative)]" /> 暗线账本
                      <span className="rounded-full bg-[var(--nv-creative-soft)] px-1.5 text-[9px] text-[var(--nv-creative)]">上帝可见</span>
                    </p>
                    {saga.secretLedger.length === 0 && (
                      <p className="italic text-[var(--nv-text-muted)]">还没有埋设中的暗线——AI 藏起来的伪装与真相会记在这里</p>
                    )}
                    {saga.secretLedger.map((s, i) => (
                      <div key={`${s.name}-${i}`} className="mt-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]/60 px-2 py-1.5">
                        <p className="text-[var(--nv-text-primary)]">{s.name}{s.owner ? ` · ${s.owner}` : ""}</p>
                        <p className="mt-0.5 text-[var(--nv-text-tertiary)]">真相：{s.truth}</p>
                        <p className="mt-0.5 text-[9px] text-[var(--nv-text-muted)]">第 {s.round} 轮埋设</p>
                      </div>
                    ))}
                  </div>
                )}
                <div className="zm-toc-progress">
                  <div className="zm-toc-progress-h">
                    <span>情节进度</span>
                    <b>{plotProgress}%</b>
                  </div>
                  <div className="zm-toc-progress-bar">
                    <i style={{ width: `${plotProgress}%` }} />
                  </div>
                </div>
                <p className="nv-sect-h mt-3">本章行动记录<span>{turns.length} 轮</span></p>
                {turns.length === 0 && <p className="mt-2 italic text-[var(--nv-text-muted)]">你做过的事会按轮次列在这里；点一条可跳回正文。</p>}
                {turns.map((t) => (
                  <button
                    key={t.round}
                    onClick={() => document.getElementById(`turn-${t.round}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                    title="点击跳到这一轮的正文"
                    className="mt-2 block w-full rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1.5 text-left transition-colors hover:border-[var(--nv-creative-soft)]"
                  >
                    <p className="text-[var(--nv-creative)]">第{t.round}轮</p>
                    <p className="mt-0.5 line-clamp-2 text-[var(--nv-text-tertiary)]">{t.playerAction}</p>
                  </button>
                ))}
              </div>
            )}
            {/* 人物不再复制一份名单在目录里：书脊「人」直达完整角色卡。 */}
            {/* 伏笔在这里直接可记、可销、可生成线；完整归线与时间轴在「线」工作台。 */}
            {leftTab === "causality" && (
              <CausalityDrawerPanel
                sagaId={sagaId}
                refreshKey={round}
                busyDisabled={status !== "playing"}
                onChanged={() => void load()}
                onPursue={(item) => {
                  setShowLeftDrawer(false);
                  void act("custom", `我想顺着「${item.subject}」这条线索继续查：${item.description}`);
                }}
                onOpenFullWorkbench={() => { setShowLeftDrawer(false); setStoryTab("causal"); setStoryOpen(true); }}
              />
            )}
            {/* 世界不在这里复制摘要：书脊「世」直接打开可编辑的世界工作台。 */}
            {/* 自在：此处 / 即时行动牌 / 自由输入 */}
            {leftTab === "freedom" && (
              <div className="space-y-4">
                <FreedomSection
                  sessionId={sessionId}
                  round={round}
                  disabled={status !== "playing"}
                  onAct={(c) => { setShowLeftDrawer(false); return act(c.actionType, c.actionText, undefined, { target: c.target, targetItem: c.targetItem }); }}
                  blocked={blocked}
                  onDismissBlocked={() => setBlocked(null)}
                  onPickAlternative={(t) => { setBlocked(null); setCustomInput(t); focusCustomAction(); toastInfo("已填进正文下方的行动框，补一句后按回车发送"); }}
                />
                <FreedomGoals
                  sessionId={sessionId}
                  round={round}
                  disabled={status !== "playing"}
                  onAct={(text) => { setShowLeftDrawer(false); void act("custom", text); }}
                />
                <FamilyPanel
                  sagaId={sagaId}
                  disabled={status !== "playing"}
                  onChanged={() => void load()}
                  onOpenCharacter={(name) => { setShowLeftDrawer(false); openSomeone(name); }}
                  onOpenChat={(name) => { setShowLeftDrawer(false); setChatWith(name); setShowChat(true); }}
                  onOpenSocial={(name) => { setShowLeftDrawer(false); setSocialWith(name || undefined); setShowSocial(true); }}
                  onAct={(text) => { setShowLeftDrawer(false); return act("custom", text); }}
                />
              </div>
            )}
          </div>
            </div>
          </FloatingLayer>
        )}

        {/* 中栏：版心 */}
        <main
          className="zm-col custom-scrollbar nv-saga-body flex min-w-0 flex-1 flex-col overflow-y-auto px-3"
          style={{
            "--nv-prose-size": `${readingPx}px`,
            "--nv-prose-leading": readingLh,
          } as React.CSSProperties}
        >
          {!activeChapter ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
              <div className="nv-glow-strong flex h-20 w-20 items-center justify-center rounded-3xl bg-[var(--nv-creative)]/15">
                <Icon name="gamepad" size={44} className="text-[var(--nv-creative)]" />
              </div>
              <div>
                <p className="text-xl font-bold text-[var(--nv-text-primary)]">游戏本已就绪</p>
                <p className="mt-1.5 text-sm text-[var(--nv-text-secondary)]">请从左侧选择章节，以该章角色身份进入叙事</p>
              </div>
              <p className="max-w-sm text-xs leading-5 text-[var(--nv-text-tertiary)]">
                一章一局 · 收束后正文归档 · 新章自动继承前情{saga.rollMode === "tabletop" ? " · 跑团检定已开启" : ""}
                <br />
                获得物品计入背包；角色与势力自动登记并即时显示
              </p>
              {!saga.chapters.some((c) => c.status !== "archived") && (
                <Button onClick={() => setShowNewChapter(true)} className="btn-primary rounded-xl px-6 py-2 text-sm">
                  <Icon name="plus" size={14} /> 开启新章
                </Button>
              )}
              <button
                onClick={() => router.push("/gamesaga")}
                className="text-xs text-[var(--nv-text-tertiary)] underline decoration-dotted underline-offset-4 transition-colors hover:text-[var(--nv-text-primary)]"
              >
                退出游戏模式，返回游戏本列表
              </button>
            </div>
          ) : status === "idle" && activeChapter.sessionRound === 0 && activeChapter.status !== "archived" ? (
            /* 出发前（2026-11-27）：点进游戏本先看清「这是什么世界、我是谁、这一章讲什么」，
               再决定从哪儿开笔。原先进来是「游戏本已就绪 · 从左侧选一章」的空台，
               左边明明列着章节，却一句话都没交代，还得再点两次才见到第一句。

               2026-11-28 补一个判据：**归档章不属于「出发前」**。
               真机撞出来的——点「结束本章」写完收尾、点「留在这章」，
               页面退回出发前那张表，收尾一个字都看不见：`sessionRound` 在开局后
               一直停在 0，这条分支把已归档的章也接住了。
               回看要的是正文，不是「再开一次」的门。 */
            <div className="zm-col mx-auto w-full max-w-[52rem] pb-12 pt-3">
              <div className="zm-runhead">
                <span>卷 一　·　第 {activeChapter.index} 章</span>
                <span>{saga.rollMode === "tabletop" ? "跑团检定" : "自由叙事"}　<b>／</b>　未开局</span>
              </div>
              <h1 className="zm-h1">{activeChapter.title}</h1>
              <div className="zm-chead-sub mb-1">
                {saga.narrativeMode === "god" ? "上帝视角 · 目送" : saga.narrativeMode === "third" ? "小说镜头 · 旁观" : "沉浸扮演 · 在此"}
              </div>
              <div className="zm-zhu-rule" />

              {saga.synopsis && (
                <p className="zm-prose mt-4">{saga.synopsis}</p>
              )}

              <div className="mt-6 grid gap-px border border-[var(--nv-border-2)] bg-[var(--nv-border-2)] sm:grid-cols-2">
                <section className="bg-[var(--nv-abyss)] p-4">
                  <h2 className="mb-2.5 font-serif text-[13px] font-semibold tracking-[0.1em] text-[var(--nv-text-primary)]">当前角色</h2>
                  <p className="text-[13px] leading-relaxed text-[var(--nv-text-secondary)]">
                    {saga.narrativeMode === "god" ? (
                      <>不扮演任何角色。玩家以导演身份编排，所述即为事实。</>
                    ) : (
                      <>
                        扮演
                        <span className="mx-1 font-serif text-[15px] font-semibold text-[var(--nv-creative)]">
                          {saga.playAsName || "主角"}
                        </span>
                        {(() => {
                          const brief = (saga.playAsCandidates || []).find((c) => c.name === saga.playAsName)?.brief;
                          return brief ? <span className="text-[var(--nv-text-tertiary)]">——{brief}</span> : null;
                        })()}
                      </>
                    )}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {([
                      { v: "first", label: "沉浸", hint: "受距离与条件约束，成败真算" },
                      { v: "third", label: "小说", hint: "镜头跟随，不合剧情时转成波折" },
                      { v: "god", label: "上帝", hint: "写什么就成为事实，荒诞无上限" },
                    ] as const).map((m) => {
                      const on = (saga.narrativeMode || "first") === m.v;
                      return (
                        <button
                          key={m.v}
                          onClick={() => { if (!on) void setNarrativeMode(m.v); }}
                          title={m.hint}
                          className={`border px-2.5 py-1 text-[11px] transition-colors ${
                            on
                              ? "border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                              : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                          }`}
                        >
                          {m.label}
                        </button>
                      );
                    })}

                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-[var(--nv-text-muted)]">
                    三档不是人称，是规则：同一句话，沉浸要掷骰，上帝直接成为事实。
                  </p>
                </section>

                <section className="bg-[var(--nv-abyss)] p-4">
                  <h2 className="mb-2.5 font-serif text-[13px] font-semibold tracking-[0.1em] text-[var(--nv-text-primary)]">这一章</h2>
                  {activeChapter.outline ? (
                    <p className="text-[13px] leading-relaxed text-[var(--nv-text-secondary)]">{activeChapter.outline}</p>
                  ) : (
                    <p className="text-[13px] leading-relaxed text-[var(--nv-text-muted)]">
                      尚无章纲，将依据世界观与开场设定生成。
                    </p>
                  )}
                  <dl className="mt-3 space-y-1.5 text-[11px] text-[var(--nv-text-tertiary)]">
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-[var(--nv-text-muted)]">世界</dt>
                      <dd>
                        {(saga.loreEntries || []).length} 条设定 · {(saga.playAsCandidates || []).length} 位人物
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-[var(--nv-text-muted)]">怎么玩</dt>
                      <dd>点选项，或自己写一句行动；递帖、送礼、探秘境、占地方都在右栏</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-12 shrink-0 text-[var(--nv-text-muted)]">收束</dt>
                      <dd>这一程会收进第 {activeChapter.index} 章正文；中途离开可以回来接着玩</dd>
                    </div>
                  </dl>
                </section>
              </div>

              <div className="mt-6">
                <label htmlFor="saga-opening-idea" className="font-serif text-[13px] font-medium text-[var(--nv-text-primary)]">
                  开场方式
                  <span className="ml-2 font-sans font-normal text-[var(--nv-text-muted)]">可留空</span>
                </label>
                <textarea
                  id="saga-opening-idea"
                  value={openingIdea}
                  onChange={(e) => setOpeningIdea(e.target.value)}
                  rows={3}
                  maxLength={200}
                  placeholder="例如：从打烊后有人拍门、抬进来一个还有气的人写起。留空就按章纲与世界观自己开。"
                  className="mt-2 w-full resize-none border border-[var(--nv-border-2)] bg-transparent px-3 py-2.5 font-serif text-[14px] leading-relaxed text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[11px] text-[var(--nv-text-muted)]">
                    写一句会改变开场取哪几条世界设定
                  </p>
                  <button
                    onClick={() => void startChapter(activeChapter, openingIdea)}
                    className="btn-creative px-8 py-2 font-serif text-[15px] font-medium"
                  >
                    开写
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* 章头（2026-11-28 重做）：以前是「书眉 + 竖排章号 + 大标题 + 副行 + 朱线 + 独占一行的工具栏」，
                  真机看着散：第 1 章在书眉和 h1 各说一遍、第 15 轮在书眉/竖排/副行/书口说四遍；
                  竖排章号死高 96px 比标题块还长、还悬着一条不封口的朱线；工具栏又单独占一行把正文推远。
                  现在：书眉只说卷、h1 只说章、轮次只在书眉与书口、视角与工具同一行，朱线之下直接是正文。
                  整块连同书眉线一起收进 zm-bod —— 正文本来有 26px 内缩、章头没有，纸面上等于两套左右边界
                  （标题比正文左出 26px，看着像两张纸叠错位）。撤掉纸带后书眉线也没有「纸宽」可依，一并收窄。 */}
              <div className="zm-bod">
                <div className="zm-skyline" />
                <div className="zm-skyline-2" />
                <div className="zm-runhead">
                  <span>卷 一</span>
                  <span>{totalWords} 字　<b>／</b>　第 {round} 轮</span>
                </div>
                <h1 className="zm-h1">{activeChapter.title}</h1>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
                  <div className="zm-chead-sub" style={{ marginTop: 0 }}>
                    {status === "idle" && activeChapter.status === "archived"
                      ? "本章已收束 · 正文含 AI 收尾"
                      : status === "idle" && sessionEnded
                        ? "本章已收束（会话已结束）· 这本书还没完"
                        : saga.narrativeMode === "god" ? "上帝视角 · 目送" : saga.narrativeMode === "third" ? "小说镜头 · 旁观" : "沉浸扮演 · 在此"}
                    {styleApplied.length > 0 && (
                      <span
                        className="ml-2 text-[10px] tracking-[0.12em] text-[var(--nv-text-tertiary)]"
                        title="引擎本轮真的拼进提示词的文风通道"
                      >
                        文风 · {styleApplied.map((c) => (c === "attack" ? "攻" : c === "defense" ? "守" : c === "dialogue" ? "对话" : "正文")).join(" / ")}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                  {/* 自定义文风（2026-12-11）：攻 / 守 / 对话 / 正文四条笔法通道。
                      攻防的落点是战斗推演那条独立链路——以前那里连 voicePrompt 都不读。 */}
                  <Button
                    onClick={() => setShowStyle(true)}
                    className={`btn-ghost h-8 rounded-lg px-3.5 text-[13px] inline-flex items-center gap-1.5${showStyle ? " text-[var(--nv-creative)]" : ""}`}
                    title="自定义文风：攻防、对话、正文的笔法"
                    aria-expanded={showStyle}
                  >
                    <Icon name="palette" size={14} className="shrink-0" />
                    自定义
                  </Button>
                  {/* 阅读设置（第 23 项）：一颗「字」，开三档字号 / 三档行距。
                      只改正文排版，不动任何剧情逻辑；关掉即恢复默认。 */}
                  <div className="relative">
                    <Button
                      onClick={() => setShowReading((v) => !v)}
                      className={`btn-ghost h-8 rounded-lg px-3.5 text-[13px]${showReading ? " text-[var(--nv-creative)]" : ""}`}
                      title={`阅读设置：字号${READING_SIZES.find((s) => s.key === readingSize)?.label || "中"} / 行距${READING_LEADINGS.find((s) => s.key === readingLeading)?.label || "中"}`}
                      aria-expanded={showReading}
                    >
                      字号
                    </Button>
                    {showReading && (
                      <div className="absolute right-0 top-9 z-30 w-60 border border-[var(--nv-border-3)] bg-[var(--nv-abyss)] p-3">
                        <p className="mb-1.5 text-[10px] tracking-[0.24em] text-[var(--nv-text-tertiary)]">字 号</p>
                        <div className="mb-3 flex gap-1">
                          {READING_SIZES.map((s) => (
                            <button
                              key={s.key}
                              onClick={() => setReadingSize(s.key)}
                              className={`flex-1 border py-1 text-xs transition-colors ${
                                readingSize === s.key
                                  ? "border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                                  : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                              }`}
                              title={`正文字号 ${s.px}px`}
                              aria-pressed={readingSize === s.key}
                            >
                              {s.label}
                            </button>
                          ))}
                        </div>
                        <p className="mb-1.5 text-[10px] tracking-[0.24em] text-[var(--nv-text-tertiary)]">行 距</p>
                        <div className="flex gap-1">
                          {READING_LEADINGS.map((s) => (
                            <button
                              key={s.key}
                              onClick={() => setReadingLeading(s.key)}
                              className={`flex-1 border py-1 text-xs transition-colors ${
                                readingLeading === s.key
                                  ? "border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                                  : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                              }`}
                              title={`正文行距 ${s.value}`}
                              aria-pressed={readingLeading === s.key}
                            >
                              {s.label}
                            </button>
                          ))}
                        </div>
                        <p className="mt-2 text-[9px] leading-4 text-[var(--nv-text-muted)]">只作用于正文 · 记在本机</p>
                      </div>
                    )}
                  </div>
                  {rollInfo && (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <button
                        className="max-w-[42%] truncate rounded-lg border border-[var(--nv-creative-soft)] bg-[var(--nv-creative-soft)] px-2.5 py-1 text-xs text-[var(--nv-text-primary)]"
                        title={`本步检定：d100=${rollInfo.d100}，成功率=${rollInfo.successRate ?? "?"}%（${(rollInfo.reasons || []).join("；")}）——点开看逐条判定过程`}
                        onClick={() => setShowRollTrace((v) => !v)}
                      >
                        骰 本步 d100={rollInfo.d100} / {rollInfo.successRate ?? "?"}% · {rollInfo.label} · {showRollTrace ? "收起" : "看过程"}
                      </button>
                    </span>
                  )}
                  {(status === "playing" || endingChapter || (status === "idle" && turns.length > 0)) && (
                    <>
                      {/* 位置：默认收起，点开才是一张目录。轮次一多，找刚才那段靠它 */}
                      <div className="relative">
                        <Button
                          onClick={() => setShowIndex((v) => !v)}
                          className="btn-ghost h-8 rounded-lg px-3.5 text-[13px]"
                          title="跳到某一轮：轮次多了以后靠它定位"
                        >
                          <Icon name="history" size={11} /> 位置
                        </Button>
                        {showIndex && (
                          <div className="absolute right-0 top-9 z-30 max-h-72 w-60 overflow-y-auto rounded-xl border border-[var(--nv-border-3)] bg-[var(--nv-abyss)] p-1 shadow-2xl ring-1 ring-[var(--nv-border-3)]">
                            <button
                              onClick={() => {
                                narrativeRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                                setShowIndex(false);
                              }}
                              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-[var(--nv-text-tertiary)] hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)]"
                            >
                              <Icon name="arrowLeft" size={10} /> 本章开头
                            </button>
                            {turns.map((t) => (
                              <button
                                key={t.round}
                                onClick={() => {
                                  document.getElementById(`turn-${t.round}`)?.scrollIntoView({ block: "start" });
                                  setShowIndex(false);
                                }}
                                className="flex w-full items-baseline gap-1.5 rounded-md px-2 py-1 text-left hover:bg-[var(--nv-surface-2)]"
                              >
                                <span className="w-8 shrink-0 text-[10px] text-[var(--nv-creative)]/80">
                                  第{t.round}轮
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--nv-text-secondary)]">
                                  {t.playerAction || "—"}
                                </span>
                              </button>
                            ))}
                            <button
                              onClick={() => {
                                const el = narrativeRef.current;
                                if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                                setShowIndex(false);
                              }}
                              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-[var(--nv-text-tertiary)] hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)]"
                            >
                              <Icon name="arrowDown" size={10} /> 最新一段
                            </button>
                          </div>
                        )}
                      </div>
                      {/* 回退与收尾只在「正在玩」时给：归档章是回看态，
                          按下去要么白删、要么被后端拒绝（游戏已结束）。 */}
                      {status === "playing" && (
                        <>
                          <Button
                            onClick={rollbackLastRound}
                            disabled={round <= 1 || endingChapter}
                            className="btn-ghost h-8 rounded-lg px-3.5 text-[13px]"
                            title="撤回本轮：删除该轮叙事与物品变动，换一个行动重来（第 1 轮不可回退）"
                          >
                            回退一轮
                          </Button>
                          <Button
                            onClick={rerollLastRound}
                            disabled={round <= 1 || endingChapter}
                            className="btn-ghost h-8 rounded-lg px-3.5 text-[13px]"
                            title="重掷本轮：撤回这一轮，用你的原话重新推演一次（同一行动，不一样的走向）"
                          >
                            重掷
                          </Button>
                          <Button
                            onClick={() => void endChapter()}
                            disabled={endingChapter}
                            className="btn-primary flex h-8 items-center gap-1 rounded-lg px-3.5 text-[13px] disabled:cursor-wait"
                            title="结束本章：AI 自动为这一章写 2-3 段收尾，然后归档（不丢正文）"
                          >
                            <Icon name={endingChapter ? "loader" : "pencil"} size={11} />
                            {endingChapter ? "正在写收尾…" : "结束本章"}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
                </div>
                <div className="zm-zhu-rule" />
              </div>
              {showRollTrace && rollInfo && (
                <div className="mb-3 shrink-0">
                  <RollTracePanel
                    d100={rollInfo.d100}
                    successRate={rollInfo.successRate ?? 0}
                    label={rollInfo.label}
                    reasons={rollInfo.reasons}
                  />
                </div>
              )}
              {status === "idle" && (activeChapter.status === "archived" || sessionEnded) && (
                <div className="sticky top-0 z-20 mx-[26px] mb-2 flex shrink-0 items-center gap-2 border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-3 py-1.5 text-[11px] text-[var(--nv-text-tertiary)]">
                  <Icon name="check" size={12} className="text-[var(--nv-creative)]" />
                  <span className="min-w-0 flex-1">
                    本章停在这里，收尾就在这段正文里。东西都带着——想接着走，去下一章。
                  </span>
                  <button
                    onClick={() => void openNextChapter(activeChapter.index)}
                    className="shrink-0 rounded-md bg-[var(--nv-creative)]/15 px-2 py-1 text-[10px] text-[var(--nv-creative)] transition-colors hover:bg-[var(--nv-creative)]/25"
                  >
                    去第 {activeChapter.index + 1} 章
                  </button>
                </div>
              )}
              {/* 本章纪要（2026-11-30）：章纲此前只写库、界面看不到，等于玩家读不到自己的历史。
                  只在已归档且已写好时出现——后台总结要几秒，没写好的章不摆空壳。 */}
              {status === "idle" && activeChapter.status === "archived" && activeChapter.digest && (
                <details className="mx-[26px] mb-2 shrink-0 border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-3 py-2">
                  <summary className="cursor-pointer text-[11px] tracking-[0.2em] text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]">
                    本 章 纪 要
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap text-[13px] leading-7 text-[var(--nv-text-secondary)]">
                    {activeChapter.digest}
                  </p>
                </details>
              )}
              {/* 到收束点：提示放在这里，但不擅自花一次模型调用——
                  收尾要写正文，得你点头。 */}
              {status === "playing" && plotProgress >= 100 && activeChapter?.status !== "archived" && (
                <div className="mx-[26px] mb-2 flex shrink-0 items-center gap-2 border border-[var(--nv-creative)]/30 bg-[var(--nv-creative)]/[0.07] px-3 py-1.5 text-[11px]">
                  <Icon name="bookmarked" size={12} className="shrink-0 text-[var(--nv-creative)]" />
                  <span className="min-w-0 flex-1 text-[var(--nv-text-secondary)]">
                    本章已到收束点（进度 100%）。点「结束本章」写收尾并归档，收尾能回看。
                  </span>
                  <button
                    onClick={() => void endChapter()}
                    disabled={endingChapter}
                    className="shrink-0 rounded-md bg-[var(--nv-creative)]/15 px-2 py-1 text-[10px] text-[var(--nv-creative)] transition-colors hover:bg-[var(--nv-creative)]/25 disabled:opacity-60"
                  >
                    {endingChapter ? "正在收尾…" : "收尾"}
                  </button>
                </div>
              )}
              <div ref={narrativeRef} className="zm-bod">
                {turns.length > 0 ? (
                  <div className="space-y-5">
                    {turns.map((t) => (
                      <div key={t.round} id={`turn-${t.round}`} className="group/turn relative scroll-mt-4">
                        {editingRound === t.round ? (
                          <div className="space-y-2">
                            <p className="text-[10px] text-[var(--nv-text-tertiary)]">编辑第 {t.round} 轮叙事（直接修改游戏内正文，字数同步重算）</p>
                            <textarea
                              autoFocus
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              rows={Math.min(18, Math.max(4, Math.ceil(editDraft.length / 42)))}
                              className="input-glass w-full rounded-lg px-3 py-2 text-sm leading-7"
                            />
                            <div className="flex justify-end gap-2">
                              <Button onClick={() => setEditingRound(null)} className="btn-ghost rounded-lg px-3 py-1.5 text-xs">取消</Button>
                              <Button onClick={saveEdit} disabled={savingEdit || !editDraft.trim()} className="btn-primary rounded-lg px-3 py-1.5 text-xs">
                                {savingEdit ? "保存中…" : "保存"}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {/* 你的选择：不进正文，但排在正文前面——读者要看得见"这一句是我说的"。
                                衬线 + 斜体 + 左侧细线，和叙事分属两种字体；不可就地改，只能整体撤回。 */}
                            {t.playerAction && !/^开始(游戏|本章)$/.test(t.playerAction) && (
                              <div className="nv-choice-enter mb-2 border-l-2 border-[var(--nv-creative)]/35 pl-3">
                                <div className="flex items-center gap-2">
                                  <span className="font-serif text-[9px] tracking-[0.2em] text-[var(--nv-creative)]/75">
                                    你的选择
                                  </span>
                                  {t.round === turns[turns.length - 1]?.round && round > 1 && (
                                    <button
                                      onClick={rollbackLastRound}
                                      className="ml-auto text-[10px] text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-danger)]"
                                      title="撤回本轮（叙事、物品、实体变动一起退回）"
                                    >
                                      撤回本轮
                                    </button>
                                  )}
                                </div>
                                <p className="mt-0.5 whitespace-pre-wrap font-serif text-[12.5px] italic leading-6 text-[var(--nv-text-secondary)]">
                                  {t.playerAction}
                                </p>
                              </div>
                            )}
                            <div
                              className="zm-turn zm-prose nv-turn-enter"
                              style={{ animationDelay: `${Math.min(t.round - 1, 6) * 45}ms` }}
                            >
                              {t.narrative.split(/\n+/).filter(Boolean).map((para, pi) => (
                                <p key={pi}>{renderHotspots(para, hotspotIndex, pickHotspot)}</p>
                              ))}
                            </div>
                            {/* 与此同时：世界自己在动的那一拍。
                                它是内容不是结算单，所以留在正文侧——楷体 + 一道界栏与正文分开，
                                读起来像旁白，不像系统提示。每轮最多一条，没有就不占位。 */}
                            {t.worldBeat && t.worldBeat.length > 0 && (
                              <div className="mt-2.5 border-l-2 border-[var(--nv-border-2)] pl-2.5">
                                <p
                                  className="text-[12.5px] leading-relaxed text-[var(--nv-text-secondary)]"
                                  style={{ fontFamily: "var(--zm-kai)" }}
                                >
                                  <span className="mr-1.5 align-[1px] text-[9.5px] tracking-[0.18em] text-[var(--nv-text-tertiary)]">
                                    与此同时
                                  </span>
                                  {t.worldBeat[0]}
                                </p>
                              </div>
                            )}
                            {/* 正文到此为止。三行、回执、探查、时间这些系统态
                                全部搬进独立的「世界推演」面板（可看可不看）——
                                扮演角色的人不该一边读小说一边读结算单。
                                （「与此同时」是唯一例外：它写世界发生了什么，不是你的账。） */}
                            {/* 编辑只在正在玩时给（2026-11-28）：归档章正文已写进
                                chapter.content，改 GameState 不会同步过去，两份正文就开始漂。 */}
                            {status === "playing" && (
                            <div className="mt-1 flex items-center gap-2 opacity-0 transition-opacity group-hover/turn:opacity-100">
                              <span className="rounded-md border border-[var(--nv-border-2)]/60 px-1.5 py-0.5 text-[10px] text-[var(--nv-text-tertiary)]">第 {t.round} 轮</span>
                              {/* 空过轮不显示操作文本：全篇空过时读起来就是连续小说 */}
                              {t.playerAction && t.playerAction !== "（空过）" && (
                                <span className="text-[10px] text-[var(--nv-text-muted)]">{t.playerAction}</span>
                              )}
                              <button
                                onClick={() => { setEditingRound(t.round); setEditDraft(t.narrative); }}
                                className="text-[10px] text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-text-primary)]"
                                title="编辑本轮叙事（直接修改游戏内正文）"
                              >
                                <Icon name="pencil" size={10} /> 编辑本轮
                              </button>
                            </div>
                            )}
                          </>
                        )}
                        {/* 战斗卡只跟着触发它的这一段正文，不再全堆到章末（2026-12-05 用户令） */}
                        {battles.filter((b) => b.triggerRound === t.round).map((b) => (
                          <div key={b.id} className="mt-2.5 scroll-mt-24" data-battle-id={b.id} data-battle-stage={activeBattle?.id === b.id ? "inline" : undefined}>
                            {activeBattle?.id === b.id ? (
                              <BattleStage
                                inline
                                sagaId={sagaId}
                                battle={b}
                                onClose={() => setActiveBattle(null)}
                                onFinished={() => {
                                  void loadBattles();
                                  if (sessionId && activeChapter) void resumeChapter(activeChapter);
                                }}
                              />
                            ) : (
                              <button
                                onClick={() => setActiveBattle(b)}
                                className="flex w-full items-center gap-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-3 py-2 text-left text-[11px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                              >
                                <Icon name="zap" size={11} className="text-[var(--nv-gold)]" />
                                <span className="truncate">{b.mode === "spar" ? "切磋" : "战斗"} · {b.title}</span>
                                <span className="ml-auto shrink-0 text-[10px] text-[var(--nv-text-tertiary)]">
                                  {b.status === "active" ? "进行中" : b.result || "已结束"}
                                </span>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    ))}
                    {/* 流式输出接在列表末尾，而不是替换整个列表——
                        替换会让已经读过的内容整块消失、滚动位置乱跳。
                        2026-11-26：挂上「你的选择」头。玩家一提交行动，选择就钉在这里，
                        正文在它下面长出来；done 时同 id 的正式 turn 顶替，结构不变不闪。 */}
                    {(streamed || pendingTurn) && (
                      <div id={`turn-${pendingTurn?.round ?? (round + 1)}`} className="group/turn relative scroll-mt-4">
                        {pendingTurn?.playerAction && !/^开始(游戏|本章)$/.test(pendingTurn.playerAction) && (
                          <div className="nv-choice-enter mb-2 border-l-2 border-[var(--nv-creative)]/35 pl-3">
                            <div className="flex items-center gap-2">
                              <span className="font-serif text-[9px] tracking-[0.2em] text-[var(--nv-creative)]/75">你的选择</span>
                            </div>
                            <p className="mt-0.5 whitespace-pre-wrap font-serif text-[12.5px] italic leading-6 text-[var(--nv-text-secondary)]">
                              {pendingTurn.playerAction}
                            </p>
                          </div>
                        )}
                        <div className="zm-turn zm-prose">
                          {/* 流式也按行拆段（2026-11-27）：整块 <p> 时 text-indent 只缩第一行，
                              长出来的正文每段都顶格，与 done 之后的排版对不上，读起来跳。 */}
                          {(() => {
                            const paras = streamed.split(/\n+/).filter(Boolean);
                            const list = paras.length > 0 ? paras : [""];
                            return list.map((para, pi) => (
                              <p key={pi}>
                                {para}
                                {pi === list.length - 1 && <span className="nv-typing-caret" aria-hidden />}
                              </p>
                            ));
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                ) : streamed ? (
                  <div className="zm-turn zm-prose">
                    {streamed.split(/\n+/).filter(Boolean).map((para, pi, arr) => (
                      <p key={pi}>
                        {para}
                        {pi === arr.length - 1 && <span className="nv-typing-caret" aria-hidden />}
                      </p>
                    ))}
                  </div>
                ) : narrative ? (
                  <div className="zm-turn zm-prose">
                    {narrative.split(/\n+/).filter(Boolean).map((para, pi) => (
                      <p key={pi}>{para}</p>
                    ))}
                  </div>
                ) : status === "generating" ? (
                  <LoadingDots label="剧情引擎启动中" />
                ) : null}
              </div>

              {/* 旧记录/跨章战录：触发轮次不属于当前章时，也在末尾提供可回看舞台。
                  否则在第 2 章点第 1 章的「战录」，状态变了却没有任何可见内容。 */}
              {activeBattle && !turns.some((t) => t.round === activeBattle.triggerRound) && (
                <div className="mt-3 scroll-mt-24" data-battle-id={activeBattle.id} data-battle-stage="inline">
                  <BattleStage
                    inline
                    sagaId={sagaId}
                    battle={activeBattle}
                    onClose={() => setActiveBattle(null)}
                    onFinished={() => {
                      void loadBattles();
                      if (sessionId && activeChapter) void resumeChapter(activeChapter);
                    }}
                  />
                </div>
              )}

              {/* 选项 + 快捷动作 + 输入区 */}
              {status === "playing" && (
                <div className="mt-3 shrink-0 space-y-2">
                  {options.length > 0 && status === "playing" && (
                    /* 选项不该像聊天软件的功能键。它们是「路」——用衬线体排在正文同一列，
                       一眼能看出"这不是正文，是可走的方向"，点了就走，不弹确认。 */
                    <div className="zm-walk">
                      <div className="zm-walk-h">
                        <span>可 往 之 处</span>
                        <i />
                        <em>{String(options.length).padStart(2, "0")}</em>
                      </div>
                      {options.map((opt, oi) => (
                        <button
                          key={opt.index}
                          onClick={() => act("option", `选择：${opt.text}`, opt.index)}
                          className="zm-opt"
                        >
                          <div className="zm-opt-row">
                            <span className="zm-opt-n">{cnNum(oi + 1)}</span>
                            <span className="zm-opt-m">{opt.text}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {/* 空过（2026-12-05）：不指定行动，也不假装「观察」——
                      直接交给 AI 按当前局势自行合理推进，只让角色做不改变走向的最小反应。 */}
                  <button
                    onClick={() => act("pass", "（空过）")}
                    disabled={status !== "playing"}
                    className="flex w-full items-baseline gap-2 border-l border-[var(--nv-creative)]/40 py-1 pl-2.5 text-left font-serif text-[11px] italic text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-creative)] disabled:opacity-40"
                  >
                    <span>空过，让剧情自己往下走</span>
                    <span className="ml-auto font-sans text-[9px] not-italic opacity-60">AI 按局势自行推进</span>
                  </button>
                  {/* 快捷条：上帝视角=导演编排（点击填入半成品，补完再发），其余=角色行动（点了即发） */}
                  <div className="flex items-end gap-2">
                    {/* 行动框（2026-11-28）：input → textarea。
                        两件事：① 组合态的 Enter 不再是发送（打「（」不会把半个括号发出去）；
                        ② 能写两行——行动描述本来就常常要带一句括号里的语气/动作。
                        Enter 发、Shift+Enter 换行，别加第二套快捷键。 */}
                    <textarea
                      value={customInput}
                      onChange={(e) => setCustomInput(e.target.value)}
                      onCompositionStart={() => { composingRef.current = true; }}
                      onCompositionEnd={() => { composingRef.current = false; }}
                      onKeyDown={(e) => {
                        const k = shouldSendOnKey(e, composingRef.current);
                        if (k === "send") { e.preventDefault(); submitCustom(); }
                        // newline / ignore 都交回浏览器：该换行的换行，该上屏的上屏
                      }}
                      onInput={(e) => {
                        const el = e.currentTarget;
                        el.style.height = "auto";
                        el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
                      }}
                      rows={1}
                      placeholder={
                        saga.narrativeMode === "god"
                          ? "输入编排：安排角色行动、事件与镜头…"
                          : saga.narrativeMode === "third"
                            ? `替「${saga.playAsName || "你的角色"}」决定下一步…`
                            : "描述你的行动…"
                      }
                      className="zm-input max-h-24 min-h-[30px] flex-1 resize-none overflow-y-auto leading-6"
                    />
                    <Button
                      onClick={submitCustom}
                      disabled={!customInput.trim()}
                      className="btn-primary px-4 py-1.5 text-xs"
                    >
                      发送
                    </Button>
                  </div>
                  <button
                    onClick={() => setShowQuickBar((v) => !v)}
                    className="self-start font-serif text-[10.5px] tracking-[0.18em] text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-creative)]"
                  >
                    {showQuickBar ? "收起编排 ▴" : "快捷编排 ▾"}
                  </button>
                  {showQuickBar && (
                  <div className="flex gap-1.5">
                    {saga.narrativeMode === "god"
                      ? GM_ACTIONS.map((action) => (
                          <button
                            key={action.label}
                            onClick={() => setCustomInput(action.fill)}
                            disabled={status !== "playing"}
                            title={action.desc}
                            className="group flex flex-1 flex-col items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] py-1.5 text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Icon name={action.icon as IconName} size={14} />
                            <span className="text-[10px]">{action.label}</span>
                          </button>
                        ))
                      : QUICK_ACTIONS.map((action) => (
                          <button
                            key={action.type}
                            onClick={() => {
                              // 使用物品（2026-12-02 用户令）：不该「点了就凭空用」——
                              // 打开行囊让玩家挑；身上没东西就明说，摸了半天啥也没有
                              if (action.type === "use_item") {
                                if (myItemsList.length === 0) {
                                  toastInfo("身上翻了半天——啥也没有");
                                  return;
                                }
                                setShowPushDrawer(false);
                                setShowRightDrawer(true);
                                setRightTab("backpack");
                                return;
                              }
                              act(
                                action.type,
                                action.label,
                                undefined,
                                "inspectChannel" in action ? { inspectChannel: action.inspectChannel } : undefined
                              );
                            }}
                            disabled={status !== "playing"}
                            title={action.desc}
                            className="group flex flex-1 flex-col items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] py-1.5 text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Icon name={action.icon as IconName} size={14} />
                            <span className="text-[10px]">{action.label}</span>
                          </button>
                        ))}
                  </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>

        {/* 案头（2026-11-27 用户：「右侧太空了 你怎么没搞布局 是 bug 吗 电脑端呀」）
            病根：版心是 620px 的定宽盒、靠 margin:auto 居中，屏幕一宽，
            右边就空出 300 多像素——左边那份空白被目录抽屉盖住看不见，
            右边那份没人管，看着就像布局漏了一块。
            这一栏把那块地方用起来，只放「每轮都会瞄一眼」的三样：
            此身在哪 / 身上有什么 / 刚刚做了什么。窄屏整栏不渲染，绝不挤正文。 */}
        <aside className="zm-side">
          {/* 这一栏只写「我」（2026-11-28 用户：「右侧那里是主角查看自己角色卡和一些东西的地方，
              为了比较突出」）。所以第一件事是**把我是谁写死**：名字 + 一枚「你」的朱印。
              名字为空时不留「主角」这种占位串——那正是他自己能在列表里遇到自己的根源。 */}
          <p className="zm-side-h">此身</p>
          <div className="zm-side-me">
            <span className="zm-side-me-ava">
              <Figure
                src={saga.playAsName ? `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(saga.playAsName)}` : undefined}
                name={saga.playAsName || "？"}
                shape="circle"
                size={16}
                imgClassName="h-full w-full object-cover object-top"
              />
            </span>
            <div className="min-w-0">
              <p className="zm-side-name">
                {saga.playAsName || "（无名）"}
                <span className="zm-side-you" title="当前角色">你</span>
              </p>
              <p className="zm-side-meta">
                {places.current || "所在未详"}
                {round > 0 ? `　·　第 ${round} 轮` : ""}
              </p>
            </div>
          </div>

          <div className="zm-side-bar">
            <i style={{ width: `${Math.max(0, Math.min(100, plotProgress))}%` }} />
          </div>
          <p className="zm-side-note">
            情节 {plotProgress}%　·　本章{" "}
            {activeChapter
              ? `${(activeChapter.sessionRound > 0 ? (activeChapter as any).sessionWords : activeChapter.wordCount) || 0} 字`
              : "未开局"}
          </p>

          {/* 体力 / 精神（2026-12-05 用户令）：体力=相对血量，精神=压力与心境；
              两者都作为检定权重。这里只做「一眼能看见」的读数，细账在人物志。 */}
          <div className="zm-vitals" title={saga.myVitals?.injury || "在人物志里填写体力/精神后，这里显示真实读数；未填写时为 —"}>
            <div className="zm-vital">
              <span className="zm-vital-k">体力</span>
              <span className="zm-vital-bar"><i style={{ width: `${saga.myVitals?.hp ?? 0}%` }} /></span>
              <span className="zm-vital-n">{saga.myVitals?.hp ?? "—"}</span>
            </div>
            <div className="zm-vital">
              <span className="zm-vital-k">精神</span>
              <span className="zm-vital-bar sp"><i style={{ width: `${saga.myVitals?.spirit ?? 0}%` }} /></span>
              <span className="zm-vital-n">{saga.myVitals?.spirit ?? "—"}</span>
            </div>
          </div>

          {/* 在场：不用翻目录就能看到「这会儿身边有谁」，点名字看卡、点说话直接开聊 */}
          {(saga.hotspotNames || []).length > 0 && (
            <>
              <p className="zm-side-h">
                此地人物 <span>{(saga.hotspotNames || []).length}</span>
              </p>
              <ul className="zm-side-list zm-side-cast">
                {(saga.hotspotNames || []).filter((n: string) => n !== saga.playAsName).slice(0, 6).map((n: string) => (
                  <li key={n}>
                    <button
                      onClick={() => { setSheetName(n); setSheetOpen(true); }}
                      title={`打开 ${n} 的角色卡`}
                    >
                      <span className="zm-side-cast-ava">
                        <Figure
                          src={`/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(n)}`}
                          name={n}
                          shape="circle"
                          size={10}
                          imgClassName="h-full w-full object-cover object-top"
                        />
                      </span>
                      <span className="truncate">{n}</span>
                    </button>
                    <button
                      className="zm-side-act"
                      onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setChatWith(n); setShowChat(true); }}
                      title={`找 ${n} 说话`}
                    >
                      交谈
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          <p className="zm-side-h">
            行囊 <span>{myItemsList.length}</span>
          </p>
          {myItemsList.length === 0 ? (
            <p className="zm-side-empty">还空着</p>
          ) : (
            <ul className="zm-side-list">
              {myItemsList.slice(0, 6).map((it, i) => (
                <li key={`${it.name}-${i}`} title={it.source || undefined}>
                  <span className={it.damaged ? "zm-side-broken" : undefined}>{it.name}</span>
                  {it.quantity > 1 && <em>×{it.quantity}</em>}
                </li>
              ))}
            </ul>
          )}

          {/* 人事（2026-11-28 用户：「右侧根本没占满呀……为什么还有这么大空间」）
              空着的根子不是间距，是内容不够：此身 3 行 + 行囊 0 行 + 刚刚 3 行，
              一屏 900 高只用到 400。补这一块——它是每轮真会瞄一眼的东西：
              「谁跟我近、谁跟我过不去」。数据就是好感账，不新造字段；
              一条都没有（还没跟人打过交道）就整块不出现，不占位。 */}
          {ties.length > 0 && (
            <>
              <p className="zm-side-h">
                人事 <span>{ties.length}</span>
              </p>
              <ul className="zm-side-list zm-side-list-ties">
                {ties.map((r) => (
                  <li key={r.name} title={r.reason || undefined}>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    <em className={r.level >= 0 ? "zm-side-tie-up" : "zm-side-tie-down"}>
                      {r.level >= 0 ? `亲 ${r.level}` : `疏 ${Math.abs(r.level)}`}
                    </em>
                  </li>
                ))}
              </ul>
            </>
          )}

          <p className="zm-side-h">近事</p>
          {turns.length === 0 ? (
            <p className="zm-side-empty">还没落笔</p>
          ) : (
            /* 占满剩余高度：这一栏的下半截本来就该是时间线，而不是一片白。
               轮次多时它自己滚，按钮仍钉在底上。 */
            <ul className="zm-side-list zm-side-list-turns zm-side-fill">
              {[...turns].slice(-8).reverse().map((t) => (
                <li key={t.round}>
                  <em>{t.round}</em>
                  <span title={t.playerAction}>{t.playerAction}</span>
                </li>
              ))}
            </ul>
          )}

          {/* 底栏只保留章节收束；人物志统一由书脊「人」进入，避免同一功能两个入口。 */}
          <div className="zm-side-ops">
            {status === "playing" ? (
              <button
                onClick={() => void endChapter()}
                disabled={endingChapter}
                title="结束本章：AI 自动为这一章写 2-3 段收尾，然后归档。收尾看完本章就不能再写"
              >
                {endingChapter ? "写收尾…" : "结束本章"}
              </button>
            ) : activeChapter?.status === "archived" ? (
              <button
                onClick={() => void goLatestChapter()}
                className="!border-[var(--zm-zhu)] !text-[var(--zm-zhu)]"
                title="前往目前进度的最新一章"
              >
                前往第 {Math.max(activeChapter.index + 1, ...(saga.chapters || []).map((c) => c.index))} 章
              </button>
            ) : null}
          </div>
        </aside>

        {/* 书口只回答「此身在哪」。故事里的时间由叙事决定（可能一跳就是五百年），
            引擎不再拿轮次冒充「第几日」，也不把这个位置让给它。 */}
        <aside className="zm-edge">
          <div className="zm-edge-time">
            <span>此身</span>
            <span className="now" title={places.current ? `所在：${places.current}` : "所在不详"} style={{ maxHeight: 132, overflow: "hidden" }}>
              {places.current || "所在未详"}
            </span>
          </div>
          <div className="zm-edge-track"><i style={{ height: `${Math.max(3, Math.min(100, plotProgress))}%` }} /></div>
          <div className="zm-edge-pg">{cnNum(Math.max(1, round))}</div>
          <div className="zm-edge-group zm-edge-group-private" aria-label="关系与墨灵">
            <button
              type="button"
              className={`zm-edge-btn zm-edge-btn-family${familyOpen ? " on" : ""}`}
              onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setShowChat(false); setShowSocial(false); setAssistantOpen(false); setFamilyOpen(true); }}
              title="关系 · 家谱、亲密关系、个人关系与儿女"
              aria-label="打开关系谱册"
            ><small>关系</small></button>
            <button
              type="button"
              className={`zm-edge-btn zm-edge-btn-spirit${assistantOpen ? " on" : ""}`}
              onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setShowChat(false); setShowSocial(false); setFamilyOpen(false); setAssistantOpen((v) => !v); }}
              title="墨灵 · 再点一次关闭"
              aria-label="打开或关闭墨灵"
              aria-expanded={assistantOpen}
            ><small>墨灵</small></button>
          </div>
          <div className="zm-edge-sep" aria-hidden="true" />
          <button
            className="zm-edge-btn zm-edge-btn-chat"
            style={{ position: "relative" }}
            onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setChatWith(undefined); setShowChat(true); }}
            title="传音：需要互加传音才能交谈。点人物志里的人可直接找他聊。"
          >
            <small>传音</small>            {chatBadge > 0 && (
              <i
                style={{
                  position: "absolute", top: -3, right: -4, minWidth: 13, height: 13,
                  display: "inline-flex", alignItems: "center", justifyContent: "center",
                  padding: "0 2px", fontSize: 8, fontStyle: "normal", lineHeight: 1,
                  color: "var(--zm-paper, #EFE6D3)", background: "var(--zm-zhu, #9B3A2C)",
                }}
              >
                {chatBadge > 9 ? "9+" : chatBadge}
              </i>
            )}
          </button>
          <button
            className="zm-edge-btn zm-edge-btn-voice"
            onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setShowChat(false); setShowSocial(false); setShowVoice(true); }}
            title="语气 · 提示词中心：给所有对话与正文定调子（默认＝本世界的规则+那个人的人设）。改完全站生效。"
          >
            <small>语气</small>
          </button>
          <button
            className="zm-edge-btn zm-edge-btn-social"
            onClick={() => { setShowRightDrawer(false); setShowPushDrawer(false); setShowChat(false); setSocialWith(undefined); setShowSocial(true); }}
            title="互动：递帖、切磋、结盟、赠礼。NPC 依自身动机行动，并非原地等待指令。"
          >
            <small>互动</small>
          </button>
          <button
            className="zm-edge-btn zm-edge-btn-world"
            onClick={() => { setShowRightDrawer(false); setShowPushDrawer((v) => !v); }}
            title="世情：NPC 自行推进、势力消长、大事件。可看可不看，不打扰扮演。"
          ><small>世情</small></button>
          <button
            className="zm-edge-btn zm-edge-btn-menu"
            onClick={() => { setShowPushDrawer(false); setShowRightDrawer(true); }}
            title="背包 · 世界设定 · 地图 · 正文：这一局攒下的东西都在这里。"
          ><small>行装</small></button>
        </aside>

        {/* 世界推演：单独的一扇窗。关掉时，页面上一点世界态都不剩。 */}
        {showPushDrawer && (
          <FloatingLayer>
            <div className="zm-mask" onClick={() => setShowPushDrawer(false)} />
            <div className="zm-drawer right wide">
              <WorldPushPanel
                sessionId={sessionId}
                sagaId={sagaId}
                turns={turns}
                places={places}
                onPull={status === "playing" ? (text) => { setShowPushDrawer(false); act("custom", text); } : undefined}
                onClose={() => setShowPushDrawer(false)}
              />
            </div>
          </FloatingLayer>
        )}

        {showRightDrawer && (
          <FloatingLayer>
            <div className="zm-mask" onClick={() => setShowRightDrawer(false)} />
            <div className="zm-drawer right">
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--nv-border-2)] px-4 py-2.5">
                <span className="text-[11px] tracking-[0.3em] text-[var(--nv-text-tertiary)]">背 包 · 世 界</span>
                <button onClick={() => setShowRightDrawer(false)} className="text-sm text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]">✕</button>
              </div>
          <div className="flex shrink-0 border-b border-[var(--nv-border-2)]">
            {RIGHT_TABS.map(({ key, label, icon }) => (
              <button
                key={key}
                onClick={() => setRightTab(key)}
                className={`flex flex-1 items-center justify-center gap-1 py-2 text-xs font-medium transition-colors ${
                  rightTab === key
                    ? "border-b-2 border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                    : "border-b-2 border-transparent text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                }`}
              >
                <Icon name={icon} size={12} /> {label}
              </button>
            ))}
          </div>
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-3 text-xs">
            {rightTab === "text" && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                    <Icon name="file" size={13} className="text-[var(--nv-creative)]" /> 正文进度
                  </p>
                  {narrative && (
                    <button
                      onClick={() => { navigator.clipboard.writeText(narrative).then(() => toastSuccess("本章正文已复制到剪贴板")).catch(() => toastError("复制失败")); }}
                      className="rounded-md border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[10px] text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)]"
                      title="复制本章累积的全部叙事正文"
                    >
                      复制全文
                    </button>
                  )}
                </div>
                <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-[var(--nv-surface-2)]">
                  <div className="h-full rounded-full bg-[var(--nv-creative)] transition-all duration-700" style={{ width: `${Math.min(100, (totalWords / 3000) * 100)}%` }} />
                </div>
                <p className="text-right text-[var(--nv-text-tertiary)]">本轮累计：{totalWords} 字 · 第 {round} 轮</p>
                <div className="mt-3 whitespace-pre-wrap leading-relaxed text-[var(--nv-text-secondary)] opacity-80">
                  {narrative || "正文将在游戏互动过程中实时生成…"}
                </div>
              </div>
            )}
            {rightTab === "backpack" && (
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                    <Icon name="backpack" size={13} className="text-[var(--nv-creative)]" /> 我的背包
                    <span className="text-[10px] font-normal text-[var(--nv-text-tertiary)]">
                      {items.filter((i) => isLocalPlayerItem(i, saga.playAsName)).length} 件
                    </span>
                  </p>
                  {/* 「别人的背包去他的角色卡里看」——2026-11-28 用户的定法：
                      这一页只回答「我身上有什么」。原来那三档（全部/主角/同伴）
                      把别人的东西混进来，既看不清自己，也和角色卡重复。 */}
                  <span className="text-[10px] text-[var(--nv-text-muted)]">
                    别人的在角色卡里
                  </span>
                </div>
                {/* 类别筛选（2026-11-26）：按物的门类看，像鬼谷的物品页那样一排分类 */}
                <div className="bp-cats">
                  {([
                    { k: "all", label: "全部" },
                    { k: "consumable", label: "消耗" },
                    { k: "equipment", label: "装备" },
                    { k: "quest", label: "任务" },
                    { k: "currency", label: "货币" },
                  ] as const).map(({ k, label }) => (
                    <button
                      key={k}
                      onClick={() => setBackpackCat(k)}
                      className={`bp-cat${backpackCat === k ? " on" : ""}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {(() => {
                  /* 这一页只有我的东西（2026-11-28）。owner 空白的也算我的——
                     引擎给玩家入账时有时不写 owner，按「无主即玩家」的老口径接上，
                     否则刚捡的东西会忽然不在背包里。 */
                  const visibleItems = items.filter((i) => isLocalPlayerItem(i, saga.playAsName));                  // 确定性操作：引擎先扣这一件，模型只写后果（不再靠它记不记得打 CI|）
                  const useItem = (i: GItem, verb: "使用" | "装备") =>
                    act("use_item", `${verb}：${i.name}`, undefined, {
                      worldOp: { kind: "use", item: i.name, owner: i.owner },
                    });
                  const discardItem = (i: GItem) =>
                    act("custom", `丢掉「${i.name}」`, undefined, {
                      worldOp: { kind: "discard", item: i.name, owner: i.owner },
                    });
                  /**
                   * 背包网格（2026-11-26 参考鬼谷物品页）：一格一件，类别色边、数量角标，
                   * 悬停才出操作。此前是"一行一件 + 每行两个按钮"，一屏看不了几件东西。
                   * 不写数值、不编稀有度——只有物名、数量、状态（损坏/已装备）。
                   */
                  const catOf = (i: GItem): "consumable" | "equipment" | "quest" | "currency" =>
                    i.category === "equipment" ? "equipment"
                      : i.category === "quest" ? "quest"
                        : i.category === "currency" ? "currency" : "consumable";
                  const renderGroups = (list: GItem[]) => {
                    const shown = list.filter((i) => backpackCat === "all" || catOf(i) === backpackCat);
                    if (!shown.length) {
                      return <p className="bp-empty">{backpackCat === "all" ? "这里还没有东西。" : "这一类还没有东西。"}</p>;
                    }
                    return (
                      <div className="bp-grid">
                        {shown.map((i, idx) => {
                          const cat = catOf(i);
                          const action: "使用" | "装备" | null =
                            cat === "equipment" ? "装备" : cat === "consumable" ? "使用" : null;
                          /** 这个词条有外观图就显示它，没有才回退到「一个字」的占位 */
                          const itemCard = itemCardByName.get(i.name);
                          const imgUrl =
                            itemCard?.avatarVersion && itemCard.cardId
                              ? `/api/game/saga/${sagaId}/items/image?cardId=${itemCard.cardId}&v=${itemCard.avatarVersion}`
                              : "";
                          return (
                            <div
                              key={idx}
                              role="button"
                              tabIndex={0}
                              onClick={() => setItemDetail(i)}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setItemDetail(i); } }}
                              className={`bp-cell bp-${cat}${newItemKeys.has(`${i.name}|${i.owner || "主角"}`) ? " bp-new" : ""}`}
                              title={`${i.name}${i.source ? `\n${i.source}` : ""}${i.owner && i.owner !== "主角" ? `\n归属：${i.owner}` : ""}\n点开看详情`}
                            >
                              {/* 有外观图就显示图（2026-11-30 用户：「物品栏同样显示」）；
                                  没有才回退到一个字——格网要的是一眼扫过去的形。 */}
                              {/* 有外观图就显示图；图挂了/没画过 → 色块 + 一个字
                                  （2026-11-30 用户：「不能是空白头像」）。 */}
                              {imgUrl ? (
                                <Figure src={imgUrl} name={i.name} kind="item" imgClassName="bp-cell-img" alt={i.name} />
                              ) : (
                                <NameGlyph name={i.name} kind="item" size={21} />
                              )}
                              {i.damaged && <em className="bp-bad" title="已损坏——可能影响使用，也可能藏着内情">损</em>}
                              {i.equipped && <em className="bp-eq" title="已装备">着</em>}
                              {i.quantity > 1 && <i className="bp-qty">{i.quantity}</i>}
                              <div className="bp-ops">
                                {action && (
                                  <button
                                    onClick={(e) => { e.stopPropagation(); useItem(i, action); }}
                                    disabled={status !== "playing"}
                                    title={`${action}「${i.name}」——立刻从背包划掉，正文只写后果`}
                                  >
                                    {action === "装备" && i.equipped ? "卸" : action}
                                  </button>
                                )}
                                <button
                                  onClick={(e) => { e.stopPropagation(); discardItem(i); }}
                                  disabled={status !== "playing"}
                                  title={`丢掉「${i.name}」——确定性操作，不靠模型记`}
                                >
                                  丢
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  };
                  if (visibleItems.length === 0) {
                    return <p className="italic text-[var(--nv-text-muted)]">背包为空</p>;
                  }
                  /* 不分节了（2026-11-28）：这一页只有我的东西，按归属者分节等于
                     用一整行标题再写一遍「我的背包」。别人的背包请去他的角色卡里看。 */
                  return renderGroups(visibleItems);
                })()}
              </div>
            )}
            {rightTab === "map" && (
              <SagaMapPanel
                sessionId={sessionId}
                round={round}
                currentPlace={places.current}
                sagaId={sagaId}
              />
            )}

            {rightTab === "world" && (
              <div>
                {/* 导出设定（2026-12-05 用户令）：放在「本局」最上面，两种范围都支持 */}
                <div className="mb-3 border border-[var(--nv-creative)]/35 bg-[var(--nv-creative)]/[0.06] p-3">
                  <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--nv-text-primary)]">
                    <Icon name="upload" size={12} className="text-[var(--nv-creative)]" /> 导出设定
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">
                    世界卡、角色卡、人物卡一并带走；也可以只带走最初探讨出来的那一份。
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <a
                      href={`/api/game/saga/${sagaId}/export?scope=initial`}
                      download
                      title="只导出建本时冻结的探讨设定（世界/角色/世界书）"
                      className="border border-[var(--nv-border-2)] px-2 py-1.5 text-center text-[10.5px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)]/50 hover:text-[var(--nv-creative)]"
                    >
                      只导出探讨设定
                    </a>
                    <a
                      href={`/api/game/saga/${sagaId}/export?scope=current`}
                      download
                      title="导出当前全部：世界卡、角色卡、故事线、因果"
                      className="border border-[var(--nv-creative)]/45 bg-[var(--nv-creative)]/12 px-2 py-1.5 text-center text-[10.5px] font-medium text-[var(--nv-creative)] transition-colors hover:bg-[var(--nv-creative)]/20"
                    >
                      导出当前全部
                    </a>
                  </div>
                </div>
                {/* 城里的动静：只在你脚下这块地方才出现，且第一眼只给环境异常 */}
                {marksHere.length > 0 && (
                  <div className="mb-3 space-y-2">
                    {marksHere.map((m) => (
                      <div key={m.id} className="border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
                        <p className="text-[9.5px] tracking-[0.2em] text-[var(--nv-text-muted)]">城里的动静</p>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--nv-text-secondary)]">
                          {m.hint || (m.seen ? m.notice : "")}
                        </p>
                        {!m.seen && m.notice && (
                          <button
                            onClick={() => setOpenMark(openMark === m.id ? null : m.id)}
                            className="mt-1.5 text-[10.5px] text-[var(--nv-creative)] hover:opacity-75"
                          >
                            {openMark === m.id ? "合上" : "凑近看"}
                          </button>
                        )}
                        {openMark === m.id && (
                          <p
                            className="mt-1.5 border-l-2 border-[var(--nv-border-2)] pl-2 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]"
                            style={{ fontFamily: "var(--zm-kai)" }}
                          >
                            {m.notice}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="mb-3 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                  <Icon name="globe" size={13} className="text-[var(--nv-creative)]" /> 这一局在讲什么
                </p>
                {/* 世界设定本身不在这一栏（2026-11-28）：那份清单是为了"读"，
                    而设定是要"改"的——改的地方在左抽屉第一位「世界」，能就地编辑、
                    能预览召回。这里只留这一局的简介与本章章纲。 */}
                {!saga.synopsis && !activeChapterOutline ? (
                  <p className="italic text-[var(--nv-text-muted)]">这一局还没有立起方向——在开场剧情里走两步就长出来了。</p>
                ) : (
                  <div className="space-y-3">
                    {saga.synopsis && (
                      <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-3">
                        <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                          <Icon name="book" size={11} /> 世界观
                        </p>
                        <p className="whitespace-pre-wrap leading-relaxed text-[var(--nv-text-secondary)]">{saga.synopsis}</p>
                      </div>
                    )}
                    {activeChapterOutline && (
                      <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-3">
                        <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                          <Icon name="clipboard" size={11} /> 本章章纲
                        </p>
                        <p className="whitespace-pre-wrap leading-relaxed text-[var(--nv-text-secondary)]">{activeChapterOutline}</p>
                      </div>
                    )}
                    {saga.loreEntries.length > 0 && (
                      <p className="text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
                        左侧书脊「世」里有 {saga.loreEntries.length} 条设定，可以逐条改。
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
            </div>
          </FloatingLayer>
        )}
      </div>

      {/* ── 物品详情（2026-11-26）：格子只放得下名字与数量，来历/状态/操作在这里看。
          永远读当前背包里那一件——用掉/丢掉之后自动关。 ── */}
      {detailItem && (
        <div className="bp-detail-mask" onClick={() => setItemDetail(null)}>
          <div className="bp-detail" role="dialog" aria-label={detailItem.name} onClick={(e) => e.stopPropagation()}>
            <header className="bp-detail-h">
              <span className={`bp-detail-cat ${
                detailItem.category === "equipment" ? "equipment"
                  : detailItem.category === "quest" ? "quest"
                    : detailItem.category === "currency" ? "currency" : "consumable"
              }`}>
                {detailItem.category === "equipment" ? "装备"
                  : detailItem.category === "quest" ? "任务"
                    : detailItem.category === "currency" ? "货币" : "消耗"}
              </span>
              <b>{detailItem.name}</b>
              <button className="bp-detail-x" onClick={() => setItemDetail(null)} aria-label="关闭">✕</button>
            </header>
            {/* 外观图（2026-11-30）：有图才占位，没图画一个空框等于告诉玩家"这里本该有图" */}
            {detailItemCard?.cardId &&
              (detailItemCard.avatarVersion ? (
                <img
                  className="bp-detail-img"
                  src={`/api/game/saga/${sagaId}/items/image?cardId=${detailItemCard.cardId}&v=${detailItemCard.avatarVersion}`}
                  alt={detailItem.name}
                />
              ) : (
                /* 有词条但还没画：给色块而不是空框——空框像坏掉的图，
                   色块至少说明"这件东西有个位置，点下面能画一张"。 */
                <span className="bp-detail-glyph">
                  <NameGlyph name={detailItem.name} kind="item" size={34} />
                </span>
              ))}
            <dl className="bp-detail-rows">
              <div><dt>数量</dt><dd>×{detailItem.quantity}</dd></div>
              <div><dt>归属</dt><dd>{detailItem.owner || "主角"}</dd></div>
              {detailItem.source && <div><dt>来历</dt><dd>{detailItem.source}</dd></div>}
              <div><dt>状态</dt><dd>{detailItem.damaged ? "已损坏" : detailItem.equipped ? "已装备" : "完好"}</dd></div>
            </dl>
            <footer className="bp-detail-ops">
              {/*
                画外观（2026-11-30）：只有确实有物品词条时才给这个按钮。
                没有词条就没有「长什么样」可画，点一下只会得到一句报错。
              */}
              {detailItemCard?.cardId && (
                <button onClick={() => void drawItemImage(detailItem.name)} disabled={itemDrawing}>
                  {itemDrawing ? "绘制中…" : detailItemCard.avatarVersion ? "重画" : "画一张"}
                </button>
              )}
              {(detailItem.category === "equipment" || detailItem.category === "consumable"
                || !detailItem.category || detailItem.category === "other") && (
                <button
                  disabled={status !== "playing"}
                  onClick={() => {
                    const verb = detailItem.category === "equipment" ? "装备" : "使用";
                    act("use_item", `${verb}：${detailItem.name}`, undefined, {
                      worldOp: { kind: "use", item: detailItem.name, owner: detailItem.owner },
                    });
                    setItemDetail(null);
                  }}
                >
                  {detailItem.category === "equipment" ? (detailItem.equipped ? "卸下" : "装备") : "使用"}
                </button>
              )}
              {/*
                背包物品 ↔ 世界卡对应（2026-11-30 用户：「包括物品都需要有对应」）。
                以前这两套各走各的：背包里点开只有数量/归属/丢掉，看不到「这是什么东西」。
                走 openSomeone 而不是直接开物品板块——因为它会先找有没有这张卡
                （「照夜刀」→「逆刃刀魂（金手指）」），没有才摊开新建。
              */}
              <button
                onClick={() => {
                  setItemDetail(null);
                  openSomeone(detailItem.name);
                }}
              >
                看设定
              </button>
              <button
                disabled={status !== "playing"}
                onClick={() => {
                  act("custom", `丢掉「${detailItem.name}」`, undefined, {
                    worldOp: { kind: "discard", item: detailItem.name, owner: detailItem.owner },
                  });
                  setItemDetail(null);
                }}
              >
                丢掉
              </button>
            </footer>
            {itemDrawErr && <p className="bp-detail-err">{itemDrawErr}</p>}
            <p className="bp-detail-note">确定性操作：点了就从背包划掉，正文只写后果。</p>
          </div>
        </div>
      )}

      {/* ── 检定 · 虚空投掷（2026-12-05 用户令）：
          一劳永逸放在正中，是一件必须看的仪式。骰子滚 → 落定 → 盖印 → 继续。
          体力/精神是权重，也是结果的一部分：卡里直接给出这一掷的消耗。 ── */}
      {dice && (
        <div className="dice-stage" data-dice-state={dice.rolling ? "rolling" : "result"}>
          <div
            className="dice-card"
            data-tone={
              dice.result
                ? dice.result.label === "失败" || dice.result.label === "大失败"
                  ? "bad"
                  : dice.result.label === "勉强成功"
                    ? "mid"
                    : "good"
                : "rolling"
            }
            onClick={(e) => e.stopPropagation()}
          >
            <p className="dice-eyebrow">事 件 裁 决 · 命 运 投 掷</p>
            <p className={`dice-event${dice.result?.eventGist ? "" : " is-muted"}`}>
              {dice.result?.eventGist || (dice.rolling ? "裁决官正在权衡此事的走向……" : "查看这一轮会怎么演")}
            </p>
            {dice.rolling ? (
              <>
                <DiceCubes3D rolling d100={0} />
                <p className="dice-hint">两枚骰子正在骰盘里翻滚……</p>
                <p className="dice-subhint">点数在投出时已经定下，按停可提前揭晓</p>
                <button className="dice-stop" onClick={stopDice}>按停骰子</button>
              </>
            ) : dice.result ? (() => {
              const label = dice.result.label;
              const bad = label === "失败" || label === "大失败";
              const mid = label === "勉强成功";
              const tone = bad ? "bad" : mid ? "mid" : "good";
              const rate = dice.result.successRate ?? 55;
              const lucky = label === "大成功";
              const disaster = label === "大失败";
              return (
                <>
                  <DiceCubes3D rolling={false} d100={dice.result.d100} />
                  <div className={`dice-equation ${tone}`}>
                    <span className="roll">{dice.result.d100 === 100 ? "00" : dice.result.d100}</span>
                    <span className="cmp">{lucky ? "≤" : disaster ? "≥" : dice.result.d100 <= rate ? "≤" : ">"}</span>
                    <span className="target">{lucky ? "10" : disaster ? "96" : `${rate}%`}</span>
                    <span className={`eq ${tone}`}>{lucky ? "金区" : disaster ? "大凶" : dice.result.d100 <= rate ? "成功" : "失败"}</span>
                  </div>
                  <DiceGauge d100={dice.result.d100} successRate={rate} />
                  <p className="dice-rule-sentence">{explainRoll(dice.result.d100, rate, label)}</p>
                  <p className={`dice-verdict ${tone}`}>{label}</p>
                  {dice.result.d100 === 100 ? <p className="dice-subhint">两骰 00 记作 100</p> : null}
                  {/* 判定细节默认收起：想看再展开，不挡正文 */}
                  <details className="dice-more">
                    <summary>展开判定详情</summary>
                    {dice.result.note ? <p className="dice-note">{dice.result.note}</p> : null}
                    {dice.result.stages && dice.result.stages.length > 0 ? (
                      <div className="dice-stages">
                        <span className="dice-stages-label">此 事 要 走 的 几 步</span>
                        <div className="dice-stages-list">
                          {dice.result.stages.map((s, i) => (
                            <span key={i} className={i === 0 ? "is-current" : ""}>
                              {i === 0 ? "本轮" : i + 1} · {s}
                            </span>
                          ))}
                        </div>
                        <small>本轮只推进第一步，不一步到位</small>
                      </div>
                    ) : null}
                    {dice.result.stakes ? <p className="dice-stakes">{dice.result.stakes}</p> : null}
                    <div className="dice-detail">
                      <RollTracePanel
                        compact
                        d100={dice.result.d100}
                        successRate={dice.result.successRate}
                        label={dice.result.label}
                        reasons={dice.result.reasons}
                      />
                    </div>
                  </details>
                  <div className="dice-foot">
                    {dice.result.rerollMax !== 0 && (dice.result.rerollMax === -1 || dice.result.rerollsLeft > 0) ? (
                      <button onClick={reroll} className="dice-reroll" title="不服就再掷一次">
                        重骰 {dice.result.rerollMax === -1 ? "∞" : `剩 ${dice.result.rerollsLeft}`}
                      </button>
                    ) : (
                      <span className="dice-real">真实模式 · 骰出什么是什么</span>
                    )}
                    <Button onClick={continueAfterRoll} className="btn-primary h-8 rounded-lg px-4 text-xs">
                      继续 <Icon name="arrowRight" size={11} />
                    </Button>
                  </div>
                </>
              );
            })() : dice.earlyD100 ? (
              <>
                <DiceCubes3D rolling={false} d100={dice.earlyD100} />
                <p className="dice-hint">两骰已经落定 · {dice.earlyD100 === 100 ? "00 记作 100" : dice.earlyD100}</p>
                <p className="dice-subhint">
                  {dice.error ?? "裁决官正在核对这一次的成功率与成败……"}
                </p>
                {dice.error ? (
                  <button className="dice-stop" onClick={retryRoll}>重新裁决</button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* ── 人物卡（纸本）：看他的同时就能对他动手，正文区不再放这套 UI ── */}
      {/* 往来：独立的一整块。头像 + 气泡 + 完整记录，微信式排布 */}
      <ChatCenter
        open={showChat}
        sessionId={sessionId}
        sagaId={sagaId}
        initialWith={chatWith}
        currentRound={round}
        onClose={() => { setShowChat(false); setChatWith(undefined); }}
      />

      {/* 交互：动作页。与往来分开——传音只是其中一个动词，战斗/切磋/递帖/销毁同在这一页 */}
      <SocialPanel
        open={showSocial}
        sessionId={sessionId}
        sagaId={sagaId}
        initialWith={socialWith}
        onAct={(t) => { void act("custom", t); }}
        onOpenFamily={() => { setShowSocial(false); setFamilyOpen(true); }}
        onOpenChat={(who) => { setShowSocial(false); setChatWith(who); setShowChat(true); }}
        onClose={() => { setShowSocial(false); setSocialWith(undefined); }}
      />

      {/* 说话方式：玩家自定义提示词，默认＝我们的规则+人设；聊天/群聊/正文都吃这一份 */}
      <VoicePromptPanel
        open={showVoice}
        sessionId={sessionId ?? ""}
        sagaId={sagaId}
        onClose={() => setShowVoice(false)}
      />

      {/* 自定义文风：叙事文风走小说模式同一份配置（模板/层级/工坊/笔记），战斗笔法管攻防 */}
      <GameStylePanel
        open={showStyle}
        sessionId={sessionId ?? ""}
        projectId={saga?.projectId ?? null}
        onClose={() => setShowStyle(false)}
      />

      <PersonPanel
        open={!!interactChar}
        name={interactChar || ""}
        sagaId={sagaId}
        level={interactChar ? (saga.relations?.[interactChar]?.level ?? 0) : 0}
        items={items}
        extSlots={extSlots}
        disabled={status !== "playing"}
        fallbackBrief={interactChar
          ? (entities.find((e) => e.name === interactChar)?.description
            || (scannedAddresses.some((h) => h.name === interactChar) || addressGroups.some((g) => g.primary === interactChar)
              ? scannedBrief(interactChar) || addressGroups.find((g) => g.primary === interactChar && g.evidence.length)?.evidence[0] || ""
              : ""))
          : ""}
        isSelf={!!interactChar && interactChar === (saga.playAsName || "")}
        onAct={(text, type, extra) => { if (interactChar) interactWith(interactChar, type || "custom", text, extra); }}
        suggestions={options.map((o) => o.text).filter(Boolean).slice(0, 4)}
        onExtChange={setExtSlots}
        sessionId={sessionId}
        onOpenChat={(who) => { setInteractChar(null); setChatWith(who); setShowChat(true); }}
        onSpar={(who) => { setInteractChar(null); void startBattle(who, { triggerRound: round, sessionId: sessionId || undefined }); }}
        onClose={() => setInteractChar(null)}
      />

      {/* 战斗已在正文对应轮次里内联展开；这里不再挂全屏舞台 */}

      {/* ── 角色卡 / 个人界面（我的角色 + 同伴） ── */}
      <CharacterSheetPanel
        sagaId={sagaId}
        open={sheetOpen}
        initialName={sheetName}
        isPlayerView
        items={items.map((i) => ({ name: i.name, category: i.category, owner: i.owner, broken: i.damaged, effect: i.source, hidden: (i as any).hidden }))}
        onClose={() => setSheetOpen(false)}
        onPlayAsChanged={() => { void load(); }}
        onRosterChanged={() => { void load(); }}
        protagonistDead={protagonistDead}
        onDeathChoice={(mode, target) => { void doSwitchView(mode, target); }}
        onUseItem={(itemName) => { setSheetOpen(false); void runAction("custom", `使用「${itemName}」`, undefined, undefined); }}
      />

      {/* 墨灵 · 游戏本管家（2026-12-05）：入口在左侧书脊，提案逐条采纳后才落库 */}
      <GameAssistantPanel
        sagaId={sagaId}
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        onChanged={() => { void load(); }}
      />

      {/* ── 章末回顾（第 19 项）：这一程留下了什么。一项都没有就不渲染那一行。 ── */}
      <StoryWorkbench
        sagaId={sagaId}
        open={storyOpen}
        onClose={() => {
          setStoryOpen(false);
          // 工作台里改了因果/故事线，抽屉那份 saga 快照就旧了（比如因果页的未了/已了计数）。
          // 关窗时重拉一次，玩家回到抽屉看到的数字与刚做的一致。
          void load();
        }}
        refreshKey={round}
        initialTab={storyTab}
        pursueDisabled={status !== "playing"}
        onPursueLine={(line) => {
          setStoryOpen(false);
          void act("custom", `我想顺着故事线「${line.title}」推进一步。请从当前地点和在场人物自然接下去，只推进一小步，不直接跳到结局。${line.description ? `这条线目前的情况：${line.description}` : ""}`);
        }}
        onDraftAction={(text) => {
          setCustomInput(text);
          focusCustomAction();
          toastInfo("导演建议已填进行动框，可修改后再发送");
        }}
      />
      <Modal open={newbornNotice.length > 0} onClose={() => setNewbornNotice([])} bare labelledBy="newborn-title" panelClassName="nv-wb w-full max-w-[480px] p-5">
        <h2 id="newborn-title" className="nv-wb-title"><Icon name="sparkles" size={17} /> 家中添丁</h2>
        {newbornNotice.map((child) => (
          <p key={child.id} className="mt-3 text-[13px] leading-relaxed text-[var(--nv-text-secondary)]">
            {child.parents.join(" 与 ")}的{child.sex}孩已出生。出生记录已留下，还没有取名入卡；你可以现在取名，也可以稍后再到「自 · 家室」处理。
          </p>
        ))}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn-ghost px-4 py-2 text-xs" onClick={() => setNewbornNotice([])}>稍后</button>
          <button className="btn-primary px-4 py-2 text-xs" onClick={() => { setNewbornNotice([]); setFamilyOpen(true); }}>去取名</button>
        </div>
      </Modal>

      <Modal open={familyOpen} onClose={() => setFamilyOpen(false)} bare labelledBy="family-modal-title" panelClassName="nv-wb nv-family-modal w-full max-w-[900px] h-[88vh] flex flex-col overflow-hidden">
        <div className="nv-wb-head shrink-0">
          <h2 id="family-modal-title" className="nv-wb-title"><Icon name="bookmarked" size={17} /> 关系谱册</h2>
          <button className="nv-wb-x" onClick={() => setFamilyOpen(false)} aria-label="关闭" title="关闭"><Icon name="x" size={15} /></button>
        </div>
        <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <FamilyPanel
            sagaId={sagaId}
            wide
            disabled={status !== "playing"}
            onChanged={() => void load()}
            onOpenCharacter={(name) => { setFamilyOpen(false); openSomeone(name); }}
            onOpenChat={(name) => { setFamilyOpen(false); setChatWith(name); setShowChat(true); }}
            onOpenSocial={(name) => { setFamilyOpen(false); setSocialWith(name || undefined); setShowSocial(true); }}
            onAct={(text) => { setFamilyOpen(false); return act("custom", text); }}
          />
        </div>
      </Modal>

      <WorldWorkbench
        sagaId={sagaId}
        open={worldOpen}
        onClose={() => {
          setWorldOpen(false);
          // 清掉这次从正文点进来的名字：不清的话，下次手动开世界卡会莫名弹出一个新建表单
          setWorldFocusName(null);
          // 同故事工作台：改完卡关窗重拉，抽屉的「共 N 条 / 每轮都带」才不会停在旧数字
          void load();
        }}
        refreshKey={round}
        initialModule={worldFocus}
        initialTitle={worldFocusName}
        onOpenCharacter={(name) => { setWorldOpen(false); openSomeone(name); }}
      />

      <ChapterRecapCard
        open={chapterReview !== null}
        chapterIndex={chapterReview?.chapterIndex}
        chapterTitle={chapterReview?.chapterTitle}
        rounds={chapterReview?.rounds ?? 0}
        words={chapterReview?.words ?? 0}
        items={chapterReview?.items ?? []}
        relations={chapterReview?.relations ?? []}
        events={chapterReview?.events ?? []}
        onClose={() => setChapterReview(null)}
        onNext={() => void openNextChapter(chapterReview?.chapterIndex ?? activeChapter?.index ?? 1)}
      />

      {/* ── 导出对比（第 20 项）：原有正文与游戏写的正文二选一，默认保留原正文 ── */}
      <ChapterExportCompare
        open={exportCompare !== null}
        original={exportCompare?.original ?? ""}
        next={exportCompare?.next ?? ""}
        busy={exportBusy}
        error={exportError}
        onKeepOriginal={() => { void keepOriginalContent(); }}
        onKeepNext={keepExportedContent}
      />

      {showTutorial && (
        <Modal open onClose={() => setShowTutorial(false)} bare panelClassName="max-w-lg" labelledBy="saga-tutorial-title">          <div className="p-6">
            <div className="mb-3 flex items-center gap-2">
              <Icon name="gamepad" size={22} className="text-[var(--nv-creative)]" />
              <h2 id="saga-tutorial-title" className="text-lg font-bold text-[var(--nv-text-primary)]">游戏本 · 玩法指引</h2>
            </div>
            <div className="space-y-3 text-sm leading-relaxed text-[var(--nv-text-secondary)]">
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">基本玩法</p>
                <p className="text-xs">左侧选一章点「开始本章」→ 阅读叙事 → 点选项 / 快捷动作 / 自由输入行动 → 剧情实时推进，发现与物品变动即时上屏。</p>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">两种模式有什么区别</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">自由叙事</span>：没有骰子，AI 裁决一切行动成败。</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">跑团检定</span>：战斗/偷袭/说服等对抗行动先掷骰（d100 对比成功率），骰出什么是什么，AI 只负责把结果演成剧情。难度档决定重骰次数：简单无限 / 困难 3 次 / 真实不可重骰。</p>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">三种叙事视点（顶栏「视角」随时切换）</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">第一人称·亲历</span>：你就是你的角色，正文用「你」写；你只知道 TA 能感知到的。</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">第三人称·小说</span>：你替角色做决定，正文用名字/他/她写 TA，镜头跟着 TA 走，像读小说，悬念不提前揭。</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">上帝·群像编排</span>：不扮演任何人。你的输入是导演编排（安排谁做什么、镜头切到哪、发生什么），AI 必须照演；快捷条变成「推进时间 / 切镜头 / 制造意外 / 旁人视角 / 多线并行」，左栏还会显示 AI 藏起来的暗线真相。</p>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">面板速览</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">左边书脊</span>：「目」只管章节；「事」看进度与行动记录；「人」打开角色卡；「伏」记伏笔；「线」打开故事线；「世」改世界设定。左下角「在此」统一打开处境、行动牌、自由目标与家室；右侧「墨灵」是唯一的管家入口，再点一次可关闭。</p>
                <p className="text-xs"><span className="text-[var(--nv-text-primary)]">右侧书口</span>：上方 <b>家室</b> 打开道侣、儿女与成长时间线，<b>墨灵</b> 管理角色卡、世界卡与背包；中间 <b>传音</b> 找人说事（要先互加传音）、<b>互动</b> 身边的人与走动；下方 <b>语气</b> 给对话定调子、<b>世情</b> 看世界自行推演、<b>行装</b> 使用或装备身上的东西。</p>
                <p className="text-xs">正文里带下划线的词都能点：<span className="text-[#9B3A2C]">朱红实线=人</span>、<span className="text-[#35506B]">黛蓝虚线=地点</span>、<span className="text-[#7F6126]">赭色点线=物品</span>、<span className="text-[#2F5D50]">墨绿波浪=势力</span>、灰=设定。</p>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">连续游玩</p>
                <p className="text-xs">一章玩到想收尾时点「结束本章」：AI 会先自动写 2-3 段收尾（按当前视角口径），然后把本章归档，正文不丢。点「继续下一章」则连收尾带开新章一次做完，新章自动继承前情，不用退出重来。</p>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">「化身角色亲历剧情」一轮到底发生什么</p>
                <ol className="space-y-1 pl-4 text-xs list-decimal">
                  <li><span className="text-[var(--nv-text-primary)]">你出招</span>：点选项 / 快捷动作 / 角色交互（观察·对话·交易·讨要·偷窃·抢夺·赠予）/ 从角色卡用装备 / 或直接自由输入任何行动。</li>
                  <li><span className="text-[var(--nv-text-primary)]">判定</span>（仅跑团检定）：检定官先读你的能力与处境，给出成功率与理由 → d100 掷骰（右下角动画，不挡操作）→ 骰出什么是什么，成败再交给叙事。能力写在角色卡里就会成为加成依据。</li>
                  <li><span className="text-[var(--nv-text-primary)]">演出</span>：AI 用第二人称「你」写这一轮；遇到的每个角色都按自己的目的行动——可以合作、敷衍、撒谎，也可能趁你不备做点什么。</li>
                  <li><span className="text-[var(--nv-text-primary)]">实时演算</span>：途中发现的人/势力/物品即时上屏；拿到、失去、损坏、被转移的物品立即更新到对应角色的背包（不等轮末）。</li>
                  <li><span className="text-[var(--nv-text-primary)]">接续</span>：每轮 300-600 字结束后给 3-4 个抉择，也可以完全不理它们、输入自己的行动。这是大世界探索的节奏——抉择不必都是大事件，「继续修炼」「继续赶路」「再探一处」这类平缓推进同样成立；事件按章纲与因果自然到来。</li>
                </ol>
              </div>
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">角色卡与个人界面</p>
                <p className="text-xs">左栏「我的角色」点开是你的个人界面：状态（体力/精神/伤势/情绪/位置）、个人背包、能力（检定时加成）、关系与备注，可逐项编辑。点任意同伴也能看 TA 的角色卡；底部「以 TA 的身份继续」即可换人——世界与进度不变，只换视角。</p>
              </div>
            </div>
            <button onClick={() => setShowTutorial(false)} className="mt-5 w-full btn-primary rounded-xl py-2.5 text-sm font-medium">
              明白了
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function SagaDetailPage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-20"><LoadingDots label="加载" /></div>}>
      <SagaDetailInner />
    </Suspense>
  );
}

/**
 * 同人卡片的装配与分流（2026-12-02 同人独立页）
 *
 * 一条链上的三个纯函数，页面只管 UI，判据全在这里：
 *   ① assembleFanficCards —— 预设 + 原作解析结果 + 自创角色 → 一张卡片清单
 *   ② gateOpeningCast    —— 开场在场闸门（不能全员登场）
 *   ③ splitCardsForNovel —— 卡片 → 角色卡 / 世界书词条（小说模式落库口径）
 *
 * 为什么单独一层：游戏模式（buildSagaPayload）与小说模式（adopt-batch）
 * 需要同一份「谁进角色池、谁进世界书」的判断，各写一份必漂。
 */
import type { AdoptedItem } from "@/core/explore/types";
import type { ParsedCharacter, ParsedLoreEntry } from "@/core/settings/parser";
import type { ParsedBundle } from "@/core/parsing/unified";
import { bundleToAdopted } from "@/core/parsing/unified";
import { decorateContent, isOpeningKnown, revealKeys, type RevealInfo } from "@/core/parsing/reveal";
import {
  buildFanficAdopted,
  customRoleCard,
  withOpeningNode,
  FANFIC_DEFAULT_OPENING,
  FANFIC_PRESENT_KEY,
  FANFIC_PRESET_ID,
} from "@/core/game/fanfic-preset";

/** 原作解析回来的一行角色（只取展示与落库需要的字段） */
export interface ImportedCharacter {
  name: string;
  role?: string;
  aliases?: string[];
  background?: string;
  storyLine?: string;
  /** 是否开场就在场（用户可勾；默认按 role 判断） */
  present?: boolean;
  /** 时序判据：后期人物即使被勾了在场也不放行 */
  reveal?: RevealInfo;
  /** 是否采纳进这次同人（默认 true） */
  selected?: boolean;
}

export interface ImportedLore {
  title: string;
  category?: string;
  keys?: string[];
  content?: string;
  /** 后期揭示的设定带标记，不进开局正文 */
  reveal?: RevealInfo;
  selected?: boolean;
}

export interface FanficCustomRole {
  name: string;
  description: string;
}

export interface AssembleFanficOptions {
  /** 是否使用内置《诡秘之主》预设（默认 true） */
  presetOn?: boolean;
  /** 开局节点；留空 = 第一章时间线 */
  openingNode?: string;
  /** 扮演谁（决定开场在场与主角身份） */
  playAs?: string;
  /** 自创角色（设定圆满直接生效） */
  customRoles?: FanficCustomRole[];
  /** 原作解析出的角色（只取 selected 的） */
  importedCharacters?: ImportedCharacter[];
  /** 原作解析出的世界设定（只取 selected 的） */
  importedLore?: ImportedLore[];
  /** 大一统解析包：三卡 + 地图 + 时间线 + 故事线，一次带齐 */
  bundle?: ParsedBundle;
}

const ROLE_LABEL: Record<string, string> = {
  protagonist: "主角",
  antagonist: "反派",
  supporting: "配角",
  mentor: "师长",
  love_interest: "感情线",
  catalyst: "搅局者",
  comic_relief: "调剂",
  background: "背景",
};

/** 解析结果里的角色 → 同人卡片（人设卡，不写剧情） */
export function characterToAdopted(c: ImportedCharacter): AdoptedItem {
  const lines = [`名字：${c.name}。`];
  if (c.role) lines.push(`定位：${ROLE_LABEL[c.role] || c.role}。`);
  if (c.background) lines.push(`人设：${c.background}`);
  if (c.storyLine) lines.push(`原作位置：${c.storyLine}`);
  lines.push("（以上来自原作解析，仅作人设与位置参考；具体剧情不写入世界。）");
  const m = c.reveal;
  return {
    id: `imported-char-${c.name}`,
    step: "protagonist",
    title: c.name,
    content: m ? decorateContent(lines.join("\n"), m) : lines.join("\n"),
    timestamp: 1,
    kind: "character",
    keys: [
      c.name,
      ...(c.aliases ?? []),
      ...(m ? revealKeys(m) : []),
      ...(c.present && (!m || m.knownAtStart) ? [FANFIC_PRESENT_KEY] : []),
    ].slice(0, 12),
  };
}

/** 解析结果里的世界设定 → 同人卡片 */
export function loreToAdopted(l: ImportedLore): AdoptedItem {
  const m = l.reveal;
  return {
    id: `imported-lore-${l.title}`,
    step: "worldview",
    title: l.title,
    content: m ? decorateContent(l.content ?? "", m) : (l.content ?? ""),
    timestamp: 1,
    kind: "world",
    category: l.category || "custom",
    keys: [...(l.keys ?? []), ...(m ? revealKeys(m) : [])].slice(0, 12),
  };
}

/**
 * 开场在场闸门（纯函数，可单测）：
 * 只有打了「开场在场」标记、且时序判据允许的原作角色 + 玩家自创角色 + 玩家指定扮演的人进角色池；
 * 其余角色改挂 world/category=character 留世界书——人设有据可查，但开场不会一起冒出来。
 * 后期人物即使被误勾「开场在场」也不放行：开场就相遇会让渐进式剧情直接穿帮。
 */
export function gateOpeningCast(cards: AdoptedItem[], playAs?: string): AdoptedItem[] {
  return cards.map((c) => {
    if (c.kind !== "character") return c;
    const present = (c.keys ?? []).includes(FANFIC_PRESENT_KEY);
    const isCustom = c.id.includes(":custom-");
    const isPlayAs = Boolean(playAs?.trim()) && c.title.includes(playAs!.trim());
    const openingKnown = isOpeningKnown(c);
    if (openingKnown && (present || isCustom || isPlayAs)) return c;
    return { ...c, kind: "world" as const, category: c.category || "character" };
  });
}

/**
 * 装配：预设（可选）+ 原作解析（选中的）+ 自创角色 → 过开场闸门。
 * 顺序固定：预设在前（主角身份来自预设第一张），解析在后，自创垫底。
 */
export function assembleFanficCards(opts: AssembleFanficOptions = {}): AdoptedItem[] {
  const presetOn = opts.presetOn !== false;
  const base = presetOn
    ? withOpeningNode(opts.openingNode?.trim() || FANFIC_DEFAULT_OPENING)
    : [];

  // 没有预设时，也要让「开局节点」成为一条脉络锚点，否则游戏模式拿不到开场依据
  const openingAnchor: AdoptedItem[] =
    !presetOn && opts.openingNode?.trim()
      ? [
          {
            id: `${FANFIC_PRESET_ID}:thread-custom`,
            step: "plot_thread",
            title: "脉络锚点 · 自定义开局节点",
            content:
              `玩家指定的开局节点：${opts.openingNode.trim()}。` +
              `此处原本会发生的事只作脉络参照，玩家的选择可以提前、阻止或彻底改变它。`,
            timestamp: 1,
            kind: "world",
            category: "story",
            keys: ["开局"],
          },
        ]
      : [];

  const importedChars = (opts.importedCharacters ?? [])
    .filter((c) => c.selected !== false && c.name?.trim())
    .map(characterToAdopted);
  const importedLore = (opts.importedLore ?? [])
    .filter((l) => l.selected !== false && l.title?.trim())
    .map(loreToAdopted);

  const customs = (opts.customRoles ?? [])
    .filter((r) => r.name?.trim())
    .map((r) => customRoleCard(r.name.trim(), r.description?.trim() ?? ""));

  // 三卡走 chars/lore（保留逐条勾选），bundle 只补地图 / 时间线 / 故事线——
  // 否则同一张卡会被两套口径各写一次，游戏模式开场出现两个同名人物。
  const fromBundle = opts.bundle
    ? bundleToAdopted(opts.bundle, { characters: false, lore: false })
    : [];
  return gateOpeningCast(
    [...base, ...openingAnchor, ...fromBundle, ...importedChars, ...importedLore, ...customs],
    opts.playAs,
  );
}

/** 世界书分类白名单（ParsedLoreEntry 的联合类型，落库前必须收敛） */
const LORE_CATEGORIES = new Set([
  "geography", "faction", "magic_system", "technique", "history", "culture",
  "creature", "item", "law", "currency", "character_relationship",
  "fate_system", "physics", "public_system", "custom",
]);

const STEP_TO_CATEGORY: Record<AdoptedItem["step"], ParsedLoreEntry["category"]> = {
  opening: "culture",
  worldview: "culture",
  protagonist: "custom",
  golden_finger: "custom",
  core_conflict: "history",
  factions: "faction",
  power_system: "magic_system",
  currency: "currency",
  map: "geography",
  plot_thread: "history",
  free_talk: "custom",
};

function loreCategory(card: AdoptedItem): ParsedLoreEntry["category"] {
  if (card.category && LORE_CATEGORIES.has(card.category)) {
    return card.category as ParsedLoreEntry["category"];
  }
  return STEP_TO_CATEGORY[card.step] ?? "custom";
}

/**
 * 小说模式落库口径：角色进角色卡、其余进世界书。
 * 主角 = 玩家扮演的那个人（没有就取第一张角色卡）。
 */
export function splitCardsForNovel(
  cards: AdoptedItem[],
  playAs?: string,
): { characters: ParsedCharacter[]; loreEntries: ParsedLoreEntry[] } {
  const characters: ParsedCharacter[] = [];
  const loreEntries: ParsedLoreEntry[] = [];
  const seenNames = new Set<string>();
  const playAsName = playAs?.trim();

  // 主角先定人，再赋角色：先找「玩家扮演的那个人」，找不到才退回第一张角色卡。
  // 真机教训：逐张遍历时把「第一张」当兜底主角，指定扮演邓恩也会让克莱恩抢走主角身份。
  const characterCards = cards.filter((c) => c.kind === "character" && c.title.trim());
  const protagonistName =
    (playAsName && characterCards.find((c) => c.title.includes(playAsName))?.title.trim()) ||
    characterCards[0]?.title.trim() ||
    "";

  for (const card of cards) {
    if (card.kind === "character") {
      const name = card.title.trim();
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      const isProtagonist = name === protagonistName;
      characters.push({
        name,
        aliases: (card.keys ?? []).filter((k) => k !== FANFIC_PRESENT_KEY && k !== name).slice(0, 6),
        age: "未知",
        gender: "未知",
        role: isProtagonist ? "protagonist" : "supporting",
        appearance: { hair: "", eyes: "", height: "", build: "", features: "", attire: "" },
        personality: [],
        dialogueDescription: "",
        dialogueExamples: [],
        background: card.content,
        hiddenMotives: [],
        relations: [],
      });
      continue;
    }

    // 同一张设定卡可能同时被解析进多批（预设 + 原作），按标题去重
    const title = card.title.trim().slice(0, 60);
    if (!title || loreEntries.some((l) => l.title === title)) continue;
    loreEntries.push({
      title,
      category: loreCategory(card),
      keys: (card.keys ?? []).slice(0, 8),
      content: card.content.slice(0, 2500),
      insertionOrder: 50 + loreEntries.length,
    });
  }

  return { characters, loreEntries };
}

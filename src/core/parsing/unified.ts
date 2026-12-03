/**
 * 大一统解析门面（2026-12-03）——同人 / 导入 / 小说三入口共用的一套后端逻辑。
 *
 * 真机调查：全站有十条解析链路，写库已收敛到 upsertParsedSettingsToProject，
 * 但「解析出的中间数据」各写各的（三套 ParsedCharacter、六套 category 枚举、
 * 四处 JSON 解析、五处分块采样）。全删重写不现实，也没必要——本模块做**统一门面**：
 *
 *   ① 数据契约只有一个：ParsedBundle（角色 / 世界卡 / 地图 / 时间线 / 故事线）
 *   ② 判据只有一个来源：复用 extract-assets 的角色与设定判据、geo-chain 的地图内核、
 *      golden-flow 的幂等合并、stable-json 的校验判据——本文件不另造判据。
 *   ③ 三入口只认这套契约：toParsedSettings（小说落库）、toAdoptedCards（游戏建本）、
 *      ParsedBundle 直出（同人实时解析）。
 *
 * 实时解析走规则层（零 LLM、秒级）：同人页边打字边解析，几百万字也不会烧模型。
 * 深度精修仍由 /api/import/refine 的 LLM 管线负责，是显式动作，不随打字触发。
 */

import type { ParsedChapter } from "@/lib/import/types";
import type { ParsedCharacter, ParsedLoreEntry } from "@/core/settings/parser";
import type { AdoptedItem } from "@/core/explore/types";
import {
  extractAssets,
  isPlausibleName,
  type ExtractedAssets,
  type LoreCandidate,
} from "@/lib/import/extract-assets";
import { isNameAsSubject } from "@/lib/import/evidence";
import { chainFromLoreTitles, formatGeoChain, parseGeoChain } from "@/core/game/geo-chain";
import { FANFIC_PRESENT_KEY } from "@/core/game/fanfic-preset";

/* ────────────────────────── 统一数据契约 ────────────────────────── */

export interface ParsedTimelineItem {
  /** 一句事件名，可带章号 */
  title: string;
  /** 事件摘要（原文代表句） */
  summary: string;
  /** 来源章节（1 起） */
  chapter: number;
  kind: "chapter" | "beat" | "hook";
}

export interface ParsedStorylineDraft {
  title: string;
  description: string;
  type: "main" | "side" | "thread";
}

export interface ParsedBundle {
  characters: ParsedCharacter[];
  loreEntries: ParsedLoreEntry[];
  /** 世界地图：一行一条链，层级用 ›，多条用 ｜ */
  geoChain: string;
  timeline: ParsedTimelineItem[];
  storylines: ParsedStorylineDraft[];
  /** 未兑现的账（伏笔）——下一章要顺着写的东西 */
  hooks: string[];
  digest: { timeline: string; storyline: string };
  meta: { chapters: number; words: number; elapsedMs: number };
}

export function emptyBundle(): ParsedBundle {
  return {
    characters: [],
    loreEntries: [],
    geoChain: "",
    timeline: [],
    storylines: [],
    hooks: [],
    digest: { timeline: "", storyline: "" },
    meta: { chapters: 0, words: 0, elapsedMs: 0 },
  };
}

/* ────────────────────────── 文本 → 章节 ────────────────────────── */

const CHAPTER_HEAD = /^\s*(?:第[0-9一二三四五六七八九十百零〇两]+[章节回卷部篇][^\n]{0,40}|Chapter\s+\d+[^\n]{0,40}|[0-9]+[、.．][^\n]{0,30})\s*$/;

/** 网页/百科的导航词不是章节，也不该进时间线 */
const NOISE_SECTION = new Set([
  "百度首页", "百度百科", "播报", "编辑", "讨论", "收藏赞", "首页", "消息", "商城", "设置",
  "进入词条", "全站搜索", "国际版", "帮助", "登录", "注册", "订阅更新", "樊志勇0411",
  "进入词条全站搜索国际版帮助", "百度百科诡秘之主", "播报编辑讨论", "全站搜索国际版帮助",
]);

/** 按章标切；没有章标时按字数分块——实时解析对「只贴了一段设定」也要有结果 */
export function textToChapters(text: string, perChapter = 1800): ParsedChapter[] {
  const src = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!src) return [];
  const lines = src.split("\n");
  const heads: number[] = [];
  lines.forEach((l, i) => {
    if (CHAPTER_HEAD.test(l)) heads.push(i);
  });
  if (heads.length >= 2) {
    const out: ParsedChapter[] = [];
    for (let k = 0; k < heads.length; k += 1) {
      const start = heads[k]!;
      const end = k + 1 < heads.length ? heads[k + 1]! : lines.length;
      const title = lines[start]!.trim().slice(0, 40);
      const content = lines.slice(start + 1, end).join("\n").trim();
      if (!content) continue;
      out.push({ index: k + 1, title, content, wordCount: content.length });
    }
    return out.slice(0, 400);
  }
  // 无章标：百科/设定文本有「创作背景 / 角色介绍 / 黑夜教会 / 封印物」这类节标题，
  // 拿它当章名；真机旧实现一律叫「片段 N」，时间线里全是「片段 1/2/3」，等于没解析。
  const out: ParsedChapter[] = [];
  let buf = "";
  let title = "";
  const flush = () => {
    if (!buf.trim()) return;
    out.push({
      index: out.length + 1,
      title: title || `片段 ${out.length + 1}`,
      content: buf.trim(),
      wordCount: buf.trim().length,
    });
    buf = "";
    title = "";
  };
  for (const para of lines) {
    const t = para.trim();
    if (/^[一-龥·]{2,14}$/.test(t) && !NOISE_SECTION.has(t)) {
      flush();
      title = t;
      continue;
    }
    if (buf.length + para.length > perChapter && buf.trim()) flush();
    buf += `${para}\n`;
  }
  flush();
  return out.slice(0, 400);
}

/* ────────────────────────── 候选 → 统一契约 ────────────────────────── */

const LORE_CATEGORY: Record<string, ParsedLoreEntry["category"]> = {
  location: "geography",
  faction: "faction",
  artifact: "item",
  pill: "item",
  material: "custom",
  technique: "technique",
};

/** 候选类别先过白名单——category 入库是白名单字段，写错等于静默丢失 */
function toLoreCategory(t: string): ParsedLoreEntry["category"] {
  return LORE_CATEGORY[t] ?? "custom";
}

const NEGATIVE_CONTEXT = /反派|敌人|敌方|凶手|宿敌|对手|追杀|通缉|恶徒|魔头/;

/** 职称/泛称不是人名：真机里「镇水司」被切成「水司」，「司吏」也混进角色卡 */
const NOT_A_PERSON = /司$|吏$|官$|卒$|兵$|者$|徒$|夫$|人$|们$|处$|部$|局$|会$|院$|队$|族$|没$|把$|从$|被$|说$|的$|又$|也$|就$|都$|还$|在$|有$|是$|不$|了$|着$|过$|网页|贴吧|知道|新闻|网盘|图片|视频|地图|文库|资讯|采购|百科/;

function toCharacters(assets: ExtractedAssets, chapters: ParsedChapter[]): ParsedCharacter[] {
  const allText = chapters.map((c) => c.content).join("\n");
  let ranked = [...assets.characters].sort((a, b) => b.confidence - a.confidence || b.mentions - a.mentions);
  // 短名是长名的切片（「水司」⊂「镇水司」）→ 留长的那个
  ranked = ranked.filter((c) => !NOT_A_PERSON.test(c.name));
  ranked = ranked.filter((c) => !ranked.some((o) => o.name !== c.name && o.name.includes(c.name) && o.mentions >= c.mentions * 0.5));
  return ranked.slice(0, 30).map((c, i) => {
    const nearby = allText.slice(Math.max(0, allText.indexOf(c.name) - 60), allText.indexOf(c.name) + 120);
    const role: ParsedCharacter["role"] =
      i === 0 ? "protagonist" : NEGATIVE_CONTEXT.test(nearby) ? "antagonist" : "supporting";
    // 规则层只写「原文坐实」的片段，不编性格——性格是 /api/import/refine 的显式深精修
    const firstChapter = chapters.find((ch) => ch.content.includes(c.name));
    const around = firstChapter?.content.split(/(?<=[。！？])/).find((s) => s.includes(c.name)) ?? "";
    return {
      name: c.name,
      aliases: [],
      age: "未知",
      gender: "未知",
      role,
      appearance: { hair: "", eyes: "", height: "", build: "", features: "", attire: "" },
      personality: [],
      dialogueDescription: "",
      dialogueExamples: [],
      background: around.trim().slice(0, 300),
      hiddenMotives: [],
      relations: [],
    };
  });
}

/**
 * 规则层兜底：实体词典漏掉的市井/古装专名（镇水司、灰江、铁砧巷、监造司）。
 * 真机：extractLore 在这类文本上返回 0，而 LLM 精修一跑就能出 8 条——
 * 实时解析不能等 LLM，所以这里按「机构/地名后缀 + 出现 ≥2 次」补候选。
 * 只补空白：词典已经有结果时根本不调用。
 */
const LORE_NAME_RE = /(?<![一-龥])([\u4e00-\u9fa5]{2,5}(?:司|局|院|会|帮|派|教|阁|盟|城|巷|江|河|湖|渡口|码头|王国|帝国|教会|小队|钱庄))/g;
const BAD_LORE_HEAD = new Set(["这", "那", "他", "她", "我", "你", "其", "某", "有", "在", "从", "把", "被"]);

function fallbackLore(text: string): LoreCandidate[] {
  const counts = new Map<string, number>();
  for (const m of String(text).matchAll(LORE_NAME_RE)) {
    const name = m[1]!;
    if (BAD_LORE_HEAD.has(name[0]!)) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([name, mentions]) => ({
      name,
      type: /(?:司|局|院|会|帮|派|教|阁|盟|教会|小队)$/.test(name) ? "faction" : "location",
      content: `导入原文自动识别：该名称在采样文本中出现约 ${mentions} 次，设定详情待补。`,
      mentions,
      confidence: Math.min(0.9, 0.4 + mentions / 100),
    }));
}

/** 百科里的字段名与句子切片不是世界卡：真机混进「负面效果 / 第一部结局 / 神教会」 */
const BAD_LORE_TITLE = /(?:效果|结局|简介|称号|尊名|身份|职位|外貌|外形|来历|次数|描述|特性|能力|势力|人物|作品|作者|目录)$|^神教会$|^封印$|^古斯塔$/;

function toLoreEntries(assets: ExtractedAssets): ParsedLoreEntry[] {
  const seen = new Set<string>();
  const list: ParsedLoreEntry[] = [];
  for (const c of assets.lore as LoreCandidate[]) {
    const title = c.name.trim().slice(0, 60);
    if (!title || seen.has(title) || BAD_LORE_TITLE.test(title)) continue;
    seen.add(title);
    list.push({
      title,
      category: toLoreCategory(c.type),
      keys: [title],
      content: String(c.content ?? "").slice(0, 1200),
      insertionOrder: 50 + list.length,
    });
  }
  return list.slice(0, 60);
}

/* ────────────────────────── 地图 / 时间线 / 故事线 ────────────────────────── */

/** 世界卡里的地理条目 → 层级链；原文里显式写的「A › B」也认 */
function toGeoChain(text: string, lore: ParsedLoreEntry[]): string {
  const titles = lore.filter((l) => l.category === "geography").map((l) => l.title);
  const fromCards = chainFromLoreTitles(titles).map((c) => formatGeoChain(c));
  // 层级链要求每层唯一，短篇里「灰江/铁砧巷」同层 → 一条都组不出来。
  // 没有层级关系时不编父子，改成一条地名一行——地图卡照样能建，关系不乱写。
  if (fromCards.length === 0 && titles.length) {
    fromCards.push(...titles.slice(0, 6).map((t) => formatGeoChain([t])));
  }
  const lines = String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    // 百科里的视频标题、日期区间、章节区间也会带箭头/短横，别当地图。
    // 地名必须汉字起头，且整行没有数字、冒号、感叹号这类标题/时间标记。
    .filter((l) => /[›»>→》]/.test(l) && l.length <= 120 && /^[一-龥]/.test(l) && !/[\d:：!！?？]/.test(l));
  const fromText = parseGeoChain(lines).chains.map((c) => formatGeoChain(c));
  return [...new Set([...fromText, ...fromCards])].slice(0, 8).join("｜");
}

function toTimeline(assets: ExtractedAssets, chapters: ParsedChapter[], text: string): ParsedTimelineItem[] {
  const out: ParsedTimelineItem[] = [];
  const digestLines = assets.timelineDigest.split("\n").filter(Boolean);
  for (const line of digestLines.slice(0, 40)) {
    if (NOISE_SECTION.has(line.trim())) continue;
    const m = line.match(/^第(\d+)章《([^》]*)》[:：]\s*(.*)$/);
    const rawTitle = (m?.[2] ?? line).trim();
    // 目录项（2内容情节）/ 项目符号行（▪塔罗会）是原书的排版，不是故事事件
    if (NOISE_SECTION.has(rawTitle) || /^\d+[\u4e00-\u9fa5]/.test(rawTitle) || /^[▪·•\-]/.test(rawTitle)) continue;
    out.push({
      title: m ? `${m[1]}. ${m[2]}` : line.slice(0, 40),
      summary: (m?.[3] ?? line).slice(0, 120),
      chapter: m ? Number(m[1]) : 0,
      kind: "chapter",
    });
  }
  // BEAT| 是游戏模式每轮落时间轴的那一行；同人导入时同样收进来
  text.split("\n").forEach((line) => {
    const i = line.indexOf("BEAT|");
    if (i < 0) return;
    out.push({ title: line.slice(i + 5).trim().slice(0, 40), summary: line.slice(0, i).trim().slice(0, 120), chapter: 0, kind: "beat" });
  });
  for (const c of assets.commitments.slice(0, 20)) {
    out.push({ title: c.description.slice(0, 40), summary: c.description.slice(0, 120), chapter: c.chapter, kind: "hook" });
  }
  return out.slice(0, 60);
}

function toStorylines(assets: ExtractedAssets, chapters: ParsedChapter[], timeline: ParsedTimelineItem[]): ParsedStorylineDraft[] {
  let lines = assets.storylineDigest.split("\n").filter(Boolean);
  // buildStorylineDigest 的事件词典偏仙侠，市井文本常常一行都不命中。
  // 有章节就有事件：拿时间线的代表句顶上，故事线不该只有一条光秃秃的主线。
  if (lines.length < 2) {
    lines = timeline
      .filter((t) => t.kind === "chapter" && t.summary)
      .slice(0, 12)
      .map((t) => `${t.chapter}：${t.summary}`);
  }
  const main = chapters[0]?.title?.trim() || lines[0]?.split("：")[1]?.trim() || "主线";
  const out: ParsedStorylineDraft[] = [
    { title: main.slice(0, 40), description: `全书主线：${(lines[0] ?? "").split("：").slice(1).join("：") || main}`.slice(0, 200), type: "main" },
  ];
  for (const line of lines.slice(1, 13)) {
    const m = line.match(/^第(\d+)章[:：]\s*(.*)$/);
    const desc = m?.[2] ?? line;
    out.push({ title: desc.slice(0, 24), description: desc.slice(0, 200), type: "side" });
  }
  // 未兑现的账本身就是一条待展开的线（同人最爱接这类）
  for (const c of assets.commitments.filter((x) => x.priority === "high").slice(0, 5)) {
    out.push({ title: c.description.slice(0, 24), description: c.description.slice(0, 200), type: "thread" });
  }
  return out.slice(0, 20);
}

/* ────────────────────────── 对外唯一入口 ────────────────────────── */

export function buildParsedBundle(text: string): ParsedBundle {
  const t0 = Date.now();
  const chapters = textToChapters(text);
  if (!chapters.length) return emptyBundle();
  const assets = extractAssets(chapters, {
    maxCharacters: 30,
    maxLore: 60,
    maxCommitments: 30,
    // 短篇同人设定常常一个配角只提一次；说话/主语判据已经挡碎片，
    // 再用 minMentions=2 只会把阿箬这类人直接抹掉（真机：短文本角色 0 条）。
    minCharacterMentions: 1,
  });
  // 词典结果不足时补空白：镇水司/灰江这类市井专名词典不认，但不能因此整块丢掉
  const extra = fallbackLore(text);
  const known = new Set(assets.lore.map((x) => x.name));
  for (const e of extra) {
    if (known.has(e.name) || assets.lore.some((x) => x.name.includes(e.name) || e.name.includes(x.name))) continue;
    assets.lore.push(e);
    known.add(e.name);
  }
  const loreEntries = toLoreEntries(assets);
  const timeline = toTimeline(assets, chapters, text);
  // 两条路都要跑：规则提取器在百科文本里会给出「闻贴吧知/家族」这种导航碎片，
  // 若只看「有没有结果」就会误以为已经识别完，真名一个都进不来（真机打回）。
  // 百科格式认出的真名优先，碎片经 NOT_A_PERSON 过滤后按名去重。
  const fromRules = toCharacters(assets, chapters);
  const fromWiki = fallbackCharacters(text);
  const byName = new Map<string, ParsedCharacter>();
  for (const c of [...fromRules, ...fromWiki]) {
    const prev = byName.get(c.name);
    if (!prev || c.background.length > prev.background.length) byName.set(c.name, c);
  }
  let characters = [...byName.values()];
  return {
    characters,
    loreEntries,
    geoChain: toGeoChain(text, loreEntries),
    timeline,
    storylines: toStorylines(assets, chapters, timeline),
    hooks: assets.commitments.map((c) => c.description).slice(0, 20),
    digest: { timeline: assets.timelineDigest, storyline: assets.storylineDigest },
    meta: {
      chapters: chapters.length,
      words: chapters.reduce((n, c) => n + c.wordCount, 0),
      elapsedMs: Date.now() - t0,
    },
  };
}

/** 小说模式落库口径：只认 ParsedBundle，不另做一次解析 */
export function bundleToParsedSettings(bundle: ParsedBundle) {
  return {
    characters: bundle.characters,
    loreEntries: bundle.loreEntries,
    synopsis: bundle.storylines.map((s) => `${s.title}：${s.description}`).join("\n"),
    toneKeywords: [] as string[],
    styleProfile: null,
  };
}

/** 游戏模式建本口径：三卡 + 地图 + 时间线 + 故事线都变成可勾选的卡 */
export function bundleToAdopted(
  bundle: ParsedBundle,
  parts: { characters?: boolean; lore?: boolean; map?: boolean; timeline?: boolean; storylines?: boolean } = {},
): AdoptedItem[] {
  const want = (k: keyof typeof parts): boolean => parts[k] !== false;
  const cards: AdoptedItem[] = [];
  if (want("characters")) bundle.characters.forEach((c, i) => {
    cards.push({
      id: `bundle-char-${c.name}`,
      step: i === 0 ? "protagonist" : "worldview",
      title: c.name,
      content: `名字：${c.name}。${c.background || "（原作未提供更多描述）"}\n定位：${c.role}。`,
      timestamp: 1,
      kind: "character",
      category: c.role === "antagonist" ? "character" : undefined,
      keys: [c.name, ...c.aliases, ...(i === 0 ? [FANFIC_PRESENT_KEY] : [])],
    });
  });
  if (want("lore")) for (const l of bundle.loreEntries) {
    cards.push({
      id: `bundle-lore-${l.title}`,
      step: l.category === "geography" ? "map" : "worldview",
      title: l.title,
      content: l.content,
      timestamp: 1,
      kind: "world",
      category: l.category,
      keys: l.keys,
    });
  }
  if (want("map") && bundle.geoChain) {
    cards.push({
      id: "bundle-geo-chain",
      step: "map",
      title: "地理据点 · 解析所得地图",
      content: `原作地理层级：${bundle.geoChain}`,
      timestamp: 1,
      kind: "world",
      category: "geography",
      keys: bundle.geoChain.split(/[｜›]/).map((x) => x.trim()).filter(Boolean).slice(0, 8),
    });
  }
  if (want("timeline")) for (const t of bundle.timeline.slice(0, 12)) {
    cards.push({
      id: `bundle-timeline-${t.chapter}-${t.title}`,
      step: "plot_thread",
      title: `时间线 · ${t.title}`,
      content: `${t.summary}\n（原作脉络锚点，可被蝴蝶效应改写）`,
      timestamp: 1,
      kind: "world",
      category: "story",
      keys: [t.title.slice(0, 12), "时间线"],
    });
  }
  if (want("storylines")) for (const s of bundle.storylines.slice(0, 10)) {
    cards.push({
      id: `bundle-story-${s.title}`,
      step: "plot_thread",
      title: `${s.type === "main" ? "主线" : s.type === "thread" ? "未了之线" : "分线"} · ${s.title}`,
      content: `${s.description}\n（脉络不是剧本，玩家改变成因即按蝴蝶效应演化）`,
      timestamp: 1,
      kind: "world",
      category: "story",
      keys: [s.title.slice(0, 12), "剧情走向"],
    });
  }
  return cards;
}

/**
 * 角色兜底：短篇同人里说话标签往往不在名字后（「阿箬从巷口跑进来，说…」），
 * extractCharacters 的右锚点一个都抓不到。这里用现成的主语判据反过来认人：
 * 名字 + 状语 + 动词，且名字本身过人名判据。宁可少收，不收职称碎片。
 */
const PERSON_ANCHOR = /(?<![一-龥])([\u4e00-\u9fa5]{2,6})(?=(?:从|把|将|蹲|站|走|看|劝|拆|说|问|道|抬|转|拿|点|摇|皱|接|告诉|提醒|警告|在|对|跟|和|坐|靠|指|催|拦))/g;

/**
 * 百科词条里的角色写法不是小说对话，而是「名字：称号：简介：」或
 * 「名字，主角，由…」。真机：整篇百科只有导航碎片「闻贴吧知」被认成人，
 * 克莱恩/奥黛丽一个没中——必须按百科格式另开一条路。
 */
const WIKI_PERSON_LINE = /^([\u4e00-\u9fa5]{2,4}(?:·[\u4e00-\u9fa5]{2,4})?)[：:]/;
const WIKI_PROTAG_LINE = /^([\u4e00-\u9fa5]{2,4}(?:·[\u4e00-\u9fa5]{2,4})?)[，,](?:主角|主人公|主要角色)/;
const WIKI_FIELD = /^(?:简介|称号|尊名|身份|职位|外貌|能力|外形|来历|持有者|对应特性|负面效果|非凡能力|作品|作者|目录|简介|持有势力|组织|架构|总部|阵营|简介)[：:]/;
const NOT_A_NAME = /网页|新闻|贴吧|知道|网盘|图片|视频|地图|文库|资讯|采购|百科|首页|播报|编辑|收藏|家族|教会|学派|途径|序列|效果|结局|称号|尊名|身份|职位|外貌|能力|外形|来历|封印|物品|组织|势力|体系|简介|人物|角色|作品|作者|目录|魔药|扮演法|唯一性|非凡特性|源质|锚|仪式|神话生物|神奇物品|大陆|海域|群岛|五海|之地|王国|帝国|城市|地区|经济|状况|问题|社会|人文|风俗|物价$/;

/** 百科名字允许中点（克莱恩·莫雷蒂），但每一段都得是 2-4 字真名 */
function isWikiPersonName(name: string): boolean {
  const n = name.trim();
  if (n.length < 2 || n.length > 12 || NOT_A_NAME.test(n)) return false;
  return n.split("·").every((part) => part.length >= 2 && part.length <= 4 && /^[一-龥]+$/.test(part));
}

function fallbackCharacters(text: string): ParsedCharacter[] {
  const found = new Map<string, number>();
  const add = (name: string) => {
    if (!isWikiPersonName(name) || NOT_A_PERSON.test(name)) return;
    found.set(name, (found.get(name) ?? 0) + 1);
  };
  // 百科格式：名字：称号：… / 名字，主角，…
  for (const line of String(text).split("\n")) {
    const l = line.trim();
    if (!l || WIKI_FIELD.test(l)) continue;
    const m = l.match(WIKI_PERSON_LINE) ?? l.match(WIKI_PROTAG_LINE);
    if (m?.[1]) add(m[1]);
  }
  // 小说格式：名字 + 状语 + 动词（真机短篇全靠这条）
  for (const m of String(text).matchAll(PERSON_ANCHOR)) {
    const raw = m[1]!;
    for (const name of [raw.slice(0, 2), raw.slice(0, 3), raw.slice(0, 4)]) {
      if (NOT_A_PERSON.test(name) || !isPlausibleName(name)) continue;
      if (!isNameAsSubject(text, name)) continue;
      add(name);
    }
  }
  return [...found.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, n], i) => ({
      name,
      aliases: [],
      age: "未知",
      gender: "未知",
      role: i === 0 ? "protagonist" as const : "supporting" as const,
      appearance: { hair: "", eyes: "", height: "", build: "", features: "", attire: "" },
      personality: [],
      dialogueDescription: "",
      dialogueExamples: [],
      background: `原文中出现 ${n} 次，以本人作主语出现。`,
      hiddenMotives: [],
      relations: [],
    }));
}

/**
 * 增量合并：同人页「解析新加入设定」用——新加的一段只追加没见过的东西，
 * 同名条目保留先来的（先来的通常是主体设定），不覆盖作者已勾的内容。
 */
export function mergeBundles(base: ParsedBundle, extra: ParsedBundle): ParsedBundle {
  const uniq = <T>(a: T[], b: T[], key: (x: T) => string): T[] => {
    const seen = new Set(a.map(key));
    return [...a, ...b.filter((x) => {
      const k = key(x);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })];
  };
  return {
    characters: uniq(base.characters, extra.characters, (c) => c.name),
    loreEntries: uniq(base.loreEntries, extra.loreEntries, (l) => l.title),
    timeline: uniq(base.timeline, extra.timeline, (t) => `${t.chapter}-${t.title}`),
    storylines: uniq(base.storylines, extra.storylines, (s) => s.title),
    hooks: uniq(base.hooks, extra.hooks, (h) => h),
    geoChain: [...new Set([base.geoChain, extra.geoChain].filter(Boolean).flatMap((s) => s.split("｜")))].join("｜"),
    digest: {
      timeline: [base.digest.timeline, extra.digest.timeline].filter(Boolean).join("\n"),
      storyline: [base.digest.storyline, extra.digest.storyline].filter(Boolean).join("\n"),
    },
    meta: {
      chapters: base.meta.chapters + extra.meta.chapters,
      words: base.meta.words + extra.meta.words,
      elapsedMs: base.meta.elapsedMs + extra.meta.elapsedMs,
    },
  };
}

/** 校验：统一模块产出的名字都得过同一套人名判据，挡住「终前」这类碎片 */
export function bundleIsSane(bundle: ParsedBundle): boolean {
  return bundle.characters.every((c) => isPlausibleName(c.name) && isNameAsSubject(c.background || c.name, c.name));
}

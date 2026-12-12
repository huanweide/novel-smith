/**
 * 导入精修的稳定 JSON 调用 —— 把章纲重写那套经验移植过来（2026-11-30 → 2026-12-02）。
 *
 * 真机症状：同一个接口，一本 40 章的书角色精修 3/3 全中，另一本 0/3；世界卡也是
 * 时有时无。原因是「一次调用定生死」——模型偶尔吐 markdown 包裹、偶尔用
 * name/description 代替 title/content、偶尔把长文本里的换行原样写进字符串，
 * parseAIJson 兜不住就整条丢，玩家看到的是「角色 0/N」，还以为是识别没做。
 *
 * 四条经验：
 * ① **判据化**：不接受「看起来像 JSON」，要能说出哪里不合格（具名 why）。
 * ② **温度递增**：0.2 → +0.13/次。同一段证据 0.2 时它认定「没东西可写」，
 *    0.5 时常就写出来了——不是它不会，是采样太保守。
 * ③ **问题回灌**：只说「再试一次」没用，要把上一版的具体毛病告诉它，
 *    它才有个具体的东西要改。
 * ④ **不合格保留原版**：宁缺勿编。全试完还不合格就返回 ok:false，
 *    上层保留规则草稿并报出真实原因，绝不降级成编造内容。
 *
 * 成本：只有「解析失败 / 结构不成立」才重试，网络错误直接放弃（重试也没用）。
 * 次数上限 3 次，与书的大小无关。
 */

import { parseAIJson } from "@/lib/json-parser";

/** 判据结论：合格给值，不合格给出给人看的原因 + 给模型看的具体毛病 */
export type Verdict<T> = { ok: true; value: T } | { ok: false; why: string; reason: string };

export type StableResult<T> =
  | { ok: true; value: T; tries: number }
  | { ok: false; tries: number; reasons: string[]; lastSample?: string };

export type StableOptions<T> = {
  /** 总尝试次数，默认 3（1 次正常 + 2 次重试） */
  attempts?: number;
  /** 真正发请求，reject 是要回灌给模型的上一版毛病 */
  call: (ctx: { temperature: number; reject?: string }) => Promise<unknown>;
  /** 业务判据 */
  validate: (raw: unknown) => Verdict<T>;
};

/** 温度阶梯：第一次保守，后面逐步放开采样 */
export function temperatureAt(i: number): number {
  return Math.round((0.2 + i * 0.13) * 100) / 100;
}

/** 把上一版毛病写成一句能插进提示词的追加要求 */
export function buildRejectHint(reason: string, sample?: string): string {
  const head = `上一轮输出不合格（${reason}）。这次务必修正：只输出一个 JSON 对象，不要解释、不要 markdown 代码块、字符串里不要写真实换行。`;
  return sample ? `${head}\n你上一轮的开头是：${sample}` : head;
}

/** 取输出片段给人看/给模型看，压成一行 */
export function sampleOf(raw: unknown, max = 160): string {
  const text =
    typeof raw === "string"
      ? raw
      : (() => {
          try {
            return JSON.stringify(raw);
          } catch {
            return String(raw);
          }
        })();
  const oneline = text.replace(/\s+/g, " ").trim();
  return oneline.length <= max ? oneline : `${oneline.slice(0, max)}…`;
}

/**
 * 走「判据 + 重试 + 回灌」。call 抛错也计入一次尝试——抛错多半是 parseAIJson 挂了，
 * 正是最该重试的那类。
 */
export async function callStableJson<T>(opts: StableOptions<T>): Promise<StableResult<T>> {
  const max = Math.max(1, opts.attempts ?? 3);
  const reasons: string[] = [];
  let reject: string | undefined;
  let lastSample: string | undefined;

  for (let i = 0; i < max; i += 1) {
    const temperature = temperatureAt(i);
    let raw: unknown;
    try {
      raw = await opts.call({ temperature, reject });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      reasons.push(`请求失败：${why}`);
      reject = buildRejectHint(`上一次请求失败（${why}）`);
      continue;
    }
    lastSample = sampleOf(raw);
    const v = opts.validate(raw);
    if (v.ok) return { ok: true, value: v.value, tries: i + 1 };
    // 记人话不记 code：这条要一路报到界面（「角色 0/N」后面那句为什么）
    reasons.push(v.reason);
    reject = buildRejectHint(v.reason, lastSample);
  }

  return { ok: false, tries: max, reasons, lastSample };
}

/* ────────────────────────── 业务判据 ────────────────────────── */

const ROLE_ENUM = [
  "protagonist",
  "antagonist",
  "supporting",
  "mentor",
  "love_interest",
  "catalyst",
  "comic_relief",
  "background",
] as const;

export type CharacterDossier = {
  role: string;
  background: string;
  storyLine: string;
  personality: { dominant: string; drive: string; contradiction: string };
  dialogueStyle: { description: string; examples: string[] };
  relationships: { name: string; relation: string; note: string }[];
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function pick(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = str(obj[k]);
    if (v) return v;
  }
  return "";
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * 角色档案判据：至少要有「一句身世 / 一句弧线 / 一条性格依据」之一。
 * 三者全空＝模型没读懂或没写，重试比落库空壳有用。
 */
export function checkCharacterDossier(raw: unknown): Verdict<CharacterDossier> {
  if (!isRecord(raw)) return { ok: false, why: "empty", reason: "没输出 JSON 对象" };

  // 字段归一：真机见过 personality 写成 personalityTags、背景写成 profile/bio
  const personalityRaw = isRecord(raw.personality) ? raw.personality : isRecord(raw.personalityTags) ? raw.personalityTags : {};
  const dialogueRaw = isRecord(raw.dialogueStyle) ? raw.dialogueStyle : isRecord(raw.speech) ? raw.speech : {};

  const dossier: CharacterDossier = {
    role: ROLE_ENUM.includes(str(raw.role) as (typeof ROLE_ENUM)[number]) ? str(raw.role) : "supporting",
    background: pick(raw, "background", "profile", "bio", "origin"),
    storyLine: pick(raw, "storyLine", "storyline", "arc"),
    personality: {
      dominant: pick(personalityRaw, "dominant", "main", "core"),
      drive: pick(personalityRaw, "drive", "want", "motive"),
      contradiction: pick(personalityRaw, "contradiction", "conflict", "flaw"),
    },
    dialogueStyle: {
      description: pick(dialogueRaw, "description", "style", "note"),
      examples: Array.isArray(dialogueRaw.examples) ? dialogueRaw.examples.map(str).filter(Boolean).slice(0, 3) : [],
    },
    relationships: (Array.isArray(raw.relationships) ? raw.relationships : [])
      .filter(isRecord)
      .map((x) => ({ name: pick(x, "name", "target", "who"), relation: pick(x, "relation", "rel"), note: pick(x, "note", "detail") }))
      .filter((x) => x.name && x.relation)
      .slice(0, 6),
  };

  const gotPersonality = Boolean(dossier.personality.dominant || dossier.personality.drive);
  const solid = [dossier.background.length >= 20, dossier.storyLine.length >= 15, gotPersonality].filter(Boolean).length;
  if (solid === 0) {
    return {
      ok: false,
      why: "no_content",
      reason: "background / storyLine / personality 三项都空或过短，等于没写档案",
    };
  }
  return { ok: true, value: dossier };
}

import { normalizeReveal, type RevealInfo } from "@/core/parsing/reveal";

export type WorldEntry = {
  title: string;
  category: string;
  keys: string[];
  content: string;
  /** 时序判据：后期形态不进开局正文 */
  reveal: RevealInfo;
};

const WORLD_CATEGORIES = ["geography", "faction", "power", "organization", "culture", "item"] as const;

/**
 * 世界卡判据：entries 里至少一条 title + 内容 ≥20 字。
 * 字段归一：真机模型爱用 name/description——不猜用途，按同义归一再判，
 * 归一不了的才判不合格（旧实现在这里直接把整块跳过）。
 */
export function checkWorldEntries(raw: unknown): Verdict<WorldEntry[]> {
  const box = Array.isArray(raw) ? { entries: raw } : isRecord(raw) ? raw : {};
  const rawList = Array.isArray(box.entries) ? box.entries : Array.isArray(box.items) ? box.items : Array.isArray(box.worldCards) ? box.worldCards : null;
  // 「这本没有明确设定」是提示词允许的合法答案——给的是空数组就收下，
  // 不能当成结构不成立去重试，否则没设定的书白烧三次。
  if (rawList && rawList.length === 0) return { ok: true, value: [] };
  const list = rawList ?? [];
  const entries: WorldEntry[] = [];
  for (const it of list) {
    if (!isRecord(it)) continue;
    const title = pick(it, "title", "name", "setting", "term");
    const content = pick(it, "content", "description", "detail", "text");
    if (!title || content.length < 20) continue;
    const cat = str(it.category);
    entries.push({
      title,
      category: WORLD_CATEGORIES.includes(cat as (typeof WORLD_CATEGORIES)[number]) ? cat : "culture",
      keys: Array.isArray(it.keys) ? it.keys.map(str).filter(Boolean).slice(0, 4) : [title],
      content,
      // 模型给的时序字段只当判定，规则层再用终局词复核一遍——
      // 「克莱恩开局就序列0」这种错标必须在这里挡住，不能靠界面遮。
      reveal: normalizeReveal(it, { text: `${title}。${content}` }),
    });
  }
  if (entries.length === 0) {
    return { ok: false, why: "no_entries", reason: "entries 里没有一条同时具备 name/title 与 20 字以上 content" };
  }
  return { ok: true, value: entries.slice(0, 8) };
}

export type PlotDossier = {
  mainline: string;
  volumes: { title: string; summary: string }[];
  hooks: string[];
  protagonist: string;
};/** 剧情判据：主线一句话或至少一卷分卷，二者有一个就算成 */
export function checkPlot(raw: unknown): Verdict<PlotDossier> {
  if (!isRecord(raw)) return { ok: false, why: "empty", reason: "没输出 JSON 对象" };
  const plot: PlotDossier = {
    mainline: pick(raw, "mainline", "main", "oneLine", "summary"),
    volumes: (Array.isArray(raw.volumes) ? raw.volumes : [])
      .filter(isRecord)
      .map((v) => ({ title: pick(v, "title", "name"), summary: pick(v, "summary", "description", "content") }))
      .filter((v) => v.title && v.summary)
      .slice(0, 4),
    hooks: (Array.isArray(raw.hooks) ? raw.hooks : []).map(str).filter(Boolean).slice(0, 3),
    protagonist: pick(raw, "protagonist", "lead", "hero"),
  };
  if (!plot.mainline && plot.volumes.length === 0) {
    return { ok: false, why: "no_plot", reason: "mainline 与 volumes 都空，等于没提炼出主线" };
  }
  return { ok: true, value: plot };
}

/* ───────────────────── 角色补漏的判据 ───────────────────── */

export type CharacterGlean = {
  relationships: { name: string; relation: string; note: string }[];
  examples: string[];
};

/**
 * 角色补漏的判据：**只要是个 JSON 对象就算合格**。
 *
 * 与前面几个判据相反，这里刻意不设「至少要有 X 条」的门槛——
 * 补漏补不到是常态（这个人的关系首轮已经写全了），空数组是合法答案。
 * 设门槛会逼模型为了过关硬编一段没发生过的互动，比补不到更糟。
 * 所以这里只做字段归一，不做质量判定。
 */
export function checkCharacterGlean(raw: unknown): Verdict<CharacterGlean> {
  if (!isRecord(raw)) return { ok: false, why: "empty", reason: "没输出 JSON 对象" };
  const relBox = Array.isArray(raw.relationships) ? raw.relationships : [];
  const exampleBox = Array.isArray(raw.examples)
    ? raw.examples
    : isRecord(raw.dialogueStyle) && Array.isArray(raw.dialogueStyle.examples)
      ? raw.dialogueStyle.examples
      : [];
  return {
    ok: true,
    value: {
      relationships: relBox
        .filter(isRecord)
        .map((x) => ({ name: pick(x, "name", "target", "who"), relation: pick(x, "relation", "rel"), note: pick(x, "note", "detail") }))
        .filter((x) => x.name)
        .slice(0, 6),
      examples: exampleBox.map(str).filter(Boolean).slice(0, 3),
    },
  };
}

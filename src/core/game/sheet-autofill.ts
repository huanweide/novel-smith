/**
 * 角色卡自动构筑（2026-11-27 用户定）
 *
 * 用户原话：
 *   「大概的东西应该角色卡有，比如 LLM 自己做出现正文一个新角色（普通 NPC 没必要），
 *     其大致角色卡、亲密关系、势力、背景都是有的，可以认为是公开信息 + 背景信息等。
 *     新的角色 LLM 会自己构筑角色卡就挺全的，不需要专门来这里填充角色卡。」
 *
 * 所以分两件事：
 *   ① **建卡时就把大概的样子长出来**（引擎在正文出现新人时调，一次调用补一批人）；
 *   ② 玩家自己新建的卡，可以给一段提示词，让 LLM 按他的话写设定。
 *
 * 三条硬约束（每一条都是真机上踩过的）：
 *   · **只补空白**：玩家写过的字段一个字都不动；
 *   · **不许抄上下文原句**：背景要写成"他的来历"，不是把正文剪一段进来；
 *   · **不许硬编**：没有家族就写 close/other，别为了凑字段捏一个爹。
 */

import type { GameItem } from "./types";

/** 一给人看的字段顺序（面板按这个排） */
export const AUTOFILL_FIELD_ORDER = [
  "role", "title", "age", "faction", "realm", "appearance", "personality", "background",
] as const;

export interface SheetLike {
  name: string;
  role?: string;
  title?: string;
  age?: string;
  faction?: string;
  realm?: string;
  appearance?: string;
  personality?: string;
  background?: string;
  abilities?: string[];
  /** 兵刃 / 法宝（2026-12-05）：战斗模块直接调用 */
  weapons?: string[];
  /** 招式 / 功法（2026-12-05）：战斗时按这些出招 */
  moves?: string[];
  relations?: Array<{ name: string; relation: string; level?: number; kind?: "kin" | "close" | "other" }>;
  notes?: string;
  [k: string]: unknown;
}

function isEmpty(v: unknown): boolean {
  if (Array.isArray(v)) return v.length === 0;
  return !String(v ?? "").trim();
}

/** 这张卡上哪些字段还空着（照抄一遍会漏掉新加的两栏，所以只认这里） */
export function emptyFields(sheet: SheetLike): string[] {
  const out: string[] = [];
  for (const k of AUTOFILL_FIELD_ORDER) {
    if (isEmpty((sheet as any)[k])) out.push(k);
  }
  // 背景太短也算空（一句话不算"来历"）
  if (!out.includes("background") && String(sheet.background || "").trim().length < 20) out.push("background");
  if (!Array.isArray(sheet.abilities) || sheet.abilities.length === 0) out.push("abilities");
  if (!Array.isArray(sheet.weapons) || sheet.weapons.length === 0) out.push("weapons");
  if (!Array.isArray(sheet.moves) || sheet.moves.length === 0) out.push("moves");
  if (!Array.isArray(sheet.relations) || sheet.relations.length === 0) out.push("relations");
  if (isEmpty(sheet.notes)) out.push("notes");
  return out;
}

const FIELD_DESC: Record<string, string> = {
  role: "身份/职业（如：落魄书生、江湖游医、没落世家次子）",
  title: "头衔/称号（如：青云弟子、镇北将军；没有就写「无」）",
  age: "年龄（如：二十四岁）",
  faction: "势力/门派/阵营（他在哪一边；散人写「无门无派」；不超过 12 字）",
  realm: "境界/修为/官阶（按这个世界怎么衡量强弱来定；武侠「后天／先天」，修仙「炼气三层」，官场「从六品」，没有就写「凡人」）",
  appearance: "外貌（2-3句：身形、面貌特征、着装气质）",
  personality: "性格（1-2句：主导性格与内在矛盾）",
  background: "来历（3-4句：出身、当前境遇、短期目标；**写他这个人，不要抄正文**）",
  abilities: "能力/技能（3-6项，逗号分隔）",
  weapons: "兵刃/法宝（0-3件，逗号分隔；没有就写「空手」）",
  moves: "招式/功法（0-4招，逗号分隔；战斗时会按这些出招）",
  relations: "关系JSON数组：[{name, relation, kind:kin|close|other}]，2-5条",
  notes: "备注（1-2句：怪癖、口头禅或可疑之处）",
};

/** 单张卡的补全提示词（玩家点「让他自己补」时走这条） */
export function buildOnePrompt(input: {
  name: string;
  sheet: SheetLike;
  synopsis?: string;
  globalPrompt?: string;
  empty: string[];
  custom?: string;
}): string {
  const s = input.sheet;
  const fields = input.empty.map((f) => `- ${f}: ${FIELD_DESC[f] || f}`).join("\n");
  return `请为以下小说角色补全缺失档案。

【角色】
- 姓名：${input.name}
- 已有身份：${s.role || "无"}
- 已有头衔：${s.title || "无"}
- 已有年龄：${s.age || "无"}
- 已有势力：${s.faction || "无"}
- 已有境界：${s.realm || "无"}
- 已有外貌：${s.appearance || "无"}
- 已有性格：${s.personality || "无"}
- 已有背景：${String(s.background || "").slice(0, 200) || "无"}
- 已有能力：${Array.isArray(s.abilities) ? s.abilities.join("、") : "无"}
- 已有兵刃：${Array.isArray(s.weapons) ? s.weapons.join("、") : "无"}
- 已有招式：${Array.isArray(s.moves) ? s.moves.join("、") : "无"}

【世界上下文】
${input.synopsis || ""}
${input.globalPrompt || ""}

【需补全字段】
${fields}
${input.custom ? `\n【玩家要求（优先满足，但不能编造与已有信息冲突的事实）】\n${input.custom}\n` : ""}
【输出】严格输出JSON，键名对应上述字段名：
{
  "role": "...", "title": "...", "age": "...", "faction": "...", "realm": "...",
  "appearance": "...", "personality": "...", "background": "...", "abilities": ["..."],
  "weapons": ["..."], "moves": ["..."],
  "relations": [{"name":"...","relation":"...","kind":"kin|close|other"}], "notes": "..."
}
只输出需要补全的字段。

【硬约束】
1. **不许抄【世界上下文】里的原句**。背景要写成"他的来历"，抄正文就是废的。
2. faction / realm 要能被这个世界的读者一眼看懂，不许生造名词堆砌。
3. relations 至少一条 kind=kin（家族）；确实无亲就全写 close/other，别硬编一个爹出来。`;
}

/**
 * 一批人的补全提示词（引擎用）。
 *
 * 为什么要批：正文里一次冒出来三四个新人，逐个调一次模型就是四次。
 * 一批一次调用，成本一样、口径还更统一（同一次生成里他们互相认识）。
 */
export function buildBatchPrompt(input: {
  people: Array<{ name: string; hint?: string }>;
  synopsis?: string;
  globalPrompt?: string;
}): string {
  const list = input.people
    .slice(0, 5)
    .map((p, i) => `${i + 1}. ${p.name}${p.hint ? `　（正文里写到的：${p.hint.slice(0, 60)}）` : ""}`)
    .join("\n");
  return `下面这几个角色刚刚在故事里出现。请为每个人写一份**大概的**档案——
够用就行，不要写成传记。

【他们是谁】
${list}

【世界上下文】
${String(input.synopsis || "").slice(0, 500)}
${String(input.globalPrompt || "").slice(0, 800)}

【每个人要给】
role（身份/职业）、faction（势力/门派，散人写「无门无派」，≤12 字）、
realm（这个世界的强弱刻度；没有就写「凡人」）、
appearance（1-2 句）、personality（1 句）、
background（2-3 句，他的来历）、
abilities（3-6 项能力）、weapons（0-3 件兵刃/法宝）、moves（0-4 招招式/功法，战斗时会按这些出招）、
relations（1-3 条，格式 {"name":"...","relation":"...","kind":"kin|close|other"}）

【输出】只输出 JSON 数组，不要任何解释：
[{"name":"...","role":"...","faction":"...","realm":"...","appearance":"...","personality":"...","background":"...","abilities":["..."],"weapons":["..."],"moves":["..."],"relations":[...]}]

【硬约束】
1. 只写这 ${Math.min(5, input.people.length)} 个人，不要多加。
2. **不许抄【世界上下文】的原句**——那是背景，不是素材。
3. 关系里至少一条 kind=kin；实在无亲就全写 close/other，**不许硬编亲戚**。
4. 每个字段都要短。这是"大概的样子"，不是人物小传。`;
}

/** 从一段可能带废话的输出里抠出第一个 JSON 对象/数组 */
export function parseJsonLoose(raw: string): unknown {
  const text = String(raw || "");
  const arr = text.match(/\[[\s\S]*\]/);
  if (arr) {
    try { return JSON.parse(arr[0]); } catch { /* 继续试对象 */ }
  }
  const obj = text.match(/\{[\s\S]*\}/);
  if (obj) {
    try { return JSON.parse(obj[0]); } catch { return null; }
  }
  return null;
}

/** 只保留"要补的字段"，并且只收非空值 */
export function pickFilled(obj: Record<string, any> | null, empty: string[]): Record<string, any> {
  if (!obj || typeof obj !== "object") return {};
  const out: Record<string, any> = {};
  for (const f of empty) if (obj[f] !== undefined && obj[f] !== null && obj[f] !== "") out[f] = obj[f];
  return out;
}

/**
 * 把补出来的东西并进卡里。**只补空白**——已经写下的一个字不动。
 *
 * 关系要归一：`kind` 不是三个合法值就去掉（界面会按 relation 的字面兜底）。
 */
export function mergeFilled(sheet: SheetLike, filled: Record<string, any>): SheetLike {
  const next: SheetLike = { ...sheet };
  for (const k of AUTOFILL_FIELD_ORDER) {
    if (filled[k] == null) continue;
    if (!isEmpty((next as any)[k])) continue; // 已填的不覆盖
    const v = String(filled[k]).trim();
    if (v) (next as any)[k] = v;
  }
  for (const key of ["abilities", "weapons", "moves"] as const) {
    const arr = filled[key];
    if (Array.isArray(arr) && arr.length) {
      if (!Array.isArray(next[key]) || next[key]!.length === 0) {
        (next as any)[key] = arr.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 16);
      }
    }
  }
  if (Array.isArray(filled.relations) && filled.relations.length) {
    if (!Array.isArray(next.relations) || next.relations.length === 0) {
      next.relations = filled.relations
        .map((r: any) => {
          const kind = r?.kind === "kin" || r?.kind === "close" || r?.kind === "other" ? r.kind : undefined;
          return {
            name: String(r?.name || "").trim(),
            relation: String(r?.relation || "").trim(),
            ...(kind ? { kind } : {}),
          };
        })
        .filter((r: any) => r.name && r.relation);
    }
  }
  if (typeof filled.notes === "string" && isEmpty(next.notes)) next.notes = filled.notes.trim();
  return next;
}

/** 批量结果 → 按名字索引（名字不认识的丢掉，不猜） */
export function indexBatch(raw: string, wanted: string[]): Record<string, Record<string, any>> {
  const parsed = parseJsonLoose(raw);
  const out: Record<string, Record<string, any>> = {};
  if (!Array.isArray(parsed)) return out;
  const want = new Set(wanted);
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const name = String((item as any).name || "").trim();
    if (!name || !want.has(name)) continue;
    out[name] = item as Record<string, any>;
  }
  return out;
}

/**
 * 名册里「谁该补」——批量补全的判据，抽成纯函数好被测试钉住。
 *
 * 三条：名字得像个名字；不是玩家本人（玩家的人设由玩家自己写，不许模型长）；
 * 还有空字段。`limit` 是防手滑的上限（一次补 200 人既慢又烧钱）。
 */
export function pickDeficient<T extends SheetLike>(
  sheets: Record<string, T>,
  opts: { playAs?: string; limit?: number } = {},
): Array<{ name: string; sheet: T; empty: string[] }> {
  const playAs = String(opts.playAs || "").trim();
  const limit = Math.max(1, Math.min(200, opts.limit ?? 30));
  const out: Array<{ name: string; sheet: T; empty: string[] }> = [];
  for (const [rawName, sheet] of Object.entries(sheets || {})) {
    const name = String(rawName || "").trim();
    if (!name) continue;
    if (playAs && name === playAs) continue;
    if (!sheet || typeof sheet !== "object") continue;
    const empty = emptyFields({ ...sheet, name });
    if (empty.length === 0) continue;
    out.push({ name, sheet, empty });
    if (out.length >= limit) break;
  }
  return out;
}

/** 这个人值不值得建卡（泛称、路人、没描述的都不值得） */
/**
 * 泛称判定（2026-12-12 抽出复用）：这些词指的是「一个人」而不是「某个人」。
 * 规则提炼会把「老人」「少女」也当候选——直接建卡会得到一堆没有身份的壳。
 * 游戏本导入与引擎建卡共用这一份词表，不各写一套。
 */
export const GENERIC_NAME_RE =
  /^(他|她|那人|此人|有人|众人|旁人|路人|一名|一个|老者|老人|少年|少女|汉子|妇人|寡妇|鳏夫|老头|老妇|婢女|小厮|丫鬟|店小二|小二|掌柜|掌柜的|伙计|船夫|车夫|更夫|少年人|青年人|中年人|年轻人)$/;

export function isGenericName(name: string): boolean {
  return GENERIC_NAME_RE.test(String(name || "").trim());
}

export function worthACard(name: string, hint?: string, type?: string): boolean {  const n = String(name || "").trim();
  if (n.length < 2) return false;
  if (type && !/角色|人物|character|npc/i.test(type)) return false;
  if (isGenericName(n)) return false;
  // 有描述才建（一个名字不值得为它调模型）
  return String(hint || "").trim().length >= 4;
}

/** 他这一章里出现的人，值不值得建卡（复用同一套判据） */
export function peopleFromNarrative(
  entities: Array<{ name: string; type?: string; description?: string }>
): Array<{ name: string; hint: string }> {
  return (entities || [])
    .filter((e) => worthACard(e.name, e.description, e.type))
    .map((e) => ({ name: e.name.trim(), hint: String(e.description || "").trim() }))
    .slice(0, 5);
}

/** 给打包用：只导出"人看得懂"的字段（内部字段不带走） */
export function exportableSheet(sheet: SheetLike): Record<string, unknown> {
  const keys = [
    "name", "role", "title", "age", "faction", "realm", "appearance", "personality",
    "speech", "background", "abilities", "weapons", "moves", "relations", "notes",
  ];
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = (sheet as any)[k];
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

/** 导入时的归一：不认识的字段丢掉，缺名字的跳过 */
export function normalizeImportedSheet(raw: unknown): SheetLike | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const name = String(o.name || "").trim().slice(0, 20);
  if (!name) return null;
  const pickStr = (k: string, max = 400) => {
    const v = String(o[k] ?? "").trim();
    return v ? v.slice(0, max) : undefined;
  };
  const rel = Array.isArray(o.relations)
    ? (o.relations as any[])
        .map((r) => {
          const kind = r?.kind === "kin" || r?.kind === "close" || r?.kind === "other" ? r.kind : undefined;
          return {
            name: String(r?.name || "").trim().slice(0, 20),
            relation: String(r?.relation || "").trim().slice(0, 20),
            ...(kind ? { kind } : {}),
          };
        })
        .filter((r) => r.name && r.relation)
        .slice(0, 20)
    : undefined;
  return {
    name,
    ...(pickStr("role", 40) ? { role: pickStr("role", 40) } : {}),
    ...(pickStr("title", 40) ? { title: pickStr("title", 40) } : {}),
    ...(pickStr("age", 20) ? { age: pickStr("age", 20) } : {}),
    ...(pickStr("faction", 40) ? { faction: pickStr("faction", 40) } : {}),
    ...(pickStr("realm", 40) ? { realm: pickStr("realm", 40) } : {}),
    ...(pickStr("appearance") ? { appearance: pickStr("appearance") } : {}),
    ...(pickStr("personality") ? { personality: pickStr("personality") } : {}),
    ...(pickStr("background", 600) ? { background: pickStr("background", 600) } : {}),
    ...(pickStr("notes", 300) ? { notes: pickStr("notes", 300) } : {}),
    ...(Array.isArray(o.abilities) && o.abilities.length
      ? { abilities: (o.abilities as any[]).map((x) => String(x).trim()).filter(Boolean).slice(0, 12) }
      : {}),
    ...(Array.isArray(o.weapons) && o.weapons.length
      ? { weapons: (o.weapons as any[]).map((x) => String(x).trim()).filter(Boolean).slice(0, 12) }
      : {}),
    ...(Array.isArray(o.moves) && o.moves.length
      ? { moves: (o.moves as any[]).map((x) => String(x).trim()).filter(Boolean).slice(0, 16) }
      : {}),
    ...(rel && rel.length ? { relations: rel } : {}),
  };
}

/** 物品按 owner 分组（角色卡物品栏用；这里只做纯函数，界面自己决定怎么摆） */
export function itemsOf(items: GameItem[], owner: string): GameItem[] {
  const o = String(owner || "").trim();
  if (!o) return [];
  return (items || []).filter((i) => String(i.owner || "主角").trim() === o);
}

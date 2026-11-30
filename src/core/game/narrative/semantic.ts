/**
 * 语义层（2026-11-30）：正文 → 变更单。
 *
 * 用户定调（正本 `PROCESS/游戏模式-语义同等权重-2026-11-30.md`）：
 *
 *   「不需要什么接口或者通路，LLM 语义分析一切并且发生变化。
 *     NPC 混世魔王是最终反派，他灭了 A 城，他决定退隐归乡隐姓埋名，那么就会发生。」
 *
 * 所以这里**不枚举动词**：`field` 是自然语言（"状态""名号""持有者""生死"），
 * 第一次出现的字段就新建一个键。代码只负责三件事：
 *   ① 把正文喂给模型，让它交出变更单；
 *   ② 用三道闸挡幻觉（原文能对上、那个名字真的存在、不可逆的事必须是完成式）；
 *   ③ 按 `kind` 分派到四个容器（人 / 地 / 物 / 势）。
 *
 * 第一步只接**地点状态**：它是现在完全空白、也最刺眼的一层——
 * 正文写「渡口只剩焦木」，世界里临江渡却还是集市。其余三个容器先留接口。
 */

import { MAX_PLACE_STATES, type PlaceMood, type PlaceState } from "../place-ledger";

export type SemanticKind = "place" | "person" | "item" | "faction";

/** 已知实体清单。抽取只认这些名字——不许模型凭空造一个"某城"。 */
export interface SemanticScope {
  people: string[];
  places: string[];
  items: string[];
  factions: string[];
}

export interface SemanticChange {
  kind: SemanticKind;
  /** 谁 / 哪个地方 / 哪件东西 / 哪个势力变了 */
  who: string;
  /** 哪个方面（自然语言，不做枚举）：状态 / 名号 / 持有者 / 生死 / 处境 */
  field: string;
  /** 变成什么之后（确定状态） */
  to: string;
  /** 之前是什么（模型能填就填，用于对账） */
  from?: string;
  /** 正文原句（≤40 字）。这一条是防幻觉的锚：对不上原文整条丢弃。 */
  evidence: string;
}

export interface SemanticReject {
  line: string;
  reason: "shape" | "kind" | "unknown" | "empty" | "evidence" | "weak";
}

/** 抽取用的系统提示词。只读不写——补写、评价文笔都不许。 */
export function buildSemanticPrompt(scope: SemanticScope): string {
  const list = (arr: string[], cap = 60) =>
    arr.filter(Boolean).slice(0, cap).join("、") || "（无）";
  return `你是这部小说的记录员。只做一件事：从刚写完的正文里，读出「世界因此变了什么」。

只读，不写。不评价文笔，不补写正文里没有的事，不推测后文。

## 已知实体（只认这些名字，别造新的）
人：${list(scope.people)}
地：${list(scope.places)}
物：${list(scope.items)}
势：${list(scope.factions)}

## 输出格式（行首顶格，一行一条；没有变化就只写 NONE）
CHANGE|类别|谁|哪个方面|之前|之后|正文原句

类别只能是 place / person / item / faction：
- place：这地方本身变了（烧了、塌了、换了守军、被封了、成了废墟）
- person：这个人的状态变了（死了、改了名号、去了别处、跟谁结仇或结好）
- item：东西换了手、坏了、没了
- faction：势力变了（易主、散了、投了谁）

## 三条判据（都满足才写）
1. 正文里**明确写了结果**。写「可能」「仿佛」「眼看要」的一律不算。
2. 「之后」是变化完成后的确定状态，不是意图、不是过程。
3. 「正文原句」必须从正文里**整句复制**：一个字都不许改，不许把两句拼成一句，
   不许删掉修饰语，引号照抄。这一栏是核对用的凭据，改了就作废。

## 例子
CHANGE|place|临江渡|状态|渡口集市|烧成焦土，只剩焦木|火光烧了整夜，天亮时渡口只剩焦木
CHANGE|person|沈观澜|名号|沈观澜|陈九|他把刀埋了，往后我姓陈
CHANGE|item|铜牌|持有者|林舟|沈观澜|他把铜牌塞进沈观澜手里

没变就写 NONE，一行，别写别的。`;
}

const KINDS: SemanticKind[] = ["place", "person", "item", "faction"];

/**
 * 去标点比对：模型抄原句时常常改标点，但字不会改。
 *
 * **必须用 Unicode 标点族**（2026-11-30 真机踩到）：原先手写字符表只覆盖了
 * 常见中文标点，模型把正文里的直引号 `"往后我姓陈"` 抄成弯引号 `“往后我姓陈”`，
 * 整条「改了名号」就被判成编的——而隐姓埋名正是用户举的例子。
 * `\p{P}`（标点）+ `\p{S}`（符号）一把抓，不再漏。
 */
function stripMarks(s: string): string {
  return String(s || "").replace(/[\s\p{P}\p{S}]/gu, "");
}

/**
 * 原句能不能在正文里对上。
 *
 * 三级，从严到宽（2026-11-30 真机跑出来的三级）：
 *   ① 去标点后整句包含——最理想，模型照抄了；
 *   ② 前 10 字能对上——模型只抄了半句；
 *   ③ **最长连续段 ≥6 字能在原文找到**——模型把两句合并改写了
 *      （真机：「他把刀埋了，往后我姓陈」出自原文两句）。6 字在中文里已经很有区分度，
 *      「他杀了城主」这种 5 字编造过不去。
 *
 * 再宽就不行了：那时它已经不能叫"有据"。
 */
export function evidenceMatches(evidence: string, narrative: string): boolean {
  const e = stripMarks(evidence);
  const n = stripMarks(narrative);
  if (!e || !n) return false;
  if (n.includes(e)) return true;
  const head = e.slice(0, 10);
  if (head.length >= 8 && n.includes(head)) return true;
  const longest = longestRun(evidence);
  return longest.length >= 6 && n.includes(stripMarks(longest));
}

/** 按标点切段，取最长的那一段（中文按字算） */
function longestRun(s: string): string {
  return String(s || "")
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)[0] || "";
}

/** 不可逆的事：要求正文是完成式，且不许带"可能/仿佛"这类词 */
const IRREVERSIBLE = /死|亡|杀|灭|毁|焚|屠|塌|断气|没气/;
const HEDGE = /可能|仿佛|好像|似乎|眼看|或将|将要|若是|如果/;
const DONE_FORM = /了|已|成|只剩|再也|不再|没了|倒下|断了|熄/;

export function irreversibleLooksDone(change: SemanticChange): boolean {
  const target = `${change.field}${change.to}`;
  if (!IRREVERSIBLE.test(target)) return true;
  if (HEDGE.test(change.evidence)) return false;
  return DONE_FORM.test(change.evidence);
}

/**
 * 解析抽取结果，过三道闸。
 *
 * 全丢的情况很常见（模型爱多写），所以返回值带 `rejected`——
 * 排查时能看见"为什么这条没生效"，而不是静默吞掉。
 */
export function parseSemanticChanges(
  raw: string,
  scope: SemanticScope,
  narrative: string
): { changes: SemanticChange[]; rejected: SemanticReject[] } {
  const changes: SemanticChange[] = [];
  const rejected: SemanticReject[] = [];
  const pool: Record<SemanticKind, Set<string>> = {
    place: new Set(scope.places.filter(Boolean)),
    person: new Set(scope.people.filter(Boolean)),
    item: new Set(scope.items.filter(Boolean)),
    faction: new Set(scope.factions.filter(Boolean)),
  };
  const seen = new Set<string>();

  for (const line of String(raw || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^NONE\b/i.test(t)) continue;
    if (!/^CHANGE\s*[|｜]/.test(t)) continue;

    const p = t.split(/[|｜]/).map((s) => s.trim());
    // CHANGE|kind|who|field|from|to|evidence —— evidence 可能含竖线，取剩余全部
    const kind = (p[1] || "") as SemanticKind;
    const who = p[2] || "";
    const field = p[3] || "";
    const from = p[4] || "";
    const to = p[5] || "";
    const evidence = p.slice(6).join("|").trim();

    if (!KINDS.includes(kind)) {
      rejected.push({ line: t, reason: "kind" });
      continue;
    }
    if (!who || !field || !to) {
      rejected.push({ line: t, reason: "empty" });
      continue;
    }
    if (!pool[kind].has(who)) {
      // 名字不在清单里 = 大概率是模型顺手编的（"某城""那位大人"）
      rejected.push({ line: t, reason: "unknown" });
      continue;
    }
    if (!evidence || !evidenceMatches(evidence, narrative)) {
      rejected.push({ line: t, reason: "evidence" });
      continue;
    }
    const change: SemanticChange = {
      kind,
      who,
      field,
      to,
      ...(from ? { from } : {}),
      evidence,
    };
    if (!irreversibleLooksDone(change)) {
      rejected.push({ line: t, reason: "weak" });
      continue;
    }
    const key = `${kind}|${who}|${field}|${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    changes.push(change);
  }

  return { changes, rejected };
}

/**
 * 生死是唯一不可逆的一类，判据单独收紧。
 *
 * 「倒下」不算死（他可能只是被打晕）：这一条是 2026-11-30 特意分开的原因——
 * `IRREVERSIBLE` 那种宽判据放在"地点塌了"上没问题，放在"人死了"上会写死人。
 */
const DEATH_WORDS = /死|亡|殁|断气|没了气息|咽[了]?气|气绝|毙命|丧命|没气/;

/** 人物卡上被语义层允许动的几样。其余（性格、来历）不归它管 */
const PERSON_DEATH = /生死|死|亡|毙/;
const PERSON_ALIAS = /名号|名字|改名|姓名|称呼/;
const PERSON_PLACE = /所在|去|到|在|落脚/;

export interface CharacterSheetLike {
  status?: { location?: string; [k: string]: unknown };
  aliases?: string[];
  dead?: boolean;
  [k: string]: unknown;
}

/**
 * 把变更单落到人身上。**纯函数**，只浅拷贝被改的那一张卡。
 *
 * 纪律（用户 2026-11-30）：
 *   · 死必须正文明确写了（`DEATH_WORDS`），只写「倒下」「重伤」不动生死；
 *   · 名号只加不删——隐姓埋名是**多一个名字**，不是把旧名字抹掉
 *     （旧名还要用于"谁知道他真名"的检索，删了就断线了）；
 *   · 改不了的字段不硬塞，进 `overflow` 交给章纲——这就是「填表没有的，总结章纲」。
 */
export function applyPersonChanges(input: {
  sheets: Record<string, any>;
  changes: SemanticChange[];
  round: number;
}): {
  sheets: Record<string, any>;
  applied: SemanticChange[];
  overflow: SemanticChange[];
} {
  const sheets = { ...input.sheets };
  const applied: SemanticChange[] = [];
  const overflow: SemanticChange[] = [];
  /** 被改过的那几张卡只拷一次，别为了一个字段把整本卡翻一遍 */
  const touched = new Set<string>();

  const sheetOf = (name: string): CharacterSheetLike => {
    if (!touched.has(name)) {
      sheets[name] = { ...(sheets[name] || {}) };
      touched.add(name);
    }
    return sheets[name] as CharacterSheetLike;
  };

  for (const c of input.changes) {
    if (c.kind !== "person") continue;

    // ① 生死：必须正文明确写了死，且不许是「倒下」这类未完成态
    if (PERSON_DEATH.test(c.field) || DEATH_WORDS.test(c.to)) {
      if (!DEATH_WORDS.test(c.evidence)) {
        overflow.push(c);
        continue;
      }
      const s = sheetOf(c.who);
      s.dead = true;
      s.status = { ...(s.status || {}), note: c.to.slice(0, 60) };
      applied.push(c);
      continue;
    }

    // ② 名号：只加不删
    if (PERSON_ALIAS.test(c.field)) {
      const alias = String(c.to || "").trim().slice(0, 20);
      if (!alias) {
        overflow.push(c);
        continue;
      }
      const s = sheetOf(c.who);
      const list = Array.isArray(s.aliases) ? s.aliases : [];
      if (!list.includes(alias)) s.aliases = [...list, alias].slice(-4);
      applied.push(c);
      continue;
    }

    // ③ 所在
    if (PERSON_PLACE.test(c.field)) {
      const where = String(c.to || "").trim().slice(0, 40);
      if (!where) {
        overflow.push(c);
        continue;
      }
      const s = sheetOf(c.who);
      s.status = { ...(s.status || {}), location: where };
      applied.push(c);
      continue;
    }

    // ④ 其余一律不硬塞：关系、立场、心境的细微转变，进章纲
    overflow.push(c);
  }

  return { sheets, applied, overflow };
}

/**
 * 把变更单落到容器上。**纯函数**，不改入参。
 *
 * 两件事同时做：能填表的填表（地点状态 / 人物卡），**填不了的进 `overflow`**。
 * 用户 2026-11-30 的口径：「填表没有的，总结章纲」——
 * 所以这个函数必须把"装不下"的东西原样交出去，而不是静默丢掉。
 *
 * 为什么不用枚举：`field` 不参与判断，只有 `to` 那句话被存下来、进提示词。
 * 「烧成焦土」「城门换了守军」「贴满通缉」都能落在同一个口袋里——
 * 代码不需要认识这些词。
 */
export function applySemanticChanges(input: {
  places: PlaceState;
  sheets?: Record<string, any>;
  changes: SemanticChange[];
  round: number;
  by?: string;
}): {
  places: PlaceState;
  sheets: Record<string, any>;
  applied: SemanticChange[];
  overflow: SemanticChange[];
} {
  const applied: SemanticChange[] = [];
  const states: Record<string, PlaceMood> = { ...(input.places.states || {}) };
  const overflow: SemanticChange[] = [];

  for (const c of input.changes) {
    if (c.kind === "place") {
      const brief = String(c.to || "").trim().slice(0, 120);
      if (!brief) continue;
      states[c.who] = {
        brief,
        round: input.round,
        ...(input.by ? { by: input.by } : {}),
      };
      applied.push(c);
      continue;
    }
    // 人交给 applyPersonChanges；物与势还没接（先记进 overflow，别静默丢）
    if (c.kind !== "person") overflow.push(c);
  }

  const personOut = applyPersonChanges({
    sheets: input.sheets || {},
    changes: input.changes.filter((c) => c.kind === "person"),
    round: input.round,
  });
  applied.push(...personOut.applied);
  overflow.push(...personOut.overflow);

  let nextPlaces = input.places;
  if (Object.keys(states).length !== Object.keys(input.places.states || {}).length) {
    // 超上限留最近的：和 normalizePlaces 同一条规则，避免两边算出不同结果
    const capped: Record<string, PlaceMood> = {};
    for (const [name, mood] of Object.entries(states)
      .sort((a, b) => b[1].round - a[1].round || a[0].localeCompare(b[0]))
      .slice(0, MAX_PLACE_STATES)) {
      capped[name] = mood;
    }
    nextPlaces = { ...input.places, states: capped };
  }

  return {
    places: nextPlaces,
    sheets: personOut.sheets,
    applied,
    overflow,
  };
}

/**
 * 给提示词用的一行：这地方现在什么样。
 *
 * 只在**确实变过**时返回；没变过返回空串，让调用方一个字也不加——
 * 否则每轮都塞一句"这里一切如常"，模型会开始解释它。
 */
export function placeMoodLine(places: PlaceState, name?: string): string {
  const where = name || places.current;
  if (!where) return "";
  const mood = places.states?.[where];
  if (!mood?.brief) return "";
  return `${where}如今${mood.brief}（第 ${mood.round} 轮起）。写这里的景象必须与这个状态一致。`;
}

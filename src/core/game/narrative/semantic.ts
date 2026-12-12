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
import { normalizeAppearance, type ItemAppearance } from "../item-cards";
import { classifyLoot } from "../item-gate";

export type SemanticKind = "place" | "person" | "item" | "faction";

/** 已知实体清单。抽取只认这些名字——不许模型凭空造一个"某城"。 */
export interface SemanticScope {
  people: string[];
  places: string[];
  items: string[];
  factions: string[];
}

/**
 * 从世界卡抽四类认名清单（2026-11-30 用户：「语义层获取的是世界卡信息」）。
 *
 * 为什么不能用 `ctx.worldLore`：那是**本轮注入**的子集（按票据筛过的）。
 * 拿它当清单，NPC 灭了玩家没去过、这一轮又没被注入的城，就永远抽不出来——
 * 世界没变，而且一声不响。
 *
 * 类别落点照 `hotspot-index` 那一套：character/organization 这些别名都要认，
 * 认不出的一律不进清单（宁可少一个名字，也不往清单里塞脏值）。
 */
export function cardNamesFrom(
  cards: Array<{ title?: unknown; category?: unknown; keys?: unknown }> | null | undefined
): SemanticScope {
  const out: SemanticScope = { people: [], places: [], items: [], factions: [] };
  const push = (arr: string[], name: string) => {
    const n = name.trim();
    if (!n || n.length > 12) return;
    if (!arr.includes(n)) arr.push(n);
  };
  for (const c of cards || []) {
    const title = String(c?.title || "").trim();
    if (!title) continue;
    const cat = String(c?.category || "").trim();
    const bucket =
      cat === "character" || cat === "creature"
        ? out.people
        : cat === "geography" || cat === "location" || cat === "place"
          ? out.places
          : cat === "item"
            ? out.items
            : cat === "faction" || cat === "organization"
              ? out.factions
              : null;
    if (!bucket) continue;
    push(bucket, title);
    // 触发词也是这个名字的写法（「镇武司」常挂在「皇朝与镇武司」的 keys 上）
    if (Array.isArray(c?.keys)) {
      for (const k of c.keys as unknown[]) push(bucket, String(k || ""));
    }
  }
  return out;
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

## 已知实体（优先认这些名字，别造正文里没有的）
人：${list(scope.people)}
地：${list(scope.places)}
物：${list(scope.items)}
势：${list(scope.factions)}

物品例外：如果某件物品在本轮正文里第一次出现，且明确发生了易手、被玩家收下/收入怀中，
即使它不在上面的“物”清单里，也必须写一条 item 变更；名字必须从正文原样复制。
只是被提到、看见、对话中说起，没有明确归属变化的，不要写。

## 输出格式（行首顶格，一行一条；没有变化就只写 NONE）
CHANGE|类别|谁|哪个方面|之前|之后|正文原句

类别只能是 place / person / item / faction：
- place：这地方本身变了（烧了、塌了、换了守军、被封了、成了废墟）
- person：这个人的状态变了（死了、改了名号、去了别处、跟谁结仇或结好）
- item：东西换了手、坏了、断了、锈了、开了锋、露出真容、被认出来、改名了
- faction：势力变了（易主、散了、投了谁）。**新起来的势力也可以写**，
  但名字必须是正文里已经写出来的那几个字，不许自己起个更好听的。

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
 * 已知实体的**类别由清单决定**，不由模型决定（2026-11-30 真机踩到）。
 *
 * 事故：模型把「天机阁」（已知的势力）写成 `place`——因为阁楼确实是个地方。
 * 于是这条被 `place` 的池子挡掉，`unknown`，势力散架这件事一声不响地丢了。
 *
 * 用户口径是「正文即事实」。它该算哪一类是**我这边的账本问题**，
 * 不该让模型猜对才生效。所以：清单里有它 → 以清单为准；没有 → 新名字，按模型给的类别。
 * 顺序 faction 优先：同一个名字既是势力又是地方时（天机阁 / 绣衣司），势力那一面更需要留住。
 */
function resolveKind(raw: SemanticKind, who: string, scope: SemanticScope): SemanticKind {
  if (scope.factions.includes(who)) return "faction";
  if (scope.places.includes(who)) return "place";
  if (scope.people.includes(who)) return "person";
  if (scope.items.includes(who)) return "item";
  return raw;
}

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
    const rawKind = (p[1] || "") as SemanticKind;
    const who = p[2] || "";
    const field = p[3] || "";
    const from = p[4] || "";
    const to = p[5] || "";
    const evidence = p.slice(6).join("|").trim();

    if (!KINDS.includes(rawKind)) {
      rejected.push({ line: t, reason: "kind" });
      continue;
    }
    if (!who || !field || !to) {
      rejected.push({ line: t, reason: "empty" });
      continue;
    }
    // 已知实体的类别以清单为准（见 `resolveKind`）：模型把它写成"地方"也救回来
    const kind = resolveKind(rawKind, who, scope);
    if (!pool[kind].has(who)) {
      /**
       * 新势力放行（2026-11-30 用户：「新势力 新变化就填表」）。
       *
       * 但口子只开给 faction，且只开给**正文里字面出现过**的名字：
       * 池子清单是"已知的"，新起的势力必然不在里面；若一律挡掉，
       * 「最近城里起来一伙人」永远记不住。人名不走这条——那有 `NE|` 立卡。
       */
      const freshFaction =
        kind === "faction" &&
        who.length >= 2 &&
        who.length <= 12 &&
        stripMarks(narrative).includes(stripMarks(who));
      /**
       * 新物品放行（2026-12-06 QA-19）：丹方、令牌往往在这一轮才第一次出现，
       * 若只认旧物品清单，模型即使抄了原句，也会因 unknown 被丢弃。
       * 仍要求名字短、不是枯枝杂草、且字面出现在正文；是否入背包由后续
       * “持有者明确转为玩家”规则决定，不会把提到的所有东西都塞进包里。
       */
      const freshItem =
        kind === "item" &&
        who.length >= 2 &&
        who.length <= 20 &&
        classifyLoot(who) === "item" &&
        stripMarks(narrative).includes(stripMarks(who));
      if (!freshFaction && !freshItem) {
        // 名字不在清单里，正文里也没有 = 大概率是模型顺手编的（"某城""那位大人"）
        rejected.push({ line: t, reason: "unknown" });
        continue;
      }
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

/**
 * 地名里不该出现的词（2026-11-30 真跑第二轮又打回一次）。
 *
 * 第一版只判"≤12 字且无句读"，结果真机给了「明天离开渡口」——
 * 六个字、没标点，看着像个地名，其实是**一句话的行踪**。
 * 写成 `status.location` 之后，地图与提示词都以为"明天离开渡口"是个地方。
 *
 * 地名是名词，不带时间、不带动身。带这些词就不是地名，交给章纲。
 */
const NOT_A_PLACE = /(离开|前往|去了|去了|走了|回到|动身|出发|打算|准备|明天|明日|后天|今天|今日|明天|昨夜|刚刚|还在|不在|往下|往上)/;

export function looksLikePlaceName(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s || s.length > 12) return false;
  if (/[，。、；：！？,;:!?\n]/.test(s)) return false;
  return !NOT_A_PLACE.test(s);
}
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

    // ③ 所在：只收地名，不收一句话
    if (PERSON_PLACE.test(c.field)) {
      const where = String(c.to || "").trim().slice(0, 40);
      /**
       * 2026-11-30 真机两轮各打回一次：
       *   第一轮「被老黄拖走，往北去了」——带句读，靠长度与标点挡掉了；
       *   第二轮「明天离开渡口」——六个字没标点，看着真像地名，于是写进了
       *   `status.location`，地图与提示词从此当它是个地方。
       * 现在判据收在 `looksLikePlaceName`：地名是名词，不带时间、不带动身。
       */
      if (!looksLikePlaceName(where)) {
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
 * 势力容器（2026-11-30）。
 *
 * 为什么单独一份：势力卡不是结构化字段，而是一段「【类型】…【宗旨】…」的正文
 * （导入素材本来就是整段；新填的卡由 `buildCardContent` 拼成同一种格式）。
 * 所以这里按【标记】切段改值，不动 schema——老卡一张都不用迁。
 *
 * 两条纪律：
 *   · 已有卡只改**那个方面**那一栏，其余原样留着（别拿一句「眼下处境」盖掉整张卡）；
 *   · 没有这张卡 → 新建**待审**卡（`reviewStatus: "pending"`），跟 `NE|` 新角色同一口径：
 *     新东西可以进，但要玩家点过头才进提示词。
 */
export interface WorldCardLike {
  id: string;
  title: string;
  category: string;
  keys?: string[];
  content: string;
  depth?: number;
  enabled?: boolean;
  reviewStatus?: string;
  createdRound?: number;
  source?: string;
}

/** 单张世界卡正文上限。与 `components/game/saga/world-modules` 同值——core 不能反向依赖组件 */
const MAX_CARD_CONTENT = 1200;
/** 字段名的上限：超过 8 字基本不是字段名，是模型把一句话塞进了那一栏 */
const MAX_FIELD_LEN = 8;

/**
 * 改一张卡里某一栏的值。
 *
 * 按【标记】定位而不是按行：导入的老卡可能整段挤在一起（`【类型】宗门【宗旨】…`），
 * 新填的卡一行一栏。两种都得认，否则改老卡会改出两个同名栏。
 *
 * 新栏插在**最前面**（2026-11-30）：世界卡注入提示词只取 content 前 150 字
 * （`game-prompts.ts` 的 worldSection），追加在末尾等于白记——长卡一定被截掉。
 * 变化比背景更该被看见：AI 需要知道「这势力散了」，而不是先读三条来历。
 */
export function setCardField(content: string, field: string, value: string): string {
  const src = String(content || "");
  const tag = `【${field}】`;
  const at = src.indexOf(tag);
  if (at < 0) {
    const body = src.replace(/\s+$/, "");
    return body ? `${tag}${value}\n${body}` : `${tag}${value}`;
  }
  const start = at + tag.length;
  const rest = src.slice(start);
  // 值到下一个【字段】或结尾为止
  const next = rest.search(/【[^】]{1,8}】/);
  const tail = next >= 0 ? rest.slice(next) : "";
  return src.slice(0, start) + value + tail;
}

/** 找这张势力卡：先认标题精确匹配，再认正文里点过名的 */
function findFactionCard(cards: WorldCardLike[], who: string): WorldCardLike | undefined {
  const pool = cards.filter((c) => c?.category === "faction");
  const exact = pool.find((c) => String(c.title || "").trim() === who);
  if (exact) return exact;
  const byTag = pool.find((c) => String(c.content || "").includes(`【${who}】`));
  if (byTag) return byTag;
  return pool.find((c) => {
    const t = String(c.title || "").trim();
    return t.length >= 2 && (t.includes(who) || who.includes(t));
  });
}

/**
 * 泛型是为了保住调用方的卡类型（`SagaWorldCard`）。
 * 新建的卡 category 恒为 `"faction"`，一定落在合法分类里，所以内部的 `as T` 是安全的；
 * 不这么写，调用方就得为一次 `push` 把整本账本 cast 一遍。
 */
export function applyFactionChanges<T extends WorldCardLike>(input: {
  cards: T[];
  changes: SemanticChange[];
  round: number;
}): { cards: T[]; applied: SemanticChange[]; overflow: SemanticChange[] } {
  const out = [...input.cards];
  const applied: SemanticChange[] = [];
  const overflow: SemanticChange[] = [];
  /** 同一轮里新开的卡也要能被后续几条找到，否则「新势力·宗旨」「新势力·处境」会各建一张 */
  const created: T[] = [];

  for (const c of input.changes) {
    if (c.kind !== "faction") continue;
    const field = String(c.field || "").trim();
    const value = String(c.to || "").trim().slice(0, 200);
    if (!field || field.length > MAX_FIELD_LEN || !value) {
      overflow.push(c);
      continue;
    }

    const card = findFactionCard([...out, ...created], c.who);
    if (!card) {
      const fresh = {
        id: `wc_faction_${input.round}_${created.length + 1}`,
        title: c.who,
        category: "faction",
        keys: [c.who],
        content: `【${field}】${value}`.slice(0, MAX_CARD_CONTENT),
        depth: 3, // 触发式：正文提到才注入，跟自动登记的世界卡同口径
        enabled: true,
        reviewStatus: "pending",
        createdRound: input.round,
        source: "entity",
        // 一次显式收窄：faction 是合法分类，缺的只是调用方卡类型上的可选字段
      } as unknown as T;
      created.push(fresh);
      applied.push(c);
      continue;
    }

    const next = setCardField(card.content, field, value).slice(0, MAX_CARD_CONTENT);
    if (next === card.content) {
      // 一字未变（已经是这个状态）不算变更，别刷 updatedAt 骗自己
      continue;
    }
    const idx = out.findIndex((x) => x.id === card.id);
    // 只换 content 一个字段，其余原样——展开后类型退化成 WorldCardLike，收回 T
    const merged = { ...card, content: next } as T;
    if (idx >= 0) out[idx] = merged;
    else {
      const cIdx = created.findIndex((x) => x.id === card.id);
      if (cIdx >= 0) created[cIdx] = merged;
    }
    applied.push(c);
  }

  return { cards: [...out, ...created], applied, overflow };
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
 *
 * **势力不在这里**：它要读账本（`worldCards`），而账本在主流程里比这一次抽取晚读。
 * 硬塞进来就得为它多查一次库，或者接受一个空账本。所以 `faction` 一律进 `overflow`，
 * 由主流程交给 `applyFactionChanges`——同一轮只读一次账本。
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
    // 人交给 applyPersonChanges；势与物都要读账本（主流程那一拍），所以交出去：
    // 势 → applyFactionChanges，物 → applyItemCardChanges，两边都不许静默吞。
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

// ── 物品容器（2026-11-30 补）─────────────────────────────────────────

/** 物品卡上语义层要读要写的几样。字段都可选——老卡没有外观，第一次改的时候才建 */
export interface ItemCardLike {
  id: string;
  title: string;
  category: string;
  keys?: string[];
  content?: string;
  aliases?: string[];
  appearance?: ItemAppearance;
  avatarVersion?: number;
  vital?: boolean;
}

/**
 * 自然语言的 `field` 落在外观哪一格。
 *
 * 这**不是**行为枚举（那张表本身就是错的）：外观五格是物品词条的数据结构固定的形状，
 * 这里只是把「破损」「样子」「颜色」这些说法对到格子上，跟「退隐归乡」需要列进
 * 动词表是两回事。对不上的（持有者、来历、异能）不进格子，追加成【】一行。
 *
 * 判据顺序从具体到宽：纹样 → 材质 → 颜色 → 形制 → 状态。
 */
const ITEM_SLOT_RULES: Array<{ slot: keyof ItemAppearance; re: RegExp }> = [
  { slot: "marks", re: /纹|铭|刻|字|符|印|记|痕|缺/ },
  { slot: "material", re: /材|质|料/ },
  { slot: "look", re: /色|光|泽|亮|暗|芒|晕/ },
  { slot: "form", re: /形|样|款|式|制|尺寸|长短/ },
  { slot: "state", re: /状态|状况|损|破|断|裂|锈|锋|钝|裹|封|新旧|保存/ },
];

/**
 * `field` 认不出时的兜底：看 `to` 那句话本身。
 *
 * 「刀断了」这种，模型可能把 field 写成「残破程度」——上面那条正则接不住，
 * 但 `to` 里的字骗不了人。所以再兜一层，仍兜不住才放弃。
 */
const ITEM_DAMAGE = /断|裂|碎|缺|破|烂|毁|锈|钝|折|开锋|崭新|如新|裹|封|磨平/;

/**
 * 这句话像不像"它长什么样"（2026-11-30 真跑抓到）。
 *
 * 现场：正文写「这刀在虞城仍扎眼」，语义层把它填进了 `state`——
 * 词条上写着"在虞城仍扎眼"，而生图提示词会照着这句画。
 * 外观格只收**东西本身的样子**，不收它在哪里被谁多看了一眼。
 *
 * 判据两条：不许是"在X仍/被人/无处不在"这类处境句；长度不超过 30 字
 * （够写"被抽出，露出刀身，刃口有崩口和血锈"）。
 */
const NOT_APPEARANCE = /(在.{1,8}(仍|还|也)|被人|有人|无人|到处|扎眼|显眼|议论|都知|传开)/;

export function looksLikeAppearance(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s || s.length > 30) return false;
  return !NOT_APPEARANCE.test(s);
}

export function itemSlotOf(field: string, to: string): keyof ItemAppearance | null {
  const f = String(field || "");
  let slot: keyof ItemAppearance | null = null;
  for (const r of ITEM_SLOT_RULES) {
    if (r.re.test(f)) {
      slot = r.slot;
      break;
    }
  }
  if (!slot && ITEM_DAMAGE.test(String(to || ""))) slot = "state";
  if (!slot) return null;
  // 落进格子的必须是"长相"，不是叙事句——否则生图会照着句子画
  return looksLikeAppearance(to) ? slot : null;
}

/** 这张卡是不是叫这个名字（卡名 / 别名 / 触发词 / 长名包含） */
function itemAnswersTo(card: ItemCardLike, name: string): boolean {
  const n = String(name || "").trim();
  if (!n || card?.category !== "item") return false;
  if (String(card.title || "").trim() === n) return true;
  if ((card.aliases || []).some((a) => String(a || "").trim() === n)) return true;
  if ((card.keys || []).some((k) => String(k || "").trim() === n)) return true;
  // 最后才用包含：「照夜」对「照夜刀」。短名不做包含判定，两个字太容易撞
  const t = String(card.title || "").trim();
  return t.length >= 3 && n.length >= 3 && (t.includes(n) || n.includes(t));
}

/**
 * 把变更单落到物品词条上（2026-11-30）。
 *
 * 用户要的是：「正文写刀断了，词条的状态就变了」——而不是只有建卡那一刻填的样子。
 * 三条纪律：
 *   · **只改已存在的词条**。没有词条的物品不在这里建卡：建卡走 `item-cards` 那条
 *     （硬闸 + LLM 判"值不值得"），语义层凭空建卡会把杂物堆进来。
 *     找不到就交出去（overflow），章纲还能记一句。
 *   · **改不了格子的不硬塞**：持有者、来历、异能这些追加成 `【字段】值` 一行，
 *     插在正文**最前面**（注入只读前 150 字，追加末尾等于白记——势力卡踩过）。
 *   · **外观变了才 +1 版本**，一个字没变就不动，别刷 `updatedAt` 骗自己。
 */
export function applyItemCardChanges<T extends ItemCardLike>(input: {
  cards: T[];
  changes: SemanticChange[];
  round: number;
}): {
  cards: T[];
  applied: SemanticChange[];
  /** 外观真正改变的那些（调用方据此决定要不要重画 vital 物品的图） */
  relooked: T[];
  overflow: SemanticChange[];
} {
  const out = [...input.cards];
  const applied: SemanticChange[] = [];
  const relooked: T[] = [];
  const overflow: SemanticChange[] = [];
  /** 外观格变了才影响图；只改正文（持有者等）不重画 */
  const LOOK_SLOTS = new Set(["form", "material", "look", "marks"]);

  for (const c of input.changes) {
    if (c.kind !== "item") continue;
    const value = String(c.to || "").trim().slice(0, 60);
    if (!value) {
      overflow.push(c);
      continue;
    }
    const idx = out.findIndex((x) => itemAnswersTo(x, c.who));
    if (idx < 0) {
      overflow.push(c);
      continue;
    }
    const card = out[idx];
    const slot = itemSlotOf(c.field, value);

    if (slot) {
      const before = normalizeAppearance(card.appearance);
      if (String(before[slot] || "").trim() === value) continue; // 已经是这样，不算变更
      const appearance: ItemAppearance = { ...before, [slot]: value };
      const next = {
        ...card,
        appearance,
        avatarVersion: Number(card.avatarVersion || 0) + 1,
      } as T;
      out[idx] = next;
      applied.push(c);
      if (LOOK_SLOTS.has(slot)) relooked.push(next);
      continue;
    }

    // 装不进五格：追加一行说明，放最前面
    const line = `【${String(c.field || "变化").slice(0, 8)}】${value}`;
    const content = String(card.content || "");
    if (content.includes(line)) continue;
    out[idx] = {
      ...card,
      content: (content ? `${line}\n${content}` : line).slice(0, MAX_CARD_CONTENT),
    } as T;
    applied.push(c);
  }

  return { cards: out, applied, relooked, overflow };
}

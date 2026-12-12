/**
 * 按世界观补人（2026-12-12 用户令「可以按照世界观等信息补全的一个顺序」）。
 *
 * ── 为什么必须有顺序 ────────────────────────────────────────────
 *
 * 人物卡上那些看着像「设定」的字段——门派、功法、兵器、出身——其实一个都不是
 * 人物自己的属性，而是**世界的属性挂在他身上**。没有世界就先填这些，只能靠猜：
 * 「主角一般 16-25 岁」「没描写就按定位推断」——这正是上一版角色卡全错的原因。
 *
 * 反过来，世界先立起来（地名、门派、法宝、功法都已经从正文摘出来、落了库），
 * 这些字段就变成一道检索题：**在世界里查得到，才写**；查不到，留空。
 *
 * 所以本模块的入参顺序就是它的执行顺序：`anchors`（世界）→ `chapters`（正文佐证）
 * → `sheets`（人）。anchors 为空时直接返回空报告，一个人也不碰。
 *
 * ── 为什么判据是「邻域」而不是「整句」─────────────────────────────
 *
 * 第一版用的是「这句里有人名、也有某个动词，就算」——在妖刀记（383 章）上跑，
 * 40 个角色被补成了一模一样的「武功／刀法／妖刀／出身东海」：因为「武功」这个词
 * 每章都有，而「使/用/练」这类动词几乎每句都有。整句级共现等于没有判据。
 *
 * 现在每一类字段都要求：**能解释这一条的动词，必须紧贴着这个名字**。
 *   · 「沈砚握着断水」  → 断水在「握着」后面 2 字内 ✓
 *   · 「沈砚看见了断水」 → 同句，但动词不是持有 ✓ 不填
 *   · 「沈砚运起青冥诀」 → 功法只在「运起/催动」后面才算 ✓
 *
 * ── 三条纪律 ────────────────────────────────────────────────────
 *
 *  ① 世界没立起来就不补人（宁可整批留空，也不猜）；
 *  ② 每个填进去的值必须能指出原句（`basis` 存原句），指不出的留空；
 *  ③ 一条锚点至少两处支持才采信（同一句里提到一次，可能只是修辞或比喻）。
 *
 * 不碰的字段：年龄、性别、外貌、性格、口吻、境界。前五样必须正文「写在他身上」
 * 才算数，规则法分不清那句话写的是他还是旁人；境界则是**作品自定义体系**，
 * 「他修为已到第几层」不可能靠后缀认出来——第一版把「武功」当境界填进去过。
 */
import type { SheetLike } from "./sheet-autofill";

/** 世界卡类别（与 world-category-classifier 同源，这里只取补人需要的那几类） */
type AnchorCategory = "geography" | "faction" | "technique" | "item" | "magic_system" | "custom";

export interface GroundAnchor {
  title: string;
  category: AnchorCategory;
  /** 正文出处句：世界卡 content 用它，免得卡片是空壳；补人时用来核对一致性 */
  evidence?: string;
}

export interface WorldAnchors {
  /** 地：可以「来自」的地方 */
  places: GroundAnchor[];
  /** 势：可以「属于」的门派/组织 */
  factions: GroundAnchor[];
  /** 功法/力量体系：可以「运起」「催动」 */
  techniques: GroundAnchor[];
  /** 物：可以「持有」的法宝兵器 */
  items: GroundAnchor[];
  /** 扁平化的全部名字（检索用；长名优先，避免「青云」盖住「青云门」） */
  all: string[];
}

export interface FilledField {
  field: string;
  value: string;
  /** 原句（截断）。界面上要能点开看「凭什么这么写」 */
  basis: string;
}

export interface GroundFillReport {
  /** 实际执行顺序，回执里要报出来（顺序本身就是承诺） */
  order: string[];
  sheets: Record<string, SheetLike>;
  filled: Record<string, FilledField[]>;
  /** 因为世界是空的而整批跳过的人（前端据此显示「先立世界」提示） */
  skippedByEmptyWorld: string[];
}

export interface GroundFillInput {
  /** ① 世界（必须已经从正文立起来并落库） */
  anchors: WorldAnchors;
  /** ② 正文：用来找「他出现的句子」 */
  chapters: Array<{ index: number; title: string; content: string }>;
  /** ③ 人（只补空字段，已有的不覆盖） */
  sheets: Record<string, SheetLike>;
  /** 一条锚点至少几处支持才采信（默认 2） */
  minSupport?: number;
}

// ────────────────────────────────────────────────────────────────
// 句子级证据
// ────────────────────────────────────────────────────────────────

/** 中文句子切分：句末标点 + 换行。引号内的对白会被切开，这里要的就是句级。 */
export function splitSentences(text: string): string[] {
  return String(text || "")
    .split(/[。！？!?；;…]+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

/**
 * 找一条专名在正文里第一次出现的句子。
 *
 * 用途：世界卡的 content 一直是「原文自动识别：某类专名，出现约 N 次」——
 * 这种卡片注不进提示词也帮不上人，因为读起来什么都没有。挂上原句之后，
 * 它至少是一句作者自己写的设定。
 */
export function findFirstMentionSentence(
  name: string,
  chapters: Array<{ content: string }>,
  maxChars = 120,
): string {
  const n = String(name || "").trim();
  if (!n) return "";
  for (const ch of chapters) {
    for (const s of splitSentences(ch.content)) {
      if (s.includes(n)) return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
    }
  }
  return "";
}

// ────────────────────────────────────────────────────────────────
// 邻域判据
// ────────────────────────────────────────────────────────────────

/** 名字两侧各看几个字。太长就等于整句共现，判据立刻失效。 */
const NEAR = 5;

/** 取这个名字在句子里每一次出现时，左右各 NEAR 个字的窗口 */
function windows(sentence: string, name: string): Array<{ before: string; after: string }> {
  const out: Array<{ before: string; after: string }> = [];
  let i = 0;
  while (i <= sentence.length) {
    const idx = sentence.indexOf(name, i);
    if (idx < 0) break;
    out.push({
      before: sentence.slice(Math.max(0, idx - NEAR), idx),
      after: sentence.slice(idx + name.length, idx + name.length + NEAR),
    });
    i = idx + name.length;
  }
  return out;
}

/** 持有动词：写在名字前面（「握着断水」） */
/**
 * 持有动词：允许「握着 / 提着 / 拿着 / 拔出」这类形态。
 * 真机：只认裸动词时，「沈砚握着断水剑」判不出来——句子里的字是「握着」，
 * 结尾的「着」让整条判据失效，兵器一个都补不上。
 */
const HOLD_BEFORE = /(持|握|提|佩|腰|背|拿|拔|攥|拎|擎|抚|按|托|捧)(着|了|起|在)?$/;
/** 持有动词也可以写在名字后面（「断水剑在手」「妖刀出鞘」） */
const HOLD_AFTER = /^(在手|出鞘|横在|指着|拄着|一挥|一抖)/;

/** 功法只有「运起／催动／施展」这类句式才算真的使出来 */
const TECH_BEFORE = /(运起?|催动?|施展?|使起?|练成?|修成?|学成?)$/;
/** 或者写成「一招某某」 */
const TECH_AFTER = /^(一招|一式|心法|真解|秘录)/;

/** 门派归属：名字前后要能读出「他属于这儿」 */
const SECT_BEFORE = /(拜入|投奔|投了|出身|来自|隶属|师从|加入|归入|出自)$/;
const SECT_AFTER = /^(的)?(弟子|门人|传人|长老|掌门|首徒|亲传|帮众|成员|护法|供奉|堂主|香主|门主)/;

/** 出身：只认「来自／出身」，不认「他去过」 */
const ORIGIN_BEFORE = /(来自|出身|生于|出自|本是|老家$)/;

type Hit = { sentence: string };

/**
 * 一条锚点在「这个人出现的句子」里命中了几处，命中的原句一并带回。
 *
 * `test` 拿窗口自己判断方向——这是整套判据的核心：
 * 光共现不给方向，就是把「他灭了青云门」读成「他是青云门的」。
 */
function anchorHits(
  anchor: GroundAnchor,
  personSentences: string[],
  test: (w: { before: string; after: string }) => boolean,
  otherNames: string[] = [],
): Hit[] {
  const name = anchor.title;
  if (!name) return [];
  const hits: Hit[] = [];
  for (const s of personSentences) {
    const ws = windows(s, name);
    /**
     * 窗口里夹着另一个人名的，不算在他头上（2026-12-12 真机）。
     *
     * 句子是「沈砚握着断水剑站在渡口，等阿棠」——它也包含「阿棠」，
     * 于是判据把「握着断水剑」读成了阿棠的动作，阿棠凭空多了一把兵器。
     * 一个人只能拥有**紧贴自己名字**的那句动作。
     */
    const clean = ws.filter(
      (w) => !otherNames.some((o) => o && o !== name && (w.before.includes(o) || w.after.startsWith(o))),
    );
    if (clean.some((w) => test(w))) hits.push({ sentence: s });
  }
  return hits;
}

const brief = (s: string) => (s.length > 80 ? `${s.slice(0, 80)}…` : s);

/**
 * 把一张人物卡按世界锚点补空字段。
 *
 * 返回的是**新对象**：不改入参，便于调用方决定写不写库。
 */
export function fillSheetFromWorld(
  sheet: SheetLike,
  anchors: WorldAnchors,
  personSentences: string[],
  minSupport = 2,
  /** 这一本里的其他人名：用来判断动作到底挂在谁身上 */
  otherNames: string[] = [],
): { sheet: SheetLike; filled: FilledField[] } {
  const out: SheetLike = { ...sheet };
  const filled: FilledField[] = [];
  // 排他名单里要先去掉他自己：anchorHits 拿到的是**锚点名**，
  // 它没法判断「沈砚」是不是本人，只能由这里先剔干净。
  const selfName = String(sheet.name || "").trim();
  const others = otherNames.filter((n) => n && n !== selfName);

  const isEmpty = (v: unknown) =>
    v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

  // ── 门派：取命中最多的一条（一个人只写一个门派）────────────
  if (isEmpty(out.faction)) {
    const scored = anchors.factions
      .map((a) => ({
        a,
        hits: anchorHits(a, personSentences, (w) => SECT_BEFORE.test(w.before) || SECT_AFTER.test(w.after), others),
      }))
      .filter((x) => x.hits.length >= minSupport)
      .sort((x, y) => y.hits.length - x.hits.length);
    if (scored.length > 0) {
      const best = scored[0];
      out.faction = best.a.title;
      filled.push({ field: "faction", value: best.a.title, basis: brief(best.hits[0].sentence) });
    }
  }

  // ── 功法：最多三条，每条都要「运起／催动」这种句式 ────────────
  if (isEmpty(out.abilities)) {
    const picked: string[] = [];
    let basis = "";
    for (const a of anchors.techniques) {
      const hits = anchorHits(a, personSentences, (w) => TECH_BEFORE.test(w.before) || TECH_AFTER.test(w.after), others);
      if (hits.length >= minSupport) {
        picked.push(a.title);
        if (!basis) basis = brief(hits[0].sentence);
        if (picked.length >= 3) break;
      }
    }
    if (picked.length > 0) {
      out.abilities = picked;
      filled.push({ field: "abilities", value: picked.join("、"), basis });
    }
  }

  // ── 兵器/法宝：需要持有动词，且紧贴着名字 ──────────────────
  if (isEmpty(out.weapons)) {
    const picked: string[] = [];
    let basis = "";
    for (const a of anchors.items) {
      const hits = anchorHits(a, personSentences, (w) => HOLD_BEFORE.test(w.before) || HOLD_AFTER.test(w.after), others);
      if (hits.length >= minSupport) {
        picked.push(a.title);
        if (!basis) basis = brief(hits[0].sentence);
        if (picked.length >= 3) break;
      }
    }
    if (picked.length > 0) {
      out.weapons = picked;
      filled.push({ field: "weapons", value: picked.join("、"), basis });
    }
  }

  // ── 来历：只写「来自某地」，不写生平 ─────────────────────
  if (isEmpty(out.background)) {
    for (const a of anchors.places) {
      const hits = anchorHits(a, personSentences, (w) => ORIGIN_BEFORE.test(w.before), others);
      if (hits.length >= minSupport) {
        out.background = `出身${a.title}`;
        filled.push({ field: "background", value: out.background, basis: brief(hits[0].sentence) });
        break;
      }
    }
  }

  return { sheet: out, filled };
}

/**
 * 主入口：先世界，再人。
 *
 * 顺序不是约定，是代码结构——世界锚点空着就 return，人一个都不碰。
 */
export function groundFillSheets(input: GroundFillInput): GroundFillReport {
  const sheets: Record<string, SheetLike> = { ...input.sheets };
  const filled: Record<string, FilledField[]> = {};
  const order: string[] = ["world"];

  if (!input.anchors || input.anchors.all.length === 0) {
    return { order, sheets, filled, skippedByEmptyWorld: Object.keys(input.sheets) };
  }
  order.push("people");

  // 先把正文切成句子，再为每个人攒「他出现的句子」——一次遍历，不按人重复扫库。
  const allSentences = input.chapters.flatMap((c) => splitSentences(c.content));

  const everyName = Object.keys(sheets).map((k) => String(k || "").trim()).filter(Boolean);
  for (const name of Object.keys(sheets)) {
    const n = String(name || "").trim();
    if (!n) continue;
    const personSentences = allSentences.filter((s) => s.includes(n));
    if (personSentences.length === 0) continue;
    const r = fillSheetFromWorld(sheets[n], input.anchors, personSentences, input.minSupport ?? 2, everyName);
    if (r.filled.length > 0) {
      sheets[n] = r.sheet;
      filled[n] = r.filled;
    }
  }

  return { order, sheets, filled, skippedByEmptyWorld: [] };
}

/**
 * 这个名字是不是某条世界专名的碎片。
 *
 * 真机（2026-12-12）：『青云门的长老说他不该走』被称谓模式 greedy 切成
 * 「云门」+「长老」，于是**「云门」成了一个人**，还被补上了一把「断水剑」——
 * 生成端给了一个不存在的角色，玩家点开当然觉得「解析全是错的」。
 *
 * 判据干净，而且正是「顺序」的又一个收益：世界先立起来，凡是**真名的子串**
 * 就不是独立名字（「云门」是「青云门」的子串；「沈砚」不是任何专名的子串）。
 */
export function isWorldFragmentName(name: string, anchors: WorldAnchors): boolean {
  const n = String(name || "").trim();
  if (n.length < 2) return true;
  return anchors.all.some((t) => t !== n && t.includes(n));
}

/** 世界卡 → 锚点表（只收补人用得上的类别，其余原样留在账本里） */
export function buildWorldAnchors(
  cards: Array<{ title: string; category: string; content?: string }>,
): WorldAnchors {
  const pick = (cats: string[], category: AnchorCategory) =>
    cards
      .filter((c) => cats.includes(String(c.category)) && String(c.title || "").trim())
      .map<GroundAnchor>((c) => ({
        title: String(c.title).trim(),
        category,
        evidence: c.content ? String(c.content).slice(0, 200) : undefined,
      }));

  const places = pick(["geography"], "geography");
  const factions = pick(["faction", "public_system"], "faction");
  const techniques = pick(["technique", "magic_system", "fate_system"], "technique");
  const items = pick(["item", "creature", "currency"], "item");

  // 长名在前：避免「青云」先命中、把「青云门」切碎
  const all = [...new Set([...places, ...factions, ...techniques, ...items].map((a) => a.title))].sort(
    (a, b) => b.length - a.length,
  );

  return { places, factions, techniques, items, all };
}

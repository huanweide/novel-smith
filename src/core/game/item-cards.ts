/**
 * 物品词条（2026-11-30）。
 *
 * 用户口径（两段，第二段是补刀）：
 *   ① 「物品（包括物品栏和物品卡中显示，也类似角色卡的 ai 生图后端预设）……
 *      关键物品需要 LLM 自行预设，比如曹操有一把神锋剑……一开始没见到，因此没有介绍外观，
 *      当然外观可以革新，用填表来更新状态……神剑覆盖这个小剑词条和外貌词条……
 *      所以有跟踪功能，检索的时候不能换个名字或者就是他却不认识」
 *   ② 「LLM 有自己默认会去补充外形信息，比如曹操把神剑拿出，众人惊叹，
 *      可能有一定外貌，LLM 根据上下文等信息，自我填充清楚，**不需要根据语义**，
 *      也是可设置默认生图」
 *
 * 三条由此确定的判据：
 *   · **外观由 LLM 填**，不走语义抽取那一套。一次轻调用同时干三件事：
 *     值不值得建词条 / 长什么样 / 要不要自动生图。代码不做动词与物名词表枚举。
 *   · **代码只做廉价硬闸**（零成本、必挡）：指代（他的剑）、泛称（一把刀）、
 *     消耗品与货币（药、干粮、铜钱）。这些挡掉，剩下的才值得花一次调用。
 *   · **同一件东西只能有一条**：`itemId` 是身份线。名字变了（裹布的剑 → 神剑），
 *     旧名进 `aliases`，词条与外觀**就地覆盖**，`avatarVersion + 1` 让旧图作废。
 *     检索同时认 title / aliases / keys——换名不失忆。
 */

import type { SagaWorldCard } from "./narrative/types";

/** 外观五要素。字段可空——先建词条、外观后补是常态（用户：「一开始没见到，因此没有介绍外观」） */
export interface ItemAppearance {
  /** 形制：三尺长剑 / 短匕 / 令牌 */
  form?: string;
  /** 材质：玄铁 / 桃木 / 骨 */
  material?: string;
  /** 颜色与光感：暗红刀身，出鞘泛霜 */
  look?: string;
  /** 纹样、铭刻、缺口 */
  marks?: string;
  /** 当前状态：裹着布 / 崭新 / 残缺 / 已开锋 */
  state?: string;
}

const APPEARANCE_MAX = 40;

function clamp(v: unknown, max = APPEARANCE_MAX): string {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  return s.slice(0, max);
}

export function normalizeAppearance(raw: unknown): ItemAppearance {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: ItemAppearance = {};
  for (const k of ["form", "material", "look", "marks", "state"] as const) {
    const v = clamp(o[k]);
    if (v) out[k] = v;
  }
  return out;
}

/** 外观有没有内容（决定"要不要为它画一张"：没有外观就别画空气） */
export function hasAppearance(a: ItemAppearance | undefined | null): boolean {
  if (!a) return false;
  return !!(a.form || a.material || a.look || a.marks || a.state);
}

/**
 * 外观拼成一句话（给提示词注入用）。
 *
 * 只给「这件东西现在什么样」，不给来历与用处——那些在 content 里，
 * 每次注入全带上会把正文预算吃光（本项目在势力卡上踩过：注入只读前 150 字）。
 */
export function describeAppearance(a: ItemAppearance | undefined | null): string {
  if (!a) return "";
  const parts = [a.form, a.material, a.look, a.marks, a.state].filter(Boolean) as string[];
  return parts.join("，");
}

// ── 廉价硬闸：不花任何调用就能挡掉的 ────────────────────────────────

/**
 * 指代与泛称（用户：「李红握着他的剑……但最好不需要在这个单剑建立词条-怕乱」）。
 *
 * 判据是"这不是一个专名"：
 *   · 带所属代词：他的剑 / 她的佩刀 / 我的剑 / 你的刀
 *   · 带指示代词：那把剑 / 这把刀 / 那只铃
 *   · 数量词开头：一把剑 / 两把刀 / 一枚印
 *   · 纯类别名：剑 / 刀 / 弓 / 药
 * 这些**永远不建词条**。引擎知道它指谁的东西（按 owner 查背包），不需要词条。
 */
const REFERENCE_PATTERNS: RegExp[] = [
  /^(他|她|它|你|我|俺|咱)(的|那把|这把|那柄|这柄|那只|这只)/,
  /^(那|这)(把|柄|只|枚|件|张|块|根|条|副|套|口)/,
  /^[一两二三四五六七八九十几数半][把柄只枚件张块根条副套口]/,
  /^(一|某|那|这)?(把|柄)?(剑|刀|弓|枪|棍|鞭|印|符|丹|药|牌|令|镜|珠|扇|琴|笛|盏|钟)$/,
];

/** 消耗品与货币：只记背包，永不建词条（用户：「一份账单，一把刀，没必要」） */
const MUNDANE = /(药|丹|散|膏|丸|干粮|干肉|饼|馒头|饭|水|酒|茶|汤|银两|铜钱|银子|金子|铜板|碎银|火折|火折子|绳子|绳索|地图|账单|信纸|笔|墨|纸|蜡烛|灯油|布匹|麻袋)$/;

/**
 * 能不能进"值得花一次 LLM 判定"的候选池。
 *
 * 注意：**这里只是候选闸，不是最终决定**。过了它也不一定建词条——
 * 最终由 LLM 判「值不值得」，因为「神锋剑」和「一把好刀」的区别代码判不出来。
 */
export function isItemCandidate(name: string): { ok: boolean; reason?: string } {
  const n = String(name || "").trim();
  if (n.length < 2) return { ok: false, reason: "too_short" };
  if (n.length > 20) return { ok: false, reason: "too_long" };
  if (REFERENCE_PATTERNS.some((re) => re.test(n))) return { ok: false, reason: "reference" };
  if (MUNDANE.test(n)) return { ok: false, reason: "mundane" };
  return { ok: true };
}

/**
 * 建卡判定的提示词（一次调用，三件事一起做）。
 *
 * 为什么不拆成三次：拆了要花三次钱、三次延迟，而且三次的判断会互相打架。
 * 一次让模型同时回答「该不该建 / 长什么样 / 是不是关键」，它在同一段上下文里想，结论才自洽。
 */
export function buildItemCardPrompt(input: {
  name: string;
  owner?: string;
  /** 这件东西在正文里出现过的原句（最近几条，不摘要） */
  evidence?: string;
  /** 世界基调，避免画出一个和世界不搭的东西 */
  synopsis?: string;
  /**
   * 当前**已有的物品词条名**（2026-11-30 真机补的）。
   *
   * 不给这份清单，模型永远填不出 REPLACES——它不知道「裹布的长剑」存在，
   * 于是「露出真容」被当成一件新东西，于是多出一条重复卡。
   * 这是"改名覆盖"能不能成立的前提，不是可选项。
   */
  existing?: string[];
}): string {
  const pool = (input.existing || [])
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .slice(-12);
  return `你是这部小说的道具记录员。玩家刚得到了「${input.name}」${input.owner && input.owner !== "主角" ? `（现在在${input.owner}手里）` : ""}。

正文里关于它的句子：
${input.evidence || "（正文没有专门描写它）"}

${input.synopsis ? `世界基调：${input.synopsis.slice(0, 200)}\n` : ""}${
    pool.length
      ? `已经记过的物品词条（如果这件东西就是其中之一换了名字、露出真容、或者被认出来了，REPLACES 就写它的名字）：\n${pool
          .map((t) => `  · ${t}`)
          .join("\n")}\n`
      : ""
  }
回答五行，不要解释、不要分点、不要引号：

WORTH|YES 或 NO —— 这件东西值不值得单独建一条词条。
  值得：有专名、有来历、有异能、是任务目标、或被反复提及、或有人为它惊叹争夺。
  不值得：随手拿的杂物、只用一次的消耗品、只是"一把刀"这种泛称。

APPEARANCE|形制|材质|颜色与光感|纹样铭刻|当前状态
  按上下文推断它长什么样，每一项 2–12 字，用 | 分隔。
  正文没描写的，按世界基调与它的名字合理补全——**但不要编出与它身份冲突的东西**。
  实在推不出的项留空（两个竖线之间什么都不写）。

VITAL|YES 或 NO —— 是不是关键物品（有异能 / 是任务目标 / 会升级 / 会决定剧情）。
  关键物品会自动画一张外观图；普通物品等玩家自己点。

REPLACES|旧词条名 —— **只有在"这件东西就是你之前记过的另一件"时才写**。
  例：原来记成「裹布的长剑」，现在布裂开露出真容叫「风龙剑」→ 这里写「裹布的长剑」。
  这样它会覆盖旧词条与旧外观，而不是多出一条。
  不是同一件（比如李红也有一把剑）→ 留空。判断不了也留空。

CONTENT|一句话说清它是什么（20–40 字，写用途与来历，不写外观）

AURA|一句话气运与禁忌（如“不可丢弃，持有者难破境”，无特殊气运就留空）

EFFECT|atk:+N（仅有明确战力增幅时写正整数，否则留空）`;
}

export interface ParsedItemCard {
  worth: boolean;
  appearance: ItemAppearance;
  vital: boolean;
  content: string;
  /**
   * 这件东西"原来叫什么"（2026-11-30）。
   *
   * 改名靠字符串永远对不上：「裹布的长剑」和「风龙剑」没有任何字面关系，
   * 只有读过"布裂开露出真容"的人才知道是同一件——所以让 LLM 自己说。
   * 留空＝不覆盖任何旧词条。
   */
  replaces: string;
  /** 第 6 期：气运与禁忌 */
  aura?: string;
  /** 第 6 期：绑定/不可丢弃标记 */
  bound?: string;
  /** 第 6 期：机械战力增幅 */
  effectAtk?: number;
}

export function parseItemCardAnswer(raw: string): ParsedItemCard {
  const text = String(raw || "");
  const line = (tag: string) => {
    const m = new RegExp(`^\\s*${tag}\\s*[|｜](.*)$`, "im").exec(text);
    return m ? m[1].trim() : "";
  };

  const worth = /^(yes|是|值得|要)/i.test(line("WORTH")) && !/^(no|否|不)/i.test(line("WORTH"));

  const ap = line("APPEARANCE");
  const cells = ap.split(/[|｜]/).map((s) => s.trim());
  const appearance = normalizeAppearance({
    form: cells[0],
    material: cells[1],
    look: cells[2],
    marks: cells[3],
    state: cells[4],
  });

  const vital = /^(yes|是|关键)/i.test(line("VITAL"));

  const content = line("CONTENT").replace(/^["「]|["」]$/g, "").slice(0, 120);
  const replaces = line("REPLACES").replace(/^["「]|["」]$/g, "").replace(/^(无|留空|空|-|—|none)$/i, "").trim();
  const rawAura = line("AURA").replace(/^["「]|["」]$/g, "").replace(/^(无|留空|空|-|—|none)$/i, "").slice(0, 80).trim();
  const bound = /(不可丢弃|无法丢弃|无法舍弃|不可舍弃|绑定)/.test(rawAura) ? "不可丢弃" : "";
  const rawEffect = line("EFFECT");
  const atkM = /atk\s*[:：=]?\s*\+?\s*(\d+)/i.exec(rawEffect);
  const effectAtk = atkM ? Math.min(50, Math.max(1, Number(atkM[1]))) : undefined;

  return {
    worth,
    appearance,
    vital,
    content,
    replaces,
    ...(rawAura ? { aura: rawAura } : {}),
    ...(bound ? { bound } : {}),
    ...(effectAtk ? { effectAtk } : {}),
  };
}

/**
 * 从正文里挑出提到这件东西的句子（给 LLM 补外观当证据，2026-11-30）。
 *
 * 不摘要、不改写——用户要的是「LLM 根据上下文自我填充」，
 * 原句进去它才看得出「众人惊叹」这种信号；摘要会把这个信号压没。
 */
export function itemEvidenceOf(narrative: string, name: string): string {
  const text = String(narrative || "");
  const n = String(name || "").trim();
  if (!text) return "";
  const sentences = text
    .split(/(?<=[。！？!?\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!n) return sentences.slice(-3).join("\n");
  const hit = sentences.filter((s) => s.includes(n));
  // 名字没原样出现（用了简称或指代）：给最后三句，让模型自己判断是不是在说它
  return (hit.length ? hit.slice(-4) : sentences.slice(-3)).join("\n");
}

/**
 * 正文里有没有"成交"这一笔（2026-11-30 真跑抓到）。
 *
 * 现场：玩家说「用二十文买下老黄那柄裹着旧布的长刀」，正文写了老黄伸手接钱、
 * 从船舱暗格取出包袱递过来——**事情已经成了**。但这一轮没有对抗，
 * 判定层给的是 `undecided`，于是 `itemSettlementAllowed` 把 `IC|gain` 整条挡掉：
 * 正文里有这把刀，背包里没有，物品词条也就建不起来（清单空 → 语义层抽不出物品变化）。
 *
 * 闸门本身是对的：「手刚伸过去就被喝止」不能变成「已经到手」。
 * 但它只该挡**被拦下**的情况。判据按用户口径走——**正文即事实**：
 * 正文里出现成交词，事情就算成。
 *
 * 这是防呆闸，不是行为枚举：认的是"钱货两清"这类完成态，不是"买/偷/抢"这些动作。
 */
const HANDOVER_DONE =
  /(买下|买来|买回|成交|付了钱|付过钱|钱货两清|收了钱|收下|接过|接住|塞进|揣进|揣入|装进|收入袖|收入怀中|递给|递到|交给|给了他|给了她|抢到|夺下|夺过来|拿到手|到了手里|别在腰|背在背上|提在手里)/;

export function handoverLooksDone(narrative: string, name: string): boolean {
  const text = String(narrative || "");
  if (!text) return false;
  const sentences = text.split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter(Boolean);
  const n = String(name || "").trim();
  // 先只看点名的那几句——模型常用简称，点不到才退回全文
  const named = n ? sentences.filter((s) => s.includes(n)) : [];
  return (named.length ? named : sentences).some((s) => HANDOVER_DONE.test(s));
}

/** 物品卡 id：确定性（同名同归属反复获得不会变成两张） */export function itemCardId(name: string, owner?: string): string {
  const s = `item:${String(owner || "主角")}:${String(name || "").trim()}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `wc_item_${(h >>> 0).toString(36)}`;
}

export interface ItemUpsertInput {
  name: string;
  owner?: string;
  content?: string;
  appearance?: ItemAppearance;
  vital?: boolean;
  /** 这件东西原来叫什么（LLM 给的 REPLACES）。有它就按旧名找到那条，就地覆盖 */
  replaces?: string;
  round: number;
  /** 第 6 期：气运与禁忌 */
  aura?: string;
  /** 第 6 期：传闻物品理解加深时追加 content（默认 false 不破坏存量行为） */
  appendDetail?: boolean;
}

/**
 * 把一件东西写进卡堆：**同一件只能有一条**。
 *
 * 三种情况，对应三种语义（用户只说了最关键的第三种）：
 *   ① 全新 → 建卡，itemId 定下，名进 keys；
 *   ② 同名再遇 → 只补空缺（外观/正文有就留，没有才填），不覆盖玩家读过的内容；
 *   ③ **改名升级**（裹布的剑 → 神剑）→ 旧名进 `aliases`，title 换新，
 *      外观与正文**就地覆盖**，`avatarVersion + 1` 让旧图作废。
 *
 * ③ 是「神剑覆盖小剑词条」那条要求的落点。判据：`itemId` 相同，或名字能对上
 * 已有的 title / alias。三条都不中才会新建——所以不会因为改个名就多出一条。
 */
export function upsertItemCard(
  cards: SagaWorldCard[],
  input: ItemUpsertInput
): { cards: SagaWorldCard[]; action: "created" | "merged" | "upgraded"; card: SagaWorldCard } {
  const base = Array.isArray(cards) ? [...cards] : [];
  const name = String(input.name || "").trim();
  const owner = String(input.owner || "主角").trim() || "主角";

  const id = itemCardId(name, owner);
  const replaceName = String(input.replaces || "").trim();
  /**
   * 找"同一件东西"的顺序，从硬到软：
   *   ① `itemId` 相同（or id 相同）——同一归属下同名，身份线直接对上；
   *   ② **`replaces` 命中旧名**——这是改名的唯一通路：
   *      「裹布的长剑」与「风龙剑」字面上毫无关系，只有 LLM 能告诉我们它俩是同一件；
   *   ③ 标题同名**且**归属一致（`itemId` 为空或是同一个）——
   *      防止"主角的短刀"和"李红的短刀"被并成一条；
   *   ④ 别名命中（之前改过名，这次又叫回旧名）。
   */
  const matched = base.find((c) => {
    if (!c || c.category !== "item") return false;
    if (c.id === id || c.itemId === id) return true;
    const t = String(c.title || "").trim();
    if (replaceName && (t === replaceName || (c.aliases || []).some((a) => String(a).trim() === replaceName))) {
      return true;
    }
    if (t === name && (!c.itemId || c.itemId === id)) return true;
    return (c.aliases || []).some((a) => String(a).trim() === name);
  });
  /**
   * 自动物品登记可以让**物品系统自己建的卡**改名升级，但不能把作者导入的
   * 世界设定、实体卡或玩家手建卡顶替成另一件东西。
   *
   * 实测事故：导入卡「旧约残方」的 keys 里有“残方/旧约/玉佩”，模型把新出现的
   * 「陶瓶」误判成它的新名字并回了 REPLACES。旧逻辑就地改名、覆盖正文，
   * “另一半在苏晚晴手里”的原始设定就此从可检索账本消失，后续正文立刻矛盾。
   * 同名再遇仍可补空；名字不同则另建物品卡，原设定一个字不动。
   */
  const isLegacyItemCard = !!matched && (
    matched.source === "item"
    // normalizeWorldCard 可能把早期无 source 的物品卡补成 entity；
    // 只有带物品身份线/确定性 wc_item_ id 的才按旧物品卡处理。
    // 玩家手建与作者导入始终排除，即使它们的 id 碰巧是 wc_item_ 形式。
    || ((!matched.source || matched.source === "entity")
      && (String(matched.itemId || "").startsWith("wc_item_")
        || (String(matched.id || "").startsWith("wc_item_") && !matched.id.startsWith("wc_import_"))))
  );
  const match = matched && !isLegacyItemCard && String(matched.title || "").trim() !== name
    ? undefined
    : matched;

  const aura = String(input.aura || "").trim().slice(0, 80);
  const rawContent = String(input.content || "").trim();
  const content = aura && rawContent && !rawContent.includes(aura)
    ? `${rawContent}（${aura}）`
    : aura && !rawContent
      ? aura
      : rawContent;
  const appearance = normalizeAppearance(input.appearance);
  const hasNewLook = hasAppearance(appearance);

  if (!match) {
    const card: SagaWorldCard = {
      id,
      title: name,
      category: "item",
      keys: [name],
      content: content || "",
      depth: 3, // 触发式：正文提到才注入，同自动登记的世界卡
      enabled: true,
      reviewStatus: "approved",
      createdRound: input.round,
      source: "item",
      itemId: id,
      aliases: [],
      appearance,
      ...(input.vital !== undefined ? { vital: input.vital } : {}),
      ...(aura ? { aura } : {}),
      avatarVersion: 0,
    };
    return { cards: [...base, card], action: "created", card };
  }

  const renamed = String(match.title || "").trim() !== name;
  /**
   * 改名：旧名进别名（去重、保留最近 6 个）。
   * 这是「检索的时候不能换个名字或者就是他却不认识」的落点——
   * 旧名留下来，玩家点旧名一样能翻到这一条。
   */
  const aliases = Array.from(
    new Set([...(match.aliases || []), String(match.title || "").trim(), ...(renamed ? [] : [])].filter(Boolean))
  ).filter((a) => a !== name).slice(-6);

  const mergedAppearance = hasNewLook ? appearance : normalizeAppearance(match.appearance);
  /**
   * 正文：改名时覆盖（这是"露出真容"的新说明），同名时只补空缺。
   * 覆盖是用户要的：神剑的说明该顶掉「一把裹着布的剑」。
   */
  const baseContent = renamed
    ? (content || match.content)
    : input.appendDetail && content && match.content && !match.content.includes(content)
      ? `${match.content}；${content}`
      : (match.content || content);
  const nextAura = aura || match.aura || "";
  const nextContent = nextAura && baseContent && !baseContent.includes(nextAura)
    ? `${baseContent}（${nextAura}）`
    : baseContent;

  const card: SagaWorldCard = {
    ...match,
    title: name,
    keys: Array.from(new Set([...(match.keys || []), name, ...aliases])).slice(0, 8),
    content: nextContent,
    appearance: mergedAppearance,
    ...(input.vital !== undefined ? { vital: input.vital } : {}),
    ...(nextAura ? { aura: nextAura } : {}),
    itemId: match.itemId || match.id,
    aliases,
    // 改名或换了外观 → 旧图不再代表它，版本 +1（前端据此失效缓存）
    avatarVersion:
      renamed || (hasNewLook && JSON.stringify(mergedAppearance) !== JSON.stringify(match.appearance || {}))
        ? Number(match.avatarVersion || 0) + 1
        : Number(match.avatarVersion || 0),
  };

  return {
    cards: base.map((c) => (c.id === match.id ? card : c)),
    action: renamed ? "upgraded" : "merged",
    card,
  };
}

/**
 * 物品生图提示词（复用角色那套调用，不新增依赖）。
 *
 * 和人物立绘的差别只有一条：**没有人物**。物品要的是静物特写，
 * 混进一个人物会让画面变成"某人拿着剑"，而玩家想看清的是剑本身。
 */
export function composeItemPrompt(
  card: { title?: string; appearance?: ItemAppearance; content?: string },
  synopsis?: string
): string {
  /**
   * 外观为空时的回退：只取正文**前 40 字**。
   *
   * 真机踩到：整段 content 塞进去（含"每次使用需消耗刀魂力量"这种规则描述），
   * 画出来的东西会开始带剧情。外观是"看起来什么样"，不是"它有什么用"。
   */
  const look = describeAppearance(card.appearance) || (card.content || "").replace(/\s+/g, "").slice(0, 40);
  const world = (synopsis || "").replace(/\s+/g, "").slice(0, 60);
  return [
    `中式古风器物特写：${String(card.title || "一件器物")}`,
    look ? `外观：${look}` : "形制按名字推断",
    world ? `世界基调：${world}` : "",
    "静物，无人物，纯色暗背景，柔光，突出材质与纹样，画面干净",
  ]
    .filter(Boolean)
    .join("。");
}

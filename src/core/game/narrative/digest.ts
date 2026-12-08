/**
 * 章纲 / 长期记忆（2026-11-30）。
 *
 * 用户原话：
 *   「每次 LLM 生成完 LLM 总结提取 1. 实时语义 2. 填写表 获取信息，比如地图变了、
 *    势力变了、新势力、新变化就填表，**填表没有的，总结章纲，每章长期记忆就有了**」
 *
 * 所以这套东西分两层：
 *   · 表（`semantic.ts`）——有格子可填的：地点状态、人物卡、物品
 *   · 章纲（这里）——**表格子装不下的**：人心、风向、谁欠谁、什么还没兑现
 *
 * 三条纪律（用户 2026-11-30，动这块之前先读）：
 *   ① **删除长期记忆不解释** → 这里只增不删：已有章纲不许被新总结覆盖成更短的
 *   ② **接续原则** → 写下一章时全量注入，最后一条就是"上一章收在"
 *   ③ **长期记忆最高权重** → 放提示词最前面，措辞是"已经发生的事实"，不是参考
 */

export interface ChapterDigestInput {
  index: number;
  title: string;
  content: string;
  /**
   * 表里装不下的那几条（来自 `extensions.overflow`）。
   *
   * 语义层抽取时就已经认出来了，只是没地方落。不把它们交给这里，
   * 用户那句「填表没有的，总结章纲」就是空话——抽取交出了，没人接。
   * 只给「谁 · 哪方面 · 之后」，证据留在正文里让模型自己读。
   */
  overflow?: Array<{ who: string; field: string; to: string }>;
  /**
   * 表里已经记了的内容（`describeKnownState` 生成的几行）。
   * 给出来模型才知道"哪些不用再写"——不给，它只能把状态再复述一遍。
   */
  knownState?: string;
  /** 本章值得记的传音/聊天要事（第 1 期过章提炼） */
  chatHighlights?: string[];
}

/** 一章正文短到这个数就没必要总结：开局第一章常常只有几百字 */
export const DIGEST_MIN_CONTENT = 300;

/** 章纲字数上限：超过就不是"台账"了，是第二遍正文 */
export const DIGEST_MAX_CHARS = 900;

/**
 * 压缩门槛（2026-11-30 用户：「压缩章纲，保住有用的记忆信息即可」）。
 *
 * 为什么要代码闸：提示词里写着「150–300 字」，真机交上来 777 字——
 * 跟「不许照抄」是同一类事，**质量要求只能靠检测兜底**。
 * 但压缩不能只是砍字：砍掉一句「崩口里嵌着东西」，下一章就永远接不上。
 * 所以这一档的判据不是字数，是**原版里的专名一个都不能少**。
 */
export const DIGEST_SOFT_MAX = 380;

/** 压到哪儿算达标：150–300 的中段，留一点余量给专名 */
export const DIGEST_COMPACT_TARGET = 280;

/** 压到这个以下说明砍过头了：有料的纪要不该只剩几十字 */
export const DIGEST_COMPACT_FLOOR = 90;

/**
 * 压缩后的硬上限。超过它算「没压到位」，退回重压一次。
 *
 * 真机证据（2026-11-30）：一章 566 字压到 417 字，长度掉了 26%、专名也在，
 * 按旧判据算过关——但 417 字里还在写「他跨上电动车，拧动油门」这种过程，
 * 只是正文的缩短版。判据里必须有「够不够短」，否则压一半也算交差。
 */
export const DIGEST_COMPACT_CEIL = DIGEST_COMPACT_TARGET + 100;

/**
 * 把「表里已经记了什么」写成几行给人看的话（2026-11-30 晚）。
 *
 * 为什么必须给：真机里新提示词写着「表格已经记了的不要再写」，模型照样写了
 * 「买下锈铁条」「二十文」「设卡」——它**不知道表里到底记了哪几条**，
 * 只能保守地全写一遍。要求它别重复，就得把账本摊开给它看。
 *
 * 只写「值得提醒」的：地点状态、人物所在与生死、物品外观、势力处境。
 * 没有的类别不写（不许出现"（无）"这种占位——模型会以为那里真有个空表）。
 */
export function describeKnownState(input: {
  places?: Record<string, { brief?: string; round?: number }> | null;
  sheets?: Record<string, any> | null;
  cards?: Array<{ title?: unknown; category?: unknown; content?: unknown; appearance?: any }> | null;
}): string {
  const lines: string[] = [];

  for (const [name, st] of Object.entries(input.places || {})) {
    const brief = String(st?.brief || "").trim();
    if (brief) lines.push(`- 地点「${name}」：${brief}${st?.round ? `（第 ${st.round} 轮起）` : ""}`);
  }

  for (const [name, sheet] of Object.entries(input.sheets || {})) {
    const status = (sheet as any)?.status || {};
    const bits: string[] = [];
    if (status.location) bits.push(`在 ${status.location}`);
    if ((sheet as any)?.dead === true) bits.push("已死");
    else if (status.health) bits.push(`状态 ${status.health}`);
    if (bits.length) lines.push(`- 人物「${name}」：${bits.join("；")}`);
  }

  for (const card of input.cards || []) {
    const title = String(card?.title || "").trim();
    if (!title) continue;
    const cat = String(card?.category || "");
    if (cat === "item") {
      const a = card?.appearance || {};
      const look = [a.form, a.material, a.look, a.marks, a.state]
        .map((x: unknown) => String(x || "").trim())
        .filter(Boolean)
        .join(" / ");
      if (look) lines.push(`- 物品「${title}」：${look}`);
    } else if (cat === "faction") {
      const brief = String(card?.content || "").replace(/\s+/g, "").slice(0, 100);
      if (brief) lines.push(`- 势力「${title}」：${brief}`);
    }
  }

  return lines.slice(0, 40).join("\n");
}

export function buildDigestPrompt(input: ChapterDigestInput, opts: { strict?: boolean } = {}): string {
  const overflow = (input.overflow || []).filter((x) => x?.who && x?.to);
  /**
   * 把表外变更原样列出来，但不许它取代正文：
   * 这些是抽取器读到、四个容器都放不下的东西，模型在写纪要时最容易漏——
   * 漏了就等于那句正文从没发生过。
   */
  const overflowSection = overflow.length
    ? [

        "## 这几条装不进表，必须写进纪要（抽取时已确认，别漏）",
        ...overflow.slice(0, 16).map((x) => `- ${x.who}${x.field ? `·${x.field}` : ""}：${x.to}`),
        "",
        '这几条只说明"发生了什么"，怎么落到这一章里由你按正文写，不许写成清单。',
      ].join("\n")
    : "";

  /**
   * 「表里已记」那一段（2026-11-30 晚）。
   *
   * **有表才敢让模型别写状态**；表是空的时候反过来——它不写就没人记。
   * 真机：独立本的表还是空的，模型照着"别重复"写，结果「买下锈铁条」两边都没落下。
   * 要求它别重复，就得把账本摊开；账本是空的，就不能要求。
   */
  const stateRule = input.knownState
    ? [
        "## 表格已经记了的，不要再写",
        "",
        "系统每轮还会单独抽「状态」写进表：谁在哪、谁死了、东西归谁、哪个地方成了什么样、物品长什么样。",
        "这些一律以表格为准。你在纪要里再复述一遍，等于给下一章留两个版本，而且你那份永远先过期：",
        "",
        "- ✗「他花二十文买下那柄锈铁条」→ 表里有（物品词条 + 背包）",
        "- ✗「镇武司在渡口设卡」→ 表里有（地点状态）",
        "- ✗「那把刀断了」→ 表里有（物品外观·状态）",
        "- ✓「老黄两次躲开刀的事，眼神不对」→ 表里没有，只有这里能记",
        "- ✓「他认定掌事护着他——这份安心是假的」→ 同上",
        "",
        "人做了什么可以写（那是因果的载体），但**做完之后世界变成什么样，交给表**。",
        "",
        "## 这一章的表里已经有了下面这些（一个字都不要重复）",
        input.knownState,
      ].join("\n")
    : [
        "## 这一章的表还是空的（重要）",
        "",
        "这一局还没抽出任何状态。也就是说，「谁在哪、什么东西归了谁、哪个地方变成了什么样」",
        "**现在只有你能记**——你不写，下一章就不知道。",
        "所以这一章要把状态写清楚，只是别铺陈过程：一句话一件事。",
      ].join("\n");

  const strictRule = opts.strict
    ? [
        "",
        "8. **上一版直接把正文抄了一段，已作废。** 这一次：全文不许出现正文中的任何一个完整句子；",
        '   只写"发生了什么变化"，不写景、不写对话、不写动作过程。',
      ].join("\n")
    : "";

  const chatSection = (input.chatHighlights || []).length
    ? [
        "## 本章传音/私聊要事（在纪要末尾用一句「【传音要事】…」带过即可，不超过 80 字）",
        ...(input.chatHighlights || []).slice(0, 12).map((s) => `- ${s}`),
      ].join("\n")
    : "";

  return [
    "你是这部小说的记录员。把这一章完整读一遍，写一份「这一章发生了什么」。",
    "",
    "这不是文采摘要，也不是状态的备份——是**只有这里才记得下来的东西**：",
    ...(chatSection ? ["", chatSection] : []),
    "- 谁为了什么做了什么（动机与因果，表格装不下）",
    "- 谁对谁起了疑、谁信了谁、哪句话没应、哪份好意是假的",
    "- 留下哪些还没收的线（谁欠谁、谁在找谁、什么还没兑现）",
    "",
    stateRule,
    "",
    "## 规矩",
    "0. **不许照抄正文**。这是最容易犯的错：把开头几百字原样搬过来，看起来像摘要，其实一个字都没总结。",
    "   判据：除了专名（人名/地名/物名），**连抄不许超过 8 个字**。要换成人话、换个说法。",
    "1. 只写正文里**确实发生**的，不推测后文，不评价写得好不好。",
    "2. **表里记不下的也要写**：人的心态转变、城里人开始不信官府、两个人之间隔了一层——",
    "   这些没有字段可填，就靠你记在这里。这是唯一会记住它们的地方。",
    "3. **150–300 字**，按时间顺序，不要小标题、不要分点符号。超过 300 字基本就是在复述正文，压回去。",
    '   写法参照（这是"纪要"，不是"正文"）：',
    "   ✓「沈观澜在临江渡下船，从老黄手里买下一柄裹布长刀。老黄两次躲开刀的事，眼神不对。",
    "     镇武司巡丁在渡口设卡，他绕栈桥西头上岸。当夜他宿在城墙根的旧更房，发现写着「北」的粗纸。」",
    '   ✗「水是浑的，天也是浑的。临江渡口的老栈桥伸进江里……」← 这是抄正文，作废。',
    "4. 专名照抄（人名、地名、物名），不要替换成「某人」「那个地方」。",
    "5. **最后必须有一段「留下的线」**，格式写：**留下的线**：（内容），一条一句、用分号隔开。",
    "   这一局里还没兑现的事——谁在找谁、什么东西还没交出来、什么话还没应、谁存着疑心。",
    "   它只记在这里，别的地方没有，所以**不许省**；实在一条都没有就写「**留下的线**：无」。",
    "6. **了结了的线要报收口**：这一章把之前某条线兑现了，就在同一段里加一句",
    "   `已了：<那条线的原话>`。不写这句，那条线会一直挂在后面每一章的提示词里当噪声——",
    "   写了才算真了结。这一章没有收口的就不写。",
    "7. 只输出摘要本身，前后不要任何说明、不要标记行。",
  ].join("\n") + strictRule + `

## 要总结的这一章
第 ${input.index} 章 · ${input.title}

${input.content}${overflowSection}`;
}

/**
 * 该不该写。
 *
 * 「只增不删」在这里落成两条硬规则：
 *   · 正文太短不写（没东西可总结，硬写会编）
 *   · **已经有章纲就不再自动覆盖**——玩家读过的那份就是那份。
 *     想重写走人工入口，不让一次失败的总结把它换成一百字。
 *     （回滚/重写章节后正文变短，这条正好挡住"用短正文冲掉详细章纲"。）
 */
export function shouldWriteDigest(input: { content: string; existing?: string }): {
  yes: boolean;
  reason?: "too_short" | "kept";
} {
  const body = String(input.content || "").trim();
  if (body.length < DIGEST_MIN_CONTENT) return { yes: false, reason: "too_short" };
  const old = String(input.existing || "").trim();
  if (old.length >= 120) return { yes: false, reason: "kept" };
  return { yes: true };
}

/** 清理模型返回：去掉代码块与标记前缀，但**不丢内容**（前缀砍掉、字留下） */
export function cleanDigest(raw: string): string {
  const lines = String(raw || "")
    .replace(/```[a-z]*\n?/gi, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    // 模型爱加 "摘要：" / "DIGEST|" 这类前缀。去掉前缀、留下内容——
    // 整行丢掉就等于把总结本身吃了（2026-11-30 写测试时踩到）
    .map((l) => l.replace(/^(DIGEST|摘要|章纲)\s*[|｜:：]\s*/, ""))
    .filter(Boolean);
  /**
   * 首行如果是「**纪要（压缩版）**」「## 章纲」这种自述抬头，删掉（2026-11-30）。
   * 它不是内容，但会跟着章纲一起注入下一章，模型会照着学——很快就满篇是标题。
   * 只认首行、只认整行都是标题、且很短，避免误删正文里的加粗小标题。
   */
  if (lines.length > 1) {
    const head = lines[0];
    const isHeadline =
      /^\*\*[^*\n]{1,16}\*\*$/.test(head) || /^#{1,3}\s*[^\n]{1,16}$/.test(head);
    if (isHeadline) lines.shift();
  }
  const text = lines.join("\n").trim();
  if (text.length <= DIGEST_MAX_CHARS) return text;
  // 超长按句号砍到上限，别把一句话砍成一半
  const cut = text.slice(0, DIGEST_MAX_CHARS);
  const lastStop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
  return (lastStop > DIGEST_MAX_CHARS * 0.6 ? cut.slice(0, lastStop + 1) : cut).trim();
}

/**
 * 这段"纪要"是不是抄了正文（2026-11-30 真跑抓到）。
 *
 * 现场：第 1 章正文 4903 字，章纲 890 字——把章纲切成 12 字一段，
 * **74 段全部能在正文里原样找到（100%）**。所谓长期记忆，其实是正文开头的复述。
 * 后果不是"写得不好看"：下一章注入的是一段正文，等于没有总结，还白吃 token。
 *
 * 判据只看一件事：有没有原样搬运。12 字在中文里已经很有区分度，
 * 一半以上的片段能在正文里找到 → 判抄。专有名词不影响判定（占比很低）。
 *
 * 为什么必须是代码闸：提示词里写"不许照抄"它照样抄——这类质量要求只能靠检测兜底。
 */
export function looksCopied(digest: string, content: string, ratio = 0.5): boolean {
  const d = String(digest || "").replace(/\s+/g, "");
  const c = String(content || "").replace(/\s+/g, "");
  if (d.length < 60 || c.length < 200) return false; // 太短，判不准，放过
  const segs: string[] = [];
  for (let i = 0; i + 12 <= d.length; i += 12) segs.push(d.slice(i, i + 12));
  if (!segs.length) return false;
  const hit = segs.filter((seg) => c.includes(seg)).length;
  return hit / segs.length > ratio;
}

/**
 * 压缩指令（2026-11-30 用户：「压缩章纲，保住有用的记忆信息即可」）。
 *
 * 压缩不是砍字，是**换粒度**：
 *   · 正文写「过程」——怎么走、怎么掏、怎么递、心里怎么一沉；
 *   · 纪要写「结果 + 没结的账」——谁死了、哪变了、谁欠谁、什么还没兑现。
 *
 * 提示词里把这两栏明确分开，模型才知道该扔什么。
 * 但光靠提示词不够（要求 150–300 字它交 777 字），落库前还有 `canAcceptCompact` 那道闸：
 * **原版出现过的专名，压缩后一个都不能少**——少一个就当丢了记忆，退回重压。
 */
export function buildCompactPrompt(input: {
  digest: string;
  /** 这一局认得的名字（世界卡标题）。它们出现过就必须留下 */
  keep?: string[];
  target?: number;
  /**
   * 上一版为什么被退回。
   *
   * 真机（2026-11-30）：同一个提示词，一章压到 128 字，另一章只压到 744 字——
   * 模型对"字数"没概念。所以重压时必须告诉它"上一版多少字、哪里不行"，
   * 它才有个具体的东西要去超过。
   */
  reject?: { length: number; reason: string };
}): string {
  const target = input.target || DIGEST_COMPACT_TARGET;
  const keep = (input.keep || []).map((n) => String(n || "").trim()).filter(Boolean).slice(0, 40);
  const keepSection = keep.length
    ? `

## 这些名字只要提到过，就必须原样留在压缩结果里
${keep.join("、")}`
    : "";
  const rejectSection = input.reject
    ? `

## 上一版被退回了
上一版压到 ${input.reject.length} 字，问题：${input.reject.reason}。
这一次必须更短更干：只留「谁 · 做了什么 · 结果怎样」，其余全删。`
    : "";
  return `你是这部小说的档案员。下面是一章写完之后记下的纪要，现在要**压短**，但有用的信息一条都不能丢。

## 必须留下（丢了就等于这件事没发生过）
1. 人：谁死了、谁伤了、谁换了地方、东西归了谁、谁和谁翻了脸
2. 地：哪个地方变成了什么样（烧了、封了、换了主人）
3. 势：谁掌了权、谁失了势、哪家新冒出来
4. **没结的账**：谁欠谁、谁在找谁、什么东西还没兑现、什么话还没应——
   这一条最容易被压没，必须留。它只记在这里，别的地方没有。

## 可以砍（这些是正文的活，不是纪要的活）
- 景物、天气、光线、气味
- 动作过程（怎么走的、怎么掏的、怎么递的）
- 对话原文（要留就留「谁答应了什么」，不要留句子）
- 情绪渲染与修饰语
- 前面已经交代过一遍的事

## 规矩
1. 专名照抄，不许换成「某人」「那个地方」
2. **不许新增**纪要里没有的事，也不许往后推
3. 目标 **${target} 字上下**，最多不超过 ${target + 60} 字。
   折算成句子：**只写 ${Math.max(6, Math.round(target / 35))} 到 ${Math.max(8, Math.round(target / 25))} 句**，
   一句一件事，一句一个结果。数不出来就是在啰嗦——模型算不准字数，数得准句子。
4. 每句只留「谁 · 做了什么 · 结果怎样」，副词、并列动作、形容词都删掉
5. **不许用第二人称「你」**。这是台账，不是正文：写「沈观澜进了衙门」，
   不是「你走进衙门」。满篇「你」就还是在写正文，会整篇作废
6. 只输出压缩后的纪要本身，前后不要任何说明${rejectSection}${keepSection}

## 要压缩的纪要
${input.digest}`;
}

/** 这些名字里，哪些出现在这段文字里 */
export function namesPresent(text: string, names: string[]): string[] {
  const t = String(text || "");
  return (names || [])
    .map((n) => String(n || "").trim())
    .filter((n) => n && t.includes(n));
}

/** 原版提到过、压缩后没了的名字（＝被压掉的记忆） */
export function missingKeyNames(original: string, compacted: string, names: string[]): string[] {
  const before = namesPresent(original, names);
  const after = new Set(namesPresent(compacted, names));
  return before.filter((n) => !after.has(n));
}

/**
 * 压得对不对。
 *
 * 四道：不是空的 / 没砍过头 / 真压下来了 / 没丢名字。
 * 不合格就退回重压；重压还不行就**保留原版**——
 * 宁可这一章长一点，也不要把「崩口里嵌着东西」这种线悄悄压没。
 * （用户纪律：删除长期记忆不解释。压缩是允许的，静默丢内容是不允许的。）
 */
export function canAcceptCompact(input: {
  original: string;
  compacted: string;
  names?: string[];
}): { ok: boolean; why?: "empty" | "too_short" | "no_gain" | "lost_names" | "narrative" | "too_long"; missing?: string[] } {
  const o = String(input.original || "").trim();
  const c = String(input.compacted || "").trim();
  if (!c) return { ok: false, why: "empty" };
  // 原版本来就短时，别用绝对下限卡它
  const floor = Math.min(DIGEST_COMPACT_FLOOR, Math.max(40, Math.round(o.length * 0.35)));
  if (c.length < floor) return { ok: false, why: "too_short" };
  if (c.length > o.length * 0.8) return { ok: false, why: "no_gain" };
  // 丢名排在超长前面：丢的是记忆，超长只是啰嗦，先修重的
  const missing = missingKeyNames(o, c, input.names || []);
  if (missing.length) return { ok: false, why: "lost_names", missing };
  // 还是正文口气 → 等于没总结，退回重写（真机：528 字的「你从衙门出来」）
  if (looksNarrativeStyle(c)) return { ok: false, why: "narrative" };
  if (c.length > DIGEST_COMPACT_CEIL) return { ok: false, why: "too_long" };
  return { ok: true };
}

/**
 * 这段文字是不是「正文的口气」（2026-11-30 真跑抓到）。
 *
 * 现场：有一章 528 字的章纲，三次压缩都失败（520/488/528 字），打开一看——
 * 它根本不是纪要：「暮色压着临江渡，你从镇武司衙门出来……你握了握刀柄……
 * 你走出花厅，夜风从渡口吹来，月亮被云遮了大半。」
 *
 * 这是「抄正文」的第二种形态：**没用原句，但整篇是改写过的正文**
 * （景物 + 动作 + 心理 + 第二人称）。`looksCopied` 按句子比对，抓不到它。
 * 后果一样：下一章注入一段正文，等于什么都没总结；而且它压不动——
 * 正文只能缩写成更短的正文，不会变成台账。
 *
 * 判据选「你」：台账里几乎不出现第二人称（写的是"沈观澜做了什么"），
 * 正文（first 视点）满篇是"你"。正文里每 120 字一次以上，就判正文体。
 */
export function looksNarrativeStyle(text: string): boolean {
  const t = String(text || "").trim();
  if (t.length < 80) return false;
  const you = (t.match(/你/g) || []).length;
  return you >= Math.max(3, Math.round(t.length / 120));
}

/**
 * 从几次尝试里挑最终那一版。
 *
 * 为什么需要这一层（2026-11-30 真机）：有一章 780 字的纪要怎么压都压不动——
 * 三次分别 523/596/708，而且越压越长。它不是模型偷懒：
 * 那一章确实塞满了人和线，硬压到 380 就得删事。
 *
 * 用户口径是「压缩，保住有用的记忆信息即可」。所以这里分三档：
 *   ① 有完全合格的 → 用它（越早越好，省 token）；
 *   ② 没有，但有「真压下来了（≤ 原版七成）+ 专名一个没少」的 → 用最短的那版，
 *      标成 partial。780 → 520 也是压了三分之一，比留着 780 强；
 *   ③ 连这个都没有（压完就丢名字 / 砍成几十字）→ 保留原版。
 * 第 ③ 档就是纪律里的「删除长期记忆不解释」——宁可长，不许悄悄丢。
 */
export function pickCompact(
  attempts: string[],
  original: string,
  names: string[] = []
): { text: string; accepted: boolean; why?: "accepted" | "partial" | "kept" | "empty" } {
  const list = (attempts || []).map((t) => String(t || "").trim()).filter(Boolean);
  if (!list.length) return { text: "", accepted: false, why: "empty" };

  for (const t of list) {
    if (canAcceptCompact({ original, compacted: t, names }).ok) {
      return { text: t, accepted: true, why: "accepted" };
    }
  }

  const o = String(original || "").trim();
  const floor = Math.min(DIGEST_COMPACT_FLOOR, Math.max(40, Math.round(o.length * 0.35)));
  const usable = list
    .filter((t) => t.length >= floor && t.length <= o.length * 0.7)
    .filter((t) => missingKeyNames(o, t, names).length === 0)
    .sort((a, b) => a.length - b.length);
  if (usable.length) return { text: usable[0], accepted: false, why: "partial" };

  return { text: list[list.length - 1], accepted: false, why: "kept" };
}

export interface DigestRow {
  index: number;
  title: string;
  digest: string;
}

/**
 * 往期章纲 → 提示词段。
 *
 * **最高权重**落在三处：放最前面、抬头写「已经发生的事实」、末尾再钉一句不许矛盾。
 * 不写"以下是参考资料"——参考可以不用，事实不能不用。
 */
/**
 * 把章纲里「没结的账」那一段摘出来（2026-11-30 晚）。
 *
 * 章纲的正文部分会随章数增长被预算裁掉，但**没结的账不能跟着被裁**——
 * 「谁在找谁」「什么还没兑现」是跨章悬挂的，跟它在第几章产生无关。
 * 所以注入时要把它单独拎出来，一直挂着，直到兑现。
 *
 * 认这几种写法（模型自己会挑一种）：`**留下的线**：` `**未结账**：` `留下的线：`。
 * 没有这一段就返回空——不硬造。
 */
/** 归一：去掉标点与空白，只留字——比对这些"线"是不是同一条时用 */
export function threadKey(text: string): string {
  return String(text || "")
    .replace(/[\p{P}\p{S}\s]/gu, "")
    .slice(0, 12);
}

/** 「已了：…」这类收口标记 */
const CLOSED_MARK = /^(已了|已兑现|了结|已收)[：:]\s*/;

export function splitOpenThreads(digest: string): {
  body: string;
  threads: string[];
  /** 这一章明确收口的线（2026-11-30 晚补的保底） */
  closed: string[];
} {
  const text = String(digest || "").trim();
  if (!text) return { body: "", threads: [], closed: [] };
  const m = text.match(/(?:\*\*)?(留下的线|未结账|没结的账|未收的线|遗留)(?:\*\*)?\s*[：:]\s*([\s\S]+)$/);
  if (!m) return { body: text, threads: [], closed: [] };
  const body = text.slice(0, m.index).trim();
  const parts = m[2]
    .split(/[；;。\n]/)
    .map((s) => s.replace(/^[-·\s]+/, "").trim())
    .filter((s) => s.length >= 4);
  /**
   * 「已了：崩口里嵌着什么」——这一章把那条线了结了。
   *
   * 为什么要有这个标记：原来「没结的账」只靠"几章没人再写就自然退场"，
   * 那是赌——真了结了的线会多挂几章变成噪声，而一直没提的老账反而会滑出窗口消失。
   * 有了显式收口，才谈得上"该关的能关、该留的留得住"。
   */
  const closed = parts
    .filter((s) => CLOSED_MARK.test(s))
    .map((s) => s.replace(CLOSED_MARK, "").trim())
    .filter((s) => s.length >= 4);
  const threads = parts.filter((s) => !CLOSED_MARK.test(s));
  return { body: body || text, threads, closed };
}

/**
 * 还没结的账（2026-11-30 晚，用户：「2 做个保底」）。
 *
 * 保底有两头，缺一头都不算保底：
 *   ① **该关的能关**：某一章写了 `已了：<那条线>`，更早的那条就不再挂着
 *      （原来只靠"几章没人再写就自然退场"，真了结的线会白挂好几章）；
 *   ② **该留的留得住**：扫描窗口比原来的 4 章放到 8 章，并且标出「已挂 N 章」——
 *      一条线不会因为两三章没被提到就静默消失，模型也看得见它是老账。
 *
 * 比对用 `threadKey`（去标点前 12 字）：模型复述同一条线时措辞会变，
 * 但开头那半句通常照抄。
 */
export function openThreads(
  rows: DigestRow[],
  opts: { lookback?: number; limit?: number } = {}
): Array<{ index: number; text: string; hanging: number }> {
  const valid = (rows || [])
    .filter((r) => String(r.digest || "").trim())
    .sort((a, b) => a.index - b.index);
  if (!valid.length) return [];
  const lookback = Math.max(1, opts.lookback ?? 8);
  const limit = Math.max(1, opts.limit ?? 16);
  const lastIndex = valid[valid.length - 1].index;
  const window = valid.slice(-lookback);

  const closed = new Set<string>();
  const found = new Map<string, { index: number; text: string; hanging: number }>();

  // 由近及远：先记住"最近哪几条被了结了"，再往回收更早的线
  for (let i = window.length - 1; i >= 0; i--) {
    const r = window[i];
    const { threads, closed: done } = splitOpenThreads(r.digest);
    for (const t of done) closed.add(threadKey(t));
    for (const t of threads) {
      const key = threadKey(t);
      if (!key || closed.has(key)) continue;
      const prev = found.get(key);
      // 重提说明这条还活着：章号取更早那次（"挂了多久"要看提出时间）
      if (prev) {
        // 重提：章号回到更早那次，"挂了多久"也要跟着重算
        prev.index = r.index;
        prev.hanging = Math.max(0, lastIndex - r.index);
      } else {
        found.set(key, { index: r.index, text: t, hanging: Math.max(0, lastIndex - r.index) });
      }
    }
  }

  return [...found.values()]
    .sort((a, b) => a.index - b.index || b.hanging - a.hanging)
    .slice(0, limit);
}

/**
 * 按名字从往期章纲里捞句子（2026-11-30 晚，用户选定「按名字检索原文」）。
 *
 * 为什么不先上 embedding：章节记忆的检索键是**专名**（照夜刀、临江渡、裴无咎），
 * 专名是精确的——命中就是命中。向量在这里反而帮倒忙：「刀断了」和「刀很漂亮」
 * 余弦很近，但对"接续剧情"是两件完全不同的事。
 * 向量留给以后那个场景：玩家说「上次那个瘸腿的人」，没有名字可查。
 *
 * 每章最多取两句、总字数受预算约束——**宁可少给，不许把预算吃光**。
 * 返回按章序排列，注入时才读得懂先后。
 */
export function recallByNames(
  rows: DigestRow[],
  names: string[],
  budget = 500
): Array<{ index: number; title: string; lines: string[] }> {
  const keys = (names || []).map((n) => String(n || "").trim()).filter((n) => n.length >= 2);
  if (!keys.length) return [];
  const out: Array<{ index: number; title: string; lines: string[] }> = [];
  let left = budget;
  /**
   * **从最近往前捞**（2026-11-30 真机）。
   * 原来是按章序从头捞——第 1 章先占满预算，玩家真正要接着的「三章前那件事」
   * 反而进不来。越近的旧账越可能还没结，先给它们。
   */
  for (let i = rows.length - 1; i >= 0 && left > 0; i--) {
    const r = rows[i];
    const { body, threads } = splitOpenThreads(r.digest);
    const bodySents = String(body || "")
      .split(/(?<=[。！？])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8 && keys.some((k) => s.includes(k)));
    /**
     * 没结的账优先于叙述句：一句话提到名字，未必和此刻有关；
     * 但「这件事还没兑现」提到名字，基本就是玩家要找的那条。
     */
    const threadSents = threads.filter((t) => keys.some((k) => t.includes(k)));
    const picked = [...threadSents.slice(0, 1), ...bodySents.slice(0, 1)];
    if (!picked.length) continue;
    const lines: string[] = [];
    for (const s of picked) {
      // 前缀「【第 k 章】」也要占字数——不算进去的话，预算 200 实际会吐出 300+
      const cost = s.length + 6;
      if (cost > left) break;
      if (lines.includes(s)) continue;
      lines.push(s);
      left -= cost;
    }
    if (lines.length) out.push({ index: r.index, title: r.title, lines });
  }
  // 捞的时候由近及远，注入时按章序读才顺
  return out.sort((a, b) => a.index - b.index);
}

export interface MemoryLayers {
  /** 最近几章**全文**注入。默认 1——"接上"这件事只有上一章真正需要 */
  recent?: number;
  /** 当轮相关的名字（人/地/物/势力），用来从更早的章里捞片段 */
  names?: string[];
  /** 检索片段的总字数预算 */
  recallBudget?: number;
  /** 没结的账往回看几章（更旧的自动淘汰：兑现了就没有了） */
  threadChapters?: number;
}

/**
 * 这一轮要注入的记忆段（2026-11-30 晚重构）。
 *
 * 用户判断：「记不记忆差别大不大，要分三类看」——
 *   · 事实（谁死了、刀断没断）→ **表里已经有**，章纲复述只会和表打架，不注入
 *   · 接续（上一章收在哪、谁在场）→ 只有最近一章需要，全文给
 *   · 伏笔（谁欠谁、什么没兑现）→ 跨章悬挂，单独拎出来一直挂着
 *
 * 于是常驻从「6000 字预算装到哪算哪、装不下的静默丢掉」变成三层结构：
 *   上一章全文（~300）+ 没结的账（~300）+ 按名字捞到的片段（≤500）
 * 更早的章不再整段注入，改成"提到谁就翻谁的旧账"。
 */
export function buildMemorySection(rows: DigestRow[], opts: MemoryLayers = {}): string {
  const valid = (rows || [])
    .filter((r) => String(r.digest || "").trim())
    .sort((a, b) => a.index - b.index);
  if (!valid.length) return "";

  const recentCount = Math.max(1, opts.recent ?? 1);
  const threadChapters = Math.max(1, opts.threadChapters ?? 8);
  const recallBudget = Math.max(0, opts.recallBudget ?? 500);

  const recent = valid.slice(-recentCount);
  const older = valid.slice(0, Math.max(0, valid.length - recentCount));
  const last = recent[recent.length - 1];

  // 上一章（全文）
  const recentBlock = recent
    .map((r) => `### 第 ${r.index} 章 · ${r.title}\n${splitOpenThreads(r.digest).body}`)
    .join("\n\n");

  /**
   * 没结的账（2026-11-30 晚改成"有收口"的保底）：
   *   · 章纲里写了 `已了：<那条线>` 的，更早那条不再挂；
   *   · 扫描窗口 8 章，并标「已挂 N 章」——老账不会因为两三章没提就滑出去。
   * 详见 openThreads 的注释。
   */
  const threads = openThreads(valid, { lookback: threadChapters, limit: 16 });
  const threadBlock = threads.length
    ? `### 没结的账（跨章的，一直挂到兑现为止；方括号里是「第几章提出 · 已挂几章」）
${threads
  .map((t) =>
    t.hanging > 0
      ? `【第 ${t.index} 章提出 · 已挂 ${t.hanging} 章】${t.text}`
      : `【第 ${t.index} 章】${t.text}`
  )
  .join("\n")}`
    : "";

  // 更早的：按名字捞，不整段给
  const recalled = recallByNames(older, opts.names || [], recallBudget);
  const recallBlock = recalled.length
    ? `### 更早的、与此刻有关的（按人名/地名/物名从往期纪要里找到的片段，不是全部）
${recalled.map((r) => `【第 ${r.index} 章】${r.lines.join("")}`).join("\n")}`
    : "";

  return `## 已经发生的事（长期记忆，最高优先级，不得与之矛盾）

下面是这部小说**已经写完的**部分实际发生了什么。不是设定、不是参考、不是可能——
是已经发生的事实。

${recentBlock}
${threadBlock ? `\n${threadBlock}\n` : ""}${recallBlock ? `\n${recallBlock}\n` : ""}
**接续要求**：
- 上一章收在第 ${last.index} 章。这一章要么直接接着那一刻，要么明确交代中间过了多久。
- 上面写过的事不许当成没发生。人物不许忘记自己经历过的事。
- 任何人、任何地方、任何东西，凡在上面写明的状态（活着/死了、在哪、归谁、成了什么样），
  这一章不许写反。要变，就在正文里写清楚怎么变的。
- **但具体状态以「此刻」那一节为准**：纪要是叙述，不复述状态；两边对不上时听「此刻」的。
- 「没结的账」里写着的，这一章不许当成已经了结。`;
}

/**
 * 旧入口（保留名字，行为已升级为分层注入）。
 * 调用方不传 opts 就是「最近一章 + 无检索」，不会再把更早的散文整段灌进去。
 */
export function digestMemorySection(rows: DigestRow[], opts: MemoryLayers = {}): string {
  return buildMemorySection(rows, opts);
}

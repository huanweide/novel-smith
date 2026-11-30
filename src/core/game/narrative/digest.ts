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
}

/** 一章正文短到这个数就没必要总结：开局第一章常常只有几百字 */
export const DIGEST_MIN_CONTENT = 300;

/** 章纲字数上限：超过就不是"台账"了，是第二遍正文 */
export const DIGEST_MAX_CHARS = 900;

export function buildDigestPrompt(input: ChapterDigestInput, opts: { strict?: boolean } = {}): string {
  const overflow = (input.overflow || []).filter((x) => x?.who && x?.to);
  /**
   * 把表外变更原样列出来，但不许它取代正文：
   * 这些是抽取器读到、四个容器都放不下的东西，模型在写纪要时最容易漏——
   * 漏了就等于那句正文从没发生过。
   */
  const overflowSection = overflow.length
    ? `

## 这几条装不进表，必须写进纪要（抽取时已确认，别漏）
${overflow.slice(0, 16).map((x) => `- ${x.who}${x.field ? `·${x.field}` : ""}：${x.to}`).join("\n")}

这几条只说明"发生了什么"，怎么落到这一章里由你按正文写，不许写成清单。`
    : "";
  return `你是这部小说的记录员。把这一章完整读一遍，写一份「这一章发生了什么」。

这不是文采摘要，是**事实台账**：
- 谁做了什么、结果是什么
- 哪个地方、哪件东西、哪个势力因此变了，变了之后是什么样
- 留下哪些还没收的线（谁欠谁、谁在找谁、什么还没兑现）

## 规矩
0. **不许照抄正文**。这是最容易犯的错：把开头几百字原样搬过来，看起来像摘要，其实一个字都没总结。
   判据：除了专名（人名/地名/物名），**连抄不许超过 8 个字**。要换成人话、换个说法。
1. 只写正文里**确实发生**的，不推测后文，不评价写得好不好。
2. **表里记不下的也要写**：人的心态转变、城里人开始不信官府、两个人之间隔了一层——
   这些没有字段可填，就靠你记在这里。这是唯一会记住它们的地方。
3. **150–300 字**，按时间顺序，不要小标题、不要分点符号。超过 300 字基本就是在复述正文，压回去。
   写法参照（这是"纪要"，不是"正文"）：
   ✓「沈观澜在临江渡下船，二十文从老黄手里买下一柄裹布长刀，刀身有崩口和血锈。镇武司巡丁在渡口设卡查军械。当夜他宿在城墙根的旧更房，发现一张写着「北」的粗纸。」
   ✗「水是浑的，天也是浑的。临江渡口的老栈桥伸进江里……」← 这是抄正文，作废。
4. 专名照抄（人名、地名、物名），不要替换成「某人」「那个地方」。
5. 只输出摘要本身，前后不要任何说明、不要标记行。${opts.strict ? `
6. **上一版直接把正文抄了一段，已作废。** 这一次：全文不许出现正文中的任何一个完整句子；
   只写"发生了什么变化"，不写景、不写对话、不写动作过程。` : ""}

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
export function digestMemorySection(rows: DigestRow[], maxChars = 6000): string {
  const valid = rows
    .filter((r) => String(r.digest || "").trim())
    .sort((a, b) => a.index - b.index);
  if (!valid.length) return "";

  // 从最近往前挑，保证"上一章"一定在里面；太老的先舍
  const picked: DigestRow[] = [];
  let budget = maxChars;
  for (let i = valid.length - 1; i >= 0; i--) {
    const d = String(valid[i].digest).trim();
    if (d.length > budget && picked.length > 0) break;
    picked.unshift(valid[i]);
    budget -= d.length;
  }

  const body = picked
    .map((r) => `【第 ${r.index} 章 · ${r.title}】\n${String(r.digest).trim()}`)
    .join("\n\n");

  const last = picked[picked.length - 1];
  return `## 已经发生的事（长期记忆，最高优先级，不得与之矛盾）

下面是这部小说**已经写完的每一章实际发生了什么**。不是设定、不是参考、不是可能——
是已经发生的事实。新的一章必须接着它写：

${body}

**接续要求**：
- 上一章收在第 ${last.index} 章。这一章要么直接接着那一刻，要么明确交代中间过了多久。
- 任何人、任何地方、任何东西，凡在上面写明的状态（活着/死了、在哪、归谁、成了什么样），
  这一章不许写反。要变，就在正文里写清楚怎么变的。
- 上面写过的事不许当成没发生。人物不许忘记自己经历过的事。`;
}

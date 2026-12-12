/**
 * 候选卡（ADOPT 块）的解析与剥离 —— 纯函数，零 IO。
 *
 * 为什么单独抽出来：
 *   ① 自由讨论现在**流式**输出，卡片标记必须边流边切——一次性正则做不到，
 *      半个 `<ADOPT t` 会被当台词吐到气泡里（真机踩过表情符 `<` 事件，同类问题）；
 *   ② 模型的标记写法不统一：双引号 / 单引号 / 全角引号 / 干脆不写 title / 忘了闭合。
 *      解析层必须容错，否则「它明明给了三个方案，界面上一张卡都没有」。
 *
 * 三条硬要求：
 *   - 气泡里永远不出现 `<ADOPT`、`</ADOPT>` 这类标记（宁可少显示，不露机器痕迹）；
 *   - 卡片正文必须是能直接落库的具体设定（过短/空话在解析层就丢）；
 *   - 最多 3 张（界面按 3 选 1 设计，多了是噪音）。
 */

import type { AdoptCard, ExploreStep } from "./types";

/** 开标签：`<ADOPT`、`< ADOPT`、`<ADOPT title="x">` 都认（大小写不敏感） */
const OPEN_HEAD = "<ADOPT";
const CLOSE_HEAD = "</ADOPT";
/**
 * 模型的闭合标签会拼错（2026-12-01 真机：`</ADROP>`）。
 * 拼错时只认 `</ADOPT` 的解析器会一路吃到下一个 `<ADOPT`——
 * 结果是「四皇」那张卡把后一张「回声岛」连同标记一起吞进正文，
 * 第二张卡凭空消失。闭合头必须同时认 ADOPT / ADROP。
 */
const CLOSE_TYPO_HEAD = "</ADROP";
/** 半个标记最长能有多长（含空格），扣留这么多字符足以跨 chunk */
const HOLD = 14;

/** 正文最短长度：低于这个数多半是「主角很强」这类空话，不该成为一张卡 */
const MIN_CONTENT = 10;
/**
 * 卡片正文上限（与落库字段长度对齐，避免一条设定撑爆面板）。
 * 400 → 600（2026-12-01 真机）：四皇那种「四个霸主各带一句」的卡正好写到 400 被**截在半句**，
 * 最后一位霸主的设定直接丢了。上限放宽，超了按句号收口，不许切在字中间。
 */
const MAX_CONTENT = 600;

/** 超长正文按句子收口：宁可少半句，不要切出「内环边缘的」这种断头 */
function capContent(s: string): string {
  if (s.length <= MAX_CONTENT) return s;
  const head = s.slice(0, MAX_CONTENT);
  const cut = Math.max(
    head.lastIndexOf("。"),
    head.lastIndexOf("；"),
    head.lastIndexOf("！"),
    head.lastIndexOf("？"),
  );
  return cut >= 120 ? head.slice(0, cut + 1) : head;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * 在缓冲区里找标记（开/闭都找）。
 * 返回 `full=false` 表示只看到半个（如 `<ADO`），必须扣住等下一个 chunk。
 *
 * 闭合标记也要找：模型偶尔漏掉开标签只写 `</ADOPT>`，
 * 那种残片同样不能出现在气泡里（露一次机器痕迹，整段氛围就没了）。
 */
function findMarker(buf: string): { index: number; full: boolean; kind: "open" | "close" } | null {
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== "<") continue;
    // 去掉空白再比：模型很爱写 `< ADOPT  title = "…" >`
    const compact = buf.slice(i, i + HOLD).replace(/\s+/g, "").toUpperCase();
    for (const [kind, tag] of [
      ["open", OPEN_HEAD],
      ["close", CLOSE_HEAD],
      ["close", CLOSE_TYPO_HEAD],
    ] as const) {
      const head = compact.slice(0, tag.length);
      if (head.length < tag.length) {
        if (tag.startsWith(head)) return { index: i, full: false, kind };
      } else if (head === tag) {
        return { index: i, full: true, kind };
      }
    }
  }
  return null;
}

/** 闭合标记：`</ADOPT>`、`</ADROP>`、漏了 `>` 的 `</ADOPT` 都算收尾 */
const CLOSE_RE = /<\s*\/\s*AD(?:OPT|ROP)\s*>?/i;

/** 正文里残留的机器标记一律清掉（拼错的闭合、没头没尾的开标签） */
const MARKUP_NOISE_RE = /<\s*\/?\s*AD(?:OPT|ROP)[^>]*>/gi;

/**
 * 流式剥离器。
 *
 * 用法：`const s = createAdoptStripper(); out += s.push(chunk); ... out += s.flush()`
 * 契约：marker 之前的文本一定会被吐出；marker 之内的文本一定不吐；跨 chunk 的半个 marker 不吐。
 */
export function createAdoptStripper() {
  let buf = "";
  let inBlock = false;
  /** 刚闭合一张卡：下一段正文前补一个空行，避免「……第一张……第二句」糊在一起 */
  let pendingBreak = false;
  let out = "";

  const pushOut = (s: string) => {
    if (!s) return;
    let text = s;
    if (pendingBreak) {
      pendingBreak = false;
      text = text.replace(/^[ \t]*\n?/, "");
      if (!text) return;
      if (out && !out.endsWith("\n\n")) out += "\n\n";
    }
    out += text;
  };

  function drain(): string {
    out = "";
    for (;;) {
      if (inBlock) {
        const close = CLOSE_RE.exec(buf);
        if (!close) {
          // 只留可能是半个闭合标记的尾巴，其余丢掉（卡片内容不上屏）
          if (buf.length > HOLD) buf = buf.slice(-HOLD);
          break;
        }
        buf = buf.slice(close.index + close[0].length);
        inBlock = false;
        pendingBreak = true;
        continue;
      }

      const hit = findMarker(buf);
      if (hit) {
        if (!hit.full) {
          pushOut(buf.slice(0, hit.index));
          buf = buf.slice(hit.index);
          break;
        }
        const end = buf.indexOf(">", hit.index);
        if (end < 0) {
          // 标签还没收尾（title 很长）：把前面的正文先吐出去，剩下扣住
          pushOut(buf.slice(0, hit.index));
          buf = buf.slice(hit.index);
          break;
        }
        pushOut(buf.slice(0, hit.index));
        buf = buf.slice(end + 1);
        // 开标签 → 进入块；孤立的闭标签 → 丢掉后继续正常输出
        inBlock = hit.kind === "open";
        pendingBreak = true;
        continue;
      }

      pushOut(buf);
      buf = "";
      break;
    }
    return out;
  }

  return {
    push(chunk: string): string {
      buf += String(chunk || "");
      return drain();
    },
    /** 收尾：没闭合的块整段丢弃（那是被截断的机器记录，不该出现在气泡里） */
    flush(): string {
      if (inBlock) {
        buf = "";
        out = "";
        return "";
      }
      const hit = findMarker(buf);
      const text = hit ? buf.slice(0, hit.index) : buf;
      buf = "";
      return text.replace(/\s+$/, "");
    },
  };
}

/** 去掉所有 ADOPT 块与残留标记，得到干净的对话文本 */
export function stripAdoptBlocks(reply: string): string {
  const s = createAdoptStripper();
  let text = (s.push(normalizeProtocolText(reply)) + s.flush()).replace(/\n{3,}/g, "\n\n");
  // 引用体卡块（2026-12-02 第二形态）：标题行「名」：… 且块内出现 kind= 行（机器指纹）。
  // 原版只剥 ADOPT 标记，模型把卡写成 > 「名」：… > kind="character" 时标记会挂进气泡。
  const lines = text.split(/\r?\n/);
  const TITLE_RE = /^\s*(?:>|&gt;|[-·*])?\s*「([^」]+)」\s*[：:]\s*(.*)$/;
  const KIND_RE = /^\s*(?:>|&gt;)?\s*kind\s*=\s*["']?\w+/i;
  const drop = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (drop.has(i) || !TITLE_RE.test(lines[i])) continue;
    let kindAt = -1;
    let blankRun = 0;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (KIND_RE.test(lines[j])) { kindAt = j; break; }
      if (TITLE_RE.test(lines[j])) break;
      const t = lines[j].trim();
      if (!t) {
        blankRun += 1;
        if (blankRun >= 2) break;
      } else blankRun = 0;
    }
    if (kindAt >= 0) for (let k = i; k <= kindAt; k += 1) drop.add(k);
  }
  if (drop.size) text = lines.filter((_, idx) => !drop.has(idx)).join("\n");
  // 卡块剥掉后常剩下孤立的空引用骨架行（> / &gt;）——一并清掉，正常引用（有文字）不动
  text = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(?:>|&gt;)+\s*$/.test(l))
    .join("\n");
  return removeEmptyCardAnnouncements(text.replace(/\n{3,}/g, "\n\n").trim());
}

/**
 * 终态可见文本：不能用 raw 作为 shown 的回退——整段只有 ADOPT 卡时，
 * shown 会是空串，`shown || raw` 会把机器标记重新当成正文发出去。
 */
export function finalizeChatText(shown: string, hasCards: boolean): string {
  const clean = stripAdoptBlocks(shown);
  if (clean) return clean;
  return hasCards ? "设定卡已整理好，点卡片即可收下；也可以继续告诉我要改哪里。" : "";
}

/**
 * 从属性串里读标题：双引号/单引号/全角引号/裸词都认。
 *
 * 真机坑（2026-12-01）：标题里自己带引号——
 * `title="死海中央的"回声岛""`、`title="海军本部的"绝对正义"制度"`。
 * 老写法 `"([^"]*)"` 会在第一个内层引号处截断，卡名变成「海军本部的」这种断头。
 * 现在按「引号后必须跟 attr= 或字符串结束」判断真正的收尾引号。
 */
function readTitle(attrs: string): string {
  const strip = (s: string) => s.replace(/["“”]/g, "").trim();
  const dq = /title\s*=\s*["“]([\s\S]*?)["”]\s*(?=[A-Za-z_]+\s*=|$)/i.exec(attrs);
  if (dq) return strip(dq[1]);
  const sq = /title\s*=\s*'([\s\S]*?)'\s*(?=[A-Za-z_]+\s*=|$)/i.exec(attrs);
  if (sq) return strip(sq[1]);
  const bare = /title\s*=\s*([^\s>]+)/i.exec(attrs);
  return bare ? strip(bare[1]) : "";
}

/** 读属性（name / role / category / storyline）：与 title 同一套引号容错，
 *  2026-12-05 用户令「先内容 → 再名字 → 再类型」——人物名与称号必须是两个字段。 */
function readAttr(attrs: string, attr: string): string {
  const esc = attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dq = new RegExp(`${esc}\\s*=\\s*["“]([\\s\\S]*?)["”]\\s*(?=[A-Za-z_]+\\s*=|$)`, "i").exec(attrs);
  if (dq) return dq[1].replace(/["“”]/g, "").trim();
  const sq = new RegExp(`${esc}\\s*=\\s*'([\\s\\S]*?)'\\s*(?=[A-Za-z_]+\\s*=|$)`, "i").exec(attrs);
  if (sq) return sq[1].replace(/["“”]/g, "").trim();
  const bare = new RegExp(`${esc}\\s*=\\s*([^\\s>]+)`, "i").exec(attrs);
  return bare ? bare[1].replace(/["“”]/g, "").trim() : "";
}

/** 读 kind 属性（2026-12-01）：character=人物（建本入角色表）/ item=武器物品 /
 *  story=故事事件 / world=缺省。模型常写成中文，中文别名一并收。 */
function readKind(attrs: string): "character" | "item" | "world" | "story" | undefined {
  const m = /kind\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
  const v = (m?.[1] || m?.[2] || m?.[3] || "").trim().toLowerCase();
  if (v === "character" || v === "item" || v === "world" || v === "story") return v;
  if (/人物|角色|npc/.test(v)) return "character";
  if (/物品|武器|道具|装备|法宝/.test(v)) return "item";
  if (/故事|事件|剧情|故事线|情节/.test(v)) return "story";
  if (/世界|设定|规则|地点|势力/.test(v)) return "world";
  return undefined;
}

/** 没给标题时，从正文第一句摘一个（短、可辨识，不要「AI 建议设定」这种空壳） */
function titleFrom(content: string): string {
  const first = content.split(/[。！？\n；;]/)[0].trim();
  const t = first.slice(0, 20).trim();
  return t.length >= 2 ? t : "";
}

/**
 * 模型常把整段协议放进 Markdown 引用块或代码围栏。
 * 解析前只去掉行首的引用/列表/围栏装饰，不改正文内容。
 */
function normalizeProtocolText(reply: string): string {
  return String(reply || "")
    .replace(/```[a-zA-Z0-9_-]*\s*/g, "")
    .replace(/^\s*(?:>\s*)+/gm, "")
    .replace(/^\s*[-*+]\s+(?=<\s*ADOPT\b)/gim, "");
}

/** 去掉只有“几张卡”的空宣告；带具体判断的总结句不动。 */
function removeEmptyCardAnnouncements(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      return !/^(?:下面|接下来|这一轮|我给你|给你)?[，,：:\s]*(?:[一二三1-3两]+张(?:新)?(?:候选)?卡|候选卡如下|卡片如下)\s*[：:]?$/i.test(t);
    })
    .join("\n");
}

/**
 * 解析一张回复里的候选卡。
 * 容错点：未闭合的块吃到结尾；无 title 自动从正文摘；重复（同题同文）去重。
 */
export function parseAdoptCards(reply: string, step: ExploreStep): AdoptCard[] {
  const text = normalizeProtocolText(reply);
  const cards: AdoptCard[] = [];
  const seen = new Set<string>();
  const open = /<\s*ADOPT\b([^>]*)>/gi;
  let m: RegExpExecArray | null;

  while ((m = open.exec(text)) !== null) {
    const attrs = m[1] || "";
    const start = m.index + m[0].length;
    const rest = text.slice(start);
    const close = CLOSE_RE.exec(rest);
    const body = close ? rest.slice(0, close.index) : rest;
    open.lastIndex = close ? start + close.index + close[0].length : text.length;

    // 正文里残留的机器标记一律清掉：拼错的闭合、没闭合就开了下一张，都会漏进来
    const content = capContent(collapse(body.replace(MARKUP_NOISE_RE, " ")));
    if (content.length < MIN_CONTENT) continue;

    const title = readTitle(attrs) || titleFrom(content);
    if (!title) continue;

    const key = `${title}::${content}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const kind = readKind(attrs);
    const name = readAttr(attrs, "name");
    const role = readAttr(attrs, "role");
    const category = readAttr(attrs, "category");
    const storyline = readAttr(attrs, "storyline");

    cards.push({
      id: `card_${Date.now()}_${cards.length}_${Math.random().toString(36).slice(2, 7)}`,
      title: title.slice(0, 60),
      content,
      step,
      ...(kind ? { kind } : {}),
      ...(name ? { name: name.slice(0, 20) } : {}),
      ...(role ? { role: role.slice(0, 30) } : {}),
      ...(category ? { category: category.toLowerCase().slice(0, 30) } : {}),
      ...(storyline ? { storyline: storyline.slice(0, 40) } : {}),
    });
    // 用户点名 5 张就要给 5 张（2026-12-05）：上限从 6 放到 10，避免解析层先砍掉。
    if (cards.length >= 10) break;
  }

  return cards;
}

/**
 * 兜底：模型整段没写标记，但这一整段明显是一条可落库的设定。
 * 判据刻意保守——提问/寒暄/长篇议论都不收，避免把聊天记录塞进设定库。
 */
export function fallbackCard(reply: string, step: ExploreStep): AdoptCard | null {
  const text = stripAdoptBlocks(reply);
  if (text.length < 40 || text.length > 600) return null;
  if (/[？?]/.test(text)) return null;
  const signals = [
    "设定", "角色", "主角", "势力", "金手指", "能力", "世界观", "冲突",
    "剧情", "异能", "功法", "规则", "代价", "我建议", "可以设定",
  ];
  if (!signals.some((s) => text.includes(s))) return null;
  const title = titleFrom(text) || "AI 建议设定";
  return {
    id: `card_${Date.now()}_fb_${Math.random().toString(36).slice(2, 7)}`,
    title: title.slice(0, 60),
    content: text.replace(/\s+/g, " ").slice(0, MAX_CONTENT),
    step,
  };
}

/**
 * 兜底二：模型爱把三个方案写成「第一副：…」「1. **甲**」「方案三：…」的段落。
 *
 * 真机证据（2026-11-23）：DeepSeek 这类模型经常**完全不写 ADOPT 标记**，
 * 而是用 Markdown 小标题分三段给方案。此时界面上会一张卡都没有——
 * 「它明明给了三副方子，我却只能自己复制粘贴」。这一层就是把这种自然写法读成卡。
 *
 * 判据刻意保守：
 *   - 至少 2 个带编号的小标题（一个编号多半只是行文里的枚举）；
 *   - 每段正文 ≥ 16 字（太短是标题不是方案）；
 *   - 「三天后，他终于…」这种叙述句不会被误判（编号后面必须跟标点）。
 */
function cleanInline(s: string): string {
  return s
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/^#+\s*/, "")
    .replace(/`/g, "")
    .trim();
}

/** 行首的列表符号 / 加粗起始，识别标题前先摘掉 */
const LEAD = /^(?:\*\*|__)?[ \t]*(?:[-*+][ \t]+)?/;
/** 三种真实写法，按可靠性从高到低试 */
const HEAD_A = /^第\s*([一二三四五六七八九十]{1,3}|\d{1,2})\s*([^\s：:、.．,，)）]{0,6})\s*[：:、.．,，)）]\s*/;
const HEAD_B = /^(?:方案|选项|方向|路子|卡片|点子|思路)\s*([一二三四五六七八九十]{1,3}|\d{1,2})\s*([^\s：:、.．)）]{0,6})\s*[：:、.．)）]\s*/;
const HEAD_C = /^(\d{1,2}|[一二三四五六七八九十]{1,3})\s*([^\s：:、.．)）]{0,2})\s*[.、)）:：]\s*/;

/** 段尾常见的「总结句」：出现就说明方案讲完了，后面的对比不该塞进卡里 */
const STOP_LINE = /^(?:综上|总之|三个都|三个方案|三副方子|三个方向|我的判断|我私心|我个人|你拍|你选|选哪个|拍哪个|以上|如果非要)/;

/**
 * 同一段里还挂着「三套我都敢写，但你要先告诉我…」这种收尾话术时，按句子切掉。
 * 只有切点在 40 字之后才动手（短段落不动，避免把正文砍没）。
 */
function cutSummary(text: string): string {
  if (text.length < 60) return text;
  const tail = text.slice(40);
  const m = /(?:三套|三个方案|三副|综上|总之|我的判断|我私心|我个人|你拍|你选|拍哪个|选哪个)[^。！？]{0,40}[。！？]/.exec(tail);
  if (!m) return text;
  const at = 40 + m.index;
  const prev = Math.max(text.lastIndexOf("。", at), text.lastIndexOf("！", at), text.lastIndexOf("？", at));
  return prev > 40 ? text.slice(0, prev + 1) : text;
}

/**
 * 判断一行是不是「方案标题」，并把标题与正文切开。
 *
 * 真机踩过两次：
 *   ① `**第一副：药钱按「寿」算。**掌柜的…` —— 标题与正文同一行；
 *   ② `**第一个，收命。** 掌柜的…`     —— 分隔符是**逗号**不是冒号。
 * 所以不能只认冒号，也不能按行切。
 */
function headingOf(line: string): { title: string; rest: string } | null {
  const lead = LEAD.exec(line);
  const head = line.slice(lead ? lead[0].length : 0);
  // 「第X」优先（最强信号）；其次「方案三」；最后纯数字编号（这一档不认逗号，防「三天后，」误判）
  const m = HEAD_A.exec(head) || HEAD_B.exec(head) || HEAD_C.exec(head);
  if (!m) return null;

  let rest = head.slice(m[0].length);
  let title = "";
  const boldEnd = rest.indexOf("**");
  if (boldEnd >= 0 && boldEnd <= 30) {
    // 加粗包裹的标题：`**标题**正文`
    title = rest.slice(0, boldEnd);
    rest = rest.slice(boldEnd + 2);
  } else {
    // 没有加粗：拿第一个句号当分界（「第一个，收命。后面是正文」）
    const cut = rest.search(/[。！？]/);
    title = cut >= 0 ? rest.slice(0, cut) : rest.slice(0, 20);
    rest = cut >= 0 ? rest.slice(cut + 1) : "";
  }
  title = cleanInline(title);
  if (!title) return null;
  return { title, rest };
}

export function parseOptionSections(reply: string, step: ExploreStep): AdoptCard[] {
  const lines = stripAdoptBlocks(reply).split("\n");
  type Sec = { title: string; body: string[] };
  const secs: Sec[] = [];
  let cur: Sec | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    const head = line ? headingOf(line) : null;
    if (head) {
      if (cur) secs.push(cur);
      cur = { title: head.title, body: head.rest ? [head.rest] : [] };
      continue;
    }
    if (cur) cur.body.push(line);
  }
  if (cur) secs.push(cur);

  const usable = secs
    .map((s) => {
      // 段落里若出现分隔线或「三个都行」这类总结句，只取之前的部分
      let body = s.body;
      const hr = body.findIndex((l) => /^-{3,}$/.test(l.trim()));
      if (hr >= 0) body = body.slice(0, hr);
      const stop = body.findIndex((l) => STOP_LINE.test(l.trim()));
      if (stop > 0) body = body.slice(0, stop);
      const text = cutSummary(cleanInline(body.join("\n")).replace(/\s+/g, " ").trim());
      return { title: s.title.replace(/[。！？，、；：\s]+$/u, ""), body: text };
    })
    .filter((s) => s.body.length >= 16);

  if (usable.length < 2) return [];

  return usable.slice(0, 3).map((s, i) => ({
    id: `card_${Date.now()}_sec_${i}_${Math.random().toString(36).slice(2, 6)}`,
    title: (s.title || titleFrom(s.body)).slice(0, 60),
    content: s.body.slice(0, MAX_CONTENT),
    step,
  }));
}

/**
 * 兜底第二式（2026-12-02 真机）：模型不写 <ADOPT> 标记，把卡写成引用体——
 *   > 「凡尘女子·未命名」：天命值低到几乎不可见的普通女子，……
 *   > kind="character"
 * 一行标题、几行内容、一行 kind 收尾。标记解析认不到，卡就在正文里挂着不出卡。
 * 判据：行首（可带 > / - 引用符）「名字」：开头，往收集到 kind="…" 行为止；
 * 没写 kind 就收到下一个「名字」行或文末，kind 缺省 world。
 */
export function parseQuotedCards(reply: string, step: ExploreStep): AdoptCard[] {
  const text = String(reply || "");
  const lines = text.split(/\r?\n/);
  const cards: AdoptCard[] = [];
  const seen = new Set<string>();
  let cur: { title: string; body: string[]; kind?: string } | null = null;

  const flush = () => {
    if (!cur) return;
    const content = capContent(collapse(cur.body.join(" ").replace(MARKUP_NOISE_RE, " ").replace(/^\s*kind\s*=.*$/i, "")));
    const KINDS: Array<AdoptCard["kind"]> = ["character", "item", "world"];
    const kind = cur.kind && KINDS.includes(cur.kind as AdoptCard["kind"]) ? (cur.kind as AdoptCard["kind"]) : undefined;
    if (content.length >= MIN_CONTENT && cur.title) {
      const key = `${cur.title}::${content}`;
      if (!seen.has(key)) {
        seen.add(key);
        cards.push({
          id: `card_${Date.now()}_${cards.length}_${Math.random().toString(36).slice(2, 7)}`,
          title: cur.title.slice(0, 60),
          content,
          step,
          ...(kind ? { kind } : {}),
        });
      }
    }
    cur = null;
  };

  const TITLE_RE = /^\s*(?:>|&gt;|[-·*])?\s*「([^」]+)」\s*[：:]\s*(.*)$/;
  const KIND_RE = /^\s*(?:>|&gt;)?\s*kind\s*=\s*["']?(\w+)/i;

  for (const raw of lines) {
    const kindM = KIND_RE.exec(raw);
    if (kindM && cur) {
      cur.kind = kindM[1].toLowerCase();
      flush();
      continue;
    }
    const titleM = TITLE_RE.exec(raw);
    if (titleM) {
      flush();
      cur = { title: titleM[1].trim(), body: [titleM[2] || ""] };
      continue;
    }
    if (cur) {
      // 正文行；下一个标题行/kind 行/长空白段会收口
      const t = raw.replace(/^\s*(?:>|&gt;|[-·*])?\s*/, "").trim();
      if (!t) {
        // 空行：卡内允许一个空行，连续空行收口
        if (cur.body.length && !cur.body[cur.body.length - 1].trim()) flush();
        else cur.body.push("");
        continue;
      }
      cur.body.push(t);
    }
  }
  flush();
  return cards.slice(0, 6);
}

/** 一张回复里能拿到的卡：先认标记，再认「引用体卡」，再认「编号小标题」，最后才整段兜底 */
export function collectCards(reply: string, step: ExploreStep): AdoptCard[] {
  const marked = parseAdoptCards(reply, step);
  if (marked.length) return marked;
  const quoted = parseQuotedCards(reply, step);
  if (quoted.length) return quoted;
  const sections = parseOptionSections(reply, step);
  if (sections.length) return sections;
  const fb = fallbackCard(reply, step);
  return fb ? [fb] : [];
}

/** 回复里有没有「机器标记残留」（诊断用：区分「模型没给卡」和「解析丢了」） */
export function hasAdoptMarkup(text: string): boolean {
  return /<\s*\/?\s*ADOPT\b/i.test(String(text || ""));
}

/**
 * 无 kind 时的启发式判型（2026-12-02 用户令口径：讨论的是人=角色、物品=物品、地区=地区）。
 * 只兜「旧卡没带 kind」的底；模型打的标（ADOPT kind= / kind= 行）永远优先。
 * 判不出返回 undefined——面板归「其他」，不硬猜。
 */
export function detectCardKind(text: string, title = ""): AdoptCard["kind"] | undefined {
  const body = String(text || "");
  const s = `${title}\n${body}`.slice(0, 360);
  // 主语行 = 标题 + 正文首个非空行（卡的结构常常是「标题行 + 他是…」）
  const head = `${title} ${body.split(/\n/).find((l) => l.trim()) || ""}`.slice(0, 120);
  // 角色：人称/人字指纹当主语
  if (/他|她|主角|此人|出身|从小|曾是|身份是|性格|年龄|少女|少年|老者|男人|女人|扮演/.test(head)) {
    return "character";
  }
  // 物品：量词 + 器物字
  if (/一把|一枚|一柄|一件|一张|一颗|一块|一卷|一册|一封|一枚/.test(s) || /刀|剑|戟|枪|弓|弩|盾|甲|盔|袍|戒指|手环|符箓|符纸|丹药|秘籍|残页|令牌|印章|钥匙|面具|鞘翅|下界合金|重锤|TNT|卷轴|典|琴|棋|镜|灯|炉|鼎|盒|匣|壶|瓶|玉佩|珠子/.test(head)) {
    return "item";
  }
  // 地区：地名尾字（title 自身就是一个短地名）/ 方位语境
  const PLACE_TAIL = /[界域州城县村镇乡岛山谷湖海原林洞府宫关巷街坊荒渊峡峰岭漠窟台阁楼殿院桥渡港湾洲国郡京都]$/u;
  const bareTitle = String(title || "").replace(/[」』”''].*$/, "").trim();
  if (PLACE_TAIL.test(bareTitle) || PLACE_TAIL.test(head.replace(/[」』”''].*$/, "")) || /位于|地处|以东|以西|以南|以北|深处|边境|交界|入口在|通往/.test(s)) {
    return "world";
  }
  return undefined;
}

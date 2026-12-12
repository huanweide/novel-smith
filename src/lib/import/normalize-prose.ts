/**
 * 导入正文排版规范化器（批 ① 智能排版）
 *
 * 解决截图里的三类脏排版：
 *   1. 硬换行断裂 —— TXT 常按固定字数换行，一段被拆成多行（行尾没有标点）。
 *      判据：行尾是段尾标点（。！？…？！"」』——；）才断段，否则下一行接上来。
 *      冒号「：」不算段尾 ——「他说：」后面必须接对话，同段。
 *   2. 段首缩进忽大忽小 —— 行首全角/半角空格混杂。统一为两个全角空格。
 *   3. 空白断口 —— 连续空行/纯空白行折叠成规范的段间空行。
 *
 * 纪律（保守优先）：**不做段内拆分** —— 把对话从叙述里拆出来看着更整齐，
 * 但拆错位置毁正文，宁可少动不错切。段内排版交给阅读器 CSS。
 *
 * 纯本地规则，零 LLM：几百万字也是毫秒级。
 */

/** 行尾判定为「段结束」的标点集合（含全角引号/书名号收尾） */
const PARAGRAPH_END_RE = /[。！？…”"』」——；…]$/;

/** 行首已有的缩进/空白（全角空格、半角空格、制表符） */
const LEADING_WS_RE = /^[ \t　]+/;

/** 纯空白行（段间分隔） */
const BLANK_LINE_RE = /^[ \t　]*$/;

export interface NormalizeResult {
  text: string;
  /** 重接的行数（被硬换行拆开又拼回来的行） */
  rejoinedLines: number;
  /** 折叠的多余空白行数 */
  collapsedBlanks: number;
  /** 规范化前后字符数 */
  charsBefore: number;
  charsAfter: number;
}

/**
 * 对一章正文做排版规范化。
 * 输入：原始章节文本（含 \n 换行）。
 * 输出：段落统一缩进、硬换行已重接、空行已折叠的文本，段落间以单个空行分隔。
 */
export function normalizeProse(raw: string): NormalizeResult {
  const charsBefore = raw.length;
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");

  const paragraphs: string[] = [];
  let rejoined = 0;
  let buf = "";

  const flush = () => {
    const p = buf.trim();
    if (p) paragraphs.push(p);
    buf = "";
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    // 空白行 = 段边界（连续空行自动折叠：buf 空时 flush 是空操作）
    if (BLANK_LINE_RE.test(line)) {
      flush();
      continue;
    }

    const body = line.replace(LEADING_WS_RE, "");
    if (!buf) {
      buf = body;
    } else {
      // 已有未断段的缓冲：本行是硬换行的后半截，拼上来
      buf += body;
      rejoined += 1;
    }
    // 行尾是段尾标点 → 本段结束
    if (PARAGRAPH_END_RE.test(body)) flush();
  }
  flush();

  // 多余空白行 = 原始空行数 − 规范后真正需要的段间空行数
  const blankLines = lines.filter((l) => BLANK_LINE_RE.test(l.trimEnd())).length;
  const neededBlanks = Math.max(0, paragraphs.length - 1);
  const collapsedBlanks = Math.max(0, blankLines - neededBlanks);

  const text = paragraphs.map((p) => "　　" + p).join("\n\n");
  return {
    text,
    rejoinedLines: rejoined,
    collapsedBlanks,
    charsBefore,
    charsAfter: text.length,
  };
}

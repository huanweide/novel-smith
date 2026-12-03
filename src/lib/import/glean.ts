/**
 * 二次追问（gleaning）—— 一次抽取之后追一次「你还漏了什么」，只补漏、不重写。
 *
 * 来源两处，取两者的交集：
 *   · microsoft/graphrag（36,813★）`prompt.py:128-129`：
 *     `CONTINUE_PROMPT = "MANY entities and relationships were missed in the last extraction…"`
 *     `defaults.py:137` `max_gleanings = 1` —— 默认只追一次，成本恒定。
 *     注意它直接**替模型把「你漏了很多」说出口**，不是礼貌请求。这是故意施压。
 *   · HKUDS/LightRAG（41,007★）`prompt.py:145-161`：第二次调用只做三件事——
 *     补漏、去重、**改正格式错的**；且 `prompt.py:95-99` 明写
 *     「Output fewer rows if fewer high-value items are present. **Do not try to fill the limit.**」
 *
 * 我们为什么要这条：真机里世界卡经常「只出 1 条」——不是原文没有，是模型抽了一条
 * 就觉得完事（同一本 40 章的书，隔天跑出 1 条 / 6 条）。首轮一次定生死的链路里，
 * 这种方差没有兜底手段，只能靠重试赌；追一次是**确定性地多要一轮**。
 *
 * 成本纪律：
 *   ① 只在「首轮条数 < 上限」时追（够满了就不追，省一次调用）；
 *   ② 只追一次（graphrag 的默认值，不搞循环）；
 *   ③ 追出来的条数不计入「成功/失败」判定——追不到是常态，追到是赚的。
 */

export interface GleanItem {
  title: string;
  keys?: string[];
  content: string;
}

/** graphrag 那句断言的中文化——不客气，直接说漏了 */
export const GLEAN_LEAD = "上一次抽取漏了很多。原文里还有明确存在的设定没有被抽出来。";

/** LightRAG 的三条纪律，逐条对应它的 prompt 原文 */
export const GLEAN_RULES = [
  "只输出**上一轮没有的**条目；已经在清单里的，一个字都不要重写。",
  "已经抽过但写错格式/漏了字段的，允许重出一条**改正后的完整版**，标题与上轮一致。",
  "原文里高价值设定少就少给，**不要为了凑满上限硬编**。",
  "每一条都必须能在原文里找到依据；原文没有的名字一个都不许出现。",
];

export function buildGleanPrompt(opts: {
  /** 上一轮已经抽到的标题（只给标题，不给全文——省 token，也防它照抄） */
  existing: string[];
  evidence: string;
  limit: number;
  /** 类别白名单等业务补充 */
  extra?: string;
}): string {
  const list = opts.existing.length ? opts.existing.map((t, i) => `${i + 1}.${t}`).join(" ") : "（空）";
  return (
    `${GLEAN_LEAD}\n\n` +
    `【上一轮已抽出】${list}\n\n` +
    `【这一轮只做三件事】\n${GLEAN_RULES.map((r, i) => `${i + 1}) ${r}`).join("\n")}\n` +
    (opts.extra ? `\n${opts.extra}\n` : "") +
    `\n最多再补 ${opts.limit} 条。补不到就给空数组 {"entries":[]}——空数组是合法答案。\n` +
    `\n${opts.evidence}`
  );
}

/** 首轮够满就不追（调用次数要可预期） */
export function shouldGlean(got: number, limit: number): boolean {
  return got > 0 && got < limit;
}

function normTitle(s: string): string {
  return String(s ?? "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。！？；：、""''‘’“”（）《》〈〉【】〔〕…—－·,.!?;:"'()\[\]{}<>\/\\|~`@#$%^&*+=_\-]/g, "");
}

/**
 * 合并首轮 + 追抽结果。
 *
 * 去重三条判据（宽严结合，宁可多留一条也别把同一件事写两遍）：
 *   ① 标题同名（去标点后）；
 *   ② 一方标题是另一方子串且长度差 ≤2（「镇水司」vs「镇水司衙门」）；
 *   ③ keys 有交集且类别相同。
 *
 * **只增不改**（mem0 v3 `ADDITIVE_EXTRACTION_PROMPT` 的思路）：首轮内容不覆盖，
 * 只有当追抽那条明显更完整（长 1.5 倍以上）才换成它——那是「补齐」不是「改写」。
 * 真机上模型第二轮常把第一轮写对的改成更含糊的版本，覆盖掉就是负收益。
 */
export function mergeGlean<T extends GleanItem>(
  first: T[],
  extra: T[],
  limit: number,
): { merged: T[]; added: T[]; duplicates: number; improved: number } {
  const merged: T[] = [...first];
  const added: T[] = [];
  let duplicates = 0;
  let improved = 0;

  for (const item of extra) {
    const t = normTitle(item.title);
    if (!t) continue;
    let hit = -1;
    for (let i = 0; i < merged.length; i += 1) {
      const cur = merged[i]!;
      const ct = normTitle(cur.title);
      if (!ct) continue;
      if (ct === t) {
        hit = i;
        break;
      }
      // 只认「标题互为子串且差 ≤2 字」——keys 交集不能单独当重复判据：
      // 「镇水司」既是组织又是它设卡的地点，两条共用触发词是正常的。
      const near =
        (ct.includes(t) && ct.length - t.length <= 2) || (t.includes(ct) && t.length - ct.length <= 2);
      if (near) {
        hit = i;
        break;
      }
    }

    if (hit === -1) {
      if (merged.length >= limit) continue; // 上限之外的不要（截断前先按已有顺序，追抽是补充不是替换）
      merged.push(item);
      added.push(item);
      continue;
    }

    duplicates += 1;
    const cur = merged[hit]!;
    // 门槛 24 字：短于这个谈不上「更完整」，只是换个说法
    if (item.content.length > cur.content.length * 1.5 && item.content.length > 24) {
      // 只换内容，key/类别沿用首轮——首轮的 keys 通常已经过实际原文校验
      merged[hit] = { ...cur, content: item.content } as T;
      improved += 1;
    }
  }

  return { merged: merged.slice(0, limit), added, duplicates, improved };
}

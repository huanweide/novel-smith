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

/* ───────────────────── 角色侧的补漏（语义不同，别照搬世界卡） ───────────────────── */

/**
 * 角色卡的「漏」不是「少一条条目」，是**档案结构性缺角**：
 * 关系只写了一条（书里他跟五个人有往来）、台词是 0 句（性格无从佐证）。
 * 所以判据不按条数，按缺口：
 *   · 关系 < 2 条 → 漏
 *   · 台词示例 = 0 句 → 漏
 *
 * 成本纪律比世界卡更紧：角色是逐个精修的，8 张卡各追一次＝调用翻倍。
 * 因此只追**明显缺角**的卡，且全局上限 2 次（`CHAR_GLEAN_MAX`）。
 */
export interface CharacterGleanInput {
  relationships: { name: string; relation: string; note: string }[];
  dialogueStyle: { description: string; examples: string[] };
}

export function shouldGleanCharacter(d: CharacterGleanInput): boolean {
  return d.relationships.length < 2 || d.dialogueStyle.examples.length === 0;
}

/** 全局上限：一次精修最多追 2 张卡（成本可预期，不随角色数增长） */
export const CHAR_GLEAN_MAX = 2;

/**
 * 角色补漏的提示词。
 * 与世界卡的区别：**不许碰主体**。第二轮模型最爱把已经写好的性格改写成
 * 更漂亮的空话，那是负收益。这一轮只要两样：没写的关系、没引的原话。
 */
export function buildCharacterGleanPrompt(opts: {
  name: string;
  existingRelations: string[];
  existingExamples: number;
  evidence: string;
}): string {
  const rel = opts.existingRelations.length ? opts.existingRelations.join("、") : "（还没写任何关系）";
  return (
    `你刚才给「${opts.name}」写的档案漏了很多东西。\n\n` +
    `【已经写过的关系】${rel}\n【已经引过的原话】${opts.existingExamples} 句\n\n` +
    `【这一轮只补两类，别的一个字都不要改】\n` +
    `1) 还没写的关系：原文里他跟谁有过**具体的一次互动**（说话、动手、交易、相救、结仇），\n` +
    `   写成 {"name":"对方名字","relation":"关系","note":"那次互动的具体事"}。\n` +
    `   只在旁白里并列出现过、没互动的不算。\n` +
    `2) 还没引的原话：他真正说出口的句子，逐字抄，不要改写、不要拼接。\n\n` +
    `身世、性格、剧情弧、说话方式——**一个字都不要重写**，这轮不负责那些。\n` +
    `输出 {"relationships":[],"examples":[]}；补不到就给两个空数组，空数组是合法答案。\n\n` +
    `${opts.evidence}`
  );
}

export interface CharacterGleanPatch {
  relationships: { name: string; relation: string; note: string }[];
  examples: string[];
}

/**
 * 把补漏并回档案。三条纪律：
 *   ① 关系按名字去重，已有的人**不覆盖**（首轮那条是看过更多上下文写的）；
 *   ② 台词去重后最多留 3 句（再多挤占提示词预算）；
 *   ③ 主体字段（身世/性格/剧情弧）从接口上就不接受——merge 返回的补丁只有这两个字段。
 */
export function mergeCharacterGlean(
  first: CharacterGleanInput,
  patch: CharacterGleanPatch,
): { merged: CharacterGleanInput; addedRel: number; addedExample: number } {
  const seen = new Set(first.relationships.map((r) => r.name.trim()));
  const rel = [...first.relationships];
  let addedRel = 0;
  for (const r of patch.relationships) {
    const name = String(r.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    rel.push({ name, relation: r.relation, note: r.note });
    addedRel += 1;
  }

  const examples = [...first.dialogueStyle.examples];
  let addedExample = 0;
  for (const e of patch.examples) {
    const s = String(e ?? "").trim();
    if (s.length < 4 || examples.includes(s)) continue;
    if (examples.length >= 3) break;
    examples.push(s);
    addedExample += 1;
  }

  return {
    merged: {
      relationships: rel.slice(0, 6),
      dialogueStyle: { ...first.dialogueStyle, examples },
    },
    addedRel,
    addedExample,
  };
}

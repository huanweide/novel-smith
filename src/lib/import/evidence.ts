/**
 * 导入后精修的「证据采样器」——几百万字里只挑真正能证明性格/剧情/设定的原文。
 *
 * 第一性原理：LLM 写不出真实性格，不是模型差，是喂给它的全是「名字出现过」的
 * 薄片段——小说里对话后大量用「他/她」代称，名字不在段里，证据就断了。
 * 三路证据：
 *   1. 角色：说话标签段（X说道/冷笑/喝道）+ 名字段**后续 3 段**（代称对话/动作）
 *      + 心理描写段（心中/暗想/念头），每段带章节号，要求 LLM 逐条举证。
 *   2. 剧情：章标题序列 + 事件句（结果/转折/生死/约定类动词命中）。
 *   3. 世界：设定标志段落（界/宗/国/功法/律令/势力/职称 + 描述动词）。
 *
 * 纯本地 O(字数)，零 LLM；输出体积恒定，调用次数不随书大小增长。
 */

import { isPlausibleName } from "./extract-assets";

export interface EvidenceChapter {
  title: string;
  content: string;
}

const SPEECH_RE = /说道|问道|喝道|冷笑|笑道|开口|低语|喃喃|沉声|叹道|怒道|喊道|:[“"]|[“"]/;
const MIND_RE = /心中|暗想|心里|念头|寻思|自忖|心底|意识到|只觉得/;
// 仙侠 + 现代双词典（2026-12-02 真机：现代题材的事件句与设定句全被漏掉）。
// 事件词用于剧情骨架，世界词用于设定段落采样——两者都只影响「喂给 LLM 的证据」，
// 不参与判定，宁可多收也别把现代小说的剧情压成空架子。
const EVENT_RE = /杀死|战死|身亡|重伤|夺得|得到|失去|背叛|揭露|认出|约定|立誓|突破|坠入|失踪|归来|封印|登基|陷落|灭门|救下|拜师|决裂|和亲|议和|调查|追踪|曝光|举报|逮捕|审讯|辞职|报案|撤案|停职|跟踪|潜入|拍卖|交易|起诉|取证|泄露|坦白|警告|拒绝|接受|公开|寄出|签字|撤诉|发现|决定|承认|宣布/;
const WORLD_RE = /大陆|世界|境界|功法|法诀|宗门|教派|王朝|王国|帝国|城邦|律令|规矩|等级|修炼|武道|仙道|势力|家族|组织|种族|神器|至宝|公司|集团|传媒|报社|支队|检察院|法院|警局|俱乐部|商会|协会|银行|医院|大学|学院|学校|城市|市区|新区|街道|制度|规则|流程|职位|身份|法律|案件|案子|证据|记者证|卷宗/;

/**
 * 主语判据：名字必须真的作为句子主语出现，才值得花一次 LLM 调用精修。
 *
 * 真机（2026-12-02 现代题材）：旧表只认「名字+抬/把/站/冷笑」，
 * 而「林岫是警官」「林岫约他见面」「林岫发来消息说」一个都不认 → 重要配角被跳过。
 * 放宽动词表的同时要求名字左边界不是汉字，继续挡「临终前说过」切出的「终前」这类碎片。
 */
const SUBJECT_VERBS =
  "说道|说|问|答|喝道|喊|叫|冷笑|沉声|开口|低语|把|站|走|没有|将|抬|转|看|约|是|发|递|拿|点|摇|皱|接|回|告诉|提醒|警告|承认|坦白|沉默|抱|握|拍|收";

export function isNameAsSubject(text: string, name: string): boolean {
  // 共用提取器的名字判据，挡住「终前」「从那封信」这类切分碎片
  // （它们在原文里也可能后接「说」，光靠动词判据拦不住）。
  if (!name || !isPlausibleName(name)) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![一-龥])${esc}(?:${SUBJECT_VERBS})`).test(text);
}

function splitParas(text: string): string[] {
  return text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 8);
}

/** 角色证据：说话标签 + 名字段后续段（代称）+ 心理段，带章号 */
export function gatherCharacterEvidence(
  chapters: EvidenceChapter[],
  name: string,
  budget = 4000,
): string {
  const out: string[] = [];
  let total = 0;
  const push = (chapterIdx: number, para: string) => {
    if (total + para.length > budget) return false;
    out.push(`【第${chapterIdx + 1}章·${chapters[chapterIdx]?.title ?? ""}】${para}`);
    total += para.length;
    return true;
  };

  for (let ci = 0; ci < chapters.length; ci++) {
    const paras = splitParas(chapters[ci]!.content);
    for (let pi = 0; pi < paras.length; pi++) {
      const p = paras[pi]!;
      const named = p.includes(name);
      const speech = named && SPEECH_RE.test(p);
      const mind = named && MIND_RE.test(p);
      if (!named && !speech && !mind) continue;
      // 命中段本身 + 后续 3 段（对话里的「他」往往没名字）
      if (!push(ci, p)) return out.join("\n");
      for (let k = 1; k <= 3 && pi + k < paras.length; k++) {
        if (!push(ci, paras[pi + k]!)) return out.join("\n");
      }
    }
  }
  return out.join("\n");
}

/** 剧情证据：章标题骨架 + 事件句（ LIMIT 保证调用输入恒定） */
export function gatherPlotEvidence(chapters: EvidenceChapter[], budget = 9000): string {
  const skeleton = chapters
    .map((c, i) => `${i + 1}.${c.title}`)
    .join(" ")
    .slice(0, Math.min(1800, Math.floor(budget * 0.4)));
  const events: string[] = [];
  let total = skeleton.length;
  for (let ci = 0; ci < chapters.length && total < budget; ci++) {
    for (const s of splitParas(chapters[ci]!.content)) {
      if (!EVENT_RE.test(s)) continue;
      const piece = s.slice(0, 140);
      if (total + piece.length > budget) break;
      events.push(`【第${ci + 1}章】${piece}`);
      total += piece.length;
    }
  }
  return `章目：${skeleton}\n\n关键事件：\n${events.join("\n")}`;
}

/** 世界证据：设定标志段落，去重、限量 */
export function gatherWorldEvidence(chapters: EvidenceChapter[], budget = 8000): string {
  const out: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let ci = 0; ci < chapters.length && total < budget; ci++) {
    for (const p of splitParas(chapters[ci]!.content)) {
      if (!WORLD_RE.test(p) || p.length < 12) continue;
      const key = p.slice(0, 24);
      if (seen.has(key)) continue;
      seen.add(key);
      const piece = p.slice(0, 220);
      if (total + piece.length > budget) break;
      out.push(`【第${ci + 1}章】${piece}`);
      total += piece.length;
    }
  }
  return out.join("\n");
}

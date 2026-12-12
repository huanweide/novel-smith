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
// 事件词用于剧情骨架，世界词用于设定段落采样——两者都只影响「喂给 LLM 的证据」，
// 不参与判定，宁可多收也别把小说的剧情压成空架子。
const EVENT_RE = /杀死|战死|身亡|重伤|夺得|得到|失去|背叛|揭露|认出|约定|立誓|突破|坠入|失踪|归来|封印|登基|陷落|灭门|救下|拜师|决裂|和亲|议和|调查|追踪|曝光|举报|逮捕|审讯|辞职|报案|撤案|停职|跟踪|潜入|拍卖|交易|起诉|取证|泄露|坦白|警告|拒绝|接受|公开|寄出|签字|撤诉|发现|决定|承认|宣布|封炉|交出来|占了|保你|赌命|收尸/;
// 仙侠 + 现代 + 市井三套词典（2026-12-02 真机两次打回：先是现代题材全漏，
// 后是「铁砧巷/灰江/镇水司/监造司/漕运」这类市井与古装机构名一个都不认识 →
// 世界证据采样 0 段，世界卡静默跳过）。只要命中的是「段落」，就值得喂给 LLM，
// 判定不在这一层收紧。
const WORLD_RE = /大陆|世界|境界|功法|法诀|宗门|教派|王朝|王国|帝国|城邦|律令|规矩|等级|修炼|武道|仙道|势力|家族|组织|种族|神器|至宝|公司|集团|传媒|报社|支队|检察院|法院|警局|俱乐部|商会|协会|银行|医院|大学|学院|学校|城市|市区|新区|街道|制度|规则|流程|职位|身份|法律|案件|案子|证据|记者证|卷宗|巷|街|坊|铺|码头|渡口|驿站|衙门|官府|漕运|监造|镇水|司|监|帮|会馆|酒楼|客栈|钱庄|寺|道观|庙|江|河|湖|海|关隘|渡船|船帮|行会|镖局/;

/**
 * 主语判据：名字必须真的作为句子主语出现，才值得花一次 LLM 调用精修。
 *
 * 真机（2026-12-02 现代题材）：旧表只认「名字+抬/把/站/冷笑」，
 * 而「林岫是警官」「林岫约他见面」「林岫发来消息说」一个都不认 → 重要配角被跳过。
 * 放宽动词表的同时要求名字左边界不是汉字，继续挡「临终前说过」切出的「终前」这类碎片。
 *
 * 真机（2026-12-02 晚间探针）：还是太死——原文几乎不会写「赵屠走」，而是
 * 「赵屠**从**巷子另一头踱过来」「阿箬**从**巷口跑进来」「赵屠**的**脸抽了一下」。
 * 旧正则要求名字后**立刻**接动词，中文的副词/介词/所属结构全部漏掉，
 * 结果 4 张卡只有 1 张进精修，玩家看到的是「角色 1/1」——不是快，是丢了。
 * 两条修正：①名字与动词之间允许 0-2 个副词/介词；②「名字+的+身体/声音/物件」
 * 也算实体证据（所属式是中文里指认一个人最稳的写法）。
 */
const SUBJECT_VERBS =
  "说道|说|问|答|喝道|喊|叫|冷笑|沉声|开口|低语|把|站|走|跑|抬|转|看|望|盯|约|发|递|拿|点|摇|皱|接|告诉|提醒|警告|承认|坦白|沉默|抱|握|拍|收|踱|蹲|推|拉|扶|提|扔|丢|按|翻|起身|退|挤|停|笑|叹|哼|咽|咬|攥|捂|松|劝|拆|点火|点起|坐|靠|指|催|拦";

/**
 * 名字与动词之间允许的间隔：中文几乎不会写「赵屠走」，而是
 * 「赵屠从巷子另一头踱过来」——中间夹一段方位/状语是常态。
 * 只拦句读标点，不拦汉字；上限 8 字，够覆盖「从巷子另一头」这类状语。
 */
const SUBJECT_GAP = '[^，。！？；：、“”"\\n]{0,8}';

/** 所属式：名字 + 的 + 身体/声音/随身物 */
const SUBJECT_POSSESS = "(?:脸|手|声音|嗓子|眼|肩|背|背影|脚步|脚|名字|话|目光|刀|锤|炉|眉头|嘴角|下巴|脖子|衣角|腰|皮围裙)";

export function isNameAsSubject(text: string, name: string): boolean {
  // 共用提取器的名字判据，挡住「终前」「从那封信」这类切分碎片
  // （它们在原文里也可能后接「说」，光靠动词判据拦不住）。
  if (!name || !isPlausibleName(name)) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 动词表刻意不含「是/有/来/去/将」——这类词 8 字内几乎必中，等于放弃判据；
  // 「镇水司的人又来了」正是靠去掉「来」才拦住（机构名不该当人物精修）。
  const re = new RegExp(
    `(?<![一-龥])${esc}(?:${SUBJECT_GAP}(?:${SUBJECT_VERBS})|的${SUBJECT_POSSESS})`,
  );
  return re.test(text);
}

function splitParas(text: string): string[] {
  return text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 8);
}

/** 取一段话的最后一句（指代上下文只要这一句，不整段搬） */
function tailSentence(para: string, max = 60): string {
  const sentences = para.split(/(?<=[。！？…])/).filter(Boolean);
  const tail = (sentences[sentences.length - 1] ?? para).trim();
  return tail.length > max ? `…${tail.slice(-max)}` : tail;
}

/**
 * 角色证据：说话标签 + 名字段后续段（代称）+ 心理段，带章号。
 *
 * 2026-12-03（借 langextract 的 ContextAwarePromptBuilder）：命中段前补一句上文。
 * 真机问题：中文小说的指代跨段——「沈砚把炉门关上。/ 他抹了把脸。」第二段没有名字，
 * 模型读到孤零零的「他」只能猜。langextract 的做法是把上一块**尾部**接在当前块前面
 * （它注释写得很直白：让 "She" 能接回上一块的 "Dr. Sarah Johnson"）。
 * 这里同理：命中段不是段首时，把前一段的末句以〔上文〕前缀带上；已经带过的（连续命中
 * 的窗口）不重复带，避免同一句在证据里出现两遍。
 */
/** 从规则草稿背景里读取「采样范围内出现约 N 次」；没有统计时返回 0 */
export function mentionCountFromBackground(background: string): number {
  const m = String(background || "").match(/出现约\s*([\d,]+)\s*次/);
  if (!m) return 0;
  const n = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function gatherCharacterEvidence(
  chapters: EvidenceChapter[],
  name: string,
  budget = 4000,
): string {
  const out: string[] = [];
  let total = 0;
  const pushed = new Set<string>();
  const push = (chapterIdx: number, paraIdx: number, body: string) => {
    if (total + body.length > budget) return false;
    out.push(`【第${chapterIdx + 1}章·${chapters[chapterIdx]?.title ?? ""}】${body}`);
    total += body.length;
    pushed.add(`${chapterIdx}:${paraIdx}`);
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
      const body = (() => {
        if (pi > 0 && !pushed.has(`${ci}:${pi - 1}`)) {
          const prev = paras[pi - 1]!;
          const tail = tailSentence(prev);
          return tail && !p.startsWith(tail) ? `〔上文〕${tail}${p}` : p;
        }
        if (pi === 0 && ci > 0) {
          const prevParas = splitParas(chapters[ci - 1]!.content);
          const lastIdx = prevParas.length - 1;
          const tail = lastIdx >= 0 ? tailSentence(prevParas[lastIdx]!) : "";
          const key = `${ci - 1}:${lastIdx}`;
          return tail && !pushed.has(key) && !p.startsWith(tail) ? `〔上文〕${tail}${p}` : p;
        }
        return p;
      })();
      if (!push(ci, pi, body)) return out.join("\n");
      for (let k = 1; k <= 3 && pi + k < paras.length; k++) {
        if (!push(ci, pi + k, paras[pi + k]!)) return out.join("\n");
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
    // 节名进方括号当**定位上下文**，不是证据（借 LightRAG `prompt.py:105`：
    // "Use it only as background… Do NOT extract entities from the section heading text itself"）。
    // 百科/设定集的节标题（「负面效果」「第一部结局」「创作背景」）本身不是设定，
    // 旧实现把它们当普通段落喂进去，模型就照着标题编一条——这一层先把语境说清。
    const name = chapterLabel(chapters[ci] ?? { title: "", content: "" });
    for (const p of splitParas(chapters[ci]!.content)) {
      if (!WORLD_RE.test(p) || p.length < 12) continue;
      const key = p.slice(0, 24);
      if (seen.has(key)) continue;
      seen.add(key);
      const piece = p.slice(0, 220);
      if (total + piece.length > budget) break;
      out.push(`【第${ci + 1}章${name ? `·${name}` : ""}】${piece}`);
      total += piece.length;
    }
  }
  return out.join("\n");
}

/** 章名剥掉章号前缀当节名——「第一章 渡口」→「渡口」；「片段 3」这类自动编号不算节名 */
function chapterLabel(ch: EvidenceChapter): string {
  const t = (ch.title ?? "").trim();
  if (!t || /^片段\s*\d+$/.test(t)) return "";
  const bare = t.replace(/^(?:第[\d一二三四五六七八九十百零〇两]+[章节回卷篇]|Chapter\s*\d+|\d+[、.．])\s*/, "").trim();
  return bare.length >= 2 && bare.length <= 14 ? bare : "";
}

/**
 * 全书**只当标题、没进过正文**的节名集合。
 *
 * 用途：世界卡落库前判「这条是从节标题抽出来的」——百科里的「负面效果」「第一部结局」
 * 「创作背景」都在这个集合里。旧做法是黑名单硬编码几个词（真机打回两次才补全），
 * 现在改成**数据驱动**：集合来自本书自己的章节名，不用猜；换一本书不用改代码。
 *
 * 真机打回（2026-12-03 首次真跑）：只看「名字在章名集合里」会把**真设定**一起杀掉——
 * 小说章名常常就是设定名（「第一章 铁砧巷」「第二章 黑铁令」），而那两条正是全书
 * 最重要的地理与物品。所以判据必须加第二个条件：**这个名字在正文里从未作为句子
 * 成分出现过**。百科的「负面效果」只以独立行存在；小说的「铁砧巷」一定进过句子
 * （「铁砧巷在灰江东岸」）。两条都满足才是纯节标题。
 */
export function sectionTitlesOf(chapters: EvidenceChapter[]): Set<string> {
  const body = chapters.map((c) => c.content ?? "").join("\n");
  const s = new Set<string>();
  for (const ch of chapters) {
    const t = (ch.title ?? "").trim();
    if (!t || /^片段\s*\d+$/.test(t)) continue;
    // 去掉章号前缀：「第一章 渡口」→「渡口」；「第一部结局」整体保留（见下）
    const bare = t.replace(/^(?:第[\d一二三四五六七八九十百零〇两]+[章节回卷篇]|Chapter\s*\d+|\d+[、.．])\s*/, "").trim();
    if (bare.length < 2 || bare.length > 14) continue;
    if (body.includes(bare)) continue; // 进过正文＝它是内容，不是纯标题
    s.add(bare);
  }
  return s;
}

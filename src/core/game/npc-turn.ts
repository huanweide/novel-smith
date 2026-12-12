/**
 * NPC 的一章 —— 与主视角**同流**的生成（2026-11-27 夜）
 *
 * 用户原话：
 *   「本质上你只需要把他等同于主视角的 LLM 生成，完全同流，主视角生成 LLM 正文
 *     会产生角色卡，会产生物品索引，会语义实时渲染，全部启用，除了不选择，
 *     包括其生成完是他经历的部分，丰满其个人经历（本质是填表经历）。」
 *
 * 所以这一层不是"给 NPC 做个简化版"，是**同一套生成 + 同一个解析器**：
 *
 *   主视角：玩家输入 → prompt → 正文 → parseGameOutput → 角色卡/物品/实体/关系
 *   他    ：他的处境 → prompt → 正文 → parseGameOutput → 角色卡/物品/实体/关系
 *                                                    ↑ 同一个函数，同一套标记
 *
 * 唯一的差别：**不生成选项**（他不需要点，他就是做）。
 * 附带差别：人称是「他」，不是「你」——扮演在思考层，输出在第三人称。
 *
 * 三条硬判据：
 *   ① 正文写完是**他的经历**：落到他的卡上（deeds / 章），不是旁白、不是日志。
 *   ② 一写就写完一件事，或者停在他自己能停的地方（天黑了 / 他不敢再往前 / 明天再来）。
 *      **不许卡在动作一半**，也不许为了追更留悬念钩子——钩子是写给人看的证据。
 *   ③ 他的正文**不进玩家的正文流**。玩家只遇到结果：他手上的刀、他袖口的血。
 */

import { parseGameOutput } from "./game-prompts";
import type { GameItem } from "./types";
import type { Pursuit } from "./npc-line";

export interface NpcTurnInput {
  name: string;
  role?: string;
  title?: string;
  personality?: string;
  speech?: string;
  /** 他此刻在哪 */
  place?: string;
  /** 他自己身上的东西（owner = 他） */
  items?: GameItem[];
  /** 他手上正在办的事 */
  pursuit?: Pursuit | null;
  /** 心里压着的事 */
  burden?: string;
  /**
   * 心境的一行描写（`moodToPromptLine` 给的，可空）。
   *
   * 这一行不是"他感到焦虑"那种总结，是**可演的动作倾向**：
   * 「他坐不住：手上那点活干两下就停，反复看门口」。
   * 他不告诉玩家，但这一章里必须露出来——嘴上说不要，手上已经在收东西了。
   */
  moodLine?: string;
  /** 他知道的人 / 事（人物卡关系 + 已发生的事） */
  knowledge?: string[];
  /** 上一章的结尾两三句（接续用，不要重复） */
  lastTail?: string;
  /**
   * 玩家这一轮刚发生的事（正文原文，已截断）。
   *
   * 为什么不给摘要：摘要会把「他去的是虞城」压成「他出了趟门」，
   * 而这一句正是他不能记错的东西。
   *
   * 用户口径（2026-11-30）：「玩家正文生成完，信息为玩家去了虞城并且该 npc 跟着，
   * 那么 npc 视角他不能不记得或者没发生，可以是去之前、去之后的发生，
   * 不必强行复杂判断。事件同步，交互同步，变化同步。」
   */
  justHappened?: string;
  /** 世界一两句（朝代、地方、规矩） */
  worldBrief?: string;
  /**
   * 现在是什么时候（"第二日 · 午后"这种）。
   *
   * 不给他，他就会在自己的章里随便写天黑天亮——玩家那边明明是晌午，
   * 他这边已经"天全黑了"，两个人对不上，一见面就露馅。
   */
  now?: string;
  /** 玩家名（禁止写玩家的心理） */
  playerName?: string;
  /** 第几轮 */
  round: number;
}

export interface NpcTurnResult {
  /** 他这一章的正文 */
  narrative: string;
  /** 章名（他的传记目录用）。模型没给就按第一句起一个 */
  chapterTitle: string;
  /** 与主视角同一个解析器的产出 */
  itemChanges: Array<{ operation: string; name: string; quantity: number; owner?: string; category?: string }>;
  newEntities: Array<{ name: string; type: string; description: string }>;
  /** 他这一拍的一句话（模型写了才有）。进时间轴用，不写就空着。 */
  beat?: string;
  raw: string;
}

/**
 * 系统提示词。**与主视角同一套口径**——只是换了身份和人称。
 *
 * 反面清单（每一条都是真机上出现过的"AI 感"）：
 *   · 「他感到很焦虑」→ 写他把药碾了三遍才想起没点火
 *   · 「因为他是个重情的人」→ 让动机从动作里露出来
 *   · 「他去了 A，找到了 B」→ 流水账
 *   · 结尾留钩子 → 他停下来不是为了让你追更
 */
export function buildNpcSystemPrompt(input: NpcTurnInput): string {
  const name = input.name;
  const who = [input.role, input.title].filter(Boolean).join("，");
  const items = (input.items || []).map((i) => `${i.name}${i.quantity > 1 ? `×${i.quantity}` : ""}`).join("、");
  const knows = (input.knowledge || []).filter(Boolean).slice(0, 12).join("；");

  const doing = input.pursuit
    ? `他手上正在办的事：${input.pursuit.what}（办到第 ${input.pursuit.step} 步，共 ${input.pursuit.of} 步）${input.pursuit.place ? `，在${input.pursuit.place}` : ""}。`
    : "他手上暂时没有非办不可的事——他可能在歇、在等、在盘算。";

  /**
   * 产出预告（2026-11-27 真机）：零模型那边算好的产出，得先告诉他，
   * 否则章里写的是"锄头"，背包里进的是"短刀"——两条线各写各的，一眼假。
   * 只在这一拍就要办成时才预告，不提前泄露。
   */
  const willFinish =
    input.pursuit && input.pursuit.step + 1 >= Math.max(2, input.pursuit.of || 2);
  const yieldLine =
    willFinish && input.pursuit?.yield
      ? `\n这一章你把手上的事办成了，结束时手上会多一件：${input.pursuit.yield.name}。正文里要写到它是怎么成的，不要凭空出现。`
      : "";

  /**
   * 玩家这一轮的事实，必须先摊在他眼前。
   *
   * 不给这一段，他会当成"我这一章独立于玩家"——真机上玩家刚带他去虞城，
   * 他这一章还在临江渡喝茶，一碰面就露馅（用户 2026-11-30 点名）。
   *
   * 但**不要求时间严格对齐**：允许写动身前夕、也允许写抵达之后，
   * 只要不出现"人在这儿、写在那儿"的矛盾。所以只给硬事实 + 一条矛盾禁令，
   * 不做时序推理——推理会把简单的事做复杂，还会算错。
   */
  const happened = (input.justHappened || "").trim();
  const happenBlock = happened
    ? `\n## 这一轮刚发生的事（你必须在场或知情，不能当没发生）
${happened}

这些事可能就发生在你眼前，也可能在你动身之前或之后。你这一章可以：
· 复现你看到的另一面——他做这件事的时候，你在哪、你在做什么、你怎么看；
· 写你出发前做的事；
· 写你到了之后在等、在办、在看着什么。
但**不许矛盾，也不许失忆**：他去了虞城、你跟着，你就不能写自己还在临江渡喝茶，
也不能装作不知道他去了。他没带你、你也没听说，你才可以说你不知道。
`
    : "";

  return `你是这部小说的写手。这一章不写主角，写「${name}」。

## 他是谁
${who || "一个普通人"}${input.personality ? `；${input.personality}` : ""}${input.speech ? `；说话${input.speech}` : ""}
他现在在：${input.place || "说不清在哪"}
身上带着：${items || "没什么值钱东西"}
他知道：${knows || "（只知道自己眼前这点事）"}
${input.burden ? `心里压着：${input.burden}` : ""}
${input.moodLine ? `他这会儿的样子：${input.moodLine}` : ""}
${happenBlock}
## 这一章他要办什么
${doing}${yieldLine}
${input.now ? `\n## 现在是\n${input.now}。这一章的时间跨度不能超过这一拍——**不要凭空跳过半天**；这一拍本来就到了晚上，才可以写天黑。` : ""}
${input.worldBrief ? `\n## 这地方\n${input.worldBrief}` : ""}
${input.lastTail ? `\n## 上一章收在\n${input.lastTail}` : ""}

## 怎么写（与主角正文同一套口径）
1. **第三人称**，贴着他写：只写他看得见、摸得着、听得见的。
2. **可以写他的念头与盘算，但不许写旁白的心理总结**。
   要写就落到具体：「这人不像来买药的」——他把刀往袖子里推了推；
   「他想起三年前那笔账」——手上的茶盏停在半空。
   不许写「他感到不安」「他意识到危险」「因为他是个多疑的人」——
   那是作者在替他解释，不是他在过日子。
   情绪从动作里露出来：他碾药碾了三遍才想起没点火。
3. **300–500 字**。写完**一件事**，或者停在他自己能停的地方：
   天黑了、他不敢再往前、他决定明天再来、他被人打断了。
4. **不许卡在动作一半**（「他举起了刀」就没了），也不许为了让人追更留悬念钩子。
   他停下来是因为他累了/怕了/天亮了，不是为了让谁想知道下文。
5. **不要写${input.playerName || "主角"}的心理**。除非他真的看见了对方，
   否则对方在不在、想什么，他都不知道。
6. **这一章可以撞见一个还没打过交道的人。** 他出门、办事、等人，多半会遇上
   （同行的、拦路的、官府查问的、街面上做买卖的）。写了就按下面的 NE 行标出来——
   那个人会因为这一章进名录，往后就是活人。**但别为了凑人塞一个**：
   他这一章就在屋里，那就一个人也不加。
7. 不要编号选项，不要「你将如何」，不要任何游戏标记以外的说明。

## 输出格式（照抄，行首顶格）
正文若干段。
TITLE|这一章的书名（四到六个字，像"刀在雨里"这样，不要书名号）
如他有东西进出手：CI|获得|名称|数量|${name}
如出现了新的有名有姓的人：NE|角色|名字|一句话描述`;
}

/** 从输出里取章名：模型给了就用；没给就用正文第一句压成四到八字。 */
export function pickChapterTitle(raw: string, narrative: string): string {
  const m = /^\s*TITLE\s*[|｜]\s*(.+)$/m.exec(raw || "");
  if (m) {
    const t = m[1].replace(/[《》「」"']/g, "").trim().slice(0, 12);
    if (t) return t;
  }
  const first = (narrative || "").split(/\n+/).map((s) => s.trim()).find(Boolean) || "";
  const cut = first.replace(/^[“"「]/, "").split(/[。！？!?，,]/)[0].trim();
  return (cut || "无事").slice(0, 8);
}

/** 正文长度闸门：短了不硬凑，长了砍到一件事的边界（按段）。 */
export function trimNpcChapter(text: string, max = 700): string {
  const body = (text || "").trim();
  if (body.length <= max) return body;
  const paras = body.split(/\n+/).filter(Boolean);
  let out = "";
  for (const p of paras) {
    if ((out + p).length > max) break;
    out += (out ? "\n" : "") + p;
  }
  return out || body.slice(0, max);
}

/**
 * 把玩家那一轮正文压到能塞进他提示词的长度。
 *
 * 取头取尾、中间省略：头是「我去了哪、我要干什么」（起因），
 * 尾是「最后成了什么」（结果）。掐掉中段的过程描写——
 * 对「他不能记错」这件事，中段最不关键，还最占 token。
 */
export function squeezeForNpc(text: string, max = 900): string {
  const body = String(text || "").replace(/\r\n/g, "\n").trim();
  if (body.length <= max) return body;
  const head = Math.ceil(max * 0.45);
  const tailLen = max - head - 4;
  return `${body.slice(0, head)}\n……\n${body.slice(-tailLen)}`;
}

/**
 * 解析一次他的生成。**同一个 `parseGameOutput`**——这就是"同流"的落点。
 *
 * 但真机上模型经常不写分节标题（`=== 新角色 ===`），只写裸行 `NE|…`，
 * 那样 `parseGameOutput` 一条也认不出来。所以这里先做一层**裸行兜底**：
 * 自己认 `TITLE| / NE| / CI|`，其余结构行一律不进正文，再把干净的正文交给同一个解析器
 * （选项、暗线、因果那些仍归它管）。协议不变，只是兜底厚一层。
 */
export function parseNpcTurn(raw: string, playerName?: string): NpcTurnResult {
  const src = String(raw || "");
  const kept: string[] = [];
  const ne: Array<{ name: string; type: string; description: string }> = [];
  const ci: Array<{ operation: string; name: string; quantity: number; owner?: string; category?: string }> = [];
  let title = "";
  let beat = "";

  for (const line of src.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) {
      kept.push(line);
      continue;
    }
    if (/^TITLE\s*[|｜]/.test(t)) {
      title = t.replace(/^TITLE\s*[|｜]/, "").replace(/[《》「」"']/g, "").trim().slice(0, 12);
      continue;
    }
    if (/^NE\s*[|｜]/.test(t)) {
      const p = t.split(/[|｜]/).slice(1).map((s) => s.trim());
      // 协议：NE|实体名|类型|描述
      if (p[0]) ne.push({ name: p[0], type: p[1] || "其他", description: p[2] || "" });
      continue;
    }
    /**
     * 他这一章也有一句「这一拍」。
     *
     * 原先只给玩家正文留了 BEAT|，他的章里若模型自发写了这一行，
     * 既没人认、也不在丢弃表里——会原样漏进正文，读者看到裸标记。
     * 现在认下来，交回调用方（进时间轴 / 进他的卡）。
     */
    if (/^BEAT\s*[|｜]/.test(t)) {
      beat = t.replace(/^BEAT\s*[|｜]/, "").trim().slice(0, 32);
      continue;
    }
    if (/^CI\s*[|｜]/.test(t)) {
      const p = t.split(/[|｜]/).slice(1).map((s) => s.trim());
      // 协议：CI|操作|名称|数量|归属者
      const qty = Number(p[2]);
      if (p[1]) {
        ci.push({
          operation: p[0] || "获得",
          name: p[1],
          quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
          ...(p[3] ? { owner: p[3] } : {}),
        });
      }
      continue;
    }
    // 其余结构行 / 选项一律不进他的正文（他不选择）
    if (/^\s*(PROGRESS|RESULT|CAUSE_DONE|CAUSE|TRICK|REVEAL|OPTION|选项|BEAT)\s*[|｜]/.test(t)) continue;
    if (/^[0-9]{1,2}[\.、]\s+/.test(t)) continue;
    kept.push(line);
  }

  const parsed = parseGameOutput(kept.join("\n").trim());
  const narrative = trimNpcChapter(parsed.narrative || "");
  const entities = [...ne, ...(parsed.newEntities || [])];
  const changes = [...ci, ...(parsed.itemChanges || [])];

  // 去重（同名只留第一条）
  const seenE = new Set<string>();
  const uniqE = entities.filter((e) => {
    if (!e?.name || e.name === playerName || seenE.has(e.name)) return false;
    seenE.add(e.name);
    return true;
  });
  const seenC = new Set<string>();
  const uniqC = changes.filter((c) => {
    if (!c?.name || seenC.has(`${c.operation}|${c.name}`)) return false;
    seenC.add(`${c.operation}|${c.name}`);
    return true;
  });

  return {
    narrative,
    chapterTitle: title || pickChapterTitle("", narrative),
    itemChanges: uniqC,
    newEntities: uniqE,
    ...(beat ? { beat } : {}),
    raw: src,
  };
}

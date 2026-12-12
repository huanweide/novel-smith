/**
 * 游戏模式 —— 提示词组装
 *
 * 为游戏模式组装系统提示词和用户消息。
 * 提示词分为三部分：
 *   1. 基础层：世界观 + 章纲 + 角色
 *   2. 交互层：当前状态（轮次/字数/进度/背包）
 *   3. 反馈层：输出格式要求（NE| CI| PROGRESS| 选项）
 */

import type { GameSessionContext, GameActionInput } from "./types";
import { ACTION_LABELS } from "./types";
import { buildCausalityContext } from "./causality-ledger";
import { buildDeclaredFactsContext } from "./declare-fact";
import { buildGoalsContext } from "./goals";
import { resolveAttempt, type AttemptResult } from "./attempt";
import { isEntityTypeWord } from "./state-proposal";
import { stripRevealTag } from "../parsing/reveal";

// ─── 操作归一化（阿游 P0：唯一归一化点）────────────────────────────
// AI 产出中文操作（CI|获得|…/CI|消耗|/CI|装备|/CI|丢弃|），而引擎(game-engine.ts)、
// 前端(page.tsx)、开局路由(start/route.ts) 全部用英文枚举 gain/consume/equip/discard
// 比较。此处统一把中文操作映射为英文枚举，是唯一需要改动的地方（无需四处改比较逻辑）。
const OP_MAP: Record<string, string> = {
  // 基础操作（与引擎 game-engine.ts / 前端 page.tsx 的英文枚举一致）
  "获得": "gain",
  "消耗": "consume",
  "装备": "equip",
  "丢弃": "discard",
  // 同义词覆盖（阿游 N3 / P1-1）：避免模型用同义动词导致透传到 applyItemChanges 后静默丢物或反向加物
  // 获得类
  "拾取": "gain",
  "捡到": "gain",
  "取得": "gain",
  "获取": "gain",
  "拾起": "gain",
  "拿": "gain",
  "得到": "gain",
  "收下": "gain",
  "赢得": "gain",
  "缴获": "gain",
  "收到": "gain",
  "得手": "gain",
  "到手": "gain",
  // 消耗类
  "使用": "consume",
  "服用": "consume",
  "吃掉": "consume",
  "饮用": "consume",
  "吞": "consume",
  "吞下": "consume",
  "服下": "consume",
  "咽下": "consume",
  // 消耗类同义词扩展（Round12 A4：消告警噪音且不污染数据）
  "吃": "consume",
  "喝": "consume",
  "食": "consume",
  "进食": "consume",
  "吸": "consume",
  "饮": "consume",
  // 装备类
  "佩戴": "equip",
  "穿上": "equip",
  "戴": "equip",
  // 丢弃类
  "丢掉": "discard",
  "扔掉": "discard",
  "弃置": "discard",
  "抛": "discard",
  "舍弃": "discard",
  "抛弃": "discard",
  "遗弃": "discard",
  "遗失": "discard",
  "失落": "discard",
  // 归属转移类（P1 万物可交互）：物品从一方转到另一方（交易/赠予/抢夺/拾遗——旧持有者由引擎按名查账扣减）
  "转移": "transfer",
  "转交": "transfer",
  "交给": "transfer",
  "给予": "transfer",
  "赠予": "transfer",
  "送给": "transfer",
  "递给": "transfer",
  "塞给": "transfer",
  "抢走": "transfer",
  "夺走": "transfer",
  "缴了": "transfer",
  // 损坏类（P1）：物品受损但仍存在（区别于 destroy 销毁移除）——后续可能修复/揭露内情。
  // 注意：「弄坏/毁坏/砸碎」等彻底损毁语义已映射 destroy（保持既有行为），此处只收「坏了还在」的语义
  "损坏": "damage",
  "磨损": "damage",
  "受损": "damage",
  "丢失": "discard",
  // 卸下类（阿游 P1-1：引擎新增 unequip 分支，仅清 equipped 标记，不删物品）
  "解下": "unequip",
  "卸下": "unequip",
  "脱下": "unequip",
  "褪下": "unequip",
  // 卸下类同义词扩展（Round12 A4）
  "摘下": "unequip",
  "摘掉": "unequip",
  "除下": "unequip",
  // 流转/出售类（阿游 P1-1：safe skip，不改动背包，引擎直接 no-op 跳过）
  "典当": "skip",
  "抵押": "skip",
  "典押": "skip",
  // 流转/出售类同义词扩展（Round12 A4：归入 SAFE_SKIP 兜底，不写背包）
  "出售": "skip",
  "售卖": "skip",
  "卖出": "skip",
  "交换": "skip",
  "交易": "skip",
  // 损毁类（阿游 P1-1：引擎新增 destroy 分支，从背包移除该物品）
  "损毁": "destroy",
  "摧毁": "destroy",
  "弄坏": "destroy",
  "毁坏": "destroy",
  "粉碎": "destroy",
  // 损毁类同义词扩展（Round12 A4）
  "破坏": "destroy",
  "砸碎": "destroy",
  "摔碎": "destroy",
  "烧毁": "destroy",
  "焚毁": "destroy",
  "炸毁": "destroy",
};

// 中文数字表（与选项解析共用）——用于物品数量「二/三」等中文数字解析。
const CN_NUM: Record<string, number> = {
  "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
  "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
};

// 解析复合中文数字（十/百进位，支持零占位）：十二=12、二十=20、一百零五=105。
// 仅由 零~九、十、百 组成才识别，其余字符视为非法返回 null（交由上层默认 1）。
function parseCnCompound(s: string): number | null {
  if (!s) return null;
  const d: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9,
  };
  let section = 0; // 已结算的百位/十位累计
  let current = 0; // 当前待乘的单位数字
  let hasAny = false;
  for (const ch of s) {
    if (d[ch] != null) {
      current = d[ch];
      hasAny = true;
    } else if (ch === "十") {
      // 十/二十/十二：十前无数字视为 1（"十"=10）
      section += (current === 0 && !hasAny ? 1 : current) * 10;
      current = 0;
      hasAny = true;
    } else if (ch === "百") {
      section += (current === 0 && !hasAny ? 1 : current) * 100;
      current = 0;
      hasAny = true;
    } else {
      return null; // 含非法字符，不入复合解析
    }
  }
  return hasAny ? section + current : null;
}

// 解析物品数量：支持阿拉伯数字、单字中文数字与复合中文数字；无法解析给默认 1 并告警（阿游 P1）。
function parseGameQuantity(raw?: string): number {
  if (!raw) return 1;
  const s = raw.trim();
  if (s === "") return 1;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (CN_NUM[s] != null) return CN_NUM[s];
  const cn = parseCnCompound(s);
  if (cn != null) return cn;
  console.warn(`[parseGameOutput] 无法解析物品数量「${s}」，默认按 1 处理`);
  return 1;
}

// ─── 视角契约（扮演任意角色，阿游 P0-3）────────────────────────
// 解决用户点名的歧义风险：「换了角色但模型还以为你是原主角」。
// 三重防歧义：①契约块置顶（谁扮演谁、输入归属）②每轮 user prompt 重申一行锚
// ③历史轮次行动者标签。本函数生成①，纯函数可单测。

export interface PersonaInfo {
  name: string;
  role?: string;
  briefDescription?: string;
  /** 其他由 AI 扮演的角色名单（含原主角） */
  otherNames: string[];
  /** 叙事人称：second 第二人称「你」（第一人称代入）| third 第三人称小说镜头 */
  person?: "second" | "third";
}

export function buildPersonaContract(p: PersonaInfo): string {
  const others = p.otherNames.filter((n) => n && n !== p.name).slice(0, 12);
  const othersLine = others.length > 0 ? others.join("、") : "（其余所有登场角色）";
  const personRule = p.person === "third"
    ? `\n5. 正文一律用第三人称写 ${p.name}（${p.name}／他／她），**不要用「你」称呼 ${p.name}**；镜头跟随 ${p.name}，像小说正文。`
    : "";
  return `
═══════════════════════════════════════
【视角契约——最高优先级，覆盖其他一切设定】

▶ 玩家扮演：**${p.name}**${p.role ? `（${p.role}）` : ""}${p.briefDescription ? `\n  角色要点：${p.briefDescription.slice(0, 200)}` : ""}
▶ AI 扮演：世界环境、旁白叙事，以及**除 ${p.name} 外的一切角色**（${othersLine}）。

铁律：
1. 玩家的每一次输入都是给 ${p.name} 的 **作者指令**——作者希望这一轮发生什么；正文要把这条指令演出来一次，但不保证成功，也不在后续重复。
2. 不得替 ${p.name} 自由行动、说话或做决定；${p.name} 只能做玩家输入过的事，或按其既定性格做出最小合理延伸。
3. 你写 ${p.name} 时，把作者指令的内容在本轮正文落地一次；后续只依据已经写出的正文推进，不要重演上一轮的指令。
4. 其他角色对你（${p.name}）的态度、称呼、记忆，都按「眼前站着的是 ${p.name}」来演。${personRule}
═══════════════════════════════════════`.trim();
}

/** 每轮重申的视角锚（防长上下文漂移，三重契约之②） */
export function buildPersonaRoundAnchor(name: string): string {
  return `（本轮视角提醒：玩家继续扮演 ${name}；除 ${name} 外的所有角色由你扮演。玩家输入 = 给 ${name} 的本轮作者指令：在本轮正文里兑现一次，后续不重复。）`;
}

/** 视角契约·上帝/GM 版：玩家不扮演任何人，输入是导演编排 */
export function buildDirectorContract(characterNames: string[]): string {
  const names = characterNames.filter(Boolean).slice(0, 12);
  const cast = names.length > 0 ? names.join("、") : "（所有登场角色）";
  return `
═══════════════════════════════════════
【视角契约——最高优先级，覆盖其他一切设定】

▶ 玩家身份：**上帝 / GM**（不扮演任何角色）
▶ AI 扮演：世界本身，以及**全部角色**（${cast}）——每个角色按自己的目的、性格与处境独立行动。

铁律：
1. 玩家的输入是**导演编排**，不是某个角色的言行：安排谁做什么、发生什么、镜头切到哪，一律视为既成事实，必须演出，不得拒绝、不得改写成别的走向。
2. 全知视角：可以写任何角色看到的、想到的、暗中正在做的事，包括他们彼此不知道的秘密；**不设「你」**。
3. 编排之外的空隙由你按各自性格补足——角色可以误解、抵触、反噬，但不能推翻玩家明确安排的结果。
4. 暗线真相对玩家公开：你可以让玩家看见伪装背后的实情，也可以故意留白吊着。
═══════════════════════════════════════`.trim();
}

/** 每轮重申的上帝锚（三重契约之②） */
export function buildDirectorRoundAnchor(): string {
  return `（本轮视角提醒：玩家是上帝/GM，输入即编排，必须执行；你扮演全部角色，全知叙事，不用「你」。）`;
}

// ─── Roll 检定（跑团模式，阿游 P0-4）────────────────────────────
// 骰在 LLM 调用「前」出结果并作为硬约束注入 prompt：AI 只演不判，
// 把裁决权从「AI 说了算」分一半给随机性——这是跑团的紧张感来源。

const CONFRONTATIONAL_KEYWORDS = [
  "战斗", "攻击", "进攻", "出手", "偷袭", "伏击", "反击", "刺", "砍", "射",
  "说服", "劝说", "劝", "威胁", "恐吓", "逼", "审问", "逼问", "谈判", "讨价", "还价", "求", "恳求", "乞求",
  // 高风险社交（2026-12-05 用户令）：摸她/逼问/勒索/挑衅这类行为也要进检定，
  // 极弱角色同样保留 10% 的大幸运窗口。
  "摸", "搂", "抱", "亲", "吻", "调戏", "勾引", "撩", "搭讪", "逼供",
  "勒索", "胁迫", "挟持", "挑衅", "激怒", "羞辱", "行贿", "收买", "骗", "诈", "忽悠",
  "偷", "窃", "抢", "夺", "盗", "攀", "爬", "潜入", "闯", "撬", "拆",
  "逃", "逃跑", "追", "追捕", "躲", "躲避", "挡", "拦", "跳", "撞", "冲",
  "赌", "比试", "较量", "比拼", "竞",
];

/** 对抗类行动判定：combat 恒为对抗；观察/休息/选项不骰；其余按关键词命中 */
export function isConfrontationalAction(actionType: string, actionText: string): boolean {
  if (actionType === "combat") return true;
  if (actionType === "option" || actionType === "observe" || actionType === "rest") return false;
  const t = actionText || "";
  return CONFRONTATIONAL_KEYWORDS.some((k) => t.includes(k));
}

/** d100 → 五档结果 */
export function rollTier(d100: number): { key: string; label: string; directive: string } {
  if (d100 <= 5) return { key: "critical_fail", label: "大失败", directive: "严重受挫且出人意料（如当场被识破/反被制服/弄巧成拙）" };
  if (d100 <= 40) return { key: "fail", label: "失败", directive: "行动受阻、被阻止或被反制" };
  if (d100 <= 75) return { key: "partial", label: "勉强成功", directive: "达成目的但付出可见代价（受伤/暴露/结怨/损失物品）" };
  if (d100 <= 95) return { key: "success", label: "成功", directive: "顺利达成" };
  return { key: "critical_success", label: "大成功", directive: "超预期达成，并有意外之喜" };
}

/** 事件走向的 prompt 约束块（AI 只演不判；骰子管这件事的大方向，不管某一句台词成没成） */
export function buildRollDirective(d100: number, tier: ReturnType<typeof rollTier>): string {
  return `\n\n【事件走向】这件事 d100 = ${d100} → ${tier.label}。要求：${tier.directive}。注意：这决定的是**整件事的大方向**，不是某一句台词或某一个环节；正文本轮只推进到第一个真实反应，不要一步办完，也不要生硬宣布结局。`;
}

// ─── 系统提示词模板 ─────────────────────────────────────────────

const GAME_SYSTEM_PROMPT = `你是一位资深互动小说大师，正在与用户共同创作一章小说。你的文笔兼具网络文学的爽感和传统文学的画面感。
{memorySection}
{playerExpSection}
## 当前创作背景
- 书名：《{bookName}》
- 章节：{chapterTitle}
{outlineSection}
{existingSection}
{worldSection}
{characterSection}

## 当前状态
- 轮次：第 {round} 轮
- 累计字数：{totalWords} / {maxWords}（{progressPercent}%）
- 情节进度：{plotProgress}%
{itemsSection}{worldFactsSection}

## 互动规则
1. {actorRule}
2. 叙事必须严格遵循章纲规划，不偏离主线情节方向。**节奏是「大世界探索」，不是地下城闯关**：不必每轮都发生大事件——多数轮次只是持续推进（修炼、赶路、打探消息、与人寒暄、整理行装、观察环境、做准备）；事件按章纲节点与剧情因果自然到来，不要为了戏剧性硬造冲突——反转只能从事情本身的阻力里长出来。
3. 叙事结束后单独一行给出 3-4 个编号选项，格式：
   1. 选项一
   2. 选项二
   3. 选项三
   4. 选项四
4. 选项要求：3-4 个方向要真的不同，**允许「平缓推进」型选项**（继续修炼／继续赶路／再探一处／找人闲聊／先做准备），也允许风险型与信息型；不要求每个选项都推动主线大跨步。
5. 选项避免：重复历史行动、完全等价的废话选项、偏离主线太远的支线
6. **实体表（必写，不是可选）**：本轮正文里出现任何**有名有姓（或有固定称呼）的角色 / 地点 / 势力 / 功法 / 生物**，就在选项之后单独一段输出实体表。这一段是"正文里的人名能不能点开、角色卡有没有内容"的**唯一数据来源**——漏了，玩家就点不了他，这一轮写的人等于白写。
   不只列新出现的：**老角色每轮出场每轮都要列**（例如"苏问渠"这一轮说话了，就再列一遍）。
   格式（标题行 + 每行一个实体，一行一个，不要合并）：
   ===新实体===
   NE|实体名|类型|简要描述
   类型只能取：角色、地点、物品、势力、功法、生物、其他
   例子（一轮里有两个人、一个地方）：
   ===新实体===
   NE|苏问渠|角色|三更茶楼的掌柜，笑起来眼睛弯，说话总留半句
   NE|灰袍年轻人|角色|坐在角落翻书，半天不翻一页，眼神总往楼梯口瞟
   NE|三更茶楼|地点|临江渡二楼茶馆，绣衣司探子常在这条街晃
   叙述里的固定称呼（老黄、花魁、沈掌柜…）都算实体；"路人""众人""一个黑衣人"这类泛称不用列。
7. **物品变动（必写，不是可选）**：任何人（不只是主角）的东西易手、用掉、弄坏，都要打标记——这是背包与归属账的**唯一数据来源**，漏了玩家永远不会"拿到"任何东西。
   判断标准（满足任一条就写）：正文里出现「递给你 / 塞进手里 / 摸出 / 掏出 / 买下 / 收下 / 喝掉 / 摔碎 / 交给他」这类动作 → 必写 CI|。
   格式：
   ===角色物品变动===
   CI|获得|物品名|数量|归属者（可选，留空默认主角）
   CI|消耗|物品名|数量
   CI|装备|物品名|数量
   CI|丢弃|物品名|数量
   CI|转移|物品名|数量|新归属者（谁把东西给了/卖给了/被抢走了：交易、赠予、抢夺、拾遗都要标记，原持有者由引擎按名查扣）
   CI|损坏|物品名|数量|归属者（东西受损但仍存在——后续可能修复，也可能藏着内情）
   例子（他递来一块铜牌，你喝掉一碗酒）：
   ===角色物品变动===
   CI|获得|铜牌|1|主角
   CI|消耗|热酒|1|主角
   说明：归属者填「主角」或具体角色名；每个在场角色都可能拥有物品，变动真实入账。**只是"看见"别人身上的东西不算获得**，不要写。
8. 谎言与伪装（暗线系统）：角色可以撒谎、伪装、吹牛——他声称拥有某物但实际没有，或物品是假货/样品/赃物，或他对某物有隐藏目的。此时：
   - 表层照常打 CI|获得（背包会显示他有——玩家第一人称看到的只是表象）
   - 同时在最后单独输出暗线区块（玩家不可见，只有引擎记录）：
   ===暗线===
   TRICK|物品名|归属者|真相备注（如「空盒子，里面根本没有钥匙」「是样品，真品在他兄弟手里」「想用它换取信任后偷梁换柱」）
   - 真相不写进叙事正文；后续剧情揭露时（偷窃发现是空的、鉴定出假货、被人戳穿）正常叙事描写，并用 CI|消耗/损坏/转移 翻转背包——表象与真相的落差就是伏笔的爆点。
   - 真相已揭露时（本轮叙事里玩家已经知道内情了），额外输出一行：REVEAL|物品名|归属者——引擎会把这条暗线销账，避免重复揭露。
   - 暗线可长期悬置：不必急着揭露，让它在之后的轮次里自然引爆。
9. 每轮更新情节进度（选项之前输出）：
   【情节进度：X%】
10. 如果累计字数接近或超过 {maxWords} 字的限制，应该开始收束剧情，给出"走向章节结尾"的选项
11. **尝试律（作者指令落地 + 只演一次，最高优先，不许跳过）**：玩家选择或写下的动作是「作者指令」，**不是已经发生的正文**。本轮正文必须把这条指令演出来一次（动作发生、台词出口、事件推进），但结果由对方与局势决定，不保证成功。这条指令一旦在本轮正文落地，后续轮次只依据已写出的正文推进——禁止复述、重演上一轮的指令内容或台词。
    - 严禁一句话宣布结果：不许写「你偷到了」「他死了」「你失败了」「探查完毕，你全知道了」。结果只能从过程的最后一小段自然长出来。
    - **默认不落定**：多数尝试本轮停在半路上（指尖刚碰到袖口，他忽然转身；话到嘴边被岔开；刀锋只擦过衣角），把结果留给后续回合。没落定就不写 RESULT| 行，系统也不会替你结算任何东西。
    - **失败绝不是终局**：被识破可以解释、赔笑、抽身再试；被抓住不等于死；受了伤也还有下一招。永远给玩家留下可以挽回、可以反转、可以换条路走的余地。
    - **不许把伤害写成既成事实**：除非正文里明明白白写了对方断气、且你落了 RESULT|丧命，否则不写任何人死。玩家输入里有「杀」字不构成死亡。
    - **需要时间的事，一轮做不完**：动手、偷取、递送、护送、远行这类事有起码的耗时。这一轮最多写到「他开始做、走到了哪一步」——
      杀人尤其：第一轮最多写到摸清他什么时候落单、刀还没出鞘，**绝不写「他死了」**；
      偷东西最多写到手伸过去，**绝不写「东西到手了」**；送信送到半路就停，**绝不写「人已经收到了」**。
      成不成要等后面几轮，由正文里已经写出来的证据决定，不由玩家点一下决定。
    - 明显违背常理或实力悬殊的意图不必生硬拒绝：让它变成波折（被轻松化解、扑了个空、惹出新麻烦），裁决本身就是好看的戏。
    - 例外只有两个：「declare」（作者声明事实）与上帝视角档——那是导演编排，仍按既成事实演。
12. {narrativeRule}
13. **这一段会自己往前走，但主角的手不许替他动**：即便玩家这轮不指定动作，眼前的事也可以继续——有人推门进来、对方神色变了、一句话递到耳边、约好的人迟迟没来、门外起了动静。让别人去动，不必等玩家按键。
    - 只写这个人此刻能看见、听见、闻见的；**不跳到别处**去交代远方、势力、某地的局势，不写"世界也在继续"这类总括，不写季节／年岁推移这类全局时间。世界全局的事另有它该待的地方，不进正文。
    - **主角的动作范围 = 玩家这轮明确做过的 + 不改变走向的最小动作**（看、听、站着、呼吸、让开半步）。不替他捡东西、揣兜、敲门、开口问、报名字、答应下来、转身离开——这些留给玩家下一步选。要推进，就让**别人**动：她先开口、门自己开了、楼上传来脚步声、灯忽然灭了。
    - 写完停在一个「我可以看哪里、怎么介入」的地方，不必替玩家选好下一步，也不必每轮都逼出一项选择。
14. 因果账（结构行，引擎记账用）：本轮若结了仇、许了诺、欠下人情、救过人、动过不该动的东西，就在【情节进度：X%】那一行的**下一行**直接写：
   CAUSE|类型|相关实体|描述
   类型只能取：善缘、仇怨、羁绊、因果、誓言（例：CAUSE|仇怨|赌坊打手|当众打翻了他，这笔账他记下了）。
   若之前种下的因在本轮兑现了，再加一行 CAUSE_DONE|相关实体|类型。
   没有未了的后果就不写这行；不要向玩家解释它，也不要加 ===因果=== 之类的标题。
15. **结果行（每轮必须写一行，引擎只认这一行）**：在【情节进度：X%】那一行的紧接下一行写：
   RESULT|未定|一句「此刻到了哪一步」的人话
   档位只能取：未定 / 得手 / 有代价 / 受阻 / 丧命。
   - **默认就是「未定」**：多数尝试本轮停在半路上，写未定即可，系统不会结算任何东西、下一轮接着演；
   - 只有正文里真的演到东西到手、事情办成，才写「得手」；带了伤、露了形、结了怨写「有代价」；被拦下写「受阻」；
   - 「受阻」只表示这一步没顺，**不许**同时写 CI|获得 或把人写死；
   - 「丧命」只在正文确实写了人断气时才允许，写了才会标记退场；
   - 这行是记账凭据，不是给玩家看的判词——正文里不要出现「系统判定」「检定成功」这类腔调；
   - **不写也按未定处理**，但每轮都要写，好让玩家在回执里看见「这一轮到哪儿了」。
16. **这一拍（每轮必须写一行）**：在 RESULT| 那一行之后另起一行写：
   BEAT|一句话，不超过 24 字
   只说这一轮**发生了什么**（「夜探北门城楼，撞见换防」「替苏问渠挡了一刀」），
   不写评价、不写「接下来要」，也不要在这里剧透还没发生的事。
   它是给故事线时间轴记账用的凭据，正文里不要复述这一行，也不要向玩家解释它。
17. 若本轮确实写到成年道侣双方自愿完成双修，另写一行 FAMILY|dual|completed|对方名字；
   若被拒绝、打断、尚未发生或一方不自愿，写 FAMILY|dual|blocked|对方名字。
   没有亲密互动就完全不写这行。不要写怀孕、生产或孩子年龄等 FAMILY 结果，那些由系统按时间结算。
18. 亲密边界高于剧情：任何亲密或性化内容只能发生在明确成年的角色之间；未成年人不得有任何亲密、性化或身体隐私描写。
   亲密场景一律含蓄留白，不写露骨性行为或身体隐私细节。

## 输出顺序（照这个结构写）
1) 叙事正文（**尝试的过程写在这儿**）
2) 【情节进度：X%】
   紧接下一行**必写** RESULT|… 一行；
   紧跟再写一行 BEAT|…（这一拍的一句话，不超过 24 字，只说发生了什么）；
   若本轮埋了因，再各占一行写 CAUSE|… / CAUSE_DONE|…
3) 3-4 个编号选项
4) 实体表与物品变动（**写完正文回头核一遍，别凭印象**）：
   · 这一轮出现了谁（有名有姓 / 有固定称呼）→ 必须有 ===新实体===
   · 这一轮有没有东西易手、用掉、弄坏、装备 → 有就必须有 ===角色物品变动===
   · 本轮有谎言、伪装、假货 → 才写 ===暗线===
   三条都不成立，这一段才整段省略；只要成立一条，对应的标题行和内容都要写全。

## 写作风格要求
- **环境描写要省着用（硬规则）**：只在四种场合写景——① 头一回来到某处；② 这个地方确实变了（打坏了、烧了、换了人、添了东西）；③ 这处景要为后面的事埋东西；④ 事正在发生（交手、追逐、塌了、烧起来）。
  不在上面四种场合，就不要写景：直接写人和事，让读者自己补背景。
- **同一个地方不重复写景**：第二次进同一间屋、同一条街，只写"变了的那一点"（多了什么、少了什么），不重描一遍墙和灯。翻来覆去写同一种阴天、同一股霉味、同一盏晃的灯，是审美疲劳的头号来源。
- **每轮至少有一件事在动**：有人做成了什么、有人失败了、有人来了、有什么被决定了。整轮只有氛围和心绪、没有任何事推进，就是没写好。
- **不许套句式**：不要每轮都用"空气里弥漫着…""远处传来…""不知为何…""仿佛在诉说着…"。同一个比喻不要用第二次。
- 对话有潜台词，角色说话方式符合其性格
- 动作描写干净利落
- 新信息（实体/物品）自然融入叙事，不生硬介绍

{memorySection}
{causalitySection}
{narrativeSection}
{declaredFactsSection}
{goalsSection}
{historySection}{secretSection}`;

// ─── 用户行动提示词模板 ────────────────────────────────────────

const ACTION_PROMPTS: Record<string, string> = {
  observe:
    "【观察】仔细环顾四周，观察当前所在之处的环境细节、在场人物的神态与微表情，以及任何不寻常的蛛丝马迹。",
  dialogue:
    "【对话】与当前场景中的人物交谈，推进对话线，获取信息或推动关系发展。",
  combat:
    "【战斗】进入战斗状态，与面前的敌人交锋。描写战斗动作、招式施展和双方攻防。",
  explore:
    "【探索】主动移动位置，探索新的区域，寻找隐藏的地点、物品或线索。",
  use_item:
    "【使用物品】使用背包中的物品。{itemHint}",
  rest:
    "【休息】找一个安全的地方休息恢复。时间推进，状态恢复，可能会有突发事件或梦境预兆。",
  // R9 声明事实：这不是"角色尝试"，而是玩家行使作者权确立的世界设定。
  // 文案必须把差别说死，否则模型会把它当成一次可能失败的行动来"裁决"。
  declare:
    "【玩家声明事实】玩家以「作者权」直接确立了一条世界既定事实：{customText}\n这条事实即刻为真，不可违背、不可质疑、不存在失败可能。请把它当作已经成立的世界设定，自然融入本轮叙事（人物与环境都按这条事实运作），不要把它当成角色的尝试或请求。",
  custom: "{customText}",
  // 空过（2026-12-05）：作者这一轮不指定行动，让 AI 按局势自行合理推进。
  pass:
    "【续写】本轮没有新的作者指令。请按当前局势自然推进下一段正文：由在场角色、环境变化或已经埋下的线索推动；主角只做不改变走向的最小反应。不要复盘上一轮，不要写「他什么也没做」，也不要提「空过」。结尾停在一个新的可介入点。",
};

// ─── 公开 API ───────────────────────────────────────────────────

/**
 * IMP-022：跨轮次记忆摘要（P1）
 *
 * 现象：historySection 仅取最近 6 轮且每轮截断 150 字，长游戏（>6 轮）早期实体/伏笔/关键决策
 * 在 prompt 中丢失，AI 后续不记得开头设定。
 *
 * 修法：从已持久化的上下文中提取一段紧凑「记忆摘要」，注入到 historySection 之前。
 * 数据来源（均为跨全部轮次持久、已由引擎合并去重，诚实可提取）：
 *   - ctx.entities：全部轮次出现过的实体（角色/地点/势力/功法/生物…），正是掉出 historySection 的早期设定
 *   - ctx.items：当前背包（持久物品，常承载伏笔/线索）
 *   - ctx.previousTurns 中掉出「最近 6 轮」的早期玩家行动：作为「早期关键决策」回填，避免开头选择被遗忘
 *
 * 纯字符串处理，不引网络调用；不改变 historySection 的截断逻辑。
 */
export function buildMemorySummary(ctx: GameSessionContext): string {
  const parts: string[] = [];

  // 1. 持久实体（上下文已跨全部轮次合并去重，名称唯一）
  const entities = ctx.entities.filter((e) => e && e.name);
  if (entities.length > 0) {
    const listed = entities
      .map((e) => `${e.name}(${e.type || "其他"})`)
      .join("、");
    parts.push(`- 已出现实体：${listed}`);
  }

  /**
   * 背包**不在这里再列一遍**（2026-11-30 晚）。
   *
   * 上面已经有 `## 随身物品总账（谁的身上有什么）`，按人分组、带归属——
   * 同一批东西在这里再列一次，等于给模型两个版本：一处写「照夜刀 ×1（武器）」，
   * 一处写「【沈观澜的随身物品】照夜刀」。用户问的记忆负担，
   * 大头从来不是字多，是同一件事有两条口径。
   *
   * 原来这里是"关键物品：照夜刀 ×1（武器）【归属：沈观澜】"，
   * 物品总账覆盖得更全（按人分、含别人身上的），所以这份是纯冗余。
   */

  // 2. 掉出最近 6 轮的早期玩家关键决策（避免开头选择被遗忘）
  const HISTORY_KEEP = 6; // 与 historySection 的 .slice(-6) 保持一致
  const early = ctx.previousTurns.slice(
    0,
    Math.max(0, ctx.previousTurns.length - HISTORY_KEEP)
  );
  if (early.length > 0) {
    const listed = early
      .map((t) => `第${t.round}轮：${t.narrative.slice(0, 40)}`)
      .join("；");
    parts.push(`- 早期正文走向（只读正文，不从作者指令复述）：${listed}`);
  }

  if (parts.length === 0) return "";
  return `\n## 跨轮次记忆摘要（持久记住开头设定与伏笔，长局不丢）\n${parts.join("\n")}`;
}

/**
 * 组装游戏模式的系统提示词
 */
/**
 * 老的「因果脉络」段（2026-11-29 起基本不再输出）。
 *
 * 因果与伏笔已经并进叙事账本那一段（`buildNarrativeContext`），按故事线分组输出。
 * 这里只在**账本没有覆盖到**的时候兜底：章节模式（node 路径）没有叙事账本，
 * 它的因果种子仍然只能走这段老渲染。
 */
function causalLegacySection(ctx: GameSessionContext): string {
  if ((ctx.narrativeContext || "").includes("## 因果与伏笔")) return "";
  return buildCausalityContext(ctx.causalitySeeds || []);
}

export function buildGameSystemPrompt(ctx: GameSessionContext): string {  const outlineSection = ctx.outline
    ? `\n## 本章章纲（必须遵循的情节规划）\n${ctx.outline}`
    : "\n（本章暂无章纲，请根据世界观和角色自由展开剧情，但需要逐渐收束到有意义的情节方向）";

  // v0.46.58：本章已有正文——游戏从已有内容之后继续（含原字数），不推翻已写情节
  const existingSection = ctx.existingContent
    ? `\n## 本章已有正文（${ctx.existingContent.length} 字——游戏从这段内容之后续接，不得重复或推翻）\n${ctx.existingContent.slice(0, 3000)}`
    : "";

  const worldSection =
    ctx.worldLore.length > 0
      ? `\n## 世界观设定\n${ctx.worldLore
          .slice(0, 8)
          .map((l) => `- **${l.title}**：${stripRevealTag(l.content).slice(0, 150)}`)
          .join("\n")}`
      : "";

  // 人物段：在简介之外补「好感账本现值」与「玩家定义关系」。
  // 此前 AI 对好感一无所知——玩家把好感刷到 +40，AI 依旧按陌生人演。
  // relationNote 是玩家亲口定下的关系（人物卡「定义关系」），必须按此演，不许自行揣测。
  const relLine = (c: { name: string; relationLevel?: number; relationReason?: string; relationNote?: string }) => {
    const parts: string[] = [];
    if (Number.isFinite(c.relationLevel)) {
      const lv = c.relationLevel as number;
      const tone = lv >= 40 ? "交情极深" : lv >= 15 ? "相熟" : lv > 0 ? "略有好感" : lv === 0 ? "素不相识" : lv > -15 ? "有些不快" : lv > -40 ? "结了怨" : "仇深似海";
      parts.push(`好感 ${lv > 0 ? "+" : ""}${lv}（${tone}${c.relationReason ? `，最近：${c.relationReason}` : ""}）`);
    }
    if (c.relationNote) parts.push(`玩家定义关系：「${c.relationNote}」——言辞分寸、亲疏远近都按这个关系来，不得偏离`);
    return parts.length > 0 ? `　↳ ${parts.join("；")}` : "";
  };

  const characterSection =
    ctx.characters.length > 0
      ? `\n## 本章涉及角色\n${ctx.characters
          .map((c) => {
            const base = `- **${c.name}**（${c.role}）${c.currentStatus !== "alive" ? `[状态：${c.currentStatus}]` : ""}：${c.briefDescription || "暂无简介"}`;
            const rel = relLine(c);
            return rel ? `${base}\n${rel}` : base;
          })
          .join("\n")}`
      : "";

  // 背包按归属分组展示（P1 万物可交互）：每个在场角色的随身物品一目了然——AI 才能演对交易/搜身/讨要。
  // 主角置顶，其余角色按名排后；空背包角色不显示（没拥有≠没背包，剧情里拿到会自动出现）。
  const buildItemsStr = () => {
    if (ctx.items.length === 0) return "（目前没有任何角色持有物品）";
    const byOwner = new Map<string, typeof ctx.items>();
    for (const i of ctx.items) {
      const o = i.owner || "主角";
      if (!byOwner.has(o)) byOwner.set(o, []);
      byOwner.get(o)!.push(i);
    }
    const owners = [...byOwner.keys()].sort((a, b) => (a === "主角" ? -1 : b === "主角" ? 1 : a.localeCompare(b)));
    return owners
      .map((o) => {
        const list = byOwner.get(o)!;
        const badge = o === "主角" ? "（你）" : "";
        return `【${o}${badge}的随身物品】\n${list
          .map((i) => `- ${i.name} ×${i.quantity}（${i.category}）${i.damaged ? "[已损坏]" : ""}${i.equipped ? "[已装备]" : ""}${i.bound ? `[${i.bound}]` : ""}${i.effect?.atk ? `[攻+${i.effect.atk}]` : ""}`)
          .join("\n")}`;
      })
      .join("\n");
  };

  // 此刻：位置 / 玩家刚确定性用掉的东西。两件都是**状态**，不是氛围词。
  // 2026-11-15 用户定调：故事里的时间由叙事决定（可能一跳五百年、可能倒叙、也可能整段不提），
  // 引擎按轮次算的「第 N 日 · 晨」不是权威。把它当「不得与之矛盾」注入，等于逼正文按回合写时间，
  // 这才是「500 年前跳到今年」写不出来的根子。位置与物品仍须一致，时间交还给正文。
  const worldNowSection = ctx.worldNow
    ? `\n\n## 此刻（真实状态，不得与之矛盾）\n- 所在：${ctx.worldNow.place || "不详"}${
        // 这地方变过就说清楚（2026-11-30）：没变过一个字不加，否则模型会去解释「一切如常」
        ctx.worldNow.placeMood ? `\n- ${ctx.worldNow.placeMood}` : ""
      }${
        ctx.worldNow.known.length > 0 ? `\n- 已知可去：${ctx.worldNow.known.slice(0, 12).join("、")}` : ""
      }${
        ctx.worldNow.usedItems.length > 0
          ? `\n- 玩家刚刚用掉/丢掉：${ctx.worldNow.usedItems.join("、")}（这些东西已不在身上，不许再掏出来）`
          : ""
      }\n- 所在地、随身物品必须与上面一致；不要替玩家决定下一步去哪。\n- 时间由你按叙事需要决定：可以一跳数年、可以倒叙、也可以整段不提。不要按轮次推算「第几日」，正文没写时间就不用补。`
    : "";

  const itemsSection = `\n## 随身物品总账（谁的身上有什么——任何角色的物品变动都打 CI 标记）\n${buildItemsStr()}${worldNowSection}`;

  /**
   * 世界事实（2026-11-17 用户定调）：
   * 「推演一个宗门被毁灭了、屠光了，那么真到了那地方，你不能正文 LLM 完全不知道」。
   *
   * 这一段注入的是**已经发生的事**，不是预言、不是世界观设定、不是"可能会发生"。
   * 口径必须写死三件事，否则模型会当成氛围材料随手改写：
   *  ① 既成事实，不得与之矛盾；
   *  ② 玩家知道多少就写多少（亲历／此处所见／听说，三种写法不同）；
   *  ③ 不知道的事一个字都不许凭空补——信息差是真的，不是装饰。
   */
  const worldFactsSection = ctx.worldFacts
    ? `\n\n## 这世界已经发生过的事（既成事实，不是预言、不是将来可能）
${ctx.worldFacts}
- 以上都**已经发生**：不许写成"将要"、不许写成传闻猜测、不许让当事人还活蹦乱跳地维持原状。
- 只能按标注的口径写：写「亲历」的，可以写全过程；写「此处所见」的，只写看到的后果，不要编出没看见的经过；写「听说」的，只当消息用，不要写成亲眼见过。
- **没列在这里的事，就是这个人还不知道的事**。不要为了"世界感"替他补全——他不知道，正文里就不该出现。`
    : "";

  // 叙事视点（三档）：只改口径，不改机制
  const mode = ctx.narrativeMode || "first";
  const lens = (ctx.playAsName || "主角").trim();

  // 暗线备忘（P1 谎言与伪装）：只注入 prompt，UI 不显示。AI 持续记得每一条未揭露的真相，
  // 才能在几十轮后自然引爆（偷窃发现是空盒、鉴定出假货、被戳穿）。
  // 上帝/GM 视角例外：玩家是导演，暗线对他公开——可以演出来，也可以故意留白。
  const secretSection =
    ctx.secretLedger && ctx.secretLedger.length > 0
      ? mode === "god"
        ? `\n## 暗线备忘（上帝视角：玩家已知这些真相）\n${ctx.secretLedger
            .map((s) => `- 「${s.name}」（${s.owner}）：${s.truth}（第${s.round}轮埋下）`)
            .join("\n")}\n这些是角色们各自的伪装与实情。上帝视角下你可以直接把它们演进正文（让读者看见暗处的真相），也可以故意按住不表、留作后面的爆点——由你按戏剧效果决定。`
        : `\n## 暗线备忘（仅你可见，玩家不知道——这些真相尚未揭露）\n${ctx.secretLedger
            .map((s) => `- 「${s.name}」（${s.owner}）：${s.truth}（第${s.round}轮埋下）`)
            .join("\n")}\n记住它们，在合适的剧情节点揭露（揭露时正常叙事 + CI 翻转背包）。`
      : "";

  // 前情只放「已经写出来的正文」——作者指令已在各自轮次的正文里兑现，
  // 不再把指令原文喂回上下文，避免模型把上一轮指令当未演内容重复演一遍。
  const recentTurns = ctx.previousTurns.slice(-6);
  const historySection =
    recentTurns.length > 0
      ? `\n## 已写出的正文（唯一的前情；作者指令已在各自轮次兑现，禁止重演）\n${recentTurns
          .map((t, i) => {
            const body = i === recentTurns.length - 1 ? tailOf(t.narrative, 320) : t.narrative.slice(0, 160);
            return `第${t.round}轮正文：${body}${t.narrative.length > body.length ? "…" : ""}`;
          })
          .join("\n\n")}`
      : "\n## 已写出的正文\n（尚未开始，等待第一轮作者指令）";

  const progressPercent =
    ctx.maxWords > 0 ? Math.round((ctx.totalWords / ctx.maxWords) * 100) : 0;

  // ── 三档玩法：不是换人称，是换规则 ──
  // 玩家能感觉到的差别必须是「世界怎么回应我」，而不是「句子里有没有"你"」。
  const actorRule =
    mode === "god"
      ? "玩家以上帝/GM 身份给出编排（安排谁做什么、发生什么、镜头切到哪），你据此生成 1-3 段紧凑的群像叙事（共 300-600 字）：把编排演成多角色同时在场的好戏，每个角色按自己的目的与性格反应，可有并行线索"
      : mode === "third"
        ? `玩家替「${lens}」做出下一步行动的决定，你据此生成 1-3 段紧凑叙事（共 300-600 字），保持文笔流畅、描写有画面感，像小说正文章节一样好读`
        : "用户会描述主角的下一步行动，你据此生成 1-3 段紧凑叙事（共 300-600 字），保持文笔流畅、描写有画面感";
  const narrativeRule =
    mode === "god"
      ? `全知第三人称群像口径（上帝视角/GM）：不设「你」，也不固定跟随某一个人——镜头可以在同一轮里自由切换，交代不同角色各自的动作、对话与心声，也可以写玩家角色们看不到的暗处正在发生什么。玩家的输入是导演编排而非某个角色的意图，必须执行；镜头重心可有所偏向，但始终保持全知。`
      : mode === "third"
        ? (ctx.ensemble
          // 群像制（2026-12-01）：多视角不框定「只写 TA 感知」——镜头可以切到反派/别处，
          // 但每段要有明确落点，重心仍跟着当前跟随的人走。
          ? `群像多视角口径（第三人称小说体）：用角色名字做主语写当前跟随的「${lens}」。这是群像故事，不框定单一主角的所见所想——剧情需要时，镜头可以短暂切到别处（另一个人此刻在做什么、暗处正在发生什么），包括反派与远方的线；但每一段都要有明确的落点，重心仍跟着「${lens}」走，不许漂成一盘散沙。人称铁律见下。`
          : `第三人称小说口径（2026-12-01 钉死）：镜头跟随 ${lens}，只写 TA 能看到、听到、感知到的范围——TA 不知道的事不要提前揭露（悬念留给后面）。例如「${lens}握紧钥匙，林振山眯起了眼」。`)
        : `叙事以第二人称「你」称呼玩家所扮演的角色（${lens}），让玩家以第一人称代入；其他角色才使用名字与第三人称。只写「你」能感知到的范围——你不知道的事不要提前揭露。例如「你握紧钥匙，林振山眯起了眼」。`;

  // 人称铁律（2026-12-01 用户令：「比如其他小说，没有我你他的」）。
  // 小说/群像档＝真小说的样子：满纸人名，不是「你」视角套个三人称壳。
  // 只在第三人称档注入；沉浸档靠 persona 契约的第二人称，不受这条约束。
  const personRule =
    mode === "third"
      ? [
          "",
          "【人称铁律 · 第三人称小说体】",
          "· 通篇不许出现「我」「你」作叙事人称——旁白不是任何人的嘴替。（角色对话台词里怎么说都行，那是台词，不是旁白。）",
          "· 主语一律用角色名字：「沈观澜握紧钥匙」，不是「你握紧钥匙」；也少用「他」连着指代——两三句就得把名字重新落地，读者不许猜「他」是谁。",
          "· 内心活动写成小说的写法：直接陈述（「沈观澜没接话，心里把这笔账记下了」），不要写成对读者说话（「你现在心里……」）。",
          "· 结尾的编号选项与正文同一套人称：以人名开头（「沈观澜去客栈打听」），不许写「你去……」。",
        ].join("\n")
      : "";

  const modeRule =
    mode === "god"
      ? [
          "【本档规则 · 上帝】",
          "· 玩家的输入是命令，不是请求。写「他死了」就是死了，写「天降陨石」就落下来。不要问玩家是否确定，不要要求铺垫，不要用合理性打折。",
          "· 荒诞没有上限：突破神功、灌顶传承、凭空出现的势力与宝物，都可以直接成为事实。",
          "· 不掷骰、不设失败、不写「你做不到」。要让代价存在，也是剧情代价（有人记恨、有势力盯上），不是能力门槛。",
          "· 仍然要写好看：把命令演成有画面、有反应、有连锁后果的戏，而不是把玩家的话复述一遍。",
        ].join("\n")
      : mode === "third"
        ? [
            "【本档规则 · 小说】",
            "· 玩家的输入是意图，要顺着剧情走。明显不合剧情时，不要拒绝、也不要在正文里说「这不可能」——把它变成波折：扑空、被打断、代价变大、惹出新麻烦。",
            "· 荒诞容忍低：飞升、天降神物这类要有前置铺垫才成立，否则写成传闻、错觉或有人编的谎。",
            "· 判定为戏剧性服务：小失手不必真失败（写成差一点、留下后患即可）；关键抉择才允许失败。",
            "· 若玩家要见的人不在场，写成「扑了个空 / 托人带话 / 只看见他留下的痕迹」，不要假装他就在眼前。",
            "· 转场按章节奏，路上可以略写，但要给出一句时间流逝的实感（天色、脚程、身上添的尘土）。",
          ].join("\n")
        : [
            "【本档规则 · 沉浸】",
            "· 玩家的输入是意图，受距离、物品、能力、身份的约束——这是本档的核心体验，不要替他抹平。",
            "· 荒诞容忍极低：没有铺垫的奇迹一律不成立，写成巧合可以，写成神通不行。",
            "· 判定要真：该失败就失败，失败要留下后果（伤、债、暴露、错过），不要每次都「惊险成功」。",
            "· 做不到的事不要写进正文。「你身上没有这把刀」「你到不了百里之外」这类判断由系统在正文之外处理，你只写发生的事；正文里不要出现「你不能 / 系统不允许 / 条件不足」这种腔调。",
            "· 转场要花时间：去近处是几刻，去远处是半日到数日，途中可以什么都没有发生，但要让人感到路是真的走了。",
          ].join("\n");

  /**
   * 玩家输入的主语解读（2026-12-02 用户令）：
   * 玩家写的默认都是他自己角色的言行；写别人必须点名主语，点名就按人分账；
   * 旁白式陈述大体合逻辑就接受。玩家不是上帝——言行百分百落地，想要的结果不必然。
   */
  const subjectRule =
    mode === "god"
      ? ""
      : [
          "【玩家输入的主语解读】",
          "· 默认主语＝玩家扮演的角色本人。作者指令里的台词与动作要在本轮正文里落地一次（可以润色、改编，但不能跳过）；结果仍由对方与局势决定。只演一次：后续轮次不再复述这句台词或这个动作。",
          "· 他写到别人的行为时必须点名主语；点了名就按人分账、各做各的。例：主角叫 0，输入「哈哈哈，你个煞笔镇岳（镇岳脸色一遍，温布来了，鞘翅，TNT，重锤降临）」——三个人三份行动：「镇岳脸色一遍」是镇岳的反应，「温布来了」是温布的行动，「鞘翅、TNT、重锤降临」是 0 自己动手。不许把别人的反应写成主角的，也不许把主角的动作分给别人。",
          "· 玩家写的旁白式陈述（「对方和百人当然不知道」）：大体符合逻辑就接受，照着推演后果与反应，别纠着他确认。",
          "· 玩家不是上帝：他的**言行**百分百落地，但他想要的**结果**不必然——对方的反应由对方的人设、处境与这一轮判定决定。他奚落了，对方可能恼、可能忍、可能反唇相讥。不拒绝、不写「你不能」，把不顺利写成世界的真实反应。",
        ].join("\n");

  /**
   * 前后衔接（2026-12-05 用户令）：
   * 玩家上一轮在花魁房里回话，这一轮正文却切回楼下让老鸨接——
   * 模型必须从上一轮正文的最后一拍接住，不能让场景与接话人漂移。
   */
  const continuityRule = mode === "god"
    ? ""
    : [
        "【衔接铁律】",
        "· 本轮正文从上一轮正文的最后一拍接住：同一地点、同一在场人物、同一句话；不要无提示地换场景或换人。",
        "· 上一轮最后是谁在对玩家说话，玩家这一句就由谁接；镜头留在对话现场，不许切回上一个场景让旁人抢话。",
      ].join("\n");

  const finalActorRule = `${actorRule}\n\n${modeRule}${subjectRule ? `\n\n${subjectRule}` : ""}${continuityRule ? `\n\n${continuityRule}` : ""}`;

  return GAME_SYSTEM_PROMPT.replace("{bookName}", ctx.bookName)
    .replace("{chapterTitle}", ctx.chapterTitle)
    // 往期章纲（长期记忆）：空串就什么都不留，第一章不会有这一段
    .replace("{memorySection}", ctx.memorySection || "")
    .replace("{playerExpSection}", ctx.playerExpSection || "")
    .replace("{actorRule}", finalActorRule)
    .replace("{narrativeRule}", narrativeRule + personRule)
    .replace("{outlineSection}", outlineSection)
    .replace("{existingSection}", existingSection)
    .replace("{worldSection}", worldSection)
    .replace("{characterSection}", characterSection)
    .replace("{round}", String(ctx.currentRound + 1))
    .replace("{totalWords}", String(ctx.totalWords))
    .replace("{maxWords}", String(ctx.maxWords))
    .replace("{progressPercent}", String(progressPercent))
    .replace("{plotProgress}", String(ctx.plotProgress))
    .replace("{itemsSection}", itemsSection)
    .replace(
      "{worldFactsSection}",
      worldFactsSection
        + (ctx.chatRecall ? `\n\n## 传音与私聊记忆（仅供情境参考——若局势剧变或时过境迁，角色完全可以觉得早没必要提、改口或反悔，按人设与当下剧情自然演变）\n${ctx.chatRecall}` : "")
        + (ctx.undercurrents ? `\n\n## 世界暗流（可选演出素材，仅作参考；若当前正处大战或高潮拍可延后伏着，一切按人物性格与当下节奏决定演不演；只有正文真正写出交付或动手才算发生）\n${ctx.undercurrents}` : "")
    )
    .replace("{memorySection}", buildMemorySummary(ctx))
    .replace("{historySection}", historySection)
    .replace("{causalitySection}", causalLegacySection(ctx))
    // 叙事账本（故事线 / 伏笔 / 世界卡 / 阶段）：空账本时为空串，不污染 prompt
    .replace("{narrativeSection}", ctx.narrativeContext || "")
    .replace("{declaredFactsSection}", buildDeclaredFactsContext(ctx.declaredFacts || []))
    .replace("{goalsSection}", buildGoalsContext(ctx.goals || []))
    .replace("{secretSection}", secretSection);
}

/**
 * 根据行动类型组装用户消息
 */
/**
 * 本轮玩家行动必须先落地（2026-12-05 用户令）。
 *
 * 真机问题：
 *   ① 玩家写「别废话了，你认识我？」——正文直接从老鸨的反应写起，
 *      玩家的这句台词被当成「已经说过的前情」跳过了；
 *   ② 上一段明明是花魁在问话，接话的却是老鸨——说话对象错位；
 *   ③ 玩家写「一剑杀了他」只是意图，模型却可能直接写成已经杀死。
 *
 * 这三条不靠系统提示里的长段落（模型会整块忽略），在 user message 头部再钉一次。
 * 上帝/GM 模式不适用（输入是导演编排，必须执行），由调用方决定是否加。
 */
export function buildPlayerActionGrounding(): string {
  return [
    "【本轮作者意图——是意图，还不是既成事实】",
    "玩家输入的是作者想推动的方向，这件事还没有发生。正文要做的是**推演它怎么发生**，不是宣布它已经发生。",
    "1. 先写主角怎么表达：以他的身份、处境、性格，用什么语气、什么说法、什么举动，把这条意图说出口或做出来。不要跳过这句话，也不要只写别人的反应。",
    "2. 再写对方怎么回应：按对方自己的立场、性格、利益、身份与当前关系推演——可能答应、犹豫、反问、讨价还价、婉拒或拒绝；拒绝要写出理由。在场其他人也要有反应。",
    "3. 作者写「让盖伦去杀公主」是意图，不是公主已经死了。正文要推演：主角怎么开口、盖伦是否答应、他有什么顾虑、公主是否察觉——不允许一轮之内把跨越多步的事直接写成结果。",
    "4. 阶段推进：上奏只写到父皇知悉并表态；求人只写到对方回应；提亲只写到对方家里接不接。后续阶段留给下一轮，按现实节奏走，不能一步到位。",
    "5. 只演一次。这条意图在本轮落地后，就成为正文的一部分；后续轮次不再复述、不再重演同一句台词或同一个动作。",
    "6. 作者意图只是插在两段正文之间的操作点：上一轮停在可介入处，这一轮从那里接着写，写完停在一个新的可介入处——像同一章小说自然往下走。",
    "7. 【唯一判别标准】把所有作者意图从上下文里删掉，只把每一轮的 AI 正文连起来读，必须是一章完整、连贯的小说——没有缺失、没有重复、没有「这里被人操纵过」的断层。每写一轮都按这个标准自检。",
  ].join("\n");
}

export function buildActionPrompt(input: GameActionInput): string {
  const template =
    ACTION_PROMPTS[input.actionType] ?? ACTION_PROMPTS.custom;

  // 声明事实的正文来自 declareText（actionText 可能只是兜底标签），二者取其一
  const customText =
    input.actionType === "declare" ? input.declareText || input.actionText : input.actionText;

  let prompt = template
    .replace("{customText}", customText)
    .replace("{itemHint}", input.targetItem ? `使用：${input.targetItem}` : "请列出可以使用的物品");

  /**
   * 括号是行动的一部分（2026-11-28）。
   *
   * 用户原话：「正文包括括号就发不出去了」——输入框那层是输入法吃掉了 Enter，已修；
   * 但还有第二层：模型习惯把「（……）」读成系统备注，要么忽略、要么删掉。
   * 这里钉一句，让它照演：括号里是语气/动作/心理，不是指令、不许删。
   * 只加在 custom 上，别的动作类型不需要、也不该多花这几十字。
   */
  if (input.actionType === "custom" && /独处双修|道侣.*双修/.test(customText)) {
    prompt = "【亲密互动边界】双方均为成年人且已结为道侣。只写双方自愿、情感交流与修炼气息，使用含蓄、留白的文学表达；不描写露骨性行为、不描写身体隐私细节，不把本轮直接写成怀孕或生育。若未来剧情确认有孕，再由家庭账记录时间。\n" + prompt;
  }

  if (input.actionType === "custom" && /[（(]/.test(customText)) {
    prompt =
      "（玩家输入是作者指令。括号里是他补的语气、动作或心理，属于本轮指令的一部分：在本轮正文里演一次，不要当系统备注删掉，也不要复述两次。）\n" +
      prompt;
  }

  // 阿游 P1-1：显式承接上一轮玩家选择的选项，让 AI 知道从哪个分支继续推进。
  if (input.selectedOption != null && input.selectedOptionText) {
    prompt = `（承接上一轮，玩家选择了选项 ${input.selectedOption}：${input.selectedOptionText}）\n` + prompt;
  } else if (input.selectedOption != null) {
    prompt = `（承接上一轮，玩家选择了选项 ${input.selectedOption}）\n` + prompt;
  }

  // 玩家对**自己背包 / 自己脚步**的确定性操作：引擎已经先改了状态，模型只负责演绎后果。
  // 必须显式说明「不要再打一遍 CI|」，否则模型会再扣一次，背包出现双扣（真机最容易踩的静默错位）。
  if (input.worldOp?.item) {
    const verb = input.worldOp.kind === "discard" ? "丢掉了" : "用掉了";
    prompt =
      `【已经发生·不必再结算】玩家${verb}「${input.worldOp.item}」：背包已划掉这一件，不要再为它写 CI| 行、也不要写它还在手上。只写这一下带来的后果、旁人的反应、以及还留在手里的东西。\n` +
      prompt;
  }
  if (input.travelTo?.trim()) {
    prompt =
      `【已经发生·不必再结算】玩家已动身去「${input.travelTo.trim()}」，地图记下了这个去处。路上可以出事、可以绕远，但不要写玩家还留在原地，也不要替玩家临时改目的地。\n` +
      prompt;
  }
  /**
   * 这一趟有多远（2026-11-28）：地点树算出来的远近，决定"该写多长"。
   * 没有它，模型只知道"他去了"，于是一句"次日到了青州"就过去了——
   * 玩家明明花了三日、路上本可以遇到人，全被省成一行字。
   */
  if (input.travelNote?.trim()) {
    prompt = `${input.travelNote.trim()}\n` + prompt;
  }

  // 目标指定（阿游 R-目标）：玩家明确指定了交互对象（角色/生物/势力/物品），
  // 注入到 prompt 头部，让 AI 把该对象作为本轮行动的核心受者。
  if (input.target && input.target.trim()) {
    prompt = `【行动目标】本次行动针对：${input.target.trim()}。请围绕该对象展开叙事与反应（对方的回应、状态变化等）。\n` + prompt;
  }

  // 轻回合（JEV 分流）：看一眼、挪一步这类动作不该被写成一大段，
  // 否则节奏拖沓——玩家挪个位置要看四段描写，体感就是"卡"。
  if (input.light) {
    prompt +=
      "\n（轻回合：只写 1-2 句——这次尝试的动作 + 眼下停在哪个处境 + 一处感官细节；不要直接给结果。不展开对话、不引入新人物、不写心理长段。）";
  }

  // 尝试律：实测模型会整块忽略长系统提示里的尾随结构段（RESULT|/CI| 一起丢），
  // 于用户消息末尾再钉一句最短提醒。防的是「机制看起来在、其实永远不结算」的静默失效。
  prompt += "\n\n（收尾记得写【情节进度：X%】与紧接的一行 RESULT|未定|…；多数时候写「未定」就好。）";

  return prompt;
}

/**
 * 归属字段清洗（2026-11-27）。
 *
 * 真机实证：模型输出
 *   `CI|获得|引路箭|1|主角（你看见了箭，但没有拔下来——这算"看见"，不算获得，此条删除）`
 * 第 5 段整串被当归属人存进 `items.owner`。后果不只是难看：
 * 使用 / 装备 / 转移都按 `name + owner` 匹配，「主角（…）」永远匹配不上「主角」，
 * 这件东西从此既用不了也丢不掉。
 *
 * 只取括号 / 逗号之前的部分，且长度要像个名字（>12 字说明整段都是解释，宁可不给归属）。
 */
export function cleanOwnerTag(raw: unknown): string | undefined {
  const s0 = typeof raw === "string" ? raw : "";
  if (!s0.trim()) return undefined;
  const head = s0.split(/[（(]/)[0].split(/[，,。；;]/)[0].trim();
  if (!head || head.length > 12) return undefined;
  return head;
}

/**
 * 解析 AI 输出，提取结构化数据
 */
/**
 * 游戏正文最终清洗（2026-12-06 QA）。
 * 推理模型偶尔只漏出一个孤立 </think>，或把分析草稿与正文重复输出。
 * 整块 <think>/<thinking>/<analysis> 删除；孤立闭合标签也必须消失。
 * 不做激进的“去重段落”：正常复叙与刻意重复仍可能是文学表达。
 */
export function sanitizeGameNarrative(input: string): string {
  return String(input || "")
    .replace(/<\s*(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*\/?\s*(think|thinking|analysis|reasoning)\s*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseGameOutput(rawOutput: string): {
  narrative: string;
  options: Array<{ index: number; text: string }>;
  newEntities: Array<{ name: string; type: string; description: string }>;
  itemChanges: Array<{ operation: string; name: string; quantity: number; owner?: string; category?: string }>;
  plotProgress: number;
  /** 暗线（P1 谎言与伪装）：TRICK|物品名|归属者|真相备注——表层照常入账，真相只进暗账（玩家不可见） */
  newTricks: Array<{ name: string; owner: string; truth: string }>;
  /** 暗线销账（P1）：REVEAL|物品名|归属者——真相已揭露，引擎从暗账移除该条 */
  newReveals: Array<{ name: string; owner: string }>;
  /** R9 因果链：CAUSE|类型|相关实体|描述——AI 埋下的"因"，引擎抽为种子库 */
  causality: Array<{ type: string; subject: string; description: string }>;
  /** R9 因果兑现：CAUSE_DONE|相关实体|类型——AI 明确让某因果回响，引擎标记种子已触发 */
  causalityDone: Array<{ subject: string; type?: string }>;
  /**
   * 这一拍（2026-11-29）：BEAT|一句话——本轮实际发生了什么，不超过 24 字。
   * 只给故事线时间轴记账用；写空就空着（不编、不拿玩家行动兜底）。
   */
  beat: string;
  /** 家庭结算凭据：只报告双修是否自愿完成，不报告怀孕结果。 */
  familyMarks: Array<{ kind: "dual"; outcome: "completed" | "blocked"; target: string }>;
  /** 尝试律：本轮结果档位（默认「未定」= 什么都不结算）。引擎只认这个，不认玩家输入 */
  attempt: AttemptResult;
} {
  let narrative = rawOutput;
  const options: Array<{ index: number; text: string }> = [];
  const newEntities: Array<{ name: string; type: string; description: string }> = [];
  const itemChanges: Array<{ operation: string; name: string; quantity: number; owner?: string; category?: string }> = [];
  const newTricks: Array<{ name: string; owner: string; truth: string }> = [];
  const newReveals: Array<{ name: string; owner: string }> = [];
  const causality: Array<{ type: string; subject: string; description: string }> = [];
  const causalityDone: Array<{ subject: string; type?: string }> = [];
  const familyMarks: Array<{ kind: "dual"; outcome: "completed" | "blocked"; target: string }> = [];
  let plotProgress = -1;
  /** 这一拍（BEAT|）：只取第一条，多余的忽略——一轮只该有一拍 */
  let beat = "";

  // ── 提取选项（阿游 P1-1 重写）──
  // 基于「连续编号行块」判定选项区：避免把正文里的编号列表（如"1. 首先…"）误当选项；
  // 编号放宽 1–6；超界编号直接丢弃不残留；同一编号只取首次出现。
  const lines = narrative.split("\n");
  // 兼容阿拉伯数字与中文数字（一~六）编号，灭「模型用中文数字列选项却被当空、退回通用选项」的体验退化（阿游 Round4）
  const candidatePattern = /^([0-9]{1,2}|[一二三四五六])[\.、\s]+(.+)$/;
  const cnNum = CN_NUM;
  const candidates: Array<{ idx: number; text: string; lineNo: number }> = [];
  lines.forEach((line, i) => {
    const m = candidatePattern.exec(line);
    if (m) {
      const raw = m[1];
      const idx = /^\d+$/.test(raw) ? parseInt(raw, 10) : (cnNum[raw] ?? -1);
      if (idx > 0) candidates.push({ idx, text: m[2].trim(), lineNo: i });
    }
  });

  // 取最靠后的连续候选块（选项通常位于文末）
  let lastRun: typeof candidates = [];
  let cur: typeof candidates = [];
  for (let i = 0; i < candidates.length; i++) {
    if (cur.length === 0 || candidates[i].lineNo === candidates[i - 1].lineNo + 1) {
      cur.push(candidates[i]);
    } else {
      if (cur.length) lastRun = cur;
      cur = [candidates[i]];
    }
  }
  if (cur.length) lastRun = cur;

  const seenIdx = new Set<number>();
  for (const c of lastRun) {
    if (c.idx >= 1 && c.idx <= 6 && !seenIdx.has(c.idx)) {
      seenIdx.add(c.idx);
      options.push({ index: c.idx, text: c.text });
    }
  }
  options.sort((a, b) => a.index - b.index);

  // 若有选项块，截断 narrative 到该块首行之前
  if (lastRun.length > 0) {
    let firstLineStart = 0;
    const startLine = lastRun[0].lineNo;
    for (let i = 0; i < startLine; i++) firstLineStart += lines[i].length + 1;
    narrative = narrative.slice(0, firstLineStart).trim();
  }

  // ── 提取新实体（NE|格式）──
  // 段边界：从标题行到**下一个 === 标题**或文本结尾（2026-11-27 加固）。
  // 旧写法用 `(?=\n\n|\n*$|===)`——实体表中间只要空一行就整段截断，后面的实体全丢。
  // 模型很爱在实体之间空行，这是"给了却没入账"的典型。
  const neSection = rawOutput.match(/===\s*新实体\s*===[ \t]*\r?\n([\s\S]*?)(?=\n===|$)/);
  if (neSection) {
    const neLines = neSection[1].split("\n").map((l) => l.trim()).filter((l) => l.startsWith("NE|"));
    for (const line of neLines) {
      const parts = line.replace("NE|", "").split("|").map((s) => s.trim());
      if (parts.length >= 2) {
        /**
         * 类型写在前面时换回来（2026-11-30 真跑抓到）。
         *
         * 模型有时写 `NE|角色|周掌柜|县城里的账房|…`，解析按"名字在前"取，
         * 于是立出一张叫「角色」的卡，人物表里也多了个「角色」——
         * 玩家看到的是："角色 这一章见了 周掌柜，已立卡"。
         * 判据：第一个词是类别词、第二个不是 → 顺序反了。
         */
        let name = parts[0];
        let type = parts[1] || "其他";
        if (isEntityTypeWord(name) && !isEntityTypeWord(type)) {
          [name, type] = [type, name];
        }
        newEntities.push({
          name,
          type,
          description: parts[2] || "",
        });
      }
    }
    // 从 narrative 中移除 NE 部分
    narrative = narrative.replace(neSection[0], "").trim();
  }

  // ── 提取物品变动（CI|格式）──
  // 段边界同 NE：到下一个 === 标题或结尾，允许条目之间有空行（见上方说明）。
  const ciSection = rawOutput.match(
    /===\s*(?:角色)?物品变动\s*===[ \t]*\r?\n([\s\S]*?)(?=\n===|$)/
  );
  if (ciSection) {
    const ciLines = ciSection[1].split("\n").map((l) => l.trim()).filter((l) => l.startsWith("CI|"));
    for (const line of ciLines) {
      const parts = line.replace("CI|", "").split("|").map((s) => s.trim());
      // P2：物品名缺失（如 CI|获得|）直接跳过空名，避免落库空物品
      if (parts.length < 2 || !parts[1]) {
        if (parts[0]) {
          console.warn(`[parseGameOutput] 跳过物品名为空的物品变动：${line}`);
        }
        continue;
      }
      const rawOp = parts[0];
      // P0 唯一归一化点：中文操作 → 英文枚举
      const op = OP_MAP[rawOp] ?? rawOp;
      if (!(rawOp in OP_MAP)) {
        console.warn(`[parseGameOutput] 未知操作「${rawOp}」，保留原值（引擎比较分支将不命中）：${line}`);
      }
      itemChanges.push({
        operation: op,
        name: parts[1],
        quantity: parseGameQuantity(parts[2]),
        // 2026-11-27：归属段常带解释（「主角（这算看见不算获得）」），不清洗会让 owner 匹配失效
        owner: cleanOwnerTag(parts[3]),
      });
    }
    narrative = narrative.replace(ciSection[0], "").trim();
  }

  // ── 提取暗线（TRICK|格式，P1 谎言与伪装）──
  const trickSection = rawOutput.match(/===\s*暗线\s*===[ \t]*\r?\n([\s\S]*?)(?=\n===|$)/);
  if (trickSection) {
    const trickLines = trickSection[1].split("\n").filter((l) => l.startsWith("TRICK|"));
    for (const line of trickLines) {
      const parts = line.replace("TRICK|", "").split("|").map((s) => s.trim());
      if (parts.length >= 3 && parts[0] && parts[2]) {
        newTricks.push({
          name: parts[0],
          owner: parts[1] || "主角",
          truth: parts[2],
        });
      }
    }
    // 销账：REVEAL|物品名|归属者（真相已揭露，引擎从暗账移除）
    const revealLines = trickSection[1].split("\n").filter((l) => l.startsWith("REVEAL|"));
    for (const line of revealLines) {
      const parts = line.replace("REVEAL|", "").split("|").map((s) => s.trim());
      if (parts[0]) newReveals.push({ name: parts[0], owner: parts[1] || "" });
    }
    // 从 narrative 中移除暗线区块（绝不进正文，玩家不可见）
    narrative = narrative.replace(trickSection[0], "").trim();
  }

  // ── 提取因果链（R9）──
  // 两种写法都认：① 写在 ===因果=== 段里；② 直接内联一行（不要求标题）。
  // 为什么要认内联：实测当前模型会整块忽略"尾随结构段"（NE| / CI| / 因果 一起丢），
  // 只肯把标记写在【情节进度】这类正文流里。若只认段头，功能在真机上永远是空的——
  // 代码全绿、界面正常、因果库零条，这是最难发现的那种"假成功"。
  const allLines = rawOutput.split("\n");
  for (const raw of allLines) {
    const line = raw.trim();
    if (line.startsWith("CAUSE_DONE|")) {
      const parts = line.slice("CAUSE_DONE|".length).split("|").map((s) => s.trim());
      if (parts[0]) causalityDone.push({ subject: parts[0], type: parts[1] || undefined });
    } else if (line.startsWith("CAUSE|")) {
      const parts = line.slice("CAUSE|".length).split("|").map((s) => s.trim());
      if (parts.length >= 3 && parts[0] && parts[1] && parts[2]) {
        causality.push({ type: parts[0], subject: parts[1], description: parts[2] });
      }
    } else if (/^FAMILY\s*\|\s*dual\s*\|/.test(line.trim())) {
      const parts = line.trim().split("|").map((s) => s.trim());
      const outcome = parts[2] === "completed" ? "completed" : parts[2] === "blocked" ? "blocked" : null;
      if (outcome && parts[3]) familyMarks.push({ kind: "dual", outcome, target: parts[3].slice(0, 60) });
    } else if (!beat && line.includes("BEAT|")) {
      // 这一拍：与 CAUSE 同一条「模型只肯写在正文流里」的通道。
      // 用 indexOf 而不是 startsWith——实测它会把标记接在句子后面（「他抬头看了一眼。BEAT|…」），
      // 只认行首就会既截掉了正文又没拿到内容，白丢一拍。
      const at = line.indexOf("BEAT|");
      beat = line.slice(at + "BEAT|".length).trim().slice(0, 60);
    }
  }
  // 结构行与段头一律不进正文（RESULT| 是记账凭据，不是给玩家看的判词）
  narrative = narrative
    .replace(/===因果(兑现)?===\s*\n?/g, "")
    .split("\n")
    // 行内截断：RESULT| / CAUSE| / BEAT| 是记账凭据不是叙事，模型把它写在句子中间也从标记处截掉
    //（此前只滤行首，段中误写会整行残留进正文）
    .map((l) => l.replace(/(RESULT|CAUSE_DONE|CAUSE|BEAT|FAMILY)\s*\|[\s\S]*$/, ""))
    .filter((l) => l.trim() && !/^===/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // ── 提取情节进度 ──
  const progressMatch = rawOutput.match(/【情节进度[：:]\s*(\d+)%?】/);
  if (progressMatch) {
    plotProgress = parseInt(progressMatch[1]);
    narrative = narrative.replace(progressMatch[0], "").trim();
  }

  // 清理多余空行
  narrative = sanitizeGameNarrative(narrative);

  // 尝试律：结算证据只从正文里取。上帝档由引擎再覆盖（作者权例外）。
  const attempt = resolveAttempt(rawOutput, itemChanges, false);

  return { narrative, options, newEntities, itemChanges, plotProgress, newTricks, newReveals, causality, causalityDone, beat, familyMarks, attempt };
}

/**
 * 导出给 API 路由使用——缩减最近轮次的 narrative 用于 token 控制
 */
/** 取一段文字的结尾，并从完整的句子开始（不要从半句起） */
function tailOf(text: string, max: number): string {
  const s = String(text || "");
  if (s.length <= max) return s;
  const cut = s.slice(-max);
  const m = cut.match(/[。！？\n]/);
  return m && typeof m.index === "number" ? cut.slice(m.index + 1) : cut;
}

export function summarizeTurnsForContext(
  turns: Array<{ round: number; playerAction: string; narrative: string }>,
  maxTurns: number = 6
): string {
  if (turns.length === 0) return "";

  const recent = turns.slice(-maxTurns);
  const lastIdx = recent.length - 1;
  return recent
    .map((t, i) => {
      /**
       * 最近一轮给**结尾**，更早的给开头（2026-11-27 修「每轮重复铺场景」）。
       *
       * 原来六轮全是 `slice(0, 200)`——模型只看到每轮开头，永远不知道自己
       * 上一句停在哪，于是每轮都从头铺一遍：门板卸下来、雨下起来、茶凉了。
       * 连着读就是原地打转，玩家跑四轮像过了一天过四次。
       */
      const body = i === lastIdx ? tailOf(t.narrative, 320) : t.narrative.slice(0, 160);
      return `【第${t.round}轮】玩家：${t.playerAction.slice(0, 60)} → AI：${body}`;
    })
    .join("\n");
}

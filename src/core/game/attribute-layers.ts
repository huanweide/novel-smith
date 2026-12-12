/**
 * attribute-layers.ts —— 五层属性分层（2026-11-25）
 *
 * 用户给《鬼谷八荒》五层属性作参考，明确「抄的是功能性与逻辑性，不是修仙内容」。
 * 鬼谷那套的真正价值不在于"灵根/念力"这些词，而在于**按影响什么决策分层**：
 *   生存基线决定"此刻能不能做"，行动能力决定"做不做得成"，
 *   本事决定"能不能学/用"，资源决定"手上有什么"，立场决定"他愿不愿意"。
 *
 * 本模块把系统里**已经有**的数据按这五层归位，一个字段都不新增：
 *   ① 生存基线 = status.hp / spirit / injury / mood
 *   ② 行动能力 = status.location + abilities 里真的写了移动/隐匿类本领（没写就不造）
 *   ③ 本事门槛 = abilities 全表
 *   ④ 资源探索 = 随身物品（由调用方从 items 传入计数）
 *   ⑤ 立场倾向 = personality + core(want/fear/toward) + relationNote
 *
 * 唯一的新逻辑是**阈值提示**：数值见底时明说会吃亏——让玩家在出手前能判断风险。
 * 这不参与判定，只是把已有的状态翻译成人话；判定仍走引擎与骰子。
 */

export type LayerKey = "survival" | "agency" | "craft" | "resource" | "stance";

export interface AttributeLine {
  /** 档案字段名（人话，如"体力"） */
  label: string;
  /** 真值（玩家写下的，不是编的） */
  value: string;
  /** 可感知的风险提示（只在高风险时给，不刷屏） */
  warning?: string;
}

export interface AttributeLayer {
  key: LayerKey;
  name: string;
  /** 这一层影响什么决策——分层的唯一依据 */
  affects: string;
  lines: AttributeLine[];
  /** 档案里没这一层的东西时给一句人话，不空着 */
  empty: string;
}

export interface AttributeInputs {
  status?: { hp?: number; spirit?: number; injury?: string; mood?: string; location?: string };
  abilities?: string[];
  personality?: string;
  core?: { want?: string; fear?: string; toward?: string };
  relationNote?: string;
  /** 随身物品件数（调用方从 items 按 owner 过滤后传入） */
  itemCount?: number;
}

/** 移动/隐匿类本领关键词：只有档案里真写了才认，没写就留空——不靠关键词凭空补能力 */
const AGENCY_WORDS = /轻功|身法|脚力|遁|疾行|奔|隐匿|潜行|易容|伪装|飞|水中|攀|跃/;

function trimList(values: Array<string | undefined>): AttributeLine[] {
  return values
    .filter((v): v is string => typeof v === "string" && !!v.trim())
    .map((v) => ({ label: "", value: v.trim() }));
}

/**
 * 五层归位。返回固定五层（哪怕某层空）——
 * 玩家要看到的是"一个人有哪五面"，不是"他恰好填了哪几项"。
 */
export function buildAttributeLayers(input: AttributeInputs): AttributeLayer[] {
  const st = input.status || {};
  const abilities = (input.abilities || []).map((a) => String(a || "").trim()).filter(Boolean);

  // ① 生存基线：数值见底给风险提示，别只显示一个数字
  const survival: AttributeLine[] = [];
  if (typeof st.hp === "number" && Number.isFinite(st.hp)) {
    survival.push({
      label: "体力", value: String(st.hp),
      warning: st.hp <= 20 ? "见底——动手、逃跑都吃亏" : st.hp <= 40 ? "带伤，硬拼不稳" : undefined,
    });
  }
  if (typeof st.spirit === "number" && Number.isFinite(st.spirit)) {
    survival.push({
      label: "精神", value: String(st.spirit),
      warning: st.spirit <= 20 ? "恍惚——审时度势会慢半拍" : st.spirit <= 40 ? "心浮，论道易落了下风" : undefined,
    });
  }
  survival.push(...trimList([st.injury ? `伤势：${st.injury}` : undefined, st.mood ? `心情：${st.mood}` : undefined]));

  // ② 行动能力：在不在场（位置）+ 档案里真写了的移动本领
  const agency = trimList([st.location ? `此刻在：${st.location}` : undefined]);
  const mobility = abilities.filter((a) => AGENCY_WORDS.test(a));
  agency.push(...mobility.map((a) => ({ label: "身法", value: a })));

  // ③ 本事门槛：全表照搬（这就是"能学什么/用什么"的门槛）
  const craft = abilities.map((a) => ({ label: "本事", value: a }));

  // ④ 资源探索：只给件数，不罗列（详细在"随身"页）
  const resource: AttributeLine[] = typeof input.itemCount === "number" && input.itemCount > 0
    ? [{ label: "随身", value: `${input.itemCount} 件` }]
    : [];

  // ⑤ 立场倾向：性格 + 三行人格锚 + 玩家下的定义
  const stance = trimList([
    input.personality ? `性情：${input.personality}` : undefined,
    input.core?.want ? `想要：${input.core.want}` : undefined,
    input.core?.fear ? `忌讳：${input.core.fear}` : undefined,
    input.core?.toward ? `对你：${input.core.toward}` : undefined,
    input.relationNote ? `你记着：${input.relationNote}` : undefined,
  ]);

  return [
    { key: "survival", name: "生存基线", affects: "决定此刻能不能做、硬拼吃亏不吃亏", lines: survival, empty: "档案没记体力精神——出手前心里没底。" },
    { key: "agency", name: "行动能力", affects: "决定够不够得着、赶不赶得及", lines: agency, empty: "没记所在，也没记身法——够不够得着靠正文里的位置。" },
    { key: "craft", name: "本事门槛", affects: "决定能不能学会、用得动", lines: craft, empty: "档案没记他会什么——「底细」页可补。" },
    { key: "resource", name: "资源探索", affects: "决定手上有没有可用的东西", lines: resource, empty: "身上空空——「随身」页看他带着什么。" },
    { key: "stance", name: "立场倾向", affects: "决定他愿不愿意、为什么这么干", lines: stance, empty: "没记性情与执念——他为什么动，只能靠聊出来。" },
  ];
}

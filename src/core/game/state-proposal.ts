/**
 * R7 · 游戏状态提案校验 + 自定义行动归一（纯函数、零依赖）
 *
 * 设计来源：ink 5,015★ MIT 的「状态机由应用层持有」+ novel2game 的
 * 「大模型只提交状态变更提案，应用层校验后才持久化」。
 * 本项目 `game-engine.ts` 此前把 LLM 输出的 itemChanges / newEntities 直接落库，
 * 幻觉字段会污染世界状态（负数量、超长名、未知 operation 等）。
 *
 * 边界：只校验「状态变更」，不校验叙事文本（那是创作自由，不该被规则卡）。
 */

/**
 * 与 `types.ts: ItemChange.operation` / `game-prompts.ts: OP_MAP` / 引擎 applyItemChanges
 * 的分支**完全对齐**。此前这份表是 gain/lose/use/transfer/equip/unequip，
 * 会拒掉模型真的会输出的 consume/discard/destroy/skip/damage，又放行根本不存在的
 * lose/use——「校验器」反而成了背包静默丢物的元凶（2026-11-15 修类型谎言第二处）。
 */
const ALLOWED_OPERATIONS = new Set([
  "gain", "consume", "equip", "discard", "unequip", "destroy", "transfer", "damage", "skip",
]);
/** 老版本/模型偶尔写的别名，归一到真实分支，不静默拒绝 */
const OP_ALIASES: Record<string, string> = {
  lose: "consume",
  use: "consume",
  used: "consume",
  get: "gain",
  drop: "discard",
};
const ALLOWED_ENTITY_TYPES = new Set(["character", "location", "item", "faction", "creature", "object"]);
/**
 * 中文类别归一（2026-11-30 真跑抓到）。
 *
 * 现场：模型吐 `===新实体===` 时写了中文类型，校验器按英文白名单判 →
 * 「未知实体类型「地点」/「角色」，已拒绝」，**新实体一个都进不来**，
 * 而日志只有一行 warn，界面照常出字——静默失效的第四种形态：
 * 判据语言与数据不一致（前三次分别是 semanticOverflow 声明位置、
 * `type === "中文"` 过滤、extMerged 之后 push）。
 *
 * 判据：先归一再判白名单。认不出的中文仍然拒——放行才是真的污染世界。
 */
const ENTITY_TYPE_ALIASES: Record<string, string> = {
  角色: "character",
  人物: "character",
  主角: "character",
  配角: "character",
  npc: "character",
  地点: "location",
  地方: "location",
  场所: "location",
  地理: "location",
  区域: "location",
  势力: "faction",
  组织: "faction",
  门派: "faction",
  帮派: "faction",
  宗门: "faction",
  物品: "item",
  道具: "item",
  法宝: "item",
  武器: "item",
  生物: "creature",
  妖兽: "creature",
  怪物: "creature",
  灵兽: "creature",
  物件: "object",
  其他: "object",
};
function normalizeEntityType(raw: string): string {
  const t = String(raw ?? "").trim().toLowerCase();
  return ENTITY_TYPE_ALIASES[t] || t;
}

/**
 * 这个词是不是一个实体类别（中文或英文）。
 *
 * 给 `NE|` 解析纠错用：真机跑出过一张叫「角色」的卡——
 * 模型把 `NE|角色|周掌柜|…` 写成类型在前，解析按"名字在前"取，
 * 于是「角色」成了人名，「周掌柜」成了类型。判据放在这里，两处共用一份表。
 */
export function isEntityTypeWord(word: string): boolean {
  const t = String(word ?? "").trim().toLowerCase();
  return ALLOWED_ENTITY_TYPES.has(t) || !!ENTITY_TYPE_ALIASES[t];
}
const MAX_NAME = 40;
const MAX_DESC = 500;
const MAX_QUANTITY = 99;
const MAX_CUSTOM_ACTION = 500;

export interface ItemChangeProposal {
  operation: string;
  name: string;
  quantity?: number;
  category?: string;
  owner?: string;
}

export interface EntityProposal {
  name: string;
  type?: string;
  description?: string;
  [key: string]: unknown;
}

export interface StateProposalInput {
  itemChanges?: ItemChangeProposal[];
  newEntities?: EntityProposal[];
}

export interface RejectedProposal {
  kind: "itemChange" | "entity";
  index: number;
  reason: string;
}

/** 通过校验后字段必填，可直接交给需要 GameEntity 的调用方 */
export interface ValidatedEntity extends EntityProposal {
  name: string;
  type: string;
  description: string;
}

export interface ValidatedProposal {
  accepted: {
    itemChanges: ItemChangeProposal[];
    newEntities: ValidatedEntity[];
  };
  rejected: RejectedProposal[];
}

const clean = (s: string) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u001b]/g, "").trim();

/** 物品名在进入校验前统一清洗（目前只修“筑基丹丹方”这类明确叠词）。 */
export function normalizeProposalItemName(raw: unknown): string {
  return clean(String(raw ?? "")).replace(/^(.+丹)丹方$/u, "$1方");
}

export function validateStateProposal(input: StateProposalInput): ValidatedProposal {
  const accepted: ValidatedProposal["accepted"] = { itemChanges: [], newEntities: [] };
  const rejected: RejectedProposal[] = [];

  (input.itemChanges || []).forEach((c, i) => {
    const rawOp = String(c?.operation ?? "").trim();
    const op = OP_ALIASES[rawOp] || rawOp;
    const name = normalizeProposalItemName(c?.name);
    const qty = Number.isFinite(c?.quantity) ? Math.floor(Number(c?.quantity)) : 1;
    if (!ALLOWED_OPERATIONS.has(op)) {
      rejected.push({ kind: "itemChange", index: i, reason: `未知的物品操作「${op || "空"}」，已拒绝` });
      return;
    }
    if (!name) {
      rejected.push({ kind: "itemChange", index: i, reason: "物品名为空，已拒绝" });
      return;
    }
    if (name.length > MAX_NAME) {
      rejected.push({ kind: "itemChange", index: i, reason: `物品名超过 ${MAX_NAME} 字，疑似异常输出，已拒绝` });
      return;
    }
    if (qty < 0) {
      rejected.push({ kind: "itemChange", index: i, reason: "数量为负数，已拒绝" });
      return;
    }
    accepted.itemChanges.push({
      ...c,
      operation: op,
      name,
      quantity: Math.max(1, Math.min(MAX_QUANTITY, qty)),
    });
  });

  (input.newEntities || []).forEach((e, i) => {
    const name = clean(String(e?.name ?? ""));
    // 中文类别先归一（见 ENTITY_TYPE_ALIASES），否则模型写「地点/角色」全被拒
    const type = normalizeEntityType(String(e?.type ?? "object"));
    const desc = clean(String(e?.description ?? ""));
    if (!name) {
      rejected.push({ kind: "entity", index: i, reason: "实体名为空，已拒绝" });
      return;
    }
    if (name.length > MAX_NAME || desc.length > MAX_DESC) {
      rejected.push({ kind: "entity", index: i, reason: `实体名/描述超长（>${MAX_NAME}/${MAX_DESC} 字），疑似异常输出，已拒绝` });
      return;
    }
    if (!ALLOWED_ENTITY_TYPES.has(type)) {
      rejected.push({ kind: "entity", index: i, reason: `未知实体类型「${type}」，已拒绝` });
      return;
    }
    accepted.newEntities.push({ ...e, name, type, description: desc } as ValidatedEntity);
  });

  return { accepted, rejected };
}

/** 自定义行动归一：保留自由文本表达，只清理控制字符与超长输入。 */
export function normalizeCustomAction(raw: string): {
  type: "custom" | "option";
  text: string;
  optionIndex?: number;
} {
  const text = clean(String(raw ?? "")).slice(0, MAX_CUSTOM_ACTION);
  const optionMatch = /^(?:选\s*)?([1-9]\d?)$/.exec(text);
  if (optionMatch) {
    return { type: "option", text, optionIndex: Number(optionMatch[1]) - 1 };
  }
  return { type: "custom", text };
}

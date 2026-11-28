/**
 * 叙事世界引擎内核 · 状态树 + 事件溯源（2026-11-15 野心批次）
 *
 * 定调（野心企划 F1/F3，基准锚点见 PROCESS/research-游戏模式野心升级/best-practices.md）：
 *  - "The world state lives outside the model"：世界状态在模型之外、结构化可查询，不是 transcript；
 *  - "Event sourcing with content hashing ... All state is recoverable by replaying the journal
 *    from genesis"：事件溯源 + 内容哈希，全部状态可从创世回放；
 *  - "a player can branch from"：日志可分叉（分支宇宙）。
 *
 * 硬规矩（与 world-simulation 同一条判据）：
 *  1. 全是 React/DB 无关的纯函数：输入状态与事件，输出状态；不调模型、不碰数据库；
 *  2. 确定性：禁 Math.random / Date.now——回放必须逐字段可复现；
 *  3. 哈希链：每个事件携带 prevHash / stateHash，断链立刻可查，不许静默改历史。
 */

// ── 一、状态树（F1） ────────────────────────────────────────────────────────

/** 树上每个节点的值 + 最后一次写入的出处（谁、哪一轮）——每条状态都能指到来源。 */
export interface WorldStateNode {
  value: unknown;
  updatedRound: number;
  updatedBy: string;
}

export interface WorldStateTree {
  version: number;
  nodes: Record<string, WorldStateNode>;
}

export const EMPTY_TREE: WorldStateTree = { version: 0, nodes: {} };

/** 读一个路径的值。路径形如 "npc.苏绾.place"；不存在返回 undefined，不猜。 */
export function getAtPath(tree: WorldStateTree, path: string): unknown {
  return tree.nodes[path]?.value;
}

/** 写一个路径（不可变：返回新树，version+1）。value 为 undefined 等价于删除。 */
export function setAtPath(
  tree: WorldStateTree,
  path: string,
  value: unknown,
  round: number,
  actor: string
): WorldStateTree {
  const nodes = { ...tree.nodes };
  if (value === undefined) delete nodes[path];
  else nodes[path] = { value, updatedRound: round, updatedBy: actor };
  return { version: tree.version + 1, nodes };
}

/** 列出某个前缀下的全部路径（按路径排序，确定性）。空前缀 = 全树。 */
export function listPaths(tree: WorldStateTree, prefix = ""): string[] {
  return Object.keys(tree.nodes)
    .filter((p) => (prefix ? p.startsWith(prefix) : true))
    .sort();
}

// ── 二、内容哈希（确定性指纹，非安全用途） ────────────────────────────────────

/** FNV-1a 32 位。两个不同偏移基拼成 64 位指纹，不引 crypto 依赖（前端也能用）。 */
function fnv1a(input: string, offsetBasis: number): string {
  let h = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** 确定性序列化：键排序，保证同内容同哈希（JSON.stringify 键序依赖插入序，不可直接用）。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/** 树内容指纹：只看节点内容，不看 version（version 随写入次数变，内容同则哈希同）。 */
export function hashTree(tree: WorldStateTree): string {
  const body = stableStringify(tree.nodes);
  return `${fnv1a(body, 0x811c9dc5)}${fnv1a(body, 0x01000193)}`;
}

// ── 三、事件溯源（F3） ──────────────────────────────────────────────────────

export interface StateDeltaPayload {
  op: "set" | "delete";
  value?: unknown;
}

/** 引擎事件：journal 的最小单元。全部状态可由 replay(journal) 从创世恢复。 */
export interface EngineEvent {
  seq: number;
  round: number;
  actor: string;
  kind: string;
  path?: string;
  delta?: StateDeltaPayload;
  note?: string;
  prevHash: string;
  stateHash: string;
}

/**
 * 追加事件：先算 journal 末尾哈希作 prevHash，在副本树上应用 delta 得新树与新哈希。
 * prevHash 由本函数生成（调用方不需要传）——日志链永远自洽，外部改历史会被 verify 抓住。
 */
export function appendEvent(
  journal: EngineEvent[],
  tree: WorldStateTree,
  evt: { round: number; actor: string; kind: string; path?: string; delta?: StateDeltaPayload; note?: string }
): { ok: boolean; reason?: string; journal: EngineEvent[]; tree: WorldStateTree; hash: string } {
  const prevHash = journal.length ? journal[journal.length - 1].stateHash : hashTree(tree);
  let next = tree;
  if (evt.path && evt.delta) {
    next = setAtPath(tree, evt.path, evt.delta.op === "set" ? evt.delta.value : undefined, evt.round, evt.actor);
  }
  const stateHash = hashTree(next);
  const event: EngineEvent = {
    seq: journal.length,
    round: evt.round,
    actor: evt.actor,
    kind: evt.kind,
    path: evt.path,
    delta: evt.delta,
    note: evt.note,
    prevHash,
    stateHash,
  };
  return { ok: true, journal: [...journal, event], tree: next, hash: stateHash };
}

/** 从创世回放：逐事件重放 delta，产物与逐次应用的结果逐字段全等。 */
export function replay(journal: EngineEvent[], baseTree: WorldStateTree = EMPTY_TREE): WorldStateTree {
  let tree = baseTree;
  for (const evt of journal) {
    if (evt.path && evt.delta) {
      tree = setAtPath(tree, evt.path, evt.delta.op === "set" ? evt.delta.value : undefined, evt.round, evt.actor);
    }
  }
  return tree;
}

/** 校验哈希链：任一环 prevHash / stateHash 对不上即断，报出断点 seq。 */
export function verifyJournal(journal: EngineEvent[], baseTree: WorldStateTree = EMPTY_TREE): { ok: boolean; brokenAt?: number } {
  let tree = baseTree;
  let expectPrev = hashTree(tree);
  for (const evt of journal) {
    if (evt.prevHash !== expectPrev) return { ok: false, brokenAt: evt.seq };
    if (evt.path && evt.delta) {
      tree = setAtPath(tree, evt.path, evt.delta.op === "set" ? evt.delta.value : undefined, evt.round, evt.actor);
    }
    if (evt.stateHash !== hashTree(tree)) return { ok: false, brokenAt: evt.seq };
    expectPrev = evt.stateHash;
  }
  return { ok: true };
}

/** 分叉（分支宇宙）：截取 seq 之前的事件，得到一条可独立演化的新日志。 */
export function forkJournal(journal: EngineEvent[], uptoSeq: number): EngineEvent[] {
  return journal.filter((e) => e.seq < uptoSeq);
}

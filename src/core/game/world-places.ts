/**
 * 地点资产 —— 「世界可以进」的唯一入口
 *
 * 用户定调（2026-11-23）：秘境最好有名字、探索要有后果、据点要能产出。
 * 现有 `place-ledger.ts` 只存"名字清单"（current / known / visits），
 * 玩家回到某个地方，那地方什么都没变——世界是一张背景板。
 *
 * 这一层给地点加两样东西：
 *   ① **资产**：这里有什么（`yield`）、有多险（`danger`）、探到第几段（`progress`）；
 *   ② **归属**：谁占了这里（`owner`）、多久出一次东西（`produceEvery`）。
 *
 * 三条硬约束（用户点名，不改）：
 *   · **必须是有名字的地方**：泛称（一处山谷 / 密林 / 某地）不许建资产——
 *     名字都没有的地方，玩家第二天不认，等于没发生。
 *   · **探索不新增模型调用**：这一层只改状态、给一句"发生了什么"；
 *     怎么写成正文是正文层的事（成本永远落在玩家那一下）。
 *   · **确定性**：同存档同轮同地点 → 同一结果（roll 是哈希，不是 Math.random）。
 *
 * 纯函数、零依赖、零迁移（全存 extensions Json）。
 */

/** 一次探索推一段，探满三段结算（用户说"3 段后拿到东西或伤了"） */
export const EXPLORE_STAGES = 3;
/** 据点产出节奏：每 6 轮一次 */
export const PRODUCE_EVERY_DEFAULT = 6;
export const MAX_PLACE_ASSETS = 40;

export type PlaceKind = "secret" | "ruin" | "market" | "sect" | "wild" | "home";

export const PLACE_KIND_LABEL: Record<PlaceKind, string> = {
  secret: "秘境",
  ruin: "废墟",
  market: "市集",
  sect: "宗门",
  wild: "荒野",
  home: "据点",
};

export interface PlaceYield {
  name: string;
  /** item＝一件有名字的东西 / fact＝一句只有到过这儿才知道的事 */
  kind: "item" | "fact";
  desc?: string;
}

export interface PlaceAsset {
  name: string;
  kind: PlaceKind;
  /** 危险度 0-3：越深越容易带伤回来 */
  danger: number;
  /** 已经推到第几段 0..3 */
  progress: number;
  /**
   * 挂在哪个已知地点旁边（"清河山附近有一处落星涧"）。
   * 有了它，玩家不必先精确移动到资产名上才能探——现实里"附近"就该能走过去。
   */
  near?: string;
  /** 探到底给什么（生成时就定了，玩家探到底才知道） */
  yield?: PlaceYield;
  /** 被探空：再探就没东西了（但地方还在） */
  exhausted?: boolean;
  /** 据点主人（空＝无主） */
  owner?: string;
  /** 每几轮产出一次 */
  produceEvery?: number;
  /** 上次产出的轮次 */
  lastProduceRound?: number;
  /** 作者种下的 / 引擎生成的（大事件不随机生，但"有个地方"可以随机生） */
  origin: "authored" | "generated";
  createdRound: number;
}

// ── 一、什么才算"有名字的地方" ───────────────────────────────────────────

/** 泛称：这些词做地名等于没名字（玩家第二天不认，等于没发生） */
const GENERIC_PLACE = /^(一处|某个|那个|这个|此地|某地|别处|远处|前方|附近|路上|山谷|密林|林子|树林|山洞|洞府|废墟|秘境|荒野|集市|城里|城外|镇上|村里|山脚|山顶|水边|alir)$/;

/**
 * 这个名字能不能当资产。
 * 判据：① 2-12 字；② 不是泛称；③ 不含"某/一处/那个"这种指代。
 */
export function isNameablePlace(raw: string): boolean {
  const n = String(raw || "").trim();
  if (n.length < 2 || n.length > 12) return false;
  if (GENERIC_PLACE.test(n)) return false;
  if (/[某那个一处]+(座|片|条|间)?/.test(n) && n.length <= 4) return false;
  return true;
}

// ── 二、秘境生成（零模型、确定性、必须有名字） ─────────────────────────────

const SECRET_HEAD = [
  "落星", "断魂", "白骨", "青苔", "赤沙", "寒潭", "空山", "无回",
  "鬼哭", "月牙", "枯井", "半截", "照影", "沉钟", "九曲", "哑泉",
];
const SECRET_TAIL = ["涧", "窑", "渡", "坡", "崖", "洞", "潭", "桥", "庙", "关", "碑", "窟"];

const RUIN_HEAD = ["塌了半边的", "长了草的", "烧过的", "封了门的", "没人敢住的"];
const RUIN_TAIL = ["山神庙", "驿馆", "祠堂", "石坊", "旧营", "牌楼"];

/** 战利品字库：给的是"有名字的东西"，不是"一件装备" */
const LOOT_ITEM = [
  "半枚铜印", "锈住的剑格", "缺角的玉玦", "褪色的符纸", "一截断箭",
  "包着油布的札子", "刻着「归」字的木牌", "磨平的骨哨", "半页账册",
];
const LOOT_FACT = [
  "这地方有人来过，而且是最近——灰上有新脚印",
  "墙上被人用刀刻了一句话：别往里走",
  "供桌底下压着一张名单，三个名字被划掉了",
  "有人在里面住过很久：灶是热的，人不见了",
  "最里面那道门是从外面锁上的",
];

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const pick = <T,>(arr: T[], n: number): T => arr[n % arr.length];

/**
 * 生成一个有名字的秘境/废墟。
 *
 * 同名就给别的组合（`taken` 是已有地名）——两个"落星涧"会让玩家以为走错了。
 * 生成上限 24 次尝试，全撞了就加序号（仍然有名字，只是带号）。
 */
export function makeSecretPlace(input: {
  seed: number;
  round: number;
  kind?: "secret" | "ruin";
  /** 已有地名（防重名） */
  taken?: string[];
  /** 危险度：默认按 kind 给（秘境 2、废墟 1） */
  danger?: number;
  /** 挂在哪个已知地点旁边（不填＝独立的地方，要真的走过去） */
  near?: string;
}): PlaceAsset {
  const kind: "secret" | "ruin" = input.kind === "ruin" ? "ruin" : "secret";
  const taken = new Set((input.taken || []).map((s) => String(s || "").trim()));
  const base = hash(`${input.seed}|${kind}|${input.round}`);
  let name = "";
  for (let i = 0; i < 24; i += 1) {
    const h = (base + i * 7919) >>> 0;
    const cand = kind === "ruin"
      ? `${pick(RUIN_HEAD, h)}${pick(RUIN_TAIL, h >>> 5)}`
      : `${pick(SECRET_HEAD, h)}${pick(SECRET_TAIL, h >>> 5)}`;
    if (!taken.has(cand)) { name = cand; break; }
  }
  if (!name) {
    const h = base;
    name = `${pick(kind === "ruin" ? RUIN_HEAD : SECRET_HEAD, h)}${pick(kind === "ruin" ? RUIN_TAIL : SECRET_TAIL, h >>> 5)}${(base % 9) + 2}`;
  }

  const danger = Math.max(0, Math.min(3, input.danger ?? (kind === "secret" ? 2 : 1)));
  // 战利品：一件东西 或 一句秘闻（废墟偏东西，秘境偏秘闻）
  const isItem = (base >>> 3) % 2 === 0;
  const y = (base >>> 7) % 5;
  const yieldItem: PlaceYield = isItem
    ? { name: pick(LOOT_ITEM, y), kind: "item", desc: "从里头带出来的" }
    : { name: "一句秘闻", kind: "fact", desc: pick(LOOT_FACT, y) };

  return {
    name,
    kind,
    danger,
    progress: 0,
    yield: yieldItem,
    ...(input.near && String(input.near).trim() ? { near: String(input.near).trim().slice(0, 24) } : {}),
    origin: "generated",
    createdRound: Math.max(0, Math.floor(input.round || 0)),
  };
}

// ── 三、容错解析 ─────────────────────────────────────────────────────────

const KINDS: PlaceKind[] = ["secret", "ruin", "market", "sect", "wild", "home"];

export function normalizeAssets(raw: unknown): PlaceAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaceAsset[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(0, MAX_PLACE_ASSETS)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    const name = String(o.name || "").trim().slice(0, 24);
    if (!name || !isNameablePlace(name) || seen.has(name)) continue;
    seen.add(name);
    const kind: PlaceKind = KINDS.includes(o.kind) ? o.kind : "wild";
    const progress = Math.max(0, Math.min(EXPLORE_STAGES, Math.floor(Number(o.progress) || 0)));
    const y = o.yield && typeof o.yield === "object" ? o.yield : null;
    out.push({
      name,
      kind,
      danger: Math.max(0, Math.min(3, Math.floor(Number(o.danger) || 0))),
      progress,
      ...(y && typeof y.name === "string"
        ? { yield: { name: String(y.name).slice(0, 30), kind: y.kind === "fact" ? "fact" as const : "item" as const, ...(typeof y.desc === "string" ? { desc: y.desc.slice(0, 120) } : {}) } }
        : {}),
      ...(o.exhausted ? { exhausted: true } : {}),
      ...(typeof o.near === "string" && o.near.trim() ? { near: o.near.trim().slice(0, 24) } : {}),
      ...(typeof o.owner === "string" && o.owner.trim() ? { owner: o.owner.trim().slice(0, 20) } : {}),
      ...(Number.isFinite(Number(o.produceEvery)) ? { produceEvery: Math.max(1, Math.min(30, Math.floor(Number(o.produceEvery)))) } : {}),
      ...(Number.isFinite(Number(o.lastProduceRound)) ? { lastProduceRound: Math.max(0, Math.floor(Number(o.lastProduceRound))) } : {}),
      origin: o.origin === "authored" ? "authored" : "generated",
      createdRound: Math.max(0, Math.floor(Number(o.createdRound) || 0)),
    });
  }
  return out;
}

/** 找一处资产（按名字） */
export function findAsset(list: PlaceAsset[] | undefined, name: string): PlaceAsset | undefined {
  const n = String(name || "").trim();
  if (!n) return undefined;
  return (list || []).find((a) => a.name === n);
}

/** 写入/替换一处资产（按名字 upsert） */
export function upsertAsset(list: PlaceAsset[] | undefined, asset: PlaceAsset): PlaceAsset[] {
  const arr = [...(list || [])];
  const i = arr.findIndex((a) => a.name === asset.name);
  if (i >= 0) arr[i] = asset;
  else arr.push(asset);
  return arr.slice(-MAX_PLACE_ASSETS);
}

/**
 * 玩家此刻能不能碰这处资产。
 *
 * 两种算"在"：① 脚下就叫这个名字；② 它挂在脚下这处旁边（"清河山附近的落星涧"）。
 * 第二种必须留——否则生成出来的秘境玩家永远走不到（正文不负责精确移动），
 * 三段探索就成了死路。
 */
export function isAt(asset: PlaceAsset, current: string): boolean {
  const cur = String(current || "").trim();
  if (!cur) return false;
  if (asset.name === cur) return true;
  return !!asset.near && asset.near === cur;
}

// ── 四、探索（3 段，第 3 段结算） ─────────────────────────────────────────

export type ExploreOutcome = "step" | "found" | "hurt" | "empty" | "done";

export interface ExploreResult {
  ok: boolean;
  reason?: string;
  asset: PlaceAsset;
  outcome: ExploreOutcome;
  /** 一句"发生了什么"——正文与面板都用它，不要各写一份 */
  note: string;
  loot?: PlaceYield;
  /** 掉多少体力（受伤时才有） */
  hurt?: number;
}

const DEPTH_NOTE = [
  "往里走了几步，脚下的灰是新的",
  "越往里越冷，墙上有抓痕",
  "到了最里面——这里比外面安静得多",
];

/**
 * 推一段。
 *
 * 结算只在第 3 段：`danger × 18%` 的概率带伤回来（伤后退一段，不卡死）。
 * 没伤就拿到 `yield`（探到底才知道是什么），并且这地方被标成已探空。
 */
export function exploreStep(
  asset: PlaceAsset,
  input: { seed: number; round: number; player: string }
): ExploreResult {
  const a: PlaceAsset = { ...asset };
  if (a.exhausted || a.progress >= EXPLORE_STAGES) {
    return {
      ok: false,
      reason: "这地方已经被你翻遍了",
      asset: a,
      outcome: "done",
      note: `${a.name}你已经走到底了，没什么可再看的`,
    };
  }

  a.progress = Math.min(EXPLORE_STAGES, a.progress + 1);

  if (a.progress < EXPLORE_STAGES) {
    return {
      ok: true,
      asset: a,
      outcome: "step",
      note: DEPTH_NOTE[a.progress - 1] || "又往里走了一段",
    };
  }

  // 第三段：结算
  const roll = hash(`${input.seed}|${a.name}|${input.round}|${input.player}`) % 100;
  const hurtChance = a.danger * 18;
  if (roll < hurtChance) {
    const hurt = 8 + a.danger * 4;
    a.progress = EXPLORE_STAGES - 1; // 被逼退一段：有代价，但不卡死
    return {
      ok: true,
      asset: a,
      outcome: "hurt",
      hurt,
      note: `${a.name}最里面出了事——你退了出来，身上带了伤`,
    };
  }

  if (!a.yield) {
    a.exhausted = true;
    return { ok: true, asset: a, outcome: "empty", note: `${a.name}里是空的，什么都没有` };
  }

  a.exhausted = true;
  return {
    ok: true,
    asset: a,
    outcome: "found",
    loot: a.yield,
    note: a.yield.kind === "item"
      ? `在${a.name}最里面，你找到了${a.yield.name}`
      : `${a.name}最里面留着痕迹：${a.yield.desc || a.yield.name}`,
  };
}

// ── 五、据点（占 / 建 / 守 / 产出） ────────────────────────────────────────

export interface ClaimResult {
  ok: boolean;
  reason?: string;
  asset: PlaceAsset;
  note: string;
}

/**
 * 占下一块地方。
 *
 * 三条：① 有名字（泛称占不了）；② 无主（已经有人的地方要打，那是另一条路）；
 * ③ 不能是已经被探空的秘境——你把里面搬空了，占下来也没意义。
 */
export function claimPlace(
  asset: PlaceAsset,
  input: { by: string; round: number }
): ClaimResult {
  const a: PlaceAsset = { ...asset };
  if (!isNameablePlace(a.name)) {
    return { ok: false, reason: "这地方连个名字都没有，占下来也不算你的", asset: a, note: "" };
  }
  if (a.owner) {
    return { ok: false, reason: a.owner === input.by ? "这儿已经是你的了" : `这儿是${a.owner}的地方`, asset: a, note: "" };
  }
  if (a.exhausted && a.kind === "secret") {
    return { ok: false, reason: "秘境已经被搬空了，占了也是空地", asset: a, note: "" };
  }
  a.owner = input.by;
  a.kind = "home";
  a.produceEvery = a.produceEvery || PRODUCE_EVERY_DEFAULT;
  a.lastProduceRound = Math.max(0, Math.floor(input.round || 0));
  return { ok: true, asset: a, note: `你占了${a.name}——往后这儿算你的地方` };
}

export interface Production {
  place: string;
  owner: string;
  line: string;
  yield: PlaceYield;
}

/**
 * 到点的据点出东西。
 *
 * 判据：`round - lastProduceRound >= produceEvery`。产出是**有名字的东西或一句事**，
 * 不是"一些资源"——说不出是什么的产出，等于没产出。
 */
export function settleProduction(
  list: PlaceAsset[] | undefined,
  input: { round: number; seed: number }
): { assets: PlaceAsset[]; produced: Production[] } {
  const round = Math.max(0, Math.floor(input.round || 0));
  const produced: Production[] = [];
  const assets = (list || []).map((a) => {
    if (!a.owner) return a;
    const every = Math.max(1, a.produceEvery || PRODUCE_EVERY_DEFAULT);
    const last = Number(a.lastProduceRound ?? a.createdRound ?? 0);
    if (round - last < every) return a;
    const h = hash(`${input.seed}|${a.name}|${round}`);
    const isItem = h % 3 !== 0;
    const y: PlaceYield = isItem
      ? { name: pick(LOOT_ITEM, h >>> 3), kind: "item", desc: `${a.name}里翻出来的` }
      : { name: "一句消息", kind: "fact", desc: pick(LOOT_FACT, h >>> 3) };
    produced.push({
      place: a.name,
      owner: a.owner,
      line: isItem ? `${a.name}这个月出了一件东西：${y.name}` : `${a.name}那边传来一句：${y.desc}`,
      yield: y,
    });
    return { ...a, lastProduceRound: round };
  });
  return { assets, produced };
}

// ── 六、面板用的一句话 ───────────────────────────────────────────────────

export function describeAsset(a: PlaceAsset): string {
  const kind = PLACE_KIND_LABEL[a.kind] || a.kind;
  const bits = [`${a.name}（${kind}）`];
  if (a.owner) bits.push(`属${a.owner}`);
  if (a.danger >= 2) bits.push("凶险");
  if (a.progress > 0 && !a.exhausted) bits.push(`已探 ${a.progress}/${EXPLORE_STAGES}`);
  if (a.exhausted) bits.push("已探空");
  return bits.join(" · ");
}

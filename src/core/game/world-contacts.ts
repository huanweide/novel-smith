/**
 * 传音关系 —— 「要先互加，才能互相说话」
 *
 * 用户原话（2026-11-17）：
 *   「可以发给任何人，当然前提是二人互加聊天传音——这是二人的联络」
 *   「人与人需要加上传音符聊天才能互相聊天，npc 也是，需要主动提出交互（交互界面的）」
 *   「整体希望做成一个我们的聊天系统平台，微信一样的」
 *
 * 所以这一层管的是**好友关系**，不是消息本身：
 *   - 一条联系链（ContactLink）两端都得点头才算通；
 *   - NPC 可以主动发起（pending），玩家在他的界面里看到「想加你」并决定应不应；
 *   - NPC 与 NPC 之间也走同一套——世界不是只围着玩家连的。
 *
 * 三条硬判据：
 *   ① **单向不算通**：只有 `accepted` 才能收发消息，`pending` 一律拦；
 *   ② 谁提的记下来（`requestedBy`），界面要能说「是他先找的你」；
 *   ③ 拒绝可以再提，但同一条链不留重复记录（键按名字字典序规范化）。
 */

/**
 * 好友关系五态（2026-11-17 夜定，替换原来的三态）。
 *
 * 用户原话：「接收方如果发生什么之类可主动销毁传音符（玩家也可以）」——
 * 原来只有「待应/已通/被拒」，销毁无处可去，只能硬删一条链；
 * 硬删的后果是「他为什么忽然不接我话了」永远查不出来，而且删完还能立刻再递，
 * 等于没有代价。所以补上 `severed`：断开是有记录的，重连要等冷期。
 *
 *   pending  一方递了帖，等另一方处置（单向，发不出去）
 *   accepted 通了，只有这一态能收发
 *   refused  没应（可以再递：人会改主意）
 *   severed  一方销毁了传音符（断开，冷却后才能再递）
 */
export type ContactStatus = "pending" | "accepted" | "refused" | "severed";

/**
 * 关系本身是什么——**与通道分开**。
 *
 * 为什么要分开：亲疏（他是你师兄/仇人）和「能不能传音」是两件事。
 * 合成一个字段，就会出现「仇人因为是仇人所以不能传音」这种把设定当机制的错，
 * 也会出现「结义兄弟还得先递帖加好友」这种荒谬流程。
 */
export type BondKind =
  | "kin"        // 血亲
  | "sworn"      // 结义
  | "master"     // 师父（他教我）
  | "disciple"   // 徒弟（我教他）
  | "peer"       // 同门（师兄/师弟/师姐/师妹）
  | "comrade"    // 战友/同袍
  | "lover"      // 道侣/情人
  | "ally"       // 盟友
  | "rival"      // 对手
  | "enemy"      // 仇敌
  | "acquaintance"; // 相识（默认）

/** 开局就互通的关系：亲属与师门。定调见下方 `DEFAULT_FRIEND_BONDS` 注释。 */
export const DEFAULT_FRIEND_BONDS: BondKind[] = ["kin", "sworn", "master", "disciple", "peer", "lover"];

export interface ContactLink {
  /** 规范化键：a < b（字典序），同一对关系只有一条 */
  id: string;
  a: string;
  b: string;
  status: ContactStatus;
  /** 谁先提的 */
  requestedBy: string;
  round: number;
  /** 传音符 / 名片的字形（世界观决定：传音符、阵盘、微信名片…） */
  ticket: string;
  /** 这层关系是什么（亲疏）。缺省 = 相识 */
  bond?: BondKind;
  /** 这条链从哪来：开局亲缘 / 递帖 / 世界推演落的 */
  origin?: "kin" | "request" | "story";
  /** 谁销毁的、第几轮、为什么——断开也要留痕，否则查不出「他为什么不接话了」 */
  severedBy?: string;
  severedRound?: number;
  severReason?: string;
  /** 结识被拒后的冷却截止轮次（round < cooldownUntil 时拦下） */
  cooldownUntil?: number;
}

/** 销毁传音符后的冷期（回合）：刚翻脸就往回递，只会更糟。 */
export const SEVER_COOLDOWN = 3;

const TICKET_BY_GENRE: Record<string, string> = {
  xianxia: "传音符",
  wuxia: "信物",
  modern: "联系方式",
  scifi: "通讯码",
  other: "名帖",
};

export function ticketFor(genre?: string): string {
  return TICKET_BY_GENRE[(genre || "other")] || TICKET_BY_GENRE.other;
}

export function linkKey(a: string, b: string): string {
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

export function findLink(links: ContactLink[] | undefined, a: string, b: string): ContactLink | undefined {
  const id = linkKey(a.trim(), b.trim());
  return (links || []).find((l) => l.id === id);
}

/**
 * 能不能给这个人发消息。
 *
 * 只有一条路：**已经 accepted**。pending 不算——「提了」不等于「通了」，
 * 否则玩家会莫名其妙收到一堆不认识的人的消息，那就不叫加好友了。
 */
export function canChat(
  links: ContactLink[] | undefined,
  a: string,
  b: string
): { allowed: boolean; reason: string; link?: ContactLink } {
  const x = (a || "").trim();
  const y = (b || "").trim();
  if (!x || !y) return { allowed: false, reason: "没说清要跟谁说话" };
  if (x === y) return { allowed: false, reason: "不能跟自己递话" };
  const link = findLink(links, x, y);
  if (!link) return { allowed: false, reason: `还没和${y}互加传音，递不出去` };
  if (link.status === "accepted") return { allowed: true, reason: "", link };
  if (link.status === "pending") {
    return link.requestedBy === x
      ? { allowed: false, reason: `已经递过名帖，等${y}应下`, link }
      : { allowed: false, reason: `${y}想加你，你还没应`, link };
  }
  if (link.status === "severed") {
    return { allowed: false, reason: `${link.severedBy || y}把传音符销毁了——这条路断了`, link };
  }
  return { allowed: false, reason: `${y}拒了，暂时递不过去`, link };
}

/**
 * 面板上那一行字：这段关系现在是什么状态。
 *
 * 与 `canChat` 分开：`canChat` 只回答「能不能发消息」，
 * 这里回答「我们俩算什么」——界面上要能一眼看出「通了 / 他递了帖 / 断在他手上」。
 */
export type FriendState = "stranger" | "pending-out" | "pending-in" | "friends" | "refused" | "severed";

export const FRIEND_STATE_LABEL: Record<FriendState, string> = {
  stranger: "未通传音",
  "pending-out": "帖递出去了，等他应",
  "pending-in": "他递了帖，等你应",
  friends: "已通",
  refused: "他没应",
  severed: "传音符已销毁",
};

export function friendState(links: ContactLink[] | undefined, me: string, other: string): {
  state: FriendState;
  link?: ContactLink;
  label: string;
  bond: BondKind;
} {
  const m = (me || "").trim();
  const o = (other || "").trim();
  const link = m && o ? findLink(links, m, o) : undefined;
  const bond: BondKind = link?.bond || "acquaintance";
  if (!link) return { state: "stranger", label: FRIEND_STATE_LABEL.stranger, bond };
  if (link.status === "accepted") return { state: "friends", link, label: FRIEND_STATE_LABEL.friends, bond };
  if (link.status === "pending") {
    const mine = link.requestedBy === m;
    const key: FriendState = mine ? "pending-out" : "pending-in";
    return { state: key, link, label: FRIEND_STATE_LABEL[key], bond };
  }
  if (link.status === "severed") return { state: "severed", link, label: FRIEND_STATE_LABEL.severed, bond };
  return { state: "refused", link, label: FRIEND_STATE_LABEL.refused, bond };
}

export interface RequestInput {
  from: string;
  to: string;
  round: number;
  /** 传音符字形（不传就按世界观默认） */
  ticket?: string;
  genre?: string;
  /** 一句话说明来意（NPC 提申请时带上，界面才不像垃圾广告） */
  note?: string;
}

export interface RequestResult {
  links: ContactLink[];
  link: ContactLink;
  /** 这次是新增、还是把旧的 refused 重新提了一次 */
  created: boolean;
}

/**
 * 递名帖。已经 accepted 的不重复提；refused 的允许重提（人可以在之后改变主意）。
 * 重复 pending 保持原样（不要刷成新的时间，否则界面上的"等了两轮"会失真）。
 */
export function requestLink(links: ContactLink[] | undefined, input: RequestInput): RequestResult {
  const from = (input.from || "").trim();
  const to = (input.to || "").trim();
  const id = linkKey(from, to);
  const ticket = input.ticket || ticketFor(input.genre);
  const list = [...(links || [])];
  const idx = list.findIndex((l) => l.id === id);

  if (idx >= 0) {
    const old = list[idx];
    if (old.status === "accepted") return { links: list, link: old, created: false };
    if (old.status === "pending") return { links: list, link: old, created: false };
    // refused → 重新提
    const revived: ContactLink = { ...old, status: "pending", requestedBy: from, round: input.round, ticket };
    list[idx] = revived;
    return { links: list, link: revived, created: true };
  }

  const link: ContactLink = {
    id,
    a: from <= to ? from : to,
    b: from <= to ? to : from,
    status: "pending",
    requestedBy: from,
    round: input.round,
    ticket,
  };
  list.push(link);
  return { links: list, link, created: true };
}

export interface RespondInput {
  /** 谁在应（被申请的那一方） */
  by: string;
  /** 对方 */
  other: string;
  accept: boolean;
  round: number;
}

/**
 * 应或不应。
 *
 * 只有**被申请的那一方**能应——自己给自己点头不算数（否则"互加"就成了一句空话）。
 */
export function respondLink(links: ContactLink[] | undefined, input: RespondInput): {
  ok: boolean;
  error?: string;
  links: ContactLink[];
  link?: ContactLink;
} {
  const by = (input.by || "").trim();
  const other = (input.other || "").trim();
  const list = [...(links || [])];
  const idx = list.findIndex((l) => l.id === linkKey(by, other));
  if (idx < 0) return { ok: false, error: "没有这条名帖", links: list };
  const link = list[idx];
  if (link.status !== "pending") return { ok: false, error: "这条名帖已经处置过了", links: list };
  if (link.requestedBy === by) return { ok: false, error: "这是你自己递出去的，得等对方应", links: list };

  const next: ContactLink = { ...link, status: input.accept ? "accepted" : "refused", round: input.round };
  list[idx] = next;
  return { ok: true, links: list, link: next };
}

/**
 * 递帖前的许可判定（比 `requestLink` 更严的一层）。
 *
 * 为什么单独一层而不是改 `requestLink` 的签名：
 * `requestLink` 是纯写入（有就更新、没有就新建），老调用方与老测试都依赖它这个语义；
 * 「能不能递」是判断，判断和执行分开，才好在界面上把灰按钮的**理由**说清楚。
 */
export function requestGuard(
  links: ContactLink[] | undefined,
  input: { from: string; to: string; round: number }
): { allowed: boolean; reason: string; link?: ContactLink } {
  const from = (input.from || "").trim();
  const to = (input.to || "").trim();
  if (!from || !to) return { allowed: false, reason: "没说清要递给谁" };
  if (from === to) return { allowed: false, reason: "不用给自己递帖" };
  const link = findLink(links, from, to);
  if (!link) return { allowed: true, reason: "" };
  if (link.status === "accepted") return { allowed: false, reason: `早和${to}通了，不用再递`, link };
  if (link.status === "pending") {
    return link.requestedBy === from
      ? { allowed: false, reason: `帖已经递过去了，等${to}应下`, link }
      : { allowed: false, reason: `${to}的帖还在你手上——先应或不应`, link };
  }
  if (link.status === "severed") {
    const since = Number(link.severedRound) || 0;
    const wait = since + SEVER_COOLDOWN - (input.round || 0);
    if (wait > 0) {
      return {
        allowed: false,
        reason: `${link.severedBy || to}刚把传音符销毁了（还差 ${wait} 轮），这时候递过去只会更糟`,
        link,
      };
    }
    return { allowed: true, reason: "", link };
  }
  // refused：若仍在冷却期内则拦下，冷却过后允许再递
  if (link.cooldownUntil && (input.round || 0) < link.cooldownUntil) {
    const wait = link.cooldownUntil - (input.round || 0);
    return {
      allowed: false,
      reason: `刚被${to}拒过（还差 ${wait} 轮冷却），过几轮再设法结识`,
      link,
    };
  }
  return { allowed: true, reason: "", link };
}

export interface SeverInput {
  /** 谁销毁（两侧都可以：持有者销毁自己那一半，等于这条路断了） */
  by: string;
  other: string;
  round: number;
  reason?: string;
}

/**
 * 销毁传音符 —— 断开这条路。
 *
 * 用户原话：「接收方如果发生什么之类可主动销毁传音符（玩家也可以）」。
 * 三条判据：
 *   ① 只能销毁**已经存在**的链（没通过的人不需要销毁，直接不理就行）；
 *   ② 断开是双向的（传音是一对，收不到就是收不到），但**谁断的**要记下来；
 *   ③ 记轮次：冷期靠它算，界面靠它说「他三轮前跟你断了」。
 */
export function severLink(links: ContactLink[] | undefined, input: SeverInput): {
  ok: boolean;
  error?: string;
  links: ContactLink[];
  link?: ContactLink;
} {
  const by = (input.by || "").trim();
  const other = (input.other || "").trim();
  const list = [...(links || [])];
  if (!by || !other) return { ok: false, error: "没说清跟谁断", links: list };
  const idx = list.findIndex((l) => l.id === linkKey(by, other));
  if (idx < 0) return { ok: false, error: "本来就没通，谈不上销毁", links: list };
  const link = list[idx];
  if (link.status === "severed") return { ok: true, links: list, link };
  const next: ContactLink = {
    ...link,
    status: "severed",
    severedBy: by,
    severedRound: Math.max(0, Math.floor(input.round || 0)),
    severReason: (input.reason || "").slice(0, 80),
  };
  list[idx] = next;
  return { ok: true, links: list, link: next };
}

/**
 * 开局亲缘直接互通 —— 「若开局已存在亲属关系则默认互为好友」。
 *
 * 为什么把师门也算进来（师父/徒弟/同门）：
 * 用户点名的动机列表是「潜在盟友、仇人、战友、师父、亲人」——师父既然是他的动机来源，
 * 师徒之间却要"先递帖加好友"才能说话，是荒谬的。所以亲属 + 师门 + 结义 + 道侣互通。
 *
 * 幂等：已经有的链不改状态（只补 bond），所以每次读档跑一遍也不会把它刷成"刚通的"。
 */
export function ensureBondLink(
  links: ContactLink[] | undefined,
  input: {
    a: string; b: string; bond: BondKind; round: number; ticket?: string;
    /**
     * 强制建立（哪怕这层关系不在开局即互通之列）。
     * 只给「关系请求被对方应下」用：结盟/同门这类关系如果不 force，
     * 旧逻辑会因为不在 DEFAULT_FRIEND_BONDS 而悄悄不落库——请求成了，关系却没了。
     */
    force?: boolean;
  }
): { links: ContactLink[]; link?: ContactLink; created: boolean } {
  const a = (input.a || "").trim();
  const b = (input.b || "").trim();
  if (!a || !b || a === b) return { links: [...(links || [])], created: false };
  const ticket = input.ticket || ticketFor();
  const list = [...(links || [])];
  const idx = list.findIndex((l) => l.id === linkKey(a, b));
  const auto = DEFAULT_FRIEND_BONDS.includes(input.bond) || input.force === true;

  if (idx >= 0) {
    const old = list[idx];
    const patched: ContactLink = {
      ...old,
      bond: old.bond && old.bond !== "acquaintance" ? old.bond : input.bond,
      // 只有还通着的才往上抬成 accepted；被销毁的链不会因为「血缘」自动复位——
      // 亲人也会翻脸，翻脸之后要不要和好是人的事，不是血缘的事。
      ...(auto && old.status === "pending" ? { status: "accepted" as ContactStatus } : {}),
    };
    list[idx] = patched;
    return { links: list, link: patched, created: false };
  }

  if (!auto) return { links: list, created: false };
  const link: ContactLink = {
    id: linkKey(a, b),
    a: a <= b ? a : b,
    b: a <= b ? b : a,
    status: "accepted",
    requestedBy: a,
    round: Math.max(0, Math.floor(input.round || 0)),
    ticket,
    bond: input.bond,
    // 血缘/师门是开局自带（kin）；靠请求被应下的算 request——两者在「能不能断」上一样，
    // 但在世界里来路不同，日后要区分也留了余地。
    origin: DEFAULT_FRIEND_BONDS.includes(input.bond) ? "kin" : "request",
  };
  list.push(link);
  return { links: list, link, created: true };
}

/** 只改关系性质（世界推演出「他是你失散多年的兄长」时用），不动通道状态。 */
export function setBond(
  links: ContactLink[] | undefined,
  input: { a: string; b: string; bond: BondKind }
): ContactLink[] {
  const list = [...(links || [])];
  const idx = list.findIndex((l) => l.id === linkKey(input.a, input.b));
  if (idx < 0) return list;
  list[idx] = { ...list[idx], bond: input.bond };
  return list;
}

/** 我跟某人是什么关系（无链也能答，答"相识"）。 */
export function bondOf(links: ContactLink[] | undefined, a: string, b: string): BondKind {
  return findLink(links, a, b)?.bond || "acquaintance";
}

/**
 * 结识推演落账（第 3 期）：
 *   accept=true  -> accepted (origin: "story")
 *   accept=false -> refused  (cooldownUntil = round + cooldownRounds)
 */
export function recordAcquaintResult(
  links: ContactLink[] | undefined,
  input: { from: string; to: string; accept: boolean; round: number; cooldownRounds?: number; ticket?: string }
): { links: ContactLink[]; link: ContactLink } {
  const from = (input.from || "").trim();
  const to = (input.to || "").trim();
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const cooldown = Math.max(1, Math.trunc(input.cooldownRounds ?? 3));
  const id = linkKey(from, to);
  const ticket = input.ticket || ticketFor();
  const list = [...(links || [])];
  const idx = list.findIndex((l) => l.id === id);

  const link: ContactLink = {
    id,
    a: from <= to ? from : to,
    b: from <= to ? to : from,
    status: input.accept ? "accepted" : "refused",
    requestedBy: from,
    round,
    ticket,
    origin: "story",
    ...(!input.accept ? { cooldownUntil: round + cooldown } : {}),
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...link, ...(!input.accept ? { cooldownUntil: round + cooldown } : { cooldownUntil: undefined }) };
  else list.push(link);
  return { links: list, link };
}

/** 我的联系人（已通的）。 */export function acceptedPartners(links: ContactLink[] | undefined, me: string): string[] {
  const m = (me || "").trim();
  return (links || [])
    .filter((l) => l.status === "accepted" && (l.a === m || l.b === m))
    .map((l) => (l.a === m ? l.b : l.a))
    .filter(Boolean);
}

/** 我收到的、还没处置的申请。 */
export function incomingRequests(links: ContactLink[] | undefined, me: string): ContactLink[] {
  const m = (me || "").trim();
  return (links || []).filter((l) => l.status === "pending" && l.requestedBy !== m && (l.a === m || l.b === m));
}

/** 我递出去、还没被应的。 */
export function outgoingRequests(links: ContactLink[] | undefined, me: string): ContactLink[] {
  const m = (me || "").trim();
  return (links || []).filter((l) => l.status === "pending" && l.requestedBy === m && (l.a === m || l.b === m));
}

/** 对方叫什么（从一条链里取出另一端）。 */
export function otherSide(link: ContactLink, me: string): string {
  return link.a === me ? link.b : link.a;
}

/** 读档容错：脏数据丢掉，不让一条坏链把好友列表炸掉。 */
export function normalizeLinks(raw: unknown): ContactLink[] {
  if (!Array.isArray(raw)) return [];
  const bonds = new Set<string>([
    "kin", "sworn", "master", "disciple", "peer", "comrade", "lover", "ally", "rival", "enemy", "acquaintance",
  ]);
  const out: ContactLink[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(0, 80)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.a !== "string" || typeof o.b !== "string") continue;
    const a = o.a.trim();
    const b = o.b.trim();
    if (!a || !b || a === b) continue;
    const id = linkKey(a, b);
    if (seen.has(id)) continue;
    seen.add(id);
    const status: ContactStatus =
      o.status === "accepted" || o.status === "refused" || o.status === "severed" ? o.status : "pending";
    const requestedBy = typeof o.requestedBy === "string" && o.requestedBy.trim()
      ? o.requestedBy.trim()
      : a;
    out.push({
      id,
      a: a <= b ? a : b,
      b: a <= b ? b : a,
      status,
      requestedBy,
      round: Number.isFinite(Number(o.round)) ? Number(o.round) : 0,
      ticket: typeof o.ticket === "string" && o.ticket ? o.ticket.slice(0, 12) : ticketFor(),
      ...(typeof o.bond === "string" && bonds.has(o.bond) ? { bond: o.bond as BondKind } : {}),
      ...(o.origin === "kin" || o.origin === "request" || o.origin === "story" ? { origin: o.origin } : {}),
      ...(typeof o.severedBy === "string" && o.severedBy ? { severedBy: o.severedBy.slice(0, 40) } : {}),
      ...(Number.isFinite(Number(o.severedRound)) ? { severedRound: Math.max(0, Number(o.severedRound)) } : {}),
      ...(typeof o.severReason === "string" && o.severReason ? { severReason: o.severReason.slice(0, 80) } : {}),
      ...(Number.isFinite(Number(o.cooldownUntil)) && Number(o.cooldownUntil) > 0
        ? { cooldownUntil: Math.trunc(Number(o.cooldownUntil)) }
        : {}),
    });
  }
  return out;
}

/**
 * 社会交互层 —— 玩家与 NPC 共用的一套「动作函数」
 *
 * 用户定调（2026-11-17 夜）：
 *   「实现一套 NPC 与玩家统一的社会交互系统：所有角色（含 NPC 与 NPC、NPC 与玩家）
 *     均通过同一交互页面和交互函数进行操作，交互内容包括战斗、切磋、添加好友等，
 *     所有玩家可以做的交互，且均可封装为函数供 NPC 自主调用，作为其自主行动的能力。」
 *   「默认流程为 NPC 先发起交互函数，加好友成功后才能互相传音。」
 *   「NPC 需具备主动添加好友的动机与理由，如潜在盟友、仇人、战友、师父、亲人等，
 *     若开局已存在亲属关系则默认互为好友。」
 *   「接收方如果发生什么之类可主动销毁传音符（玩家也可以）。」
 *
 * 为什么要有这一层，而不是继续在路由里写 if：
 *   之前玩家能做的事分散在三处（角色卡左栏、往来接口、行动接口），
 *   NPC 只能做其中一小块（发消息），于是「NPC 也有玩家的面板」只是句话。
 *   现在只有**一张动词表**：玩家点它、NPC 调它、世界推演派它，走的都是 `runSocialCall`。
 *   想让 NPC 会做一件新事，往表里加一行，两边同时获得。
 *
 * 四条硬判据（写进代码，不靠自觉）：
 *   ① **一道门**：所有动词都过 `gateSocial`，不允许某写个 if 就绕过去；
 *   ② **传音是通道，亲疏是关系**：bond（亲属/仇人）与 status（能不能传音）分开两栏；
 *   ③ **远程必须已通**：不在同一处时，除递帖/销毁/寄信外一律要 accepted，否则说清理由；
 *   ④ **不许等**（2026-11-28 改）：没有任何动词"起了头、等几回合再说"。
 *      动手的事（切磋/交手/下手/送礼/护送/断义）交回叙事，这一轮就出结果；
 *      本层只回答"这一步能不能做"，不回答"做完成没成"。
 *      真的隔着距离发生不了的事（信件在路上、帖子等回音），是**世界状态**，
 *      不是玩家的等待队列——玩家不被锁住，界面也不该出现"等待中"。
 *
 * 关系分三层（2026-11-28 用户：「仇敌是客观亲密度，不能解除；兄弟可以解除」）：
 *   affinity 客观亲密度：只能被事件推动，界面上没有"解除仇敌"这个按钮；
 *   bond     名分（结拜/师徒/婚约）：可立可废，但必须走语义程序（当面说，或发帖）；
 *   channel  通道（通/断/只能寄信）：递帖求通、断联、寄信重建。
 *
 * 本层零模型调用、零 IO、确定性（同输入同输出），因此可单测、可回放。
 */

import {
  linkKey, ticketFor, canChat, findLink, friendState, ensureBondLink, requestGuard, requestLink, severLink,
  type BondKind, type ContactLink, type FriendState,
} from "./world-contacts";
import { type PendingAction, type ActionKind } from "./world-actions";
import { canDissolve, dissolveEffect } from "./bond-law";
import { canMail, sendLetter, type Letter } from "./world-mail";
import { openThread, pushOutgoing, type RemoteThread, type ThreadIntent } from "./world-inbox";
import { appendEvents, type EventImportance, type EventScope, type WorldEvent } from "./world-events";
import { gateDualCultivation } from "./family-life";

// ── 一、关系性质（亲疏）：与「能不能传音」分开 ──────────────────────────────

/**
 * 主角的几种叫法。界面名录里不该出现「主角」这一条——
 * 玩家自己不需要给自己递帖（真机里实体名就叫这个）。
 */
export const PLAYER_ALIASES = new Set(["你", "我", "主角", "玩家", "主角你"]);

export function isPlayerAlias(name?: string | null): boolean {
  return PLAYER_ALIASES.has((name || "").trim());
}

export const BOND_LABEL: Record<BondKind, string> = {
  kin: "血亲",
  sworn: "结义",
  master: "师父",
  disciple: "徒弟",
  peer: "同门",
  comrade: "战友",
  lover: "道侣",
  ally: "盟友",
  rival: "对手",
  enemy: "仇敌",
  acquaintance: "相识",
};

/**
 * 从一句人话里读出「这是什么关系」。
 *
 * 数据来源是人物卡里玩家自己写的 `relations[].relation`（"师兄""杀父仇人"）、
 * `relationNote`（"这是我师妹"）、`saga.relations[name].reason`（"他救过我一命"）。
 * 这些都是**玩家写下的世界**，用它不算编造。
 *
 * 判定顺序有讲究：先「结义/师门」再「血亲」——
 * 「义兄」里有「兄」，「师弟」里有「弟」，按字面先撞血亲就会把师门认成骨肉。
 */
export function detectBond(text?: string | null): BondKind | null {
  const s = String(text || "");
  if (!s.trim()) return null;
  if (/结义|结拜|金兰|义兄|义弟|义姐|义妹|把兄弟|拜把/.test(s)) return "sworn";
  if (/仇|宿敌|死敌|不共戴天|冤家/.test(s)) return "enemy";
  if (/对手|竞争|旗鼓相当|宿怨/.test(s)) return "rival";
  if (/道侣|双修|情人|心上人|相好/.test(s)) return "lover";
  if (/徒弟|弟子|门生|徒儿|传人/.test(s)) return "disciple";
  if (/师父|师尊|师傅|恩师|教习/.test(s)) return "master";
  if (/师兄|师姐|师弟|师妹|同门|同窗|同修/.test(s)) return "peer";
  if (/战友|同袍|袍泽|同生共死|并肩/.test(s)) return "comrade";
  if (/盟友|同盟|同谋|一伙/.test(s)) return "ally";
  if (/父|母|爹|娘|兄|弟|姐|妹|儿|女|叔|伯|姑|舅|姨|婶|侄|甥|爷|奶|祖|孙|妻|夫|嫂|表亲|堂亲|血亲|亲生|养父|养母|嫡|庶/.test(s)) {
    return "kin";
  }
  return null;
}

/** 亲疏的人话（面板上一行字）。 */
export function describeBond(bond: BondKind, other: string): string {
  if (bond === "acquaintance") return `与${other}只是相识`;
  return `${other}是你的${BOND_LABEL[bond]}`;
}

/**
 * 从人物卡里把「谁跟谁是什么关系」抠出来。
 *
 * 数据来源只有玩家自己写下的东西，三条都不算编：
 *   ① `sheets[某人].relations[] = { name, relation }` —— "林舟：师兄"；
 *   ② `sheets[某人].relationNote` —— "这是我师妹"（指的是玩家）；
 *   ③ 缺省不猜：没写就是相识。
 *
 * 注意方向：`sheets[甲].relations` 里写「乙：仇人」，是**甲对乙**的关系，
 * 所以取 `detectBond` 之后按无向对存（本层的关系一律无向，亲疏不是单向的）。
 */
export function bondsFromSheets(input: {
  sheets: unknown;
  /** 主角名：`relationNote` 指的是"我和他"，需要它才知道另一端是谁 */
  playerName?: string;
}): Array<{ a: string; b: string; bond: BondKind }> {
  const sheets = (input.sheets && typeof input.sheets === "object" && !Array.isArray(input.sheets)
    ? (input.sheets as Record<string, unknown>)
    : {});
  const player = (input.playerName || "").trim();
  const out: Array<{ a: string; b: string; bond: BondKind }> = [];
  const seen = new Set<string>();

  const push = (a: string, b: string, bond: BondKind | null) => {
    if (!bond || !a || !b || a === b) return;
    const key = `${linkKey(a, b)}|${bond}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ a, b, bond });
  };

  for (const [name, raw] of Object.entries(sheets)) {
    if (!name || !raw || typeof raw !== "object") continue;
    const sheet = raw as { relations?: unknown; relationNote?: unknown };
    if (Array.isArray(sheet.relations)) {
      for (const r of sheet.relations as Array<Record<string, unknown>>) {
        const other = typeof r?.name === "string" ? r.name.trim() : "";
        push(name, other, detectBond(typeof r?.relation === "string" ? r.relation : ""));
      }
    }
    if (player && name !== player && typeof sheet.relationNote === "string") {
      push(player, name, detectBond(sheet.relationNote));
    }
  }
  return out;
}

/**
 * 把这些亲缘/师门的边落成「已通」的好友链（`ensureBondLink` 幂等）。
 * 返回新链账 + 这一趟新建了哪几条（界面/日志要说清"开局就有"）。
 */
export function seedBondLinks(input: {
  links: ContactLink[] | undefined;
  bonds: Array<{ a: string; b: string; bond: BondKind }>;
  round: number;
  genre?: string;
}): { links: ContactLink[]; created: Array<{ a: string; b: string; bond: BondKind }> } {
  let links = [...(input.links || [])];
  const created: Array<{ a: string; b: string; bond: BondKind }> = [];
  for (const e of input.bonds) {
    const r = ensureBondLink(links, { a: e.a, b: e.b, bond: e.bond, round: input.round, ticket: ticketFor(input.genre) });
    links = r.links;
    if (r.created) created.push(e);
  }
  return { links, created };
}

// ── 二、动词表：玩家与 NPC 共用 ────────────────────────────────────────────

export type SocialVerbId =
  /** 递传音符 / 加好友（关系确立的第一步，默认流程的起点） */
  | "befriend"
  /** 传音 / 私聊（远程；或当面说话） */
  | "talk"
  /** 开群聊阵盘（**玩家独有**） */
  | "group"
  /** 销毁传音符（断开通道；不是关系解除） */
  | "sever"
  /** 断义 / 绝交 / 休书：废掉名分。当面说，或走 post 发帖（2026-11-28） */
  | "dissolve"
  /** 发帖 / 告示：公开声明（断义、邀战、寻人、悬赏）。谁看得到按距离与人脉算（2026-11-28） */
  | "post"
  /** 寄信：断联时唯一的远程通道。单向、按脚程走，不阻塞玩家（2026-11-28） */
  | "mail"
  /** 切磋（当面，点到为止） */
  | "spar"
  /** 交手 / 战斗（当面，真打） */
  | "fight"
  /** 下杀手（当面；和玩家「一刀捅了他」是同一个动作） */
  | "kill"
  /** 送礼 / 交接（当面；要手上有东西） */
  | "gift"
  /** 交易（当面） */
  | "trade"
  /** 救治 / 疗伤（当面） */
  | "heal"
  /** 护送（当面，要时间） */
  | "escort"
  /** 结盟（远程可谈，当面更实） */
  | "ally"
  /** 示警（远程可递） */
  | "warn"
  /** 双修 / 道侣亲密（当面、成年、自愿；含蓄留白，结果交给正文与家庭账） */
  | "dual"
  /** 家庭：查看孕期、孩子与年龄（不发起社交行为） */
  | "family"
  /** 授业 / 请教（当面，师徒或高好感） */
  | "teach";

/** 动词分组：面板按这个排，玩家一眼知道「这一排是干什么的」 */
export type VerbGroup = "关系" | "往来" | "交手" | "事务";

export interface SocialVerb {
  id: SocialVerbId;
  /** 面板上的动词（两个字，竖排也放得下） */
  label: string;
  group: VerbGroup;
  /** here = 必须当面；remote = 只能远程；either = 都行 */
  where: "here" | "either" | "remote";
  /** 远程时必须已通传音（递帖/销毁/寄信不需要） */
  needsFriend?: boolean;
  /** 只有玩家能做 */
  playerOnly?: boolean;
  /** 手上要有东西 */
  needsItem?: boolean;
  /**
   * 寄信要地址（2026-11-28）：知道这人在哪、或知道他归哪一处才寄得出去。
   * 不知道地址时不是"不许寄"，而是"寄不到"——由 world-mail 判成退回。
   */
  needsAddress?: boolean;
  risk?: number;
  actionKind?: ActionKind;
  /** 好感变化区间（确定性掷出） */
  relation: [number, number];
  /** 会开一段往来（谈事情），不是一句话结束 */
  thread?: ThreadIntent;
  /** 一句话说明这条动词是干什么的（禁用时旁边也显示它，玩家知道少了什么） */
  hint: string;
}

/**
 * 动词表 —— 唯一的真相源。
 *
 * 「所有玩家可以做的交互，均可封装为函数供 NPC 自主调用」在这里落地：
 * 表外的动作 NPC 做不了，表内的动作玩家与 NPC 走同一条 `runSocialCall`。
 */
export const SOCIAL_VERBS: Record<SocialVerbId, SocialVerb> = {
  befriend: {
    id: "befriend", label: "递帖", group: "关系", where: "either", needsFriend: false,
    relation: [0, 3],
    hint: "递出传音符（联系方式）。通了才谈得上远程说话——这是默认流程的第一步",
  },
  talk: {
    id: "talk", label: "传音", group: "往来", where: "either", needsFriend: true,
    relation: [1, 4], thread: "chat",
    hint: "递一句话过去，当场就有回音——他可能接、可能沉默、可能回一句冷的。远程要先通了传音",
  },
  group: {
    id: "group", label: "开群", group: "往来", where: "remote", needsFriend: true, playerOnly: true,
    relation: [0, 0], thread: "chat",
    hint: "开一面群聊阵盘，把好友拉进来。这是你的权限，NPC 只能被拉",
  },
  sever: {
    id: "sever", label: "断联", group: "关系", where: "either", needsFriend: false,
    relation: [-2, 0],
    hint: "销毁传音符：这条通道断了。注意它只断联络，不废名分——要废名分用「断义」",
  },
  dissolve: {
    // 当面说，或者发帖——两条路都算断义，所以是 either（2026-11-28 用户原话）
    id: "dissolve", label: "断义", group: "关系", where: "either", needsFriend: false,
    relation: [-45, -25],
    hint: "把名分废掉。人跟前就当面说，不在跟前就发帖声明——他认不认由他",
  },
  post: {
    id: "post", label: "发帖", group: "往来", where: "either", needsFriend: false,
    relation: [-6, 2],
    hint: "贴告示或托驿站传话：断义、邀战、寻人、悬赏。看得到的人比你以为的多",
  },
  mail: {
    id: "mail", label: "寄信", group: "往来", where: "remote", needsFriend: false, needsAddress: true,
    relation: [0, 2],
    hint: "断联时唯一能到的方式。信按脚程走，你不用等——回信是他自己的事",
  },
  spar: {
    id: "spar", label: "切磋", group: "交手", where: "here",
    risk: 12, actionKind: "spar",
    relation: [1, 6],
    hint: "点到为止，试出深浅。当场就分出来——你或他，谁的手更快",
  },
  fight: {
    id: "fight", label: "交手", group: "交手", where: "here",
    risk: 45, actionKind: "fight",
    relation: [-20, -6],
    hint: "真打。当场见血，不看回合数——除非有人把你们拉开",
  },
  kill: {
    id: "kill", label: "下手", group: "交手", where: "here",
    risk: 60, actionKind: "kill",
    relation: [-60, -30],
    hint: "不是切磋。成了，人就没了——你也可以被别人这么对待",
  },
  gift: {
    id: "gift", label: "送礼", group: "事务", where: "here", needsItem: true,
    risk: 5, actionKind: "gift",
    relation: [3, 8],
    hint: "把东西交到对方手上。东西不在手上就送不了",
  },
  trade: {
    id: "trade", label: "交易", group: "事务", where: "here",
    relation: [0, 3],
    hint: "当面谈一桩买卖。换什么、给多少，谈成了才在正文里落",
  },
  heal: {
    id: "heal", label: "救治", group: "事务", where: "here",
    relation: [4, 9],
    hint: "替他处理伤处。人不在跟前就谈不上",
  },
  escort: {
    id: "escort", label: "护送", group: "事务", where: "here",
    risk: 30, actionKind: "escort",
    relation: [3, 7],
    hint: "护他一程。路上会出事——出事就在正文里发生，不是等两回合再告诉你",
  },
  ally: {
    id: "ally", label: "结盟", group: "往来", where: "either", needsFriend: true,
    relation: [2, 6], thread: "ally",
    hint: "把条件、代价、各自出什么摆清楚。谈得成要几轮话",
  },
  warn: {
    id: "warn", label: "示警", group: "往来", where: "either", needsFriend: true,
    relation: [2, 5], thread: "warn",
    hint: "把你知道的险事递过去。他信不信，是另一回事",
  },
  teach: {
    id: "teach", label: "授业", group: "事务", where: "here",
    relation: [4, 10],
    hint: "教他一手，或者向他请教。师徒与高好感才谈得上",
  },
  dual: {
    id: "dual", label: "双修", group: "关系", where: "here",
    relation: [3, 8],
    hint: "仅限成年、自愿的道侣；亲密场景含蓄留白，是否有孕由后续剧情与家庭账确认",
  },
  family: {
    id: "family", label: "家室", group: "关系", where: "either",
    relation: [0, 0],
    hint: "查看道侣、孕期、孩子年龄与成长阶段",
  },
};

export const SOCIAL_VERB_LIST: SocialVerb[] = Object.values(SOCIAL_VERBS);

export function verbById(id: string): SocialVerb | undefined {
  return (SOCIAL_VERBS as Record<string, SocialVerb>)[id];
}

// ── 三、一道门 ─────────────────────────────────────────────────────────────

export interface SocialContext {
  /** 谁在动（玩家名或 NPC 名） */
  me: string;
  /** 对谁动 */
  target: string;
  links?: ContactLink[];
  round: number;
  /** 此刻是否在同一处（由场景层给，别自己猜坐标） */
  coLocated?: boolean;
  /** 是否知道这个人存在（见过/听说过/在名录里） */
  known?: boolean;
  /** 好感 -100..100 */
  relation?: number;
  /** 手上有没有要说到的物件 */
  hasItem?: boolean;
  /** 调用者是玩家吗（群聊权限只给玩家） */
  byPlayer?: boolean;
  /** 已通传音的人（开群至少要两个：不然"群"只是自言自语） */
  friends?: string[];
  genre?: string;
  /** 此刻所在地（行动账要记「在哪儿动的手」） */
  place?: string;
  /** 双方人物卡摘要：双修必须核对成年与性别，不能只凭名字或外观猜测。 */
  sheets?: Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>;
  /**
   * NPC 自己的门路（2026-11-28）。
   *
   * 用户原话：「改成 npc 可以自由交往」。
   *
   * 以前 NPC 之间的远程来往也要过 `canChat`（传音符）：一个师的师徒隔着两座城，
   * 因为玩家没给他们发过符，一辈子递不上一句话——世界里就只剩玩家在社交。
   * 传音符是**玩家**需要的道具；NPC 有他自己二十年攒下的关系网。
   *
   * 所以这一位只由引擎在「两边都不是玩家」且「人物卡上确有名分」时置 true。
   * 界面上永远不传——玩家的门一件事都没松。
   */
  npcBond?: boolean;
}

export interface VerbAvailability {
  verb: SocialVerb;
  allowed: boolean;
  /** 不允许时**必须**给得出理由（灰按钮旁边要显示它） */
  reason: string;
}

/**
 * 能不能做这个动作。
 *
 * 铁律沿用角色卡：**好感只改难度，永远不删选项**——
 * 所以这里不返回「过滤后的列表」，而是返回每个动词 + 它此刻能不能点 + 为什么。
 * 界面上永远看得到全部动词，灰的也看得到。
 */
export function gateSocial(id: SocialVerbId, ctx: SocialContext): VerbAvailability {
  const verb = SOCIAL_VERBS[id];
  if (!verb) return { verb: SOCIAL_VERBS.talk, allowed: false, reason: "没有这个动作" };
  const me = (ctx.me || "").trim();
  const target = (ctx.target || "").trim();
  const fail = (reason: string): VerbAvailability => ({ verb, allowed: false, reason });

  if (!me || !target) return fail("没说清跟谁");
  if (me === target) return fail("不能对自己做这个");
  // 发帖与寄信不看"认不认识"：悬赏陌生人、给没见过的门派写信都是常事。
  // 其余动作仍要求你知道有这么个人，否则连想都想不起来。
  if (id !== "sever" && id !== "post" && id !== "mail" && ctx.known === false) {
    return fail(`你还不知道有${target}这么个人`);
  }
  if (verb.playerOnly && !ctx.byPlayer) return fail("这是玩家才有的权限——他只能被拉进已有的阵盘");

  const here = ctx.coLocated === true;
  if (verb.where === "here" && !here) return fail(`${target}不在这儿，这事得当面`);

  // 远程（含 either 里人不在跟前的情况）都要已通传音
  const remote = !here;
  if (remote && verb.needsFriend && !ctx.npcBond) {
    const gate = canChat(ctx.links, me, target);
    if (!gate.allowed) {
      // canChat 的理由已经够具体（等应/被拒/已销毁），直接用
      return fail(gate.reason);
    }
  }
  if (id === "befriend") {
    // 递帖有自己一套更严的门：已通、已递、刚被销毁都要挡。
    // 复用 requestGuard，避免"门"和"写入"两处各判一遍、迟早不一致。
    const g = requestGuard(ctx.links, { from: me, to: target, round: ctx.round || 0 });
    if (!g.allowed) return fail(g.reason);
  }
  if (verb.needsItem && ctx.hasItem === false) return fail("你手上没有可送的东西");
  if (id === "sever" && !findLink(ctx.links, me, target)) {
    return fail("本来就没通，谈不上销毁");
  }
  if (id === "dissolve") {
    /**
     * 名分才能废（2026-11-28 用户原话）。
     * 血亲是事实、仇敌是亲密度读数，这两样都不在可废之列——理由由 bond-law 给，
     * 这里只负责把它送到界面上（灰按钮旁边就看得到为什么不行）。
     */
    const bond = findLink(ctx.links, me, target)?.bond;
    const g = canDissolve(bond);
    if (!g.ok) return fail(g.reason);
  }
  if (id === "mail") {
    /**
     * 寄信**不查通道**——断联、翻脸、成了仇人都拦不住寄信，这正是它的用处。
     * 只查"知不知道往哪寄"：不知道就是寄不到，不是不许寄。
     */
    const g = canMail({ knownAddress: ctx.known !== false });
    if (!g.ok) return fail(g.reason);
  }
  // 只有"知道好友数"的调用方（界面）才用这条拦；不知道就别乱拦——
  // 拦早了会把"指定了成员但好友列表还没拉回来"的正常操作挡掉。
  if (id === "group" && Array.isArray(ctx.friends) && ctx.friends.length < 2) {
    return fail("开群至少要两个已通传音的人——不然只是自言自语");
  }
  if (id === "teach" && (ctx.relation ?? 0) < 20) {
    const bond = findLink(ctx.links, me, target)?.bond;
    const okBond = bond === "master" || bond === "disciple" || bond === "peer";
    if (!okBond) return fail("交情还不到能教/能请教的地步（好感 20 以上或师徒同门）");
  }
  if (id === "dual") {
    const bond = findLink(ctx.links, me, target)?.bond;
    if (bond !== "lover") return fail("只有已结为道侣的成年双方才能双修");
    const a = ctx.sheets?.[me];
    const b = ctx.sheets?.[target];
    const g = gateDualCultivation(
      { name: me, age: a?.age, gender: a?.gender || a?.sex },
      { name: target, age: b?.age, gender: b?.gender || b?.sex },
    );
    if (!g.ok) return fail(g.reason);
  }
  if (id === "family") return { verb, allowed: true, reason: "" };
  return { verb, allowed: true, reason: "" };
}

/** 一次给出全部动词的可用性（面板直接渲染，灰的也带上理由）。 */
export function listVerbs(ctx: SocialContext): VerbAvailability[] {
  return SOCIAL_VERB_LIST.map((v) => gateSocial(v.id, ctx));
}

// ── 四、一次交互调用 ───────────────────────────────────────────────────────

export interface SocialLogEntry {
  id: string;
  round: number;
  /** 谁动的 */
  actor: string;
  target: string;
  verb: SocialVerbId;
  /** 人话一句（面板/世界推演共用同一个说法） */
  text: string;
  outcome: "ok" | "blocked" | "waiting";
  /** 他为什么动（NPC 才有；玩家为空） */
  motive?: string;
  /** 谁知道这件事。空数组 = 没人看见（NPC 之间的私事） */
  knownBy: string[];
}

/** 调用现场：由调用方从场景层/存档取好传进来，本层不猜。 */
export interface SocialCallState {
  links?: ContactLink[];
  threads?: RemoteThread[];
  coLocated?: boolean;
  known?: boolean;
  relation?: number;
  hasItem?: boolean;
  byPlayer?: boolean;
  friends?: string[];
  genre?: string;
  place?: string;
  /** NPC 自有门路（见 `SocialContext.npcBond`）：只由引擎在两边都不是玩家时给 */
  npcBond?: boolean;
  /** 双方人物卡摘要：双修核对成年与性别。 */
  sheets?: Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>;
}

export interface SocialCallInput {
  verb: SocialVerbId;
  /** 谁发起：玩家名，或 NPC 名 */
  actor: string;
  target: string;
  round: number;
  seed: number;
  state?: SocialCallState;
  /** 说什么 / 送什么 / 群名叫什么 */
  subject?: string;
  /** 群聊成员（不含发起人） */
  members?: string[];
  /** 他自己为什么这么做（NPC 调用时带，写进日志） */
  reason?: string;
  /**
   * 这一步隔多远（几段路）。寄信按它算脚程；不传按 1 段（同城）算。
   * 距离的正本在地图（第 4 条的嵌套结构），这里只是接收方算好的数。
   */
  distance?: number;
}

export interface SocialCallResult {
  ok: boolean;
  verb: SocialVerbId;
  /** 不允许的原因（允许时是空串） */
  reason: string;
  /** 回执：说清发生了什么，不许含糊 */
  note: string;
  /** 新的好友链（变了才给） */
  link?: ContactLink;
  /** 整份链账（变了才给；调用方整份覆盖，避免半个状态） */
  links?: ContactLink[];
  /** 新开的会话（传音/结盟/示警/开群） */
  thread?: RemoteThread;
  /** 寄出去的那封信（在路上，不等；到期由 tick 扫） */
  mail?: Letter;
  /** 要花时间的行动（切磋/交手/送礼/护送）——**已废弃**（2026-11-28），保留字段只为旧调用方不炸 */
  action?: PendingAction;
  /**
   * 这一步要交给叙事（2026-11-28）。
   *
   * true 表示"能开始，但成没成不在这里判"——调用方应当把这一下写进正文，
   * 由正文与引擎的 RESULT|/CI| 结算。**不要**把它显示成"进行中/等待"。
   */
  needsScene?: boolean;
  /** 好感变化 */
  relationDelta?: number;
  /** 这算不算一件世界事实（只有够格的才给） */
  event?: WorldEvent;
  /** 他记住了什么 */
  memo?: { npc: string; fact: string; weight: "minor" | "notable" };
  log: SocialLogEntry;
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function pickIn([lo, hi]: [number, number], seed: number, salt: string): number {
  if (lo === hi) return lo;
  const span = Math.abs(hi - lo) + 1;
  const r = hashInt(`${seed}|${salt}`) % span;
  return lo + r;
}

function stamp(seed: number, ...parts: Array<string | number>): string {
  return `soc-${hashInt(`${seed}|${parts.join("|")}`).toString(36)}`;
}

/**
 * 执行一次交互。**玩家与 NPC 的唯一入口。**
 *
 * 不变式：
 *   - 被门挡下时返回 `ok:false` 且 `reason` 说得清（不返回一个模糊的失败）；
 *   - 需要时间的动词只返回 `action`（status 永远 waiting），绝不返回"成了"；
 *   - 远程动词返回 `thread`，由调用方决定把谁的话塞进第一句。
 */
export function runSocialCall(input: SocialCallInput): SocialCallResult {
  const verb = SOCIAL_VERBS[input.verb];
  const actor = (input.actor || "").trim();
  const target = (input.target || "").trim();
  const round = Math.max(0, Math.floor(input.round || 0));
  const seed = input.seed || 1;
  const st = input.state || {};
  const ticket = ticketFor(st.genre);

  const base = {
    verb: input.verb,
    reason: "",
    note: "",
    log: {
      id: stamp(seed, actor, target, input.verb, round),
      round,
      actor,
      target,
      verb: input.verb,
      text: "",
      outcome: "ok" as SocialLogEntry["outcome"],
      ...(input.reason ? { motive: input.reason.slice(0, 60) } : {}),
      knownBy: [] as string[],
    },
  };

  if (!verb) {
    return {
      ok: false,
      verb: input.verb,
      reason: "没有这个动作",
      note: "没有这个动作",
      log: { ...base.log, outcome: "blocked", text: "没有这个动作" },
    };
  }

  const gate = gateSocial(input.verb, {
    me: actor,
    target,
    round,
    links: st.links,
    coLocated: st.coLocated,
    known: st.known,
    relation: st.relation,
    hasItem: st.hasItem,
    byPlayer: st.byPlayer,
    friends: st.friends,
    genre: st.genre,
    ...(st.npcBond ? { npcBond: true } : {}),
    sheets: st.sheets,
  });
  if (!gate.allowed) {
    return {
      ok: false,
      ...base,
      reason: gate.reason,
      note: gate.reason,
      log: { ...base.log, outcome: "blocked", text: `${actor}想对${target}${verb.label}，没成：${gate.reason}` },
    };
  }

  const player = st.byPlayer === true;
  const salt = `${actor}->${target}:${input.verb}:${round}`;
  const delta = pickIn(verb.relation, seed, salt);

  switch (input.verb) {
    // ── 递帖：默认流程的第一步 ───────────────────────────────────────────
    case "befriend": {
      const r = requestLink(st.links, { from: actor, to: target, round, ticket, genre: st.genre });
      const wantsToBeFriend = r.link.status === "accepted";
      return {
        ok: true,
        ...base,
        note: wantsToBeFriend
          ? `你和${target}本来就通着。`
          : `${ticket}递出去了，等${target}应下——应了才能远程说话。`,
        link: r.link,
        links: r.links,
        relationDelta: delta || undefined,
        log: {
          ...base.log,
          text: `${actor}向${target}递了${ticket}${input.reason ? `（${input.reason}）` : ""}`,
          // 递帖是"给对方看"的事：两边都知道（收帖的人当然知道自己收到了）
          knownBy: [actor, target],
        },
      };
    }

    // ── 销毁传音符 ──────────────────────────────────────────────────────
    case "sever": {
      const r = severLink(st.links, { by: actor, other: target, round, reason: input.reason || input.subject });
      if (!r.ok) {
        return {
          ok: false, ...base, reason: r.error || "断不了", note: r.error || "断不了",
          log: { ...base.log, outcome: "blocked", text: r.error || "断不了" },
        };
      }
      return {
        ok: true,
        ...base,
        note: `你销毁了与${target}的${ticket}——这条路断了。冷期过后才谈得上重递。`,
        link: r.link,
        links: r.links,
        relationDelta: delta,
        log: {
          ...base.log,
          text: `${actor}销毁了与${target}的${ticket}${input.reason ? `：${input.reason}` : ""}`,
          // 谁断的谁自己知道；对面会知道"消息递不过去了"，但不一定知道缘由
          knownBy: [actor, target],
        },
      };
    }

    // ── 开群聊阵盘（玩家独有） ──────────────────────────────────────────
    case "group": {
      const others = Array.from(new Set((input.members || []).filter((m) => m && m !== actor)));
      if (others.length < 2) {
        return {
          ok: false, ...base, reason: "群里至少要有三个人", note: "群里至少要有三个人",
          log: { ...base.log, outcome: "blocked", text: "人不够，开不了群" },
        };
      }
      const notFriends = others.filter((m) => {
        const g = gateSocial("talk", { me: actor, target: m, round, links: st.links, coLocated: false, byPlayer: true });
        return !g.allowed;
      });
      if (notFriends.length) {
        return {
          ok: false, ...base,
          reason: `还没跟${notFriends.join("、")}通传音——群里拉不进没通的人`,
          note: `还没跟${notFriends.join("、")}通传音——先各自递帖`,
          log: { ...base.log, outcome: "blocked", text: `开群失败：${notFriends.join("、")}还没通` },
        };
      }
      const name = (input.subject || `${actor}的阵盘`).slice(0, 20);
      const th = openThread({
        kind: "group", with: name, members: [actor, ...others],
        from: actor, topic: name, intent: "chat", round, seed,
      });
      return {
        ok: true,
        ...base,
        note: `${name}开了，${others.join("、")}都在里面。`,
        thread: th,
        log: {
          ...base.log,
          text: `${actor}开了群聊阵盘「${name}」，拉进${others.join("、")}`,
          knownBy: [actor, ...others],
        },
      };
    }

    // ── 要花时间的：只返回 waiting，绝不宣布结果 ────────────────────────
    // ── 动手的事：本层只判"能不能开始"，结果交给这一轮正文（2026-11-28）──
    //
    // 用户原话：「宗旨是玩家不能等待，npc 也不需要等待，比如切磋如需要等待直接断」。
    // 所以这里不再 planAction、不再 outcome:"waiting"——
    // 那张"进行中的单子"本身就是病：它让玩家点一下之后只能看着界面等。
    // 现在返回 needsScene，调用方把这一下写进正文，成没成由正文与 RESULT| 结算。
    case "spar":
    case "fight":
    case "kill":
    case "gift":
    case "escort": {
      return {
        ok: true,
        ...base,
        note: `${verb.label}这一下就到这里——成没成，写在这一段正文里。`,
        needsScene: true,
        relationDelta: 0,
        log: {
          ...base.log,
          text: `${actor}对${target}${verb.label}（交由正文判定）`,
          knownBy: st.coLocated ? [actor, target] : [actor],
        },
      };
    }

    // ── 断义 / 绝交 / 休书：废名分，必须走语义（当面说，或发帖）（2026-11-28）──
    case "dissolve": {
      const bond = findLink(st.links, actor, target)?.bond;
      const via: "face" | "post" = st.coLocated ? "face" : "post";
      const eff = dissolveEffect({ bond: bond || "acquaintance", affinity: st.relation ?? 0, via });
      const links = (st.links || []).map((l) =>
        pairOf(l.a, l.b) === pairOf(actor, target) ? { ...l, bond: eff.bond } : l
      );
      return {
        ok: true,
        ...base,
        note: `${eff.note}。从此你们只是相识。`,
        links,
        relationDelta: eff.affinityDelta,
        log: {
          ...base.log,
          text: `${actor}把与${target}的名分废了（${via === "post" ? "发帖声明" : "当面说"}）`,
          knownBy: via === "post" ? [actor, target] : [actor],
        },
      };
    }

    // ── 发帖 / 告示：公开声明（断义、邀战、寻人、悬赏）（2026-11-28）──
    case "post": {
      const text = (input.subject || "").trim();
      if (!text) {
        return {
          ok: false, ...base, reason: "帖子上总得写点什么", note: "帖子上总得写点什么",
          log: { ...base.log, outcome: "blocked", text: "空帖子贴不出去" },
        };
      }
      return {
        ok: true,
        ...base,
        note: `帖子贴出去了：${text.slice(0, 24)}。谁看得到，看这地方的人来人往——帖子不会挑人。`,
        relationDelta: delta,
        log: {
          ...base.log,
          text: `${actor}贴了帖子：${text.slice(0, 28)}`,
          knownBy: [actor],
        },
      };
    }

    // ── 寄信：断联时唯一还能到的方式（2026-11-28）──
    case "mail": {
      const text = (input.subject || "").trim();
      if (!text) {
        return {
          ok: false, ...base, reason: "信上总得写一句", note: "信上总得写一句",
          log: { ...base.log, outcome: "blocked", text: "白纸寄不出去" },
        };
      }
      const { letter, note } = sendLetter({
        from: actor, to: target, text, round,
        toPlace: st.place || undefined,
        distance: typeof input.distance === "number" ? input.distance : 1,
      });
      return {
        ok: true,
        ...base,
        note,
        mail: letter,
        relationDelta: 0,
        log: {
          ...base.log,
          text: `${actor}给${target}寄了一封信（${letter.arriveRound} 轮到）`,
          knownBy: [actor],
        },
      };
    }

    // ── 会开一段往来的：传音 / 结盟 / 示警 ─────────────────────────────
    case "talk":
    case "ally":
    case "warn": {
      const text = (input.subject || "").trim();
      if (!text) {
        return {
          ok: false, ...base, reason: "说点什么再递", note: "说点什么再递",
          log: { ...base.log, outcome: "blocked", text: "空话递不出去" },
        };
      }
      const existing = findOpenThread(st.threads, target, "dm");
      const th = existing || openThread({
        kind: "dm", with: target, from: actor, members: [actor, target],
        topic: text.slice(0, 14),
        intent: verb.thread || "chat",
        round, seed,
      });
      const next = pushOutgoing(th, {
        text, round, from: actor, seed, intent: verb.thread || "chat",
        by: player ? "player" : "npc",
      });
      return {
        ok: true,
        ...base,
        note: st.coLocated
          ? `话当面说了。他接不接，就在这一段的正文里。`
          : `传音递过去了。回话不留到下一轮——这一轮就见分晓（也可能只是沉默）。`,
        thread: next,
        relationDelta: delta,
        log: {
          ...base.log,
          text: `${actor}${st.coLocated ? "当面跟" : "传音给"}${target}说了一句${text.slice(0, 16)}`,
          knownBy: [actor, target],
        },
      };
    }

    // ── 当面即成的事：交易 / 救治 / 授业 ──────────────────────────────
    case "trade":
    case "heal":
    case "teach": {
      const lines: Record<string, string> = {
        trade: `这桩买卖谈成了。换什么、给多少，落在正文里。`,
        heal: `你替${target}处理了伤处。这份情他记下了。`,
        teach: `你跟${target}过了一手真东西。这一手，他往后会记得。`,
      };
      return {
        ok: true,
        ...base,
        note: lines[input.verb] || "办成了",
        relationDelta: delta,
        memo: { npc: target, fact: `${actor}${verb.label}——${lines[input.verb] || ""}`.slice(0, 120), weight: "minor" },
        log: {
          ...base.log,
          text: `${actor}对${target}${verb.label}`,
          knownBy: [actor, target],
        },
      };
    }

    default:
      return {
        ok: false, ...base, reason: "这个动作还没接上", note: "这个动作还没接上",
        log: { ...base.log, outcome: "blocked", text: "这个动作还没接上" },
      };
  }
}

/** 找他最近那条还没谈完的会话（同一个人不新开一条，否则聊天记录会碎成一堆） */
function findOpenThread(
  threads: RemoteThread[] | undefined,
  withName: string,
  kind: "dm" | "group"
): RemoteThread | undefined {
  const list = (threads || []).filter((t) => t.kind === kind && t.status !== "closed");
  const direct = list.find((t) => t.with === withName);
  if (direct) return direct;
  // 私聊两个方向共用一条线（2026-11-23 真机抓到）：
  // 他先开口时 `with` 记的是你，你先开口时记的是他，id 又含轮次——
  // 只认 `with` 的话，同一对人每轮都会多开一条，聊天记录就此分裂。
  if (kind === "dm") return list.find((t) => (t.members || []).includes(withName));
  return undefined;
}

// ── 五、把结果落回去（与「算」分开：算的纯，落的集中在一处） ────────────────

export interface SocialStatePatch {
  links?: ContactLink[];
  threads?: RemoteThread[];
  actions?: PendingAction[];
  events?: WorldEvent[];
  log?: SocialLogEntry[];
  /** 好感对账：[a, b, level] */
  relations?: Array<{ a: string; b: string; level: number }>;
  memos?: Array<{ npc: string; fact: string; weight: "minor" | "notable"; round: number }>;
}

/**
 * 应用一次交互结果。
 *
 * 单独一层的理由：调用方有三处（社交接口、引擎每轮、世界推演的 NPC 自主），
 * 若各自写一遍"结果怎么塞回去"，迟早三处不一致——最典型的是会话只 push 不替换，
 * 于是同一个人的聊天记录会出现两条并行的线。
 */
export function applySocialCall(state: SocialStatePatch, result: SocialCallResult): SocialStatePatch {
  const next: SocialStatePatch = { ...state };
  if (result.links) next.links = result.links;
  if (result.thread) {
    const list = [...(state.threads || [])];
    const idx = list.findIndex((t) => t.id === result.thread!.id);
    if (idx >= 0) list[idx] = result.thread;
    else list.push(result.thread);
    next.threads = list.slice(-40);
  }
  if (result.action) next.actions = [...(state.actions || []), result.action].slice(-40);
  if (result.event) next.events = appendEvents(state.events || [], [result.event]);
  next.log = [...(state.log || []), result.log].slice(-80);
  if (result.relationDelta && result.relationDelta !== 0) {
    const pairs = [...(state.relations || [])];
    const i = pairs.findIndex(
      (r) => (r.a === result.log.actor && r.b === result.log.target) || (r.a === result.log.target && r.b === result.log.actor)
    );
    if (i >= 0) {
      pairs[i] = {
        ...pairs[i],
        level: Math.max(-100, Math.min(100, pairs[i].level + result.relationDelta)),
      };
    } else {
      pairs.push({
        a: result.log.actor,
        b: result.log.target,
        level: Math.max(-100, Math.min(100, result.relationDelta)),
      });
    }
    next.relations = pairs.slice(-40);
  }
  if (result.memo) {
    next.memos = [...(state.memos || []), { ...result.memo, round: result.log.round }].slice(-60);
  }
  return next;
}

/** 事件工厂：交互能升级成世界事实的，只有"关系被公开改变"的那几种。 */
export function socialEvent(input: {
  round: number;
  actor: string;
  target: string;
  text: string;
  importance: EventImportance;
  scope: EventScope;
  place?: string;
  knownBy?: string[];
}): WorldEvent {
  return {
    id: `soc-${hashInt(`${input.actor}|${input.target}|${input.round}|${input.text}`).toString(36)}`,
    tick: 0,
    round: input.round,
    scope: input.scope,
    place: input.place || "",
    text: input.text.slice(0, 200),
    importance: input.importance,
    knownBy: input.knownBy || [input.actor, input.target],
    source: `social:${input.actor}`,
  };
}

// ── 六、日志（世界交互流水：NPC 与 NPC 的动作也走这一栏） ────────────────────

export function describeSocialLog(e: SocialLogEntry): string {
  const verb = SOCIAL_VERBS[e.verb]?.label || e.verb;
  if (e.outcome === "blocked") return e.text || `${e.actor}想${verb}，没成`;
  if (e.outcome === "waiting") return e.text || `${e.actor}正在${verb}`;
  return e.text || `${e.actor}对${e.target}${verb}`;
}

/** 读档容错：一条坏日志不该让世界推演面板打不开。 */
export function normalizeSocialLog(raw: unknown): SocialLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const verbs = new Set(Object.keys(SOCIAL_VERBS));
  const out: SocialLogEntry[] = [];
  for (const x of raw.slice(-80)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.actor !== "string" || !o.actor.trim()) continue;
    if (typeof o.verb !== "string" || !verbs.has(o.verb)) continue;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id.slice(0, 60) : `soc-${out.length}`,
      round: Number.isFinite(Number(o.round)) ? Number(o.round) : 0,
      actor: o.actor.trim().slice(0, 40),
      target: typeof o.target === "string" ? o.target.slice(0, 40) : "",
      verb: o.verb as SocialVerbId,
      text: typeof o.text === "string" ? o.text.slice(0, 160) : "",
      outcome: o.outcome === "blocked" || o.outcome === "waiting" ? o.outcome : "ok",
      ...(typeof o.motive === "string" && o.motive ? { motive: o.motive.slice(0, 60) } : {}),
      knownBy: Array.isArray(o.knownBy) ? o.knownBy.filter((s: any) => typeof s === "string").slice(0, 8) : [],
    });
  }
  return out;
}

/** 面板：这个人跟我算什么关系 + 能不能说话（一句话说完，别让玩家自己拼） */
export function describeRelation(
  links: ContactLink[] | undefined,
  me: string,
  other: string
): { state: FriendState; label: string; bond: BondKind; bondLabel: string } {
  const st = friendState(links, me, other);
  return {
    state: st.state,
    label: st.label,
    bond: st.bond,
    bondLabel: BOND_LABEL[st.bond] || BOND_LABEL.acquaintance,
  };
}

/** 已通的人（面板左列） */
export function friendList(links: ContactLink[] | undefined, me: string): Array<{ name: string; bond: BondKind; since: number }> {
  const m = (me || "").trim();
  return (links || [])
    .filter((l) => l.status === "accepted" && (l.a === m || l.b === m))
    .map((l) => ({
      name: l.a === m ? l.b : l.a,
      bond: l.bond || ("acquaintance" as BondKind),
      since: l.round,
    }))
    .filter((x) => !!x.name && !isPlayerAlias(x.name));
}

/** 这条链是谁跟谁（面板/日志都要拼名字，别各写一遍） */
export function pairOf(a: string, b: string): string {
  return linkKey(a, b);
}

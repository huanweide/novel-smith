/**
 * 他的交往 · 一个人这一局里跟谁、做过什么（2026-11-28）
 *
 * 用户原话（真机看到第 16 轮之后）：
 *   「目前 npc 交流混在一起，改成 npc 可以自由交往……npc 面板可以打开其交往信息
 *     （可以不看，我们和他的聊天记录也在里头），查看工整的信息，
 *     例如他的头像和一个不认识的头像，混世魔王的聊天密谋，前往灭城，修炼功法，获得物品」
 *
 * 三条判据：
 *   ① **这是他的一页，不是玩家的日志。** 每一行回答「他 ↔ 谁」或「他一个人」，
 *      所以带 `self` / `other` 两个名字，界面才能摆两颗头。
 *   ② **零模型、不写库、不猜。** 数据已经在账本里躺着（`npcEvents` / `socialLog` /
 *      `chapters` / `deeds` / `items`），这一层只负责挑、合并、排、换称谓。
 *   ③ **不合并成一句总结。** 用户要的是"工整的一行一件"，不是又一段散文。
 *
 * 为什么单独一层：面板要按人筛、要双头像、要去重、要把「你」换成名字。
 * 这些判断写在组件里就必然和引擎各算一套——本项目已经因为两条链各算一套栽过。
 */

import type { GameItem } from "./types";
import type { NpcEvent } from "./world-memory";
import type { SocialLogEntry } from "./world-social";
import { hasOwnLife } from "./npc-line";

/**
 * 五类，就是用户举的那四样 + 一类"其他事"：
 *   plot 密谋/应下/结盟   talk 说过话（含没搭上）   move 前往   item 获得   deed 做的事
 * 不设"修炼"单独一类：修炼是 deed，靠正文那句说明白，多分一类界面就要多一种颜色。
 */
export type TraceKind = "plot" | "talk" | "move" | "item" | "deed";

export interface TraceEntry {
  id: string;
  round: number;
  kind: TraceKind;
  /** 这一页的主人 */
  self: string;
  /** 对方（空 = 他一个人做的事：赶路、修炼、查到东西） */
  other?: string;
  /** 一行，直接渲染 */
  line: string;
  /** 要紧的（界面加一个记号，不做第二套排序） */
  notable?: boolean;
  /** 章节标题与全文（只有"他的一章"有；不点开就不看） */
  title?: string;
  body?: string;
}

export interface TraceInput {
  name: string;
  playerName?: string;
  events?: NpcEvent[];
  socialLog?: SocialLogEntry[];
  /** 他应下的（还没发生，界面单独一栏，不混进时间线） */
  promises?: Array<{ id?: string; by: string; what: string; dueRound?: number; status?: string }>;
  deeds?: Array<{ round: number; text: string }>;
  chapters?: Array<{ title: string; round: number; text: string }>;
  items?: GameItem[];
  /**
   * 这一局认得的名字（角色卡名单）。
   *
   * 只用在一处：他这一章的正文里**提到了谁**，就把谁摆在"对方"那颗头上。
   * 这是"语义驱动的交往"最小的一步——不需要模型多输出一个字段，
   * 也不需要从动词表里挑：**他写了去见她，那就是一次交往**。
   * 从长到短匹配，「陆沉舟」不会先被「陆沉」截走。
   */
  knownNames?: string[];
}

/** 他还没办完的事 / 还没兑现的话（顶部一行，不进时间线） */
export interface TracePending {
  /** 「在临江渡，查清父亲失踪那一夜（4/5）」 */
  doing: string;
  /** 「他应下：临江渡十五那壶茶（第 18 轮到期）」 */
  promise: string;
}

const KIND_ORDER: Record<TraceKind, number> = { plot: 0, talk: 1, item: 2, move: 3, deed: 4 };
const MAX_ENTRIES = 40;

function clean(v: unknown, max = 140): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * 「你」→ 玩家名。
 *
 * 为什么必须换：`npcEvents` 的 line 是**玩家视角**写的（「你与沈观澜当面谈了几句」）。
 * 这句话长在沈观澜自己的页面上，读者是玩家，读起来是"你（玩家）与沈观澜谈了几句"，
 * 语义没错但主语错位——一页里两个人一个叫名字一个叫"你"。
 *
 * 只换接在动词前的「你」：`你们` / `你俩` 不动，换出来会变成「沈观澜们」这种没人说的话。
 */
export function depersonalize(line: string, playerName?: string, self?: string): string {
  const player = clean(playerName, 20);
  if (!player || player === clean(self, 20)) return line;
  return line.replace(/(^|[，。；、：\s"'「」（）])你(?=[与向对和给在被说帮替找])/g, (_m, lead: string) => `${lead}${player}`);
}

/** 社交动词归到五类。判据是"这件事改变了什么"，不是"用了哪个动词"。 */
function kindOfVerb(verb: string): TraceKind {
  switch (verb) {
    case "sever":
    case "dissolve":
    case "ally":
    case "befriend":
    case "warn":
    case "group":
      return "plot";
    case "gift":
    case "trade":
      return "item";
    case "fight":
    case "kill":
    case "spar":
      return "deed";
    case "post":
    case "mail":
    case "talk":
    default:
      return "talk";
  }
}

function kindOfEvent(kind: string): TraceKind {
  switch (kind) {
    case "promise":
    case "promise_kept":
    case "promise_broken":
    case "betray":
    case "meet":
      return "plot";
    case "move":
    case "explore":
      return "move";
    case "gift":
    case "trade":
      return "item";
    case "talk":
    case "rumor":
      return "talk";
    default:
      return "deed";
  }
}

/**
 * 两句话说的是不是同一件事（同轮同对手时用来合并）。
 *
 * 用二元组交集/并集，不用编辑距离：中文短句里"打听去向"和"询问去向"
 * 共享的二元组很多，编辑距离却会因为换一个词就判成两句。
 */
function similar(a: string, b: string): boolean {
  const grams = (s: string): Set<string> => {
    const set = new Set<string>();
    const t = s.replace(/[，。；、：""''「」（）\s]/g, "");
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return false;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / Math.min(A.size, B.size) >= 0.5;
}

/**
 * 他这一局跟谁、做过什么。
 *
 * 合并顺序 = 可信度顺序：**事件（人话、已按 knownBy 收过）→ 社交流水（补失败与动机）→
 * 章节/事迹（他自己的长篇）→ 物品（落到他手上的东西）**。
 * 去重看两条：同一轮里社交流水的两个人已经出现在某条事件里（那是同一件事的更好写法）；
 * 同轮同对手的两句话说的是同一件事（真机：模型写一条、引擎补一条，读起来像复读）。
 */
export function traceOf(input: TraceInput): TraceEntry[] {
  const self = clean(input.name, 20);
  if (!self) return [];
  const player = clean(input.playerName, 20);
  const out: TraceEntry[] = [];
  const seen = new Set<string>();

  const push = (e: TraceEntry) => {
    const key = `${e.round}|${e.kind}|${clean(e.line, 40)}`;
    if (seen.has(key)) return;
    // 同轮、同一对手、说的又是同一件事 → 留先到的那条（事件比流水更像人话）
    const same = out.find(
      (o) => o.round === e.round && o.kind === e.kind && (o.other || "") === (e.other || "") && similar(o.line, e.line)
    );
    if (same) return;
    /**
     * 「谈过话」一轮只留一条。
     *
     * 真机第 16 轮：模型写「陆沉舟在临江渡码头向人打听沈观澜的去向」，
     * 引擎又补「陆沉舟向沈观澜递话询问去向……再次扑空」。两句话的二元组不够像，
     * `similar` 抓不住，但玩家读到的是同一件事说两遍。
     * 判据只收窄在 talk 这一类——密谋/得物/做事一轮多件是正常的，不该合并。
     */
    if (e.kind === "talk") {
      const i = out.findIndex((o) => o.round === e.round && o.kind === "talk" && (o.other || "") === (e.other || ""));
      if (i >= 0) {
        if (e.line.length > out[i].line.length) out[i] = e; // 留信息多的那条
        return;
      }
    }
    seen.add(key);
    out.push(e);
  };

  /**
   * `who` 里的「你」＝主角。
   *
   * 真机两种写法混着出现：`["你", "沈观澜"]`（早期玩家视角）与 `["沈观澜", "陆沉舟"]`。
   * 不归一就会出现"点开沈观澜，自己那几条玩家视角的经历一条都看不到"——
   * 数据在，筛不到，比没有更糟。
   */
  const whoOf = (e: NpcEvent): string[] => {
    const raw = (Array.isArray(e.who) ? e.who : [])
      .map((n) => (clean(n, 20) === "你" && player ? player : clean(n, 20)))
      .filter(Boolean);
    return Array.from(new Set(raw));
  };

  // ── ① 他经历过的（客观第三人称） ─────────────────────────────────────
  const events: NpcEvent[] = [];
  for (const e of input.events || []) {
    if (!e || !clean(e.line)) continue;
    const who = whoOf(e);
    if (!who.includes(self)) continue;
    /**
     * **只有当事人算"他的事"，在场不算。**
     *
     * 真机病（2026-11-28）：`npcEvent` 的 `who` 把在场八个人全写进去了
     * （「陆沉舟在码头向人打听」→ who=[陆沉舟,沈观澜,鸨母,那小厮,老周,苏问渠,裴无咎,小的]）。
     * 于是老周的页面上出现陆沉舟的事、裴无咎的页面上又出现一遍——
     * 用户说的「npc 交流混在一起」正是这个：谁在场都被写成谁的事。
     *
     * 判据：他必须排在**前两位**（who[0] 是主语，who[1] 是对话的另一方）。
     */
    if (who.indexOf(self) > 1) continue;
    // 自己跟自己：早期主角唯一性 bug 留下的脏数据（「你与沈观澜谈了几句」，两个都是玩家）
    if (who.length === 1 && /[与和]/.test(e.line) && e.line.includes(self)) continue;
    events.push(e);

    // 对方：这一条里除了他之外的第一个真人（玩家也算——他不是"没有对方"）
    const other = who.find((n) => n && n !== self);
    const withPlayer = who.includes(player) && player !== self;
    push({
      id: e.id || `ev-${e.round}-${out.length}`,
      round: Math.max(0, Math.floor(Number(e.round) || 0)),
      kind: kindOfEvent(String(e.kind || "talk")),
      self,
      ...(other ? { other } : withPlayer ? { other: player } : {}),
      line: depersonalize(clean(e.line, 140), player, self),
      ...(e.weight === "notable" ? { notable: true } : {}),
    });
  }

  // ── ② 他和谁往来过（含"没搭上话"：想找谁也是活人的证据） ──────────────
  for (const s of input.socialLog || []) {
    if (!s) continue;
    const actor = clean(s.actor, 20);
    const target = clean(s.target, 20);
    if (actor !== self && target !== self) continue;

    const other = actor === self ? target : actor;
    // 同一轮、同一对人已经有一条事件 → 那是同一件事的更好写法
    const covered = events.some(
      (e) => Number(e.round) === Number(s.round) && whoOf(e).includes(actor) && whoOf(e).includes(target)
    );
    if (covered) continue;

    const blocked = s.outcome === "blocked";
    /**
     * 「没搭上话」且知情者为空 → 不进档案。
     *
     * 为什么这条要挡：那是**他心里动了一下**（想找某人、话递不出去），
     * 既没发生、也没人知道。写进档案等于把 NPC 的念头摊给玩家看——
     * 玩家要的是"他做过什么"，不是"他本来想做什么"。
     * 反过来，有知情者的失败（当众碰了一鼻子灰）就留着：那是发生过的场面。
     */
    if (blocked && (s.knownBy || []).length === 0) continue;
    push({
      id: s.id || `soc-${s.round}-${out.length}`,
      round: Math.max(0, Math.floor(Number(s.round) || 0)),
      kind: blocked ? "talk" : kindOfVerb(String(s.verb || "talk")),
      self,
      ...(other && other !== self ? { other } : {}),
      line: depersonalize(
        clean(s.text, 140) ||
          (blocked ? `他想同${other}说话，没搭上。` : `${actor}与${target}打了一次交道。`),
        player,
        self
      ),
    });
  }

  // ── ③ 他的一章（可展开读全文） ───────────────────────────────────────
  for (const c of input.chapters || []) {
    const text = clean(c?.text, 2000);
    if (!text) continue;
    /**
     * 这一章里他见了谁：正文里出现过的、这一局认得的名字。
     *
     * 判据只有"写到了"——不是"模型说他见了个叫 X 的人"，也不是动词表。
     * 他写"在码头碰见老周"，这一条就挂上老周的头像；写"独自蹲在河沿"，就不挂。
     * 比从社交接口反推可靠：接口只记得住"调过函数的那些"，写正文的那些它记不住。
     */
    const met = (input.knownNames || [])
      .map((n) => clean(n, 20))
      /**
       * `hasOwnLife` 挡泛称（「小的」「那名汉子」）。
       * 真机踩到：老周的两章里写着"叫小的去办"，角色卡名单里又躺着一张
       * 「小的」的误检卡，于是那一章的"对方"变成了一个不存在的「小」。
       */
      .filter((n) => n && n !== self && n.length >= 2 && hasOwnLife(n) && text.includes(n))
      .sort((a, b) => b.length - a.length);
    push({
      id: `ch-${c.round}-${clean(c.title, 12)}`,
      round: Math.max(0, Math.floor(Number(c.round) || 0)),
      kind: "deed",
      self,
      ...(met[0] ? { other: met[0] } : {}),
      line: clean(c.title, 20) || "（无题）",
      title: clean(c.title, 20) || undefined,
      body: text,
    });
  }

  // ── ④ 他做成的事 ─────────────────────────────────────────────────────
  for (const d of input.deeds || []) {
    const text = clean(d?.text, 140);
    if (!text) continue;
    push({
      id: `deed-${d.round}-${text.slice(0, 8)}`,
      round: Math.max(0, Math.floor(Number(d.round) || 0)),
      kind: "deed",
      self,
      line: text,
    });
  }

  // ── ⑤ 落到他手上的东西 ───────────────────────────────────────────────
  for (const it of input.items || []) {
    const owner = clean(it?.owner, 20);
    if (owner !== self) continue; // 别人的东西不在他这一页
    const name = clean(it?.name, 30);
    if (!name) continue;
    const raw = clean(it.source, 40);
    /** source 只有"第 N 轮获得"这种 = 没有信息量，别把它当出处念出来 */
    const from = /^第\s*\d+\s*轮/.test(raw) ? "" : raw.split("（第")[0];
    push({
      id: `it-${it.acquiredRound}-${name}`,
      round: Math.max(1, Math.floor(Number(it.acquiredRound) || 1)),
      kind: "item",
      self,
      ...(clean(it.from, 20) && clean(it.from, 20) !== self ? { other: clean(it.from, 20) } : {}),
      line: from ? `得了「${name}」——${from}` : `得了「${name}」`,
    });
  }

  return out
    .sort((a, b) => (b.round - a.round) || (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (a.line < b.line ? -1 : 1))
    .slice(0, MAX_ENTRIES);
}

/** 顶部那一行：他手上还压着什么、应下过什么。没有就空串，不硬凑。 */
export function pendingOf(input: {
  name: string;
  pursuit?: { what: string; step: number; of: number; place?: string } | null;
  promises?: Array<{ by: string; what: string; dueRound?: number; status?: string }>;
}): TracePending {
  const p = input.pursuit;
  const doing = p && clean(p.what)
    ? `${p.place ? `在${clean(p.place, 20)}，` : ""}${clean(p.what, 40)}（${Math.max(1, Number(p.step) || 1)}/${Math.max(2, Number(p.of) || 2)}）`
    : "";
  const mine = (input.promises || []).find((x) => clean(x?.by, 20) === clean(input.name, 20) && x.status !== "kept" && x.status !== "broken");
  const promise = mine
    ? `${clean(mine.what, 50)}${Number(mine.dueRound) > 0 ? `（第 ${Number(mine.dueRound)} 轮）` : ""}`
    : "";
  return { doing, promise };
}

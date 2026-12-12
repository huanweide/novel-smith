/**
 * 往来线程层 —— 私聊 / 群聊的「一次谈完」机制
 *
 * 用户定调（2026-11-17，两稿合并）：
 *   稿一：「每回合有限制，但是发了就会回复进行直到话题结束-等待推进状态」
 *   稿二：「本身要聊完话题……话题需要聊完，给你发信息，你可以不回复，
 *          比如有危险、有图谋，不回复，但要聊完事件才结束——
 *          比如把整体结盟计划掰扯清楚才结束，**不要聊好多个回合才能说完一件事情**」
 *
 * 由此定三条铁律（与上一稿不同，以此为准）：
 *   ① **一次谈完**：一回合的推进 = 把这件事说完（可以来回 2-5 句），
 *      不是"一回合挤一句、拖五回合"。谈完就 `resolved`，线程即结束。
 *   ② **可以不回**：玩家可以不理；NPC 也可以不回（有危险、有图谋、不想留把柄）。
 *      不回不是 bug，是行为——但必须给得出理由，不许静默吞掉。
 *   ③ **等待是真的**：发出去不会立刻蹦回复；要等他这一回合把话接上。
 *
 * 这一层不生成正文、不调模型。字形全来自世界观 skin。
 */

import type { AgendaKind, NpcAgenda } from "./world-agents";
import { AGENDA_LABEL } from "./world-agents";

export type ThreadKind = "dm" | "group";

/**
 * 线程状态：
 *  - `awaiting` 等你或等他：话递过去了，还没接上
 *  - `open`     通了：可以接着说
 *  - `closed`   **只用于世界侧收口**（这一段搁下了、或被销毁）。玩家发一句就重开。
 *
 * 2026-11-17 深夜改：原先"谈完 = closed = 不能再发"，被用户当场否掉——
 * 「本身就是一个聊天，微信的，发了就都要回复，你这里直接没了」。
 * 聊天不会因为"这件事说清了"就锁死：说清了可以再说下一件。
 * 所以 `resolved` 只表示**这一段有结论**，不再是"封窗"。
 */
export type ThreadStatus = "awaiting" | "open" | "closed";

/** 这段话要说成什么——决定"怎样算谈完"，而不是靠轮数凑。 */
export type ThreadIntent =
  /** 打听一件事 */
  | "ask"
  /** 谈结盟（要把条件、代价、各自出什么掰扯清楚） */
  | "ally"
  /** 警告/示警（说完对方知道就够） */
  | "warn"
  /** 约见（时间地点定下来才算谈完） */
  | "meet"
  /** 送礼/交接（对方收没收，要有明确回应） */
  | "gift"
  /** 图谋（对方接不接这个脏活） */
  | "scheme"
  /** 闲聊 */
  | "chat";

export const INTENT_LABEL: Record<ThreadIntent, string> = {
  ask: "打听",
  ally: "结盟",
  warn: "示警",
  meet: "约见",
  gift: "交接",
  scheme: "图谋",
  chat: "闲话",
};

/** 谈完的三种结局：说成了 / 没谈成 / 说清楚但没答应。都算「谈完」。 */
export type Resolution = "agreed" | "refused" | "clarified";

export interface ThreadMessage {
  id: string;
  from: string;
  round: number;
  text: string;
  by: "player" | "npc" | "world";
  /** 这一句是不是"把话说完了"的那一句 */
  closing?: boolean;
}

export interface RemoteThread {
  id: string;
  kind: ThreadKind;
  /** 私聊=对方名字；群聊=群名 */
  with: string;
  members: string[];
  /** 话题一句话（面板/角色卡上那句） */
  topic: string;
  intent: ThreadIntent;
  status: ThreadStatus;
  messages: ThreadMessage[];
  openedRound: number;
  lastRound: number;
  /** 等他回：到这一轮才可能接话 */
  replyDueRound?: number;
  /** 他回过几次（不是轮数，是句子数） */
  turns: number;
  /** 谈完了没有——`closed` 的唯一正当理由 */
  resolved: boolean;
  resolution?: Resolution;
  /** 他为什么不回（有危险/有图谋/不方便）。有空字符串就是没沉默过 */
  silenceReason?: string;
  /** 玩家挂着他没回（累计回合数）：超过上限算搁置，不是失败 */
  idleRounds?: number;
}

/** 一次往来的硬上限：这件事最多说几句就必须有结果（防止绕圈）。 */
export const MAX_EXCHANGES_PER_THREAD = 5;

function stamp(seed: number, ...parts: Array<string | number>): string {
  let h = 2166136261 ^ seed;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export interface OpenThreadInput {
  kind: ThreadKind;
  with: string;
  /** 参与者。**私聊也要存双方**——否则分不清「我的会话」和「别人之间的会话」，
   *  而用户明确要「到别人界面看到信息是他的聊天记录」。 */
  members?: string[];
  /** 发起方（私聊时并入 members） */
  from?: string;
  topic: string;
  intent?: ThreadIntent;
  round: number;
  seed: number;
}

export function openThread(input: OpenThreadInput): RemoteThread {
  const members = Array.from(new Set(
    [
      ...(input.kind === "group" ? (input.members || []) : [input.with, input.from]),
    ].filter(Boolean) as string[]
  ));
  return {
    id: `th-${stamp(input.seed, input.kind, input.with, input.round)}`,
    kind: input.kind,
    with: input.with,
    members,
    topic: String(input.topic || "").slice(0, 60),
    intent: input.intent || "chat",
    status: "open",
    messages: [],
    openedRound: input.round,
    lastRound: input.round,
    turns: 0,
    resolved: false,
  };
}

/**
 * 说了一句。
 *
 * **永远能发**（只有"没通传音"能拦，那是关系不是话题）。
 * 以前这里遇到 `closed` 直接 return，等于"这件事谈完了就再也说不了话"——
 * 用户当场否掉：「发了就都要回复，你这里直接没了」。
 * 现在：closed 的会话发一句就重开，历史全留着（微信就是这样）。
 */
export function pushOutgoing(
  thread: RemoteThread,
  input: {
    text: string;
    round: number;
    from: string;
    seed: number;
    intent?: ThreadIntent;
    /**
     * 这句话是谁说的。默认 `player`——但 NPC 与 NPC、NPC 找玩家也走这一条推送
     * （2026-11-17 夜：统一交互函数后，NPC 的自主往来必须能落进同一个会话账本，
     * 否则「NPC 也有玩家的面板」就又只是一句话）。
     */
    by?: "player" | "npc";
  }
): RemoteThread {
  const text = String(input.text || "").trim().slice(0, 240);
  if (!text) return thread;
  const msg: ThreadMessage = {
    id: `m-${stamp(input.seed, thread.id, input.round, thread.messages.length + 1)}`,
    from: input.from || "你",
    round: input.round,
    text,
    by: input.by || "player",
  };
  const speaker = (input.from || "").trim();
  return {
    ...thread,
    intent: input.intent || thread.intent,
    status: "awaiting",
    // 说话的人一定在 members 里：老线程没存双方时，这里补齐（否则会话列表认不出「跟我有关」）
    members: speaker && !(thread.members || []).includes(speaker)
      ? [...(thread.members || []), speaker]
      : thread.members,
    messages: [...thread.messages, msg],
    lastRound: input.round,
    replyDueRound: input.round + 1,
    // 说了新的一件，上一段结论就翻篇了（但历史不删）
    resolved: false,
    resolution: undefined,
    idleRounds: 0,
    silenceReason: "",
  };
}

/**
 * 玩家选择「不理他」。合法行为：挂着它，但不算谈完。
 * 累计 3 次就搁置（记一句"你一直没接"），**但不锁窗**——想再说得时候照样能说。
 */
export function skipReply(thread: RemoteThread, round: number): RemoteThread {
  const idle = (thread.idleRounds || 0) + 1;
  return {
    ...thread,
    status: "open",
    idleRounds: idle,
    lastRound: round,
    ...(idle >= 3 ? { silenceReason: "你没接，这事就搁下了（想再提随时可以）" } : {}),
  };
}

// ── 他的回话：由模型现写，这里只负责落账 ──────────────────────────────────

/**
 * 他回话了 —— 把**模型生成的那几句**落进会话。
 *
 * 为什么要单独一个函数：以前他回话是模板拼的（"你说的我记一半"），
 * 用户一眼看穿：「实时聊天生成」。所以内容改由 LLM 现写，
 * 这里只负责把写好的几句按行切开、按顺序落账。
 *
 * 判据：
 *   ① 一句一行（模型爱写整段，切不开就会变成一大坨气泡）；
 *   ② 说完不等于关闭——下次再发还能接着说；
 *   ③ 空回话不落账（不许出现空气泡）。
 */
export function appendNpcReply(
  thread: RemoteThread,
  input: { texts: string[]; round: number; seed: number; from?: string }
): RemoteThread {
  const lines = (input.texts || [])
    .map((t) => String(t || "")
      // 行首「某人：」一律剥掉：名字由气泡自己标，模型不该重复写一遍
      .replace(/^\s*[「『"'＇]*\s*[^\s：:，。！？]{1,10}\s*[：:]\s*/u, "")
      .replace(/^[「『"'\s]+|[」』"'\s]+$/g, "")
      .trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!lines.length) return thread;
  const speaker = input.from || thread.with;
  const base = thread.messages.length;
  const msgs: ThreadMessage[] = lines.map((text, i) => ({
    id: `m-${stamp(input.seed, thread.id, input.round, base + i + 1)}`,
    from: speaker,
    round: input.round,
    text: text.slice(0, 240),
    by: "npc",
  }));
  return {
    ...thread,
    status: "open",
    messages: [...thread.messages, ...msgs],
    turns: (thread.turns || 0) + 1,
    lastRound: input.round,
    replyDueRound: undefined,
    resolved: true,
    silenceReason: "",
  };
}

// ── 回复素材：模板只作兜底（无模型/超时），不是主路径 ──────────────────────

/** 开场接话：先回应，再把话题往前推一步。 */
const OPENING: Record<ThreadIntent, string[]> = {
  ask: [
    "你问{topic}。我知道一些，但不在电话里说。",
    "「{topic}」——你从哪儿听来的？",
    "先别急。{topic}这事，得从头讲。",
  ],
  ally: [
    "{topic}可以谈。但先说说，你能出什么。",
    "结盟？我一个人做不了主。你把条件摆出来。",
    "{topic}我感兴趣。丑话说前头：我不替人白干。",
  ],
  warn: [
    "你说的我记下了。还有别的吗？",
    "这事我早有数。你知道多少？",
    "别嚷嚷。{topic}这话，说给谁听过？",
  ],
  meet: [
    "见可以。什么时候、在哪儿？",
    "{topic}——当面说。你定个地方。",
    "今天不行。明日之后，你挑个时辰。",
  ],
  gift: [
    "给我的？先看看是什么。",
    "东西我收。但你想要什么？",
    "不必这样。说吧，什么事。",
  ],
  scheme: [
    "{topic}？这话我只当你没说过。",
    "你要我做这个，代价呢？",
    "可以。但我不会亲自去。",
  ],
  chat: [
    "嗯。{topic}啊……",
    "在的。你说。",
    "怎么想起问这个？",
  ],
};

/** 收尾：把这件事定下来（或明确拒绝）。这是「谈完」，不是「聊累」。 */
const CLOSING: Record<ThreadIntent, { agreed: string[]; refused: string[]; clarified: string[] }> = {
  ask: {
    agreed: ["行。我能告诉你的就这些：{topic}背后有人，名字我不能说。", "记住了：{topic}，别碰。"],
    refused: ["这个我不能说。你问别人去。", "到此为止。再问，就是你不懂规矩。"],
    clarified: ["我知道的也就这些，剩下的你自己看。", "话我说完了，信不信由你。"],
  },
  ally: {
    agreed: ["成。{topic}——我出人，你出路子。谁先退，谁就算背盟。", "就这么定：你我不写契，靠一句话。事成之后各取所需。"],
    refused: ["这盟我不结。你现在走，我当没见过你。", "不行。跟你绑一块，我死得更快。"],
    clarified: ["条件我摆这儿了。你回去想，想清楚再来。", "话说到这儿。答不答应，你自己掂量。"],
  },
  warn: {
    agreed: ["我知道了。这份情我记着。", "多谢。这事我会防着。"],
    refused: ["用不着你提醒。", "你这话，我当没听见。"],
    clarified: ["你说的我记下了。真假，我自己会查。"],
  },
  meet: {
    agreed: ["那就明日午时，{place}。不见不散。", "定下了：{place}，时辰你挑的那个。"],
    refused: ["不见。别再来问。", "我不会去。你也别等。"],
    clarified: ["地点我说了，来不来随你。"],
  },
  gift: {
    agreed: ["我收了。这份人情，记下。", "东西留下。你要办的事，说。"],
    refused: ["拿回去。我不欠人情。", "这东西我不要。你另找别人。"],
    clarified: ["东西我看看再说。你先回。"],
  },
  scheme: {
    agreed: ["可以。但出了事，你自己扛，别牵出我。", "我接。给我三日。事成之前，别再找我。"],
    refused: ["不做。你找错人了。", "这话再说一遍，我就得替自己打算了。"],
    clarified: ["我可以听。但我不点头之前，别动手。"],
  },
  chat: {
    agreed: ["行，就这么说。", "知道了。回见。"],
    refused: ["不聊了。", "到此吧。"],
    clarified: ["就这些。", "嗯。先这样。"],
  },
};

function pick<T>(list: T[], seed: number, salt: string): T {
  return list[hashInt(`${seed}|${salt}`) % list.length];
}

function fill(tpl: string, topic: string, place: string): string {
  return tpl
    .replace(/\{topic_place\}/g, place || "老地方")
    .replace(/\{place\}/g, place || "老地方")
    .replace(/\{topic\}/g, topic || "那件事")
    .replace(/「\s*」/g, "那件事");
}

/**
 * 一件事「谈到位」需要几句（不是几回合）。
 *
 * 用户原话：「不要聊好多个回合才能说完一件事情」「把整体结盟计划掰扯清楚才结束」。
 * 所以这里按**内容深度**定句数：结盟/约见/图谋要说清条件、时间、代价，至少三句；
 * 打听/示警/交接/闲话，一问一答就到头了。
 */
export const MIN_EXCHANGES: Record<ThreadIntent, number> = {
  ask: 2,
  warn: 2,
  gift: 2,
  chat: 2,
  ally: 3,
  meet: 3,
  scheme: 3,
};

/**
 * 这一件事谈成了没有——判据是**内容谈到位**，不是聊了多久。
 * 硬上限 MAX_EXCHANGES_PER_THREAD 兜底：不管有没有谈到位，超过就必须收，不许绕圈。
 */
export function isResolved(intent: ThreadIntent, exchanges: number): boolean {
  return exchanges >= Math.min(MAX_EXCHANGES_PER_THREAD, MIN_EXCHANGES[intent] ?? 2);
}

/**
 * 中段素材（按**结局**分）：把话题往前推一步的那一句。
 *
 * 为什么按结局分：真机实测抓到过「他先说『我出人你出路子』，最后又说『不行，跟你绑一块我死得更快』」——
 * 先给了条件再拒绝，读起来像两个人。所以先掷出结局，再决定他说话的语气。
 */
const MIDDLE_BY_RESOLUTION: Record<ThreadIntent, Record<Resolution, string[]>> = {
  ask: {
    agreed: ["我只知道一半：{topic}这事，前头还有人经手。", "你要真想查，去问{place}那边的老人。"],
    refused: ["我知道，但我不想说。", "这事你别问我。"],
    clarified: ["我知道的和你知道的差不多。", "有些话我不能讲透，你自己看。"],
  },
  ally: {
    agreed: [
      "我出人，你出路子。事成之后各取所需——你是现在应，还是回去想？",
      "条件摆明：你要的我给不了全部，但能给的那部分不打折。",
    ],
    refused: [
      "你先说说，你手上有什么。空口白话我不接。",
      "这事我得掂量。风险不小。",
    ],
    clarified: [
      "我可以听。但我不点头之前，别动手。",
      "条件你先摆出来，我再想。",
    ],
  },
  warn: {
    agreed: ["还有一句：{topic}这话，别再对第三个人讲。", "你要是碰上那个人，别多话。"],
    refused: ["用不着你操心。", "我自己的事，自己有数。"],
    clarified: ["你说的，我记一半。", "真假我自己会看。"],
  },
  meet: {
    agreed: ["时辰你定，地点我来。别带旁人。", "那就{place}。晚一刻我就走。"],
    refused: ["我最近不见人。", "别约了，我没空。"],
    clarified: ["地方我说一个，你爱来不来。", "时间我再看。"],
  },
  gift: {
    agreed: ["东西收了，人情也记了。你要办的事，说。", "先说清楚：这礼不是白收的。"],
    refused: ["先别急着给。你想换什么？", "这东西我不随便收。"],
    clarified: ["我先看看是什么。", "放着吧，我回头再说。"],
  },
  scheme: {
    agreed: ["先说清楚：出事我不认，你也别牵我。", "你要我做，得给够好处。光一句话不成。"],
    refused: ["这种事别找我。", "你这话，我当没听见。"],
    clarified: ["我可以听。但我不点头之前，别动手。", "你先说细节，我再定。"],
  },
  chat: {
    agreed: ["不过话说回来，{topic}跟你有什么关系？", "我听说的版本，跟你讲的差得远。"],
    refused: ["行了，不说了。", "这话题到此为止。"],
    clarified: ["嗯。", "你说的我听到了。"],
  },
};

export interface AdvanceInput {
  round: number;
  seed: number;
  agendaOf?: (npc: string) => NpcAgenda | undefined;
  playerName?: string;
  /** 一回合最多推进几个线程（不能全部一起动） */
  maxThreadsPerRound?: number;
  /** 他这一刻方不方便回（false = 危险/图谋在身，选择不回） */
  available?: (npc: string) => boolean;
}

export interface AdvanceResult {
  threads: RemoteThread[];
  /** 这一回合新产生的所有消息（一次往来可能 2-4 句） */
  fresh: Array<{ threadId: string; npc: string; text: string; kind: AgendaKind | "ambient" | "silent"; closing?: boolean }>;
  closed: string[];
  /** 他为什么不回（面板要能说给玩家听，不许静默吞掉） */
  silences: Array<{ threadId: string; npc: string; reason: string }>;
}

/**
 * 推进一回合的往来。
 *
 * **一次谈完**：这里不是"回一句就结束"，而是把这件事在这一回合里说到位——
 * 开场接话 → （必要时）追问/让价 → 收尾定论。中途产生 2-5 句，全部算这一回合。
 *
 * 判据：
 *   ① 只有 `awaiting` 且 `replyDueRound <= round` 的线程才动；
 *   ② 一回合最多推进 `maxThreadsPerRound`（默认 2）个，其余继续等；
 *   ③ 一句都不回是合法行为（`available() === false`）：给理由、把回复推到下一轮，不算谈完；
 *   ④ 谈完 = `resolved`，状态 `closed`，不再自动续。
 */
export function advanceThreads(threads: RemoteThread[], input: AdvanceInput): AdvanceResult {
  const maxThreads = input.maxThreadsPerRound ?? 2;
  const fresh: AdvanceResult["fresh"] = [];
  const closed: string[] = [];
  const silences: AdvanceResult["silences"] = [];
  let advanced = 0;

  const next = threads.map((t) => {
    if (advanced >= maxThreads) return t;
    if (t.status !== "awaiting") return t;
    if ((t.replyDueRound ?? Infinity) > input.round) return t;
    advanced += 1;

    const speaker = t.kind === "group"
      ? pick(t.members.filter(Boolean), input.seed, `${t.id}-${t.turns}`) || t.with
      : t.with;

    // ③ 不回：有图谋在身 / 觉得危险 / 不方便留话。给得出理由才允许沉默。
    if (input.available && !input.available(speaker)) {
      const reason = pick(
        ["他没回。这会儿不方便留话。", "消息递出去了，一直没有回音。", "他看见了，但没答。"],
        input.seed, `${t.id}-silent-${t.turns}`
      );
      silences.push({ threadId: t.id, npc: speaker, reason });
      fresh.push({ threadId: t.id, npc: speaker, text: reason, kind: "silent" });
      return {
        ...t,
        // 不是永不回：推到下一轮，世界还在走
        replyDueRound: input.round + 1,
        lastRound: input.round,
        silenceReason: reason,
      };
    }

    const agenda = input.agendaOf?.(speaker);
    const kind: AgendaKind | "ambient" = agenda?.kind ?? "chat";
    const place = agenda?.place || "";
    const seed = input.seed;

    // 一回合内的整段往来：开场 → （如需）追问 → 收尾
    const msgs: ThreadMessage[] = [];
    const push = (text: string, closing = false) => {
      msgs.push({
        id: `m-${stamp(seed, t.id, input.round, t.messages.length + msgs.length + 1)}`,
        from: speaker,
        round: input.round,
        text,
        by: "npc",
        ...(closing ? { closing: true } : {}),
      });
    };

    // 先掷结局，再决定他怎么说。顺序反了就会出现「先答应条件、最后又拒绝」的精神分裂。
    const roll = hashInt(`${seed}|${t.id}|res-${t.turns}`) % 100;
    const refuseLine = t.intent === "ally" || t.intent === "scheme" || t.intent === "gift" ? 42 : 22;
    const resolution: Resolution = roll < refuseLine ? "refused" : roll < refuseLine + 40 ? "clarified" : "agreed";

    push(fill(pick(OPENING[t.intent], seed, `${t.id}-open-${t.turns}`), t.topic, place));

    // 一次谈完：按「这件事要说到什么程度」补句数，而不是每回合挤一句。
    // 结盟/约见/图谋要说到条件落地（3 句），打听/示警/交接一到两轮就够。
    let exchanges = t.turns + 1;
    const need = Math.min(MAX_EXCHANGES_PER_THREAD, MIN_EXCHANGES[t.intent] ?? 2);
    let guard = 0;
    while (exchanges < need && guard < MAX_EXCHANGES_PER_THREAD) {
      const bank = MIDDLE_BY_RESOLUTION[t.intent]?.[resolution] || MIDDLE_BY_RESOLUTION.chat.clarified;
      push(fill(bank[guard % bank.length], t.topic, place));
      exchanges += 1;
      guard += 1;
    }

    const done = isResolved(t.intent, exchanges);
    if (done) {
      push(fill(pick(CLOSING[t.intent][resolution], seed, `${t.id}-close-${t.turns}`), t.topic, place), true);
    }

    // 群聊自生长：回完话，另一个人可能自己接一句（整段往来里最多一句）
    if (t.kind === "group" && (t.members || []).length > 1) {
      const others = t.members.filter((m) => m && m !== speaker);
      if (others.length) {
        const talker = pick(others, seed, `${t.id}-amb-${t.turns}`);
        const ambient = pick(
          ["我也听说了。", "这事先别声张。", "算我一个。", "你们说的，跟我听到的不一样。"],
          seed, `${t.id}-amb2-${t.turns}`
        );
        msgs.push({
          id: `m-${stamp(seed, t.id, input.round, t.messages.length + msgs.length + 1)}`,
          from: talker,
          round: input.round,
          text: ambient,
          by: "world",
        });
        fresh.push({ threadId: t.id, npc: talker, text: ambient, kind: "ambient" });
      }
    }

    for (const m of msgs) {
      fresh.push({ threadId: t.id, npc: m.from, text: m.text, kind, ...(m.closing ? { closing: true } : {}) });
    }
    if (done) closed.push(t.id);

    return {
      ...t,
      status: "open" as ThreadStatus,
      messages: [...t.messages, ...msgs],
      turns: exchanges,
      lastRound: input.round,
      replyDueRound: undefined,
      resolved: done,
      ...(done ? { resolution } : {}),
      silenceReason: "",
    };
  });

  return { threads: next, fresh, closed, silences };
}

/**
 * NPC 主动找上门：一条议程变成一条入站私聊。
 * 有图谋在身的 NPC 也可能先来试探——但那不是 chat，是 scheme。
 */
export function inboundThread(
  agenda: NpcAgenda,
  input: { round: number; seed: number; playerName: string }
): RemoteThread {
  const topic = agenda.reason.slice(0, 40) || AGENDA_LABEL[agenda.kind];
  const map: Record<string, ThreadIntent> = {
    meet: "meet", chat: "chat", admire: "chat", ally: "ally", gift: "gift", scheme: "scheme",
  };
  const intent: ThreadIntent = map[agenda.kind] || "chat";
  const th = openThread({
    kind: "dm",
    with: agenda.npc,
    from: agenda.npc,
    members: [agenda.npc, input.playerName].filter(Boolean),
    topic,
    intent,
    round: input.round,
    seed: input.seed,
  });
  const text = fill(pick(OPENING[intent], input.seed, `${th.id}-open`), topic, agenda.place || "");
  return {
    ...th,
    // 他自己先开的口：open（我可以回），不是 awaiting
    status: "open",
    messages: [{
      id: `m-${stamp(input.seed, th.id, input.round, 1)}`,
      from: agenda.npc,
      round: input.round,
      text,
      by: "npc",
    }],
    turns: 1,
  };
}

/** 面板/角色卡共用：一句话概括（等待、沉默、谈完，都要说人话）。 */
export function describeThread(t: RemoteThread, privateLabel = "私聊", groupLabel = "群聊"): string {
  const channel = t.kind === "group" ? `${groupLabel}·${t.with}` : `${privateLabel}·${t.with}`;
  if (t.resolved) {
    const r = t.resolution === "agreed" ? "谈成了" : t.resolution === "refused" ? "没谈成" : "说清了";
    return `${channel}：${r}`;
  }
  if (t.status === "awaiting") return `${channel}：话递过去了，等他接`;
  if (t.silenceReason) return `${channel}：${t.silenceReason}`;
  if (t.status === "closed") return `${channel}：搁下了`;
  return `${channel}：${t.topic || "在说话"}`;
}

export function recentMessages(t: RemoteThread, cap = 10): ThreadMessage[] {
  return t.messages.slice(-cap);
}

/** 他为什么不回——判据比"随机不回"更硬：身上有图谋的人不轻易留话。 */
export function speakingAvailability(input: {
  agendaOf?: (npc: string) => NpcAgenda | undefined;
  /** 他是否正处在危险里（被追杀、住处被围） */
  inDanger?: (npc: string) => boolean;
}): (npc: string) => boolean {
  return (npc: string) => {
    if (input.inDanger?.(npc)) return false;
    const a = input.agendaOf?.(npc);
    // 图谋在身：他不回话（怕留把柄），这是行为不是漏洞
    if (a && a.kind === "scheme" && a.status === "intent") return false;
    return true;
  };
}

/** 线程账本规范化（读档时用，脏数据不能把面板炸掉）。 */
export function normalizeThreads(raw: unknown): RemoteThread[] {
  if (!Array.isArray(raw)) return [];
  const intents: ThreadIntent[] = ["ask", "ally", "warn", "meet", "gift", "scheme", "chat"];
  const out: RemoteThread[] = [];
  for (const x of raw.slice(0, 40)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.id !== "string" || typeof o.with !== "string") continue;
    const status: ThreadStatus = o.status === "awaiting" || o.status === "closed" ? o.status : "open";
    const intent: ThreadIntent = intents.includes(o.intent) ? o.intent : "chat";
    const messages = Array.isArray(o.messages)
      ? o.messages
          .filter((m: any) => m && typeof m.text === "string" && !/^听说了「.+」，想弄明白$/.test(m.text.trim()))
          .slice(-40)
          .map((m: any, i: number) => ({
            id: typeof m.id === "string" ? m.id : `m-${i}`,
            from: typeof m.from === "string" ? m.from : "？",
            round: Number.isFinite(Number(m.round)) ? Number(m.round) : 0,
            text: String(m.text).slice(0, 240),
            by: m.by === "player" || m.by === "npc" ? m.by : "world",
            ...(m.closing ? { closing: true } : {}),
          }))
      : [];
    const resolution =
      o.resolution === "agreed" || o.resolution === "refused" || o.resolution === "clarified"
        ? o.resolution
        : undefined;
    out.push({
      id: o.id.slice(0, 60),
      kind: o.kind === "group" ? "group" : "dm",
      with: o.with.slice(0, 40),
      members: Array.isArray(o.members) ? o.members.filter((s: any) => typeof s === "string").slice(0, 12) : [],
      topic: typeof o.topic === "string" ? o.topic.slice(0, 60) : "",
      intent,
      status,
      messages,
      openedRound: Number.isFinite(Number(o.openedRound)) ? Number(o.openedRound) : 0,
      lastRound: Number.isFinite(Number(o.lastRound)) ? Number(o.lastRound) : 0,
      ...(Number.isFinite(Number(o.replyDueRound)) ? { replyDueRound: Number(o.replyDueRound) } : {}),
      turns: Number.isFinite(Number(o.turns)) ? Math.max(0, Number(o.turns)) : 0,
      resolved: !!o.resolved,
      ...(resolution ? { resolution } : {}),
      ...(typeof o.silenceReason === "string" && o.silenceReason ? { silenceReason: o.silenceReason.slice(0, 80) } : {}),
      ...(Number.isFinite(Number(o.idleRounds)) ? { idleRounds: Math.max(0, Number(o.idleRounds)) } : {}),
    });
  }
  // 同一个 id 只留一条（2026-11-23 真机抓到的脏数据）：
  // 两个人几乎同时给同一个人递话时，各自算出同一个线程 id（openThread 是确定性哈希），
  // 各自 append 时对方那条还没落库，于是同一 id 出现两条；再写回就变成一份记录复制 5 份。
  // 保留消息最多的一条（并列取更靠后的那份：它带着更完整的结尾）。
  const byId = new Map<string, RemoteThread>();
  for (const t of out) {
    const prev = byId.get(t.id);
    if (!prev) { byId.set(t.id, t); continue; }
    const keepNew = t.messages.length > prev.messages.length
      || (t.messages.length === prev.messages.length && t.lastRound >= prev.lastRound);
    if (keepNew) byId.set(t.id, t);
  }
  return Array.from(byId.values());
}

export interface PendingInboundMsg {
  id: string;
  from: string;
  reason: string;
  verb: string;
  round: number;
  delivered?: boolean;
}

export function normalizePendingInbound(raw: unknown): PendingInboundMsg[] {
  if (!Array.isArray(raw)) return [];
  const out: PendingInboundMsg[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-24)) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const o = x as Record<string, unknown>;
    const from = String(o.from ?? "").trim().slice(0, 30);
    const reason = String(o.reason ?? "").trim().slice(0, 120);
    if (!from || !reason) continue;
    const id = String(o.id ?? "").trim().slice(0, 60) || `inb-${from}-${Number(o.round) || 0}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      from,
      reason,
      verb: String(o.verb ?? "talk").trim().slice(0, 20) || "talk",
      round: Math.max(0, Math.trunc(Number(o.round) || 0)),
      ...(o.delivered ? { delivered: true } : {}),
    });
  }
  return out.slice(-12);
}

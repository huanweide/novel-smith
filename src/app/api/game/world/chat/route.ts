/**
 * /api/game/world/chat —— 实时聊天（一说话就回复，回复由模型现写）
 *
 * 用户定调（2026-11-17 深夜，原话）：
 *   「本身就是一个聊天，微信的，你搞那么多没必要，跟谁都是聊天，
 *     而且实时聊天生成，聊天不停止，除非有一方不想回复了。
 *     发了就都要回复，你这里直接没了」
 *
 * 上一版的三个错，逐条改掉：
 *   ① **「谈完就锁窗」**——错。聊天不会因为"这件事说清了"就关门。现在发一句就接着聊；
 *   ② **「发了要等下一轮，还可能不回」**——错。现在发出去当场生成回复（流式吐字）；
 *   ③ **回复是模板拼的**（"你说的我记一半"）——错。现在由模型按人设现写。
 *
 * 只保留一条"可以不回"：模型判定这个人此刻不该回（有危险/有图谋/不想留话柄），
 * 或者调用方带了 `silent: true`。不回也要给一句理由，不许静默吞掉。
 *
 * 这一层不写正文、不改世界状态：聊天就是聊天。
 *
 * P1（2026-11-23）加了「尾巴记录」：同一个调用在台词之后输出
 * `<<DELTA>>{"mood":…,"toward":…,"promise":…,"share":…,"mention":…}`。
 * 三件事必须同时成立，否则就是假分量：
 *   ① **玩家看不见**——流式阶段就切掉（`createDeltaStripper`）；
 *   ② **只改主观态**——心情/好感/约定/经历/听闻，身份修为生死物品一律不在通道里；
 *   ③ **落地即可观测**——应下的事进约定账（会到期核验），讲过的遭遇进经历流（下次能提起）。
 * 解析失败按"没有增量"处理：抽取不许影响聊天。
 */

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyError } from "@/lib/api-error";
import { parseExtensions, serializeExtensions, mergeExtensions, type GameExtensions } from "@/core/game/session-extensions";
import { normalizeThreads, openThread, pushOutgoing, appendNpcReply, advanceThreads, speakingAvailability, type RemoteThread } from "@/core/game/world-inbox";
import { pickGroupResponders, groupMemosByNpc, memoFromDelta, mergeMemos, type ChatMemo } from "@/core/game/world-chat";
import { appendEvent, buildMemoryBlock } from "@/core/game/world-memory";
import { applyNpcMessages } from "@/core/game/world-relay";
import { expireOffers, normalizeOffers, offersWith, type PendingOffer } from "@/core/game/world-offer";
import { normalizeRumors, type ItemRumor } from "@/core/game/world-rumor";
import type { GameItem } from "@/core/game/types";
import { buildChatVoiceBlock, deriveCoreFallback } from "@/core/game/role-voice";
import { canChat, type ContactLink } from "@/core/game/world-contacts";
import { BOND_LABEL, detectBond, friendList } from "@/core/game/world-social";
import { selectKnownEvents, normalizeWorldEvents } from "@/core/game/world-events";
import {
  activeHeat, activeMood, applyChatDelta, buildDeltaExtractPrompt, buildDeltaInstruction, createDeltaStripper,
  normalizeMoods, parseChatDelta, parseDeltaObject,
  type MoodState,
} from "@/core/game/chat-delta";
import {
  checkPromises, describePromise, normalizePromises, promisesWith, renderPromisesForPrompt,
  type ChatPromise,
} from "@/core/game/world-promise";
import {
  cardsFromHeard, normalizeHeard, renderHeardForPrompt,
  type HeardEntry,
} from "@/core/game/world-heard";
import { createLLMClient, getEffectiveConfig, completeText } from "@/core/llm/client";
import { loadScene } from "@/lib/game-scene";

function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

interface Body {
  sessionId?: string;
  /** 跟谁说话 */
  with?: string;
  text?: string;
  /** 群聊时给群名（默认沿用会话里的名字） */
  group?: string;
  /** 强制不回（玩家自己触发"他这会儿不方便"），仍会给理由 */
  silent?: boolean;
}

interface Sheet {
  role?: string;
  title?: string;
  age?: string;
  appearance?: string;
  personality?: string;
  speech?: string;
  /** 三行人格锚（2026-11-23）：决定"他是不是他本人" */
  core?: { want?: string; fear?: string; toward?: string };
  /** 长期记忆：他自己的第一人称自述 */
  memory?: string;
  background?: string;
  abilities?: string[];
  status?: { mood?: string; location?: string; relationNote?: string };
  relationNote?: string;
}

/** 人设 → 统一 VoicePersona（说话方式 speech 走统一提示词，不再各写一套） */
function asPersona(name: string, sheet: Sheet | undefined) {
  return sheet
    ? { name, role: sheet.role, title: sheet.title, age: sheet.age,
        personality: sheet.personality, speech: sheet.speech, background: sheet.background,
        abilities: sheet.abilities, mood: sheet.status?.mood,
        core: sheet.core }
    : undefined;
}

export async function POST(req: NextRequest) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "请求体不是 JSON" }), { status: 400 });
  }

  const sessionId = (body.sessionId || "").trim();
  const peer = (body.with || "").trim();
  const text = (body.text || "").trim();
  if (!sessionId) return json({ ok: false, error: "缺少 sessionId" }, 400);
  if (!peer) return json({ ok: false, error: "要指定跟谁说话" }, 400);
  if (!text) return json({ ok: false, error: "说点什么再发" }, 400);

  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, sagaId: true, projectId: true, currentRound: true, extensions: true,
      saga: { select: { playAsName: true, characterSheets: true, relations: true } },
    },
  });
  if (!session) return json({ ok: false, error: "找不到这个会话" }, 404);

  const ext = parseExtensions(session.extensions);
  const customVoice = ext.voicePrompt || "";
  const links = (ext.links || []) as ContactLink[];
  const threads = normalizeThreads(ext.threads);
  const me = session.saga?.playAsName?.trim() || "你";
  const round = session.currentRound || 0;
  const seed = stableSeed(session.id);
  const place = ext.places?.current || "";
  // P1 三层状态：心情（会过期）/ 约定（会到期）/ 听闻录（谁提过谁）
  const moodList = normalizeMoods(ext.moods as MoodState[] | undefined);
  const promiseList = normalizePromises(ext.promises as ChatPromise[] | undefined);
  const heardList = normalizeHeard(ext.heard as HeardEntry[] | undefined);

  // 通道 + 最近正文并行取（2026-11-26：聊天此前完全不读正文，NPC 记不住刚发生的事，
  // "跟正文不是一个人"的根因）。两件事互不依赖，一起发省一轮往返。
  const [sceneRes, recentRows] = await Promise.all([
    loadScene(sessionId).catch(() => ({ scene: { present: [] as string[] } } as any)),
    prisma.gameState.findMany({
      where: { sessionId },
      orderBy: { round: "desc" },
      take: 3,
      select: { round: true, narrative: true, items: true },
    }).catch(() => [] as Array<{ round: number; narrative: string }>),
  ]);
  let coLocated = false;
  try {
    coLocated = ((sceneRes as any)?.scene?.present || []).includes(peer);
  } catch {
    coLocated = false;
  }
  /**
   * 他"亲眼所见"的最近正文：玩家刚经历的事，他也在场就该记得。
   * 只取最近 3 轮、截到 1100 字——聊天是即时对话，不是把整章塞进去。
   */
  const recentNarrative = (recentRows || [])
    .slice()
    .reverse()
    .map((r: any) => String(r.narrative || ""))
    .filter(Boolean)
    .join("\n")
    .slice(-1100);
  // 先认出这是私聊还是群（群名 = 线程的 with，以 kind 判，不靠名字猜）
  const groupThread = threads.find((t) => t.kind === "group" && t.with === peer);
  const isGroup = !!groupThread;

  /**
   * 不在身边 → 寄信（2026-11-26 用户："不在身边就只能邮寄信件，需要判定是否收到，
   * 需要一定回合后才能回复，默认邮寄信件"）。
   * 此前是直接 409「递不出去」，等于把"人不在"变成"功能坏了"。
   * 现在：信照样收下、落进往来账（status=awaiting），回复要等后续回合由往来推进生成。
   * 群聊不适用——群是玩家亲手开的阵盘，成员开群时已逐个验过传音。
   */
  let needLetter = false;
  let letterReason = "";
  if (isGroup) {
    // 群的门：玩家必须在群里。群是玩家亲手开的阵盘，成员已于开群时逐个验过传音。
    if (!(groupThread!.members || []).includes(me)) {
      return json({ ok: false, error: `你不在「${peer}」这个群里` }, 403);
    }
  }
  // 非群聊的通道判定放在下面（要读上一封信的回合，判断"这封能不能收到回信"）。

  // 先落玩家这句（刷新也不丢），再流式生成回复
  const existing = isGroup
    ? groupThread
    : (threads.find((t) => t.kind === "dm" && t.with === peer && t.status !== "closed")
      || threads.find((t) => t.kind === "dm" && t.with === peer));
  const base = existing || openThread({
    kind: "dm", with: peer, from: me, members: [me, peer],
    topic: text.slice(0, 14), intent: "chat", round, seed,
  });
  /**
   * 不在身边时的往返节奏（2026-11-26）：
   *   · 距上一封信不足 2 回合 → 这封继续走驿站（不生成回复）
   *   · 已隔 2 回合以上 → 上一封已经送到，这一封可以"收到他的回信"（正常生成）
   * 否则远距离聊天会变成永远单向——玩家发十封，一封都不回。
   */
  let letterArrives = false;
  if (!isGroup) {
    const gate = canChat(links, me, peer);
    if (!gate.allowed && !coLocated) {
      return json(
        {
          ok: false,
          needAcquaint: true,
          error: `你们还未互通传音（与${peer}还不认识），请先设法结识。`,
        },
        403
      );
    }
  }

  const withMine = pushOutgoing(base, { text, round, from: me, seed, by: "player" });
  let nextThreads = existing
    ? threads.map((t) => (t.id === existing.id ? withMine : t))
    : [...threads, withMine].slice(-40);
  // 寄信：这封信先躺着（awaiting），等回合推进时他才会收到并回
  if (needLetter) {
    nextThreads = nextThreads.map((t) => (t.id === withMine.id ? { ...t, status: "awaiting" as const } : t));
  }

  /**
   * 落库（并发安全）。`mutate` 在**最新快照**上执行，用来追加经历/心情/约定/听闻。
   *
   * 写前重读的理由（2026-11-21 系统解剖的真 bug）：等模型的 5–30 秒里，
   * 正文推进可能已经写下 worldEvents / sim / attempts。用请求进来那份 ext 整份写回会静默吞掉。
   */
  const persist = async (
    list: typeof nextThreads,
    mutate?: (latest: {
      events: NonNullable<GameExtensions["npcEvents"]>;
      moods: MoodState[];
      promises: ChatPromise[];
      heard: HeardEntry[];
      chatMemos: ChatMemo[];
      offers: PendingOffer[];
      itemRumors: ItemRumor[];
      socialLog: NonNullable<GameExtensions["socialLog"]>;
    }) => Partial<GameExtensions>
  ) => {
    const fresh = await prisma.gameSession.findUnique({
      where: { id: sessionId }, select: { extensions: true },
    });
    const raw = fresh?.extensions ?? ext;
    const latest = parseExtensions(raw);
    const patch = mutate
      ? mutate({
          events: latest.npcEvents || [],
          moods: normalizeMoods(latest.moods as MoodState[] | undefined),
          promises: normalizePromises(latest.promises as ChatPromise[] | undefined),
          heard: normalizeHeard(latest.heard as HeardEntry[] | undefined),
          chatMemos: latest.chatMemos || [],
          offers: normalizeOffers(latest.offers),
          itemRumors: normalizeRumors(latest.itemRumors),
          socialLog: latest.socialLog || [],
        })
      : {};
    const next = mergeExtensions(raw, { threads: list, ...patch });
    await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });
  };
  await persist(nextThreads);

  /**
   * 寄信到此为止：不再往下走模型生成。
   * 用一个 SSE 事件告诉前端"信寄出去了、大约几回合到"，
   * 前端据此显示一条驿站提示，而不是干等一段永远不会来的流。
   */
  if (needLetter) {
    const arriveRound = round + 2;
    const payload = `data: ${JSON.stringify({
      type: "letter",
      arriveRound,
      reason: letterReason,
      notice: `信已寄出。约第 ${arriveRound} 回合送到他手上。`,
    })}\n\n`;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(payload));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" } }
    );
  }

  // ── 生成回复 ────────────────────────────────────────────────────────────
  const sheets = (session.saga?.characterSheets && typeof session.saga.characterSheets === "object")
    ? (session.saga.characterSheets as Record<string, Sheet>)
    : {};
  const relRaw = (session.saga?.relations && typeof session.saga.relations === "object")
    ? (session.saga.relations as Record<string, { level?: number; reason?: string }>)
    : {};
  // 群聊挑最多 2 人回（被@优先，否则确定性轮转）；私聊只有对方一个人
  const responders = isGroup
    ? pickGroupResponders({
        candidates: (base.members || []).filter((n) => (links || []).some(
          (l) => l.status === "accepted" && ((l.a === me && l.b === n) || (l.a === n && l.b === me))
        )),
        me, text, seed,
      })
    : [peer];

  // 对每个回话者的系统提示（信息差按人算——群里各知道各的）
  function systemFor(speaker: string): string {
    const level = Number(relRaw[speaker]?.level ?? 0);
    const bond = detectBond(sheets[speaker]?.relationNote || sheets[speaker]?.status?.relationNote || relRaw[speaker]?.reason);
    const link = links.find((l) => (l.a === me && l.b === speaker) || (l.a === speaker && l.b === me));
    let factsBlock = "";
    try {
      const events = normalizeWorldEvents(ext.worldEvents);
      const known = selectKnownEvents(
        events,
        { name: speaker, place: sheets[speaker]?.status?.location || "", acquaintances: [] },
        { atRound: round, maxItems: 6, budgetChars: 600 }
      );
      if (known.length) factsBlock = known.map((k) => `· ${k.event.text}`).join("\n");
    } catch {
      factsBlock = "";
    }
    const setting = isGroup
      ? `在群聊「${peer}」里`
      : coLocated
        ? "当面说话"
        : letterArrives
          // 远距离：他刚拆开两回合前寄到的信，这封是回信
          ? "他隔了两回合才收到你寄来的信，现在正在写回信（信件往来，不是即时传音）"
          : "即时消息（传音）";
    const others = isGroup ? `群里还有：${(base.members || []).filter((n) => n !== speaker && n !== me).join("、") || "没别人"}。` : "";
    // 三行人格锚：玩家写了就用玩家的；没写就用规则兜底（零成本，且 fear 一律留空不编）
    const rawPersona = asPersona(speaker, sheets[speaker]);
    const hasHandwrittenCore = !!(
      rawPersona?.core &&
      (rawPersona.core.want || rawPersona.core.fear || rawPersona.core.toward)
    );
    const withCore = rawPersona && !hasHandwrittenCore
      ? { ...rawPersona, core: deriveCoreFallback({ name: speaker, role: sheets[speaker]?.role, relation: level }) }
      : rawPersona;
    // 心情：引擎态优先于人物卡手写的那句（手写是设定，引擎态是"刚才聊出来的"）
    const moodNow = activeMood(moodList, speaker, round);
    const heatNow = activeHeat(moodList, speaker, round);
    const persona = withCore && moodNow ? { ...withCore, mood: moodNow } : withCore;
    const angerPrompt = heatNow > 0
      ? `你此刻气极了（怒气 ${heatNow}/10）${heatNow >= 8 ? "——回复惜字如金，不超过两句，或直接输出 <<DELTA>>{\"mood\":\"冷漠\",\"toward\":-3,\"silent\":true} 冷处理不回。" : "——语气带着火气，别轻易陪笑。"}`
      : "";
    // 三层记忆（2026-11-23）：长期记忆全带 + 经历流三档筛（≤400 字）。
    // 这是"是他本人"和"token 可控"的统一解——不是全塞，是按这段对话筛。
    const memBlock = buildMemoryBlock({
      events: ext.npcEvents,
      longTerm: sheets[speaker]?.memory,
      name: speaker,
      viewer: me,
      present: isGroup ? (base.members || []) : [me, peer],
      round,
    });
    // P1：还没了的事 + 他跟你提过的人。两块都短，但是"他记得"的证据。
    const rawPromiseBlock = renderPromisesForPrompt({
      promises: promiseList, speaker, viewer: me, round, limit: 3,
    });
    const promiseBlock = rawPromiseBlock
      ? `${rawPromiseBlock}\n（提示：以上只是你们之前聊过或应下的事，并非必须照办的死命令——请结合眼下局势与你的人设语感，自行决定还提不提、照不照办、改口还是干脆觉得早没必要提；若明确取消或改口，可用 resolve_promise 更新。）`
      : "";
    const heardBlock = renderHeardForPrompt({ heard: heardList, speaker, limit: 4 });
    /**
     * 「你和他谈过什么」（2026-11-26 修静默失效）：chatMemos 一直在写，
     * 但从未进过任何提示词——他上一次答应你的事、你们谈成/谈崩过什么，全忘了。
     * 只带这个人自己的、最近 4 条，短且准。
     */
    const memoBlock = (() => {
      const mine = groupMemosByNpc(ext.chatMemos || [])[speaker] || [];
      if (!mine.length) return "";
      return `你和他之前谈过这些（你自己记得，可以主动提起，但别背书）：\n${
        mine.slice(0, 4).map((m) => `· 第${m.round}轮：${m.fact}`).join("\n")
      }`;
    })();
    return [
      `你在扮演「${speaker}」，正在跟${me}用${setting}的方式聊天。${others}`,
      buildChatVoiceBlock({ persona, customVoicePrompt: customVoice }),
      `你们的关系：${bond ? BOND_LABEL[bond] : "相识"}${level ? `，好感 ${level}` : ""}${
        link?.status === "accepted" ? "，已经互通传音" : ""
      }`,
      // 长度口径（2026-11-27 真机）：玩家问"这块牌子你见过吗"，回话只有 30 字，像敷衍。
      // 不是要长篇，是要求"落地"：两句起，带一个具体的东西或动作。
      "回话口径：别只丢一句干巴巴的应声就完。一般两到四句、总共 40–120 字：先接住他问的这件事，再带一个具体的细节（你看到/摸到/想起的某个东西），有必要时反问一句。只有寒暄或语气词类（嗯、在么）才可以短，但也要给一点具体信息。",
      ...(memBlock ? [memBlock] : []),
      // 最近正文（2026-11-26）：他刚和你一起经历过的事。没有这块，他会问"什么账房"
      // 这种刚在正文里演过的东西——记忆断在聊天这一步，人就不是同一个人。
      ...(recentNarrative
        ? [`你们最近一起经历的事（正文，你是当事人之一；引用时按你自己的见闻说，不要复述全文）：\n${recentNarrative}`]
        : []),
      ...(factsBlock ? [`你知道这些事（可以引用，不必全说）：\n${factsBlock}`] : []),
      ...(promiseBlock ? [promiseBlock] : []),
      ...(heardBlock ? [heardBlock] : []),
      ...(memoBlock ? [memoBlock] : []),
      ...(angerPrompt ? [angerPrompt] : []),
      // 尾巴记录：位置放最后，权重最高，且它永远不进玩家视野（流式就被切掉）
      buildDeltaInstruction(),
    ].join("\n");
  }

  /**
   * 历史：玩家的话带自己的名字，别人的话带说话人名字——
   * 群里有多人，不带名字模型分不清谁是谁；私聊沿用旧口径（assistant 无前缀，防止模型学着加）。
   *
   * 最后一句玩家消息尾部挂一句"触发器"（2026-11-23 真机踩到）：
   * 只在 system 里写尾巴格式，模型有一半概率不照做（实测整段 DELTA 没吐）。
   * 位置决定服从率——把触发句贴在**最后一条 user 消息尾部**，命中率明显上来；
   * 它只进模型上下文，不进气泡、不落库（存档里玩家那句仍是原话）。
   */
  function historyFor(messages: typeof withMine.messages) {
    const list = messages.slice(-12);
    return list.map((m, i) => {
      const last = i === list.length - 1;
      if (m.by === "player") {
        const trigger = last && !isGroup
          ? "\n\n（台词说完另起一段，只写一行机器记录：<<DELTA>>{\"mood\":\"…\",\"toward\":1}；mood 与 toward 必写，其余三项没有就省）"
          : last
            ? "\n\n（说完另起一段，只写一行 <<DELTA>>{\"mood\":\"…\",\"toward\":1}；mood 与 toward 必写）"
            : "";
        return { role: "user" as const, content: `${m.from}：${m.text}${trigger}` };
      }
      if (isGroup) return { role: "assistant" as const, content: `${m.from}：${m.text}` };
      // 私聊：对方的话不带前缀（真机踩过：带了模型就在回复里也加「林舟：」）
      return { role: "assistant" as const, content: m.text };
    });
  }

  let clientClosed = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => {
        if (clientClosed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          clientClosed = true;
        }
      };
      const ac = new AbortController();

      let anyFallback = false;
      let repliedThread = withMine;
      /** 每个回话者抽出来的尾巴（等全部说完再统一落地：两个人同时改同一份账会互相覆盖） */
      const deltas: Array<{
        speaker: string;
        delta: Record<string, unknown> | null;
        via: "tail" | "fallback" | "none";
        error?: string;
      }> = [];
      /** 降级补抽取的调用次数上限（四道 token 闸门之一：一次往来最多 2 次） */
      let extraCalls = 0;
      const MAX_EXTRA_CALLS = 2;

      // 每个回话者各写一段（私聊 1 人、群聊最多 2 人），逐字流式吐给前端
      for (const speaker of responders) {
        if (ac.signal.aborted) break;
        let reply = "";
        let fallback = false;
        // 尾巴剥离器：`<<DELTA>>` 之后一个字符都不许进气泡（玩家不能看见 JSON）
        const stripper = createDeltaStripper();
        try {
          const llmConfig = await getEffectiveConfig();
          const client = createLLMClient(llmConfig);
          const speakerHeat = activeHeat(moodList, speaker, round);
          const it = client.chatStream({
            model: llmConfig.writerModel,
            messages: [{ role: "system", content: systemFor(speaker) }, ...historyFor(repliedThread.messages)],
            temperature: 0.9,
            // 尾巴记录要多花几十个 token（私聊 600→760）；高怒气 >=8 时收紧到 320
            maxTokens: isGroup || speakerHeat >= 8 ? 320 : 760,
            signal: ac.signal,
          });
          for await (const chunk of it) {
            if (ac.signal.aborted) break;
            if (chunk.content) {
              reply += chunk.content;
              const safe = stripper.push(chunk.content);
              if (safe) send({ type: "token", content: safe, from: speaker });
            }
          }
        } catch (err) {
          fallback = true;
          void err;
        }
        const tail = stripper.flush();
        if (tail) send({ type: "token", content: tail, from: speaker });

        // 拆分：台词给玩家，增量留给引擎（解析失败就当没有增量，台词照常落库）
        const parsed = parseChatDelta(reply);
        let deltaObj = parsed.delta;
        let via: "tail" | "fallback" | "none" = deltaObj ? "tail" : "none";
        let deltaErr = parsed.error;

        // 降级补齐（P1-1）：模型不吐尾巴时单独问一次判断。
        // 真机实测：写长人设的中小模型有一半概率把台词当全部任务，只在系统提示里要求不够。
        // 闸门：只在缺失时调、只问判断（160 token、温度 0.2）、一次往来最多 2 次。
        if (!deltaObj && !ac.signal.aborted && extraCalls < MAX_EXTRA_CALLS
          && parsed.text.replace(/\s/g, "").length >= 6) {
          extraCalls += 1;
          try {
            const core = sheets[speaker]?.core;
            const pr = buildDeltaExtractPrompt({
              speaker,
              viewer: me,
              round,
              place,
              playerLine: text,
              replyLine: parsed.text,
              core: core && (core.want || core.fear || core.toward) ? core : undefined,
            });
            const raw = await completeText(pr.system, pr.user, { temperature: 0.2, maxTokens: 160, json: true });
            const got = parseDeltaObject(raw);
            if (got.delta) {
              deltaObj = got.delta;
              via = "fallback";
              deltaErr = undefined;
            } else {
              deltaErr = got.error;
            }
          } catch (err) {
            deltaErr = deltaErr || "补抽取失败";
            void err;
          }
        }

        deltas.push({
          speaker,
          delta: deltaObj,
          via,
          ...(deltaErr ? { error: deltaErr } : {}),
        });

        const isSilent = !!(deltaObj && deltaObj.silent !== undefined && deltaObj.silent !== false && deltaObj.silent !== 0 && deltaObj.silent !== "");
        if (isSilent) {
          const silentReason = typeof deltaObj?.silent === "string" && deltaObj.silent.trim()
            ? deltaObj.silent.trim().slice(0, 60)
            : "他冷着脸，没有回复";
          send({ type: "silent", from: speaker, reason: silentReason });
          continue;
        }

        let texts = parsed.text
          .split(/\n+/)
          .map((l) => l
            // 剥行首「一个短名字 + 冒号」：气泡上已有名字，句子里不该再有。
            .replace(/^\s*[「『"'＇]*\s*[^\s：:，。！？]{1,10}\s*[：:]\s*/u, "")
            .replace(/^[「『"'＇\s]+|[」』"'＇\s]+$/g, "")
            .trim())
          .filter((l) => l && !/^[（(].*[）)]$/.test(l))
          .slice(0, isGroup ? 2 : 8);

        // 模型没写出东西：退回模板，但**必须有回复**
        if (!texts.length) {
          fallback = true;
          texts = isGroup ? ["……"] : ["……", "你等会儿再说。"];
        }
        anyFallback = anyFallback || fallback;

        // 在上一个回话者之后继续追加（群聊里第二个人能看见第一个人说了什么）
        repliedThread = appendNpcReply(repliedThread, { texts, round, seed: seed + speaker.length, from: speaker });
        nextThreads = nextThreads.map((t) => (t.id === repliedThread.id ? repliedThread : t));
      }

      let persisted = true;
      /** 给玩家看的一两句（"他应下：…"）：这是"聊完有东西不一样"的即时证据 */
      const notes: string[] = [];
      const rejected: Array<{ item: string; reason: string }> = [];
      const towardBy: Record<string, number> = {};
      let promisesAfter: ChatPromise[] = promiseList;
      let heardAfter: HeardEntry[] = heardList;
      let offersAfter: PendingOffer[] = normalizeOffers(ext.offers);
      let writtenMemo = "";
      const currentItems: GameItem[] = Array.isArray((recentRows?.[0] as any)?.items)
        ? ((recentRows[0] as any).items as GameItem[])
        : [];
      const newCards: string[] = [];
      try {
        // 经历流（2026-11-23）：他跟你谈过话，这件事要留在两个人的记忆里。
        // 群聊写一条（成员都算在场），私聊写一条（双方）。
        // "谈出了什么"由 P1 的尾巴抽取负责升级（约定 / 遭遇 / 提到的人），这里不猜。
        const talkedWith = isGroup ? [...(base.members || [])] : [me, peer];
        await persist(nextThreads, (latest) => {
          let events = latest.events;
          let moods = latest.moods;
          let promises = latest.promises;
          let heard = latest.heard;
          let chatMemos = latest.chatMemos;
          let offers = expireOffers(latest.offers, round);
          let itemRumors = latest.itemRumors;

          // ① 尾巴增量落地：白名单 + 假分量丢弃（身份/修为/生死/物品都不走这条路）
          for (const d of deltas) {
            const r = applyChatDelta({
              delta: d.delta,
              speaker: d.speaker,
              viewer: me,
              round,
              place,
              seed,
              promises,
              moods,
              heard,
              events,
              offers,
              items: currentItems,
              itemRumors,
            });
            events = r.events;
            moods = r.moods;
            promises = r.promises;
            heard = r.heard;
            offers = r.offers;
            itemRumors = r.itemRumors;
            const m = memoFromDelta({
              speaker: d.speaker,
              viewer: me,
              round,
              threadId: repliedThread.id,
              delta: d.delta,
              toward: r.toward,
            });
            if (m) {
              chatMemos = mergeMemos(chatMemos, [m]);
              writtenMemo = m.fact;
            }
            if (r.toward) towardBy[d.speaker] = (towardBy[d.speaker] || 0) + r.toward;
            if (r.confides?.length) {
              const relayed = applyNpcMessages({
                messages: r.confides.map((c) => ({
                  from: d.speaker,
                  to: c.to,
                  what: c.what,
                  round,
                  kind: "confide",
                })),
                heard,
                events,
                round,
                seed,
              });
              heard = relayed.heard;
              events = relayed.events;
              if (r.toward <= -4 || (r.anger ?? 0) >= 6) {
                for (const m of relayed.applied) {
                  towardBy[m.to] = (towardBy[m.to] || 0) - 2;
                }
              }
            }
            notes.push(...r.notes);
            rejected.push(...r.rejected);
          }

          // ② 约定核验：先看兑现证据（动词流水 / 地点），再看到期与失信。
          // 顺序反了会出现"他第 12 轮真在渡口等到了你，第 15 轮照样判他失信"。
          const checked = checkPromises({
            promises,
            round,
            place,
            player: me,
            socialLog: latest.socialLog || [],
            seed,
          });
          promises = checked.promises;
          for (const f of checked.fresh) {
            events = appendEvent(events, { ...f, seed });
            notes.push(f.line);
          }
          for (const t of checked.toward) {
            // 失信掉的是"应下那个人"的好感：他应下的记在他名下，你应下的记在他对你的看法上
            towardBy[t.name] = (towardBy[t.name] || 0) + t.delta;
          }

          // ③ 谈过话本体（minor：只是说了话，谈出什么由上面两项决定）
          events = appendEvent(events, {
            line: isGroup
              ? `${me}在传音群「${peer}」里跟${talkedWith.filter((n) => n !== me).join("、")}说了话`
              : `${me}与${peer}${coLocated ? "当面" : "以传音"}谈了几句`,
            kind: "talk",
            who: Array.from(new Set(talkedWith.filter(Boolean))),
            knownBy: Array.from(new Set(talkedWith.filter(Boolean))),
            round,
            weight: "minor",
            seed,
          });

          promisesAfter = promises;
          heardAfter = heard;
          offersAfter = offers;
          return { npcEvents: events, moods, promises, heard, chatMemos, offers, itemRumors };
        });

        // 听闻 → 人物卡（2026-11-23 用户改口径：没有英雄名册，都是角色卡）。
        // 到门槛（两个人提过 + 有人说过他是谁）就自动进名录；泛称永远不建卡。
        // 只是给人一张身份卡，性格与记忆仍等他本人出场时再补——"卡是活的"。
        if (session.sagaId) {
          const created = await ensureHeardCards(session.sagaId, heardAfter);
          for (const name of created) {
            newCards.push(name);
            notes.push(`名录里多了个人：${name}`);
          }
        }

        // 好感落到 saga.relations（NPC 决定"应不应你的帖"读的就是它）。
        // 失败不影响聊天：气泡已经到玩家眼前了，好感晚一轮补也行。
        if (session.sagaId) {
          await bumpSagaRelations(session.sagaId, towardBy).catch(() => null);
        }
      } catch {
        // 落库失败：前端已经看到回复，不能回滚；但必须告诉它「这句没存上」。
        persisted = false;
        send({ type: "warn", content: "回复已经显示，但没能存进存档——刷新前请留意" });
      }

      send({
        type: "done",
        fallback: anyFallback,
        persisted,
        // 即时可见的那几档：他说了什么、应下了什么、情绪变了（前端显示成一行小字）
        delta: {
          notes: notes.slice(0, 6),
          rejected: rejected.slice(0, 4),
          newCards: newCards.slice(0, 3),
          // 诊断：模型到底吐没吐尾巴（"没变化"和"模型不听话"必须能分清）
          got: deltas.map((d) => ({
            who: d.speaker,
            via: d.via,
            keys: d.delta ? Object.keys(d.delta) : [],
            ...(d.error ? { error: d.error } : {}),
          })),
          promises: promisesWith(promisesAfter, me, peer, 6).map((p) => ({
            id: p.id, by: p.by, what: p.what, dueRound: p.dueRound, status: p.status,
            line: describePromise(p),
          })),
          offers: offersWith(offersAfter, peer, 6).filter((o) => o.status === "pending"),
          ...(writtenMemo ? { memo: writtenMemo } : {}),
        },
        thread: {
          id: repliedThread.id,
          with: repliedThread.with,
          kind: repliedThread.kind,
          messages: repliedThread.messages.slice(-12),
          status: repliedThread.status,
          resolved: repliedThread.resolved,
        },
      });
      if (!clientClosed) {
        try {
          controller.close();
        } catch {
          clientClosed = true;
        }
      }
    },
    cancel() {
      /* 前端切人或关窗不打断后台 LLM 推演与落库 */
      clientClosed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

/**
 * 听闻录里够格的人 → 人物卡（唯一的人的表面就是人物卡，不另立名册）。
 *
 * 判据全在 `cardsFromHeard`（纯函数）：到门槛 + 有人说过他是谁 + 不是泛称 + 还没卡。
 * 这里只做读写；**只补空卡，不覆盖已有卡**——玩家手写过的人，不能被一句传闻改写。
 *
 * 卡上只写"别人说的身份 + 谁提过"，性格、三行锚、记忆一律留空——
 * 等他本人出场时再由玩家/引擎补。这是"角色卡相互补充"的落点。
 */
async function ensureHeardCards(sagaId: string, heard: HeardEntry[]): Promise<string[]> {
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId }, select: { characterSheets: true },
  });
  const sheets: Record<string, any> =
    saga?.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
      ? { ...(saga.characterSheets as Record<string, any>) }
      : {};
  const cards = cardsFromHeard(heard, Object.keys(sheets));
  if (!cards.length) return [];
  for (const c of cards) {
    sheets[c.name] = {
      name: c.name,
      ...(c.role ? { role: c.role } : {}),
      ...(c.background ? { background: c.background } : {}),
      updatedAt: new Date().toISOString(),
    };
  }
  await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: sheets as any } });
  return cards.map((c) => c.name);
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 聊出来的好感落到 `saga.relations`（玩家侧的账）。
 *
 * 为什么必须落这里：NPC 决定「应不应你的帖」「肯不肯告诉你」读的都是这一栏
 * （`decideLink` / `relationAdjustment`）。只在聊天里改个数字而不入账，
 * 就会出现"聊了半天他觉得你人不错，转头还是把你当陌生人"。
 *
 * 口径与 `relation-ledger` 一致：±100 夹住，写一句原因（面板要能说清为什么变）。
 * 单次上限由 `applyChatDelta` 卡在 ±10，这里只管累加。
 */
async function bumpSagaRelations(sagaId: string, deltas: Record<string, number>) {
  const entries = Object.entries(deltas).filter(([name, d]) => name && Number.isFinite(d) && d !== 0);
  if (!entries.length) return;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId }, select: { relations: true },
  });
  const map: Record<string, { level?: number; reason?: string }> =
    saga?.relations && typeof saga.relations === "object" && !Array.isArray(saga.relations)
      ? { ...(saga.relations as Record<string, { level?: number; reason?: string }>) }
      : {};
  let changed = false;
  for (const [name, delta] of entries) {
    const before = Number(map[name]?.level ?? 0);
    const after = Math.max(-100, Math.min(100, Math.trunc(before + delta)));
    if (after === before) continue;
    map[name] = { level: after, reason: delta > 0 ? "话说到了他心里" : "话说得不投机" };
    changed = true;
  }
  if (changed) {
    await prisma.gameSaga.update({ where: { id: sagaId }, data: { relations: map as any } });
  }
}

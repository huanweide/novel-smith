"use client";

/**
 * 游戏模式 · 世界设定（v3.1.172）
 *
 * 不是「写一句话就莫名其妙直接开始」，也不是把小说的 11 步探讨原样搬过来。
 * 这里借用探讨页那套「聊天 → 候选卡 → 采纳」的机器，但聊的是玩家真正要立的东西：
 * 世界规则、势力人群、力量与代价、你扮演谁、以及一段已经发生过的事（事例故事）。
 *
 * 视觉是纸本朱墨（和游戏本页/门厅同一套材质），步骤名与引导语全换游戏口径。
 * 后端零改动：仍走 /api/explore/chat 的聊天流，最后落到 /api/game/saga 的 explore 模式。
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { LoadingDots } from "@/components/ui/States";
import { confirmDialog, toastError, toastSuccess } from "@/components/ui/toast";
import { useHealth } from "@/hooks/use-health";
import { ChatPanel } from "@/components/explore/ChatPanel";
import { StepProgress } from "@/components/explore/StepProgress";
import {
  DEFAULT_BUILD_CONFIG,
  type AdoptCard,
  type AdoptedItem,
  type ExploreMessage,
  type ExploreStep,
} from "@/core/explore/types";
import { stripAdoptBlocks } from "@/core/explore/adopt";
import { adoptedFromCard, resolveAssetKind, ASSET_KIND_LABELS, findExistingAsset, mergeAssetRevision } from "@/core/explore/assets";
import { itemsFromAnyBundle } from "@/core/transfer/world-setup-transfer";
import {
  WORLD_SETUP_DIRECTION,
  WORLD_SETUP_LABELS,
  WORLD_SETUP_PROMPTS,
  WORLD_SETUP_PURPOSES,
  WORLD_SETUP_STEPS,
  buildSagaPayload,
  detectIntents,
  inferCardStep,
  normalizeAdoptedSteps,
  mapOutlineToAdopted,
  primaryIntent,
  setupReadiness,
} from "@/core/game/world-setup";

const STORE_KEY = "game_world_setup";
const GREETING =
  "先把世界立住，再进去扮演。\n\n这里聊出来的每一样东西都会变成游戏里的规则——所以别急，我们一步一步来。你脑子里最清楚的那个画面是什么？";

interface Stored {
  title?: string;
  geoChain?: string;
  playAsName?: string;
  playAsCardId?: string;
  messages?: ExploreMessage[];
  adopted?: AdoptedItem[];
  step?: ExploreStep;
  flow?: "step" | "free" | "outline";
}

const EXPORT_KIND = "game_world_setup";

function WorldSetupInner() {
  const router = useRouter();
  const health = useHealth();
  const aiConfigured = health?.llm.ok ?? null;

  const [title, setTitle] = useState("");
  /**
   * 前置地理骨架（2026-11-28）：一行一条链，最外面的写在最前。
   * 「东荒 › 天神州 › 天临城」——进游戏第一次打开地图就已经是这三层，
   * 而不是先看见一个孤零零的「天临城」，等正文提到才补上层。
   * 可以留空：留空就按"走到才长"的老办法。
   */
  const [geoChain, setGeoChain] = useState("");
  const [playAsName, setPlayAsName] = useState("");
  const [playAsCardId, setPlayAsCardId] = useState("");
  const [currentStep, setCurrentStep] = useState<ExploreStep>("opening");
  const [messages, setMessages] = useState<ExploreMessage[]>([{ role: "agent", content: GREETING }]);
  const [adopted, setAdopted] = useState<AdoptedItem[]>([]);
  const [adoptStatus, setAdoptStatus] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [creating, setCreating] = useState(false);
  // 收下不等于定死：每条设定都能改、能撤、能让 AI 拿着上下文再打磨一遍
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editKind, setEditKind] = useState<NonNullable<AdoptedItem["kind"]>>("world");
  // AI 打磨：侧重点是提示词，不是让模型自由发挥；模型自带上下文（已收设定+历史）不会忘事
  const [polishingId, setPolishingId] = useState<string | null>(null);
  const [polishHint, setPolishHint] = useState("");
  // 一次问多件事时，把没被结构化收下的意图摆出来，别让它悄悄丢掉
  const [multiIntents, setMultiIntents] = useState<ExploreStep[]>([]);
  const [flow, setFlow] = useState<"step" | "free" | "outline">("step");
  const [outlineOpen, setOutlineOpen] = useState(false);
  // 导入大纲弹窗：ESC 关闭（遮罩点击已支持）
  useEffect(() => {
    if (!outlineOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOutlineOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [outlineOpen]);
  const [outlineText, setOutlineText] = useState("");
  const [importingOutline, setImportingOutline] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  const messagesRef = useRef(messages);
  const adoptedRef = useRef(adopted);
  const adoptStatusRef = useRef(adoptStatus);
  const loadingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const restoredRef = useRef(false);
  messagesRef.current = messages;
  adoptedRef.current = adopted;
  adoptStatusRef.current = adoptStatus;

  // 刷新不丢设定：这是"认真做世界"和"随便玩一把"的分界线
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const s = JSON.parse(raw) as Stored;
      if (typeof s.title === "string") setTitle(s.title);
      if (typeof s.geoChain === "string") setGeoChain(s.geoChain);
      if (typeof s.playAsName === "string") setPlayAsName(s.playAsName);
      if (typeof s.playAsCardId === "string") setPlayAsCardId(s.playAsCardId);
      if (Array.isArray(s.messages) && s.messages.length) {
        // 旧版本可能把 ADOPT 原文和引用骨架存进本地历史；恢复时统一清洗，卡片数据原样保留。
        setMessages(s.messages.map((m) => {
          if (m.role !== "agent" || m.stepIntro) return m;
          const content = stripAdoptBlocks(m.content);
          // 直接关闭页面不会走 abort/finally，旧消息会永久停在 streaming:true、content:""。
          if (m.streaming && !content.trim() && !(m.cards || []).length) {
            return { ...m, streaming: false, content: "上次生成中断了。可以重新发送，或点「换一批」再试。" };
          }
          return { ...m, content, streaming: false };
        }));
      }
      if (Array.isArray(s.adopted)) setAdopted(normalizeAdoptedSteps(s.adopted));
      if (s.step && WORLD_SETUP_STEPS.includes(s.step)) setCurrentStep(s.step);
      if (s.flow === "free" || s.flow === "outline") setFlow(s.flow);
    } catch { /* 坏数据不挡路 */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({ title, geoChain, playAsName, playAsCardId, messages: messages.slice(-60), adopted, step: currentStep, flow }));
      } catch { /* quota */ }
    }, 600);
    return () => clearTimeout(t);
  }, [title, geoChain, playAsName, playAsCardId, messages, adopted, currentStep, flow]);

  const config = useMemo(() => ({
    ...DEFAULT_BUILD_CONFIG,
    novelName: title.trim(),
    direction: WORLD_SETUP_DIRECTION,
  }), [title]);

  const readiness = setupReadiness(adopted);
  const characterCards = adopted.filter((a) => a.kind === "character" || inferCardStep(a) === "protagonist");
  const selectedPlayerCard = adopted.find((a) => a.id === playAsCardId);
  const playerName = playAsName.trim() || selectedPlayerCard?.name || selectedPlayerCard?.title || "";

  const stepIntro = useCallback((step: ExploreStep) => {
    setMessages((prev) => [
      ...prev,
      {
        role: "agent" as const,
        content: `${WORLD_SETUP_PURPOSES[step].why}\n${WORLD_SETUP_PURPOSES[step].helps}`,
        stepIntro: step,
      },
    ]);
  }, []);

  const handleStepChange = useCallback((step: ExploreStep) => {
    setCurrentStep(step);
    stepIntro(step);
  }, [stepIntro]);

  // 与探讨页同构的流式聊天：字到了就上屏，可以中途停。
  const runChat = useCallback(async (
    apiText: string,
    displayText: string,
    opts?: { step?: ExploreStep; polishOf?: string },
  ) => {
    if (!apiText.trim() || loadingRef.current) return;
    // 意图路由只决定「卡贴哪个标签」，不再强行跳步骤条：
    // 用户非要在这里聊势力，就让他聊（拐一拐），卡照内容贴势力标签即可。
    // 只有用户主动点了步骤条/chip（opts.step）才真正换步。
    const step = opts?.step ?? primaryIntent(apiText, currentStep);
    if (opts?.step && opts.step !== currentStep) setCurrentStep(opts.step);
    const purpose = WORLD_SETUP_PURPOSES[step];
    // 用户看到的是自己的话，模型收到的是带目的的话——不然它只会照步骤名吐孤立设定
    const breadth = flow === "free"
      ? "\n【广域自由】别只答这一件事：顺着用户的画面往外扩一层，给一条跨步骤的钩子（新地方／新势力／隐藏高手），再抛一个更开阔的问题。设具体，别写空话。"
      : "";
    // 上一批卡回传：模型看不到「自己刚给了什么」（history 里卡被剥离了），
    // 于是用户说「这几张不满意」时它要么重复给、要么以为没得给就不给卡。
    // 这里把上一批连标题带内容塞进上下文，并明确标出收没收——没收＝不采用，
    // 用户没让改就不再推同类卡（2026-12-05 用户令「驴头不对马嘴、别硬推」）。
    const lastCardMsg = [...messagesRef.current].reverse().find((m) => m.role === "agent" && m.cards?.length);
    const prevCards = lastCardMsg?.cards || [];
    const wasAdopted = (c: AdoptCard) =>
      !!c.adopted
      || adoptStatusRef.current[c.id] === "adopted"
      || adoptedRef.current.some((a) => a.title === c.title && a.content === c.content);
    const cardsContext = prevCards.length
      ? `\n\n【你上一轮给的卡——按「收下/没接」分开看】\n${prevCards.map((c) => `- ${wasAdopted(c) ? "已收下" : "没接"} · ${c.title}：${c.content.slice(0, 80)}`).join("\n")}\n规则：标「已收下」的当事实记住，没让改就别重写。标「没接」的视为不采用——不要重复标题、思路或换皮再推；用户没明确说「改/换/再来几张」，就顺着他现在这句话聊，不要硬塞卡。只有他明确要求时，才基于这些卡改或换方向。`
      : "";
    // 已选资产由共享提示词按“角色/物品/世界规则 + 来源”统一注入，
    // 这里不再按步骤重复拼一份，避免同一批卡在上下文里出现两次、类型口径打架。
    const adoptedContext = "";
    const enriched = `[当前话题参考：${WORLD_SETUP_LABELS[step]}；用户这句话优先，不要强行按步骤推进]\n可讨论方向：${purpose.why}；${purpose.helps}${breadth}${adoptedContext}${cardsContext}\n\n${apiText}`;
    const mid = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const history = messagesRef.current
      .filter((m) => m.content && m.content.trim() && !m.streaming)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [
      ...prev,
      { role: "user", content: displayText },
      { id: mid, role: "agent", content: "", streaming: true },
    ]);
    loadingRef.current = true;
    setLoading(true);
    setStreaming(true);

    const ac = new AbortController();
    abortRef.current = ac;
    const startedAt = Date.now();
    let pending = "";
    let fullReply = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (!pending) return;
      const add = pending;
      pending = "";
      setMessages((prev) => prev.map((m) => (m.id === mid ? { ...m, content: m.content + add } : m)));
    };
    const push = (t: string) => {
      if (!t) return;
      pending += t;
      fullReply += t;
      if (!timer) timer = setTimeout(flush, 40);
    };

    let cards: AdoptCard[] | undefined;
    /** 边流边到手的卡（服务端每张卡闭合就单独推一条 card 事件） */
    const liveCards: AdoptCard[] = [];
    let note: string | undefined;
    let errorText: string | null = null;

    try {
      const res = await fetch("/api/explore/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ac.signal,
        body: JSON.stringify({
          message: enriched,
          history,
          config,
          adopted: adoptedRef.current,
          currentStep: step,
          mode: "chat",
          stream: true,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `响应失败 (${res.status})`);
      }
      const ct = res.headers.get("content-type") || "";
      if (!ct.includes("text/event-stream") || !res.body) {
        const d = await res.json();
        if (d.reply) push(String(d.reply));
        if (Array.isArray(d.cards)) cards = d.cards;
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let event = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (line.startsWith("event: ")) { event = line.slice(7).trim(); continue; }
            if (!line.startsWith("data: ")) continue;
            let payload: any;
            try { payload = JSON.parse(line.slice(6)); } catch { continue; }
            if (event === "token") push(String(payload.text || ""));
            else if (event === "card") {
              // 单张卡一到就上屏（不等整批、不等正文写完）——这是「卡出现太慢」的解法
              const one = payload.card as AdoptCard | undefined;
              if (one && !liveCards.some((c) => c.title === one.title && c.content === one.content)) {
                liveCards.push(one);
                const snapshot = [...liveCards];
                setMessages((prev) => prev.map((m) => (m.id === mid ? { ...m, cards: snapshot } : m)));
              }
            }
            else if (event === "cards") cards = Array.isArray(payload.cards) ? payload.cards : undefined;
            else if (event === "warn") note = String(payload.message || "");
            else if (event === "error") errorText = String(payload.error || "生成失败");
          }
        }
      }
    } catch (e: any) {
      if (ac.signal.aborted) note = "已停止";
      else errorText = e?.message || "网络中断";
    } finally {
      if (timer) clearTimeout(timer);
      const tail = pending;
      pending = "";
      const ms = Date.now() - startedAt;
      // 终态优先用整批结果；中途点停/断流时退回到已经单张到手的卡（不能让已出的卡凭空消失）
      let fresh = (cards ?? (liveCards.length ? liveCards : [])).filter(
        (c) => !adoptedRef.current.some((a) => a.title === c.title && a.content === c.content),
      );
      // 打磨兜底：模型有时把新设定写在正文里却忘了给卡（真机踩过）。
      // 打磨是定向任务，不能因为模型漏标记就让用户白等——从正文造一张可收下的卡。
      const replyText = (fullReply || "").trim();
      if (opts?.polishOf && fresh.length === 0 && replyText.length >= 30 && !errorText) {
        const body = replyText.replace(/\s+/g, " ").slice(0, 300);
        fresh = [{
          id: `card_${Date.now()}_polishfb_${Math.random().toString(36).slice(2, 6)}`,
          title: `打磨版 · ${body.slice(0, 16)}…`,
          content: body,
          step: opts.step ?? currentStep,
        }];
      }
      fresh = fresh.map((c) => (opts?.polishOf ? { ...c, polishOf: opts.polishOf } : c));
      setMessages((prev) => prev.map((m) => {
        if (m.id !== mid) return m;
        // 与小说探讨页一致：终态再清洗一次，去掉流式剥离后残留的引用骨架和历史脏标记。
        const text = stripAdoptBlocks((m.content + tail).replace(/\n{3,}/g, "\n\n"));
        return {
          ...m,
          content: text || (errorText ? `出错了：${errorText}` : note === "已停止" ? "（已停止）" : "……"),
          cards: fresh.length ? fresh : undefined,
          streaming: false,
          ms,
          chars: text.length,
          note: errorText && text ? `生成中断：${errorText}` : note,
        };
      }));
      loadingRef.current = false;
      setLoading(false);
      setStreaming(false);
      abortRef.current = null;
    }
  }, [config, currentStep, flow]);

  /** 一句话问了好几件事时，先按主意图聊，剩下的摆成 chips——不让它悄悄丢掉 */
  const handleSend = useCallback((text: string) => {
    const intents = detectIntents(text);
    setMultiIntents(intents.length > 1 ? intents.slice(1) : []);
    void runChat(text, text);
  }, [runChat]);

  const continueIntent = useCallback((step: ExploreStep) => {
    setMultiIntents((prev) => prev.filter((s) => s !== step));
    void runChat(
      `把刚才没聊透的「${WORLD_SETUP_LABELS[step]}」补具体：${WORLD_SETUP_PURPOSES[step].why}\n要能直接收下的具体设定，不要泛泛而谈。`,
      `接着聊：${WORLD_SETUP_LABELS[step]}`,
      { step },
    );
  }, [runChat]);

  const handleAdopt = useCallback((card: AdoptCard) => {
    if (adoptedRef.current.some((a) => a.title === card.title && a.content === card.content)) return;
    const item = adoptedFromCard(card);
    // 同一批综合输入可能同时包含人物、旧事和规则；不能全信请求的主意图。
    const inferredStep = inferCardStep(item);
    if (inferredStep) item.step = inferredStep;
    setAdoptStatus((prev) => ({ ...prev, [card.id]: "adopted" }));
    // 打磨卡收下＝替换原来那条；同名同类型的新卡也视为对旧卡的迭代覆盖。
    setAdopted((prev) => {
      if (card.polishOf) {
        return prev.map((a) => (a.id === card.polishOf ? { ...item, id: a.id } : a));
      }
      const existing = findExistingAsset(prev, card);
      if (!existing) return [...prev, item];
      return prev.map((a) => a.id === existing.id ? mergeAssetRevision(a, item) : a);
    });
    setAdoptStatus((prev) => ({ ...prev, [card.id]: "adopted" }));
    if (card.polishOf) {
      setPolishingId(null);
      setPolishHint("");
    }
    setMessages((prev) => prev.map((m) => ({
      ...m,
      // 收下一张打磨卡后，同批其余卡去掉 polishOf——否则再点会把刚替换好的内容又覆盖一遍
      cards: m.cards?.map((c) => c.id === card.id
        ? { ...c, adopted: true }
        : card.polishOf && c.polishOf === card.polishOf ? { ...c, polishOf: undefined } : c),
    })));
    // 打磨是就地替换，不该顺手跳到下一步
    if (card.polishOf) return;
    // 收卡不跳步骤：用户可能连续比较多张角色卡，也可能马上转去聊势力或剧情。
    // 当前步骤只作为卡片来源，后续话题由用户输入与共享缺口分析决定。
  }, [currentStep, stepIntro]);

  const handleReroll = useCallback((hint?: string) => {
    // 换一批＝用户明确否掉了上一批。要求给新的、侧重不同，但不为凑数硬给三张。
    const text = `换一批「${WORLD_SETUP_LABELS[currentStep]}」。${hint ? `\n用户补充：${hint}\n` : ""}
硬性要求：
1. 给 3 张全新的卡；用户点名几张就给几张（5 张就 5 张），标题和思路都不要沿用上一批（上一批内容我在上一条消息里给你了）。
2. 每张侧重点真的不同：可以一张偏稳、一张偏狠/有反转、一张另辟蹊径；只有一个完整方向时就只给一张。
3. 不要为了显得深刻就往黑、往长、往复杂里凑；用户要什么就给什么，别强迫你自己的逻辑。
4. 正文最多两句，把具体设定写在卡上，不要正文一大段、卡里一句空话。`;
    void runChat(text, "换一批");
  }, [currentStep, runChat]);

  const startEdit = (a: AdoptedItem) => {
    setEditingId(a.id);
    setEditTitle(a.title);
    setEditContent(a.content);
    setEditKind(resolveAssetKind(a));
  };

  const saveEdit = () => {
    if (!editingId || !editTitle.trim() || !editContent.trim()) return;
    setAdopted((prev) => prev.map((a) =>
      a.id === editingId ? { ...a, title: editTitle.trim(), content: editContent.trim(), kind: editKind } : a,
    ));
    setEditingId(null);
  };

  const removeItem = (id: string) => {
    setAdopted((prev) => prev.filter((a) => a.id !== id));
    if (editingId === id) setEditingId(null);
  };

  /** 点「打磨」先展开侧重点输入——提示词由用户定方向，不是让模型自由发挥 */
  const startPolish = (a: AdoptedItem) => {
    setEditingId(null);
    setPolishingId(a.id);
    setPolishHint("");
  };

  /**
   * 真正发起打磨。侧重点就是提示词，简短、定向；模型不需要我复述上下文——
   * runChat 已经把全部已收设定（adopted）和聊天历史传给它了，它不会忘事。
   */
  const confirmPolish = (a: AdoptedItem) => {
    const hint = polishHint.trim();
    if (!hint || loadingRef.current) return;
    void runChat(
      `【打磨任务 · 短平快】把这条已收设定按侧重点改一版：${hint}\n\n硬性要求：\n1. 正文最多一句话，别铺陈、别反问、别先教我做事——直接给结果。\n2. 立刻给 1-3 张改造版候选卡，每张侧重不同（更具体／加代价／换个角度），每张写清是什么、怎么运作、代价或限制。卡是必须项，不是可选项；只说“几个方向”却不给卡＝没完成任务。\n3. 别照抄原文，也别写成另一条新设定。你手上已有全部已收设定和聊天记录，自己咬合上下文，不要问我。`,
      `打磨 · ${hint.slice(0, 18)}`,
      { step: a.step, polishOf: a.id },
    );
  };

  /** 常用的打磨侧重点，一点就填，省得每次现想措辞 */
  const POLISH_HINTS = [
    "写得更具体，给出能直接落笔的细节",
    "补上清楚的代价和限制，别让它太划算",
    "和已收的其他设定咬合，能互相解释",
    "保留原意但换个角度，别写成另一条无关的",
  ];

  const handleCreate = async () => {
    if (!readiness.ready || creating) return;
    setCreating(true);
    try {
      const payload = buildSagaPayload(adopted, {
        title,
        geoChain,
        playAsName: playAsName.trim(),
        playAsCardId: playAsCardId || undefined,
      });
      const res = await fetch("/api/game/saga", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "创建世界失败");
      try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
      router.push(`/gamesaga/${d.saga.id}?fresh=1`);
    } catch (e: any) {
      toastError(e.message || "创建世界失败");
      setCreating(false);
    }
  };

  /**
   * 重新聊（2026-12-05 用户令）：讨论记录一直留在这台机器上，
   * 想换个世界从零开始时必须有出口——但这是不可撤回的清空，先确认。
   */
  const resetChat = async () => {
    if (streaming || creating) return;
    const ok = await confirmDialog({
      title: "重新聊这个世界？",
      description: `当前对话记录和已收下的 ${adopted.length} 条设定都会被清空，且不能撤回。已经导出的设定文件不受影响。`,
      confirmText: "清空重聊",
      cancelText: "保留",
    });
    if (!ok) return;
    abortRef.current?.abort();
    try { localStorage.removeItem(STORE_KEY); } catch { /* 忽略存储异常 */ }
    setTitle("");
    setGeoChain("");
    setMessages([{ role: "agent", content: GREETING }]);
    setAdopted([]);
    setAdoptStatus({});
    setCurrentStep("opening");
    setFlow("step");
    setMultiIntents([]);
    setOutlineOpen(false);
    setOutlineText("");
    toastSuccess("对话已清空，可以从第一句重新聊。");
  };

  /** 导出/导入：和探讨模式一样，换设备也能接着同一份世界聊 */
  const exportSetup = () => {
    const data = { kind: EXPORT_KIND, version: 1, exportedAt: new Date().toISOString(), title, geoChain, playAsName, playAsCardId, adopted, messages, step: currentStep, flow };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.trim() || "未命名世界"}.世界设定.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importSetup = async (file?: File) => {
    if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      /**
       * 跨模式 / 跨书导入（2026-12-05）：小说探讨快照、游戏本导出的设定包
       * 都能在这里吃——统一转成已收设定卡，不要求玩家先转格式。
       */
      const bundle = itemsFromAnyBundle(d);
      if (bundle) {
        if (!bundle.items.length) throw new Error("这个文件里没有可导入的设定");
        setAdopted((prev) => {
          const seen = new Set(prev.map((a) => `${a.title}::${a.content.slice(0, 120)}`));
          return [
            ...prev,
            ...bundle.items.filter((i) => !seen.has(`${i.title}::${i.content.slice(0, 120)}`)),
          ];
        });
        toastSuccess(`已导入「${bundle.label}」${bundle.items.length} 项设定`);
        setOutlineOpen(false);
        return;
      }
      if (d?.kind !== EXPORT_KIND) throw new Error("不是世界设定导出文件");
      if (!Array.isArray(d.adopted)) throw new Error("文件里没有设定");
      setTitle(typeof d.title === "string" ? d.title : "");
      if (typeof d.geoChain === "string") setGeoChain(d.geoChain);
      if (typeof d.playAsName === "string") setPlayAsName(d.playAsName);
      if (typeof d.playAsCardId === "string") setPlayAsCardId(d.playAsCardId);
      setAdopted(normalizeAdoptedSteps(d.adopted));
      setMessages(Array.isArray(d.messages) && d.messages.length ? d.messages : [{ role: "agent", content: GREETING }]);
      if (WORLD_SETUP_STEPS.includes(d.step)) setCurrentStep(d.step);
      if (d.flow === "free" || d.flow === "outline") setFlow(d.flow);
    } catch (e: any) {
      toastError(e?.message || "导入失败");
    }
  };

  /** 大纲直接导入：走探讨页的解析接口，再把角色/世界书/梗概按内容归到各步骤 */
  const runOutlineImport = async () => {
    if (!outlineText.trim() || importingOutline) return;
    setImportingOutline(true);
    try {
      const res = await fetch("/api/explore/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: outlineText,
          config,
          currentStep: "opening",
          mode: "outline",
          stream: true,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "解析失败");
      let done: any = null;
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        let buffer = "";
        let event = "";
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (line.startsWith("event: ")) { event = line.slice(7).trim(); continue; }
            if (!line.startsWith("data: ") || event !== "done") continue;
            try { done = JSON.parse(line.slice(6)); } catch { /* ignore */ }
          }
        }
      }
      const cards = mapOutlineToAdopted(done || {});
      if (!cards.length) throw new Error("这份大纲里没解析出角色或设定");
      setAdopted((prev) => {
        const seen = new Set(prev.map((a) => a.title));
        return [...prev, ...cards.filter((c) => !seen.has(c.title))];
      });
      setMultiIntents([]);
      setOutlineOpen(false);
      setOutlineText("");
    } catch (e: any) {
      toastError(e?.message || "大纲导入失败");
    } finally {
      setImportingOutline(false);
    }
  };

  return (
    <div data-game-theme="paper" className="flex h-screen flex-col overflow-hidden bg-[var(--zm-paper)] text-[var(--nv-text-primary)]">
      <header className="shrink-0 border-b border-[var(--nv-border-2)]">
        <div className="flex items-center gap-3 px-4 py-2.5">
          <Link href="/gamesaga" className="shrink-0 text-[11px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-creative)]">
            ← 游戏本
          </Link>
          <span className="h-4 w-px bg-[var(--nv-border-2)]" aria-hidden="true" />
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="世界名称，可不填"
            className="w-44 shrink-0 border-b border-transparent bg-transparent px-0.5 py-1 text-sm font-semibold outline-none placeholder:font-normal placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/50"
          />
          {/* 前置地理骨架：一行一条链，最外面的在前。留空就退回"走到才长"。 */}
          <input
            value={geoChain}
            onChange={(e) => setGeoChain(e.target.value)}
            placeholder="地理：东荒 › 天神州 › 天临城"
            title="一行一条链，最外面的写在最前（分隔符用 › > → / — 都行）。留空也行——那就走到才长。"
            className="hidden w-56 shrink-0 border-b border-transparent bg-transparent px-0.5 py-1 text-[11px] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/50 lg:block"
          />
          <input
            value={playAsName}
            onChange={(e) => { setPlayAsName(e.target.value); if (e.target.value.trim()) setPlayAsCardId(""); }}
            list="game-play-as-candidates"
            placeholder="扮演谁：填名字，或选人物卡"
            title="这是“你”在世界里的名字。留空时会使用你扮演谁步骤收下的第一张人物卡；若没有人物卡，开场可能只能写一个无名者。"
            className="hidden w-52 shrink-0 border-b border-transparent bg-transparent px-0.5 py-1 text-[11px] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/50 xl:block"
          />
          <datalist id="game-play-as-candidates">
            {characterCards.map((a) => <option key={a.id} value={a.name || a.title} />)}
          </datalist>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11px] text-[var(--nv-text-tertiary)]">
              先把世界立住，再进去扮演 · 采纳 {readiness.count} 条设定
            </p>
          </div>
          <Button
            onClick={() => void handleCreate()}
            disabled={!readiness.ready || creating || aiConfigured === false}
            title={!readiness.ready ? "先聊出世界 + 一段已经发生过的事，再收下至少 3 条设定" : "把设定变成可玩的游戏本，进去就是第一幕"}
            className="shrink-0 rounded-lg bg-[var(--nv-creative)] px-4 py-2 text-xs font-medium text-[#F6EFE1] disabled:opacity-40"
          >
            {creating ? <LoadingDots label="开世界" /> : <><Icon name="gamepad" size={13} /> 设定好了，进去</>}
          </Button>
        </div>
        {/* 流程选择 + 大纲导入 + 导出/导入：和小说探讨同样的入口，但口径是游戏世界 */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--nv-border-2)] px-4 py-2 text-[11px] text-[var(--nv-text-tertiary)]">
          <label className="flex items-center gap-1.5">
            流程
            <select
              value={flow}
              onChange={(e) => {
                const v = e.target.value as "step" | "free" | "outline";
                setFlow(v);
                if (v === "outline") setOutlineOpen(true);
              }}
              className="rounded border border-[var(--nv-border-2)] bg-transparent px-1.5 py-0.5 outline-none"
            >
              <option value="step">分步设定</option>
              <option value="free">广域自由聊</option>
              <option value="outline">大纲导入解析</option>
            </select>
          </label>
          <button onClick={() => setOutlineOpen(true)} className="hover:text-[var(--nv-creative)]">大纲导入</button>
          <button onClick={exportSetup} className="hover:text-[var(--nv-creative)]">导出设定</button>
          <button onClick={() => importRef.current?.click()} className="hover:text-[var(--nv-creative)]">导入设定</button>
          <button
            onClick={() => void resetChat()}
            disabled={streaming || creating}
            className="text-[var(--nv-danger)] hover:underline disabled:opacity-40"
            title="清空当前对话与已收设定，从第一句重新聊（会先确认）"
          >
            重新聊
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => { void importSetup(e.target.files?.[0]); e.target.value = ""; }}
          />
          <Link href="/settings" className="ml-auto hover:text-[var(--nv-creative)]">设置 →</Link>
        </div>
        <div className="px-2 pb-1">
          <StepProgress
            currentStep={currentStep}
            adopted={adopted}
            onStepChange={handleStepChange}
            labels={WORLD_SETUP_LABELS}
            steps={WORLD_SETUP_STEPS}
          />
        </div>
        {/* 流程说明（2026-12-05 用户令）：先探讨清楚，再让 AI 给卡做选择；
            没收下＝不采用，不重复硬推。写在最显眼处，不用去猜。 */}
        <div className="border-t border-[var(--nv-border-2)] px-4 py-1.5 text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">
          <span className="text-[var(--nv-creative)]">流程：</span>
          聊清楚 → AI 每轮都给卡 → 点「收下这张」才算数。没收下的不记进来，也不会重复推给你。
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col">
          {/* 每一步先讲清目的：为什么现在聊它、它帮后面的故事什么。
              玩家不该在点「收下」时还不知道这张卡以后干什么用。 */}
          <div className="shrink-0 border-b border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-5 py-3">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] text-[var(--nv-creative)]">
                {String(WORLD_SETUP_STEPS.indexOf(currentStep) + 1).padStart(2, "0")}/{WORLD_SETUP_STEPS.length}
              </span>
              <h2 className="text-sm font-bold text-[var(--nv-text-primary)]">{WORLD_SETUP_LABELS[currentStep]}</h2>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--nv-text-secondary)]">
              <strong className="text-[var(--nv-creative)]">为什么聊：</strong>{WORLD_SETUP_PURPOSES[currentStep].why}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-secondary)]">
              <strong className="text-[var(--nv-creative)]">对后面的故事：</strong>{WORLD_SETUP_PURPOSES[currentStep].helps}
            </p>
            {WORLD_SETUP_PURPOSES[currentStep].example && (
              <p className="mt-1 text-[10px] leading-relaxed text-[var(--nv-text-muted)]">
                例如：{WORLD_SETUP_PURPOSES[currentStep].example}
              </p>
            )}
          </div>
          {multiIntents.length > 0 && (
            <div className="shrink-0 border-b border-[var(--nv-border-2)] bg-[var(--nv-creative)]/[0.05] px-5 py-2 text-[11px]">
              <span className="text-[var(--nv-text-tertiary)]">你这次问了好几件事，还有这些没聊透：</span>
              <span className="ml-2 inline-flex flex-wrap gap-1.5">
                {multiIntents.map((s) => (
                  <button
                    key={s}
                    onClick={() => continueIntent(s)}
                    className="rounded-full border border-[var(--nv-creative)]/45 px-2 py-0.5 text-[var(--nv-creative)] hover:bg-[var(--nv-creative)]/10"
                  >
                    接着聊 · {WORLD_SETUP_LABELS[s]} →
                  </button>
                ))}
              </span>
            </div>
          )}
          <ChatPanel
            messages={messages}
            loading={loading}
            streaming={streaming}
            mode="chat"
            currentStep={currentStep}
            adoptStatus={adoptStatus}
            aiConfigured={aiConfigured}
            onSend={handleSend}
            onStop={() => abortRef.current?.abort()}
            onStepChange={handleStepChange}
            onModeChange={() => {}}
            onAdoptCard={handleAdopt}
            onReroll={handleReroll}
            labels={WORLD_SETUP_LABELS}
            prompts={WORLD_SETUP_PROMPTS}
            draftKey="game_world_draft"
            hideModeSwitch
            userBubbleColor="#F6EFE1"
            kicker="WORLD · 世界设定"
            guide="先聊清楚世界怎么运转、有哪些人；每轮都会给你卡，聊到能用了就收下。"
          />
        </section>

        <aside className="hidden w-[300px] shrink-0 flex-col border-l border-[var(--nv-border-2)] lg:flex">
          <div className="border-b border-[var(--nv-border-2)] px-4 py-3">
            <h2 className="text-sm font-semibold">这个世界已经立住的</h2>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">
              采纳的设定会变成游戏里的规则、人物和已经发生过的历史。
            </p>
            <ul className="mt-2 space-y-1 text-[11px]">
              <li className={playerName ? "text-[var(--nv-text-secondary)]" : "text-[var(--nv-danger)]"}>
                {playerName ? "✓" : "○"} 你扮演谁{playerName ? `：${playerName}` : "（未指定，开场可能把旧事中的 NPC 当成你）"}
              </li>
              <li className={readiness.hasWorld ? "text-[var(--nv-text-secondary)]" : "text-[var(--nv-text-muted)]"}>
                {readiness.hasWorld ? "✓" : "○"} 世界基调或规则
              </li>
              <li className={readiness.hasStory ? "text-[var(--nv-text-secondary)]" : "text-[var(--nv-text-muted)]"}>
                {readiness.hasStory ? "✓" : "○"} 一段已经发生过的事（事例故事）
              </li>
              <li className={readiness.count >= 3 ? "text-[var(--nv-text-secondary)]" : "text-[var(--nv-text-muted)]"}>
                {readiness.count >= 3 ? "✓" : "○"} 至少 3 条设定（当前 {readiness.count}）
              </li>
              {readiness.geoChains > 0 && (
                <li className="text-[var(--nv-text-secondary)]">
                  ✓ 地图（聊出 {readiness.geoChains} 段层级，进去就能往外看）
                </li>
              )}
            </ul>
            {/* 写作必需清单：哪些还没聊到一眼看见，而不是等开局才发现缺口 */}
            <p className="mt-3 border-t border-[var(--nv-border-2)] pt-2 text-[10px] text-[var(--nv-text-muted)]">开局设定清单</p>
            <ul className="mt-1 flex flex-wrap gap-1">
              {WORLD_SETUP_STEPS.map((s) => {
                const got = adopted.some((a) => a.step === s || inferCardStep(a) === s);
                return (
                  <li key={s}>
                    <button
                      onClick={() => handleStepChange(s)}
                      title={got ? "已聊到" : `还没聊到：${WORLD_SETUP_PURPOSES[s].why}`}
                      className={`rounded-full border px-1.5 py-0.5 text-[9px] ${
                        got
                          ? "border-[var(--nv-success)]/40 text-[var(--nv-success)]"
                          : "border-[var(--nv-border-2)] text-[var(--nv-text-muted)]"
                      }`}
                    >
                      {got ? "✓" : "○"} {WORLD_SETUP_LABELS[s]}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {adopted.length === 0 ? (
              <p className="px-1 text-[11px] leading-relaxed text-[var(--nv-text-muted)]">
                还没有。跟 AI 聊到能用的东西时，下面会出现卡片——点「收下这张」它就进这里。
              </p>
            ) : (
              <ul className="space-y-2">
                {adopted.map((a, i) => (
                  <li key={a.id} className="rounded-lg border border-[var(--nv-border-2)] px-3 py-2">
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 shrink-0 font-mono text-[10px] text-[var(--nv-creative)]">
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      <div className="min-w-0 flex-1">
                        {editingId === a.id ? (
                          <div className="space-y-1.5">
                            <input
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="w-full rounded border border-[var(--nv-border-2)] bg-transparent px-2 py-1 text-[11px] font-semibold outline-none focus:border-[var(--nv-creative)]/60"
                            />
                            <textarea
                              value={editContent}
                              onChange={(e) => setEditContent(e.target.value)}
                              rows={4}
                              className="w-full resize-none rounded border border-[var(--nv-border-2)] bg-transparent px-2 py-1 text-[11px] leading-relaxed outline-none focus:border-[var(--nv-creative)]/60"
                            />
                            <div className="mb-1.5 flex items-center gap-2">
                              <label htmlFor={`game-kind-${a.id}`} className="text-[9px] text-[var(--nv-text-muted)]">类型</label>
                              <select
                                id={`game-kind-${a.id}`}
                                value={editKind}
                                onChange={(e) => setEditKind(e.target.value as NonNullable<AdoptedItem["kind"]>)}
                                className="rounded border border-[var(--nv-border-2)] bg-transparent px-1.5 py-1 text-[10px] text-[var(--nv-text-secondary)]"
                              >
                                <option value="character">角色</option>
                                <option value="item">物品</option>
                                <option value="world">世界/势力/规则</option>
                              </select>
                            </div>
                            <div className="flex gap-2">
                              <button onClick={saveEdit} className="text-[10px] font-medium text-[var(--nv-creative)]">保存</button>
                              <button onClick={() => setEditingId(null)} className="text-[10px] text-[var(--nv-text-muted)]">取消</button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="text-[11px] font-semibold">{a.title}</p>
                            <p className="mt-0.5 text-[10px] text-[var(--nv-text-muted)]">{ASSET_KIND_LABELS[resolveAssetKind(a)]} · 来源：{WORLD_SETUP_LABELS[a.step]}</p>
                            <p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">{a.content}</p>
                            {polishingId === a.id ? (
                              <div className="mt-1.5 space-y-1.5 rounded border border-[var(--nv-creative)]/30 bg-[var(--nv-creative)]/[0.04] p-1.5">
                                <p className="text-[9px] text-[var(--nv-text-tertiary)]">打磨侧重点（写给 AI 的提示词，一句话就够）</p>
                                <input
                                  autoFocus
                                  value={polishHint}
                                  onChange={(e) => setPolishHint(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); confirmPolish(a); } }}
                                  placeholder="例如：补上代价，让它和药铺的规矩咬合"
                                  className="w-full rounded border border-[var(--nv-border-2)] bg-transparent px-1.5 py-1 text-[10px] outline-none focus:border-[var(--nv-creative)]/60"
                                />
                                <div className="flex flex-wrap gap-1">
                                  {POLISH_HINTS.map((h) => (
                                    <button key={h} onClick={() => setPolishHint(h)} className="rounded-full border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[9px] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-creative)]/50 hover:text-[var(--nv-creative)]">
                                      {h.slice(0, 9)}…
                                    </button>
                                  ))}
                                </div>
                                <div className="flex gap-2">
                                  <button onClick={() => confirmPolish(a)} disabled={!polishHint.trim()} className="text-[10px] font-medium text-[var(--nv-creative)] disabled:opacity-40">开始打磨</button>
                                  <button onClick={() => { setPolishingId(null); setPolishHint(""); }} className="text-[10px] text-[var(--nv-text-muted)]">取消</button>
                                </div>
                              </div>
                            ) : (
                              <div className="mt-1.5 flex gap-2">
                                <button onClick={() => startEdit(a)} className="text-[10px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-creative)]">改</button>
                                <button onClick={() => startPolish(a)} className="text-[10px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-creative)]">让 AI 打磨</button>
                                <button onClick={() => removeItem(a.id)} className="ml-auto text-[10px] text-[var(--nv-text-muted)] hover:text-[var(--nv-danger)]">去掉</button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="shrink-0 border-t border-[var(--nv-border-2)] px-4 py-3">
            <p className="text-[10px] leading-relaxed text-[var(--nv-text-muted)]">
              设定够了再进去 —— 开场会照着这些写，不会凭空给你一个陌生地方。
            </p>
          </div>
        </aside>
      </div>

      {outlineOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--nv-veil)] p-4" onClick={() => setOutlineOpen(false)}>
          <div className="w-full max-w-2xl rounded-xl border border-[var(--nv-border-2)] bg-[var(--zm-paper)] p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-bold">把已有大纲／设定稿解析进来</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
              粘贴整篇大纲或设定稿，AI 会拆出角色卡、世界设定与事例故事，按内容归到对应步骤——你仍然可以逐条改、让 AI 打磨、去掉。
            </p>
            <textarea
              value={outlineText}
              onChange={(e) => setOutlineText(e.target.value)}
              rows={10}
              placeholder="在这里粘贴大纲或设定稿…"
              className="mt-3 w-full resize-none rounded-lg border border-[var(--nv-border-2)] bg-transparent px-3 py-2 text-xs leading-relaxed outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/60"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setOutlineOpen(false)} className="rounded-lg px-3 py-2 text-xs text-[var(--nv-text-tertiary)]">取消</button>
              <button
                onClick={() => void runOutlineImport()}
                disabled={!outlineText.trim() || importingOutline}
                className="rounded-lg bg-[var(--nv-creative)] px-4 py-2 text-xs font-medium text-[#F6EFE1] disabled:opacity-40"
              >
                {importingOutline ? "解析中…" : "解析成设定卡"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function WorldSetupPage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-20"><LoadingDots label="加载" /></div>}>
      <WorldSetupInner />
    </Suspense>
  );
}

"use client";

import { useRef, useEffect, useState, useCallback } from "react";
import Link from "next/link";
import type { ExploreMessage, ExploreStep, AdoptCard } from "@/core/explore/types";
import { STEP_LABELS, STEP_PROMPTS } from "@/core/explore/types";
import { STEP_LUCIDE } from "@/components/explore/step-icons";
import { Icon } from "@/components/ui/icons";

interface Props {
  messages: ExploreMessage[];
  loading: boolean;
  /** 正在流式接收（与 loading 同步，单独传是为了区分「等首个字」和「正在打字」） */
  streaming?: boolean;
  /** 兼容字段（2026-12-02 双入口删除后恒为 chat；游戏设置页仍传 "chat"） */
  mode?: "chat" | "outline";
  currentStep: ExploreStep;
  adoptStatus: Record<string, string>;
  aiConfigured: boolean | null;
  onSend: (text: string) => void;
  /** 中断这次生成（真正停上游，不是只停界面） */
  onStop?: () => void;
  onStepChange: (step: ExploreStep) => void;
  /** 双模式切换删除后不再使用；保留签名兼容游戏设置页的旧调用 */
  onModeChange?: (mode: "chat" | "outline") => void;
  onAdoptCard: (card: AdoptCard) => void;
  /** 换一批候选卡（重 roll），可带一句提示词 */
  onReroll: (hint?: string) => void;
  /** 模式专属标签/开场提示（游戏模式用游戏口径，默认小说口径） */
  labels?: Record<ExploreStep, string>;
  prompts?: Record<ExploreStep, string[]>;
  /** 草稿各页各存各的，别把小说的草稿带进游戏 */
  draftKey?: string;
  /** 兼容字段：模式切换 UI 已整体删除 */
  hideModeSwitch?: boolean;
  /** 用户气泡文字色：paper 皮肤主色是墨绿，必须显式反白（CSS 变量会被构建优化掉） */
  userBubbleColor?: string;
  /** 起点墙小标题（小说/游戏用各自口径，默认「EXPLORE · 小说探讨」） */
  kicker?: string;
  /** 起点墙说明（默认是小说口径；游戏设定页传世界口径） */
  guide?: string;
}

/** 草稿键：换步骤、切模式都不该把写了一半的话弄丢 */
const DRAFT_KEY = "explore_draft";

export function ChatPanel({
  messages,
  loading,
  streaming = false,
  currentStep,
  adoptStatus,
  aiConfigured,
  onSend,
  onStop,
  onStepChange,
  onAdoptCard,
  onReroll,
  labels,
  prompts,
  draftKey = DRAFT_KEY,
  userBubbleColor,
  kicker = "EXPLORE · 小说探讨",
  guide = "不用先想好世界观。说一个画面、一句台词、一条规矩，AI 每轮都会把能用的做成卡；收下才是你的。",
}: Props) {
  const L = labels ?? STEP_LABELS;
  const P = prompts ?? STEP_PROMPTS;
  const chatEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 换一批（重 roll）：展开式提示词输入
  const [rerollOpen, setRerollOpen] = useState(false);
  const rerollInputRef = useRef<HTMLInputElement>(null);
  // 有卡的回复：正文默认收住，只留「这批卡解决什么」的一小段，卡是主体
  const [expandedText, setExpandedText] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (rerollOpen) rerollInputRef.current?.focus();
  }, [rerollOpen]);

  const handleRerollSubmit = () => {
    if (loading) return;
    const hint = rerollInputRef.current?.value.trim() || "";
    onReroll(hint || undefined);
    setRerollOpen(false);
    if (rerollInputRef.current) rerollInputRef.current.value = "";
  };

  // ── 草稿：写了一半的话不能丢（误刷新 / 切步骤 / 切大纲都还在） ──
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    try {
      setDraft(localStorage.getItem(draftKey) || "");
    } catch {
      /* 隐私模式无 localStorage，忽略 */
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (draft) localStorage.setItem(draftKey, draft);
        else localStorage.removeItem(draftKey);
      } catch {
        /* quota / 隐私模式，忽略 */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [draft]);

  // 自适应高度：一行起，最多约六行（再长就内部滚动，不把对话区挤没）
  const resize = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(52, el.scrollHeight))}px`;
  }, []);
  useEffect(resize, [draft, resize]);

  // ── 滚动：贴在底部才跟随；用户上滑读旧内容时不打扰 ──
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  const prevCount = useRef(messages.length);

  const scrollToEnd = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    // jsdom / 老浏览器没有 Element.scrollTo：降级为直接赋值，测试里也不会炸
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = gap < 120;
    atBottomRef.current = near;
    setAtBottom(near);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 新增一条消息 → 平滑滚到底；流式吐字 → 直接贴底（平滑动画会一卡一卡）
    const grew = messages.length !== prevCount.current;
    prevCount.current = messages.length;
    if (!atBottomRef.current) return;
    if (grew) scrollToEnd(true);
    else el.scrollTop = el.scrollHeight;
  }, [messages, scrollToEnd]);

  // ── 发送 ──
  const submit = () => {
    const text = draft.trim();
    if (!text || loading) return;
    onSend(text);
    setDraft("");
    try {
      localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 中文输入法选词时的回车不能当发送（这个坑不处理，等于每打一个词就发一次）
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const inputDisabled = loading || aiConfigured === false;
  const lastAgentIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "agent" && !messages[i].stepIntro) return i;
    }
    return -1;
  })();

  return (
    <div className="flex flex-col min-h-0 flex-1">
      {/* ── 探讨服务状态条（单行紧凑，把空间留给对话） ── */}
      {aiConfigured === false && (
        <div className="px-4 py-1.5 flex items-center gap-2.5 border-b border-warning/30 bg-warning/[0.08]">
          <Icon name="alert" size={14} className="text-warning shrink-0" />
          <span className="text-xs text-warning font-medium">AI 未配置 —— 无法与 AI 探讨</span>
          <Link
            href="/settings"
            className="text-[10px] px-2 py-0.5 rounded-full bg-warning/15 text-warning border border-warning/25 hover:bg-warning/25 transition-colors duration-150 ml-auto"
          >
            去设置页填 Key →
          </Link>
        </div>
      )}

      {/* ── 对话列表 ── */}
      <div className="relative flex-1 min-h-0">
        {/* 空状态背景水印：一个淡朱砂「说」字，给首屏一点纸面之外的气口 */}
        {messages.length <= 1 && aiConfigured !== false && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-start justify-end overflow-hidden pr-8 pt-20">
            <span
              className="select-none"
              style={{
                fontFamily: 'var(--zm-song, "Noto Serif SC", "Songti SC", STSong, SimSun, serif)',
                fontSize: "clamp(200px, 26vw, 380px)",
                lineHeight: 1,
                color: "var(--nv-creative)",
                opacity: 0.10,
              }}
            >
              说
            </span>
          </div>
        )}
        <div ref={scrollRef} onScroll={handleScroll} className="relative h-full overflow-y-auto px-4 pt-4 pb-3">
          <div className="max-w-3xl mx-auto space-y-5">
            {aiConfigured === false && (
              <div className="my-1 p-4 rounded-2xl border border-warning/30 bg-warning/[0.08] text-center">
                <p className="text-sm text-warning font-medium">AI 尚未配置</p>
                <p className="text-xs text-warning/80 mt-1.5 leading-relaxed max-w-[320px] mx-auto">
                  探讨模式需要 AI 才能与你对话、生成并采纳设定。请先在设置页填入 LLM API Key，再回来开始构思。
                </p>
                <Link
                  href="/settings"
                  className="inline-flex mt-3 items-center gap-1 text-xs px-3.5 py-1.5 rounded-full bg-warning/15 text-warning border border-warning/30 hover:bg-warning/25 transition-colors duration-150"
                >
                  去设置页填 Key →
                </Link>
              </div>
            )}

            {messages.map((msg, i) => {
              const isUser = msg.role === "user";
              // 空状态已经有自己的大标题和起点卡，只隐藏首条脚本问候，避免重复占一屏
              if (
                i === 0 && !isUser && messages.length <= 1 && !msg.cards?.length
                && (msg.content.startsWith("嗨，我是你的 AI 创作搭子") || msg.content.startsWith("先把世界立住"))
              ) {
                return null;
              }

              // 步骤分隔芯片：渲染为居中横幅，给出"跳到新话题"的视觉节奏
              if (msg.stepIntro) {
                return (
                  <div key={i} className="animate-[nf-card-in_0.45s_ease-out_both] flex flex-col items-center gap-1.5 py-1 w-full">
                    <div className="flex items-center gap-2.5 px-5 py-2 rounded-full bg-gradient-to-r from-transparent via-[var(--nv-creative)]/12 to-transparent border border-[var(--nv-creative)]/20">
                      <span className="w-6 h-6 rounded-full bg-[var(--nv-creative)]/15 border border-[var(--nv-creative)]/30 flex items-center justify-center shrink-0">
                        <Icon name={STEP_LUCIDE[msg.stepIntro]} size={13} className="text-[var(--nv-creative)]" />
                      </span>
                      <span className="text-sm font-bold tracking-wide text-[var(--nv-creative)]">继续讨论 · {L[msg.stepIntro]}</span>
                    </div>
                    <span className="text-[10px] text-[var(--nv-text-muted)] text-center max-w-[420px]">{msg.content}</span>
                  </div>
                );
              }

              const isStreamingHere = !!msg.streaming;
              const showMeta = !isUser && (isStreamingHere || typeof msg.ms === "number" || !!msg.note);
              // 有卡的回复：正文只做注释，超过两行就收住，避免「正文一大段 + 一模一样的卡」
              const msgKey = msg.id || String(i);
              const hasCards = !isUser && (msg.cards?.length ?? 0) > 0;
              const textLong = hasCards && msg.content.length > 60;
              const textOpen = !!expandedText[msgKey];
              // 只有卡、没有解释时，不摆一个「……」的空正文——卡直接就是回答
              const hideText = hasCards && (!msg.content.trim() || /^[….。\s]+$/.test(msg.content));

              return (
                <div
                  key={msg.id || i}
                  className={`flex items-end gap-2 ${isUser ? "justify-end" : "justify-start"}`}
                  style={{ animation: "nf-bubble-in 0.3s var(--ease-spring) both" }}
                >
                  {!isUser && (
                    <div className="w-7 h-7 rounded-full bg-[var(--nv-creative)]/15 border border-[var(--nv-creative)]/30 flex items-center justify-center shrink-0 mb-1 shadow-[0_0_12px_var(--nv-creative-soft)]">
                      <Icon name="bot" size={14} className="text-[var(--nv-creative)]" />
                    </div>
                  )}
                  <div className="flex flex-col max-w-[76%] min-w-0">
                    <span className={`text-[9px] mb-1 ${isUser ? "text-right text-[var(--nv-text-muted)]" : "text-[var(--nv-text-muted)]"}`}>
                      {isUser ? "你" : "AI 创作顾问"}
                    </span>
                    <div
                      style={isUser ? { color: userBubbleColor ?? "var(--nv-on-primary, var(--nv-text-primary))" } : undefined}
                      className={`px-4 py-3 rounded-2xl text-sm leading-relaxed transition-all duration-200 ${
                        isUser
                          ? "cx-user-bubble bg-[var(--nv-primary)] rounded-br-md shadow-lg shadow-[var(--nv-primary)]/10"
                          : "bg-[var(--nv-surface-2)] backdrop-blur-sm border border-[var(--nv-border-2)] border-l-2 border-l-[var(--nv-creative)]/50 text-[var(--nv-text-secondary)] rounded-bl-md hover:border-[var(--nv-creative)]/30"
                      }`}
                    >
                      {hideText ? null : isStreamingHere && !msg.content ? (
                        <span className="flex items-center gap-2 text-[var(--nv-text-muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse" />
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-150" />
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-300" />
                          </span>
                          <span className="text-[11px]">落笔中…</span>
                        </span>
                      ) : (
                        <>
                          <div className="whitespace-pre-wrap">
                            <RichText text={textLong && !textOpen ? clipText(msg.content) : msg.content} />
                            {isStreamingHere && <span className="cx-caret" aria-hidden="true" />}
                          </div>
                          {textLong && (
                            <button
                              onClick={() => setExpandedText((prev) => ({ ...prev, [msgKey]: !prev[msgKey] }))}
                              className="mt-1 text-[10px] text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-creative)]"
                            >
                              {textOpen ? "收起说明" : "展开说明"}
                            </button>
                          )}
                        </>
                      )}

                      {/* 候选卡片 */}
                      {msg.cards && msg.cards.length > 0 && (
                        <div className={`${hideText ? "mt-0" : "mt-3"} space-y-2`}>
                          <div className="text-[10px] text-[var(--nv-text-muted)] mb-1 flex items-center gap-1.5">
                            <span className="w-1 h-1 rounded-full bg-[var(--nv-creative)]/60" />
                            收下才进世界
                          </div>
                          {msg.cards.map((card, ci) => (
                            <CardRow
                              key={card.id}
                              card={card}
                              index={ci}
                              status={adoptStatus[card.id]}
                              hideStep={card.step === currentStep}
                              labels={labels}
                              onAdopt={onAdoptCard}
                            />
                          ))}
                        </div>
                      )}

                      {/* 换一批（重 roll，可带提示词）—— 仅最后一条 AI 回复 */}
                      {!isUser && i === messages.length - 1 && msg.cards && msg.cards.length > 0 && (
                        <div className="mt-2 flex items-center gap-1.5">
                          {rerollOpen ? (
                            <>
                              <input
                                ref={rerollInputRef}
                                type="text"
                                placeholder="可选：给一句重摇提示，如「更黑暗的方向」"
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleRerollSubmit();
                                  }
                                }}
                                className="flex-1 min-w-0 bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-lg px-2.5 py-1 text-[11px] text-[var(--nv-text-secondary)] placeholder:text-[var(--nv-text-muted)] focus:outline-none focus:border-[var(--nv-creative)]/40"
                              />
                              <button
                                onClick={handleRerollSubmit}
                                disabled={loading}
                                className="text-[10px] px-2.5 py-1 rounded-lg bg-[var(--nv-creative)]/15 text-[var(--nv-creative)] border border-[var(--nv-creative)]/30 hover:bg-[var(--nv-creative)]/25 disabled:opacity-40 transition-all active:scale-95 shrink-0"
                              >
                                换一批
                              </button>
                              <button
                                onClick={() => setRerollOpen(false)}
                                className="text-[10px] px-2 py-1 rounded-lg text-[var(--nv-text-muted)] hover:text-[var(--nv-text-tertiary)] transition-colors shrink-0"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              onClick={() => setRerollOpen(true)}
                              disabled={loading}
                              title="重新生成候选卡，可附带一句提示词"
                              className="text-[10px] px-2.5 py-1 rounded-lg text-[var(--nv-text-tertiary)] border border-[var(--nv-border-2)] hover:border-[var(--nv-creative)]/40 hover:text-[var(--nv-creative)] hover:bg-[var(--nv-creative)]/10 disabled:opacity-40 transition-all active:scale-95 flex items-center gap-1"
                            >
                              <Icon name="refresh" size={11} /> 换一批
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 一行小字：写了多久、多少字、有没有被中断。不炫技，只回答「刚才发生了什么」 */}
                    {showMeta && (
                      <div className={`mt-1 flex items-center gap-2 text-[9px] px-1 ${isUser ? "justify-end" : ""} text-[var(--nv-text-muted)]`}>
                        {isStreamingHere ? (
                          <span className="whitespace-nowrap">
                            {msg.content.length
                              ? `正在写 · ${msg.content.length} 字`
                              : msg.cards?.length ? `正在写卡 · ${msg.cards.length} 张已到` : "正在写"}
                          </span>
                        ) : typeof msg.ms === "number" ? (
                          <span className="whitespace-nowrap">
                            {`${(msg.ms / 1000).toFixed(1)}s${msg.chars ? ` · ${msg.chars} 字` : msg.cards?.length ? ` · ${msg.cards.length} 张卡` : ""}`}
                          </span>
                        ) : null}
                        {msg.note && <span className="text-[var(--nv-warning)]/80">{msg.note}</span>}
                      </div>
                    )}
                  </div>
                  {isUser && (
                    <div className="w-7 h-7 rounded-full bg-[var(--nv-primary)]/15 border border-[var(--nv-primary)]/30 flex items-center justify-center shrink-0 mb-1">
                      <Icon name="user" size={14} className="text-[var(--nv-primary)]" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* 开场引导：把「第一句话说什么」做成一块能一眼看懂的起点墙 */}
            {messages.length <= 1 && !loading && aiConfigured !== false && (
              <div className="flex min-h-[52vh] animate-[nf-card-in_0.5s_ease-out_both] flex-col items-center justify-center px-2 py-4 text-center">
                <div className="text-[10px] font-bold tracking-[0.3em] text-[var(--nv-creative)]">
                  {kicker}
                </div>
                <h2
                  className="mt-4 text-[32px] font-black leading-[1.22] text-[var(--nv-text-primary)] sm:text-[44px]"
                  style={{ fontFamily: 'var(--zm-song, "Noto Serif SC", "Songti SC", STSong, SimSun, serif)' }}
                >
                  先聊明白，
                  <br className="sm:hidden" />
                  再收成卡。
                </h2>
                <p className="mx-auto mt-4 max-w-[30em] text-[14px] leading-relaxed text-[var(--nv-text-tertiary)]">
                  {guide}
                </p>
                {/* 三步流程：先聊清楚 → AI 出卡 → 点收下才生效。
                    用户不需要猜「什么时候给卡、没拿会怎样」。 */}
                <div className="mx-auto mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-[11px] text-[var(--nv-text-muted)]">
                  <span className="rounded-full border border-[var(--nv-border-2)] px-2.5 py-1">① 先说想法 · 聊清楚</span>
                  <span aria-hidden="true">→</span>
                  <span className="rounded-full border border-[var(--nv-creative)]/30 bg-[var(--nv-creative)]/5 px-2.5 py-1 text-[var(--nv-creative)]">② AI 把设定做成卡</span>
                  <span aria-hidden="true">→</span>
                  <span className="rounded-full border border-[var(--nv-border-2)] px-2.5 py-1">③ 点「收下这张」才生效</span>
                </div>
                <div className="mx-auto mt-6 grid max-w-3xl gap-4 text-left sm:grid-cols-3">
                  {P[currentStep].slice(0, 3).map((p, i) => (
                    <button
                      key={p}
                      onClick={() => onSend(p)}
                      disabled={loading}
                      className="group relative min-h-[168px] overflow-hidden rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]/75 p-5 pb-11 transition-all duration-300 hover:-translate-y-1 hover:border-[var(--nv-creative)]/40 hover:shadow-[0_20px_44px_-26px_var(--nv-creative-soft)] active:scale-[0.98] disabled:opacity-50"
                    >
                      <span className="font-mono text-[10px] tracking-[0.2em] text-[var(--nv-creative)]">
                        0{i + 1}
                      </span>
                      <span className="mt-2 block text-[15px] leading-relaxed text-[var(--nv-text-secondary)] transition-colors duration-300 group-hover:text-[var(--nv-text-primary)]">
                        {p}
                      </span>
                      <span className="absolute right-3.5 top-3.5 text-[var(--nv-text-muted)] transition-all duration-300 group-hover:translate-x-0.5 group-hover:text-[var(--nv-creative)]">
                        →
                      </span>
                      <span className="absolute inset-x-5 bottom-4 flex items-center gap-2 text-[10px] tracking-[0.08em] text-[var(--nv-text-muted)]">
                        <span className="h-px flex-1 bg-[var(--nv-border-2)]" />
                        从这句开始
                      </span>
                    </button>
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <span className="text-[11px] text-[var(--nv-text-muted)]">也可以直接粘贴整段设定或大纲</span>
                </div>
              </div>
            )}

            {/* 兜底等待态：没有任何流式气泡时（例如被外部触发）也要有反馈 */}
            {loading && !messages.some((m) => m.streaming) && (
              <div className="flex items-end gap-2 justify-start">
                <div className="w-7 h-7 rounded-full bg-[var(--nv-creative)]/15 border border-[var(--nv-creative)]/30 flex items-center justify-center shrink-0 mb-1">
                  <Icon name="bot" size={14} className="text-[var(--nv-creative)]" />
                </div>
                <div className="bg-[var(--nv-surface-2)] backdrop-blur-sm border border-[var(--nv-border-2)] text-[var(--nv-text-muted)] px-4 py-3 rounded-2xl rounded-bl-md text-sm">
                  <span className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse" />
                      <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-150" />
                      <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-300" />
                    </span>
                    <span className="text-[11px]">落笔中…</span>
                  </span>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
        </div>

        {/* 回到最新：上滑读旧内容时也能一键回到底部 */}
        {!atBottom && (
          <button
            onClick={() => scrollToEnd(true)}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 rounded-full border border-[var(--nv-border-3)] bg-[var(--nv-abyss)]/95 px-3 py-1 text-[10px] text-[var(--nv-text-secondary)] shadow-lg backdrop-blur transition-all hover:border-[var(--nv-creative)]/40 hover:text-[var(--nv-creative)]"
            title="回到最新一句"
          >
            <Icon name="arrowDown" size={11} /> 回到最新
            {streaming && <span className="ml-0.5 h-1 w-1 rounded-full bg-[var(--nv-creative)] animate-pulse" />}
          </button>
        )}
      </div>

      {/* ── 输入区：一块能写长句的地方（不是一条输入框） ── */}
      <div className="border-t border-[var(--nv-border-2)] px-4 py-3 shrink-0 bg-[var(--nv-void)]/80 backdrop-blur-sm">
        <div
          className={`rounded-[22px] border transition-all duration-200 ${
            focused
              ? "border-[var(--nv-primary)]/45 bg-[var(--nv-surface-2)] shadow-[0_0_0_4px_var(--nv-primary-soft),0_18px_44px_-30px_rgba(0,0,0,.45)]"
              : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] shadow-[0_12px_36px_-30px_rgba(0,0,0,.4)]"
          }`}
        >
          <div className="flex items-start gap-2 px-3 pt-2.5">
            <span className="mt-0.5 flex shrink-0 items-center gap-1 rounded-md border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[9px] text-[var(--nv-text-tertiary)]">
              <Icon name={STEP_LUCIDE[currentStep]} size={10} className="text-[var(--nv-creative)]" />
              {L[currentStep]}
            </span>
            <textarea
              ref={taRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              disabled={inputDisabled}
              placeholder={
                aiConfigured === false
                  ? "AI 未配置，去设置页填 Key 后开始对话…"
                  : "把你的想法写出来——一个画面、一句台词、一条规矩；也可以粘贴整段设定或大纲"
              }
              className="flex-1 min-w-0 resize-none bg-transparent py-0.5 text-[15px] leading-relaxed text-[var(--nv-text-secondary)] placeholder:text-[var(--nv-text-muted)] focus:outline-none disabled:opacity-40"
            />
          </div>
          <div className="flex items-center gap-2 px-3 pb-2 pt-1">
            {/* 单入口（2026-12-02）：chat/outline 双切换整组删除——探讨只有一个入口 */}
            <span className="hidden sm:inline text-[9px] text-[var(--nv-text-muted)]">
              {draft.length > 0 ? `${draft.length} 字` : "Enter 发送 · Shift+Enter 换行"}
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              {loading && onStop ? (
                <button
                  onClick={onStop}
                  className="flex items-center gap-1 rounded-lg border border-[var(--nv-border-3)] bg-[var(--nv-surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--nv-text-secondary)] transition-all hover:border-[var(--nv-danger)]/40 hover:text-[var(--nv-danger)] active:scale-95"
                  title="停止这次生成（不再继续烧 token，已写的字会留下）"
                >
                  <Icon name="stop" size={11} /> 停止
                </button>
              ) : (
                <button
                  onClick={submit}
                  disabled={!draft.trim() || inputDisabled}
                  className="btn-primary flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                  title="Enter 发送"
                >
                  <Icon name="arrowRight" size={12} /> 发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 一张候选卡：标题 + 三行内的内容 + 展开 + 采纳。整卡可点，状态就地显示。 */
function CardRow({
  card,
  index,
  status,
  hideStep,
  labels,
  onAdopt,
}: {
  card: AdoptCard;
  index: number;
  status?: string;
  /** 与当前步骤相同的卡不再重复挂步骤徽标（三张卡都挂「开篇」纯属噪音） */
  hideStep?: boolean;
  labels?: Record<ExploreStep, string>;
  onAdopt: (card: AdoptCard) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const adopted = card.adopted || status === "adopted";
  const long = card.content.length > 86;

  return (
    <div
      role="button"
      tabIndex={adopted ? -1 : 0}
      aria-disabled={adopted}
      onClick={() => {
        if (!adopted) onAdopt(card);
      }}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !adopted) {
          e.preventDefault();
          onAdopt(card);
        }
      }}
      style={{ animationDelay: `${index * 70}ms` }}
      className={`group w-full text-left p-3 rounded-xl border transition-all duration-200 animate-[nf-card-in_0.35s_var(--ease-out-expo)_both] ${
        adopted
          ? "bg-[var(--nv-success)]/[0.08] border-[var(--nv-success)]/30"
          : "bg-[var(--nv-surface-2)] border-[var(--nv-border-2)] border-l-2 border-l-[var(--nv-creative)]/40 hover:border-[var(--nv-creative)]/35 hover:border-l-[var(--nv-creative)] hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(0,0,0,0.28)] active:scale-[0.99] cursor-pointer"
      }`}
    >
      <div className="flex items-center gap-2 mb-1.5">
        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--nv-creative)]/12 text-[9px] font-bold text-[var(--nv-creative)]">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--nv-text-secondary)]" title={card.title}>
          {card.name ? `${card.name}${card.role ? ` · ${card.role}` : ""}` : card.title}
        </span>
        {!hideStep && (
          <span className="shrink-0 rounded-full border border-[var(--nv-creative)]/20 bg-[var(--nv-creative)]/10 px-1.5 py-0.5 text-[9px] text-[var(--nv-creative)]" title="来源话题，不决定卡片类型">
            来源·{(labels ?? STEP_LABELS)[card.step]}
          </span>
        )}
        {status === "writing" && (
          <span className="text-[9px] bg-[var(--nv-warning)]/20 text-[var(--nv-warning)] px-1.5 py-0.5 rounded-full animate-pulse">
            写入中
          </span>
        )}
        {(adopted || status === "adopted") && (
          <span className="flex items-center gap-0.5 rounded-full bg-[var(--nv-success)]/20 px-1.5 py-0.5 text-[9px] text-[var(--nv-success)]">
            <Icon name="check" size={9} /> 已收下
          </span>
        )}
        {status === "failed" && (
          <span className="text-[9px] bg-[var(--nv-danger)]/20 text-[var(--nv-danger)] px-1.5 py-0.5 rounded-full">
            失败 · 点卡片重试 ↻
          </span>
        )}
        {!adopted && (
          <span className="ml-auto shrink-0 rounded-full border border-[var(--nv-creative)]/30 bg-[var(--nv-creative)]/8 px-1.5 py-0.5 text-[9px] text-[var(--nv-creative)]">
            收下这张 →
          </span>
        )}
      </div>
      {/* 已收下的卡底色变浅，正文若还用 tertiary 就糊成一片——收下之后更该读得清，不是更该看不清 */}
      <p
        className={`text-[11px] leading-relaxed ${
          adopted ? "text-[var(--nv-text-secondary)]" : "text-[var(--nv-text-tertiary)]"
        } ${expanded ? "" : "cx-clamp"}`}
      >
        {card.content}
      </p>
      {long && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          className="mt-1 text-[9px] text-[var(--nv-text-muted)] hover:text-[var(--nv-creative)] transition-colors"
        >
          {expanded ? "收起" : "展开全文"}
        </button>
      )}
    </div>
  );
}

/**
 * 气泡里的轻量排版。
 *
 * 真机证据（2026-11-23）：模型爱写 `**第一副：…**` 和 `### 标题`，
 * 直接当纯文本显示就是满屏星号——读起来像代码，不像人在说话。
 * 这里只认四种最常用的：加粗、行内代码、无序列表、分隔线。
 * 不引第三方 markdown 库：聊天气泡不需要表格和链接，少一层依赖少一个坑。
 */
/**
 * 有卡的回复只留一小段：优先在句末收住，别把半句话切断。
 * 卡才是主体，正文在这里只是「这批卡解决什么」的注释。
 */
function clipText(text: string, limit = 60): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const stop = Math.max(
    cut.lastIndexOf("。"),
    cut.lastIndexOf("！"),
    cut.lastIndexOf("？"),
    cut.lastIndexOf("\n"),
  );
  return `${(stop >= 36 ? cut.slice(0, stop + 1) : cut).trimEnd()}…`;
}

function inlineNodes(text: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith("**")) {
      out.push(
        <strong key={`${keyPrefix}-b${i}`} className="font-semibold text-[var(--nv-text-primary)]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      out.push(
        <code key={`${keyPrefix}-c${i}`} className="rounded bg-[var(--nv-surface-3)] px-1 py-0.5 text-[0.9em]">
          {token.slice(1, -1)}
        </code>,
      );
    }
    last = m.index + token.length;
    i += 1;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function RichText({ text }: { text: string }) {  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-2" />;
        // 旧流式消息可能暂存 Markdown 引用骨架；它不是正文，不能显示成一行行 >。
        if (/^(?:>|&gt;)+$/.test(t)) return null;
        if (/^#{1,6}\s+/.test(t)) {
          return (
            <div key={i} className="mt-1.5 mb-0.5 font-semibold text-[var(--nv-text-primary)]">
              {inlineNodes(t.replace(/^#{1,6}\s+/, ""), `h${i}`)}
            </div>
          );
        }
        if (/^-{3,}$/.test(t)) return <div key={i} className="my-2 h-px bg-[var(--nv-border-2)]" />;
        if (/^[-*+]\s+/.test(t)) {
          return (
            <div key={i} className="flex gap-1.5">
              <span className="mt-[0.6em] h-1 w-1 shrink-0 rounded-full bg-[var(--nv-creative)]/60" />
              <span>{inlineNodes(t.replace(/^[-*+]\s+/, ""), `l${i}`)}</span>
            </div>
          );
        }
        return <div key={i}>{inlineNodes(line, `p${i}`)}</div>;
      })}
    </>
  );
}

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
  mode: "chat" | "outline";
  currentStep: ExploreStep;
  adoptStatus: Record<string, string>;
  aiConfigured: boolean | null;
  onSend: (text: string) => void;
  /** 中断这次生成（真正停上游，不是只停界面） */
  onStop?: () => void;
  onStepChange: (step: ExploreStep) => void;
  onModeChange: (mode: "chat" | "outline") => void;
  onAdoptCard: (card: AdoptCard) => void;
  /** 换一批候选卡（重 roll），可带一句提示词 */
  onReroll: (hint?: string) => void;
  /** 模式专属标签/开场提示（游戏模式用游戏口径，默认小说口径） */
  labels?: Record<ExploreStep, string>;
  prompts?: Record<ExploreStep, string[]>;
  /** 草稿各页各存各的，别把小说的草稿带进游戏 */
  draftKey?: string;
  /** 游戏世界的设定没有大纲模式，藏掉切换按钮 */
  hideModeSwitch?: boolean;
  /** 用户气泡文字色：paper 皮肤主色是墨绿，必须显式反白（CSS 变量会被构建优化掉） */
  userBubbleColor?: string;
}

/** 草稿键：换步骤、切模式都不该把写了一半的话弄丢 */
const DRAFT_KEY = "explore_draft";

export function ChatPanel({
  messages,
  loading,
  streaming = false,
  mode,
  currentStep,
  adoptStatus,
  aiConfigured,
  onSend,
  onStop,
  onStepChange,
  onModeChange,
  onAdoptCard,
  onReroll,
  labels,
  prompts,
  draftKey = DRAFT_KEY,
  hideModeSwitch = false,
  userBubbleColor,
}: Props) {
  const L = labels ?? STEP_LABELS;
  const P = prompts ?? STEP_PROMPTS;
  const chatEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 换一批（重 roll）：展开式提示词输入
  const [rerollOpen, setRerollOpen] = useState(false);
  const rerollInputRef = useRef<HTMLInputElement>(null);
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
      {aiConfigured === false ? (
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
      ) : (
        <div className="px-4 py-1.5 flex items-center gap-2 border-b border-[var(--nv-border-2)] bg-gradient-to-r from-[var(--nv-creative-soft)]/30 via-transparent to-transparent">
          <span className="relative flex h-1.5 w-1.5 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-[var(--nv-creative)] opacity-60 animate-ping" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[var(--nv-creative)]" />
          </span>
          <span className="text-[11px] text-[var(--nv-text-tertiary)] truncate">
            {mode === "outline"
              ? "大纲模式 · 粘贴整篇大纲，AI 自动抽取角色与设定"
              : `正在聊 · ${L[currentStep]} · 说一句就够，AI 会接着往下推，需要时给你几张能直接收下的卡`}
          </span>
        </div>
      )}

      {/* ── 对话列表 ── */}
      <div className="relative flex-1 min-h-0">
        <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto px-4 pt-4 pb-3">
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
                      {isStreamingHere && !msg.content ? (
                        <span className="flex items-center gap-2 text-[var(--nv-text-muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse" />
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-150" />
                            <span className="w-1.5 h-1.5 bg-[var(--nv-creative)] rounded-full animate-pulse delay-300" />
                          </span>
                          <span className="text-[11px]">落笔中…</span>
                        </span>
                      ) : (
                        <div className="whitespace-pre-wrap">
                          <RichText text={msg.content} />
                          {isStreamingHere && <span className="cx-caret" aria-hidden="true" />}
                        </div>
                      )}

                      {/* 候选卡片 */}
                      {msg.cards && msg.cards.length > 0 && (
                        <div className="mt-3 space-y-2">
                          <div className="text-[10px] text-[var(--nv-text-muted)] mb-1 flex items-center gap-1.5">
                            <span className="w-1 h-1 rounded-full bg-[var(--nv-creative)]/60" />
                            收下一张，后面的设定就会围着它长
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
                          <span>正在写 · {msg.content.length} 字</span>
                        ) : typeof msg.ms === "number" ? (
                          <span>
                            {(msg.ms / 1000).toFixed(1)}s
                            {msg.chars ? ` · ${msg.chars} 字` : ""}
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

            {/* 开场引导：只有一句问候时，给他一个「张口就能说」的起点 */}
            {messages.length <= 1 && !loading && aiConfigured !== false && (
              <div className="pl-9 animate-[nf-card-in_0.5s_ease-out_both]">
                <p className="text-[11px] text-[var(--nv-text-tertiary)] mb-2">
                  不用先想好世界观——说一句你脑子里最清楚的画面就行：
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {P[currentStep].slice(0, 3).map((p) => (
                    <button
                      key={p}
                      onClick={() => onSend(p)}
                      disabled={loading}
                      className="text-[11px] px-2.5 py-1 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)] hover:border-[var(--nv-creative)]/40 hover:text-[var(--nv-creative)] transition-all duration-150 active:scale-95 disabled:opacity-50"
                    >
                      {p}
                    </button>
                  ))}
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
          className={`rounded-2xl border transition-all duration-200 ${
            focused
              ? "border-[var(--nv-primary)]/45 bg-[var(--nv-surface-2)] shadow-[0_0_0_3px_var(--nv-primary-soft)]"
              : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]"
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
                  : mode === "outline"
                    ? "粘贴你的大纲，AI 帮你抽取设定…"
                    : "把你的想法写出来——一个画面、一句台词、一条规矩都行（Enter 发送 · Shift+Enter 换行）"
              }
              className="flex-1 min-w-0 resize-none bg-transparent py-0.5 text-sm leading-relaxed text-[var(--nv-text-secondary)] placeholder:text-[var(--nv-text-muted)] focus:outline-none disabled:opacity-40"
            />
          </div>
          <div className="flex items-center gap-2 px-3 pb-2 pt-1">
            {/* 模式切换：游戏世界的设定没有「粘大纲一键抽取」这条路，藏掉避免按了没反应 */}
            {!hideModeSwitch && <div className="flex items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-0.5">
              {(["chat", "outline"] as const).map((m) => {
                const active = mode === m;
                const labels: Record<string, React.ReactNode> = {
                  chat: <Icon name="message" size={12} />,
                  outline: <Icon name="clipboard" size={12} />,
                };
                const titles = { chat: "自由讨论", outline: "大纲" };
                return (
                  <button
                    key={m}
                    onClick={() => onModeChange(m)}
                    title={titles[m]}
                    className={`text-xs px-2 py-1 rounded-md font-medium transition-all duration-200 ${
                      active
                        ? "bg-[var(--nv-surface-3)] text-[var(--nv-text-secondary)] shadow-sm"
                        : "text-[var(--nv-text-muted)] hover:text-[var(--nv-text-primary)] hover:bg-[var(--nv-surface-3)]"
                    } active:scale-95`}
                  >
                    {labels[m]}
                  </button>
                );
              })}
            </div>}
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
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--nv-text-secondary)]">
          {card.title}
        </span>
        {!hideStep && (
          <span className="shrink-0 rounded-full border border-[var(--nv-creative)]/20 bg-[var(--nv-creative)]/10 px-1.5 py-0.5 text-[9px] text-[var(--nv-creative)]">
            {(labels ?? STEP_LABELS)[card.step]}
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
          <span className="ml-auto shrink-0 text-[9px] text-[var(--nv-creative)] opacity-0 transition-opacity group-hover:opacity-100">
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

function RichText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-2" />;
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

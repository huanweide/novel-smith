"use client";

/**
 * 游戏本 · 墨灵管家（2026-12-05）
 *
 * 移植小说模式的 AI 助手，但权限落在游戏本的数据上：
 *   角色卡（改名/删除/改属性/新增）、世界卡（增删改，15 类）、
 *   故事卡、物品/背包、世界名。
 *
 * 两条硬规矩：
 *   ① 墨灵只给提案，不直接改库；每条都要玩家点「采纳」才执行（确定态）。
 *   ② 聊天记录存本机（按游戏本分开），只有点「清空」才没。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { toastError } from "@/components/ui/toast";

interface AssistantOp {
  op: string;
  name?: string;
  newName?: string;
  title?: string;
  content?: string;
  category?: string;
  desc?: string;
  owner?: string;
  role?: string;
  background?: string;
  patch?: Record<string, string>;
  reason?: string;
  /** 前端状态：pending 未处理 / running 执行中 / done 已执行 / error 失败 */
  status?: "pending" | "running" | "done" | "error";
  error?: string;
}

interface Msg {
  id: string;
  role: "user" | "agent";
  content: string;
  ops?: AssistantOp[];
  usage?: { totalTokens: number; promptTokens?: number; completionTokens?: number };
  ms?: number;
}

const STORE_PREFIX = "game_assistant_";
const USAGE_PREFIX = "game_assistant_usage_";

const OP_LABEL: Record<string, string> = {
  rename_character: "改角色名",
  delete_character: "删角色卡",
  update_character: "改角色档案",
  add_character: "加角色卡",
  rename_saga: "改世界名",
  add_world_card: "加世界卡",
  update_world_card: "改世界卡",
  delete_world_card: "删世界卡",
  add_item: "加物品",
  add_story: "加故事卡",
};

const QUICK = [
  "检查人物名录，哪些不是人？",
  "把误建成人物的规则/概念删掉",
  "给背包加一把钥匙",
  "这个世界的名字改一下",
];

function uid() {
  return `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function opHeadline(op: AssistantOp): string {
  switch (op.op) {
    case "rename_character": return `${op.name || "?"} → ${op.newName || "?"}`;
    case "delete_character": return op.name || "?";
    case "update_character": return op.name || "?";
    case "add_character": return `${op.name || "?"}${op.role ? `（${op.role}）` : ""}`;
    case "rename_saga": return op.newName || "?";
    case "add_world_card":
    case "update_world_card":
    case "delete_world_card":
    case "add_story": return op.title || "?";
    case "add_item": return op.name || "?";
    default: return op.op;
  }
}

export function GameAssistantPanel({ sagaId, onChanged }: { sagaId: string; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"chat" | "usage" | "guide">("chat");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState({ total: 0, calls: 0, prompt: 0, completion: 0 });
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`${STORE_PREFIX}${sagaId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setMessages(parsed);
      }
      const u = localStorage.getItem(`${USAGE_PREFIX}${sagaId}`);
      if (u) {
        const parsed = JSON.parse(u);
        setUsage({
          total: Number(parsed.total) || 0,
          calls: Number(parsed.calls) || 0,
          prompt: Number(parsed.prompt) || 0,
          completion: Number(parsed.completion) || 0,
        });
      }
    } catch { /* ignore */ }
  }, [sagaId]);

  useEffect(() => {
    const t = setTimeout(() => {
      try { localStorage.setItem(`${STORE_PREFIX}${sagaId}`, JSON.stringify(messages.slice(-60))); } catch { /* quota */ }
    }, 400);
    return () => clearTimeout(t);
  }, [messages, sagaId]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open, busy]);

  const history = useMemo(
    () => messages.filter((m) => m.content.trim()).slice(-12).map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.content,
    })),
    [messages],
  );

  const send = useCallback(async (text?: string) => {
    const content = (text ?? draft).trim();
    if (!content || busy) return;
    setDraft("");
    setBusy(true);
    const userMsg: Msg = { id: uid(), role: "user", content };
    setMessages((prev) => [...prev, userMsg]);
    const started = Date.now();
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/assistant`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: content, history }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "墨灵没接上话");
      const ms = Date.now() - started;
      const ops: AssistantOp[] = Array.isArray(d.ops) ? d.ops.map((o: any) => ({ ...o, status: "pending" as const })) : [];
      setMessages((prev) => [...prev, {
        id: uid(),
        role: "agent",
        content: String(d.reply || ""),
        ops,
        usage: d.usage,
        ms,
      }]);
      if (d.usage?.totalTokens) {
        setUsage((prev) => {
          const next = {
            total: prev.total + Number(d.usage.totalTokens || 0),
            calls: prev.calls + 1,
            prompt: prev.prompt + Number(d.usage.promptTokens || 0),
            completion: prev.completion + Number(d.usage.completionTokens || 0),
          };
          try { localStorage.setItem(`${USAGE_PREFIX}${sagaId}`, JSON.stringify(next)); } catch { /* ignore */ }
          return next;
        });
      }
    } catch (e: any) {
      toastError(e?.message || "墨灵没接上话");
      setMessages((prev) => [...prev, { id: uid(), role: "agent", content: `出错了：${e?.message || "没接上话"}` }]);
    } finally {
      setBusy(false);
    }
  }, [draft, busy, history, sagaId]);

  const apply = useCallback(async (msgId: string, idx: number) => {
    const msg = messages.find((m) => m.id === msgId);
    const op = msg?.ops?.[idx];
    if (!op || op.status === "running" || op.status === "done") return;
    const setOp = (patch: Partial<AssistantOp>) => {
      setMessages((prev) => prev.map((m) => m.id === msgId
        ? { ...m, ops: m.ops?.map((o, i) => (i === idx ? { ...o, ...patch } : o)) }
        : m));
    };
    setOp({ status: "running", error: undefined });
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/assistant/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "执行失败");
      setOp({ status: "done" });
      onChanged?.();
    } catch (e: any) {
      setOp({ status: "error", error: e?.message || "执行失败" });
    }
  }, [messages, sagaId, onChanged]);

  const clearAll = () => {
    setMessages([]);
    try {
      localStorage.removeItem(`${STORE_PREFIX}${sagaId}`);
      localStorage.removeItem(`${USAGE_PREFIX}${sagaId}`);
    } catch { /* ignore */ }
    setUsage({ total: 0, calls: 0, prompt: 0, completion: 0 });
  };

  return (
    <>
      {/* 入口：右下角悬浮头像。面板打开时收起，避免压在面板上。 */}
      {!open && (
        <button
          onClick={() => setOpen(true)}
          title="墨灵 · 游戏本管家：改角色卡、世界卡、物品与故事"
          className="fixed bottom-5 right-5 z-[75] flex h-12 w-12 items-center justify-center rounded-full border border-[var(--nv-creative)]/45 bg-[var(--nv-surface-1)] shadow-[0_10px_30px_-12px_rgba(0,0,0,.5)] transition-transform hover:-translate-y-0.5 active:scale-95"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]">
            <Icon name="sparkles" size={17} />
          </span>
          <span className="absolute -top-1.5 -right-1 rounded-full bg-[var(--nv-creative)] px-1.5 py-0.5 text-[9px] font-bold text-[var(--nv-abyss)]">
            墨灵
          </span>
        </button>
      )}

      {open && (
        <div className="fixed right-0 top-0 z-[76] flex h-full w-[380px] max-w-[92vw] flex-col border-l border-[var(--nv-border-2)] bg-[var(--nv-abyss)] shadow-[-18px_0_44px_-30px_rgba(0,0,0,.6)]">
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--nv-border-2)] px-4 py-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]">
              <Icon name="sparkles" size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-bold text-[var(--nv-text-primary)]">墨灵 · 游戏本管家</p>
              <p className="text-[10px] text-[var(--nv-text-muted)]">只给提案，你点采纳才动手</p>
            </div>
            <button onClick={() => setOpen(false)} className="rounded p-1 text-[var(--nv-text-muted)] hover:text-[var(--nv-text-primary)]">
              <Icon name="x" size={15} />
            </button>
          </div>

          <div className="flex shrink-0 border-b border-[var(--nv-border-2)] text-[11px]">
            {([
              ["chat", "助手"],
              ["usage", `统计 · ${usage.total} tokens`],
              ["guide", "教程"],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`flex-1 py-1.5 ${tab === k ? "bg-[var(--nv-creative)]/10 font-medium text-[var(--nv-creative)]" : "text-[var(--nv-text-tertiary)]"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "chat" && (
            <>
              <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
                {messages.length === 0 && (
                  <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]/60 p-3">
                    <p className="text-[12px] font-medium text-[var(--nv-text-primary)]">我能改什么</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                      角色卡改名 / 删除误建人物 / 改档案；世界卡增删改；故事卡；背包物品；世界名。
                      每次只给提案，你点「采纳」才执行。
                    </p>
                  </div>
                )}
                {messages.map((m) => (
                  <div key={m.id} className={m.role === "user" ? "text-right" : ""}>
                    <p className={`inline-block max-w-[94%] rounded-xl px-2.5 py-1.5 text-left text-[12px] leading-relaxed ${
                      m.role === "user"
                        ? "bg-[var(--nv-primary)]/12 text-[var(--nv-text-primary)]"
                        : "border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] text-[var(--nv-text-secondary)]"
                    }`}>
                      {m.content}
                    </p>
                    {m.role === "agent" && !!m.ops?.length && (
                      <div className="mt-2 space-y-1.5 text-left">
                        {m.ops.map((op, i) => (
                          <div key={i} className={`rounded-lg border px-2 py-1.5 ${
                            op.status === "done"
                              ? "border-[var(--nv-success)]/35 bg-[var(--nv-success)]/[0.06]"
                              : op.status === "error"
                                ? "border-[var(--nv-danger)]/35 bg-[var(--nv-danger)]/[0.05]"
                                : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]"
                          }`}>
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-[var(--nv-creative)]/12 px-1 py-0.5 text-[9px] text-[var(--nv-creative)]">
                                {OP_LABEL[op.op] || op.op}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--nv-text-primary)]">
                                {opHeadline(op)}
                              </span>
                              {op.status === "done" ? (
                                <span className="text-[9px] text-[var(--nv-success)]">已执行</span>
                              ) : (
                                <button
                                  onClick={() => void apply(m.id, i)}
                                  disabled={op.status === "running"}
                                  className="rounded bg-[var(--nv-creative)]/15 px-1.5 py-0.5 text-[9px] font-medium text-[var(--nv-creative)] disabled:opacity-50"
                                >
                                  {op.status === "running" ? "执行中" : op.status === "error" ? "重试" : "采纳"}
                                </button>
                              )}
                            </div>
                            {op.reason && <p className="mt-1 text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">{op.reason}</p>}
                            {op.error && <p className="mt-1 text-[10px] text-[var(--nv-danger)]">{op.error}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                    {m.role === "agent" && typeof m.ms === "number" && (
                      <p className="mt-1 text-left text-[9px] text-[var(--nv-text-muted)]">
                        {(m.ms / 1000).toFixed(1)}s{m.usage?.totalTokens ? ` · ${m.usage.totalTokens} tokens` : ""}
                      </p>
                    )}
                  </div>
                ))}
                {busy && (
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--nv-text-muted)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--nv-creative)]" />
                    正在翻角色卡与世界卡…
                  </div>
                )}
                <div ref={endRef} />
              </div>

              <div className="shrink-0 border-t border-[var(--nv-border-2)] px-3 py-2">
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {QUICK.map((q) => (
                    <button
                      key={q}
                      onClick={() => void send(q)}
                      disabled={busy}
                      className="rounded-full border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[9px] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-creative)]/45 hover:text-[var(--nv-creative)] disabled:opacity-40"
                    >
                      {q}
                    </button>
                  ))}
                </div>
                <div className="flex items-end gap-1.5">
                  <textarea
                    rows={1}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    placeholder="让墨灵改点什么…（Enter 发送）"
                    className="min-h-[34px] flex-1 resize-none rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-2 py-1.5 text-[12px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/45"
                  />
                  <button
                    onClick={() => void send()}
                    disabled={busy || !draft.trim()}
                    className="rounded-lg bg-[var(--nv-creative)]/15 px-2.5 py-1.5 text-[11px] font-medium text-[var(--nv-creative)] disabled:opacity-40"
                  >
                    发送
                  </button>
                </div>
                <div className="mt-1 flex items-center justify-between text-[9px] text-[var(--nv-text-muted)]">
                  <span>记录存在本机</span>
                  <button onClick={clearAll} className="hover:text-[var(--nv-danger)]">清空记录与统计</button>
                </div>
              </div>
            </>
          )}

          {tab === "usage" && (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[12px]">
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
                <p className="text-[11px] text-[var(--nv-text-tertiary)]">累计消耗</p>
                <p className="mt-1 text-2xl font-bold text-[var(--nv-creative)]">{usage.total.toLocaleString()}</p>
                <p className="text-[10px] text-[var(--nv-text-muted)]">tokens · 共 {usage.calls} 次调用</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-[var(--nv-border-2)] p-2">
                  <p className="text-[10px] text-[var(--nv-text-muted)]">输入</p>
                  <p className="text-sm font-semibold">{usage.prompt.toLocaleString()}</p>
                </div>
                <div className="rounded-lg border border-[var(--nv-border-2)] p-2">
                  <p className="text-[10px] text-[var(--nv-text-muted)]">输出</p>
                  <p className="text-sm font-semibold">{usage.completion.toLocaleString()}</p>
                </div>
              </div>
              <p className="text-[10px] leading-relaxed text-[var(--nv-text-muted)]">
                统计按本机保存，换设备不累计。每次调用把输入（角色/世界卡摘要 + 对话）与输出一起计入。
              </p>
            </div>
          )}

          {tab === "guide" && (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[12px] leading-relaxed text-[var(--nv-text-secondary)]">
              <p className="text-[13px] font-bold text-[var(--nv-text-primary)]">墨灵能做什么</p>
              <ul className="list-disc space-y-1 pl-4 text-[11px]">
                <li>改角色名；把被误建成人物的规则/地点直接删掉。</li>
                <li>改角色档案里的身份、称号、背景、性格。</li>
                <li>增、删、改世界卡（只能归 15 类）。</li>
                <li>加故事卡与因果故事。</li>
                <li>往背包里加物品（例：一把钥匙）。</li>
                <li>改这个世界名。</li>
              </ul>
              <p className="text-[13px] font-bold text-[var(--nv-text-primary)]">怎么保证不乱改</p>
              <p className="text-[11px]">
                墨灵只出提案，每条都写着要改谁、为什么。你点「采纳」才会真正执行；
                不点就一直不动。执行结果会立刻刷新到左侧面板。
              </p>
              <p className="text-[13px] font-bold text-[var(--nv-text-primary)]">聊天记录</p>
              <p className="text-[11px]">
                记录与 token 统计都存在本机，切章、切工作台、刷新都不会丢；只有点「清空记录与统计」才会清掉。
              </p>
            </div>
          )}
        </div>
      )}
    </>
  );
}

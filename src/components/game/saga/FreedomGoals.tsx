"use client";

/**
 * 「自」里的自由目标（2026-12-06）。
 *
 * 后端与提示词早就支持 goals，但游戏界面没有入口，玩家只能让目标永远躺在存档里。
 * 这里直接读写同一个 /extensions 接口：不消耗回合、不替玩家行动；
 * 目标只作为后续剧情的方向参考，不是强制主线，完成与否由玩家说了算。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerGoal } from "@/core/game/types";

interface ExtensionsResponse {
  ok?: boolean;
  error?: string;
  extensions?: {
    goals?: PlayerGoal[];
  };
}

interface Props {
  sessionId: string | null;
  /** 回合变化后重读：目标可能在别的面板或另一个会话里被改过。 */
  round: number;
  disabled?: boolean;
  onAct?: (text: string) => void;
}

export function FreedomGoals({ sessionId, round, disabled, onAct }: Props) {
  const [goals, setGoals] = useState<PlayerGoal[]>([]);
  const [text, setText] = useState("");
  const [openDone, setOpenDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 切章/连续回合会并发多个读取；只允许最后一次请求、当前会话回写界面。 */
  const requestSeq = useRef(0);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (!sessionId) {
      setGoals([]);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/game/extensions?sessionId=${encodeURIComponent(sessionId)}`);
      const data: ExtensionsResponse = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "读取目标失败");
      if (seq !== requestSeq.current || sessionRef.current !== sessionId) return;
      setGoals(Array.isArray(data.extensions?.goals) ? data.extensions!.goals! : []);
      setError(null);
    } catch (e) {
      if (seq !== requestSeq.current || sessionRef.current !== sessionId) return;
      setError(e instanceof Error ? e.message : "读取目标失败");
    } finally {
      if (seq === requestSeq.current && sessionRef.current === sessionId) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
    return () => { requestSeq.current += 1; };
  }, [load, round]);

  const post = async (op: "addGoal" | "toggleGoal" | "removeGoal", body: Record<string, unknown>) => {
    if (!sessionId || busy || disabled) return null;
    const seq = ++requestSeq.current;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/game/extensions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, op, ...body }),
      });
      const data: ExtensionsResponse = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "目标没有保存");
      if (seq === requestSeq.current && sessionRef.current === sessionId) {
        setGoals(Array.isArray(data.extensions?.goals) ? data.extensions!.goals! : []);
      }
      return data.extensions?.goals || [];
    } catch (e) {
      if (seq === requestSeq.current && sessionRef.current === sessionId) {
        setError(e instanceof Error ? e.message : "目标没有保存");
      }
      return null;
    } finally {
      if (seq === requestSeq.current && sessionRef.current === sessionId) setBusy(false);
    }
  };

  const add = async () => {
    const value = text.trim();
    if (!value) {
      setError("先写下你想去的方向，例如：查清沈家旧案。");
      return;
    }
    const next = await post("addGoal", { text: value });
    if (next) setText("");
  };

  const active = goals.filter((g) => !g.done);
  const done = goals.filter((g) => g.done);

  if (!sessionId) return null;

  return (
    <section className="nv-freedom-goals">
      <div className="nv-freedom-goals-h">
        <span>想去的方向</span>
        <em>{active.length} 个在追</em>
      </div>
      <p className="nv-hint">只作后续剧情的方向，不是必须完成的任务；怎么走仍由你决定。</p>
      {disabled && <p className="nv-hint">本章已收束或尚在准备，目标暂不可改、不可推进；进入下一章后会继续跟着你。</p>}

      {loading && goals.length === 0 && <p className="nv-empty">正在翻你的目标…</p>}
      {error && <p className="nv-freedom-error">{error}</p>}

      {active.length === 0 ? (
        <p className="nv-empty">还没有目标。可以立一个，也可以不立——只想看看眼前会发生什么，同样能玩。</p>
      ) : (
        <div className="nv-freedom-goal-list">
          {active.map((goal) => (
            <div className="nv-freedom-goal" key={goal.id}>
              <button
                type="button"
                className="nv-freedom-check"
                disabled={busy || disabled}
                onClick={() => void post("toggleGoal", { id: goal.id, done: true })}
                title="标记为已达成"
                aria-label={`完成目标：${goal.text}`}
              >
                ○
              </button>
              <span className="nv-freedom-goal-text">{goal.text}</span>
              {onAct && (
                <button
                  type="button"
                  className="nv-freedom-goal-act"
                  disabled={disabled}
                  onClick={() => onAct(`我想朝着“${goal.text}”推进一步。请按当前处境给出一个可以执行的下一步；若暂时没有线索，就先演我打听、查访或准备的过程，不要凭空让目标完成。`)}
                  title="把这个目标变成下一步行动"
                >
                  推进
                </button>
              )}
              <button
                type="button"
                className="nv-freedom-goal-del"
                disabled={busy || disabled}
                onClick={() => void post("removeGoal", { id: goal.id })}
                title="删除目标"
                aria-label={`删除目标：${goal.text}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="nv-freedom-goal-add">
        <input
          className="nv-input"
          value={text}
          maxLength={200}
          placeholder="例：查清沈家旧案 / 成为剑阵宗师"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void add();
          }}
        />
        <button type="button" disabled={busy || disabled} onClick={() => void add()}>
          立下
        </button>
      </div>

      {done.length > 0 && (
        <>
          <button type="button" className="nv-wb-done" onClick={() => setOpenDone((v) => !v)}>
            {openDone ? "收起已达成" : `已达成 ${done.length} 个 · 展开`}
          </button>
          {openDone && done.map((goal) => (
            <div className="nv-freedom-goal done" key={goal.id}>
              <button
                type="button"
                className="nv-freedom-check"
                disabled={busy || disabled}
                onClick={() => void post("toggleGoal", { id: goal.id, done: false })}
                title="恢复为进行中"
              >
                ✓
              </button>
              <span className="nv-freedom-goal-text">{goal.text}</span>
              <button
                type="button"
                className="nv-freedom-goal-del"
                disabled={busy || disabled}
                onClick={() => void post("removeGoal", { id: goal.id })}
                title="删除目标"
                aria-label={`删除目标：${goal.text}`}
              >
                ×
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

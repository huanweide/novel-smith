"use client";

/**
 * 战斗 / 切磋舞台（2026-12-05）
 *
 * 把正文里的一场战斗单独封装成一个可看的模块：
 * 左右两排参与者头像 + 体力条，中间一轮一轮的 LLM 推演正文，粒子与轻音效。
 * 它不改变战斗规则——招式、物品、意外、体力变化仍然是正文推演，
 * 只是把「这一场」从正文流里拿出来，让玩家看得爽、回看得见。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import type { BattleRecord } from "@/core/game/battle-types";

const SPARK_COLORS = ["#E4B863", "#D96C5F", "#6FB3D2", "#F1E2C2", "#9B7BD6"];

function avatarUrl(sagaId: string, name: string, v: number): string {
  return `/api/game/saga/${sagaId}/characters/avatar?name=${encodeURIComponent(name)}&v=${v}`;
}

function playHitSound() {
  try {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(150, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(55, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.045, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    setTimeout(() => ctx.close().catch(() => null), 350);
  } catch {
    /* 浏览器不允许自动播放就算了 */
  }
}

function HpBar({ value, max }: { value: number; max: number }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--nv-surface-2)]">
      <div
        className="h-full rounded-full transition-[width] duration-500"
        style={{
          width: `${pct}%`,
          background: pct <= 25 ? "var(--nv-danger)" : pct <= 50 ? "var(--nv-warning, #d9a441)" : "var(--nv-primary)",
        }}
      />
    </div>
  );
}

function SideColumn({
  sagaId, battle, side, version,
}: {
  sagaId: string;
  battle: BattleRecord;
  side: "left" | "right";
  version: number;
}) {
  const names = side === "left" ? battle.left : battle.right;
  const alive = names.filter((n) => (battle.hp[n] ?? 0) > 0);
  const fallen = names.length - alive.length;
  return (
    <div className={`flex w-36 shrink-0 flex-col gap-3 ${side === "right" ? "items-end" : "items-start"}`}>
      <div className="text-[10px] tracking-[0.2em] text-[var(--nv-text-tertiary)]">
        {side === "left" ? "此 方" : "对 方"}
      </div>
      {alive.map((name) => {
        const hp = battle.hp[name] ?? 0;
        const max = battle.maxHp[name] ?? 100;
        return (
          <div key={name} className="w-full rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-abyss)] p-2">
            <div className="mx-auto mb-1.5 h-14 w-14 overflow-hidden rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={avatarUrl(sagaId, name, version)}
                alt={name}
                className="h-full w-full object-cover"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
              />
            </div>
            <div className="truncate text-center text-[11px] font-medium text-[var(--nv-text-primary)]">{name}</div>
            <div className="mt-1 flex items-center justify-between text-[9px] text-[var(--nv-text-tertiary)]">
              <span>体力</span><span>{hp}/{max}</span>
            </div>
            <div className="mt-1"><HpBar value={hp} max={max} /></div>
          </div>
        );
      })}
      {fallen > 0 && <div className="text-[9px] text-[var(--nv-text-tertiary)]">已退场 {fallen} 人</div>}
    </div>
  );
}

export function BattleStage({
  sagaId, battle: initial, onClose, onFinished,
}: {
  sagaId: string;
  battle: BattleRecord;
  onClose: () => void;
  onFinished?: (b: BattleRecord) => void;
}) {
  const [battle, setBattle] = useState<BattleRecord>(initial);
  const battleRef = useRef(initial);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const [sound, setSound] = useState(true);
  const [burst, setBurst] = useState(0);
  const [error, setError] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  const apply = useCallback((b: BattleRecord) => {
    battleRef.current = b;
    setBattle(b);
  }, []);

  const doTurn = useCallback(async () => {
    const current = battleRef.current;
    if (busyRef.current || current.status !== "active") return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/game/battle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "turn", sagaId, battleId: current.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.battle) throw new Error(d.error || "推演失败");
      apply(d.battle as BattleRecord);
      setBurst((n) => n + 1);
      if (sound) playHitSound();
      if ((d.battle as BattleRecord).status !== "active") {
        setAuto(false);
        onFinished?.(d.battle as BattleRecord);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "推演失败");
      setAuto(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [sagaId, sound, apply, onFinished]);

  useEffect(() => {
    if (!auto || battle.status !== "active") return;
    const timer = setInterval(() => { void doTurn(); }, 2600);
    return () => clearInterval(timer);
  }, [auto, battle.status, doTurn]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [battle.rounds.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (battleRef.current.status === "active") void stopAndClose(); else onClose(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  const stopAndClose = async () => {
    const current = battleRef.current;
    if (current.status !== "active") { onClose(); return; }
    try {
      const res = await fetch("/api/game/battle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", sagaId, battleId: current.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (d.battle) { apply(d.battle as BattleRecord); onFinished?.(d.battle as BattleRecord); }
    } catch { /* 退出不阻塞 */ }
    onClose();
  };

  const particles = Array.from({ length: 26 }, (_, i) => {
    const angle = (i / 26) * Math.PI * 2;
    const dist = 60 + ((i * 37) % 90);
    return {
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist - 30,
      color: SPARK_COLORS[i % SPARK_COLORS.length],
      delay: (i % 6) * 18,
      size: 3 + (i % 4),
    };
  });

  return (
    <div className="fixed inset-0 z-[130] flex flex-col bg-[var(--nv-void)]/96 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="战斗或切磋">
      <style>{`
        @keyframes battle-spark {
          0% { transform: translate(0,0) scale(1); opacity: 1; }
          100% { transform: translate(var(--dx), var(--dy)) scale(0); opacity: 0; }
        }
        .battle-spark { animation: battle-spark .7s ease-out forwards; }
      `}</style>

      {/* 顶部 */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--nv-border-2)] px-5 py-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--nv-text-primary)]">
            <Icon name="zap" size={15} className="text-[var(--nv-gold)]" />
            {battle.title}
            <span className="rounded-full border border-[var(--nv-border-2)] px-2 py-0.5 text-[10px] font-normal text-[var(--nv-text-tertiary)]">
              {battle.mode === "spar" ? "切磋" : "战斗"} · 第 {battle.rounds.length} 轮
            </span>
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSound((s) => !s)}
            className="rounded-lg px-2 py-1 text-[10px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
            title={sound ? "关闭战斗音效" : "开启战斗音效"}
          >
            {sound ? "音效 · 开" : "音效 · 关"}
          </button>
          <button onClick={() => void stopAndClose()} aria-label="退出战斗" className="rounded-lg p-1.5 text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]">
            <Icon name="x" size={18} />
          </button>
        </div>
      </div>

      {/* 舞台 */}
      <div className="relative flex min-h-0 flex-1 items-stretch gap-3 overflow-hidden px-3 py-3">
        <SideColumn sagaId={sagaId} battle={battle} side="left" version={battle.updatedAt} />

        {/* 中栏：本轮交锋正文 */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-abyss)]">
          <div ref={logRef} className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {battle.rounds.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <div className="mb-2 text-2xl">⚔️</div>
                <p className="text-xs leading-relaxed text-[var(--nv-text-tertiary)]">
                  双方已经站定。点「交锋一轮」，让这一场按小说的方式打起来。
                </p>
              </div>
            )}
            {battle.rounds.map((r) => (
              <div key={r.index} className="space-y-2">
                <div className="text-[10px] tracking-[0.2em] text-[var(--nv-text-tertiary)]">第 {r.index} 轮</div>
                <div className="space-y-2 text-[13px] leading-[1.9] text-[var(--nv-text-secondary)]">
                  {r.narration.split(/\n+/).filter(Boolean).map((p, i) => (
                    <p key={i} className="indent-6">{p}</p>
                  ))}
                </div>
                {r.moves.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {r.moves.map((m, i) => (
                      <span key={i} className={`rounded-md border px-2 py-0.5 text-[10px] ${m.side === "left" ? "border-[var(--nv-primary)]/30 text-[var(--nv-primary)]" : "border-danger/30 text-danger"}`}>
                        {m.actor} · {m.move}{typeof m.damage === "number" && m.damage > 0 ? ` -${m.damage}` : ""}
                      </span>
                    ))}
                  </div>
                )}
                {!!r.events?.length && (
                  <div className="rounded-lg border-l-2 border-[var(--nv-border-3)] pl-2 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                    {r.events.map((e, i) => <div key={i}>· {e}</div>)}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* 粒子爆发 */}
          {burst > 0 && (
            <div key={burst} className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
              {particles.map((p, i) => (
                <span
                  key={i}
                  className="battle-spark absolute rounded-full"
                  style={{
                    width: p.size, height: p.size, backgroundColor: p.color,
                    ["--dx" as any]: `${p.dx}px`, ["--dy" as any]: `${p.dy}px`,
                    animationDelay: `${p.delay}ms`,
                  }}
                />
              ))}
            </div>
          )}

          {error && <div className="border-t border-danger/30 bg-danger/10 px-4 py-2 text-[11px] text-danger">{error}</div>}

          {/* 结果 */}
          {battle.status !== "active" && (
            <div className="border-t border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-2 text-center text-xs text-[var(--nv-text-secondary)]">
              {battle.status === "exited" ? "已停手" : "战斗结束"}：{battle.result || "未分胜负"}
            </div>
          )}
        </div>

        <SideColumn sagaId={sagaId} battle={battle} side="right" version={battle.updatedAt} />
      </div>

      {/* 底部控制 */}
      <div className="flex shrink-0 items-center justify-center gap-2 border-t border-[var(--nv-border-2)] px-5 py-3">
        {battle.status === "active" ? (
          <>
            <button
              onClick={() => void doTurn()}
              disabled={busy || auto}
              className="btn-primary rounded-xl px-5 py-2 text-xs font-medium disabled:opacity-40"
            >
              {busy ? "推演中…" : "交锋一轮"}
            </button>
            <button
              onClick={() => setAuto((a) => !a)}
              className={`rounded-xl border px-4 py-2 text-xs ${auto ? "border-[var(--nv-primary)] text-[var(--nv-primary)]" : "border-[var(--nv-border-2)] text-[var(--nv-text-secondary)]"}`}
            >
              {auto ? "自动交锋 · 开" : "自动交锋"}
            </button>
            <button
              onClick={() => void stopAndClose()}
              className="rounded-xl border border-[var(--nv-border-2)] px-4 py-2 text-xs text-[var(--nv-text-tertiary)]"
            >
              停手退出
            </button>
          </>
        ) : (
          <button onClick={onClose} className="btn-primary rounded-xl px-5 py-2 text-xs font-medium">收起，回到正文</button>
        )}
      </div>
    </div>
  );
}

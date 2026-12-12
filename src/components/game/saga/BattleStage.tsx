"use client";

/**
 * 战斗 / 切磋舞台（2026-12-05）
 *
 * 把正文里的一场战斗单独封装成一个可看的模块：
 * 左右两排参与者头像 + 体力条，中间一轮一轮的 LLM 推演正文，粒子与轻音效。
 * 它不改变战斗规则——招式、物品、意外、体力变化仍然是正文推演，
 * 只是把「这一场」从正文流里拿出来，让玩家看得爽、回看得见。
 *
 * 视觉触发判据（2026-12-05 优化）：
 *   tier = critical_success → 金色暴击、重震、大量火花、伤害数字放大
 *   tier = success          → 普通命中、一道刀光、少量火花
 *   tier = partial          → 灰色"勉强"，轻震，火花很少
 *   tier = fail             → 未命中，攻击方前冲落空、防御方侧闪
 *   tier = critical_fail    → 红色破绽，攻击方踉跄、屏幕反向轻震
 * 方向由 moves.side 决定：左方出手 → 左头像前冲、右侧受击、刀光向右。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { gameAudio } from "@/components/game/saga/game-audio";
import type { BattleMove, BattleRecord, BattleSide } from "@/core/game/battle-types";

const SPARK_COLORS = ["#E4B863", "#D96C5F", "#6FB3D2", "#F1E2C2", "#9B7BD6"];

type Tier = NonNullable<BattleMove["tier"]>;

const TIER_META: Record<Tier, { label: string; color: string; rank: number; heavy: boolean }> = {
  critical_success: { label: "大成功", color: "#E4B863", rank: 6, heavy: true },
  success: { label: "命中", color: "#6FB3D2", rank: 5, heavy: false },
  partial: { label: "勉强", color: "#A9A18F", rank: 4, heavy: false },
  fail: { label: "未命中", color: "#8A8478", rank: 3, heavy: false },
  critical_fail: { label: "破绽", color: "#D96C5F", rank: 2, heavy: true },
};

function avatarUrl(sagaId: string, name: string, v: number): string {
  return `/api/game/saga/${sagaId}/characters/avatar?name=${encodeURIComponent(name)}&v=${v}`;
}

function playHitSound(intensity: number) {
  // 统一走游戏音频引擎：剑刃破空 + 金属相击 + 低频冲击，音量比 BGM 大
  if (typeof window !== "undefined") gameAudio.clash(intensity);
}

function HpBar({ value, max, danger }: { value: number; max: number; danger?: boolean }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div className="battle-hp-track">
      <div
        className={`battle-hp-fill ${danger ? "danger" : ""}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function ParticleBurst({ heavy, tier }: { heavy: boolean; tier: Tier }) {
  const count = heavy ? 40 : 22;
  const colors = tier === "critical_fail"
    ? ["#D96C5F", "#8A2E28", "#E4B863"]
    : tier === "critical_success"
      ? ["#E4B863", "#F1E2C2", "#D96C5F", "#FFE9A8"]
      : SPARK_COLORS;
  return (
    <div className="battle-particles" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.12;
        const dist = (heavy ? 90 : 52) + ((i * 37) % (heavy ? 120 : 70));
        return (
          <span
            key={i}
            className="battle-spark-dot"
            style={{
              width: 3 + (i % 4),
              height: 3 + (i % 4),
              backgroundColor: colors[i % colors.length],
              ["--dx" as any]: `${Math.cos(angle) * dist}px`,
              ["--dy" as any]: `${Math.sin(angle) * dist - 20}px`,
              animationDelay: `${(i % 7) * 14}ms`,
            }}
          />
        );
      })}
    </div>
  );
}

function FighterCard({
  sagaId, name, hp, max, side, version, fxKey, attacking, hit, stumble, lowMove,
}: {
  sagaId: string;
  name: string;
  hp: number;
  max: number;
  side: BattleSide;
  version: number;
  fxKey: number;
  attacking: boolean;
  hit: boolean;
  stumble: boolean;
  lowMove?: string;
}) {
  const pct = max > 0 ? hp / max : 0;
  return (
    <div className={`battle-fighter ${side}`}>
      <div
        key={`${fxKey}-${attacking}-${hit}-${stumble}`}
        className={`battle-motion ${attacking ? "attacking" : ""} ${hit ? "is-hit" : ""} ${stumble ? "is-stumble" : ""}`}
      >
        <div className={`battle-portrait ${pct <= 0.25 ? "is-low" : ""}`}>
          <span className="battle-portrait-initial">{name.slice(0, 1)}</span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarUrl(sagaId, name, version)}
            alt={name}
            className="battle-portrait-img"
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
          />
          <span className="battle-side-aura" aria-hidden="true" />
        </div>
      </div>
      <div className="battle-name">{name}</div>
      {lowMove && <div className="battle-move-pill">{lowMove}</div>}
      <div className="battle-hp-row">
        <HpBar value={hp} max={max} danger={pct <= 0.25} />
        <span className="battle-hp-num">{hp}<i>/{max}</i></span>
      </div>
    </div>
  );
}

export function BattleStage({
  sagaId, battle: initial, onClose, onFinished, inline,
}: {
  sagaId: string;
  battle: BattleRecord;
  onClose: () => void;
  onFinished?: (b: BattleRecord) => void;
  /** 直接嵌在正文里（2026-12-05 用户令），而不是铺满全屏 */
  inline?: boolean;
}) {
  const [battle, setBattle] = useState<BattleRecord>(initial);
  const battleRef = useRef(initial);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  // 战斗一旦开始就自动推演（用户令：过程中不需要玩家一轮轮点）
  const [auto, setAuto] = useState(true);
  const [sound, setSound] = useState(true);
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
      const next = d.battle as BattleRecord;
      apply(next);
      const latest = next.rounds[next.rounds.length - 1];
      const maxDmg = Math.max(0, ...(latest?.moves || []).map((m) => m.damage || 0));
      if (sound) playHitSound(maxDmg / 30);
      if (next.status !== "active") {
        setAuto(false);
        onFinished?.(next);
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

  /**
   * 停手（2026-12-05 用户令）：
   * 点「停手退出」不能立刻关窗——先让后端把「收手」这一轮推演完、写进战后上下文，
   * 推演期间按钮锁死；写完后停在这一轮正文，玩家看完自己点「收起，回到正文」。
   * 中途按 X 也不放行：战斗没收束，正文不能继续。
   */
  const [stopping, setStopping] = useState(false);
  const stopAndClose = useCallback(async () => {
    const current = battleRef.current;
    if (current.status !== "active") { onClose(); return; }
    if (stopping) return;
    setStopping(true);
    setError("");
    try {
      const res = await fetch("/api/game/battle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", sagaId, battleId: current.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (d.battle) { apply(d.battle as BattleRecord); onFinished?.(d.battle as BattleRecord); }
      if (d.warned) setError("收手推演失败，已按「双方停手」收束；战斗过程仍保留在记录里。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "停手推演失败，请再试一次");
    } finally {
      setStopping(false);
    }
  }, [sagaId, apply, onFinished, onClose, stopping]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (battleRef.current.status === "active") void stopAndClose(); else onClose(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, stopAndClose]);

  const latest = battle.rounds[battle.rounds.length - 1];
  const hasClash = !!latest && latest.moves.length > 0;
  const fx = useMemo(() => {
    const moves = latest?.moves || [];
    const leftDmg = moves.filter((m) => m.side === "left").reduce((s, m) => s + (m.damage || 0), 0);
    const rightDmg = moves.filter((m) => m.side === "right").reduce((s, m) => s + (m.damage || 0), 0);
    const maxDmg = Math.max(leftDmg, rightDmg);
    const tiers = moves.map((m) => m.tier).filter(Boolean) as Tier[];
    const maxTier: Tier = tiers.length
      ? tiers.slice().sort((a, b) => TIER_META[b].rank - TIER_META[a].rank)[0]
      : maxDmg >= 20 ? "critical_success" : maxDmg >= 8 ? "success" : maxDmg > 0 ? "partial" : "fail";
    const attackLeft = moves.some((m) => m.side === "left");
    const attackRight = moves.some((m) => m.side === "right");
    const hitLeft = rightDmg > 0;
    const hitRight = leftDmg > 0;
    const stumbleLeft = moves.some((m) => m.side === "left" && m.tier === "critical_fail");
    const stumbleRight = moves.some((m) => m.side === "right" && m.tier === "critical_fail");
    return {
      leftDmg, rightDmg, maxDmg, maxTier, attackLeft, attackRight, hitLeft, hitRight, stumbleLeft, stumbleRight,
      heavy: TIER_META[maxTier].heavy || maxDmg >= 20,
    };
  }, [latest]);

  const teamPct = (side: BattleSide) => {
    const names = side === "left" ? battle.left : battle.right;
    const hp = names.reduce((s, n) => s + (battle.hp[n] || 0), 0);
    const max = names.reduce((s, n) => s + (battle.maxHp[n] || 100), 0);
    return max > 0 ? Math.round((hp / max) * 100) : 0;
  };

  const alive = (side: BattleSide) => (side === "left" ? battle.left : battle.right).filter((n) => (battle.hp[n] || 0) > 0);
  const fallen = (side: BattleSide) => (side === "left" ? battle.left : battle.right).length - alive(side).length;
  const latestMoveOf = (name: string) => latest?.moves.find((m) => m.actor === name)?.move;

  return (
    <div
      className={`battle-stage${inline ? " battle-inline" : ""}`}
      role={inline ? "region" : "dialog"}
      aria-modal={inline ? undefined : true}
      aria-label="战斗或切磋"
    >
      <style>{`
        .battle-stage { position: fixed; inset: 0; z-index: 130; display: flex; flex-direction: column;
          background:
            radial-gradient(ellipse at 20% 20%, color-mix(in oklch, #D96C5F 14%, transparent), transparent 55%),
            radial-gradient(ellipse at 80% 20%, color-mix(in oklch, #6FB3D2 14%, transparent), transparent 55%),
            linear-gradient(180deg, #12151c 0%, #0b0e14 70%, #07090d 100%);
          color: #efe7d6; overflow: hidden; }
        .battle-inline { position: relative; inset: auto; z-index: 1; height: 540px; max-height: 72vh;
          margin: 14px 0 6px; border-radius: 14px; border: 1px solid rgba(228,184,99,.28); box-shadow: 0 18px 50px -24px rgba(0,0,0,.55); }
        .battle-stage::before { content:""; position:absolute; inset:0; pointer-events:none; opacity:.16;
          background-image: repeating-linear-gradient(0deg, transparent 0 3px, rgba(255,255,255,.05) 3px 4px); }
        .battle-head { position:relative; z-index:2; display:flex; align-items:center; justify-content:space-between;
          padding: 12px 20px; border-bottom: 1px solid rgba(228,184,99,.18); }
        .battle-title { display:flex; align-items:center; gap:8px; font-family: var(--zm-kai, serif); font-size:15px; letter-spacing:.06em; }
        .battle-badge { border:1px solid rgba(239,231,214,.22); border-radius:999px; padding:2px 8px; font-size:10px; color:#b8ad97; }
        .battle-head-actions { display:flex; align-items:center; gap:8px; }
        .battle-ghost-btn { border:0; background:transparent; color:#a99f8c; font-size:10px; cursor:pointer; padding:4px 6px; }
        .battle-ghost-btn:hover { color:#efe7d6; }
        .battle-arena { position:relative; z-index:2; display:grid; grid-template-columns: minmax(110px,1fr) minmax(120px,1.1fr) minmax(110px,1fr);
          align-items:center; gap:8px; padding: 10px 22px 4px; min-height: 0; }
        .battle-side { display:flex; flex-direction:column; align-items:center; gap:8px; min-width:0; max-height:180px; overflow-y:auto; scrollbar-width:none; }
        .battle-side::-webkit-scrollbar { display:none; }
        .battle-side-label { font-size:9px; letter-spacing:.24em; color:#8b8270; }
        .battle-side.right { align-items:center; }
        .battle-fighter { display:flex; flex-direction:column; align-items:center; gap:5px; width:100%; max-width:150px; }
        .battle-motion { position:relative; }
        .battle-motion.attacking.left { animation: b-lunge-r .55s cubic-bezier(.2,.7,.3,1); }
        .battle-motion.attacking.right { animation: b-lunge-l .55s cubic-bezier(.2,.7,.3,1); }
        .battle-motion.is-hit { animation: b-hit .5s ease-out; }
        .battle-motion.is-stumble { animation: b-stumble .55s ease-out; }
        .battle-portrait { position:relative; width:74px; height:74px; border-radius:50%; overflow:hidden;
          border:1px solid rgba(239,231,214,.24); background:#1b2029;
          box-shadow: 0 0 0 3px rgba(0,0,0,.28), 0 10px 30px rgba(0,0,0,.45); }
        .battle-fighter.left .battle-portrait { box-shadow: 0 0 0 3px rgba(217,108,95,.15), 0 0 26px rgba(217,108,95,.35), 0 10px 30px rgba(0,0,0,.45); }
        .battle-fighter.right .battle-portrait { box-shadow: 0 0 0 3px rgba(111,179,210,.15), 0 0 26px rgba(111,179,210,.35), 0 10px 30px rgba(0,0,0,.45); }
        .battle-portrait.is-low { border-color: rgba(217,108,95,.75); animation: b-low 1.1s ease-in-out infinite; }
        .battle-portrait-initial { position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
          font-family: var(--zm-kai, serif); font-size:28px; color:#8e8574; }
        .battle-portrait-img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
        .battle-side-aura { position:absolute; inset:-6px; border-radius:50%; pointer-events:none;
          background: radial-gradient(circle, color-mix(in oklch, #E4B863 30%, transparent), transparent 68%);
          opacity:.0; transition: opacity .2s; }
        .battle-motion.attacking .battle-side-aura { opacity:.9; }
        .battle-name { max-width:138px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
          font-family: var(--zm-kai, serif); font-size:12.5px; letter-spacing:.04em; }
        .battle-move-pill { max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
          border:1px solid rgba(228,184,99,.35); background:rgba(228,184,99,.08); color:#e4b863;
          border-radius:6px; padding:1px 7px; font-size:9.5px; }
        .battle-hp-row { display:flex; align-items:center; gap:5px; width:100%; max-width:138px; }
        .battle-hp-track { flex:1; height:5px; border-radius:999px; background:rgba(255,255,255,.09); overflow:hidden; }
        .battle-hp-fill { height:100%; border-radius:999px; background: linear-gradient(90deg,#C9A45B,#E4B863); transition: width .5s ease; }
        .battle-hp-fill.danger { background: linear-gradient(90deg,#9E3B32,#D96C5F); }
        .battle-hp-num { font-size:9px; color:#a99f8c; font-variant-numeric: tabular-nums; }
        .battle-hp-num i { font-style:normal; opacity:.55; }
        .battle-center { position:relative; height:190px; display:flex; align-items:center; justify-content:center; }
        .battle-clash-core { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; }
        .battle-clash-core::before { content:""; position:absolute; width:1px; height:74%;
          background: linear-gradient(180deg, transparent, rgba(228,184,99,.4), transparent); }
        .battle-clash-core::after { content:""; position:absolute; width:68%; height:1px;
          background: linear-gradient(90deg, transparent, rgba(239,231,214,.16), transparent); }
        .battle-clash-vs { position:relative; z-index:1; font-family: var(--zm-kai, serif); font-size:28px; letter-spacing:.18em;
          color:rgba(239,231,214,.28); text-shadow: 0 0 22px rgba(228,184,99,.2); }
        .battle-clash-meta { position:relative; z-index:1; font-size:11px; letter-spacing:.1em; opacity:.95;
          border:1px solid; border-radius:999px; padding:2px 10px; background:rgba(0,0,0,.22); }
        .battle-impact { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; }
        .battle-ring { position:absolute; width:120px; height:120px; border-radius:50%;
          border:2px solid rgba(228,184,99,.6); animation: b-ring .95s ease-out forwards; }
        .battle-impact.heavy .battle-ring { border-color:rgba(228,184,99,.9); box-shadow:0 0 40px rgba(228,184,99,.55); }
        .battle-slash { position:absolute; height:2px; width:170px; border-radius:2px; filter: blur(.2px);
          background: linear-gradient(90deg, transparent, #F1E2C2, transparent); animation: b-slash .7s ease-out forwards; }
        .battle-slash.from-left { transform: rotate(-18deg); }
        .battle-slash.from-right { transform: rotate(18deg); }
        .battle-tier { position:absolute; top:-2px; font-family: var(--zm-kai, serif); font-size:22px; letter-spacing:.2em;
          animation: b-tier 1.6s ease-out forwards; text-shadow: 0 0 18px currentColor; }
        .battle-dmg { position:absolute; top:48%; font-size:26px; font-weight:700; font-variant-numeric: tabular-nums;
          animation: b-dmg 1.45s ease-out forwards; text-shadow: 0 2px 10px rgba(0,0,0,.6); }
        .battle-dmg.left { left:8%; color:#E4B863; }
        .battle-dmg.right { right:8%; color:#D96C5F; }
        .battle-particles { position:absolute; inset:0; pointer-events:none; display:flex; align-items:center; justify-content:center; }
        .battle-spark-dot { position:absolute; border-radius:50%; animation: b-spark .98s ease-out forwards; }
        .battle-log { position:relative; z-index:2; flex:1; min-height:0; overflow-y:auto; margin: 2px 22px 0;
          padding: 12px 18px 16px; border:1px solid rgba(239,231,214,.12); border-radius:14px;
          background: linear-gradient(180deg, rgba(255,255,255,.035), rgba(255,255,255,.015)); }
        .battle-log::-webkit-scrollbar { width:5px; }
        .battle-log::-webkit-scrollbar-thumb { background:rgba(239,231,214,.16); border-radius:999px; }
        .battle-round { padding: 8px 0 12px; border-bottom:1px dashed rgba(239,231,214,.10); }
        .battle-round:last-child { border-bottom:0; }
        .battle-round-label { font-size:9px; letter-spacing:.22em; color:#8b8270; margin-bottom:5px; }
        .battle-prose { font-family: var(--zm-kai, serif); font-size:13.5px; line-height:1.95; color:#ddd3bf; }
        .battle-prose p { margin:0 0 6px; text-indent:2em; }
        .battle-chips { display:flex; flex-wrap:wrap; gap:5px; margin-top:6px; }
        .battle-chip { border:1px solid; border-radius:7px; padding:1px 7px; font-size:9.5px; background:rgba(0,0,0,.18); }
        .battle-events { margin-top:6px; padding-left:9px; border-left:1px solid rgba(239,231,214,.2);
          font-size:10.5px; line-height:1.8; color:#9e9583; }
        .battle-empty { height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; color:#8b8270; }
        .battle-result { position:relative; z-index:2; display:flex; align-items:center; justify-content:center; gap:10px;
          margin: 6px 22px 0; padding: 6px 12px; border:1px solid rgba(228,184,99,.3); background:rgba(228,184,99,.07); border-radius:10px; }
        .battle-result-stamp { font-family: var(--zm-kai, serif); letter-spacing:.18em; color:#E4B863; font-size:13px; }
        .battle-result-text { font-size:11px; color:#c9bfa9; }
        .battle-foot { position:relative; z-index:2; display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:12px;
          padding: 10px 20px 14px; }
        .battle-team { display:flex; align-items:center; gap:7px; min-width:0; }
        .battle-team.right { justify-content:flex-end; }
        .battle-team-label { font-size:9px; letter-spacing:.14em; color:#8b8270; white-space:nowrap; }
        .battle-team-bar { width:90px; height:4px; border-radius:999px; background:rgba(255,255,255,.09); overflow:hidden; }
        .battle-team-bar div { height:100%; border-radius:999px; background:#C9A45B; transition:width .5s; }
        .battle-team.right .battle-team-bar div { background:#6FB3D2; }
        .battle-controls { display:flex; align-items:center; gap:8px; }
        .battle-btn-primary { border:1px solid rgba(228,184,99,.6); background: linear-gradient(180deg,#E4B863,#B98F45);
          color:#1a1710; border-radius:10px; padding: 8px 20px; font-size:12px; font-weight:700; cursor:pointer; }
        .battle-btn-primary:disabled { opacity:.45; cursor:default; }
        .battle-btn { border:1px solid rgba(239,231,214,.2); background:transparent; color:#c9bfa9;
          border-radius:10px; padding: 8px 14px; font-size:11px; cursor:pointer; }
        .battle-btn.on { border-color:rgba(228,184,99,.55); color:#E4B863; }
        .battle-error { margin: 4px 22px 0; border:1px solid rgba(217,108,95,.4); background:rgba(217,108,95,.1);
          color:#e08a80; border-radius:8px; padding: 5px 10px; font-size:11px; }
        @keyframes b-lunge-r { 0%,100%{transform:translateX(0)} 38%{transform:translateX(30px) scale(1.04)} }
        @keyframes b-lunge-l { 0%,100%{transform:translateX(0)} 38%{transform:translateX(-30px) scale(1.04)} }
        @keyframes b-hit { 0%{transform:translateX(0);filter:brightness(1)} 22%{transform:translateX(-6px);filter:brightness(1.9) saturate(1.5)} 45%{transform:translateX(4px)} 100%{transform:translateX(0);filter:brightness(1)} }
        @keyframes b-stumble { 0%{transform:rotate(0)} 25%{transform:rotate(-9deg) translateX(-5px)} 55%{transform:rotate(7deg)} 100%{transform:rotate(0)} }
        @keyframes b-low { 0%,100%{opacity:1} 50%{opacity:.55} }
        @keyframes b-ring { 0%{transform:scale(.25);opacity:.95} 100%{transform:scale(1.55);opacity:0} }
        @keyframes b-slash { 0%{opacity:0;width:0} 25%{opacity:1;width:180px} 100%{opacity:0;width:220px} }
        @keyframes b-tier { 0%{opacity:0;transform:translateY(12px) scale(.85)} 25%{opacity:1;transform:translateY(0) scale(1)} 75%{opacity:1} 100%{opacity:0;transform:translateY(-16px) scale(1.08)} }
        @keyframes b-dmg { 0%{opacity:0;transform:translateY(8px) scale(.7)} 20%{opacity:1;transform:translateY(0) scale(1.15)} 100%{opacity:0;transform:translateY(-44px) scale(1)} }
        @keyframes b-spark { 0%{transform:translate(0,0) scale(1);opacity:1} 100%{transform:translate(var(--dx),var(--dy)) scale(.1);opacity:0} }
      `}</style>

      <div className="battle-head">
        <div className="battle-title">
          <Icon name="zap" size={15} className="text-[var(--nv-gold)]" />
          {battle.title}
          <span className="battle-badge">{battle.mode === "spar" ? "切磋" : "战斗"} · 第 {battle.rounds.length} 轮</span>
        </div>
        <div className="battle-head-actions">
          <button className="battle-ghost-btn" onClick={() => setSound((s) => !s)} title={sound ? "关闭战斗音效" : "开启战斗音效"}>
            {sound ? "音效 · 开" : "音效 · 关"}
          </button>
          <button
            className="battle-ghost-btn"
            onClick={() => void stopAndClose()}
            disabled={stopping}
            aria-label={stopping ? "正在推演收手" : "退出战斗"}
            title={stopping ? "收手推演中——写完这一轮才能退出" : battle.status === "active" ? "退出战斗（会先推演收手）" : "收起"}
          >
            {stopping ? <Icon name="loader" size={17} /> : <Icon name="x" size={17} />}
          </button>
        </div>
      </div>

      <div className={`battle-arena ${fx.heavy ? "is-heavy" : ""}`}>
        <div className="battle-side">
          <div className="battle-side-label">此 方</div>
          {alive("left").map((name) => (
            <FighterCard
              key={name}
              sagaId={sagaId}
              name={name}
              hp={battle.hp[name] || 0}
              max={battle.maxHp[name] || 100}
              side="left"
              version={battle.createdAt}
              fxKey={battle.rounds.length}
              attacking={fx.attackLeft}
              hit={fx.hitLeft}
              stumble={fx.stumbleLeft}
              lowMove={latestMoveOf(name)}
            />
          ))}
          {fallen("left") > 0 && <div className="battle-team-label">已退场 {fallen("left")} 人</div>}
        </div>

        <div className="battle-center">
          {/* 常驻交锋核：动画结束后仍留一个「这一轮打到什么程度」 */}
          <div className="battle-clash-core">
            <div className="battle-clash-vs">VS</div>
            {latest && (
              hasClash ? (
                <div
                  className="battle-clash-meta"
                  style={{ color: TIER_META[fx.maxTier].color, borderColor: `${TIER_META[fx.maxTier].color}44` }}
                >
                  第 {latest.index} 轮 · {TIER_META[fx.maxTier].label} · {fx.leftDmg + fx.rightDmg > 0 ? `${fx.leftDmg + fx.rightDmg} 伤害` : "未分胜负"}
                </div>
              ) : (
                <div className="battle-clash-meta" style={{ color: "#c9bfa9", borderColor: "rgba(239,231,214,.18)" }}>
                  第 {latest.index} 轮 · 接战
                </div>
              )
            )}
          </div>
          {hasClash && (
            <div key={battle.rounds.length} className={`battle-impact ${fx.heavy ? "heavy" : ""}`}>
              <div className="battle-ring" />
              {fx.leftDmg > 0 && <div className="battle-slash from-left" />}
              {fx.rightDmg > 0 && <div className="battle-slash from-right" />}
              <ParticleBurst heavy={fx.heavy} tier={fx.maxTier} />
              <div className="battle-tier" style={{ color: TIER_META[fx.maxTier].color }}>{TIER_META[fx.maxTier].label}</div>
              {fx.leftDmg > 0 && <div className="battle-dmg right">-{fx.leftDmg}</div>}
              {fx.rightDmg > 0 && <div className="battle-dmg left">-{fx.rightDmg}</div>}
            </div>
          )}
        </div>

        <div className="battle-side right">
          <div className="battle-side-label">对 方</div>
          {alive("right").map((name) => (
            <FighterCard
              key={name}
              sagaId={sagaId}
              name={name}
              hp={battle.hp[name] || 0}
              max={battle.maxHp[name] || 100}
              side="right"
              version={battle.createdAt}
              fxKey={battle.rounds.length}
              attacking={fx.attackRight}
              hit={fx.hitRight}
              stumble={fx.stumbleRight}
              lowMove={latestMoveOf(name)}
            />
          ))}
          {fallen("right") > 0 && <div className="battle-team-label">已退场 {fallen("right")} 人</div>}
        </div>
      </div>

      {battle.status !== "active" && (
        <div className="battle-result">
          <span className="battle-result-stamp">{battle.status === "exited" ? "停手" : "胜负已分"}</span>
          <span className="battle-result-text">{battle.result || "未分胜负"}</span>
        </div>
      )}

      <div className="battle-log" ref={logRef}>
        {battle.rounds.length === 0 ? (
          <div className="battle-empty">
            <div className="text-2xl">⚔️</div>
            <p className="text-xs">双方已经站定。点「交锋一轮」，让这一场按小说的方式打起来。</p>
          </div>
        ) : (
          battle.rounds.map((r, idx) => (
            <div key={r.index} className="battle-round">
              <div className="battle-round-label">第 {r.index} 轮{idx === battle.rounds.length - 1 ? " · 最新" : ""}</div>
              <div className="battle-prose">
                {r.narration.split(/\n+/).filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}
              </div>
              {r.moves.length > 0 && (
                <div className="battle-chips">
                  {r.moves.map((m, i) => {
                    const meta = TIER_META[m.tier || "fail"];
                    return (
                      <span key={i} className="battle-chip" style={{ color: meta.color, borderColor: `${meta.color}55` }}>
                        {m.actor} · {m.move}{m.damage ? ` -${m.damage}` : ""}{m.effect ? ` · ${m.effect}` : ""}
                      </span>
                    );
                  })}
                </div>
              )}
              {!!r.events?.length && (
                <div className="battle-events">
                  {r.events.map((e, i) => <div key={i}>· {e}</div>)}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {error && <div className="battle-error">{error}</div>}

      <div className="battle-foot">
        <div className="battle-team left">
          <span className="battle-team-label">左方 {teamPct("left")}%</span>
          <div className="battle-team-bar"><div style={{ width: `${teamPct("left")}%` }} /></div>
        </div>
        <div className="battle-controls">
          {battle.status === "active" ? (
            <>
              <button className="battle-btn-primary" onClick={() => void doTurn()} disabled={busy || auto}>
                {busy ? "推演中…" : "交锋一轮"}
              </button>
              <button className={`battle-btn ${auto ? "on" : ""}`} onClick={() => setAuto((a) => !a)}>
                {auto ? "自动交锋 · 开" : "自动交锋"}
              </button>
              <button className="battle-btn" onClick={() => void stopAndClose()} disabled={stopping} title="先让 AI 把收手这一轮推演完，再放你退出">
                {stopping ? "正在收手…" : "停手退出"}
              </button>
            </>
          ) : (
            <button className="battle-btn-primary" onClick={onClose}>收起，回到正文</button>
          )}
        </div>
        <div className="battle-team right">
          <div className="battle-team-bar"><div style={{ width: `${teamPct("right")}%` }} /></div>
          <span className="battle-team-label">右方 {teamPct("right")}%</span>
        </div>
      </div>
    </div>
  );
}

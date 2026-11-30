"use client";

/**
 * 游戏主画布 —— 只展示叙事流
 *
 * 2026-11-27：删掉「新实体 / 物品变动」两块。它们把引擎内部标记（=== 新实体 ===、
 * NE|、CI|）直接画给玩家看，还占着正文的位置——后台机制不上前台。
 * 实体在左栏「角色」与六张牌里，物品在背包与浮体回执里，信息没丢，只是不再重复一遍。
 */

import { useRef, useEffect } from "react";
import type { GameEntity, GameItem } from "@/core/game/types";

interface TurnRecord {
  round: number;
  playerAction: string;
  narrative: string;
  actionType?: string;
}

interface Props {
  turns: TurnRecord[];
  lastNarrative: string;
  isStreaming: boolean;
  entities: GameEntity[];
  items: GameItem[];
}

// 操作类型徽标：不同操作（战斗/对话/观察…）用不同语义色，满足「不同操作 UI 效果不同」且统一到虚空玻璃令牌
const ACTION_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  start:    { label: "开场", color: "var(--nv-creative)", bg: "var(--nv-creative-soft)" },
  observe:  { label: "观察", color: "var(--nv-info)", bg: "var(--nv-info-soft)" },
  dialogue: { label: "对话", color: "var(--nv-success)", bg: "var(--nv-success-soft)" },
  combat:   { label: "战斗", color: "var(--nv-danger)", bg: "var(--nv-danger-soft)" },
  explore:  { label: "探索", color: "var(--nv-primary)", bg: "var(--nv-primary-soft)" },
  use_item: { label: "使用物品", color: "var(--nv-accent)", bg: "var(--nv-accent-soft)" },
  rest:     { label: "休息", color: "var(--nv-text-tertiary)", bg: "rgba(152,150,140,0.12)" },
  option:   { label: "选择", color: "var(--nv-warning)", bg: "var(--nv-warning-soft)" },
  custom:   { label: "自由行动", color: "var(--nv-gold)", bg: "rgba(228,184,99,0.12)" },
};

/**
 * 正文段落（2026-11-27）：按行拆成 <p>，才能让「段首缩进两字」真的生效。
 *
 * 原来是一整块 whitespace-pre-wrap —— 换行在，但每段都顶格，读起来像日志不像书页；
 * text-indent 只作用于块的首行，整块渲染时只有第一段会缩进。模型输出几乎都是
 * 一行一段，所以按 \n 拆行即可，不必猜空行。
 */
export function ProseBody({ text, streaming }: { text: string; streaming?: boolean }) {
  const paras = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  return (
    <div className="gc-body text-[var(--nv-text-secondary)] leading-relaxed text-[15px]">
      {paras.map((p, i) => (
        <p key={i} className="indent-[2em] whitespace-pre-wrap">{p}</p>
      ))}
      {streaming && (
        <span className="ml-0.5 inline-block h-4 w-2 animate-pulse bg-[var(--nv-creative)] align-middle" />
      )}
    </div>
  );
}

export default function GameCanvas({
  turns,
  lastNarrative,
  isStreaming,
  entities,
  items,
}: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastTurnRef = useRef<HTMLDivElement>(null);

  /**
   * 滚动策略（2026-11-27 修）：**新一轮落定 → 滚到本轮开头**。
   *
   * 原来两件事都滚到 bottomRef（整段结尾）：一轮六百字，滚到底等于只看到最后一句，
   * 开局第一屏更是直接落到选项上，正文一句没看见。
   * 现在只有**流式跟字**的时候贴底，落定后回到本轮第一句。
   */
  useEffect(() => {
    lastTurnRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [turns.length]);
  useEffect(() => {
    if (isStreaming) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lastNarrative, isStreaming]);

  return (
    <div className="max-w-[42rem] mx-auto space-y-6">
      {/* 历史轮次 */}
      {turns.map((turn, idx) => {
        const badge = turn.actionType ? ACTION_BADGE[turn.actionType] : undefined;
        return (
          <div
            key={turn.round}
            className="space-y-2"
            /* 新一轮落定时滚到它开头，而不是整段结尾（见下方 effect） */
            ref={idx === turns.length - 1 ? lastTurnRef : undefined}
          >
            {/* 操作类型徽标 + 该轮玩家行动（不同操作颜色不同） */}
            {badge && (
              <div className="flex items-center gap-2">
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                  style={{ color: badge.color, backgroundColor: badge.bg }}
                >
                  {badge.label}
                </span>
                <span className="text-xs text-[var(--nv-text-tertiary)]">
                  第{turn.round}轮 · {turn.playerAction}
                </span>
              </div>
            )}
            {/* 叙事正文 */}
            <ProseBody text={turn.narrative} />
          </div>
        );
      })}

      {/* 流式生成中的文本（最后未完成轮次） */}
      {isStreaming && lastNarrative && <ProseBody text={lastNarrative} streaming />}

      <div ref={bottomRef} />
    </div>
  );
}

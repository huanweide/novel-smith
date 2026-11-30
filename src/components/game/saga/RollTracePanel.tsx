"use client";

/**
 * RollTracePanel —— 判定过程日志（2026-11-25）
 *
 * 用户口径：「不要只返还结果，要过程。」截图里擒拿判定逐条列
 * 自身发力 / 对方筋力 / 反击 / 招式匹配 / 最后成败。
 * 这里把已有的 d100 + 成功率 + 理由摊成一条条，末帧才是结论。
 * 组件只展示，不重新判定。
 */
import { composeRollTrace, type TraceLine } from "@/core/game/roll-trace";

interface Props {
  d100: number;
  successRate: number;
  label: string;
  reasons?: string[];
  actionText?: string;
  /** 紧凑模式：骰子弹窗里用；默认整块 */
  compact?: boolean;
}

const STAGE_HINT: Record<TraceLine["stage"], string> = {
  self: "自身条件",
  target: "对方条件",
  situation: "情境与修正",
  verdict: "判定",
};

export function RollTracePanel({ d100, successRate, label, reasons, actionText, compact }: Props) {
  const trace = composeRollTrace({ d100, successRate, label, reasons, actionText });
  return (
    <div className={`rt-panel${compact ? " compact" : ""}`} role="group" aria-label="判定过程">
      <div className="rt-head">
        <span>判定过程</span>
        <em>条件逐条摆 · 末帧才出成败</em>
      </div>
      <ol className="rt-lines">
        {trace.lines.map((l, i) => (
          <li key={i} className={`rt-line ${l.stage} ${l.tone || "plain"}`}>
            <span className="rt-stage">{l.stage === "verdict" ? "判" : STAGE_HINT[l.stage].slice(0, 2)}</span>
            <span className="rt-text">{l.text}</span>
          </li>
        ))}
      </ol>
      <div className="rt-verdict">
        <span className={trace.d100 <= trace.successRate ? "good" : "bad"}>{trace.verdict}</span>
        <small>骰子只裁这一步顺不顺，不裁整件事成没成</small>
      </div>
    </div>
  );
}

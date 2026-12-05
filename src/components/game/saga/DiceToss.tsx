"use client";

/**
 * 判定尺（原 DiceToss 的 DOM 骰子已被 DiceCubes3D 取代，此处只留判定尺）：
 * 金区 1-10（恒定大成功）/ 绿色成功区到目标 / 其余失败区；
 * 指针就是掷出的 d100，一眼能看出它落在哪一侧、离目标多远。
 */

import { useEffect, useState } from "react";

export function DiceGauge({ d100, successRate }: { d100: number; successRate: number }) {
  const rate = Math.max(1, Math.min(99, Math.round(successRate)));
  const [pin, setPin] = useState(0);
  useEffect(() => {
    const t = window.setTimeout(() => setPin(Math.max(0, Math.min(100, d100))), 70);
    return () => window.clearTimeout(t);
  }, [d100]);

  return (
    <div className="dice-gauge">
      <div className="dice-gauge-track">
        <span className="dice-gauge-lucky" style={{ width: `${Math.min(10, rate)}%` }} />
        <span
          className="dice-gauge-pass"
          style={{ left: "10%", width: `${Math.max(0, rate - 10)}%` }}
        />
        <span className="dice-gauge-mark" style={{ left: `${rate}%` }}>
          <em>{rate}%</em>
        </span>
        <span className="dice-gauge-pin" style={{ left: `${pin}%` }}>
          <b>{d100}</b>
        </span>
      </div>
      <div className="dice-gauge-labels">
        <span>1</span>
        <span>金区 1–10 · 恒定大成功</span>
        <span>100</span>
      </div>
    </div>
  );
}

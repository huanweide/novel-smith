"use client";

/**
 * 一个人的头像（游戏本通用，2026-11-28）
 *
 * 抽出来是因为三处都要画同一种小头像：聊天中心的会话列表、
 * 人物卡「交往」页里的两个人并排、以及后续世界面板里的人物格。
 * 各写一份的下场是 Three copies，样式改一处漏两处。
 *
 * 判据只有一条：**没有立绘就写姓氏首字，绝不编造长相**。
 * 头像文件走同一个接口（`characters/avatar`），有就显、没有就退回首字。
 */

import { useState } from "react";

export function SagaAvatar({
  name,
  sagaId,
  size = 32,
  /** 灰一档（不熟的人、比自己低一档的存在感） */
  dim = false,
}: {
  name: string;
  sagaId: string;
  size?: number;
  dim?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const n = (name || "").trim();
  const initial = (n || "？").slice(0, 1);
  const url = `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(n)}`;

  return (
    <span
      className={`zc-ava${dim ? " dim" : ""}`}
      style={{ width: size, height: size }}
      title={n || "无名"}
    >
      {failed || !n ? (
        <span className="zc-ava-f">{initial}</span>
      ) : (
        <img src={url} alt={n} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

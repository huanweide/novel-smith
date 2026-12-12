"use client";

import type { ReactNode } from "react";

/**
 * 统一标签/筛选芯片（v2.17）：角色卡标签与筛选栏按钮共用同一套尺寸/圆角/配色，
 * 彻底解决此前「标签大小/字体/颜色/图形不一致」的问题。
 * - active：选中/过滤激活态（主色填充）；
 * - 非 active：浅底次文本，hover 抬升；
 * - 可选 leading 图标、trailing 计数。
 */
export function TagChip({
  label,
  active = false,
  onClick,
  icon,
  count,
  title,
  size = "sm",
}: {
  label: ReactNode;
  active?: boolean;
  onClick?: () => void;
  icon?: ReactNode;
  count?: number;
  title?: string;
  size?: "sm" | "xs";
}) {
  const pad = size === "xs" ? "px-1.5 py-[2px]" : "px-2 py-[3px]";
  /**
   * 质感（2026-11-29 用户：「这个地方的 ui 太素，增添效果与按钮 ui 同步其他 ui」）：
   * 统一走「细描边 + 极浅底 + 悬停抬一档 + 按下缩一档」，与其他按钮同一套手感；
   * 选中态用主色描边 + 淡填充（不是实心块）——纸面上实心块会像补丁。
   */
  const cls = `inline-flex items-center gap-1 ${pad} rounded-full border leading-none transition-all duration-150 active:scale-[0.96] ${
    active
      ? "border-[var(--nv-primary)] bg-[var(--nv-primary-soft)] text-[var(--nv-text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
      : "border-[var(--nv-border-1)] bg-[var(--nv-surface-1)] text-[var(--nv-text-secondary)] hover:-translate-y-[1px] hover:border-[var(--nv-border-2)] hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)] hover:shadow-[0_2px_6px_rgba(0,0,0,0.06)]"
  }`;
  const content = (
    <>
      {icon}
      <span className="truncate max-w-[10rem]">{label}</span>
      {count !== undefined && <span className="opacity-60 tabular-nums">{count}</span>}
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls} title={title} aria-pressed={active}>
        {content}
      </button>
    );
  }
  return (
    <span className={cls} title={title}>
      {content}
    </span>
  );
}

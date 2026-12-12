"use client";

/**
 * Switch — 统一药丸开关 v2
 *
 * 设计目标：顺滑弹簧滑动 + 开/关明显区分 + 现代质感
 *
 * 视觉特征：
 *   - 关闭态："熄灭" — 灰轨 + 半透明白滑块（暗淡）
 *   - 开启态："点亮" — 主题色轨 + 纯白滑块 + 柔和光晕（明亮）
 *   - 动画：300ms 弹簧缓动(cubic-bezier 回弹)，hover/active 有反馈
 *
 * 用法（API 不变）：
 *   <Switch checked={v} onCheckedChange={setV} label="自动交付" />
 *   <Switch checked={v} onCheckedChange={setV} size="sm" />
 */

import { cn } from "@/lib/utils";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  size?: "sm" | "md";
  className?: string;
  id?: string;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  size = "md",
  className,
  id,
}: SwitchProps) {
  // ── 尺寸体系（2026-12-02 Tailwind v4 真机校准）──
  // 轨道用 flex + p-[2px]，滑块是 flex item：初始位置由布局决定，不再依赖
  // 绝对定位的隐式 static position（真机踩坑：absolute 无 left → 浏览器算出 left:18px，
  // 再叠加 Tailwind v4 的独立 translate 属性，滑块被推出轨道）。
  // 位移 = 轨道宽 - 两侧 padding(4) - 滑块宽：sm=36-4-14=18；md=48-4-20=24。
  const trackSize = size === "sm" ? "w-9 h-5" : "w-12 h-7";
  const thumbSize = size === "sm" ? "w-3.5 h-3.5" : "w-5 h-5";
  const shift = size === "sm" ? "translate-x-[18px]" : "translate-x-[24px]";

  return (
    <label
      htmlFor={id}
      className={cn(
        "inline-flex items-center gap-2 cursor-pointer select-none group",
        disabled && "opacity-50 cursor-not-allowed",
        className
      )}
    >
      {label && (
        <span
          className={cn(
            "text-[var(--nv-text-tertiary)] transition-colors duration-200",
            size === "sm" ? "text-[10px]" : "text-xs",
            checked && "text-[var(--nv-text-secondary)]"
          )}
        >
          {label}
        </span>
      )}
      <button
        type="button"
        role="switch"
        id={id}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          // 轨道基础：flex 定界 + 2px 内边距，滑块永远落在轨道内
          "relative inline-flex shrink-0 items-center rounded-full p-[2px]",
          // 弹簧缓动动画（背景色 + 阴影）
          "transition-[background-color,box-shadow] duration-300",
          "ease-[cubic-bezier(0.34,1.56,0.64,1)]",
          // focus 无障碍环
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nv-primary)]/50 focus-visible:ring-offset-0",
          trackSize,
          // ── 关闭态：灰轨（熄灭）──
          !checked && "bg-[var(--nv-surface-3)]",
          // 关闭态 hover：微微亮起
          !checked && "group-hover:bg-[var(--nv-surface-2)]",
          // ── 开启态：主题柔色浅轨（反色设计——浅轨深滑块，浅色主题下不再是大色块突兀）──
          checked && "bg-[var(--nv-primary-soft)]",
          // 开启态 hover：轻微加深
          checked && "group-hover:brightness-105"
        )}
      >
        {/* 滑块（thumb） */}
        <span
          className={cn(
            // flex item 自带垂直居中；绝不再用 absolute + translate-y（Tailwind v4 下二者落在不同属性）
            "block shrink-0 rounded-full",
            // 弹簧位移动画：v4 的 translate-x 落在独立 translate 属性，过渡也要跟着改
            "transition-[translate,background-color,box-shadow] duration-300",
            "ease-[cubic-bezier(0.34,1.56,0.64,1)]",
            // active 按压反馈：微缩（transform 与 translate 独立，互不覆盖）
            "active:scale-95",
            thumbSize,
            checked ? shift : "translate-x-0",
            // ── 关闭态滑块：半透明白（熄灭感）──
            !checked && "bg-white/60 shadow-sm",
            // ── 开启态滑块：主题色实心 + 柔和同色光晕（点亮感，浅色主题下对比清晰）──
            checked && "bg-[var(--nv-primary)] shadow-[0_0_0_3px_color-mix(in_oklch,var(--nv-primary)_22%,transparent)]"
          )}
        />
      </button>
    </label>
  );
}

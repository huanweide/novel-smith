"use client";

/**
 * 导出对比（第 20 项）
 *
 * 背景：结束本章会把游戏写的正文写进本章，玩家没得选。覆盖是破坏性动作，
 * 所以这里左右并排给出两份正文，由玩家自己落定。
 *
 * 四条硬规矩：
 *   1. 两边都只给**前 600 字**，后面接「…共 N 字」——这里不是阅读器，是让你认得出是哪一版；
 *   2. 默认焦点在「保留原正文」：默认值必须是那个不会让任何人丢字的选项；
 *   3. 数据只用后端真给回来的 originalContent / finalContent，缺一边就不显示这一边；
 *   4. 纸本：var(--nv-*) 取色、圆角随 --radius、无投影。
 */

import { useRef, useState } from "react";
import { useFocusTrap } from "@/hooks/use-focus-trap";

const PREVIEW_CHARS = 600;

function previewOf(text: string): { body: string; truncated: boolean; total: number } {
  const raw = text || "";
  const body = raw.trim();
  return {
    body: body.length > PREVIEW_CHARS ? body.slice(0, PREVIEW_CHARS) : body,
    truncated: body.length > PREVIEW_CHARS,
    total: body.length,
  };
}

export interface ChapterExportCompareProps {
  open: boolean;
  /** 本章原有正文（后端 originalContent） */
  original: string;
  /** 游戏写的正文（后端 finalContent） */
  next: string;
  /** 正在回写/落定，禁用按钮防重复提交 */
  busy?: boolean;
  /** 回写原正文失败的原因（停在卡上让玩家改选，不假装成功） */
  error?: string | null;
  /** 保留原正文（默认焦点，Esc/点遮罩同义） */
  onKeepOriginal: () => void;
  /** 用游戏写的 */
  onKeepNext: () => void;
}

function Side({
  label,
  hint,
  text,
}: {
  label: string;
  hint: string;
  text: string;
}) {
  const { body, truncated, total } = previewOf(text);
  return (
    <div className="flex min-h-0 flex-col rounded-[var(--radius)] border border-[var(--nv-border-2)]">
      <div className="flex items-baseline justify-between gap-2 border-b border-[var(--nv-border-1)] px-3 py-2">
        <span className="text-[11px] font-medium text-[var(--nv-text-primary)]">{label}</span>
        <span className="shrink-0 text-[10px] text-[var(--nv-text-tertiary)]">{hint}</span>
      </div>
      <div
        className="min-h-[120px] flex-1 overflow-y-auto px-3 py-2.5 text-[13px] leading-[1.8] whitespace-pre-wrap break-words text-[var(--nv-text-secondary)]"
        style={{ fontFamily: "var(--nv-prose-font)" }}
      >
        {body || <span className="text-[var(--nv-text-muted)]">（空）</span>}
        {truncated && (
          <p className="mt-2 text-[11px] text-[var(--nv-text-tertiary)]">
            …共 {total.toLocaleString()} 字
          </p>
        )}
      </div>
    </div>
  );
}

export function ChapterExportCompare({
  open,
  original,
  next,
  busy = false,
  error = null,
  onKeepOriginal,
  onKeepNext,
}: ChapterExportCompareProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState<"original" | "next">("original");

  // Esc = 保留原正文（安全默认）；Tab 在面板内循环，焦点不逃到背后页面
  useFocusTrap(panelRef, open, () => {
    if (!busy) onKeepOriginal();
  });

  if (!open) return null;

  const oldTotal = previewOf(original).total;
  const newTotal = previewOf(next).total;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--nv-veil)] p-4"
      onClick={() => !busy && onKeepOriginal()}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="saga-export-compare-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-5xl flex-col rounded-[var(--radius)] border border-[var(--nv-border-2)] bg-[var(--nv-abyss)] p-5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="saga-export-compare-title"
            className="text-[16px] font-semibold tracking-tight text-[var(--nv-text-primary)]"
          >
            本章正文：留哪一版
          </h2>
          <span className="text-[11px] text-[var(--nv-text-tertiary)]">
            两边都只给前 {PREVIEW_CHARS} 字
          </span>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
          这一章原来就有正文，游戏写的正文已经落进去了。
          <strong className="font-medium text-[var(--nv-text-secondary)]">默认保留原正文</strong>
          ——覆盖是不可逆的，要留游戏写的得你自己点。
        </p>

        <div className="mt-3 grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2">
          <Side
            label="本章原有正文"
            hint={`${oldTotal.toLocaleString()} 字`}
            text={original}
          />
          <Side
            label="游戏写的正文"
            hint={`${newTotal.toLocaleString()} 字`}
            text={next}
          />
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-[var(--radius)] border border-[var(--nv-danger-soft)] bg-[var(--nv-danger-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--nv-danger)]">
            {error} 可改选「用游戏写的」收下这一章。
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--nv-border-1)] pt-3">
          <span className="mr-auto text-[10px] text-[var(--nv-text-muted)]">
            Esc 或点遮罩 = 保留原正文
          </span>
          <button
            type="button"
            disabled={busy}
            onFocus={() => setPick("original")}
            onClick={onKeepOriginal}
            className={`rounded-[var(--radius)] border px-4 py-1.5 text-xs transition-colors disabled:opacity-50 ${
              pick === "original"
                ? "border-[var(--nv-primary)] text-[var(--nv-primary)]"
                : "border-[var(--nv-border-2)] text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)]"
            }`}
          >
            保留原正文（{oldTotal.toLocaleString()} 字）
          </button>
          <button
            type="button"
            disabled={busy}
            onFocus={() => setPick("next")}
            onClick={onKeepNext}
            className={`rounded-[var(--radius)] border px-4 py-1.5 text-xs transition-colors disabled:opacity-50 ${
              pick === "next"
                ? "border-[var(--nv-creative)] text-[var(--nv-creative)]"
                : "border-[var(--nv-border-2)] text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)]"
            }`}
          >
            用游戏写的（{newTotal.toLocaleString()} 字）
          </button>
        </div>
      </div>
    </div>
  );
}

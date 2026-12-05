"use client";

/**
 * PostGenMiniWindow — 生成后分析的「小窗汇报」
 *
 * 用户令（2026-12-05）：写完一章不要在正文下方弹「本章分析」大面板、不要让用户逐项勾选；
 * 分析在后台跑完，只弹一个右下角小窗告诉结果，点「确认采纳」写入资料库即可。
 * 偏好可在 设置 → 生成后分析 切换：小窗汇报 / 自动采纳 / 完整面板。
 */

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import type { ExtractionData } from "./postgen/types";

export function PostGenMiniWindow({
  data,
  saving,
  onAdopt,
  onOpenDetails,
  onDismiss,
}: {
  data: ExtractionData;
  saving: boolean;
  onAdopt: () => void;
  onOpenDetails: () => void;
  onDismiss: () => void;
}) {
  const rows = [
    { label: "角色", n: data.counts?.characters || 0 },
    { label: "场景", n: data.counts?.locations || 0 },
    { label: "道具", n: data.counts?.items || 0 },
    { label: "线索", n: data.counts?.foreshadowings || 0 },
    { label: "关系", n: data.counts?.relationshipChanges || 0 },
  ].filter((r) => r.n > 0);
  const total = rows.reduce((sum, r) => sum + r.n, 0);

  return (
    <div
      role="status"
      className="fixed bottom-5 right-5 z-[60] w-[330px] max-w-[calc(100vw-2.5rem)] rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-abyss)] shadow-[0_16px_48px_rgba(0,0,0,0.35)]"
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-medium text-[var(--nv-text-primary)]">
            <Icon name="chart" size={14} className="text-[var(--nv-primary)]" /> 本章分析完成
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
            后台已整理好这一章。确认后写入资料库，也可以先不理会，继续写下一章。
          </p>
        </div>
        <button
          onClick={onDismiss}
          aria-label="关闭本章分析小窗"
          className="shrink-0 text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]"
        >
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="px-4 pb-3">
        {total > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {rows.map((r) => (
              <span
                key={r.label}
                className="rounded-md border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-0.5 text-[11px] text-[var(--nv-text-secondary)]"
              >
                {r.label} +{r.n}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-[var(--nv-text-tertiary)]">没有发现需要写入的新设定。</p>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--nv-border-2)] px-3 py-2.5">
        <Button size="sm" variant="ghost" onClick={onOpenDetails} className="h-7 text-xs">
          查看详情
        </Button>
        <Button size="sm" onClick={onAdopt} disabled={saving} className="h-7 text-xs">
          {saving ? "采纳中…" : "确认采纳"}
        </Button>
      </div>
    </div>
  );
}

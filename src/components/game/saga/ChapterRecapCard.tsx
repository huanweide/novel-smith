"use client";

/**
 * 章末回顾卡（第 19 项）
 *
 * 背景：点「结束本章」后只有一句 toast，玩家跑完一章不知道自己这一程干了什么。
 * 这张卡只做**盘点**：轮次、字数、留下的东西、变了的关系、发生的大事。
 *
 * 三条硬规矩：
 *   1. 数据全部来自已有状态（本程轮次/字数、背包 items 的 acquiredRound、SSE 回执里的
 *      relationChanges、extensions.worldEvents），不新造后端、不估不编；
 *   2. 一项都没有就不渲染那一行——不写「本程一片空白」这种正确的废话；
 *   3. 纸本：var(--nv-*) 取色、圆角随 --radius、无投影、不自动消失，只有「知道了」能关。
 */

import { useRef, type ReactNode } from "react";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import type { IconName } from "@/components/ui/icons";
import { Icon } from "@/components/ui/icons";

export interface ChapterRecapItem {
  name: string;
  quantity: number;
}

export interface ChapterRecapRelation {
  name: string;
  /** 好感增量（+涨 -降），来自引擎这一程真正入账的变化 */
  delta: number;
}

export interface ChapterRecapData {
  chapterIndex?: number;
  chapterTitle?: string;
  /** 本程共几轮 */
  rounds: number;
  /** 本程共几字 */
  words: number;
  items: ChapterRecapItem[];
  relations: ChapterRecapRelation[];
  events: string[];
}

interface ChapterRecapCardProps extends ChapterRecapData {
  open: boolean;
  onClose: () => void;
  /** 去下一章（可空：没有下一章时不显示这颗按钮）。2026-11-28 用户要「自己去看第二章」 */
  onNext?: () => void;
}

const MAX_ITEMS = 5;
const MAX_RELATIONS = 5;
const MAX_EVENTS = 3;

/** 标签 + 值两列一行。值可以是节点，用来放多行的大事。 */
function Row({ label, icon, children }: { label: string; icon: IconName; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[64px_1fr] items-baseline gap-3 py-2">
      <div className="flex items-baseline justify-end gap-1 text-[11px] leading-tight text-[var(--nv-text-tertiary)]">
        <Icon name={icon} size={10} />
        <span>{label}</span>
      </div>
      <div className="min-w-0 text-[12.5px] leading-relaxed text-[var(--nv-text-secondary)]">{children}</div>
    </div>
  );
}

export function ChapterRecapCard({
  open,
  chapterIndex,
  chapterTitle,
  rounds,
  words,
  items,
  relations,
  events,
  onClose,
  onNext,
}: ChapterRecapCardProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Esc 与「知道了」同义：这是一张只读的卡，怎么关都不丢东西
  useFocusTrap(panelRef, open, onClose);

  if (!open) return null;

  const shownItems = items.slice(0, MAX_ITEMS);
  const shownRelations = relations.slice(0, MAX_RELATIONS);
  const shownEvents = events.slice(0, MAX_EVENTS);
  const chapterLabel =
    typeof chapterIndex === "number"
      ? `第 ${chapterIndex} 章${chapterTitle ? ` · ${chapterTitle}` : ""}`
      : chapterTitle || "";

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--nv-veil)] p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="saga-recap-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-[var(--radius)] border border-[var(--nv-border-2)] bg-[var(--nv-abyss)] p-6"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2
            id="saga-recap-title"
            className="text-[17px] font-semibold tracking-tight text-[var(--nv-text-primary)]"
          >
            这一程
          </h2>
          {chapterLabel && (
            <span className="truncate text-[11px] text-[var(--nv-text-tertiary)]">{chapterLabel}</span>
          )}
        </div>
        {/* 2026-11-29：语气从"归档/结束"改成"停一下"。
            用户原话：「每一章只是一次停顿，东西自然是保留的」——
            收尾卡若写着"已收束归档"，读起来就像故事到此为止。 */}
        <p className="mt-1 text-[11px] text-[var(--nv-text-tertiary)]">
          本章停在这里，东西都带着。{onNext ? "下一章已经备好，从这儿接着走。" : "想续，随时开下一章。"}
        </p>

        <div className="mt-4 divide-y divide-[var(--nv-border-1)] border-y border-[var(--nv-border-1)]">
          <Row label="轮次" icon="history">
            共 {rounds} 轮 · {words.toLocaleString()} 字
          </Row>

          {shownItems.length > 0 && (
            <Row label="物品" icon="backpack">
              {shownItems
                .map((i) => (i.quantity > 1 ? `${i.name} ×${i.quantity}` : i.name))
                .join("、")}
              {items.length > MAX_ITEMS && (
                <span className="text-[var(--nv-text-tertiary)]">（另有 {items.length - MAX_ITEMS} 样）</span>
              )}
            </Row>
          )}

          {shownRelations.length > 0 && (
            <Row label="关系" icon="user">
              {shownRelations
                .map((r) => `${r.name} ${r.delta > 0 ? `+${r.delta}` : r.delta}`)
                .join("、")}
              {relations.length > MAX_RELATIONS && (
                <span className="text-[var(--nv-text-tertiary)]">（另有 {relations.length - MAX_RELATIONS} 人）</span>
              )}
            </Row>
          )}

          {shownEvents.length > 0 && (
            <Row label="大事" icon="globe">
              <ul className="space-y-0.5">
                {shownEvents.map((text, i) => (
                  <li key={i} className="break-words">
                    {text}
                  </li>
                ))}
              </ul>
            </Row>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          {/* 收尾之后停在原地（2026-11-28）：这里给「去下一章」是**由玩家点**，
              不是收尾完自动跳。自动跳的后果是收尾几段还没读，屏幕已经在第二章。 */}
          {onNext && (
            <button
              type="button"
              onClick={onNext}
              className="rounded-[var(--radius)] bg-[var(--nv-creative)] px-4 py-1.5 text-xs text-[var(--nv-bg)] transition-opacity hover:opacity-90"
            >
              继续第 {(chapterIndex ?? 0) + 1} 章
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            autoFocus={!onNext}
            className="rounded-[var(--radius)] border border-[var(--nv-border-2)] px-4 py-1.5 text-xs text-[var(--nv-text-secondary)] transition-colors hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)]"
          >
            再待一会儿
          </button>
        </div>
      </div>
    </div>
  );
}

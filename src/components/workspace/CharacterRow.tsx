"use client";

import { asArray } from "@/lib/utils";
import { memo } from "react";
import { Icon } from "@/components/ui/icons";
import { TagChip } from "./TagChip";
import { CharacterAvatar } from "./CharacterPortrait";
import type { CharacterData } from "./types";
import { type LastAppearance } from "@/lib/workspace-appearance";

function CharacterRowImpl({
  character,
  selected,
  deleting,
  onToggleSelect,
  onEdit,
  onDelete,
  onConfirm,
  tagFilter,
  onTagClick,
  onLocate,
  lastAppearance,
  onJumpToChapter,
}: {
  character: CharacterData;
  selected: boolean;
  deleting: boolean;
  onToggleSelect: (id: string) => void;
  onEdit: (c: CharacterData) => void;
  onDelete: (id: string, name: string) => void;
  onConfirm?: (id: string) => void;
  tagFilter: string;
  onTagClick: (tag: string) => void;
  onLocate?: (id: string) => void;
  lastAppearance?: LastAppearance | null;
  onJumpToChapter?: (nodeId: string) => void;
}) {
  // 展示用标签（过滤系统标签），最多显示 3 个防拥挤
  const visibleTags = asArray<string>(character.tags).filter(t => !t.startsWith("📥") && !t.startsWith("📝") && t !== "🗂 已合并");
  return (
    <div
      className={
        "flex items-center gap-2 py-1.5 px-2 rounded-md text-xs text-[var(--nv-text-secondary)] transition-all duration-150 group " +
        (selected
          ? "bg-[var(--nv-accent)]/10 ring-1 ring-inset ring-[var(--nv-accent)]/30"
          : "hover:bg-[var(--nv-surface-2)]")
      }
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={() => onToggleSelect(character.id)}
        onClick={e => e.stopPropagation()}
        className="rounded accent-[var(--nv-accent)] shrink-0 h-3.5 w-3.5"
      />
      <div
        role="button"
        tabIndex={0}
        onClick={() => onEdit(character)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onEdit(character);
          }
        }}
        className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer"
      >
        {/* 头像（2026-11-29）：有立绘显示立绘，没有才退回姓氏首字 */}
        <CharacterAvatar id={character.id} name={character.name} version={character.avatarVersion} size="sm" />
        <div className="flex-1 min-w-0">
          <span className="truncate block font-medium text-[var(--nv-text-primary)] hover:text-[var(--nv-creative)] transition-colors">{character.name}</span>
          {lastAppearance && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onJumpToChapter?.(lastAppearance.nodeId); }}
              title={`上次出现在「${lastAppearance.nodeTitle}」，点击跳转该章`}
              className="mt-0.5 max-w-full inline-flex items-center gap-0.5 text-[9px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-primary)] transition-colors"
            >
              <Icon name="history" size={9} className="shrink-0" /><span className="truncate">第{lastAppearance.order}章 · {lastAppearance.nodeTitle}</span>
            </button>
          )}
          {visibleTags.length > 0 && (
            <div className="flex gap-0.5 mt-1 flex-wrap">
              {visibleTags.slice(0, 3).map((t: string) => (
                <TagChip
                  key={t}
                  label={t}
                  active={tagFilter === t}
                  size="xs"
                  onClick={() => onTagClick(t)}
                />
              ))}
              {visibleTags.length > 3 && (
                <span className="text-[9px] leading-4 text-[var(--nv-text-tertiary)]">+{visibleTags.length - 3}</span>
              )}
            </div>
          )}
        </div>
      </div>
      {character.reviewStatus === "pending" && (
        <span className="ml-1 shrink-0 rounded-full bg-[var(--nv-warning)]/20 px-1.5 py-0.5 text-[9px] text-[var(--nv-warning)]">待审</span>
      )}
      {character.reviewStatus === "pending" && onConfirm && (
        <button
          onClick={(e) => { e.stopPropagation(); onConfirm(character.id); }}
          disabled={deleting}
          className="ml-1 shrink-0 inline-flex items-center gap-0.5 rounded-full bg-[var(--nv-success)]/15 px-1.5 py-0.5 text-[9px] text-[var(--nv-success)] transition-colors hover:bg-[var(--nv-success)]/25 disabled:opacity-40"
          aria-label="确认并入"
          title="确认并入角色卡（审批后才会注入生成）"
        ><Icon name="check" size={11} className="align-middle" />确认</button>
      )}
      {onLocate && (
        <button
          onClick={(e) => { e.stopPropagation(); onLocate(character.id); }}
          disabled={deleting}
          aria-label="在正文定位"
          title="在正文定位该角色首次出现处"
          className="opacity-0 group-hover:opacity-100 text-[var(--nv-text-tertiary)] hover:text-[var(--nv-primary)] transition-colors duration-150 shrink-0 disabled:opacity-40"
        ><Icon name="target" size={12} className="align-middle" /></button>
      )}
      <button
        onClick={(e) => { e.stopPropagation(); onDelete(character.id, character.name); }}
        disabled={deleting}
        aria-label="删除角色"
        title="删除角色"
        className="opacity-0 group-hover:opacity-100 text-[var(--nv-text-tertiary)] hover:text-[var(--nv-danger)] transition-colors duration-150 shrink-0 disabled:opacity-40"
      ><Icon name="x" size={12} className="align-middle" />      </button>
    </div>
  );
}

export const CharacterRow = memo(CharacterRowImpl);

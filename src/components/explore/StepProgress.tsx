"use client";

import { EXPLORE_STEPS, STEP_LABELS } from "@/core/explore/types";
import type { ExploreStep, AdoptedItem } from "@/core/explore/types";

interface Props {
  currentStep: ExploreStep;
  /** 已采纳列表——按真实采纳数判定"完成"，不再仅靠 currentIdx */
  adopted: AdoptedItem[];
  onStepChange: (step: ExploreStep) => void;
  /** 模式专属步骤名（游戏模式用游戏口径；默认小说口径） */
  labels?: Record<ExploreStep, string>;
  /** 模式专属步骤表（游戏世界设定没有「货币体系」） */
  steps?: readonly ExploreStep[];
}

const FREE_TALK: ExploreStep = "free_talk";

/**
 * 探讨模式 11 步进度条：
 * - 每步右侧显示该 step 的已采纳数（如"1"），0 不显示
 * - 已完成步骤（count>0）= 成功色 + ✓
 * - 点击任意步骤 = 直接切到该步（可回跳继续讨论，大字过渡提示）
 * - 自由讨论步骤始终创意色（独立终点，欢迎随时进）
 * - 当 10 步全完成时，自由讨论步骤变"🎉 全部完成"创意完成态
 */
export function StepProgress({ currentStep, adopted, onStepChange, labels, steps }: Props) {
  const L = labels ?? STEP_LABELS;
  const ALL_STEPS = steps ?? EXPLORE_STEPS;
  const ORDERED_STEPS = ALL_STEPS.filter((s) => s !== "free_talk") as readonly ExploreStep[];
  // 每步已采纳数（防御：localStorage 可能恢复破损数据 → 非 array）
  const counts: Record<string, number> = {};
  const adoptedList = Array.isArray(adopted) ? adopted : [];
  for (const a of adoptedList) {
    counts[a.step] = (counts[a.step] || 0) + 1;
  }

  const orderedDone = ORDERED_STEPS.every((s) => (counts[s] || 0) > 0);
  const freeTalkCount = counts[FREE_TALK] || 0;

  const handleClick = (step: ExploreStep) => {
    onStepChange(step);
  };

  return (
    <div className="border-b border-[var(--nv-border-2)] bg-[var(--nv-void)]/50 backdrop-blur-sm px-4 py-2.5 shrink-0">
      <div className="no-scrollbar flex items-center justify-start gap-0.5 overflow-x-auto">
        {ALL_STEPS.map((step, i) => {
          const count = counts[step] || 0;
          const done = count > 0;
          const active = currentStep === step;
          const isFree = step === FREE_TALK;
          const allDone = isFree && orderedDone;

          // 跳转提示（hover title）：点击 = 直接切到该步
          const nextLabel = (() => {
            if (isFree) return "什么都能聊的自由讨论";
            const count2 = counts[step] || 0;
            return count2 > 0
              ? `已完成 ${count2} 条 · 点击回跳继续讨论「${L[step]}」`
              : `点击开始讨论「${L[step]}」`;
          })();

          // 样式分支（active / allDone / done / free / pending）
          const buttonClass = active
            ? isFree
              ? "bg-[var(--nv-creative)]/20 text-[var(--nv-creative)] border-[var(--nv-creative)]/40 shadow-[0_0_14px_var(--nv-creative-soft)]"
              : "bg-[var(--nv-primary)]/15 text-[var(--nv-primary)] border-[var(--nv-primary)]/40 shadow-[0_0_14px_rgba(99,102,241,0.18)]"
            : allDone
              ? "bg-[var(--nv-creative)]/15 text-[var(--nv-creative)] border-[var(--nv-creative)]/30"
              : done
                ? "text-[var(--nv-success)] border-[var(--nv-success)]/20 hover:border-[var(--nv-success)]/40 hover:bg-[var(--nv-success)]/5"
                : isFree
                  ? "text-[var(--nv-creative)]/80 border-[var(--nv-creative)]/20 hover:border-[var(--nv-creative)]/40 hover:bg-[var(--nv-creative)]/5"
                  : "text-[var(--nv-text-muted)] border-transparent hover:text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)]";

          const dotClass = active
            ? isFree
              ? "bg-[var(--nv-creative)] text-[var(--nv-on-primary)] shadow-[0_0_8px_var(--nv-creative-soft)]"
              : "bg-[var(--nv-primary)] text-[var(--nv-on-primary)] shadow-[0_0_8px_rgba(99,102,241,0.4)]"
            : allDone
              ? "bg-[var(--nv-creative)] text-[var(--nv-on-primary)]"
              : done
                ? "bg-[var(--nv-success)]/20 text-[var(--nv-success)]"
                : isFree
                  ? "bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]"
                  : "bg-[var(--nv-surface-2)] text-[var(--nv-text-muted)]";

          return (
            <div key={step} className="flex items-center gap-0.5 shrink-0">
              <button
                onClick={() => handleClick(step)}
                title={nextLabel}
                className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-medium transition-all duration-200 border ${buttonClass}`}
              >
                <span
                  className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-bold shrink-0 transition-all duration-200 ${dotClass}`}
                >
                  {allDone ? "🎉" : done ? "✓" : i + 1}
                </span>
                <span className="hidden sm:inline whitespace-nowrap">{L[step]}</span>
                {count > 0 && (
                  <span
                    className={`text-[9px] font-bold px-1 py-px rounded-full leading-tight ${
                      isFree
                        ? "bg-[var(--nv-creative)]/20 text-[var(--nv-creative)]"
                        : "bg-[var(--nv-success)]/20 text-[var(--nv-success)]"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
              {i < EXPLORE_STEPS.length - 1 && (
                <span
                  className={`w-3 h-px shrink-0 transition-colors duration-300 ${
                    done ? "bg-[var(--nv-success)]/40" : "bg-[var(--nv-border-2)]"
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

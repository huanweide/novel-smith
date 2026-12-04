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
    <div className="border-b border-[var(--nv-border-2)] bg-[var(--nv-void)]/40 backdrop-blur-sm px-4 py-1.5 shrink-0">
      <div className="no-scrollbar flex items-center justify-start gap-1.5 overflow-x-auto">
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
          // 视觉轻量化：只有当前步骤是实色胶囊，已完成只留 ✓，未开始只留一个小圆点。
          const buttonClass = active
            ? isFree
              ? "bg-[var(--nv-creative)] text-[var(--nv-on-primary)] shadow-[0_0_18px_var(--nv-creative-soft)]"
              : "bg-[var(--nv-primary)] text-[var(--nv-on-primary)] shadow-[0_0_18px_rgba(99,102,241,0.22)]"
            : allDone
              ? "text-[var(--nv-creative)] hover:bg-[var(--nv-creative)]/10"
              : done
                ? "text-[var(--nv-success)]/90 hover:bg-[var(--nv-success)]/8"
                : isFree
                  ? "text-[var(--nv-creative)]/70 hover:bg-[var(--nv-creative)]/8"
                  : "text-[var(--nv-text-muted)]/70 hover:text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)]";

          const dotClass = active
            ? isFree
              ? "bg-[var(--nv-on-primary)]/20 text-[var(--nv-on-primary)]"
              : "bg-[var(--nv-on-primary)]/20 text-[var(--nv-on-primary)]"
            : allDone
              ? "bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]"
              : done
                ? "bg-[var(--nv-success)]/15 text-[var(--nv-success)]"
                : isFree
                  ? "bg-[var(--nv-creative)]/12 text-[var(--nv-creative)]"
                  : "bg-[var(--nv-text-muted)]/20 text-transparent";

          return (
            <div key={step} className="flex items-center gap-0.5 shrink-0">
              <button
                onClick={() => handleClick(step)}
                title={nextLabel}
                className={`group flex items-center gap-1.5 rounded-full font-medium transition-all duration-200 ${active ? "px-2.5 py-1" : "px-1.5 py-1"} text-[10px] ${buttonClass}`}
              >
                <span
                  className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-bold shrink-0 transition-all duration-200 ${dotClass}`}
                >
                  {allDone ? "🎉" : done ? "✓" : active ? i + 1 : ""}
                </span>
                <span className={`whitespace-nowrap ${active ? "inline" : "hidden md:inline opacity-80"}`}>{L[step]}</span>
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
                  className={`w-2 h-px shrink-0 transition-colors duration-300 ${
                    done ? "bg-[var(--nv-success)]/30" : "bg-transparent"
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

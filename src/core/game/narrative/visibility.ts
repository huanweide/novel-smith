/**
 * 普通视角的叙事账本脱敏（2026-12-06）。
 *
 * 暗线不是“前端藏起来”就算安全：伏笔、导演建议、历史关联和因果种子
 * 都可能带出暗线。统一在服务端过滤后再返回；上帝视角才拿完整账本。
 */
import type { CausalitySeed } from "../types";
import type { NarrativeLedger } from "./types";
import { buildRuleDirectorAdvice } from "../world-history";

export function hiddenLineIds(ledger: NarrativeLedger): Set<string> {
  return new Set((ledger.storylines || []).filter((s) => s.visibility === "hidden").map((s) => s.id));
}

export function playerSafeLedger(
  ledger: NarrativeLedger,
  opts: { chapterIndex?: number; round?: number; hiddenSeedIds?: Set<string> } = {},
): NarrativeLedger {
  const hidden = hiddenLineIds(ledger);
  const hiddenSeeds = opts.hiddenSeedIds || new Set<string>();
  const storylines = ledger.storylines.filter((s) => !hidden.has(s.id));
  const commitments = ledger.commitments.filter((c) => {
    if (c.lineId && hidden.has(c.lineId)) return false;
    if (c.linkedSeedId && hiddenSeeds.has(c.linkedSeedId)) return false;
    return true;
  });
  const visibleCommitmentIds = new Set(commitments.map((c) => c.id));
  const history = (ledger.history || []).filter((e) => {
    if (e.lineId && hidden.has(e.lineId)) return false;
    if (e.commitmentId && ledger.commitments.some((c) => c.id === e.commitmentId)
      && !visibleCommitmentIds.has(e.commitmentId)) return false;
    return true;
  });
  const visible: NarrativeLedger = {
    ...ledger,
    storylines,
    commitments,
    ...(ledger.history ? { history } : {}),
  };
  if (!ledger.director) return visible;
  // 旧的 AI 建议是基于完整账本生成的，文本里可能已经提到暗线。
  // 普通视角不直接返回它，改用只看明线的规则建议。
  return {
    ...visible,
    director: buildRuleDirectorAdvice(visible, {
      chapterIndex: opts.chapterIndex ?? 0,
      round: opts.round ?? ledger.updatedRound,
    }),
  };
}

export function playerSafeSeeds(seeds: CausalitySeed[], ledger: NarrativeLedger): CausalitySeed[] {
  const hidden = hiddenLineIds(ledger);
  const hiddenSeedIds = new Set(
    ledger.commitments
      .filter((c) => c.lineId && hidden.has(c.lineId))
      .map((c) => c.linkedSeedId)
      .filter((id): id is string => !!id),
  );
  return (seeds || []).filter((s) => (!s.lineId || !hidden.has(s.lineId)) && !hiddenSeedIds.has(s.id));
}

import type { IconName } from "@/components/ui/icons";
import type { ExploreStep } from "@/core/explore/types";

/**
 * 探讨模式的步骤图标（2026-11-29 从 `core/explore/types.ts` 搬出）
 *
 * 为什么搬：这是一张「业务步骤 → UI 图标名」的映射表，一半是业务、一半是表现。
 * 它原先住在 core 里，逼着 `core/explore/types.ts` 去 import `@/components/ui/icons`，
 * 于是「领域层认识图标库」——领域层一旦认识 UI，就没法在 CLI / 服务端跑。
 *
 * 判据（可复用）：**实体（步骤、状态、类型）属于内层；它长什么样属于外层。**
 * 映射表放在外层，内层只导出 `ExploreStep` 这个语义枚举。
 * 依赖方向：本文件 → core（向下，合法）、本文件 → ui（同层，合法）。
 */
export const STEP_LUCIDE: Record<ExploreStep, IconName> = {
  opening: "book",
  worldview: "globe",
  protagonist: "user",
  golden_finger: "sparkles",
  core_conflict: "swords",
  factions: "landmark",
  power_system: "zap",
  currency: "coins",
  map: "map",
  plot_thread: "gitBranch",
  free_talk: "message",
};

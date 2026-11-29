import { WORLD_CATEGORY_SECTIONS, type WorldCategory } from "@/lib/world-category-classifier";

/**
 * 工作区共享类型 —— **兼容桥接层**（2026-11-29）
 *
 * 数据结构本体已下沉到 `@/types/workspace`（最底层、零依赖）。
 * 这里保留 `export *` 是为了让既有的 10 个引用点一行不改地继续工作，
 * 属于绞杀者模式（Strangler Fig）里的「老门牌改成指路牌」：
 *
 *   第一步（已完成）：新家建好，东西搬过去
 *   第二步（本文件）：老地址仍可访问，内部转发到新地址
 *   第三步（后续）：新代码一律直接写 `@/types/workspace`；
 *                  存量调用点随手改，全改完把这个文件删掉
 *
 * 判据：**搬迁不许制造一次性大范围改动**。一次改 10 个文件、还要连测试一起改，
 * 只要中途有一处漏了就全红，而且没人能 review 出问题在哪。分批搬、每批可验证才是正解。
 *
 * 注意 `categoryLabel` 留在这里，不搬：
 * 它 import 了 `lib/world-category-classifier`，有运行时依赖，
 * 放进「零依赖纯类型层」会把底层污染成又依赖 lib 的一层，等于白搬。
 */

export * from "@/types/workspace";

// 中文标签单一来源：引用分类器权威源 WORLD_CATEGORY_LABELS 纯中文派生，
// 与 ENTITY_LEGEND、rehype categoryLabel、sync-global-prompt catLabel 同一权威源。
export function categoryLabel(cat: string): string {
  return WORLD_CATEGORY_SECTIONS[cat as WorldCategory]?.label || cat;
}

/**
 * 换人（换视角）—— 2026-11-26 重做
 *
 * 用户口径（原话要点）：
 *   "不支持瞬间换人，换人必须切换到下一章，也好继续叙事，换人就是换视角"
 *   "换人只有主角死亡后（可以死，如果即死判断成了）
 *      1. 选择就这样死亡 → 上帝视角/第三人称继续推演
 *      2. 换人视角继续 → 比如这个人就是杀你的人，就继续扮演他看待，视角与情绪推演"
 *   "看看如何及时修改各种关系等"
 *
 * 三条硬规则（纯函数、零 LLM，可单测）：
 *   1. 死亡闸门：主角没被判定死亡，任何换人请求一律拒绝——不给 UI 留"随时换"的口子。
 *   2. 两分支：接受死亡 → 视角降级为 third/god，清空扮演者；换人 → 扮演指定者（如凶手）。
 *   3. 关系重算：旧视角的好感账归档到旧主角卡（viewRelations），新视角从自己档案的
 *      relations 派生；档案没记的关系就空着，绝不复制旧账冒充"他也这么觉得"。
 *
 * 为什么归档进 characterSheets 而不是给 GameSaga 加字段：
 *   characterSheets 本来就是每个角色的持久档案，视角账属于"这个角色记得谁怎样"，
 *   放这里语义正确且零数据库迁移（PATCH 白名单加一个字段即可）。
 */

export type NarrativeMode = "first" | "third" | "god";

export interface RelationEntry {
  level?: number;
  reason?: string;
}
export type RelationMap = Record<string, RelationEntry>;

/** 视角存档：每个扮演者各有一份好感账 */
export type ViewerRelations = Record<string, RelationMap>;

/** 角色卡上多出来的"我这一视角的账"字段 */
export interface SheetWithViewerRelations {
  name?: string;
  /** 是否已死亡（引擎只在 RESULT|丧命 + kill 时写） */
  dead?: boolean;
  relations?: Array<{ name: string; relation: string; level?: number }>;
  viewRelations?: ViewerRelations;
}

export interface SwitchContext {
  /** 当前主角是否已被引擎判定死亡（sheet.dead === true） */
  protagonistDead: boolean;
  /** 当前扮演者（换人前） */
  currentViewer: string;
  /** 当前好感账（saga.relations，引擎读写这一份） */
  currentRelations: RelationMap;
  /** 全部角色卡（旧视角归档 + 新视角派生都从这里取） */
  sheets: Record<string, SheetWithViewerRelations>;
}

export interface SwitchResult {
  ok: boolean;
  reason?: string;
  /** 新的叙事视角模式 */
  narrativeMode: NarrativeMode;
  /** 新的扮演者；接受死亡时为 null */
  playAsName: string | null;
  /** 换人后引擎应使用的好感账 */
  relations: RelationMap;
  /** 需要写回 characterSheets 的变更（旧视角归档 + 新视角落账） */
  sheetPatches: Record<string, { viewRelations?: ViewerRelations }>;
  /** 是否必须切下一章才能继续叙事 */
  mustAdvanceChapter: boolean;
}

const ARCHIVE_KEY = "__viewers__";

/**
 * 换人闸门。没死就换 → 一票否决，理由说清楚。
 */
export function canSwitchViewer(ctx: SwitchContext, target: string | null): { ok: boolean; reason?: string } {
  if (!ctx.protagonistDead) {
    return { ok: false, reason: "主角还活着——换人只在主角死亡判定成立后开放" };
  }
  if (target && !String(target).trim()) {
    return { ok: false, reason: "没有指定要扮演的人" };
  }
  return { ok: true };
}

/**
 * 从角色卡自己的 relations[] 派生"我这一视角的账"。
 * 卡片里写了几条就是几条；没写的方向空着（不复制旧视角的账）。
 */
export function deriveViewerRelations(sheet: SheetWithViewerRelations | undefined): RelationMap {
  const out: RelationMap = {};
  if (!sheet) return out;
  for (const r of sheet.relations || []) {
    if (!r?.name) continue;
    out[r.name] = {
      level: typeof r.level === "number" ? r.level : undefined,
      reason: r.relation || undefined,
    };
  }
  return out;
}

/**
 * 换人主逻辑。
 *
 * @param mode "accept-death" 接受死亡转视角 | "take-over" 换扮演指定者
 * @param target take-over 时要扮演的人（如杀死主角的人）
 */
export function resolveViewerSwitch(
  ctx: SwitchContext,
  mode: "accept-death" | "take-over",
  target?: string,
): SwitchResult {
  const t = target?.trim() || null;
  const gate = canSwitchViewer(ctx, mode === "take-over" ? t : null);
  if (!gate.ok) {
    return {
      ok: false,
      reason: gate.reason,
      narrativeMode: "first",
      playAsName: ctx.currentViewer,
      relations: ctx.currentRelations,
      sheetPatches: {},
      mustAdvanceChapter: false,
    };
  }

  // 1. 旧视角的好感账归档到旧主角卡（保留证据，不丢历史）
  const oldSheet = ctx.sheets[ctx.currentViewer] || {};
  const oldArchives: ViewerRelations = { ...(oldSheet.viewRelations || {}) };
  oldArchives[ctx.currentViewer] = { ...ctx.currentRelations };
  const patches: Record<string, { viewRelations?: ViewerRelations }> = {
    [ctx.currentViewer]: { viewRelations: oldArchives },
  };

  if (mode === "accept-death") {
    // 接受死亡：不再扮演任何人，转上帝/第三人称目送——账归档后清空当前账，
    // 因为"我"已经不在场，继续用某个人的好感度写正文就是冒充。
    return {
      ok: true,
      narrativeMode: "third",
      playAsName: null,
      relations: {},
      sheetPatches: patches,
      mustAdvanceChapter: true,
    };
  }

  // 2. 换人：新视角的账从他自己的档案派生；档案没记就空着。
  const next = t!;
  const nextSheet = ctx.sheets[next];
  const nextRelations = deriveViewerRelations(nextSheet);
  patches[next] = { viewRelations: { ...(nextSheet?.viewRelations || {}), [next]: nextRelations } };

  return {
    ok: true,
    narrativeMode: "first", // 仍演一个人，用第一/第二人称写他
    playAsName: next,
    relations: nextRelations,
    sheetPatches: patches,
    mustAdvanceChapter: true,
  };
}

/**
 * 语义降级：名字还不够建卡时，给一句人话简介，而不是报错或空白。
 * 用户口径："如果不够建立卡，可以只给语义，比如点击其，简介是1个路人--（其简介）"
 */
export function semanticBrief(name: string, opts: {
  admitted: boolean;
  description?: string;
  reason?: string;
}): { title: string; brief: string; admitted: boolean } {
  const n = (name || "").trim() || "此人";
  const desc = (opts.description || "").trim();
  if (opts.admitted) {
    return { title: n, brief: desc || "档案尚未填写", admitted: true };
  }
  // 不够建卡：不造假档案，只把语义（引擎描述）摆出来
  return {
    title: `路人 · ${n}`,
    brief: desc ? `${desc}（尚未建立角色卡）` : `${opts.reason || "尚未被正式收录"}，只有这一点印象`,
    admitted: false,
  };
}

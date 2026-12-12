/**
 * 同人一键开演 —— 游戏模式建本动作。
 *
 * 只做一件事：把装配好的卡片 → buildSagaPayload → POST /api/game/saga → 拿到 sagaId。
 * 走的是探讨模式已验证的那条链（mode=explore），不新增后端、不复制映射逻辑。
 * 卡片怎么装配（预设/原作解析/自创角色/在场闸门）全部在 ./cards.ts，本文件不重复判断。
 */
import { buildSagaPayload } from "@/core/game/world-setup";
import { FANFIC_PRESET_TITLE } from "@/core/game/fanfic-preset";
import { assembleFanficCards, type AssembleFanficOptions } from "./cards";

/** 同人世界的地图骨架：一行一条链、最外层在前（真机：不能把地图卡正文塞进 geoChain） */
export const FANFIC_GEO_CHAIN = "鲁恩王国 › 廷根｜鲁恩王国 › 贝克兰德｜灰雾之上";

export type StartFanficOptions = AssembleFanficOptions & {
  /** 建本标题；留空用预设标题 */
  title?: string;
  /** 世界地图骨架；留空用《诡秘之主》的三层链 */
  geoChain?: string;
};

/** 地图骨架：关掉示例预设时不得套用《诡秘之主》的链（纯函数，可单测） */
export function resolveGeoChain(presetOn: boolean | undefined, geoChain?: string): string | undefined {
  return geoChain?.trim() || (presetOn === false ? undefined : FANFIC_GEO_CHAIN);
}

export interface FanficStartResult {
  ok: boolean;
  sagaId?: string;
  error?: string;
}

/**
 * 建本。返回 sagaId 而不是直接 router.push——让各入口决定怎么跳
 * （首页要带 ?fresh=1 走出发前确认，门厅可以直接进）。
 */
export async function startFanficGame(opts: StartFanficOptions = {}): Promise<FanficStartResult> {
  try {
    const adopted = assembleFanficCards(opts);

    // buildSagaPayload 已经处理：主角排第一、按名去重、assistant 卡转世界书、
    // playAsName 从主角卡提。geoChain 显式给：预设地图卡正文是设定说明不是链。
    // 关掉示例预设时不能套用《诡秘之主》的地图链（真机：自创原作的开局地图变成廷根）。
    const payload = buildSagaPayload(adopted, {
      title: opts.title?.trim() || FANFIC_PRESET_TITLE,
      playAsName: opts.playAs?.trim() || undefined,
      geoChain: resolveGeoChain(opts.presetOn, opts.geoChain),
    });

    const res = await fetch("/api/game/saga", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.saga?.id) {
      return { ok: false, error: data?.error || `建本失败（HTTP ${res.status}）` };
    }
    return { ok: true, sagaId: data.saga.id as string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "网络错误" };
  }
}

// 兼容旧引用：闸门实现已迁到 ./cards.ts，这里保留导出避免调用方改动
export { gateOpeningCast } from "./cards";

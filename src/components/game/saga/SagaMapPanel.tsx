"use client";

/**
 * 游戏本地图 · 右栏窄栏（2026-12-02 简化）
 *
 * 全屏嵌套地图（SagaMapFull）落地后，这里的职责收敛到三件事：
 *   · 我在哪（完整地址，世界 › 州 › 城）；
 *   · 展开地图（浏览整棵树 / 看层级 / 地点图，都在全屏里做）；
 *   · 这儿有什么（PlaceContent，探索与据点）。
 *
 * 旧版窄栏里的 2 列格子表、面包屑导航、「与你的关系」清单全部删掉：
 * 全屏地图已覆盖浏览与前往，窄栏再摆一份格子就是同一功能的第二种模式——
 * 两种模式 = 两处要同步的逻辑 = 两处会漂的 UI（2026-12-02 用户令「不要冗余」）。
 *
 * 人在哪去看「人」那一栏——一张图不该同时当户口册（口径不变）。
 */

import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/ui/icons";
import type { SagaMap } from "@/core/game/saga-map";
import { SagaMapFull } from "./SagaMapFull";

const EMPTY: SagaMap = {
  cols: 1,
  rows: 1,
  cells: [null],
  unplaced: [],
  relations: [],
  stats: { places: 0, people: 0, placed: 0, unplaced: 0 },
};

interface Props {
  sessionId: string | null;
  /** 轮次变化时重取（有人移动/关系变化会立刻反映） */
  round: number;
  /** 点「前往」→ 真的走一趟（位置写进存档，正文演算判定到不到） */
  onGoto?: (name: string, hint?: string) => void;
  /** 后端权威当前位置（故事里的时间由叙事决定，地图不再冒充算得准） */
  currentPlace?: string;
}

export function SagaMapPanel({ sessionId, round, onGoto, currentPlace }: Props) {
  const [map, setMap] = useState<SagaMap>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);

  const load = useCallback(async () => {
    if (!sessionId) return;
    try {
      const r = await fetch(`/api/game/scene?sessionId=${encodeURIComponent(sessionId)}`);
      const d = await r.json();
      if (d?.ok) setMap(d.map || EMPTY);
    } catch {
      /* 保持上次数据 */
    } finally {
      setLoaded(true);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load, round]);

  if (!sessionId) {
    return <p className="text-[11px] text-[var(--nv-text-tertiary)]">开始游戏后可查看地图</p>;
  }

  const here = map.nest?.here || currentPlace || "";
  const world = map.nest?.world || "";
  const placeCount = map.stats.places;

  return (
    <div className="space-y-3">
      {/* 我在哪：完整地址，不是坐标。所在由引擎随正文更新，这里只读 */}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--nv-surface-2)] px-2 py-1.5">
        <span className="shrink-0 font-serif text-[11px] text-[var(--nv-creative)]">此地</span>
        <span className="min-w-0 flex-1 truncate text-right text-[10px] text-[var(--nv-text-secondary)]" title={here || "所在不详"}>
          {here ? here : "所在不详——正文走到哪儿，这儿就跟到哪儿"}
        </span>
      </div>

      {/* 展开地图：浏览整棵树、看层级、前往别处、地点图——一个入口 */}
      <button
        onClick={() => setFullOpen(true)}
        className="group flex w-full items-center gap-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]/60 px-3 py-2.5 text-left transition-colors hover:bg-[var(--nv-surface-3)]"
        title="展开地图：看层级、前往别处、给地方画图"
      >
        <Icon name="map" size={14} className="shrink-0 translate-y-[1px] text-[var(--nv-creative)]" />
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] font-medium text-[var(--nv-text-primary)]">展开地图</span>
          <span className="block text-[9.5px] leading-snug text-[var(--nv-text-tertiary)]">
            {world ? `${world} · ` : ""}
            {loaded ? `${placeCount} 处已知` : "正在铺开…"}
            {placeCount > 0 ? " · 点哪儿去哪儿，到不到由正文判" : ""}
          </span>
        </span>
        <span className="shrink-0 text-[10px] text-[var(--nv-text-tertiary)] transition-colors group-hover:text-[var(--nv-creative)]">›</span>
      </button>

      {/* 这儿有什么（P3）：地图回答"我在哪"，这一块回答"这地方有什么" */}
      {sessionId && <PlaceContent sessionId={sessionId} round={round} />}

      {/* 全屏嵌套地图 */}
      {fullOpen && (
        <SagaMapFull
          open={fullOpen}
          onClose={() => setFullOpen(false)}
          sessionId={sessionId}
          currentPlace={currentPlace || ""}
          onGoto={(name, hint) => onGoto?.(name, hint)}
          round={round}
        />
      )}
    </div>
  );
}

/**
 * 「这儿有什么」（P3，2026-11-23）
 *
 * 用户定调：秘境要有名字、探索要有后果、据点要能出东西；
 * 前端不要花里胡哨，一个入口回答一个问题。
 *
 * 所以这里只有三样东西：
 *   ① 脚下这处是什么（名字 + 一句状态 + 三段进度）；
 *   ② 两个动作：「往里走」推一段、「占下来」变成自己的；
 *   ③ 没有内容的地方 → 「打听一处」（零模型的确定性生成，不是凭空变出宝贝）。
 *
 * 不新增模型调用：叙述由正文写，这里只改状态。
 */
function PlaceContent({ sessionId, round }: { sessionId: string; round: number }) {
  interface AssetRow {
    name: string; kind: string; danger: number; progress: number;
    exhausted?: boolean; owner?: string; near?: string; line: string;
  }
  const [here, setHere] = useState("");
  const [hereAsset, setHereAsset] = useState<AssetRow | null>(null);
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/game/world/place?sessionId=${encodeURIComponent(sessionId)}`);
      const d = await r.json();
      if (d?.ok) {
        setHere(d.here || "");
        setHereAsset(d.hereAsset || null);
        setAssets(d.assets || []);
      }
    } catch {
      /* 读不到就空着：这一块不该让整张地图打不开 */
    }
  }, [sessionId]);

  useEffect(() => { void load(); }, [load, round]);

  const call = async (action: "discover" | "explore" | "claim") => {
    if (busy) return;
    setBusy(action);
    setMsg(null);
    try {
      const r = await fetch("/api/game/world/place", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action,
          // 明确指出是这一处：脚下可能同时挂着两处（一处探空、一处没动）
          ...(action !== "discover" && hereAsset ? { name: hereAsset.name } : {}),
        }),
      });
      const d = await r.json();
      if (!r.ok || !d?.ok) {
        setMsg(d?.error || "没成");
        return;
      }
      setMsg(d.note || "");
      await load();
    } catch (e: any) {
      setMsg(e?.message || "没成");
    } finally {
      setBusy(null);
    }
  };

  const others = assets.filter((a) => a.name !== hereAsset?.name).slice(0, 4);
  const done = !!hereAsset && (hereAsset.progress >= 3 || hereAsset.exhausted);

  return (
    <section>
      <p className="mb-1 text-[9px] text-[var(--nv-text-tertiary)]">
        这儿有什么{here ? `（${here}）` : ""}
      </p>

      {hereAsset ? (
        <div className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]/50 px-2.5 py-2">
          <div className="flex items-baseline gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--nv-text-primary)]">
              {hereAsset.name}
            </span>
            <span className="shrink-0 text-[9px] text-[var(--nv-text-tertiary)]">{hereAsset.line}</span>
          </div>

          {/* 三段进度：不画进度条，三个方块就够看 */}
          <div className="mt-1.5 flex items-center gap-1">
            {[1, 2, 3].map((i) => (
              <span
                key={i}
                className={`h-1.5 w-6 ${hereAsset.progress >= i ? "bg-[var(--nv-creative)]" : "bg-[var(--nv-surface-3)]"}`}
              />
            ))}
            <span className="ml-1 text-[9px] text-[var(--nv-text-muted)]">
              {hereAsset.exhausted ? "探到底了" : `第 ${Math.min(hereAsset.progress + 1, 3)} 段`}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {!done && (
              <button
                onClick={() => void call("explore")}
                disabled={!!busy}
                className="rounded bg-[var(--nv-creative)] px-2 py-1 text-[10px] text-white disabled:opacity-50"
              >
                {busy === "explore" ? "往里走…" : "往里走"}
              </button>
            )}
            {!hereAsset.owner && !hereAsset.exhausted && (
              <button
                onClick={() => void call("claim")}
                disabled={!!busy}
                className="rounded border border-[var(--nv-border-2)] px-2 py-1 text-[10px] text-[var(--nv-text-secondary)] disabled:opacity-50"
              >
                {busy === "claim" ? "占…" : "占下来"}
              </button>
            )}
            {hereAsset.owner && (
              <span className="self-center text-[9.5px] text-[var(--nv-text-tertiary)]">这是{hereAsset.owner}的地方</span>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-[var(--nv-border-2)]/60 px-2.5 py-2">
          <p className="text-[9.5px] leading-snug text-[var(--nv-text-muted)]">
            这地方没什么可探的。可以打听一下附近有没有东西——有名字的地方才值得走一趟。
          </p>
          <button
            onClick={() => void call("discover")}
            disabled={!!busy}
            className="mt-1.5 rounded border border-[var(--nv-border-2)] px-2 py-1 text-[10px] text-[var(--nv-text-secondary)] disabled:opacity-50"
          >
            {busy === "discover" ? "打听…" : "打听一处"}
          </button>
        </div>
      )}

      {msg && <p className="mt-1 text-[9.5px] leading-snug text-[var(--nv-text-secondary)]">{msg}</p>}

      {others.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {others.map((a) => (
            <li key={a.name} className="flex items-baseline gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--nv-text-secondary)]">{a.line}</span>
              {a.near && <span className="shrink-0 text-[9px] text-[var(--nv-text-muted)]">在{a.near}附近</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

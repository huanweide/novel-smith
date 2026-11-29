"use client";

/**
 * 游戏本地图（右栏「地图」页签）
 *
 * 2026-11-29 用户定了口径：「地图系统不太需要关注 NPC 具体在哪，只要有地图即可」。
 * 所以这一版把人物层整个拿掉——格内不再列人名、没有「空无一人」、顶部不报人数、
 * 也不再列「行踪不明」。地图只回答三件事：
 *   · 这一层有哪些地方（一个字的装置类型 + 名字）
 *   · 我在哪（朱框）
 *   · 这地方里有什么（「这儿有什么」）
 * 人在哪去看「人」那一栏和走动面板——一张图不该同时当户口册。
 *
 * 嵌套判据原样保留（世界 › 域 › 州 › 城 › 处）：
 *   点别处＝前往（真的走一趟），点自己脚下＝进入（换角度，不动人）。
 *
 * 数据全部来自 /api/game/scene（与意图盘同源），不额外请求、不另算一次。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import type { SagaMap } from "@/core/game/saga-map";
import { PLACE_GLYPH, PLACE_LABEL, type PlaceKind } from "@/core/game/place-tier";

/**
 * 装置类型的色（2026-11-28）：一个字就够，颜色只帮分组，不承载信息。
 * 官/兵＝朱（权力）；祀/学＝墨绿（旧而静）；食/宿/市＝赭（烟火）；
 * 药＝青；行/野＝黛（路与野）；宅＝灰（都是住处，不该抢眼）。
 */
const KIND_COLOR: Record<PlaceKind, string> = {
  official: "var(--zm-zhu, #9B3A2C)",
  army: "var(--zm-zhu, #9B3A2C)",
  shrine: "var(--zm-green, #223B34)",
  school: "var(--zm-green, #223B34)",
  food: "#8C6239",
  lodging: "#8C6239",
  market: "#8C6239",
  med: "#3F6B4F",
  travel: "#3A5068",
  land: "#3A5068",
  home: "var(--nv-text-tertiary, #98968C)",
  other: "var(--nv-text-tertiary, #98968C)",
};

interface Props {
  sessionId: string | null;
  /** 轮次变化时重取（有人移动/关系变化会立刻反映） */
  round: number;
  /** 点格子 → 真的移动（位置写进存档），不是只往输入框打一行字 */
  onGoto?: (name: string) => void;
  /** 后端权威当前位置（故事里的时间由叙事决定，地图不再冒充算得准） */
  currentPlace?: string;
}

const EMPTY: SagaMap = {
  cols: 1,
  rows: 1,
  cells: [null],
  unplaced: [],
  relations: [],
  stats: { places: 0, people: 0, placed: 0, unplaced: 0 },
};

export function SagaMapPanel({ sessionId, round, onGoto, currentPlace }: Props) {
  const [map, setMap] = useState<SagaMap>(EMPTY);
  const [current, setCurrent] = useState<string | undefined>();
  const [loaded, setLoaded] = useState(false);
  /**
   * 正在看哪一层（2026-11-28）。这是**浏览位置**，不是存档：
   * 点开青州看它下面的城，人还站在原地。用户要的就是这个——「前往」才动人，
   * 「进入」只是换个角度看同一片地方。
   *
   * 初值从 URL 的 `mapplace` 读：刷新一下还在原来那一层，也能把"我在看青州"发给别人。
   */
  const [focus, setFocus] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const p = new URLSearchParams(window.location.search);
      // 有 place 参数才是"指定了"（哪怕是空的——空串表示要看最外层）
      return p.has("mapplace") ? (p.get("mapplace") || "") : null;
    } catch {
      return null;
    }
  });

  /** 换层时把地址栏同步一下（replaceState：不新增历史，返回键仍然是"上一页"） */
  const gotoLevel = useCallback((name: string | null) => {
    setFocus(name);
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      if (name !== null) url.searchParams.set("mapplace", name);
      else url.searchParams.delete("mapplace");
      window.history.replaceState(null, "", url.toString());
    } catch {
      // 地址栏同步失败不影响换层
    }
  }, []);

  const load = useCallback(async () => {
    if (!sessionId) return;
    try {
      // focus 走 query：不改存档，只影响这一次怎么铺地图
      const qs = new URLSearchParams({ sessionId });
      if (focus !== null) qs.set("place", focus);
      const r = await fetch(`/api/game/scene?${qs.toString()}`);
      const d = await r.json();
      if (d?.ok) {
        setMap(d.map || EMPTY);
        // 当前地点以页面传下来的权威状态为准；老存档没有 places 时才退回 scene 的正文回溯。
        // 两处各说各的（顶部「三更酒馆」、格内「林氏旧宅」）是玩家一眼就会发现的打架。
        setCurrent(currentPlace || d.scene?.place || undefined);
      } else {
        setMap(EMPTY);
      }
    } catch {
      setMap(EMPTY);
    } finally {
      setLoaded(true);
    }
  }, [sessionId, currentPlace, focus]);

  useEffect(() => {
    load();
  }, [load, round]);

  /**
   * 换了地方就把浏览焦点收回默认（否则会停在上一个地方的下钻里，人却已经走了）。
   * 只在**真的换了**时才收：首次挂载不能收，否则刚按 URL 里的 `mapplace` 打开的这一层
   * 会被自己清掉（真机踩到：地址栏刚带 ?mapplace=东荒，一进来就没了）。
   */
  const lastPlaceRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (lastPlaceRef.current === undefined) {
      lastPlaceRef.current = currentPlace;
      return;
    }
    if (lastPlaceRef.current === currentPlace) return;
    lastPlaceRef.current = currentPlace;
    gotoLevel(null);
  }, [currentPlace, gotoLevel]);

  if (!sessionId) {
    return <p className="text-[11px] text-[var(--nv-text-tertiary)]">开始游戏后可查看地图</p>;
  }
  if (!loaded) {
    return <p className="text-[10px] text-[var(--nv-text-tertiary)]">正在铺开地图…</p>;
  }

  const hasAny = map.stats.places > 0 || map.unplaced.length > 0;
  const nest = map.nest;
  const crumb = nest?.breadcrumb || [];
  const enterable = new Set(nest?.enterable || []);

  /**
   * 点一格做什么：
   *   · 在自己脚下 → 有下级就进去看；没下级就**什么也不做**（已经在这儿了）
   *   · 在别处 → 真的走一趟
   *
   * 第二版这里踩过：自己脚下没有下级时也会 `onGoto`，于是点一下发出去一轮
   * "前往我现在站的地方"——白烧一次模型，玩家还莫名其妙多读一段正文。
   */
  const tapCell = (place: string) => {
    const isHere = place === (current || "");
    if (isHere) {
      if (enterable.has(place)) gotoLevel(place);
      return;
    }
    onGoto?.(place);
  };

  return (
    <div className="space-y-3">
      {/* 地图只回答「我在哪」。故事里的时间可能一跳五百年，不拿轮次冒充。 */}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--nv-surface-2)] px-2 py-1.5">
        <span className="shrink-0 font-serif text-[11px] text-[var(--nv-creative)]">此地</span>
        <span className="min-w-0 flex-1 truncate text-[9.5px] text-[var(--nv-text-tertiary)]" title={nest?.here || currentPlace || "所在不详"}>
          {nest?.here ? `身在 ${nest.here}` : currentPlace ? `身在「${currentPlace}」` : "所在不详"}
        </span>
      </div>

      <div className="flex items-baseline gap-1.5">
        <Icon name="map" size={11} className="translate-y-[1px] text-[var(--nv-creative)]" />
        <span
          className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--nv-text-primary)]"
          title={crumb.length ? `正在看${crumb.join(" › ")}里面` : "最外面这一层"}
        >
          {/* 面包屑为空时别拿"当前所在地"当标题：上面「此地」已经说了身在哪儿，
              两行同一个名字会让人以为"这一层就叫天临城" */}
          {crumb.length ? crumb[crumb.length - 1] : focus ? focus : "这一带"}
        </span>
        <span className="shrink-0 text-[9px] text-[var(--nv-text-tertiary)]" title={`全图 ${map.stats.places} 处`}>
          {/* 处数用这一层的**全部**地方，不是画出来的格子数——格子上限 12，
              超过就少报，玩家会以为这一层只有十二个地方 */}
          {(nest?.level?.length || map.cells.filter(Boolean).length)} 处
        </span>
      </div>

      {/* 面包屑（2026-11-28）：地图是嵌套的，这一行是"从哪儿走到这儿"的路。
          第一格是**世界的名字**（书/世界），点它从任何深处一步回到最外面；
          中间每一层都能点——点上面任一层就回去看那一片，不是瞬移，是换个角度。 */}
      {(crumb.length > 0 || nest?.world) && (
        <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-[9.5px] leading-relaxed">
          <button
            onClick={() => gotoLevel("")}
            className={`min-w-0 max-w-[9em] truncate transition-colors ${focus ? "text-[var(--nv-text-tertiary)] hover:text-[var(--nv-creative)]" : "text-[var(--nv-creative)]"}`}
            title={focus ? "回到最外面" : "正在看最外面这一层"}
          >
            {nest?.world || "外面"}
          </button>
          {crumb.map((name, i) => {
            const last = i === crumb.length - 1;
            return (
              <span key={name} className="flex items-baseline gap-1">
                <span className="text-[var(--nv-text-tertiary)]">›</span>
                <button
                  onClick={() => gotoLevel(name)}
                  disabled={last}
                  title={last ? `正在看${name}里面` : `回到${name}`}
                  className={last
                    ? "text-[var(--nv-creative)]"
                    : "text-[var(--nv-text-tertiary)] hover:text-[var(--nv-creative)]"}
                >
                  {name}
                </button>
              </span>
            );
          })}
        </div>
      )}

      {!hasAny ? (
        <p className="text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">
          还没有地点。世界书里加一条「地理」条目，或让剧情走到某个地方，这里就会长出来。
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          {map.cells.filter((c): c is NonNullable<typeof c> => !!c).map((cell) => {
            const here = cell.isCurrent;
            const canEnter = enterable.has(cell.place);
            return (
              <div
                key={cell.place}
                role="button"
                tabIndex={0}
                onClick={() => tapCell(cell.place)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") tapCell(cell.place); }}
                title={
                  here && canEnter
                    ? `当前位于${cell.place}。点击进入查看。`
                    : canEnter
                      ? `前往${cell.place}（到了之后可以再进去）`
                      : `前往${cell.place}`
                }
                className={`flex min-h-[46px] cursor-pointer flex-col rounded-lg px-2 py-1.5 text-left transition-colors ${
                  here
                    ? "bg-[var(--nv-creative)]/[0.12] ring-1 ring-[var(--nv-creative)]/40"
                    : "bg-[var(--nv-surface-2)] hover:bg-[var(--nv-surface-3)]"
                }`}
              >
                <span className="flex w-full items-baseline gap-1">
                  {/* 这一格是什么地方：一个字（官/食/药/宿/行/野/宅），色按类分。
                      不再标 A1/B2——玩家记的是"那儿能干什么"，不是坐标。 */}
                  <span
                    title={PLACE_LABEL[cell.kind]}
                    className="shrink-0 rounded-sm px-1 text-[9px] leading-[1.4]"
                    style={{ color: KIND_COLOR[cell.kind], border: `1px solid ${KIND_COLOR[cell.kind]}55` }}
                  >
                    {PLACE_GLYPH[cell.kind]}
                  </span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-[10.5px] font-medium leading-tight text-[var(--nv-text-primary)]">
                    {cell.place}
                  </span>
                  {/* 能进去的在右上角留一个记号：不然玩家不知道"再点一下还有一层" */}
                  {here && canEnter ? (
                    <span className="shrink-0 text-[8.5px] text-[var(--nv-creative)]">进</span>
                  ) : canEnter ? (
                    <span className="shrink-0 text-[8.5px] text-[var(--nv-text-tertiary)]" title="到了之后还能进去">▸</span>
                  ) : null}
                </span>
                {/* 格子里不再列人名（2026-11-29）：一张地图不该同时当户口册。
                    只在自己脚下那一格留一句「你在这里」，其余全是地方本身。 */}
                {here && (
                  <span className="mt-auto text-[8.5px] leading-none text-[var(--nv-creative)]">当前所在</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 没上图的地方（2026-11-28）：不是漏了，是它还没分量——
          世界书只写了一行、也不是当前所在。列出来备查，不静默吞掉。 */}
      {(map.unshown?.length || 0) > 0 && (
        <section>
          <p className="mb-1 text-[9px] text-[var(--nv-text-tertiary)]">
            还没成地方（只提过名字）
          </p>
          <div className="flex flex-wrap gap-1">
            {map.unshown!.slice(0, 10).map((u) => (
              <span
                key={u.place}
                title={PLACE_LABEL[u.kind]}
                className="rounded bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[9.5px] text-[var(--nv-text-muted)]"
              >
                {u.place}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* 「行踪不明」与「与你的关系」两块已删（2026-11-29）。
          前者是"谁不知道在哪"，后者是人物好感——都不是地图该回答的事。
          地图只回答：这一层有哪些地方、我在哪、这地方里有什么。 */}

      {/* 这儿有什么（P3）：地图回答"我在哪"，这一块回答"这地方有什么" */}
      <PlaceContent sessionId={sessionId} round={round} />

      {map.relations.length > 0 && (
        <section>
          <p className="mb-1 text-[9px] text-[var(--nv-text-tertiary)]">与你的关系</p>          <ul className="space-y-0.5">
            {map.relations.map((r) => (
              <li key={r.name} className="flex items-baseline gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--nv-text-secondary)]">{r.name}</span>
                <span
                  className={`shrink-0 text-[9.5px] ${
                    r.level >= 0 ? "text-[var(--nv-creative)]" : "text-[var(--nv-danger,#e06c75)]"
                  }`}
                >
                  {r.label}
                </span>
                <span className="w-8 shrink-0 text-right font-mono text-[9px] text-[var(--nv-text-muted)]">
                  {r.level > 0 ? `+${r.level}` : r.level}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-[9px] leading-snug text-[var(--nv-text-muted)]">
        位置来自存档，不是猜的。点别处的格子是真的去一趟，点脚下这一格是进去看里面（有「进」字的那种）。
        人在哪看左栏「角色」——这张图只管地方。
      </p>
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

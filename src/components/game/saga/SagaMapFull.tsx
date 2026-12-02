"use client";

/**
 * 全屏嵌套地图（2026-12-02）——地图展开后的样子，示范页（_design/地图嵌套示范）定版的架构落地。
 *
 * 与右栏窄栏的分工：窄栏只回答「我在哪 + 这儿有什么」，浏览整棵树、看层级、
 * 看地点图都在这里。一个入口回答一类问题，不做两个重复的地图。
 *
 * 交互（示范页 v6 定版）：
 *   · 点块＝选定（顺势聚焦到中央）→ 底栏出动作；
 *   · 「前往」＝真的走一趟（发正文判定，到不到由正文演算）；
 *   · 「进入」＝换角度看这一层（不动人）；徽标 hover 显示「进入 ›」；
 *   · 「画一张图」＝走设置里的生图后端（与角色/物品同一管线），404 回退字形占位；
 *   · Esc＝取消选定 → 退回上一层 → 关闭。
 *
 * 数据一次拿整棵树（/api/game/map），切层本地完成；新地点是引擎/世界书落库后
 * 下次打开自动归位（融入子集 / 成为父集 / 新建根），这里没有任何「塞入」按钮——
 * 归类是引擎的活，界面只呈现。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAP_W,
  MAP_H,
  FOCUS_FILL_ENTER,
  FOCUS_FILL_SELECT,
  focusTransform,
  fitTransform,
  layoutMap,
  type MapNodeLite,
} from "@/core/game/map-view";

interface MapNodeDto extends MapNodeLite {
  tierLabel: string;
  note: string;
  brief: string;
  loreChars: number;
  avatarVersion: number;
  visits: number;
}

interface MapData {
  world: string;
  current: string;
  address: string;
  /** 设置里的「地图地点生图」开关（关掉＝收起画图按钮，与后端 409 同一把闸） */
  imageOn: boolean;
  nodes: Record<string, MapNodeDto>;
  roots: string[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  /** 独立页回链用（画图中心挂在哪本游戏本下） */
  sagaId?: string;
  /** 后端权威当前位置 */
  currentPlace: string;
  /** 点「前往」→ 发正文判定（真的走一趟） */
  onGoto: (name: string, hint?: string) => void;
  /** 轮次变化时重取（正文演算可能长出新地点/更新所在） */
  round: number;
}

export function SagaMapFull({ open, onClose, sessionId, sagaId, currentPlace, onGoto, round }: Props) {
  const [data, setData] = useState<MapData | null>(null);
  const [focusId, setFocusId] = useState(""); // ""＝世界根层
  const [lodDepth, setLodDepth] = useState(1);
  const [selId, setSelId] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [pages, setPages] = useState<Record<string, number>>({});
  const [stageSize, setStageSize] = useState({ w: 1600, h: 800 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fitElRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((t: string) => {
    setMsg(t);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMsg(""), 2600);
  }, []);

  const load = useCallback(async () => {
    if (!sessionId) return;
    try {
      const r = await fetch(`/api/game/map?sessionId=${encodeURIComponent(sessionId)}`);
      const d = await r.json();
      if (d?.ok) {
        setData({
          world: d.world || "",
          current: d.current || "",
          address: d.address || "",
          imageOn: d.imageOn !== false, // 老响应没有这个字段时按「开」——默认值不许被读不到悄悄降级
          nodes: d.nodes || {},
          roots: d.roots || [],
        });
      }
    } catch {
      /* 打不开就保持上一次的数据；首次打开则空 */
    }
  }, [sessionId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, round]);

  // 舞台实测尺寸（fit 的基准）
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = stageRef.current;
      if (el) setStageSize({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  // fit 层：整画布适配（恒定基准）。所有取景数学都假设这一层已经缩放到位——
  // 真机踩过：这层忘了写 transform（恒 identity），块屏显宽度超视口，徽标全被裁掉
  useEffect(() => {
    if (!open) return;
    const f = fitTransform(stageSize.w, stageSize.h);
    fitElRef.current?.style.setProperty("transform", `translate(${f.tx}px, ${f.ty}px) scale(${f.s})`);
  }, [open, stageSize]);

  // 进入某层时：视距 = 焦点层 + 1（进到哪层哪层才摊开）；选定清空
  const enter = useCallback(
    (name: string) => {
      setFocusId((prev) => {
        if (prev === name) return prev;
        const depth = name ? data?.nodes[name]?.depth ?? 0 : -1;
        setLodDepth(depth + 2); // 焦点层(depth)的下一层(depth+1)摊开 → 阈值取 +2
        setSelId(null);
        setHint("");
        return name;
      });
    },
    [data]
  );

  const breadcrumb = useMemo(() => {
    if (!data) return [];
    const out: Array<{ name: string; label: string }> = [];
    let cursor = focusId;
    const guard = new Set<string>();
    while (cursor && data.nodes[cursor] && !guard.has(cursor)) {
      guard.add(cursor);
      out.unshift({ name: cursor, label: cursor });
      cursor = data.nodes[cursor].parent;
    }
    out.unshift({ name: "", label: data.world || "世界" });
    return out;
  }, [data, focusId]);

  // 布局（纯函数）：焦点层的网格
  const tiles = useMemo(() => {
    if (!data) return [];
    const lite: Record<string, MapNodeLite> = {};
    for (const [name, n] of Object.entries(data.nodes)) {
      lite[name] = { name, parent: n.parent, depth: n.depth, children: n.children, tierLabel: n.tierLabel };
    }
    return layoutMap({ nodes: lite, roots: data.roots, focusId, lodDepth, pages });
  }, [data, focusId, lodDepth, pages]);

  // 取景：fit 层已做整画布适配；根层 world 原样；焦点层用 focusTransform 聚焦
  useEffect(() => {
    if (!open || !data) return;
    const el = worldRef.current;
    if (!el) return;
    const fit = fitTransform(stageSize.w, stageSize.h);
    if (!focusId) {
      el.style.transform = "";
      return;
    }
    // 焦点层：网格整体就是「这一层」——把它当成一个 rect 聚焦
    const xs = tiles.map((t) => t.x);
    const ys = tiles.map((t) => t.y);
    if (!xs.length) return;
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const maxX = Math.max(...tiles.map((t) => t.x + t.w));
    const maxY = Math.max(...tiles.map((t) => t.y + t.h));
    const { tx, ty, s } = focusTransform(
      { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
      stageSize.w,
      stageSize.h,
      fit.s,
      FOCUS_FILL_ENTER
    );
    el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  }, [open, data, focusId, tiles, stageSize]);

  // 选定某块：顺势聚焦到它
  const select = useCallback(
    (name: string) => {
      setSelId(name);
      setHint("");
      const el = worldRef.current;
      const tile = tiles.find((t) => t.name === name);
      if (!el || !tile || !data) return;
      const fit = fitTransform(stageSize.w, stageSize.h);
      const { tx, ty, s } = focusTransform(tile, stageSize.w, stageSize.h, fit.s, FOCUS_FILL_SELECT);
      el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    },
    [tiles, data, stageSize]
  );

  const clearSel = useCallback(() => {
    setSelId(null);
    setHint("");
    const el = worldRef.current;
    if (!el || !data) return;
    if (focusId) {
      const xs = tiles.map((t) => t.x);
      if (xs.length) {
        const fit = fitTransform(stageSize.w, stageSize.h);
        const minX = Math.min(...xs);
        const minY = Math.min(...tiles.map((t) => t.y));
        const maxX = Math.max(...tiles.map((t) => t.x + t.w));
        const maxY = Math.max(...tiles.map((t) => t.y + t.h));
        const { tx, ty, s } = focusTransform(
          { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
          stageSize.w,
          stageSize.h,
          fit.s,
          FOCUS_FILL_ENTER
        );
        el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
        return;
      }
    }
    el.style.transform = "";
  }, [data, focusId, tiles, stageSize]);

  // Esc：取消选定 → 回上一层 → 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (selId) return clearSel();
      if (focusId) {
        const parent = data?.nodes[focusId]?.parent || "";
        return enter(parent);
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, selId, focusId, data, enter, clearSel, onClose]);

  /** 生图：走设置里的生图后端（与角色/物品同一管线），成功只更新这一个节点的版本号 */
  const genImage = useCallback(
    async (name: string, roll?: number) => {
      setBusy(true);
      try {
        const r = await fetch("/api/game/places/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, name, ...(roll !== undefined ? { roll } : {}) }),
        });
        const d = await r.json();
        if (!r.ok || !d?.ok) {
          showToast(d?.error || "生成失败——生图后端没连上");
          return;
        }
        setData((prev) =>
          prev ? { ...prev, nodes: { ...prev.nodes, [name]: { ...prev.nodes[name], avatarVersion: Number(d.avatarVersion || 1) } } } : prev
        );
        showToast(`「${name}」的图画好了`);
      } catch (e: any) {
        showToast(e?.message || "生成失败");
      } finally {
        setBusy(false);
      }
    },
    [sessionId, showToast]
  );

  if (!open) return null;

  const sel = selId ? data?.nodes[selId] : null;
  // 所在以 map API 为准（data.current 与场景回溯同源），props 只是唤起前的初值——
  // 真机踩过：page 侧 places 还没轮到更新时 props 是空的，「身在」和「所在」徽标全空
  const current = currentPlace || data?.current || "";
  const isHere = (name: string) => !!current && name === current;
  // 焦点层的底图：这一层自己画过场景图就整幅铺底（示范页的样子），没图用水印字填空
  const focusNode = focusId ? data?.nodes[focusId] : null;
  const backdropImg = focusNode && focusNode.avatarVersion > 0 ? focusNode.avatarVersion : 0;

  return (
    <div className="fixed inset-0 z-[80] flex flex-col items-center overflow-auto" style={{ background: "#E7DCC4" }}>
      {/* 收敛（2026-12-02 用户令「不要这么大，要示范页那种面积」）：
          地图是一张中等卡片居中放，四周留纸——不再整屏糊脸 */}
      <div
        className="flex min-h-0 flex-col"
        style={{
          width: "min(96vw, 820px)",
          height: "min(92vh, 680px)",
          margin: "auto",
          background: "#F2EAD9",
          border: "1px solid rgba(126,104,72,.4)",
          boxShadow: "0 18px 60px rgba(60,45,25,.22)",
        }}
      >
      {/* ── 顶栏：面包屑 + 所在 + 关闭 ── */}
      <header className="flex shrink-0 flex-col border-b" style={{ borderColor: "rgba(126,104,72,.3)", background: "rgba(242,234,217,.97)" }}>
        <div className="flex items-center gap-3 px-5" style={{ height: 46 }}>
          <span className="text-[13px] tracking-[0.2em]" style={{ color: "#7C7161" }}>
            {data?.world || "世界"} · <b style={{ color: "#1F1B15" }}>地图</b>
          </span>
          <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1 overflow-hidden">
            {breadcrumb.map((b, i) => {
              const last = i === breadcrumb.length - 1;
              return (
                <span key={`${b.name || "world"}-${i}`} className="flex items-center gap-1">
                  {i > 0 && <span style={{ color: "#7C7161", opacity: 0.45 }}>›</span>}
                  <button
                    onClick={() => enter(b.name)}
                    disabled={last}
                    title={last ? `正在看${b.label}这一层` : `回到${b.label}`}
                    className="max-w-[12em] truncate border-b border-transparent pb-px font-serif text-[15px] transition-colors"
                    style={{
                      color: last ? "#1F1B15" : "#7C7161",
                      fontWeight: last ? 600 : 400,
                      borderBottomColor: last ? "#1F1B15" : "transparent",
                    }}
                  >
                    {b.label}
                  </button>
                </span>
              );
            })}
          </nav>
          {data?.address && (
            <span className="shrink-0 font-serif text-[12px]" style={{ color: "#4A4238" }} title={data.address}>
              身在 <b style={{ color: "#9B3A2C" }}>{current}</b>
            </span>
          )}
          {sagaId && (
          <a
            href={`/gamesaga/${sagaId}/images`}
            className="shrink-0 border px-3 py-1 text-[12px]"
            style={{ borderColor: "rgba(155,58,44,.4)", color: "#9B3A2C" }}
            title="画图中心：地点/角色/物品批量补图、重画"
          >
            画图中心
          </a>
          )}
          <button
            onClick={onClose}
            className="shrink-0 border px-3 py-1 text-[12px]"
            style={{ borderColor: "rgba(126,104,72,.35)", color: "#4A4238" }}
            title="收起地图（Esc）"
          >
            收起
          </button>
        </div>
      </header>

      {/* ── 舞台 ── */}
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden" onClick={(e) => { if (e.target === e.currentTarget && focusId && !selId) enter(data?.nodes[focusId]?.parent || ""); }}>
        <div ref={fitElRef} style={{ position: "absolute", left: 0, top: 0, transformOrigin: "0 0" }}>
          <div
            ref={worldRef}
            style={{
              position: "relative",
              width: MAP_W,
              height: MAP_H,
              transformOrigin: "0 0",
              transition: "transform .55s cubic-bezier(.22,.72,.18,1)",
              backgroundImage:
                "radial-gradient(rgba(126,104,72,.14) .5px, transparent .5px)",
              backgroundSize: "3px 3px",
            }}
          >
            {focusNode && (
              <div className="nvmap-backdrop">
                {backdropImg > 0 && (
                  <>
                    <img
                      className="nvmap-bimg"
                      src={`/api/game/places/image?sessionId=${encodeURIComponent(sessionId)}&place=${encodeURIComponent(focusId)}&v=${backdropImg}`}
                      alt=""
                      draggable={false}
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.style.display = "none";
                        const mask = img.nextElementSibling as HTMLElement | null;
                        if (mask) mask.style.display = "none";
                      }}
                    />
                    <span className="nvmap-bmask" />
                  </>
                )}
                <div className={`nvmap-bhead${backdropImg > 0 ? " on-img" : ""}`}>
                  <span className="nvmap-btier">{focusNode.tierLabel}</span>
                  <h2>{focusId}</h2>
                  {(focusNode.brief || focusNode.note) && <p>{focusNode.brief || focusNode.note}</p>}
                </div>
                {backdropImg === 0 && (
                  <span className="nvmap-bglyph">
                    {(focusId || "地").replace(/\s/g, "").charAt(0) || "地"}
                  </span>
                )}
              </div>
            )}
            {tiles.map((t) => {
              // 分区头部横带（门牌）：不点、不当格子，只标这一区是什么
              if (t.kind === "zone") {
                return (
                  <div
                    key={`zone-${t.name}-${t.y}`}
                    className="nvmap-zoneband"
                    style={{ left: t.x, top: t.y, width: t.w, height: t.h }}
                  >
                    <span className="nvmap-zoneband-name">{t.name}</span>
                    <span className="nvmap-zoneband-count">{t.count} 处</span>
                  </div>
                );
              }
              const node = data?.nodes[t.name];
              if (!node) return null;
              const here = isHere(t.name);
              const selected = selId === t.name;
              const hasImage = node.avatarVersion > 0 && t.w >= 150 && t.h >= 90;
              const glyphSize = Math.round(Math.max(34, Math.min(140, Math.min(t.w, t.h) * 0.5)));
              const glyphChar = (t.name || "地").replace(/\s/g, "").charAt(0) || "地";
              return (
                <button
                  key={t.name}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selected) return;
                    select(t.name);
                  }}
                  className={`nvmap-tile${hasImage ? " has-img" : ""}`}
                  data-depth={t.depth}
                  style={{
                    left: t.x,
                    top: t.y,
                    width: t.w,
                    height: t.h,
                    borderColor: selected || here ? "rgba(155,58,44,.75)" : "rgba(126,104,72,.4)",
                    boxShadow: selected || here ? "0 0 0 3px rgba(155,58,44,.12)" : undefined,
                  }}
                  title={node.note || node.brief || t.name}
                >
                  {hasImage && (
                    <img
                      className="nvmap-ph"
                      src={`/api/game/places/image?sessionId=${encodeURIComponent(sessionId)}&place=${encodeURIComponent(t.name)}&v=${node.avatarVersion}`}
                      alt=""
                      draggable={false}
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.style.display = "none";
                        const mask = img.nextElementSibling as HTMLElement | null;
                        if (mask) mask.style.display = "none";
                      }}
                    />
                  )}
                  {hasImage && <span className="nvmap-mask" />}
                  {!hasImage && (
                    <span className="nvmap-glyph" style={{ fontSize: glyphSize }}>
                      {glyphChar}
                    </span>
                  )}
                  <span className="nvmap-meta" style={{ position: "absolute", left: 10, top: 8 }}>
                    {node.tierLabel}
                  </span>
                  {here && (
                    <span className="nvmap-here">所在</span>
                  )}
                  {t.childCount > 0 && (
                    <span
                      className="nvmap-lv"
                      onClick={(e) => {
                        e.stopPropagation();
                        enter(t.name);
                      }}
                      title={`进入${t.name}（${t.childCount} 处）`}
                    >
                      <i className="nvmap-lvt">{t.childCount}</i>
                      <i className="nvmap-lvh">进入 ›</i>
                    </span>
                  )}
                  {t.pageCount && t.pageCount > 1 && t.pageKey && (
                    <span className="nvmap-pager">
                      <span
                        data-d="-1"
                        onClick={(e) => {
                          e.stopPropagation();
                          const key = t.pageKey!;
                          setPages((p) => ({ ...p, [key]: Math.max(0, (p[key] || 0) - 1) }));
                        }}
                      >
                        ‹
                      </span>
                      <b>
                        {(t.pageCur || 0) + 1}/{t.pageCount}
                      </b>
                      <span
                        data-d="1"
                        onClick={(e) => {
                          e.stopPropagation();
                          const key = t.pageKey!;
                          setPages((p) => ({ ...p, [key]: (p[key] || 0) + 1 }));
                        }}
                      >
                        ›
                      </span>
                    </span>
                  )}
                  {/* 嵌套预览（示范页的样子）：容器块里直接摆出孩子名牌——
                      「中枢各城」里看得到九座城，点名牌＝选定那个孩子，不用先进去 */}
                  {t.kids && t.kids.length > 0 && (
                    <span className="nvmap-kids">
                      {t.kids.map((k) => (
                        <span
                          key={k}
                          className={`nvmap-kid${isHere(k) ? " here" : ""}${selId === k ? " sel" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (selId !== k) select(k);
                          }}
                          title={`选定${k}`}
                        >
                          {k}
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="nvmap-name">{t.name}</span>
                  {(node.brief || node.note) && !t.kids?.length && (
                    <span className="nvmap-note">{node.brief || node.note}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── 底栏 ── */}
      <footer
        className="flex shrink-0 items-center gap-3 border-t px-5"
        style={{ minHeight: 44, borderColor: "rgba(126,104,72,.25)", background: "linear-gradient(to top, rgba(242,234,217,.99), rgba(242,234,217,.92))" }}
      >
        {sel && selId ? (
          <>
            <div className="flex min-w-0 flex-col leading-tight">
              <span className="text-[9px] tracking-[0.18em]" style={{ color: "#7C7161" }}>
                当前所在
              </span>
              <span className="max-w-[11em] truncate text-[14px] font-semibold" style={{ color: "#1F1B15" }}>
                {current || "—"}
              </span>
            </div>
            <span style={{ color: "#9B3A2C", fontSize: 16 }}>➜</span>
            <div className="flex min-w-0 flex-col leading-tight">
              <span className="text-[9px] tracking-[0.18em]" style={{ color: "#7C7161" }}>
                目的地
              </span>
              <span className="max-w-[11em] truncate text-[14px] font-semibold" style={{ color: "#1F1B15" }}>
                {sel.name}
              </span>
            </div>
            <input
              value={hint}
              onChange={(e) => setHint(e.target.value)}
              placeholder="怎么去、去干啥——可不填，正文按地图语义自行推演"
              className="min-w-0 flex-1 border px-3 py-1.5 font-serif text-[13px] outline-none"
              style={{ borderColor: "rgba(126,104,72,.35)", background: "rgba(251,245,232,.7)", color: "#1F1B15" }}
            />
            <div className="flex shrink-0 gap-2">
              <button
                onClick={() => {
                  onGoto(sel.name, hint.trim() || undefined);
                  onClose();
                }}
                disabled={busy || isHere(selId!)}
                className="px-3.5 py-1.5 text-[13px] tracking-wide"
                style={{ border: "1px solid rgba(155,58,44,.5)", background: "rgba(155,58,44,.06)", color: "#9B3A2C" }}
                title="发一趟正文判定——到不到由世界的回合演算判"
              >
                {isHere(selId!) ? "就在脚下" : "前往"}
              </button>
              {sel.children.length > 0 && (
                <button
                  onClick={() => enter(selId!)}
                  className="px-3.5 py-1.5 text-[13px]"
                  style={{ border: "1px solid rgba(126,104,72,.4)", color: "#4A4238" }}
                  title="换角度看这一层（不动人）"
                >
                  进入
                </button>
              )}
              {data?.imageOn !== false && (
                <button
                  onClick={() => void genImage(selId!, nodeRoll(selId!))}
                  disabled={busy}
                  className="px-3.5 py-1.5 text-[13px]"
                  style={{ border: "1px solid rgba(126,104,72,.4)", color: "#4A4238" }}
                  title="画这处地方的场景图（走设置里的生图后端）"
                >
                  {busy ? "画着…" : sel.avatarVersion > 0 ? "重画" : "画一张图"}
                </button>
              )}
              <button
                onClick={clearSel}
                className="px-3 py-1.5 text-[13px]"
                style={{ border: "1px solid rgba(126,104,72,.4)", color: "#7C7161" }}
              >
                取消
              </button>
            </div>
          </>
        ) : (
          <div className="flex w-full flex-wrap items-center gap-x-4 font-serif text-[12.5px]" style={{ color: "#7C7161" }}>
            <span>点一块选定（顺势滑向中心）→ 底栏「前往」走正文判定</span>
            {selId === null && focusId && <span>点空白处回上一层 · <kbd style={kbdStyle}>Esc</kbd> 逐级退</span>}
            {!focusId && <span>点块进入下一层 · <kbd style={kbdStyle}>Esc</kbd> 收起地图</span>}
          </div>
        )}
      </footer>

      {/* toast */}
      {msg && (
        <div
          className="pointer-events-none fixed left-1/2 z-[90] -translate-x-1/2 px-4 py-2 text-[12.5px] tracking-wide"
          style={{ bottom: 60, background: "#1F1B15", color: "#F6EFE1", opacity: 0.94 }}
        >
          {msg}
        </div>
      )}
      </div>
    </div>
  );
}

/** 重画的变体序号：同一提示词换构图（Kolors 对提示词尾部敏感，跟角色/物品同一招） */
function nodeRoll(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h + Date.now()) % 6;
}

const kbdStyle: React.CSSProperties = {
  fontFamily: "ui-monospace, Menlo, Consolas, monospace",
  fontSize: 10.5,
  border: "1px solid rgba(126,104,72,.35)",
  padding: "1px 5px",
  background: "rgba(251,245,232,.7)",
  margin: "0 2px",
};

"use client";

/**
 * 画图中心（2026-12-02 用户令「设计画图前端界面」）。
 *
 * 三类产物一个地方管：地图（地点）/ 角色 / 物品——
 *   · 每行一个头像位：有图看图，没图看首字色块；
 *   · 勾选（全选也有）→ 底栏出**确认态**：画缺的 / 全部重画，可加一句提示词
 *     （留空＝按档案默认，LLM 自己推演的外貌就是默认值）；
 *   · 串行画：并发必撞 429（真机踩过），一张画完再画下一张，进度实时报；
 *   · 自动生图是另一条路（设置里按类开关，正文里冒出来就画）——这里管的是
 *     「没覆盖到的、不满意的」：补漏与重roll。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { NameGlyph } from "@/components/game/NameGlyph";
import { confirmDialog } from "@/components/ui/toast";

type Cat = "place" | "character" | "item";

interface Row {
  key: string;      // 生成接口的定位键：地点=名字 / 角色=名字 / 物品=cardId
  name: string;
  version: number;  // 0 = 没图
  sub?: string;
}

const CATS: Array<{ v: Cat; label: string; hint: string }> = [
  { v: "place", label: "地图 · 地点", hint: "场景图，无人物无文字" },
  { v: "character", label: "角色", hint: "立绘，按档案外貌" },
  { v: "item", label: "物品", hint: "静物外观图" },
];

export default function SagaImagesPage() {
  const { sagaId } = useParams<{ sagaId: string }>();
  const [cat, setCat] = useState<Cat>("place");
  const [rows, setRows] = useState<Record<Cat, Row[]>>({ place: [], character: [], item: [] });
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"missing" | "all" | null>(null); // 确认态：选好动作等确认
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState<{ done: number; total: number; label: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const next: Record<Cat, Row[]> = { place: [], character: [], item: [] };
    // 地点：跟着最近在玩的那一局走（与地图独立页同一套挑法）
    try {
      const sr = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}`);
      const sd = await sr.json();
      const chapters: Array<{ sessions?: Array<{ id: string; updatedAt: string }> }> = (sd?.saga || sd)?.chapters || [];
      const sess = chapters
        .flatMap((c) => c.sessions || [])
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0];
      if (sess?.id) {
        const mr = await fetch(`/api/game/map?sessionId=${encodeURIComponent(sess.id)}`);
        const md = await mr.json();
        if (md?.ok) {
          next.place = Object.values(md.nodes || {})
            .map((n: any) => ({ key: n.name, name: n.name, version: Number(n.avatarVersion || 0), sub: n.tierLabel }))
            .sort((a, b) => b.version - a.version || a.name.localeCompare(b.name));
        }
        (window as any).__imgSessionId = sess.id;
      }
    } catch { /* 地点拉不到就空着 */ }
    // 角色
    try {
      const cr = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`);
      const cd = await cr.json();
      const sheets: any[] = Array.isArray(cd?.sheets) ? cd.sheets : Object.values(cd?.sheets || {});
      next.character = sheets
        .filter((s) => s?.name)
        .map((s) => ({ key: s.name, name: s.name, version: Number(s.avatarVersion || 0), sub: s.identity || s.role || "" }))
        .sort((a, b) => b.version - a.version || a.name.localeCompare(b.name));
    } catch { /* 角色拉不到就空着 */ }
    // 物品：叙事账本里的 item 卡
    try {
      const nr = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/narrative`);
      const nd = await nr.json();
      const cards: any[] = (nd?.ledger?.worldCards || nd?.worldCards || []).filter((c: any) => c?.category === "item");
      next.item = cards
        .filter((c) => c?.title)
        .map((c) => ({ key: c.id, name: c.title, version: Number(c.avatarVersion || 0), sub: "" }))
        .sort((a, b) => b.version - a.version || a.name.localeCompare(b.name));
    } catch { /* 物品拉不到就空着 */ }
    setRows(next);
    setPicked(new Set());
    setLoading(false);
  }, [sagaId]);

  useEffect(() => {
    void load();
  }, [load]);

  const list = rows[cat];
  const toggle = (key: string) =>
    setPicked((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  const allPicked = list.length > 0 && list.every((r) => picked.has(r.key));

  /** 串行生成：一张画完再画下一张（并发必撞 429，真机踩过） */
  const run = useCallback(
    async (targets: Row[]) => {
      const sessionId = (window as any).__imgSessionId as string | undefined;
      let ok = 0;
      for (let i = 0; i < targets.length; i += 1) {
        const t = targets[i];
        setRunning({ done: i, total: targets.length, label: t.name });
        try {
          let res: Response;
          if (cat === "place") {
            res = await fetch("/api/game/places/image", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sessionId, name: t.key, ...(prompt.trim() ? { prompt: prompt.trim() } : {}) }),
            });
          } else if (cat === "character") {
            res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: t.key, generate: true, ...(prompt.trim() ? { prompt: prompt.trim() } : {}) }),
            });
          } else {
            res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/items/image`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ cardId: t.key, generate: true, ...(prompt.trim() ? { prompt: prompt.trim() } : {}) }),
            });
          }
          const d = await res.json().catch(() => ({}));
          if (res.ok && (d.ok || d.avatarVersion)) ok += 1;
        } catch { /* 这张没画成，继续下一张 */ }
      }
      setRunning(null);
      setMode(null);
      setPrompt("");
      window.alert(`画完了：${ok}/${targets.length} 张成功`);
      await load();
    },
    [cat, prompt, sagaId, load]
  );

  const start = async (kind: "missing" | "all") => {
    const targets = kind === "missing" ? list.filter((r) => r.version === 0) : list;
    const scope = picked.size > 0 ? targets.filter((r) => picked.has(r.key)) : targets;
    if (!scope.length) {
      window.alert(kind === "missing" ? "没有缺图的了——要重画就选「全部重画」" : "这一类还没有东西可画");
      return;
    }
    const ok = await confirmDialog({
      title: `${kind === "missing" ? "补画缺的" : "全部重画"} · ${scope.length} 张`,
      description: `${CATS.find((c) => c.v === cat)?.label} · ${prompt.trim() ? `提示词：${prompt.trim()}` : "不写提示词＝按档案默认画"}。串行画，一张几秒到十几秒，消耗生图额度。`,
      confirmText: "开画",
      cancelText: "再想想",
    });
    if (ok) void run(scope);
  };

  const imgSrc = useMemo(
    () => (r: Row) =>
      cat === "place"
        ? `/api/game/places/image?sessionId=${encodeURIComponent((window as any).__imgSessionId || "")}&place=${encodeURIComponent(r.key)}&v=${r.version}`
        : cat === "character"
          ? `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(r.key)}&v=${r.version}`
          : `/api/game/saga/${encodeURIComponent(sagaId)}/items/image?cardId=${encodeURIComponent(r.key)}&v=${r.version}`,
    [cat, sagaId]
  );

  return (
    <div data-game-theme="paper" className="flex min-h-screen flex-col" style={{ background: "#F2EAD9", color: "#1F1B15" }}>
      <header className="flex items-center gap-3 border-b px-5 py-2.5" style={{ borderColor: "rgba(126,104,72,.3)" }}>
        <Link href={`/gamesaga/${sagaId}/map`} className="text-[12px]" style={{ color: "#655741" }}>
          ‹ 地图
        </Link>
        <b className="text-[14px] tracking-wide">画图中心</b>
        <span className="text-[11px]" style={{ color: "#655741" }}>
          补没画的 · 重画不满意的（自动生图在 设置 · 生图 按类开）
        </span>
      </header>

      <div className="flex gap-1.5 px-5 pt-3">
        {CATS.map((c) => (
          <button
            key={c.v}
            onClick={() => { setCat(c.v); setPicked(new Set()); setMode(null); }}
            className="border px-3 py-1 text-[12px]"
            style={{
              borderColor: cat === c.v ? "#9B3A2C" : "rgba(126,104,72,.4)",
              background: cat === c.v ? "rgba(155,58,44,.08)" : "transparent",
              color: cat === c.v ? "#9B3A2C" : "#4A4238",
            }}
            title={c.hint}
          >
            {c.label} · {rows[c.v].length}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-5 py-3">
        {loading ? (
          <p className="py-8 text-center text-[12px]" style={{ color: "#655741" }}>正在盘点…</p>
        ) : list.length === 0 ? (
          <p className="py-8 text-center text-[12px]" style={{ color: "#655741" }}>这一类还没有东西——先玩起来。</p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {list.map((r) => (
              <button
                key={r.key}
                onClick={() => toggle(r.key)}
                className="relative overflow-hidden border text-left"
                style={{
                  borderColor: picked.has(r.key) ? "#9B3A2C" : "rgba(126,104,72,.35)",
                  boxShadow: picked.has(r.key) ? "0 0 0 2px rgba(155,58,44,.18)" : "none",
                  aspectRatio: "3 / 4",
                }}
                title={`${r.name}${r.version ? " · 已有图" : " · 没图"}`}
              >
                {r.version > 0 ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={imgSrc(r)} alt={r.name} className="absolute inset-0 h-full w-full object-cover" />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <NameGlyph name={r.name} kind={cat === "character" ? "person" : "item"} size={44} />
                  </span>
                )}
                <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-black/55 px-2 py-1 text-[10px] text-white">
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span style={{ color: r.version ? "#C9E8C9" : "#F0C9C9" }}>{r.version ? "有图" : "没图"}</span>
                </span>
                {picked.has(r.key) && (
                  <span className="absolute right-1.5 top-1.5 bg-[#9B3A2C] px-1.5 py-0.5 text-[9px] text-white">已选</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 底栏：确认态（选好动作 + 提示词 + 确认开画） */}
      <footer className="flex flex-wrap items-center gap-2.5 border-t px-5 py-2.5" style={{ borderColor: "rgba(126,104,72,.25)", background: "rgba(242,234,217,.97)" }}>
        <button
          onClick={() => setPicked(allPicked ? new Set() : new Set(list.map((r) => r.key)))}
          className="border px-3 py-1.5 text-[12px]"
          style={{ borderColor: "rgba(126,104,72,.4)", color: "#4A4238" }}
        >
          {allPicked ? "取消全选" : "全选"}
        </button>
        <span className="text-[11px]" style={{ color: "#655741" }}>
          已选 {picked.size || "0"} / {list.length}（不选＝整类按下面动作来）
        </span>
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="给这一批的提示词，可空＝按档案默认画"
          className="min-w-0 flex-1 border px-3 py-1.5 text-[12px] outline-none"
          style={{ borderColor: "rgba(126,104,72,.35)", background: "rgba(251,245,232,.7)" }}
        />
        <button
          onClick={() => setMode(mode === "missing" ? null : "missing")}
          className="border px-3 py-1.5 text-[12px]"
          style={{ borderColor: mode === "missing" ? "#9B3A2C" : "rgba(126,104,72,.4)", color: mode === "missing" ? "#9B3A2C" : "#4A4238" }}
        >
          画缺的
        </button>
        <button
          onClick={() => setMode(mode === "all" ? null : "all")}
          className="border px-3 py-1.5 text-[12px]"
          style={{ borderColor: mode === "all" ? "#9B3A2C" : "rgba(126,104,72,.4)", color: mode === "all" ? "#9B3A2C" : "#4A4238" }}
        >
          全部重画
        </button>
        {mode && (
          <button
            onClick={() => void start(mode)}
            disabled={!!running}
            className="px-3.5 py-1.5 text-[12px] text-white"
            style={{ background: "#9B3A2C" }}
          >
            {running ? `画着 ${running.done + 1}/${running.total}：${running.label}` : `确认开画（${mode === "missing" ? "补缺" : "重画"}）`}
          </button>
        )}
      </footer>
    </div>
  );
}

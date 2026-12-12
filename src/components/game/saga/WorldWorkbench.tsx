"use client";

/**
 * 游戏本 · 世界卡工作台（2026-11-29）
 *
 * 用户原话：「把小说模式的都平移过来就好了，改一点游戏模式的风格＋游戏模式目前的适配即可，
 * 其他都平移过来——功能性、风格、体系架构、端到端，前端可以不一样，后端学习」。
 *
 * 平移的是小说 `components/workspace/WorldPanel.tsx` 那一整套：
 *   15 个板块侧栏（图标 + 名字 + 条数）
 *   板块头（名字 + 一句说明 + 新建）
 *   新建按板块给字段模板（不是空 textarea——这条是小说侧最值钱的地方）
 *   板块内搜索 + 列表/网格两种看法
 *   卡片：标题 / 待审 / 正文摘要 / 触发词 / 注入方式 / 悬停才露的动作
 *   点开就地编辑（小说是弹窗，这里改成右栏——游戏本的空间已经三栏了，
 *   再弹一层窗会在模态上叠模态）
 *
 * 2026-11-29 晚：右栏原来常驻一块「会带哪几条」（召回预览），删了。
 *   它是写本子的人查配置用的工具，玩家一辈子点一次；代价是列表永远只有半屏。
 *   现在只有选中条目时右栏才出现，剩下的宽度全给列表。
 *
 * 不搬的两处，都是因为游戏本已经有更好的：
 *   ① 小说的「上次出现在第几章 → 跳过去」：游戏本的正文是流式渲染的，
 *      没有可跳的锚点；硬做会得到一个点不动的按钮。用「第几轮自动登记」代替。
 *   ② 小说的「角色关系」表单：游戏本的人物关系由引擎按事件自己长
 *      （world-social / npc-trace），手填一张表会和它打架。
 *
 * 数据与动作完全复用叙事账本（/api/game/saga/[id]/narrative），没有第二套真相。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Icon } from "@/components/ui/icons";
import {
  ALL_WORLD_CATEGORIES,
  WORLD_CATEGORY_LABELS,
  type WorldCategory,
} from "@/lib/world-category-classifier";
import type { SagaWorldCard } from "@/core/game/narrative/types";
import { DEPTH_LABEL } from "@/core/game/narrative/types";
/**
 * 点名字定位到哪张卡：和工作台外面共用一条判据（标题 → 触发词 → 包含）。
 * 两处各写一套的话，「照夜刀 → 逆刃刀魂」这种只能在一处生效，另一处继续新建重复卡。
 */
import { matchCardByName } from "@/core/game/card-target";
import { describeImport, useLedger } from "./NarrativePanels";
import {
  GAME_WORLD_MODULES,
  MODULE_BY_KEY,
  buildCardContent,
  factionFigures,
  moduleIcon,
  moduleLabel,
} from "./world-modules";
import { Figure, NameGlyph } from "@/components/game/NameGlyph";

interface Props {
  sagaId: string;
  open: boolean;
  onClose: () => void;
  /** 每轮结束后父级 load() 会递增，用来触发重新拉取 */
  refreshKey?: number;
  /** 从抽屉的板块速览进来时，直接落在这个板块 */
  initialModule?: WorldCategory | null;
  /**
   * 从正文点进来的那个名字（2026-11-30）。
   * 有这张卡就展开它，没有就把「新建」摊开、标题填好——不能只切板块留一片空白。
   */
  initialTitle?: string | null;
  /**
   * 点势力卡上的「主要人物」开那个人的人物卡（2026-11-29）。
   * 只按名字匹配，不建外键：改名/同名的风险远小于"两处必须同步"的维护成本。
   */
  onOpenCharacter?: (name: string) => void;
}

interface Draft {
  title: string;
  category: WorldCategory;
  keys: string;
  content: string;
  /**
   * 外观五要素（2026-11-30 用户：「外观可以革新，用填表来更新状态」）。
   * 只有物品卡用；别的类目这一栏不显示。
   */
  appearance?: { form?: string; material?: string; look?: string; marks?: string; state?: string };
}

/**
 * 抽屉「世界」这一页只放三样：一句人话、几个数、一个入口。
 *
 * 为什么不在这里继续放列表：392px 一列塞 15 个板块 + 搜索 + 卡片，
 * 玩家一屏只能看见两张卡，还得上下滚三次才知道另一边有「新建」。
 * 小说侧同款页面本身就是整页两栏，塞进抽屉只会退化成"能看见、不能用"。
 */
export function WorldSummary({
  sagaId,
  refreshKey,
  onOpen,
}: {
  sagaId: string;
  refreshKey?: number;
  /** 带着板块进去：点「地理地图 1」就直接落在地理那一页，不用进去再找 */
  onOpen: (cat?: WorldCategory) => void;
}) {
  const { data } = useLedger(sagaId, refreshKey);
  const cards = (data?.ledger?.worldCards || []) as SagaWorldCard[];
  const approved = cards.filter((c) => c.reviewStatus === "approved" && c.enabled);
  const residentN = approved.filter((c) => c.depth <= 2).length;
  const pendingN = cards.filter((c) => c.reviewStatus === "pending").length;
  return (
    <div>
      <p className="nv-stage-note">
        世界条目在此管理，作为每轮叙事的设定来源。
      </p>
      <p className="nv-mat-kpi" style={{ display: "block", marginTop: 6 }}>
        共 {cards.length} 条 · 每轮都带 {residentN} · 提到才带 {approved.length - residentN}
        {pendingN > 0 ? ` · 待定 ${pendingN}` : ""}
      </p>

      {/* 板块速览（2026-11-29）：小说侧 WorldPanel 顶上就是这张两列网格。
          抽屉里放得下它，放不下整张卡池——所以这里是"看结构"，工作台里才是"改内容"。 */}
      <div className="nv-wbw-dir">
        {GAME_WORLD_MODULES.map((m) => {
          const n = cards.filter((c) => c.category === m.key).length;
          return (
            <button
              key={m.key}
              className={`nv-wbw-dir-item${n ? "" : " zero"}`}
              onClick={() => onOpen(m.key)}
              title={`${m.desc}——点开直接进这一栏`}
            >
              <Icon name={m.icon} size={12} />
              <span className="nv-wbw-dir-t">{moduleLabel(m.key)}</span>
              <span className="nv-wbw-dir-n">{n}</span>
            </button>
          );
        })}
      </div>

      <button className="zm-wb-open" onClick={() => onOpen()}>
        打开世界卡工作台
      </button>
      <p className="nv-hint">
        工作台为整页视图：左侧分类，中间条目，右侧编辑。
        {pendingN > 0 ? `有 ${pendingN} 条待确认，尚未参与叙事。` : ""}
      </p>
      {data?.seeded === false && (data?.seedable || 0) > 0 && (
        <p className="nv-mat-miss" style={{ marginTop: 8 }}>
          尚有 <em>{data?.seedable}</em> 条项目素材未导入。可在工作台执行「导入素材」。
        </p>
      )}
    </div>
  );
}

export function WorldWorkbench({ sagaId, open, onClose, refreshKey, initialModule, initialTitle, onOpenCharacter }: Props) {
  const { data, loading, error, patch, reload } = useLedger(sagaId, refreshKey);
  const [module, setModule] = useState<WorldCategory>("geography");
  const [q, setQ] = useState("");
  // 默认网格（2026-11-29）：列表在 1500px 宽的弹窗里会被拉成一行 100 字的横条，读不了；
  // 网格 280px 一卡，四到五列正好铺满，摘要也才是正常的行宽。
  const [view, setView] = useState<"list" | "grid">("grid");
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<Record<string, string>>({});

  /**
   * 每次「打开」都把板块对齐到外面点的那一格（2026-11-29）。
   * 不放进 useEffect 的依赖里盯 module：玩家自己点板块时不能被拽回去。
   */
  useEffect(() => {
    if (open && initialModule) setModule(initialModule);
  }, [open, initialModule]);

  const cards = useMemo(() => (data?.ledger?.worldCards || []) as SagaWorldCard[], [data]);

  /**
   * 从正文点进来的那个名字（2026-11-30）。
   *
   * 用户口径：「应该打开对应卡」「世界卡不是一堆吗」。
   * 世界卡是一堆卡，而正文里的名字常常不在标题里、只写在触发词里：
   * 点「照夜刀」要开的是「逆刃刀魂（金手指）」，点「临江渡」要开的是「九域三十六州地理」。
   * 所以匹配走 `matchCardByName`（标题 → 触发词 → 包含），和外面点名字同一套判据——
   * 两处各写一套必然漂。
   *
   * 命中后**必须切到那张卡所在的板块**：点「照夜刀」开的是物品卡，
   * 若还停在地理板块，卡片在列表里根本不出现，玩家只看到一片空。
   *
   * `cards` 每次刷新都换引用，所以用 ref 记住"这个名字已经处理过"，
   * 否则玩家填到一半，一次后台刷新就会把表单重置。
   */
  const focusedRef = useRef("");
  useEffect(() => {
    if (!open) {
      focusedRef.current = "";
      return;
    }
    if (!initialTitle) return;
    const key = `${initialModule || ""}|${initialTitle}`;
    if (focusedRef.current === key) return;
    if (loading) return;
    focusedRef.current = key;
    const hit = matchCardByName(initialTitle, cards);
    if (hit) {
      setModule(hit.category);
      setOpenId(hit.id);
      /**
       * 编辑区一起装上（2026-11-30）。
       * 只设 `openId` 只会给卡片描个边——右栏还是空的，玩家点进来看到一张卡
       * 高亮着却改不了它。这里和 `pick()` 做同一件事，只是不能在 effect 里调
       * `pick`（它在下面定义，此时还在 TDZ 里）。
       */
      setDraft({
        title: hit.title,
        category: hit.category,
        keys: (hit.keys || []).join("、"),
        content: hit.content || "",
        appearance: { ...(hit.appearance || {}) },
      });
      setCreateOpen(false);
      /**
       * 滚到那张卡（2026-11-30）。
       *
       * 不滚的话：40 张卡里命中第 37 张，玩家打开只看到前 8 张，
       * 跟"根本没命中"长得一模一样——他会以为又点错了，然后再点一次、再建一张重复卡。
       *
       * **不能用"等两帧"**：`setModule` 之后列表要重新渲染，那两帧里旧的列表还在，
       * 新板块的卡片根本不在 DOM 里，`querySelector` 扑空，滚动静默不执行（真机实测 scrollTop 恒为 0）。
       * 所以轮询等它出现，最多约 20 帧（≈300ms），找到就停，找不到就放弃——
       * 滚动是锦上添花，不该把这次点击卡住。
       */
      let tries = 0;
      const scrollToCard = () => {
        const el = Array.from(document.querySelectorAll<HTMLElement>("[data-card-id]")).find(
          (n) => n.dataset.cardId === hit.id
        );
        if (el) {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
          return;
        }
        if (tries++ < 20) requestAnimationFrame(scrollToCard);
      };
      requestAnimationFrame(scrollToCard);
    } else {
      setOpenId(null);
      setCreateOpen(true);
      setCreateForm((p) => ({ ...p, title: initialTitle }));
    }
  }, [open, initialModule, initialTitle, loading, cards]);

  /**
   * 给一张物品卡画外观图（2026-11-30）。
   *
   * 用户：「物品（包括物品栏和物品卡中显示，也类似角色卡的 ai 生图后端预设）」——
   * 所以入口不止在背包，卡片里也能画、能重画。
   * 失败必须说话：最常见的原因是没配生图 Key，静默的话玩家只看到"点了没反应"。
   */
  const [imgBusy, setImgBusy] = useState(false);
  const [imgErr, setImgErr] = useState<string | null>(null);
  const drawImage = async (card: SagaWorldCard) => {
    if (imgBusy) return;
    setImgBusy(true);
    setImgErr(null);
    try {
      const r = await fetch(`/api/game/saga/${sagaId}/items/image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: card.id, generate: true }),
      });
      const j = await r.json().catch(() => ({}));
      if (j?.ok) await reload();
      else setImgErr(String(j?.error || "生成失败"));
    } catch (e: any) {
      setImgErr(e?.message || "生成失败");
    } finally {
      setImgBusy(false);
    }
  };

  const act = async (body: Record<string, unknown>, key: string, say?: string) => {    setBusy(key);
    setErr(null);
    setNote(null);
    try {
      const r = await patch(body);
      if (say) setNote(say);
      return r;
    } catch (e: any) {
      setErr(e?.message || "操作失败");
      return null;
    } finally {
      setBusy(null);
    }
  };

  /** 点卡 = 装载草稿。不在 useEffect 里装，否则每次 reload 都会冲掉正在打的字 */
  const pick = (c: SagaWorldCard) => {
    if (openId === c.id) {
      setOpenId(null);
      setDraft(null);
      return;
    }
    setOpenId(c.id);
    setDraft({
      title: c.title,
      category: c.category,
      keys: (c.keys || []).join("、"),
      content: c.content || "",
      appearance: { ...(c.appearance || {}) },
    });
  };

  const current = cards.find((c) => c.id === openId) || null;

  // ── 统计 ────────────────────────────────────────────────
  const approved = cards.filter((c) => c.reviewStatus === "approved" && c.enabled);
  const residentN = approved.filter((c) => c.depth <= 2).length;
  const pendingN = cards.filter((c) => c.reviewStatus === "pending").length;
  const countOf = (cat: WorldCategory) => cards.filter((c) => c.category === cat).length;

  // ── 板块内筛选 ──────────────────────────────────────────
  const needle = q.trim();
  const inModule = cards.filter((c) => c.category === module);
  const shown = needle
    ? inModule.filter(
        (c) =>
          c.title.includes(needle) ||
          (c.content || "").includes(needle) ||
          (c.keys || []).some((k) => k.includes(needle)),
      )
    : inModule;
  const sorted = [...shown].sort((a, b) => {
    // 待定的沉底：它们压根不进提示词，混在能用的卡里会让人以为「世界就这样」
    const pa = a.reviewStatus === "pending" ? 1 : 0;
    const pb = b.reviewStatus === "pending" ? 1 : 0;
    if (pa !== pb) return pa - pb;
    const ra = a.depth <= 2 ? 0 : 1;
    const rb = b.depth <= 2 ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return a.title.localeCompare(b.title, "zh");
  });

  const mod = MODULE_BY_KEY.get(module)!;
  const createNow = async () => {
    const title = (createForm["title"] || "").trim();
    if (!title) {
      setErr("请填写条目名称。");
      return;
    }
    const content = buildCardContent(mod.fields, createForm);
    // 别名：正文里写「沈府」也该命中「镇北侯府」。不填就只有标题这一个词。
    const alias = (createForm["__keys"] || "").split(/[、,，\s]+/).map((k) => k.trim()).filter((k) => k.length >= 2);
    const r = await act(
      {
        action: "addCard",
        title,
        category: module,
        content,
        // 玩家手写的默认每轮都带（registerCard 对 player 就是这个口径），与小说侧一致
        depth: 2,
        keys: [title, ...alias],
      },
      "create",
      `已新增「${title}」。`,
    );
    if (r) {
      setCreateForm({});
      setCreateOpen(false);
      setQ("");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      bare
      labelledBy="game-wbw-title"
      panelClassName="nv-wb nv-wbw w-full max-w-[min(1760px,96vw)] h-[92vh] flex flex-col overflow-hidden"
    >
      <div className="nv-wb-head">
        <h2 id="game-wbw-title" className="nv-wb-title">
          <Icon name="globe" size={17} /> 世界卡工作台
        </h2>
        <div className="nv-wb-head-acts">
          <button
            className="nv-wb-gen"
            disabled={busy === "import"}
            onClick={() =>
              void act(
                { action: "importMaterials" },
                "import",
                "导入完成：仅补空白，不覆盖已有内容。",
              ).then((r) => {
                if (r) setNote(describeImport(r as any));
              })
            }
            title="再次导入作者的世界书条目与表格行，仅补空白，不覆盖已修改内容"
          >
            {busy === "import" ? (
              <>
                <Icon name="loader" size={13} className="animate-spin" /> 搬着…
              </>
            ) : (
              <>
                <Icon name="download" size={13} /> 搬入素材
              </>
            )}
          </button>
          {pendingN > 0 && (
            <button
              className="nv-wb-gen"
              disabled={busy === "approve"}
              onClick={() => void act({ action: "bulkApprove" }, "approve", "已全部确认。")}
              title="把待定的卡一次性确认收录"
            >
              全确认（{pendingN}）
            </button>
          )}
          <button className="nv-wb-x" onClick={onClose} aria-label="关闭" title="关闭">
            <Icon name="x" size={15} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="nv-wb-empty">读取中…</div>
      ) : error ? (
        <div className="nv-wb-empty">{error}</div>
      ) : (
        <div className="nv-wbw-body">
          {/* ── 左：15 个板块 ─────────────────────────────── */}
          <aside className="nv-wbw-rail">
            {GAME_WORLD_MODULES.map((m) => {
              const n = countOf(m.key);
              return (
                <button
                  key={m.key}
                  className={`nv-wbw-mod${module === m.key ? " on" : ""}`}
                  onClick={() => {
                    setModule(m.key);
                    setCreateOpen(false);
                    setQ("");
                    // 换分类就放掉选中的那条：右栏留着上一个分类的卡，
                    // 会变成"左边看物品、右边改地理"的错位（2026-11-29 真机看到）。
                    setOpenId(null);
                    setDraft(null);
                  }}
                  title={m.desc}
                >
                  <Icon name={m.icon} size={13} />
                  <span className="nv-wbw-mod-t">{moduleLabel(m.key)}</span>
                  <span className={`nv-wbw-mod-n${n > 0 ? "" : " zero"}`}>{n}</span>
                </button>
              );
            })}
            <div className="nv-wbw-rail-foot">
              <p>每轮都带 {residentN}</p>
              <p>提到才带 {approved.length - residentN}</p>
              {pendingN > 0 && <p className="pend">待定 {pendingN}</p>}
            </div>
          </aside>

          {/* ── 中：这个板块的卡 ──────────────────────────── */}
          <section className="nv-wbw-mid">
            <div className="nv-wbw-mid-head">
              <div className="min-w-0">
                <p className="nv-wbw-mid-t">
                  {moduleLabel(module)}
                  <span className="nv-wbw-mid-badge">{inModule.length} 条</span>
                  {inModule.length === 0 && <span className="nv-wbw-mid-badge zero">空</span>}
                </p>
                <p className="nv-wbw-mid-d">{mod.desc}</p>
              </div>
              <button
                className="nv-wbw-new"
                onClick={() => {
                  setCreateOpen((v) => !v);
                  setCreateForm({});
                }}
              >
                {createOpen ? "收起" : "+ 新建"}
              </button>
            </div>

            {createOpen && (
              <div className="nv-wbw-create">
                <label className="nv-wbw-field">
                  <span>叫什么</span>
                  <input
                    value={createForm["title"] || ""}
                    placeholder={`${moduleLabel(module)}的名字`}
                    autoFocus
                    onChange={(e) => setCreateForm((p) => ({ ...p, title: e.target.value }))}
                  />
                </label>
                <label className="nv-wbw-field">
                  <span>别名 / 触发词</span>
                  <input
                    value={createForm["__keys"] || ""}
                    placeholder="别名，正文中可能出现的其他称呼，以顿号分隔"
                    onChange={(e) => setCreateForm((p) => ({ ...p, __keys: e.target.value }))}
                  />
                </label>
                {mod.fields.map((f) =>
                  f.type === "textarea" ? (
                    <label className="nv-wbw-field" key={f.key}>
                      <span>{f.label}</span>
                      <textarea
                        rows={3}
                        value={createForm[f.key] || ""}
                        placeholder={f.placeholder}
                        onChange={(e) => setCreateForm((p) => ({ ...p, [f.key]: e.target.value }))}
                      />
                    </label>
                  ) : (
                    <label className="nv-wbw-field" key={f.key}>
                      <span>{f.label}</span>
                      <input
                        value={createForm[f.key] || ""}
                        placeholder={f.placeholder}
                        onChange={(e) => setCreateForm((p) => ({ ...p, [f.key]: e.target.value }))}
                      />
                    </label>
                  ),
                )}
                <div className="nv-wbw-create-acts">
                  <button disabled={busy === "create"} onClick={() => void createNow()}>
                    {busy === "create" ? "创建中…" : "创建"}
                  </button>
                  <button onClick={() => { setCreateOpen(false); setCreateForm({}); }}>取消</button>
                </div>
                <p className="nv-hint">
                  未填字段可由模型补全；已填内容按「【字段】内容」写入正文。
                </p>
              </div>
            )}

            {/* 搜索 + 两种看法：和小说世界书板块内搜索同一个位置 */}
            <div className="nv-wbw-tools">
              <input
                className="nv-input"
                value={q}
                placeholder={`搜${moduleLabel(module)}的名字 / 正文 / 触发词`}
                onChange={(e) => setQ(e.target.value)}
              />
              <div className="nv-wbw-view">
                <button className={view === "list" ? "on" : ""} onClick={() => setView("list")}>列表</button>
                <button className={view === "grid" ? "on" : ""} onClick={() => setView("grid")}>网格</button>
              </div>
            </div>

            {err && <p className="nv-err">{err}</p>}
            {note && <p className="nv-mat-note">{note}</p>}

            {cards.length === 0 ? (
              <div className="nv-wbw-zero">
                <p className="nv-wb-zero-t">暂无世界条目</p>
                <p className="nv-wb-zero-d">
                  世界条目是每轮叙事的设定来源。可从项目素材导入，也可在任一分类下新增。
                </p>
                <button className="nv-wb-zero-btn" disabled={busy === "import"} onClick={() => void act({ action: "importMaterials" }, "import", "导入完成。")}>
                  导入素材
                </button>
              </div>
            ) : sorted.length === 0 ? (
              <div className="nv-wbw-zero">
                <p className="nv-wb-zero-t">
                  {needle ? `无匹配条目：${needle}` : "此分类暂无条目"}
                </p>
                <p className="nv-wb-zero-d">
                  {needle ? "请调整关键词，或切换分类。" : "可通过右上角「新建」添加。"}
                </p>
              </div>
            ) : (
              <div className={`nv-wbw-cards ${view}`}>
                {sorted.map((c) => (
                  <button
                    key={c.id}
                    data-card-id={c.id}
                    className={`nv-wbw-card${openId === c.id ? " on" : ""}${c.reviewStatus === "pending" ? " pend" : ""}${c.enabled ? "" : " off"}`}
                    onClick={() => pick(c)}
                  >
                    <span className="nv-wbw-card-h">
                      <span className="nv-wbw-card-t">{c.title}</span>
                      {c.depth <= 2 ? (
                        <span className="nv-wbw-flag res">每轮</span>
                      ) : (
                        <span className="nv-wbw-flag">提到</span>
                      )}
                      {c.reviewStatus === "pending" && <span className="nv-wbw-flag pend">待定</span>}
                      {!c.enabled && <span className="nv-wbw-flag off">停用</span>}
                    </span>
                    {c.content ? (
                      <span className="nv-wbw-card-d">{c.content}</span>
                    ) : (
                      /* 空正文的卡（引擎只登记了个名字）不能只剩一行标题——
                         那看起来像"这张卡坏了"，而不是"还没人写它是什么"。 */
                      <span className="nv-wbw-card-d empty">暂无内容</span>
                    )}
                    {(c.keys || []).length > 1 && (
                      <span className="nv-wbw-keys">
                        {(c.keys || []).slice(0, 4).map((k, i) => (
                          <em key={`${k}-${i}`}>{k}</em>
                        ))}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* ── 右：编辑。只有选中条目时才出现——没选就让列表占满整行。
              原来是常驻一块「会带哪几条」，那是写本子的人查配置的工具，
              玩家一辈子点一次，代价是列表永远只有半屏。 ────────── */}
          {current && draft && (
            <aside className="nv-wbw-detail">
              <div className="nv-wbw-detail-head">
                <p className="nv-wbw-detail-t">{current.title}</p>
                <p className="nv-wbw-detail-m">
                  {moduleLabel(current.category)} · {DEPTH_LABEL[current.depth] || `注入深度 ${current.depth}`} ·
                  第 {current.createdRound} 轮{current.source === "player" ? " · 手动新增" : " · 自动登记"}
                </p>
              </div>

              <div className="nv-wbw-edit">
                <label className="nv-wbw-field">
                  <span>名称</span>
                  <input
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  />
                </label>
                <label className="nv-wbw-field">
                  <span>分类</span>
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value as WorldCategory })}
                  >
                    {ALL_WORLD_CATEGORIES.map((c) => (
                      // 去掉 emoji：纸本里一排彩色符号比字还抢眼，版式会散
                      <option key={c} value={c}>
                        {WORLD_CATEGORY_LABELS[c].replace(/^\S+\s*/, "")}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="nv-wbw-field">
                  <span>触发词</span>
                  <input
                    value={draft.keys}
                    placeholder="以顿号分隔，每项不少于两字"
                    onChange={(e) => setDraft({ ...draft, keys: e.target.value })}
                  />
                </label>
                <label className="nv-wbw-field">
                  <span>正文</span>
                  <textarea
                    rows={9}
                    maxLength={1200}
                    value={draft.content}
                    placeholder="条目内容。叙事据此理解世界。"
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                  />
                  {/* 引擎硬上限 1200 字（2026-11-29 从 500 放开：势力要写七段）。
                      写在这里而不是让它悄悄截断——贴了 2000 字、保存后只剩 1200，
                      那是丢数据，不是省 token。注入侧不变：每条仍只取前 80 字。 */}
                  <em className="nv-wbw-count">{draft.content.length}/1200</em>
                </label>

                {/*
                  物品外观图（2026-11-30 用户：「物品卡中显示」）。
                  有图就摆图，没图就摆一个明确的空位——不摆空位的话，
                  玩家不知道"这里本来可以有一张图"，也就不会去点画一张。
                */}
                {current.category === "item" && (
                  <div className="nv-wbw-itemfig">
                    {current.avatarVersion ? (
                      <Figure
                        src={`/api/game/saga/${sagaId}/items/image?cardId=${current.id}&v=${current.avatarVersion}`}
                        name={current.title}
                        kind="item"
                        imgClassName="nv-wbw-item-img"
                        alt={current.title}
                      />
                    ) : (
                      /* 没画过就给色块（2026-11-30 用户：「图片自动用首字，随机颜色代替」），
                         一整行「还没有外观图」在卡堆里显得像坏了 */
                      <NameGlyph name={current.title} kind="item" size={40} />
                    )}
                    <div className="nv-wbw-itemfig-act">
                      <button disabled={imgBusy} onClick={() => void drawImage(current)}>
                        {imgBusy ? "绘制中…" : current.avatarVersion ? "重画" : "画一张"}
                      </button>
                      {imgErr && <em className="nv-err">{imgErr}</em>}
                    </div>
                  </div>
                )}

                {/*
                  外观（2026-11-30）。
                  两件事同一栏：LLM 建卡时自己填过一次（「曹操把神剑拿出，众人惊叹」），
                  玩家看清之后可以改；「神剑露出真容」时被覆盖的也正是这里。
                  只有物品卡显示——给势力写"材质"没有意义。
                */}
                {draft.category === "item" && (
                  <label className="nv-wbw-field">
                    <span>外观</span>
                    <div className="nv-wbw-look">
                      {(
                        [
                          ["form", "形制"],
                          ["material", "材质"],
                          ["look", "颜色光感"],
                          ["marks", "纹样铭刻"],
                          ["state", "当前状态"],
                        ] as const
                      ).map(([k, label]) => (
                        <input
                          key={k}
                          value={draft.appearance?.[k] || ""}
                          maxLength={40}
                          placeholder={label}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              appearance: { ...(draft.appearance || {}), [k]: e.target.value },
                            })
                          }
                        />
                      ))}
                    </div>
                    <em className="nv-wbw-count">这五格就是画外观图时用的描述</em>
                  </label>
                )}
              </div>

              {/* 势力卡上的人：点名字直接开他的人物卡（2026-11-29）。
                  只在这一栏、只有 faction 类、只有正文里写了【主要人物】才出现。 */}
              {current.category === "faction" && factionFigures(current.content).length > 0 && (
                <div className="nv-wbw-figs">
                  <p className="nv-wbw-figs-t">相关人物</p>
                  <div className="nv-wbw-figs-row">
                    {factionFigures(current.content).map((n) => (
                      <button
                        key={n}
                        disabled={!onOpenCharacter}
                        onClick={() => onOpenCharacter?.(n)}
                        title={`打开${n}的人物卡`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {err && <p className="nv-err">{err}</p>}

              <div className="nv-wbw-acts">
                <button
                  className="primary"
                  disabled={busy === current.id}
                  onClick={() =>
                    void act(
                      {
                        action: "patchCard",
                        id: current.id,
                        patch: {
                          title: draft.title.trim(),
                          category: draft.category,
                          content: draft.content,
                          keys: draft.keys.split(/[、,，\s]+/).filter(Boolean),
                          // 外观跟着一起存（2026-11-30）：填了才传，没填不覆盖已有
                          ...(draft.category === "item" && draft.appearance ? { appearance: draft.appearance } : {}),
                        },
                      },
                      current.id,
                      "已保存。",
                    )
                  }
                >
                  保存
                </button>
                <button
                  disabled={busy === current.id}
                  onClick={() =>
                    void act(
                      { action: "patchCard", id: current.id, patch: { depth: current.depth <= 2 ? 3 : 2 } },
                      current.id,
                      current.depth <= 2 ? "已改为按需携带。" : "已改为每轮携带。",
                    )
                  }
                  title="每轮携带：始终注入；按需携带：正文提及时注入。"
                >
                  {current.depth <= 2 ? "改为按需" : "改为每轮"}
                </button>
                <button
                  disabled={busy === current.id}
                  onClick={() =>
                    void act(
                      { action: "patchCard", id: current.id, patch: { enabled: !current.enabled } },
                      current.id,
                      current.enabled ? "已停用。" : "已启用。",
                    )
                  }
                >
                  {current.enabled ? "停用" : "启用"}
                </button>
                {current.reviewStatus === "pending" && (
                  <button
                    disabled={busy === current.id}
                    onClick={() => void act({ action: "approveCard", id: current.id }, current.id, "已确认收录。")}
                  >
                    确认收录
                  </button>
                )}
                <button
                  className="del"
                  disabled={busy === current.id}
                  onClick={() => {
                    if (typeof window !== "undefined" && !window.confirm(`删除「${current.title}」？该条目将不再参与叙事。`)) return;
                    setOpenId(null);
                    setDraft(null);
                    void act({ action: "deleteCard", id: current.id }, `del-${current.id}`, "已删除。");
                  }}
                >
                  删除
                </button>
              </div>
            </aside>
          )}
        </div>
      )}
    </Modal>
  );
}

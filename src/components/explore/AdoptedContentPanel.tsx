"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { AdoptedItem } from "@/core/explore/types";
import { Icon } from "@/components/ui/icons";
import { toastError } from "@/components/ui/toast";
import { detectCardKind } from "@/core/explore/adopt";

type ItemKind = NonNullable<AdoptedItem["kind"]>;

interface Props {
  adopted: AdoptedItem[];
  /** AI 一键构筑生成的「待确认」项——可视化展示，确认后才落库 */
  pendingItems?: AdoptedItem[];
  onRemove: (id: string) => void;
  onRemovePending?: (id: string) => void;
  onEditItem?: (id: string, patch: Partial<Pick<AdoptedItem, "title" | "content" | "kind">>) => void;
  onEditPending?: (id: string, patch: Partial<Pick<AdoptedItem, "title" | "content">>) => void;
  onDeepDive?: (item: AdoptedItem) => void;
  creating: boolean;
  /** 待确认项落库进行中（确认按钮的禁用态） */
  confirming?: boolean;
  createdProjectId: string | null;
  onCreateProject: (mode: "direct" | "ai_refine") => void;
  /** 待确认区「确认写入项目」：一键构筑的结果核对无误后落库 */
  onConfirmPending?: () => void;
}

/** 类型分区口径（2026-12-02 用户令：是人就是角色，是物品就是物品，是地区就是地区——不许错乱） */
const KIND_GROUPS: Array<{ key: ItemKind | "other"; label: string; icon: "user" | "item" | "map" | "gitBranch" }> = [
  { key: "character", label: "角色", icon: "user" },
  { key: "item", label: "物品", icon: "item" },
  { key: "world", label: "地区·世界", icon: "map" },
  { key: "other", label: "其他", icon: "gitBranch" },
];

export function AdoptedContentPanel({
  adopted,
  pendingItems = [],
  onRemove,
  onRemovePending,
  onEditItem,
  onEditPending,
  onDeepDive,
  creating,
  confirming = false,
  createdProjectId,
  onCreateProject,
  onConfirmPending,
}: Props) {
  const router = useRouter();
  // 以这本书为前传开一局（derive）：书落库之后再拿它当世界的底
  const [creatingGame, setCreatingGame] = useState(false);
  const [filter, setFilter] = useState<"all" | ItemKind | "other">("all");
  const startGameMode = async () => {
    if (!createdProjectId || creatingGame) return;
    setCreatingGame(true);
    try {
      const res = await fetch("/api/game/saga", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "derive", projectId: createdProjectId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建游戏本失败");
      router.push(`/gamesaga/${data.saga.id}`);
    } catch (e: any) {
      toastError(e.message || "创建游戏本失败");
      setCreatingGame(false);
    }
  };

  // 按 kind 分组（旧数据没 kind 的用启发式补判一次，不再错挂进步骤分区）
  const kindOf = (item: AdoptedItem): ItemKind | "other" => item.kind ?? detectCardKind(item.content, item.title) ?? "other";
  const grouped = useMemo(() => {
    const g: Record<string, AdoptedItem[]> = {};
    for (const item of adopted) {
      const k = kindOf(item);
      if (!g[k]) g[k] = [];
      g[k].push(item);
    }
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adopted]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const item of adopted) {
      const k = kindOf(item);
      c[k] = (c[k] || 0) + 1;
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adopted]);
  const shown = filter === "all" ? grouped : grouped[filter] ? { [filter]: grouped[filter] } : {};

  const total = adopted.length + pendingItems.length;

  return (
    <div className="p-4 flex flex-col h-full">
      {/* 头部 */}
      <div className="flex items-center gap-2 mb-3">
        <span className="w-1 h-3.5 rounded-full bg-success/60" />
        <h3 className="text-xs font-semibold text-[var(--nv-text-secondary)] tracking-wider uppercase">
          已导入设定
        </h3>
        {total > 0 && (
          <span className="text-[10px] text-[var(--nv-text-muted)] ml-auto">
            {total} 项
          </span>
        )}
      </div>

      {/* 类型筛选：全是卡，是什么一目了然（角色/物品/地区·世界/其他） */}
      {adopted.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-3">
          <button
            onClick={() => setFilter("all")}
            className={`rounded-full border px-2 py-0.5 text-[9.5px] transition-colors ${
              filter === "all"
                ? "border-[var(--nv-creative)]/50 bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]"
                : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)]"
            }`}
          >
            全部 {adopted.length}
          </button>
          {KIND_GROUPS.map((g) =>
            counts[g.key] ? (
              <button
                key={g.key}
                onClick={() => setFilter(g.key)}
                className={`rounded-full border px-2 py-0.5 text-[9.5px] transition-colors ${
                  filter === g.key
                    ? "border-[var(--nv-creative)]/50 bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]"
                    : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)]"
                }`}
              >
                {g.label} {counts[g.key]}
              </button>
            ) : null,
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto space-y-4 mb-4 pr-1">
        {/* ── AI 一键构筑待确认区（确认台移到这里：大纲模式已并进讨论） ── */}
        {pendingItems.length > 0 && (
          <div className="rounded-xl border border-[var(--nv-creative)]/30 bg-[var(--nv-creative)]/[0.06] p-3 space-y-2 animate-in fade-in duration-300">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--nv-creative)]/20 border border-[var(--nv-creative)]/40">
                <Icon name="sparkles" size={10} className="text-[var(--nv-creative)]" />
              </span>
              <span className="text-[11px] font-bold text-[var(--nv-creative)]">AI 构筑结果 · 待确认</span>
              <span className="text-[10px] text-[var(--nv-text-muted)] ml-auto">{pendingItems.length} 项</span>
            </div>
            <p className="text-[10px] text-[var(--nv-text-tertiary)] leading-relaxed">
              已按你的方向生成全部设定。核对无误后点下方「确认写入项目」落库；可逐条编辑或移除。
            </p>
            <div className="space-y-1.5 pt-1">
              {pendingItems.map((item) => (
                <PendingItem
                  key={item.id}
                  item={item}
                  onRemove={onRemovePending ? () => onRemovePending(item.id) : undefined}
                  onEdit={onEditPending ? (patch) => onEditPending(item.id, patch) : undefined}
                />
              ))}
            </div>
            {onConfirmPending && (
              <button
                onClick={onConfirmPending}
                disabled={confirming}
                className="w-full py-2 rounded-lg text-[11px] font-semibold btn-creative disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                title="把待确认的设定写入项目（首次会连项目一起创建）"
              >
                {confirming ? (
                  <span className="flex items-center gap-1"><Icon name="loader" size={11} className="animate-spin" /> 写入中…</span>
                ) : (
                  <span className="flex items-center gap-1"><Icon name="check" size={12} /> 确认写入项目</span>
                )}
              </button>
            )}
          </div>
        )}

        {/* ── 已采纳列表：按类型分区（角色 / 物品 / 地区·世界 / 其他） ── */}
        {adopted.length === 0 && pendingItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] flex items-center justify-center mb-3">
              <Icon name="inbox" size={28} className="text-[var(--nv-text-primary)]" />
            </div>
            <p className="text-xs text-[var(--nv-text-muted)]">还没聊出任何设定</p>
            <p className="text-[10px] text-[var(--nv-text-primary)] mt-1.5 leading-relaxed max-w-[180px]">
              在左侧和 AI 把世界观、角色聊清楚，采纳的内容会汇聚到这里，再进入写作台写正文
            </p>
          </div>
        ) : (
          <>
            {Object.entries(shown).map(([k, items]) => {
              const g = KIND_GROUPS.find((x) => x.key === k);
              return (
                <div key={k}>
                  <div className="text-[10px] text-[var(--nv-text-muted)] font-medium mb-1.5 flex items-center gap-1.5">
                    <Icon name={(g?.icon || "gitBranch") as "user"} size={12} className="shrink-0 text-[var(--nv-creative)]/80" />
                    <span>{g?.label || "其他"}</span>
                    <span className="text-[var(--nv-text-primary)]">· {items.length}</span>
                  </div>
                  {items.map((item) => (
                    <AdoptedItemCard
                      key={item.id}
                      item={item}
                      onRemove={() => onRemove(item.id)}
                      onDeepDive={onDeepDive}
                      onEdit={onEditItem ? (patch) => onEditItem(item.id, patch) : undefined}
                    />
                  ))}
                </div>
              );
            })}
            {adopted.length > 0 && (
              <div className="text-[10px] text-[var(--nv-text-muted)] pt-3 border-t border-[var(--nv-border-2)] flex items-center gap-1.5">
                <span className="w-1 h-1 rounded-full bg-[var(--nv-surface-2)]" />
                共 {adopted.length} 条已采纳{pendingItems.length ? ` · ${pendingItems.length} 条待确认` : ""}
              </div>
            )}
          </>
        )}
      </div>

      {/* 底部操作：这一页的产出只有一种——小说项目。
          想玩这个世界不在这里选，而是「以这本书为前传开一局」：先把书落库，再拿它当世界的底。
          （v3.1.171 之前这里是「小说模式 / 游戏模式」二选一，等于承认两个模式是同一件事。） */}
      <div className="border-t border-[var(--nv-border-2)] pt-4 space-y-2 shrink-0">
        {createdProjectId ? (
          <div className="space-y-2.5">
            <div className="flex items-center justify-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-success" />
              <span className="text-xs text-success font-medium">项目已生成</span>
            </div>
            <Link
              href={`/workspace/${createdProjectId}`}
              className="btn-success w-full py-2.5 text-[13px] font-medium tracking-[0.06em] text-center block rounded-xl active:scale-[0.98]"
            >
              进入写作台
            </Link>
            <button
              onClick={startGameMode}
              disabled={creatingGame}
              title="把这本书冻结成前传，以第一视角进去亲历（正文一个字都不会改）"
              className={`w-full py-2.5 rounded-xl text-xs font-medium tracking-[0.04em] active:scale-[0.98] btn-creative ${
                creatingGame ? "opacity-60 cursor-not-allowed" : ""
              }`}
            >
              {creatingGame ? <span className="flex items-center justify-center gap-1.5"><Icon name="loader" size={12} className="animate-spin" /> 冻结中…</span> : <span className="flex items-center justify-center gap-1.5"><Icon name="gamepad" size={13} /> 以这本书开一局</span>}
            </button>
            <button
              onClick={() => onCreateProject("ai_refine")}
              disabled={creating || adopted.length === 0}
              className={`w-full py-2.5 rounded-xl text-xs font-medium tracking-[0.04em] active:scale-[0.98] btn-ghost ${
                creating || adopted.length === 0 ? "opacity-60 cursor-not-allowed" : ""
              }`}
            >
              {creating ? <span className="flex items-center justify-center gap-1.5"><Icon name="loader" size={12} className="animate-spin" /> 补全中…</span> : <span className="flex items-center justify-center gap-1.5"><Icon name="bot" size={13} /> AI 补全缺失设定</span>}
            </button>
            <p className="text-[9.5px] tracking-[0.03em] leading-relaxed text-[var(--nv-text-muted)] text-center">
              开一局是把这本书当世界的底；玩出来的东西不写回正文。
            </p>
          </div>
        ) : (
          <>
            <p className="text-[10px] tracking-[0.04em] text-[var(--nv-text-muted)] text-center">
              先和 AI 聊出设定并采纳，再生成项目
            </p>
            <button
              onClick={() => onCreateProject("direct")}
              disabled={creating || adopted.length === 0}
              className={`w-full py-2.5 rounded-xl text-[13px] font-medium tracking-[0.06em] active:scale-[0.98] btn-primary ${
                creating || adopted.length === 0 ? "opacity-60 cursor-not-allowed" : ""
              }`}
            >
              {creating ? (
                <span className="flex items-center justify-center gap-1.5"><Icon name="loader" size={12} className="animate-spin" /> 正在生成…</span>
              ) : (
                <span className="flex items-center justify-center gap-1.5"><Icon name="pencil" size={13} /> 开始写这本书</span>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── 已采纳项卡片（支持行内编辑 / 删除 / 深入探讨） ──
function AdoptedItemCard({
  item,
  onRemove,
  onDeepDive,
  onEdit,
}: {
  item: AdoptedItem;
  onRemove: () => void;
  onDeepDive?: (item: AdoptedItem) => void;
  onEdit?: (patch: Partial<Pick<AdoptedItem, "title" | "content" | "kind">>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(item.title);
  const [draftContent, setDraftContent] = useState(item.content);

  const save = () => {
    onEdit?.({ title: draftTitle.trim() || item.title, content: draftContent });
    setEditing(false);
  };

  if (editing) {
    return (
      <div className="mb-1.5 p-3 rounded-xl bg-[var(--nv-surface-2)] border border-[var(--nv-primary)]/40 transition-all duration-200">
        <input
          autoFocus
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          maxLength={60}
          className="w-full bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[var(--nv-text-secondary)] focus:outline-none focus:border-[var(--nv-primary)]/40 mb-1.5"
          aria-label="编辑标题"
        />
        <textarea
          value={draftContent}
          onChange={(e) => setDraftContent(e.target.value)}
          rows={4}
          className="w-full bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-lg px-2.5 py-1.5 text-[10px] text-[var(--nv-text-secondary)] focus:outline-none focus:border-[var(--nv-primary)]/40 resize-none mb-2"
          aria-label="编辑内容"
        />
        <div className="mb-2 flex items-center gap-2">
          <label htmlFor={`asset-kind-${item.id}`} className="text-[9px] text-[var(--nv-text-muted)]">卡片类型</label>
          <select
            id={`asset-kind-${item.id}`}
            value={item.kind ?? detectCardKind(item.content, item.title) ?? "world"}
            onChange={(e) => onEdit?.({ kind: e.target.value as ItemKind })}
            className="rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-1.5 py-1 text-[10px] text-[var(--nv-text-secondary)] focus:outline-none focus:border-[var(--nv-primary)]/40"
          >
            <option value="character">角色</option>
            <option value="item">物品</option>
            <option value="world">世界/势力/规则</option>
          </select>
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <button
            onClick={() => setEditing(false)}
            className="text-[10px] px-2.5 py-1 rounded-lg btn-ghost"
          >
            取消
          </button>
          <button
            onClick={save}
            className="text-[10px] px-2.5 py-1 rounded-lg bg-[var(--nv-primary)]/15 text-[var(--nv-primary)] border border-[var(--nv-primary)]/30 hover:bg-[var(--nv-primary)]/25 transition-colors"
          >
            保存
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-1.5 p-3 rounded-xl bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] hover:border-[var(--nv-primary)]/30 transition-all duration-200 group relative">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 flex-1 text-[11px] font-medium text-[var(--nv-text-secondary)] leading-tight">
          {item.title}
        </span>
        {/* 是什么卡：角标跟着类型走（人=角色/物=物品/地=地区），不看分区也能认 */}
        <span className="shrink-0 rounded-full border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[8.5px] text-[var(--nv-text-muted)]">
          {item.kind === "character" ? "角色" : item.kind === "item" ? "物品" : item.kind === "world" ? "地区" : "设定"}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {onDeepDive && (
            <button
              onClick={() => onDeepDive(item)}
              title="深入探讨这个设定"
              aria-label="深入探讨"
              className="text-[var(--nv-text-muted)] hover:text-[var(--nv-primary)] opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-110"
            >
              <Icon name="message" size={13} className="inline-block align-text-bottom" />
            </button>
          )}
          {onEdit && (
            <button
              onClick={() => {
                setDraftTitle(item.title);
                setDraftContent(item.content);
                setEditing(true);
              }}
              title="编辑"
              aria-label="编辑"
              className="text-[var(--nv-text-muted)] hover:text-[var(--nv-primary)] opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-110"
            >
              <Icon name="pencil" size={12} className="inline-block align-text-bottom" />
            </button>
          )}
          <button
            onClick={onRemove}
            title="移除"
            aria-label="移除"
            className="text-[var(--nv-text-muted)] hover:text-danger opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-110"
          >
            <Icon name="x" size={15} className="inline-block align-text-bottom" />
          </button>
        </div>
      </div>
      <p className="text-[10px] text-[var(--nv-text-muted)] mt-1 line-clamp-3 leading-relaxed">
        {item.content.slice(0, 140)}
      </p>
      {onDeepDive && (
        <button
          onClick={() => onDeepDive(item)}
          className="mt-2 w-full text-[10px] text-[var(--nv-primary)]/80 hover:text-[var(--nv-primary)] border border-[var(--nv-primary)]/20 hover:border-[var(--nv-primary)]/40 rounded-lg py-1.5 transition-all duration-200 active:scale-[0.98] flex items-center justify-center gap-1"
        >
          <Icon name="message" size={11} /> 深入探讨
        </button>
      )}
    </div>
  );
}

// ─── AI 构筑待确认项（可编辑/移除，不可深入探讨） ──
function PendingItem({
  item,
  onRemove,
  onEdit,
}: {
  item: AdoptedItem;
  onRemove?: () => void;
  onEdit?: (patch: Partial<Pick<AdoptedItem, "title" | "content">>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(item.title);
  const [draftContent, setDraftContent] = useState(item.content);

  const save = () => {
    onEdit?.({ title: draftTitle.trim() || item.title, content: draftContent });
    setEditing(false);
  };

  if (editing) {
    return (
      <div className="p-2.5 rounded-lg bg-[var(--nv-surface-2)] border border-[var(--nv-creative)]/40">
        <input
          autoFocus
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          maxLength={60}
          className="w-full bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-lg px-2 py-1.5 text-[11px] font-medium text-[var(--nv-text-secondary)] focus:outline-none focus:border-[var(--nv-creative)]/40 mb-1.5"
          aria-label="编辑标题"
        />
        <textarea
          value={draftContent}
          onChange={(e) => setDraftContent(e.target.value)}
          rows={3}
          className="w-full bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-lg px-2 py-1.5 text-[10px] text-[var(--nv-text-secondary)] focus:outline-none focus:border-[var(--nv-creative)]/40 resize-none mb-2"
          aria-label="编辑内容"
        />
        <div className="flex items-center justify-end gap-1.5">
          <button onClick={() => setEditing(false)} className="text-[10px] px-2 py-1 rounded-lg btn-ghost">取消</button>
          <button onClick={save} className="text-[10px] px-2 py-1 rounded-lg bg-[var(--nv-creative)]/15 text-[var(--nv-creative)] border border-[var(--nv-creative)]/30 hover:bg-[var(--nv-creative)]/25 transition-colors">保存</button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-2.5 rounded-lg bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] hover:border-[var(--nv-creative)]/30 transition-all duration-200 group relative">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--nv-text-secondary)] leading-tight">{item.title}</span>
        <div className="flex items-center gap-1 shrink-0">
          {onEdit && (
            <button
              onClick={() => { setDraftTitle(item.title); setDraftContent(item.content); setEditing(true); }}
              title="编辑"
              aria-label="编辑"
              className="text-[var(--nv-text-muted)] hover:text-[var(--nv-creative)] opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-110"
            >
              <Icon name="pencil" size={12} className="inline-block align-text-bottom" />
            </button>
          )}
          {onRemove && (
            <button
              onClick={onRemove}
              title="移除"
              aria-label="移除"
              className="text-[var(--nv-text-muted)] hover:text-danger opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-110"
            >
              <Icon name="x" size={15} className="inline-block align-text-bottom" />
            </button>
          )}
        </div>
      </div>
      <p className="text-[10px] text-[var(--nv-text-tertiary)] mt-1 line-clamp-2 leading-relaxed">
        {item.content.slice(0, 140)}
      </p>
    </div>
  );
}

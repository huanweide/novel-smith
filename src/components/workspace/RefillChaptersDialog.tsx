"use client";

/**
 * RefillChaptersDialog — 重新填表（2026-12-05 用户令）
 *
 * 重写章节后，旧的结构化表格/角色/世界书可能还留着上一版的错误逻辑。
 * 这里让作者选择章节，按当前正文重新抽取填表；可选先撤销该章上一轮填表再重填。
 */

import { useMemo, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { toastError, toastSuccess } from "@/components/ui/toast";
import type { StoryNodeData } from "./types";

export function RefillChaptersDialog({
  projectId,
  nodes,
  defaultNodeId,
  onClose,
  onDone,
}: {
  projectId: string;
  nodes: StoryNodeData[];
  defaultNodeId?: string | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const chapters = useMemo(
    () =>
      nodes
        .filter((n) => n.type === "chapter" && (n.content || "").trim().length > 0)
        .sort((a, b) => a.order - b.order),
    [nodes],
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const init = new Set<string>();
    if (defaultNodeId && chapters.some((c) => c.id === defaultNodeId)) init.add(defaultNodeId);
    return init;
  });
  const [revert, setRevert] = useState(true);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [currentTitle, setCurrentTitle] = useState("");
  const [errors, setErrors] = useState<string[]>([]);

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allSelected = chapters.length > 0 && selectedIds.size === chapters.length;

  const run = async () => {
    const targets = chapters.filter((c) => selectedIds.has(c.id));
    if (targets.length === 0) {
      toastError("请至少选择一章");
      return;
    }
    setRunning(true);
    setErrors([]);
    setTotal(targets.length);
    setDone(0);
    const failed: string[] = [];
    let okCount = 0;
    for (const ch of targets) {
      setCurrentTitle(ch.title || "未命名章节");
      try {
        const res = await fetch("/api/babylore/fill", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, nodeId: ch.id, revert }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || d.ok === false) {
          failed.push(`${ch.title || "未命名章节"}：${d.error || "填表失败"}`);
        } else {
          okCount += 1;
        }
      } catch (e) {
        failed.push(`${ch.title || "未命名章节"}：${e instanceof Error ? e.message : "网络错误"}`);
      }
      setDone((n) => n + 1);
    }
    setRunning(false);
    setCurrentTitle("");
    onDone?.();
    if (failed.length > 0) {
      setErrors(failed);
      toastError(`重新填表完成：成功 ${okCount} 章，失败 ${failed.length} 章`);
    } else {
      toastSuccess(`重新填表完成：${okCount} 章`);
      onClose();
    }
  };

  return (
    <Modal
      open
      onClose={() => { if (!running) onClose(); }}
      bare
      panelClassName="w-[calc(100vw-2rem)] max-w-lg max-h-[90vh] flex flex-col overflow-hidden"
      labelledBy="refill-chapters-title"
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between border-b border-[var(--nv-border-2)] px-5 py-4 shrink-0">
          <div>
            <h2 id="refill-chapters-title" className="flex items-center gap-2 text-lg font-semibold text-[var(--nv-text-primary)]">
              <Icon name="refresh" size={18} className="text-[var(--nv-creative)]" /> 重新填表
            </h2>
            <p className="mt-0.5 text-xs text-[var(--nv-text-tertiary)]">
              重写后按当前正文重新抽取，覆盖上一版留下的错误设定与表格数据。
            </p>
          </div>
          <button onClick={() => { if (!running) onClose(); }} aria-label="关闭" className="text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]">
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 custom-scrollbar">
          {chapters.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--nv-text-tertiary)]">还没有带正文的章节，先写一章再来。</p>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs text-[var(--nv-text-secondary)]">选择要重新填表的章节（{selectedIds.size}/{chapters.length}）</span>
                <button
                  onClick={() => setSelectedIds(allSelected ? new Set() : new Set(chapters.map((c) => c.id)))}
                  disabled={running}
                  className="text-xs text-[var(--nv-primary)] hover:underline disabled:opacity-40"
                >
                  {allSelected ? "清空" : "全选"}
                </button>
              </div>
              <div className="max-h-[38vh] space-y-1 overflow-y-auto rounded-xl border border-[var(--nv-border-2)] p-1.5 custom-scrollbar">
                {chapters.map((c) => {
                  const checked = selectedIds.has(c.id);
                  return (
                    <label
                      key={c.id}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                        checked ? "bg-[var(--nv-primary-soft)] text-[var(--nv-text-primary)]" : "text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={running}
                        onChange={() => toggle(c.id)}
                        className="h-3.5 w-3.5 accent-[var(--nv-primary)]"
                      />
                      <span className="min-w-0 flex-1 truncate">{c.title || "未命名章节"}</span>
                      <span className="shrink-0 text-[10px] text-[var(--nv-text-tertiary)]">
                        {Math.round((c.content || "").length / 3)} 字
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="mt-4 flex items-start justify-between gap-3 rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-[var(--nv-text-primary)]">先撤销这些章节的旧填表</div>
                  <div className="mt-0.5 text-xs text-[var(--nv-text-tertiary)]">
                    重写过的章建议开启：先把上一轮自动填入的行还原，再按新正文重填，避免旧逻辑残留。
                  </div>
                </div>
                <Switch checked={revert} onCheckedChange={setRevert} size="sm" className="shrink-0" />
              </div>

              {errors.length > 0 && (
                <div className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                  {errors.slice(0, 5).map((e) => <div key={e}>· {e}</div>)}
                  {errors.length > 5 && <div>…等 {errors.length} 条失败</div>}
                </div>
              )}

              {running && (
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-xs text-[var(--nv-text-tertiary)]">
                    <span className="truncate">正在重填：{currentTitle}</span>
                    <span className="shrink-0">{done}/{total}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[var(--nv-surface-2)]">
                    <div className="h-full rounded-full bg-[var(--nv-primary)] transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--nv-border-2)] px-5 py-4 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={running}>取消</Button>
          <Button size="sm" onClick={run} disabled={running || selectedIds.size === 0} className="flex items-center gap-1.5">
            {running && <Icon name="loader" size={13} className="animate-spin" />}
            {running ? "重新填表中…" : `开始重新填表（${selectedIds.size} 章）`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

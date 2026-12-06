"use client";

/**
 * 左栏「伏」：因果 / 伏笔的轻量直达面板（2026-12-06）。
 *
 * 旧实现只有一句“请去故事线工作台”，玩家要点两层才能记录或了结。
 * 这里直接使用同一份叙事账本和同一组 PATCH 动作，不另建数据：
 *   - 看未了结 / 已了结；
 *   - 记录一颗因；
 *   - 手动标记已了；
 *   - 把未归线的因生成故事线。
 * 复杂的归线、时间轴和要素编辑仍在完整工作台里。
 */

import { useMemo, useState } from "react";
import {
  CAUSAL_STATUS_LABEL,
  collectCausalItems,
  isOpenCausal,
  type CausalItem,
} from "@/core/game/narrative/causal-view";
import { useLedger } from "./NarrativePanels";

interface Props {
  sagaId: string;
  refreshKey?: number;
  /** 只影响“接着查”：手记/销账是总账编辑，章节收束后仍允许整理。 */
  busyDisabled?: boolean;
  onOpenFullWorkbench?: () => void;
  onChanged?: () => void;
  /** 把这条因变成一句可执行的追查行动；由主页面走唯一回合链路。 */
  onPursue?: (item: CausalItem) => void;
}

export function CausalityDrawerPanel({
  sagaId,
  refreshKey,
  busyDisabled,
  onOpenFullWorkbench,
  onChanged,
  onPursue,
}: Props) {
  const { data, loading, error, patch } = useLedger(sagaId, refreshKey);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);

  const items = useMemo(
    () => collectCausalItems(data?.ledger?.commitments, data?.causality as any, data?.ledger?.storylines),
    [data],
  );
  const open = items.filter(isOpenCausal);
  const done = items.filter((item) => !isOpenCausal(item));

  const run = async (key: string, body: Record<string, unknown>, success: string) => {
    setBusy(key);
    setErr(null);
    setMsg(null);
    try {
      const receipt: any = await patch(body);
      setMsg(receipt?.reused && body.action === "seedToLine" ? `已有《${body.title}》，已把因果归入该线` : success);
      onChanged?.();
      return receipt;
    } catch (e: any) {
      setErr(e?.message || "操作失败，请再试一次");
      return null;
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    const who = subject.trim();
    const what = description.trim();
    if (!who || what.length < 2) {
      setErr("写清“涉及谁/什么”和“埋下了什么事”，两样都要有。");
      return;
    }
    const receipt = await run("add", { action: "addSeed", subject: who, description: what }, "已记下，后续正文可以兑现这条伏笔");
    if (receipt) {
      setSubject("");
      setDescription("");
    }
  };

  const row = (item: CausalItem, actions: boolean) => (
    <div className="nv-causal-row" key={item.id}>
      <p className="nv-causal-top">
        <em className={`nv-causal-st ${item.status}`}>{CAUSAL_STATUS_LABEL[item.status]}</em>
        <span className="nv-causal-sub">关于「{item.subject}」</span>
        {item.lineTitle && <span className="nv-causal-line">{item.lineTitle}</span>}
        {item.triggeredBy === "player" && <span className="nv-causal-by">手标</span>}
      </p>
      <p className="nv-causal-desc">{item.description}</p>
      {actions && (
        <div className="nv-seed-acts">
          {onPursue && (
            <button
              disabled={busy !== null || busyDisabled}
              title={busyDisabled ? "本章已收束或正在生成，暂时不能去查；可以先记录或销账" : "从当前场景继续查这条线索，不直接揭底"}
              onClick={() => onPursue(item)}
            >
              接着查
            </button>
          )}
          {item.hasSeed && !item.lineId && (
            <button
              disabled={busy !== null}
              onClick={() => void run(`line-${item.id}`, { action: "seedToLine", id: item.id, title: item.subject }, `已生成故事线《${item.subject}》`)}
            >
              生成故事线
            </button>
          )}
          <button
            disabled={busy !== null}
            onClick={() => void run(
              `close-${item.id}`,
              item.hasSeed
                ? { action: "closeSeed", id: item.id }
                : { action: "setCommitment", id: item.id, status: "fulfilled", reason: "玩家在伏笔面板手动标已了" },
              "已了结，后续不再作为未兑现伏笔提醒",
            )}
          >
            标记已了
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <p className="nv-stage-note">这里记“已经埋下、还没兑现”的因。它会进入后续剧情参考，不只是收藏夹。</p>

      {loading && <p className="nv-empty">正在翻因果账…</p>}
      {error && <p className="nv-empty">{error}</p>}
      {err && <p className="mt-2 rounded-lg bg-[rgba(181,74,56,0.08)] px-2 py-1.5 text-[11px] text-[var(--nv-zhu)]">{err}</p>}
      {msg && <p className="nv-hint mt-2">{msg}</p>}

      {!loading && !error && (
        <>
          <div className="nv-sect mt-3">
            <p className="nv-sect-h">未了结　{open.length} 条</p>
            {open.length === 0 ? (
              <p className="nv-empty">还没有埋下的因。可以在下面记一条，例如“苏晚晴隐瞒令牌来历”。</p>
            ) : open.map((item) => row(item, true))}
          </div>

          <div className="nv-add-row nv-seed-add mt-3">
            <input
              className="nv-input"
              value={subject}
              maxLength={40}
              placeholder="涉及谁 / 什么，例：苏晚晴"
              onChange={(e) => setSubject(e.target.value)}
            />
            <input
              className="nv-input"
              value={description}
              maxLength={300}
              placeholder="埋下了什么事，例：她不肯说令牌从哪来"
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void add();
              }}
            />
            <button disabled={busy !== null} onClick={() => void add()}>
              {busy === "add" ? "记录中…" : "记录伏笔"}
            </button>
          </div>

          {done.length > 0 && (
            <>
              <button className="nv-wb-done" onClick={() => setDoneOpen((value) => !value)}>
                {doneOpen ? "收起已了结" : `已了结 ${done.length} 条 · 展开`}
              </button>
              {doneOpen && done.map((item) => row(item, false))}
            </>
          )}

          {onOpenFullWorkbench && (
            <button className="zm-wb-open mt-3" onClick={onOpenFullWorkbench}>
              打开完整故事线（归线 / 时间轴 / 线索）
            </button>
          )}
        </>
      )}
    </div>
  );
}

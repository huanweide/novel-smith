"use client";

import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import type { NarrativeLedger, SagaHistoryEvent } from "@/core/game/narrative/types";
import { HISTORY_CATEGORY_LABEL, historyTimeLabel, sortHistory } from "@/core/game/world-history";
import { directorActionText } from "@/core/game/world-history";
import { collectCausalItems, isOpenCausal } from "@/core/game/narrative/causal-view";

interface Props {
  ledger: NarrativeLedger;
  busy: string | null;
  pursueDisabled?: boolean;
  onSave: (body: Record<string, unknown>, key: string) => Promise<boolean>;
  onPursue: (text: string) => void;
}

const EMPTY_FORM = { title: "", ago: "0", era: "", category: "world", detail: "", participants: "", lineId: "", commitmentId: "" };

export function WorldHistoryPanel({ ledger, busy, pursueDisabled, onSave, onPursue }: Props) {
  const events = useMemo(() => sortHistory(ledger.history || []), [ledger.history]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState("all");
  const [notice, setNotice] = useState("");
  const director = ledger.director;

  const edit = (e: SagaHistoryEvent) => {
    setEditingId(e.id);
    setForm({
      title: e.title,
      ago: e.agoYears === null ? "" : String(e.agoYears),
      era: e.era || "",
      category: e.category,
      detail: e.detail,
      participants: e.participants.join("、"),
      lineId: e.lineId || "",
      commitmentId: e.commitmentId || "",
    });
    setShowForm(true);
  };
  const reset = () => { setEditingId(null); setForm(EMPTY_FORM); setShowForm(false); };
  const save = async () => {
    if (!form.title.trim()) return;
    const ok = await onSave({
      action: "upsertHistory",
      ...(editingId ? { id: editingId } : {}),
      title: form.title,
      detail: form.detail,
      agoYears: form.ago.trim() === "" ? null : Number(form.ago),
      era: form.era,
      category: form.category,
      participants: form.participants.split(/[、,，\s]+/).filter(Boolean),
      lineId: form.lineId,
      commitmentId: form.commitmentId,
    }, "history-save");
    if (ok) {
      reset();
      setNotice(editingId ? "已保存修改" : "已写入编年史");
    }
  };

  const runImport = async () => {
    const ok = await onSave({ action: "importChronicle" }, "import");
    // useLedger.patch 当前只回传 ok；具体新增数由刷新后的列表核对，不在这里编数字。
    if (ok) setNotice("章节纪要已核对：同章只保留一条自动索引，重复内容不会再增加。");
  };

  const filtered = filter === "all" ? events : events.filter((e) => e.category === filter);
  const lineTitle = (id?: string) => ledger.storylines.find((s) => s.id === id)?.title || "";
  const openCausal = collectCausalItems(ledger.commitments, undefined, ledger.storylines)
    .filter(isOpenCausal)
    .filter((c) => c.commitmentId);

  return (
    <div className="nv-history-panel">
      <section className="nv-director-card">
        <div className="nv-history-head">
          <div>
            <p className="nv-history-eyebrow">剧情推进 Agent</p>
            <h3>{director?.summary || "尚未生成本轮节奏判断"}</h3>
          </div>
          <button disabled={busy !== null} onClick={() => void onSave({ action: "refreshDirector" }, "director")}>
            <Icon name="refresh" size={13} /> {busy === "director" ? "研判中…" : "重新研判"}
          </button>
        </div>
        {director && (
          <>
            <div className={`nv-pace-badge ${director.pace}`}>
              {director.pace === "push" ? "该推进一小步" : director.pace === "slow" ? "适合缓一口气" : "稳扎稳打"}
              <em>{director.source === "ai" ? "AI 研判" : "规则研判"}</em>
            </div>
            <p className="nv-director-next">{director.nextMove}</p>
            {director.focusCommitmentIds.length > 0 && (
              <div className="nv-director-focus">
                <span>可呼应的伏笔</span>
                {director.focusCommitmentIds.map((id) => {
                  const c = ledger.commitments.find((x) => x.id === id);
                  return c ? <p key={id}>{c.description}</p> : null;
                })}
              </div>
            )}
            <div className="nv-director-actions">
              <button
                className="primary"
                disabled={pursueDisabled || busy !== null}
                onClick={() => onPursue(directorActionText(director, ledger))}
                title={pursueDisabled ? "本章已收束或正在生成，暂时不能继续行动" : "把建议填进下方行动框，可修改后自己发送"}
              >把这个方向放进行动框</button>
              <span>不自动发送、不替你决定，也不修改伏笔状态。</span>
            </div>
          </>
        )}
      </section>

      <section className="nv-history-list-section">
        <div className="nv-history-toolbar">
          <div>
            <p className="nv-history-eyebrow">世界编年史</p>
            <h3>三百年前、三十年前与今日，都在同一条河上</h3>
          </div>
          <div className="nv-history-tools">
            <button disabled={busy !== null} onClick={() => void runImport()}>导入/核对章节纪要</button>
            <button className="primary" onClick={() => {
              if (showForm && !editingId) { reset(); return; }
              setEditingId(null);
              setForm(EMPTY_FORM);
              setShowForm(true);
            }}>
              {showForm && !editingId ? "收起" : "记下大事"}
            </button>
          </div>
        </div>
        {notice && <p className="nv-history-notice" role="status">{notice}</p>}
        <div className="nv-history-filters">
          {[["all", "全部"], ...Object.entries(HISTORY_CATEGORY_LABEL)].map(([key, label]) => (
            <button key={key} className={filter === key ? "on" : ""} onClick={() => setFilter(key)}>{label}</button>
          ))}
          <span>{filtered.length} 件</span>
        </div>

        {showForm && (
          <div className="nv-history-form">
            <div className="nv-history-form-grid">
              <label>事件标题<input value={form.title} maxLength={120} placeholder="如：三百年前天门关闭" onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
              <label>距今年数<input type="number" min={0} value={form.ago} placeholder="0=现在，留空=时间未详" onChange={(e) => setForm({ ...form, ago: e.target.value })} /></label>
              <label>纪年（可选）<input value={form.era} placeholder="如：太初三年" onChange={(e) => setForm({ ...form, era: e.target.value })} /></label>
              <label>类别<select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{Object.entries(HISTORY_CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            </div>
            <label>发生了什么<textarea rows={3} value={form.detail} maxLength={1200} placeholder="只记重要事实与影响；细节仍留在章节和人物经历里" onChange={(e) => setForm({ ...form, detail: e.target.value })} /></label>
            <label>相关人物（可选）<input value={form.participants} placeholder="用顿号或逗号分隔" onChange={(e) => setForm({ ...form, participants: e.target.value })} /></label>
            <div className="nv-history-form-grid">
              <label>关联故事线（可选）
                <select value={form.lineId} onChange={(e) => setForm({ ...form, lineId: e.target.value })}>
                  <option value="">不关联</option>
                  {ledger.storylines.filter((s) => s.status === "active").map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
              </label>
              <label>关联未收伏笔（可选）
                <select value={form.commitmentId} onChange={(e) => setForm({ ...form, commitmentId: e.target.value })}>
                  <option value="">不关联</option>
                  {openCausal.map((c) => <option key={c.commitmentId} value={c.commitmentId}>{c.subject} · {c.description.slice(0, 24)}</option>)}
                </select>
              </label>
            </div>
            <div className="nv-history-form-actions">
              <button className="primary" disabled={busy !== null || !form.title.trim()} onClick={() => void save()}>{editingId ? "保存修改" : "写入编年史"}</button>
              <button onClick={reset}>取消</button>
            </div>
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="nv-history-empty">
            <Icon name="history" size={26} />
            <p>还没有大事。可以先记下开场前的古代史，或把已有章节纪要导入。</p>
          </div>
        ) : (
          <ol className="nv-history-timeline">
            {filtered.map((e) => (
              <li key={e.id} className={`${e.category} ${e.importance}`}>
                <div className="nv-history-time">
                  <b>{historyTimeLabel(e)}</b>
                  {e.era && e.agoYears !== null && e.agoYears > 0 && <span>约 {e.agoYears} 年前</span>}
                </div>
                <div className="nv-history-node"><i /></div>
                <article>
                  <div className="nv-history-item-head">
                    <span className="nv-history-cat">{HISTORY_CATEGORY_LABEL[e.category]}</span>
                    <h4>{e.title}</h4>
                    <div>
                      <button aria-label={`编辑 ${e.title}`} onClick={() => edit(e)}>改</button>
                      <button
                        aria-label={`删除 ${e.title}`}
                        onClick={() => {
                          const okay = window.confirm(e.source === "player"
                            ? `删除「${e.title}」？此操作不可撤销。`
                            : `删除自动索引「${e.title}」？下次导入章节纪要时可能重新生成；原始章纲不会被删除。`);
                          if (okay) void onSave({ action: "deleteHistory", id: e.id }, `del-${e.id}`);
                        }}
                      >删</button>
                    </div>
                  </div>
                  {e.detail && <p>{e.detail}</p>}
                  <footer>
                    {e.participants.length > 0 && <span>人物：{e.participants.join("、")}</span>}
                    {e.lineId && lineTitle(e.lineId) && <span>主线：{lineTitle(e.lineId)}</span>}
                    {e.commitmentId && <span>关联伏笔：{ledger.commitments.find((c) => c.id === e.commitmentId)?.description.slice(0, 30) || "已了结或已不存在"}</span>}
                    {e.chapterIndex !== undefined && <span>第 {e.chapterIndex + 1} 章</span>}
                    {e.source === "chapter" && <span>章节自动索引</span>}
                    {e.source === "family" && <span>家事自动索引</span>}
                  </footer>
                </article>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

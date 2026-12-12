"use client";

/**
 * 自定义文风（游戏模式）· 2026-12-11
 *
 * 用户定调：「我说的自定义是游戏模式的自定义……我说的是小说模式架构的自定义文风，
 * 工坊文风，嫁接过来，LLM 层级架构注入，楼层模式，酒馆记忆。」
 *
 * 所以主区**就是小说模式那一套**，不另造：
 *   模板（STYLE_TEMPLATES）→ 注入层级（system / depth2 / depth1 / depth0，酒馆楼层语义）
 *   → 工坊文风预设（/api/presets?type=style）→ 风格笔记 → 实际注入预览 → 保存 / 撤销。
 * 数据读写走 `/api/projects/[id]/style`，与小说模式的文风编辑器是同一份配置、同一个接口。
 *
 * 第二个页签是战斗笔法（攻 / 守 / 对话 / 正文四条通道），落点是战斗推演那条独立链路。
 * 两者互不覆盖：叙事文风管「整本书怎么写」，战斗笔法管「打起来怎么打」。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { FloatingLayer } from "@/components/ui/floating-layer";
import { STYLE_TEMPLATES, getTemplate } from "@/core/templates";
import {
  NARRATIVE_STYLE_LAYERS,
  injectNarrativeStyle,
  renderNarrativeStyleText,
} from "@/core/game/narrative-style";
import {
  STYLE_CHANNELS,
  STYLE_CHANNEL_HINT,
  STYLE_CHANNEL_LABEL,
  STYLE_PRESETS,
  STYLE_TEXT_LIMIT,
  buildStyleBlocks as buildCombatBlocks,
  countGameStyle,
  isGameStyleEmpty,
  type GameStyleConfig,
  type StyleChannel,
} from "@/core/game/style-channels";
import {
  normalizeCustomStyleEntries,
  parseStylePayload,
  renderCustomStyleEntry,
  type CustomStyleEntry,
  type EntryLayer,
  type StyleCardLike,
} from "@/core/style-spec";

interface Props {
  open: boolean;
  sessionId: string;
  /** 游戏本关联的小说项目；没有则只能用战斗笔法（叙事文风存在项目上） */
  projectId?: string | null;
  onClose: () => void;
  onSaved?: (cfg: GameStyleConfig) => void;
}

interface NarrativeForm {
  templateId: string;
  customStyleNotes: string;
  customForbiddenPatterns: string[];
  styleInjectionLayer: string;
}

const EMPTY_NARRATIVE: NarrativeForm = {
  templateId: "custom",
  customStyleNotes: "",
  customForbiddenPatterns: [],
  styleInjectionLayer: "system",
};

export function GameStylePanel({ open, sessionId, projectId, onClose, onSaved }: Props) {
  const [tab, setTab] = useState<"narrative" | "combat">("narrative");

  // ── 叙事文风（小说模式移植）──
  const [narrative, setNarrative] = useState<NarrativeForm>(EMPTY_NARRATIVE);
  const [savedNarrative, setSavedNarrative] = useState<NarrativeForm>(EMPTY_NARRATIVE);
  /** 项目文风卡：十二项量化规格的载体。套用工坊后必须重读，否则预览与生产都少一半 */
  const [card, setCard] = useState<StyleCardLike | null>(null);
  /** 自定义提示词条目：JSON 或纯文本，每条自带标题与层级 */
  const [entries, setEntries] = useState<CustomStyleEntry[]>([]);
  const [savedEntries, setSavedEntries] = useState<CustomStyleEntry[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [newLayer, setNewLayer] = useState<EntryLayer>("system");
  const [newRaw, setNewRaw] = useState("");
  const [presets, setPresets] = useState<any[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [applying, setApplying] = useState<string | null>(null);
  const [narrativeMsg, setNarrativeMsg] = useState("");
  const [savingNarrative, setSavingNarrative] = useState(false);

  // ── 战斗笔法 ──
  const [cfg, setCfg] = useState<GameStyleConfig>({});
  /**
   * 项目级战斗笔法（2026-12-12）：游戏面板与小说模式共用同一份笔法。
   * 本局 session 里没设过时，用项目那份打底——否则在小说侧配好的笔法进游戏显示为空。
   * 用 ref 是因为两个 fetch 并行回来顺序不定，ref 里总是最新值。
   */
  const [projectCombat, setProjectCombat] = useState<GameStyleConfig>({});
  const projectCombatRef = useRef<GameStyleConfig>({});
  useEffect(() => {
    projectCombatRef.current = projectCombat;
  }, [projectCombat]);
  const [saved, setSaved] = useState<GameStyleConfig>({});
  const [active, setActive] = useState<StyleChannel>("attack");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    if (projectId) {
      fetch(`/api/projects/${encodeURIComponent(projectId)}/style`)
        .then((r) => r.json())
        .then((d) => {
          if (!alive || !d || d.error) return;
          const v: NarrativeForm = {
            templateId: typeof d.styleTemplateId === "string" ? d.styleTemplateId : "custom",
            customStyleNotes: typeof d.customStyleNotes === "string" ? d.customStyleNotes : "",
            customForbiddenPatterns: Array.isArray(d.customForbiddenPatterns) ? d.customForbiddenPatterns : [],
            styleInjectionLayer: typeof d.styleInjectionLayer === "string" ? d.styleInjectionLayer : "system",
          };
          setNarrative(v);
          setSavedNarrative(v);
          const list = normalizeCustomStyleEntries((d as any).customStyleEntries);
          setEntries(list);
          setSavedEntries(list);
          /**
           * 战斗笔法的继承（2026-12-12）：项目级 `battleStyle` 是"这本书的笔法"，
           * 本局 session 里那份是"这一局的笔法"。本局还没单独设过时，把项目级
           * 摊到面板上——玩家看得到继承来的东西，改完保存就落进本局。
           * 不这样做的话，小说侧配好的笔法在游戏里永远显示为空，等于没同步。
           */
          const inherited = (d as any).battleStyle as Record<string, string> | undefined;
          if (inherited && typeof inherited === "object" && Object.keys(inherited).length > 0) {
            setProjectCombat(inherited);
          }
        })
        .catch(() => {});
      // 文风卡：量化规格（句长/配比/语气/词汇）。没有它，预览就只有一段散文
      fetch(`/api/projects/${encodeURIComponent(projectId)}/stylecard`)
        .then((r) => r.json())
        .then((d) => {
          if (alive && d && d.card) setCard(d.card as StyleCardLike);
        })
        .catch(() => {});
    }
    if (sessionId) {
      fetch(`/api/game/extensions?sessionId=${encodeURIComponent(sessionId)}`)
        .then((r) => r.json())
        .then((d) => {
          if (!alive || !d?.ok) return;
          const raw = (d.extensions?.gameStyle || {}) as Record<string, string>;
          const next: GameStyleConfig = {};
          for (const ch of STYLE_CHANNELS) {
            const v = typeof raw[ch] === "string" ? raw[ch].trim() : "";
            if (v) next[ch] = v;
          }
          // 本局没设过 → 用项目级那份打底（见上面 inherited 的说明）
          setCfg((prev) => (Object.keys(next).length > 0 ? next : projectCombatRef.current));
          setSaved((prev) => (Object.keys(next).length > 0 ? next : projectCombatRef.current));
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [open, projectId, sessionId]);

  // 工坊预设：只在切到文风页签且打开时加载
  useEffect(() => {
    if (!open || tab !== "narrative") return;
    let alive = true;
    setLoadingPresets(true);
    fetch("/api/presets?type=style")
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => {
        if (alive) setPresets(Array.isArray(d) ? d : []);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingPresets(false);
      });
    return () => {
      alive = false;
    };
  }, [open, tab]);

  /** 叙事文风预览：与后端同一条注入函数，分两侧显示——哪条落在哪边一目了然 */
  const narrativePreview = useMemo(() => {
    const r = injectNarrativeStyle(
      { system: "", action: "" },
      { ...narrative, card, entries },
    );
    const parts: string[] = [];
    if (r.system.trim()) parts.push(`【注入到系统提示词侧】\n${r.system.trim()}`);
    if (r.action.trim()) parts.push(`【注入到本轮指令侧】\n${r.action.trim()}`);
    return { text: parts.join("\n\n"), blocks: r.blocks, chars: r.chars };
  }, [narrative, card, entries]);

  const narrativeWhere = NARRATIVE_STYLE_LAYERS.find((l) => l.key === narrative.styleInjectionLayer)?.hint || "";

  const preview = useMemo(() => buildCombatBlocks(cfg, STYLE_CHANNELS).text, [cfg]);

  if (!open) return null;

  const narrativeDirty =
    JSON.stringify({ ...narrative, entries }) !== JSON.stringify({ ...savedNarrative, entries: savedEntries });
  const dirty = JSON.stringify(cfg) !== JSON.stringify(saved);

  const saveNarrative = async () => {
    if (!projectId) return;
    setSavingNarrative(true);
    setNarrativeMsg("");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/style`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          styleTemplateId: narrative.templateId,
          customStyleNotes: narrative.customStyleNotes,
          customForbiddenPatterns: narrative.customForbiddenPatterns,
          styleInjectionLayer: narrative.styleInjectionLayer,
          customStyleEntries: entries,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setNarrativeMsg(d?.error || "未能保存");
        return;
      }
      setSavedNarrative(narrative);
      setSavedEntries(entries);
      setNarrativeMsg(
        `已保存。下一轮正文按「${narrativeWhere || "所选位置"}」注入，共 ${narrativePreview.blocks} 块 / ${narrativePreview.chars} 字。`,
      );
    } finally {
      setSavingNarrative(false);
    }
  };

  /**
   * 套用工坊预设（2026-12-12 修正）。
   *
   * 旧做法只把 styleDescription 拼进笔记——预设 JSON 里另外十项量化规格
   * （句长 20、短句 40%、对话 35%、描写 30%、动作 28%、内心 18%、语气、词汇）
   * 一条都没落库。现在两件事一起做：
   *   ① 描述进笔记（定性说明，玩家能看见、能改）；
   *   ② 走 /api/presets/[id]/apply 写文风卡（完整规格，正文注入读它）。
   * 只做 ① 就是「套用了但文风只有一段话」。
   */
  const applyPreset = async (preset: any) => {
    const content: any = preset?.content || {};
    const body = String(content.styleDescription || preset?.description || "").trim();
    if (!body) {
      setNarrativeMsg("这套预设没有可注入的文风描述。");
      return;
    }
    const added = `【创意工坊文风·${preset.title}】\n${body}`;
    setNarrative((prev) => ({
      ...prev,
      customStyleNotes: prev.customStyleNotes ? `${prev.customStyleNotes}\n\n${added}` : added,
    }));

    if (!projectId) return;
    setApplying(preset.id);
    setNarrativeMsg("正在套用完整文风规格…");
    try {
      const res = await fetch(`/api/presets/${encodeURIComponent(preset.id)}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) {
        setNarrativeMsg(`文风卡套用失败：${d?.error || "未知错误"}`);
        return;
      }
      const c = await fetch(`/api/projects/${encodeURIComponent(projectId)}/stylecard`)
        .then((r) => r.json())
        .catch(() => null);
      if (c?.card) setCard(c.card as StyleCardLike);
      setNarrativeMsg(
        `已写入「${preset.title}」的文风卡（覆盖原卡，可在创意工坊撤销）。量化规格已在下方预览；点「保存文风」后层级与笔记一并生效。`,
      );
    } finally {
      setApplying(null);
    }
  };

  /** 加入一条自定义提示词（JSON 或纯文本） */
  const addEntry = () => {
    const parsed = parseStylePayload(newRaw);
    if (parsed.kind === "empty") {
      setNarrativeMsg(parsed.note || "这段没有可注入的内容。");
      return;
    }
    if (entries.length >= 12) {
      setNarrativeMsg("最多 12 条——再多会挤垮正文预算。");
      return;
    }
    const e: CustomStyleEntry = {
      id: `e_${Date.now().toString(36)}`,
      title: newTitle.trim() || "自定义提示词",
      layer: newLayer,
      raw: newRaw.trim(),
    };
    setEntries((prev) => [...prev, e]);
    setNewTitle("");
    setNewRaw("");
    setNarrativeMsg(parsed.note ? `${parsed.note} 已加入列表，点「保存文风」后生效。` : "已加入列表，点「保存文风」后生效。");
  };

  const saveCombat = async () => {
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/game/extensions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, op: "setGameStyle", style: cfg }),
      });
      const d = await res.json().catch(() => null);
      if (!d?.ok) {
        setMsg(d?.error || "未能保存");
        return;
      }
      /**
       * 同步到项目级（2026-12-12 用户令「完全同步」）：
       * 战斗笔法原来只落在这一局的 session 里，小说模式没有 session，
       * 于是同一本书在游戏里笔法全套生效、写小说时一个字都读不到。
       * 这里顺手写进 `Project.llmConfig.battleStyle`——小说侧读它；
       * 本局 session 仍是优先份（玩家可以只给这一局换笔法）。
       */
      if (projectId) {
        try {
          await fetch(`/api/projects/${encodeURIComponent(projectId)}/style`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ battleStyle: cfg }),
          });
        } catch {
          /* 项目级同步失败不阻断本局保存：本局已经生效，下次改再补 */
        }
      }
      const raw = (d.extensions?.gameStyle || {}) as Record<string, string>;
      const next: GameStyleConfig = {};
      for (const ch of STYLE_CHANNELS) {
        const v = typeof raw[ch] === "string" ? raw[ch].trim() : "";
        if (v) next[ch] = v;
      }
      setCfg(next);
      setSaved(next);
      onSaved?.(next);
      setMsg(
        isGameStyleEmpty(next)
          ? "已清空。战斗恢复原有笔法。"
          : `已保存 ${countGameStyle(next)} 段。下一轮交锋即按此笔法写。`,
      );
    } finally {
      setBusy(false);
    }
  };

  const setChannel = (v: string) => {
    setCfg((prev) => {
      const next = { ...prev };
      const t = v.slice(0, STYLE_TEXT_LIMIT);
      if (t.trim()) next[active] = t;
      else delete next[active];
      return next;
    });
    setMsg("");
  };

  const combatApplied = buildCombatBlocks(cfg, STYLE_CHANNELS).applied;

  return (
    <FloatingLayer>
      <div className="zm-mask" onClick={onClose} />
      <div className="zm-drawer right" style={{ width: "min(580px, 94vw)" }}>
        <div className="zc-head">
          <h3 style={{ margin: 0, fontSize: 14 }}>自定义文风</h3>
          <button onClick={onClose} aria-label="关闭" style={{ background: "none", border: 0, cursor: "pointer", fontSize: 14 }}>
            ✕
          </button>
        </div>

        {/* 页签：叙事文风 = 小说模式那一套；战斗笔法 = 攻防四通道 */}
        <div style={{ display: "flex", gap: 0, borderBottom: "1px solid var(--nv-border-2)" }}>
          {([
            { key: "narrative" as const, label: "叙事文风" },
            { key: "combat" as const, label: "战斗笔法" },
          ]).map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              aria-pressed={tab === t.key}
              style={{
                flex: 1,
                padding: "9px 0",
                fontSize: 12,
                cursor: "pointer",
                background: "transparent",
                border: 0,
                borderBottom: `2px solid ${tab === t.key ? "var(--zm-zhu, #9B3A2C)" : "transparent"}`,
                color: tab === t.key ? "var(--zm-zhu, #9B3A2C)" : "var(--nv-text-secondary)",
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="zm-drawer-body" style={{ padding: 16, overflowY: "auto" }}>
          {tab === "narrative" ? (
            <>
              <p style={{ fontSize: 11, lineHeight: 1.7, color: "var(--nv-text-secondary)", margin: "0 0 12px" }}>
                与小说模式的文风设置同源：模板、层级、工坊与笔记改的是同一份项目配置，游戏正文直接吃这套。
                {!projectId && <b style={{ color: "var(--zm-zhu, #9B3A2C)" }}>　这个世界没有关联小说项目，叙事文风无处存放。</b>}
              </p>

              {/* 文风模板 */}
              <label style={{ display: "block", fontSize: 11.5, color: "var(--nv-text-secondary)", marginBottom: 4 }}>文风模板</label>
              <select
                value={narrative.templateId}
                onChange={(e) => {
                  setNarrative((p) => ({ ...p, templateId: e.target.value }));
                  setNarrativeMsg("");
                }}
                disabled={!projectId}
                style={{
                  width: "100%",
                  padding: "7px 8px",
                  fontSize: 12,
                  background: "var(--nv-surface-2)",
                  color: "var(--nv-text-primary)",
                  border: "1px solid var(--nv-border-2)",
                  marginBottom: 12,
                }}
              >
                {STYLE_TEMPLATES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {(() => {
                const t = getTemplate(narrative.templateId);
                return t?.stylePrompt ? (
                  <p style={{ fontSize: 10.5, lineHeight: 1.7, color: "var(--nv-text-tertiary)", margin: "-6px 0 12px" }}>
                    模板自带：{t.stylePrompt.slice(0, 80)}…
                  </p>
                ) : null;
              })()}

              {/* 注入层级（酒馆楼层） */}
              <label style={{ display: "block", fontSize: 11.5, color: "var(--nv-text-secondary)", marginBottom: 4 }}>注入位置</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 6 }}>
                {NARRATIVE_STYLE_LAYERS.map((l) => (
                  <button
                    key={l.key}
                    onClick={() => {
                      setNarrative((p) => ({ ...p, styleInjectionLayer: l.key }));
                      setNarrativeMsg("");
                    }}
                    disabled={!projectId}
                    title={l.hint}
                    style={{
                      padding: "6px 8px",
                      fontSize: 11.5,
                      cursor: projectId ? "pointer" : "not-allowed",
                      border: `1px solid ${narrative.styleInjectionLayer === l.key ? "var(--zm-zhu, #9B3A2C)" : "var(--nv-border-2)"}`,
                      background: narrative.styleInjectionLayer === l.key ? "rgba(155,58,44,0.08)" : "transparent",
                      color: narrative.styleInjectionLayer === l.key ? "var(--zm-zhu, #9B3A2C)" : "var(--nv-text-secondary)",
                      textAlign: "left",
                    }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
              <p style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)", margin: "0 0 14px" }}>{narrativeWhere}</p>

              {/* 工坊文风 */}
              <label style={{ display: "block", fontSize: 11.5, color: "var(--nv-text-secondary)", marginBottom: 4 }}>创意工坊文风</label>
              {loadingPresets ? (
                <p style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>加载中…</p>
              ) : presets.length === 0 ? (
                <p style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)", margin: "0 0 12px" }}>
                  工坊暂无公开文风预设。可在「创意工坊」发布后回来套用。
                </p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12, maxHeight: 150, overflowY: "auto" }}>
                  {presets.slice(0, 12).map((p) => (
                    <div
                      key={p.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        border: "1px solid var(--nv-border-2)",
                        padding: "6px 8px",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.title}</div>
                        <div style={{ fontSize: 10, color: "var(--nv-text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {p.description || "无描述"}
                        </div>
                      </div>
                      <button
                        onClick={() => void applyPreset(p)}
                        disabled={!projectId || applying === p.id}
                        style={{
                          padding: "3px 10px",
                          fontSize: 10.5,
                          cursor: !projectId || applying === p.id ? "not-allowed" : "pointer",
                          opacity: !projectId || applying === p.id ? 0.6 : 1,
                          border: "1px solid var(--zm-zhu, #9B3A2C)",
                          background: "transparent",
                          color: "var(--zm-zhu, #9B3A2C)",
                          flexShrink: 0,
                        }}
                      >
                        {applying === p.id ? "套用中…" : "套用"}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* 风格笔记 */}
              <label style={{ display: "block", fontSize: 11.5, color: "var(--nv-text-secondary)", marginBottom: 4 }}>
                风格笔记（追加注入，与小说模式共用）
              </label>
              <textarea
                value={narrative.customStyleNotes}
                onChange={(e) => {
                  setNarrative((p) => ({ ...p, customStyleNotes: e.target.value }));
                  setNarrativeMsg("");
                }}
                disabled={!projectId}
                rows={5}
                placeholder={"如：多用短句，少形容词；对白不留客套；每段只写一个动作。"}
                style={{
                  width: "100%",
                  resize: "vertical",
                  padding: 10,
                  border: "1px solid var(--nv-border-2)",
                  background: "var(--nv-surface-2)",
                  color: "var(--nv-text-primary)",
                  fontSize: 12,
                  lineHeight: 1.75,
                }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
                <span style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>{narrative.customStyleNotes.length} 字</span>
                {narrative.customStyleNotes.trim() && (
                  <button
                    onClick={() => setNarrative((p) => ({ ...p, customStyleNotes: "" }))}
                    style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)", background: "none", border: 0, cursor: "pointer" }}
                  >
                    清空笔记
                  </button>
                )}
              </div>

              {/* ═══ 自定义提示词：可传入 JSON，也可普通提示词，各自选层级 ═══ */}
              <div style={{ marginTop: 16, borderTop: "1px solid var(--nv-border-2)", paddingTop: 12 }}>
                <label style={{ display: "block", fontSize: 11.5, color: "var(--nv-text-secondary)", marginBottom: 4 }}>
                  自定义提示词（JSON 或普通文本）
                </label>
                <p style={{ fontSize: 10.5, lineHeight: 1.7, color: "var(--nv-text-tertiary)", margin: "0 0 8px" }}>
                  可整段粘工坊预设的 JSON（自动拆成句法、配比、语气、词汇等指令）；也可直接写普通提示词。
                  每条自带标题与注入位置，标题只作标签，不改写内容。
                </p>

                {entries.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 }}>
                    {entries.map((e) => (
                      <div
                        key={e.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          border: "1px solid var(--nv-border-2)",
                          padding: "5px 8px",
                          fontSize: 11,
                        }}
                      >
                        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {e.title}
                        </span>
                        <span style={{ fontSize: 10, color: "var(--nv-text-tertiary)", flexShrink: 0 }}>
                          {NARRATIVE_STYLE_LAYERS.find((l) => l.key === e.layer)?.label || e.layer}
                        </span>
                        <button
                          onClick={() => setEntries((prev) => prev.filter((x) => x.id !== e.id))}
                          style={{ fontSize: 10.5, color: "var(--zm-zhu, #9B3A2C)", background: "none", border: 0, cursor: "pointer", flexShrink: 0 }}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                  <input
                    value={newTitle}
                    onChange={(ev) => setNewTitle(ev.target.value)}
                    placeholder="标题（只是标签）"
                    maxLength={40}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: "5px 8px",
                      fontSize: 11.5,
                      background: "var(--nv-surface-2)",
                      color: "var(--nv-text-primary)",
                      border: "1px solid var(--nv-border-2)",
                    }}
                  />
                  <select
                    value={newLayer}
                    onChange={(ev) => setNewLayer(ev.target.value as EntryLayer)}
                    style={{
                      padding: "5px 6px",
                      fontSize: 11,
                      background: "var(--nv-surface-2)",
                      color: "var(--nv-text-primary)",
                      border: "1px solid var(--nv-border-2)",
                      flexShrink: 0,
                    }}
                  >
                    {NARRATIVE_STYLE_LAYERS.map((l) => (
                      <option key={l.key} value={l.key}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>

                <textarea
                  value={newRaw}
                  onChange={(ev) => setNewRaw(ev.target.value)}
                  rows={3}
                  maxLength={4000}
                  placeholder={'粘 JSON：{"styleDescription":"…","avgSentenceLength":20,…}\n或直接写：对白短，不写内心独白。'}
                  style={{
                    width: "100%",
                    resize: "vertical",
                    padding: 8,
                    border: "1px solid var(--nv-border-2)",
                    background: "var(--nv-surface-2)",
                    color: "var(--nv-text-primary)",
                    fontSize: 11,
                    lineHeight: 1.6,
                  }}
                />
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                  <button
                    onClick={addEntry}
                    disabled={!newRaw.trim()}
                    style={{
                      padding: "4px 12px",
                      fontSize: 11,
                      cursor: newRaw.trim() ? "pointer" : "not-allowed",
                      opacity: newRaw.trim() ? 1 : 0.5,
                      border: "1px solid var(--zm-zhu, #9B3A2C)",
                      background: "transparent",
                      color: "var(--zm-zhu, #9B3A2C)",
                    }}
                  >
                    加入列表
                  </button>
                  {newRaw.trim() && (() => {
                    const p = parseStylePayload(newRaw);
                    return (
                      <span style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>
                        {p.kind === "json"
                          ? "识别为文风 JSON，将拆成量化指令"
                          : p.note || `按普通提示词注入（${newRaw.trim().length} 字）`}
                      </span>
                    );
                  })()}
                </div>
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  onClick={() => void saveNarrative()}
                  disabled={!projectId || savingNarrative || !narrativeDirty}
                  style={{
                    padding: "6px 16px",
                    fontSize: 12,
                    cursor: !projectId || savingNarrative || !narrativeDirty ? "not-allowed" : "pointer",
                    opacity: !projectId || savingNarrative || !narrativeDirty ? 0.55 : 1,
                    background: "var(--zm-zhu, #9B3A2C)",
                    color: "#EFE6D3",
                    border: 0,
                  }}
                >
                  {savingNarrative ? "保存中…" : "保存文风"}
                </button>
                {narrativeDirty && (
                  <button
                    onClick={() => {
                      setNarrative(savedNarrative);
                      setNarrativeMsg("已撤销未保存的改动。");
                    }}
                    style={{ fontSize: 11, color: "var(--nv-text-secondary)", background: "none", border: 0, cursor: "pointer" }}
                  >
                    撤销改动
                  </button>
                )}
                {narrativeMsg && <span style={{ fontSize: 11, color: "var(--nv-text-secondary)" }}>{narrativeMsg}</span>}
              </div>

              {/* 当前生效 + 实际注入预览 */}
              <div
                style={{
                  marginTop: 14,
                  padding: "8px 10px",
                  border: "1px solid var(--nv-border-2)",
                  background: "var(--nv-surface-2)",
                  fontSize: 11,
                  lineHeight: 1.7,
                  color: "var(--nv-text-secondary)",
                }}
              >
                <b style={{ color: "var(--nv-text-primary)" }}>当前生效</b>
                {"　"}
                {savedNarrative.customStyleNotes.trim() || getTemplate(savedNarrative.templateId)?.stylePrompt || savedEntries.length > 0
                  ? `${getTemplate(savedNarrative.templateId)?.name || savedNarrative.templateId} · ${
                      NARRATIVE_STYLE_LAYERS.find((l) => l.key === savedNarrative.styleInjectionLayer)?.label || "系统提示词"
                    }${card ? " · 文风卡" : ""}${savedEntries.length ? ` · 自定义 ${savedEntries.length} 条` : ""}`
                  : "未设置文风（按原有笔法写）"}
                {narrativeDirty && <span style={{ color: "var(--zm-zhu, #9B3A2C)" }}>　（有未保存改动）</span>}
              </div>

              <div style={{ marginTop: 14 }}>
                <h4 style={{ fontSize: 12, margin: "0 0 6px", color: "var(--nv-text-secondary)" }}>
                  实际注入的提示词
                  <span style={{ fontWeight: 400, marginLeft: 6, fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>
                    {narrativePreview.blocks} 块 · {narrativePreview.text.length} 字
                  </span>
                </h4>
                <pre
                  style={{
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontSize: 10.5,
                    lineHeight: 1.65,
                    color: "var(--nv-text-secondary)",
                    background: "var(--nv-surface-2)",
                    border: "1px solid var(--nv-border-2)",
                    padding: 10,
                    maxHeight: 220,
                    overflowY: "auto",
                    margin: 0,
                  }}
                >
                  {narrativePreview.text || "（尚未选择模板、也没写笔记。选了之后这里显示模型真正收到的那一段。）"}
                </pre>
              </div>

              <p style={{ fontSize: 10.5, lineHeight: 1.7, color: "var(--nv-text-tertiary)", margin: "12px 0 0" }}>
                注入位置沿用小说模式的酒馆楼层：系统提示词离生成最远，正文前强效最近。
                这一份配置与小说模式的「文风与质量控制」是同一处，改哪边都同步。
              </p>
            </>
          ) : (
            <>
              <p style={{ fontSize: 11, lineHeight: 1.7, color: "var(--nv-text-secondary)", margin: "0 0 12px" }}>
                这里写的是<b>战斗笔法</b>：怎么描写，不改剧情走向、不改判定结果、不新增设定。
                攻势与守势在交锋时同时生效——一轮里双方各出手一次。留空即不附加。
              </p>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
                {STYLE_CHANNELS.map((ch) => {
                  const on = ch === active;
                  const has = !!(cfg[ch] || "").trim();
                  return (
                    <button
                      key={ch}
                      onClick={() => setActive(ch)}
                      aria-pressed={on}
                      style={{
                        padding: "5px 10px",
                        fontSize: 11.5,
                        cursor: "pointer",
                        border: `1px solid ${on ? "var(--zm-zhu, #9B3A2C)" : "var(--nv-border-2)"}`,
                        background: on ? "rgba(155,58,44,0.08)" : "transparent",
                        color: on ? "var(--zm-zhu, #9B3A2C)" : "var(--nv-text-secondary)",
                      }}
                    >
                      {STYLE_CHANNEL_LABEL[ch]}
                      {has ? " ·" : ""}
                    </button>
                  );
                })}
              </div>

              <p style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)", margin: "0 0 6px" }}>{STYLE_CHANNEL_HINT[active]}</p>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                {STYLE_PRESETS[active].map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setChannel(p.text)}
                    title={p.text}
                    style={{
                      padding: "4px 9px",
                      fontSize: 11,
                      cursor: "pointer",
                      border: "1px dashed var(--nv-border-3)",
                      background: "transparent",
                      color: "var(--nv-text-secondary)",
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>

              <textarea
                value={cfg[active] || ""}
                onChange={(e) => setChannel(e.target.value)}
                rows={5}
                maxLength={STYLE_TEXT_LIMIT}
                placeholder={
                  active === "attack"
                    ? "如：招式写实，写清发力与落点；不写看不见的气劲。"
                    : active === "defense"
                      ? "如：写承受——骨节发麻、脚下泥土被踩陷，不写轻松化解。"
                      : active === "dialogue"
                        ? "如：对话短，一来一回不留客套；不解释自己。"
                        : "如：少形容词，多动作与物件；不写「他很愤怒」这种总结。"
                }
                style={{
                  width: "100%",
                  resize: "vertical",
                  padding: 10,
                  border: "1px solid var(--nv-border-2)",
                  background: "var(--nv-surface-2)",
                  color: "var(--nv-text-primary)",
                  fontSize: 12,
                  lineHeight: 1.75,
                }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
                <span style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>
                  {(cfg[active] || "").length}/{STYLE_TEXT_LIMIT} 字
                </span>
                {(cfg[active] || "").trim() && (
                  <button
                    onClick={() => setChannel("")}
                    style={{ fontSize: 10.5, color: "var(--nv-text-tertiary)", background: "none", border: 0, cursor: "pointer" }}
                  >
                    清空这一段
                  </button>
                )}
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  onClick={() => void saveCombat()}
                  disabled={busy || !dirty}
                  style={{
                    padding: "6px 16px",
                    fontSize: 12,
                    cursor: busy || !dirty ? "not-allowed" : "pointer",
                    opacity: busy || !dirty ? 0.55 : 1,
                    background: "var(--zm-zhu, #9B3A2C)",
                    color: "#EFE6D3",
                    border: 0,
                  }}
                >
                  {busy ? "保存中…" : "保存并注入"}
                </button>
                {dirty && (
                  <button
                    onClick={() => {
                      setCfg(saved);
                      setMsg("已撤销未保存的改动。");
                    }}
                    style={{ fontSize: 11, color: "var(--nv-text-secondary)", background: "none", border: 0, cursor: "pointer" }}
                  >
                    撤销改动
                  </button>
                )}
                {!isGameStyleEmpty(saved) && (
                  <button
                    onClick={() => {
                      setCfg({});
                      setMsg("已清空编辑区，点「保存并注入」后生效。");
                    }}
                    style={{ fontSize: 11, color: "var(--nv-text-tertiary)", background: "none", border: 0, cursor: "pointer" }}
                  >
                    全部清空
                  </button>
                )}
                {msg && <span style={{ fontSize: 11, color: "var(--nv-text-secondary)" }}>{msg}</span>}
              </div>

              <div
                style={{
                  marginTop: 14,
                  padding: "8px 10px",
                  border: "1px solid var(--nv-border-2)",
                  background: "var(--nv-surface-2)",
                  fontSize: 11,
                  lineHeight: 1.7,
                  color: "var(--nv-text-secondary)",
                }}
              >
                <b style={{ color: "var(--nv-text-primary)" }}>当前生效</b>
                {"　"}
                {isGameStyleEmpty(saved)
                  ? "未设置战斗笔法（按原有笔法写）"
                  : `${countGameStyle(saved)} 段：${STYLE_CHANNELS.filter((c) => (saved[c] || "").trim()).map((c) => STYLE_CHANNEL_LABEL[c]).join(" · ")}`}
                {dirty && <span style={{ color: "var(--zm-zhu, #9B3A2C)" }}>　（编辑区有未保存改动）</span>}
              </div>

              <div style={{ marginTop: 16 }}>
                <h4 style={{ fontSize: 12, margin: "0 0 6px", color: "var(--nv-text-secondary)" }}>
                  实际注入的提示词
                  <span style={{ fontWeight: 400, marginLeft: 6, fontSize: 10.5, color: "var(--nv-text-tertiary)" }}>
                    {combatApplied.length ? `已注入：${combatApplied.map((c) => STYLE_CHANNEL_LABEL[c]).join(" · ")}` : "（空）"}
                  </span>
                </h4>
                <pre
                  style={{
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontSize: 10.5,
                    lineHeight: 1.65,
                    color: "var(--nv-text-secondary)",
                    background: "var(--nv-surface-2)",
                    border: "1px solid var(--nv-border-2)",
                    padding: 10,
                    maxHeight: 220,
                    overflowY: "auto",
                    margin: 0,
                  }}
                >
                  {preview || "（尚未填写。填了之后这里显示模型真正收到的那一段。）"}
                </pre>
              </div>

              <p style={{ fontSize: 10.5, lineHeight: 1.7, color: "var(--nv-text-tertiary)", margin: "12px 0 0" }}>
                落点：正文叙事 → 每一轮正文与开场；攻势 / 守势 → 战斗推演（双方各出手一次，两段同时注入）；
                对话语气 → 对话类行动。叙事文风与战斗笔法互不覆盖。
              </p>
            </>
          )}
        </div>
      </div>
    </FloatingLayer>
  );
}

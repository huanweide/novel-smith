"use client";

/**
 * 家室人物册（2026-12-06）。
 * 纸本肖像卡 + 真实亲属/道侣关系 + 成长时间线；怀孕、取名与设置仍用同一家庭接口。
 * 所有相处动作都进入主叙事或既有传音/社交链，不做只有动画的假按钮。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/Modal";
import {
  pregnancyProgress,
  STAGE_AGE_LABEL,
  STAGE_LABEL,
} from "@/core/game/family-life";
import type { FamilyChild, FamilyLedger } from "@/core/game/narrative/types";
import type { WorldClock } from "@/core/game/world-clock";

interface RelationRow { name?: string; relation?: string; kind?: string; level?: number }
interface People {
  name: string;
  age?: string;
  gender?: string;
  genderLabel?: string;
  adult?: boolean;
  role?: string;
  relationNote?: string;
  relations?: RelationRow[];
}
interface LinkRow { a: string; b: string; status: string; bond?: string }
interface Chronicle { chapter: number; title: string; summary: string; status: string }
interface FamilyResponse {
  ok?: boolean;
  error?: string;
  family: FamilyLedger;
  clock: WorldClock;
  chapter: number;
  round: number;
  playerName: string;
  sagaUpdatedAt: string;
  people: People[];
  sagaRelations?: Record<string, { level?: number; reason?: string }>;
  partners?: string[];
  present?: string[];
  links?: LinkRow[];
  chronicle?: Chronicle[];
}

interface Props {
  sagaId: string;
  /** 大窗模式：人物卡两列；抽屉内自动单列。 */
  wide?: boolean;
  disabled?: boolean;
  onOpenCharacter?: (name: string) => void;
  onOpenChat?: (name: string) => void;
  onOpenSocial?: (name: string) => void;
  onAct?: (text: string) => void | Promise<unknown>;
  onChanged?: () => void;
}

type PersonKind = "partner" | "child" | "kin";
interface AlbumPerson {
  name: string;
  kind: PersonKind;
  relation: string;
  ageText: string;
  stageText?: string;
  detail: string;
  child?: FamilyChild;
  people?: People;
  level?: number;
  here: boolean;
  canChat: boolean;
}

function ageLabel(age: unknown): string {
  const text = String(age ?? "").trim();
  return text ? (/岁$/.test(text) ? text : `${text} 岁`) : "年岁未详";
}

function initials(name: string): string {
  return name.slice(-2);
}

function Avatar({ sagaId, name, large = false }: { sagaId: string; name: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [name]);
  const src = `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}`;
  return (
    <div className={`nv-family-portrait${large ? " large" : ""}`}>
      {!failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={`${name}的立绘`} loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <span className="nv-family-portrait-fallback" aria-hidden="true">{initials(name)}</span>
      )}
      <i className="nv-family-portrait-seal" aria-hidden="true">{name.slice(0, 1)}</i>
    </div>
  );
}

export function FamilyPanel({
  sagaId,
  wide = false,
  disabled = false,
  onOpenCharacter,
  onOpenChat,
  onOpenSocial,
  onAct,
  onChanged,
}: Props) {
  const [data, setData] = useState<FamilyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [nameChild, setNameChild] = useState<FamilyChild | null>(null);
  const [nameValue, setNameValue] = useState("");
  const [nameCandidates, setNameCandidates] = useState<string[]>([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [settingOpen, setSettingOpen] = useState(false);
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [timelineFilter, setTimelineFilter] = useState<"family" | "chapter">("family");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "读取家庭账失败");
      setData(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取家庭账失败");
    } finally {
      setLoading(false);
    }
  }, [sagaId]);

  useEffect(() => { void load(); }, [load]);

  const patch = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, expectedUpdatedAt: data?.sagaUpdatedAt }),
      });
      const json = await res.json();
      if (res.status === 409 && json.code === "FAMILY_CONFLICT") {
        await load();
        throw new Error(json.error || "家庭账刚更新，请再点一次");
      }
      if (!res.ok || !json.ok) throw new Error(json.error || "没有保存");
      if (json.family) setData((prev) => prev ? { ...prev, family: json.family } : prev);
      await load();
      onChanged?.();
      return json;
    } catch (e) {
      setError(e instanceof Error ? e.message : "没有保存");
      return null;
    } finally {
      setBusy(null);
    }
  };

  const openNaming = (child: FamilyChild) => {
    setNameChild(child);
    setNameValue("");
    setNameCandidates([]);
    setNote(null);
  };

  const generateNames = async () => {
    if (!nameChild) return;
    setNameLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family/names`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          childId: nameChild.id,
          sex: nameChild.sex,
          parents: nameChild.parents,
          surname: nameChild.parents[0]?.slice(0, 1) || "",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "暂时没想出名字");
      setNameCandidates(Array.isArray(json.names) ? json.names.slice(0, 6) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "暂时没想出名字；也可以自己取");
    } finally {
      setNameLoading(false);
    }
  };

  const confirmName = async () => {
    if (!nameChild || !nameValue.trim()) {
      setError("先写一个名字");
      return;
    }
    const name = nameValue.trim();
    const json = await patch({ action: "nameChild", childId: nameChild.id, name }, "name");
    if (json) {
      setNote(`「${name}」已写入人物卡与双亲关系`);
      setNameChild(null);
      setNameValue("");
    }
  };

  const clock = data?.clock || { day: 1, period: 0 };
  const family = data?.family;
  const activePregnancies = useMemo(() => (family?.pregnancies || []).filter((p) => p.status === "active"), [family]);
  const unborn = useMemo(() => (family?.children || []).filter((c) => !c.named), [family]);
  const children = useMemo(() => (family?.children || []).filter((c) => c.named), [family]);

  const people = useMemo(() => {
    if (!data) return [] as AlbumPerson[];
    const byName = new Map(data.people.map((p) => [p.name, p]));
    const player = data.playerName;
    const present = new Set(data.present || []);
    const acceptedLinks = new Map<string, LinkRow>();
    for (const link of data.links || []) {
      if (link.status === "accepted" && (link.a === player || link.b === player)) {
        acceptedLinks.set(link.a === player ? link.b : link.a, link);
      }
    }
    const out: AlbumPerson[] = [];
    const seen = new Set<string>();
    const add = (name: string, kind: PersonKind, relation: string, child?: FamilyChild, fallbackLevel?: number) => {
      if (!name || name === player || seen.has(name)) return;
      seen.add(name);
      const sheet = byName.get(name);
      const link = acceptedLinks.get(name);
      const level = data.sagaRelations?.[name]?.level ?? sheet?.relations?.find((r) => r.name === player)?.level ?? fallbackLevel;
      const here = !!player && (name === player || present.has(name));
      out.push({
        name,
        kind,
        relation,
        ageText: child ? `${child.age} 岁` : ageLabel(sheet?.age),
        stageText: child ? STAGE_LABEL[child.stage] : undefined,
        detail: child
          ? `${child.parents.join(" 与 ")}的${child.sex === "男" ? "儿子" : "女儿"} · ${STAGE_AGE_LABEL[child.stage]}`
          : [sheet?.role, sheet?.relationNote].filter(Boolean).join(" · ") || relation,
        child,
        people: sheet,
        level: typeof level === "number" ? level : link ? 60 : undefined,
        here,
        canChat: !!link || kind === "partner",
      });
    };

    for (const name of data.partners || []) add(name, "partner", "道侣");
    for (const child of children) {
      if (child.name) add(child.name, "child", child.sex === "男" ? "儿子" : "女儿", child, 60);
    }
    // 老存档可能没有 lover 链，但角色卡已经写了夫妻/道侣/亲属。
    for (const person of data.people) {
      if (seen.has(person.name)) continue;
      const ownRelation = person.relations?.find((r) => r.name === player);
      const text = `${ownRelation?.relation || ""} ${person.relationNote || ""} ${person.role || ""}`;
      if (/道侣|夫君|妻子|夫人|相公|娘子|伴侣|爱人/.test(text)) add(person.name, "partner", "道侣");
      else if (/儿子|女儿|孩儿|长子|长女|次子|次女/.test(text)) add(person.name, "child", /女/.test(text) ? "女儿" : "儿子");
      else if (/父亲|母亲|家父|家母|兄长|姐姐|弟弟|妹妹/.test(text) && ownRelation?.kind === "kin") {
        add(person.name, "kin", ownRelation?.relation || "家人");
      }
    }
    for (const [name, rel] of Object.entries(data.sagaRelations || {})) {
      if (seen.has(name)) continue;
      const text = rel?.reason || "";
      if (/道侣|夫妻|夫君|妻子|夫人|相公|娘子/.test(text)) add(name, "partner", "道侣", undefined, rel.level);
      else if (/儿子|女儿|父子|父女|母子|母女/.test(text)) add(name, "child", /女|母/.test(text) ? "女儿" : "儿子", undefined, rel.level);
    }
    return out;
  }, [data, children]);

  const timeline = useMemo(() => {
    if (!family) return [];
    if (timelineFilter === "family") {
      return family.events.slice(-40).reverse().map((e) => ({
        id: e.id,
        overline: e.year ? `第 ${e.year} 年` : `第 ${e.day} 日`,
        title: e.title || (e.type === "birth" ? "家中添丁" : e.type === "naming" ? "取名入谱" : e.type === "stage" ? "成长" : "家事"),
        text: e.text,
        chapter: e.chapter,
      }));
    }
    return (data?.chronicle || []).slice(0, 30).map((c) => ({
      id: `ch_${c.chapter}`,
      overline: `第 ${c.chapter} 章`,
      title: c.title,
      text: c.summary,
      chapter: c.chapter,
    }));
  }, [family, data, timelineFilter]);

  const doAction = (person: AlbumPerson, action: "talk" | "accompany" | "teach" | "gift" | "dual" | "chat") => {
    setMoreFor(null);
    if (action === "chat") {
      if (person.canChat) onOpenChat?.(person.name);
      else onOpenSocial?.(person.name);
      return;
    }
    if (action === "talk") {
      if (!person.here) {
        if (person.canChat) onOpenChat?.(person.name);
        else onOpenSocial?.(person.name);
      } else {
        onAct?.(`与${person.name}当面叙话，问问 TA 近来的境况与打算`);
      }
      return;
    }
    if (action === "accompany") onAct?.(`陪在${person.name}身边，安静相处片刻，照 TA 的反应自然推进`);
    if (action === "teach") onAct?.(`悉心教导${person.name}修行与为人处世，根据 TA 的年龄和境界自然交流`);
    if (action === "gift") {
      onOpenSocial?.(person.name);
    }
    if (action === "dual") onAct?.(`与道侣${person.name}独处双修，彼此自愿、克制亲密，场景含蓄留白；是否有后续身孕由正文与家庭账确认`);
  };

  if (loading) return <div className="nv-family-loading"><span />正在翻开家室人物册…</div>;
  if (!data || !family) return <p className="nv-empty">{error || "家庭账暂时打不开"}</p>;

  return (
    <div className={`nv-family${wide ? " wide" : ""}`}>
      <header className="nv-family-head">
        <div>
          <p className="nv-family-eyebrow">家 室 人 物 册</p>
          <h3>灯火可亲，岁月有成</h3>
          <p className="nv-family-clock">第 {clock.day} 日 · {data.chapter ? `第 ${data.chapter} 章` : "尚未开章"} · 家人 {people.length} 位</p>
        </div>
        <button type="button" className="nv-family-text-btn" onClick={() => setSettingOpen((v) => !v)} aria-expanded={settingOpen}>
          {settingOpen ? "收起设置" : "家庭设置"}
        </button>
      </header>

      {error && <p className="nv-freedom-error" role="alert">{error}</p>}
      {note && <p className="nv-family-note" role="status">{note}</p>}

      {settingOpen && (
        <section className="nv-family-settings" aria-label="家庭与成长设置">
          <label>孕期（游戏日）
            <input type="number" min={30} max={3600} defaultValue={family.settings.pregnancyDays}
              onBlur={(e) => { const n = Number(e.target.value); if (n && n !== family.settings.pregnancyDays) void patch({ action: "settings", pregnancyDays: n }, "days"); }} />
          </label>
          <label>基础怀孕概率（0–1）
            <input type="number" min={0} max={1} step={0.05} defaultValue={family.settings.conceptionChance}
              onBlur={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n !== family.settings.conceptionChance) void patch({ action: "settings", conceptionChance: n }, "chance"); }} />
          </label>
          <label>有孕反馈（后续第几轮）
            <input type="number" min={1} max={20} defaultValue={family.settings.conceptionCheckRounds}
              onBlur={(e) => { const n = Number(e.target.value); if (n && n !== family.settings.conceptionCheckRounds) void patch({ action: "settings", conceptionCheckRounds: n }, "rounds"); }} />
          </label>
          <label className="nv-family-check"><input type="checkbox" checked={family.settings.autoBirthEnabled}
            onChange={(e) => void patch({ action: "settings", autoBirthEnabled: e.target.checked }, "birth")} />到预产期自动记录出生</label>
          <label className="nv-family-check"><input type="checkbox" checked={family.settings.autoAgeEnabled}
            onChange={(e) => void patch({ action: "settings", autoAgeEnabled: e.target.checked }, "age")} />随游戏日与年度时间线成长</label>
          <p>默认孕期 280 日，可按世界观修改。年龄优先按真实游戏日与明确跨年计算；连续三章没有时间变化，会在第三章收束时给孩子增加 1 岁保底，同一章不重复结算。</p>
        </section>
      )}

      {unborn.length > 0 && (
        <section className="nv-family-alert">
          <div><b>有 {unborn.length} 个孩子尚未取名入谱</b><p>出生已经记下，取名后才会建立人物卡与亲属关系。</p></div>
          {unborn.map((child) => (
            <button key={child.id} type="button" className="nv-family-primary" onClick={() => openNaming(child)}>为孩子取名</button>
          ))}
        </section>
      )}

      {people.length > 0 ? (
        <section className="nv-family-album" aria-label="家人角色卡">
          {people.map((person) => (
            <article className={`nv-family-card ${person.kind}`} key={person.name}>
              <button type="button" className="nv-family-portrait-btn" onClick={() => onOpenCharacter?.(person.name)} title={`打开${person.name}的角色卡`}>
                <Avatar sagaId={sagaId} name={person.name} large />
                <span className={`nv-family-presence${person.here ? " here" : ""}`}>{person.here ? "同场" : "异地"}</span>
              </button>
              <div className="nv-family-card-body">
                <div className="nv-family-card-heading">
                  <div>
                    <p className="nv-family-relation">{person.relation}</p>
                    <button type="button" className="nv-family-name" onClick={() => onOpenCharacter?.(person.name)}>{person.name}</button>
                  </div>
                  <span className="nv-family-age">{person.ageText}{person.stageText && <em>{person.stageText}</em>}</span>
                </div>
                <p className="nv-family-card-detail">{person.detail}</p>
                {typeof person.level === "number" && (
                  <div className="nv-family-bond" title="现有关系/好感记录；没有记录时不显示">
                    <span>亲近</span>
                    <i><b style={{ width: `${Math.max(0, Math.min(100, person.level))}%` }} /></i>
                    <em>{person.level}</em>
                  </div>
                )}
                <div className="nv-family-actions">
                  <button type="button" className="nv-family-main-action" disabled={disabled}
                    onClick={() => doAction(person, person.kind === "child" ? "teach" : "talk")}>
                    <Icon name={person.kind === "child" ? "book" : "messageCircle"} size={13} />
                    {person.kind === "child" ? "教导陪伴" : person.here ? "当面叙话" : person.canChat ? "传音叙话" : "前往往来"}
                  </button>
                  <button type="button" className="nv-family-icon-action" onClick={() => doAction(person, "chat")} title={person.canChat ? "打开传音" : "前往互动建立联系"} aria-label={`与${person.name}传音或互动`}>
                    <Icon name="radio" size={14} />
                  </button>
                  <div className="nv-family-more-wrap">
                    <button type="button" className={`nv-family-icon-action${moreFor === person.name ? " on" : ""}`} aria-label={`${person.name}的更多相处`} aria-expanded={moreFor === person.name}
                      onClick={() => setMoreFor((v) => v === person.name ? null : person.name)}>···</button>
                    {moreFor === person.name && (
                      <div className="nv-family-more-menu">
                        <button type="button" disabled={disabled} onClick={() => doAction(person, "accompany")}>静静陪伴</button>
                        {person.kind === "child" && <button type="button" disabled={disabled} onClick={() => doAction(person, "teach")}>教导修行</button>}
                        <button type="button" onClick={() => doAction(person, "gift")}>赠礼 / 互动</button>
                        {person.kind === "partner" && person.here && person.people?.adult !== false && (
                          <button type="button" disabled={disabled} onClick={() => doAction(person, "dual")}>独处双修</button>
                        )}
                        <button type="button" onClick={() => { setMoreFor(null); onOpenCharacter?.(person.name); }}>查看人物卡</button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <section className="nv-family-empty-album">
          <span className="nv-family-empty-mark">家</span>
          <div><b>家室册还空着</b><p>已有道侣或儿女后，会在这里聚成人物卡。也可以先去「互动」与心仪之人相处。</p></div>
          {onOpenSocial && <button type="button" onClick={() => onOpenSocial("")}>去结识</button>}
        </section>
      )}

      {activePregnancies.length > 0 && (
        <section className="nv-family-section">
          <div className="nv-family-section-head"><h4>孕育中的期待</h4><span>{activePregnancies.length} 段孕期</span></div>
          {activePregnancies.map((p) => {
            const progress = pregnancyProgress(p, clock.day, family.settings.pregnancyDays);
            return (
              <div className="nv-family-preg" key={p.id}>
                <div className="nv-family-preg-top"><b>{p.mother}</b><span>{progress.remaining > 0 ? `还有 ${progress.remaining} 日` : "已到预产期"}</span></div>
                <p>{p.parents.join(" 与 ")} · 第 {p.conceivedDay} 日有孕</p>
                <div className="nv-family-bar"><i style={{ width: `${progress.percent}%` }} /></div>
                {progress.remaining <= 0 && <button type="button" disabled={busy === p.id} onClick={() => void patch({ action: "recordBirth", pregnancyId: p.id }, p.id)}>{busy === p.id ? "记录中…" : "记录出生"}</button>}
              </div>
            );
          })}
        </section>
      )}

      <section className="nv-family-section nv-family-growth">
        <div className="nv-family-section-head">
          <h4>成长与岁月</h4>
          <button type="button" className="nv-family-text-btn" disabled={busy === "advance"} onClick={() => void patch({ action: "advance" }, "advance")}>{busy === "advance" ? "检查中…" : "核对成长"}</button>
        </div>
        {children.length === 0 ? <p className="nv-family-muted">子女取名入卡后，年龄、阶段和亲属关系会显示在这里。</p> : (
          <div className="nv-family-growth-list">
            {children.map((child) => (
              <button type="button" key={child.id} onClick={() => onOpenCharacter?.(child.name!)}>
                <span>{child.name}</span><em>{child.age} 岁 · {STAGE_LABEL[child.stage]}</em>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="nv-family-timeline">
        <div className="nv-family-section-head">
          <h4>家事与年轮</h4>
          <div className="nv-family-tabs" role="tablist" aria-label="时间线来源">
            <button type="button" role="tab" aria-selected={timelineFilter === "family"} className={timelineFilter === "family" ? "on" : ""} onClick={() => setTimelineFilter("family")}>家中大事</button>
            <button type="button" role="tab" aria-selected={timelineFilter === "chapter"} className={timelineFilter === "chapter" ? "on" : ""} onClick={() => setTimelineFilter("chapter")}>章节纪要</button>
          </div>
        </div>
        {timeline.length === 0 ? (
          <p className="nv-family-muted">{timelineFilter === "family" ? "出生、取名、成长与明确跨年会记在这里。" : "章节收束并生成纪要后，真实发生的大事会留在这里。"}</p>
        ) : (
          <ol className="nv-family-events">
            {timeline.map((e) => (
              <li key={e.id}>
                <span className="nv-family-event-time">{e.overline}</span>
                <div><b>{e.title}</b><p>{e.text}</p>{e.chapter > 0 && <em>第 {e.chapter} 章</em>}</div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <Modal open={!!nameChild} onClose={() => setNameChild(null)} bare labelledBy="family-name-title" panelClassName="nv-wb w-full max-w-[520px] p-5">
        <h2 id="family-name-title" className="nv-wb-title"><Icon name="bookmarked" size={16} /> 给孩子取名</h2>
        <p className="nv-hint mt-2">{nameChild?.parents.join(" 与 ")}的{nameChild?.sex}孩。确认后写入人物卡，并在双亲卡里登记亲属关系；名字之后仍可在角色卡中修改。</p>
        <div className="mt-4 flex gap-2">
          <input className="nv-input" value={nameValue} maxLength={40} autoFocus placeholder="自己取一个名字"
            onChange={(e) => setNameValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void confirmName(); }} />
          <button className="nv-family-primary" disabled={busy === "name"} onClick={() => void confirmName()}>确认入卡</button>
        </div>
        <div className="mt-3">
          <button type="button" className="nv-family-generate" disabled={nameLoading} onClick={() => void generateNames()}>{nameLoading ? "正在想…" : "让墨灵给几个候选名"}</button>
          {nameCandidates.length > 0 && <div className="nv-family-names">{nameCandidates.map((n) => <button key={n} type="button" onClick={() => setNameValue(n)}>{n}</button>)}</div>}
        </div>
      </Modal>
    </div>
  );
}

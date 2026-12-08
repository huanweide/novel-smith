"use client";

/**
 * 关系谱册（2026-12-08 改版，原「家室人物册」）。
 *
 * 纯净查看型关系档案：
 *   - 家谱：按辈分（上一代 / 同辈 / 下一代）展示血亲与直系家人；
 *   - 亲密关系：展示道侣与伴侣记录；
 *   - 个人关系：展示师徒、结义、同门、盟友、战友、仇敌、相识等全部人际关系；
 *   - 儿女：孕期进度、出生取名入谱、年龄成长与家事年轮。
 *
 * 去掉所有花哨操作按钮，点击人名/立绘只查看人物卡。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/Modal";
import {
  pregnancyProgress,
  STAGE_AGE_LABEL,
  STAGE_LABEL,
} from "@/core/game/family-life";
import { GEN_LABEL, GEN_ORDER, genOf, groupOf, type Gen } from "@/core/game/kin-tree";
import { BOND_LABEL } from "@/core/game/world-social";
import type { BondKind } from "@/core/game/world-contacts";
import type { FamilyChild, FamilyLedger } from "@/core/game/narrative/types";
import type { WorldClock } from "@/core/game/world-clock";

interface RelationRow {
  name?: string;
  relation?: string;
  kind?: "kin" | "close" | "other";
  level?: number;
}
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
interface LinkRow {
  a: string;
  b: string;
  status: string;
  bond?: string;
}
interface Chronicle {
  chapter: number;
  title: string;
  summary: string;
  status: string;
}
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
  wide?: boolean;
  disabled?: boolean;
  onOpenCharacter?: (name: string) => void;
  onOpenChat?: (name: string) => void;
  onOpenSocial?: (name: string) => void;
  onAct?: (text: string) => void | Promise<unknown>;
  onChanged?: () => void;
}

type RelTab = "kin" | "intimate" | "personal" | "children";

interface RelCardItem {
  name: string;
  relation: string;
  ageText: string;
  stageText?: string;
  detail: string;
  level?: number;
  here: boolean;
  gen?: Gen;
  child?: FamilyChild;
}

function ageLabel(age: unknown): string {
  const text = String(age ?? "").trim();
  return text ? (/岁$/.test(text) ? text : `${text} 岁`) : "年岁未详";
}

function initials(name: string): string {
  return name.slice(-2);
}

function bondName(bond?: string): string {
  if (!bond) return "";
  return BOND_LABEL[bond as BondKind] || bond;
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
        <span className="nv-family-portrait-fallback" aria-hidden="true">
          {initials(name)}
        </span>
      )}
      <i className="nv-family-portrait-seal" aria-hidden="true">
        {name.slice(0, 1)}
      </i>
    </div>
  );
}

export function FamilyPanel({
  sagaId,
  wide = false,
  onOpenCharacter,
  onChanged,
}: Props) {
  const [data, setData] = useState<FamilyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [tab, setTab] = useState<RelTab>("kin");
  const [nameChild, setNameChild] = useState<FamilyChild | null>(null);
  const [nameValue, setNameValue] = useState("");
  const [nameCandidates, setNameCandidates] = useState<string[]>([]);
  const [nameLoading, setNameLoading] = useState(false);
  const [settingOpen, setSettingOpen] = useState(false);
  const [timelineFilter, setTimelineFilter] = useState<"family" | "chapter">("family");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/family`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "读取关系账失败");
      setData(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取关系账失败");
    } finally {
      setLoading(false);
    }
  }, [sagaId]);

  useEffect(() => {
    void load();
  }, [load]);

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
        throw new Error(json.error || "关系账刚更新，请再点一次");
      }
      if (!res.ok || !json.ok) throw new Error(json.error || "没有保存");
      if (json.family) setData((prev) => (prev ? { ...prev, family: json.family } : prev));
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
  const activePregnancies = useMemo(
    () => (family?.pregnancies || []).filter((p) => p.status === "active"),
    [family]
  );
  const unborn = useMemo(() => (family?.children || []).filter((c) => !c.named), [family]);
  const children = useMemo(() => (family?.children || []).filter((c) => c.named), [family]);

  const { kinList, intimateList, personalList, childCards } = useMemo(() => {
    const kin: RelCardItem[] = [];
    const intimate: RelCardItem[] = [];
    const personal: RelCardItem[] = [];
    const childOut: RelCardItem[] = [];
    if (!data) return { kinList: kin, intimateList: intimate, personalList: personal, childCards: childOut };

    const byName = new Map(data.people.map((p) => [p.name, p]));
    const player = data.playerName;
    const present = new Set(data.present || []);
    const playerSheet = player ? byName.get(player) : undefined;
    const playerRelFromSelf = new Map<string, RelationRow>();
    for (const r of playerSheet?.relations || []) {
      if (r?.name) playerRelFromSelf.set(r.name, r);
    }

    const linkByName = new Map<string, LinkRow>();
    for (const link of data.links || []) {
      if (link.a === player || link.b === player) {
        const other = link.a === player ? link.b : link.a;
        if (other && other !== player) linkByName.set(other, link);
      }
    }

    const makeCard = (
      name: string,
      relation: string,
      opts?: { child?: FamilyChild; fallbackLevel?: number; detailOverride?: string }
    ): RelCardItem => {
      const sheet = byName.get(name);
      const level =
        data.sagaRelations?.[name]?.level ??
        sheet?.relations?.find((r) => r.name === player)?.level ??
        playerRelFromSelf.get(name)?.level ??
        opts?.fallbackLevel;
      return {
        name,
        relation: relation || "相识",
        ageText: opts?.child ? `${opts.child.age} 岁` : ageLabel(sheet?.age),
        stageText: opts?.child ? STAGE_LABEL[opts.child.stage] : undefined,
        detail:
          opts?.detailOverride ||
          (opts?.child
            ? `${opts.child.parents.join(" 与 ")}的${opts.child.sex === "男" ? "儿子" : "女儿"} · ${STAGE_AGE_LABEL[opts.child.stage]}`
            : [sheet?.role, sheet?.relationNote, data.sagaRelations?.[name]?.reason].filter(Boolean).join(" · ") ||
              relation),
        level: typeof level === "number" ? level : undefined,
        here: !!player && present.has(name),
        gen: opts?.child ? "down" : genOf(relation, name) || "same",
        child: opts?.child,
      };
    };

    const seenIntimate = new Set<string>();
    const seenKin = new Set<string>();
    const seenPersonal = new Set<string>();

    // 1. 儿女（入谱子女 + 归入家谱下一代）
    for (const c of children) {
      if (!c.name) continue;
      const rel = c.sex === "男" ? "儿子" : "女儿";
      const card = makeCard(c.name, rel, { child: c, fallbackLevel: 60 });
      childOut.push(card);
      if (!seenKin.has(c.name)) {
        seenKin.add(c.name);
        kin.push(card);
      }
    }

    // 2. 亲密关系（道侣/伴侣）
    for (const pName of data.partners || []) {
      if (!pName || pName === player || seenIntimate.has(pName)) continue;
      seenIntimate.add(pName);
      const card = makeCard(pName, "道侣");
      intimate.push(card);
      if (!seenKin.has(pName)) {
        seenKin.add(pName);
        kin.push({ ...card, gen: "same" });
      }
    }

    // 3. 人物卡 & 主角自身关系表归类
    const allCandidateNames = new Set<string>();
    for (const p of data.people) if (p.name && p.name !== player) allCandidateNames.add(p.name);
    for (const n of playerRelFromSelf.keys()) if (n && n !== player) allCandidateNames.add(n);
    for (const n of linkByName.keys()) if (n && n !== player) allCandidateNames.add(n);
    for (const n of Object.keys(data.sagaRelations || {})) if (n && n !== player) allCandidateNames.add(n);

    for (const name of allCandidateNames) {
      const sheet = byName.get(name);
      const ownRel = sheet?.relations?.find((r) => r.name === player);
      const selfRel = playerRelFromSelf.get(name);
      const link = linkByName.get(name);
      const sagaRel = data.sagaRelations?.[name];

      const rawLabel =
        selfRel?.relation ||
        ownRel?.relation ||
        (link?.bond && link.bond !== "acquaintance" ? bondName(link.bond) : "") ||
        sheet?.relationNote ||
        "";
      const combinedText = `${rawLabel} ${sagaRel?.reason || ""} ${sheet?.role || ""}`;

      if (/道侣|夫君|妻子|夫人|相公|娘子|伴侣|爱人|心上人|情人/.test(combinedText) || link?.bond === "lover") {
        if (!seenIntimate.has(name)) {
          seenIntimate.add(name);
          const card = makeCard(name, rawLabel || "道侣", { fallbackLevel: sagaRel?.level });
          intimate.push(card);
          if (!seenKin.has(name)) {
            seenKin.add(name);
            kin.push({ ...card, gen: "same" });
          }
        }
        continue;
      }

      const kind = groupOf({ relation: rawLabel, kind: selfRel?.kind || ownRel?.kind });
      if (kind === "kin" || link?.bond === "kin" || /儿子|女儿|父|母|兄|弟|姐|妹|祖|孙/.test(rawLabel)) {
        if (!seenKin.has(name)) {
          seenKin.add(name);
          kin.push(makeCard(name, rawLabel || "血亲", { fallbackLevel: sagaRel?.level }));
        }
        continue;
      }

      // 其余全部归入个人关系（含师徒、结义、同门、盟友、战友、仇敌、相识等）
      const hasAnyRecord =
        Boolean(rawLabel) ||
        Boolean(link && (link.status === "accepted" || link.status === "severed")) ||
        typeof sagaRel?.level === "number";
      if (hasAnyRecord && !seenPersonal.has(name)) {
        seenPersonal.add(name);
        const label =
          rawLabel ||
          (link?.bond ? bondName(link.bond) : "") ||
          (typeof sagaRel?.level === "number" && sagaRel.level <= -20 ? "仇隙" : "相识");
        personal.push(makeCard(name, label, { fallbackLevel: sagaRel?.level }));
      }
    }

    return { kinList: kin, intimateList: intimate, personalList: personal, childCards: childOut };
  }, [data, children]);

  const kinGroups = useMemo(() => {
    const grouped: Record<Gen, RelCardItem[]> = { up: [], same: [], down: [] };
    for (const item of kinList) {
      grouped[item.gen || "same"].push(item);
    }
    return grouped;
  }, [kinList]);

  const timeline = useMemo(() => {
    if (!family) return [];
    if (timelineFilter === "family") {
      return family.events
        .slice(-40)
        .reverse()
        .map((e) => ({
          id: e.id,
          overline: e.year ? `第 ${e.year} 年` : `第 ${e.day} 日`,
          title:
            e.title ||
            (e.type === "birth"
              ? "家中添丁"
              : e.type === "naming"
              ? "取名入谱"
              : e.type === "stage"
              ? "成长"
              : "家事"),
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

  if (loading) {
    return (
      <div className="nv-family-loading">
        <span />
        正在翻开关系谱册…
      </div>
    );
  }
  if (!data || !family) return <p className="nv-empty">{error || "关系账暂时打不开"}</p>;

  const renderPersonCard = (person: RelCardItem, cardTone: "partner" | "child" | "kin") => (
    <article className={`nv-family-card ${cardTone}`} key={`${cardTone}_${person.name}`}>
      <button
        type="button"
        className="nv-family-portrait-btn"
        onClick={() => onOpenCharacter?.(person.name)}
        title={`打开${person.name}的角色卡`}
      >
        <Avatar sagaId={sagaId} name={person.name} large />
        <span className={`nv-family-presence${person.here ? " here" : ""}`}>{person.here ? "同场" : "异地"}</span>
      </button>
      <div className="nv-family-card-body">
        <div className="nv-family-card-heading">
          <div>
            <p className="nv-family-relation">{person.relation}</p>
            <button type="button" className="nv-family-name" onClick={() => onOpenCharacter?.(person.name)}>
              {person.name}
            </button>
          </div>
          <span className="nv-family-age">
            {person.ageText}
            {person.stageText && <em>{person.stageText}</em>}
          </span>
        </div>
        <p className="nv-family-card-detail">{person.detail}</p>
        {typeof person.level === "number" && (
          <div className="nv-family-bond" title="当前好感/亲近记录">
            <span>亲近</span>
            <i>
              <b style={{ width: `${Math.max(0, Math.min(100, Math.max(0, person.level)))}%` }} />
            </i>
            <em>{person.level}</em>
          </div>
        )}
      </div>
    </article>
  );

  return (
    <div className={`nv-family${wide ? " wide" : ""}`}>
      <header className="nv-family-head">
        <div>
          <p className="nv-family-eyebrow">关 系 谱 册</p>
          <h3>家族脉络，尘世交游</h3>
          <p className="nv-family-clock">
            第 {clock.day} 日 · {data.chapter ? `第 ${data.chapter} 章` : "尚未开章"} · 血亲 {kinList.length} · 亲密{" "}
            {intimateList.length} · 个人 {personalList.length}
          </p>
        </div>
        <button
          type="button"
          className="nv-family-text-btn"
          onClick={() => setSettingOpen((v) => !v)}
          aria-expanded={settingOpen}
        >
          {settingOpen ? "收起设置" : "成长设置"}
        </button>
      </header>

      {error && (
        <p className="nv-freedom-error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="nv-family-note" role="status">
          {note}
        </p>
      )}

      {settingOpen && (
        <section className="nv-family-settings" aria-label="家庭与成长设置">
          <label>
            孕期（游戏日）
            <input
              type="number"
              min={30}
              max={3600}
              defaultValue={family.settings.pregnancyDays}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (n && n !== family.settings.pregnancyDays) void patch({ action: "settings", pregnancyDays: n }, "days");
              }}
            />
          </label>
          <label>
            基础怀孕概率（0–1）
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              defaultValue={family.settings.conceptionChance}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n !== family.settings.conceptionChance)
                  void patch({ action: "settings", conceptionChance: n }, "chance");
              }}
            />
          </label>
          <label>
            有孕反馈（后续第几轮）
            <input
              type="number"
              min={1}
              max={20}
              defaultValue={family.settings.conceptionCheckRounds}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (n && n !== family.settings.conceptionCheckRounds)
                  void patch({ action: "settings", conceptionCheckRounds: n }, "rounds");
              }}
            />
          </label>
          <label className="nv-family-check">
            <input
              type="checkbox"
              checked={family.settings.autoBirthEnabled}
              onChange={(e) => void patch({ action: "settings", autoBirthEnabled: e.target.checked }, "birth")}
            />
            到预产期自动记录出生
          </label>
          <label className="nv-family-check">
            <input
              type="checkbox"
              checked={family.settings.autoAgeEnabled}
              onChange={(e) => void patch({ action: "settings", autoAgeEnabled: e.target.checked }, "age")}
            />
            随游戏日与年度时间线成长
          </label>
          <p>默认孕期 280 日，可按世界观修改；连续三章无时间推进时会在第三章收束自动给孩子长 1 岁保底。</p>
        </section>
      )}

      {unborn.length > 0 && (
        <section className="nv-family-alert">
          <div>
            <b>有 {unborn.length} 个孩子尚未取名入谱</b>
            <p>出生已经记下，取名后才会建立人物卡与亲属关系。</p>
          </div>
          {unborn.map((child) => (
            <button key={child.id} type="button" className="nv-family-primary" onClick={() => openNaming(child)}>
              为孩子取名
            </button>
          ))}
        </section>
      )}

      <nav className="nv-rel-tabs" role="tablist" aria-label="关系分类">
        <button type="button" role="tab" aria-selected={tab === "kin"} className={`nv-rel-tab${tab === "kin" ? " on" : ""}`} onClick={() => setTab("kin")}>
          家谱 <em>{kinList.length}</em>
        </button>
        <button type="button" role="tab" aria-selected={tab === "intimate"} className={`nv-rel-tab${tab === "intimate" ? " on" : ""}`} onClick={() => setTab("intimate")}>
          亲密关系 <em>{intimateList.length}</em>
        </button>
        <button type="button" role="tab" aria-selected={tab === "personal"} className={`nv-rel-tab${tab === "personal" ? " on" : ""}`} onClick={() => setTab("personal")}>
          个人关系 <em>{personalList.length}</em>
        </button>
        <button type="button" role="tab" aria-selected={tab === "children"} className={`nv-rel-tab${tab === "children" ? " on" : ""}`} onClick={() => setTab("children")}>
          儿女与孕育 <em>{childCards.length + activePregnancies.length}</em>
        </button>
      </nav>

      {tab === "kin" && (
        <section className="nv-rel-tree" aria-label="家族谱系">
          {GEN_ORDER.map((g) => (
            <div className="nv-rel-gen" key={g}>
              <div className="nv-rel-gen-h">
                <span>{GEN_LABEL[g]}</span>
                <em>{g === "same" ? `${kinGroups[g].length + 1} 人（含你）` : `${kinGroups[g].length} 人`}</em>
              </div>
              <div className="nv-rel-nodes">
                {g === "same" && (
                  <div className="nv-rel-node self">
                    <Avatar sagaId={sagaId} name={data.playerName || "主角"} />
                    <div className="nv-rel-node-meta">
                      <b>{data.playerName || "此身"}</b>
                      <span>本人 · 谱系坐标</span>
                    </div>
                  </div>
                )}
                {kinGroups[g].map((person) => (
                  <button
                    type="button"
                    key={`kin_${person.name}`}
                    className="nv-rel-node"
                    onClick={() => onOpenCharacter?.(person.name)}
                    title={`查看${person.name}的人物卡`}
                  >
                    <Avatar sagaId={sagaId} name={person.name} />
                    <div className="nv-rel-node-meta">
                      <b className="truncate">{person.name}</b>
                      <span className="truncate">
                        {person.relation} · {person.ageText}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
              {g !== "same" && kinGroups[g].length === 0 && <p className="nv-family-muted">暂无{GEN_LABEL[g]}血亲记录。</p>}
            </div>
          ))}
        </section>
      )}

      {tab === "intimate" && (
        intimateList.length > 0 ? (
          <section className="nv-family-album" aria-label="亲密关系记录">
            {intimateList.map((p) => renderPersonCard(p, "partner"))}
          </section>
        ) : (
          <section className="nv-family-empty-album">
            <span className="nv-family-empty-mark">缘</span>
            <div>
              <b>暂无亲密关系记录</b>
              <p>结为道侣或伴侣后，会自动记录在这里。</p>
            </div>
          </section>
        )
      )}

      {tab === "personal" && (
        personalList.length > 0 ? (
          <section className="nv-family-album" aria-label="个人关系记录">
            {personalList.map((p) => renderPersonCard(p, "kin"))}
          </section>
        ) : (
          <section className="nv-family-empty-album">
            <span className="nv-family-empty-mark">交</span>
            <div>
              <b>暂无个人关系记录</b>
              <p>师徒、结义、同门、盟友、仇敌与相识之人都会汇聚于此。</p>
            </div>
          </section>
        )
      )}

      {tab === "children" && (
        <>
          {childCards.length > 0 ? (
            <section className="nv-family-album" aria-label="儿女名录">
              {childCards.map((p) => renderPersonCard(p, "child"))}
            </section>
          ) : (
            <section className="nv-family-empty-album">
              <span className="nv-family-empty-mark">嗣</span>
              <div>
                <b>暂无已入谱儿女</b>
                <p>有子嗣出生并取名后，会在这里记录年岁与成长。</p>
              </div>
            </section>
          )}

          {activePregnancies.length > 0 && (
            <section className="nv-family-section">
              <div className="nv-family-section-head">
                <h4>孕育中的期待</h4>
                <span>{activePregnancies.length} 段孕期</span>
              </div>
              {activePregnancies.map((p) => {
                const progress = pregnancyProgress(p, clock.day, family.settings.pregnancyDays);
                return (
                  <div className="nv-family-preg" key={p.id}>
                    <div className="nv-family-preg-top">
                      <b>{p.mother}</b>
                      <span>{progress.remaining > 0 ? `还有 ${progress.remaining} 日` : "已到预产期"}</span>
                    </div>
                    <p>
                      {p.parents.join(" 与 ")} · 第 {p.conceivedDay} 日有孕
                    </p>
                    <div className="nv-family-bar">
                      <i style={{ width: `${progress.percent}%` }} />
                    </div>
                    {progress.remaining <= 0 && (
                      <button
                        type="button"
                        disabled={busy === p.id}
                        onClick={() => void patch({ action: "recordBirth", pregnancyId: p.id }, p.id)}
                      >
                        {busy === p.id ? "记录中…" : "记录出生"}
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          <section className="nv-family-section nv-family-growth">
            <div className="nv-family-section-head">
              <h4>成长与岁月</h4>
              <button
                type="button"
                className="nv-family-text-btn"
                disabled={busy === "advance"}
                onClick={() => void patch({ action: "advance" }, "advance")}
              >
                {busy === "advance" ? "检查中…" : "核对成长"}
              </button>
            </div>
            {children.length === 0 ? (
              <p className="nv-family-muted">子女取名入卡后，年龄、阶段和亲属关系会显示在这里。</p>
            ) : (
              <div className="nv-family-growth-list">
                {children.map((child) => (
                  <button type="button" key={child.id} onClick={() => onOpenCharacter?.(child.name!)}>
                    <span>{child.name}</span>
                    <em>
                      {child.age} 岁 · {STAGE_LABEL[child.stage]}
                    </em>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="nv-family-timeline">
            <div className="nv-family-section-head">
              <h4>家事与年轮</h4>
              <div className="nv-family-tabs" role="tablist" aria-label="时间线来源">
                <button
                  type="button"
                  role="tab"
                  aria-selected={timelineFilter === "family"}
                  className={timelineFilter === "family" ? "on" : ""}
                  onClick={() => setTimelineFilter("family")}
                >
                  家中大事
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={timelineFilter === "chapter"}
                  className={timelineFilter === "chapter" ? "on" : ""}
                  onClick={() => setTimelineFilter("chapter")}
                >
                  章节纪要
                </button>
              </div>
            </div>
            {timeline.length === 0 ? (
              <p className="nv-family-muted">
                {timelineFilter === "family"
                  ? "出生、取名、成长与明确跨年会记在这里。"
                  : "章节收束并生成纪要后，真实发生的大事会留在这里。"}
              </p>
            ) : (
              <ol className="nv-family-events">
                {timeline.map((e) => (
                  <li key={e.id}>
                    <span className="nv-family-event-time">{e.overline}</span>
                    <div>
                      <b>{e.title}</b>
                      <p>{e.text}</p>
                      {e.chapter > 0 && <em>第 {e.chapter} 章</em>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}

      <Modal
        open={!!nameChild}
        onClose={() => setNameChild(null)}
        bare
        labelledBy="family-name-title"
        panelClassName="nv-wb w-full max-w-[520px] p-5"
      >
        <h2 id="family-name-title" className="nv-wb-title">
          <Icon name="bookmarked" size={16} /> 给孩子取名
        </h2>
        <p className="nv-hint mt-2">
          {nameChild?.parents.join(" 与 ")}的{nameChild?.sex}孩。确认后写入人物卡，并在双亲卡里登记亲属关系；名字之后仍可在角色卡中修改。
        </p>
        <div className="mt-4 flex gap-2">
          <input
            className="nv-input"
            value={nameValue}
            maxLength={40}
            autoFocus
            placeholder="自己取一个名字"
            onChange={(e) => setNameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void confirmName();
            }}
          />
          <button className="nv-family-primary" disabled={busy === "name"} onClick={() => void confirmName()}>
            确认入卡
          </button>
        </div>
        <div className="mt-3">
          <button
            type="button"
            className="nv-family-generate"
            disabled={nameLoading}
            onClick={() => void generateNames()}
          >
            {nameLoading ? "正在想…" : "让墨灵给几个候选名"}
          </button>
          {nameCandidates.length > 0 && (
            <div className="nv-family-names">
              {nameCandidates.map((n) => (
                <button key={n} type="button" onClick={() => setNameValue(n)}>
                  {n}
                </button>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

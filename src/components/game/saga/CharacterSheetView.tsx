"use client";

/**
 * 角色卡 · 人物面板（2026-11-28 第四版：鬼谷八荒式）
 *
 * 用户原话：
 *   「而且我要的就是一开始那种鬼谷八荒式的角色卡的 UI 效果设计，可以自己理解」
 *
 * 前三版都做成了**档案文档**：一栏一栏往下读，像在看简历。
 * 鬼谷八荒不是这样的——它是**面板**：
 *
 *   ┌ 立绘 ┐  属性 │ 技能 │ 技艺 │ 物品 │ 生涯 │ 人际
 *   └──────┘  ───────────────────────────────────────
 *             势力  裴氏 · 镇北侯府
 *             境界  域界巅峰（北境第一）      ← 细行：标签左、数值右、虚线分隔
 *             体力  ▓▓▓▓▓▓▓░ 96
 *
 * 所以这一版改的是**形态**，不是配色：
 *   ① **页签制**：属性 / 本事 / 行囊 / 人际 / 生涯——每页只放一类东西，
 *      一屏装得下，这才是"不堆积"的正解（前三版都是靠间距掩盖堆积）；
 *   ② **细行**：`标签左 · 数值右 · 虚线分隔`，鬼谷的属性页就是这个节奏；
 *   ③ **格子行囊**：物品不是一个卡片一行字，是**方格**，边框颜色＝品类；
 *   ④ **品质色**：本事按加成数字分五档（微/下/中/上/绝），本色是朱、赭、紫、蓝、绿；
 *   ⑤ **好感点**：人际一栏每个人后面五个点，一档一点；
 *   ⑥ **装裱角标**：一页一块，四角留两个朱色角标——像装裱，不像卡片。
 *
 * 只学结构，不抄深色木头底：产品是宣纸朱墨，硬改深色会跟正文打架。
 * 判据（谁在上一代、谁算家族）全在 `@/core/game/kin-tree`，这里只管画。
 */

import { useMemo, useState } from "react";
import {
  GEN_LABEL,
  GEN_ORDER,
  GROUP_LABEL,
  familyLine,
  genOf,
  groupOf,
  type KinGroup,
  type RelationLike,
} from "@/core/game/kin-tree";
import { itemGlyph } from "@/core/game/item-glyph";

type GroupKey = KinGroup;

export interface SheetItemLike {
  name: string;
  category?: string;
  owner?: string;
  broken?: boolean;
  effect?: string;
  hidden?: boolean;
  quantity?: number;
}

export interface SheetLike {
  /**
   * 他自己记下的经历（2026-11-30）。
   * 章纲是客观台账，这是「他用自己的话记的那一条」——第一人称、带口气、只给他本人看。
   */
  experiences?: Array<{ chapter: number; round?: number; text: string; at?: string }>;
  name: string;
  role?: string;
  title?: string;
  age?: string;
  faction?: string;
  realm?: string;
  appearance?: string;
  personality?: string;
  speech?: string;
  background?: string;
  abilities?: string[];
  notes?: string;
  isPlayer?: boolean;
  dead?: boolean;
  status?: { hp?: number; spirit?: number; injury?: string; mood?: string; location?: string };
  relations?: RelationLike[];
  revealed?: { insight?: string; inventory?: Array<{ name: string; desc?: string; round?: number }> };
  live?: boolean;
  lastAct?: { line: string; round: number };
  pursuit?: {
    what: string;
    step: number;
    of: number;
    since: number;
    place?: string;
    yield?: { name: string; category: string; note?: string };
  };
  deeds?: Array<{ round: number; text: string }>;
  chapters?: Array<{ title: string; round: number; text: string }>;
  avatarVersion?: number;
}

type TabKey = "attr" | "skill" | "bag" | "social" | "life" | "exp";

/** 关系三组的颜色：家族朱、亲密墨绿、其余灰（纸本上都是低饱和，不刺眼） */
const GROUP_COLOR: Record<GroupKey, string> = {
  kin: "var(--zm-zhu, #9B3A2C)",
  close: "var(--zm-green, #223B34)",
  other: "var(--zm-gray, #8a8578)",
};

/** 行囊品类色（鬼谷的格子边框＝品阶，这里＝品类，含义一样：一眼分得出是什么东西） */
const CAT_COLOR: Record<string, string> = {
  equipment: "#9B3A2C",
  quest: "#B5713C",
  consumable: "#4F7A5B",
  currency: "#8A6A2E",
  other: "#8A8578",
};
const CAT_LABEL: Record<string, string> = {
  equipment: "装备",
  quest: "信物",
  consumable: "消耗",
  currency: "钱",
  other: "杂物",
};
const CAT_ORDER = ["equipment", "quest", "consumable", "currency", "other"];

/**
 * 本事的品阶：按加成数字分五档。
 *
 * 为什么不写死品阶——档案里只有「断岳九式（近战 +25）」这一行字，
 * 没有"绝品/上品"字段。凭空标品阶是编数据；按数字分档是读数据。
 * 图例里明写「按加成分档」，玩家看得见依据。
 */
const GRADES = [
  { min: 25, label: "绝", color: "#9B3A2C" },
  { min: 20, label: "上", color: "#B5713C" },
  { min: 15, label: "中", color: "#6B4E7D" },
  { min: 10, label: "下", color: "#3F6E8C" },
  { min: -999, label: "微", color: "#4F7A5B" },
];
function gradeOf(ability: string) {
  const m = ability.match(/[+＋]\s*(\d+)/);
  const n = m ? Number(m[1]) : 0;
  const g = GRADES.find((x) => n >= x.min)!;
  return { ...g, bonus: m ? `+${m[1]}` : "" };
}

/** 一页一块：四角朱角标 */
function Frame({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="zm-cs-frame">
      <div className="zm-cs-h">
        <b>{title}</b>
        {sub && <span>{sub}</span>}
      </div>
      {children}
    </section>
  );
}

/** 属性细行：标签左、数值右 */
function Row({ k, v, num }: { k: string; v?: React.ReactNode; num?: string }) {
  if (v === undefined || v === null || v === "") return null;
  return (
    <div className="zm-cs-row">
      <span className="zm-cs-k">{k}</span>
      <span className="zm-cs-v">{v}</span>
      {num && <span className="zm-cs-num">{num}</span>}
    </div>
  );
}

/** 好感点：一档一点，满五点＝生死之交 */
function Dots({ level, color }: { level?: number; color: string }) {
  const n = Math.max(1, Math.min(5, Math.round(Math.abs(level ?? 0) / 10)));
  return (
    <span className="zm-cs-dots" style={{ color }} aria-label={`亲疏 ${n}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= n ? "on" : undefined} />
      ))}
    </span>
  );
}

function PersonChip({
  name, relation, kind, level, self, onPick,
}: {
  name: string;
  relation?: string;
  kind: GroupKey;
  level?: number;
  self?: boolean;
  onPick?: (n: string) => void;
}) {
  return (
    <button
      onClick={() => !self && onPick?.(name)}
      title={self ? "他本人" : `${name}${relation ? ` · ${relation}` : ""}`}
      className={`flex max-w-full min-w-0 items-baseline gap-1.5 border px-1.5 py-[3px] text-left transition-colors ${
        self
          ? "cursor-default border-[var(--zm-zhu,#9B3A2C)]/50 bg-[var(--zm-zhu,#9B3A2C)]/[0.07]"
          : "border-[rgba(120,98,66,0.28)] hover:border-[var(--zm-zhu,#9B3A2C)]/50 hover:bg-white/50"
      }`}
    >
      <span
        className={`truncate font-[var(--zm-kai,serif)] text-[11.5px] ${self ? "font-semibold text-[var(--zm-zhu,#9B3A2C)]" : "text-[var(--zm-ink,#1F1B15)]"}`}
        style={{ maxWidth: "8em" }}
      >
        {name}
      </span>
      {relation && (
        <span className="shrink-0 font-[var(--zm-kai,serif)] text-[9.5px]" style={{ color: GROUP_COLOR[kind] }}>
          {relation}
        </span>
      )}
      {!self && level !== undefined && <Dots level={level} color={GROUP_COLOR[kind]} />}
    </button>
  );
}

function RelRow({ label, children, muted }: { label: string; children: React.ReactNode; muted?: boolean }) {
  return (
    <div className="flex gap-2 border-t border-dashed border-[rgba(120,98,66,0.18)] py-1.5 first:border-t-0 first:pt-0 last:pb-0">
      <span
        className={`w-[44px] shrink-0 pt-[3px] text-right font-[var(--zm-kai,serif)] text-[9.5px] leading-snug ${
          muted ? "text-[var(--zm-gray,#8a8578)] opacity-70" : "text-[var(--zm-zhu,#9B3A2C)] opacity-80"
        }`}
      >
        {label}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">{children}</div>
    </div>
  );
}

export function CharacterSheetView({
  sheet, grouped, onUseItem, onPickPerson, onToggleLive, liveSaving,
}: {
  sheet: SheetLike | null;
  grouped: Record<string, SheetItemLike[]>;
  onUseItem?: (name: string) => void;
  onPickPerson?: (name: string) => void;
  onToggleLive?: (next: boolean) => void;
  liveSaving?: boolean;
}) {
  const [tab, setTab] = useState<TabKey>("attr");
  const [openChapter, setOpenChapter] = useState<number | null>(null);
  const [pickItem, setPickItem] = useState<string | null>(null);

  const groups = useMemo(() => {
    const g: Record<GroupKey, RelationLike[]> = { kin: [], close: [], other: [] };
    for (const r of sheet?.relations || []) {
      if (!r?.name) continue;
      g[groupOf(r)].push(r);
    }
    return g;
  }, [sheet?.relations]);

  if (!sheet) {
    return <p className="py-16 text-center text-xs text-[var(--nv-text-muted)]">从左边名录里选一个人</p>;
  }

  const relCount = groups.kin.length + groups.close.length + groups.other.length;
  const items = CAT_ORDER.flatMap((c) => grouped[c] || []);
  const stray = Object.entries(grouped)
    .filter(([k]) => !CAT_ORDER.includes(k))
    .flatMap(([, v]) => v);
  const allItems = [...items, ...stray];
  const abilities = sheet.abilities || [];
  const fam = familyLine(groups.kin);
  const kinByGen = GEN_ORDER.map((gen) => ({
    gen,
    people: groups.kin.filter((r) => (genOf(r.relation, r.name) || "same") === gen),
  }));

  const hp = sheet.status?.hp;
  const spirit = sheet.status?.spirit;
  const hasLine =
    !!sheet.pursuit || (sheet.deeds && sheet.deeds.length > 0) || (sheet.chapters && sheet.chapters.length > 0);

  const selected = allItems.find((i) => i.name === pickItem) || allItems[0] || null;

  const TABS: Array<{ k: TabKey; label: string; n?: number }> = [
    { k: "attr", label: "属性" },
    { k: "skill", label: "本事", n: abilities.length },
    { k: "bag", label: "背包", n: allItems.length },
    { k: "social", label: "人际", n: relCount },
    { k: "life", label: "生涯" },
    { k: "exp", label: "经历", n: (sheet.experiences || []).length },
  ];

  return (
    <div>
      {/* ── 页签：属性 / 本事 / 行囊 / 人际 / 生涯 ── */}
      <div className="zm-cs-tabs">
        {TABS.map((t) => (
          <button
            key={t.k}
            onClick={() => setTab(t.k)}
            className={`zm-cs-tab${tab === t.k ? " on" : ""}`}
          >
            {t.label}
            {t.n ? <em>{t.n}</em> : null}
          </button>
        ))}
      </div>

      {/* ═══ 经历：他自己记下的（2026-11-30） ═══
          章纲写"这一章发生了什么"，这里写"他记下了什么"。
          日记体，一两句，小事不记——所以空着是正常的，不是坏了。 */}
      {tab === "exp" && (
        <Frame title="经历" sub={(sheet.experiences || []).length ? `${(sheet.experiences || []).length} 条` : undefined}>
          {(sheet.experiences || []).length === 0 ? (
            <p className="zm-cs-empty">
              他还没有记下什么。经历是每章收束后他自己写的一条——只在真影响到他的时候才写。
            </p>
          ) : (
            <ol className="zm-exp">
              {[...(sheet.experiences || [])].reverse().map((e, i) => (
                <li key={`${e.chapter}-${e.round}-${i}`} className="zm-exp-item">
                  <span className="zm-exp-when">
                    第 {e.chapter} 章{e.round ? ` · 第 ${e.round} 轮` : ""}
                    {e.at ? ` · ${e.at}` : ""}
                  </span>
                  <p className="zm-exp-text">{e.text}</p>
                </li>
              ))}
            </ol>
          )}
        </Frame>
      )}


      {/* ═══ 属性 ═══ */}
      {tab === "attr" && (
        <>
          <Frame title="名牒">
            {sheet.faction || sheet.realm || sheet.role || sheet.title || sheet.age ? (
              <>
                <Row k="势力" v={sheet.faction} />
                <Row
                  k="境界"
                  v={sheet.realm ? <span className="text-[13.5px] text-[var(--zm-zhu,#9B3A2C)]">{sheet.realm}</span> : undefined}
                />
                <Row k="身份" v={[sheet.role, sheet.title].filter(Boolean).join(" · ")} />
                <Row k="年岁" v={sheet.age} />
                {sheet.dead && <Row k="名号" v="已殁" />}
              </>
            ) : (
              <p className="py-3 text-center font-[var(--zm-kai,serif)] text-[11px] text-[var(--zm-gray,#8a8578)]">
                档案尚未填写。点击左侧「补全设定」，由模型依据世界观生成。
              </p>
            )}
          </Frame>

          <Frame title="此刻" sub="五层分开看">
            <div className="zm-cs-row">
              <span className="zm-cs-k">体力</span>
              <span className="zm-cs-bar">
                <i style={{ width: `${Math.max(0, Math.min(100, hp ?? 0))}%`, background: "var(--zm-zhu,#9B3A2C)" }} />
              </span>
              <span className="zm-cs-num">{typeof hp === "number" ? hp : "—"}</span>
            </div>
            <div className="zm-cs-row">
              <span className="zm-cs-k">精神</span>
              <span className="zm-cs-bar">
                <i style={{ width: `${Math.max(0, Math.min(100, spirit ?? 0))}%`, background: "var(--zm-green,#223B34)" }} />
              </span>
              <span className="zm-cs-num">{typeof spirit === "number" ? spirit : "—"}</span>
            </div>
            <Row k="伤势" v={sheet.status?.injury} />
            <Row k="情绪" v={sheet.status?.mood} />
            <Row k="所在" v={sheet.status?.location} />
          </Frame>

          {(sheet.appearance || sheet.personality || sheet.speech) && (
            <Frame title="此人">
              <Row k="外貌" v={sheet.appearance} />
              <Row k="性格" v={sheet.personality} />
              <Row k="说话" v={sheet.speech} />
            </Frame>
          )}

          {(sheet.background || sheet.notes || sheet.revealed?.insight) && (
            <Frame title="来历">
              {sheet.background && <p className="mb-1.5 font-[var(--zm-kai,serif)] text-[12px] leading-[1.95] text-[var(--zm-ink,#1F1B15)]">{sheet.background}</p>}
              {sheet.revealed?.insight && (
                <p className="mb-1 border-l-2 border-[var(--zm-zhu,#9B3A2C)]/40 pl-2 font-[var(--zm-kai,serif)] text-[11px] leading-relaxed text-[var(--zm-gray,#8a8578)]">
                  你看出来的：{sheet.revealed.insight}
                </p>
              )}
              {sheet.notes && (
                <p className="font-[var(--zm-kai,serif)] text-[10.5px] leading-relaxed text-[var(--zm-gray,#8a8578)]">
                  备注：{sheet.notes}
                </p>
              )}
            </Frame>
          )}
        </>
      )}

      {/* ═══ 本事 ═══ */}
      {tab === "skill" && (
        <Frame title="本事" sub={abilities.length ? `${abilities.length} 项 · 按加成分档 · 检定时真加成` : "还没有"}>
          {abilities.length === 0 ? (
            <p className="py-6 text-center font-[var(--zm-kai,serif)] text-[11px] text-[var(--zm-gray,#8a8578)]">
              尚无能力记录。点击左侧「补全设定」。
            </p>
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {abilities.map((a) => {
                const g = gradeOf(a);
                const label = a.replace(/[（(][^）)]*[）)]/g, "").trim();
                const note = (a.match(/[（(]([^）)]*)[）)]/) || [])[1] || "";
                return (
                  <div
                    key={a}
                    className="flex items-stretch gap-2 border border-[rgba(120,98,66,0.28)] bg-white/30"
                    style={{ borderLeft: `3px solid ${g.color}` }}
                  >
                    <div className="min-w-0 flex-1 py-1.5 pl-2">
                      <p className="truncate font-[var(--zm-kai,serif)] text-[12px] text-[var(--zm-ink,#1F1B15)]">{label}</p>
                      {note && (
                        <p className="mt-0.5 truncate font-[var(--zm-kai,serif)] text-[9.5px] text-[var(--zm-gray,#8a8578)]">{note}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-center justify-center px-2" style={{ color: g.color }}>
                      <span className="font-[var(--zm-kai,serif)] text-[13px] leading-none">{g.label}</span>
                      <span className="mt-0.5 font-[var(--zm-mono,monospace)] text-[9px] leading-none opacity-80">{g.bonus}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Frame>
      )}

      {/* ═══ 背包（格子）═══ */}
      {tab === "bag" && (
        <Frame title="背包" sub={allItems.length ? `${allItems.length} 件 · 边框颜色＝品类` : "空"}>
          {allItems.length === 0 ? (
            <p className="py-8 text-center font-[var(--zm-kai,serif)] text-[11px] text-[var(--zm-gray,#8a8578)]">
              身上没记着什么——他要是说自己有把刀，你可要自己判断
            </p>
          ) : (
            <>
              {/* 格子：空格也画出来——鬼谷的背包就是一张格网，空的那几格让它像"包"而不像"标签墙" */}
              <div className="mb-2 grid grid-cols-6 gap-1.5 sm:grid-cols-12">
                {allItems.map((it, i) => {
                  const color = CAT_COLOR[it.category || "other"] || CAT_COLOR.other;
                  const on = selected?.name === it.name;
                  return (
                    <button
                      key={`${it.name}-${i}`}
                      onClick={() => setPickItem(it.name)}
                      title={`${it.name}${it.effect ? ` · ${it.effect}` : ""}`}
                      className={`zm-cs-slot${on ? " on" : ""}${it.broken ? " dim" : ""}`}
                      style={{ borderColor: color, backgroundColor: `${color}12` }}
                    >
                      <b style={{ color: it.broken ? "#8A8578" : undefined, textDecoration: it.broken ? "line-through" : undefined }}>
                        {itemGlyph(it.name)}
                      </b>
                      {(it.quantity ?? 1) > 1 && <small>{it.quantity}</small>}
                    </button>
                  );
                })}
                {Array.from({ length: Math.max(24, Math.ceil(allItems.length / 12) * 12) - allItems.length }).map((_, i) => (
                  <span key={`e-${i}`} className="zm-cs-slot" style={{ borderColor: "rgba(120,98,66,0.14)", background: "transparent", cursor: "default" }} />
                ))}
              </div>
              {selected && (
                <div className="border-t border-dashed border-[rgba(120,98,66,0.2)] pt-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="font-[var(--zm-kai,serif)] text-[12.5px] text-[var(--zm-ink,#1F1B15)]">{selected.name}</span>
                    <span className="font-[var(--zm-mono,monospace)] text-[9px] text-[var(--zm-gray,#8a8578)]">
                      {CAT_LABEL[selected.category || "other"] || "杂物"}
                      {(selected.quantity ?? 1) > 1 ? ` ×${selected.quantity}` : ""}
                    </span>
                    {selected.broken && <span className="text-[9px] text-[var(--zm-zhu,#9B3A2C)]">已损</span>}
                    {onUseItem && selected.category !== "currency" && (
                      <button
                        onClick={() => onUseItem(selected.name)}
                        className="border border-[rgba(120,98,66,0.35)] px-2 py-[1px] font-[var(--zm-kai,serif)] text-[10px] text-[var(--zm-gray,#8a8578)] hover:border-[var(--zm-zhu,#9B3A2C)] hover:text-[var(--zm-zhu,#9B3A2C)]"
                      >
                        {selected.category === "equipment" ? "装备" : "使用"}
                      </button>
                    )}
                  </div>
                  {selected.effect && (
                    <p className="mt-0.5 font-[var(--zm-kai,serif)] text-[10.5px] leading-relaxed text-[var(--zm-gray,#8a8578)]">
                      {selected.effect}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </Frame>
      )}

      {/* ═══ 人际（谱系 + 好感点）═══ */}
      {tab === "social" && (
        <Frame
          title="人际"
          sub={`${relCount} 人${fam ? ` · ${fam}` : ""}`}
        >
          {relCount === 0 ? (
            <p className="py-8 text-center font-[var(--zm-kai,serif)] text-[11px] text-[var(--zm-gray,#8a8578)]">
              还没有记下谁
            </p>
          ) : (
            <div>
              {groups.kin.length > 0 &&
                kinByGen.map(({ gen, people }) => {
                  const self = gen === "same";
                  if (!people.length && !self) return null;
                  return (
                    <RelRow key={gen} label={GEN_LABEL[gen]}>
                      {self && <PersonChip name={sheet.name} relation="他" kind="kin" self />}
                      {people.map((r, i) => (
                        <PersonChip key={`${r.name}-${i}`} name={r.name!} relation={r.relation} kind="kin" level={r.level} onPick={onPickPerson} />
                      ))}
                    </RelRow>
                  );
                })}
              {groups.close.length > 0 && (
                <RelRow label="师门 · 友" muted>
                  {groups.close.map((r, i) => (
                    <PersonChip key={`${r.name}-${i}`} name={r.name!} relation={r.relation} kind="close" level={r.level} onPick={onPickPerson} />
                  ))}
                </RelRow>
              )}
              {groups.other.length > 0 && (
                <RelRow label="其余" muted>
                  {groups.other.map((r, i) => (
                    <PersonChip key={`${r.name}-${i}`} name={r.name!} relation={r.relation} kind="other" level={r.level} onPick={onPickPerson} />
                  ))}
                </RelRow>
              )}
            </div>
          )}
          {relCount > 0 && (
            <p className="mt-2 border-t border-dashed border-[rgba(120,98,66,0.2)] pt-1.5 font-[var(--zm-kai,serif)] text-[9.5px] text-[var(--zm-gray,#8a8578)]">
              <span style={{ color: GROUP_COLOR.kin }}>● 家族 {groups.kin.length}</span>
              <span className="mx-2" />
              <span style={{ color: GROUP_COLOR.close }}>● 亲密 {groups.close.length}</span>
              <span className="mx-2" />
              <span style={{ color: GROUP_COLOR.other }}>● 其余 {groups.other.length}</span>
              <span className="mx-2 opacity-60">· 五点＝生死之交</span>
            </p>
          )}
        </Frame>
      )}

      {/* ═══ 生涯 ═══ */}
      {tab === "life" && (
        <>
          {!sheet.isPlayer && (
            <Frame title="他自己过日子" sub="关着＝一次模型都不调">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-[3px] shrink-0"
                  checked={!!sheet.live}
                  disabled={liveSaving}
                  onChange={(e) => onToggleLive?.(e.target.checked)}
                />
                <span className="min-w-0 flex-1 font-[var(--zm-kai,serif)] text-[11.5px] leading-relaxed text-[var(--zm-ink,#1F1B15)]">
                  你不在场时，他也自己过日子
                  <span className="mt-0.5 block text-[10px] text-[var(--zm-gray,#8a8578)]">
                    想不出会留下什么后果，他就什么也不做——不会为了生成而生成。
                  </span>
                </span>
              </label>
              {sheet.lastAct?.line && (
                <p className="mt-1.5 border-t border-dashed border-[rgba(120,98,66,0.2)] pt-1.5 font-[var(--zm-kai,serif)] text-[10px] leading-relaxed text-[var(--zm-gray,#8a8578)]">
                  最近（第 {sheet.lastAct.round} 轮）：{sheet.lastAct.line}
                </p>
              )}
            </Frame>
          )}

          {hasLine && (
            <Frame title="手上那件事" sub="你不在场时也在走">
              {sheet.pursuit && (
                <div className="mb-2">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 font-[var(--zm-kai,serif)] text-[12px] leading-relaxed text-[var(--zm-ink,#1F1B15)]">
                      {sheet.pursuit.place ? `在${sheet.pursuit.place}，` : ""}
                      {sheet.pursuit.what}
                    </span>
                    <span className="zm-cs-num">
                      {sheet.pursuit.step}/{sheet.pursuit.of}
                    </span>
                  </div>
                  <div className="zm-cs-bar mt-1">
                    <i
                      style={{
                        width: `${Math.round((sheet.pursuit.step / Math.max(1, sheet.pursuit.of)) * 100)}%`,
                        background: "var(--zm-zhu,#9B3A2C)",
                      }}
                    />
                  </div>
                  {sheet.pursuit.yield?.name && (
                    <p className="mt-1 font-[var(--zm-kai,serif)] text-[10px] text-[var(--zm-gray,#8a8578)]">
                      办成了，会得着一件{sheet.pursuit.yield.name}。
                    </p>
                  )}
                </div>
              )}

              {sheet.deeds && sheet.deeds.length > 0 && (
                <ul className="space-y-1">
                  {sheet.deeds.slice(-4).reverse().map((d, i) => (
                    <li key={i} className="flex gap-2 border-b border-dashed border-[rgba(120,98,66,0.14)] pb-1 last:border-0 last:pb-0">
                      <span className="zm-cs-num shrink-0">{d.round}</span>
                      <span className="min-w-0 flex-1 font-[var(--zm-kai,serif)] text-[11px] leading-relaxed text-[var(--zm-ink,#1F1B15)]">
                        {d.text}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Frame>
          )}

          {sheet.chapters && sheet.chapters.length > 0 && (
            <Frame title="他这一世" sub={`${sheet.chapters.length} 章`}>
              <div className="space-y-1">
                {sheet.chapters.map((c, i) => (
                  <div key={`${c.round}-${i}`} className="border border-[rgba(120,98,66,0.24)] bg-white/25">
                    <button
                      onClick={() => setOpenChapter(openChapter === i ? null : i)}
                      className="flex w-full items-baseline gap-2 px-2 py-1 text-left"
                    >
                      <span className="zm-cs-num shrink-0">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate font-[var(--zm-kai,serif)] text-[11.5px] text-[var(--zm-ink,#1F1B15)]">
                        《{c.title}》
                      </span>
                      <span className="zm-cs-num shrink-0">第 {c.round} 轮</span>
                    </button>
                    {openChapter === i && (
                      <div className="space-y-1 border-t border-dashed border-[rgba(120,98,66,0.2)] px-2.5 py-1.5">
                        {c.text.split(/\n+/).filter(Boolean).map((p, k) => (
                          <p key={k} className="font-[var(--zm-kai,serif)] text-[11.5px] leading-[1.95] text-[var(--zm-ink,#1F1B15)]">
                            {p}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Frame>
          )}

          {!sheet.isPlayer && !hasLine && (
            <p className="py-8 text-center font-[var(--zm-kai,serif)] text-[11px] text-[var(--zm-gray,#8a8578)]">
              他还没开始自己的事——你不在的时候，他也可能整天什么也没干
            </p>
          )}
        </>
      )}
    </div>
  );
}

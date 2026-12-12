"use client";

/**
 * CharacterSheetPanel —— 游戏本「角色卡 / 个人界面」
 *
 * 2026-11-27 第三次重构。用户原话：
 *   「角色卡 UI 效果不好，美化整体包括内部……太堆积了，而且角色卡上面的东西
 *     好多重复无用的……让一个人有 15 个亲人关系、大家族资料、战力第一，
 *     让他 UI 效果都很好、直观、好看、界面排版布局优秀。」
 *
 * 上一版为什么还是"堆积"：**一根到底的单列**。头部四个横条（头像+身份、
 * 画他提示词、角色 chips、世界开关）压在正文上面，正文里身份/位置又各写了一遍；
 * 一屏里能看见的东西太多，而真正想看的那张脸只有 44px。
 *
 * 这一版的容器换了：
 *
 *   ┌──────────┬──────────────────────────────────────┐
 *   │ 头像 3:4 │  此刻（五层属性，一格一层）            │
 *   │ 势力·境界 │  关系（图 + 一门几口 + 准确清单）      │
 *   │ 身份·年龄 │  物品栏（分栏，一格一件）              │
 *   │ ─ 名录 ─ │  本事 │ 来历                          │
 *   │ 世界开关  │  他自己那条线                         │
 *   └──────────┴──────────────────────────────────────┘
 *
 * 四条判据：
 *   ① 左栏只放**认人**的东西（脸、势力、境界、身份、名录），一辈子不滚动；
 *   ② 右栏按"一块内容一个卡"分块，横向用起来，纵向自然不堆；
 *   ③ 名字只在头部出现一次——左栏不再重复，头部也不重复身份；
 *   ④ 常驻横条从四条减到零条：画头像的提示词、世界开关、导入导出全收进左栏。
 *
 * 数据：GET/PATCH /api/game/saga/[sagaId]/characters；背包来自当前会话 items（owner 匹配）。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { toastError, toastSubtle, confirmDialog } from "@/components/ui/toast";
import { CharacterSheetView } from "./CharacterSheetView";
import { Figure, NameGlyph } from "@/components/game/NameGlyph";
import { looksLikePersonName } from "@/core/game/character-admission";
import { isLocalPlayerItem } from "@/core/game/reconcile";

export interface CharacterSheet {
  /**
   * 他自己记下的经历（2026-11-30）。
   * 章纲是客观台账，这是「他用自己的话记的那一条」——第一人称、带口气、只给他本人看。
   */
  experiences?: Array<{ chapter: number; round?: number; text: string; at?: string }>;
  name: string;
  role?: string;
  title?: string;
  age?: string;
  /** 性别由玩家明确填写；用于双修资格、孕育与亲属称谓，不按名字猜测。 */
  gender?: string;
  appearance?: string;
  personality?: string;
  /** 说话方式：他开口时的语气/用词/习惯（如「短句、爱反问、从不叫全名」），聊天与正文共用 */
  speech?: string;
  /**
   * 三行人格锚（2026-11-23）：决定"他是不是他本人"。
   * want 此刻最想要什么 / fear 最不愿被提什么 / toward 对玩家什么态度。
   * 三行都空 = 不生效（不会自动编，编了模型会演一个假秘密）。
   */
  core?: { want?: string; fear?: string; toward?: string };
  /** 长期记忆：模型写的第一人称自述（不可手改，2026-11-30 用户令「只保留 LLM 的」） */
  memory?: string;
  background?: string;
  abilities?: string[];
  /** 兵刃 / 法宝（2026-12-05）：战斗时可直接调用 */
  weapons?: string[];
  /** 招式 / 功法（2026-12-05）：战斗时按这些出招，未收录的只能临场发挥 */
  moves?: string[];
  status?: { hp?: number; spirit?: number; injury?: string; mood?: string; location?: string };
  /** 势力 / 门派 / 阵营（2026-11-27）：他跟谁一伙 */
  faction?: string;
  /** 境界 / 修为 / 官阶（2026-11-27）：这个世界怎么衡量强弱 */
  realm?: string;
  relations?: Array<{ name: string; relation: string; level?: number; kind?: "kin" | "close" | "other" }>;
  /** 家庭系统写入的只读关联与当前立绘阶段。 */
  family?: { childId?: string; parents?: string[]; birthDay?: number; stage?: string; age?: number; avatarKey?: string; avatarVersion?: number };
  notes?: string;
  isPlayer?: boolean;
  /** 头像版本号（导入或 AI 生成后 +1，前端用它做图片缓存失效；图片本体在 data/avatars/） */
  avatarVersion?: number;
  /** 标记（鬼谷「标记」的等价物）：名录里加星，找人不累 */
  marked?: boolean;
  /** 玩家自己定义的关系（「我和他是什么关系」，写进档案 AI 也看见） */
  relationNote?: string;
  /** 退场死亡：名录垫后，卡仍可打开（character-admission.ts） */
  dead?: boolean;
  exitRound?: number;
  /** 显式别名（2026-11-26）：正文点到别名时定向到本卡；不填=不给语义定向 */
  aliases?: string[];
  /** 探查所得（inspect 路由写入）：看清过的东西永久知情 */
  revealed?: {
    insight?: string;
    inventory?: Array<{ name: string; desc?: string; round?: number }>;
  };
  /** 让他自己过日子（默认关）：关着一次模型都不调 */
  live?: boolean;
  /** 他上一拍做了什么（引擎写，卡上显示一行） */
  lastAct?: { line: string; round: number };
  /** 他手上正在办的那件事（引擎每轮推一格，零模型；办成后东西进他的个人背包） */
  pursuit?: {
    what: string;
    step: number;
    of: number;
    since: number;
    place?: string;
    yield?: { name: string; category: string; note?: string };
  };
  /** 他干成过的事（引擎写，最多 8 条） */
  deeds?: Array<{ round: number; text: string }>;
  /** 他这一世：与主视角同一条管线写的正文，章节名就是他的传记目录 */
  chapters?: Array<{ title: string; round: number; text: string }>;
  updatedAt?: string;
}

interface SheetItem {
  name: string;
  category?: string;
  owner?: string;
  broken?: boolean;
  effect?: string;
  /** 藏着的：别人看不见，探查过才知道（2026-11-27） */
  hidden?: boolean;
}

interface Props {
  sagaId: string;
  open: boolean;
  initialName: string | null;
  isPlayerView: boolean;
  /** 当前会话全部物品（用于按 owner 过滤出个人背包） */
  items: SheetItem[];
  onClose: () => void;
  /** 换人成功后通知父级刷新（playAsName 变了） */
  onPlayAsChanged?: (name: string) => void;
  /** 主角是否已死（服务端权威）——换人只在此为真时开放，2026-11-26 */
  protagonistDead?: boolean;
  /** 死亡抉择：接受死亡转目送视角 / 换扮演他人，都由父级走服务端闸门 */
  onDeathChoice?: (mode: "accept-death" | "take-over", target?: string) => void;
  /** 把「使用某物品」作为一次行动发出 */
  onUseItem?: (itemName: string) => void;
  /** 移出人物后通知父级重拉（名录/此身人物一起刷新） */
  onRosterChanged?: () => void;
}

export function CharacterSheetPanel({
  sagaId, open, initialName, isPlayerView, items, onClose, onUseItem,
  protagonistDead, onDeathChoice, onRosterChanged,
}: Props) {
  // 弹窗统一行为（2026-12-05）：ESC 与点击遮罩都能退出，不只靠右上角关闭按钮
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const [sheets, setSheets] = useState<Record<string, CharacterSheet>>({});
  const [playAsName, setPlayAsName] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(initialName);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<CharacterSheet | null>(null);
  /** 世界开关（2026-11-27）：全开 = 角色卡上的每个人都过日子 */
  const [world, setWorld] = useState<{ allLive: boolean; chaptersPerRound: number }>({
    allLive: true,
    chaptersPerRound: 3,
  });
  const [worldSaving, setWorldSaving] = useState(false);
  /** 名录的筛与分：把小说侧 CharacterList 那套（搜索 / 定位筛选 / 分组）搬过来。
      游戏本没有「主角/重要/配角/龙套」这种定位字段——role 是身份（铁匠、探子），
      所以筛的是更贴游戏的三件事：我 / 活着的人 / 已殁 / 手上有事。 */
  const [q, setQ] = useState("");
  /** 名录底部的「+ 新建人物」 */
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addBrief, setAddBrief] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    void (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "读取角色卡失败");
        setSheets(data.sheets || {});
        setPlayAsName(data.playAsName || null);
        /**
         * 默认选中谁（2026-11-27 走查）：点「角色卡」进来是**空白**的——
         * 因为 `saga.playAsName` 常常是"主角"这个占位名，而卡上真正的名字是"沈观澜"，
         * `sheets["主角"]` 不存在，于是面板说"从上方选一个"。
         * 现在按「传进来的 → 当前扮演者 → 卡上一张」依次找一个**真实存在**的卡。
         */
        const bag = (data.sheets || {}) as Record<string, unknown>;
        const prefer = [initialName, data.playAsName, ...Object.keys(bag)].find(
          (n) => !!n && !!bag[n as string]
        );
        if (prefer) setName(prefer as string);
        if (data.world) setWorld(data.world);
      } catch (e: any) {
        toastError(e.message || "读取角色卡失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [open, initialName, sagaId]);

  useEffect(() => {
    if (!open) { setEditing(false); setForm(null); }
  }, [open]);

  const sheet: CharacterSheet | null = name ? sheets[name] || { name } : null;

  /**
   * 个人背包：owner 匹配（空 owner 视为玩家）；货币单独归组。
   *
   * 看**别人**的背包要过一道可见性（2026-11-27 用户定）：背包系统是同一套，
   * 明面上的东西看得见，**藏着的看不见**——要探查过、或者有人点破，才会露出来。
   * 看自己的全看得见（自己怀里有什么，自己清楚）。
   */
  const personalItems = useMemo(() => {
    if (!name) return [] as SheetItem[];
    const isSelf = !playAsName || name === playAsName;
    const revealedNames = new Set(
      (sheets[name]?.revealed?.inventory || []).map((x) => String(x?.name || "").trim()).filter(Boolean)
    );
    return items.filter((it) => {
      // 玩家自己的档案要接受“主角/玩家/你”这些历史占位 owner；
      // 看 NPC 时仍按真实姓名过滤，不能把主角的东西算到 NPC 头上。
      const owns = isSelf
        ? isLocalPlayerItem(it, playAsName)
        : !!it.owner && it.owner === name;
      if (!owns) return false;
      if (isSelf) return true;
      return !it.hidden || revealedNames.has(it.name);
    });
  }, [items, name, playAsName, sheets]);

  /**
   * 分组（2026-11-27 修）：原来认不出的分类一律塞进「quest（任务道具）」——
   * 那是在给玩家编一个不存在的用途（"这是什么关键道具？"其实只是一把菜刀）。
   * 现在认不出就进「other / 杂物」，原样说明，不解释。
   */
  const grouped = useMemo(() => {
    const g: Record<string, SheetItem[]> = { consumable: [], equipment: [], quest: [], currency: [], other: [] };
    for (const it of personalItems) {
      const k = it.category && g[it.category] ? it.category : "other";
      g[k].push(it);
    }
    return g;
  }, [personalItems]);

  const startEdit = () => {
    if (!sheet) return;
    setForm({
      ...sheet,
      abilities: [...(sheet.abilities || [])],
      weapons: [...(sheet.weapons || [])],
      moves: [...(sheet.moves || [])],
      status: { ...(sheet.status || {}) },
      relations: [...(sheet.relations || [])],
    });
    setEditing(true);
  };

  const save = async () => {
    if (!form || !name) return;
    const nextName = (form.name || "").trim() || name;
    setSaving(true);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          ...(nextName !== name ? { renameTo: nextName } : {}),
          patch: form,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存失败");
      setSheets((prev) => {
        if (nextName === name) return { ...prev, [name]: data.sheet };
        const copy = { ...prev };
        delete copy[name];
        copy[nextName] = data.sheet;
        return copy;
      });
      if (nextName !== name) setName(nextName);
      setEditing(false);
      toastSubtle(nextName !== name ? `已改名为「${nextName}」。` : "角色卡已保存。后续每轮叙事均参考此档案。");
    } catch (e: any) {
      toastError(e.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  /**
   * 移出人物（2026-12-05 用户令）：「人物里头都掺进了什么东西」——
   * 规则/地点/概念被误建成人时，能从名录直接清掉，而不是只能忍着。
   * 只删人物档案与快照角色，不动世界卡；当前扮演者不能删。
   */
  const removePerson = async () => {
    if (!name || name === playAsName) return;
    const ok = await confirmDialog({
      title: `把「${name}」移出人物名录？`,
      description: "如果它本来是规则、地点或物品，被误建成了人物，用这个清理。不会删除同名的世界卡。",
      confirmText: "移出人物",
      cancelText: "保留",
    });
    if (!ok) return;
    try {
      const res = await fetch(
        `/api/game/saga/${encodeURIComponent(sagaId)}/characters?name=${encodeURIComponent(name)}`,
        { method: "DELETE" },
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "移出失败");
      setSheets((prev) => {
        const copy = { ...prev };
        delete copy[name];
        return copy;
      });
      toastSubtle(`已把「${name}」移出人物名录。`);
      setName(null);
      onClose();
      onRosterChanged?.();
    } catch (e: any) {
      toastError(e?.message || "移出失败");
    }
  };

  /**
   * 「让他自己过日子」开关（2026-11-23）。
   *
   * 只改一个字段，不进编辑态：这个开关的意义就是"随时能关"——
   * 逼玩家进表单、改一堆、再保存，等于把成本加在关掉它这件事上。
   */
  const [liveSaving, setLiveSaving] = useState(false);
  const toggleLive = async (next: boolean) => {
    if (!name || liveSaving) return;
    setLiveSaving(true);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, patch: { live: next } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "没改上");
      setSheets((prev) => ({ ...prev, [name]: data.sheet }));
      toastSubtle(next
        ? `${name}已进入自主生活：推进时可能产生自己的行动`
        : `${name}不再自己行动`);
    } catch (e: any) {
      toastError(e.message || "没改上");
    } finally {
      setLiveSaving(false);
    }
  };

  /**
   * 让他自己把空着的档案补齐（2026-11-27）。
   *
   * 用户原话：「不一定需要理解，LLM 应该有基础构筑」——所以势力、境界、外貌、
   * 性格、来历、家族关系这些，玩家不必逐格手填；他按这个世界给自己长出来一份，
   * 玩家再改。**只补空白，不覆盖已经写下的。**
   */
  const [autofilling, setAutofilling] = useState(false);
  /**
   * 补全整个名册（2026-12-12 用户令「游戏模式也要一键补充填表」）。
   *
   * 单卡补全是「我想给这个人补」，名册补全是「这一本里缺角的都补上」——
   * 后者不该让人一张张点。判据在后端与引擎同源（emptyFields），这里只管发起与回执。
   */
  const [bulkFilling, setBulkFilling] = useState(false);
  const [bulkMsg, setBulkMsg] = useState("");
  const bulkFill = async () => {
    if (bulkFilling) return;
    setBulkFilling(true);
    setBulkMsg("正在按批次补全缺角档案…");
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/autofill-all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(playAsName ? { playAs: playAsName } : {}) }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "批量补全失败");
      setBulkMsg(String(data.message || "完成"));
      toastSubtle(String(data.message || "完成"));
      // 名单变了才重拉，避免把玩家正在编辑的表单冲掉
      const r = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`);
      if (r.ok) {
        const d = await r.json();
        if (d?.sheets) setSheets(d.sheets);
      }
      onRosterChanged?.();
    } catch (e: any) {
      setBulkMsg("");
      toastError(e?.message || "批量补全失败");
    } finally {
      setBulkFilling(false);
    }
  };
  const autofill = async (hint?: string) => {
    if (!name || autofilling) return;
    setAutofilling(true);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/autofill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, ...(hint?.trim() ? { hint: hint.trim() } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "补全失败");
      setSheets((prev) => ({ ...prev, [name]: data.sheet }));
      toastSubtle(data.message || "按这个世界补齐了");
    } catch (e: any) {
      toastError(e.message || "补全失败");
    } finally {
      setAutofilling(false);
    }
  };

  /**
   * 画头像（2026-11-27）：一张脸不该靠玄学。
   *
   * 提示词留空 → 后端按档案（外貌/势力/境界/性格）自己写一句，可重 roll 换构图；
   * 玩家写了 → **原样用**，不让模型"改良"成另一句。
   */
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarPrompt, setAvatarPrompt] = useState("");
  const [promptOpen, setPromptOpen] = useState(false);
  /**
   * 补全档案的确认态（2026-12-02 用户令「不知道要补哪里→智能检测；要确认态+提示词」）：
   * 与后端同一张字段清单，缺哪几样摆出来给人看——补的是设定，按钮写清楚。
   */
  const AF_FIELDS: Array<{ key: string; label: string }> = [
    { key: "role", label: "身份" },
    { key: "title", label: "称谓" },
    { key: "age", label: "年龄" },
    { key: "gender", label: "性别" },
    { key: "faction", label: "势力" },
    { key: "realm", label: "境界" },
    { key: "appearance", label: "外貌" },
    { key: "personality", label: "性格" },
    { key: "background", label: "来历" },
    { key: "notes", label: "备注" },
  ];
  const afFieldsRef = useRef(AF_FIELDS);
  const missingFields = useMemo(() => {
    const sh = (sheet || {}) as Record<string, unknown>;
    return afFieldsRef.current
      .filter((f) => {
        const v = sh[f.key];
        return !v || (typeof v === "string" && !v.trim());
      })
      .map((f) => f.label);
  }, [sheet]);
  const [afOpen, setAfOpen] = useState(false);
  const [afHint, setAfHint] = useState("");
  const drawAvatar = async () => {
    if (!name || avatarBusy) return;
    setAvatarBusy(true);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          generate: true,
          roll: Date.now(),
          ...(avatarPrompt.trim() ? { prompt: avatarPrompt.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "画不出来");
      setSheets((prev) => ({
        ...prev,
        [name]: { ...(prev[name] || { name }), avatarVersion: data.avatarVersion },
      }));
      toastSubtle("画好了");
      // 画完顺手把「写一句」面板弹出来（2026-12-02 用户令：写一句不该是并排的
      // 第二个莫名按钮，而是画完之后想调整时的那一步——不满意就写一句再重 roll）
      setPromptOpen(true);
    } catch (e: any) {
      toastError(e.message || "画不出来");
    } finally {
      setAvatarBusy(false);
    }
  };

  /**
   * 换人（2026-11-26 重做）：不再自己 PATCH playAsName 瞬间换人——那是 bug。
   * 统一交给父级走服务端闸门：主角没死会拒，死了才换且自动切下一章。
   */
  const switchTo = () => {
    if (!name || !protagonistDead) return;
    onDeathChoice?.("take-over", name);
  };

  /**
   * 世界开关（2026-11-27 用户定：「可以设置全开，只要是角色卡」）。
   * 全开 = 角色卡上的每个人都过日子（零模型每轮推进，够格的人写章）；
   * 关掉 = 只有自己开了「他自己会动」的人才动。
   */
  const toggleWorld = async (next: boolean) => {
    if (worldSaving) return;
    setWorldSaving(true);
    const optimistic = { ...world, allLive: next };
    setWorld(optimistic);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world: optimistic }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "没改上");
      if (data.world) setWorld(data.world);
      toastSubtle(next
        ? "全城人物均已进入自主运转，各自生活。"
        : "只留下自己开了「他自己会动」的人");
    } catch (e: any) {
      setWorld((w) => ({ ...w, allLive: !next }));
      toastError(e.message || "没改上");
    } finally {
      setWorldSaving(false);
    }
  };

  /**
   * 建一个人：先落一张空卡，再让模型按你那一句话把设定写出来（2026-11-27 用户定）。
   * 空态和名录底部两处共用——两边各写一遍，迟早一处会忘了带 prompt。
   */
  const createPerson = async (newName: string, prompt: string, opts?: { protagonist?: boolean }) => {
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // 第一张卡才是主角；后面新建的都是这个世界里的人，不抢主角位
        body: JSON.stringify({ name: newName, patch: opts?.protagonist ? { role: "主角" } : {} }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建失败");
      setSheets((prev) => ({ ...prev, [newName]: data.sheet }));
      setName(newName);
      setEditing(false);
      setAutofilling(true);
      try {
        const fr = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/autofill`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newName, ...(prompt ? { prompt } : {}) }),
        });
        const fd = await fr.json();
        if (fr.ok && fd.sheet) {
          setSheets((prev) => ({ ...prev, [newName]: fd.sheet }));
          toastSubtle(fd.message || `已创建《${newName}》并按描述生成设定`);
        } else {
          toastSubtle(`已创建《${newName}》，设定未补全；可在角色卡使用「补全档案」`);
        }
      } finally {
        setAutofilling(false);
      }
    } catch (e: any) {
      toastError(e.message || "创建失败");
    }
  };

  const exportCards = async () => {
    try {
      const r = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/bulk`);
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error || "导出失败");
      const blob = new Blob([JSON.stringify(d.sheets || [], null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(d.sagaTitle || "角色卡").replace(/[\\/:*?"<>|]/g, "_")}-角色卡.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toastSubtle(`已导出 ${d.count || 0} 张角色卡`);
    } catch (e: any) {
      toastError(e?.message || "导出失败");
    }
  };

  const importCards = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed?.sheets;
      if (!Array.isArray(list) || !list.length) throw new Error("文件里没有角色卡数组");
      const r = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sheets: list }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error || "导入失败");
      toastSubtle(d.message || "已导入");
      const rr = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`);
      const dd = await rr.json();
      if (rr.ok) setSheets(dd.sheets || {});
    } catch (err: any) {
      toastError(err?.message || "导入失败");
    }
  };

  if (!open) return null;

  /**
   * 名录只列人（2026-12-05 用户令）：「规矩」「明白了」这种规则/应答词曾被建成本，
   * 混进人物名录后看着像 AI 把设定当成了人。已有档案不删（数据还在），
   * 只是不再占人物名录的位置；当前扮演者永远保留。
   * 改名残留（旧名与新名背景相同、旧名不是当前扮演者）也在这里隐去。
   */
  const playerBg = String(sheets[playAsName || ""]?.background || "").slice(0, 80);
  const roster = Object.keys(sheets).filter((n) => {
    if (n === playAsName || sheets[n]?.isPlayer) return true;
    if (playerBg && String(sheets[n]?.background || "").slice(0, 80) === playerBg) return false;
    return looksLikePersonName(n);
  });
  /**
   * 筛 + 分（纯派生，不进 state）：
   *   · 搜索打在名字 / 身份 / 势力 / 位置上——玩家想找"漕帮那个"比想找"第 7 号"多；
   *   · 组按势力，组内把「我」顶到最前，其余按名字排（不按轮次：轮次一跳，整栏就重排）；
   *   · 没写势力的进「未写归属」，不并进别的组——那是在替玩家编归属。
   */
  const visibleNames = (() => {
    const kw = q.trim();
    return roster.filter((n) => {
      const sh = sheets[n];
      if (!kw) return true;
      return (
        n.includes(kw) ||
        (sh?.role || "").includes(kw) ||
        (sh?.faction || "").includes(kw) ||
        (sh?.status?.location || "").includes(kw)
      );
    });
  })();
  /** 名册只排一次：我 → 在世 → 已殁；同组按名字。不再按势力分组，避免一屏三段组头。
      注意：这里不能放 useMemo——上面 `if (!open) return null` 之后再加 hook 会触发 React #310。 */
  const orderedNames = [...visibleNames].sort((a, b) => {
    const sa = sheets[a];
    const sb = sheets[b];
    if (a === playAsName) return -1;
    if (b === playAsName) return 1;
    if (!!sa?.dead !== !!sb?.dead) return sa?.dead ? 1 : -1;
    if (!!sa?.marked !== !!sb?.marked) return sa?.marked ? -1 : 1;
    return a.localeCompare(b, "zh");
  });
  const isSelf = !!name && name === playAsName;

  return (
    /* 遮罩与面板底色（2026-11-27 真机）：
       原来遮罩是 bg-black/45，面板本体是 --nv-surface-1（半透明语义色）——
       纸本下两层叠起来就是"整页压暗 + 底下的正文透上来"，正文与面板文字糊成一片。
       遮罩改用全站同一个 --nv-veil（纸本是暖纱），面板换成实底纸色。 */
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--nv-veil)] p-3" onClick={onClose}>
      <div
        className="nv-sheet flex h-[88vh] max-h-[880px] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-abyss)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ── 头部：只放名字与动作。身份/位置不在这儿重复（左栏与右栏各有归属） ── */}
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--nv-border-2)] px-4 py-2.5">
          <h3 className="min-w-0 truncate text-[17px] font-bold tracking-wide text-[var(--nv-text-primary)]">
            {name || "角色卡"}
          </h3>
          {isSelf && (
            <span className="shrink-0 rounded-full bg-[var(--nv-primary)]/12 px-2 py-0.5 text-[11.5px] font-medium text-[var(--nv-primary)]">
              当前扮演
            </span>
          )}
          {sheet?.dead && (
            <span className="shrink-0 rounded-full bg-[var(--nv-danger)]/12 px-2 py-0.5 text-[11.5px] text-[var(--nv-danger)]">
              已殁
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {!editing && (
              <button
                onClick={startEdit}
                className="rounded-lg border border-[var(--nv-border-2)] px-2.5 py-1 text-[12px] text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
              >
                编辑档案
              </button>
            )}
            {!editing && name && name !== playAsName && (
              <button
                onClick={() => void removePerson()}
                title="如果它不是人物（规则/地点/概念被误建），从这里移出；不动世界卡"
                className="rounded-lg border border-[var(--nv-danger)]/30 px-2.5 py-1 text-[12px] text-[var(--nv-danger)] hover:bg-[var(--nv-danger)]/10"
              >
                移出人物
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--nv-text-muted)] hover:bg-[var(--nv-surface-3)] hover:text-[var(--nv-text-primary)]"
            >
              <Icon name="x" size={15} />
            </button>
          </span>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* ── 左栏：认人的东西。不滚、不重复、不抢正文 ── */}
          <aside className="hidden w-[292px] shrink-0 overflow-y-auto border-r border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]/40 px-3.5 py-3.5 md:block">
            {/* 脸：44px 的缩略图是上一版最大的浪费，这里给它整栏宽 */}
            <button
              onClick={() => void drawAvatar()}
              disabled={avatarBusy || !name}
              title={sheet?.avatarVersion ? "重绘立绘" : "绘制立绘"}
              className="group relative block w-full overflow-hidden rounded-xl border border-[var(--nv-border-2)] bg-gradient-to-b from-[var(--nv-surface-2)] to-[var(--nv-surface-1)] shadow-[inset_0_1px_0_rgba(255,255,255,.45),0_14px_30px_-20px_rgba(0,0,0,.45)] disabled:opacity-60"
            >
              {sheet?.avatarVersion && name ? (
                /* 有图显示图；图挂了（被清、生成失败）也回退成色块，不留一个破图图标 */
                <Figure
                  src={`/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}&v=${sheet.avatarVersion}`}
                  name={name}
                  alt={`${name} 的头像`}
                  shape="frame"
                  imgClassName="aspect-[3/4] w-full object-cover object-top"
                />
              ) : (
                /* 没画脸也留一个**竖的画框**（3:4）——鬼谷的角色卡左侧永远是一张立绘，
                   压成横条就不像人物面板了。
                   2026-11-30 用户：「图片自动用首字，随机颜色代替……别太单调」：
                   框里给这个人的色块 + 姓（同名同色），点一下才画。 */
                <span className="relative block aspect-[3/4] w-full overflow-hidden">
                  <NameGlyph name={name || "?"} kind="person" shape="frame" size={66} />
                  <span className="absolute inset-x-0 bottom-2 text-center font-[var(--zm-kai,serif)] text-[10.5px] tracking-[0.18em] text-black/50">
                    点一下，绘一张立绘
                  </span>
                  <i className="absolute left-1.5 top-1.5 h-3 w-3 border-l-2 border-t-2 border-[rgba(155,58,44,.4)]" />
                  <i className="absolute bottom-1.5 right-1.5 h-3 w-3 border-b-2 border-r-2 border-[rgba(155,58,44,.4)]" />
                  <i className="absolute left-1.5 top-0 flex items-center gap-1 rounded-b-md bg-black/35 px-1.5 py-0.5 text-[10.5px] tracking-wider text-white/80">
                    {isSelf ? "当前扮演" : sheet?.dead ? "已殁" : "在世"}
                  </i>
                </span>
              )}
              <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-center text-[10.5px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                {avatarBusy ? "绘制中…" : sheet?.avatarVersion ? "重绘" : "绘立绘"}
              </span>
            </button>

            {/* 画一张：点下去先弹提示词（可空＝按档案默认画）——写一句是画完之后
                想调整时的那一步，不再并排两个莫名按钮（2026-12-02 用户令） */}
            <div className="mt-1 flex items-center gap-1">
              <button
                onClick={() => void drawAvatar()}
                disabled={avatarBusy || !name}
                className="min-w-0 flex-1 rounded border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-creative)]/50 hover:text-[var(--nv-creative)] disabled:opacity-50"
              >
                {avatarBusy ? "绘制中…" : sheet?.family?.childId ? "绘当前年龄阶段" : sheet?.avatarVersion ? "重绘" : "绘立绘"}
              </button>
            </div>
            {sheet?.family?.childId && (
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--nv-text-tertiary)]">
                {sheet.family.age ?? sheet.age} 岁 · {sheet.family.stage === "adult" ? "成年" : sheet.family.stage === "youth" ? "少年" : "幼年"}阶段。每个年龄阶段单独保存，长大不会覆盖旧立绘。
              </p>
            )}
            {promptOpen && (
              <div className="mt-1 flex items-center gap-1">
                <input
                  value={avatarPrompt}
                  onChange={(e) => setAvatarPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !avatarBusy && name) void drawAvatar();
                  }}
                  placeholder="写一句画面提示（可空，回车就画）：雪夜，青衫，半张脸在灯影里"
                  className="min-w-0 flex-1 rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
                />
                <button
                  onClick={() => void drawAvatar()}
                  disabled={avatarBusy || !name}
                  className="shrink-0 rounded border border-[var(--nv-creative)]/50 px-1.5 py-0.5 text-[11.5px] text-[var(--nv-creative)] disabled:opacity-50"
                >
                  {avatarBusy ? "画着…" : sheet?.avatarVersion ? "按这句重画" : "就按这句画"}
                </button>
              </div>
            )}

            {/* 人物速览：左栏不再只有一张脸和名单，一行能认出「他是谁、跟谁、多强」 */}
            {(sheet?.faction || sheet?.realm || sheet?.role || sheet?.age) && (
              <div className="mt-2 flex flex-wrap gap-1">
                {[sheet?.faction, sheet?.realm, sheet?.age].filter(Boolean).map((v, i) => (
                  <span
                    key={`${v}-${i}`}
                    className="rounded-md border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]/70 px-1.5 py-0.5 text-[10.5px] leading-none text-[var(--nv-text-tertiary)]"
                  >
                    {v}
                  </span>
                ))}
              </div>
            )}

            <button
              onClick={() => setAfOpen((v) => !v)}
              disabled={autofilling}
              className="mt-2 w-full rounded-lg border border-dashed border-[var(--nv-border-2)] py-1 text-[11.5px] text-[var(--nv-text-muted)] hover:border-[var(--nv-creative)]/45 hover:text-[var(--nv-text-secondary)] disabled:opacity-50"
            >
              {autofilling
                ? "正在补全档案…"
                : missingFields.length
                  ? `补全档案（缺 ${missingFields.length} 样：${missingFields.slice(0, 3).join("、")}${missingFields.length > 3 ? "…" : ""}）`
                  : "补全档案（设定已齐）"}
            </button>
            {afOpen && (
              <div className="mt-1 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]/60 px-2 py-1.5">
                <p className="text-[11px] leading-snug text-[var(--nv-text-tertiary)]">
                  {missingFields.length
                    ? `智能检测：缺 ${missingFields.join("、")}——只补空白，已填的不动。`
                    : "设定已齐。没有空白项就不动这张卡。"}
                </p>
                <div className="mt-1 flex items-center gap-1">
                  <input
                    value={afHint}
                    onChange={(e) => setAfHint(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !autofilling && name) void autofill(afHint);
                    }}
                    placeholder="想往哪个方向补？可空：冷峻刀客，出身将门"
                    className="min-w-0 flex-1 rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
                  />
                  <button
                    onClick={() => void autofill(afHint)}
                    disabled={autofilling || !name}
                    className="shrink-0 rounded border border-[var(--nv-creative)]/50 px-1.5 py-0.5 text-[11.5px] text-[var(--nv-creative)] disabled:opacity-50"
                  >
                    {autofilling ? "补着…" : "确认补全"}
                  </button>
                </div>
              </div>
            )}

            {/* ── 人物（2026-12-05 精简）：去掉筛选与势力分组，只留一条干净名册 */}
            <div className="mt-3 border-t border-[var(--nv-border-2)] pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <p className="text-[11px] tracking-[0.18em] text-[var(--nv-text-muted)]">人物</p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void bulkFill()}
                    disabled={bulkFilling}
                    className="text-[11px] text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-creative)] disabled:opacity-50"
                    title="把名册里缺角的档案按每批 5 人补齐：只补空白，已写的与玩家本人的都不动"
                  >
                    {bulkFilling ? "补全中…" : "补全名册"}
                  </button>
                  <button
                    onClick={() => setAddOpen((v) => !v)}
                    className="text-[11px] text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-creative)]"
                    title="新录一个人物：给个名字，剩下的交给他自己长"
                  >
                    + 新录
                  </button>
                </div>
              </div>
              {bulkMsg && (
                <p className="mb-1 text-[11px] text-[var(--nv-creative)]">{bulkMsg}</p>
              )}

              {roster.length > 2 && (
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="搜名字 / 身份 / 势力 / 位置"
                  aria-label="搜索角色"
                  className="mb-1.5 w-full rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]/60 px-2 py-1 text-[12px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/50"
                />
              )}

              {addOpen && (
                <div className="mb-1.5 rounded-md border border-dashed border-[var(--nv-border-2)] p-1.5">
                  <input
                    value={addName}
                    onChange={(e) => setAddName(e.target.value)}
                    placeholder="名字"
                    autoFocus
                    className="w-full rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
                  />
                  <input
                    value={addBrief}
                    onChange={(e) => setAddBrief(e.target.value)}
                    placeholder="一句话概述，可留空"
                    className="mt-1 w-full rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
                  />
                  <div className="mt-1 flex gap-1">
                    <button
                      disabled={autofilling || !addName.trim()}
                      onClick={async () => {
                        const nm = addName.trim();
                        if (!nm) return;
                        await createPerson(nm, addBrief.trim(), { protagonist: roster.length === 0 });
                        setAddName("");
                        setAddBrief("");
                        setAddOpen(false);
                      }}
                      className="flex-1 rounded bg-[var(--nv-creative)]/12 py-0.5 text-[11.5px] text-[var(--nv-creative)] disabled:opacity-40"
                    >
                      {autofilling ? "写着…" : "建"}
                    </button>
                    <button onClick={() => setAddOpen(false)} className="rounded px-1.5 py-0.5 text-[11.5px] text-[var(--nv-text-muted)]">
                      取消
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-[300px] space-y-0.5 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
                {orderedNames.length === 0 && (
                  <p className="px-1 py-2 text-[11.5px] text-[var(--nv-text-muted)]">
                    {roster.length === 0 ? "暂无人物。使用「新录」创建。" : "无匹配结果。"}
                  </p>
                )}
                {orderedNames.map((n) => {
                  const sh = sheets[n];
                  const on = n === name;
                  /* 称号是卡自带的字段，不并进名字：名字一行、身份/境界一行。
                     数据里若被模型写成「陈九渊·漕帮帮主」，这里拆开显示；
                     改名走编辑表单，不靠显示层改数据。 */
                  const [bareName, inlineTitle] = n.split(/[·・]/);
                  const sub = [sh?.role || inlineTitle?.trim(), sh?.realm].filter(Boolean).join(" · ");
                  return (
                    <button
                      key={n}
                      onClick={() => { setName(n); setEditing(false); }}
                      className={`flex w-full items-center gap-2 rounded-lg border-l-2 py-1.5 pl-1.5 pr-2 text-left transition-colors ${
                        on
                          ? "border-[var(--nv-creative)] bg-[var(--nv-creative)]/10"
                          : "border-transparent hover:bg-[var(--nv-surface-2)]"
                      }`}
                    >
                      {/* 名册里也显示立绘：全人物统一视觉，不再是一排首字色块 */}
                      <span className="h-[28px] w-[28px] shrink-0 overflow-hidden rounded-full border border-[var(--nv-border-2)]">
                        <Figure
                          src={sh?.avatarVersion
                            ? `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(n)}&v=${sh.avatarVersion}`
                            : null}
                          name={n}
                          shape="circle"
                          size={12}
                          imgClassName="h-full w-full object-cover object-top"
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-[12.5px] leading-tight ${
                            on ? "font-semibold text-[var(--nv-creative)]" : sh?.dead ? "text-[var(--nv-text-muted)] line-through" : "text-[var(--nv-text-secondary)]"
                          }`}
                        >
                          {bareName}
                        </span>
                        {sub && (
                          <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-[var(--nv-text-muted)]">{sub}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-[var(--nv-text-muted)]">
                        {n === playAsName ? "你" : ""}
                        {sh?.marked ? " ◆" : ""}
                        {sh?.dead ? " 殁" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 世界开关 + 卡的进出：都在左栏，不占正文高度 */}
            <div className="mt-3 space-y-1.5 border-t border-[var(--nv-border-2)] pt-2">
              <label className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-[var(--nv-text-secondary)]">
                <input
                  type="checkbox"
                  className="mt-[2px] shrink-0"
                  checked={world.allLive}
                  disabled={worldSaving}
                  onChange={(e) => void toggleWorld(e.target.checked)}
                />
                <span>众生自行</span>
              </label>
              <p className="text-[11px] leading-relaxed text-[var(--nv-text-muted)]">
                {world.allLive ? "角色卡上的每个人都在办自己的事" : "只有开了「他自己会动」的人才动"}
              </p>
              <div className="flex items-center gap-1">
                <button
                  onClick={exportCards}
                  className="flex-1 rounded border border-[var(--nv-border-2)] px-1 py-0.5 text-[11.5px] text-[var(--nv-text-muted)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                >
                  导出档案
                </button>
                <label className="flex-1 cursor-pointer rounded border border-[var(--nv-border-2)] px-1 py-0.5 text-center text-[11.5px] text-[var(--nv-text-muted)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]">
                  导入档案
                  <input
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void importCards(f); }}
                  />
                </label>
              </div>
            </div>
          </aside>

          {/* ── 右栏：档案本体。一块内容一个卡 ── */}
          <main className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-4">
            {/* 窄屏没有左栏：名录退成一条横向 chips，别的都不重复 */}
            {roster.length > 0 && (
              <div className="mb-2 flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden">
                {roster.map((n) => (
                  <button
                    key={n}
                    onClick={() => { setName(n); setEditing(false); }}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] ${
                      n === name ? "bg-[var(--nv-creative)]/15 font-medium text-[var(--nv-creative)]" : "text-[var(--nv-text-tertiary)]"
                    }`}
                  >
                    {n}
                    {n === playAsName ? " ★" : ""}
                  </button>
                ))}
              </div>
            )}

            {loading ? (
              <p className="py-16 text-center text-xs text-[var(--nv-text-muted)]">读取角色卡…</p>
            ) : roster.length === 0 && !name ? (
              <CreateSheet onCreate={(newName, prompt) => void createPerson(newName, prompt || "", { protagonist: true })} />
            ) : editing && form ? (
              <EditForm form={form} setForm={setForm} saving={saving} onSave={save} onCancel={() => setEditing(false)} />
            ) : (
              <CharacterSheetView
                sheet={sheet as any}
                grouped={grouped}
                onUseItem={onUseItem}
                onPickPerson={(n) => { if (sheets[n]) { setName(n); setEditing(false); } }}
                onToggleLive={toggleLive}
                liveSaving={liveSaving}
              />
            )}
          </main>
        </div>

        {/* 底部：死亡抉择（2026-11-26）——只有主角死亡判定成立才出现。
            活着时完全没有换人入口，杜绝"瞬间换人"。 */}
        {!editing && protagonistDead && (
          <div className="shrink-0 border-t border-[var(--zm-zhu)] bg-[var(--nv-surface-2)]/50 px-5 py-3">
            <p className="mb-2 text-center text-[12px] font-medium text-[var(--zm-zhu)]">
              主角已殁 · 选择故事如何继续
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => onDeathChoice?.("accept-death")}
                className="flex-1 rounded-xl border border-[var(--nv-border-2)] px-3 py-2 text-xs text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--zm-zhu)] hover:text-[var(--zm-zhu)]"
              >
                就此收场 · 转目送视角
              </button>
              {name && name !== playAsName && (
                <button
                  onClick={switchTo}
                  className="flex-1 rounded-xl bg-[var(--zm-zhu)] px-3 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                >
                  扮演「{name}」继续
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[11.5px] text-[var(--nv-text-muted)]">
              换视角后从下一章开始，关系账按新视角重算；死者这一章归档
            </p>
          </div>
        )}
        {!editing && !protagonistDead && name && name !== playAsName && (
          <div className="shrink-0 border-t border-[var(--nv-border-2)] px-5 py-1.5 text-center text-[11.5px] text-[var(--nv-text-muted)]">
            换人锁定：主角死亡判定成立后才可换视角
          </div>
        )}
        {!editing && name && name === playAsName && (
          <div className="shrink-0 border-t border-[var(--nv-border-2)] px-5 py-1.5 text-center text-[11.5px] text-[var(--nv-text-muted)]">
            当前扮演角色{isPlayerView ? " · 叙事以第二人称「你」展开" : ""}
          </div>
        )}
      </div>
    </div>
  );
}

function CreateSheet({ onCreate }: { onCreate: (name: string, prompt?: string) => void }) {
  const [value, setValue] = useState("");
  const [prompt, setPrompt] = useState("");
  return (
    <div className="space-y-2 py-10">
      <p className="text-center text-xs text-[var(--nv-text-muted)]">还没有角色卡——先建一张</p>
      <div className="mx-auto flex max-w-xs gap-2">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="角色名字，如：林舟"
          className="min-w-0 flex-1 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
          onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) onCreate(value.trim(), prompt.trim() || undefined); }}
        />
        <button
          onClick={() => { if (value.trim()) onCreate(value.trim(), prompt.trim() || undefined); }}
          disabled={!value.trim()}
          className="shrink-0 rounded-lg bg-[var(--nv-creative-fill)] px-3 py-1.5 text-[12px] font-medium text-[var(--nv-creative-text)] disabled:opacity-50"
        >
          创建
        </button>
      </div>
      {/* 给一句话，剩下的让模型写（2026-11-27）：玩家不该"先建空壳再自己填" */}
      <div className="mx-auto max-w-sm">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder={"人物设定要点（可选）\n例：青楼出身的探子，言辞甜密，不轻信他人，左手小指残缺"}
          className="w-full resize-none rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
        />
        <p className="mt-1 text-center text-[11.5px] text-[var(--nv-text-muted)]">
          可留空：创建后在角色卡使用「补全档案」，由模型依据世界观生成
        </p>
      </div>
    </div>
  );
}

function EditForm({ form, setForm, saving, onSave, onCancel }: {
  form: CharacterSheet;
  setForm: (f: CharacterSheet) => void;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const set = (patch: Partial<CharacterSheet>) => setForm({ ...form, ...patch });
  const setStatus = (patch: Partial<NonNullable<CharacterSheet["status"]>>) =>
    setForm({ ...form, status: { ...(form.status || {}), ...patch } });
  const setCore = (patch: Partial<NonNullable<CharacterSheet["core"]>>) =>
    setForm({ ...form, core: { ...(form.core || {}), ...patch } });

  const inputCls = "w-full rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50";

  return (
    <div className="space-y-3">
      {/* 姓名（2026-12-05 用户令「我怎么没法改名」）：名字是这张卡的 key，
          表单里能改，保存时一并改名录与扮演视角。 */}
      <label className="block">
        <span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">姓名（改这里，名录与扮演视角一起改）</span>
        <input value={form.name || ""} onChange={(e) => set({ name: e.target.value })} className={inputCls} placeholder="如：陈九渊" />
      </label>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">身份 / 职业</span>
          <input value={form.role || ""} onChange={(e) => set({ role: e.target.value })} className={inputCls} placeholder="如：外卖员 / 剑修" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">头衔 / 称号</span>
          <input value={form.title || ""} onChange={(e) => set({ title: e.target.value })} className={inputCls} placeholder="如：青云宗外门弟子" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">年龄</span>
          <input value={form.age || ""} onChange={(e) => set({ age: e.target.value })} className={inputCls} placeholder="如：19" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">性别（双修与孕育判断用）</span>
          <select value={form.gender || ""} onChange={(e) => set({ gender: e.target.value })} className={inputCls}>
            <option value="">未填写</option>
            <option value="男">男</option>
            <option value="女">女</option>
            <option value="其他">其他</option>
          </select></label>
        {/* 势力与境界（2026-11-27）：他是哪一边的人、这个世界怎么量他的强弱 */}
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">势力 / 门派</span>
          <input value={form.faction || ""} onChange={(e) => set({ faction: e.target.value })} className={inputCls} placeholder="如：漕帮 / 青云宗 / 无门无派" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">境界 / 修为 / 官阶</span>
          <input value={form.realm || ""} onChange={(e) => set({ realm: e.target.value })} className={inputCls} placeholder="如：炼气三层 / 后天 / 从六品" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">所在位置</span>
          <input value={form.status?.location || ""} onChange={(e) => setStatus({ location: e.target.value })} className={inputCls} placeholder="如：城南破庙" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">体力（0-100）</span>
          <input type="number" min={0} max={100} value={form.status?.hp ?? ""} onChange={(e) => setStatus({ hp: e.target.value === "" ? undefined : Number(e.target.value) })} className={inputCls} /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">精神（0-100）</span>
          <input type="number" min={0} max={100} value={form.status?.spirit ?? ""} onChange={(e) => setStatus({ spirit: e.target.value === "" ? undefined : Number(e.target.value) })} className={inputCls} /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">伤势</span>
          <input value={form.status?.injury || ""} onChange={(e) => setStatus({ injury: e.target.value })} className={inputCls} placeholder="如：左臂刀伤" /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">情绪</span>
          <input value={form.status?.mood || ""} onChange={(e) => setStatus({ mood: e.target.value })} className={inputCls} placeholder="如：警惕" /></label>
      </div>
      <div className="grid gap-2 lg:grid-cols-2">
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">外貌</span>
          <textarea rows={2} value={form.appearance || ""} onChange={(e) => set({ appearance: e.target.value })} className={inputCls} /></label>
        <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">性格</span>
          <textarea rows={2} value={form.personality || ""} onChange={(e) => set({ personality: e.target.value })} className={inputCls} /></label>
      </div>
      <div className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2.5 py-2 space-y-1.5">
        <span className="block text-[11.5px] text-[var(--nv-text-tertiary)]">
          三行人格锚 —— 决定「他是不是他本人」，比长篇小传管用（把记忆全删掉，只留这三行也要能演像）
        </span>
        <input
          value={form.core?.want || ""}
          onChange={(e) => setCore({ want: e.target.value })}
          className={inputCls}
          placeholder="此刻最想要的一件事"
        />
        <input
          value={form.core?.fear || ""}
          onChange={(e) => setCore({ fear: e.target.value })}
          className={inputCls}
          placeholder="最不愿被提起的事；留空则不写"
        />
        <input
          value={form.core?.toward || ""}
          onChange={(e) => setCore({ toward: e.target.value })}
          className={inputCls}
          placeholder="对玩家的态度：欠一次人情 / 外人但需人手"
        />
      </div>
      <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">说话方式（聊天与正文都按这个演，如：短句、爱反问、不叫全名）</span>
        <textarea rows={2} value={form.speech || ""} onChange={(e) => set({ speech: e.target.value })} className={inputCls} placeholder="留空＝按性格自然推演" /></label>
      <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">背景</span>
        <textarea rows={3} value={form.background || ""} onChange={(e) => set({ background: e.target.value })} className={inputCls} /></label>
      {/* 长期记忆：**只读**（2026-11-30 用户令「只保留 LLM 的」）。
          原来这里是个可手改的 textarea，于是同一件事有两套记法：
          玩家手写的长期自述 + 模型每章写的经历，页面上一块「他自己说的」一块「他自己的记」，
          谁为准说不清。现在只留模型写的，这里只展示。 */}
      <div>
        <span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">
          长期记忆 —— 模型写的第一人称自述（不可手改，攒够经历后由模型自己重写）
        </span>
        <div className="rounded-[3px] border border-[var(--nv-border)] bg-[var(--nv-bg-subtle)] px-2 py-1.5 text-[12px] leading-[1.9] whitespace-pre-wrap text-[var(--nv-text-secondary)]">
          {form.memory || "还没写。等他攒够值得记的经历，模型会自己总结一段。"}
        </div>
      </div>
      <label className="block">
        <span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">能力 / 金手指（一行一个，检定时作为加成依据）</span>
        <textarea
          rows={3}
          value={(form.abilities || []).join("\n")}
          onChange={(e) => set({ abilities: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })}
          className={inputCls}
          placeholder={"如：\n寒潭剑意（近战 +15）\n过目不忘（调查 +10）"}
        />
      </label>
      <div className="grid gap-2 lg:grid-cols-2">
        <label className="block">
          <span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">兵刃 / 法宝（一行一件，战斗模块直接调用）</span>
          <textarea
            rows={3}
            value={(form.weapons || []).join("\n")}
            onChange={(e) => set({ weapons: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })}
            className={inputCls}
            placeholder={"如：\n照夜刀（随身短刀，胜在快）\n青云符（一次性护体）"}
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">招式 / 功法（一行一招，战斗时按这些出招）</span>
          <textarea
            rows={3}
            value={(form.moves || []).join("\n")}
            onChange={(e) => set({ moves: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })}
            className={inputCls}
            placeholder={"如：\n破军剑意·断魂式（抢攻）\n铁刀·刀鞘斩（反手）"}
          />
        </label>
      </div>
      <label className="block"><span className="mb-0.5 block text-[11.5px] text-[var(--nv-text-tertiary)]">备注（玩家自记）</span>
        <textarea rows={2} value={form.notes || ""} onChange={(e) => set({ notes: e.target.value })} className={inputCls} /></label>
      <div className="flex gap-2 pt-1">
        <button onClick={onSave} disabled={saving} className="flex-1 rounded-xl bg-[var(--nv-creative-fill)] px-4 py-2 text-xs font-semibold text-[var(--nv-creative-text)] hover:opacity-90 disabled:opacity-60">
          {saving ? "保存中…" : "保存角色卡"}
        </button>
        <button onClick={onCancel} className="rounded-xl border border-[var(--nv-border-2)] px-4 py-2 text-xs text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)]">取消</button>
      </div>
    </div>
  );
}

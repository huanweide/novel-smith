/**
 * 游戏本 · 角色卡（个人界面）
 *
 * GET    /api/game/saga/[sagaId]/characters
 *   → { ok, playAsName, sheets: { [name]: CharacterSheet }, candidates: [{name, role, brief}] }
 *   合并三方来源：saga.characterSheets（玩家/引擎已编辑的档案）> 前传快照角色 > 项目角色卡
 *
 * PATCH  /api/game/saga/[sagaId]/characters
 *   body: { name: string, patch: Partial<CharacterSheet> }
 *   → 合并写入 characterSheets[name]（表单逐项填，未填的字段保留）
 *
 * 设计说明：这是「人」的档案；GameState.entities 是「这一轮谁在场」的引擎识别结果。
 * 两者解耦——档案不随轮次清空，跨章持久。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getApprovedCharacters } from "@/lib/approved-cards";
import { admissionReason, looksLikePersonName, shouldAdmitCard, sortRoster } from "@/core/game/character-admission";
import { dedupeRoster } from "@/core/game/semantic-identity";
import { normalizeWorldSettings } from "@/core/game/npc-line";
import { readNarrative, writeEnvelope, envelopeSeeds } from "@/core/game/narrative/ledger";
import { normalizeFamily } from "@/core/game/family-life";

type Params = { params: Promise<{ sagaId: string }> };

export interface CharacterSheet {
  /**
   * 他自己记下的经历（2026-11-30）。
   * 章纲是客观台账，这是「他用自己的话记的那一条」——第一人称、带口气、只给他本人看。
   */
  experiences?: Array<{ chapter: number; round?: number; text: string; at?: string }>;
  name: string;
  role?: string;          // 身份 / 职业
  title?: string;         // 头衔 / 称号
  age?: string;
  /** 性别由玩家明确填写；用于双修资格、孕育与亲属称谓。 */
  gender?: string;
  /** 家庭系统写入的只读关联：孩子 id、双亲、出生日与成长阶段。 */
  family?: { childId?: string; parents?: string[]; birthDay?: number; stage?: string; age?: number; avatarKey?: string; avatarVersion?: number };
  /**
   * 势力 / 门派 / 阵营（2026-11-27）：他在哪一边。
   * 不是"职业"——铁匠是职业，漕帮是他跟谁一伙。
   */
  faction?: string;
  /**
   * 境界 / 修为 / 官阶（2026-11-27）：这个世界怎么衡量一个人的强弱。
   * 修仙是"筑基三层"，武侠是"后天"，官场是"从六品"，都市可能没有。
   * 由 LLM 按世界观给，玩家可改。
   */
  realm?: string;
  appearance?: string;    // 外貌
  personality?: string;   // 性格
  /** 说话习惯（他开口是什么味） */
  speech?: string;
  /** 三行人格锚（决定"他是不是他本人"） */
  core?: string[];
  background?: string;    // 背景故事
  abilities?: string[];   // 能力 / 技能 / 金手指（检定时作为加成依据）
  status?: {
    hp?: number;          // 体力 0-100
    spirit?: number;      // 精神 0-100
    injury?: string;      // 伤势描述
    mood?: string;        // 当前情绪
    location?: string;    // 所在位置
  };
  /**
   * 关系（2026-11-27 分类）：
   *   kind = kin   家族（父/母/兄/姐/子/女/叔伯）
   *   kind = close 亲密（道侣/挚友/师父/结义）
   *   kind = other 其余（仇人/对手/相识）
   * 旧数据没有 kind，界面按 relation 的字面兜底归组。
   */
  relations?: Array<{ name: string; relation: string; level?: number; kind?: "kin" | "close" | "other" }>;
  notes?: string;         // 自由备注（玩家自己记）
  isPlayer?: boolean;     // 是否玩家当前扮演
  dead?: boolean;         // 退场死亡：排序垫后，卡仍可打开（character-admission.ts）
  exitRound?: number;     // 死在第几回合（kill 成功由引擎写，或玩家手动标）
  /** 显式别名（2026-11-26）：正文点到别名时定向到本卡。不填=不给语义定向，绝不靠字猜。 */
  aliases?: string[];
  /** 长期记忆（他第一人称的自述）：聊天/正文共用，换章跟着卡走 */
  memory?: string;
  /** 长期记忆写到第几轮（判断是否需要再总结） */
  memoryRound?: number;
  revealed?: {            // 探查所得（inspect 路由写入）：看清了什么就永久知道什么
    insight?: string;     // 底细洞察（探查成功后生成的一条「他没说但你看出来了」）
    inventory?: Array<{ name: string; desc?: string; round: number }>;
  };
  /**
   * 允许他"自己过日子"（2026-11-23）：默认关。
   * 关着 = 一次模型都不调；打开后每点一次「推进一拍」最多问他一次（与其他 live 的人合并成一次调用）。
   */
  live?: boolean;
  /** 他上一拍做了什么（引擎写，玩家只读；卡上显示一行） */
  lastAct?: { line: string; round: number };
  /**
   * 他手上正在办的那件事（引擎写，`npc-line.ts`）：零模型、每轮推一格。
   * 办成之后东西进 `GameItem`（owner = 他），角色卡的「个人背包」里就能看到。
   */
  pursuit?: {
    what: string;
    /** 办到第几步（1 起） */
    step: number;
    /** 一共几步（step 到 of 即办完） */
    of: number;
    since: number;
    place?: string;
    yield?: { name: string; category: "equipment" | "quest" | "consumable" | "currency"; note?: string };
  };
  /** 他作为扮演者时的好感账存档（换视角时归档，2026-11-26） */
  viewRelations?: Record<string, Record<string, { level?: number; reason?: string }>>;
  /** 他干成过的事（引擎写，最多 8 条）：卡上看得见，不是旁白 */
  deeds?: Array<{ round: number; text: string }>;
  /**
   * 他这一世（引擎写，最多 12 章）：每一章是与他本人同一条生成管线写的正文，
   * 章节列表就是他的传记目录。**不进玩家的正文流**，玩家只遇到结果。
   */
  chapters?: Array<{ title: string; round: number; text: string }>;
  updatedAt?: string;
}

export async function GET(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

  let snapshot: any = {};
  try { snapshot = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {}; } catch { /* ignore */ }

  const saved: Record<string, CharacterSheet> =
    saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
      ? (saga.characterSheets as unknown as Record<string, CharacterSheet>)
      : {};

  // 候选（用于「还没有档案时」的初始壳）：项目角色卡优先，其次前传快照
  const candidates: Array<{ name: string; role: string; brief: string }> = [];
  if (saga.projectId) {
    try {
      const chars = await getApprovedCharacters(prisma, saga.projectId, { take: 30 });
      for (const c of chars as any[]) {
        if (!c?.name) continue;
        candidates.push({ name: c.name, role: c.role || "", brief: (c.background || "").slice(0, 120) });
      }
    } catch { /* ignore */ }
  }
  if (Array.isArray(snapshot.characters)) {
    // 改名残留：与当前扮演者背景相同、名字不同的旧快照不再回补（2026-12-05 真机）
    const playerBg = String(saved[saga.playAsName || ""]?.background || "").slice(0, 80);
    for (const c of snapshot.characters) {
      if (!c?.name || !looksLikePersonName(String(c.name))) continue;
      if (playerBg && c.name !== saga.playAsName && String(c.background || "").slice(0, 80) === playerBg) continue;
      if (!candidates.some((x) => x.name === c.name)) {
        candidates.push({ name: c.name, role: c.role || "", brief: (c.background || "").slice(0, 120) });
      }
    }
  }

  // 初始壳：未编辑过的角色也能展示（档案字段留空，等玩家填）
  // 2026-11-14 准入机制：泛称无名者（店小二这类）不建卡——他们进 minor 名单，
  // 理由一并返回（名录悬浮提示用）。已建档的永远保留（准入只挡新的，不倒删）。
  const sheets: Record<string, CharacterSheet> = { ...saved };
  const minor: Array<{ name: string; reason: string }> = [];
  for (const c of candidates) {
    if (sheets[c.name]) continue;
    const admit = shouldAdmitCard(c.name, { hasBrief: !!(c.brief || "").trim() });
    if (!admit) {
      minor.push({ name: c.name, reason: admissionReason(c.name, { hasBrief: !!(c.brief || "").trim() }) });
      continue;
    }
    sheets[c.name] = { name: c.name, role: c.role || undefined, background: c.brief || undefined };
  }
  if (saga.playAsName) {
    if (!sheets[saga.playAsName]) sheets[saga.playAsName] = { name: saga.playAsName };
    sheets[saga.playAsName].isPlayer = true;
  }

  // 名录排序：活人在前、退场死亡垫后（死人可开卡，只是不排前面）
  const ordered: Record<string, CharacterSheet> = {};
  // 别名去重（2026-11-26 修「老黄=老九」拆成两张）：某张卡的卡名若被另一张卡
  // 声明为 aliases，就不再单独列出——名录里只留主名（黄老九），点老黄也定向到他。
  // 只影响列目录，不删库：老黄 卡还在，只是不再重复占一行。
  for (const s of dedupeRoster(sortRoster(Object.values(sheets).map((s) => s)))) {
    ordered[s.name] = s;
  }

  return NextResponse.json({
    ok: true,
    playAsName: saga.playAsName,
    sheets: ordered,
    candidates,
    minor,
    /** 世界开关：全开 = 角色卡上的人都过日子（2026-11-27） */
    world: normalizeWorldSettings((saga as any).worldSettings),
  });
}

export async function DELETE(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const name = new URL(req.url).searchParams.get("name")?.trim() || "";
    if (!name) return NextResponse.json({ error: "缺少角色名" }, { status: 400 });
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
    if (saga.playAsName === name) {
      return NextResponse.json({ error: "这是当前扮演的角色，先换人再移出" }, { status: 400 });
    }
    const all: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};
    delete all[name];
    let snapshot: any = {};
    try { snapshot = JSON.parse(saga.sourceSnapshot || "{}"); } catch { /* ignore */ }
    if (Array.isArray(snapshot.characters)) {
      snapshot.characters = snapshot.characters.filter((c: any) => c?.name !== name);
    }
    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: { characterSheets: all, sourceSnapshot: JSON.stringify(snapshot) },
    });
    return NextResponse.json({ ok: true, name });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "移出人物失败" }, { status: 500 });
  }
}

export async function PATCH(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();

    // 世界开关单独走一条：它不属于任何一张卡，是整个世界的事（2026-11-27）
    if (body?.world && typeof body.world === "object") {
      /**
       * 合并而不是替换（2026-11-29）。
       * 旧版直接 normalize(body.world)：前端只想改「章名风格」时，
       * allLive / chaptersPerRound 会被默认值悄悄冲掉——玩家没动过的开关自己变了。
       */
      const prev = await prisma.gameSaga.findUnique({
        where: { id: sagaId },
        select: { worldSettings: true },
      });
      const next = normalizeWorldSettings({
        ...normalizeWorldSettings((prev as any)?.worldSettings),
        ...(body.world as Record<string, unknown>),
      });
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { worldSettings: next as any },
      });
      return NextResponse.json({ ok: true, world: next });
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "缺少角色名" }, { status: 400 });
    /** 改名（2026-12-05 用户令）：角色名是档案的 key，改名要连名录、关系引用、扮演视角一起搬。 */
    const renameTo = typeof body.renameTo === "string" ? body.renameTo.trim() : "";
    const patch = body.patch && typeof body.patch === "object" ? body.patch : {};

    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { characterSheets: true, playAsName: true, sourceSnapshot: true, causality: true } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const all: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};

    /**
     * 改名必须三处一起搬（2026-12-05 真机：改完名录出现两个同名同人）：
     *   ① characterSheets 的 key；
     *   ② sourceSnapshot.characters（GET 的 playAsCandidates 从这来——只改 ① 会多出一个旧名壳）；
     *   ③ 其他卡里的关系引用与 playAsName。
     */
    let snapshot: any = {};
    try { snapshot = JSON.parse(saga.sourceSnapshot || "{}"); } catch { /* 坏数据按空处理 */ }

    const nextName = renameTo && renameTo !== name ? renameTo : name;
    if (nextName !== name) {
      // 概念词/应答词不允许变成人名（「规矩」「明白了」这类）
      if (!looksLikePersonName(nextName)) {
        return NextResponse.json({ error: "这个名字不像人物名，换一个吧" }, { status: 400 });
      }
      delete all[name];
      // 其他角色卡里「关系：某某」的引用一起改，不能留下一个指向旧名的关系
      for (const s of Object.values(all)) {
        if (Array.isArray((s as any)?.relations)) {
          (s as any).relations = (s as any).relations.map((r: any) =>
            r?.name === name ? { ...r, name: nextName } : r,
          );
        }
      }
      if (Array.isArray(snapshot.characters)) {
        snapshot.characters = snapshot.characters.map((c: any) =>
          c?.name === name ? { ...c, name: nextName } : c,
        );
      }
    }

    // 这张卡此前存在吗？前端据此决定要不要立刻给它做「初步档案」（新卡才预设一次），
    // 已经存在的卡不重复烧模型。
    const existed = !!all[nextName];
    const prev = all[nextName] || { name: nextName };
    // 深合并 status / relations 之外的浅字段；abilities 整体替换（表单提交数组）
    const next: any = { ...prev, ...patch, name: nextName };
    // 孩子改名后同步家庭账；信封与角色卡在下面同一次 update 写入，避免两次写同一行互相覆盖。
    let nextCausality: unknown;
    if (nextName !== name) {
      try {
        const ledger = readNarrative(saga.causality);
        const family = normalizeFamily(ledger.family);
        let familyChanged = false;
        if (next.family?.childId) {
          const child = family.children.find((c) => c.id === next.family.childId);
          if (child) {
            child.name = nextName;
            child.named = true;
            familyChanged = true;
          }
        }
        // 父母/道侣改名后，家庭账不能继续显示旧名；只改结构化姓名与亲属事件，
        // 不重写玩家/AI 保存的整段章节摘要。
        for (const child of family.children) {
          if (child.mother === name) { child.mother = nextName; familyChanged = true; }
          if (child.parents.includes(name)) {
            child.parents = child.parents.map((p) => p === name ? nextName : p) as [string, string];
            familyChanged = true;
          }
        }
        for (const pregnancy of family.pregnancies) {
          if (pregnancy.mother === name) { pregnancy.mother = nextName; familyChanged = true; }
          if (pregnancy.parents.includes(name)) {
            pregnancy.parents = pregnancy.parents.map((p) => p === name ? nextName : p) as [string, string];
            familyChanged = true;
          }
        }
        for (const attempt of family.attempts) {
          if (attempt.mother === name) { attempt.mother = nextName; familyChanged = true; }
          if (attempt.parents.includes(name)) {
            attempt.parents = attempt.parents.map((p) => p === name ? nextName : p) as [string, string];
            familyChanged = true;
          }
        }
        if (familyChanged) {
          nextCausality = writeEnvelope(saga.causality, envelopeSeeds(saga.causality), { ...ledger, family });
        }
      } catch {
        // 家庭账损坏时不阻塞角色卡改名。
      }
    }
    if (patch.status && typeof patch.status === "object") {
      next.status = { ...(prev.status || {}), ...patch.status };
    }
    // 只允许白名单字段，避免前端误传覆盖内部字段
    const allowed = ["role", "title", "age", "gender", "faction", "realm", "appearance", "personality", "speech", "background",
      "abilities", "status", "relations", "notes", "isPlayer",
      // 三行人格锚与长期记忆（2026-11-23）：决定"他是不是他本人"
      "core", "memory", "memoryRound",
      // 让他自己过日子（2026-11-23）：开关由玩家点，lastAct 由引擎写（玩家改也无害）
      "live", "lastAct",
      // 他手上的事（2026-11-27）：引擎每轮写；玩家写也无害（等于给他派活）
      "pursuit",
      // 他干成过的事（2026-11-27）：引擎写，卡上看得见
      "deeds",
      // 他这一世（2026-11-27）：引擎写，正文与章节名
      "chapters",
      "dead", "exitRound", "revealed", "avatarVersion", "marked", "relationNote", "aliases",
      // 家庭关联由家庭账维护；普通编辑必须原样保留，否则头像会退化为普通角色名存储。
      "family",
      // 换视角时旧好感账归档到这张卡（2026-11-26）：{ [viewer]: RelationMap }
      "viewRelations"];
    const cleaned: any = { name: nextName, updatedAt: new Date().toISOString() };
    for (const k of allowed) if (next[k] !== undefined) cleaned[k] = next[k];
    all[nextName] = cleaned;

    const updated = await prisma.gameSaga.update({
      where: { id: sagaId },
      data: {
        characterSheets: all,
        // 改名时同步快照里的旧名，否则 GET 会从 snapshot 再补一个旧名回来
        ...(nextName !== name ? { sourceSnapshot: JSON.stringify(snapshot) } : {}),
        // 改名时若改的正是当前扮演者，扮演视角跟着搬——否则下一轮还在找旧名字
        ...(nextName !== name && saga.playAsName === name ? { playAsName: nextName } : {}),
        ...(nextCausality ? { causality: nextCausality as any } : {}),
      },
      select: { characterSheets: true, playAsName: true },
    });

    return NextResponse.json({
      ok: true,
      created: !existed,
      name: nextName,
      sheet: cleaned,
      sheets: updated.characterSheets,
      playAsName: updated.playAsName,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "保存角色卡失败" }, { status: 500 });
  }
}

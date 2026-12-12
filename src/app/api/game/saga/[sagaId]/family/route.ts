/**
 * 游戏本家庭账（2026-12-06）
 *
 * GET  → 家庭账、当前游戏日、可作为双亲的成年角色
 * PATCH { action:"settings"|"nameChild"|"recordPregnancy"|"recordBirth"|"advance" }
 *
 * 存储复用 saga.causality 信封里的 narrative.family，零数据库迁移。
 * 每次写入都先读旧信封，再 writeEnvelope，保留故事线/伏笔/世界卡与种子。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { envelopeSeeds, readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import {
  advanceFamilyTime,
  markChildNamed,
  normalizeFamily,
  normalizeGender,
  parseAge,
  parentRelationFor,
  childRelationFor,
} from "@/core/game/family-life";
import { normalizeClock, type WorldClock } from "@/core/game/world-clock";
import { parseExtensions } from "@/core/game/session-extensions";
import { looksLikePersonName } from "@/core/game/character-admission";
import { familyAvatarName } from "@/core/game/family-avatar";
import { findLink, normalizeLinks } from "@/core/game/world-contacts";
import { loadScene } from "@/lib/game-scene";
import { getApprovedCharacters } from "@/lib/approved-cards";
import type { FamilyChild } from "@/core/game/narrative/types";

type Params = { params: Promise<{ sagaId: string }> };

async function load(sagaId: string) {
  return prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: {
      id: true,
      causality: true,
      characterSheets: true,
      relations: true,
      projectId: true,
      sourceSnapshot: true,
      playAsName: true,
      updatedAt: true,
      chapters: { select: { index: true, title: true, digest: true, content: true, status: true }, orderBy: { index: "desc" } },
      sessions: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, extensions: true, currentRound: true, sagaChapter: { select: { index: true } } } },
    },
  });
}

async function familyPeopleSheets(saga: NonNullable<Awaited<ReturnType<typeof load>>>): Promise<Record<string, any>> {
  const sheets = (saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets))
    ? { ...(saga.characterSheets as Record<string, any>) }
    : {};
  if (saga.projectId) {
    try {
      const chars = await getApprovedCharacters(prisma, saga.projectId, { take: 80 });
      for (const c of chars as any[]) if (c?.name && !sheets[c.name]) sheets[c.name] = c;
    } catch { /* 项目卡读不到时使用已保存角色卡 */ }
  }
  try {
    const snapshot = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {};
    if (Array.isArray(snapshot.characters)) {
      for (const c of snapshot.characters) if (c?.name && !sheets[c.name]) sheets[c.name] = c;
    }
  } catch { /* 坏快照不阻塞家庭账 */ }
  return sheets;
}

function clockOf(saga: NonNullable<Awaited<ReturnType<typeof load>>>): WorldClock {
  const ext = parseExtensions(saga.sessions[0]?.extensions);
  return normalizeClock(ext.clock);
}

function parentsOf(body: Record<string, unknown>, player: string): [string, string] | null {
  const other = String(body.other || "").trim();
  const a = String(body.parentA || player || "").trim();
  const b = String(body.parentB || other).trim();
  return a && b && a !== b ? [a, b] : null;
}

export async function GET(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  const saga = await load(sagaId);
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
  const ledger = readNarrative(saga.causality);
  const family = normalizeFamily(ledger.family);
  // 家庭册要能看见尚未在游戏中编辑过的双亲：补读项目卡与前传快照，
  // 只作为本次展示数据，不批量写回 characterSheets。
  const sheets = await familyPeopleSheets(saga);
  const people = Object.entries(sheets).map(([name, s]) => ({
    name,
    age: s?.age ?? "",
    gender: s?.gender ?? s?.sex ?? "",
    adult: (parseAge(s?.age) ?? 0) >= 18,
    genderLabel: normalizeGender(s?.gender ?? s?.sex),
    role: typeof s?.role === "string" ? s.role : "",
    relationNote: typeof s?.relation === "string" ? s.relation : "",
    relations: Array.isArray(s?.relations) ? s.relations.slice(0, 30) : [],
  }));
  const session = saga.sessions[0];
  const ext = parseExtensions(session?.extensions);
  const links = normalizeLinks(ext.links);
  const playerName = saga.playAsName || "";
  let present: string[] = [];
  if (session?.id) {
    try { present = (await loadScene(session.id)).scene.present || []; } catch { present = []; }
  }
  const partners = playerName
    ? links.filter((l) => l.status === "accepted" && l.bond === "lover" && (l.a === playerName || l.b === playerName))
      .map((l) => l.a === playerName ? l.b : l.a)
    : [];
  const chronicle = saga.chapters
    .filter((c) => c.digest || c.content)
    .slice(0, 30)
    .map((c) => ({
      chapter: c.index,
      title: c.title,
      summary: c.digest || c.content.replace(/\s+/g, " ").slice(-500),
      status: c.status,
    }));
  return NextResponse.json({
    ok: true,
    family,
    clock: clockOf(saga),
    chapter: session?.sagaChapter?.index || saga.chapters[0]?.index || 1,
    round: session?.currentRound || 0,
    playerName,
    sagaUpdatedAt: saga.updatedAt.toISOString(),
    people,
    sagaRelations: saga.relations && typeof saga.relations === "object" ? saga.relations : {},
    partners,
    present,
    links,
    chronicle,
  });
}

export async function PATCH(req: Request, { params }: Params) {
  const { sagaId } = await params;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const saga = await load(sagaId);
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

  const ledger = readNarrative(saga.causality);
  const family = normalizeFamily(ledger.family);
  const clock = clockOf(saga);
  const chapter = Number(body.chapter) || saga.sessions[0]?.sagaChapter?.index || saga.chapters[0]?.index || 1;
  const round = Number(body.round) || saga.sessions[0]?.currentRound || 0;
  const day = clock.day;

  /** 面板请求带 expectedUpdatedAt：同一条游戏本在读取后被回合/其他标签页改过则拒绝覆盖。 */
  const commit = async (data: Record<string, unknown>) => {
    const expected = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : "";
    if (!expected) {
      await prisma.gameSaga.update({ where: { id: sagaId }, data });
      return null;
    }
    try {
      const res = await prisma.gameSaga.updateMany({
        where: { id: sagaId, updatedAt: new Date(expected) },
        data,
      });
      if (res.count === 0) {
        return NextResponse.json({ error: "家庭账刚被回合或其他窗口更新，已刷新，请再点一次", code: "FAMILY_CONFLICT" }, { status: 409 });
      }
      return null;
    } catch {
      return NextResponse.json({ error: "版本时间无效，请刷新后重试", code: "FAMILY_CONFLICT" }, { status: 409 });
    }
  };

  if (action === "settings") {
    if (typeof body.pregnancyDays === "number") family.settings.pregnancyDays = Math.max(30, Math.min(3600, Math.trunc(body.pregnancyDays)));
    if (typeof body.conceptionChance === "number") family.settings.conceptionChance = Math.max(0, Math.min(1, body.conceptionChance));
    if (typeof body.conceptionCheckRounds === "number") family.settings.conceptionCheckRounds = Math.max(1, Math.min(20, Math.trunc(body.conceptionCheckRounds)));
    if (typeof body.autoAgeEnabled === "boolean") family.settings.autoAgeEnabled = body.autoAgeEnabled;
    if (typeof body.autoBirthEnabled === "boolean") family.settings.autoBirthEnabled = body.autoBirthEnabled;
    if (typeof body.autoAvatarEnabled === "boolean") family.settings.autoAvatarEnabled = body.autoAvatarEnabled;
  } else if (action === "nameChild") {
    const childId = String(body.childId || "");
    const name = String(body.name || "").trim();
    const child = family.children.find((c) => c.id === childId);
    if (!child) return NextResponse.json({ error: "找不到这个孩子" }, { status: 404 });
    if (!looksLikePersonName(name)) return NextResponse.json({ error: "这个名字不像人物名，换一个吧" }, { status: 400 });

    const all: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};
    if (all[name] && all[name].name !== child.name) {
      return NextResponse.json({ error: "人物名录里已经有同名角色，换一个名字以免认错人" }, { status: 409 });
    }
    const oldName = child.name;
    const prev = all[name] || (oldName ? all[oldName] : null) || { name };
    all[name] = {
      ...prev,
      name,
      gender: child.sex,
      age: String(child.age),
      role: prev.role || "孩子",
      background: prev.background || `生于第 ${child.birthChapter} 章，是 ${child.parents.join(" 与 ")} 的孩子。`,
      relations: [...(Array.isArray(prev.relations) ? prev.relations : [])],
      family: {
        childId: child.id,
        parents: child.parents,
        birthDay: child.birthDay,
        stage: child.stage,
        avatarKey: familyAvatarName(child.id, child.stage),
      },
      updatedAt: new Date().toISOString(),
    };
    for (const parentName of child.parents) {
      const parent = all[parentName] || { name: parentName };
      const relations = Array.isArray(parent.relations) ? [...parent.relations] : [];
      const idx = relations.findIndex((r: any) => r?.name === name || (oldName && r?.name === oldName));
      const entry = {
        name,
        relation: childRelationFor(parentName, child),
        kind: "kin" as const,
        level: Math.max(Number(relations[idx]?.level || 0), 60),
      };
      if (idx >= 0) relations[idx] = { ...relations[idx], ...entry };
      else relations.push(entry);
      all[parentName] = { ...parent, name: parentName, relations, updatedAt: new Date().toISOString() };
    }
    // 若之前用临时名建过卡，改名时避免留下两张同名同人。
    if (oldName && oldName !== name && all[oldName]) delete all[oldName];
    const named = markChildNamed(family, childId, name, true);
    const nextLedger = { ...ledger, family: named };
    const envelope = writeEnvelope(saga.causality, envelopeSeeds(saga.causality), nextLedger);
    const conflict = await commit({ characterSheets: all, causality: envelope as any });
    if (conflict) return conflict;
    return NextResponse.json({ ok: true, family: named, child: named.children.find((c) => c.id === childId) });
  } else if (action === "recordPregnancy") {
    const parents = parentsOf(body, saga.playAsName || "");
    if (!parents) return NextResponse.json({ error: "写清双亲" }, { status: 400 });
    const sheets = await familyPeopleSheets(saga);
    for (const name of parents) {
      // 手工补记只校验成年；性别组合由下方“必须有母亲”与双修入口共同约束。
      if ((parseAge(sheets[name]?.age) ?? 0) < 18) {
        return NextResponse.json({ error: `${name} 尚未成年，不能记录孕育` }, { status: 400 });
      }
    }
    const mother = parents.find((n) => normalizeGender(sheets[n]?.gender || sheets[n]?.sex) === "女");
    if (!mother) return NextResponse.json({ error: "双亲中需要有一方角色卡性别为女" }, { status: 400 });
    const ext = parseExtensions(saga.sessions[0]?.extensions);
    if (findLink(ext.links, parents[0], parents[1])?.bond !== "lover") {
      return NextResponse.json({ error: "只有已结为道侣的双方才能记录孕育" }, { status: 403 });
    }
    if (saga.sessions[0]?.id) {
      const scene = await loadScene(saga.sessions[0].id);
      // 玩家自己可能不在 present 列表里（该列表不含扮演者），因此玩家方按当前扮演者视为在场。
      const player = saga.playAsName || "";
      const here = (name: string) => name === player || scene.scene.present.includes(name);
      if (!here(parents[0]) || !here(parents[1])) {
        return NextResponse.json({ error: "双亲当前不在同一场景，不能在这里补录孕育" }, { status: 409 });
      }
    }
    if (family.pregnancies.some((p) => p.status === "active" && p.mother === mother)) {
      return NextResponse.json({ error: `${mother} 已有一段尚未结束的孕期` }, { status: 409 });
    }
    const id = `p_${day}_${family.pregnancies.length + 1}`;
    family.pregnancies.push({
      id, mother, parents, conceivedDay: day,
      dueDay: day + family.settings.pregnancyDays,
      status: "active",
    });
    family.events.push({
      id: `preg_${id}`, type: "pregnancy", day, chapter, round,
      text: `${mother} 有孕，预计第 ${day + family.settings.pregnancyDays} 日生产`,
    });
  } else if (action === "recordBirth") {
    const pregnancyId = String(body.pregnancyId || "");
    const pregnancy = family.pregnancies.find((p) => p.id === pregnancyId);
    if (!pregnancy) return NextResponse.json({ error: "找不到这段孕期" }, { status: 404 });
    if (pregnancy.status === "born") return NextResponse.json({ error: "已经出生了" }, { status: 409 });
    const sheets = (saga.characterSheets || {}) as Record<string, any>;
    for (const parentName of pregnancy.parents) {
      if ((parseAge(sheets[parentName]?.age) ?? 0) < 18) {
        return NextResponse.json({ error: `${parentName} 尚未成年，不能记录生育` }, { status: 400 });
      }
    }
    if (day < pregnancy.dueDay) {
      return NextResponse.json({ error: `还没到预产期（第 ${pregnancy.dueDay} 日），不能提前生产；如剧情确有早产，请先调整孕期设置` }, { status: 409 });
    }
    const requestedSex = body.sex === "男" || body.sex === "女" ? body.sex : null;
    const sexSeed = [...pregnancy.id].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);
    const advanced = advanceFamilyTime({
      ledger: family,
      day, chapter, round,
      allowBirth: true,
      sexForChild: () => requestedSex || (sexSeed % 2 === 0 ? "男" : "女"),
    });
    family.children = advanced.family.children;
    family.events = advanced.family.events;
    family.pregnancies = advanced.family.pregnancies;
  } else if (action === "advance") {
    const advanced = advanceFamilyTime({ ledger: family, day, chapter, round });
    const nextLedger = { ...ledger, family: advanced.family };
    const envelope = writeEnvelope(saga.causality, envelopeSeeds(saga.causality), nextLedger);
    const conflict = await commit({ causality: envelope as any });
    if (conflict) return conflict;

    // 年龄变化同步人物卡；不只跨阶段，普通长岁也要更新。
    const changed = advanced.stageChanges;
    const aged = advanced.agedChildren;
    if (aged.length) {
      const fresh = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { characterSheets: true } });
      const all: Record<string, any> = fresh?.characterSheets && typeof fresh.characterSheets === "object"
        ? { ...(fresh.characterSheets as Record<string, any>) } : {};
      for (const child of aged) {
        if (!child.name || !all[child.name]) continue;
        all[child.name] = {
          ...all[child.name],
          age: String(child.age),
          family: { ...(all[child.name].family || {}), stage: child.stage, age: child.age },
        };
      }
      await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: all } });
    }
    return NextResponse.json({ ok: true, family: advanced.family, births: advanced.births, stageChanges: changed, discoveries: advanced.discoveries });
  } else {
    return NextResponse.json({ error: `未知操作：${action}` }, { status: 400 });
  }

  const nextLedger = { ...ledger, family };
  const envelope = writeEnvelope(saga.causality, envelopeSeeds(saga.causality), nextLedger);
  const conflict = await commit({ causality: envelope as any });
  if (conflict) return conflict;
  return NextResponse.json({ ok: true, family });
}

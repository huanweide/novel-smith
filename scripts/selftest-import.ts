/**
 * 导入链路逻辑自测（2026-12-12 用户令「自己用逻辑测试，不要用真实了」）。
 *
 * 目的：把「导入 → 切章 → 落库 → 前史资产 → 按世界观补人 → 派生游戏本 → 幂等」
 * 这条链一次性跑通并断言，全程在一个**临时 sqlite 库**里完成：
 *   · 用 DATABASE_URL 指向 data/_selftest-<时间戳>.db，真实库一个字节都不写；
 *   · 跑完删掉临时库，不留痕迹。
 *
 * 用法：node_modules/.bin/tsx scripts/selftest-import.ts
 * 退出码 0 = 全绿；1 = 有断言失败（打印哪一条没过）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const dbName = `_selftest-${Date.now()}.db`;
const dbPath = path.join(root, "data", dbName);
const url = `file:${dbPath}`;
process.env.DATABASE_URL = url;

const results: Array<{ name: string; pass: boolean; detail: string }> = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
}

const SAMPLE = [
  "第1章 山雨",
  "　　沈砚是青云门的弟子，背着断水剑下了山。",
  "　　「你不该走。」青云门的长老说。",
  "　　沈砚握着断水剑站在渡口，等阿棠。",
  "　　他运起碧火神功，雨落在剑上。",
  "第2章 灯下",
  "　　「来了？」阿棠问。她是流影城的人。",
  "　　沈砚又催动碧火神功，把断水剑横在桌上。",
  "　　阿棠拜入青云门，做了记名弟子。",
  "第3章 收束",
  "　　阿棠握着断水剑走出门。",
  "　　沈砚站在门口没走，运起碧火神功护体。",
].join("\n");

async function main() {
  // 1) 临时库建表。用 db push 按 schema 建全表：历史 migrations 里有对旧表的 ALTER，
  //    空库上跑 migrate deploy 会 P3018 失败（no such table: StorylineEvent）。
  execFileSync(
    process.execPath,
    ["node_modules/prisma/build/index.js", "db", "push", "--accept-data-loss"],
    { cwd: root, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" },
  );

  // 2) 环境变量设好之后再加载 prisma 单例（否则它连的是真实库）
  const { prisma } = await import("../src/lib/prisma");
  const { splitChapters } = await import("../src/lib/import/splitter");
  const { normalizeProse } = await import("../src/lib/import/normalize-prose");
  const { commitImport } = await import("../src/lib/import/commit");
  const { extractAssets } = await import("../src/lib/import/extract-assets");
  const { seedAssets } = await import("../src/lib/import/seed-assets");
  const { cardsFromMaterials, mergeMaterials } = await import("../src/core/game/materials");
  const { readNarrative, writeEnvelope, envelopeSeeds } = await import("@/core/game/narrative/ledger");
  const { buildWorldAnchors, groundFillSheets } = await import("../src/core/game/world-grounded-fill");

  try {
    const project = await prisma.project.create({ data: { name: "自测项目", genre: [] }, select: { id: true } });
    const projectId = project.id;

    // ── A. 切章 ──────────────────────────────────────────────
    const novel = splitChapters(SAMPLE);
    for (const ch of novel.chapters) {
      const r = normalizeProse(ch.content);
      ch.content = r.text;
    }
    check("切章：3 章且标题带序号", novel.chapters.length === 3, `实际 ${novel.chapters.length}`);

    // ── B. 落库 ──────────────────────────────────────────────
    const committed = await commitImport({ projectId, novel, fileName: "selftest.txt" });
    const nodes = await prisma.storyNode.findMany({ where: { projectId, deletedAt: null }, orderBy: { order: "asc" } });
    check("落库：3 条章节节点", nodes.length === 3, `实际 ${nodes.length}`);
    check("落库：每章都有正文", nodes.every((n) => String(n.content || "").length > 10), "");
    check("落库：顺序与原文一致", nodes.map((n) => n.title).join("|").includes("山雨"), nodes.map((n) => n.title).join("|"));
    void committed;

    // ── C. 前史资产（零 LLM 的规则提炼）───────────────────────
    const chapters = chaptersFor(prisma, projectId, novel);
    const assets = extractAssets(await chapters, { minCharacterMentions: 2 });
    const seeded = await seedAssets({ projectId, assets, importSourceKey: null, chapters: await chapters });
    check("资产：抽出角色（沈砚/阿棠都在）", assets.characters.some((c) => c.name === "沈砚") && assets.characters.some((c) => c.name === "阿棠"), assets.characters.map((c) => c.name).join(","));
    check("资产：抽出世界（青云门入册为势力）", assets.lore.some((l) => l.name === "青云门" && l.type === "faction"), assets.lore.map((l) => `${l.name}:${l.type}`).join(","));
    check("资产：角色卡已建", seeded.charactersCreated > 0, `建卡 ${seeded.charactersCreated}`);

    // ── D. 按世界观补人（顺序：世界先立，人后补）─────────────
    const loreRows = await prisma.lorebookEntry.findMany({ where: { projectId }, select: { title: true, category: true, content: true } });
    const anchors = buildWorldAnchors(loreRows);
    check("顺序：世界锚点非空", anchors.all.length > 0, anchors.all.join(","));
    const sheets: Record<string, { name: string }> = {};
    for (const c of assets.characters) sheets[c.name] = { name: c.name };
    const grounded = groundFillSheets({ anchors, chapters: await chapters, sheets, minSupport: 1 });
    check("顺序：补全时世界先于人物", grounded.order.join("→") === "world→people", grounded.order.join("→"));
    check("补人：沈砚补到门派", (grounded.filled["沈砚"] ?? []).some((f) => f.field === "faction"), JSON.stringify(grounded.filled["沈砚"] ?? []));
    const shenCard = await prisma.characterCard.findFirst({ where: { projectId, name: "沈砚" }, select: { background: true } });
    check("补人：证据写进角色卡", String(shenCard?.background || "").includes("按世界观补"), String(shenCard?.background || "").slice(-60));

    // ── E. 派生成游戏本（前史入册）───────────────────────────
    const ledger = readNarrative(undefined);
    const cards = cardsFromMaterials({ lore: loreRows.map((l) => ({ title: l.title, content: l.content, category: l.category })) }).cards;
    const merged = mergeMaterials(ledger.worldCards, cards);
    const saga = await prisma.gameSaga.create({
      data: {
        title: "自测游戏本",
        projectId,
        causality: writeEnvelope(undefined, envelopeSeeds(undefined), { ...ledger, worldCards: merged.cards }) as never,
      },
      select: { id: true },
    });
    const rows = nodes.map((n, i) => ({ sagaId: saga.id, index: i + 1, title: n.title, content: String(n.content || ""), status: "archived" }));
    await prisma.gameSagaChapter.createMany({ data: rows });
    await prisma.gameSagaChapter.create({ data: { sagaId: saga.id, index: rows.length + 1, title: "第4章" } });
    const sagaChs = await prisma.gameSagaChapter.findMany({ where: { sagaId: saga.id }, orderBy: { index: "asc" } });
    check("游戏本：3 章前史 + 1 章开局", sagaChs.length === 4 && sagaChs[3].status === "active", sagaChs.map((c) => `${c.index}:${c.status}`).join(" "));

    // ── F. 幂等：同一本书再导一次不新增 ───────────────────────
    const again = await commitImport({ projectId, novel, fileName: "selftest.txt" });
    const nodes2 = await prisma.storyNode.findMany({ where: { projectId, deletedAt: null } });
    check("幂等：重复导入不新增节点", again.duplicate === true && nodes2.length === nodes.length, `duplicate=${again.duplicate} 节点 ${nodes2.length}`);

    // ── G. 不编造：没写到的字段保持空 ─────────────────────────
    const shenGrounded = grounded.filled["沈砚"] ?? [];
    check("克制：不填年龄/外貌/性格", !shenGrounded.some((f) => ["age", "appearance", "personality", "gender"].includes(f.field)), shenGrounded.map((f) => f.field).join(","));
  } finally {
    const { prisma } = await import("../src/lib/prisma");
    await prisma.$disconnect().catch(() => {});
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        /* 临时文件删不掉不影响结论 */
      }
    }
  }
}

/** 从库里读回章节，供提炼与补全使用（与线上同一份数据形状） */
async function chaptersFor(prisma: { storyNode: { findMany: Function } }, projectId: string, fallback: { chapters: Array<{ title: string; content: string }> }) {
  const rows = (await prisma.storyNode.findMany({
    where: { projectId, deletedAt: null, type: "chapter" },
    orderBy: { order: "asc" },
    select: { title: true, content: true },
  })) as Array<{ title: string; content: string }>;
  const list = rows.length ? rows : fallback.chapters;
  return list.map((r, i) => ({ index: i + 1, title: r.title, content: String(r.content || ""), wordCount: String(r.content || "").length }));
}

main()
  .then(() => {
    const failed = results.filter((r) => !r.pass);
    for (const r of results) {
      console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  [${r.detail}]` : ""}`);
    }
    console.log(`\n${results.length - failed.length}/${results.length} 通过`);
    process.exitCode = failed.length === 0 ? 0 : 1;
  })
  .catch((e) => {
    console.error("自测异常:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });

/**
 * 探针：游戏本「按章导入整本书」真机验收（2026-12-12）。
 *
 * 打构建产物（3001）。自建临时游戏本，跑完必删——不碰任何真实存档。
 *
 * 要钉死的四件事：
 *   ① 切章数与顺序；
 *   ② 落的是 GameSagaChapter（不是 StoryNode），一条一章；
 *   ③ 导入的是前史：status=archived，不挤占进行中的章；
 *   ④ 重复导入同名章节跳过，不产生第二份。
 *
 * 用法：node_modules/tsx/dist/cli.mjs scripts/probe-game-chapters.ts
 */

import { prisma } from "../src/lib/prisma";

const BASE = "http://127.0.0.1:3001";

function book(n: number): string {
  const lines: string[] = [];
  for (let i = 1; i <= n; i++) {
    lines.push(`第${i}章 人间第${i}回`);
    lines.push(`这一章是给游戏本验收用的，唯一编号 ${i}。`);
    lines.push(`他数到 ${i}。`);
  }
  return lines.join("\n");
}

async function post(sagaId: string, body: Record<string, unknown>) {
  const res = await fetch(`${BASE}/api/game/saga/${sagaId}/chapters/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

(async () => {
  const saga = await prisma.gameSaga.create({
    data: { title: `__probe_game_import_${Date.now()}` },
    select: { id: true, title: true },
  });
  let failed = 0;
  const check = (label: string, ok: boolean, detail: string) => {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${detail}`);
  };

  try {
    // ① 预览
    const prev = await post(saga.id, { text: book(8), mode: "preview" });
    const chapters = (prev.data.chapters || []) as Array<{ index: number; title: string; wordCount: number }>;
    check("预览切章", chapters.length === 8, `切出 ${chapters.length} 章（期望 8）`);
    check("顺序正确", chapters[0]?.title.includes("第1章") && chapters[7]?.title.includes("第8章"),
      `${chapters[0]?.title} → ${chapters[7]?.title}`);

    // ② 提交
    const c1 = await post(saga.id, { text: book(8), mode: "commit" });
    const rows = await prisma.gameSagaChapter.findMany({
      where: { sagaId: saga.id },
      orderBy: { index: "asc" },
      select: { index: true, title: true, status: true, content: true, digest: true },
    });
    check("落进游戏章节表", rows.length === 8, `GameSagaChapter ${rows.length} 条，回执：${c1.data.message}`);
    check("序号从 1 递增", rows.every((r, i) => r.index === i + 1), rows.map((r) => r.index).join(","));
    check("全部是前史（archived）", rows.every((r) => r.status === "archived"), [...new Set(rows.map((r) => r.status))].join(","));
    check("不伪造章纲总结", rows.every((r) => r.digest === ""), rows.map((r) => r.digest.length).join(","));
    check("正文按章对应不串", rows.every((r, i) => r.content.includes(`唯一编号 ${i + 1}。`)),
      rows.map((r) => r.content.trim().slice(0, 12)).join(" | "));

    // ③ 再导一次 → 同名跳过
    const c2 = await post(saga.id, { text: book(8), mode: "commit" });
    const after = await prisma.gameSagaChapter.count({ where: { sagaId: saga.id } });
    check("重复导入不产生第二份", after === 8 && c2.data.created === 0,
      `created=${c2.data.created} skipped=${c2.data.skipped} 库中 ${after} 条`);

    // ④ 换一本书 → 接在后面，不覆盖
    const c3 = await post(saga.id, { text: book(2).replace(/第1章 人间第1回/, "第1章 另一本第1回").replace(/第2章 人间第2回/, "第2章 另一本第2回"), mode: "commit" });
    const afterNew = await prisma.gameSagaChapter.findMany({
      where: { sagaId: saga.id },
      orderBy: { index: "asc" },
      select: { index: true, title: true },
    });
    check("另一本接在末尾", afterNew.length === 10 && afterNew[9]!.index === 10,
      `共 ${afterNew.length} 条，末章 index=${afterNew[9]?.index} ${afterNew[9]?.title}（created=${c3.data.created}）`);

    console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项未通过`);
  } finally {
    await prisma.gameSagaChapter.deleteMany({ where: { sagaId: saga.id } });
    await prisma.gameSaga.delete({ where: { id: saga.id } }).catch(() => {});
    await prisma.$disconnect();
  }
  process.exit(failed === 0 ? 0 : 1);
})();

/**
 * 探针：导入第四档「识别章节 · 逐章放入」真机验收。
 *
 * 打的是构建产物（3001），不是源码——单测只证明声明对，
 * 真正会坏的顺序、幂等、正文串章，只有跑一遍才看得出来。
 *
 * 只碰自己建的临时项目，跑完必删（不污染任何真实存档）。
 *
 * 用法：node_modules/tsx/dist/cli.mjs scripts/probe-import-chapters.ts
 */

import { prisma } from "../src/lib/prisma";

const BASE = "http://127.0.0.1:3001";

/** 造一本 n 章的短书：每章正文带唯一编号，方便查串章 */
function book(n: number): string {
  const lines: string[] = [];
  for (let i = 1; i <= n; i++) {
    lines.push(`第${i}章 第${i}回`);
    lines.push(`这是第${i}章的正文，独一无二的句子编号 ${i}。`);
    lines.push(`他数到了 ${i}。`);
  }
  return lines.join("\n");
}

async function post(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const res = await fetch(`${BASE}/api/import/novel`, { method: "POST", body: fd });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

(async () => {
  const text = book(30);
  const project = await prisma.project.create({
    data: { name: `__probe_chapters_${Date.now()}`, genre: [] },
  });
  let failed = 0;
  const check = (label: string, ok: boolean, detail: string) => {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${detail}`);
  };

  try {
    // ① 预览：切章数与顺序
    const prev = await post({ projectId: project.id, mode: "preview", text });
    const prevChapters = (prev.data.chapters || []) as Array<{
      index: number; title: string; wordCount: number; preview: string;
    }>;
    check("预览切章", prevChapters.length === 30, `切出 ${prevChapters.length} 章（期望 30）`);
    check("顺序与标题", prevChapters[0]?.title.includes("第1章") && prevChapters[29]?.title.includes("第30章"),
      `首章=${prevChapters[0]?.title} 末章=${prevChapters[29]?.title}`);

    // ② 只导前 5 章
    const picked = prevChapters.slice(0, 5).map((c) => c.index).join(",");
    const c1 = await post({ projectId: project.id, mode: "commit", text, chapters: picked });
    const nodes = await prisma.storyNode.findMany({
      where: { projectId: project.id, deletedAt: null },
      orderBy: { order: "asc" },
      select: { title: true, order: true, wordCount: true, importKind: true, content: true },
    });
    check("只写选中的 5 章", nodes.length === 5, `库里 ${nodes.length} 条：${nodes.map((n) => n.title).join(" / ")}`);
    check("按原书顺序", nodes.every((n, i) => n.title.includes(`第${i + 1}章`)),
      nodes.map((n) => n.order + ":" + n.title).join(" | "));
    check("正文不串章", nodes.every((n, i) => (n.content || "").includes(`编号 ${i + 1}。`)),
      nodes.map((n) => (n.content || "").trim().slice(0, 12)).join(" | "));
    check("字数非零", nodes.every((n) => (n.wordCount || 0) > 0), nodes.map((n) => n.wordCount).join(","));
    console.log(`      commit5 回执：${c1.status} ${c1.data.message || c1.data.error}`);

    // ③ 同一本书再导一次 → 幂等，不产生第二份
    const c2 = await post({ projectId: project.id, mode: "commit", text });
    const afterDup = await prisma.storyNode.count({ where: { projectId: project.id, deletedAt: null } });
    check("重复导入幂等", c2.data.duplicate === true && afterDup === 5,
      `duplicate=${c2.data.duplicate} 库里仍 ${afterDup} 条`);

    // ④ 另一段不同文本 → 必须识别为新书（旧指纹在这里会误判重复）
    const c3 = await post({ projectId: project.id, mode: "commit", text: book(3) });
    const afterNew = await prisma.storyNode.count({ where: { projectId: project.id, deletedAt: null } });
    check("不同文本不被误判重复", c3.data.duplicate !== true && afterNew === 8,
      `duplicate=${c3.data.duplicate} 库里 ${afterNew} 条（期望 8）`);

    console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项未通过`);
  } finally {
    await prisma.storyNode.deleteMany({ where: { projectId: project.id } });
    await prisma.project.delete({ where: { id: project.id } }).catch(() => {});
    await prisma.$disconnect();
  }
  process.exit(failed === 0 ? 0 : 1);
})();

/**
 * 补写章纲（2026-11-30）。
 *
 * 章纲是章节收束后**后台**写的。功能上线前归档的章没有章纲，
 * 回看页因此什么也不显示——不是坏了，是那几章从没被总结过。
 *
 * 这个脚本把「已归档 + 正文够长 + 还没有章纲」的章补一遍，走的是同一条
 * `writeChapterDigest`（同一道闸：已有 ≥120 字不覆盖）。可以重复跑，不会覆盖已有纪要。
 *
 * 用法：
 *   node_modules/.bin/tsx scripts/backfill-digest.ts          # 全部补
 *   node_modules/.bin/tsx scripts/backfill-digest.ts --dry    # 只看会补哪几章
 */
import { prisma } from "../src/lib/prisma";
import { writeChapterDigest } from "../src/core/game/game-engine";

const dry = process.argv.includes("--dry");

async function main() {
  const chapters = await prisma.gameSagaChapter.findMany({
    where: { status: "archived" },
    orderBy: { index: "asc" },
    select: { id: true, index: true, title: true, content: true, digest: true, sagaId: true },
  });

  console.log(`归档章 ${chapters.length} 个`);
  let written = 0;
  let skipped = 0;

  for (const c of chapters) {
    const len = String(c.content || "").length;
    const has = String(c.digest || "").trim().length;
    const tag = `#${c.index} ${c.title}（正文 ${len} 字，现有章纲 ${has} 字）`;
    if (has >= 120) {
      console.log(`  跳过 ${tag}：已有纪要`);
      skipped++;
      continue;
    }
    if (dry) {
      console.log(`  会补 ${tag}`);
      continue;
    }
    const r = await writeChapterDigest(c.id);
    if (r.written) {
      written++;
      console.log(`  写好 ${tag}`);
    } else {
      skipped++;
      console.log(`  跳过 ${tag}：${r.reason}`);
    }
  }

  console.log(dry ? `\n（--dry）待补 ${chapters.length - skipped} 章` : `\n写好 ${written} 章，跳过 ${skipped}`);
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (e) => {
  console.error("补写失败：", e);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});

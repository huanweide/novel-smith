/**
 * 记忆分层真机验证（2026-11-30 晚）。
 *
 * 走**真实链路**（`writeChapterDigest`），因为要验的正是那条链：
 *   表里已记（knownState）→ 章纲提示词 → 生成 → 压缩 → 落库
 *
 * 做法：备份原章纲 → 清空 → 真跑一次 → 打印 → **恢复原值**（不留痕）。
 * 想保留新生成的那版就加 --keep。
 *
 * 用法：
 *   tsx scripts/verify-memory.ts          # 验完恢复原章纲
 *   tsx scripts/verify-memory.ts --keep   # 验完保留新生成的
 */
import { prisma } from "@/lib/prisma";
import { writeChapterDigest } from "@/core/game/game-engine";
import { digestMemorySection, splitOpenThreads } from "@/core/game/narrative/digest";

const SAGA_SUFFIX = "larot8";
const KEEP = process.argv.includes("--keep");

/** 表里已经记了的典型说法——出现这些就是在复述状态 */
const STATE_PHRASES = ["买下", "设卡", "断成两截", "二十文", "掏出", "收进"];

async function main() {
  const ch = await prisma.gameSagaChapter.findFirst({
    where: { sagaId: { endsWith: SAGA_SUFFIX }, content: { not: "" } },
    select: { id: true, index: true, title: true, content: true, digest: true },
  });
  if (!ch) {
    console.log("没有找到带正文的章");
    return;
  }

  console.log(`=== 第 ${ch.index} 章《${ch.title}》正文 ${ch.content.length} 字，原章纲 ${ch.digest.length} 字 ===\n`);

  // 备份 → 清空 → 真跑
  await prisma.gameSagaChapter.update({ where: { id: ch.id }, data: { digest: "" } });
  const r = await writeChapterDigest(ch.id);
  const after = await prisma.gameSagaChapter.findUnique({ where: { id: ch.id }, select: { digest: true } });
  const fresh = after?.digest || "";

  console.log(`--- 真实链路跑出来的章纲（${fresh.length} 字，${JSON.stringify(r)}）---`);
  console.log(fresh || "（没写出来）");

  const hits = STATE_PHRASES.filter((p) => fresh.includes(p));
  console.log(`\n复述状态的疑似说法：${hits.length ? hits.join("、") : "无 ✓"}`);

  const { threads } = splitOpenThreads(fresh);
  console.log(`未结的账 ${threads.length} 条${threads.length ? "：" + threads.join("；") : ""}`);

  // 恢复
  if (!KEEP) {
    await prisma.gameSagaChapter.update({ where: { id: ch.id }, data: { digest: ch.digest } });
    console.log(`\n已恢复原章纲（${ch.digest.length} 字）。想保留新版加 --keep。`);
  }

  /**
   * 注入体积：四十章存档。
   * 重构前是「6000 字预算，装到哪算哪，装不下静默丢」。
   */
  const many = Array.from({ length: 40 }, (_, i) => ({
    index: i + 1,
    title: `第${i + 1}章`,
    digest:
      `第${i + 1}章：沈观澜与照夜刀、老黄之间的事继续，他做了一个决定，也留下一个疑问。` +
      `**留下的线**：第${i + 1}章埋的那件事还没兑现。`,
  }));
  const noKey = digestMemorySection(many);
  const withKey = digestMemorySection(many, { names: ["沈观澜", "照夜刀", "老黄", "临江渡"] });
  console.log(`\n=== 四十章存档的注入体积 ===`);
  console.log(`不检索：${noKey.length} 字`);
  console.log(`按名字检索：${withKey.length} 字`);
  console.log(`重构前（6000 字预算）：约 6000 字`);

  await prisma.$disconnect();
}

main();

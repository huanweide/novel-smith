/**
 * 压缩已有章纲（2026-11-30）。
 *
 * 用户口径：「压缩章纲，保住有用的记忆信息即可」。
 *
 * 为什么要有这个脚本：引擎里的压缩只对**新写的**章纲生效，
 * 已经落库的那些（第 1 章 780 字）不会自己变短。这里一次压完。
 *
 * 两条铁律，代码里都落下来了：
 *   ① **先备份再动手**，文件名带时分秒——只写日期的备份，同一天跑第二次就被整份覆盖；
 *   ② **不许静默丢内容**——压缩版必须过 `canAcceptCompact`：
 *      原版出现过的专名一个都不能少；三次都不行就保留原版（宁可长，不许悄悄删）。
 *
 * 用法：
 *   tsx scripts/compact-digests.ts            # 空跑，只打印前后对比
 *   tsx scripts/compact-digests.ts --write    # 真写库（先自动备份）
 *   tsx scripts/compact-digests.ts --all      # 连没超长的也压（默认只压超 380 字的）
 */
import { prisma } from "@/lib/prisma";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import { readNarrative } from "../src/core/game/narrative/ledger";
import {
  buildCompactPrompt,
  canAcceptCompact,
  cleanDigest,
  pickCompact,
  DIGEST_SOFT_MAX,
  DIGEST_COMPACT_TARGET,
} from "../src/core/game/narrative/digest";

const WRITE = process.argv.includes("--write");
const ALL = process.argv.includes("--all");

/** 不合格的原因，回给模型看的话 */
const WHY: Record<string, string> = {
  no_gain: "比原版只短了不到两成，等于没压",
  too_long: "字数还超上限，写成了正文的缩短版",
  lost_names: "把专名换成了「某人」「船家」这类泛称",
  narrative: "还是正文的口气（满篇「你」），要写成台账：谁 · 做了什么 · 结果",
  too_short: "砍得太狠，事情本身都删没了",
  empty: "没有输出",
};

async function main() {
  const rows = await prisma.gameSagaChapter.findMany({
    where: { digest: { not: "" } },
    orderBy: [{ sagaId: "asc" }, { index: "asc" }],
    select: { id: true, sagaId: true, index: true, title: true, digest: true },
  });

  // --all 只是「连没超长的也压」，过滤在这里做
  const targets = rows.filter((r) => (ALL ? true : String(r.digest).length > DIGEST_SOFT_MAX));
  console.log(`有章纲 ${rows.length} 章，需要压缩 ${targets.length} 章${WRITE ? "" : "（空跑）"}`);
  if (!targets.length) {
    await prisma.$disconnect();
    return;
  }

  const config = await getEffectiveConfig();
  const client = createLLMClient(config);

  /**
   * 备份：原版一字不改地落盘，回滚就靠它。
   *
   * 文件名带时分秒（2026-11-30 踩到）：原来只用日期，同一天跑第二次
   * 就把上一轮的备份**整份覆盖**掉了——第一次压的两章原版再也找不回来。
   * 只写日期不写时间的备份文件，等于没有备份。
   */
  const now = new Date();
  const stamp = now.toISOString().slice(0, 10);
  const hhmmss = now.toTimeString().slice(0, 8).replace(/:/g, "");
  const backupPath = join(process.cwd(), "PROCESS", `digest-backup-${stamp}-${hhmmss}.md`);
  const backupLines: string[] = [
    `# 章纲备份 ${stamp} ${hhmmss}`,
    "",
    "压缩前的原版，用于回滚。每条对应 `GameSagaChapter.digest`。",
    "",
  ];
  for (const r of targets) {
    backupLines.push(`## ${r.sagaId} · 第 ${r.index} 章 · ${r.title}（${r.digest.length} 字）`, "", r.digest, "");
  }
  // 先备份，再动手：中途崩了也回得去
  mkdirSync(join(process.cwd(), "PROCESS"), { recursive: true });
  writeFileSync(backupPath, backupLines.join("\n"), "utf8");
  console.log(`备份：${backupPath}`);

  let ok = 0;
  let kept = 0;

  for (const r of targets) {
    const sess = await prisma.gameSession.findFirst({
      where: { sagaChapterId: r.id },
      orderBy: { createdAt: "desc" },
      select: { extensions: true },
    });
    const known = readNarrative(sess?.extensions).worldCards
      .map((c) => String(c?.title || "").trim())
      .filter((t) => t.length >= 2 && t.length <= 12)
      .slice(0, 60);

    const chat = async (keep: string[], reject?: { length: number; reason: string }, temp = 0.2) => {
      const ans = await (client as any)
        .chat({
          model: config.writerModel,
          messages: [
            {
              role: "system",
              content: buildCompactPrompt({ digest: r.digest, keep, target: DIGEST_COMPACT_TARGET, reject }),
            },
            { role: "user", content: "压缩这份纪要。" },
          ],
          temperature: temp,
          maxTokens: 600,
          role: "writer",
        })
        .catch(() => null);
      return cleanDigest(typeof ans?.content === "string" ? ans.content : "");
    };

    /**
     * 最多试三次。
     *
     * 真机：同一个提示词，一章压到 128 字、另一章只压到 744 字——模型对字数没概念。
     * 单次定生死会让「明明能压」的章白白保留原版。每次把上一版的问题告诉它，
     * 它才有个具体的东西要超过。
     */
    const attempts: string[] = [];
    let reject: { length: number; reason: string } | undefined;
    let keep = known;
    for (let attempt = 1; attempt <= 4; attempt++) {
      // 温度随尝试往上抬：同一段话，0.2 时它认定"压不下去"，0.4 时常就敢删了。
      // 真机：同一章一次压到 202 字、另一次只到 418——不是能力问题，是采样运气。
      const t = await chat(keep, reject, 0.2 + (attempt - 1) * 0.13);
      attempts.push(t);
      const v = canAcceptCompact({ original: r.digest, compacted: t, names: known });
      console.log(`   第 ${attempt} 次：${t.length} 字 → ${v.ok ? "收" : `不收（${v.why}）`}`);
      if (v.ok) break;
      reject = { length: t.length, reason: WHY[v.why || "empty"] || "不合格" };
      // 丢了名字就把它塞回「必须出现」清单
      keep = Array.from(new Set([...(v.missing || []), ...known])).slice(0, 40);
    }

    /**
     * 三次都没完全达标时还有一档：专名全在、且确实压短三成的最短那版。
     * 780 字那种信息密度极高的章，硬压到 380 就得删事——压到 460 也是压了四成。
     */
    const picked = pickCompact(attempts, r.digest, known);
    const compacted = picked.text;

    console.log(`\n—— 第 ${r.index} 章《${r.title}》 ${r.digest.length} → ${compacted.length} 字`);
    if (picked.why !== "accepted" && picked.why !== "partial") {
      console.log(`   ✗ 不收（${picked.why}）→ 保留原版`);
      kept++;
      continue;
    }
    console.log(`   ${picked.why === "partial" ? "✓ 次优收（专名全在，压短三成以上）" : "✓ 收（专名全在）"}`);
    console.log(`   ${compacted}`);

    if (WRITE) {
      await prisma.gameSagaChapter.update({ where: { id: r.id }, data: { digest: compacted } });
    }
    ok++;
  }

  console.log(`\n压短 ${ok} 章，保留原版 ${kept} 章${WRITE ? "，已写库" : "（空跑，加 --write 才写）"}`);
  await prisma.$disconnect();
}

main();

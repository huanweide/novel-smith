/**
 * 单点复现：combat 回合 0.0s 就挂（2026-11-30 真跑抓到）。
 *
 * HTTP 那条路把异常收敛成「服务器内部错误」，看不到堆栈。
 * 这里直接调 `processGameTurn`，让异常原样抛出来。
 *
 * 用法：node_modules/.bin tsx scripts/probe-combat.ts
 */
import { prisma } from "@/lib/prisma";
import { processGameStart, processGameTurn } from "@/core/game/game-engine";
import { readNarrative, writeEnvelope, emptyLedger } from "@/core/game/narrative/ledger";

const CARDS = [
  {
    id: "wc_geo_linjiang",
    title: "临江渡",
    category: "geography",
    keys: ["临江渡", "渡口"],
    content: "临江边最大的渡口，白日商船不断，入夜封渡。",
    reviewStatus: "approved",
  },
  {
    id: "wc_geo_yucheng",
    title: "虞城",
    category: "geography",
    keys: ["虞城"],
    content: "临江往北三十里的县城。",
    reviewStatus: "approved",
  },
  {
    id: "wc_fac_zhenwu",
    title: "镇武司",
    category: "faction",
    keys: ["镇武司", "巡丁"],
    content: "【类型】缉捕衙门\n【处境】在渡口设卡",
    reviewStatus: "approved",
  },
];

async function main() {
  const saga = await prisma.gameSaga.create({
    data: {
      title: `探针本-${Date.now().toString().slice(-6)}`,
      projectId: null,
      playAsName: "沈观澜",
      sourceSnapshot: JSON.stringify({
        bookName: "探针本",
        synopsis: "三垣江湖：镇武司在各渡口设卡。主角沈观澜是失了官的旧捕头。",
        characters: [{ name: "沈观澜", role: "主角", currentStatus: "alive" }],
      }),
      causality: writeEnvelope(null, [], { ...emptyLedger(), worldCards: CARDS as any }) as any,
    },
  });
  const chapter = await prisma.gameSagaChapter.create({
    data: { sagaId: saga.id, index: 1, title: "第一章" },
  });
  console.log(`saga=${saga.id} chapter=${chapter.id}`);

  let sessionId = "";
  for await (const ev of processGameStart({ sagaId: saga.id, sagaChapterId: chapter.id, concept: "我从临江渡的渡口下船。" })) {
    if (ev.type === "error") throw new Error("开局失败：" + ev.error);
    if (ev.sessionId) sessionId = ev.sessionId;
  }
  console.log("sessionId=", sessionId);

  // 先走一轮普通行动，把场面推起来
  for await (const ev of processGameTurn({ sessionId, actionType: "observe", actionText: "我看看渡口的情形。" })) {
    if (ev.type === "error") console.log("observe 报错：", ev.error);
  }
  console.log("observe 完成");

  // 这一条就是真跑里连续挂两次的那句
  try {
    for await (const ev of processGameTurn({
      sessionId,
      actionType: "combat",
      actionText: "渡口的巡丁要夺我的刀，我把刀横在身前，跟他们动手。",
    })) {
      if (ev.type === "error") console.log("combat 错误事件：", JSON.stringify(ev));
    }
    console.log("combat 完成（没抛异常）");
  } catch (e: any) {
    console.log("\n✗ combat 抛异常：");
    console.log(e?.stack || e);
  }

  const led = readNarrative((await prisma.gameSaga.findUnique({ where: { id: saga.id } }))?.causality);
  console.log(`\n世界卡 ${led.worldCards.length} 张；round=${(await prisma.gameSession.findUnique({ where: { id: sessionId } }))?.currentRound}`);
  await prisma.gameSaga.delete({ where: { id: saga.id } });
  console.log("探针本已删");
}

main()
  .catch((e) => {
    console.error("主流程失败：", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

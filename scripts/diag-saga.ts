/**
 * 诊断：把一局游戏本的库内真实状态摊开（2026-11-30 压力测试配套）。
 *
 * 不看接口回执，只看库里到底落了什么——「回执说变了、库里没变」才是真 bug。
 *
 * 用法：node_modules/.bin tsx scripts/diag-saga.ts [sagaId]
 *   不给 id 就取最新的一个「压力测试本」。
 */
import { prisma } from "@/lib/prisma";
import { readNarrative } from "@/core/game/narrative/ledger";

async function main() {
  const arg = process.argv[2];
  const saga = arg
    ? await prisma.gameSaga.findUnique({ where: { id: arg } })
    : await prisma.gameSaga.findFirst({ where: { title: { startsWith: "压力测试本" } }, orderBy: { createdAt: "desc" } });
  if (!saga) {
    console.log("没有游戏本");
    return;
  }
  console.log(`saga=${saga.id}  ${saga.title}  playAs=${(saga as any).playAsName}`);
  const led = readNarrative(saga.causality);
  console.log(`\n── 世界卡 ${led.worldCards?.length ?? 0} 张 ──`);
  for (const c of led.worldCards || []) {
    console.log(`  [${c.category}] ${c.title}  卡片id=${c.id} review=${c.reviewStatus ?? "-"}`);
  }
  console.log(`\n── 人物表 ──`);
  const sheets: any = (saga.characterSheets as any) || {};
  for (const [k, v] of Object.entries<any>(sheets)) {
    console.log(`  ${k}: ${JSON.stringify({ dead: v?.dead, status: v?.status, aliases: v?.aliases, deeds: v?.deeds?.length })}`);
  }

  const sessions = await prisma.gameSession.findMany({
    where: { sagaId: saga.id },
    orderBy: { createdAt: "asc" },
  });
  for (const s of sessions) {
    console.log(`\n══ 会话 ${s.id}  round=${s.currentRound} words=${s.totalWords} ══`);
    const states = await prisma.gameState.findMany({ where: { sessionId: s.id }, orderBy: { round: "asc" } });
    for (const st of states) {
      const items = (st.items as any[]) || [];
      const ents = (st.entities as any[]) || [];
      console.log(
        `  R${st.round} 行动「${(st.playerAction || "").slice(0, 24)}」 物品${items.length} 实体${ents.length} 字${st.wordCount}`
      );
      if (items.length) console.log(`      背包：${items.map((i: any) => `${i.name}×${i.qty ?? 1}`).join("、")}`);
      if (ents.length) console.log(`      实体：${ents.map((e: any) => `${e.name}(${e.type})`).join("、")}`);
    }
    const ext: any = (s.extensions as any) || {};
    console.log(`  扩展态键：${Object.keys(ext).join(",")}`);
    console.log(`  places：${JSON.stringify(ext.places)?.slice(0, 400)}`);
    console.log(`  overflow：${JSON.stringify(ext.overflow)?.slice(0, 400)}`);
    console.log(`  worldLog 末条：${JSON.stringify((ext.worldLog || []).slice(-2)).slice(0, 300)}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

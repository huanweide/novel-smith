/**
 * 只读验证：正文里点到这些名字，会开哪张卡（2026-11-30）。
 *
 * 为什么不只靠单测：单测用的是我构造的卡，真实账本里的标题/触发词是模型写的，
 * 长什么样只有跑一遍才知道。这个脚本不写库、不调模型，只读账本 + 跑判据。
 *
 * 用法：
 *   node_modules/.bin tsx scripts/verify-cards.ts            # 全库跑一遍
 *   node_modules/.bin tsx scripts/verify-cards.ts <sagaId>   # 指定本
 */
import { prisma } from "@/lib/prisma";
import { resolveClickTarget, matchCardByName } from "@/core/game/card-target";
import { readNarrative } from "@/core/game/narrative/ledger";

/** 正文里真会出现的名字（从世界卡触发词里随机取，外加几个典型） */
function pickProbes(cards: Array<{ title: string; keys?: string[] }>): string[] {
  const fromKeys = cards.flatMap((c) => (Array.isArray(c.keys) ? c.keys : [])).filter((k) => k && k.length >= 2);
  const fromTitles = cards.map((c) => String(c.title || "")).filter(Boolean);
  // 交错取，避免全是触发词或全是标题
  const out: string[] = [];
  const n = Math.max(fromKeys.length, fromTitles.length);
  for (let i = 0; i < n && out.length < 24; i++) {
    if (fromTitles[i]) out.push(fromTitles[i]);
    if (fromKeys[i]) out.push(fromKeys[i]);
  }
  return Array.from(new Set(out)).slice(0, 24);
}

async function main() {
  const argId = process.argv[2];
  const sagas = argId
    ? await prisma.gameSaga.findMany({ where: { id: argId }, select: { id: true, title: true, causality: true } })
    : await prisma.gameSaga.findMany({ select: { id: true, title: true, causality: true } });

  let totalCards = 0;
  for (const s of sagas) {
    const ledger = readNarrative(s.causality);
    const cards = ledger.worldCards || [];
    if (!cards.length) continue;
    totalCards += cards.length;

    console.log(`\n── ${s.title || "未命名"} (${s.id.slice(0, 8)}) · ${cards.length} 张卡 ──`);
    const probes = pickProbes(cards);
    let hit = 0;
    for (const name of probes) {
      const t = resolveClickTarget({ name, hotspotKind: "character", cards });
      if (t.kind === "card") {
        hit++;
        const exact = matchCardByName(name, cards);
        const how = exact && String(exact.title || "") === name ? "标题" : "触发词/包含";
        console.log(`  ${name.padEnd(14, "　")} → ${t.category.padEnd(20)} ${t.title || "（无卡，开新建）"}   [${how}]`);
      } else {
        /**
         * 落到人物面板。两种都算对：
         *   · 人物关系卡的标题就是人名 → 开人（能交谈才是他要的）
         *   · 真的什么都没有 → 兜底开人
         * 只有"该开卡却开了人"才算错，所以这里要把名字列出来人工过一眼。
         */
        const rel = cards.find((c) => c.category === "character_relationship" && String(c.title || "") === name);
        console.log(
          `  ${name.padEnd(14, "　")} → 人物面板${rel ? "（人物关系卡 → 开人，正确）" : "（无卡，兜底）"}`
        );
      }
    }
    console.log(`  命中 ${hit}/${probes.length}`);
  }
  console.log(`\n合计扫到世界卡 ${totalCards} 张。`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

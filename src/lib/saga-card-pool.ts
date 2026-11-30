/**
 * 世界卡补搬（2026-11-30）。
 *
 * 用户原话：「世界卡 包括物品都需要有对应，不能乱，**世界卡不是一堆吗**」。
 *
 * 真机数据：库里 13 个游戏本，只有 1 个有世界卡（19 张），其余 12 个是 **0 张**——
 * 而其中一个本的素材快照里有 **107 条世界书**。素材在，卡不在。
 *
 * 为什么这很要命：`GET /api/game/saga/[id]` 的 `cardIndex` 只读账本。
 * 账本 0 卡 → 点任何名字都命中不了 → 每次都走"新建"，于是卡片越点越多、越点越乱，
 * 而且**世界工作台打开是空的**，玩家以为这个本什么设定都没有。
 *
 * 引擎侧原本有一段"素材没搬过就合并进池"的内存逻辑（`sagaCardPool`），
 * 但它**不写库**：提示词里其实有设定，界面上却一张卡也没有。这就是静默失效——
 * 功能像存在，用户看不到。
 *
 * 这里做的事只有一件：**把素材搬进账本一次**，之后靠 `source: "import"` 认出来不再搬。
 * 三条纪律：
 *   · 幂等：已有 import 卡就直接返回，不查素材；
 *   · 只增不减：走 `mergeMaterials`（补空白，不覆盖玩家改过的正文）；
 *   · 写回前重读：这中间主进程可能刚写过账本，拿旧值整份写回会冲掉刚发生的进度
 *     （本项目踩过：后台写卡覆盖主流程进度）。
 *
 * 附带一件事：分类修复（`repairImportedCategories`）。
 * 补搬先上线、分类后修，中间那批卡真的进库了——真机 107 张全堆在「自定义」。
 * 不修就等于这次修复没发生：玩家打开工作台看到的仍然是「自定义 107」。
 */
import { prisma } from "@/lib/prisma";
import { materialsForSaga } from "@/lib/materials";
import {
  cardsFromMaterials,
  mergeMaterials,
  repairImportedCategories,
} from "@/core/game/materials";
import { readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import type { SagaWorldCard } from "@/core/game/narrative/types";

/** 信封里的因果种子：写回时必须原样带上，否则会冲掉玩家种下的因果 */
function seedsOf(raw: unknown): unknown[] {
  try {
    const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
    const seeds = (obj as { causality?: unknown })?.causality;
    return Array.isArray(seeds) ? seeds : [];
  } catch {
    return [];
  }
}

function parseSnapshot(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * 重读 → 变换 → 需要就写回。
 *
 * 抽成一个函数，是因为补搬和修分类都要走这一模一样的顺序；
 * 两处各写一遍，迟早有一处忘了"写前重读"，然后把刚推进的一轮抹掉。
 */
async function updateWorldCards(
  sagaId: string,
  transform: (cards: SagaWorldCard[]) => { cards: SagaWorldCard[]; changed: number },
): Promise<{ cards: SagaWorldCard[]; changed: number }> {
  const fresh = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { causality: true },
  });
  if (!fresh) return { cards: [], changed: 0 };

  const ledger = readNarrative(fresh.causality);
  const out = transform(ledger.worldCards || []);
  if (!out.changed) return out;

  const envelope = writeEnvelope(fresh.causality, seedsOf(fresh.causality), {
    ...ledger,
    worldCards: out.cards,
  });
  await prisma.gameSaga.update({
    where: { id: sagaId },
    data: { causality: JSON.stringify(envelope) },
  });
  return out;
}

export interface EnsureCardsResult {
  cards: SagaWorldCard[];
  /** 这次搬进来几张（0 表示本来就是好的，或被调用方判定无需搬） */
  added: number;
  filled: number;
  scanned: number;
  /** 这次修好几张分类（老卡从 custom 归到正确板块） */
  recategorized: number;
}

/**
 * 确保这个游戏本的世界卡已经落库、且分类对得上。
 *
 * 调用点放读接口是刻意的：这是**迁移**，不是业务动作。
 * 玩家不会主动点「导入素材」（他甚至不知道有这一步），
 * 但每一次进本、每一次打开世界工作台都会走到这里，于是老存档会被自动修好。
 */
export async function ensureImportedCards(sagaId: string): Promise<EnsureCardsResult> {
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { causality: true, projectId: true, sourceSnapshot: true },
  });
  if (!saga) return { cards: [], added: 0, filled: 0, scanned: 0, recategorized: 0 };

  const ledger = readNarrative(saga.causality);
  const hasImported = ledger.worldCards.some((c) => c.source === "import");

  // 已经搬过 → 只剩「分类修复」这一件事可做（幂等：修完 changed 就为 0）
  if (hasImported) {
    const fixed = await updateWorldCards(sagaId, (cards) => {
      const r = repairImportedCategories(cards);
      return { cards: r.cards, changed: r.changed };
    });
    if (fixed.changed) {
      console.log(`[game/cards] 修分类：${fixed.changed} 张从「自定义」归到正确板块`);
    }
    return {
      cards: fixed.cards.length ? fixed.cards : ledger.worldCards,
      added: 0,
      filled: 0,
      scanned: 0,
      recategorized: fixed.changed,
    };
  }

  const bundle = await materialsForSaga({
    projectId: saga.projectId,
    snapshot: parseSnapshot(saga.sourceSnapshot),
  });
  const incoming = cardsFromMaterials(bundle).cards;
  if (!incoming.length) {
    return { cards: ledger.worldCards, added: 0, filled: 0, scanned: 0, recategorized: 0 };
  }

  // 合并 + 修分类一起做：素材有分类的按素材，没分类的按标题前缀
  const merged = await updateWorldCards(sagaId, (cards) => {
    const m = mergeMaterials(cards, incoming);
    if (!m.added && !m.filled) return { cards: m.cards, changed: 0 };
    const fixed = repairImportedCategories(m.cards);
    return { cards: fixed.cards, changed: m.added + m.filled + fixed.changed };
  });

  if (merged.changed) {
    console.log(
      `[game/cards] 补搬素材：写入 ${merged.changed} 项（扫到 ${incoming.length} 条，含分类修复）`
    );
  }
  return {
    cards: merged.cards,
    added: merged.changed,
    filled: 0,
    scanned: incoming.length,
    recategorized: 0,
  };
}

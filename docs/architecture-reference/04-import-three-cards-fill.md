# 导入 / 三卡 / 填表：架构测绘与第一次收敛（2026-12-12）

> 依据：只读测绘（两个子代理逐文件核行号）+ 本次改动。行号以当时 HEAD（`d6e09f93`）为准。

## 一、链路（谁调谁）

**写作页 ImportWizard（四档）**
- `auto` / `settings` → `POST /api/import/parse`（618 行，SSE，LLM 抽三卡写 `ImportTask`）→ 三栏预览 → `POST /api/import/commit`（831 行，分批合并 + 落章节/角色/词条）
- `quick` → `/api/import/quick`（401 行，正则直写，不烧模型）
- `chapters` → `/api/import/novel`（255 行，preview → commit）

**首页 / 拆解页 NovelImportLauncher → NovelImportDialog**
`/api/import/novel`（commit，带 `extractAssets=1`）→ `seedAssets` 建 pending 三卡 → 后台 `/api/import/refine`（730 行，SSE）→ `ImportAssetsPanel` 审阅 → `/api/import/novel/assets` 采纳。

**游戏侧**：`saga/[sagaId]/chapters/import` 与 `saga/[sagaId]/backfill` 复用 `extractAssets`，但自己写 saga 表。

## 二、三卡是什么

权威源 `src/core/settings/parser.ts:39 THREE_CARD_BOUNDARIES`：

| 卡 | 数据 |
|---|---|
| 角色卡 | `characters[]`（name / role / personality / …） |
| 世界卡（世界书） | `lore[]`（title / category / keys / content） |
| 风格卡 | `extractedStyle`（povType / 句式比例 / styleDescription） |

审阅面板是章节 / 角色 / 世界书 + 文风三栏；`ImportAssetsPanel` 展示角色、世界、伏笔草稿。

## 三、共享库职责

| 文件 | 职责边界 |
|---|---|
| `lib/import/extract-assets.ts`（1160 行） | 零 LLM 零 IO 的规则提炼：采样 → 抽角色/世界/伏笔 + 摘要，只出候选 |
| `lib/import/grounding.ts`（373） | n-gram 证据核验 + 压缩 prompt + 去元叙述 |
| `lib/import/seed-assets.ts`（356） | 候选 → pending 三卡 + 伏笔 + 项目摘要；世界先立、再按世界观补人 |
| `lib/import/prefill-assets.ts`（446） | LLM 补草稿字段，成功才改 reviewStatus |
| `lib/import/commit.ts`（264） | 章节落库：幂等 sourceKey + 事务 |
| `core/babylore/fill.ts`（68KB） | 填表引擎：取表 → 切块 → 召回 → 生成 → 落库 → 自检 |
| `core/babylore/loop.ts`（10KB） | 写章后自动填表（频率 / 跳过最近章 / 防重复标记） |

## 四、这次收掉的三处（带证据）

1. **`novel/route.ts` 与 `novel/assets/route.ts` 各写一遍 `extractAssets → summarizeAssets → seedAssets`**
   后者**漏传 `chapters`** → `seedAssets` 拿不到正文只能建空壳，「按世界观补人」在「手动重跑提炼」这条路上静默失效。
   → 收成深模块 `lib/import/seed-run.ts` 的 `extractAndSeedAssets(chapters, opts)`，两条路都走它；测试 `seed-run.test.ts` 用回归断言钉住「正文一定传给 seedAssets」。

2. **短篇提及门槛 `chapters < 20 ? 2 : 5` 硬编码三处**（`novel/route.ts`、`saga/chapters/import`、`saga/backfill`）
   → `minCharacterMentionsFor(chapterCount)`，边界 20 与 2/5 有单测。

3. **默认表引导被复制**：`loop.ts:159-177` 自己写了一遍建表 SQL，而 `fill.ts` 的 `ensureDefaultTables()` 注释已宣称「三条链路共用」。
   → loop 改调 `ensureDefaultTables(projectId)`；`fill.ts` 两条入口的前导（取表 / 建默认表 / 错误文案 / 凭据 / 名字归一）抽成 `loadFillScope(projectId, opts)`，单章与全本共用一份。

## 五、还剩的（下一批，按性价比排序）

1. **`prefill-assets.ts:352 pMap` 当领域能力导出**，另有三份手写并发池（`commit/route.ts:48`、`parse/route.ts:434`、`refine/route.ts:403`）→ 收一个 `lib/concurrency/pool(n)`。
2. **采样两套**：`extract-assets.ts:51-86` 与 `refine/route.ts:57-77`（`clip/plotSample`）→ `lib/import/sampling.ts`。
3. **`tableKeys` 是死参数**：只有 `fill.ts` 自己在读，`src/app` 无一处传 → 删掉或并进 `loadFillScope`。
4. **`fillEnabled` 与项目级 `autoFillEnabled` 分居两处**（表级 / 项目级），关表的三条链路一致，但「为什么这章没填」的文案分散在 loop 与 fill → 统一成一个 `explainFillSkip()`。

## 六、验证

- `npx tsc --noEmit` clean
- `vitest run src/lib/import src/core/babylore`：29 文件 / 339 通过（含新增 4 条）
- 全量 `vitest run`：见提交说明（CI 同步）

-- 新角色自动画头像：默认关 → 默认开（2026-11-29 用户定「现在我们默认开」）
--
-- 为什么不是一句 UPDATE：SQLite 改不了列默认值，只能重建表。
-- 只 UPDATE 现有行的话，schema 里的 @default(true) 与库里的 DEFAULT false
-- 会一直对不上——下一个人跑 `prisma migrate dev` 会再生成一条一模一样的迁移。
--
-- 注意：这里只动 AppSettings 一张表。别用 db push 顺手把全库 drift 一起推了。
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_AppSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "llmProvider" TEXT NOT NULL DEFAULT 'siliconflow',
    "llmApiKey" TEXT NOT NULL DEFAULT '',
    "llmModel" TEXT NOT NULL DEFAULT 'deepseek-ai/DeepSeek-V4-Flash',
    "llmBaseUrl" TEXT NOT NULL DEFAULT '',
    "disableThinking" BOOLEAN NOT NULL DEFAULT false,
    "writerModel" TEXT NOT NULL DEFAULT '',
    "reviewerModel" TEXT NOT NULL DEFAULT '',
    "summarizeModel" TEXT NOT NULL DEFAULT '',
    "streaming" BOOLEAN NOT NULL DEFAULT true,
    "imageBaseUrl" TEXT NOT NULL DEFAULT '',
    "imageApiKey" TEXT NOT NULL DEFAULT '',
    "imageModel" TEXT NOT NULL DEFAULT '',
    "autoAvatar" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL
);

INSERT INTO "new_AppSettings" (
    "id", "llmProvider", "llmApiKey", "llmModel", "llmBaseUrl", "disableThinking",
    "writerModel", "reviewerModel", "summarizeModel", "streaming",
    "imageBaseUrl", "imageApiKey", "imageModel", "autoAvatar", "updatedAt"
)
SELECT
    "id", "llmProvider", "llmApiKey", "llmModel", "llmBaseUrl", "disableThinking",
    "writerModel", "reviewerModel", "summarizeModel", "streaming",
    "imageBaseUrl", "imageApiKey", "imageModel", "autoAvatar", "updatedAt"
FROM "AppSettings";

DROP TABLE "AppSettings";
ALTER TABLE "new_AppSettings" RENAME TO "AppSettings";

-- 已经存在的设置行也开（用户定默认开）。用户之后在设置里手动关掉，不会被再改回来。
UPDATE "AppSettings" SET "autoAvatar" = true WHERE "id" = 'default';

PRAGMA foreign_keys=ON;

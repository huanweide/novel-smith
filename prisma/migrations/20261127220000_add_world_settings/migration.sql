-- AlterTable
-- 世界开关（2026-11-27）：{ allLive: boolean, chaptersPerRound: number }
-- SQLite 下 Prisma 的 Json 映射为 TEXT。实际同步走 prisma db push，本文件保持可执行。
ALTER TABLE "GameSaga" ADD COLUMN "worldSettings" TEXT;

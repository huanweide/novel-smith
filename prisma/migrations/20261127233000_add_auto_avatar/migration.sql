-- AlterTable
-- 新角色自动画头像（2026-11-27）。SQLite 下 Boolean 映射为 INTEGER。
ALTER TABLE "AppSettings" ADD COLUMN "autoAvatar" BOOLEAN NOT NULL DEFAULT false;

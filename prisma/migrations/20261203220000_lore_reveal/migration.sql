-- 导入世界卡的揭示时序（2026-12-03）
ALTER TABLE "LorebookEntry" ADD COLUMN "revealKnownAtStart" BOOLEAN;
ALTER TABLE "LorebookEntry" ADD COLUMN "revealFirstChapter" INTEGER;
ALTER TABLE "LorebookEntry" ADD COLUMN "revealIsSpoiler" BOOLEAN NOT NULL DEFAULT false;

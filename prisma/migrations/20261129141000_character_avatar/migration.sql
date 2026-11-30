-- 小说侧角色卡头像（2026-11-29）
-- 图片本体落 data/avatars/character-<id>/，表里只记版本号；SQLite 下 Int 即 INTEGER。
ALTER TABLE "CharacterCard" ADD COLUMN "avatarVersion" INTEGER NOT NULL DEFAULT 0;

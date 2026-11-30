/**
 * 物品外观图（2026-11-30）。
 *
 * GET  /api/game/saga/[sagaId]/items/image?cardId=…&v=…
 *   → 图片本体；没画过 → 404（前端回退到字形占位）。
 *     文件名按 **cardId** 哈希，所以这里**不查库**——物品改名不影响它指向哪个文件。
 *
 * POST /api/game/saga/[sagaId]/items/image
 *   body: { cardId, generate?: true, prompt?, roll? }
 *   → { ok, avatarVersion, prompt }（版本记在那张世界卡上）
 *
 * 与角色头像同一套存储与缓存策略（`avatar.ts` 头注释）：落 data/avatars/<sagaId>/，
 * 档案里只记版本号。物品文件名带 `item-` 前缀，避免与同名角色撞车。
 */
import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { avatarFileHash } from "@/core/game/avatar";
import { generateItemImage } from "@/core/game/avatar-service";

type Params = { params: Promise<{ sagaId: string }> };

export const maxDuration = 120;

function avatarsDir(sagaId: string): string {
  return path.join(process.cwd(), "data", "avatars", sagaId);
}

export async function GET(req: Request, { params }: Params) {
  const { sagaId } = await params;
  const cardId = (new URL(req.url).searchParams.get("cardId") || "").trim();
  if (!cardId) return NextResponse.json({ error: "缺少物品 id" }, { status: 400 });

  const dir = avatarsDir(sagaId);
  const hash = `item-${avatarFileHash(cardId)}`;
  for (const [ext, type] of [
    ["png", "image/png"],
    ["jpeg", "image/jpeg"],
    ["webp", "image/webp"],
  ] as const) {
    try {
      const buf = await readFile(path.join(dir, `${hash}.${ext}`));
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" },
      });
    } catch {
      /* 下一个扩展名 */
    }
  }
  return NextResponse.json({ error: "这件物品还没有图" }, { status: 404 });
}

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const cardId = typeof body.cardId === "string" ? body.cardId.trim() : "";
    if (!cardId) return NextResponse.json({ error: "缺少物品 id" }, { status: 400 });

    const result = await generateItemImage({
      sagaId,
      cardId,
      promptOverride: typeof body.prompt === "string" ? body.prompt : undefined,
      roll: typeof body.roll === "number" ? body.roll : undefined,
    });
    if (!result.ok) return NextResponse.json({ error: result.error || "生成失败" }, { status: 502 });
    return NextResponse.json({ ok: true, avatarVersion: result.avatarVersion, prompt: result.prompt });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "物品图生成失败" }, { status: 500 });
  }
}

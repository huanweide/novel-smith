/**
 * 地点场景图（2026-12-02）。
 *
 * GET  /api/game/places/image?sessionId=…&place=…&v=…
 *   → 图片本体；没画过 → 404（前端回退到字形占位）。
 *     文件名按**地名**哈希，这里不查库——地点改名才换文件，重画覆盖同一文件，
 *     版本号（places.avatars）负责让前端不吃缓存。
 *
 * POST /api/game/places/image
 *   body: { sessionId, name, prompt?, roll? }
 *   → { ok, avatarVersion, prompt }
 *
 * 与物品图同一套存储与铁律：落 data/avatars/<sessionId>/，生图失败不炸卡，
 * 写回前重读 extensions 只改 avatars 一栏。
 */
import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { avatarFileHash } from "@/core/game/avatar";
import { cleanPlaceName } from "@/core/game/place-ledger";
import { generatePlaceImage, placeImageEnabled } from "@/core/game/avatar-service";

export const maxDuration = 120;

function avatarsDir(sessionId: string): string {
  return path.join(process.cwd(), "data", "avatars", sessionId);
}

export async function GET(req: NextRequest) {
  const sessionId = (req.nextUrl.searchParams.get("sessionId") || "").trim();
  const place = cleanPlaceName(req.nextUrl.searchParams.get("place"));
  if (!sessionId || !place) {
    return NextResponse.json({ error: "缺少局或地名" }, { status: 400 });
  }
  const dir = avatarsDir(sessionId);
  const hash = `place-${avatarFileHash(place)}`;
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
  return NextResponse.json({ error: "这处地方还没有图" }, { status: 404 });
}

export async function POST(req: NextRequest) {
  try {
    // 设置闸（2026-12-02）：设置里关了「地图地点生图」就明说，别让人对着一动不动的按钮猜
    if (!(await placeImageEnabled())) {
      return NextResponse.json(
        { error: "设置里已关闭「地图地点生图」——要画图，先到 设置 · 生图 打开" },
        { status: 409 }
      );
    }
    const body = await req.json().catch(() => ({}));
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const name = cleanPlaceName(body.name);
    if (!sessionId || !name) {
      return NextResponse.json({ error: "缺少局或地名" }, { status: 400 });
    }
    const result = await generatePlaceImage({
      sessionId,
      name,
      promptOverride: typeof body.prompt === "string" ? body.prompt : undefined,
      roll: typeof body.roll === "number" ? body.roll : undefined,
    });
    if (!result.ok) return NextResponse.json({ error: result.error || "生成失败" }, { status: 502 });
    return NextResponse.json({ ok: true, avatarVersion: result.avatarVersion, prompt: result.prompt });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "地点图生成失败" }, { status: 500 });
  }
}

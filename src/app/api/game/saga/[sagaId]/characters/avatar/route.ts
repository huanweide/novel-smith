/**
 * GET  /api/game/saga/[sagaId]/characters/avatar?name=…&v=…
 *   → 图片本体（PNG/JPEG/WEBP 原样回）；没生成过 → 404（前端回退到首字占位框）。
 *      v 是版本号（缓存失效用），服务端不读它。
 *
 * POST /api/game/saga/[sagaId]/characters/avatar
 *   body: { name, image?: dataURL或裸base64 }            → 导入本地图片
 *   body: { name, generate: true }                        → AI 生成（按设置里的生图配置）
 *   → { ok, avatarVersion }（版本号用于前端缓存失效）
 *
 * 存储判据（avatar.ts 头注释）：图片落 data/avatars/<sagaId>/<hash>.<ext>，
 * 档案 JSON 里只记 avatarVersion。data/ 整目录 gitignore，用户数据不出本机。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readFile, writeFile, mkdir } from "fs/promises";
import path from "path";
import {
  avatarFileHash,
  composePortraitPrompt,
  parseImageUpload,
  PORTRAIT_SIZE,
} from "@/core/game/avatar";
import { generateImage, IMAGE_DEFAULTS, sniffMime } from "@/core/llm/image-client";
import { refinePortraitPrompt } from "@/core/llm/portrait";
import { familyAvatarName, familyStagePrompt } from "@/core/game/family-avatar";

type Params = { params: Promise<{ sagaId: string }> };

export const maxDuration = 120;

/** data/ 目录锚点：next 进程的工作目录 = 项目根（dev 与 start 一致）；electron 打包时也在 userData 前的项目内 */
function avatarsDir(sagaId: string): string {
  return path.join(process.cwd(), "data", "avatars", sagaId);
}

// ─── GET：读图 ────────────────────────────────────────────────

export async function GET(req: Request, { params }: Params) {
  const { sagaId } = await params;
  const url = new URL(req.url);
  const name = (url.searchParams.get("name") || "").trim();
  if (!name) return NextResponse.json({ error: "缺少角色名" }, { status: 400 });

  // 孩子的当前阶段使用独立存储名；档案查询失败时退回角色名旧图。
  let storageName = name;
  let sheet: any = null;
  try {
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { characterSheets: true } });
    sheet = saga?.characterSheets && typeof saga.characterSheets === "object"
      ? (saga.characterSheets as Record<string, any>)[name]
      : null;
    if (sheet?.family?.childId) {
      storageName = familyAvatarName(sheet.family.childId, sheet.family.stage || "child");
    }
  } catch { /* 读图不应因档案查询失败而 500 */ }

  // 文件名 = 存储名哈希；新阶段还没有图时回退到上一阶段，避免长大以后突然变成空白。
  const stageOrder = ["child", "youth", "adult"] as const;
  const requestedStage = String(storageName.split("__").pop() || "child") as (typeof stageOrder)[number];
  const fallbackStages = stageOrder.slice(0, stageOrder.indexOf(requestedStage) + 1).reverse();
  const storageNames = sheet?.family?.childId
    ? fallbackStages.map((stage) => familyAvatarName(sheet.family.childId, stage))
    : [storageName];
  const dir = avatarsDir(sagaId);
  for (const candidate of storageNames) {
    const hash = avatarFileHash(candidate);
    for (const [ext, type] of [["png", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      try {
        const buf = await readFile(path.join(dir, `${hash}.${ext}`));
        return new Response(new Uint8Array(buf), {
          headers: {
            "Content-Type": type,
            // 回退图不能被永久缓存，否则画出新阶段后仍显示旧图。
            "Cache-Control": candidate === storageName ? "public, max-age=31536000, immutable" : "no-cache",
            "X-Avatar-Stage-Fallback": candidate === storageName ? "0" : "1",
          },
        });
      } catch { /* 下一个扩展名/阶段 */ }
    }
  }
  return NextResponse.json({ error: "还没设置头像" }, { status: 404 });
}

// ─── POST：导入 / 生成 ────────────────────────────────────────

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "缺少角色名" }, { status: 400 });

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true, projectId: true },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const all: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};
    const sheet = all[name] || { name };

    let bytes: Buffer;
    let mime: "png" | "jpeg" | "webp";

    if (body.generate) {
      // ── AI 生成：设置里解析生图配置（Key 留空=跟随文本 Key） ──
      const settings = await prisma.appSettings.findUnique({ where: { id: "default" } });
      const apiKey = settings?.imageApiKey || settings?.llmApiKey || "";
      if (!apiKey) {
        return NextResponse.json({ error: "还没配置生图 API Key——设置里填一个（或直接用文本 Key）" }, { status: 400 });
      }
      let synopsis = "";
      if (saga.projectId) {
        try {
          const proj = await prisma.project.findUnique({ where: { id: saga.projectId }, select: { synopsis: true } });
          synopsis = proj?.synopsis || "";
        } catch { /* 世界观拿不到不影响生成 */ }
      }
      /**
       * 玩家自己写了提示词就用它**原样**（2026-11-27）：
       * 他既然写了，就不该被模型"改良"成另一句话。
       */
      const custom = String(body.prompt || "").trim();
      const family = sheet?.family;
      const minor = !!family?.childId && (Number(family.age ?? sheet.age ?? 0) || 0) < 18;
      // 未成年人不允许用玩家自定义提示词绕过安全边界，只使用固定的年龄阶段描述。
      let prompt = custom && !minor
        ? custom.slice(0, 500)
        : family?.childId
          ? familyStagePrompt({
              name,
              age: Number(family.age ?? sheet.age ?? 0) || 0,
              stage: family.stage || "child",
              sex: sheet.gender === "男" ? "男" : "女",
              parents: family.parents,
              worldBrief: synopsis,
            })
          : await refinePortraitPrompt(sheet, composePortraitPrompt(sheet, synopsis));
      // 重 roll：带一个随机变体后缀，确保换一张而不是同一张构图（Kolors 对提示词尾部敏感）
      if (typeof body.roll === "number" && Number.isFinite(body.roll)) {
        const variants = ["构图略微侧身", "光线偏暖侧光", "背景加一株竹影", "衣纹更飘逸", "神色更沉静", "机位稍仰"];
        prompt = `${prompt}。${variants[body.roll % variants.length]}`;
      }
      const result = await generateImage(
        {
          baseUrl: settings?.imageBaseUrl || IMAGE_DEFAULTS.baseUrl,
          apiKey,
          model: settings?.imageModel || "",
        },
        prompt,
        PORTRAIT_SIZE
      );
      if (!result.ok || !result.bytes) {
        return NextResponse.json({ error: result.error || "生成失败" }, { status: 502 });
      }
      bytes = result.bytes;
      mime = result.mime || sniffMime(undefined, bytes);
    } else {
      // ── 导入本地图片：魔数校验，不看扩展名 ──
      const parsed = parseImageUpload(String(body.image || ""));
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      bytes = parsed.bytes;
      mime = parsed.mime;
    }

    // ── 落盘 + 版本号 ──
    const dir = avatarsDir(sagaId);
    await mkdir(dir, { recursive: true });
    // 孩子按阶段分文件：童年/少年/成年各一张，长大不覆盖旧像。
    const storageName = sheet?.family?.childId
      ? familyAvatarName(sheet.family.childId, sheet.family.stage || "child")
      : name;
    const fileBase = avatarFileHash(storageName);
    await writeFile(path.join(dir, `${fileBase}.${mime}`), bytes);
    // 换格式覆盖后清掉旧扩展名，不留死文件（尽力而为，没有旧文件就算了）
    const { unlink } = await import("fs/promises");
    for (const ext of ["png", "jpeg", "webp"]) {
      if (ext !== mime) {
        try { await unlink(path.join(dir, `${fileBase}.${ext}`)); } catch { /* 没有就算了 */ }
      }
    }

    const prevVersion = Number(sheet.avatarVersion || 0);
    const family = sheet?.family
      ? { ...sheet.family, avatarKey: storageName, avatarVersion: prevVersion + 1 }
      : undefined;
    all[name] = {
      ...sheet,
      name,
      avatarVersion: prevVersion + 1,
      ...(family ? { family } : {}),
      updatedAt: new Date().toISOString(),
    };
    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: { characterSheets: all },
      select: { characterSheets: true },
    });

    return NextResponse.json({ ok: true, avatarVersion: prevVersion + 1, avatarKey: storageName });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "头像保存失败" }, { status: 500 });
  }
}

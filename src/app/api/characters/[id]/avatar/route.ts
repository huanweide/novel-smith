/**
 * 小说侧角色卡 · 头像（2026-11-29）
 *
 * 用户原话：「同步把小说模式的角色卡界面加入可生成头像的设置与角色卡加入头像
 * （完全同步我们的头像后端即可）」。
 *
 * 「同步」在这里的意思是**同一套后端能力**，不是复制一份代码：
 *   · 提示词五要素、尺寸、图片校验、响应解析 → `core/game/avatar.ts`（游戏本已用了很久）
 *   · 提示词精炼那次轻 LLM 调用 → `core/llm/portrait.ts`（两条链路共用一份）
 *   · 生图服务配置 → AppSettings（与游戏本同一处设置，不另开一套）
 *
 * 存储判据：图片是二进制，不进 CharacterCard JSON（一张 768×1024 的 PNG 会把整张档案撑到几 MB）。
 * 落盘 `data/avatars/character-<id>/portrait.<ext>`，表里只记 `avatarVersion`。
 * 用 id 而不是人名做目录/文件名：改名不该让头像丢失，也不该和历史同名角色串图。
 *
 * GET  /api/characters/[id]/avatar?v=N  → 图片本体；没画过 → 404（前端退回首字占位）
 * POST /api/characters/[id]/avatar
 *   body: { generate: true, prompt?, roll? }    → AI 生成
 *   body: { image: dataURL | base64 }           → 导入本地图片
 *   → { ok, avatarVersion }
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import path from "path";
import {
  composePortraitPrompt,
  parseImageUpload,
  PORTRAIT_SIZE,
  type PortraitSource,
} from "@/core/game/avatar";
import { refinePortraitPrompt } from "@/core/llm/portrait";
import { generateImage, IMAGE_DEFAULTS, sniffMime } from "@/core/llm/image-client";

export const maxDuration = 120;

type Params = { params: Promise<{ id: string }> };

const EXTS: Array<[string, string]> = [
  ["png", "image/png"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
];

function portraitDir(characterId: string): string {
  return path.join(process.cwd(), "data", "avatars", `character-${characterId}`);
}

/** 人物档案 → 立绘要素。appearance 是 JSON（hair/eyes/height/build/features/attire），拼回一句话 */
function toPortraitSource(c: {
  name: string;
  role: string;
  age: string;
  gender: string;
  appearance: unknown;
  personality: unknown;
  background: string;
  abilities: unknown;
}): PortraitSource {
  const app = (c.appearance && typeof c.appearance === "object" ? c.appearance : {}) as Record<string, unknown>;
  const pick = (k: string) => String(app[k] ?? "").trim();
  const appearance = [
    pick("height"),
    pick("build"),
    pick("hair"),
    pick("eyes"),
    pick("features"),
    pick("attire"),
  ]
    .filter(Boolean)
    .join("，");

  // 性格在库里有两种形状：新版结构化对象 / 旧版字符串数组
  let personality = "";
  const p = c.personality as any;
  if (p && typeof p === "object" && !Array.isArray(p)) {
    personality = String(p.dominant || p.surface || "").trim();
  } else if (Array.isArray(p)) {
    personality = p.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3).join("，");
  }

  const roleLabel: Record<string, string> = {
    protagonist: "主角",
    antagonist: "反派",
    supporting: "配角",
    minor: "龙套",
    npc: "路人",
  };

  return {
    name: c.name,
    role: [roleLabel[c.role] || c.role, pick("attire")].filter(Boolean).join("，"),
    appearance,
    personality,
    background: c.background,
    abilities: Array.isArray(c.abilities) ? (c.abilities as unknown[]).map(String) : [],
    age: c.age,
    gender: c.gender,
  };
}

// ─── GET：读图 ────────────────────────────────────────────────

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const dir = portraitDir(id);
  for (const [ext, type] of EXTS) {
    try {
      const buf = await readFile(path.join(dir, `portrait.${ext}`));
      return new Response(new Uint8Array(buf), {
        headers: { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" },
      });
    } catch {
      /* 试下一个扩展名 */
    }
  }
  return NextResponse.json({ error: "还没设置头像" }, { status: 404 });
}

// ─── POST：生成 / 导入 ───────────────────────────────────────

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const c = await prisma.characterCard.findUnique({
      where: { id },
      select: {
        id: true,
        projectId: true,
        name: true,
        role: true,
        age: true,
        gender: true,
        appearance: true,
        personality: true,
        background: true,
        abilities: true,
        avatarVersion: true,
      },
    });
    if (!c) return NextResponse.json({ error: "角色不存在" }, { status: 404 });

    let bytes: Buffer;
    let mime: "png" | "jpeg" | "webp";

    if (body.generate) {
      const settings = await prisma.appSettings.findUnique({ where: { id: "default" } });
      const apiKey = settings?.imageApiKey || settings?.llmApiKey || "";
      if (!apiKey) {
        return NextResponse.json({ error: "还没配置生图 API Key——设置里填一个（或直接用文本 Key）" }, { status: 400 });
      }
      let synopsis = "";
      try {
        const proj = await prisma.project.findUnique({ where: { id: c.projectId }, select: { synopsis: true } });
        synopsis = proj?.synopsis || "";
      } catch {
        /* 世界观拿不到不影响生成 */
      }
      const sheet = toPortraitSource(c);
      // 玩家自己写了提示词就用它原样，不让模型"改良"成另一句话
      const custom = String(body.prompt || "").trim();
      let prompt = custom ? custom.slice(0, 300) : await refinePortraitPrompt(sheet, composePortraitPrompt(sheet, synopsis));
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
        PORTRAIT_SIZE,
      );
      if (!result.ok || !result.bytes) {
        return NextResponse.json({ error: result.error || "生成失败" }, { status: 502 });
      }
      bytes = result.bytes;
      mime = result.mime || sniffMime(undefined, bytes);
    } else {
      const parsed = parseImageUpload(String(body.image || ""));
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      bytes = parsed.bytes;
      mime = parsed.mime;
    }

    const dir = portraitDir(id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `portrait.${mime}`), bytes);
    for (const [ext] of EXTS) {
      if (ext !== mime) {
        try {
          await unlink(path.join(dir, `portrait.${ext}`));
        } catch {
          /* 没有旧文件就算了 */
        }
      }
    }

    const next = Number(c.avatarVersion || 0) + 1;
    await prisma.characterCard.update({ where: { id }, data: { avatarVersion: next } });
    return NextResponse.json({ ok: true, avatarVersion: next });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "头像保存失败" }, { status: 500 });
  }
}

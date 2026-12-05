/**
 * POST /api/generate/chapter-title
 *
 * 为自动创建的占位章节（「第N章」/「第N章：」）根据章纲或正文生成正式标题。
 * 只在标题仍是占位时生效，绝不覆盖用户手写的标题。
 * 正文优先用于起名；正文不足时退回章纲。生成失败不阻断写作流程。
 */

export const maxDuration = 60;

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { completeText } from "@/core/llm/client";
import { jsonError } from "@/lib/api-error";
import { rateLimit, clientIp, rateLimitResponse } from "@/lib/rate-limit";

// 「第1章」「第12章」「第1章：」等占位标题（不含用户已写的具体章名）
const PLACEHOLDER_TITLE = /^第[0-9０-９一二三四五六七八九十百千零〇两]+\s*章\s*[：:]?\s*$/;

/** 清洗模型输出：只取第一行，去掉「标题：」前缀、书名引号、章节号与标点，最多 12 字 */
function cleanTitle(raw: string): string {
  const firstLine = (raw || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
  const stripped = firstLine
    .replace(/^(章节?标题|标题|章名|书名)\s*[:：]\s*/i, "")
    .replace(/^[《「『“"']+|[》」』”"']+$/g, "")
    .replace(/^第[0-9０-９一二三四五六七八九十百千零〇两]+\s*章\s*[：:·、.\-—]*\s*/, "")
    .replace(/[。！？，、；：""''《》「」『』]/g, "")
    .trim();
  return Array.from(stripped).slice(0, 12).join("");
}

export async function POST(request: Request) {
  if (!rateLimit("generate/chapter-title", clientIp(request), 10, 60000).ok) {
    return rateLimitResponse();
  }
  try {
    const body = (await request.json().catch(() => ({}))) as {
      nodeId?: string;
      outline?: string;
      content?: string;
    };
    const nodeId = typeof body.nodeId === "string" ? body.nodeId : "";
    if (!nodeId) {
      return NextResponse.json({ error: "缺少 nodeId" }, { status: 400 });
    }

    const node = await prisma.storyNode.findUnique({
      where: { id: nodeId },
      select: {
        id: true,
        type: true,
        title: true,
        outline: true,
        content: true,
        deletedAt: true,
        project: { select: { name: true } },
      },
    });
    if (!node) {
      return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    }
    if (node.deletedAt) {
      return NextResponse.json({ error: "章节已在回收站" }, { status: 410 });
    }
    if (node.type !== "chapter") {
      return NextResponse.json({ title: node.title, skipped: true });
    }
    // 用户已起过名 → 不覆盖
    if (!PLACEHOLDER_TITLE.test((node.title || "").trim())) {
      return NextResponse.json({ title: node.title, skipped: true });
    }

    // 优先用请求里最新的章纲/正文（章纲生成后可能尚未落库）
    const outline = (typeof body.outline === "string" && body.outline.trim() ? body.outline : node.outline || "").trim();
    const content = (typeof body.content === "string" && body.content.trim() ? body.content : node.content || "").trim();
    if (outline.length < 20 && content.length < 150) {
      return NextResponse.json({ title: node.title, skipped: true, reason: "内容不足" });
    }

    const material = [
      content ? `【本章正文】\n${content.slice(0, 1800)}` : "",
      outline ? `【本章章纲】\n${outline.slice(0, 1200)}` : "",
    ].filter(Boolean).join("\n\n");

    const raw = await completeText(
      `你是小说编辑，擅长为章节起名。只输出一个标题，不要解释，不要引号，不要章节号。
要求：2-8 个汉字；贴合本章核心事件或意象；不要出现人名；不要包含「第X章」；不要以句号结尾。`,
      `书名：${node.project?.name || "未命名小说"}\n\n${material}\n\n请为这一章起一个标题。只输出标题本身。`,
      { maxTokens: 64, temperature: 0.7, role: "chapter-title" },
    );

    const title = cleanTitle(raw);
    if (!title) {
      return NextResponse.json({ title: node.title, skipped: true, reason: "生成结果为空" });
    }

    await prisma.storyNode.update({ where: { id: node.id }, data: { title } });
    return NextResponse.json({ title, skipped: false });
  } catch (err) {
    return jsonError(err);
  }
}

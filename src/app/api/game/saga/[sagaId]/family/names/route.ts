/** 给待入卡的孩子生成几个候选名；只返回建议，不写数据库。 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getEffectiveConfig, createLLMClient } from "@/core/llm/client";
import { extractJson } from "@/core/explore/utils";

type Params = { params: Promise<{ sagaId: string }> };

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const childId = String(body.childId || "");
    const sex = body.sex === "男" ? "男" : "女";
    const parents = Array.isArray(body.parents) ? body.parents.map((x: unknown) => String(x || "").slice(0, 40)).filter(Boolean) : [];
    if (!childId || parents.length < 2) return NextResponse.json({ error: "孩子或双亲信息不完整" }, { status: 400 });
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { title: true, sourceSnapshot: true } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
    let synopsis = "";
    try { synopsis = JSON.parse(saga.sourceSnapshot || "{}")?.synopsis || ""; } catch { /* 无简介不影响取名 */ }

    const config = await getEffectiveConfig();
    const client = createLLMClient(config);
    const res = await client.chat({
      model: config.writerModel,
      messages: [
        {
          role: "system",
          content: "你负责给故事里的新生儿取名。只输出 JSON：{\"names\":[\"...\"]}，给 6 个不同名字。名字符合故事世界与双亲姓氏，避免现代网络梗、避免生僻到无法认读；不要解释。",
        },
        {
          role: "user",
          content: `世界：${saga.title}\n简介：${String(synopsis).slice(0, 500)}\n双亲：${parents.join("、")}\n孩子性别：${sex}\n请给 6 个候选名，可包含随父姓、随母姓与复姓风格。`,
        },
      ],
      temperature: 0.8,
      maxTokens: 500,
      json: true,
      role: "explore",
    });
    const parsed = extractJson(res.content) || {};
    const names = Array.isArray((parsed as any).names)
      ? (parsed as any).names.map((n: unknown) => String(n || "").trim().slice(0, 20)).filter(Boolean).slice(0, 6)
      : [];
    if (!names.length) return NextResponse.json({ error: "这次没想出合适的名字，可以自己取" }, { status: 502 });
    return NextResponse.json({ ok: true, names });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "取名失败，可以自己输入" }, { status: 500 });
  }
}

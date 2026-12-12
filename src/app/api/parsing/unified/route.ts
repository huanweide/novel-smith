/**
 * POST /api/parsing/unified —— 大一统解析入口（规则层，零 LLM）
 *
 * 同人页左侧边打字边调它；导入/小说模式也认它产出的 ParsedBundle。
 * 只用本地规则，几百万字也只处理前 20 万字，秒级返回；LLM 深精修走
 * /api/import/refine，是显式动作，不随打字触发。
 */
import { NextResponse } from "next/server";
import { buildParsedBundle } from "@/core/parsing/unified";

export const maxDuration = 30;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    text?: string;
    /** 开局节点文本：用来判「这个人此刻是否在场」，缺省不按地点过滤 */
    openingText?: string;
    includeAdopted?: boolean;
  };
  const text = String(body.text ?? "").trim();
  if (text.length < 12) {
    return NextResponse.json({ error: "文本太短——至少贴一段设定或正文" }, { status: 400 });
  }
  const bundle = buildParsedBundle(text.slice(0, 200_000), { openingText: String(body.openingText ?? "") });
  return NextResponse.json({ ok: true, bundle });
}

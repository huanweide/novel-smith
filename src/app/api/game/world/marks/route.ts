import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseExtensions } from "@/core/game/session-extensions";
import { normalizePlaces } from "@/core/game/place-ledger";
import { normalizeMarks, describeMarkHint } from "@/core/game/npc-marks";

/**
 * 「城里的动静」——玩家能知道的那部分世界标记（2026-11-27）。
 *
 * 用户原话：「玩家如果不具备知道的条件（正文内），玩家不主动看其行动意图
 * （可以一个小入口每回合自动推定，玩家可给权限……）」。
 *
 * 这个接口的**唯一职责是严守信息差**：
 *  - 只返回**玩家此刻所在**的标记，或他已经亲眼见过的；
 *  - 不在本地的，一律不返回——否则这个入口就变成"通缉令查询器"，
 *    玩家再也不用走进那座城，世界就没有远方了。
 *  - 返回的第一层只给「告示墙围了几个人」这种可观察事实；原文（notice）
 *    也一并给，但界面默认折叠，点开才算玩家主动去看。
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const sessionId = searchParams.get("sessionId");
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });

    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: { extensions: true },
    });
    if (!session) return NextResponse.json({ ok: false, error: "游戏会话不存在" }, { status: 404 });

    const ext = parseExtensions(session.extensions);
    const here = normalizePlaces(ext.places).current;
    const marks = normalizeMarks(ext.worldMarks);

    // 信息差：只给本地，或已经看过的。远方的事，等你走到那儿再说。
    const visible = marks
      .filter((m) => m.seen || (m.place && here && m.place === here) || (!m.place && !!here))
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        place: m.place,
        since: m.since,
        seen: !!m.seen,
        amount: m.amount,
        // 第一层：只给环境异常
        hint: describeMarkHint(m, { place: here }),
        // 第二层：玩家点开才看的告示原文
        notice: m.notice,
      }));

    return NextResponse.json({ ok: true, place: here, marks: visible });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "读取失败" }, { status: 500 });
  }
}

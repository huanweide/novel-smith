"use client";

/**
 * 地图 · 独立页（2026-12-02）——地图的外接前端入口。
 *
 * 用户令：「把地图也放出来，外接也有一个前端入口」。过去全屏地图只能从
 * 游戏页 → 行囊抽屉 → 地图页签 → 展开地图，四跳才到；现在一个 URL 直接到：
 *
 *   /gamesaga/[sagaId]/map            → 自动落到最近玩的那一局（与游戏页同一套挑法）
 *   /gamesaga/[sagaId]/map?session=x  → 直接看指定局
 *
 * 「前往」不在这一页发正文——正文回合的机器（掷骰、演算、回执）都在游戏页，
 * 这里只把目的地**填回游戏页的输入框**（带提示词），出发由玩家按一次回车。
 * 一套回合机器，两个地图入口不各自为政。
 */

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { SagaMapFull } from "@/components/game/saga/SagaMapFull";

interface ChapterLite {
  index: number;
  status: string;
  sessions?: Array<{ id: string; status: string; updatedAt: string }>;
  sessionId?: string | null;
  sessionStatus?: string | null;
  sessionUpdatedAt?: string | null;
}

export default function SagaMapPage() {
  const { sagaId } = useParams<{ sagaId: string }>();
  const router = useRouter();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "empty">("loading");
  const [sagaTitle, setSagaTitle] = useState("");

  useEffect(() => {
    // URL 里带了局就直接用（从游戏页顶栏「地图」进来都带着）
    const sp = new URLSearchParams(window.location.search);
    const direct = (sp.get("session") || "").trim();
    if (direct) {
      setSessionId(direct);
      setState("ready");
      return;
    }
    // 没带就自己挑：最近更新、还活着（未归档）的那一局——与游戏页「接着玩」同一套偏好
    let dead = false;
    (async () => {
      try {
        const r = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}`);
        const d = await r.json();
        if (dead) return;
        const saga = d?.saga || d;
        setSagaTitle(String(saga?.title || ""));
        const chapters: ChapterLite[] = Array.isArray(saga?.chapters) ? saga.chapters : [];
        // 详情接口把最近一局拍平成 sessionId/sessionStatus/...，不再返回 sessions 数组；
        // 这里兼容新旧两种结构，否则无 ?session= 的地图入口永远误判“没开过局”。
        const rows = chapters.flatMap((c) => {
          const list = Array.isArray(c.sessions) ? c.sessions : [];
          if (list.length) return list.map((s) => ({ ...s, chapterStatus: c.status }));
          return c.sessionId ? [{
            id: c.sessionId,
            status: c.sessionStatus || "active",
            updatedAt: c.sessionUpdatedAt || "",
            chapterStatus: c.status,
          }] : [];
        });
        const live = rows.filter((s) => s.chapterStatus !== "archived" && s.status !== "archived");
        const pick =
          live.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0] ||
          rows.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0];
        if (pick?.id) {
          setSessionId(pick.id);
          setState("ready");
        } else {
          setState("empty");
        }
      } catch {
        if (!dead) setState("empty");
      }
    })();
    return () => {
      dead = true;
    };
  }, [sagaId]);

  const backHref = useMemo(() => `/gamesaga/${sagaId}`, [sagaId]);

  if (state === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center" style={{ background: "#F2EAD9" }}>
        <p className="font-serif text-[13px]" style={{ color: "#7C7161" }}>
          正在铺开地图…
        </p>
      </div>
    );
  }

  if (state === "empty" || !sessionId) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3" style={{ background: "#F2EAD9" }}>
        <p className="font-serif text-[14px]" style={{ color: "#1F1B15" }}>
          {sagaTitle ? `《${sagaTitle}》` : "这本世界书"}还没有开过局——地图跟着正文长，先玩起来。
        </p>
        <Link
          href={backHref}
          className="border px-4 py-1.5 text-[13px]"
          style={{ borderColor: "rgba(126,104,72,.4)", color: "#9B3A2C" }}
        >
          回到游戏本
        </Link>
      </div>
    );
  }

  return (
    <SagaMapFull
      open
      onClose={() => router.push(backHref)}
      sessionId={sessionId}
      sagaId={sagaId}
      currentPlace=""
      onGoto={(name, hint) => {
        // 目的地填回游戏页的输入框：正文回合的机器（掷骰/演算）在那一页，
        // 这里不另起一套——提示词一并带上，出发由玩家按回车。
        // **整页跳转**而不是 router.push：App Router 的客户端缓存会把游戏页
        // 组件原样恢复（state 还在、挂载效果不重跑），goto 参数就没人接了；
        // 前往是低频慎重动作，整页加载换「一定填上」。
        const text = `前往${name}${hint ? `（${hint}）` : ""}`;
        const qs = new URLSearchParams({ goto: text });
        window.location.href = `${backHref}?${qs.toString()}`;
      }}
      round={0}
    />
  );
}

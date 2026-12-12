"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 新构建提示条（2026-12-02）——「每次更新前端后浏览器范围不全」的永久修复。
 *
 * 根因：next build 原地替换 .next，一直开着的旧页面手里握着旧 chunk URL，
 * 新服务里那些文件已不存在（404）→ CSS/JS 缺块 → 布局塌、内容残。
 * 修法：health 返回服务进程启动时间（构建后拉回服务＝必变），这里轮询；
 * 变了就弹一条「应用已更新」，点一下整页刷新拿到新 chunk——不再靠用户撞运气。
 */
export function NewBuildBanner() {
  const [stale, setStale] = useState(false);
  const stampRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    const read = () =>
      fetch("/api/health", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => (d && typeof d.startedAt === "number" ? (d.startedAt as number) : null))
        .catch(() => null);
    void read().then((v) => {
      if (alive && v !== null) stampRef.current = v;
    });
    const timer = setInterval(() => {
      void read().then((v) => {
        if (!alive || v === null) return;
        // 5 秒容差：只认「真正的新进程」（服务重启必然跨分钟级），
        // 计时毫秒级抖动不再触发误报（配合服务端 STARTED_AT 定值双保险）
        if (stampRef.current !== null && Math.abs(v - stampRef.current) > 5_000) setStale(true);
        else stampRef.current = v;
      });
    }, 45_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (!stale) return null;
  return (
    <button
      onClick={() => window.location.reload()}
      className="fixed left-1/2 top-3 z-[999] -translate-x-1/2 rounded-full border px-4 py-1.5 text-[12px] font-medium shadow-lg backdrop-blur"
      style={{ background: "var(--nv-abyss, #1E1A13)", borderColor: "var(--nv-creative)", color: "var(--nv-creative)" }}
      title="后台刚完成一次更新，点此刷新拿到新版本（旧页面缺新文件会显示不全）"
    >
      ⟳ 应用已更新 · 点此刷新
    </button>
  );
}

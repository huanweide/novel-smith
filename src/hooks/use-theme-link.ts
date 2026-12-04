"use client";

import { useEffect, useState } from "react";
import type { ThemeId } from "@/components/ui/ThemeToggle";

/**
 * 全局主题链接（2026-12-02 用户令「游戏模式、探讨模式，全端切换」）：
 * 全局主题挂在 <html> class（ThemeToggle / 防闪烁脚本负责），这里负责
 * 「页级作用域皮肤」跟随全局——游戏模式的 data-game-theme、探讨页的
 * explore-night 都从这里取当前全局主题，不再各自为政。
 *
 * 事件源：ThemeToggle.applyTheme 派发 nf-themechange（统一切换的一声响）；
 * 另监听 storage，跨标签页也同步。
 */

const LIGHT_THEMES: ReadonlySet<string> = new Set(["theme-xuan", "theme-github", "theme-notion"]);

function readGlobalTheme(): ThemeId | null {
  if (typeof document === "undefined") return null;
  const m = document.documentElement.className.match(/theme-[a-z]+/);
  return (m?.[0] as ThemeId) ?? null;
}

/** 当前全局主题（跟随 ThemeToggle 实时变化） */
export function useGlobalThemeId(): ThemeId | null {
  const [id, setId] = useState<ThemeId | null>(() => readGlobalTheme());
  useEffect(() => {
    const sync = () => setId(readGlobalTheme());
    window.addEventListener("nf-themechange", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("nf-themechange", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return id;
}

/** 浅色全局主题？（宣纸朱墨 / 暖白纸稿；其余六档均为深色） */
export function isLightTheme(id: ThemeId | null): boolean {
  return !!id && LIGHT_THEMES.has(id);
}

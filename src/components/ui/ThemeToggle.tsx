"use client";

/**
 * 主题切换器 —— 十三档 UI 风格（8 深 / 5 浅），各自独立配色，参考成熟产品：
 *   深：夜航（墨蓝紫·经典）/ 苍青（青绿）/ GitHub Dark / Dracula / Nord / Tokyo Night / Gruvbox / 柔和深夜（C·默认）
 *   浅：白昼（米白）/ Solarized Light（纸感米黄）/ Catppuccin Latte（冷白）/ 暖白纸稿（A）/ 简洁文档（B）
 *
 * 状态持久化在 localStorage('nf-theme')，根布局防闪烁脚本首屏渲染前读取并加好 class。
 *
 * v3.1.131 修复：菜单改用 React Portal 渲染到 document.body + fixed 定位，
 *   彻底脱离祖先 overflow / transform 裁剪（原 absolute top-full 被 `overflow-x-auto`
 *   的顶栏容器裁掉，表现为「点主题按钮没反应」）。
 * v3.1.132：主题由 3 档扩展到 10 档；菜单按深色/浅色分组 + 色点预览 + 超高可滚动；
 *   右键按钮仍可快速循环切换下一档。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "@/components/ui/icons";

export type ThemeId =
  | "theme-xuan"       // 宣纸朱墨（浅色，默认）
  | "theme-yunbi"      // 云笔星夜（深色·紫青渐变）
  | "theme-dusk"       // 柔和深夜（深色主力）
  | "theme-inkgold"    // 墨金书房（深色）
  | "theme-github"     // GitHub 晴白（新增浅色）
  | "theme-notion";    // Notion 文稿（新增浅色）

type Group = "dark" | "light";

interface ThemeDef {
  id: ThemeId;
  name: string;
  desc: string;
  icon: IconName;
  group: Group;
  /** 色点：该主题的页面底色，直观区分各主题 */
  swatch: string;
  /** 同步 <meta name="theme-color"> */
  meta: string;
}

export const THEMES: ThemeDef[] = [
  { id: "theme-xuan", name: "宣纸朱墨", desc: "暖纸墨字 · 阅读与写作", icon: "sun", group: "light", swatch: "#F2EAD9", meta: "#F2EAD9" },
  { id: "theme-github", name: "GitHub 晴白", desc: "清爽冷白 · 高对比", icon: "sun", group: "light", swatch: "#FFFFFF", meta: "#F6F8FA" },
  { id: "theme-notion", name: "Notion 文稿", desc: "中性灰白 · 文档密度", icon: "sun", group: "light", swatch: "#F7F7F5", meta: "#F7F7F5" },
  { id: "theme-yunbi", name: "云笔星夜", desc: "深海军蓝 · 紫青一道光", icon: "moon", group: "dark", swatch: "#020617", meta: "#020617" },
  { id: "theme-dusk", name: "柔和深夜", desc: "深炭灰 · 暖白文字", icon: "moon", group: "dark", swatch: "#15171D", meta: "#15171D" },
  { id: "theme-inkgold", name: "墨金书房", desc: "暖墨黑 · 金朱点缀", icon: "moon", group: "dark", swatch: "#16130E", meta: "#16130E" },
];

/** 旧主题 → 收敛后的主题。只在本机迁移偏好，不影响任何稿件数据。
 *  注意 catppuccin/solarized 在旧版本里是浅色，不能错误并入深色。 */
const THEME_ALIASES: Record<string, ThemeId> = {
  "theme-paper": "theme-xuan",
  "theme-doc": "theme-notion",
  "theme-solarized": "theme-xuan",
  "theme-catppuccin": "theme-dusk",
  "theme-dracula": "theme-dusk",
  "theme-nord": "theme-dusk",
  "theme-tokyo": "theme-dusk",
  "theme-gruvbox": "theme-inkgold",
  "theme-azure": "theme-dusk",
};

export function normalizeThemeId(raw: string | null | undefined): ThemeId {
  const id = String(raw || "");
  if (ALL_IDS.includes(id as ThemeId)) return id as ThemeId;
  return THEME_ALIASES[id] ?? "theme-xuan";
}

const ALL_IDS: ThemeId[] = THEMES.map((t) => t.id);
const LIGHT_IDS = new Set<ThemeId>(["theme-xuan", "theme-github", "theme-notion"]);

export function applyTheme(id: ThemeId) {
  const d = document.documentElement;
  // 清掉所有 theme-* 历史类与明暗基础类，避免旧主题残留叠加。
  for (const c of Array.from(d.classList)) {
    if (c.startsWith("theme-") || c === "dark" || c === "light") d.classList.remove(c);
  }
  d.classList.add(id);
  d.classList.add(LIGHT_IDS.has(id) ? "light" : "dark"); // 浅色/深色系各补基础 class，复用既有适配规则
  try {
    localStorage.setItem("nf-theme", id);
    // 统一切换事件（2026-12-02 用户令「全端切换」）：探讨页/游戏页等想跟随的都听这一声
    window.dispatchEvent(new CustomEvent("nf-themechange", { detail: id }));
  } catch {
    /* 无痕模式可能禁用 localStorage，忽略即可 */
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  const def = THEMES.find((t) => t.id === id);
  if (meta && def) meta.setAttribute("content", def.meta);
}

function currentTheme(): ThemeId {
  const d = document.documentElement;
  const found = ALL_IDS.find((id) => d.classList.contains(id));
  if (found) return found;
  const legacy = d.className.match(/theme-[a-z]+/)?.[0];
  return normalizeThemeId(legacy);
}

export function ThemeToggle({ className = "" }: { className?: string }) {
  const [theme, setTheme] = useState<ThemeId>("theme-xuan");
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 0, right: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    setTheme(currentTheme());
  }, []);

  const place = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  }, []);

  // 打开时定位，并让菜单跟随滚动 / 窗口缩放
  useEffect(() => {
    if (!open) return;
    place();
    const onMove = () => place();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, place]);

  // 点击外部 / Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = useCallback((id: ThemeId) => {
    applyTheme(id);
    setTheme(id);
    setOpen(false);
  }, []);

  // 右键 = 直接循环到下一档（更快的切换方式）
  const cycle = useCallback(() => {
    const next = ALL_IDS[(ALL_IDS.indexOf(currentTheme()) + 1) % ALL_IDS.length];
    pick(next);
  }, [pick]);

  const cur = THEMES.find((t) => t.id === theme) ?? THEMES[0];

  const renderItem = (t: ThemeDef) => (
    <button
      key={t.id}
      type="button"
      role="menuitemradio"
      aria-checked={t.id === theme}
      onClick={() => pick(t.id)}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
        t.id === theme
          ? "bg-[var(--nv-primary-soft)] text-[var(--nv-text-primary)]"
          : "text-[var(--nv-text-secondary)] hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)]"
      }`}
    >
      <span
        className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--nv-border-3)]"
        style={{ background: t.swatch }}
        aria-hidden="true"
      />
      <span className="flex flex-col items-start leading-tight">
        <span>{t.name}</span>
        <span className="text-[10px] opacity-60">{t.desc}</span>
      </span>
      {t.id === theme && <span className="ml-auto opacity-70">✓</span>}
    </button>
  );

  const menu =
    mounted && open ? (
      <div
        ref={menuRef}
        role="menu"
        aria-label="选择界面风格"
        style={{ position: "fixed", top: pos.top, right: pos.right }}
        className="z-[120] max-h-[24rem] w-[13rem] overflow-y-auto rounded-xl border border-[var(--nv-border-3)] bg-[var(--nv-surface-3)] p-1 shadow-xl backdrop-blur-sm"
      >
        <div className="px-2.5 pb-1 pt-1.5 text-[10px] uppercase tracking-wider opacity-45">深色</div>
        {THEMES.filter((t) => t.group === "dark").map(renderItem)}
        <div className="mt-1 border-t border-[var(--nv-border-2)] px-2.5 pb-1 pt-2 text-[10px] uppercase tracking-wider opacity-45">
          浅色
        </div>
        {THEMES.filter((t) => t.group === "light").map(renderItem)}
      </div>
    ) : null;

  return (
    <>
      <div className={`relative inline-flex ${className}`}>
        <button
          ref={btnRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          onContextMenu={(e) => {
            e.preventDefault();
            cycle();
          }}
          aria-label="切换界面风格"
          aria-haspopup="menu"
          aria-expanded={open}
          title={`界面风格：${cur.name}（${cur.desc}）· 右键快速切换下一档`}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-primary)] font-medium hover:border-[var(--nv-border-3)] transition-all duration-300 active:scale-[0.97] px-2.5 py-1.5"
        >
          <Icon name={cur.icon} size={15} />
          <span className="text-xs font-medium whitespace-nowrap">{cur.name}</span>
        </button>
      </div>
      {menu ? createPortal(menu, document.body) : null}
    </>
  );
}

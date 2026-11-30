"use client";

/**
 * 小说侧角色卡 · 头像（2026-11-29）
 *
 * 用户原话：「同步把小说模式的角色卡界面加入可生成头像的设置与角色卡加入头像
 * （完全同步我们的头像后端即可）」。
 *
 * 两件事分开：
 *   `CharacterAvatar`  —— 只负责显示（列表行、卡片头都用它），有图显示图，没图显示首字；
 *   `CharacterPortrait` —— 显示 + 生成 / 换一张 / 导入 / 写一句。
 * 拆开是因为列表里一屏几十行，不该每行都挂一套"生成"控件。
 *
 * 图从 `/api/characters/<id>/avatar?v=<version>` 取：版本号变了 URL 就变，
 * 浏览器缓存自然失效——不在前端另算时间戳，否则每次渲染都重新下载。
 */

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icons";
import { toastError, toastSuccess } from "@/components/ui/toast";

type Size = "sm" | "md" | "lg";

const BOX: Record<Size, string> = {
  sm: "h-7 w-7 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "aspect-[3/4] w-[132px] text-3xl",
};

export function avatarUrl(id: string, version: number): string {
  return `/api/characters/${encodeURIComponent(id)}/avatar?v=${version}`;
}

/** 只显示：有头像显示头像，没有就首字占位；图挂了自动退回占位（不显示破图） */
export function CharacterAvatar({
  id,
  name,
  version,
  size = "sm",
  className = "",
}: {
  id: string;
  name: string;
  version?: number;
  size?: Size;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const v = Number(version || 0);
  const round = size === "lg" ? "rounded-none" : "rounded-full";
  if (v > 0 && !broken) {
    return (
      <img
        src={avatarUrl(id, v)}
        alt={`${name} 的头像`}
        onError={() => setBroken(true)}
        className={`${BOX[size]} ${round} shrink-0 object-cover ${className}`}
      />
    );
  }
  return (
    <span
      className={`${BOX[size]} ${round} flex shrink-0 items-center justify-center bg-[var(--nv-creative-soft)] font-medium text-[var(--nv-creative)] ${className}`}
      aria-hidden
    >
      {name.slice(0, 1) || "?"}
    </span>
  );
}

/** 显示 + 生成 / 换一张 / 导入 / 写一句（只给角色卡编辑页用） */
export function CharacterPortrait({
  characterId,
  name,
  version,
  onChanged,
}: {
  characterId: string;
  name: string;
  version?: number;
  onChanged?: (v: number) => void;
}) {
  const [v, setV] = useState(Number(version || 0));
  const [busy, setBusy] = useState<null | "gen" | "import">(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [roll, setRoll] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const post = async (body: Record<string, unknown>, kind: "gen" | "import", quiet = false) => {
    setBusy(kind);
    try {
      const res = await fetch(`/api/characters/${encodeURIComponent(characterId)}/avatar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "头像保存失败");
      const nv = Number(d.avatarVersion || v + 1);
      setV(nv);
      onChanged?.(nv);
      if (kind === "gen") setRoll((r) => r + 1);
    } catch (e: any) {
      // 自动画失败不弹窗（玩家没点任何东西，弹一个红条只会莫名其妙）；手动点才提示
      if (!quiet) toastError(e?.message || "头像保存失败");
    } finally {
      setBusy(null);
    }
  };

  /**
   * 自动画一张（2026-11-29 用户定：默认开，开关在设置「生图」栏）。
   *
   * 为什么挂在这里、不挂在建卡接口：建卡接口是导入/拆分/agent/预设的总闸，
   * 在那儿挂生图会把一次批量导入变成几十张图。只在「玩家真的打开这张还没立绘的卡」时
   * 画这一张，既不漏人，也不会替玩家乱花钱。
   *
   * 一次会话只试一次：失败（没配 Key、服务商 429）不反复重试烧额度；
   * 手动「生成立绘」按钮始终在，想重试随时点。
   */
  useEffect(() => {
    if (v > 0) return;
    const key = `novel-smith:portrait-auto:${characterId}`;
    try {
      if (sessionStorage.getItem(key) === "1") return;
      sessionStorage.setItem(key, "1");
    } catch {
      /* 无痕模式读不到 sessionStorage：按没试过处理 */
    }
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/settings");
        const d = await res.json();
        if (!alive || d.autoAvatar === false) return;
        await post({ generate: true }, "gen", true);
      } catch {
        /* 设置读不到就当没开这回事——手动按钮还在 */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [characterId]);

  const generate = () => void post({ generate: true, prompt: prompt.trim() || undefined, roll }, "gen");

  const importImage = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => void post({ image: String(reader.result || "") }, "import");
    reader.onerror = () => toastError("读取图片失败");
    reader.readAsDataURL(file);
  };

  return (
    <div className="w-[132px] shrink-0">
      <div className="group relative overflow-hidden border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]">
        {v > 0 ? (
          <img src={avatarUrl(characterId, v)} alt={`${name} 的立绘`} className="aspect-[3/4] w-full object-cover" />
        ) : (
          <div className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-2 bg-[var(--nv-creative-soft)]/40">
            <span className="text-3xl leading-none text-[var(--nv-creative)]/50">{name.slice(0, 1) || "?"}</span>
            <span className="text-[9px] tracking-[0.16em] text-[var(--nv-text-muted)]">尚无立绘</span>
          </div>
        )}
        {busy && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--nv-abyss)]/70 text-[10px] text-[var(--nv-text-secondary)]">
            <Icon name="loader" size={14} className="animate-spin" />
            {busy === "gen" ? "绘制中…" : "导入中…"}
          </div>
        )}
      </div>

      <div className="mt-1.5 flex items-center gap-1">
        <button
          type="button"
          onClick={generate}
          disabled={!!busy}
          className="min-w-0 flex-1 rounded border border-[var(--nv-border-2)] px-1.5 py-1 text-[10px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)]/50 hover:text-[var(--nv-creative)] disabled:opacity-50"
          title="按这张角色档案生成一张立绘（用设置里的生图服务）"
        >
          {busy === "gen" ? "绘制中…" : v > 0 ? "换一张" : "生成立绘"}
        </button>
        <button
          type="button"
          onClick={() => setPromptOpen((x) => !x)}
          className={`shrink-0 rounded border px-1.5 py-1 text-[10px] transition-colors ${
            promptOpen
              ? "border-[var(--nv-creative)]/50 text-[var(--nv-creative)]"
              : "border-[var(--nv-border-2)] text-[var(--nv-text-muted)] hover:text-[var(--nv-text-secondary)]"
          }`}
          title="写一句画面要求"
        >
          一句话
        </button>
      </div>

      {promptOpen && (
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="雪夜，青衫，灯影里半张脸"
          className="mt-1 w-full rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1.5 py-1 text-[10px] text-[var(--nv-text-primary)] outline-none focus:border-[var(--nv-creative)]/50"
        />
      )}

      <div className="mt-1 flex items-center gap-1">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={!!busy}
          className="flex-1 rounded border border-[var(--nv-border-2)] px-1.5 py-1 text-[10px] text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)] disabled:opacity-50"
          title="用本地图片当立绘（PNG / JPG / WEBP）"
        >
          导入图片
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            importImage(f);
          }}
        />
      </div>
    </div>
  );
}

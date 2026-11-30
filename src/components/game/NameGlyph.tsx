"use client";

/**
 * 名字色块（2026-11-30）—— 没图的地方不留空白。
 *
 * 两种用法，别混：
 *   · `<NameGlyph name kind />`：本来就没有图的位置（存档老角色、没建词条的杂物）。
 *   · `useImgFallback(src)`：**以为有图**但加载失败的位置（图被删了、生成失败、接口 404）。
 *     后者必须真的试过才回退——先假设有图，`onError` 之后才换成色块，
 *     否则每次刷新都会先闪一下色块再跳成图。
 *
 * 颜色与字全部来自 `core/game/name-glyph.ts`：同名同色、前后端一致。
 */
import { useEffect, useState } from "react";
import { glyphOf, glyphToneOf } from "@/core/game/name-glyph";

export interface NameGlyphProps {
  name: string;
  /** person 取首字（姓），item 取末字（核心名词） */
  kind?: "person" | "item";
  /** 圆 / 方 / 直角画框（作品集那类竖向画框用 frame） */
  shape?: "circle" | "square" | "frame";
  /** 里面那个字的字号；不给就按容器自动 */
  size?: number;
  className?: string;
  title?: string;
  /** 盖在色块上的角标（数量、「损」这类），由调用方决定 */
  children?: React.ReactNode;
}

export function NameGlyph({
  name,
  kind = "person",
  shape = "square",
  size,
  className = "",
  title,
  children,
}: NameGlyphProps) {
  const tone = glyphToneOf(name);
  const glyph = glyphOf(name, kind);
  return (
    <span
      className={`ng ng--${shape}${className ? ` ${className}` : ""}`}
      style={{
        background: tone.bg,
        color: tone.fg,
        ...(size ? { fontSize: `${size}px` } : {}),
      }}
      title={title ?? name ?? ""}
      aria-hidden={!title}
    >
      <span className="ng-ch">{glyph}</span>
      {children}
    </span>
  );
}

/**
 * 图加载失败就回退成色块。
 *
 * 判据：「有 src 就先试」——只有 `onError` 之后才认为没图。
 * `src` 变化（重画之后 version+1）要重置失败态，否则重画成功也不显示。
 */
export function useImgFallback(src?: string | null) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  return {
    failed: !src || failed,
    onError: () => setFailed(true),
  };
}

/**
 * 有图显示图、没图（或加载失败）显示色块。
 *
 * 图片类名单独给（各处布局不同：行囊要 `object-fit: cover` 填满格子，
 * 立绘要 `object-position: 50% 12%` 保住脸），色块则统一铺满容器。
 */
export function Figure({
  src,
  name,
  kind = "person",
  shape = "square",
  size,
  imgClassName = "",
  alt,
  title,
}: {
  src?: string | null;
  name: string;
  kind?: "person" | "item";
  shape?: "circle" | "square" | "frame";
  size?: number;
  imgClassName?: string;
  alt?: string;
  title?: string;
}) {
  const { failed, onError } = useImgFallback(src);
  if (failed) return <NameGlyph name={name} kind={kind} shape={shape} size={size} title={title} />;
  return (
    <img
      src={src as string}
      alt={alt ?? name}
      className={imgClassName}
      loading="lazy"
      onError={onError}
      title={title}
    />
  );
}

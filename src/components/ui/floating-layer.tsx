"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 浮层挂载点（2026-12-12 用户令：点开的东西不能被别的东西压在前面）。
 *
 * 真机故障的形状：抽屉自身 `z-index: 60`，但它的祖先是 `relative z-10` 的正文容器——
 * 只要祖先带 z-index，就会新建层叠上下文，抽屉的 60 **只在那一层内部有效**；
 * 而顶栏是同级的 `relative z-40`，于是整排顶栏控件（跑团检定 / 战录 / 难度 / 新章）
 * 压在抽屉与遮罩之上。浏览器实测 `elementFromPoint` 在抽屉区域命中的正是 `.zm-topctl`。
 *
 * 调大抽屉的 z-index 治不了：它在别人的上下文里比大小（60 在 z-10 里面，永远输给外面的 40）。
 *
 * 所以把浮层挂到**主题根**上，而不是就地渲染：
 *   - 挂到 body 能解决层级，但会丢掉 `[data-game-theme="paper"]` 作用域（84 条规则，
 *     纸面配色、字体、零圆角全靠它）——抽屉会变成另一个世界的样式；
 *   - 挂到主题根（带 data-game-theme 的那层），既逃出 `z-10` 容器参与外层比较，
 *     又保住了主题继承。
 *
 * 挂载前返回 null（SSR 没有 document），挂载后才 portal——抽屉本身是条件渲染，
 * 首帧两边都空，不产生 hydration 差异。
 */
function pickHost(): HTMLElement {
  if (typeof document === "undefined") return null as unknown as HTMLElement;
  const themed = document.querySelector<HTMLElement>("[data-game-theme]");
  return themed ?? document.body;
}

export function FloatingLayer({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setHost(pickHost());
    return () => setHost(null);
  }, []);

  if (!host) return null;
  return createPortal(children, host);
}

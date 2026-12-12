/**
 * 导入后 AI 精修的全局进度客户端（批 ②）。
 *
 * 设计：SSE 流挂在**模块级单例**上，而不是某个组件——导入对话框关闭、页面跳转
 * 都不会中断后台管线（浏览器对卸载组件的 fetch 会 abort）。进度通过
 * `nf-refine-progress` / `nf-refine-done` window 事件广播，任何页面
 * （角色卡列表、工作台）挂 <RefineProgressBar /> 即可显示，完成后刷新自己的数据。
 */

import { useEffect, useState } from "react";

export interface RefineProgress {
  running: boolean;
  stage: string;
  message: string;
  pct: number;
  done?: { ok: boolean; message?: string; refined?: string[] };
}

let active: AbortController | null = null;
let last: RefineProgress = { running: false, stage: "", message: "", pct: 0 };

function emit() {
  window.dispatchEvent(new CustomEvent("nf-refine-progress", { detail: last }));
}

/** 启动后台精修（fire-and-forget；重复调用会先取消上一次） */
export function startRefine(projectId: string, sourceKey?: string): void {
  active?.abort();
  const ctrl = new AbortController();
  active = ctrl;
  last = { running: true, stage: "load", message: "后台精修启动…", pct: 1 };
  emit();

  void (async () => {
    try {
      const res = await fetch("/api/import/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, sourceKey }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) throw new Error(`精修请求失败（${res.status}）`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (const line of buf.split("\n\n")) {
          const m = line.match(/^data: (.+)$/);
          if (!m) continue;
          try {
            const e = JSON.parse(m[1]) as { type: string; stage?: string; message?: string; pct?: number; ok?: boolean; refined?: string[] };
            if (e.type === "progress") {
              last = { running: true, stage: e.stage ?? "", message: e.message ?? "", pct: e.pct ?? last.pct };
              emit();
            } else if (e.type === "done") {
              last = { running: false, stage: "done", message: e.message ?? "", pct: 100, done: { ok: e.ok ?? true, message: e.message, refined: e.refined } };
              emit();
              window.dispatchEvent(new CustomEvent("nf-refine-done", { detail: last }));
              return;
            }
          } catch {
            /* 忽略不完整帧 */
          }
        }
        buf = "";
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      last = { running: false, stage: "error", message: err instanceof Error ? err.message : String(err), pct: 100, done: { ok: false, message: String(err) } };
      emit();
    } finally {
      active = null;
    }
  })();
}

/** 组件 hook：订阅精修进度 */
export function useRefineProgress(): RefineProgress {
  const [p, setP] = useState<RefineProgress>(last);
  useEffect(() => {
    const on = (e: Event) => setP((e as CustomEvent<RefineProgress>).detail);
    window.addEventListener("nf-refine-progress", on);
    return () => window.removeEventListener("nf-refine-progress", on);
  }, []);
  return p;
}

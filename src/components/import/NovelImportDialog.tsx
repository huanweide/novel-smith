"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Icon } from "@/components/ui/icons";
import { toastError, toastSuccess } from "@/components/ui/toast";
import { describeHttpError, describeStreamError } from "@/lib/stream-error";
import { ImportAssetsPanel } from "@/components/import/ImportAssetsPanel";
import { startRefine } from "@/lib/import/refine-client";

/**
 * 导入小说对话框（Import Novel · M2）
 *
 * 交互取两段式：先 preview 给人看分章结果，确认无误再 commit。
 * 理由很实际——导入是"一次几百个节点"的写操作，分章错了要重导或手动删，
 * 让用户先看一眼比事后补救便宜得多。
 *
 * 编码默认自动；只有在自动解码置信度低（满屏乱码）时，用户才需要手动指定。
 */

interface PreviewChapter {
  index: number;
  title: string;
  wordCount: number;
  preview: string;
  kind: "frontmatter" | "volume" | "chapter";
}

interface PreviewResult {
  ok: boolean;
  title: string;
  encoding: string | null;
  health: {
    chapterCount: number;
    totalWords: number;
    avgWords: number;
    suspiciousShort: number[];
    suspiciousLong: number[];
    frontMatter: number[];
    emptyNodes: number[];
    warnings: string[];
  };
  chapters: PreviewChapter[];
  truncated: boolean;
  warnings: string[];
}

export interface ImportSummary {
  chapters: number;
  words: number;
  characters: number;
  lore: number;
  duplicate: boolean;
}

interface SeededInfo {
  charactersCreated: number;
  charactersSkipped: number;
  loreCreated: number;
  loreSkipped: number;
  commitmentsCreated: number;
  commitmentsSkipped: number;
  digestsUpdated: boolean;
}

const ENCODINGS = [
  { v: "", label: "自动识别（推荐）" },
  { v: "utf-8", label: "UTF-8" },
  { v: "gb18030", label: "GBK / GB18030（国产 txt 常见）" },
  { v: "big5", label: "Big5（繁体）" },
  { v: "utf-16le", label: "UTF-16 LE" },
];

const KIND_LABEL: Record<PreviewChapter["kind"], string> = {
  chapter: "",
  volume: "卷",
  frontmatter: "附录",
};

export function NovelImportDialog({
  open,
  projectId,
  onClose,
  onImported,
  pastedText,
  titleHint,
  autoPreview,
}: {
  open: boolean;
  projectId: string;
  /** 粘贴进来的正文（首页「粘贴」入口用；与文件二选一） */
  pastedText?: string;
  /** 书名兜底（粘贴没有文件名，不能让书名变成「粘贴文本」） */
  titleHint?: string;
  /**
   * 挂载后立刻开始预览分章（2026-12-12 真机）。
   *
   * 首页改成「先粘贴、后下一步」之后，对话框只剩文件选择，于是**用户粘的正文全丢**：
   * 他看到的是一句「点击选择小说文件」，以为白粘了、以为导入没反应。
   * 带正文进来时应当直接把预览跑出来，不让他再做一遍。
   */
  autoPreview?: boolean;
  onClose: () => void;
  /** 落库成功后回调：续写锚点 + 这次到底导进来多少（完成页要用它报数） */
  onImported?: (continueAnchorId: string | null, summary?: ImportSummary) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState("");
  const [regex, setRegex] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [err, setErr] = useState("");
  // M3：默认勾选——导入后不提炼前史，等于项目是空壳，第一次续写必崩
  const [wantExtract, setWantExtract] = useState(true);
  const [seeded, setSeeded] = useState<SeededInfo | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 落库回执：有草稿时先审草稿再回调，所以把摘要存下来，交给完成页报数 */
  const lastSummaryRef = useRef<{ anchorId: string | null; summary: ImportSummary } | null>(null);

  const reset = useCallback(() => {
    setFile(null);
    setPreview(null);
    setErr("");
    setBusy(null);
    setShowAdvanced(false);
    setRegex("");
  }, []);

  /**
   * 草稿处理完（采纳/丢弃）→ 只把结果交上去，**不自己关窗**。
   *
   * 2026-12-12 真机：这里原本还会 `onClose()`，而宿主（首页的导入入口）的 onClose
   * 会把整个弹窗卸载 —— 于是"导入完成 → 三个去处"那一页根本没机会出现，
   * 用户看到的就是「点了确认、然后什么都没发生、书也不见了」。
   * 关窗的时机属于宿主：它要先展示完成页，等用户选完去处再走。
   */
  const finishAfterAssets = useCallback(() => {
    setSeeded(null);
    onImported?.(lastSummaryRef.current?.anchorId ?? null, lastSummaryRef.current?.summary);
  }, [onImported]);

  /** 内容来源：文件优先，其次粘贴正文；两个都没有就不发请求 */
  const appendSource = (fd: FormData) => {
    if (file) {
      fd.append("file", file);
      return true;
    }
    const text = (pastedText || "").trim();
    if (!text) return false;
    fd.append("text", text);
    if (titleHint?.trim()) fd.append("title", titleHint.trim());
    return true;
  };

  const doPreview = useCallback(async () => {
    if (!file && !(pastedText || "").trim()) return;
    setBusy("preview");
    setErr("");
    try {
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("mode", "preview");
      appendSource(fd);
      if (encoding) fd.append("encoding", encoding);
      if (regex.trim()) fd.append("regex", regex.trim());

      const res = await fetch("/api/import/novel", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || json.ok === false) {
        setErr(json.hint ? `${json.error}\n${json.hint}` : (json.error ?? "解析失败"));
        setPreview(null);
        return;
      }
      setPreview(json as PreviewResult);
    } catch (e) {
      const f = describeStreamError(e);
      setErr(f ? `${f.title}：${f.description}` : "网络异常，解析失败");
    } finally {
      setBusy(null);
    }
  }, [file, projectId, encoding, regex, pastedText, titleHint]);

  /**
   * 带着粘贴正文进来时自动预览一次（只跑一次：autoStarted 挡住重复触发）。
   *
   * 为什么不做成「合成事件里顺手调用」：`next()` 是 await 建项目之后才切到本组件，
   * 那一刻按钮的点击事件早已冒泡完毕；等到这里挂载时再发起，才是稳定时机。
   */
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoPreview || autoStarted.current) return;
    if (!(pastedText || "").trim()) return;
    autoStarted.current = true;
    void doPreview();
  }, [autoPreview, pastedText, doPreview]);

  const doCommit = useCallback(async () => {
    if (!file && !(pastedText || "").trim()) return;
    setBusy("commit");
    setErr("");
    try {
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("mode", "commit");
      appendSource(fd);
      if (encoding) fd.append("encoding", encoding);
      if (regex.trim()) fd.append("regex", regex.trim());
      if (wantExtract) fd.append("extractAssets", "1");

      const res = await fetch("/api/import/novel", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || json.ok === false) {
        setErr(json.error ?? "导入失败");
        return;
      }
      if (json.extractWarnings?.length) {
        setErr(json.extractWarnings.join("\n"));
      }
      if (json.assets) setSeeded(json.assets as SeededInfo);

      // 后台 AI 精修（进度条在角色卡界面显示，不阻塞跳转）：
      // 规则提炼已秒级出候选卡，LLM 只补剧情线 + Top-N 主角档案
      startRefine(projectId, json.sourceKey ?? undefined);

      // 有草稿时不直接跳走：先让作者看一眼要审什么，再决定去哪
      const hasDrafts = (json.assets?.charactersCreated ?? 0) + (json.assets?.loreCreated ?? 0) > 0;
      if (json.duplicate) {
        toastSuccess(json.message);
      } else {
        toastSuccess(json.message ?? "导入完成");
      }
      // 回执先存下来：有草稿时要在审完之后才回调，完成页靠它报「导进来多少」
      const summary: ImportSummary = {
        chapters:
          (json.created?.frontmatter ?? 0) + (json.created?.volume ?? 0) + (json.created?.chapter ?? 0),
        words: json.health?.totalWords ?? 0,
        characters: json.assets?.charactersCreated ?? 0,
        lore: json.assets?.loreCreated ?? 0,
        duplicate: Boolean(json.duplicate),
      };
      lastSummaryRef.current = { anchorId: json.continueAnchorId ?? null, summary };
      if (hasDrafts) {
        reset();
        return; // 留在原地，让下面的草稿面板露出来
      }
      /**
       * 无草稿：走同一个出口 finishAfterAssets。
       *
       * 2026-12-12 真机：这里原本自己 `onClose()`，而宿主 onClose 会把整个弹窗卸载，
       * 于是「导入完成 · 三个去处」永远不会出现——用户看到的只是弹窗消失、回到首页。
       * 出口只留一个：交回宿主，由它决定什么时候关。
       */
      finishAfterAssets();
    } catch (e) {
      const f = describeStreamError(e);
      toastError(f ? `${f.title}：${f.description}` : "网络异常，导入失败");
    } finally {
      setBusy(null);
    }
  }, [file, projectId, encoding, regex, wantExtract, pastedText, titleHint, finishAfterAssets, reset]);

  const h = preview?.health;
  /** 带进来的粘贴正文（首页「粘贴」入口）：要在界面上看得见，否则用户以为白粘了 */
  const pasteText = (pastedText || "").trim();
  const pasteLen = pasteText.length;
  const showPasteInsteadOfFile = !file && pasteLen > 0;
  const needsEncodingHelp =
    !!preview &&
    preview.warnings.some((w) => w.includes("置信度低") || w.includes("手动指定编码"));

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) {
          reset();
          onClose();
        }
      }}
      title="导入小说"
      description="支持 txt / markdown / epub / docx。导入后可阅读，也可从最后一章继续写。"
      icon="book"
      size="3xl"
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              if (seeded) {
                finishAfterAssets();
                return;
              }
              reset();
              onClose();
            }}
            disabled={!!busy}
            className="rounded-lg border border-[var(--nv-border)] px-4 py-2 text-sm disabled:opacity-50"
          >
            {seeded ? "稍后再说" : "取消"}
          </button>
          {seeded && (
            <button
              type="button"
              onClick={finishAfterAssets}
              className="rounded-lg bg-[var(--nv-accent)] px-4 py-2 text-sm font-medium text-[var(--nv-accent-fg)]"
            >
              完成，去阅读
            </button>
          )}
          {!preview && !seeded ? (
            <button
              type="button"
              onClick={doPreview}
              disabled={(!file && !(pastedText || "").trim()) || busy !== null}
              className="rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface-2)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {busy === "preview" ? "解析中…" : "解析并预览"}
            </button>
          ) : preview && !seeded ? (
            <button
              type="button"
              onClick={doCommit}
              disabled={busy !== null}
              className="rounded-lg bg-[var(--nv-accent)] px-4 py-2 text-sm font-medium text-[var(--nv-accent-fg)] disabled:opacity-50"
            >
              {busy === "commit"
                ? "导入中…"
                : `确认导入 ${h?.chapterCount ?? 0} 章`}
            </button>
          ) : null}
        </>
      }
    >
      <div className="space-y-4">
        {/* ─── 选文件 ─── */}
        <label className="block cursor-pointer rounded-lg border border-dashed border-[var(--nv-border)] p-6 text-center hover:border-[var(--nv-accent)]">
          <input
            ref={inputRef}
            type="file"
            accept=".txt,.md,.markdown,.epub,.docx,text/plain,application/epub+zip"
            className="hidden"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setErr("");
            }}
          />
          <div className="flex flex-col items-center gap-2">
            <Icon name="upload" className="h-6 w-6 text-[var(--nv-text-muted)]" />
            {file ? (
              <>
                <span className="text-sm font-medium">{file.name}</span>
                <span className="text-xs text-[var(--nv-text-muted)]">
                  {(file.size / 1024 / 1024).toFixed(2)} MB · 点击更换
                </span>
              </>
            ) : showPasteInsteadOfFile ? (
              <>
                <span className="text-sm font-medium">已带上你粘贴的正文</span>
                <span className="text-xs text-[var(--nv-text-muted)]">
                  {pasteLen.toLocaleString()} 字 · 正在按章切分；点这里可改为选文件
                </span>
              </>
            ) : (
              <>
                <span className="text-sm">点击选择小说文件</span>
                <span className="text-xs text-[var(--nv-text-muted)]">
                  txt / markdown / epub / docx，单本上限 50MB
                </span>
              </>
            )}
          </div>
        </label>

        {/* ─── 高级选项 ─── */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-xs text-[var(--nv-text-muted)] underline underline-offset-2"
          >
            {showAdvanced ? "收起" : "解析异常？手动指定编码 / 章节正则"}
          </button>
          {showAdvanced && (
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {file ? (
              <label className="block text-xs">
                <span className="mb-1 block text-[var(--nv-text-secondary)]">文本编码</span>
                <select
                  value={encoding}
                  onChange={(e) => {
                    setEncoding(e.target.value);
                    setPreview(null);
                  }}
                  className="w-full rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface)] px-2 py-1.5 text-sm"
                >
                  {ENCODINGS.map((o) => (
                    <option key={o.v} value={o.v}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              ) : null}
              <label className="block text-xs">
                <span className="mb-1 block text-[var(--nv-text-secondary)]">章节标题正则</span>
                <input
                  value={regex}
                  onChange={(e) => setRegex(e.target.value)}
                  placeholder="如 ^第\\s*[0-9零一二三四五六七八九十]+\\s*章"
                  className="w-full rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface)] px-2 py-1.5 font-mono text-sm"
                />
              </label>
            </div>
          )}
        </div>

        {/* ─── M3：顺带提炼前史 ─── */}
        {!seeded && (
          <label className="flex items-start gap-2 rounded-lg border border-[var(--nv-border)] p-3 text-xs">
            <input
              type="checkbox"
              checked={wantExtract}
              onChange={(e) => setWantExtract(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">导入后顺带提炼前史资产（推荐）</span>
              <div className="mt-0.5 text-[var(--nv-text-muted)]">
                扫描正文里的人物、法宝功法地名和未兑现的伏笔，生成角色卡 / 世界书草稿与时间线摘要。
                草稿默认待审，采纳后才影响写作上下文。跳过这步的话，第一次续写时 AI 读不到前 900 章的人名与伏笔。
              </div>
            </span>
          </label>
        )}

        {needsEncodingHelp && (
          <div className="rounded-lg border border-[var(--nv-warn)]/40 bg-[var(--nv-warn)]/5 p-3 text-xs text-[var(--nv-text-secondary)]">
            正文看着像乱码？在上面「解析异常」里手动指定编码（国产 txt 通常选 GBK / GB18030），然后重新解析。
          </div>
        )}

        {err && (
          <div className="whitespace-pre-line rounded-lg border border-[var(--nv-danger)]/40 bg-[var(--nv-danger)]/5 p-3 text-sm text-[var(--nv-danger)]">
            {err}
          </div>
        )}

        {/* ─── 预览报告（2026-12-12 重做：横向不溢出、术语说人话、可疑章点名）─── */}
        {preview && h && (
          <div className="space-y-3">
            {/* 三格统计：章 / 字 / 章均。编码只在真读了文件时才有意义 */}
            <div className="grid grid-cols-3 gap-2">
              <Stat label="章" value={String(h.chapterCount)} />
              <Stat label="总字数" value={h.totalWords.toLocaleString()} />
              <Stat label="章均" value={h.avgWords.toLocaleString()} />
            </div>
            <div className="text-xs text-[var(--nv-text-muted)]">
              {file ? `来源：${file.name}` : "来源：粘贴的正文"}
              {preview.encoding ? ` · 编码 ${preview.encoding}` : ""}
            </div>

            {/* 可疑章点名：不是"警告一堆"，而是直接说出哪几章可能没切对 */}
            {(h.suspiciousShort.length > 0 || h.suspiciousLong.length > 0) && (
              <div className="rounded-lg border border-[var(--nv-warn)]/40 bg-[var(--nv-warn)]/5 p-3 text-xs">
                <div className="mb-1 font-medium text-[var(--nv-text-secondary)]">这几章可能没切对</div>
                <div className="space-y-0.5 text-[var(--nv-text-secondary)]">
                  {h.suspiciousShort.length > 0 && (
                    <div>
                      偏短（可能是把正文当成了标题）：
                      {h.suspiciousShort.slice(0, 8).map((i) => `第${i}章`).join("、")}
                      {h.suspiciousShort.length > 8 ? ` 等 ${h.suspiciousShort.length} 章` : ""}
                    </div>
                  )}
                  {h.suspiciousLong.length > 0 && (
                    <div>
                      偏长（可能是漏切了章节标题）：
                      {h.suspiciousLong.slice(0, 8).map((i) => `第${i}章`).join("、")}
                      {h.suspiciousLong.length > 8 ? ` 等 ${h.suspiciousLong.length} 章` : ""}
                    </div>
                  )}
                </div>
                <div className="mt-1 text-[var(--nv-text-muted)]">
                  点下面「解析异常」可手动指定章节正则后重新解析；不改也能导入，只是这些章会按现状切。
                </div>
              </div>
            )}

            {/* 标题重复检测：真机上最常见的一种"切错"——同一章被切了两遍 */}
            {(() => {
              const seen = new Map<string, number>();
              for (const c of preview.chapters) {
                const k = (c.title || "").trim();
                if (!k) continue;
                seen.set(k, (seen.get(k) ?? 0) + 1);
              }
              const dups = [...seen.entries()].filter(([, n]) => n > 1);
              if (dups.length === 0) return null;
              return (
                <div className="rounded-lg border border-[var(--nv-warn)]/40 bg-[var(--nv-warn)]/5 p-3 text-xs">
                  <div className="mb-1 font-medium text-[var(--nv-text-secondary)]">有标题重复的章</div>
                  <div className="text-[var(--nv-text-secondary)]">
                    {dups.slice(0, 5).map(([t, n]) => `「${t}」×${n}`).join("、")}
                    {dups.length > 5 ? ` 等 ${dups.length} 组` : ""}
                  </div>
                  <div className="mt-1 text-[var(--nv-text-muted)]">
                    常见原因是同一章标题在正文里又被提到一次。导入后可在写作台删掉多余的那条，或改章节正则重解析。
                  </div>
                </div>
              );
            })()}

            {preview.warnings.length > 0 && (
              <div className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-3 text-xs">
                <div className="mb-1 font-medium text-[var(--nv-text-secondary)]">解析提示</div>
                <ul className="list-disc space-y-0.5 pl-4 text-[var(--nv-text-muted)]">
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 章节清单：标题一行、摘录一行，字数靠右；不再用表格（横着撑爆） */}
            <div className="rounded-lg border border-[var(--nv-border-2)]">
              <div className="max-h-72 overflow-y-auto">
                {preview.chapters.map((c) => {
                  const short = h.suspiciousShort.includes(c.index);
                  const long = h.suspiciousLong.includes(c.index);
                  return (
                    <div
                      key={c.index}
                      className="flex items-start gap-2 border-b border-[var(--nv-border-2)] px-3 py-2 last:border-0"
                    >
                      <span className="w-7 shrink-0 pt-0.5 text-right text-[11px] tabular-nums text-[var(--nv-text-muted)]">
                        {c.index}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-[var(--nv-text-primary)]">
                            {c.title}
                          </span>
                          {KIND_LABEL[c.kind] && (
                            <span className="shrink-0 rounded border border-[var(--nv-border-2)] px-1 text-[10px] text-[var(--nv-text-muted)]">
                              {KIND_LABEL[c.kind]}
                            </span>
                          )}
                          {(short || long) && (
                            <span className="shrink-0 rounded bg-[var(--nv-warn)]/15 px-1 text-[10px] text-[var(--nv-warn)]">
                              {short ? "偏短" : "偏长"}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[var(--nv-text-muted)]">{c.preview}</div>
                      </div>
                      <span className="shrink-0 pt-0.5 text-[11px] tabular-nums text-[var(--nv-text-muted)]">
                        {c.wordCount} 字
                      </span>
                    </div>
                  );
                })}
              </div>
              {preview.truncated && (
                <div className="border-t border-[var(--nv-border-2)] px-3 py-1.5 text-xs text-[var(--nv-text-muted)]">
                  只显示前 100 章，导入时仍是全部 {h.chapterCount} 章
                </div>
              )}
            </div>
          </div>
        )}

        {/* ─── M3：前史草稿面板 ─── */}
        {seeded && (
          <ImportAssetsPanel
            projectId={projectId}
            seeded={seeded}
            /**
             * 采纳 / 丢弃 之后必须走 finishAfterAssets。
             *
             * 2026-12-12 真机（用户原话「点了采纳之后完全结束，没有之后了」）：
             * 这里原本只 `setSeeded(null) + toast`，于是面板一消失、`onImported`
             * 从未被调用，宿主永远拿不到「导入完成」，三个去处自然不出现。
             */
            onDone={() => finishAfterAssets()}
          />
        )}
      </div>
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[var(--nv-border)] px-3 py-2">
      <div className="text-xs text-[var(--nv-text-muted)]">{label}</div>
      <div className="mt-0.5 text-base font-medium tabular-nums">{value}</div>
    </div>
  );
}

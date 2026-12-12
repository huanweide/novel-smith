"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { Icon } from "@/components/ui/icons";
import { toastError, toastSuccess } from "@/components/ui/toast";
import { describeStreamError } from "@/lib/stream-error";
import { NovelImportDialog, type ImportSummary } from "./NovelImportDialog";
import { BatchImportPanel } from "./BatchImportPanel";

interface ProjectRow {
  id: string;
  name: string;
}

/**
 * 「导入小说」入口弹窗（Import Novel · M2；2026-12-12 端到端重排）
 *
 * ## 为什么重排（用户反馈「端到端不行、不符合导入」）
 *
 * 旧版把顺序摆反了：先让你选文件，再问「新建项目 / 已有项目」，最后才「下一步」。
 * 而实际上**目标要先定**——不定目标根本无处落库；文件名又会自动填成项目名，
 * 于是用户常在建完项目后才发现名字要改。现在按 1 放到哪 → 2 内容 → 预览 三段走。
 *
 * 另外补两样旧版没有的：
 *   · **粘贴正文**：不是每本书都在硬盘上（网页上扒的、别人发的一段文字）。
 *     写作区早就支持粘贴，首页却没有——同一件事两个入口能力不一样是错。
 *   · **完成页报数**：导进来多少章、多少字、出了几张前史草稿，然后给三个去处
 *     （阅读 / 写作台 / 游戏）。旧版只有两个按钮，也不说导了多少。
 */
export function NovelImportLauncher({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [target, setTarget] = useState<string>("");
  const [newName, setNewName] = useState("");
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [ready, setReady] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [step, setStep] = useState<"pick" | "import" | "batch">("pick");
  const fileRef = useRef<HTMLInputElement>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  /** 内容来源：文件 / 粘贴（二选一，后选的把前一个清掉，避免"我明明粘了它却读了文件"） */
  const [source, setSource] = useState<"file" | "paste">("file");
  const [pasteText, setPasteText] = useState("");
  const [imported, setImported] = useState<{
    projectId: string;
    anchorId: string | null;
    summary?: ImportSummary;
  } | null>(null);

  useEffect(() => {
    if (!open || step !== "pick") return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/projects");
        const json = await res.json();
        if (!alive) return;
        const list: ProjectRow[] = Array.isArray(json)
          ? json.map((p: { id: string; title?: string; name?: string }) => ({
              id: p.id,
              name: p.title ?? p.name ?? "未命名",
            }))
          : [];
        setProjects(list);
      } catch {
        /* 列表拉不到不阻断：还能新建 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, step]);

  const pickFile = useCallback((f: File | null) => {
    setPendingFile(f);
    if (f) {
      setSource("file");
      // 默认用文件名（去扩展名）当新项目名，用户可改
      setNewName(f.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 60));
      setMode("new");
      setReady(null);
    }
  }, []);

  /** 多于一本 → 批量模式；一本 → 走原来的两步流程（不折腾用户） */
  const pickFiles = useCallback(
    (list: FileList | null) => {
      const arr = Array.from(list ?? []);
      if (arr.length > 1) {
        setFiles(arr);
        setStep("batch");
        return;
      }
      setFiles([]);
      pickFile(arr[0] ?? null);
    },
    [pickFile],
  );

  const ensureProject = useCallback(async (): Promise<string | null> => {
    if (mode === "existing") {
      if (!target) {
        setErr("请选择一个项目");
        return null;
      }
      return target;
    }
    const name = newName.trim();
    if (!name) {
      setErr("请给新项目起个名字");
      return null;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const json = await res.json();
      if (!res.ok || !json.id) {
        setErr(json.error ?? "创建项目失败");
        return null;
      }
      setProjects((p) => [...p, { id: json.id, name }]);
      return json.id as string;
    } catch (e) {
      const f = describeStreamError(e);
      setErr(f ? `${f.title}：${f.description}` : "网络异常，创建项目失败");
      return null;
    } finally {
      setBusy(false);
    }
  }, [mode, target, newName]);

  const hasContent = source === "paste" ? pasteText.trim().length >= 30 : Boolean(pendingFile);

  const next = useCallback(async () => {
    if (!hasContent) {
      setErr(source === "paste" ? "正文太短（最少 30 字）" : "请选择小说文件，或粘贴正文");
      return;
    }
    const pid = await ensureProject();
    if (!pid) return;
    setReady(pid);
    setStep("import");
  }, [hasContent, source, ensureProject]);

  const done = useCallback(
    (anchorId: string | null, summary?: ImportSummary) => {
      if (!ready) return;
      // 导入完成 → 先选去处：小说模式（阅读/续写）、写作台、或游戏模式（从这本书派生游戏本）。
      setImported({ projectId: ready, anchorId, summary });
    },
    [ready],
  );

  const enterNovel = useCallback(() => {
    if (!imported) return;
    router.push(
      imported.anchorId ? `/read/${imported.projectId}?node=${imported.anchorId}` : `/read/${imported.projectId}`,
    );
  }, [imported, router]);

  const enterGame = useCallback(async () => {
    if (!imported) return;
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/game/saga", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "derive", projectId: imported.projectId }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErr(json.error ?? "派生游戏本失败");
        return;
      }
      const inbook = Number(json.saga?.importedChapterCount ?? 0);
      toastSuccess(
        inbook > 0
          ? `已把这 ${inbook} 章作为前史带进游戏本，开局章排在它们之后`
          : "游戏本已建好",
      );
      router.push(`/gamesaga/${json.saga.id}`);
    } catch {
      setErr("派生游戏本失败，请重试");
    } finally {
      setBusy(false);
    }
  }, [imported, router]);

  // ─── 完成页 ───────────────────────────────────────────
  if (imported) {
    return (
      <Modal open={open} onClose={onClose} title="导入完成" icon="check">
        <div className="space-y-3 p-1">
          {imported.summary ? (
            <div className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-3 py-2 text-xs text-[var(--nv-text-secondary)]">
              已导入 {imported.summary.chapters} 章 · {(imported.summary.words || 0).toLocaleString()} 字
              {imported.summary.characters > 0 || imported.summary.lore > 0
                ? ` · 前史草稿：角色 ${imported.summary.characters} / 世界 ${imported.summary.lore}`
                : ""}
              {imported.summary.duplicate ? "（这本书此前导入过，未重复创建）" : ""}
            </div>
          ) : null}
          <p className="text-sm text-[var(--nv-text-secondary)]">接下来想怎么用这本书？</p>
          {err && <p className="text-xs text-[var(--nv-creative)]">{err}</p>}
          <div className="grid gap-2">
            <button
              onClick={enterNovel}
              className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-4 text-left hover:border-[var(--nv-accent)]"
            >
              <span className="block text-sm font-medium text-[var(--nv-text-primary)]">继续写小说</span>
              <span className="block text-xs text-[var(--nv-text-tertiary)] mt-1">进阅读器，从最后一章接着往下写</span>
            </button>
            <button
              onClick={() => router.push(`/workspace/${imported.projectId}`)}
              className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-4 text-left hover:border-[var(--nv-accent)]"
            >
              <span className="block text-sm font-medium text-[var(--nv-text-primary)]">进写作台</span>
              <span className="block text-xs text-[var(--nv-text-tertiary)] mt-1">看大纲、改章节、给全本一键补表</span>
            </button>
            <button
              onClick={() => void enterGame()}
              disabled={busy}
              className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-4 text-left hover:border-[var(--nv-accent)] disabled:opacity-50"
            >
              <span className="block text-sm font-medium text-[var(--nv-text-primary)]">
                {busy ? "正在派生…" : "进入游戏模式"}
              </span>
              <span className="block text-xs text-[var(--nv-text-tertiary)] mt-1">
                从这本书派生游戏本：角色与世界书带过去，导入的章节作为前史入册，开局章排在其后
              </span>
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  if (step === "batch") {
    return (
      <BatchImportPanel
        open
        files={files}
        projects={projects}
        onClose={() => {
          setStep("pick");
          setFiles([]);
          onClose();
        }}
      />
    );
  }

  if (step === "import" && ready) {
    return (
      <NovelImportDialog
        open
        projectId={ready}
        pastedText={source === "paste" ? pasteText : undefined}
        titleHint={newName}
        // 带正文进来就直接开始切章预览：否则用户看到的是「点击选择小说文件」，
        // 以为刚才粘的东西白粘了、以为导入没反应（2026-12-12 真机复现）
        autoPreview={source === "paste"}
        onClose={() => {
          setStep("pick");
          setPendingFile(null);
          setReady(null);
          onClose();
        }}
        onImported={done}
      />
    );
  }

  // ─── 第一步：放到哪 + 内容 ─────────────────────────────
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="导入小说"
      description="把一本已经写完的书带进来：按章切开后可直接读、可直接续写，也可以从它派生游戏本。"
      icon="book"
      size="lg"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--nv-border)] px-4 py-2 text-sm"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void next()}
            disabled={!hasContent || busy}
            className="rounded-lg bg-[var(--nv-accent)] px-4 py-2 text-sm font-medium text-[var(--nv-accent-fg)] disabled:opacity-50"
          >
            {busy ? "处理中…" : pendingFile && source === "file" ? "预览分章" : "下一步：预览分章"}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        {/* 1 · 放到哪（必须先定：不定目标无处落库） */}
        <section>
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--nv-primary-soft)] text-[11px] font-medium text-[var(--nv-primary)]">
              1
            </span>
            <span className="text-sm font-medium text-[var(--nv-text-secondary)]">这本书放到哪</span>
          </div>
          <div className="flex gap-2">
            {(
              [
                { k: "new" as const, label: "新建一个项目" },
                { k: "existing" as const, label: "放进已有项目" },
              ]
            ).map((o) => (
              <button
                key={o.k}
                type="button"
                onClick={() => setMode(o.k)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  mode === o.k
                    ? "border-[var(--nv-accent)] bg-[var(--nv-primary-soft)] text-[var(--nv-primary)]"
                    : "border-[var(--nv-border)] text-[var(--nv-text-secondary)]"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>

          <div className="mt-2">
            {mode === "new" ? (
              <label className="block text-xs">
                <span className="mb-1 block text-[var(--nv-text-secondary)]">新项目名称</span>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="给这本书起个名字（选文件后会自动填文件名）"
                  className="w-full rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface)] px-3 py-2 text-sm"
                />
              </label>
            ) : (
              <label className="block text-xs">
                <span className="mb-1 block text-[var(--nv-text-secondary)]">目标项目</span>
                <select
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  className="w-full rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface)] px-3 py-2 text-sm"
                >
                  <option value="">请选择…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-[var(--nv-text-muted)]">
                  同一本书重复导入会被识别并跳过，不会产生第二份。
                </span>
              </label>
            )}
          </div>
        </section>

        {/* 2 · 内容 */}
        <section>
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--nv-primary-soft)] text-[11px] font-medium text-[var(--nv-primary)]">
              2
            </span>
            <span className="text-sm font-medium text-[var(--nv-text-secondary)]">内容从哪来</span>
          </div>
          <div className="mb-2 flex gap-2">
            {(
              [
                { k: "file" as const, label: "选文件" },
                { k: "paste" as const, label: "粘贴正文" },
              ]
            ).map((o) => (
              <button
                key={o.k}
                type="button"
                onClick={() => {
                  setSource(o.k);
                  setErr("");
                  if (o.k === "paste") setPendingFile(null);
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs ${
                  source === o.k
                    ? "border-[var(--nv-accent)] bg-[var(--nv-primary-soft)] text-[var(--nv-primary)]"
                    : "border-[var(--nv-border)] text-[var(--nv-text-muted)]"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>

          {source === "file" ? (
            <label className="block cursor-pointer rounded-lg border border-dashed border-[var(--nv-border)] p-6 text-center hover:border-[var(--nv-accent)]">
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.md,.markdown,.epub,.docx"
                className="hidden"
                multiple
                onChange={(e) => pickFiles(e.target.files)}
              />
              <div className="flex flex-col items-center gap-2">
                <Icon name="upload" className="h-6 w-6 text-[var(--nv-text-muted)]" />
                <span className="text-sm font-medium">
                  {pendingFile ? pendingFile.name : "点击选择小说文件（可多选批量导入）"}
                </span>
                {pendingFile ? (
                  <span className="text-xs text-[var(--nv-text-muted)]">
                    {(pendingFile.size / 1024 / 1024).toFixed(2)} MB · 点击可更换
                  </span>
                ) : (
                  <span className="text-xs text-[var(--nv-text-muted)]">txt / markdown / epub / docx，单本上限 50MB</span>
                )}
              </div>
            </label>
          ) : (
            <textarea
              value={pasteText}
              onChange={(e) => {
                setPasteText(e.target.value);
                setErr("");
                // 粘贴时项目名没填过就按首章标题兜一下，避免一堆「未命名」
                if (!newName.trim()) {
                  const first = e.target.value.split("\n").find((l) => l.trim().length > 0);
                  if (first && first.trim().length <= 40) setNewName(first.trim().replace(/^第[0-9零一二三四五六七八九十百]+章[\s:：、]*/, "").slice(0, 40) || "");
                }
              }}
              rows={10}
              placeholder={`在这里粘贴正文（会按「第X章」这类标题自动切章）
例如：
第1章 山雨
他推门进来，肩上带着雨。
第2章 灯下
屋里只有一盏灯。`}
              className="w-full rounded-lg border border-[var(--nv-border)] bg-[var(--nv-surface)] px-3 py-2 font-mono text-xs"
            />
          )}
          {source === "paste" && (
            <p className="mt-1 text-xs text-[var(--nv-text-muted)]">
              {pasteText.trim().length > 0 ? `${pasteText.trim().length} 字` : "至少 30 字"} · 会按章节标题切开后预览
            </p>
          )}
        </section>

        {err && (
          <div className="rounded-lg border border-[var(--nv-danger)]/40 bg-[var(--nv-danger)]/5 p-3 text-sm text-[var(--nv-danger)]">
            {err}
          </div>
        )}
      </div>
    </Modal>
  );
}

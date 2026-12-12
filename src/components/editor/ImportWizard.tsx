"use client";

import { useState, useRef, useEffect } from "react";
import { parseManuscriptToText } from "@/lib/manuscript-parse";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icons";
import { Modal } from "@/components/ui/Modal";
import { confirmDialog } from "@/components/ui/toast";
import { describeStreamError, describeHttpError } from "@/lib/stream-error";
import { detectImportKind, buildImportChecklist } from "@/lib/import/golden-flow";
import type { CharacterRole } from "@/core/types";
import { CHARACTER_ROLE_LABEL } from "@/lib/character-parse";

// ─── 类型 ────────────────────────────────────────────────────

interface DetectedChapter {
  volumeTitle?: string;
  chapterTitle: string;
  order: number;
  content: string;
  wordCount: number;
  contentSnippet: string;
}

interface ExtractedChar {
  name: string;
  aliases?: string[];
  role?: string;
  personality?: string[];
  appearance?: Record<string, string>;
  background?: string;
  dialogueStyle?: Record<string, unknown>;
  hiddenMotives?: string[];
  age?: string;
  gender?: string;
}

interface ExtractedLore {
  title: string;
  category?: string;
  keys?: string[];
  content?: string;
}

interface ExtractedStyle {
  avgSentenceLength?: number;
  dialogueRatio?: number;
  descriptionRatio?: number;
  actionRatio?: number;
  povType?: string;
  narrativeDistance?: string;
  tonalMarkers?: Record<string, number>;
  lexicalFeatures?: Record<string, number>;
  styleDescription?: string;
  sampleText?: string;
}

interface ParseResult {
  detectedChapters: DetectedChapter[];
  extractedCharacters: ExtractedChar[];
  extractedLoreEntries: ExtractedLore[];
  extractedStyle: ExtractedStyle;
  status?: "completed" | "partial" | "failed";
  meta: {
    chapterCount?: number;
    characterCount?: number;
    loreCount?: number;
    volumeMode?: boolean;
    worldFailed?: boolean;
    failedChunks?: number;
    estimatedTotal?: number;
  };
}

type Step = "input" | "parsing" | "preview" | "committing" | "done";

/**
 * 导入类型四档。
 *
 * `chapters` 是 2026-12-12 新增的第四档：正则切章 + 按序整本落库，零 LLM。
 * 它与另外三档的差别不在「要不要 AI」，而在**产出什么**——
 * 前三档产出的是角色/世界观/文风卡（auto 承诺切章但后端从来没切过），
 * 这一档只产出章节，秒级回显，先让作者看见书的骨架。
 */
type ImportMode = "auto" | "settings" | "quick" | "chapters";

// ─── 组件 ────────────────────────────────────────────────────

export function ImportWizard({
  projectId,
  onClose,
  onImported,
  initialMode = "auto",
  existingNames = [],
  chapterApi,
  allowedModes,
}: {
  projectId: string;
  onClose: () => void;
  onImported: () => void;
  initialMode?: ImportMode;
  /** 已有角色/设定名：用于展示「补充而非覆盖」的检测摘要（小说与游戏模式共用） */
  existingNames?: string[];
  /**
   * 第四档的落点（可选）。
   *
   * 不传 → 走小说侧的 `/api/import/novel`，章节落成 StoryNode；
   * 传了 → 由调用方决定落哪（游戏本传的是游戏章节接口，一条一章进 GameSagaChapter）。
   * 这一层抽象的意义：切章逻辑只有一份，落点属于调用方的领域。
   */
  chapterApi?: (payload: {
    text: string;
    mode: "preview" | "commit";
    chapters?: number[];
  }) => Promise<Record<string, unknown>>;
  /** 只开放哪几档：游戏本没有关联项目时只能走「章节」这一档 */
  allowedModes?: ImportMode[];
}) {
  const [step, setStep] = useState<Step>("input");
  const [rawText, setRawText] = useState("");
  const [volumeMode, setVolumeMode] = useState(true);
  const [importMode, setImportMode] = useState<ImportMode>(initialMode);
  /** 「识别章节」这一档的切章报告：全书章数、被截断的预览、切章警告 */
  const [chapterNote, setChapterNote] = useState<{
    title: string;
    totalChapters: number;
    truncated: boolean;
    warnings: string[];
  } | null>(null);
  // 黄金逻辑：文本变化时自动判定导入类型；用户手动点过之后不再抢他的选择。
  const [modeTouched, setModeTouched] = useState(false);
  const [result, setResult] = useState<ParseResult | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  // 用户编辑状态
  const [editedChapters, setEditedChapters] = useState<DetectedChapter[]>([]);
  const [editedCharacters, setEditedCharacters] = useState<ExtractedChar[]>([]);
  const [editedLore, setEditedLore] = useState<ExtractedLore[]>([]);
  const [selectedChapters, setSelectedChapters] = useState<Set<number>>(new Set());
  const [selectedChars, setSelectedChars] = useState<Set<number>>(new Set());
  const [selectedLore, setSelectedLore] = useState<Set<number>>(new Set());

  // SSE进度跟踪
  const [progressSteps, setProgressSteps] = useState<Array<{ stage: string; message: string; time: string }>>([]);
  const [currentStage, setCurrentStage] = useState("");
  const [charsFound, setCharsFound] = useState(0);
  const [loreFound, setLoreFound] = useState(0);
  const [parsePct, setParsePct] = useState(0);
  const [chunkDone, setChunkDone] = useState(0);
  const [chunkTotal, setChunkTotal] = useState(0);
  const [isSettings, setIsSettings] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // 自动识别只做一次默认选择：书稿→自动检测，设定文本→设定三卡，编号人名→快速直写。
  useEffect(() => {
    if (modeTouched || !rawText.trim()) return;
    const kind = detectImportKind(rawText);
    const want: ImportMode = kind === "roster" ? "quick" : kind === "settings" ? "settings" : "auto";
    // 只开放了几档时，自动判定的结果可能不在开放范围里（游戏本无项目时只能切章）
    if (allowedModes && !allowedModes.includes(want)) return;
    setImportMode(want);
  }, [rawText, modeTouched, allowedModes]);

  // 初始档位不在开放范围里 → 落到第一个可用档（否则按钮点下去会撞到不存在的通路）
  useEffect(() => {
    if (!allowedModes || allowedModes.length === 0) return;
    if (!allowedModes.includes(importMode)) setImportMode(allowedModes[0]!);
  }, [allowedModes, importMode]);

  const checklist = rawText.trim().length >= 30
    ? buildImportChecklist(rawText, existingNames)
    : null;

  // ─── 文件拖放 ──────────────────────────────────────────

  const handleFileDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) readFile(file);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) readFile(file);
  };

  const readFile = (file: File) => {
    const name = file.name.toLowerCase();
    if (!name.endsWith(".txt") && !name.endsWith(".md") && !name.endsWith(".epub") && !name.endsWith(".docx")) {
      setError("只支持 .txt / .md / .epub / .docx 文件");
      return;
    }
    // epub / docx 在浏览器端用 jszip 解压提取纯文本，再喂给现有提取流程
    if (name.endsWith(".epub") || name.endsWith(".docx")) {
      setError("");
      setMessage(`正在解析 ${name.endsWith(".epub") ? "EPUB" : "DOCX"} 文件…`);
      parseManuscriptToText(file)
        .then((text) => {
          if (text.trim().length < 30) { setError("解析出的正文太短，可能不是有效的书稿文件"); setMessage(""); return; }
          setRawText(text);
          setMessage("");
        })
        .catch((e) => { setError(e instanceof Error ? e.message : "解析文件失败"); setMessage(""); });
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      setRawText(e.target?.result as string);
      setError("");
    };
    reader.readAsText(file);
  };

  // ─── 断线恢复：挂载时若上次有未完成的导入任务，轮询恢复 ──────────
  useEffect(() => {
    const key = "nf-import-task-" + projectId;
    const savedTaskId = sessionStorage.getItem(key);
    if (!savedTaskId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/import/${savedTaskId}`);
        if (!res.ok) { sessionStorage.removeItem(key); return; }
        const task = await res.json();
        if (stopped) return;
        if (task.status === "parsing" || task.status === "pending") {
          if (typeof task.progress === "number") setParsePct(task.progress);
          setCurrentStage(task.status === "pending" ? "等待开始" : "恢复中…");
          return;
        }
        if (task.status === "completed" && task.result) {
          const r = task.result as {
            characters?: unknown[];
            lore?: unknown[];
            style?: Record<string, unknown>;
            chapters?: DetectedChapter[];
          };
          const chars = (r.characters || []) as ExtractedChar[];
          const lore = (r.lore || []) as ExtractedLore[];
          // 章节也在任务结果里（后端切好章一起存），断线恢复后仍能直接落库，
          // 否则恢复一次就丢了整本书的章节
          const chapters = (r.chapters || []) as DetectedChapter[];
          setResult({
            detectedChapters: chapters,
            extractedCharacters: chars,
            extractedLoreEntries: lore,
            extractedStyle: (r.style || {}) as ExtractedStyle,
            meta: { chapterCount: chapters.length, characterCount: chars.length, loreCount: lore.length, volumeMode: false },
          });
          setEditedChapters(chapters);
          setEditedCharacters(chars);
          setEditedLore(lore);
          setSelectedChapters(new Set(chapters.map((_, i) => i)));
          setSelectedChars(new Set(chars.map((_, i) => i)));
          setSelectedLore(new Set(lore.map((_, i) => i)));
          setProgressSteps((prev) => [...prev, { stage: "complete", message: `✅ 恢复完成！${chapters.length}章，${chars.length}个角色，${lore.length}个词条`, time: new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" }) }]);
          sessionStorage.removeItem(key);
          setStep("preview");
          return;
        }
        if (task.status === "failed") {
          sessionStorage.removeItem(key);
          setError(task.error || "导入任务失败");
          setStep("input");
        }
      } catch {
        // 网络错误，下一轮再试
      }
    };
    setStep("parsing");
    setParsePct(0);
    setCurrentStage("恢复中…");
    tick();
    const timer = setInterval(tick, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [projectId]);

  // ─── 快速导入（SSE 流式进度）────────────────────────

  const [quickLoading, setQuickLoading] = useState(false);
  const [quickResult, setQuickResult] = useState("");
  const [quickStage, setQuickStage] = useState("");       // 当前阶段描述
  const [quickPct, setQuickPct] = useState(0);             // 进度条 0-100
  const [quickCharList, setQuickCharList] = useState<Array<{ name: string; preview: string }>>([]);
  const [quickDiag, setQuickDiag] = useState("");          // 诊断信息

  const handleQuickImport = async () => {
    if (rawText.trim().length < 20) { setError("文本太短（最少20字）"); return; }
    setQuickLoading(true);
    setError("");
    setQuickResult("");
    setQuickStage("connecting");
    setQuickPct(0);
    setQuickCharList([]);
    setQuickDiag("");

    try {
      const res = await fetch("/api/import/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, rawText }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const failure = describeHttpError(res.status, err);
        setError(`${failure.title}：${failure.description}`);
        setQuickLoading(false);
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("无法获取响应流");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";

        for (const chunk of chunks) {
          if (!chunk.trim()) continue;
          const dataLine = chunk.split("\n").find(l => l.trim().startsWith("data: "));
          if (!dataLine) continue;
          try {
            const event = JSON.parse(dataLine.trim().slice(6));

            if (event.type === "progress") {
              setQuickStage(event.message || event.stage || "");
              if (event.pct !== undefined) setQuickPct(event.pct as number);
              if (event.characters) {
                setQuickCharList(event.characters as Array<{ name: string; preview: string }>);
              }
              // 捕获诊断信息
              if (event.parsedCount !== undefined) {
                setQuickDiag(`正则匹配: ${event.parsedCount}个 | 文本: ${event.textLength?.toLocaleString()}字 ${event.totalLines}行${event.sampleNames ? ` | 前10: ${(event.sampleNames as string[]).join(", ")}` : ""}`);
              }
            } else if (event.type === "done") {
              // 补诊断
              if (event.parsedCount !== undefined) {
                setQuickDiag(`解析: ${event.parsedCount}→合并: ${event.mergedCount}→写入: +${event.created || 0}新 📎${event.updated || 0}追加`);
              }
              setQuickPct(100);
              setQuickResult(event.message || "");
              setQuickStage("✅ 完成");
              setToast(event.message || "导入完成");
              setQuickLoading(false);
              // 保存导入的角色名列表供展示
              if (event.characterNames && Array.isArray(event.characterNames)) {
                setQuickCharList(event.characterNames.map((n: string) => ({ name: n, preview: "" })));
              }
              // 后台刷新数据，不关窗——让用户看到结果
              onImported();
            } else if (event.type === "error") {
              setError(event.message || "导入失败");
              setQuickLoading(false);
            }
          } catch { /* skip malformed SSE */ }
        }
      }
    } catch (e) {
      const failure = describeStreamError(e);
      if (failure) setError(`${failure.title}：${failure.description}`);
    } finally {
      setQuickLoading(false);
    }
  };

  // ─── 第四档：识别章节 · 逐章放入（零 LLM）──────────────
  //
  // 走 preview/commit 两段式：同一套正则切章器，落点由 chapterApi 决定
  //（小说侧写 StoryNode，游戏本写 GameSagaChapter），所以切章逻辑只有一份。
  // 与「AI 分析」那条路的区别只有一点——这里不抽角色与设定，所以不需要等模型。

  /** 统一的第四档调用：有外部落点走外部，否则走小说侧导入接口 */
  const callChapterApi = async (
    kind: "preview" | "commit",
    chapters?: number[],
  ): Promise<Record<string, any>> => {
    if (chapterApi) {
      const out = await chapterApi({ text: rawText, mode: kind, ...(chapters?.length ? { chapters } : {}) });
      return out || {};
    }
    const form = new FormData();
    form.set("projectId", projectId);
    form.set("mode", kind);
    form.set("text", rawText);
    form.set("normalize", "1");
    /**
     * 顺带提炼前史资产（2026-12-12 用户反馈「点了下一步又要我重新粘一遍去解析角色卡」）：
     * 同一份正文已经在这里了，就不该让作者为了角色卡再粘一次。
     * 走的是**规则提炼**（extract-assets，零 LLM、只摘正文里写到的），所以不会瞎编；
     * 草稿默认待审，采纳后才影响写作。
     */
    if (kind === "commit") form.set("extractAssets", "1");
    if (chapters?.length) form.set("chapters", chapters.join(","));
    const res = await fetch("/api/import/novel", { method: "POST", body: form });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ...data, _status: res.status };
  };

  const handleChapterPreview = async () => {
    if (rawText.trim().length < 50) {
      setError("文本太短（最少50字）");
      return;
    }
    setStep("parsing");
    setError("");
    setProgressSteps([]);
    setCurrentStage("切章");
    setCharsFound(0);
    setLoreFound(0);
    setChunkDone(0);
    setChunkTotal(0);
    setIsSettings(false);
    setParsePct(20);

    try {
      const data = await callChapterApi("preview");
      setParsePct(100);

      if (data.ok === false || data.error) {
        setError(
          String(data.error || "切章失败") +
            (typeof data.hint === "string" ? `\n${data.hint}` : ""),
        );
        setStep("input");
        return;
      }

      const raw = (data.chapters || []) as Array<{
        index: number; title: string; wordCount: number; preview: string; kind: string;
      }>;
      const chapters: DetectedChapter[] = raw.map((c) => ({
        chapterTitle: c.title || `第 ${c.index} 章`,
        order: c.index,
        // 预览只带前 200 字：这一档的正文不进前端编辑，落库时按原文重新提交，
        // 所以这里不必（也不该）装成完整正文。
        content: c.preview || "",
        wordCount: c.wordCount || 0,
        contentSnippet: c.preview || "",
        volumeTitle: c.kind === "volume" ? "卷名页" : undefined,
      }));

      setChapterNote({
        title: String(data.title || ""),
        totalChapters: Number(data.totalChapters || chapters.length),
        truncated: Boolean(data.truncated),
        warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
      });      setResult({
        detectedChapters: chapters,
        extractedCharacters: [],
        extractedLoreEntries: [],
        extractedStyle: {},
        meta: {
          chapterCount: Number(data.totalChapters || chapters.length),
          characterCount: 0,
          loreCount: 0,
          volumeMode: false,
        },
      });
      setEditedChapters(chapters);
      setEditedCharacters([]);
      setEditedLore([]);
      setSelectedChapters(new Set(chapters.map((_, i) => i)));
      setSelectedChars(new Set());
      setSelectedLore(new Set());
      setCurrentStage("complete");
      setStep("preview");
    } catch (err) {
      const failure = describeStreamError(err);
      setError(failure ? `${failure.title}：${failure.description}` : "切章失败，请重试");
      setStep("input");
    }
  };

  const handleChapterCommit = async () => {
    setStep("committing");
    setCommitProgress([]);
    setCommitStats({});
    setToast("");

    // 全选＝整本落库（预览只回前 100 章，超出的章节也必须进库）；
    // 只选了一部分才带 chapters 参数。
    const allSelected = editedChapters.length > 0 && selectedChapters.size === editedChapters.length;
    const pickedIndices = editedChapters.filter((_, i) => selectedChapters.has(i)).map((c) => c.order);

    setCommitProgress([{ stage: "split", message: `按原书顺序写入 ${allSelected ? "全书章节" : `${pickedIndices.length} 章`}…` }]);

    try {
      const data = await callChapterApi(
        "commit",
        // 全选时不传：预览只回前 100 章，超出的章节也必须进库
        allSelected ? undefined : pickedIndices,
      );

      if (data.ok === false || data.error) {
        setError(String(data.error || "写入失败"));
        setStep("preview");
        return;
      }

      const msg = String(data.message || "导入完成");
      setCommitProgress((prev) => [...prev, { stage: "done", message: msg }]);
      for (const w of (data.extractWarnings as string[] | undefined) || []) {
        setCommitProgress((prev) => [...prev, { stage: "warn", message: w }]);
      }
      setMessage(msg);
      setToast(`✅ ${msg}`);
      onImported();
      setStep("done");
    } catch (err) {
      const failure = describeStreamError(err);
      if (failure) setError(`${failure.title}：${failure.description}`);
      setStep("preview");
    }
  };

  // ─── SSE 流式解析 ──────────────────────────────────────

  const handleParse = async (charactersOnly = false) => {
    if (rawText.trim().length < 50) {
      setError("文本太短（最少50字）");
      return;
    }

    setStep("parsing");
    setError("");
    setProgressSteps([]);
    setCurrentStage("connecting");
    setCharsFound(0);
    setLoreFound(0);
    setParsePct(0);
    setChunkDone(0);
    setChunkTotal(0);
    setIsSettings(false);

    try {
      const res = await fetch("/api/import/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, rawText, volumeMode, importMode, charactersOnly }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const failure = describeHttpError(res.status, errData);
        setError(`${failure.title}：${failure.description}`);
        setStep("input");
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("无法获取响应流");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";

        for (const chunk of chunks) {
          if (!chunk.trim()) continue;
          const lines = chunk.split("\n");
          const dataLine = lines.find(l => l.trim().startsWith("data: "));
          if (!dataLine) continue;

          try {
            const event = JSON.parse(dataLine.trim().slice(6));

            if (event.type === "progress") {
              if (event.taskId) sessionStorage.setItem("nf-import-task-" + projectId, event.taskId as string);
              setProgressSteps((prev) => [...prev, {
                stage: event.stage || "",
                message: event.message || "",
                time: new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" }),
              }]);
              setCurrentStage(event.stage || "");
              if (event.pct !== undefined) setParsePct(event.pct as number);
              if (event.isSettings) setIsSettings(true);
              if (event.stage === "ready" && event.chunks !== undefined) setChunkTotal(event.chunks as number);
              if (event.stage === "chunk-done" && event.doneChunks !== undefined) setChunkDone(event.doneChunks as number);
              if (event.stage === "char-found" && event.total !== undefined) setCharsFound(event.total as number);
              if (event.stage === "lore-found" && event.total !== undefined) setLoreFound(event.total as number);
            } else if (event.type === "done") {
              if (event.taskId) sessionStorage.setItem("nf-import-task-" + projectId, event.taskId as string);
              sessionStorage.removeItem("nf-import-task-" + projectId); // 已完成，无需恢复
              setParsePct(100); // 保证进度条到100%
              setResult(event);
              setEditedChapters(event.detectedChapters || []);
              setEditedCharacters(event.extractedCharacters || []);
              setEditedLore(event.extractedLoreEntries || []);
              setSelectedChapters(new Set((event.detectedChapters || []).map((_: unknown, i: number) => i)));
              setSelectedChars(new Set((event.extractedCharacters || []).map((_: unknown, i: number) => i)));
              setSelectedLore(new Set((event.extractedLoreEntries || []).map((_: unknown, i: number) => i)));

              // P1-2：消费 status / worldFailed，partial/failed 不再一律显示「✅完成」
              const status = (event.status as string) || "completed";
              const meta = (event.meta || {}) as { worldFailed?: boolean; failedChunks?: number };
              const isFailed = status === "failed";
              const isPartial = status === "partial" || meta.worldFailed === true;
              const charLen = (event.extractedCharacters || []).length;
              const loreLen = (event.extractedLoreEntries || []).length;
              const chapLen = (event.detectedChapters || []).length;
              const completeMsg = isFailed
                ? `⚠️ 提取失败（${status}）：${chapLen}章 ${charLen}角色 ${loreLen}词条，数据可能缺失，请重试`
                : isPartial
                  ? `⚠️ 部分提取失败（${status}）：${chapLen}章 ${charLen}角色 ${loreLen}词条${meta.worldFailed ? " · 世界书可能不完整" : ""}`
                  : `✅ 完成！切出${chapLen}章，提取了${charLen}个角色，${loreLen}个词条`;

              setProgressSteps((prev) => [...prev, {
                stage: isFailed ? "failed" : "complete",
                message: completeMsg,
                time: new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" }),
              }]);

              if (isFailed) {
                // failed：阻断进入预览，提示用户重试
                setError(completeMsg);
                setStep("input");
              } else {
                setTimeout(() => setStep("preview"), 500);
              }
            } else if (event.type === "error") {
              sessionStorage.removeItem("nf-import-task-" + projectId);
              setError(event.message || "分析失败");
              if (event.rawOutput) setError((prev) => prev + `\n\n原始输出预览：\n${event.rawOutput}`);
              setStep("input");
            }
          } catch {
            // 跳过解析失败的行
          }
        }
      }
    } catch (err) {
      const failure = describeStreamError(err);
      if (failure) {
        setError(`${failure.title}：${failure.description}`);
        setStep("input");
      }
    }
  };

  // ─── 分批提交（SSE 流式进度）──────────────────────────

  const [commitProgress, setCommitProgress] = useState<Array<{ stage: string; message: string }>>([]);
  const [commitStats, setCommitStats] = useState<{ charTotal?: number; charDone?: number; loreTotal?: number; loreDone?: number }>({});
  const [toast, setToast] = useState("");

  const handleCommit = async () => {
    setStep("committing");
    setCommitProgress([]);
    setCommitStats({});
    setToast("");

    const selectedChaptersList = editedChapters.filter((_, i) => selectedChapters.has(i));
    const selectedCharsList = editedCharacters.filter((_, i) => selectedChars.has(i));
    const selectedLoreList = editedLore.filter((_, i) => selectedLore.has(i));

    try {
      const res = await fetch("/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          chapters: selectedChaptersList,
          characters: selectedCharsList,
          loreEntries: selectedLoreList,
          style: result?.extractedStyle || {},
          volumeMode,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const failure = describeHttpError(res.status, errData);
        setError(`${failure.title}：${failure.description}`);
        setStep("preview");
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("无法获取响应流");

      const decoder2 = new TextDecoder();
      let buf2 = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buf2 += decoder2.decode(value, { stream: true });
        const chunks = buf2.split("\n\n");
        buf2 = chunks.pop() || "";

        for (const chunk of chunks) {
          if (!chunk.trim()) continue;
          const dataLine = chunk.split("\n").find(l => l.trim().startsWith("data: "));
          if (!dataLine) continue;
          try {
            const event = JSON.parse(dataLine.trim().slice(6));
            if (event.type === "progress") {
              setCommitProgress((prev) => [...prev, { stage: event.stage as string, message: event.message as string }]);
              if (event.stage === "chars-merge") {
                setCommitStats((p) => ({ ...p, charTotal: event.totalBatches as number, charDone: event.done as number }));
              } else if (event.stage === "lore-merge") {
                setCommitStats((p) => ({ ...p, loreTotal: event.totalBatches as number, loreDone: event.done as number }));
              }
            } else if (event.type === "done") {
              // 从列表中移除已确认的（保留未确认的）
              setEditedCharacters((prev) => prev.filter((_, i) => !selectedChars.has(i)));
              setEditedLore((prev) => prev.filter((_, i) => !selectedLore.has(i)));
              setEditedChapters((prev) => prev.filter((_, i) => !selectedChapters.has(i)));
              setSelectedChars(new Set());
              setSelectedLore(new Set());
              setSelectedChapters(new Set());

              const totalRemaining = (editedCharacters.length - selectedCharsList.length) + (editedLore.length - selectedLoreList.length);
              setToast(`✅ ${event.message}`);
              setTimeout(() => setToast(""), 4000);

              if (totalRemaining === 0) {
                // 全部确认完毕
                setMessage(event.message as string);
                setStep("done");
              } else {
                setStep("preview");
              }
            } else if (event.type === "error") {
              setError(event.message as string || "写入失败");
              setStep("preview");
            }
          } catch { /* skip */ }
        }
      }
    } catch (err) {
      const failure = describeStreamError(err);
      if (failure) {
        setError(`${failure.title}：${failure.description}`);
        setStep("preview");
      }
    }
  };

  // ─── 一键删除未确认 ────────────────────────────────────

  const handleRemoveAllUnconfirmed = async () => {
    if (editedCharacters.length === 0 && editedLore.length === 0 && editedChapters.length === 0) return;
    const ok = await confirmDialog({
      title: "清空所有未确认项",
      description: "将丢弃当前预览中尚未写入数据库的全部章节、角色与世界观词条，此操作不可撤销。确定继续？",
      danger: true,
    });
    if (!ok) return;
    setEditedCharacters([]);
    setEditedLore([]);
    setEditedChapters([]);
    setSelectedChars(new Set());
    setSelectedLore(new Set());
    setSelectedChapters(new Set());
    setToast("已清空所有未确认项");
    setTimeout(() => setToast(""), 3000);
  };

  // ─── 渲染 ──────────────────────────────────────────────

  return (
    <Modal open onClose={() => { if (step === "input" || step === "done") onClose(); }} bare panelClassName="w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden" labelledBy="import-wizard-title">
        {/* 标题栏 */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--nv-border-2)] shrink-0">
          <h2 id="import-wizard-title" className="text-lg font-semibold">
            <Icon name="download" size={15} className="inline-block align-text-bottom shrink-0" /> {step === "input" ? "导入文本" : step === "parsing" ? "AI 分析中..." : step === "preview" ? "预览确认" : step === "committing" ? "写入中..." : "导入完成"}
          </h2>
          <button onClick={onClose} className="text-[var(--nv-text-muted)] hover:text-[var(--nv-text-secondary)]"><Icon name="x" size={15} className="inline-block align-text-bottom shrink-0" /></button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* Step 1: 输入文本 */}
          {step === "input" && (
            <div className="space-y-4">
              <p className="text-sm text-[var(--nv-text-tertiary)]">
                粘贴小说文本或拖入 .txt/.md/.epub/.docx 文件。EPUB/DOCX 会自动解压提取正文，再用 AI 抽取角色、世界观和文风。
              </p>

              {/* 导入类型：三路收敛为一行，默认由黄金逻辑按文本自动判定 */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm text-[var(--nv-text-tertiary)]">导入类型</label>
                  <span className="text-[11px] text-[var(--nv-text-muted)]">
                    {modeTouched ? "已手动选择" : "按文本自动识别，可手动改"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { key: "auto", icon: "bot", label: "书稿 · 智能识别", title: "切章 + 检测角色/世界观/文风，写入章节与三卡" },
                    { key: "settings", icon: "clipboard", label: "设定 · 三卡", title: "只抽角色/世界观/风格，不建章节" },
                    { key: "quick", icon: "zap", label: "清单 · 直写", title: "识别「1.人名」清单，正则直写数据库" },
                    { key: "chapters", icon: "book", label: "章节 · 逐章放入", title: "正则切章，按原书顺序整本写入章节；零 AI、秒级" },
                  ]
                    .filter((opt) => !allowedModes || allowedModes.includes(opt.key as ImportMode))
                    .map((opt) => (
                    <button
                      key={opt.key}
                      onClick={() => { setModeTouched(true); setImportMode(opt.key as ImportMode); }}
                      title={opt.title}
                      className={`py-1.5 px-2 rounded-lg text-xs transition-all ${
                        importMode === opt.key
                          ? "bg-[var(--nv-primary)] text-[var(--nv-text-primary)] border border-[var(--nv-primary)]"
                          : "bg-[var(--nv-surface-2)] text-[var(--nv-text-tertiary)] border border-[var(--nv-border-2)] hover:border-[var(--nv-border-3)]"
                      }`}
                    >
                      <Icon name={opt.icon as IconName} size={12} className="inline-block align-text-bottom mr-1" />{opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[var(--nv-text-muted)] mt-1.5">
                  {importMode === "settings"
                    ? "仅导入三卡，不创建章节；不限角色与词条数量。"
                    : importMode === "quick"
                      ? "按「1.人名」格式直写，不调 AI、毫秒级。"
                      : importMode === "chapters"
                        ? "按原书顺序逐章写入章节，不调 AI、秒级；不抽角色与设定，可稍后用「一键补全」补齐。"
                        : "切章并检测角色、世界观与文风；已有内容只补空白，不覆盖。"}
                </p>
              </div>

              {/* 分卷开关（仅自动检测模式显示，叙事结构选项） */}
              {importMode === "auto" && (
                <div className="flex items-center gap-3 mb-2">
                  <label className="flex items-center gap-2 text-sm text-[var(--nv-text-tertiary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={volumeMode}
                      onChange={(e) => setVolumeMode(e.target.checked)}
                      className="rounded accent-[var(--nv-primary)]"
                    />
                    自动识别分卷（检测"第X卷"标记）
                  </label>
                  <span className="text-[var(--nv-text-muted)] text-xs">
                    {volumeMode ? "会按卷 → 章两层结构导入" : "所有章节平铺在根节点下"}
                  </span>
                </div>
              )}

              <div
                className="border-2 border-dashed border-[var(--nv-border-2)] rounded-xl p-4 hover:border-[var(--nv-primary)] transition-colors cursor-pointer"
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleFileDrop}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.epub,.docx"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <p className="text-xs text-[var(--nv-text-muted)] text-center">
                  拖放文件到此处，或点击选择文件（.txt / .md / .epub / .docx）
                </p>
              </div>

              <textarea
                className="w-full bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] rounded-xl px-4 py-3 text-sm font-mono resize-none focus:outline-none focus:border-[var(--nv-primary)]"
                rows={16}
                value={rawText}
                onChange={(e) => { setRawText(e.target.value); setError(""); }}
                placeholder={`在此粘贴你的小说文本...

支持格式示例：
第一卷 觉醒
第一章 平凡的开始
正文内容...
第二章 不速之客
正文内容...`}
              />

              {checklist && (
                <div className="text-xs text-[var(--nv-text-tertiary)] rounded-lg bg-[var(--nv-surface-2)] px-3 py-2">
                  检测到：{checklist.chapterCount} 处章节标记 · {checklist.rosterCount} 位编号人物
                  {checklist.namedExisting > 0 ? ` · ${checklist.namedExisting} 位已存在（只补空白，不覆盖）` : ""}
                </div>
              )}

              <div className="flex justify-between items-center">
                <span className="text-xs text-[var(--nv-text-muted)]">
                  {rawText.length > 0 ? `${rawText.length} 字符` : "等待输入"}
                </span>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={onClose} className="border-[var(--nv-border-2)]">取消</Button>
                  {importMode === "quick" ? (
                    <Button
                      onClick={handleQuickImport}
                      disabled={quickLoading || rawText.trim().length < 30}
                      className="bg-success hover:bg-success"
                    >
                      {quickLoading ? (
                        <><Icon name="zap" size={14} className="inline-block align-text-bottom" /> 导入中...</>
                      ) : (
                        <><Icon name="zap" size={14} className="inline-block align-text-bottom" /> 快速导入</>
                      )}
                    </Button>
                  ) : importMode === "chapters" ? (
                    <Button
                      onClick={handleChapterPreview}
                      disabled={rawText.trim().length < 50}
                      className="bg-[var(--nv-primary)] hover:brightness-110"
                    >
                      <Icon name="book" size={15} className="inline-block align-text-bottom shrink-0" /> 识别章节
                    </Button>
                  ) : (
                    <div className="flex gap-2">
                      <Button
                        onClick={() => handleParse(false)}
                        disabled={rawText.trim().length < 50}
                        className="flex-1 bg-[var(--nv-primary)] hover:brightness-110"
                      >
                        <Icon name="bot" size={15} className="inline-block align-text-bottom shrink-0" /> AI 分析
                                                                        </Button>
                      <Button
                        onClick={() => handleParse(true)}
                        disabled={rawText.trim().length < 50}
                        className="flex-1 bg-[var(--nv-creative)] hover:brightness-110"
                      >
                        <Icon name="user" size={15} className="inline-block align-text-bottom shrink-0" /> 仅人物卡
                                                                        </Button>
                    </div>
                  )}
                </div>
              </div>

              {/* ── 快速导入进度 / 结果 ── */}
              {(quickLoading || quickResult) && (
                <div className="mt-4 p-4 rounded-xl bg-[var(--nv-surface-3)]/50 border border-[var(--nv-border-2)] space-y-3">
                  {/* 进度条（仅加载中） */}
                  {quickLoading && (
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-success font-medium">{quickStage || "连接中..."}</span>
                        <span className="text-[var(--nv-text-muted)]">{quickPct}%</span>
                      </div>
                      <div className="h-2 bg-[var(--nv-surface-2)] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-success to-success rounded-full transition-all duration-300"
                          style={{ width: `${Math.max(quickPct, 3)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* 诊断信息 —— 醒目的绿色 */}
                  {quickDiag && (
                    <div className="text-xs text-success bg-success/50 rounded px-3 py-2 font-mono border border-success/50">
                      <Icon name="flask" size={15} className="inline-block align-text-bottom shrink-0" /> {quickDiag}
                    </div>
                  )}

                  {/* 完成提示 */}
                  {quickResult && (
                    <div className="text-sm text-success font-medium text-center py-2">
                      {quickResult}
                    </div>
                  )}

                  {/* 验证指引 */}
                  {!quickLoading && quickResult && (
                    <div className="text-xs text-warning bg-warning/30 rounded px-3 py-2 text-center border border-warning/50">
                      <Icon name="hand" size={15} className="inline-block align-text-bottom shrink-0" /> <b>验证方法</b>：关掉本窗口 → 左侧点任意角色卡 → 点 ✏️ 编辑 → 往下滚到「背景状态」→ 查看导入的内容
                    </div>
                  )}

                  {/* 识别的角色列表 */}
                  {quickCharList.length > 0 && (
                    <div className="space-y-1 max-h-64 overflow-y-auto">
                      <p className="text-xs text-[var(--nv-text-muted)] mb-1 sticky top-0 bg-[var(--nv-surface-3)]/50 py-1">
                        {quickLoading ? "识别到的角色：" : `✅ 已导入 ${quickCharList.length} 个角色：`}
                      </p>
                      {quickCharList.map((c, i) => (
                        <div key={i} className="flex items-start gap-2 text-xs py-1 px-2 rounded bg-[var(--nv-surface-3)]/40">
                          <span className="text-success font-medium shrink-0">{c.name}</span>
                          <span className="text-[var(--nv-text-muted)] truncate">{c.preview}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Step 2: 解析中 */}
          {step === "parsing" && (
            <div className="flex flex-col items-center py-6 space-y-4">
              {/* 大状态 */}
              <div className="flex items-center gap-3">
                {currentStage === "complete" || currentStage === "done" ? (
                  <span className="text-3xl"><Icon name="check" size={20} className="inline-block align-text-bottom shrink-0" /></span>
                ) : (
                  <div className="w-10 h-10 border-3 border-[var(--nv-primary)] border-t-transparent rounded-full animate-spin" />
                )}
                <div>
                  <p className="text-sm text-[var(--nv-text-secondary)] font-medium">
                    {currentStage === "init" && "连接数据库..."}
                    {currentStage === "ready" && `文本 ${rawText.length.toLocaleString()} 字 · 双路并行解析（人物 + 世界）`}
                    {currentStage === "launch" && "A路 DeepSeek→人物 | B路 Flash→世界"}
                    {(currentStage === "path-a" || currentStage === "path-b") && `AB路并行中 · ${parsePct}%`}
                    {currentStage === "path-a-done" && `A路完成`}
                    {currentStage === "path-b-done" && `B路完成`}
                    {currentStage === "done-pre" && "完成！"}
                    {currentStage === "done" && "分析完成！"}
                    {!currentStage && "准备中..."}
                  </p>
                  <p className="text-xs text-[var(--nv-text-muted)]">
                    {rawText.length > 0 && `文本 ${rawText.length.toLocaleString()} 字符 · 双路并行解析（人物 / 世界）`}
                  </p>
                </div>
              </div>

              {/* 全局进度条 */}
              {parsePct > 0 && (
                <div className="w-full max-w-md mt-1">
                  <div className="flex justify-between text-xs text-[var(--nv-text-muted)] mb-0.5">
                    <span>总进度</span>
                    <span>{parsePct}%</span>
                  </div>
                  <div className="h-2 bg-[var(--nv-surface-2)] rounded-full overflow-hidden">
                    <div className="h-full bg-[var(--nv-primary)] rounded-full transition-all duration-500" style={{ width: `${parsePct}%` }} />
                  </div>
                </div>
              )}

              {/* AB路进度 */}
              {(currentStage === "path-a" || currentStage === "path-b" || currentStage === "path-a-done" || currentStage === "path-b-done") && (
                <div className="w-full max-w-md space-y-1.5 mt-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-[var(--nv-creative)] w-24 shrink-0"><Icon name="user" size={15} className="inline-block align-text-bottom shrink-0" /> A路 DeepSeek</span>
                    <div className="flex-1 h-1.5 bg-[var(--nv-surface-2)] rounded-full overflow-hidden">
                      <div className="h-full bg-[var(--nv-creative)] rounded-full transition-all duration-500" style={{ width: `${currentStage === "path-a-done" ? "100" : "40"}%` }} />
                    </div>
                    <span className="text-[var(--nv-text-muted)] w-16 text-right text-[10px]">{currentStage === "path-a-done" ? "✅完成" : "进行中"}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-success w-24 shrink-0"><Icon name="globe" size={15} className="inline-block align-text-bottom shrink-0" /> B路 Flash</span>
                    <div className="flex-1 h-1.5 bg-[var(--nv-surface-2)] rounded-full overflow-hidden">
                      <div className="h-full bg-success rounded-full transition-all duration-500" style={{ width: `${currentStage === "path-b-done" ? "100" : "40"}%` }} />
                    </div>
                    <span className="text-[var(--nv-text-muted)] w-16 text-right text-[10px]">{currentStage === "path-b-done" ? "✅完成" : "进行中"}</span>
                  </div>
                </div>
              )}

              {/* 实时统计：角色+词条计数 */}
              {(charsFound > 0 || loreFound > 0) && (
                <div className="flex gap-4 text-xs">
                  <span className="text-[var(--nv-creative)]"><Icon name="user" size={15} className="inline-block align-text-bottom shrink-0" /> 角色 {charsFound}</span>
                  <span className="text-success"><Icon name="book" size={15} className="inline-block align-text-bottom shrink-0" /> 词条 {loreFound}</span>
                </div>
              )}

              {/* 进度步骤列表 */}
              {progressSteps.length > 0 && (
                <div className="w-full max-w-md space-y-1 max-h-60 overflow-y-auto">
                  {progressSteps.map((step, i) => (
                    <div
                      key={i}
                      className={`flex items-start gap-2 px-3 py-1 rounded text-xs transition-colors ${
                        i === progressSteps.length - 1
                          ? "bg-[var(--nv-primary)]/30 border border-[var(--nv-primary)]/20"
                          : "text-[var(--nv-text-muted)]"
                      }`}
                    >
                      <span className="text-[var(--nv-text-muted)] font-mono shrink-0 w-14">{step.time}</span>
                      <span className="flex-1">{step.message}</span>
                      {step.stage === "chunk-done" && <span className="text-success shrink-0"><Icon name="check" size={15} className="inline-block align-text-bottom shrink-0" /></span>}
                    </div>
                  ))}
                </div>
              )}

              {/* 提示 */}
              {parsePct > 0 && parsePct < 90 && (
                <p className="text-xs text-[var(--nv-text-muted)] animate-pulse">
                  分块并行分析中，总时间≈最慢那块...
                </p>
              )}
            </div>
          )}

          {/* Step 3: 预览确认（分批选择确认） */}
          {step === "preview" && result && (
            <div className="space-y-5">
              <p className="text-xs text-[var(--nv-text-muted)] -mb-3">
                {importMode === "chapters"
                  ? "留在列表里的按原书顺序写入；提交时会顺带从正文里摘出角色与世界草稿（规则法、零 AI，只摘原文写到的，不编）。"
                  : "勾选要导入的项 → 点「确认选中」写入数据库。已写入的会自动移出列表。未确认的可以保留或手动移除。"}
              </p>

              {/* 切章报告：书名、全书章数、预览截断、切章警告 */}
              {chapterNote && (
                <div className="p-3 rounded-lg bg-[var(--nv-surface-2)] border border-[var(--nv-border-2)] text-xs text-[var(--nv-text-tertiary)] space-y-1">
                  <div>
                    <span className="text-[var(--nv-text-secondary)] font-medium">《{chapterNote.title || "未命名"}》</span>
                    <span className="ml-2">全书 {chapterNote.totalChapters} 章</span>
                    {chapterNote.truncated && (
                      <span className="ml-2 text-warning">列表只显示前 100 章，写入时仍是全书</span>
                    )}
                  </div>
                  {chapterNote.warnings.slice(0, 4).map((w, i) => (
                    <div key={i} className="text-warning">· {w}</div>
                  ))}
                </div>
              )}

              {/* P1-2：世界书/文风提取失败警示横幅 */}
              {result.status === "partial" || result.meta?.worldFailed ? (
                <div className="p-3 rounded-lg bg-warning/30 border border-warning/50 text-sm text-warning flex items-start gap-2">
                  <Icon name="alert" size={15} className="inline-block align-text-bottom shrink-0 mt-0.5" />
                  <span>世界书 / 文风提取可能不完整（状态：{result.status || "partial"}）。缺失的设定已静默跳过，建议补充资料后重新导入，或手动补全。</span>
                </div>
              ) : null}

              {/* 概要 */}
              <div className="grid grid-cols-4 gap-3">
                <StatBox label="识别章节" value={String(editedChapters.length)} color="text-[var(--nv-primary)]" />
                <StatBox label="抽取角色" value={String(editedCharacters.length)} color="text-[var(--nv-creative)]" />
                <StatBox label="世界观词条" value={String(editedLore.length)} color="text-success" />
                {/* 这一档按章平铺落库，不建卷节点——在这里显示 ON 就是骗人 */}
                <StatBox
                  label={importMode === "chapters" ? "落库方式" : "分卷模式"}
                  value={importMode === "chapters" ? "逐章" : volumeMode ? "ON" : "OFF"}
                  color="text-warning"
                />
              </div>

              {/* 三栏预览 */}
              <div className="grid grid-cols-3 gap-4">
                {/* 左：章节列表 */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-medium text-[var(--nv-text-secondary)]">
                      <Icon name="book" size={15} className="inline-block align-text-bottom shrink-0" /> 章节 ({selectedChapters.size}/{editedChapters.length})
                    </h3>
                    <button
                      onClick={() => setSelectedChapters(
                        selectedChapters.size === editedChapters.length
                          ? new Set()
                          : new Set(editedChapters.map((_, i) => i))
                      )}
                      className="text-xs text-[var(--nv-primary)] hover:text-[var(--nv-primary)]"
                    >
                      {selectedChapters.size === editedChapters.length ? "取消全选" : "全选"}
                    </button>
                  </div>
                  <div className="space-y-1 max-h-80 overflow-y-auto pr-1">
                    {editedChapters.map((ch, i) => (
                      <div key={i} className={`flex items-start gap-2 p-2 rounded-lg text-xs border transition-colors ${
                        selectedChapters.has(i) ? "border-[var(--nv-primary)] bg-[var(--nv-primary)]/30" : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] backdrop-blur-sm"
                      }`}>
                        <label className="flex items-start gap-2 flex-1 cursor-pointer min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedChapters.has(i)}
                            onChange={() => {
                              const next = new Set(selectedChapters);
                              next.has(i) ? next.delete(i) : next.add(i);
                              setSelectedChapters(next);
                            }}
                            className="mt-0.5 rounded accent-[var(--nv-primary)]"
                          />
                          <div className="min-w-0">
                            {ch.volumeTitle && (
                              <span className="text-warning/70 font-medium block">{ch.volumeTitle}</span>
                            )}
                            <span className="text-[var(--nv-text-secondary)]">{ch.chapterTitle}</span>
                            <span className="text-[var(--nv-text-muted)] ml-1">{ch.wordCount}字</span>
                            <p className="text-[var(--nv-text-muted)] mt-0.5 truncate">{ch.contentSnippet}</p>
                          </div>
                        </label>
                        <button
                          onClick={() => {
                            setEditedChapters((prev) => prev.filter((_, j) => j !== i));
                            const next = new Set(selectedChapters);
                            next.delete(i);
                            setSelectedChapters(next);
                          }}
                          className="text-[var(--nv-text-muted)] hover:text-danger hover:bg-danger/30 p-1 rounded shrink-0 transition-colors"
                          title="移除"
                        ><Icon name="x" size={15} className="inline-block align-text-bottom shrink-0" /></button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 中：角色列表 */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-medium text-[var(--nv-text-secondary)]">
                      <Icon name="user" size={15} className="inline-block align-text-bottom shrink-0" /> 角色 ({selectedChars.size}/{editedCharacters.length})
                    </h3>
                    <button
                      onClick={() => setSelectedChars(
                        selectedChars.size === editedCharacters.length
                          ? new Set()
                          : new Set(editedCharacters.map((_, i) => i))
                      )}
                      className="text-xs text-[var(--nv-primary)] hover:text-[var(--nv-primary)]"
                    >
                      {selectedChars.size === editedCharacters.length ? "取消全选" : "全选"}
                    </button>
                  </div>
                  <div className="space-y-1 max-h-80 overflow-y-auto pr-1">
                    {editedCharacters.map((char, i) => (
                      <div key={i} className={`flex items-start gap-2 p-2 rounded-lg text-xs border transition-colors ${
                        selectedChars.has(i) ? "border-[var(--nv-creative)]/40 bg-[var(--nv-creative)]/15" : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] backdrop-blur-sm"
                      }`}>
                        <label className="flex items-start gap-2 flex-1 cursor-pointer min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedChars.has(i)}
                            onChange={() => {
                              const next = new Set(selectedChars);
                              next.has(i) ? next.delete(i) : next.add(i);
                              setSelectedChars(next);
                            }}
                            className="mt-0.5 rounded accent-[var(--nv-primary)]"
                          />
                          <div className="min-w-0">
                            <span className="text-[var(--nv-text-secondary)] font-medium">{char.name}</span>
                            <span className="text-[var(--nv-text-muted)] ml-1">
                              {CHARACTER_ROLE_LABEL[char.role as CharacterRole] ?? char.role ?? "配角"}
                            </span>
                            {Array.isArray(char.personality) && char.personality.length > 0 && (
                              <div className="flex flex-wrap gap-0.5 mt-0.5">
                                {char.personality.slice(0, 4).map((p: string, j: number) => (
                                  <span key={j} className="px-1 py-0.5 rounded bg-[var(--nv-surface-2)] text-[var(--nv-text-tertiary)] text-[10px]">{p}</span>
                                ))}
                              </div>
                            )}
                            {char.background && (
                              <p className="text-[var(--nv-text-muted)] mt-0.5 line-clamp-4 whitespace-pre-line text-[11px]">{char.background}</p>
                            )}
                          </div>
                        </label>
                        <button
                          onClick={() => {
                            setEditedCharacters((prev) => prev.filter((_, j) => j !== i));
                            const next = new Set(selectedChars);
                            next.delete(i);
                            setSelectedChars(next);
                          }}
                          className="text-[var(--nv-text-muted)] hover:text-danger hover:bg-danger/30 p-1 rounded shrink-0 transition-colors"
                          title="移除"
                        ><Icon name="x" size={15} className="inline-block align-text-bottom shrink-0" /></button>
                      </div>
                    ))}
                    {editedCharacters.length === 0 && (
                      <p className="text-xs text-[var(--nv-text-muted)] p-4 text-center">未识别到角色</p>
                    )}
                  </div>
                </div>

                {/* 右：世界观 + 文风 */}
                <div className="space-y-4">
                  {/* 世界观词条 */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <h3 className="text-sm font-medium text-[var(--nv-text-secondary)]">
                        <Icon name="globe" size={15} className="inline-block align-text-bottom shrink-0" /> 世界书 ({selectedLore.size}/{editedLore.length})
                      </h3>
                      <button
                        onClick={() => setSelectedLore(
                          selectedLore.size === editedLore.length
                            ? new Set()
                            : new Set(editedLore.map((_, i) => i))
                        )}
                        className="text-xs text-[var(--nv-primary)] hover:text-[var(--nv-primary)]"
                      >
                        {selectedLore.size === editedLore.length ? "取消全选" : "全选"}
                      </button>
                    </div>
                    <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                      {editedLore.map((entry, i) => (
                        <div key={i} className={`flex items-start gap-2 p-2 rounded-lg text-xs border transition-colors ${
                          selectedLore.has(i) ? "border-success bg-success/30" : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] backdrop-blur-sm"
                        }`}>
                          <label className="flex items-start gap-2 flex-1 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={selectedLore.has(i)}
                              onChange={() => {
                                const next = new Set(selectedLore);
                                next.has(i) ? next.delete(i) : next.add(i);
                                setSelectedLore(next);
                              }}
                              className="mt-0.5 rounded accent-[var(--nv-success)]"
                            />
                            <div className="min-w-0">
                              <span className="text-[var(--nv-text-secondary)]">{entry.title}</span>
                              <span className="text-[var(--nv-text-muted)] ml-1 text-[10px]">{entry.category}</span>
                              {entry.keys && entry.keys.length > 0 && (
                                <div className="flex flex-wrap gap-0.5 mt-0.5">
                                  {entry.keys.slice(0, 4).map((k, j) => (
                                    <span key={j} className="px-1 py-0.5 rounded bg-[var(--nv-surface-2)] text-[var(--nv-text-muted)] text-[10px]"><Icon name="key" size={15} className="inline-block align-text-bottom shrink-0" />{k}</span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </label>
                          <button
                            onClick={() => {
                              setEditedLore((prev) => prev.filter((_, j) => j !== i));
                              const next = new Set(selectedLore);
                              next.delete(i);
                              setSelectedLore(next);
                            }}
                            className="text-[var(--nv-text-muted)] hover:text-danger hover:bg-danger/30 p-1 rounded shrink-0 transition-colors"
                            title="移除"
                          ><Icon name="x" size={15} className="inline-block align-text-bottom shrink-0" /></button>
                        </div>
                      ))}
                      {editedLore.length === 0 && (
                        <p className="text-xs text-[var(--nv-text-muted)] p-4 text-center">未识别到世界设定</p>
                      )}
                    </div>
                  </div>

                  {/* 文风卡 */}
                  {result.extractedStyle && Object.keys(result.extractedStyle).length > 0 && (
                    <StyleCardPreview style={result.extractedStyle} />
                  )}
                </div>
              </div>

              {/* 操作按钮 */}
              <div className="flex justify-between items-center pt-3 border-t border-[var(--nv-border-2)]">
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setStep("input")} className="border-[var(--nv-border-2)] text-xs">
                    ← 返回修改
                  </Button>
                  <Button
                    variant="outline"
                    onClick={handleRemoveAllUnconfirmed}
                    className="border-danger text-danger hover:bg-danger/30 text-xs"
                    disabled={editedCharacters.length === 0 && editedLore.length === 0 && editedChapters.length === 0}
                  >
                    <Icon name="trash" size={13} className="inline-block align-text-bottom" /> 一键删除未确认
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--nv-text-muted)]">
                    {importMode === "chapters"
                      ? `已选 ${selectedChapters.size} 章`
                      : `剩余 ${editedCharacters.length}角色 ${editedLore.length}词条 ${editedChapters.length}章`}
                  </span>
                  <Button
                    onClick={importMode === "chapters" ? handleChapterCommit : handleCommit}
                    disabled={
                      importMode === "chapters"
                        ? selectedChapters.size === 0
                        : selectedChapters.size === 0 && selectedChars.size === 0 && selectedLore.size === 0
                    }
                    className="btn-primary text-xs px-3 py-1.5 disabled:opacity-60"
                  >
                    {importMode === "chapters" ? (
                      <><Icon name="book" size={15} className="inline-block align-text-bottom shrink-0" /> 写入 {selectedChapters.size} 章</>
                    ) : (
                      <><Icon name="check" size={15} className="inline-block align-text-bottom shrink-0" /> 确认选中（{selectedChapters.size}章 {selectedChars.size}角色 {selectedLore.size}词条）</>
                    )}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Toast 提示 */}
          {toast && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-success/90 border border-success text-sm text-emerald-200 shadow-lg animate-pulse">
              {toast}
            </div>
          )}

          {/* Step 4: 提交中（SSE 实时进度） */}
          {step === "committing" && (
            <div className="flex flex-col py-8 space-y-4">
              <div className="flex items-center gap-3 mb-2">
                <div className="w-10 h-10 border-3 border-[var(--nv-primary)] border-t-transparent rounded-full animate-spin" />
                <div>
                  <p className="text-sm text-[var(--nv-text-secondary)] font-medium">正在写入数据库...</p>
                  <p className="text-xs text-[var(--nv-text-muted)]">
                    章节 · 角色卡 · 世界书 · 文风卡 | V4 Pro 分批合并
                  </p>
                </div>
              </div>

              {/* 进度列表 */}
              <div className="space-y-2">
                {commitProgress.map((p, i) => {
                  const isChars = p.stage === "chars-merge";
                  const isLore = p.stage === "lore-merge";
                  const isDone = p.stage.includes("done") || p.message.startsWith("✅");

                  return (
                    <div key={i} className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                      i === commitProgress.length - 1 ? "bg-[var(--nv-primary)]/30 border border-[var(--nv-primary)]/20" : "text-[var(--nv-text-muted)]"
                    }`}>
                      {isDone ? (
                        <span className="text-success shrink-0"><Icon name="check" size={15} className="inline-block align-text-bottom shrink-0" /></span>
                      ) : (
                        <span className="shrink-0"><Icon name={isChars ? "user" : isLore ? "book" : "pencil"} size={15} className="inline-block align-text-bottom" /></span>
                      )}
                      <span className="flex-1 text-xs">{p.message}</span>
                      {/* 进度条 */}
                      {isChars && commitStats.charDone !== undefined && commitStats.charTotal && (
                        <div className="w-24 h-1.5 bg-[var(--nv-surface-2)] rounded-full overflow-hidden shrink-0">
                          <div className="h-full bg-[var(--nv-primary)] rounded-full transition-all" style={{
                            width: `${Math.min(100, Math.round((commitStats.charDone / Math.max(1, Number(commitStats.charTotal) * 4)) * 100))}%`
                          }} />
                        </div>
                      )}
                      {isLore && commitStats.loreDone !== undefined && commitStats.loreTotal && (
                        <div className="w-24 h-1.5 bg-[var(--nv-surface-2)] rounded-full overflow-hidden shrink-0">
                          <div className="h-full bg-success rounded-full transition-all" style={{
                            width: `${Math.min(100, Math.round(((commitStats.loreDone || 0) / Math.max(1, Number(commitStats.loreTotal) * 4)) * 100))}%`
                          }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 5: 完成 */}
          {step === "done" && (
            <div className="flex flex-col items-center justify-center py-16 space-y-4">
              <div className="text-5xl">✅</div>
              <p className="text-lg text-[var(--nv-text-secondary)] font-medium">{message}</p>
              <p className="text-sm text-[var(--nv-text-muted)]">数据已写入数据库，可以开始查看了</p>
              <div className="flex gap-3 mt-4">
                <Button variant="outline" onClick={onClose} className="border-[var(--nv-border-2)]">
                  关闭
                </Button>
                <Button
                  onClick={() => { onImported(); onClose(); }}
                  className="bg-[var(--nv-primary)] hover:brightness-110"
                >
                  刷新工作区
                </Button>
              </div>
            </div>
          )}

          {/* 错误提示 */}
          {error && (
            <div className="mt-3 p-3 rounded-lg bg-danger/30 border border-danger/50 text-sm text-danger">
              {error}
            </div>
          )}
        </div>
    </Modal>
  );
}

// ─── 子组件 ──────────────────────────────────────────────────

function StatBox({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="bg-[var(--nv-surface-3)]/50 border border-[var(--nv-border-2)] rounded-xl p-3 text-center">
      <div className={`text-2xl font-bold ${color}`}>{value}</div>
      <div className="text-xs text-[var(--nv-text-muted)] mt-1">{label}</div>
    </div>
  );
}

function StyleCardPreview({ style }: { style: ExtractedStyle }) {
  return (
    <div className="border border-[var(--nv-border-2)] rounded-xl p-3 bg-[var(--nv-surface-3)]/30">
      <h3 className="text-sm font-medium text-[var(--nv-text-secondary)] mb-2"><Icon name="palette" size={15} className="inline-block align-text-bottom shrink-0" /> 文风分析</h3>

      {style.styleDescription && (
        <p className="text-xs text-[var(--nv-text-tertiary)] mb-3 italic">「{style.styleDescription}」</p>
      )}

      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">平均句长</span>
          <span className="text-[var(--nv-text-secondary)]">{style.avgSentenceLength?.toFixed(0) || "—"}字</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">叙事视角</span>
          <span className="text-[var(--nv-text-secondary)]">
            {style.povType === "first_person" ? "第一人称" :
             style.povType === "third_person_limited" ? "第三人称限制" :
             style.povType === "third_person_omniscient" ? "第三人称全知" : style.povType || "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">对话占比</span>
          <span className="text-[var(--nv-text-secondary)]">{style.dialogueRatio ? `${(style.dialogueRatio * 100).toFixed(0)}%` : "—"}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">叙事距离</span>
          <span className="text-[var(--nv-text-secondary)]">
            {style.narrativeDistance === "close" ? "贴近" : style.narrativeDistance === "far" ? "疏离" : "中等"}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">描写占比</span>
          <span className="text-[var(--nv-text-secondary)]">{style.descriptionRatio ? `${(style.descriptionRatio * 100).toFixed(0)}%` : "—"}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--nv-text-muted)]">动作占比</span>
          <span className="text-[var(--nv-text-secondary)]">{style.actionRatio ? `${(style.actionRatio * 100).toFixed(0)}%` : "—"}</span>
        </div>
      </div>

      {/* 语气特征 */}
      {style.tonalMarkers && Object.keys(style.tonalMarkers).length > 0 && (
        <div className="mt-2 pt-2 border-t border-[var(--nv-border-2)]">
          <span className="text-[var(--nv-text-muted)] text-[10px] block mb-1">语气特征</span>
          <div className="flex flex-wrap gap-1">
            {Object.entries(style.tonalMarkers)
              .filter(([, v]) => v > 0.1)
              .map(([k, v]) => (
                <span key={k} className="px-1.5 py-0.5 rounded bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)] text-[10px]">
                  {k}: {(v * 100).toFixed(0)}%
                </span>
              ))}
          </div>
        </div>
      )}

      {/* 样本 */}
      {style.sampleText && (
        <div className="mt-2 pt-2 border-t border-[var(--nv-border-2)]">
          <span className="text-[var(--nv-text-muted)] text-[10px] block mb-1">代表性段落</span>
          <p className="text-[11px] text-[var(--nv-text-tertiary)] leading-relaxed italic line-clamp-4">
            {style.sampleText}
          </p>
        </div>
      )}
    </div>
  );
}

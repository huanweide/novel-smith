/**
 * POST /api/import/novel
 *
 * 导入小说 → 落库为 StoryNode 链（Import Novel · M2）
 *
 * 两段式设计（对应 M1 定下的"先解析看清、再落库"）：
 *   mode=preview → 只解析，返回分章报告 + 健康度，不写库
 *   mode=commit  → 解析并落库
 *
 * 前端默认先 preview 给人看，确认无误再 commit——避免"导进去发现分章错了，
 * 要么重导一遍要么手动删几百个节点"。
 *
 * 文件走 multipart/form-data（浏览器 File 只能这么传），解析层已能吃 Buffer。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api-error";
import { badRequest } from "@/lib/validators";
import { parseToNovel, splitChapters } from "@/lib/import/parsers";
import { checkHealth, countWords } from "@/lib/import/types";
import { commitImport } from "@/lib/import/commit";
import { normalizeProse } from "@/lib/import/normalize-prose";
import { extractAssets, summarizeAssets, type ExtractedAssets } from "@/lib/import/extract-assets";
import { seedAssets } from "@/lib/import/seed-assets";

export const maxDuration = 300;

/** 单文件上限 50MB：够放几十万字的长篇，又不至于把内存打爆 */
const MAX_FILE = 50 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("file") instanceof File ? (form.get("file") as File) : null;
    const projectId = String(form.get("projectId") ?? "");
    const mode = String(form.get("mode") ?? "preview");
    const encodingHint = form.get("encoding") ? String(form.get("encoding")) : undefined;
    const regexHint = form.get("regex") ? String(form.get("regex")) : undefined;
    // M3：是否顺带提炼前史资产（角色卡/世界书/伏笔草稿）
    const extractFlag = String(form.get("extractAssets") ?? "");
    const wantExtract = mode === "commit" && extractFlag === "1";
    // 智能排版（默认开）：硬换行重接 + 段首缩进统一 + 空白折叠，纯本地零 LLM
    const wantNormalize = String(form.get("normalize") ?? "1") !== "0";
    /**
     * 粘贴文本入口（2026-12-12 用户令：导入模式第四种「识别章节 · 逐章放入」）。
     *
     * 原来这个接口只吃 File——写作区与游戏页的导入对话框是「粘贴文本」，
     * 于是它们只能走 /api/import/parse（抽卡、不产章节），
     * 「按章顺序整本导进去」这条现成的能力永远接不上。
     * 现在 text 优先于 file，两条走同一个切章器、同一段落库、同一套幂等指纹。
     */
    const pasted = typeof form.get("text") === "string" ? String(form.get("text")) : "";
    const hasPastedText = pasted.trim().length > 0;
    const titleHint = String(form.get("title") ?? "").trim();
    /**
     * 只落这几章（逗号分隔的章节序号）。不传＝整本。
     * 预览页允许作者移除不要的章节，后端必须尊重这个选择，否则
     * 「我删了 300 章附录它还是全写进来了」。
     */
    const indexHint = String(form.get("chapters") ?? "").trim();
    const chapterIndices = indexHint
      ? indexHint
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n))
      : undefined;

    if (!projectId) return badRequest("缺少 projectId", "projectId");

    if (!hasPastedText && !(file instanceof File)) {
      return badRequest("请选择要导入的小说文件，或直接粘贴正文（支持 txt / markdown / epub / docx）", "file");
    }
    if (file instanceof File && file.size === 0) return badRequest("文件是空的", "file");
    if (file instanceof File && file.size > MAX_FILE) {
      return badRequest(
        `文件过大（${(file.size / 1024 / 1024).toFixed(1)}MB），单本导入上限 50MB`,
        "file",
      );
    }

    const buf = file ? Buffer.from(await file.arrayBuffer()) : null;
    const fileName = file?.name || (titleHint || "粘贴文本") + ".txt";

    const novel = buf
      ? await parseToNovel(buf, {
          fileName,
          encoding: encodingHint,
          chapterRegex: regexHint,
          format: undefined,
        })
      : (() => {
          const n = splitChapters(pasted, { chapterRegex: regexHint });
          if (!n.title) n.title = titleHint || "粘贴文本";
          return n;
        })();

    if (novel.chapters.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error: "没能从这个文件里识别出任何章节",
          hint:
            "常见原因：① txt 是图片版（扫描件）需要 OCR；② 章节样式特殊，可点「手动指定章节正则」填规则；③ epub 内容在图片里。",
          warnings: novel.warnings,
          encoding: novel.encoding,
        },
        { status: 422 },
      );
    }

    // ─── 智能排版：切章后、落库/预览前统一规范化 ───
    let normalizeStats: { rejoinedLines: number; collapsedBlanks: number } | null = null;
    if (wantNormalize) {
      let rejoined = 0;
      let collapsed = 0;
      for (const ch of novel.chapters) {
        if (!ch.content) continue;
        const r = normalizeProse(ch.content);
        ch.content = r.text;
        // 与 checkHealth / 落库同一口径：只算汉字与拉丁词，不把标点空白算成字
        ch.wordCount = countWords(r.text);
        rejoined += r.rejoinedLines;
        collapsed += r.collapsedBlanks;
      }
      normalizeStats = { rejoinedLines: rejoined, collapsedBlanks: collapsed };
    }

    /**
     * 健康度必须**在排版之后**算（2026-12-12 修）。
     *
     * 原来它排在统计排版之前：normalizeProse 会重接硬换行、折叠空行，
     * 每章字数随之变化，而 health 还是旧值——预览里就出现
     * 「5 章 ×37 字，总字数 125」这种自相矛盾的数字（用户直接说"解析全是错的"）。
     * 章数与字数是导入页唯一的量化凭据，对不上就等于整个预览不可信。
     */
    const health = checkHealth(novel);

    // ─── preview：只报告，不写库 ───
    if (mode !== "commit") {
      return NextResponse.json({
        ok: true,
        mode: "preview",
        title: novel.title ?? fileName,
        encoding: novel.encoding,
        health,
        // 只回前 100 章预览，全书可能上千章，回全会撑爆响应
        chapters: novel.chapters.slice(0, 100).map((c) => ({
          index: c.index,
          title: c.title,
          wordCount: c.wordCount,
          preview: c.content.slice(0, 200),
          kind:
            health.frontMatter.includes(c.index)
              ? "frontmatter"
              : health.emptyNodes.includes(c.index)
                ? "volume"
                : "chapter",
        })),
        truncated: novel.chapters.length > 100,
        // 全书章数：预览只回前 100 章，前端要靠这个数字告诉作者「库里会是几章」
        totalChapters: novel.chapters.length,
        warnings: novel.warnings,
      });
    }

    // ─── commit：落库 ───
    const result = await commitImport({ projectId, novel, fileName, chapterIndices });
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.message, health: result.health },
        { status: 422 },
      );
    }

    // ─── M3：顺带提炼前史资产 ───
    // 提炼失败**不阻断导入**：正文已经落库了，为一张草稿卡把整本书回滚
    // 是本末倒置。这里降级为返回 warning，作者可稍后手动重跑 /api/import/novel/assets。
    let assets: Awaited<ReturnType<typeof seedAssets>> | null = null;
    let extractPreview: ReturnType<typeof summarizeAssets> | null = null;
    const extractWarnings: string[] = [];

    if (wantExtract) {
      try {
        // 短篇放宽提及门槛（与游戏侧同一口径）：三章样章里名字只出现两三次，
        // 默认 5 次会把主角与配角一起滤掉，角色表变成空的。
        const extracted = extractAssets(novel.chapters, {
          minCharacterMentions: novel.chapters.length < 20 ? 2 : 5,
        });
        extractPreview = summarizeAssets(extracted);
        assets = await seedAssets({
          projectId,
          assets: extracted,
          importSourceKey: result.sourceKey ?? null,
          // 正文也给它：「按世界观补人」要靠句子级证据，没有正文只能建空壳
          chapters: novel.chapters,
        });
      } catch (err) {
        extractWarnings.push(
          `前史资产提炼失败（正文已正常导入，不影响使用）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return NextResponse.json({
      mode: "commit",
      ...result,
      // 续写锚点：阅读器「从此继续写」直接用它
      continueAnchorId: result.lastChapterNodeId,
      assets,
      extractPreview,
      normalizeStats,
      ...(extractWarnings.length > 0 ? { extractWarnings } : {}),
    });
  } catch (err) {
    return jsonError(err);
  }
}

/** GET /api/import/novel?projectId=xxx —— 查看该项目已导入情况 */
export async function GET(request: Request) {
  try {
    const projectId = new URL(request.url).searchParams.get("projectId");
    if (!projectId) return badRequest("缺少 projectId", "projectId");

    const nodes = await prisma.storyNode.findMany({
      where: { projectId, deletedAt: null, source: "imported" },
      select: { id: true, title: true, type: true, order: true, wordCount: true, importKind: true, importSourceKey: true },
      orderBy: { order: "asc" },
    });

    // 按来源指纹分组 = 按"导入了几本书"分组
    const groups = new Map<string, typeof nodes>();
    for (const n of nodes) {
      const k = n.importSourceKey ?? "unknown";
      const list = groups.get(k) ?? [];
      list.push(n);
      groups.set(k, list);
    }

    return NextResponse.json({
      ok: true,
      importedCount: nodes.length,
      sources: Array.from(groups.entries()).map(([key, list]) => ({
        sourceKey: key,
        nodeCount: list.length,
        totalWords: list.reduce((s, n) => s + n.wordCount, 0),
        chapters: list.filter((n) => n.type === "chapter" && n.wordCount > 0).length,
        firstTitle: list[0]?.title ?? "",
      })),
    });
  } catch (err) {
    return jsonError(err);
  }
}
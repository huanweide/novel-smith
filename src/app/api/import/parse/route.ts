/**
 * POST /api/import/parse
 *
 * AI 解析导入——人物提取 + 世界设定 + 文风。
 * 角色≥30个自动分块处理，每块独立调 Flash，杜绝 token 截断。
 * JSON 修复层——去尾逗号等 AI 常见语法错误。
 */

import { safeJoin } from "@/lib/utils";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { getSettings, recordLlmCall } from "@/lib/llm";
import { countTokens } from "@/core/assembly/tokenizer";
import { THREE_CARD_BOUNDARIES } from "@/core/settings";
import { rateLimit, clientIp, rateLimitResponse } from "@/lib/rate-limit";
import { parseAIJson } from "@/lib/json-parser";
import { decorateContent, normalizeReveal, revealKeys, stripRevealTag } from "@/core/parsing/reveal";
import { buildGroundIndex, judgeEntry, stripMetaTalk } from "@/lib/import/grounding";
import { splitChapters } from "@/lib/import/splitter";
export const maxDuration = 300;

const CHUNK_SIZE = 30; // 每块最多30个角色（仅作分块触发参考）
const CHUNK_CHAR_BUDGET = 16000; // 单块文本字符预算：超过即强制分块，避免大长文单路超模型上下文（P1-3）
const CHUNK_OVERLAP = 300;       // 块间重叠字符，保留上下文连续性（P1-3）

// ─── JSON 解析（统一收敛到 src/lib/json-parser.ts 的 parseAIJson，见 P1-6）───

function normChar(c: Record<string, unknown>): Record<string, unknown> {
  const p = c.personality;
  const personality = (typeof p === "object" && p !== null && !Array.isArray(p)) ? p : { dominant: "", drive: "", contradiction: "", habits: [], socialMask: "" };
  const app = c.appearance;
  const appearance = (typeof app === "object" && app !== null && !Array.isArray(app)) ? app : {};
  const ds = c.dialogueStyle;
  const dialogueStyle = (typeof ds === "object" && ds !== null && !Array.isArray(ds)) ? ds : {};
  const timeline = Array.isArray(c.timeline) ? c.timeline.map((t: unknown) => {
    if (typeof t === "object" && t !== null) {
      const tt = t as Record<string, unknown>;
      return { age: tt.age ?? 0, event: String(tt.event || ""), era: String(tt.era || "") };
    }
    return { age: 0, event: "", era: "" };
  }) : [];
  return {
    name: String(c.name || ""), aliases: Array.isArray(c.aliases) ? c.aliases.filter((a: unknown) => typeof a === "string") : [],
    role: String(c.role || "supporting"), age: String(c.age || "未知"), gender: String(c.gender || "未知"),
    appearance, personality,
    background: typeof c.background === "string" ? c.background : (typeof c.background === "object" && c.background !== null ? JSON.stringify(c.background) : ""),
    abilities: Array.isArray(c.abilities) ? c.abilities.filter((a: unknown) => typeof a === "string") : [],
    hiddenMotives: Array.isArray(c.hiddenMotives) ? c.hiddenMotives.filter((a: unknown) => typeof a === "string") : [],
    relationships: Array.isArray(c.relationships) ? c.relationships : [],
    dialogueStyle, timeline, arcProgress: String(c.arcProgress || ""), currentStatus: String(c.currentStatus || "alive"),
    // 标签收敛（2026-12-02 用户令）：导入时不再采用 LLM 自由生成的 tags（每次都不一样，
    // 导致标签乱）。统一固定为导入标记；真正的分类走 role 枚举（精修管线落库）。
    tags: ["📥导入"],
  };
}

function normLore(l: Record<string, unknown>): Record<string, unknown> {
  const title = String(l.title || "");
  const rawContent = stripMetaTalk(String(l.content || ""));
  // parse 阶段没有章号（请求体只有 rawText），时序字段只做初判；
  // 标记直接写进 content 前缀与 keys，这样 commit 不认识新字段也不会丢。
  const reveal = normalizeReveal(l, { text: `${title}。${rawContent}` });
  const keys = Array.isArray(l.keys) ? l.keys.filter((k: unknown) => typeof k === "string") as string[] : [title];
  return {
    title,
    category: String(l.category || "custom"),
    keys: [...keys, ...revealKeys(reveal)],
    content: decorateContent(rawContent, reveal),
    reveal,
    subFields: (typeof l.subFields === "object" && l.subFields !== null && !Array.isArray(l.subFields)) ? l.subFields : {},
  };
}

// ─── 角色边界扫描 ──────────────────────────────

/** 用正则找出文本中所有角色编号行的位置，返回 {startIndex, endIndex}[] */
function findCharBlocks(text: string): Array<{ start: number; end: number; headerLine: string }> {
  const NUM = [
    "\\d+", "[一二三四五六七八九十百]+", "第[一二三四五六七八九十百]+[位名个]?",
    "[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]", "[（(]\\d+[）)]",
  ].join("|");
  const HEADER_RE = new RegExp(`^\\s*(?:#{1,3}\\s*)?\\s*(${NUM})[.、．，)\\)\\s:：·\\-—]+\\s*(.+)$`, "gm");

  const blocks: Array<{ start: number; end: number; headerLine: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = HEADER_RE.exec(text)) !== null) {
    const name = match[2].trim().slice(0, 40);
    // 过滤明显不是人名的行
    if (name.length < 2 || /^(第|章|节|卷|部|篇)/.test(name)) continue;
    blocks.push({ start: match.index, end: match.index + match[0].length, headerLine: match[0] });
  }

  // 计算每个角色的文本范围（从这个编号行到下一个编号行之前）
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < blocks.length; i++) {
    const blockStart = blocks[i].start;
    const blockEnd = i + 1 < blocks.length ? blocks[i + 1].start : text.length;
    ranges.push({ start: blockStart, end: blockEnd });
  }
  return blocks;
}

/**
 * 按字符预算分块：无论是否有编号行，都尽量在段落边界（\n\n 或 \n）切分，
 * 并在块尾保留 CHUNK_OVERLAP 字符重叠，避免句子被切断、上下文断裂（P1-3）。
 * 解决原「只看编号行数」导致大段未编号长文单路全量发送超上下文的问题。
 */
function chunkByBudget(text: string, budget: number, overlap: number): string[] {
  if (text.length <= budget) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + budget, text.length);
    if (end < text.length) {
      // 回退到最近的段落边界，避免从句中切断
      const slice = text.slice(start, end);
      const dbl = slice.lastIndexOf("\n\n");
      const sgl = slice.lastIndexOf("\n");
      const cut = dbl > budget * 0.5 ? dbl : sgl > budget * 0.5 ? sgl : budget;
      end = start + cut;
    }
    chunks.push(text.slice(start, end));
    start = Math.max(end - overlap, start + 1); // 重叠推进，保证前进避免死循环
  }
  return chunks;
}

/**
 * P1-4 修复：世界/文风提取长文覆盖。
 * 分块模式下原实现只喂 `text.slice(0, 16000)`，>16k 字的后段设定永不进 LLM；
 * 且原「单点中段窗口」对 >32k 长文仍存在大块中段盲区（永不采样），仅标 partial 难以察觉。
 * 改为：头 16k + 中段按长度均匀分 1~4 段采样（相邻重叠）+ 尾 14k，
 * 覆盖长文中段，避免设定静默缺失。仍标注 worldCoverage="sampled" 供前端提示「非全文」。
 */
function buildLoreSample(text: string): string {
  const HEAD = CHUNK_CHAR_BUDGET; // 16000：头部窗口
  const SEG = 14000;              // 单段采样窗口
  const MID_CAP = 4;              // 中段最多采 4 段，控制总量在模型上下文内
  if (text.length <= HEAD) return text;

  const parts: string[] = [text.slice(0, HEAD)]; // 头
  const tailStart = Math.max(HEAD, text.length - SEG);
  const midStart = HEAD;
  const midEnd = tailStart;
  const midLen = midEnd - midStart;
  // 中段按均匀分段采样（保留相邻重叠），覆盖原单点窗口遗漏的长文中段
  const numMid = Math.min(MID_CAP, Math.max(1, Math.floor(midLen / SEG)));
  for (let i = 1; i <= numMid; i++) {
    const center = midStart + (midLen * i) / (numMid + 1);
    const start = Math.max(midStart, Math.min(Math.round(center - SEG / 2), midEnd - SEG));
    parts.push(text.slice(start, start + SEG));
  }
  parts.push(text.slice(tailStart)); // 尾
  return parts.join("\n\n【…分段采样，仅抽取各段设定，非全文…】\n\n");
}

// ─── API 调用 ──────────────────────────────────

interface CallConfig { baseURL: string; apiKey: string; model: string; label: string; }

// ─── P1-1：callFlash 加固 —— 原实现无超时无重试，上游挂死则 SSE 永久卡到平台强杀 ───
const CALLFLASH_TIMEOUT_MS = 60_000; // 单次 Flash 调用最长等待（毫秒），防止上游挂死
const CALLFLASH_MAX_RETRIES = 2;     // 最多额外重试 2 次（总计 ≤3 次）

async function callFlash(cfg: CallConfig, systemPrompt: string, userPrompt: string, maxTokens: number): Promise<{ raw: string; error?: string; sec: number }> {
  if (!cfg.apiKey || cfg.apiKey.length < 10) {
    return { raw: "", error: `${cfg.label}: API Key 未配置`, sec: 0 };
  }

  const url = cfg.baseURL.endsWith("/v1") ? `${cfg.baseURL}/chat/completions` : `${cfg.baseURL}/v1/chat/completions`;
  let lastErr = "";
  const callT0 = Date.now(); // R1-D3：本次 callFlash 累计耗时起点

  // P1-2：失败调用也记账（与 client.ts FAIL_ROLE_PREFIX 口径一致），避免成本看板盲区/成功率失真
  const recordFail = () => {
    // R1-D3：失败调用也记耗时，避免被 generation-metrics 的 durationMs not null 过滤
    recordLlmCall({ model: cfg.model, role: "fail:import_parse", promptTokens: 0, completionTokens: 0, totalTokens: 0, baseURL: cfg.baseURL, durationMs: Date.now() - callT0 });
  };

  for (let attempt = 0; attempt <= CALLFLASH_MAX_RETRIES; attempt++) {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALLFLASH_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }], temperature: 0.1, max_tokens: maxTokens, stream: false }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const sec = ((Date.now() - t0) / 1000).toFixed(1);

      if (!res.ok) {
        const eb = await res.text().catch(() => "");
        lastErr = `${cfg.label} HTTP ${res.status}: ${eb.slice(0, 200)}`;
        // 4xx 鉴权/配置错误不可重试，直接失败；5xx/429 进入重试
        if (res.status >= 400 && res.status < 500) { recordFail(); return { raw: "", error: lastErr, sec: parseFloat(sec) }; }
        if (attempt < CALLFLASH_MAX_RETRIES) continue;
        recordFail();
        return { raw: "", error: lastErr, sec: parseFloat(sec) };
      }

      const data = await res.json().catch(() => null);
      const raw = data?.choices?.[0]?.message?.content || "";
      // F2：监控记账优先用供应商真实 usage（prompt/completion tokens），缺失才退回 tokenizer 估算，
      // 与 import/commit mergeOneBatch 的真实 usage 口径统一，避免中文分词估算偏差导致成本失真。
      const usage = (data as any)?.usage;
      const promptTokens = usage?.prompt_tokens ?? usage?.promptTokens ?? countTokens(systemPrompt + "\n" + userPrompt);
      const completionTokens = usage?.completion_tokens ?? usage?.completionTokens ?? countTokens(raw);
      recordLlmCall({ model: cfg.model, role: "import_parse", promptTokens, completionTokens, totalTokens: usage?.total_tokens ?? usage?.totalTokens ?? (promptTokens + completionTokens), baseURL: cfg.baseURL, durationMs: Date.now() - t0 });
      if (!raw || raw.trim().length < 20) return { raw: "", error: `${cfg.label} 返回空内容`, sec: parseFloat(sec) };
      return { raw, sec: parseFloat(sec) };
    } catch (e) {
      clearTimeout(timer);
      const isAbort = e instanceof Error && e.name === "AbortError";
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      lastErr = `${cfg.label} ${isAbort ? `超时(${CALLFLASH_TIMEOUT_MS / 1000}s)` : (e instanceof Error ? e.message : String(e))}`.slice(0, 200);
      if (attempt < CALLFLASH_MAX_RETRIES) continue; // 网络错误/超时重试
      recordFail();
      return { raw: "", error: lastErr, sec: parseFloat(sec) as any };
    }
  }
  recordFail();
  return { raw: "", error: lastErr || `${cfg.label} 重试耗尽`, sec: 0 };
}

// ═══════════════════════════════════════════════
// POST
// ═══════════════════════════════════════════════

export async function POST(request: Request) {
  // L2-001：导入解析限流（1 分钟 5 次），业务 LLM 调用前拦截
  if (!rateLimit("import/parse", clientIp(request), 5, 60000).ok) {
    return rateLimitResponse();
  }

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "请求体必须是 JSON" }, { status: 400 });
  }
  const { projectId, rawText, volumeMode, importMode: userMode, charactersOnly } = body;

  // L2-002：rawText 上限（必须在 SSE 流创建前拦截，才能正确返回 413）
  if (typeof rawText === "string" && rawText.length > 500000) {
    return new Response(JSON.stringify({ error: "导入文本过长（上限 500000 字）" }), { status: 413 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let taskId: string | undefined;
      const send = (data: Record<string, unknown>) => {
        if (taskId) data.taskId = taskId;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        // 进度同步到任务表（fire-and-forget，不阻塞 SSE 流）
        if (taskId && typeof data.pct === "number") {
          void prisma.importTask.update({ where: { id: taskId }, data: { progress: data.pct as number, status: data.type === "error" ? "failed" : "parsing" } }).catch(() => {});
        }
      };

      try {
        if (!projectId || !rawText) { send({ type: "error", message: "缺少 projectId 或 rawText" }); controller.close(); return; }
        const text = (rawText as string).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        if (text.length < 30) { send({ type: "error", message: "文本太短" }); controller.close(); return; }

        // 建导入任务记录（异步化：断线后可凭 taskId 轮询恢复）
        try {
          const t = await prisma.importTask.create({
            data: { projectId: projectId as string, importMode: (userMode as string) || "settings", status: "parsing", progress: 1, rawTextLen: text.length },
          });
          taskId = t.id;
        } catch { /* 任务表写入失败不阻断主流程 */ }

        send({ type: "progress", stage: "init", message: "连接数据库...", pct: 1 });
        const project = await prisma.project.findUnique({ where: { id: projectId as string } });
        if (!project) { send({ type: "error", message: "项目不存在" }); controller.close(); return; }

        const importMode = (userMode as string) || "settings";
        const pName = project.name;
        const pGenre = project.genre;
        const isCharOnly = charactersOnly === true;

        const settings = await getSettings();
        const dsKey = settings.apiKey || process.env.LLM_API_KEY || "";
        const { model, baseUrl } = settings;
        const dsConfigA: CallConfig = { baseURL: baseUrl, apiKey: dsKey, model, label: "LLM" };
        const dsConfigB: CallConfig = { baseURL: baseUrl, apiKey: dsKey, model, label: "LLM" };

        send({ type: "progress", stage: "ready", message: `${text.length.toLocaleString()} 字 · ${isCharOnly ? "仅人物卡" : "人物+世界"}`, pct: 3 });

        const t0 = Date.now();

        // ── 正则预扫描角色数量 ──
        const charBlocks = findCharBlocks(text);
        const estimatedCount = charBlocks.length;

        send({ type: "progress", stage: "scan", message: `🔍 正则预扫描: ~${estimatedCount}个角色编号行`, pct: 4 });

        // ── 分块决策 ──
        // 触发条件：编号角色 > CHUNK_SIZE，或全文长度超过单块字符预算（大长文/未编号长文强制分块，P1-3）
        const needsChunking = estimatedCount > CHUNK_SIZE || text.length > CHUNK_CHAR_BUDGET;

        // ── 人物提取Prompt模板 ──
        const charSystemPrompt =
          "角色提取器。任务是从原文里\"抄\"出确实写到的信息：外貌、性格、能力、关系、对话风格。" +
          "原文没写的字段一律留空，禁止推断、禁止补全、禁止按常见套路编造。只输出 JSON。";
        const buildCharPrompt = (chunkText: string, chunkInfo = "") => `你是角色提取器。任务是**抄**，不是**编**。${chunkInfo}

【只收这几类人】原文里满足任一：有台词 / 有动作 / 有外貌或身份描写 / 被别的角色当面称呼。
纯过渡句里的路人（"一个人走过去""众人哗然""有人敲门"）不收；地名、门派、法宝不是人。

【逐字段的证据规则——这是最重要的一段】
name = 原文里的名字（去掉"——"之后的修饰）。同一人的不同称呼放 aliases，**只在能确定是同一人时**才合并。
background = 原文写到的来历与处境，可照抄可概括；**原文没写就留空**。
age / gender = 只有原文明说才填（"二十四岁""她是女子"）。**禁止按"主角一般16-25岁、师傅40+"这类套路推**。
appearance = 只填原文写到的那几项（发/眼/身高/身形/特征/穿着），没写的留空串。
personality = 只从原文的行为与对话里归纳；归纳不出来就留空（空串/空数组都是正确答案）。
abilities / relationships / dialogueStyle / timeline = 逐条只收原文有依据的。
hiddenMotives = **尤其不许猜**：原文没有暗示就留空。

【禁止】
· 禁止把「主角/师傅/反派」的常见设定套到具体人身上。
· 禁止为了让字段好看而编年龄、编外貌、编门派、编隐藏动机。
· 禁止把地名 / 门派 / 物品写成角色名。

【输出】只输出 JSON。**字段可以空：空是对的，编是错的。**

【作品信息】
名称：${pName} · 类型：${safeJoin(pGenre, "、")}

【文本】
${chunkText}

{"characters":[{"name":"","aliases":[],"role":"supporting","age":"","gender":"","appearance":{"hair":"","eyes":"","height":"","build":"","features":"","attire":""},"personality":{"dominant":"","drive":"","contradiction":"","habits":[],"socialMask":""},"background":"","abilities":[],"hiddenMotives":[],"relationships":[],"dialogueStyle":{"description":"","examples":[],"vocabulary":[],"speechPatterns":[]},"timeline":[],"arcProgress":"","currentStatus":"alive","tags":["📥导入"]}]}
`;

        // ── 人物提取 + 世界提取 ──
        let chars: Record<string, unknown>[] = [];
        let failedChunks = 0;
        let skippedChunks = 0;
        let totalChunks = 1;
        let worldFailed = false; // P1：B路世界设定/文风提取失败独立标记
        let lore: Record<string, unknown>[] = [];
        let style: Record<string, unknown> = {};

        // P1-2：全局 deadline——避免 300s 平台强杀导致整次解析结果丢失。
        // 到点即停：不再领取新块/B路，已完成块如实上链为 partial，不整次丢弃（更糟的回归）。
        const PARSE_DEADLINE_MS = 280_000; // 留 20s 余量给平台 maxDuration(300s) 与收尾
        const parseDeadline = t0 + PARSE_DEADLINE_MS;
        const pastDeadline = () => Date.now() > parseDeadline;
        let deadlineHit = false;

        // P1-3：B 路世界/文风提取抽为可并发函数，与分块同受 deadline 约束；
        // 在分块模式下与 A 路并行拉起，避免串行尾部独自吃掉数十~180s 加剧超时。
        const runWorldExtraction = async () => {
          if (pastDeadline()) { worldFailed = true; return; }
          const loreText = needsChunking ? buildLoreSample(text) : text;
          const chunkNote = needsChunking ? "(长文已按头/中/尾采样抽取)" : "";

          const lorePrompt = `从设定文本中提取世界设定词条和写作风格。${chunkNote}

${THREE_CARD_BOUNDARIES}

【作品信息】
名称：${pName} · 类型：${safeJoin(pGenre, "、")}

【设定文本】
${loreText}

【时序判定——同人开局按这个走】
每条设定额外输出 knownAtStart / firstChapter / isSpoiler。
开局时就存在、当时的人能知道的设定标 knownAtStart=true；后期才出现的组织、能力、人物、
身份升级、终局形态与结局反转标 knownAtStart=false。isSpoiler 只给结局才揭晓的真相。
本轮输入是采样文本，没有章号：firstChapter 找不到就给 null，不许猜章号。
「三年前发过大水」这类**往事**若开局时人们就知道，仍算 knownAtStart=true——
knownAtStart=false 只给「开局时还没发生 / 还没被人知道」的东西。

【节标题不是设定】
「创作背景 / 角色介绍 / 负面效果 / 第一部结局 / 登场角色」这类短行是**节标题**，只用于定位。
绝不从标题本身提炼一条设定——只有当正文里确实有具体内容支撑时，这个名字才配当一条词条。

【写法——写现在的样子，也写怎么变成现在这样】
content 写「现在是什么样」；如果它和早先不一样（换了首领、迁了地盘、废了旧规矩），
写明**从什么变成什么**。只写终态，后续注入会把十几章前的旧状态当现在。

【数量】
高价值设定少就少给，**不要为了凑满上限硬编**；一条都没有就给空数组。
**每条 content 都要能在【设定文本】里指出出处**（一句话或一个场景）。
查不到出处的设定不要写——宁可少，不可编。原作的常识、别处的设定、你自己补的背景，都不算出处。

【时间锚点】写相对时间（三年前 / 半月后 / 数日后）必须在同一句里交代参照事件：
「三年前灰江发大水，沈砚独自撑住半座桥」可以；「三年前的一场变故让他不再打铁」不行——
三年的起点是什么？换本书换个读者都定位不了。近指（当日 / 次日 / 当夜）不必交代。

【输出格式——纯JSON，无markdown】
{"lore":[{"title":"","category":"geography|faction|magic_system|history|culture|creature|item|custom","keys":[],"content":"","knownAtStart":true,"firstChapter":null,"isSpoiler":false}],"style":{"povType":"third_person_limited","narrativeDistance":"medium","avgSentenceLength":25,"shortSentenceRatio":0.3,"longSentenceRatio":0.15,"dialogueRatio":0.35,"descriptionRatio":0.25,"actionRatio":0.25,"innerThoughtRatio":0.15,"tonalMarkers":{},"lexicalFeatures":{},"styleDescription":"","sampleText":""}}`;

          const resB = await callFlash(
            dsConfigB,
            "世界设定+文风提取器。严格遵循三卡分界标准。每条设定必须在给定文本里有出处，查不到出处的不写。只输出JSON。",
            lorePrompt,
            32768, // 无上限提取——输出拉满
          );

          if (resB.error) {
            worldFailed = true;
            send({ type: "progress", stage: "path-b-done", message: `⚠️ 世界提取失败: ${resB.error}`, pct: 90 });
          } else {
            try {
              const p = parseAIJson(resB.raw);
              lore = (Array.isArray(p.lore) ? p.lore : []).map(normLore).filter(l => l.title);
              if (typeof p.style === "object" && p.style !== null) style = p.style as Record<string, unknown>;
              send({ type: "progress", stage: "path-b-done", message: `✅ 世界提取完成 · ${lore.length}词条${chunkNote} · ${resB.sec}s`, pct: 90 });
            } catch (e) {
              worldFailed = true;
              send({ type: "progress", stage: "path-b-done", message: `⚠️ 世界JSON解析失败`, pct: 90 });
            }
          }
        };

        if (needsChunking && !isCharOnly) {
          // 分块模式：按字符预算分块（保留重叠），不再纯按编号行数（P1-3）
          const chunks = chunkByBudget(text, CHUNK_CHAR_BUDGET, CHUNK_OVERLAP);
          totalChunks = chunks.length;
          send({ type: "progress", stage: "chunk", message: `📦 分${chunks.length}块处理 · 每块≤${CHUNK_SIZE}个角色`, pct: 5 });
          await new Promise(r => setTimeout(r, 100));

          let totalChars = 0;
          // F4：限流并发解析各块（4 路 Promise.all 池），压短总耗时避免超 maxDuration(300s) 被强杀。
          // 逐块进度按完成顺序回报（不丢块、不重复）；最终按块序聚合，保证角色/词条完整。
          // P1-2：worker 取块前检查 deadline，到点停止领取新块。
          const CONCURRENCY = 4;
          const chunkResults: Record<number, Record<string, unknown>[]> = {};
          let doneCount = 0;
          let nextIdx = 0;
          const workers: Promise<void>[] = [];
          const workerCount = Math.min(CONCURRENCY, chunks.length);
          for (let w = 0; w < workerCount; w++) {
            workers.push((async () => {
              while (true) {
                if (pastDeadline()) { deadlineHit = true; break; }
                const ci = nextIdx++;
                if (ci >= chunks.length) break;
                const chunkInfo = `[第${ci + 1}/${chunks.length}块]`;
                send({ type: "progress", stage: `chunk-${ci}`, message: `📡 第${ci + 1}/${chunks.length}块分析中...`, pct: 5 + Math.round((ci / chunks.length) * 75) });

                const res = await callFlash(dsConfigA, charSystemPrompt, buildCharPrompt(chunks[ci], chunkInfo), 32768);
                if (res.error) {
                  failedChunks++;
                  send({ type: "progress", stage: `chunk-${ci}-err`, message: `⚠️ 第${ci + 1}块失败: ${res.error}`, pct: 5 + Math.round(((doneCount + 1) / chunks.length) * 75) });
                } else {
                  try {
                    const p = parseAIJson(res.raw);
                    const pc = Array.isArray(p.characters) ? p.characters.map(normChar).filter(c => c.name) : [];
                    chunkResults[ci] = pc;
                    totalChars += pc.length;
                    send({ type: "progress", stage: `chunk-${ci}-ok`, message: `✅ 第${ci + 1}块完成 · ${pc.length}角色`, pct: 5 + Math.round(((doneCount + 1) / chunks.length) * 75) });
                  } catch (e) {
                    failedChunks++;
                    send({ type: "progress", stage: `chunk-${ci}-err`, message: `⚠️ 第${ci + 1}块JSON解析失败`, pct: 5 + Math.round(((doneCount + 1) / chunks.length) * 75) });
                  }
                }
                doneCount++;
              }
            })());
          }
          // P1-3：B 路与分块并行拉起（独立并发），受同一 deadline 约束，避免串行尾部加剧超时
          const bPromise = runWorldExtraction();
          await Promise.all([...workers, bPromise]);
          // 按块序聚合，确保不丢块、不重复
          for (let ci = 0; ci < chunks.length; ci++) {
            if (chunkResults[ci]) chars.push(...chunkResults[ci]);
          }
          if (deadlineHit) skippedChunks = chunks.length - Object.keys(chunkResults).length;
          send({ type: "progress", stage: "chunk-done", message: `✅ 分块完成 · ${totalChars}角色 · ${chunks.length}块${deadlineHit ? "（deadline 中断，未完成块记为 partial）" : ""}`, pct: 85 });
        } else {
          // 单次调用模式（角色少或仅人物卡模式）
          send({ type: "progress", stage: "launch", message: isCharOnly ? `👤 仅人物卡 · Flash单路` : `A路 Flash→人物 | B路 Flash→世界`, pct: 5 });
          await new Promise(r => setTimeout(r, 100));
          send({ type: "progress", stage: "calling", message: `📡 调用DeepSeek Flash...`, pct: 10 });

          // P1-3：A 路与 B 路并发拉起（仅人物卡模式只跑 A 路），均受 deadline 约束
          const aPromise = (async () => {
            const resA = await callFlash(dsConfigA, charSystemPrompt, buildCharPrompt(text), 32768);
            send({ type: "progress", stage: "api-done", message: `📥 API返回 · 解析中...`, pct: 85 });

            if (resA.error) {
              failedChunks++;
              send({ type: "progress", stage: "path-a-done", message: `⚠️ 人物提取失败: ${resA.error}`, pct: 60 });
            } else {
              try {
                const p = parseAIJson(resA.raw);
                const pc = Array.isArray(p.characters) ? p.characters : [];
                chars = pc.map(normChar).filter(c => c.name);
                send({ type: "progress", stage: "path-a-done", message: `✅ 人物提取完成 · ${chars.length}角色 · ${resA.sec}s`, pct: 60 });
              } catch (e) {
                failedChunks++;
                send({ type: "progress", stage: "path-a-done", message: `⚠️ JSON解析失败: ${String(e).slice(0, 100)}`, pct: 60 });
              }
            }
          })();
          const bPromise = isCharOnly ? Promise.resolve() : runWorldExtraction();
          await Promise.all([aPromise, bPromise]);
        }

        // ── 接地回核（借 google/langextract `resolver.py:359-432` 的容错对齐思路）──
        // 解析完立刻把每条设定对回原文：设定名在原文查不到、或内容在原文几乎无依据 → 不落库。
        // 纯本地字符串比对（O(字数) 建索引 + 每条 O(内容长)），零额外 LLM 调用——
        // 这一步能挡掉模型最毒的一种错误：从节标题（「负面效果」「第一部结局」）
        // 或者名字的联想里凭空造一条设定，触发词编了、内容编了，注入时还永远不触发。
        const loreDropped: { title: string; why: string }[] = [];
        if (lore.length) {
          const gIdx = buildGroundIndex(text);
          const kept: Record<string, unknown>[] = [];
          for (const l of lore) {
            const title = String(l.title ?? "");
            // 先剥时序标记再核——标记是我们自己加的，不该参与覆盖率
            const content = stripRevealTag(String(l.content ?? ""));
            const keys = Array.isArray(l.keys) ? (l.keys as unknown[]).map(String) : [];
            const g = judgeEntry({ title, keys, content }, gIdx);
            if (g.verdict === "fabricated") {
              loreDropped.push({ title, why: g.why });
              continue;
            }
            if (keys.length > 0 && g.keyHits === 0) l.keys = [title];
            kept.push(l);
          }
          if (loreDropped.length) {
            send({
              type: "progress",
              stage: "ground",
              message: `接地回核：${loreDropped.length} 条设定在原文里查不到依据，已剔除（${loreDropped
                .slice(0, 3)
                .map((d) => d.title)
                .join("、")}）`,
              pct: 92,
            });
          }
          lore = kept;
        }

        // ── 去重 ──
        const charMap = new Map<string, Record<string, unknown>>();
        for (const c of chars) { const k = String(c.name || "").toLowerCase().trim(); if (k && !charMap.has(k)) charMap.set(k, c); }
        const loreMap = new Map<string, Record<string, unknown>>();
        for (const l of lore) { const k = String(l.title || "").toLowerCase().trim(); if (k && !loreMap.has(k)) loreMap.set(k, l); }

        /**
         * 清掉模型自己写的「未知 / 不详」占位（2026-12-12）。
         *
         * 提示词已经要求「没写就留空」，但模型仍会把 age 填成「未知」——它把占位当成了回答。
         * 这类值写进库会变成一条假事实：后面「一键补全」分不清「原文没说」和「作者写了未知」，
         * 界面上还会显示成一个确定的岁数栏位。所以出口统一洗一遍：占位词一律清成空。
         */
        const PLACEHOLDERS = /^(未知|不详|不明|未知年龄|未知性别|暂无|无|—|-|\?|？)$/;
        const cleanPlaceholder = (v: unknown): string => {
          const t = String(v ?? "").trim();
          return PLACEHOLDERS.test(t) ? "" : t;
        };
        const finalChars = Array.from(charMap.values()).map((c: any) => ({
          ...c,
          age: cleanPlaceholder(c?.age),
          gender: cleanPlaceholder(c?.gender),
        }));
        const finalLore = Array.from(loreMap.values());
        const totalSec = ((Date.now() - t0) / 1000).toFixed(1);

        send({ type: "progress", stage: "done-pre", message: `${finalChars.length}角色 ${finalLore.length}词条 · ${totalSec}s`, pct: 99 });

        // P1-2/P1：闭环失败标记——worldFailed 或 deadline 跳过块（skippedChunks>0）时，已完成的块如实上链为 partial，不丢全部结果
        const anyFailed = failedChunks > 0 || worldFailed || skippedChunks > 0;
        const importStatus = anyFailed ? (failedChunks + skippedChunks >= totalChunks && !worldFailed ? "failed" : "partial") : "completed";
        /**
         * 章节这层是纯正则，与 LLM 无关，所以放在这里补上（2026-12-12）。
         *
         * 原来这里恒回 `detectedChapters: []`——「书稿 · 智能识别」承诺的切章
         * 从来没有发生过，前端预览里的章节那一栏永远是空的，作者以为切章失败。
         * 现在按实体章切出来，content 带全文（落库要靠它，不能是 200 字片段）；
         * `settings` 档语义就是「只抽三卡、不建章节」，所以不切。
         */
        const detectedChapters =
          userMode === "settings"
            ? []
            : splitChapters(text, { splitVolumes: volumeMode === true }).chapters.map((c, i) => ({
                chapterTitle: c.title,
                order: i,
                content: c.content,
                wordCount: c.wordCount,
                contentSnippet: c.content.slice(0, 120).replace(/\n/g, " "),
              }));
        send({
          type: "done",
          status: importStatus,
          failedChunks,
          detectedChapters,
          extractedCharacters: finalChars,
          extractedLoreEntries: finalLore,
          extractedStyle: style,
          meta: { importMode, chapterCount: detectedChapters.length, characterCount: finalChars.length, loreCount: finalLore.length, loreDropped: loreDropped.length, loreDroppedTitles: loreDropped.slice(0, 8).map((d) => d.title), inputTokens: countTokens(text), rawCharCount: text.length, modelUsed: model, extractTimeSeconds: parseFloat(totalSec), totalTimeSeconds: parseFloat(totalSec), estimatedTotal: estimatedCount, failedChunks, skippedChunks, worldFailed, chunked: needsChunking, worldCoverage: needsChunking ? "sampled" : "full" },
        });
        if (taskId) {
          void prisma.importTask.update({ where: { id: taskId }, data: { status: importStatus, progress: 100, result: { characters: finalChars, lore: finalLore, style, chapters: detectedChapters, failedChunks, skippedChunks, worldFailed } as any } }).catch(() => {});
        }

      } catch (err) {
        // L2-003：SSE 错误路径泛化，不向客户端回显原始 err.message
        console.error("[import/parse] 处理失败:", err);
        send({ type: "error", message: "服务器内部错误，请查看日志" });
        const msg = err instanceof Error ? err.message : String(err);
        if (taskId) void prisma.importTask.update({ where: { id: taskId }, data: { status: "failed", error: msg } }).catch(() => {});
      } finally { controller.close(); }
    },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
}

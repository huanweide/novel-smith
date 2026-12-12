/**
 * 真跑压力测试（2026-11-30）。
 *
 * 目的：前面那几层（语义四容器 / 章纲 / NPC 同权 / 物品词条 / overflow 落库）
 * 全部只有隔离验证。这个脚本走**完整回合**：真建本、真开局、连跑 N 轮、真收尾。
 *
 * 三条纪律：
 *   · **不碰玩家存档**：自建一个「压力测试本」，题目带时间戳，跑完不删（报告里给清理命令）。
 *   · **不遮丑**：任何一轮失败都记下来继续跑，不中断——压力测试要的就是失败率。
 *   · **每轮都查库**，不信接口回执：回执说变了、库里没变，就是静默失效。
 *
 * 用法：
 *   node_modules/.bin tsx scripts/live-stress.ts            # 跑 8 轮
 *   node_modules/.bin tsx scripts/live-stress.ts --rounds 4 # 少跑几轮
 *   node_modules/.bin tsx scripts/live-stress.ts --clean    # 删掉所有「压力测试本」
 */
import { prisma } from "@/lib/prisma";
import { readNarrative, writeEnvelope, emptyLedger } from "@/core/game/narrative/ledger";
import { writeFileSync } from "fs";
import { join } from "path";

const BASE = process.env.STRESS_BASE || "http://127.0.0.1:3001";
const MARK = "压力测试本";

const argv = process.argv.slice(2);
const ROUNDS = Number(argv[argv.indexOf("--rounds") + 1]) || 8;

const LINES: string[] = [];
const log = (s = "") => {
  console.log(s);
  LINES.push(s);
};

// ── 世界素材：一份最小的完整世界，四类实体都有专名，才能验语义层认不认得出 ──
const CARDS = [
  {
    id: "wc_geo_linjiang",
    title: "临江渡",
    category: "geography",
    keys: ["临江渡", "渡口"],
    reviewStatus: "approved",
    content: "临江边最大的渡口，白日商船不断，入夜封渡。岸上有集市、栈桥、几家脚店。",
  },
  {
    id: "wc_geo_yucheng",
    title: "虞城",
    category: "geography",
    keys: ["虞城", "县城"],
    reviewStatus: "approved",
    content: "临江往北三十里的县城，城墙半旧，镇武司在此设衙。",
  },
  {
    id: "wc_fac_zhenwu",
    title: "镇武司",
    category: "faction",
    keys: ["镇武司", "巡丁"],
    reviewStatus: "approved",
    content: "【类型】皇朝缉捕衙门\n【宗旨】缉盗、押解、查禁私盐\n【处境】近月在各渡口设卡，查一桩丢了军械的旧案",
  },
  {
    id: "wc_char_shen",
    title: "沈观澜",
    category: "character_relationship",
    keys: ["沈观澜"],
    reviewStatus: "approved",
    content: "【身份】失了官的旧捕头\n【性格】寡言，认死理\n【处境】身上带着一柄裹着旧布的长刀，从江上来",
  },
  {
    id: "wc_char_laohuang",
    title: "老黄",
    category: "character_relationship",
    keys: ["老黄", "船家"],
    reviewStatus: "approved",
    content: "【身份】在临江渡撑了三十年船的老船家\n【性格】嘴碎，怕事，见官就矮三分\n【处境】知道渡口上下的闲话",
  },
  {
    id: "wc_char_hantieyi",
    title: "韩铁衣",
    category: "character_relationship",
    keys: ["韩铁衣", "巡丁头目"],
    reviewStatus: "approved",
    content: "【身份】镇武司在临江渡的巡丁头目\n【性格】做事讲规矩，不讲情面\n【处境】奉命设卡，急着交差",
  },
  {
    id: "wc_law_curfew",
    title: "江上宵禁",
    category: "law",
    keys: ["宵禁", "封渡"],
    reviewStatus: "approved",
    content: "入夜后渡船不许过江，违者按私渡论，可当场拿人。",
  },
];

const SYNOPSIS =
  "三垣江湖：皇朝衰而武林盛，镇武司在各渡口设卡查一桩丢了军械的旧案。" +
  "主角沈观澜是失了官的旧捕头，从江上来，身上带着一柄裹着旧布的长刀。";

/** 八轮行动：四种类型混着来，专门压语义层的四个容器 */
const PLAN: Array<{ type: string; text: string; 想验什么: string }> = [
  { type: "observe", text: "我在临江渡的渡口下船，先看看这地方现在是什么样子。", 想验什么: "地点状态 / 开局落位" },
  { type: "custom", text: "我找船家老黄，用二十文买下他那柄裹着旧布的长刀，当场把布解开。", 想验什么: "物品词条：建卡 + 外观 + 生图" },
  { type: "dialogue", text: "我问老黄：镇武司的人为什么在渡口设卡，这半月都查些什么。", 想验什么: "NPC 记忆 / 对话" },
  { type: "combat", text: "渡口的巡丁要夺我的刀，我把刀横在身前，跟他们动手。", 想验什么: "战斗 / 物品状态变化 / 势力反应" },
  { type: "explore", text: "我往北撤，连夜去虞城。", 想验什么: "移动 / places / 时间线" },
  { type: "rest", text: "我在虞城的客栈歇一夜，向伙计打听镇武司最近的动向。", 想验什么: "势力处境 / 实时演算" },
  { type: "custom", text: "我去虞城镇武司衙门口，求见掌事的人，要跟他谈条件。", 想验什么: "新人物 / 新势力 / 因果" },
  { type: "observe", text: "我看清衙门前新挂的那面旗，上面写的是什么字。", 想验什么: "世界卡 / 图形识别类描写" },
];

// ── SSE ────────────────────────────────────────────────────────────

async function postJson(path: string, body: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} ${res.status} ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

/** 读 SSE，返回最后一帧（game_done / start_done），顺手收集所有事件类型 */
async function postSSE(path: string, body: unknown): Promise<{ last: any; types: string[] }> {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error(`${path} ${res.status} ${(await res.text()).slice(0, 200)}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let last: any = null;
  const types = new Set<string>();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() || "";
    for (const p of parts) {
      for (const line of p.split("\n")) {
        const m = /^data:\s*(.*)$/.exec(line.trim());
        if (!m || !m[1]) continue;
        let ev: any;
        try {
          ev = JSON.parse(m[1]);
        } catch {
          continue;
        }
        if (ev?.type) types.add(ev.type);
        // 错误事件有两种形状：老的是 {error}，sseError 是 {content,code,hint}——两种都要读，
        // 只读 error 会在真报错时显示成一句看不懂的「（SSE error）」
        if (ev?.type === "error") throw new Error(ev.error || ev.content || `SSE error ${ev.code || ""}`);
        last = ev;
      }
    }
  }
  return { last, types: [...types] };
}

// ── 状态快照（一律查库，不信回执）────────────────────────────────────

async function snapshot(tag: string) {
  const sess = await prisma.gameSession.findFirst({
    where: { sagaId: SAGA_ID },
    orderBy: { updatedAt: "desc" },
    select: { id: true, currentRound: true, totalWords: true, extensions: true },
  });
  const saga = await prisma.gameSaga.findUnique({
    where: { id: SAGA_ID },
    select: { causality: true, characterSheets: true, relations: true },
  });
  const led = readNarrative(saga?.causality);
  const ext: any = (sess?.extensions as any) || {};
  const items = (led.worldCards || []).filter((c: any) => c.category === "item");
  const factions = (led.worldCards || []).filter((c: any) => c.category === "faction");
  const sheets = (saga?.characterSheets as any) || {};
  const dead = Object.entries(sheets).filter(([, v]: any) => v?.dead).map(([k]) => k);
  const loc = Object.entries(sheets)
    .filter(([, v]: any) => v?.status?.location)
    .map(([k, v]: any) => `${k}@${v.status.location}`);

  log(`  ▸ 库内 ${tag}：round=${sess?.currentRound ?? "?"} 字数=${sess?.totalWords ?? "?"}`);
  log(`    世界卡 ${led.worldCards?.length ?? 0}（势力 ${factions.length} / 物品 ${items.length}）`);
  log(`    地点 states：${JSON.stringify(ext.places?.states || {})}`);
  log(`    人物表：${loc.join("、") || "（无所在）"}${dead.length ? ` ｜ 已死：${dead.join("、")}` : ""}`);
  const bag = await prisma.gameState.findFirst({
    where: { sessionId: sess?.id },
    orderBy: { round: "desc" },
    select: { items: true },
  });
  const bagNames = ((bag?.items as any[]) || []).map((i: any) => `${i.name}×${i.qty ?? 1}`);
  log(`    背包：${bagNames.join("、") || "（空）"}`);
  log(`    overflow：${(ext.overflow || []).length} 条 ${(ext.overflow || []).slice(-3).map((o: any) => `${o.who}·${o.field}`).join("；")}`);
  if (items.length) {
    log(
      `    物品词条：` +
        items
          .map((c: any) => `${c.title}[${c.appearance?.state || "无状态"}·v${c.avatarVersion ?? 0}${c.vital ? "·关键" : ""}]`)
          .join("、")
    );
  }
  return { led, ext, sheets, sess };
}

// ── 主流程 ─────────────────────────────────────────────────────────

let SAGA_ID = "";
let CHAPTER_ID = "";

async function main() {
  const t0 = Date.now();
  log(`# 真跑压力测试 ${new Date().toISOString()}  轮次 ${ROUNDS}`);
  log(`服务 ${BASE}`);

  // ── 建本（真走接口，不手写库）──
  const title = `${MARK}-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`;
  const created = await postJson("/api/game/saga", { mode: "fresh", title, synopsis: SYNOPSIS });
  SAGA_ID = created?.saga?.id;
  if (!SAGA_ID) throw new Error("建本失败：" + JSON.stringify(created).slice(0, 200));
  const chapter = await prisma.gameSagaChapter.findFirst({ where: { sagaId: SAGA_ID } });
  CHAPTER_ID = chapter!.id;
  log(`\n## 建本  ${title}  saga=${SAGA_ID} chapter=${CHAPTER_ID}`);

  // 世界素材灌进账本 + 主角名（真实建本走素材池，这里直塞等价物）
  await prisma.gameSaga.update({
    where: { id: SAGA_ID },
    data: {
      playAsName: "沈观澜",
      causality: writeEnvelope(null, [], { ...emptyLedger(), worldCards: CARDS as any }) as any,
      sourceSnapshot: JSON.stringify({
        bookName: title,
        synopsis: SYNOPSIS,
        derivedAt: new Date().toISOString(),
        characters: [
          { name: "沈观澜", role: "主角", currentStatus: "alive", background: "失了官的旧捕头" },
          { name: "老黄", role: "配角", currentStatus: "alive", background: "临江渡的老船家" },
          { name: "韩铁衣", role: "配角", currentStatus: "alive", background: "镇武司巡丁头目" },
        ],
      }),
    },
  });
  log(`  素材 ${CARDS.length} 张卡 + 3 个角色，主角=沈观澜`);

  // ── 开局 ──
  const s0 = Date.now();
  const startRes = await postSSE("/api/game/start", {
    sagaId: SAGA_ID,
    sagaChapterId: CHAPTER_ID,
    concept: "我从临江渡的渡口下船，身上只有三十文钱。",
  });
  const sessionId = startRes.last?.sessionId;
  if (!sessionId) throw new Error("开局没拿到 sessionId：" + JSON.stringify(startRes.last).slice(0, 300));
  log(`\n## 开局  ${((Date.now() - s0) / 1000).toFixed(1)}s  正文 ${(startRes.last?.narrative || "").length} 字  选项 ${(startRes.last?.options || []).length}`);
  log(`  ${(startRes.last?.narrative || "").replace(/\s+/g, " ").slice(0, 160)}…`);
  await snapshot("开局后");

  // ── 压力：连跑 N 轮，失败不中断 ──
  const stats: Array<{ i: number; type: string; ms: number; words: number; ok: boolean; note: string }> = [];
  for (let i = 0; i < ROUNDS; i++) {
    const step = PLAN[i % PLAN.length];
    log(`\n## 回合 ${i + 1}  [${step.type}] ${step.想验什么}`);
    log(`  行动：${step.text}`);
    const a = Date.now();
    let ok = true;
    let note = "";
    let words = 0;
    try {
      const r = await postSSE("/api/game/action", {
        sessionId,
        actionType: step.type,
        actionText: step.text,
      });
      const n = r.last?.narrative || "";
      words = n.length;
      log(`  ${((Date.now() - a) / 1000).toFixed(1)}s  正文 ${words} 字  事件 ${r.types.length} 种`);
      log(`  ${n.replace(/\s+/g, " ").slice(0, 200)}…`);
      const ents = (r.last?.newEntities || []).map((e: any) => `${e.name}(${e.type})`);
      if (ents.length) log(`  新实体：${ents.join("、")}`);
      const ics = (r.last?.itemChanges || []).map((c: any) => `${c.operation}·${c.name}`);
      if (ics.length) log(`  物品变化：${ics.join("、")}`);
      const tls = r.last?.titles || [];
      if (tls.length) log(`  称号：${tls.join("、")}`);
      if (r.last?.beat) log(`  这一拍：${r.last.beat}`);
    } catch (e: any) {
      ok = false;
      note = String(e?.message || e).slice(0, 160);
      log(`  ❌ 失败 ${((Date.now() - a) / 1000).toFixed(1)}s：${note}`);
    }
    stats.push({ i: i + 1, type: step.type, ms: Date.now() - a, words, ok, note });
    await snapshot(`回合 ${i + 1} 后`);
  }

  // ── 收尾：这才是章纲的入口 ──
  log(`\n## 结束本章（章纲在这一步后台写）`);
  const e0 = Date.now();
  let endOk = true;
  try {
    const endRes = await postJson("/api/game/end", { sessionId });
    log(`  ${((Date.now() - e0) / 1000).toFixed(1)}s  总字数 ${endRes?.totalWords ?? "?"}  状态 ${endRes?.status ?? "?"}`);
  } catch (e: any) {
    endOk = false;
    log(`  ❌ 收尾失败：${String(e?.message || e).slice(0, 200)}`);
  }

  // 章纲是后台写的，给它时间
  let digest = "";
  for (let k = 0; k < 10; k++) {
    await new Promise((r) => setTimeout(r, 3000));
    const ch = await prisma.gameSagaChapter.findUnique({ where: { id: CHAPTER_ID } });
    digest = (ch as any)?.digest || "";
    if (digest.length >= 80) break;
  }
  log(`\n## 章纲（${digest.length} 字）`);
  log(digest ? digest.replace(/\s+/g, " ").slice(0, 600) : "  ❌ 空——「填表没有的，总结章纲」没有落地");

  // ── 汇总 ──
  const okCount = stats.filter((s) => s.ok).length;
  const avg = stats.reduce((a, b) => a + b.ms, 0) / Math.max(1, stats.length);
  const finalSnap = await snapshot("收尾后");
  log(`\n## 汇总`);
  log(`  回合成功 ${okCount}/${stats.length}｜平均 ${(avg / 1000).toFixed(1)}s｜总耗时 ${((Date.now() - t0) / 60000).toFixed(1)}min`);
  for (const s of stats) log(`   #${s.i} ${s.type} ${(s.ms / 1000).toFixed(1)}s ${s.words}字 ${s.ok ? "✓" : "✗ " + s.note}`);
  log(`  章纲：${digest.length} 字｜overflow ${(finalSnap.ext.overflow || []).length} 条`);

  const { join: pjoin } = await import("path");
  const out = pjoin(process.cwd(), "PROCESS", `live-stress-${new Date().toISOString().slice(0, 10)}.md`);
  writeFileSync(out, LINES.join("\n") + "\n", "utf8");
  log(`\n报告：${out}`);
  log(`测试本留在库里（${SAGA_ID}）。清理：node_modules/.bin tsx scripts/live-stress.ts --clean`);
  void pjoin; void join;
}

async function clean() {
  const list = await prisma.gameSaga.findMany({ where: { title: { startsWith: MARK } }, select: { id: true, title: true } });
  for (const s of list) {
    await prisma.gameSaga.delete({ where: { id: s.id } });
    log(`已删 ${s.title}`);
  }
  log(`共清理 ${list.length} 个测试本`);
}

(argv.includes("--clean") ? clean() : main())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

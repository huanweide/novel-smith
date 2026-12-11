/**
 * 攻防文风预演（2026-12-11）
 *
 * 只读，不写库、不跑 LLM、不动存档。
 *
 * 为什么要这个探针：单测只能证明「函数是对的」，证明不了「玩家设的那三段，
 * 到了真实会话里会变成什么文本」。这里从真实 session 的 extensions 读配置，
 * 走生产同一条 `channelsForAction` + `buildStyleBlocks`，把模型真会收到的
 * 那一段原样打印出来——包括战斗时攻防两段同时注入的样子。
 *
 * 用法：
 *   node_modules/.bin/tsx scripts/probe-style.ts [sessionId]
 *   不给 sessionId 就取最近一个 active 会话。
 */
import { prisma } from "../src/lib/prisma";
import { parseExtensions } from "../src/core/game/session-extensions";
import {
  STYLE_CHANNEL_LABEL,
  buildStyleBlocks,
  channelsForAction,
  countGameStyle,
  normalizeGameStyle,
} from "../src/core/game/style-channels";
import { injectNarrativeStyle, narrativeStyleFromConfig } from "../src/core/game/narrative-style";

async function main() {
  const argId = process.argv[2];
  const session = argId
    ? await prisma.gameSession.findUnique({ where: { id: argId }, select: { id: true, sagaId: true, extensions: true } })
    : await prisma.gameSession.findFirst({ where: { status: "active" }, orderBy: { updatedAt: "desc" }, select: { id: true, sagaId: true, extensions: true } });
  if (!session) {
    console.log("没有可用的会话。先开一局再跑。");
    return;
  }

  const cfg = normalizeGameStyle(parseExtensions(session.extensions).gameStyle);
  console.log(`会话 ${session.id}（saga ${session.sagaId || "-"}）`);
  console.log(`已设文风：${countGameStyle(cfg)} 段` +
    (countGameStyle(cfg) ? `（${Object.keys(cfg).map((k) => STYLE_CHANNEL_LABEL[k as keyof typeof STYLE_CHANNEL_LABEL]).join(" · ")}）` : "——空，按原有笔法写"));

  const scenes: { label: string; actionType: string; actionText?: string }[] = [
    { label: "战斗 / 交锋", actionType: "combat" },
    { label: "对话", actionType: "dialogue" },
    { label: "自由输入「我一刀劈过去」", actionType: "custom", actionText: "我一刀劈过去" },
    { label: "普通行动（观察/探索）", actionType: "observe", actionText: "看看四周" },
  ];

  for (const s of scenes) {
    const chans = channelsForAction(s.actionType, s.actionText || "");
    const r = buildStyleBlocks(cfg, chans);
    console.log(`\n──── ${s.label} → 通道 ${chans.join("+")} → 实际注入 ${r.applied.length} 段 ────`);
    console.log(r.text || "（不注入：这几段都没设）");
  }

  /**
   * 叙事文风（小说模式移植）：读 Project.llmConfig，量出四档楼层各落在哪。
   * 这一段完全不碰存档——只读、只打印。
   */
  const saga = session.sagaId
    ? await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { projectId: true } }).catch(() => null)
    : null;
  const proj = saga?.projectId
    ? await prisma.project.findUnique({ where: { id: saga.projectId }, select: { name: true, llmConfig: true } }).catch(() => null)
    : null;

  if (!proj) {
    console.log("\n──── 叙事文风 ────\n这个世界没有关联小说项目，叙事文风无处存放（战斗笔法不受影响）。");
    return;
  }

  const src = narrativeStyleFromConfig((proj.llmConfig || {}) as Record<string, unknown>);
  console.log(`\n──── 叙事文风（项目《${proj.name}》，与小说模式同一份配置）────`);
  console.log(`模板 ${src.templateId || "未选"} · 层级 ${src.layer} · 笔记 ${(src.customStyleNotes || "").length} 字 · 禁用词 ${(src.customForbiddenPatterns || []).length} 条`);
  const whereMap: Record<string, string> = {
    system: "系统提示词末尾",
    depth2: "系统提示词前段（系统上下文）",
    depth1: "本轮指令上方",
    depth0: "本轮指令末尾（正文前强效）",
  };
  for (const layer of ["system", "depth2", "depth1", "depth0"] as const) {
    const r = injectNarrativeStyle({ system: "〔系统提示词〕", action: "〔本轮行动指令〕" }, { ...src, layer });
    if (!r.blocks) {
      console.log(`  ${layer.padEnd(7)} → 不注入（没设内容）`);
      continue;
    }
    console.log(`  ${layer.padEnd(7)} → ${r.blocks} 块 / ${r.chars} 字 → ${whereMap[layer]}`);
  }
  console.log("（四档的实际文本与上面战斗笔法同样格式，这里只量落点，不重复打印。）");
}

main()
  .catch((e) => {
    console.error("探针失败：", e?.message || e);
  })
  .finally(() => prisma.$disconnect());

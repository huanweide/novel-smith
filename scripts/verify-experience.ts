/**
 * 个人经历真机对比（2026-11-30 深夜）。
 *
 * 用户口径：「按照他们人设自己总结经历的样子，试试对比效果，
 * 达到能够理解并且有一定个人风格，有一定日记的效果但不要太长，小事情不记」。
 *
 * 所以这里跑两组，同一章、同一批人：
 *   A 组：给完整人设（身份 + 来历 + 性子）
 *   B 组：只说「一个人」——看人设到底起不起作用
 *
 * **只读**：不写数据库。
 *
 * 用法：tsx scripts/verify-experience.ts
 */
import { prisma } from "@/lib/prisma";
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import { buildExperiencePrompt, parseExperiences, type ExperiencePerson } from "../src/core/game/experience";

const SAGA_SUFFIX = "larot8";

async function main() {
  const saga = await prisma.gameSaga.findFirst({
    where: { id: { endsWith: SAGA_SUFFIX } },
    select: { id: true, playAsName: true, characterSheets: true },
  });
  if (!saga) {
    console.log("找不到这个本");
    return;
  }
  const chapter = await prisma.gameSagaChapter.findFirst({
    where: { sagaId: saga.id, content: { not: "" } },
    select: { index: true, title: true, content: true },
  });
  if (!chapter) {
    console.log("这一章还没有正文");
    return;
  }

  const sheets = (saga.characterSheets as Record<string, any>) || {};
  console.log(`本：${SAGA_SUFFIX}｜主角：${saga.playAsName || "（未设）"}｜角色卡 ${Object.keys(sheets).length} 张\n`);

  /** A 组：真实人设 */
  const withPersona: ExperiencePerson[] = [];
  const noPersona: ExperiencePerson[] = [];
  for (const [name, sheet] of Object.entries(sheets) as Array<[string, any]>) {
    const seen = (Array.isArray(sheet.witnessed) ? sheet.witnessed : [])
      .slice(-2)
      .map((w: any) => String(w?.text || "").trim())
      .filter(Boolean);
    if (!seen.length) continue;
    const persona =
      [sheet.role, sheet.background, sheet.personality].map((x) => String(x || "").trim()).filter(Boolean).join("；") ||
      "一个在这部书里出现过的人";
    withPersona.push({ name, persona, seen });
    noPersona.push({ name, persona: "一个人，没有更多设定", seen });
  }
  if (saga.playAsName && !withPersona.some((p) => p.name === saga.playAsName)) {
    const seen = [String(chapter.content).slice(-600)];
    withPersona.push({
      name: saga.playAsName,
      persona: "这本书的主角，玩家扮演；经历用第一人称，像他自己的随身记",
      seen,
    });
    noPersona.push({ name: saga.playAsName, persona: "一个人，没有更多设定", seen });
  }
  if (!withPersona.length) {
    console.log("没有人有 witnessed——这一章还没真跑过回合？");
    return;
  }
  console.log(`参与：${withPersona.map((p) => p.name).join("、")}`);
  for (const p of withPersona) console.log(`  ${p.name}：${p.persona.slice(0, 60)}`);

  const config = await getEffectiveConfig();
  const client = createLLMClient(config);

  const run = async (people: ExperiencePerson[], label: string) => {
    const raw = (
      await (client as any)
        .chat({
          model: config.writerModel,
          messages: [
            {
              role: "system",
              content: buildExperiencePrompt({
                chapterIndex: chapter.index,
                chapterTitle: chapter.title,
                content: chapter.content,
                people,
              }),
            },
            { role: "user", content: "写他们各自的经历。" },
          ],
          temperature: 0.7,
          maxTokens: 900,
          role: "writer",
        })
        .catch(() => null)
    )?.content;

    const { recorded, dropped } = parseExperiences(String(raw || ""), people.map((p) => p.name));
    console.log(`\n=== ${label} ===`);
    for (const p of people) {
      const t = recorded[p.name];
      console.log(`\n【${p.name}】${t ? `${t.length} 字` : `未记（${dropped[p.name] || "无输出"}）`}`);
      if (t) console.log(`  ${t}`);
    }
    return recorded;
  };

  const a = await run(withPersona, "A 组：带人设");
  const b = await run(noPersona, "B 组：不带人设（只给「一个人」）");

  console.log("\n=== 对比小结 ===");
  for (const p of withPersona) {
    const ta = a[p.name] || "";
    const tb = b[p.name] || "";
    const diff = ta && tb && ta !== tb ? "两版不同" : ta === tb ? "两版相同" : "一版缺";
    console.log(`${p.name}：A ${ta.length} 字 / B ${tb.length} 字 → ${diff}`);
  }

  await prisma.$disconnect();
}

main();

/**
 * 精修管线真机探针（2026-12-02）。
 *
 * 目的：验证「角色偶发 0/N」那套重试是否真的救回来了，以及耗时有没有变差。
 * 不碰真实存档——每次新建一个名为「__probe_refine__」的临时项目，跑完就删。
 *
 * 跑法：先起 3001（next start），再
 *   "/c/Program Files/nodejs/node.exe" node_modules/tsx/dist/cli.mjs scripts/probe-refine.ts
 */
import { prisma } from "../src/lib/prisma";


const BASE = process.env.PROBE_BASE ?? "http://127.0.0.1:3001";
const NAME = "__probe_refine__";

const CHAPTERS: { title: string; content: string }[] = [
  {
    title: "第一章 铁砧巷",
    content: `　　铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。沈砚蹲在炉边拉风箱，火舌一寸寸舔上铁坯，他手腕上的旧疤在光里泛红。
　　“沈砚，镇水司的人又来了。”阿箬从巷口跑进来，裙角沾着泥，“这回带了黑铁令，说要封你的炉。”
　　沈砚没抬头，风箱的节奏也没变：“封炉，得先问我这锤答不答应。”
　　他的声音很平，像在说今天吃什么。阿箬看着他，忽然想起三年前灰江发大水那夜，这人也是这样平着声音，一个人撑住了半座桥。
　　赵屠从巷子另一头踱过来，腰上挂着屠刀，皮围裙上全是干了的血印：“小沈，识相点。镇水司要的是这炉，不是你这条命。”
　　“赵叔，”沈砚站起来，把铁锤横在膝上，“三年前你也是这么劝我爹的。”
　　赵屠的脸抽了一下，没接话。
　　灰江的水从巷尾漫上来，腥气混着煤烟。沈砚知道，黑铁令一旦贴上炉门，铁砧巷就不再姓沈了。`,
  },
  {
    title: "第二章 黑铁令",
    content: `　　黑铁令是块巴掌大的铁牌，牌面上铸着一条盘起来的江蛟。镇水司的人把它按在炉门上，铁与铁碰出一声闷响。
　　“沈砚，你有三日。”领头的司吏说，“三日之内把炉交出来，镇水司保你在衙里做个铁作。三日之后——”
　　“三日之后怎样？”沈砚问。
　　司吏笑了笑，没答，带着人走了。
　　阿箬在门后攥着衣角：“他们不敢明着杀你，是因为灰江的堤还要你修。可堤一修完，你就没用了。”
　　沈砚把黑铁令揭下来，翻过来，牌背刻着一个小小的“监”字。“这不是镇水司的令。”他说，“镇水司的铁牌，背面刻的是‘水’。这块是监造司的。”
　　阿箬愣住：“监造司？那不是管漕运的衙门？”
　　“管漕运，也管铸钱。”沈砚把铁牌丢进炉里。铁牌在火上慢慢发白，最后化成一滴铁水，落进灰里，“有人拿监造司的令，借镇水司的手，来收我的炉。”
　　赵屠在巷口看着这一幕，转身就走，步子比来时快。`,
  },
  {
    title: "第三章 炉火不熄",
    content: `　　第三日，沈砚没有交炉。他把炉膛拆了半边，用拆下来的耐火砖在巷口垒了个小炉，火照样烧着。
　　“你这算什么？”司吏站在巷口，脸色很难看。
　　“炉在人在。”沈砚把锤子往砧上一放，“你们要的是这炉子的名分。名分我给了——炉拆了，这块地空着，你们要就拿去。”
　　司吏一时说不出话。铁砧巷的人看着，没人出声，但也没人让路。
　　赵屠挤到前头，压着嗓子说：“小沈，你这是在赌命。”
　　“赵叔，我爹当年也赌过。”沈砚看着他，“他赌输了，你替他收的尸。这回我想看看，我赌输了，谁来收。”
　　赵屠退了一步，皮围裙上的血印在日头下显得很旧。
　　那天的灰江很静。镇水司的人最后没动手，只把黑铁令插在空地上，走了。沈砚把自家的小炉点上，火苗只有拳头大，但一直没灭。
　　巷里的人说，那火后来烧了整整一个冬天。`,
  },
];

async function main() {
  const old = await prisma.project.findFirst({ where: { name: NAME }, select: { id: true } });
  if (old) {
    await prisma.storyNode.deleteMany({ where: { projectId: old.id } });
    await prisma.characterCard.deleteMany({ where: { projectId: old.id } });
    await prisma.lorebookEntry.deleteMany({ where: { projectId: old.id } });
    await prisma.storyline.deleteMany({ where: { projectId: old.id } });
    await prisma.project.delete({ where: { id: old.id } });
    console.log("[clean] 删掉上一轮探针项目");
  }

  const project = await prisma.project.create({
    data: { name: NAME, genre: ["wuxia"], description: "精修重试探针（临时）" },
    select: { id: true },
  });
  console.log(`[setup] projectId=${project.id}`);

  for (const [i, ch] of CHAPTERS.entries()) {
    await prisma.storyNode.create({
      data: {
        projectId: project.id,
        type: "chapter",
        title: ch.title,
        content: ch.content,
        order: i,
        source: "imported",
        importKind: "chapter",
        status: "drafted",
      },
    });
  }
  // 规则草稿形态的角色卡（模拟 extract-assets 落库的东西）+ 一张垃圾卡
  const DRAFT = "导入原文自动识别，待精修补充。";
  for (const n of ["沈砚", "阿箬", "赵屠", "镇水司"]) {
    await prisma.characterCard.create({
      data: { projectId: project.id, name: n, background: DRAFT, storyLine: DRAFT },
    });
  }

  console.log("[refine] 开始，SSE 输出如下 ——");
  const t0 = Date.now();
  const res = await fetch(`${BASE}/api/import/refine`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: project.id }),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let done: Record<string, unknown> | null = null;
  for (;;) {
    const { done: fin, value } = await reader.read();
    if (fin) break;
    buf += dec.decode(value, { stream: true });
    for (const line of buf.split("\n\n")) {
      const m = line.match(/^data: (.+)$/);
      if (!m) continue;
      const e = JSON.parse(m[1]) as Record<string, unknown>;
      if (e.type === "progress") console.log(`  ${String(e.pct).padStart(3)}% [${e.stage}] ${e.message}`);
      else if (e.type === "done") done = e;
    }
    buf = "";
  }
  const cost = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n[done] 耗时 ${cost}s`);
  console.log(JSON.stringify(done, null, 1));

  const cards = await prisma.characterCard.findMany({ where: { projectId: project.id }, orderBy: { name: "asc" } });
  console.log("\n[cards]");
  for (const c of cards) {
    const p = (c.personality ?? {}) as Record<string, string>;
    const bg = (c.background ?? "").replace(/\s+/g, " ").slice(0, 60);
    console.log(`  ${c.name} · role=${c.role} · 背景=${bg || "（空）"}`);
    console.log(`      性格=${(p.dominant ?? "（空）").slice(0, 60)}`);
  }
  const lore = await prisma.lorebookEntry.findMany({ where: { projectId: project.id } });
  console.log(`\n[lore] ${lore.length} 条`);
  for (const l of lore.slice(0, 8)) console.log(`  ${l.title} · ${l.category} · ${l.content.replace(/\s+/g, " ").slice(0, 50)}`);
  const sl = await prisma.storyline.findMany({ where: { projectId: project.id } });
  console.log(`\n[storyline] ${sl.length} 条`);
  for (const s of sl) console.log(`  ${s.title} · ${s.description}`);

  await prisma.project.delete({ where: { id: project.id } });
  console.log("\n[clean] 探针项目已删");
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});

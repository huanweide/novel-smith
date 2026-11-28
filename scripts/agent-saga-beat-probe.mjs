/**
 * 「即时演算」验证：每轮 tick + 「与此同时」是否真上屏（2026-11-27）。
 * 跑法：node scripts/agent-saga-beat-probe.mjs
 */
const BASE = "http://127.0.0.1:3001";

const post = async (p, b, t = 180000) => {
  const r = await fetch(BASE + p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(t),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};

async function sse(p, b) {
  const r = await fetch(BASE + p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b),
    signal: AbortSignal.timeout(240000),
  });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const evs = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const l of lines) {
      if (!l.startsWith("data: ")) continue;
      try { evs.push(JSON.parse(l.slice(6))); } catch { /* ignore */ }
    }
  }
  return evs;
}

const sagaBody = {
  mode: "explore",
  title: `即时演算验证-${Date.now().toString().slice(-6)}`,
  synopsis:
    "药铺开在乱葬岗旁，我是那个只给死人抓药的伙计。城东有三更茶楼，夜夜点灯到三更；漕帮最近在换当家人。",
  playAsName: "沈砚",
  chapterTitle: "第一章 半夜敲门",
  outline: "有人在打烊后敲门，抬进来一个还有气的人。",
  characters: [
    { name: "沈砚", role: "主角", background: "药铺伙计，手上有洗不掉的药味" },
    { name: "苏问渠", role: "配角", background: "常来抓药的女子，认得很多不该认得的人" },
    { name: "陆沉舟", role: "配角", background: "漕帮的老人，管着半条水路" },
  ],
  lore: [
    { title: "三更茶楼", category: "geography", keys: ["三更茶楼", "茶楼"], content: "城东茶楼，点灯到三更。" },
    { title: "临江渡", category: "geography", keys: ["临江渡"], content: "城外的渡口，漕帮的地盘。" },
    { title: "漕帮", category: "faction", keys: ["漕帮"], content: "把持水路的帮会，最近在换当家人。" },
    { title: "归字铜牌", category: "item", keys: ["归字铜牌"], content: "刻着归字的旧铜牌。" },
  ],
};

const created = await post("/api/game/saga", sagaBody);
const saga = created.json?.saga;
if (!saga) {
  console.log("建本失败", created.status, JSON.stringify(created.json));
  process.exit(1);
}
const detail = await (await fetch(`${BASE}/api/game/saga/${saga.id}`)).json();
const ch = detail.saga.chapters[0];

const boot = await sse("/api/game/start", {
  sagaId: saga.id,
  sagaChapterId: ch.id,
  concept: "从打烊后有人拍门、抬进来一个还有气的人写起。",
});
const bd = boot.find((e) => e.type === "start_done");
if (!bd) {
  console.log("开局失败", JSON.stringify(boot.slice(-2)));
  process.exit(1);
}
console.log(`开局 ${(bd.narrative || "").length} 字 / 地点 ${bd.places?.current || "空"} / 时钟 ${JSON.stringify(bd.clock || null)}`);

const actions = [
  "我把门闩拔了，看那人的伤。",
  "我问苏问渠：这牌子是谁给他的。",
  "我出门往三更茶楼走，想打听漕帮的事。",
  "我在茶楼坐下，听旁边桌上的人说话。",
];

let hits = 0;
for (let i = 0; i < actions.length; i += 1) {
  const evs = await sse("/api/game/action", {
    sessionId: bd.sessionId,
    actionType: "custom",
    actionText: actions[i],
  });
  const d = evs.find((e) => e.type === "game_done");
  if (!d) {
    console.log(`第 ${i + 1} 轮失败`, JSON.stringify(evs.slice(-2)));
    continue;
  }
  const beat = d.worldBeat || [];
  if (beat.length) hits += 1;
  console.log(
    `第 ${i + 1} 轮 ${(d.narrative || "").length} 字 / 时钟 ${JSON.stringify(d.clock || null)} / 地点 ${d.places?.current || "-"}`
  );
  console.log(`   与此同时：${beat[0] || "（无）"}`);
}

const ext = await (await fetch(`${BASE}/api/game/extensions?sessionId=${encodeURIComponent(bd.sessionId)}`)).json();
const events = ext.extensions?.worldEvents || ext.worldEvents || [];
console.log(`\n事件簿 ${events.length} 条；有「与此同时」的轮次 ${hits}/4`);
console.log("最近三条：" + (events.slice(-3).map((e) => `[${e.importance}] ${e.text}`).join(" | ") || "无"));

if (process.env.KEEP === "1") {
  console.log(`留现场：/gamesaga/${saga.id}`);
} else {
  await fetch(`${BASE}/api/game/saga/${saga.id}`, { method: "DELETE" });
  console.log("已清理测试本");
}

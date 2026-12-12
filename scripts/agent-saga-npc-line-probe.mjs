/**
 * 「他自己那条线 + 他自己的物品栏」验证（2026-11-27 夜）。
 *
 * 用户原话：
 *   「每个 npc 都有物品栏；角色卡不是可以看个人面板，当然有物品栏」
 *   「他默默行动几回合，获得了屠龙宝刀，那我接下来见他的时候，他就有了」
 *
 * 这一条要证明的是：**没有人看着，他也把事办完了，东西真进了他的背包**。
 *   · 老陈（铁匠）起心「把炉上那件东西打完」，of=4，每轮推一格，零模型；
 *   · 玩家这几轮做的事跟他毫无关系；
 *   · 第 4 轮办成 → items 里出现 owner=老陈 的一件东西；
 *   · 角色卡（个人面板）里能看到这件事和他的背包。
 *
 * 跑法：node scripts/agent-saga-npc-line-probe.mjs
 */
import Database from "better-sqlite3";

const BASE = "http://127.0.0.1:3001";

const post = async (p, b, t = 120000) => {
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

const readExt = (sid) => {
  const db = new Database("data/novelforge.db");
  const row = db.prepare("select extensions from GameSession where id=?").get(sid);
  db.close();
  try { return JSON.parse(row?.extensions || "{}"); } catch { return {}; }
};

const readSheet = (sagaId, name) => {
  const db = new Database("data/novelforge.db");
  const raw = db.prepare("select characterSheets from GameSaga where id=?").get(sagaId)?.characterSheets;
  db.close();
  try { return JSON.parse(raw || "{}")[name] || null; } catch { return null; }
};

const body = {
  mode: "explore",
  title: `他自己的线-${Date.now().toString().slice(-6)}`,
  synopsis: "城东有三更茶楼，西市有铁匠铺。药铺开在乱葬岗旁。",
  playAsName: "沈砚",
  chapterTitle: "第一章",
  outline: "打烊后有人敲门。",
  characters: [
    { name: "沈砚", role: "主角", background: "药铺伙计" },
    { name: "老陈", role: "铁匠", background: "在西市开铺子，打了一辈子铁，手上活细" },
    {
      name: "疤脸汉子",
      role: "漕帮堂主",
      background: "脸上有疤，替人办事，记仇",
      relations: [{ name: "苏问渠", relation: "仇人" }],
    },
    { name: "苏问渠", role: "药铺常客", background: "常来抓药的女子" },
  ],
  lore: [
    { title: "三更茶楼", category: "geography", keys: ["三更茶楼"], content: "城东茶楼。" },
    { title: "西市", category: "geography", keys: ["西市"], content: "铁匠铺在这一带。" },
  ],
};

const created = await post("/api/game/saga", body);
const saga = created.json?.saga;
if (!saga) { console.log("建本失败"); process.exit(1); }
const detail = await (await fetch(`${BASE}/api/game/saga/${saga.id}`)).json();
const ch = detail.saga.chapters[0];

const boot = await sse("/api/game/start", {
  sagaId: saga.id, sagaChapterId: ch.id,
  concept: "开场把药铺的门板卸下来，天刚亮。",
});
const bd = boot.find((e) => e.type === "start_done");
if (!bd) { console.log("开局失败"); process.exit(1); }
const sid = bd.sessionId;
console.log(`开局 ${(bd.narrative || "").length} 字 / 地点 ${bd.places?.current || "空"}`);

// 先把老陈的位置写上（他自己在哪儿——seed 会把这件事记在这儿）
const ext0 = readExt(sid);
console.log(`起始地点账：${(ext0.places?.visited || []).join("、") || "空"}`);

const actions = [
  "我把药柜最下层的抽屉拉开，翻了翻。",
  "我坐在柜台后头，听外面的雨。",
  "我把门口的水扫出去。",
  "我数了数柜上的铜钱。",
  "我关了半扇门，靠在门框上。",
];

for (let i = 0; i < actions.length; i += 1) {
  const evs = await sse("/api/game/action", {
    sessionId: sid,
    actionType: "custom",
    actionText: actions[i],
  });
  const d = evs.find((e) => e.type === "game_done");
  const sheet = readSheet(saga.id, "老陈");
  const p = sheet?.pursuit;
  console.log(
    `第 ${i + 1} 轮 ${(d?.narrative || "").length} 字 ｜ 老陈：${
      p ? `${p.what}（${p.step}/${p.of}）` : "手上没事"
    } ｜ 他最近：${sheet?.lastAct?.line || "-"}`
  );
}

// 背包：只看 owner=老陈 的。**物品在 GameState 表（每轮一条），不在 extensions 里**
const db = new Database("data/novelforge.db");
const lastState = db
  .prepare("select items from GameState where sessionId=? order by round desc limit 1")
  .get(sid);
db.close();
let items = [];
try { items = JSON.parse(lastState?.items || "[]"); } catch { items = []; }
const his = items.filter((it) => (it.owner || "") === "老陈");
console.log(`\n会话物品 ${items.length} 件；其中归老陈的 ${his.length} 件`);
for (const it of his) console.log(`  · ${it.name} ×${it.quantity}（${it.source}）`);

// 角色卡接口（玩家在界面上看到的那一份）
const cards = await (await fetch(`${BASE}/api/game/saga/${saga.id}/characters`)).json();
const card = cards?.sheets?.["老陈"];
console.log(`\n角色卡「老陈」：role=${card?.role || "-"}`);console.log(`  他手上那件事：${card?.pursuit ? `${card.pursuit.what}（${card.pursuit.step}/${card.pursuit.of}）` : "没有"}`);
console.log(`  他最近一行：${card?.lastAct?.line || "-"}`);
console.log(`  他干成过的事：${(card?.deeds || []).map((d) => `第${d.round}轮 ${d.text}`).join(" ｜ ") || "无"}`);
const chs = card?.chapters || [];
console.log(`  他这一世（${chs.length} 章）：${chs.map((c) => `《${c.title}》第${c.round}轮`).join(" ｜ ") || "无"}`);
for (const c of chs.slice(-1)) {
  console.log(`\n—— 《${c.title}》——\n${(c.text || "").split(/\n+/).slice(0, 6).join("\n")}`);
}

if (his.length === 0) console.log("\n⚠ 他背包还是空的——线没跑通");
else console.log("\n✓ 他自己把事办完了，东西真在他背包里（玩家这几轮跟他毫无关系）");

// 全开核对：角色卡上的每个人是不是都在过日子
console.log(`\n世界开关：${JSON.stringify(cards?.world || {})}`);
console.log("名单上每个人的状况：");
for (const [n, s] of Object.entries(cards?.sheets || {})) {
  if (n === (cards?.playAsName || "沈砚")) continue;
  const p = s?.pursuit;
  console.log(
    `  · ${n}：${p ? `${p.what}（${p.step}/${p.of}）` : "手上没事"} ｜ 章 ${(s?.chapters || []).length} ｜ 事迹 ${(s?.deeds || []).length}`
  );
}

if (process.env.KEEP === "1") {
  console.log(`留现场：/gamesaga/${saga.id}`);
} else {
  await fetch(`${BASE}/api/game/saga/${saga.id}`, { method: "DELETE" });
  console.log("已清理测试本");
}

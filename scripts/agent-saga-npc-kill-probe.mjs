/**
 * 「NPC = 玩家」验证（2026-11-27）。
 *
 * 用户原话：「npc 等同于玩家，npc 拥有玩家一样的接口、一样的能力、一样的事情，
 * 所以根本不需要多做。npc = 玩家。npc 自然可以做任何事情，偷窃杀人都很正常。」
 *
 * 这一条要证明的是：**同一条 PendingAction 表、同一套结算**。
 *   · 玩家下杀手 → attempt → markDead（早就有）；
 *   · NPC 下杀手 → 也是 PendingAction → advanceActions → 同一个 markDead。
 * 跑法：node scripts/agent-saga-npc-kill-probe.mjs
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

const body = {
  mode: "explore",
  title: `NPC杀人验证-${Date.now().toString().slice(-6)}`,
  synopsis: "城东有三更茶楼，漕帮的人常在那一带。药铺开在乱葬岗旁。",
  playAsName: "沈砚",
  chapterTitle: "第一章",
  outline: "打烊后有人敲门。",
  characters: [
    { name: "沈砚", role: "主角", background: "药铺伙计" },
    { name: "疤脸汉子", role: "漕帮堂主", background: "脸上有疤，替人办事，记仇" },
    { name: "苏问渠", role: "配角", background: "常来抓药的女子" },
  ],
  lore: [
    { title: "三更茶楼", category: "geography", keys: ["三更茶楼"], content: "城东茶楼。" },
    { title: "漕帮", category: "faction", keys: ["漕帮"], content: "把持水路的帮会。" },
  ],
};

const created = await post("/api/game/saga", body);
const saga = created.json?.saga;
if (!saga) { console.log("建本失败"); process.exit(1); }
const detail = await (await fetch(`${BASE}/api/game/saga/${saga.id}`)).json();
const ch = detail.saga.chapters[0];

const boot = await sse("/api/game/start", {
  sagaId: saga.id, sagaChapterId: ch.id,
  concept: "开场让苏问渠在药铺里出现。",
});
const bd = boot.find((e) => e.type === "start_done");
if (!bd) { console.log("开局失败"); process.exit(1); }
console.log(`开局 ${(bd.narrative || "").length} 字 / 地点 ${bd.places?.current || "空"}`);
const sid = bd.sessionId;

// 直接注入一条 NPC 的杀意：完全按玩家那张表的形状（同一套 PendingAction）
const db = new Database("data/novelforge.db");
const row = db.prepare("select extensions from GameSession where id=?").get(sid);
const ext = JSON.parse(row?.extensions || "{}");
const here = ext?.places?.current || "三更茶楼";
ext.actions = [
  ...(ext.actions || []),
  {
    id: "npc-kill-1",
    actor: "疤脸汉子",
    kind: "kill",
    target: "苏问渠",
    place: here,
    startedRound: 1,
    dueRound: 2,
    requireRounds: 2,
    status: "waiting",
    risk: 5,
    note: "刀已经出鞘，只看什么时候落下",
  },
];
db.prepare("update GameSession set extensions=? where id=?").run(JSON.stringify(ext), sid);
db.close();
console.log(`已注入 NPC 杀意：疤脸汉子 → 苏问渠（${here}），两回合后结算`);

// 玩家自己做两件普通的事：世界在他背后照常走
for (let i = 1; i <= 2; i += 1) {
  const evs = await sse("/api/game/action", {
    sessionId: sid,
    actionType: "custom",
    actionText: i === 1 ? "我把药柜最下层的抽屉拉开，翻了翻。" : "我坐在柜台后头，听外面的雨。",
  });
  const d = evs.find((e) => e.type === "game_done");
  console.log(`第 ${i} 轮 ${(d?.narrative || "").length} 字（玩家做的事与杀人无关）`);
}

// 查结果：角色卡死没死、事件簿有没有、玩家正文知不知道
const db2 = new Database("data/novelforge.db");
const row2 = db2.prepare("select extensions from GameSession where id=?").get(sid);
const ext2 = JSON.parse(row2?.extensions || "{}");
const marks = ext2.worldEvents || [];
console.log("动作表：" + (ext2.actions || []).map((a) => `${a.actor}:${a.kind}→${a.target} ${a.status}`).join(" | "));
const killed = marks.filter((e) => /没了/.test(e.text || ""));
db2.close();

const db3 = new Database("data/novelforge.db");
const su = JSON.parse(db3.prepare("select characterSheets from GameSaga where id=?").get(saga.id)?.characterSheets || "{}")["苏问渠"];
db3.close();
console.log(`\n角色卡「苏问渠」：dead=${su?.dead === true} exitRound=${su?.exitRound ?? "-"}`);
console.log(`事件簿里的死亡事实 ${killed.length} 条：${killed.map((e) => e.text).join(" | ") || "无"}`);
console.log(`这些事实的知情者：${killed.map((e) => (e.knownBy || []).join("/")).join(" | ") || "-"}（不该有沈砚）`);

if (process.env.KEEP === "1") {
  console.log(`留现场：/gamesaga/${saga.id}`);
} else {
  await fetch(`${BASE}/api/game/saga/${saga.id}`, { method: "DELETE" });
  console.log("已清理测试本");
}

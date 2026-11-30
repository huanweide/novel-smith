/**
 * 「静默图谋 → 世界标记」验证（2026-11-27）。
 *
 * 要证明的三件事：
 *  1. 一条 scheme 议程推进时，会真的落到 worldMarks（不是 done 就没了）；
 *  2. 玩家不在那个地方时，`/api/game/world/marks` 一个字都不返回（信息差）；
 *  3. 玩家走到那儿，才看到「告示墙围了几个人」。
 *
 * 跑法：node scripts/agent-saga-mark-probe.mjs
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
  title: `静默图谋验证-${Date.now().toString().slice(-6)}`,
  synopsis: "药铺开在乱葬岗旁。城东有三更茶楼，漕帮的人常在那一带。",
  playAsName: "沈砚",
  chapterTitle: "第一章",
  outline: "打烊后有人敲门。",
  characters: [
    { name: "沈砚", role: "主角", background: "药铺伙计" },
    { name: "疤脸汉子", role: "漕帮堂主", background: "脸上有疤，替人办事，记仇" },
  ],
  lore: [
    { title: "三更茶楼", category: "geography", keys: ["三更茶楼"], content: "城东茶楼。" },
    { title: "漕帮", category: "faction", keys: ["漕帮"], content: "把持水路的帮会。" },
  ],
};

const created = await post("/api/game/saga", body);
const saga = created.json?.saga;
if (!saga) { console.log("建本失败", created.status); process.exit(1); }
const detail = await (await fetch(`${BASE}/api/game/saga/${saga.id}`)).json();
const ch = detail.saga.chapters[0];

const boot = await sse("/api/game/start", {
  sagaId: saga.id, sagaChapterId: ch.id,
  concept: "让疤脸汉子在开场就在茶楼里出现，坐在角落。",
});
const bd = boot.find((e) => e.type === "start_done");
if (!bd) { console.log("开局失败"); process.exit(1); }
console.log(`开局 ${(bd.narrative || "").length} 字 / 地点 ${bd.places?.current || "空"}`);
const sid = bd.sessionId;

// 直接改库：塞一条"图谋"议程（相当于这人在背后盘算要动你）
const db = new Database("data/novelforge.db");
const row = db.prepare("select extensions from GameSession where id=?").get(sid);
const ext = JSON.parse(row?.extensions || "{}");
const here = ext?.places?.current || bd.places?.current || "三更茶楼";
ext.agendas = [
  {
    id: "probe-scheme-1",
    npc: "疤脸汉子",
    kind: "scheme",
    target: "沈砚",
    place: here,
    dueRound: 1,
    status: "intent",
    reason: "他兄弟被砍了，这口气咽不下去",
  },
];
db.prepare("update GameSession set extensions=? where id=?").run(JSON.stringify(ext), sid);
db.close();
console.log(`已注入图谋议程：疤脸汉子 → 悬赏沈砚（地点 ${here}）`);

// 推进一轮议程（不带 action = 默认推进）
const adv = await post("/api/game/world/thread", { sessionId: sid, action: "advance" });
console.log(`议程推进 status=${adv.status} ok=${adv.json?.ok} ${adv.json?.error || ""}`);

// 读回世界标记
const marks1 = await (await fetch(`${BASE}/api/game/world/marks?sessionId=${encodeURIComponent(sid)}`)).json();
console.log(`标记接口：place=${marks1.place} 本地可见 ${marks1.marks?.length ?? 0} 条`);
if (marks1.marks?.length) {
  for (const m of marks1.marks) console.log(`  · [${m.kind}] ${m.hint}`);
}

// 直接查库确认真的落库了（接口只给本地的，库里应该有一条）
const db2 = new Database("data/novelforge.db");
const row2 = db2.prepare("select extensions from GameSession where id=?").get(sid);
const ext2 = JSON.parse(row2?.extensions || "{}");
const marks = ext2.worldMarks || [];
console.log(`库里 worldMarks ${marks.length} 条`);
for (const m of marks) console.log(`  · ${m.kind} / ${m.by} / ${m.place} / ${m.text}`);
db2.close();

// 把玩家挪到告示所在的地方：这时他才看得见（也才只看见"围了几个人"）
const db3 = new Database("data/novelforge.db");
const row3 = db3.prepare("select extensions from GameSession where id=?").get(sid);
const ext3 = JSON.parse(row3?.extensions || "{}");
ext3.places = { ...(ext3.places || {}), current: marks[0]?.place || here, known: Array.from(new Set([...(ext3.places?.known || []), marks[0]?.place || here])) };
db3.prepare("update GameSession set extensions=? where id=?").run(JSON.stringify(ext3), sid);
db3.close();
const marks2 = await (await fetch(`${BASE}/api/game/world/marks?sessionId=${encodeURIComponent(sid)}`)).json();
console.log(`
走到那个地方后：place=${marks2.place} 可见 ${marks2.marks?.length ?? 0} 条`);
for (const m of marks2.marks || []) {
  console.log(`  · 第一眼：${m.hint}`);
  console.log(`  · 凑近看：${m.notice}`);
}

if (process.env.KEEP === "1") {
  console.log(`留现场：/gamesaga/${saga.id}`);
} else {
  await fetch(`${BASE}/api/game/saga/${saga.id}`, { method: "DELETE" });
  console.log("已清理测试本");
}

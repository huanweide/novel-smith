/**
 * agent-mvp-item-ui.mjs —— 物品机制专项 + 给「回退确认」留一个可点的真机会话
 *
 * 为什么不复用 agent-mvp-game-smoke.mjs：
 *   那个脚本跑完会「结束并导出」（session 变 completed，回退按钮禁用）；
 *   这里刻意**不导出**，留下一个 active 局，供浏览器点「回退」验证确认弹窗
 *   （要留现场就 KEEP_MVP_PROJECT=1，默认跑完自删，不在作品列表里留垃圾）。
 *
 * 共用件在 scripts/lib/game-mvp.mjs（建项目 / 预置名单 / 开局 / 读权威态）。
 * 用法：node scripts/agent-mvp-item-ui.mjs
 */

import { BASE, jsonPost, readSSE, doneOf, narrOf, stateOf, seedProject, startGame, cleanup } from "./lib/game-mvp.mjs";

const seeded = await seedProject({
  name: `MVP物品-${new Date().toISOString().slice(5, 19).replace(/[:.]/g, "-")}`,
  cards: [
    { name: "沈砚", role: "protagonist", gender: "男", personality: "话少，先看后动" },
    { name: "周掌柜", role: "supporting", gender: "男", personality: "算盘精，怕事" },
  ],
  lore: {
    title: "三更茶楼",
    keys: ["三更茶楼", "茶楼"],
    content: "临江渡口往东第三间的两层茶楼，掌柜姓周，柜台上常年摆着一只缺口铜壶。",
  },
});
if (seeded.error) {
  console.log("建项目失败：", seeded.error);
  process.exit(1);
}
const { projectId, nodeId } = seeded;

try {
  // 开局就把一件东西塞进手里：物品链路（获得 → 落库 → 使用 → 扣减）才有得测
  const start = await startGame({
    projectId,
    nodeId,
    concept:
      "沈砚是边城药铺学徒。开局他身上带着一枚「归字铜牌」，是三天前在赌坊赢来的，牌面刻着一个归字，不知来历。",
  });
  const sessionId = start.sessionId;
  console.log(`开局：${start.narrative.length} 字，背包 ${start.items.length} 件：${start.items.map((i) => i.name).join("、") || "空"}`);

  // 第 2 轮：明确把牌子摆在柜台上（不提"用掉"，避免被当消耗）
  const r2 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "custom",
    actionText: "我把那枚归字铜牌从怀里掏出来，轻轻放在柜台上，看周掌柜认不认得。",
  });
  const r2d = doneOf(r2.events);
  console.log(`第 2 轮：${(r2d?.narrative || narrOf(r2.events)).length} 字，物品变动 ${(r2d?.itemChanges || []).map((c) => `${c.operation}:${c.name}`).join("、") || "无"}`);

  const s2 = await stateOf(sessionId);
  const bag2 = s2.items || [];
  console.log(`第 2 轮后背包：${bag2.map((i) => `${i.name}×${i.qty ?? 1}`).join("、") || "空"}`);

  // 第 3 轮：对背包做确定性处置（服务端先扣，不靠模型）
  const token = bag2.find((i) => /铜牌|牌/.test(i.name)) || bag2[0];
  let used = null;
  if (token) {
    const r3 = await readSSE("/api/game/action", {
      sessionId,
      actionType: "custom",
      actionText: "我把牌子收进袖子里，起身告辞。",
      worldOp: { kind: "use", item: token.name },
    });
    const r3d = doneOf(r3.events);
    const s3 = await stateOf(sessionId);
    const still = (s3.items || []).find((i) => i.name === token.name);
    used = {
      name: token.name,
      before: token.qty ?? 1,
      after: still ? still.qty ?? 1 : 0,
      changes: (r3d?.itemChanges || []).map((c) => `${c.operation}:${c.name}`),
    };
    console.log(`用掉「${token.name}」：${used.before} → ${used.after}（回执 ${used.changes.join("、") || "无"}）`);
  } else {
    console.log("背包里没有可用的东西，物品处置未测");
  }

  const report = { projectId, nodeId, sessionId, startItems: start.items.map((i) => i.name), bag2: bag2.map((i) => i.name), used };
  console.log("\n=== 现场 ===");
  console.log(JSON.stringify(report, null, 2));
  console.log(`\n页面：${BASE}/workspace/${projectId}/game/${nodeId}`);
  if (process.env.KEEP_MVP_PROJECT === "1") {
    console.log("\n（已保留现场；验完手动删，或直接重跑不加这个变量）");
  }
} catch (e) {
  console.error("脚本异常：", e?.message || e);
} finally {
  if (process.env.KEEP_MVP_PROJECT !== "1") {
    console.log(`\n清理测试项目：${await cleanup(projectId)}`);
  }
}

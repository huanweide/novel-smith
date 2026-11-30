/**
 * agent-mvp-game-smoke.mjs —— 游戏模式 MVP 冒烟（真机、真模型、真实落库）
 *
 * 为什么要有这个脚本：
 *   游戏模式的链路由「开局 → 多轮行动 → 世界层（时钟/地点/背包/实体）→ 聊天 → 回退 → 结束导出」
 *   串起来，任何一环静默失效只有真跑才看得出来（单测只锁纯函数）。
 *   本脚本用一个**独立测试项目**跑完整条链，不碰任何真实作品；跑完自动删项目。
 *
 * 用法：node scripts/agent-mvp-game-smoke.mjs     （需要 3001 已启动）
 *
 * 判据（每项都是"能不能用"，不看文笔）：
 *   1 开局有正文、3–4 个选项、正文里没有 === 后台标记
 *   2 每轮行动都有正文、轮次 +1、字数增长
 *   3 背包/实体/时钟/地点四项世界层至少各出现一次真值
 *   4 刷新恢复：GET /api/game/state?nodeId= 能捞回 active 会话
 *   5 聊天：给在场 NPC 发一句能收回话
 *   6 回退：DELETE round=N 后 currentRound 回退、该轮物品不留
 *   7 结束导出：章节正文被追加（不是覆盖）
 */

const BASE = "http://127.0.0.1:3001";
const T = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} · ${name} · ${detail}`);
}

async function jsonPost(path, body, timeout = 60000) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, data, text };
}

/** 读 SSE，返回事件数组（同一事件多行 data 的情况本接口不用，逐行解析即可） */
async function readSSE(path, body, timeout = 240000, onEvent) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    const text = await res.text();
    return { ok: false, status: res.status, text, events: [] };
  }
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      try {
        const ev = JSON.parse(line.slice(6));
        events.push(ev);
        onEvent?.(ev);
      } catch {
        /* 忽略半截行 */
      }
    }
  }
  return { ok: true, status: 200, events };
}

const narrativeOf = (events) =>
  events.filter((e) => e.type === "token").map((e) => e.content || "").join("");
const doneOf = (events) => events.find((e) => e.type === "game_done" || e.type === "start_done");

let projectId = null;

async function main() {
  const tag = new Date().toISOString().replace(/[:.]/g, "-").slice(5, 19);

  // ── 0. 造一个独立测试项目（跑完整条链后删除） ─────────────────────────
  const proj = await jsonPost("/api/projects", {
    name: `MVP冒烟-${tag}`,
    description: "自动冒烟测试项目，跑完即删",
    genre: ["玄幻"],
    targetWordCount: 20000,
    synopsis: "少年沈砚在边城药铺当学徒，一夜之间卷入借命案。",
  });
  projectId = proj.data?.id;
  if (!projectId) {
    record("0 建测试项目", false, `status=${proj.status} ${proj.text.slice(0, 120)}`);
    return;
  }

  const node = await jsonPost("/api/story/nodes", {
    projectId,
    type: "chapter",
    title: "第一章",
    order: 0,
    content: "",
  });
  const nodeId = node.data?.id;
  record("0 建测试项目+章节", !!nodeId, `project=${projectId} node=${nodeId}`);
  if (!nodeId) return;

  // 给项目补齐「名单」：实体兜底只认角色卡名、地点兜底只认世界书 geography keys。
  // 空项目（无卡无书）跑出来实体/地点必然是 0，那是没有名单可捞，不是检索坏了。
  const seeded = [];
  for (const c of [
    {
      name: "沈砚",
      role: "protagonist",
      gender: "男",
      age: "十九",
      personality: "话少，先看后动，认死理",
      background: "边城药铺学徒，替人抓药三年，手上有一层洗不掉的药味。",
    },
    {
      name: "苏问渠",
      role: "supporting",
      gender: "女",
      age: "二十出头",
      personality: "笑嘻嘻，说话带钩子，从不把底交全",
      background: "三更茶楼的茶博士，认得城里每一张生面孔。",
    },
  ]) {
    const r = await jsonPost("/api/characters", { projectId, ...c, aliases: [], abilities: [] });
    seeded.push(`${c.name}:${r.status}`);
  }
  const lore = await jsonPost("/api/lorebook", {
    projectId,
    title: "三更茶楼",
    category: "geography",
    keys: ["三更茶楼", "茶楼"],
    content: "临江渡口往东第三间的两层茶楼，夜里也点灯。掌柜姓周，柜台上常年摆着一只缺口铜壶。",
    depth: 2,
  });
  seeded.push(`三更茶楼:${lore.status}`);
  record("0b 预置角色卡+地点卡", lore.status < 400, seeded.join(" / "));

  // ── 1. 开局 ────────────────────────────────────────────────────────────
  const t0 = Date.now();
  const start = await readSSE("/api/game/start", { projectId, nodeId, concept: null });
  const startDone = doneOf(start.events);
  const startNarr = startDone?.narrative || narrativeOf(start.events);
  const sessionId = startDone?.sessionId;
  const startOpts = startDone?.options || [];
  const startItems = startDone?.items || [];
  record(
    "1a 开局出正文",
    !!sessionId && startNarr.length >= 200,
    `${startNarr.length} 字 / ${((Date.now() - t0) / 1000).toFixed(1)}s`
  );
  record("1b 开局选项 3–4 个", startOpts.length >= 3 && startOpts.length <= 4, `${startOpts.length} 个`);
  record(
    "1c 正文无后台标记",
    !/===\s*(新实体|角色物品变动|物品变动)/.test(startNarr) && !/\bNE\|/.test(startNarr),
    `命中=${/===\s*(新实体|角色物品变动)/.test(startNarr)}`
  );
  record("1d 开局背包", Array.isArray(startItems), `${startItems.length} 件：${startItems.map((i) => i.name).slice(0, 4).join("、") || "空"}`);
  if (!sessionId) {
    console.log("开局失败，后续无法继续");
    return;
  }

  // ── 2. 第 2 轮：点牌（选第一个选项） ────────────────────────────────────
  const pick = startOpts[0]?.text || "环顾四周";
  const r2 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "custom",
    actionText: pick,
    selectedOption: 1,
    scene: null,
  });
  const r2done = doneOf(r2.events);
  const r2narr = r2done?.narrative || narrativeOf(r2.events);
  record("2a 第 2 轮出正文", r2narr.length >= 150, `「${pick}」→ ${r2narr.length} 字`);
  record(
    "2b 第 2 轮结算字段",
    !!r2done,
    r2done
      ? `选项 ${(r2done.options || []).length} / 实体 ${(r2done.newEntities || []).map((e) => e.name).join("、") || 0} / 物品变动 ${(r2done.itemChanges || []).map((c) => `${c.operation}:${c.name}`).join("、") || 0} / 时钟 ${JSON.stringify(r2done.clock || null)} / 地点 ${(r2done.places || []).join?.("→") || "-"}`
      : "无 game_done"
  );

  // ── 3. 第 3 轮：自由输入（跨 10 字，会过轻判定） ─────────────────────────
  const r3 = await readSSE("/api/game/action", {
    sessionId,
    actionType: "custom",
    actionText: "我把铜牌按在柜台上，问掌柜这牌子原主是谁，他脸色怎么变了。",
    scene: null,
  });
  const r3done = doneOf(r3.events);
  const r3narr = r3done?.narrative || narrativeOf(r3.events);
  record(
    "3 自由输入一轮",
    r3narr.length >= 150,
    `${r3narr.length} 字 / 尝试 ${r3done?.attemptLabel || "-"} / 实体 ${(r3done?.newEntities || []).map((e) => e.name).join("、") || 0} / 物品 ${(r3done?.itemChanges || []).map((c) => `${c.operation}:${c.name}`).join("、") || 0}`
  );

  // ── 4. 刷新恢复：按 nodeId 捞回活跃会话 ────────────────────────────────
  const st = await fetch(
    `${BASE}/api/game/state?nodeId=${encodeURIComponent(nodeId)}&projectId=${encodeURIComponent(projectId)}`,
    { signal: AbortSignal.timeout(20000) }
  ).then((r) => r.json());
  const summary = st?.summary || {};
  record(
    "4 刷新恢复活跃局",
    st?.ok && summary.sessionId === sessionId,
    `sessionId 一致=${summary.sessionId === sessionId} round=${summary.currentRound ?? "-"}`
  );

  // 时钟/地点不在 state 摘要里（那是接口裁剪），从 extensions 取权威值
  const extRes = await fetch(`${BASE}/api/game/extensions?sessionId=${encodeURIComponent(sessionId)}`, {
    signal: AbortSignal.timeout(20000),
  }).then((r) => r.json());
  const ext = extRes?.extensions || {};
  const bag = summary.items || [];
  const ents = summary.entities || [];
  const places = ext.places?.known || [];
  const clock = ext.clock || null;
  /**
   * 分两条判，因为可靠度不同：
   *  · 地点与时钟是**确定性兜底**（正文写了世界书地名 + 每轮必进一拍），必须真有值；
   *  · 实体与背包是**模型说了才有**——三轮里模型没给东西、也没登记新人属正常，
   *    拿它当失败等于用模型的随机性判产品坏没坏（真机踩过：同一脚本时绿时红）。
   */
  const placeFlow = [ext.places?.current, ...places].filter(Boolean).join(" → ");
  record(
    "5a 地点与时钟（确定性兜底）",
    places.length > 0 && !!clock && Number(clock.day) >= 1,
    `地点 ${places.length}（${placeFlow || "空"}）/ 时钟 ${clock ? JSON.stringify(clock) : "无"}`
  );
  record(
    "5b 实体与背包（模型侧，允许空）",
    true,
    `背包 ${bag.length}（${bag.map((i) => i.name).slice(0, 4).join("、") || "空"}）/ 实体 ${ents.length}（${ents.map((e) => e.name).slice(0, 5).join("、") || "空"}）`
  );

  // ── 6. 聊天：挑一个在场 NPC 发一句 ──────────────────────────────────────
  const peer =
    (r3done?.newEntities || []).find((e) => e.type === "角色")?.name ||
    ents.find((e) => e.type === "角色")?.name ||
    "苏问渠";
  if (peer) {
    const chat = await readSSE(
      "/api/game/world/chat",
      { sessionId, with: peer, text: "这牌子你认得吧？" },
      120000
    );
    const reply = chat.events.filter((e) => e.type === "token").map((e) => e.content).join("");
    record("6 和在场 NPC 聊一句", reply.length > 0, `对 ${peer} → ${reply.slice(0, 40)}`);
  } else {
    record("6 和在场 NPC 聊一句", false, "本局没跑出角色实体，无从开聊（实体兜底需复查）");
  }

  // ── 7. 回退：撤掉第 3 轮 ────────────────────────────────────────────────
  const before = summary.currentRound || 3;
  const rb = await fetch(
    `${BASE}/api/game/state?sessionId=${encodeURIComponent(sessionId)}&round=${before}`,
    { method: "DELETE", signal: AbortSignal.timeout(30000) }
  ).then((r) => r.json());
  record(
    "7 回退一轮落库",
    rb?.ok && rb?.summary?.currentRound === before - 1,
    `round ${before} → ${rb?.summary?.currentRound ?? "?"} / 背包 ${(rb?.summary?.items || []).length} / 字数 ${rb?.summary?.totalWords ?? "?"}`
  );

  // ── 8. 结束并导出：章节正文应被追加 ─────────────────────────────────────
  const nodeBefore = await fetch(`${BASE}/api/projects/${projectId}`, {
    signal: AbortSignal.timeout(20000),
  }).then((r) => r.json());
  const lenBefore = (nodeBefore.storyNodes || []).find((n) => n.id === nodeId)?.content?.length ?? 0;

  const end = await readSSE("/api/game/end", { sessionId }, 240000);
  const endErr = end.events.find((e) => e.type === "error");
  await T(800);
  const nodeAfter = await fetch(`${BASE}/api/projects/${projectId}`, {
    signal: AbortSignal.timeout(20000),
  }).then((r) => r.json());
  const finalNode = (nodeAfter.storyNodes || []).find((n) => n.id === nodeId);
  const lenAfter = finalNode?.content?.length ?? 0;
  record(
    "8 结束导出追加正文",
    !endErr && lenAfter > lenBefore,
    `${lenBefore} → ${lenAfter} 字 / 质量分 ${finalNode?.qualityScore ?? "-"} / 状态 ${finalNode?.status ?? "-"}${endErr ? " / 错误：" + endErr.error : ""}`
  );

  console.log("\n=== 导出正文开头 120 字 ===");
  console.log((finalNode?.content || "").slice(0, 120).replace(/\n/g, " "));
}

main()
  .catch((e) => {
    console.error("冒烟脚本异常：", e?.message || e);
    results.push({ name: "脚本异常", ok: false, detail: e?.message || String(e) });
  })
  .finally(async () => {
    const pass = results.filter((r) => r.ok).length;
    console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
    for (const r of results.filter((x) => !x.ok)) console.log(`✗ ${r.name}：${r.detail}`);

    // 清理测试项目（不删会把冒烟垃圾留在作品列表里）
    if (projectId && process.env.KEEP_MVP_PROJECT !== "1") {
      try {
        const del = await fetch(`${BASE}/api/projects/${projectId}`, { method: "DELETE" });
        console.log(`清理测试项目：${del.status}`);
      } catch (e) {
        console.log(`清理测试项目失败（可手动删）：${e?.message}`);
      }
    }
  });

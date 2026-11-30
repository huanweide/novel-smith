/**
 * scripts/lib/game-mvp.mjs —— 游戏模式冒烟脚本的公共件
 *
 * 为什么单独抽出来：三个脚本（全链冒烟 / 物品专项 / 世界系统）都要
 * 「建测试项目 → 预置角色卡与世界书 → 开局 → 读权威态」，复制三份的结果是
 * 改一处接口字段就要改三处（今天就因为 sessionId 在 summary 里踩过一次）。
 *
 * 约定：
 *   - 只用 HTTP 接口，不直连数据库（走的就是玩家那条路）；
 *   - 所有测试项目名字带 `MVP`，跑完由 cleanup() 删掉，不在作品列表里留垃圾。
 */

export const BASE = "http://127.0.0.1:3001";

export async function jsonPost(path, body, timeout = 60000) {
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
    /* 非 JSON（500 页面之类） */
  }
  return { status: res.status, data, text };
}

export async function jsonGet(path, timeout = 20000) {
  const res = await fetch(BASE + path, { signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, text };
}

/** 读一条 SSE 流；返回全部事件（逐行 data: 解析） */
export async function readSSE(path, body, timeout = 240000) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) return { ok: false, status: res.status, text: await res.text(), events: [] };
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
        events.push(JSON.parse(line.slice(6)));
      } catch {
        /* 半截行 */
      }
    }
  }
  return { ok: true, status: 200, events };
}

export const doneOf = (events) => events.find((e) => e.type === "game_done" || e.type === "start_done");
export const narrOf = (events) => events.filter((e) => e.type === "token").map((e) => e.content || "").join("");

/** 权威摘要（注意：sessionId 在 summary 里，不在顶层） */
export async function stateOf(sessionId) {
  const r = await jsonGet(`/api/game/state?sessionId=${encodeURIComponent(sessionId)}`);
  return r.data?.summary || {};
}

/** 世界层扩展态：clock / places / links / placeAssets / worldEvents 都在这里 */
export async function extOf(sessionId) {
  const r = await jsonGet(`/api/game/extensions?sessionId=${encodeURIComponent(sessionId)}`);
  return r.data?.extensions || {};
}

export const tag = () => new Date().toISOString().replace(/[:.]/g, "-").slice(5, 19);

/**
 * 建一个独立测试项目：项目 + 一章 + 角色卡 + geography 世界书。
 *
 * 为什么要预置「名单」：实体兜底只认角色卡上的名字、地点兜底只认 geography 的 keys。
 * 空项目跑出实体/地点=0 不是检索坏了，是没有名单可捞。
 */
export async function seedProject({
  name,
  genre = ["玄幻"],
  cards = [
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
  ],
  lore = {
    title: "三更茶楼",
    keys: ["三更茶楼", "茶楼"],
    content: "临江渡口往东第三间的两层茶楼，夜里也点灯。掌柜姓周，柜台上常年摆着一只缺口铜壶。",
  },
} = {}) {
  const proj = await jsonPost("/api/projects", {
    name: name || `MVP冒烟-${tag()}`,
    description: "自动冒烟测试项目，跑完即删",
    genre,
    targetWordCount: 20000,
  });
  const projectId = proj.data?.id;
  if (!projectId) return { error: `建项目失败 status=${proj.status} ${proj.text.slice(0, 120)}` };

  const node = await jsonPost("/api/story/nodes", {
    projectId,
    type: "chapter",
    title: "第一章",
    order: 0,
    content: "",
  });
  const nodeId = node.data?.id;

  const seeded = [];
  for (const c of cards) {
    const r = await jsonPost("/api/characters", { projectId, ...c, aliases: [], abilities: [] });
    seeded.push(`${c.name}:${r.status}`);
  }
  if (lore) {
    const r = await jsonPost("/api/lorebook", {
      projectId,
      title: lore.title,
      category: "geography",
      keys: lore.keys,
      content: lore.content,
      depth: 2,
    });
    seeded.push(`${lore.title}:${r.status}`);
  }
  return { projectId, nodeId, seeded };
}

/** 开局（真实模型调用）；返回 sessionId 与开局结果 */
export async function startGame({ projectId, nodeId, concept }) {
  const start = await readSSE("/api/game/start", { projectId, nodeId, concept: concept || null });
  const d = doneOf(start.events);
  return {
    sessionId: d?.sessionId,
    narrative: d?.narrative || narrOf(start.events),
    options: d?.options || [],
    items: d?.items || [],
    newEntities: d?.newEntities || [],
    error: start.events.find((e) => e.type === "error"),
  };
}

export async function cleanup(projectId) {
  if (!projectId) return;
  try {
    const res = await fetch(`${BASE}/api/projects/${projectId}`, { method: "DELETE" });
    return res.status;
  } catch (e) {
    return `失败：${e?.message}`;
  }
}

/**
 * agent-mvp-world-systems.mjs —— 世界层四套系统的 MVP 冒烟（真机、零额外模型调用）
 *
 * 覆盖：关系/亲疏（递帖 → 传音门禁 → 认定关系 → 传音通）、社交动词（送礼/切磋）、
 *       地点资产（生成秘境 → 三段探索 → 占下来）、世界事件推演（连走三拍）。
 *
 * 这几套全是**确定性**的（不调模型），所以除了开局那一次，跑起来只花数据库读写的时间。
 * 共用件在 scripts/lib/game-mvp.mjs（建项目/预置名单/开局/读权威态）。
 *
 * 用法：node scripts/agent-mvp-world-systems.mjs
 */

import { BASE, jsonPost, jsonGet, readSSE, doneOf, narrOf, stateOf, extOf, seedProject, startGame, cleanup } from "./lib/game-mvp.mjs";

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} · ${name} · ${detail}`);
};

const seeded = await seedProject({ name: `MVP世界-${Date.now().toString().slice(-8)}` });
if (seeded.error) {
  console.log("建项目失败：", seeded.error);
  process.exit(1);
}
const { projectId, nodeId } = seeded;
console.log(`测试项目 ${projectId} / 章节 ${nodeId}`);
console.log(`预置：${seeded.seeded.join(" / ")}`);

let sessionId = null;
try {
  // ── 开局（唯一一次模型调用）：让正文里出现茶楼与人名，地点/在场才有真值 ──
  const start = await startGame({
    projectId,
    nodeId,
    concept:
      "沈砚是边城药铺学徒，身上带着一枚「归字铜牌」，是三天前在赌坊赢来的。他今夜到临江渡的三更茶楼送药，茶博士苏问渠认得城里每一张生面孔。",
  });
  sessionId = start.sessionId;
  record("0 开局", !!sessionId && start.narrative.length >= 200, `${start.narrative.length} 字 / 背包 ${start.items.map((i) => i.name).join("、") || "空"}`);
  if (!sessionId) throw new Error("开局失败，无法继续");

  // ── 1. 地点兜底：正文写了「三更茶楼」，账上就该是全名而不是「茶楼」 ──
  let ext = await extOf(sessionId);
  let here = ext.places?.current || "";
  record(
    "1 地点兜底记全名",
    here === "三更茶楼",
    `current=${here || "空"} / known=${(ext.places?.known || []).join("、") || "空"}`
  );

  // ── 2. 关系面板：传音要先递帖，送礼要有东西且在跟前 ──
  let social = await jsonGet(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}&with=苏问渠`);
  let verbs = social.data?.verbs || [];
  const verb = (id) => verbs.find((v) => v.id === id);
  const present = social.data?.present || [];
  record(
    "2 关系面板给出整套动词",
    verbs.length === 13 && !!verb("befriend")?.allowed && !!verb("gift")?.hint,
    `在场=${present.join("、") || "空"} / 动词 ${verbs.length} 个 / 递帖=${verb("befriend")?.allowed} / 传音=${verb("talk")?.allowed}（${verb("talk")?.reason || "当面就能说"}）/ 送礼=${verb("gift")?.allowed}`
  );
  // 门禁要会说理由：挑一个这局本来就做不成的（授业要高好感/师徒）
  const blocked = verbs.find((v) => v.allowed === false);
  record(
    "2b 不可用的动词带理由",
    !blocked || !!blocked.reason,
    blocked ? `${blocked.label}：${blocked.reason}` : "本局没有不可用动词"
  );

  // 人不在跟前就先把人叫进场景（否则 here 类动词全被门挡，测不出东西）
  if (!present.includes("苏问渠")) {
    const r = await readSSE("/api/game/action", {
      sessionId,
      actionType: "custom",
      actionText: "我走到柜台前，把药包递给苏问渠，问她最近城里有什么动静。",
    });
    const d = doneOf(r.events);
    console.log(`  · 补一轮把苏问渠拉进场景：${(d?.narrative || narrOf(r.events)).length} 字`);
    social = await jsonGet(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}&with=苏问渠`);
    verbs = social.data?.verbs || [];
  }

  // ── 3. 递帖 ──
  const befriend = await jsonPost("/api/game/world/social", {
    sessionId,
    action: "call",
    verb: "befriend",
    with: "苏问渠",
    text: "往后有事好找你",
  });
  record("3 递帖", befriend.data?.ok === true, befriend.data?.note || befriend.data?.error || "");

  // ── 5. 玩家认定关系（同门）：亲属/师门/结义/道侣开局即互通 ──
  const bond = await jsonPost("/api/game/world/social", {
    sessionId,
    action: "bond",
    with: "苏问渠",
    bond: "peer",
  });
  const afterBond = await jsonGet(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}&with=苏问渠`);
  const talkAfter = (afterBond.data?.verbs || []).find((v) => v.id === "talk");
  record(
    "5 认定同门后传音通",
    bond.data?.ok === true && talkAfter?.allowed === true,
    `${bond.data?.note || ""} → 传音 allowed=${talkAfter?.allowed}`
  );

  // ── 6. 传音（通了以后真发一条） ──
  const talk = await jsonPost("/api/game/world/social", {
    sessionId,
    action: "call",
    verb: "talk",
    with: "苏问渠",
    text: "今夜别走东街。",
  });
  record("6 传音发得出去", talk.data?.ok === true, talk.data?.note || talk.data?.error || "");

  // ── 7. 送礼：起头 → 下一轮真交付（扣物 + 记情分），不能只念一句「交到手上」 ──
  const sum = await stateOf(sessionId);
  const token = (sum.items || []).find((i) => /铜牌|牌/.test(i.name)) || (sum.items || [])[0];
  const relPair = async () => {
    const ex = await extOf(sessionId);
    const hit = (ex.sim?.relations || []).find((r) => r.a === "苏问渠" || r.b === "苏问渠");
    return hit?.level ?? 0;
  };
  const relBefore = await relPair();
  if (token) {
    const gift = await jsonPost("/api/game/world/social", {
      sessionId,
      action: "call",
      verb: "gift",
      with: "苏问渠",
      text: token.name,
    });
    // 跨轮动作：本回合只起头，下一轮才见分晓。切磋一起起头，用同一轮推过去（省一次模型调用）
    const spar = await jsonPost("/api/game/world/social", {
      sessionId,
      action: "call",
      verb: "spar",
      with: "苏问渠",
      text: "过两招，别留手。",
    });
    const follow = await readSSE("/api/game/action", {
      sessionId,
      actionType: "custom",
      actionText: "我把桌上的药包收好，准备打烊。",
    });
    const fd = doneOf(follow.events);
    const sum2 = await stateOf(sessionId);
    const stillThere = (sum2.items || []).some((i) => i.name === token.name);
    const relAfter = await relPair();
    const receipt = (fd?.itemChanges || []).map((c) => `${c.operation}:${c.name}`).join("、") || "无";
    record(
      "7 送礼：下一轮真交付",
      gift.data?.ok === true && !stillThere && relAfter > relBefore,
      `起头="${gift.data?.note || ""}" / ${token.name} 在包=${stillThere} / 情分 ${relBefore} → ${relAfter} / 回执 ${receipt}`
    );

    const exAfter = await extOf(sessionId);
    const sparAct = (exAfter.actions || []).find((a) => a.kind === "spar");
    record(
      "8 切磋跨轮结算",
      spar.data?.ok === true && !!sparAct && sparAct.status !== "waiting",
      `起头="${spar.data?.note || ""}" / 结算=${sparAct?.status || "没落账"} / ${sparAct?.outcome || ""}`
    );
  } else {
    record("7 送礼：下一轮真交付", false, "开局没给出物品，送礼无从测");
    record("8 切磋跨轮结算", false, "没有物品开局，脚本没有走到这一枝");
  }

  // ── 9. 地点资产：生成秘境 → 占下来 → 三段探索（占要趁没被搬空） ──
  const discover = await jsonPost("/api/game/world/place", { sessionId, action: "discover", kind: "secret" });
  const secret = discover.data?.asset?.name;
  record("9a 生成有名字的秘境", !!secret, `${secret || discover.data?.error || ""}（挂在 ${discover.data?.here || "?"} 旁）`);
  if (secret) {
    const claim = await jsonPost("/api/game/world/place", { sessionId, action: "claim", name: secret });
    record(
      "9b 占下来当据点",
      claim.data?.ok === true && !!claim.data?.asset?.owner,
      `owner=${claim.data?.asset?.owner || "-"} / 每 ${claim.data?.asset?.produceEvery ?? "?"} 轮产出 / ${claim.data?.note || claim.data?.error || ""}`
    );

    const steps = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await jsonPost("/api/game/world/place", { sessionId, action: "explore", name: secret });
      steps.push({
        ok: r.data?.ok,
        progress: r.data?.asset?.progress,
        exhausted: r.data?.asset?.exhausted,
        loot: r.data?.loot?.name,
        carried: r.data?.loot?.carried,
        hurt: r.data?.hurt,
      });
    }
    const last = steps[2];
    record(
      "9c 三段探索第三段结算",
      last?.ok === true && last.progress === 3,
      steps.map((s, i) => `#${i + 1} 进度=${s.progress}${s.exhausted ? "（探空）" : ""}${s.loot ? ` 得=${s.loot}${s.carried ? "（入包）" : "（未入包）"}` : ""}${s.hurt ? ` 伤=${s.hurt}` : ""}`).join(" / ") || last?.ok
    );
  }

  // ── 10. 世界事件：先种一条因，再走两拍；事件簿要长、要分级、要说真话 ──
  const before = (await extOf(sessionId)).worldEvents?.length || 0;
  const hereNow = (await extOf(sessionId)).places?.current || "";
  const seedRes = await jsonPost("/api/game/world/tick", {
    sessionId,
    action: "seed",
    mode: "consequence",
    // 格式：会发生什么｜几拍后｜挂在哪
    text: `${hereNow || "城里"}的漕帮要换当家人|1`,
  });
  const ticks = [];
  for (let i = 0; i < 2; i += 1) {
    const t = await jsonPost("/api/game/world/tick", { sessionId, action: "tick" });
    ticks.push(t.data?.ok === true ? `${t.data?.notice || ""}（本拍 ${t.data?.events?.length ?? 0} 条）` : `err:${t.data?.error}`);
  }
  // 同存档同拍是确定性的：再点一次不该谎称「又成真了一件」
  const repeat = await jsonPost("/api/game/world/tick", { sessionId, action: "tick" });
  const events = (await extOf(sessionId)).worldEvents || [];
  const graded = events.filter((e) => e.importance).length;
  record(
    "10 世界推演真进簿",
    seedRes.data?.ok === true && events.length > before && graded > 0,
    `种因="${seedRes.data?.notice || seedRes.data?.error || ""}" / 事件 ${before} → ${events.length}（带分级 ${graded}）/ 各拍：${ticks.join(" ; ")} / 空拍回执="${repeat.data?.notice || ""}" / 最近：${events.slice(-1).map((e) => e.text).join("") || "无"}`
  );

  // ── 11. 关系/流水落库：刷新后还在（不是只活在前端） ──
  const finalSocial = await jsonGet(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}`);
  record(
    "11 关系与流水落库",
    (finalSocial.data?.friends || []).some((f) => f.name === "苏问渠") && (finalSocial.data?.log || []).length > 0,
    `好友 ${(finalSocial.data?.friends || []).map((f) => `${f.name}(${f.bondLabel})`).join("、") || "空"} / 流水 ${(finalSocial.data?.log || []).length} 条`
  );
} catch (e) {
  record("脚本异常", false, e?.message || String(e));
} finally {
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  for (const r of results.filter((x) => !x.ok)) console.log(`✗ ${r.name}：${r.detail}`);
  if (sessionId) console.log(`会话现场（可浏览器打开）：${BASE}/workspace/${projectId}/game/${nodeId}`);
  const cleaned = await cleanup(projectId);
  console.log(`清理测试项目：${cleaned}`);
}

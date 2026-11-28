import { describe, expect, it } from "vitest";
import {
  bondsFromSheets, detectBond, friendList, gateSocial, isPlayerAlias, listVerbs, normalizeSocialLog,
  runSocialCall, seedBondLinks, SOCIAL_VERB_LIST,
} from "./world-social";
import {
  canChat, ensureBondLink, friendState, normalizeLinks, requestLink, respondLink,
  severLink, SEVER_COOLDOWN,
} from "./world-contacts";

/**
 * 社会交互层（2026-11-17 夜）
 *
 * 这一组测试守的是用户点名的四条规矩：
 *   ① 加好友成功后才能互相传音（默认流程不可跳）；
 *   ② 亲属开局即互通；
 *   ③ 接收方（玩家也是）能销毁传音符，销毁有冷期；
 *   ④ 群聊阵盘是玩家独有；
 * 外加一条本项目的老铁律：**不能虚空成功**（切磋/交手/送礼只能返回 waiting）。
 */

const A = "林舟";
const B = "苏绾";
const C = "陆行舟";

function accepted(a: string, b: string) {
  const req = requestLink([], { from: a, to: b, round: 1 });
  const res = respondLink(req.links, { by: b, other: a, accept: true, round: 2 });
  return res.links;
}

describe("关系性质（亲疏）与通道分开", () => {
  it("「师兄」是同门，不是骨肉——先判师门再判血亲，否则义兄会变亲哥", () => {
    expect(detectBond("师兄")).toBe("peer");
    expect(detectBond("师尊")).toBe("master");
    expect(detectBond("亲妹妹")).toBe("kin");
    expect(detectBond("义兄")).toBe("sworn");
    expect(detectBond("杀父仇人")).toBe("enemy");
    expect(detectBond("道侣")).toBe("lover");
    expect(detectBond("点头之交")).toBeNull();
  });

  it("开局亲缘直接互通（不必递帖），且记下来源是亲缘", () => {
    const r = seedBondLinks({
      links: [],
      bonds: [{ a: A, b: B, bond: "kin" }],
      round: 1,
    });
    expect(r.created).toHaveLength(1);
    const link = r.links[0];
    expect(link.status).toBe("accepted");
    expect(link.bond).toBe("kin");
    expect(link.origin).toBe("kin");
    expect(canChat(r.links, A, B).allowed).toBe(true);
  });

  it("幂等：跑两遍不会刷成两条，也不会改「何时通的」", () => {
    const once = seedBondLinks({ links: [], bonds: [{ a: A, b: B, bond: "kin" }], round: 1 });
    const twice = seedBondLinks({ links: once.links, bonds: [{ a: A, b: B, bond: "kin" }], round: 9 });
    expect(twice.links).toHaveLength(1);
    expect(twice.created).toHaveLength(0);
    expect(twice.links[0].round).toBe(1);
  });

  it("血缘不复活已销毁的符：亲人也会翻脸，和好是人的事", () => {
    const req = requestLink([], { from: A, to: B, round: 1 });
    const cut = severLink(req.links, { by: B, other: A, round: 2, reason: "翻脸" });
    const seeded = seedBondLinks({ links: cut.links, bonds: [{ a: A, b: B, bond: "kin" }], round: 3 });
    expect(seeded.links[0].status).toBe("severed");
    expect(canChat(seeded.links, A, B).allowed).toBe(false);
  });

  it("人物卡里的关系串能读出来（玩家写的世界，不算编）", () => {
    const bonds = bondsFromSheets({
      sheets: {
        苏绾: { relations: [{ name: "林舟", relation: "师兄" }], relationNote: "这是我师妹" },
      },
      playerName: "陆行舟",
    });
    // 一边是卡上写的「林舟：师兄」，一边是玩家自己写的「这是我师妹」（指玩家）
    expect(bonds).toEqual(expect.arrayContaining([
      { a: "苏绾", b: "林舟", bond: "peer" },
      { a: "陆行舟", b: "苏绾", bond: "peer" },
    ]));
  });
});

describe("默认流程：先递帖，通了才能传音", () => {
  it("没通就传音 → 拦下，并说清「还没互加」", () => {
    const g = gateSocial("talk", { me: A, target: B, round: 3, links: [], coLocated: false });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("互加");
  });

  it("递了帖还不算通（pending ≠ 通了）", () => {
    const { links } = requestLink([], { from: A, to: B, round: 3 });
    expect(gateSocial("talk", { me: A, target: B, round: 3, links, coLocated: false }).allowed).toBe(false);
    expect(gateSocial("talk", { me: A, target: B, round: 3, links, coLocated: false }).reason).toContain("等苏绾应下");
  });

  it("应下之后两边都能传音，也能真的递出一句话", () => {
    const links = accepted(A, B);
    expect(gateSocial("talk", { me: A, target: B, round: 4, links, coLocated: false }).allowed).toBe(true);

    const res = runSocialCall({
      verb: "talk", actor: A, target: B, round: 4, seed: 7,
      subject: "清河宗的事你知道多少", state: { links, byPlayer: true },
    });
    expect(res.ok).toBe(true);
    expect(res.thread?.messages).toHaveLength(1);
    expect(res.thread?.messages[0].by).toBe("player");
    // 递出去 = 等回，不是"他立刻回了"
    expect(res.thread?.status).toBe("awaiting");
  });

  it("NPC 递话走同一条函数，但记的是 npc 说的（不冒充玩家）", () => {
    const links = accepted(A, B);
    const res = runSocialCall({
      verb: "talk", actor: B, target: A, round: 5, seed: 3,
      subject: "今晚别出门", state: { links, byPlayer: false },
    });
    expect(res.ok).toBe(true);
    expect(res.thread?.messages[0].by).toBe("npc");
    expect(res.thread?.messages[0].from).toBe(B);
  });

  it("已经通了还去递帖 → 拦下（不必再递）", () => {
    const links = accepted(A, B);
    const g = gateSocial("befriend", { me: A, target: B, round: 5, links, coLocated: false });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("不用再递");
  });

  it("当着面没通传音也能说话（在跟前就是说话，不是传音）", () => {
    const g = gateSocial("talk", { me: A, target: B, round: 3, links: [], coLocated: true });
    expect(g.allowed).toBe(true);
  });
});

describe("销毁传音符（两侧都可以）", () => {
  it("断了之后两边都递不出去，且说得出是谁断的", () => {
    const links = accepted(A, B);
    const cut = severLink(links, { by: B, other: A, round: 6, reason: "他把我卖了" });
    expect(cut.ok).toBe(true);
    expect(cut.link?.status).toBe("severed");
    expect(cut.link?.severedBy).toBe(B);
    expect(canChat(cut.links, A, B).reason).toContain("苏绾");
    expect(canChat(cut.links, B, A).allowed).toBe(false);
  });

  it("冷期内递不过去，且说清还差几轮", () => {
    const links = accepted(A, B);
    const cut = severLink(links, { by: B, other: A, round: 6 });
    const g = gateSocial("befriend", { me: A, target: B, round: 7, links: cut.links, coLocated: false });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain(`${SEVER_COOLDOWN - 1} 轮`);
  });

  it("过了冷期可以重递（门不焊死）", () => {
    const links = accepted(A, B);
    const cut = severLink(links, { by: B, other: A, round: 6 });
    const g = gateSocial("befriend", { me: A, target: B, round: 6 + SEVER_COOLDOWN, links: cut.links, coLocated: false });
    expect(g.allowed).toBe(true);
  });

  it("本来没通就谈不上销毁", () => {
    const r = severLink([], { by: A, other: B, round: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("谈不上");
  });

  it("面板上的状态能看出「断在他手上」", () => {
    const links = accepted(A, B);
    const cut = severLink(links, { by: B, other: A, round: 6 });
    expect(friendState(cut.links, A, B).state).toBe("severed");
    expect(friendState(cut.links, A, B).label).toContain("销毁");
    expect(friendState(links, A, B).state).toBe("friends");
  });
});

describe("动作表：全部动词都在，不能点也要给理由", () => {
  it("动词全在（好感不删选项），不能点的带着理由", () => {
    const list = listVerbs({ me: A, target: B, round: 1, links: [], coLocated: false, relation: -80, hasItem: false });
    expect(list).toHaveLength(SOCIAL_VERB_LIST.length);
    expect(list.every((v) => v.allowed || v.reason.length > 0)).toBe(true);
  });

  it("切磋/交手必须当面：人不在跟前就说「得当面」", () => {
    const g = gateSocial("spar", { me: A, target: B, round: 1, links: accepted(A, B), coLocated: false });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("当面");
  });

  it("不能虚空成功：交手不在这里出结果，交给这一轮正文（2026-11-28 改）", () => {
    // 旧断言是「只返回 waiting 的行动」——那个"进行中的单子"正是用户说的「需要等待不行」。
    // 现在本层只说"能开始"，成没成由正文与 RESULT| 结算；这里既不许给结果，也不许给等待态。
    const res = runSocialCall({
      verb: "fight", actor: A, target: B, round: 3, seed: 11,
      state: { links: [], coLocated: true, byPlayer: true },
    });
    expect(res.ok).toBe(true);
    expect(res.needsScene).toBe(true);
    expect(res.action).toBeUndefined();
    expect(res.note).not.toContain("死了");
    expect(res.note).not.toContain("下一轮");
  });

  it("送礼要手上有东西", () => {
    const g = gateSocial("gift", { me: A, target: B, round: 1, links: [], coLocated: true, hasItem: false });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("没有可送");
  });

  it("授业要交情或师承：陌生人教不了，也请教不了", () => {
    const low = gateSocial("teach", { me: A, target: B, round: 1, links: [], coLocated: true, relation: 5 });
    expect(low.allowed).toBe(false);
    const high = gateSocial("teach", { me: A, target: B, round: 1, links: [], coLocated: true, relation: 60 });
    expect(high.allowed).toBe(true);
  });

  it("群聊阵盘是玩家独有：NPC 调用同一个函数会被拦", () => {
    const links = accepted(A, B).concat(accepted(A, C));
    const npc = gateSocial("group", { me: A, target: B, round: 1, links, coLocated: false, byPlayer: false });
    expect(npc.allowed).toBe(false);
    expect(npc.reason).toContain("玩家");

    const player = runSocialCall({
      verb: "group", actor: A, target: B, round: 1, seed: 2,
      members: [B, C], subject: "清河宗的事",
      state: { links, byPlayer: true },
    });
    expect(player.ok).toBe(true);
    expect(player.thread?.kind).toBe("group");
    expect(player.thread?.members).toEqual(expect.arrayContaining([A, B, C]));
  });

  it("群里拉不进没通传音的人", () => {
    const links = accepted(A, B);
    const r = runSocialCall({
      verb: "group", actor: A, target: B, round: 1, seed: 2,
      members: [B, C], state: { links, byPlayer: true },
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(C);
  });
});

describe("流水与读档", () => {
  it("被拦下的也要留痕（「我想过」是信息，不是错误日志）", () => {
    const res = runSocialCall({
      verb: "talk", actor: A, target: B, round: 4, seed: 1,
      subject: "在吗", state: { links: [], byPlayer: true },
    });
    expect(res.ok).toBe(false);
    expect(res.log.outcome).toBe("blocked");
    expect(res.log.text).toContain(A);
  });

  it("递帖是给对方看的事：两边都知道", () => {
    const res = runSocialCall({
      verb: "befriend", actor: A, target: B, round: 2, seed: 1,
      state: { links: [], byPlayer: true, genre: "xianxia" },
    });
    expect(res.ok).toBe(true);
    expect(res.link?.status).toBe("pending");
    expect(res.log.knownBy).toEqual(expect.arrayContaining([A, B]));
  });

  it("读档：坏日志丢掉，不炸面板", () => {
    const log = normalizeSocialLog([
      { id: "x", actor: A, target: B, verb: "talk", text: "说了一句", outcome: "ok" },
      { actor: "", verb: "talk" },
      { actor: A, verb: "不存在的动作" },
      null,
    ]);
    expect(log).toHaveLength(1);
    expect(log[0].verb).toBe("talk");
  });

  it("好友列表按已通算（pending 不算联系人）", () => {
    const links = requestLink([], { from: A, to: B, round: 1 }).links;
    expect(friendList(links, A)).toHaveLength(0);
    expect(friendList(accepted(A, B), A)).toHaveLength(1);
  });
});

describe("ensureBondLink：血缘关系不该被「递帖」这类流程挡住", () => {
  it("已有的 pending 链遇到亲缘 → 直接抬成通", () => {
    const { links } = requestLink([], { from: A, to: B, round: 1 });
    const r = ensureBondLink(links, { a: A, b: B, bond: "kin", round: 2 });
    expect(r.links[0].status).toBe("accepted");
    expect(r.links[0].bond).toBe("kin");
  });

  it("只是相识的边不建链（否则一开局人人都是好友）", () => {
    const r = ensureBondLink([], { a: A, b: B, bond: "acquaintance", round: 1 });
    expect(r.created).toBe(false);
    expect(r.links).toHaveLength(0);
  });

  it("敌人不互通（仇人不该因为「有 bond」就加上好友）", () => {
    const r = ensureBondLink([], { a: A, b: B, bond: "enemy", round: 1 });
    expect(r.created).toBe(false);
    expect(r.links).toHaveLength(0);
  });
});

describe("读档：新字段不能丢", () => {
  it("bond / origin / 销毁痕迹都能存回来", () => {
    const raw = [{
      a: A, b: B, status: "severed", requestedBy: A, round: 2, ticket: "传音符",
      bond: "kin", origin: "kin", severedBy: B, severedRound: 7, severReason: "翻脸",
    }];
    const [link] = normalizeLinks(raw);
    expect(link.bond).toBe("kin");
    expect(link.origin).toBe("kin");
    expect(link.severedBy).toBe(B);
    expect(link.severedRound).toBe(7);
  });
});

describe("主角别名不许当 NPC（2026-11-21 真机回归）", () => {
  it("isPlayerAlias 认出所有主角叫法", () => {
    for (const n of ["你", "我", "主角", "玩家", "主角你"]) {
      expect(isPlayerAlias(n)).toBe(true);
    }
    expect(isPlayerAlias("林舟")).toBe(false);
    expect(isPlayerAlias("黑衬衫男人")).toBe(false);
  });
});

// ── 私聊不因"谁先开口"分裂成两条（2026-11-23 真机：同一对人出现两条线） ──────
//
// 线程 id 含轮次、`with` 记的是对端：他先开口记的是你，你先开口记的是他。
// 只认 `with` 的话，同一对人每一轮都会多开一条，聊天记录看起来"被切成两段"。
describe("私聊两个方向共用一条线", () => {
  it("他先递话、你再回，还是同一条会话（不会新开一条）", () => {
    const links = accepted("林舟", "苏绾");
    const first = runSocialCall({
      verb: "talk", actor: "苏绾", target: "林舟", round: 4, seed: 7,
      subject: "渡口那事你怎么想", state: { links, byPlayer: false },
    });
    expect(first.ok).toBe(true);
    const t = first.thread!;
    expect(t.with).toBe("林舟");
    expect(t.members).toContain("苏绾");

    const second = runSocialCall({
      verb: "talk", actor: "林舟", target: "苏绾", round: 5, seed: 8,
      subject: "我先去看看", state: { links, byPlayer: true, threads: [t] },
    });
    expect(second.ok).toBe(true);
    expect(second.thread!.id).toBe(t.id);              // 同一条
    expect(second.thread!.messages.length).toBe(2);     // 两句都在里面
  });
});

/**
 * NPC 自己的门路（2026-11-28）
 *
 * 用户原话：「改成 npc 可以自由交往」。
 * 真机现场（三垣江湖第 16 轮）：socialLog 里 NPC 之间的 talk 一条条 blocked
 * ——「空话递不出去」。他们是师门、是盟友，隔着两座城就一辈子说不上话，
 * 因为玩家没给他们发过传音符。世界里就只剩玩家在社交。
 *
 * 判据：传音符是**玩家**的道具；NPC 有他自己攒了二十年的关系网。
 * 但这把钥匙只给「两边都不是玩家 + 人物卡上确有名分」，
 * 玩家在里面的每一句话照旧要过 canChat。
 */
describe("NPC 自有门路：有名分的人不必等玩家发传音符", () => {
  it("名分在，隔着城也能递话（引擎给 npcBond）", () => {
    const g = gateSocial("talk", {
      me: "裴无咎", target: "锈剑翁", round: 16, links: [], coLocated: false, known: true, npcBond: true,
    });
    expect(g.allowed).toBe(true);
  });

  it("同样的距离，玩家没有这把钥匙：没通传音就是递不出去", () => {
    const g = gateSocial("talk", {
      me: "沈观澜", target: "陆沉舟", round: 16, links: [], coLocated: false, known: true,
    });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("互加");
  });

  it("当面说话本来就不看通道：npcBond 不是「万能通行证」", () => {
    const near = gateSocial("talk", { me: "甲", target: "乙", round: 3, coLocated: true, known: true });
    expect(near.allowed).toBe(true);
  });

  it("npcBond 只松「远程要通道」这一条，别的门照旧（不知情仍然说不出话）", () => {
    const g = gateSocial("talk", {
      me: "甲", target: "乙", round: 3, coLocated: false, known: false, npcBond: true,
    });
    expect(g.allowed).toBe(false);
    expect(g.reason).toContain("不知道");
  });
});

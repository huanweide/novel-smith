import { describe, expect, it } from "vitest";
import {
  decideLink, deriveDrives, planDrives, resolveVerb, severDecisions,
  type SocialDrive,
} from "./world-drive";
import { runSocialRound } from "./world-social-round";
import { runSocialCall } from "./world-social";
import { requestLink, respondLink, type ContactLink } from "./world-contacts";

/**
 * NPC 主动性（2026-11-17 夜）
 *
 * 守的是用户那句「NPC 需具备主动添加好友的动机与理由，如潜在盟友、仇人、战友、师父、亲人等」，
 * 加上「默认流程为 NPC 先发起交互函数，加好友成功后才能互相传音」。
 *
 * 三条可证伪的判据：
 *   ① 说不出理由就不动（没有动机 → 零派生）；
 *   ② 没通传音的动机只能先递帖（降级，不可跳）；
 *   ③ 配额是真的（全场三件、同类一件），压住的不丢。
 */

const ME = "陆行舟";
const A = "林舟";
const B = "苏绾";
const C = "沈九";

function accepted(a: string, b: string): ContactLink[] {
  const req = requestLink([], { from: a, to: b, round: 1 });
  return respondLink(req.links, { by: b, other: a, accept: true, round: 2 }).links;
}

describe("动机派生：说不出理由就不动", () => {
  it("什么关系都没有、也没有大事 → 一条都不派生", () => {
    const drives = deriveDrives({ people: [A, B], playerName: ME, round: 3, seed: 1 });
    expect(drives).toHaveLength(0);
  });

  it("有亲缘 → 动机是「亲缘」，没通传音时这一步只能是递帖", () => {
    const drives = deriveDrives({
      people: [A],
      playerName: ME,
      bonds: [{ a: A, b: ME, bond: "kin" }],
      round: 3, seed: 1,
    });
    expect(drives).toHaveLength(1);
    expect(drives[0].motive).toBe("kin");
    expect(drives[0].verb).toBe("befriend");
    expect(drives[0].reason).toContain("先递帖");
    expect(drives[0].target).toBe(ME);
  });

  it("已经通了传音 → 该说说、该送送，不再去递帖", () => {
    const drives = deriveDrives({
      people: [A],
      playerName: ME,
      bonds: [{ a: A, b: ME, bond: "kin" }],
      links: accepted(A, ME),
      round: 3, seed: 1,
    });
    expect(drives[0].verb).not.toBe("befriend");
    expect(["talk", "gift", "heal"]).toContain(drives[0].verb);
  });

  it("同门（师兄）→ 切磋或说话；人不在跟前时降级成递话，不隔空动手", () => {
    const drives = deriveDrives({
      people: [A],
      playerName: ME,
      bonds: [{ a: A, b: ME, bond: "peer" }],
      links: accepted(A, ME),
      round: 3, seed: 5,
    });
    expect(drives).toHaveLength(1);
    expect(["talk", "spar", "teach"]).toContain(drives[0].verb);
    if (drives[0].verb !== "spar") expect(drives[0].verb).toBe("talk");
  });

  it("仇人不在跟前 → 这口气先压着（不隔空动手、也不去加好友）", () => {
    const drives = deriveDrives({
      people: [A],
      playerName: ME,
      bonds: [{ a: A, b: ME, bond: "enemy" }],
      round: 3, seed: 1,
    });
    expect(drives).toHaveLength(0);
  });

  it("仇人就在跟前 → 动手或邀一手，都不经过「加好友」", () => {
    const drives = deriveDrives({
      people: [A],
      playerName: ME,
      bonds: [{ a: A, b: ME, bond: "enemy" }],
      round: 3, seed: 1,
      samePlace: () => true,
    });
    expect(drives).toHaveLength(1);
    expect(["fight", "spar"]).toContain(drives[0].verb);
  });

  it("结怨（好感 -30 以下）→ 旧怨；交厚（+30 以上）→ 结好", () => {
    const grudge = deriveDrives({
      people: [A], playerName: ME, round: 3, seed: 1,
      relations: [{ a: A, b: ME, level: -45 }],
      // 仇怨是当面的事：不在跟前他这口气先压着，所以这里给"同处"
      samePlace: () => true,
    });
    expect(grudge[0].motive).toBe("grudge");

    const warm = deriveDrives({
      people: [A], playerName: ME, round: 3, seed: 1,
      relations: [{ a: A, b: ME, level: 48 }],
    });
    expect(warm[0].motive).toBe("ally");
  });

  it("听说了大事 → 好奇，想找人问明白", () => {
    const drives = deriveDrives({
      people: [A, B], playerName: ME, round: 4, seed: 2,
      events: [{ text: "清河宗被屠了满门", place: "清河山", round: 3 }],
    });
    expect(drives.length).toBeGreaterThan(0);
    expect(drives[0].motive).toBe("curiosity");
    expect(drives[0].reason).toContain("清河宗");
  });
});

describe("默认流程与降级", () => {
  it("要传音的动词、没通 → 一律降级成递帖（不可跳）", () => {
    const r = resolveVerb({
      want: "ally", motive: "ally", actor: A, target: ME, why: "想拉他入伙",
      links: [], round: 3,
    });
    expect(r.verb).toBe("befriend");
    expect(r.reason).toContain("先递帖");
  });

  it("帖已递出、还没应 → 还是递帖，理由换成「等他应」", () => {
    const { links } = requestLink([], { from: A, to: ME, round: 2 });
    const r = resolveVerb({
      want: "talk", motive: "kin", actor: A, target: ME, why: "该有来往", links, round: 3,
    });
    expect(r.verb).toBe("befriend");
    expect(r.reason).toContain("等他应");
  });

  it("当面类动作、人不在跟前 → 降级（没通递帖，通了递话）", () => {
    const away = resolveVerb({
      want: "teach", motive: "master", actor: A, target: ME, why: "要教他一手",
      links: [], round: 3, coLocated: false,
    });
    expect(away.verb).toBe("befriend");

    const awayButFriends = resolveVerb({
      want: "teach", motive: "master", actor: A, target: ME, why: "要教他一手",
      links: accepted(A, ME), round: 3, coLocated: false,
    });
    expect(awayButFriends.verb).toBe("talk");
    expect(awayButFriends.reason).toContain("递话");
  });
});

describe("配额：不能全场一起动", () => {
  it("全场最多三件，压住的留下并说清为什么", () => {
    const drives: SocialDrive[] = ["甲", "乙", "丙", "丁"].map((n, i) => ({
      id: `d${i}`, actor: n, target: ME, verb: "befriend" as const,
      motive: "ally" as const, reason: "想搭线", place: "", dueRound: 2, status: "intent" as const,
    }));
    // 只单独验"全场上限"这一条：把同类额度放开，否则第一件就占满了「关系」类
    const plan = planDrives({ drives, round: 2, budget: { globalPerRound: 3, perKindPerRound: 4 } });
    expect(plan.act).toHaveLength(3);
    expect(plan.hold).toHaveLength(1);
  });

  it("同一类动作一回合只有一件（不许都在递帖）", () => {
    const drives: SocialDrive[] = ["甲", "乙"].map((n, i) => ({
      id: `d${i}`, actor: n, target: ME, verb: "befriend" as const,
      motive: "ally" as const, reason: "想搭线", place: "", dueRound: 2, status: "intent" as const,
    }));
    const plan = planDrives({ drives, round: 2, budget: { globalPerRound: 3, perKindPerRound: 1 } });
    expect(plan.act).toHaveLength(1);
    expect(plan.notes.join()).toContain("额度");
  });
});

describe("应帖：由动机决定，不由随机数决定", () => {
  it("亲缘必应", () => {
    expect(decideLink({ npc: ME, from: A, bonds: [{ a: ME, b: A, bond: "kin" }], round: 2 }).accept).toBe(true);
  });

  it("结着怨不接", () => {
    const r = decideLink({ npc: ME, from: A, relation: -40, round: 2 });
    expect(r.accept).toBe(false);
    expect(r.reason).toContain("怨");
  });

  it("身上有图谋不接（不想留话柄）", () => {
    expect(decideLink({ npc: ME, from: A, motive: "appetite", round: 2 }).accept).toBe(false);
  });

  it("无冤无仇就接（多一条路不是坏事）", () => {
    expect(decideLink({ npc: ME, from: A, relation: 5, round: 2 }).accept).toBe(true);
  });
});

describe("主动销毁传音符", () => {
  it("好感掉到 -40 以下，非玩家那一方自己断", () => {
    const links = accepted(A, B);
    const d = severDecisions({ links, relations: [{ a: A, b: B, level: -45 }], playerName: ME, round: 6 });
    expect(d).toHaveLength(1);
    expect([A, B]).toContain(d[0].by);
    expect(d[0].reason).toContain("-45");
  });

  it("还没翻脸就不动", () => {
    const links = accepted(A, B);
    expect(severDecisions({ links, relations: [{ a: A, b: B, level: -10 }], round: 6 })).toHaveLength(0);
  });

  it("玩家那一条不替玩家断（他有界面，自己按）", () => {
    const links = accepted(ME, A);
    const d = severDecisions({ links, relations: [{ a: ME, b: A, level: -80 }], playerName: ME, round: 6 });
    // 只能是 A 断，不能是玩家
    expect(d.every((x) => x.by !== ME)).toBe(true);
  });
});

describe("一轮结算：NPC 真的动起来，而且和玩家用同一批函数", () => {
  const base = {
    round: 3,
    seed: 42,
    playerName: ME,
    here: "清河渡",
    people: [A, B],
    placeOf: (n: string) => (n === A || n === ME ? "清河渡" : ""),
  };

  it("亲属 NPC 这一步是「给玩家递帖」，并出现在冲玩家来的清单里", () => {
    const r = runSocialRound({ ...base, bonds: [{ a: A, b: ME, bond: "kin" }], links: [] });
    expect(r.towardPlayer.length).toBe(1);
    expect(r.towardPlayer[0].actor).toBe(A);
    expect(r.towardPlayer[0].verb).toBe("befriend");
    expect(r.links.some((l) => l.status === "pending" && (l.a === ME || l.b === ME))).toBe(true);
  });

  it("不替玩家点头：玩家没收的帖一直挂着（下一轮也不会自动应）", () => {
    const first = runSocialRound({ ...base, bonds: [{ a: A, b: ME, bond: "kin" }], links: [] });
    const pending = first.links.filter((l) => l.status === "pending");
    const second = runSocialRound({
      ...base, round: 4, bonds: [{ a: A, b: ME, bond: "kin" }], links: first.links,
    });
    expect(pending).toHaveLength(1);
    expect(second.links.filter((l) => l.status === "pending")).toHaveLength(1);
  });

  it("NPC 之间的帖，由收帖那位自己处置（不必玩家点）", () => {
    const { links } = requestLink([], { from: A, to: B, round: 2 });
    const r = runSocialRound({ ...base, links });
    const link = r.links.find((l) => l.a === A && l.b === B)!;
    expect(link.status).toBe("accepted");
    expect(r.responded[0].npc).toBe(B);
    expect(r.responded[0].accept).toBe(true);
  });

  it("翻脸到 -40：这一轮真的把符断了，并说清是谁断的", () => {
    const links = accepted(A, B);
    const r = runSocialRound({
      ...base,
      links,
      relations: [{ a: A, b: B, level: -46 }],
    });
    expect(r.severed.length).toBeGreaterThan(0);
    const link = r.links.find((l) => l.a === A && l.b === B)!;
    expect(link.status).toBe("severed");
  });

  it("确定性：同一个存档跑两遍，结果一模一样（可回放）", () => {
    const input = { ...base, bonds: [{ a: A, b: ME, bond: "kin" as const }], links: [] };
    const a = runSocialRound(input);
    const b = runSocialRound(input);
    expect(a.links).toEqual(b.links);
    expect(a.drives).toEqual(b.drives);
    expect(a.log.map((x) => x.text)).toEqual(b.log.map((x) => x.text));
  });

  it("冻结时一步不动（开局过场/推演关闭）", () => {
    const r = runSocialRound({ ...base, frozen: true, links: accepted(A, ME) });
    expect(r.drives).toHaveLength(0);
    expect(r.towardPlayer).toHaveLength(0);
  });
});

/**
 * NPC 自由交往（2026-11-28）
 *
 * 用户原话：「改成 npc 可以自由交往」。
 * 真机现场：socialLog 里 NPC 之间的 talk 一条条 blocked（「空话递不出去」）——
 * 他们是师门、是盟友，隔着两座城就一辈子说不上话，因为玩家没给他们发过传音符。
 * 世界里就只剩玩家在社交。
 */
describe("NPC 自由交往：有名分的人隔着城也递得上话", () => {
  const base2 = {
    round: 6,
    seed: 11,
    playerName: ME,
    here: "清河渡",
    people: [A, B],
    // A 在渡口、B 在城里：异地
    placeOf: (n: string) => (n === A ? "清河渡" : n === B ? "临江城" : ""),
  };

  it("同门隔着两座城：这一轮真的递上了话（不再 blocked）", () => {
    const r = runSocialRound({ ...base2, bonds: [{ a: A, b: B, bond: "peer" }], links: [] });
    const mine = r.log.filter((l) => l.actor === A && l.target === B);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.some((l) => l.outcome === "ok")).toBe(true);
  });

  it("没有任何名分：照旧递不出去——不是所有 NPC 都能凭空联系", () => {
    const r = runSocialRound({ ...base2, bonds: [], links: [] });
    const mine = r.log.filter((l) => l.actor === A && l.target === B);
    // 派生不出动机就一条都没有；派生出来了也必须是 blocked（没有 npcBond 这把钥匙）
    expect(mine.every((l) => l.outcome === "blocked")).toBe(true);
  });

  it("同一对 NPC、同样的距离：给不给这把钥匙，结果正好相反", () => {
    const common = {
      verb: "talk" as const, actor: A, target: B, round: 6, seed: 11,
      // 没有这一句，「空话递不出去」——那和通道无关，是另一道门
      subject: "渡口那批货的事",
      state: { links: [], coLocated: false, known: true },
    };
    expect(runSocialCall(common).ok).toBe(false);
    expect(runSocialCall({ ...common, state: { ...common.state, npcBond: true } }).ok).toBe(true);
  });
});

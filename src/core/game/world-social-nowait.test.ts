import { describe, expect, it } from "vitest";
import { runSocialCall, SOCIAL_VERB_LIST, pairOf } from "./world-social";
import type { BondKind, ContactLink, ContactStatus } from "./world-contacts";
import type { SocialCallState } from "./world-social";

function link(a: string, b: string, bond: BondKind, status: ContactStatus = "accepted"): ContactLink {
  return { id: pairOf(a, b), a, b, status, requestedBy: a, round: 1, ticket: "传音符", bond };
}

const ME = "沈观澜";
const HIM = "裴钧";

function state(patch: Partial<SocialCallState> = {}): SocialCallState {
  return { links: [link(ME, HIM, "sworn")], coLocated: true, known: true, relation: 30, byPlayer: true, ...patch };
}

/**
 * 用户口径（2026-11-28）：「宗旨是玩家不能等待，npc 也不需要等待，
 * 比如切磋如需要等待直接断」。
 *
 * 这一组测试守的就是这句话：没有任何动词会返回"进行中"，也没有任何按钮写着"要几回合"。
 */
describe("不许等：动手的事当场交给正文", () => {
  it("切磋同地 → 能开始，但结果是正文的事（needsScene）", () => {
    const r = runSocialCall({ verb: "spar", actor: ME, target: HIM, round: 3, seed: 11, state: state() });
    expect(r.ok).toBe(true);
    expect(r.needsScene).toBe(true);
    expect(r.action).toBeUndefined();
    expect(r.log.outcome).not.toBe("waiting");
  });

  it("切磋不在跟前 → 直接不许（距离是硬门，不是提示词建议）", () => {
    const r = runSocialCall({
      verb: "spar", actor: ME, target: HIM, round: 3, seed: 11,
      state: state({ coLocated: false }),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("当面");
  });

  it("交手/下手/送礼/护送同样是 needsScene，不是排队", () => {
    for (const verb of ["fight", "kill", "gift", "escort"] as const) {
      const r = runSocialCall({
        verb, actor: ME, target: HIM, round: 3, seed: 11,
        state: state({ hasItem: true }),
      });
      expect(r.needsScene).toBe(true);
      expect(r.action).toBeUndefined();
    }
  });

  it("动词表里已经没有「回合数」这个字段了", () => {
    for (const v of SOCIAL_VERB_LIST) {
      expect("rounds" in v).toBe(false);
    }
  });

  it("回执里不再出现「等」的意思", () => {
    const r = runSocialCall({ verb: "spar", actor: ME, target: HIM, round: 3, seed: 11, state: state() });
    expect(r.note).not.toContain("下一轮");
    expect(r.note).not.toContain("起了头");
  });
});

describe("断义：名分可废，血亲与仇敌不可废", () => {
  it("结义当面断 → 名分清掉，亲密度跌 40", () => {
    const r = runSocialCall({ verb: "dissolve", actor: ME, target: HIM, round: 5, seed: 2, state: state() });
    expect(r.ok).toBe(true);
    expect(r.relationDelta).toBe(-40);
    expect(r.links?.find((l) => l.id === pairOf(ME, HIM))?.bond).toBe("acquaintance");
  });

  it("血亲断不了，理由说的是「事实」不是「不许」", () => {
    const r = runSocialCall({
      verb: "dissolve", actor: ME, target: HIM, round: 5, seed: 2,
      state: state({ links: [link(ME, HIM, "kin")] }),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("血亲");
  });

  it("仇敌不是名分，没有「解除」这条路", () => {
    const r = runSocialCall({
      verb: "dissolve", actor: ME, target: HIM, round: 5, seed: 2,
      state: state({ links: [link(ME, HIM, "enemy")] }),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("亲密度");
  });

  it("人不在跟前时自动走「发帖」那一路，跌得更狠", () => {
    const r = runSocialCall({
      verb: "dissolve", actor: ME, target: HIM, round: 5, seed: 2,
      state: state({ coLocated: false }),
    });
    expect(r.ok).toBe(true);
    expect(r.relationDelta).toBe(-55);
    expect(r.note).toContain("大家都知道");
  });
});

describe("寄信：断联之后唯一还能到的方式", () => {
  it("通道断了也能寄（这正是寄信存在的理由）", () => {
    const r = runSocialCall({
      verb: "mail", actor: ME, target: HIM, round: 7, seed: 3,
      subject: "旧事一笔勾销。",
      state: state({ coLocated: false, links: [link(ME, HIM, "sworn", "severed")] }),
    });
    expect(r.ok).toBe(true);
    expect(r.mail?.status).toBe("in_transit");
    expect(r.mail?.arriveRound).toBe(8);
    expect(r.note).toContain("不用等");
  });

  it("不知道他在哪 → 寄不到，并给出办法", () => {
    const r = runSocialCall({
      verb: "mail", actor: ME, target: "某个没打听过的人", round: 7, seed: 3,
      subject: "在吗",
      state: state({ coLocated: false, known: false, links: [] }),
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("不知道他在哪");
  });

  it("白纸寄不出去", () => {
    const r = runSocialCall({
      verb: "mail", actor: ME, target: HIM, round: 7, seed: 3, subject: "  ",
      state: state({ coLocated: false }),
    });
    expect(r.ok).toBe(false);
  });

  it("信按距离走：跨两段就是两轮后到", () => {
    const r = runSocialCall({
      verb: "mail", actor: ME, target: HIM, round: 7, seed: 3, subject: "远信", distance: 2,
      state: state({ coLocated: false }),
    });
    expect(r.mail?.arriveRound).toBe(9);
  });
});

describe("传音与发帖", () => {
  it("断联时传音被拦（只能寄信）", () => {
    const r = runSocialCall({
      verb: "talk", actor: ME, target: HIM, round: 4, seed: 5, subject: "在吗",
      state: state({ coLocated: false, links: [link(ME, HIM, "sworn", "severed")] }),
    });
    expect(r.ok).toBe(false);
  });

  it("同地说话不看通道", () => {
    const r = runSocialCall({
      verb: "talk", actor: ME, target: HIM, round: 4, seed: 5, subject: "在吗",
      state: state({ coLocated: true, links: [link(ME, HIM, "sworn", "severed")] }),
    });
    expect(r.ok).toBe(true);
  });

  it("空帖子贴不出去", () => {
    const r = runSocialCall({ verb: "post", actor: ME, target: HIM, round: 4, seed: 5, subject: "", state: state() });
    expect(r.ok).toBe(false);
  });

  it("发帖不需要认识这个人（悬赏陌生人也是常事）", () => {
    const r = runSocialCall({
      verb: "post", actor: ME, target: "无名剑客", round: 4, seed: 5,
      subject: "悬赏：青州城外，持黑刀的剑客，见到报我。",
      state: state({ known: false, links: [] }),
    });
    expect(r.ok).toBe(true);
  });
});

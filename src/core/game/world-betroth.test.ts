import { describe, it, expect } from "vitest";
import {
  REQUESTABLE_BONDS,
  isDissolvable,
  gateBondRequest,
  composeBondSteps,
  buildBondRequestPrompt,
  parseBondVerdict,
  type BondRequestContext,
} from "./world-betroth";

const base = (over: Partial<BondRequestContext> = {}): BondRequestContext => ({
  me: "沈观澜",
  target: "药掌柜",
  want: "master",
  round: 3,
  coLocated: true,
  hasChannel: false,
  known: true,
  relation: 30,
  ...over,
});

describe("关系请求 · 硬门槛（零模型）", () => {
  it("不认识这个人：连话都递不到，谈不上拜师", () => {
    const g = gateBondRequest(base({ known: false }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("reach");
    expect(g.reason).toContain("还不认识");
  });

  it("不在跟前又没传音：先递传音符，不许凭空开口", () => {
    const g = gateBondRequest(base({ coLocated: false, hasChannel: false }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("reach");
    expect(g.reason).toContain("递不过去");
  });

  it("不在此处但已通传音：允许远程开口", () => {
    const g = gateBondRequest(base({ coLocated: false, hasChannel: true }));
    expect(g.allowed).toBe(true);
    expect(g.stage).toBe("pass");
  });

  it("已经是这个关系了：不用再求一次", () => {
    const g = gateBondRequest(base({ want: "master", existingBond: "master" }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("existing");
  });

  it("关系互斥：已是师父，不能再拜第二个师父", () => {
    const g = gateBondRequest(base({ want: "master", existingBond: "master" }));
    expect(g.allowed).toBe(false);
  });

  it("师徒与道侣不并存：想换先断再求", () => {
    const g = gateBondRequest(base({ want: "lover", existingBond: "master" }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("exclusive");
    expect(g.reason).toContain("先断");
  });

  it("血亲不能叠义亲——血缘是出生就定的身份", () => {
    const g = gateBondRequest(base({ want: "sworn", existingBond: "kin" }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("exclusive");
  });
});

describe("关系请求 · 哪些关系可以求、哪些断不了", () => {
  it("血亲不在可请求之列", () => {
    expect(REQUESTABLE_BONDS).not.toContain("kin");
    expect(REQUESTABLE_BONDS).toContain("master");
    expect(REQUESTABLE_BONDS).toContain("lover");
  });

  it("血亲不可解除，师徒/结义/道侣可解除", () => {
    expect(isDissolvable("kin")).toBe(false);
    expect(isDissolvable("master")).toBe(true);
    expect(isDissolvable("sworn")).toBe(true);
    expect(isDissolvable("lover")).toBe(true);
  });
});

describe("关系请求 · 过程必须完整，不许只给一个勾", () => {
  it("过门槛后：开口 → 听得见/收到 → 他怎么想 → 他怎么回，四步都在", () => {
    const ctx = base({ words: "我想跟你学抓药" });
    const gate = gateBondRequest(ctx);
    const steps = composeBondSteps(ctx, gate, {
      thinking: "他资质不差，但我这手艺不传外人。",
      verdict: "refused",
      reason: "手艺不外传",
      words: "回去吧，我不收徒。",
    });
    // 开口 → 听到 → 他心里 → 他的原话 → 结论（末帧）；理由必须是模型给的那条
    expect(steps.slice(0, 3).map((s) => s.stage)).toEqual(["ask", "reach", "read"]);
    expect(steps[0].text).toContain("我想跟你学抓药");
    expect(steps.some((s) => s.text.includes("我不收徒"))).toBe(true); // 模型原话在过程里
    const last = steps[steps.length - 1];
    expect(last.stage).toBe("answer");
    expect(last.text).toContain("回绝");
    expect(last.text).toContain("手艺不外传"); // 拒绝理由是模型演的，不是模板拼的
  });

  it("模型解析失败也要走完整过程，末帧说没对上话（不许只给勾或空过程）", () => {
    const ctx = base({ words: "我想拜你为师" });
    const gate = gateBondRequest(ctx);
    const steps = composeBondSteps(ctx, gate, undefined);
    expect(steps[0].stage).toBe("ask");
    expect(steps.some((s) => s.stage === "read")).toBe(true);
    const last = steps[steps.length - 1];
    expect(last.stage).toBe("answer");
    expect(last.text).toContain("没能把意思递明白");
  });

  it("模型给了理由但没给原话：不套旁白式结论，理由照用", () => {
    const ctx = base();
    const gate = gateBondRequest(ctx);
    const steps = composeBondSteps(ctx, gate, {
      verdict: "refused",
      reason: "门派规矩不收外姓",
      thinking: "他掂量了一下门规",
    });
    expect(steps.some((s) => s.text.includes("门派规矩不收外姓"))).toBe(true);
    expect(steps.every((s) => !s.text.includes("他表示"))).toBe(true); // 不许旁白
  });

  it("卡在门槛上：也要给过程，说清为什么张不开嘴", () => {
    const ctx = base({ coLocated: false, hasChannel: false });
    const gate = gateBondRequest(ctx);
    const steps = composeBondSteps(ctx, gate);
    expect(steps.map((s) => s.stage)).toEqual(["ask", "reach"]);
    expect(steps[1].text).toContain("递不过去");
  });

  it("不置可否也算一种回应，但必须有由头", () => {
    const ctx = base();
    const gate = gateBondRequest(ctx);
    const steps = composeBondSteps(ctx, gate, {
      verdict: "undecided",
      reason: "要看你接下来的本事",
      words: "先跟着跑一趟，再说。",
    });
    const last = steps[steps.length - 1];
    expect(last.stage).toBe("answer");
    expect(last.text).toContain("没给准话");
    expect(last.text).toContain("要看你接下来的本事");
  });
});

describe("关系请求 · 提示词与解析", () => {
  it("提示词要求他先写心里怎么想、再给结论、必须有原话", () => {
    const p = buildBondRequestPrompt({ ctx: base({ words: "收我做徒弟" }) });
    expect(p).toContain("你正在扮演");
    expect(p).toContain("先写他心里转的是什么");
    expect(p).toContain("必须有一句他的原话");
    expect(p).toContain("accepted|refused|undecided");
  });

  it("解析：合法 JSON 通过，缺 verdict 或乱码一律 null（宁可空着不编）", () => {
    const ok = parseBondVerdict('{"thinking":"图他资质","verdict":"accepted","reason":"可造","words":"跪下吧","narrative":"他笑了。"}');
    expect(ok?.verdict).toBe("accepted");
    expect(ok?.words).toBe("跪下吧");
    expect(parseBondVerdict("他说行吧")).toBeNull();
    expect(parseBondVerdict('{"thinking":"x"}')).toBeNull();
  });
});

describe("关系请求 · 师徒双向互斥（补漏）", () => {
  it("他是你徒弟，就不能再拜他为师——身份说不清", () => {
    const g = gateBondRequest(base({ want: "master", existingBond: "disciple" }));
    expect(g.allowed).toBe(false);
    expect(g.stage).toBe("exclusive");
  });
  it("他是你师父，也不能收他为徒", () => {
    const g = gateBondRequest(base({ want: "disciple", existingBond: "master" }));
    expect(g.allowed).toBe(false);
  });
});

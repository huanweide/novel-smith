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

describe("关系请求 · 一次推演写成一段（不再拆四帧）", () => {
  const sceneOf = (
    ctx: ReturnType<typeof base>,
    verdict?: Parameters<typeof composeBondSteps>[2],
  ) => composeBondSteps(ctx, gateBondRequest(ctx), verdict)[0].text;

  /**
   * 2026-11-28 用户原话：「交互不需要这样 而是一段整体推演，这样太尬了，判定是后台不是前台的」。
   * 真机上同一件事被拆成六条（开口/够不着？/他心里/他回你×3），
   * 还把 NPC 的脑内与「他应了——因为…」的裁判句一起摊出来。
   */
  it("过门槛：只产出一条，含你说的话与他的原话；判定与理由留在后台", () => {
    const ctx = base({ words: "我想跟你学抓药" });
    const steps = composeBondSteps(ctx, gateBondRequest(ctx), {
      thinking: "他资质不差，但我这手艺不传外人。",
      verdict: "refused",
      reason: "手艺不外传",
      words: "回去吧，我不收徒。",
    });
    expect(steps).toHaveLength(1);
    expect(steps[0].stage).toBe("scene");
    const t = steps[0].text;
    expect(t).toContain("我想跟你学抓药");
    expect(t).toContain("我不收徒");
    expect(t).not.toContain("他回绝了");
    expect(t).not.toContain("手艺不外传");
    expect(t).not.toContain("他心里");
  });

  it("模型给了 narrative：接在你说的话后面，原话不重复，不叠结论句", () => {
    const t = sceneOf(base({ words: "我要加入" }), {
      verdict: "accepted",
      reason: "多个可用之人",
      words: "我便认你这个同门。",
      narrative: "陆沉舟抬眼，目光在你脸上停了一停，才慢慢开口。",
    });
    expect(t.startsWith("你开口：")).toBe(true);
    expect(t).toContain("陆沉舟抬眼");
    expect(t).not.toContain("他应了");
    expect(t).not.toContain("多个可用之人");
    expect(t.split("我要加入").length - 1).toBe(1);
  });

  it("narrative 已复述你的话：不再重复「你开口」那一句", () => {
    const t = sceneOf(base({ words: "我要加入" }), {
      verdict: "accepted",
      words: "好。",
      narrative: "你说「我要加入」时，他正端着茶，眼皮都没抬。",
    });
    expect(t.split("我要加入").length - 1).toBe(1);
  });

  it("隔着距离才提传音；当面说一个字都不提", () => {
    const far = sceneOf(base({ coLocated: false, hasChannel: true, words: "在吗" }), { verdict: "accepted", words: "嗯。" });
    expect(far).toContain("传音");
    const near = sceneOf(base({ coLocated: true, words: "在吗" }), { verdict: "accepted", words: "嗯。" });
    expect(near).not.toContain("传音");
  });

  it("模型没给叙述：只写他做了什么，不编理由、不写裁判句", () => {
    const t = sceneOf(base({ words: "我想拜你为师" }), undefined);
    expect(t).toContain("没有立刻答话");
    expect(t).toContain("没能把意思递明白");
    expect(t).not.toContain("他表示");
  });

  it("卡在门槛上：一段话交代卡在哪，不替他编反应", () => {
    const ctx = base({ coLocated: false, hasChannel: false, words: "在吗" });
    const steps = composeBondSteps(ctx, gateBondRequest(ctx));
    expect(steps).toHaveLength(1);
    expect(steps[0].text).toContain("递不过去");
    expect(steps[0].text).not.toContain("沉吟");
  });

  it("句末自带标点时不补第二个句号", () => {
    const t = sceneOf(base({ words: "在吗？" }), { verdict: "accepted", words: "嗯。" });
    expect(t).not.toContain("？」。");
    expect(t).not.toContain("」。");
  });
});

describe("关系请求 · 提示词与解析", () => {
  it("提示词要求他先在后台想清楚、再给结论、必须有原话，narrative 用第二人称", () => {
    const p = buildBondRequestPrompt({ ctx: base({ words: "收我做徒弟" }) });
    expect(p).toContain("你正在扮演");
    expect(p).toContain("先在 thinking 里想清楚");
    expect(p).toContain("必须有一句他的原话");
    expect(p).toContain("accepted|refused|undecided");
    // 这一段是玩家唯一会看到的，必须写明不许写裁判句、不许叫玩家全名
    expect(p).toContain("不要写玩家的姓名");
    expect(p).toContain("不要出现");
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

import { describe, it, expect } from "vitest";
import {
  buildFanficAdopted,
  withOpeningNode,
  customRoleCard,
  FANFIC_PRESENT_KEY,
  FANFIC_DEFAULT_OPENING,
} from "./fanfic-preset";
import { buildSagaPayload } from "./world-setup";

describe("同人预设（诡秘之主 · 2026-12-02）", () => {
  it("只收人设与世界设定，不写原作剧情正文/台词", () => {
    const cards = buildFanficAdopted();
    expect(cards.length).toBeGreaterThanOrEqual(10);
    const all = cards.map((c) => c.content).join("\n");
    // 脉络可以有，但不能是逐章正文与台词
    expect(all).toContain("脉络");
    expect(all).not.toMatch(/第[一二三四五六七八九十\d]+章\s*[\u4e00-\u9fff]{20,}/);
  });

  it("蝴蝶效应法则、地图、序列体系、角色初期位置都在", () => {
    const cards = buildFanficAdopted();
    const contents = cards.map((c) => c.content).join("\n");
    for (const kw of ["蝴蝶效应", "序列9", "廷根", "贝克兰德", "开局位置"]) {
      expect(contents).toContain(kw);
    }
    expect(contents).toContain("剧情脉络是");
    expect(contents).toContain("参照锚点");
  });

  it("开场在场只有 4 位廷根角色；贝克兰德角色标记为不在开场", () => {
    const cards = buildFanficAdopted();
    const present = cards.filter((c) => c.kind === "character" && (c.keys ?? []).includes(FANFIC_PRESENT_KEY));
    expect(present.map((c) => c.title).sort()).toEqual(
      ["克莱恩·莫雷蒂", "邓恩·史密斯", "老尼尔", "莎莉丝特"].sort(),
    );
    const away = cards.filter((c) => c.kind === "character" && !(c.keys ?? []).includes(FANFIC_PRESENT_KEY));
    // 预设扩容后，不在场的人变多（可去遇见），但依然一个都不带开场标记
    expect(away.map((c) => c.title)).toEqual(expect.arrayContaining(["奥黛丽·霍尔", "埃姆林·怀特"]));
    expect(away.length).toBeGreaterThanOrEqual(8);
  });

  it("预设是完整的：时间线、剧情走向、地图、未了之线都在", () => {
    const cards = buildFanficAdopted();
    const titles = cards.map((c) => c.title).join("\n");
    expect(cards.filter((c) => c.title.startsWith("时间线 ·")).length).toBeGreaterThanOrEqual(4);
    expect(titles).toContain("剧情走向");
    expect(titles).toContain("未了之线");
    expect(cards.filter((c) => c.step === "map").length).toBeGreaterThanOrEqual(3);
  });

  it("自定义开局节点覆盖默认锚点，其他卡不动", () => {
    const cards = withOpeningNode("第二卷 · 贝克兰德");
    const anchor = cards.find((c) => c.title.includes("自定义开局节点"));
    expect(anchor?.content).toContain("第二卷 · 贝克兰德");
    expect(cards.find((c) => c.title.includes("蝴蝶效应"))).toBeDefined();
    expect(withOpeningNode("").length).toBe(buildFanficAdopted().length);
    expect(withOpeningNode(FANFIC_DEFAULT_OPENING).length).toBe(buildFanficAdopted().length);
  });

  it("自创角色设定圆满、直接生效", () => {
    const c = customRoleCard("林晓", "序列4半神女王，与克莱恩一并穿越");
    expect(c.kind).toBe("character");
    expect(c.content).toContain("设定圆满");
    expect(c.content).toContain("序列4半神女王");
  });

  it("buildSagaPayload 能直接吃预设：mode=explore、有主角、有脉络、有地图链", () => {
    const payload = buildSagaPayload(withOpeningNode(""), { title: "诡秘之主同人" });
    expect(payload.mode).toBe("explore");
    expect(payload.characters.length).toBeGreaterThanOrEqual(1);
    expect(payload.lore.some((l) => l.content.includes("蝴蝶效应"))).toBe(true);
    expect(payload.outline + payload.synopsis).toContain("脉络");
    expect(payload.geoChain).toBeTruthy();
  });

  it("真机守卫：带中点的全名不被截断（克莱恩·莫雷蒂）", () => {
    const payload = buildSagaPayload(withOpeningNode(""), { title: "诡秘之主同人" });
    const names = payload.characters.map((c) => c.name);
    expect(names).toContain("克莱恩·莫雷蒂");
    expect(names).not.toContain("克莱恩");
  });

  it("蝴蝶效应规则卡必须常驻（category=law → depth 2）", () => {
    const rule = buildFanficAdopted().find((c) => c.title.includes("蝴蝶效应"));
    expect(rule?.category).toBe("law"); // law ∈ BACKBONE_CATEGORIES → depth 2，每轮进 prompt
  });
});

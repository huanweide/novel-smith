import { describe, it, expect } from "vitest";
import { buildFanficAdopted } from "@/core/game/fanfic-preset";
import { FANFIC_GEO_CHAIN, gateOpeningCast, resolveGeoChain } from "./start-game";

describe("同人开演建本口径（真机守卫）", () => {
  it("在场闸门：只让打标记的角色进角色池，其余留世界书", () => {
    const cards = buildFanficAdopted();
    const gated = gateOpeningCast(cards);
    const inPool = gated.filter((c) => c.kind === "character").map((c) => c.title);
    expect(inPool).toEqual(["克莱恩·莫雷蒂", "邓恩·史密斯", "老尼尔", "莎莉丝特"]);
    expect(gated.filter((c) => c.title.includes("奥黛丽"))[0]?.kind).toBe("world");
  });

  it("geoChain 是层级链，不是整段正文", () => {
    expect(FANFIC_GEO_CHAIN.length).toBeLessThan(60);
    expect(FANFIC_GEO_CHAIN).toContain("›");
    expect(FANFIC_GEO_CHAIN).not.toContain("故事主舞台");
  });
});


describe("地图骨架来源", () => {
  it("关掉示例预设不套用诡秘地图链", () => {
    expect(resolveGeoChain(false)).toBeUndefined();
    expect(resolveGeoChain(undefined)).toBe(FANFIC_GEO_CHAIN);
    expect(resolveGeoChain(true)).toBe(FANFIC_GEO_CHAIN);
    expect(resolveGeoChain(false, "大玄王朝 › 京城")).toBe("大玄王朝 › 京城");
  });
});

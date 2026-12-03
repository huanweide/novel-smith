import { describe, it, expect } from "vitest";
import { preserveExistingFields } from "./merge-preserve";

describe("preserveExistingFields", () => {
  it("AI 漏回/写空的性格、关系、背景用旧卡补回", () => {
    const old = {
      background: "他在铁砧巷打了三十年铁，左手有烧伤。".repeat(2),
      personality: { dominant: "沉默", drive: "守住炉子" },
      relationships: [{ targetName: "阿箬", relation: "邻里" }],
      abilities: ["打铁"],
    };
    const out = preserveExistingFields(old, { background: "", personality: {}, relationships: [], abilities: [] });
    expect(out.background).toBe(old.background);
    expect(out.personality).toEqual(old.personality);
    expect(out.relationships).toEqual(old.relationships);
    expect(out.abilities).toEqual(old.abilities);
  });

  it("新合并稿把长背景删成一句空话时，保留旧文并追加新句", () => {
    const old = { background: "沈砚在铁砧巷打了三十年铁，炉边的火从来没有灭过，巷子里的人都听过他的锤声。后来镇水司来封炉，他把黑铁令压在铁砧底下，谁也没再见过那块牌子。" };
    const out = preserveExistingFields(old, { background: "沈砚是个铁匠。" });
    expect(out.background).toContain("三十年铁");
    expect(out.background).toContain("沈砚是个铁匠");
  });

  it("正常新增与改名不被覆盖", () => {
    const old = { background: "旧背景", age: "未知" };
    const out = preserveExistingFields(old, { background: "旧背景\n\n新事件", age: "四十二", name: "沈砚" });
    expect(out.background).toContain("新事件");
    expect(out.age).toBe("四十二");
  });
});

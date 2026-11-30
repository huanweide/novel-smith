import { describe, it, expect } from "vitest";
import { buildLoreTicketText } from "./lore-ticket";

/**
 * 选卡关键词（2026-11-27）。
 *
 * 真机发现的问题：三垣江湖的 12 条世界书**全部 depth=3**（默认值就是 3，作者不会去改）。
 * 严格按"提到才带"= 玩家说「往东走」时，作者写的设定一条都注入不到。
 * 所以票据必须包含当前处境：在哪、身边有谁、身上有什么。
 */
describe("选卡关键词 · 处境必须进票据", () => {
  it("当前地点进票据——玩家说「往东走」也命得中脚下的地方", () => {
    const text = buildLoreTicketText([{ playerAction: "往东走", narrative: "路越走越窄。" }], {
      place: "临江渡",
    });
    expect(text).toContain("临江渡");
  });

  it("身边的人与身上的东西也进票据", () => {
    const text = buildLoreTicketText(
      [
        {
          playerAction: "不作声",
          narrative: "他等着。",
          entities: [{ name: "黄老九" }, { name: "沈观澜" }],
          items: [{ name: "照夜刀" }, { name: "半页名册" }],
        },
      ],
      { place: "临江渡" },
    );
    for (const n of ["临江渡", "黄老九", "沈观澜", "照夜刀", "半页名册"]) {
      expect(text).toContain(n);
    }
  });

  it("处境不截断、正文截尾——处境短且最重要，正文取最新", () => {
    const long = "旧".repeat(2000) + "最新的一句";
    const text = buildLoreTicketText([{ playerAction: "", narrative: long }], {
      place: "断桥",
      recentChars: 200,
    });
    expect(text.startsWith("断桥")).toBe(true);
    expect(text).toContain("最新的一句");
    // 正文部分被截到 200 字以内
    const tail = text.slice(text.indexOf("\n") + 1);
    expect(tail.length).toBeLessThanOrEqual(200);
  });

  it("没地点没实体也不炸，只给正文", () => {
    expect(buildLoreTicketText([], {})).toBe("");
    expect(buildLoreTicketText([{ playerAction: "推门", narrative: "" }], {})).toBe("推门\n");
  });

  it("实体/物品数组里的脏值（空名、重复、非对象）被滤掉", () => {
    const text = buildLoreTicketText(
      [{ entities: [{ name: "黄老九" }, { name: "黄老九" }, { name: "" }, null, "沈观澜"] }],
      {},
    );
    expect(text.match(/黄老九/g)).toHaveLength(1);
    expect(text).toContain("沈观澜");
  });
});

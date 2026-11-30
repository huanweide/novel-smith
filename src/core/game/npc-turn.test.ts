import { describe, it, expect } from "vitest";
import { buildNpcSystemPrompt, parseNpcTurn, pickChapterTitle, trimNpcChapter } from "./npc-turn";

/**
 * 「他的一章」= 与主视角同一条生成管线，只关掉选择（2026-11-27）。
 * 判据：同一个解析器、第三人称、不写主角心理、不设钩子、写完一件事。
 */
describe("npc-turn · 他的一章", () => {
  const base = {
    name: "老陈",
    role: "铁匠",
    place: "西市",
    items: [{ name: "一把新打的短刀", quantity: 1, category: "equipment", source: "", acquiredRound: 1 }],
    pursuit: { what: "把炉上那件东西打完", step: 3, of: 4, since: 1 },
    round: 5,
    playerName: "沈砚",
  };

  it("提示词里带齐他的处境：身份、在哪、身上、办到第几步", () => {
    const s = buildNpcSystemPrompt(base);
    expect(s).toContain("老陈");
    expect(s).toContain("铁匠");
    expect(s).toContain("西市");
    expect(s).toContain("一把新打的短刀");
    expect(s).toContain("第 3 步，共 4 步");
  });

  it("提示词挡住三件最容易犯的错：总结、写主角心理、留钩子", () => {
    const s = buildNpcSystemPrompt(base);
    expect(s).toContain("第三人称");
    // 2026-11-30 换的措辞：原先禁一切心理，现在允许他的具体念头（用户要求），
    // 只禁「旁白的心理总结」——测的还是同一件事：不许用作者口吻替他解释。
    expect(s).toContain("不许写旁白的心理总结");
    expect(s).toContain("不要写沈砚的心理");
    expect(s).toContain("悬念钩子");
    expect(s).toContain("不要编号选项");
  });

  it("手上没事的人：提示词里明说可以只是歇着，不逼他动", () => {
    const s = buildNpcSystemPrompt({ ...base, pursuit: null });
    expect(s).toContain("没有非办不可的事");
  });

  it("走同一个解析器：TITLE 被取出来，正文里不留标记行", () => {
    const raw = [
      "雨是后半夜起的。他把斗笠往下压了压，靠着墙根站。",
      "屋里灯还亮着，有人咳嗽，咳得很轻。",
      "TITLE|刀在雨里",
      "CI|获得|半块干粮|1|老陈",
    ].join("\n");
    const r = parseNpcTurn(raw, "沈砚");
    expect(r.chapterTitle).toBe("刀在雨里");
    expect(r.narrative).toContain("斗笠");
    expect(r.narrative).not.toContain("TITLE|");
    expect(r.itemChanges.length).toBe(1);
    expect(r.itemChanges[0].name).toBe("半块干粮");
  });

  it("模型不给章名：从第一句压一个出来，不要空标题", () => {
    expect(pickChapterTitle("", "他把刀插进水里，试了试刃口。")).toBe("他把刀插进水里");
    expect(pickChapterTitle("TITLE|《还债》", "x")).toBe("还债");
  });

  it("正文超长按段砍，不砍半句", () => {
    const long = Array.from({ length: 30 }, (_, i) => `第${i}段，他做了一件事，然后又做了一件。`).join("\n");
    const out = trimNpcChapter(long, 120);
    expect(out.length).toBeLessThanOrEqual(140);
    expect(out.endsWith("。")).toBe(true);
  });

  it("他这一章里出现的新人：能进卡（不把主角写进去）", () => {
    const raw = ["他推门进去。", "NE|阿棠|角色|巷口卖花的姑娘", "NE|沈砚|角色|主角"].join("\n");
    const r = parseNpcTurn(raw, "沈砚");
    expect(r.newEntities.map((e) => e.name)).toEqual(["阿棠"]);
  });
});

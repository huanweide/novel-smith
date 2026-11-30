import { describe, it, expect } from "vitest";
import { buildWorldPush, type RawTurn } from "./world-simulation";
import { parseGameOutput } from "./game-prompts";

/**
 * maxloop 批次一判别测试（2026-11-15，lens A/D 详单 + Chair 裁决表）
 *
 * 纪律：每条对应批次表编号，改前必红、改后绿；护栏类（改前即绿）显式标注「护栏非门禁」。
 * 夹具与断言依据 PROCESS/maxloop-沉浸感世界推演/ 三份详单的运行时实证。
 */

const mkTurn = (round: number, narrative: string, worldLines?: string[]): RawTurn => ({
  round,
  playerAction: "看了看",
  narrative,
  ...(worldLines ? { worldLines } : {}),
});

describe("B1-3 placeOf 归属地（lens A 唯一 P1）", () => {
  it("① worldLines 里的地名优先于 prior 兜底：东市的事不再挂三更酒馆", () => {
    const v = buildWorldPush({
      turns: [mkTurn(1, "你倚在柜台边喝酒。"), mkTurn(2, "还是那个柜台。", ["东市有人盘下一间铺子"])],
      places: { current: "三更酒馆", known: ["三更酒馆", "东市"] },
    });
    const ev = v.events.find((e) => e.round === 2);
    expect(ev).toBeTruthy();
    expect(ev!.place).toBe("东市");
  });

  it("② narrative 含多个已知地名时归属叙事终点（lastIndexOf），不是已知数组序第一个", () => {
    const v = buildWorldPush({
      turns: [mkTurn(1, "他从东市回到三更酒馆。", ["他到了"])],
      places: { current: "", known: ["东市", "三更酒馆"] },
    });
    expect(v.events[0]?.place ?? "").toBe("三更酒馆");
  });

  it("②b 同位置平局取更长地名：后院的事件不被前缀地名抢占", () => {
    const v = buildWorldPush({
      turns: [mkTurn(1, "夜里。", ["三更酒馆后院里有人翻墙"])],
      places: { current: "三更酒馆", known: ["三更酒馆", "三更酒馆后院"] },
    });
    expect(v.events[0]?.place ?? "").toBe("三更酒馆后院");
  });

  it("③ focus=东市 时该地事件非空（改前空数组 every 恒真造成假绿）", () => {
    const v = buildWorldPush({
      turns: [mkTurn(2, "还是那个柜台。", ["东市有人盘下一间铺子"])],
      places: { current: "三更酒馆", known: ["三更酒馆", "东市"] },
      focusPlace: "东市",
    });
    expect(v.events.length).toBeGreaterThan(0);
    expect(v.events.every((e) => e.place === "东市" || e.scope === "global")).toBe(true);
  });

  it("④ narrative 为 undefined 不抛错（函数自身防御，不靠调用方兜底）", () => {
    expect(() =>
      buildWorldPush({
        turns: [
          { round: 1, playerAction: "看", narrative: undefined as unknown as string, worldLines: ["东市有事"] },
        ],
        places: { current: "", known: ["东市"] },
      })
    ).not.toThrow();
  });
});

describe("B1-7 stage 判定（maxRound 取最大轮次，删死分支）", () => {
  it("turns 乱序（末元素 round=1）时，久未动的线仍按最大轮次判 settled", () => {
    const v = buildWorldPush({
      turns: [
        mkTurn(5, "别处的一天。"),
        mkTurn(1, "a", ["酒馆里事一"]),
        mkTurn(1, "b", ["酒馆里事二"]),
        mkTurn(1, "c", ["酒馆里事三"]),
        mkTurn(1, "d", ["酒馆里事四"]),
      ],
      places: { current: "", known: ["酒馆"] },
    });
    const line = v.threads.find((th) => th.place === "酒馆");
    expect(line).toBeTruthy();
    expect(line!.stage).toBe("settled");
  });
});

describe("B1-8 事件 id 唯一性", () => {
  it("同 round 的两条 turns 事件 id 不撞车", () => {
    const v = buildWorldPush({
      turns: [mkTurn(3, "x。", ["事A"]), mkTurn(3, "y。", ["事B"])],
      places: { current: "", known: [] },
    });
    const ids = v.events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("B1-6 观察点消息过滤（精确归属，非子串误配）", () => {
  it("focus=三更酒馆 不收后院的消息；前厅自己的消息仍在", () => {
    const v = buildWorldPush({
      turns: [
        mkTurn(1, "前厅。", ["酒馆里起了争执"]),
        mkTurn(2, "前厅。", ["酒馆里有人摔了杯子"]),
        mkTurn(3, "前厅。", ["三更酒馆后院里有人翻墙"]),
        mkTurn(4, "前厅。", ["三更酒馆后院里的狗叫了"]),
      ],
      places: { current: "三更酒馆", known: ["三更酒馆", "三更酒馆后院"] },
      peopleByPlace: { "三更酒馆": ["苏绾", "掌柜"], "三更酒馆后院": ["陈伯"] },
      knownPeople: ["苏绾", "掌柜", "陈伯"],
      genre: "xianxia",
      focusPlace: "三更酒馆",
      seed: 7,
    });
    // 夹具有效性守卫：改前焦点过滤会因 to.includes("三更酒馆") 把后院消息误收进来
    const leaked = v.messages.filter((m) => m.text.includes("后院") || (m.to || "").includes("后院"));
    expect(leaked).toHaveLength(0);
    expect(v.messages.some((m) => !m.text.includes("后院"))).toBe(true);
  });
});

describe("B1-5 knownSet 化（护栏非门禁：确定性回归）", () => {
  it("同输入两次投影 toEqual 逐字段全等（补 JSON.stringify 的 undefined/键序盲区）", () => {
    const input = {
      turns: [
        mkTurn(1, "前厅。", ["酒馆里起了争执"]),
        mkTurn(2, "走廊。", ["后院里有人翻墙"], ),
      ],
      places: { current: "三更酒馆", known: ["三更酒馆", "后院"] },
      peopleByPlace: { "三更酒馆": ["苏绾"] },
      knownPeople: ["苏绾"],
      genre: "xianxia" as const,
    };
    expect(buildWorldPush(input)).toEqual(buildWorldPush(input));
  });
});

describe("B1-1 段中记账行轮末清洗（parseGameOutput 行内截断）", () => {
  it("段中误写的 RESULT| 记账凭据在轮末也被清掉，标记前后正文都保留", () => {
    const r = parseGameOutput("他推门进来。RESULT|到手\n「坐下吧。」");
    expect(r.narrative).not.toContain("RESULT|");
    expect(r.narrative).toContain("他推门进来。");
    expect(r.narrative).toContain("「坐下吧。」");
  });

  it("段中误写的 CAUSE| 同样被行内截断", () => {
    const r = parseGameOutput("他把杯子放下。CAUSE|仇怨|赌坊打手|当众翻了他的桌");
    expect(r.narrative).not.toContain("CAUSE|");
    expect(r.narrative).toContain("他把杯子放下。");
  });
});

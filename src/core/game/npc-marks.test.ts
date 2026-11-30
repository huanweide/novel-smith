import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markFromScheme, describeMarkHint, revealMark, normalizeMarks, unseenMarksHere } from "./npc-marks";
import type { NpcAgenda } from "./world-agents";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const scheme = (over: Partial<NpcAgenda> = {}): NpcAgenda => ({
  id: "a1",
  npc: "疤脸汉子",
  kind: "scheme",
  target: "沈砚",
  place: "三更茶楼",
  dueRound: 3,
  status: "done",
  reason: "他兄弟被砍了，这口气咽不下去",
  ...over,
});

/**
 * 图谋兑现（2026-11-27）。
 *
 * 用户原话：「发布悬赏令（静默甚至不出现正文，只是其个人行动，但是结果你在
 * 某某城市某某地区某某势力给你下了通缉令）」「不是"霸天给我下了通缉令"等毫无生气的话语」。
 *
 * 所以这里钉的是两件事：
 *  ① 图谋要**落到世界**（不是标记 done 就没了）；
 *  ② 落到世界的东西**不许写动机**——写画像、写赏格、写翻过去的单子。
 */
describe("markFromScheme：图谋兑现成什么", () => {
  it("目标是玩家 → 悬赏（他要借别人的手）", () => {
    const m = markFromScheme({ agenda: scheme(), playerName: "沈砚", round: 4 });
    expect(m?.kind).toBe("wanted");
    // 世界事实写事，不写"恨"
    expect(m?.text).toContain("放下话");
    expect(m?.text).not.toContain("恨");
    // 告示上不写落款人：玩家不该一眼知道是谁下的
    expect(m?.notice).not.toContain("疤脸汉子");
    expect(m?.notice).toContain("画像");
  });

  it("目标是地名 → 禁入（他用自己的地盘）", () => {
    const m = markFromScheme({
      agenda: scheme({ target: "三更茶楼", place: "" }),
      playerName: "沈砚",
      round: 4,
      places: ["三更茶楼", "临江渡"],
    });
    expect(m?.kind).toBe("ban");
    expect(m?.place).toBe("三更茶楼");
    expect(m?.notice).toContain("不得入内");
  });

  it("理由里有钱味 → 挂账", () => {
    const m = markFromScheme({
      agenda: scheme({ target: "临江渡", place: "临江渡", reason: "他还欠我一笔货钱" }),
      playerName: "沈砚",
      round: 4,
      places: ["临江渡"],
    });
    // target 是地名时优先 ban；这条测的是"没地名却有钱味"的情形
    const m2 = markFromScheme({
      agenda: scheme({ target: "", place: "临江渡", reason: "他还欠我一笔货钱" }),
      playerName: "沈砚",
      round: 4,
      places: ["临江渡"],
    });
    expect(m?.kind).toBe("ban");
    expect(m2?.kind).toBe("debt");
    expect(m2?.notice).toContain("单子");
  });

  it("不是图谋就不落标记（约见/送礼不该变成通缉令）", () => {
    expect(markFromScheme({ agenda: scheme({ kind: "meet" }), playerName: "沈砚", round: 4 })).toBeNull();
  });

  it("同一人同一地同一类只挂一次（否则告示墙天天换新）", () => {
    const first = markFromScheme({ agenda: scheme(), playerName: "沈砚", round: 4 });
    const again = markFromScheme({
      agenda: scheme(),
      playerName: "沈砚",
      round: 9,
      existing: first ? [first] : [],
    });
    expect(first).toBeTruthy();
    expect(again).toBeNull();
  });
});

describe("感知门：只给环境异常，不给结论", () => {
  const m = markFromScheme({ agenda: scheme(), playerName: "沈砚", round: 4 })!;

  it("人在当地 → 只看到「告示墙围了几个人」", () => {
    const hint = describeMarkHint(m, { place: "三更茶楼" });
    expect(hint).toContain("告示墙");
    expect(hint).not.toContain("通缉");
    expect(hint).not.toContain("赏格");
    expect(hint).not.toContain("疤脸");
  });

  it("人在别处 → 一个字的提示都不给（远方的事看不见）", () => {
    expect(describeMarkHint(m, { place: "临江渡" })).toBe("");
  });

  it("已经看过 → 不再重复（不刷屏）", () => {
    const seen = revealMark(m).mark;
    expect(describeMarkHint(seen, { place: "三更茶楼" })).toBe("");
  });

  it("去看才给告示原文，并记成已见", () => {
    const r = revealMark(m);
    expect(r.text).toContain("画像");
    expect(r.mark.seen).toBe(true);
  });
});

describe("unseenMarksHere / normalizeMarks", () => {
  const m = markFromScheme({ agenda: scheme(), playerName: "沈砚", round: 4 })!;

  it("只挑本地且没看过的", () => {
    expect(unseenMarksHere([m], "三更茶楼")).toHaveLength(1);
    expect(unseenMarksHere([m], "临江渡")).toHaveLength(0);
    expect(unseenMarksHere([{ ...m, seen: true }], "三更茶楼")).toHaveLength(0);
  });

  it("脏数据一律丢掉，不猜", () => {
    const got = normalizeMarks([
      null,
      { kind: "wanted" },           // 缺 id/by/target
      { id: "x", kind: "乱写", by: "a", target: "b" },
      { id: "y", kind: "ban", by: "疤脸汉子", target: "沈砚", place: "三更茶楼", text: "t", notice: "n", amount: 0, since: 2 },
    ]);
    expect(got).toHaveLength(1);
    expect(got[0].kind).toBe("ban");
  });
});

describe("接线：图谋不再「标记 done 就没了」", () => {
  it("议程推进接口会把 scheme 兑现成标记并落库", () => {
    const route = read("src/app/api/game/world/thread/route.ts");
    expect(route).toContain("markFromScheme({");
    expect(route).toContain('a.kind === "scheme"');
    expect(route).toContain("worldMarks");
  });

  it("引擎组 prompt 时把「告示墙」当可观察事实喂进去，并禁止写成结论", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("describeMarkHint");
    expect(engine).toContain("【可观察事实｜只许这样写】");
    expect(engine).toContain("不许写");
  });
});

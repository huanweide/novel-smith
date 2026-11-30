import { describe, expect, it } from "vitest";
import { canMail, roundsLeft, sendLetter, tickLetters, travelRounds } from "./world-mail";

describe("travelRounds：脚程换算", () => {
  it("同城/隔壁下一轮就到（不让人等）", () => {
    expect(travelRounds(0)).toBe(1);
    expect(travelRounds(1)).toBe(1);
  });

  it("跨域每多一段多一轮", () => {
    expect(travelRounds(2)).toBe(2);
    expect(travelRounds(5)).toBe(5);
  });

  it("上限 12 轮——走十几轮还没到的信，读起来就像丢了", () => {
    expect(travelRounds(40)).toBe(12);
  });

  it("非法输入按 1 段算，不返回 NaN", () => {
    expect(travelRounds(Number.NaN)).toBe(1);
    expect(travelRounds(-5)).toBe(1);
  });
});

describe("canMail：唯一拦的是「不知道他在哪」", () => {
  it("知道地址就能寄", () => {
    expect(canMail({ knownAddress: true }).ok).toBe(true);
  });

  it("不知道地址时给的办法是「打听」或「等他自己露面」，不是「等回信」", () => {
    const g = canMail({ knownAddress: false });
    expect(g.ok).toBe(false);
    expect(g.reason).toContain("不知道他在哪");
  });
});

describe("sendLetter：单向、不阻塞", () => {
  it("寄出即在路上，玩家这一轮就结束了", () => {
    const { letter } = sendLetter({ from: "沈观澜", to: "裴钧", text: "旧事一笔勾销。", round: 10, distance: 2 });
    expect(letter.status).toBe("in_transit");
    expect(letter.sentRound).toBe(10);
    expect(letter.arriveRound).toBe(12);
  });

  it("回执是一句陈述，里面不许出现「等待」", () => {
    const { note } = sendLetter({ from: "甲", to: "乙", text: "在吗", round: 3, distance: 1 });
    expect(note).toContain("不用等");
    expect(note).not.toContain("等待");
    expect(note).not.toContain("等待中");
  });

  it("知道寄往哪里时说出来（玩家能对上地图）", () => {
    const { note } = sendLetter({ from: "甲", to: "乙", text: "在吗", round: 3, distance: 1, toPlace: "临江渡" });
    expect(note).toContain("临江渡");
  });

  it("信的内容截到 600 字，不把整段正文塞进去", () => {
    const { letter } = sendLetter({ from: "甲", to: "乙", text: "字".repeat(2000), round: 1 });
    expect(letter.text.length).toBe(600);
  });
});

describe("tickLetters：到达是世界的事，不是玩家在等", () => {
  const a = sendLetter({ from: "甲", to: "乙", text: "一", round: 1, distance: 1 }).letter; // 2 轮到
  const b = sendLetter({ from: "甲", to: "丙", text: "二", round: 1, distance: 4 }).letter; // 5 轮到

  it("没到期的一封都不动", () => {
    const r = tickLetters([a, b], 1);
    expect(r.arrived).toHaveLength(0);
    expect(r.still).toHaveLength(2);
  });

  it("到期的那封标记 arrived，其余原样留在路上", () => {
    const r = tickLetters([a, b], 2);
    expect(r.arrived.map((l) => l.text)).toEqual(["一"]);
    expect(r.arrived[0].status).toBe("arrived");
    expect(r.still.map((l) => l.text)).toEqual(["二"]);
  });

  it("已经到过的不会重复触发", () => {
    const first = tickLetters([a], 2);
    const again = tickLetters(first.arrived, 3);
    expect(again.arrived).toHaveLength(0);
  });

  it("还要几轮只是显示用", () => {
    expect(roundsLeft(b, 1)).toBe(4);
    expect(roundsLeft(a, 2)).toBe(0);
  });
});

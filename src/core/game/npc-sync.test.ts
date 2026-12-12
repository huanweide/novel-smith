import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { buildNpcSystemPrompt, parseNpcTurn, squeezeForNpc } from "./npc-turn";

/**
 * NPC 与玩家「语义同等权重」的接线守卫（2026-11-30）。
 *
 * 用户口径：
 *   「时间线等同，先玩家再 npc 生成……玩家正文生成完，信息为玩家去了虞城并且该 npc
 *    跟着，那么 npc 视角他不能不记得或者没发生，可以是去之前、去之后的发生，
 *    不必强行复杂判断。事件同步，交互同步，变化同步。」
 *
 * 这里钉四件事：
 *   ① 玩家这一轮的正文，必须原样进他的系统提示词（不是摘要，不许压成「出了趟门」）；
 *   ② 提示词必须写明「不许矛盾、不许失忆」，并允许动身前夕 / 抵达之后；
 *   ③ 不给他这段时，提示词不许凭空出现这一节（向后兼容，别把空章写成有背景）；
 *   ④ 他这一章里的 BEAT| 不许漏进正文（原先是丢弃表漏项，读者会看到裸标记）。
 */

const engine = readFileSync(join(__dirname, "game-engine.ts"), "utf8");

function prompt(over: Partial<Parameters<typeof buildNpcSystemPrompt>[0]> = {}) {
  return buildNpcSystemPrompt({
    name: "沈观澜",
    role: "绣衣司校尉",
    place: "临江渡",
    round: 7,
    playerName: "林舟",
    ...over,
  });
}

describe("NPC 不失忆：玩家这一轮的事必须摊在他眼前", () => {
  it("玩家正文原样进提示词，地名不许被摘要吃掉", () => {
    const playerTurn =
      "你带着沈观澜出了临江渡的渡口，一路向北。第三日傍晚到了虞城，城门已闭，只好在城外破庙落脚。";
    const p = prompt({ justHappened: playerTurn });
    expect(p).toContain("这一轮刚发生的事");
    expect(p).toContain("虞城");
    expect(p).toContain("破庙");
  });

  it("写明「不许矛盾、也不许失忆」，并允许动身前夕 / 抵达之后", () => {
    const p = prompt({ justHappened: "玩家去了虞城，沈观澜跟着。" });
    expect(p).toContain("不许矛盾");
    expect(p).toContain("失忆");
    expect(p).toContain("动身之前或之后");
    // 反例必须点出来：他不能写自己还留在原地
    expect(p).toContain("临江渡喝茶");
  });

  it("不给他这段时，不许凭空出现这一节（否则空章会被写成有背景）", () => {
    const p = prompt();
    expect(p).not.toContain("这一轮刚发生的事");
  });

  it("截断是头尾都留，不是只砍尾巴", () => {
    const long = `${"甲".repeat(600)}${"乙".repeat(600)}`;
    const cut = squeezeForNpc(long, 200);
    expect(cut.length).toBeLessThanOrEqual(204);
    expect(cut.startsWith("甲")).toBe(true);
    expect(cut.endsWith("乙")).toBe(true);
    expect(cut).toContain("……");
  });
});

describe("NPC 的主观：可以写念头，不许写旁白总结", () => {
  it("允许写他的判断与盘算", () => {
    const p = prompt();
    expect(p).toContain("可以写他的念头与盘算");
    expect(p).toContain("这人不像来买药的");
  });

  it("仍然禁止「他感到 / 他意识到 / 因为他是个……的人」", () => {
    const p = prompt();
    expect(p).toContain("不许写旁白的心理总结");
    expect(p).toContain("「他感到不安」");
    expect(p).toContain("因为他是个多疑的人");
  });
});

describe("BEAT 不透支正文", () => {
  it("他这一章的 BEAT| 被认下来，且不进正文", () => {
    const raw = [
      "他把刀裹进油布，塞进包袱最底下。",
      "BEAT|埋了刀，改口称自己姓陈",
      "TITLE|刀在雨里",
    ].join("\n");
    const r = parseNpcTurn(raw, "林舟");
    expect(r.narrative).not.toContain("BEAT");
    expect(r.narrative).not.toContain("埋了刀，改口称自己姓陈");
    expect(r.beat).toBe("埋了刀，改口称自己姓陈");
  });

  it("没写 BEAT 时不给空串以外的值（不编）", () => {
    const r = parseNpcTurn("他推门出去，雨还没停。", "林舟");
    expect(r.beat).toBeUndefined();
  });
});

describe("接线守卫：主流程真的把两件事接上了", () => {
  it("调用他写章时传了玩家正文（先玩家再 NPC）", () => {
    expect(engine).toContain("playerTurnText: knowsThisTurn(c.name, sheetsMap[c.name])");
  });

  it("感知门不反：他不知道的事，既不进记忆也不进提示词", () => {
    // 一律同步＝全知，下一章他会说出自己不该知道的事
    expect(engine).toContain("if (!knowsThisTurn(who, s)) continue;");
    expect(engine).toContain("const knowsThisTurn = (who: string, sheet: any): boolean => {");
  });

  it("所有活着的、且知情的人都会记下这一轮", () => {
    expect(engine).toContain("const turnRecord = {");
    expect(engine).toContain("s.witnessed = [...arr, turnRecord].slice(-4)");
    expect(engine).toContain("if (witnessedAdded) sheetsDirty = true;");
  });

  it("他写章时读得回自己记得的事（只取最近两条）", () => {
    expect(engine).toContain("sheet.witnessed.slice(-2)");
  });
});

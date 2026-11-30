import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 门厅（/gamesaga）的两条硬规矩（2026-11-27 晚，用户两次纠正后定的）。
 *
 * 用户原话：
 *   「进入游戏模式前的感觉不够，其重要性趣味性玩法凸显，游戏模式的宗旨不能变，
 *     要自由、变化、随意，不是你说的记住，记住是底层」
 *   「开场也要设定，不能随意进去，之前的讨论模式」
 *
 * 两句合起来是一条边界：**门口先给感觉，进去前必须过设定的闸**。
 * 这两条都被我自己破坏过一次（v3.1 把设定摆主位当表单；v3.2 反过来加了一句话直开），
 * 所以钉成断言，别再摆。
 */
describe("门厅 · 开场必须有设定（不能一句话直进）", () => {
  const gate = read("src/app/gamesaga/page.tsx");

  it("设定器是唯一的新世界入口，且按钮在页面上真的存在", () => {
    expect(gate).toContain('href="/gamesaga/setup"');
    expect(gate).toContain("开始设定世界");
  });

  it("不再有一句话直接开局的输入框 / 请求", () => {
    expect(gate).not.toContain("world-sentence");
    expect(gate).not.toContain('mode: "fresh"');
    expect(gate).not.toContain("startWorld");
    expect(gate).not.toContain("EMPTY_WORLD");
  });

  it("九项从正本读，不在页面里抄第二份", () => {
    expect(gate).toContain(
      'import { WORLD_SETUP_LABELS, WORLD_SETUP_STEPS } from "@/core/game/world-setup"'
    );
    expect(gate).toContain("WORLD_SETUP_STEPS.filter((s) => s !== \"free_talk\")");
    // 抄一份硬编码清单的写法：九个中文字面量连着出现
    expect(gate).not.toContain("世界基调\", \"世界规则\"");
  });

  it("门口写的门槛与 setupReadiness 对得上（3 条 + 世界 + 已发生的事）", () => {
    const setup = read("src/core/game/world-setup.ts");
    expect(setup).toContain("ready: list.length >= 3 && hasWorld && hasStory");
    // 2026-11-27 走查改过措辞：原来「至少收下 3 条」挂在「开始设定世界」旁边，
    // 玩家会以为"要收满 3 条才能点这个按钮"。现在说清是"进去之后才卡"。
    expect(gate).toContain("聊出 3 条");
    expect(gate).toContain("一条是这个世界");
    expect(gate).toContain("一条是已经发生过的事");
  });
});

describe("门厅 · 先给感觉，宗旨是自由/变化/随意", () => {
  const gate = read("src/app/gamesaga/page.tsx");

  it("三条宗旨齐全，且不把「记住」当卖点", () => {
    expect(gate).toContain('k: "自由"');
    expect(gate).toContain('k: "变化"');
    expect(gate).toContain('k: "随意"');
    // 「记住」只能作为随意/随时的兑现出现，不能单独成一个卖点条目
    expect(gate).not.toContain('k: "记住"');
    expect(gate).not.toContain("记住你");
  });

  it("有一处实景样例：正文 + 汉字序号选项 + 自己写", () => {
    expect(gate).toContain("进去之后是这样");
    expect(gate).toContain("function SampleProse()");
    expect(gate).toContain('"一二三四"[i]');
    expect(gate).toContain("也可以不选，自己写");
  });

  it("样例里的名字带类型分色（人/地/物三套 class）", () => {
    expect(gate).toContain("game-hotspot-character");
    expect(gate).toContain("game-hotspot-place");
    expect(gate).toContain("game-hotspot-item");
  });

  it("门头不再卖「不会把你扔进陌生地方」那套稳的承诺", () => {
    expect(gate).not.toContain("不会凭空把你扔进一个陌生地方");
    expect(gate).not.toContain("先把世界立住——规则、势力");
  });
});

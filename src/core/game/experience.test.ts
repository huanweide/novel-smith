/**
 * 个人经历（2026-11-30 深夜，用户令）。
 *
 * 用户四条要求，逐条钉住：
 *   ① 按人设自己总结（提示词得带人设，不然写出来谁都是一个腔）
 *   ② 有日记效果但不要太长（60–100 字、第一人称）
 *   ③ 小事情不记（NOTHING 是个合法答案）
 *   ④ 明确是谁的经历（注入时抬头带名字）
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  buildExperiencePrompt,
  parseExperiences,
  appendExperience,
  experienceLines,
  pickExperiences,
  EXPERIENCE_KEEP,
  EXPERIENCE_MAX,
} from "./experience";

const people = [
  {
    name: "老黄",
    persona: "配角；临江渡的老船家；认命、护着熟人",
    seen: ["你蹲在渡口边，把裹着旧布的锈铁条翻了个面。"],
  },
  { name: "沈观澜", persona: "主角，玩家扮演", seen: ["你走进衙门后堂。"] },
];

describe("生成提示词：人设、长度、小事不记", () => {
  const p = buildExperiencePrompt({ chapterIndex: 1, chapterTitle: "第一章", content: "正文".repeat(800), people });

  it("人设原样进去（不然写出来谁都是一个腔）", () => {
    expect(p).toContain("临江渡的老船家");
    expect(p).toContain("认命、护着熟人");
  });

  it("第一人称 + 60–100 字 + 像日记", () => {
    expect(p).toContain("第一人称");
    expect(p).toContain("60–100 字");
    expect(p).toContain("日记");
  });

  it("小事情不记是合法答案（NOTHING 而不是凑一句「今日无事」）", () => {
    expect(p).toContain("NOTHING");
    expect(p).toContain("小事不记");
  });

  it("不许复述情节（那是章纲的活）", () => {
    expect(p).toContain("不许复述情节");
  });

  it("正文只截前 2500 字（成本闸）", () => {
    const long = "字".repeat(4000);
    const lp = buildExperiencePrompt({ chapterIndex: 1, chapterTitle: "x", content: long, people });
    expect(lp.length).toBeLessThan(2500 + 1200);
  });

  it("没人就不生成", () => {
    expect(buildExperiencePrompt({ chapterIndex: 1, chapterTitle: "x", content: "y", people: [] })).toBe("");
  });
});

describe("解析：认格式，也认「不值得记」", () => {
  it("正常三行都收", () => {
    const r = parseExperiences(
      ["EX|老黄|那根铁条我搁船尾三年了，锈成那样，偏他一来就要买。这年头，多看一眼都惹祸。",
       "EX|沈观澜|二十文买一根锈铁条，我信一半。可镇武司追到渡口来问，这世上没那么巧的事。"].join("\n"),
      ["老黄", "沈观澜"]
    );
    expect(Object.keys(r.recorded)).toHaveLength(2);
    expect(r.recorded["老黄"]).toContain("多看一眼都惹祸");
  });

  it("NOTHING 不记——但要说清为什么不记", () => {
    const r = parseExperiences("EX|老黄|NOTHING", ["老黄"]);
    expect(r.recorded["老黄"]).toBeUndefined();
    expect(r.dropped["老黄"]).toContain("没什么");
  });

  it("模型自己加的人不收（没有角色卡，记下来也无处安放）", () => {
    const r = parseExperiences("EX|路过的货郎|我看了他一眼，觉得这人不像好人。", ["老黄"]);
    expect(Object.keys(r.recorded)).toHaveLength(0);
    expect(r.dropped["路过的货郎"]).toContain("不认识");
  });

  it("太短的不要（「嗯。」不是经历）", () => {
    const r = parseExperiences("EX|老黄|嗯。", ["老黄"]);
    expect(r.recorded["老黄"]).toBeUndefined();
    expect(r.dropped["老黄"]).toBe("太短");
  });

  it("太长的截断，不许撑成第二份章纲", () => {
    const r = parseExperiences(`EX|老黄|${"很长".repeat(200)}`, ["老黄"]);
    expect(r.recorded["老黄"].length).toBeLessThanOrEqual(EXPERIENCE_MAX);
  });

  it("没有 EX 行就什么都不收", () => {
    const r = parseExperiences("这一章发生了很多事。", ["老黄"]);
    expect(Object.keys(r.recorded)).toHaveLength(0);
  });
});

describe("挂到角色卡上", () => {
  it("同一章同一轮不重复记（重试/重放会再来一次）", () => {
    const a = appendExperience({ name: "老黄" }, { round: 7, chapter: 1, text: "第一条经历，够长了吧。" });
    const b = appendExperience(a, { round: 7, chapter: 1, text: "重复触发又写了一遍。" });
    expect(b.experiences).toHaveLength(1);
  });

  it("保留最近 N 条（页面翻得完）", () => {
    let sheet: any = { name: "老黄" };
    for (let i = 1; i <= EXPERIENCE_KEEP + 5; i++) {
      sheet = appendExperience(sheet, { round: i, chapter: Math.ceil(i / 3), text: `第 ${i} 条经历。` });
    }
    expect(sheet.experiences).toHaveLength(EXPERIENCE_KEEP);
    expect(sheet.experiences[sheet.experiences.length - 1].text).toContain(`${EXPERIENCE_KEEP + 5}`);
  });

  it("不改入参（纯函数）", () => {
    const orig = { name: "老黄" };
    appendExperience(orig, { round: 1, chapter: 1, text: "一条够长的经历。" });
    expect((orig as any).experiences).toBeUndefined();
  });
});

describe("注入：明确是谁的经历", () => {
  const sheet = {
    experiences: [
      { round: 3, chapter: 1, text: "我把他送到渡口，心里发沉。" },
      { round: 7, chapter: 1, text: "那皂衣汉子来查铁条，我差点没绷住。" },
    ],
  };

  it("抬头必须带名字（不然模型不知道这是谁记的）", () => {
    const lines = experienceLines("老黄", sheet, 2);
    expect(lines[0]).toContain("老黄");
    expect(lines[1]).toContain("老黄");
  });

  it("只给几条（抬头不算条目）", () => {
    // 第一行是抬头（说明这是「他的看法」），条目从第二行起
    expect(experienceLines("老黄", sheet, 1).slice(1)).toHaveLength(1);
    expect(experienceLines("老黄", sheet, 2).slice(1)).toHaveLength(2);
  });

  it("没有经历就返回空数组（不许编）", () => {
    expect(experienceLines("老黄", {})).toEqual([]);
  });
});

/** 接线守卫：写完要有人读，否则又是「函数写好了没人调」 */
describe("接线：经历要真写、真读", () => {
  const engine = readFileSync(join(__dirname, "./game-engine.ts"), "utf8");
  const view = readFileSync(join(__dirname, "../../components/game/saga/CharacterSheetView.tsx"), "utf8");

  it("章收束后会写经历（且不阻塞玩家）", () => {
    expect(engine).toContain("void writeChapterExperiences(session.sagaChapterId!)");
  });

  it("NPC 生章时会读他自己的经历", () => {
    expect(engine).toContain("experienceLines(name, sheet, 2, {");
  });

  /**
   * 2026-11-30 晚抓到：`playerExpSection` 声明了、模板占了位、替换函数也读了，
   * 唯独引擎从来没给它赋过值——可选字段不会让 tsc 报错，于是「玩家自己的经历
   * 进主提示词」从上线起一直是空串。这条守卫钉的就是那一行赋值。
   */
  it("玩家侧的经历真的赋值了（曾经只有占位没有赋值）", () => {
    expect(engine).toContain("playerExpSection: (() => {");
    expect(engine).toContain("experienceLines(who, sheet, 3, {");
  });

  it("空壳卡要补 name（主角常没有角色卡，缺了前端就不知道这是谁）", () => {
    expect(engine).toContain("if (!sheet.name) sheet.name = name;");
  });

  it("角色卡有「经历」页签（端到端看得见）", () => {
    expect(view).toContain('label: "经历"');
    expect(view).toContain("zm-exp-text");
  });
});

/**
 * 挑哪几条（2026-11-30 晚）。
 *
 * 起因：经历能攒到 20 条。按时间取最近三条，他此刻站在临江渡、面前是老黄，
 * 拿到的可能是别处三条旧账——真正要顺着说的那条（十章前记的「老黄躲刀」）被挤掉。
 */
describe("挑经历：相关的优先，最近一条兜底", () => {
  const many = {
    experiences: [
      { round: 2, chapter: 1, text: "我在虞城替人跑了一趟腿，累得慌。" },
      { round: 5, chapter: 2, text: "老黄两次躲开刀的事，我知道他在瞒什么。" },
      { round: 9, chapter: 3, text: "客栈的账房多算了我三文钱。" },
      { round: 14, chapter: 4, text: "城门口的巡丁换了新人，脸生。" },
      { round: 18, chapter: 5, text: "我把刀埋在城西的枯井里。" },
    ],
  };

  it("提到名字的那条会被捞出来，哪怕它在中间", () => {
    const picked = pickExperiences(many, { relevantTo: ["老黄"], limit: 2 });
    expect(picked.map((e) => e.text)).toContain("老黄两次躲开刀的事，我知道他在瞒什么。");
  });

  it("最近一条永远在（接续全靠它，不许被相关的挤掉）", () => {
    const picked = pickExperiences(many, { relevantTo: ["老黄"], limit: 2 });
    expect(picked[picked.length - 1].text).toBe("我把刀埋在城西的枯井里。");
  });

  it("没有相关词就取最近的几条", () => {
    const picked = pickExperiences(many, { limit: 2 });
    expect(picked.map((e) => e.chapter)).toEqual([4, 5]);
  });

  it("单字名字不当检索键（太容易撞）", () => {
    const picked = pickExperiences(many, { relevantTo: ["刀"], limit: 2 });
    expect(picked.map((e) => e.chapter)).toEqual([4, 5]);
  });

  it("条数不够时全给，不重复", () => {
    const few = { experiences: many.experiences.slice(0, 2) };
    expect(pickExperiences(few, { limit: 5 })).toHaveLength(2);
  });

  it("没有经历就是空", () => {
    expect(pickExperiences({}, { limit: 3 })).toEqual([]);
  });
});

/**
 * 经历是主观记录，不是事实（2026-11-30 晚）。
 *
 * 真机里沈观澜记的是：「老黄说三年了，镇武司却说是昨夜里丢的。时间对不上，
 * 要么老黄撒谎，要么那皂衣汉子在诈我。」
 * 这是**他没想到底**的判断。原样注进去而不加限定，下一轮模型就会写成
 * 「老黄撒了谎」——一个没人证实过的猜测，被升格成了世界的定论。
 */
describe("经历只是他的看法，抬头上必须写清", () => {
  const sheet = {
    experiences: [{ round: 7, chapter: 1, text: "要么老黄撒谎，要么那皂衣汉子在诈我。" }],
  };

  it("NPC 侧：写明是他的看法、可能想偏、事实不以此为准", () => {
    const head = experienceLines("沈观澜", sheet, 2, { voice: "npc" })[0];
    expect(head).toContain("他的看法");
    expect(head).toContain("可能记错");
    expect(head).toContain("事实不以此为准");
  });

  it("玩家侧：写明是判断不是事实，可以照它行事", () => {
    const head = experienceLines("沈观澜", sheet, 2, { voice: "player" })[0];
    expect(head).toContain("不是已经证实的事实");
    expect(head).toContain("可以照它行事");
  });

  it("默认就是 NPC 口气（不给 voice 也不许当事实灌）", () => {
    expect(experienceLines("沈观澜", sheet)[0]).toContain("他的看法");
  });
});

/**
 * 长期记忆只保留模型写的（2026-11-30 用户令「只保留 LLM 的」）。
 *
 * 原来人物卡编辑里有一个可手改的 textarea 写 `memory`，而经历是另一套；
 * 页面上「他自己说的」和「他自己的记」并排，谁为准说不清。
 * 现在 `memory` 只由模型写，编辑面板只读展示。
 */
describe("长期记忆：不许手改", () => {
  const panel = readFileSync(join(__dirname, "../../components/game/saga/CharacterSheetPanel.tsx"), "utf8");

  it("编辑面板里不再有改 memory 的输入框", () => {
    expect(panel).not.toContain("onChange={(e) => set({ memory: e.target.value })}");
  });

  it("仍然展示（只读），并且说明是模型写的", () => {
    expect(panel).toContain("不可手改");
    expect(panel).toContain("form.memory ||");
  });
});

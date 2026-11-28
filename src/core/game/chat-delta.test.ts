/**
 * 尾巴抽取 / 约定账 / 听闻录 判别测试（2026-11-23 P1）
 *
 * 判据（这四条任何一条破了，P1 就等于没做）：
 *   ① **玩家看不见尾巴**：流式阶段标记之后一个字符都不许吐；
 *   ② **只改主观态**：模型写 `status:"神"` 进不来（schema 里没有这个键）；
 *   ③ **假分量必丢**："他觉得你很特别"没有可观测后果 → rejected；
 *   ④ **落地即可观测**：约定会到期、失信会掉好感、提到的人日后能被追问。
 */
import { describe, it, expect } from "vitest";
import {
  activeMood,
  applyChatDelta,
  buildDeltaExtractPrompt,
  buildDeltaInstruction,
  createDeltaStripper,
  DELTA_MARKER,
  normalizeMoods,
  parseChatDelta,
  parseDeltaObject,
  setMood,
  stripTrailingPartialMarker,
  MOOD_DECAY_ROUNDS,
} from "./chat-delta";
import {
  checkPromises,
  describePromise,
  makePromise,
  normalizePromises,
  promisesWith,
  PROMISE_DEFAULT_ROUNDS,
  PROMISE_GRACE_ROUNDS,
  renderPromisesForPrompt,
} from "./world-promise";
import {
  cardsFromHeard,
  heardBy,
  heardToDraft,
  normalizeHeard,
  noteMention,
  PROMOTE_AT,
  promotableHeard,
  readyForCard,
  renderHeardForPrompt,
} from "./world-heard";

const base = {
  speaker: "陈伯",
  viewer: "林舟",
  round: 11,
  place: "渡口",
  seed: 7,
};

describe("parseChatDelta —— 台词与增量分开", () => {
  it("标记之前是台词，之后是 JSON", () => {
    const r = parseChatDelta('算上我，四个。\n<<DELTA>>{"mood":"提防","toward":-3}');
    expect(r.text).toBe("算上我，四个。");
    expect(r.delta).toMatchObject({ mood: "提防", toward: -3 });
    expect(r.error).toBeUndefined();
  });

  it("没有标记 = 纯台词（老提示词/模型没照做，不算错）", () => {
    const r = parseChatDelta("嗯。");
    expect(r.text).toBe("嗯。");
    expect(r.delta).toBeNull();
  });

  it("标记大小写不敏感 + 容忍 ```json 围栏", () => {
    const r = parseChatDelta('在。\n<<delta>>\n```json\n{"mood":"松了"}\n```');
    expect(r.text).toBe("在。");
    expect(r.delta).toEqual({ mood: "松了" });
  });

  it("标记带空格 / 方括号 / 全角括号都认（只认一种会静默失效）", () => {
    for (const mk of ["<< DELTA >>", "<DELTA>", "【DELTA】", "【 delta 】"]) {
      const r = parseChatDelta(`在。\n${mk}{"mood":"烦"}`);
      expect(r.delta, mk).toEqual({ mood: "烦" });
      expect(r.text).toBe("在。");
    }
  });

  it("模型写 `+2`（非法 JSON）也修得回来", () => {
    const r = parseChatDelta('嗯。\n<<DELTA>>{"mood":"松了","toward":+2,}');
    expect(r.delta).toMatchObject({ mood: "松了", toward: 2 });
  });

  it("尾巴坏了 → 台词保留，增量当没有（抽取失败不许影响聊天）", () => {
    const r = parseChatDelta("在。\n<<DELTA>>{mood:提防}");
    expect(r.text).toBe("在。");
    expect(r.delta).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it("模型被截断留下的半个标记要去掉", () => {
    expect(stripTrailingPartialMarker("在。\n<<DEL").trim()).toBe("在。");
    expect(stripTrailingPartialMarker("在。 <<")).toBe("在。 <<"); // 太短不当标记
  });
});

describe("createDeltaStripper —— 流式里不泄漏 JSON", () => {
  it("逐字喂也不会吐出标记或 JSON", () => {
    const s = createDeltaStripper();
    const full = '算上我，四个。\n<<DELTA>>{"mood":"提防但有一丝指望"}';
    let shown = "";
    for (const ch of full) shown += s.push(ch);
    shown += s.flush();
    expect(shown).toBe("算上我，四个。\n");
    expect(shown).not.toContain("{");
    expect(shown).not.toContain("DELTA");
  });

  it("标记跨 chunk 切开也拦得住", () => {
    const s = createDeltaStripper();
    let shown = "";
    shown += s.push("好。\n<<DE");
    shown += s.push("LTA>>");
    shown += s.push('{"mood":"烦"}');
    shown += s.flush();
    expect(shown).toBe("好。\n");
  });

  it("`<< DELTA >>` 这种带空格的写法也拦得住", () => {
    const s = createDeltaStripper();
    let shown = "";
    shown += s.push("好。\n<< DEL");
    shown += s.push("TA >>");
    shown += s.push('{"mood":"烦"}');
    shown += s.flush();
    expect(shown).toBe("好。\n");
  });

  it("封口之后再来什么都不吐", () => {
    const s = createDeltaStripper();
    s.push(`${DELTA_MARKER}{}`);
    expect(s.push("还想说一句")).toBe("");
    expect(s.flush()).toBe("");
    expect(s.sealed).toBe(true);
  });
});

describe("applyChatDelta —— 白名单与假分量", () => {
  it("心情落地，且过几轮自动淡掉", () => {
    const r = applyChatDelta({ ...base, delta: { mood: "烦躁" } });
    expect(r.applied).toContain("mood:烦躁");
    expect(activeMood(r.moods, "陈伯", 11)).toBe("烦躁");
    expect(activeMood(r.moods, "陈伯", 11 + MOOD_DECAY_ROUNDS)).toBe("烦躁");
    expect(activeMood(r.moods, "陈伯", 12 + MOOD_DECAY_ROUNDS)).toBe("");
  });

  it("情绪写成一句话 → 丢（要一个词，不要文学描写）", () => {
    const r = applyChatDelta({ ...base, delta: { mood: "他有点烦躁，但没说出来" } });
    expect(r.applied).toEqual([]);
    expect(r.rejected[0].item).toBe("mood");
  });

  it("好感单次夹在 ±10", () => {
    const r = applyChatDelta({ ...base, delta: { toward: 99 } });
    expect(r.toward).toBe(10);
    const n = applyChatDelta({ ...base, delta: { toward: -99 } });
    expect(n.toward).toBe(-10);
  });

  it("好感写 0 → 丢（没变化就不用写）", () => {
    const r = applyChatDelta({ ...base, delta: { toward: 0 } });
    expect(r.toward).toBe(0);
    expect(r.rejected[0].reason).toContain("没有变化");
  });

  it("想改身份/修为/生死 → schema 里没有这个键，一律 rejected", () => {
    const r = applyChatDelta({
      ...base,
      delta: { status: "神", power: 999, alive: false, itemOwner: "林舟" },
    });
    expect(r.applied).toEqual([]);
    expect(r.rejected.map((x) => x.item).sort()).toEqual(["alive", "itemOwner", "power", "status"]);
    expect(r.events).toEqual([]);
  });

  it("『他觉得你很特别』没有可观测后果 → 丢", () => {
    const r = applyChatDelta({ ...base, delta: { feeling: "他觉得你很特别" } });
    expect(r.applied).toEqual([]);
    expect(r.rejected.length).toBe(1);
  });

  it("空壳增量（什么都没有）不产生任何变化", () => {
    const r = applyChatDelta({ ...base, delta: null });
    expect(r.applied).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(activeMood(r.moods, "陈伯", 11)).toBe("");
  });
});

describe("约定 —— 必带可核验条件，到期会出声", () => {
  it("没有条件的约定 → 丢（无法观测 = 假分量）", () => {
    const r = applyChatDelta({ ...base, delta: { promise: { what: "以后对你好点" } } });
    expect(r.promises.length).toBe(0);
    expect(r.rejected[0].reason).toContain("可核验");
  });

  it("给了 dueRound：落成约定 + 写一条 notable 经历 + 给玩家一句", () => {
    const r = applyChatDelta({
      ...base,
      delta: { promise: { what: "三日后在渡口等你", dueRound: 15 } },
    });
    expect(r.promises.length).toBe(1);
    expect(r.promises[0]).toMatchObject({ by: "陈伯", to: "林舟", dueRound: 15, status: "open" });
    expect(r.events.some((e) => e.kind === "promise" && e.weight === "notable")).toBe(true);
    expect(r.notes.join("")).toContain("他应下");
  });

  it("只给地点：期限由引擎补，并标 assumedDue（面板要说得清）", () => {
    const r = applyChatDelta({ ...base, delta: { promise: { what: "在渡口见", place: "渡口" } } });
    const p = r.promises[0];
    expect(p.dueRound).toBe(base.round + PROMISE_DEFAULT_ROUNDS);
    expect(p.assumedDue).toBe(true);
    expect(p.condition.place).toBe("渡口");
  });

  it("你应下的（by:other）记在玩家名下", () => {
    const r = applyChatDelta({
      ...base,
      delta: { promise: { what: "帮他找清河宗旧部", by: "other", dueRound: 20 } },
    });
    expect(r.promises[0]).toMatchObject({ by: "林舟", to: "陈伯" });
    expect(r.notes.join("")).toContain("你应下");
  });

  it("模型把 by 写成「你」也认（按人话归一，不按字面）", () => {
    const r = applyChatDelta({
      ...base,
      delta: { promise: { what: "带他去宗门旧址", by: "你", place: "旧址" } },
    });
    expect(r.promises[0]).toMatchObject({ by: "林舟", to: "陈伯" });
  });

  it("social 条件写中文（送礼）也归一成 id，否则永远比不上", () => {
    const r = applyChatDelta({
      ...base,
      delta: { promise: { what: "把令牌给他", social: "送礼" } },
    });
    expect(r.promises[0].condition.social).toBe("gift");
  });

  it("到期标 due，宽限过了标 broken 并掉好感（失信也是发生过的事）", () => {
    const p = makePromise({ by: "陈伯", to: "林舟", what: "在渡口等你", madeRound: 10, dueRound: 12, seed: 1 })!;
    const due = checkPromises({ promises: [p], round: 12, player: "林舟" });
    expect(due.promises[0].status).toBe("due");
    expect(due.fresh.some((f) => f.kind === "promise" && f.weight === "minor")).toBe(true);

    const broke = checkPromises({ promises: due.promises, round: 12 + PROMISE_GRACE_ROUNDS + 1, player: "林舟" });
    expect(broke.promises[0].status).toBe("broken");
    expect(broke.fresh.some((f) => f.kind === "promise_broken" && f.weight === "notable")).toBe(true);
    expect(broke.toward[0]).toMatchObject({ name: "陈伯" });
    expect(broke.toward[0].delta).toBeLessThan(0);
  });

  it("他真在渡口等到了你 → kept，不再判失信", () => {
    const p = makePromise({
      by: "陈伯", to: "林舟", what: "在渡口等你", madeRound: 10, dueRound: 13,
      condition: { place: "渡口" }, seed: 2,
    })!;
    const kept = checkPromises({ promises: [p], round: 12, place: "断岭渡口", player: "林舟" });
    expect(kept.promises[0].status).toBe("kept");
    const later = checkPromises({ promises: kept.promises, round: 30, place: "别处", player: "林舟" });
    expect(later.promises[0].status).toBe("kept"); // 历史不重写
    expect(later.fresh).toEqual([]);
  });

  it("同一轮立的约不能当场算兑现（就是在渡口说的那句）", () => {
    const p = makePromise({
      by: "陈伯", to: "林舟", what: "在渡口等你", madeRound: 10, dueRound: 13,
      condition: { place: "渡口" }, seed: 2,
    })!;
    const same = checkPromises({ promises: [p], round: 10, place: "渡口", player: "林舟" });
    expect(same.promises[0].status).toBe("open");
  });

  it("social 条件：真发生了那类交互才算兑现", () => {
    const p = makePromise({
      by: "陈伯", to: "林舟", what: "把令牌给他", madeRound: 10, dueRound: 14,
      condition: { social: "gift" }, seed: 3,
    })!;
    const wrong = checkPromises({
      promises: [p], round: 11, player: "林舟",
      socialLog: [{ actor: "林舟", target: "陈伯", verb: "talk", round: 11 }],
    });
    expect(wrong.promises[0].status).toBe("open");

    const right = checkPromises({
      promises: [p], round: 12, player: "林舟",
      socialLog: [{ actor: "陈伯", target: "林舟", verb: "gift", round: 12 }],
    });
    expect(right.promises[0].status).toBe("kept");
  });

  it("提示词只带没了的，且能说清是谁应下的", () => {
    const p = makePromise({ by: "陈伯", to: "林舟", what: "找旧部", madeRound: 10, dueRound: 16, seed: 4 })!;
    const block = renderPromisesForPrompt({ promises: [p], speaker: "陈伯", viewer: "林舟", round: 12 });
    expect(block).toContain("你应下的");
    expect(block).toContain("找旧部");
    expect(block).toContain("第 16 轮前");
  });

  it("只给两个人的，不把别人之间的约定漏出去", () => {
    const a = makePromise({ by: "陈伯", to: "林舟", what: "甲", madeRound: 1, dueRound: 5, seed: 5 })!;
    const b = makePromise({ by: "向庚", to: "陈伯", what: "乙", madeRound: 1, dueRound: 5, seed: 6 })!;
    expect(promisesWith([a, b], "林舟", "陈伯").map((p) => p.what)).toEqual(["甲"]);
  });

  it("读档容错：坏条目不炸整份账，状态只认四态", () => {
    const raw = [
      { by: "陈伯", to: "林舟", what: "甲", madeRound: 1, status: "whatever" },
      { by: "", to: "林舟", what: "乙" },
      { by: "陈伯", to: "林舟", what: "丙", madeRound: 2, status: "done", dueRound: 9 },
    ];
    const list = normalizePromises(raw);
    expect(list.map((p) => p.what).sort()).toEqual(["丙", "甲"]);
    expect(list.every((p) => p.status === "open")).toBe(true);
    expect(describePromise(list[0])).toContain("应下");
  });
});

describe("share / mention —— 讲过的遭遇与提过的人", () => {
  it("share notable：进经历流，日后能被提起", () => {
    const r = applyChatDelta({
      ...base,
      delta: { share: { line: "宗门被屠那夜，我从后山走的", weight: "notable" } },
    });
    const ev = r.events.find((e) => e.weight === "notable");
    expect(ev).toBeTruthy();
    expect(ev!.line).toContain("陈伯");
    expect(ev!.line).toContain("从后山走的");
    expect(ev!.knownBy).toContain("林舟");
  });

  it("提到一个有名字的人 → 进听闻录，带来源", () => {
    const r = applyChatDelta({
      ...base,
      delta: { mention: { name: "向庚", role: "断岭散修，剑修", desc: "前年一个人挑了三个哨" } },
    });
    expect(r.heard.length).toBe(1);
    expect(r.heard[0]).toMatchObject({ name: "向庚", role: "断岭散修，剑修", mentions: 1 });
    expect(r.heard[0].from).toEqual(["陈伯"]);
  });

  it("提到「店小二」这类泛称 → 丢（没有卡的人不进名录）", () => {
    const r = applyChatDelta({ ...base, delta: { mention: { name: "店小二" } } });
    expect(r.heard).toEqual([]);
    expect(r.rejected[0].reason).toContain("泛称");
  });

  it("提到主角自己的代称 → 丢", () => {
    const r = applyChatDelta({ ...base, delta: { mention: { name: "主角" } } });
    expect(r.heard).toEqual([]);
    expect(r.rejected[0].reason).toContain("主角");
  });

  it("传闻不写世界事实（他说的真假不由他定）", () => {
    const r = applyChatDelta({ ...base, delta: { mention: { name: "向庚" } } });
    expect(r.events).toEqual([]);
  });
});

describe("听闻录 —— mentions 到两次才建议立卡", () => {
  it("同一个提名人同一轮重复抽取不刷计数", () => {
    const a = noteMention([], { name: "向庚", from: "陈伯", round: 11 });
    const b = noteMention(a.list, { name: "向庚", from: "陈伯", round: 11 });
    expect(b.entry.mentions).toBe(1);
    expect(b.counted).toBe(false);
  });

  it("第二个人也提到 → 计数到 2，够格立卡", () => {
    let list = noteMention([], { name: "向庚", from: "陈伯", round: 11 }).list;
    list = noteMention(list, { name: "向庚", role: "散修", from: "掌柜", round: 13 }).list;
    expect(list[0].mentions).toBe(2);
    expect(list[0].from).toEqual(["陈伯", "掌柜"]);
    expect(list[0].role).toBe("散修"); // 第一个给身份的定调
    expect(promotableHeard(list).map((e) => e.name)).toEqual(["向庚"]);
    expect(PROMOTE_AT).toBe(2);
  });

  it("role 先到先得、desc 补空不覆盖（防止一个人两种身份）", () => {
    let list = noteMention([], { name: "向庚", role: "断岭散修", desc: "挑了三个哨", from: "陈伯", round: 11 }).list;
    list = noteMention(list, { name: "向庚", role: "清河宗长老", desc: "欠我三壶酒", from: "掌柜", round: 14 }).list;
    expect(list[0].role).toBe("断岭散修");
    expect(list[0].desc).toBe("挑了三个哨");
  });

  it("立卡草稿带上来源（卡是活的：先有身份，日后由他自己补）", () => {
    const list = noteMention([], { name: "向庚", role: "散修", desc: "脾气硬", from: "陈伯", round: 11 }).list;
    const draft = heardToDraft(list[0]);
    expect(draft.name).toBe("向庚");
    expect(draft.role).toBe("散修");
    expect(draft.background).toContain("陈伯");
  });

  it("够格立卡的判据：两次提及 + 有人说过他是谁（缺一条都不建）", () => {
    const once = noteMention([], { name: "向庚", role: "散修", from: "陈伯", round: 11 }).entry;
    expect(readyForCard(once)).toBe(false); // 只提过一次
    const twice = noteMention([once], { name: "向庚", role: "散修", from: "掌柜", round: 12 }).entry;
    expect(readyForCard(twice)).toBe(true);
    const nameless = noteMention([], { name: "向庚", from: "陈伯", round: 11 }).entry;
    const twiceNoRole = noteMention([nameless], { name: "向庚", from: "掌柜", round: 12 }).entry;
    expect(readyForCard(twiceNoRole)).toBe(false); // 只有名字没有身份，建出来是空卡
  });

  it("只给提过他的那个人（他吹过谁）", () => {
    let list = noteMention([], { name: "向庚", from: "陈伯", round: 11 }).list;
    list = noteMention(list, { name: "卢九", from: "掌柜", round: 12 }).list;
    expect(heardBy(list, "陈伯").map((e) => e.name)).toEqual(["向庚"]);
    expect(heardBy(list, "陈伯")[0].name).not.toBe("卢九");
  });

  it("提示词块：他提过的人要说得出来（否则那句提及等于没发生）", () => {
    const list = normalizeHeard([{ name: "向庚", role: "散修", desc: "剑上有缺口", from: ["陈伯"], mentions: 2, lastRound: 12 }]);
    const block = renderHeardForPrompt({ heard: list, speaker: "陈伯" });
    expect(block).toContain("向庚");
    expect(block).toContain("剑上有缺口");
  });

  it("够格的传闻直接长成人物卡（不另立名册）", () => {
    let list = noteMention([], { name: "向庚", role: "断岭散修", from: "陈伯", round: 11 }).list;
    list = noteMention(list, { name: "向庚", from: "掌柜", round: 12 }).list;
    const cards = cardsFromHeard(list, ["林舟"]);
    expect(cards.map((c) => c.name)).toEqual(["向庚"]);
    expect(cards[0].role).toBe("断岭散修");
    expect(cards[0].background || "").toContain("陈伯");
  });

  it("已有卡的人不覆盖、泛称不建、只提一次的不建", () => {
    let list = noteMention([], { name: "向庚", role: "散修", from: "陈伯", round: 11 }).list;
    list = noteMention(list, { name: "向庚", from: "掌柜", round: 12 }).list;
    expect(cardsFromHeard(list, ["向庚"])).toEqual([]); // 玩家手写过的，不能被传闻改写

    let once = noteMention([], { name: "卢九", role: "城主", from: "掌柜", round: 11 }).list;
    expect(cardsFromHeard(once, [])).toEqual([]); // 只被提过一次

    // 泛称即便被提两次也不建
    let g = noteMention([], { name: "店小二", role: "跑堂", from: "陈伯", round: 1 }).list;
    g = noteMention(g, { name: "店小二", from: "掌柜", round: 2 }).list;
    expect(cardsFromHeard(g, [])).toEqual([]);
  });
});

describe("心情账 —— 只留一条，旧的自动清", () => {
  it("同一个人再写心情是覆盖，不是排队", () => {
    let list = setMood([], { name: "陈伯", mood: "烦躁", round: 3 });
    list = setMood(list, { name: "陈伯", mood: "松了", round: 5 });
    expect(list.length).toBe(1);
    expect(list[0].mood).toBe("松了");
  });

  it("读档容错：空名字/空情绪丢掉", () => {
    expect(normalizeMoods([{ name: "", mood: "烦" }, { name: "陈伯", mood: "" }, { name: "陈伯", mood: "烦", round: 2 }]))
      .toEqual([{ name: "陈伯", mood: "烦", round: 2 }]);
  });
});

describe("降级补抽取 —— 模型不吐尾巴时的第二枪", () => {
  it("parseDeltaObject 容忍围栏与非法加号", () => {
    expect(parseDeltaObject('{"mood":"烦","toward":+2}').delta).toEqual({ mood: "烦", toward: 2 });
    expect(parseDeltaObject('```json\n{"mood":"松了"}\n```').delta).toEqual({ mood: "松了" });
    expect(parseDeltaObject("我不太会这个").delta).toBeNull();
  });

  it("抽取提示词：只问判断，不给改客观态的字段", () => {
    const p = buildDeltaExtractPrompt({
      speaker: "陈伯", viewer: "林舟", round: 11, place: "渡口",
      playerLine: "三日后渡口见", replyLine: "行，我去。",
      core: { want: "把这一脉撑住" },
    });
    expect(p.system).toContain("toward");
    expect(p.system).toContain("不要输出身份、修为、生死、物品归属");
    expect(p.user).toContain("陈伯");
    expect(p.user).toContain("三日后渡口见");
    expect(p.user).toContain("第 11 轮");
  });
});

describe("提示词指令 —— 键名与禁令都要说死", () => {
  const text = buildDeltaInstruction();
  it("给出标记与五个键", () => {
    expect(text).toContain(DELTA_MARKER);
    for (const k of ["mood", "toward", "promise", "share", "mention"]) expect(text).toContain(k);
  });
  it("mood 与 toward 必写（真机踩过：允许写 {} 模型就整段写 {}）", () => {
    expect(text).toContain("mood 与 toward 每次都要写");
    expect(text).not.toContain("写 <<DELTA>>{}");
  });
  it("明确不许改身份/修为/生死/物品", () => {
    expect(text).toMatch(/身份|修为|生死|物品/);
  });
  it("明确说没有后果的总结会被丢掉", () => {
    expect(text).toContain("丢掉");
  });
});

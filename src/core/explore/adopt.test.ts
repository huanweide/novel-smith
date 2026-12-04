import { describe, it, expect } from "vitest";
import {
  createAdoptStripper,
  fallbackCard,
  hasAdoptMarkup,
  parseAdoptCards,
  stripAdoptBlocks,
  detectCardKind,
  finalizeChatText,
} from "./adopt";

const card = (title: string, body: string) => `<ADOPT title="${title}">${body}</ADOPT>`;

describe("parseAdoptCards —— 模型写法不统一也要认出来", () => {
  it("标准三个块 → 三张卡，顺序不乱", () => {
    const reply = `先说结论：三个方向。\n${card("稳妥牌", "主角是边镇捕快，靠案牍里的旧卷摸线索，代价是每逢雨夜旧伤发作。")}\n${card("反转牌", "主角是那桩旧案的凶手，记忆被人剪过一段，每次回想都要付出寿数。")}\n${card("高风险牌", "主角能听见死人最后一句话，但每听一次，死者的一段执念就住进他脑子里。")}`;
    const cards = parseAdoptCards(reply, "opening");
    expect(cards).toHaveLength(3);
    expect(cards[0].title).toBe("稳妥牌");
    expect(cards.every((c) => c.step === "opening")).toBe(true);
  });

  it("单引号 / 全角引号 / 裸词标题都认", () => {
    const reply = [
      `<ADOPT title='单引号牌'>这是一个用单引号写标题的设定，内容足够长可以成卡。</ADOPT>`,
      `<ADOPT title=“全角牌”>这是一个用全角引号写标题的设定，内容足够长可以成卡。</ADOPT>`,
      `<ADOPT title=裸词牌>这是一个不写引号的标题，内容足够长可以成卡。</ADOPT>`,
    ].join("\n");
    const cards = parseAdoptCards(reply, "worldview");
    expect(cards.map((c) => c.title)).toEqual(["单引号牌", "全角牌", "裸词牌"]);
  });

  it("没写 title → 从正文第一句摘，不用空壳标题", () => {
    const cards = parseAdoptCards(
      `<ADOPT>主角的金手指是借命：能把别人的伤转到自己身上，一次最多三天。</ADOPT>`,
      "golden_finger",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toContain("借命");
  });

  it("忘了闭合 → 吃到结尾也算一张（截断不能白丢）", () => {
    const cards = parseAdoptCards(
      `给你一个方向：\n<ADOPT title="断尾牌">主角每说一次谎，墙上就多一道刻痕，刻满一百道会有人来收债。`,
      "core_conflict",
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe("断尾牌");
    expect(cards[0].content).toContain("刻痕");
  });

  it("空话太短的不成卡（「主角很强」不是设定）", () => {
    expect(parseAdoptCards(`<ADOPT title="空">主角很强。</ADOPT>`, "opening")).toHaveLength(0);
  });

  it("重复的卡去重，最多 3 张", () => {
    const one = card("同一张", "这是一个具体到可以直接落库的设定，含规则与代价。");
    const reply = [one, one, one, card("第二张", "另一条同样具体的设定，不能和上面重复。"), card("第三张", "第三条具体的设定，用来验证上限。")].join("\n");
    const cards = parseAdoptCards(reply, "opening");
    expect(cards).toHaveLength(3);
    expect(new Set(cards.map((c) => c.title)).size).toBe(3);
  });

  it("正文里的箭头 / 小于号不会被当标记", () => {
    const cards = parseAdoptCards("主角从 A < B 这条线走过来，没别的意思。", "opening");
    expect(cards).toHaveLength(0);
  });
});

describe("stripAdoptBlocks —— 气泡里不许露机器痕迹", () => {
  it("块被整段删掉，前后文保留", () => {
    const reply = `这句是给你看的。\n${card("甲", "一段具体的设定描述，足够长。")}\n这句也是给你看的。`;
    const out = stripAdoptBlocks(reply);
    expect(out).toContain("这句是给你看的");
    expect(out).toContain("这句也是给你看的");
    expect(out).not.toContain("ADOPT");
    expect(out).not.toContain("一段具体的设定描述");
  });

  it("没闭合的块整段丢弃，前半句还在", () => {
    const out = stripAdoptBlocks(`先说前半句。\n<ADOPT title="断">这里是被截断的机器记录`);
    expect(out).toBe("先说前半句。");
  });

  it("孤零零的闭合标记也不上屏", () => {
    const out = stripAdoptBlocks("好。\n</ADOPT>\n继续说。");
    expect(out).not.toContain("ADOPT");
    expect(out).toContain("继续说");
  });
});

describe("createAdoptStripper —— 跨 chunk 的半个标记不许漏出去", () => {
  const feed = (chunks: string[]) => {
    const s = createAdoptStripper();
    let shown = "";
    for (const c of chunks) shown += s.push(c);
    shown += s.flush();
    return shown;
  };

  it("标记被切成三块也能拦住", () => {
    const shown = feed(["我先说一句。\n<AD", "OPT title=", `"甲">隐藏内容`, "</ADOPT>", "\n后面还有话。"]);
    expect(shown).toContain("我先说一句");
    expect(shown).toContain("后面还有话");
    expect(shown).not.toContain("ADOPT");
    expect(shown).not.toContain("隐藏内容");
  });

  it("单字符流（逐字吐）也不漏", () => {
    const full = `开头。\n<ADOPT title="甲">卡片内容不该出现</ADOPT>\n结尾。`;
    const shown = feed(full.split(""));
    expect(shown).not.toContain("ADOPT");
    expect(shown).not.toContain("卡片内容不该出现");
    expect(shown).toContain("开头");
    expect(shown).toContain("结尾");
  });

  it("正文里真的出现「<」不会把后面全吞掉", () => {
    const shown = feed(["血量 < 30 时会", "触发被动，这个规则要记住。"]);
    expect(shown).toContain("触发被动");
  });

  it("块没闭合（生成中断）→ flush 不吐出块里的字", () => {
    const s = createAdoptStripper();
    let shown = s.push("前面的话。\n<ADOPT title=\"甲\">写到一半就断了");
    shown += s.flush();
    // 允许结尾残留换行（前端在 done 时统一 trimEnd），关键是不许有块里的字
    expect(shown.trimEnd()).toBe("前面的话。");
  });
});

describe("fallbackCard —— 只有明显是设定才兜底", () => {
  it("提问不收（问句不该变成设定）", () => {
    expect(fallbackCard("你想让主角是废柴还是天才？这两条路差别很大。", "opening")).toBeNull();
  });

  it("纯寒暄不收", () => {
    expect(fallbackCard("好呀，我们继续聊吧。", "opening")).toBeNull();
  });

  it("一整段设定描述收成一张卡", () => {
    const c = fallbackCard(
      "我建议把力量体系定成「借气」：所有人修的都是别人留下的气，借得越多，越难分清哪一部分还是自己。这条规则的代价会贯穿全书。",
      "power_system",
    );
    expect(c).not.toBeNull();
    expect(c!.content).toContain("借气");
  });
});

describe("hasAdoptMarkup —— 诊断用", () => {
  it("认标记，不认普通小于号", () => {
    expect(hasAdoptMarkup('好<ADOPT title="x">y</ADOPT>')).toBe(true);
    expect(hasAdoptMarkup("血量 < 30")).toBe(false);
  });
});

// ── 兜底二：模型根本不用 ADOPT，而是「第一副：…」这种自然写法 ─────────────
// 真机证据（2026-11-23）：DeepSeek 给了三副方子，一张卡都没有，玩家只能自己复制粘贴。
import { collectCards, parseOptionSections } from "./adopt";

const MODEL_REAL = `药铺开在乱葬岗旁边，这个选址就值了。活人不会来，死人不会付钱，那这铺子靠什么撑下去？

**第一副：药钱按「寿」算。**掌柜的不收银子，收你三年阳寿。穷人拿命换药，富人拿钱买别人的命。

**第二副：药钱按「记得」算。**他不要钱，要你答应过的一件事。你今天说要换药，明天就会忘记自己曾经答应过谁。

**第三副：药钱按「命」算。**掌柜的看病前先问你：「你觉得这条命值多少？」收十两的只保你活过今晚。

---

三副方子，第一副偏诡谲，第三副偏狠辣。你拍哪个？`;

describe("parseOptionSections —— 把「第一副：…」读成卡", () => {
  it("三个 Markdown 小标题 → 三张卡，标题是那小标题", () => {
    const cards = parseOptionSections(MODEL_REAL, "golden_finger");
    expect(cards).toHaveLength(3);
    expect(cards[0].title).toContain("寿");
    expect(cards[0].content).toContain("阳寿");
    // 分隔线之后的对比和反问不该被塞进卡里
    expect(cards[2].content).not.toContain("你拍哪个");
  });

  it("只有一个编号项不算（多半是行文里的枚举，不是三个方案）", () => {
    const one = `我先说一点。\n\n**1、掌柜的不收钱，收记性。**这会让主角每用一次药就忘一件事，写起来有连续的代价。`;
    expect(parseOptionSections(one, "opening")).toHaveLength(0);
  });

  it("叙述句里的数字不被误判（三天后、二十年）", () => {
    const prose = `三天后他回来了。\n\n二十年后这座城没了。\n\n这两句都在讲时间，不是选项。`;
    expect(parseOptionSections(prose, "opening")).toHaveLength(0);
  });

  it("每段太短（只有标题没有内容）不成卡", () => {
    const thin = `1. 甲\n2. 乙\n3. 丙`;
    expect(parseOptionSections(thin, "opening")).toHaveLength(0);
  });

  it("collectCards 的优先级：标记 > 小标题 > 整段兜底", () => {
    const marked = `先说。\n<ADOPT title="甲">这是标记里的一条具体设定，规则与代价都写清了。</ADOPT>`;
    expect(collectCards(marked, "opening")[0].title).toBe("甲");
    expect(collectCards(MODEL_REAL, "golden_finger")).toHaveLength(3);
  });
});

// ── 真机第二种写法（2026-11-23 23:17）：标题用逗号，且与正文同一行 ──────────
const MODEL_REAL_2 = `给你三个，都是能直接落笔的。

**第一个，收命。** 掌柜的不要钱，也不要东西，他收“时辰”。你在他这儿抓一副药，他当场从你手腕上抽走一段命数。

**第二个，收因果。** 掌柜的每味药都标价，但标的是“欠”。你抓走这服药，就得在他那本账上记一笔。

**第三个，收名字。** 掌柜的治病，不收钱，收你的名字。你把名字押在他那儿，他给你药。

三个都行，但我的判断是——收因果最划算。因为延迟的代价能吊住读者几百章。`;

describe("parseOptionSections —— 逗号分隔的真实写法", () => {
  it("「第一个，收命。」也认，三张卡都在", () => {
    const cards = parseOptionSections(MODEL_REAL_2, "golden_finger");
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.title)).toEqual(["收命", "收因果", "收名字"]);
    expect(cards[0].content).toContain("时辰");
  });

  it("结尾的「三个都行，我的判断是…」不进卡（那是讨论，不是方案）", () => {
    const cards = parseOptionSections(MODEL_REAL_2, "golden_finger");
    expect(cards[2].content).not.toContain("最划算");
  });

  it("收集器能把这一整段变成 3 张可点的卡", () => {
    expect(collectCards(MODEL_REAL_2, "golden_finger")).toHaveLength(3);
  });
});

describe("卡片正文别把讨论塞进来", () => {
  it("小标题末尾的句号不进标题", () => {
    const cards = parseOptionSections(MODEL_REAL_2, "golden_finger");
    expect(cards[0].title).toBe("收命");
    expect(cards[1].title).toBe("收因果");
  });

  it("同一段末尾的「三套我都敢写，但你要先告诉我…」被切掉", () => {
    const one = `**第一套：按因果收费。**掌柜的只收你本可以拥有但没选的那条命，每兑换一次就有另一个你替你去死，这条线到后期能反杀。三套我都敢写，但你要先告诉我掌柜的是善是恶。`;
    const two = `**第二套：按记忆收费。**每次兑换随机抽走一段记忆，可能是母亲的容貌，也可能是怎么用这门功法本身，于是他只能凭本能用。`;
    const cards = parseOptionSections(one + "\n\n" + two, "golden_finger");
    expect(cards[0].content).not.toContain("三套我都敢写");
    expect(cards[0].content).toContain("那条命");
  });
});

/**
 * 2026-12-01 实跑海贼王抓到的三个真坑。
 * 都不是"风格不好看"，是**设定直接丢**——卡在界面上少一张、标题断头、正文截半句。
 */
describe("闭合标签拼错 / 标题带引号 / 超长截断", () => {
  const REAL = [
    `<ADOPT title="四皇：环海的四大霸主" kind="world">四皇统治环海四大海域：铁壁王、风暴女皇、百兽王、幽灵船长。</ADROP>`,
    `<ADOPT title="死海中央的"回声岛"" kind="world">死海中央有一座回声岛，传说能听见所有海的声音，岛上存着最初的海图。</ADROP>`,
    `要不要我把恶魔果实和霸气在这套结构里重新定义一遍？`,
  ].join(" ");

  it("`</ADROP>` 拼错也认——否则下一张卡连同标记被吞进上一张正文", () => {
    const cards = parseAdoptCards(REAL, "opening");
    expect(cards).toHaveLength(2);
    expect(cards[0].content).toContain("幽灵船长");
    expect(cards[0].content).not.toContain("回声岛"); // 吞卡实证：老解析器这里会带进来
    expect(cards[1].title).toBe("死海中央的回声岛");
  });

  it("标题里内嵌引号不许把头砍掉（「海军本部的」→「海军本部的绝对正义制度」）", () => {
    const [c] = parseAdoptCards(`<ADOPT title="海军本部的"绝对正义"制度" kind="world">海军本部设在外环铁壁岛。</ADOPT>`, "worldview");
    expect(c.title).toBe("海军本部的绝对正义制度");
  });

  it("超长按句子收口，不切在字中间；上限放到 600 字", () => {
    const long = Array.from({ length: 40 }, (_, i) => `第${i}条设定写在这里，讲清楚它怎么运作、代价是什么。`).join("");
    const [c] = parseAdoptCards(card("一长串设定", long), "worldview");
    expect(c.content.length).toBeLessThanOrEqual(600);
    expect(c.content.endsWith("。")).toBe(true);
    expect(c.content).not.toContain("</ADOPT");
  });

  it("卡里再混进机器标记也不上屏（没头没尾的开标签一起清）", () => {
    const [c] = parseAdoptCards(
      `<ADOPT title="脏卡" kind="world">前半句先讲这个世界的基本规矩。 <ADOPT title="残"> 后半句讲这条规矩的代价。</ADOPT>`,
      "worldview",
    );
    expect(c.content).not.toMatch(/ADOPT/i);
    expect(c.content).toContain("后半句讲这条规矩的代价");
  });
});

describe("stripAdoptBlocks 第二形态：引用体卡块（2026-12-02 用户截图实锤）", () => {
  it("「名」：… 后跟 kind= 行的整块剥掉；正常引用与正文不动", () => {
    const reply = [
      "这些结构都收下。下一步我给你搭第一个天命主角。",
      "> 「三重NTR结构」：每一次NTR都拥有「一人一招一拉一杀与夺劫」三幕推进。",
      "> kind=\"character\"",
      "",
      "这一轮的收束点是选择：是你推给我的诱惑，还是我推给你的诱惑？",
    ].join("\n");
    const out = stripAdoptBlocks(reply);
    expect(out).not.toMatch(/kind=/);
    expect(out).not.toContain("三重NTR结构");
    expect(out).toContain("这些结构都收下");
    expect(out).toContain("这一轮的收束点是选择");
  });

  it("没有 kind= 指纹的引用（正常行文）绝不误伤", () => {
    const reply = "他说：「主角」：一个被命运选中的人。这句话要留在正文里。";
    expect(stripAdoptBlocks(reply)).toContain("被命运选中的人");
  });
});

describe("detectCardKind —— 是人就是角色，是物品就是物品，是地区就是地区（2026-12-02 用户令）", () => {
  it("人称/人字指纹 → character；器物量词 → item；地名尾字/方位 → world", () => {
    expect(detectCardKind("他是天命主角，出身望族，性格冷峻。", "明暗双轨")).toBe("character");
    expect(detectCardKind("一把下界合金重锤，锤头刻着旧王的名字，挥动时带风雷。", "王锤")).toBe("item");
    expect(detectCardKind("位于旧大陆中部，是所有生灵的出生地，四周有高墙。", "出生点")).toBe("world");
    expect(detectCardKind("冥界，下界基岩之下，永远黑暗。", "冥界")).toBe("world");
    // 判不出 → undefined（面板归「其他」，不硬猜）
    expect(detectCardKind("情节分三幕推进，每幕各有一条暗线。", "三幕结构")).toBeUndefined();
  });
});

describe("stripAdoptBlocks 收尾：剥卡后不剩空引用骨架", () => {
  it("剥掉卡块后孤立的 > 行也清掉；有文字的正常引用保留", () => {
    const reply = "> \n> \n> 「结构」：每一次都三幕推进。\n> kind=\"world\"\n> \n正文第一行。\n> 这是一句有用的引用，要留。";
    const out = stripAdoptBlocks(reply);
    expect(out).not.toMatch(/^\s*>\s*$/m);
    expect(out).toContain("正文第一行");
    expect(out).toContain("有用的引用");
  });
});

describe("2026-12-04 截图故障：卡片被 Markdown 包住、空引用与半截协议", () => {
  it("ADOPT 每行带 > 引用前缀时仍能解析，且正文不泄露协议", () => {
    const reply = [
      "> <ADOPT title=\"苦海阶梯\" kind=\"world\">轮海、道宫、四极、化龙、仙台，每一步都是生命层次的跃迁。</ADOPT>",
      "> <ADOPT title=\"采补有上限\" kind=\"world\">采补能加快修行，却会留下无法消除的因果，越到后期越走不通。</ADOPT>",
      "先给判断：这条体系强调代价。",
    ].join("\n");
    const cards = collectCards(reply, "power_system");
    expect(cards).toHaveLength(2);
    expect(cards[0].title).toBe("苦海阶梯");
    expect(cards[1].kind).toBe("world");
    const shown = stripAdoptBlocks(reply);
    expect(shown).toContain("先给判断");
    expect(shown).not.toContain("ADOPT");
    expect(shown).not.toContain("苦海阶梯");
  });

  it("只有三个空引用骨架时不显示成三行 >，也不伪造卡片", () => {
    const reply = "三张新卡，力量体系核心：\n>\n>\n>\n三张卡把骨架立住了。";
    const shown = stripAdoptBlocks(reply);
    expect(shown).not.toMatch(/^\s*>\s*$/m);
    expect(shown).toContain("三张新卡");
    expect(shown).toContain("三张卡把骨架立住了");
    expect(collectCards(reply, "power_system")).toEqual([]);
  });

  it("模型宣告三张卡却没有任何卡内容时，保留正文但不生成垃圾空卡", () => {
    const reply = "三张新卡，力量体系核心：\n>\n>\n>\n你想先铺哪个？";
    const cards = collectCards(reply, "power_system");
    expect(cards).toEqual([]);
  });

  it("未闭合的 ADOPT 也不会把后半段正文和标记显示出来", () => {
    const reply = "开头判断。\n<ADOPT title=\"残卡\" kind=\"world\">这张卡写到一半断了\n后面这句也属于机器块，不该上屏";
    expect(stripAdoptBlocks(reply)).toBe("开头判断。");
  });

  it("流式路径会清掉 ADOPT 前的引用符号，不留下三行 >", () => {
    const reply = [
      "> <ADOPT title=\"苦海阶梯\" kind=\"world\">轮海、道宫、四极、化龙、仙台，每一步都是生命层次的跃迁。</ADOPT>",
      "> <ADOPT title=\"采补有上限\" kind=\"world\">采补能加快修行，却会留下无法消除的因果，越到后期越走不通。</ADOPT>",
      "先给判断：这条体系强调代价。",
    ].join("\n");
    const s = createAdoptStripper();
    let shown = s.push(reply) + s.flush();
    shown = stripAdoptBlocks(shown);
    expect(shown).not.toMatch(/^\s*>\s*$/m);
    expect(shown).toContain("先给判断");
  });

  it("整段只有 ADOPT 卡时，终态正文显示正常引导，绝不回退成原始标记", () => {
    const raw = '<ADOPT title="燃寿登阶" kind="world">每突破一转消耗十年阳寿，境界越高越接近寿元枯竭。</ADOPT>';
    const stripper = createAdoptStripper();
    const shown = stripper.push(raw) + stripper.flush();
    expect(shown.trim()).toBe("");
    const text = finalizeChatText(shown, true);
    expect(text).toContain("设定卡已整理好");
    expect(text).not.toContain("ADOPT");
    expect(text).not.toContain("燃寿登阶");
  });
});

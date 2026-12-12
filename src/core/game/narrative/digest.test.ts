import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  buildDigestPrompt,
  cleanDigest,
  digestMemorySection,
  shouldWriteDigest,
  looksCopied,
  DIGEST_MAX_CHARS,
  buildCompactPrompt,
  canAcceptCompact,
  pickCompact,
  splitOpenThreads,
  openThreads,
  buildMemorySection,
  describeKnownState,
  recallByNames,
  type DigestRow,
} from "./digest";

/**
 * 章纲 / 长期记忆（2026-11-30）。
 *
 * 用户三条纪律，这里逐条钉住：
 *   ① 删除长期记忆不解释 → 已有章纲不许被覆盖、不许变短
 *   ② 接续原则 → 注入时按章序，且必须点明"上一章收在第几章"
 *   ③ 长期记忆最高权重 → 抬头写「已经发生的事实」，并明写不许矛盾
 */

const longBody = "他把刀埋进土里，回头看了一眼火光。".repeat(20);

describe("该不该写：只增不删", () => {
  it("正文太短不写（没东西可总结，硬写就是编）", () => {
    const r = shouldWriteDigest({ content: "他推门出去。" });
    expect(r.yes).toBe(false);
    expect(r.reason).toBe("too_short");
  });

  it("已经有章纲就不再自动覆盖", () => {
    const old = "第 3 章：渡口烧了，他改名往南走。".repeat(10);
    const r = shouldWriteDigest({ content: longBody, existing: old });
    expect(r.yes).toBe(false);
    expect(r.reason).toBe("kept");
  });

  it("没有章纲且正文够长才写", () => {
    expect(shouldWriteDigest({ content: longBody }).yes).toBe(true);
  });

  it("空壳章纲（几十字）不算有，可以补写", () => {
    const r = shouldWriteDigest({ content: longBody, existing: "待补" });
    expect(r.yes).toBe(true);
  });
});

describe("总结提示词：要点明「表里记不下的也要写」", () => {
  it("带上章节标题与正文", () => {
    const p = buildDigestPrompt({ index: 7, title: "刀在雨里", content: "正文内容" });
    expect(p).toContain("第 7 章");
    expect(p).toContain("刀在雨里");
    expect(p).toContain("正文内容");
  });

  it("明写「表里记不下的也要写」——这是章纲存在的理由", () => {
    const p = buildDigestPrompt({ index: 1, title: "起", content: "x".repeat(400) });
    expect(p).toContain("表里记不下的也要写");
    expect(p).toContain("不推测后文");
    expect(p).toContain("专名照抄");
  });
});

describe("清理模型输出", () => {
  it("去掉代码块与标记前缀，但内容一个字都不丢", () => {
    const raw = "```\nDIGEST|他把渡口烧了。\n摘要：他在灰里找了三天。\n```";
    const d = cleanDigest(raw);
    expect(d).not.toContain("```");
    expect(d).not.toContain("DIGEST");
    expect(d).not.toContain("摘要：");
    expect(d).toContain("他把渡口烧了");
    expect(d).toContain("他在灰里找了三天");
  });

  it("超长按句号砍，不把一句话砍成一半", () => {
    const raw = "这一句写完了。" + "很长的一段描写。".repeat(300) + "结束。";
    const d = cleanDigest(raw);
    expect(d.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(d.endsWith("。")).toBe(true);
  });
});

describe("注入提示词：最高权重 + 接续", () => {
  const rows = [
    { index: 1, title: "起", digest: "他在临江渡落脚。" },
    { index: 2, title: "刀在雨里", digest: "渡口烧了，他改名陈九。" },
  ];

  it("抬头是「已经发生的事实」，不是「参考资料」", () => {
    const s = digestMemorySection(rows);
    expect(s).toContain("已经发生的事");
    expect(s).toContain("长期记忆");
    expect(s).toContain("不得与之矛盾");
    expect(s).not.toContain("参考资料");
  });

  it("按章序排列，最后一条就是上一章", () => {
    const s = digestMemorySection([rows[1], rows[0]]);
    expect(s.indexOf("第 1 章")).toBeLessThan(s.indexOf("第 2 章"));
    expect(s).toContain("上一章收在第 2 章");
  });

  it("钉住三件不许：写反状态 / 当没发生 / 人物失忆", () => {
    const s = digestMemorySection(rows);
    expect(s).toContain("不许写反");
    expect(s).toContain("不许当成没发生");
    expect(s).toContain("不许忘记");
  });

  it("一章都没有时返回空串（不许凭空造一段「往期」）", () => {
    expect(digestMemorySection([])).toBe("");
    expect(digestMemorySection([{ index: 1, title: "空", digest: "  " }])).toBe("");
  });

  it("章数再多也只全文注入最近一章（更早的走检索，不整段灌）", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      index: i + 1,
      title: `第${i + 1}章`,
      digest: `第${i + 1}章的独特内容：` + "这一章发生了很多事情。".repeat(20),
    }));
    const s = digestMemorySection(many);
    expect(s).toContain("上一章收在第 40 章");
    // 只有第 40 章全文进来
    expect(s).toContain("第40章的独特内容");
    expect(s).not.toContain("第39章的独特内容");
    // 预算从"装到哪算哪"变成固定三层，四十章也不会膨胀
    expect(s.length).toBeLessThan(1200);
  });
});

/**
 * 接线守卫：写出来要有人读。
 *
 * 这一层最典型的死法是「章纲写进库、提示词从来不读」——
 * 功能像存在，实际上 AI 一个字都没看见（本项目反复踩的静默失效）。
 */
describe("接线：写完要用上", () => {
  const engine = readFileSync(join(__dirname, "../game-engine.ts"), "utf8");
  const prompts = readFileSync(join(__dirname, "../game-prompts.ts"), "utf8");

  it("章收束归档后真的去写章纲（且不阻塞玩家）", () => {
    expect(engine).toContain("void writeChapterDigest(session.sagaChapterId!)");
  });

  it("写之前过上闸（已有章纲不覆盖）", () => {
    expect(engine).toContain("shouldWriteDigest({ content: chapter.content, existing: chapter.digest })");
  });

  it("写回前重读一次（这几十秒里可能已经有人写过）", () => {
    expect(engine).toContain("if (String(fresh?.digest || \"\").trim().length >= 120)");
  });

  it("生成新一章时把往期章纲读出来", () => {
    expect(engine).toContain('status: "archived", digest: { not: "" }');
    // 2026-12-06：往期摘要变量已更名为 digests（含上一章缺纪要时的当场补写兜底）
    expect(engine).toMatch(/digestMemorySection\((?:pastDigests|digests), \{/);
    // 检索键：脚下这地方 + 在场实体 + 身上物品（不给全量世界卡）
    expect(engine).toContain("...Array.from(entityMap.keys()),");
  });

  it("提示词模板里有这一段，且被真的替换进上下文", () => {
    expect(prompts).toContain("{memorySection}");
    expect(prompts).toContain('replace("{memorySection}", ctx.memorySection || "")');
  });
});

/**
 * 表外变更进章纲（2026-11-30）。
 *
 * 用户原话：「填表没有的，总结章纲」。这一环断过：抽取算出 overflow，
 * 只 push 进了一个没人读的数组——功能像存在，实际全空。
 */
describe("表外变更：必须被写进纪要", () => {
  it("有 overflow 时提示词里列出这几条", () => {
    const p = buildDigestPrompt({
      index: 3,
      title: "灰里三天",
      content: "很长的一章正文。",
      overflow: [
        { who: "沈观澜", field: "心境", to: "开始怀疑师父" },
        { who: "临江渡", field: "风向", to: "没人再信官府" },
      ],
    });
    expect(p).toContain("装不进表");
    expect(p).toContain("沈观澜·心境：开始怀疑师父");
    expect(p).toContain("临江渡·风向：没人再信官府");
  });

  it("没有 overflow 时一个字都不加（别让模型解释空气）", () => {
    const p = buildDigestPrompt({ index: 1, title: "起", content: "开头。" });
    expect(p).not.toContain("装不进表");
  });

  it("只缺 to 的脏条目被滤掉，不占额度", () => {
    const p = buildDigestPrompt({
      index: 2,
      title: "空",
      content: "正文。",
      overflow: [{ who: "某人", field: "心境", to: "" }],
    });
    expect(p).not.toContain("装不进表");
  });

  it("最多列 16 条：再多就不是台账了", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ who: `人${i}`, field: "心境", to: "变了" }));
    const p = buildDigestPrompt({ index: 4, title: "多", content: "正文。", overflow: many });
    expect(p).toContain("人15");
    expect(p).not.toContain("人16");
  });
});

/**
 * 章纲抄正文（2026-11-30 真跑抓到，100% 原样复制）。
 *
 * 现场：正文 4903 字、章纲 890 字，切 12 字一段，74 段全部能在正文里找到。
 * 「长期记忆」成了正文开头的复述，下一章注入它等于什么都没记。
 */
describe("章纲：抄正文要能被认出来", () => {
  const body =
    "水是浑的，天也是浑的。临江渡口的老栈桥伸进江里，木板让江水泡得发黑，走上去吱呀作响。" +
    "你从船头跳下来时，脚底一滑，差点栽进泥里——船家老黄在身后喊了一声，没伸手，等你站稳了才把行李递过来。" +
    "说是行李，其实就一个包袱，裹着那柄旧布缠柄的长刀。刀鞘早丢了，刀身用三层粗布裹着，像根烧火棍。" +
    "包袱里还有三十文钱，铜的，磨得发亮，是你身上全部家当。江风卷着水腥气扑过来，渡口上停着七八条船。" +
    "岸上一条土街，两边挤着脚店、货栈、一家铁匠铺。铁匠铺门口挂着几把锄头，风一吹，叮当响。" +
    "街口站着两个穿皂衣的汉子，腰里挎刀，正盘问一个挑担的货郎，货郎点头哈腰，把筐盖掀开让他们看。";

  it("把正文开头抄一遍 → 判抄", () => {
    const digest = body.slice(0, 180);
    expect(looksCopied(digest, body)).toBe(true);
  });

  it("真的纪要不判抄", () => {
    const digest =
      "沈观澜在临江渡下船，二十文从老黄手里买下一柄裹布长刀，刀身有崩口和血锈。" +
      "镇武司巡丁在渡口设卡查军械，他避开盘查。当夜宿在城墙根的旧更房，发现一张写着「北」的粗纸。";
    expect(looksCopied(digest, body)).toBe(false);
  });

  it("短章纲不判（判不准就放过）", () => {
    expect(looksCopied("很短的一句。", body)).toBe(false);
  });

  it("正文太短不判", () => {
    expect(looksCopied(body.slice(0, 100), "一句话的正文。")).toBe(false);
  });
});

/**
 * 压缩章纲（2026-11-30 用户：「压缩章纲，保住有用的记忆信息即可」）。
 *
 * 门槛为什么不是字数而是专名：只压字数会把「崩口里嵌着东西」这种线压没，
 * 下一章再也接不上。所以压缩的验收标准是**原版的专名一个没少**。
 */
describe("压缩：压得短，但不丢名字", () => {
  const names = ["沈观澜", "老黄", "照夜刀", "临江渡", "镇武司", "虞城"];

  const longDigest =
    "沈观澜在临江渡下船，二十文从老黄手里买下一柄裹布长刀，取名照夜刀，刀身有崩口和血锈。" +
    "镇武司巡丁在渡口设卡查军械，专挑夜船。他避开盘查，绕到栈桥西头，从水下的石阶上了岸。" +
    "当夜宿在城墙根的旧更房，房主是个哑巴，收了三个钱就点头。" +
    "半夜他听见隔壁有人低声说话，说虞城那边已经封了城门，进去的人要验路引。" +
    "他把刀从布里抽出来看了半宿，崩口里似乎嵌着一小块暗色的东西，抠不出来。" +
    "天亮前他自己去栈桥看了一眼，昨日那艘夜船已经烧成焦木，只剩半截船头露在水面。" +
    "老黄没再出现，码头上有人说天没亮就看见他撑船往北去了，船上还多了一个裹着头的人。";

  it("提示词把该扔的和该留的分开写", () => {
    const p = buildCompactPrompt({ digest: longDigest, keep: names });
    expect(p).toContain("必须留下");
    expect(p).toContain("没结的账");
    expect(p).toContain("可以砍");
    expect(p).toContain("不许新增");
    expect(p).toContain("280"); // 目标字数
    expect(p).toContain("照夜刀"); // keep 名单进了提示词
  });

  it("压得对：短了、专名都在 → 收", () => {
    const short =
      "沈观澜在临江渡下船，二十文从老黄手里买下裹布长刀，取名照夜刀，刀有崩口血锈。" +
      "镇武司巡丁在渡口设卡查军械。当夜宿城墙根旧更房，听说虞城封城要验路引。" +
      "照夜刀的崩口里嵌着一块抠不出的暗色物。天亮栈桥上的夜船烧成焦木，老黄撑船往北去了，船上多了个裹头的人。";
    const v = canAcceptCompact({ original: longDigest, compacted: short, names });
    expect(v.ok).toBe(true);
  });

  it("丢了名字 → 拒，并说出丢了哪个", () => {
    // 长度够（不会被 too_short 挡），但把「照夜刀」「老黄」换成了"长刀""船家"——
    // 这正是模型压缩时最爱的省事写法：事还在，名字没了，下一章就认不出是谁。
    const short =
      "沈观澜在临江渡下船，花二十文买下一柄裹布长刀，刀身有崩口和血锈。" +
      "镇武司巡丁在渡口设卡查军械，专挑夜船，他绕到栈桥西头从石阶上了岸。" +
      "当夜宿在城墙根的旧更房，房主哑巴收了三个钱。半夜听见隔壁说虞城封了城门，进去要验路引。" +
      "刀口里嵌着一块抠不出的暗色东西。天亮前栈桥那艘夜船烧成焦木，只剩半截船头露在水面，" +
      "船家没再出现，有人说他撑船往北去了，船上多了个裹头的人。";
    const v = canAcceptCompact({ original: longDigest, compacted: short, names });
    expect(v.ok).toBe(false);
    expect(v.why).toBe("lost_names");
    expect(v.missing).toContain("照夜刀");
    expect(v.missing).toContain("老黄");
  });

  it("没压动 → 拒（长度只掉一成不算压缩）", () => {
    const v = canAcceptCompact({
      original: longDigest,
      compacted: longDigest.slice(0, Math.floor(longDigest.length * 0.9)),
      names,
    });
    expect(v.ok).toBe(false);
    expect(v.why).toBe("no_gain");
  });

  it("掉了三成但还超 380 字 → 拒（够短才算压好）", () => {
    // 真机现场：566 → 417 字，长度掉了、专名也在，可 417 字里还在写
    // 「他跨上电动车，拧动油门」——只是正文的缩短版，不算纪要
    const orig = longDigest + longDigest;
    const v = canAcceptCompact({ original: orig, compacted: orig.slice(0, 400), names });
    expect(v.ok).toBe(false);
    expect(v.why).toBe("too_long");
  });

  it("砍过头 → 拒（剩几十字肯定是把事都删了）", () => {
    const v = canAcceptCompact({ original: longDigest, compacted: "沈观澜到了临江渡。", names });
    expect(v.ok).toBe(false);
    expect(v.why).toBe("too_short");
  });

  it("空的不收", () => {
    expect(canAcceptCompact({ original: longDigest, compacted: "  ", names }).why).toBe("empty");
  });

  it("原版本来就短时不拿绝对下限卡它", () => {
    const orig = "沈观澜买了照夜刀，老黄走了。".repeat(6); // ~100 字
    const v = canAcceptCompact({ original: orig, compacted: "沈观澜买了照夜刀，老黄走了。", names });
    // 100 → 16 字，掉了 84%，判砍过头；但判据是相对原版，不是固定 90 字
    expect(v.why).toBe("too_short");
  });
});

/** 接线守卫：压缩得真跑在写入之前，否则又是「函数写好了没人调」 */
describe("接线：章纲写入时会压", () => {
  const engine = readFileSync(join(__dirname, "../game-engine.ts"), "utf8");

  it("超长会触发压缩", () => {
    expect(engine).toContain("digest.length > DIGEST_SOFT_MAX");
    expect(engine).toContain("buildCompactPrompt({ digest, keep, target: DIGEST_COMPACT_TARGET, reject })");
    expect(engine).toContain("pickCompact(attempts");
  });

  it("压不合格要重压一次，还不合格就保留原版", () => {
    expect(engine).toContain("canAcceptCompact({ original: digest, compacted");
    expect(engine).toContain("保留原版");
  });

  it("专名清单取自考世界卡，不是硬编码", () => {
    expect(engine).toContain("readNarrative(sess?.extensions).worldCards");
  });
});


/**
 * 从几次尝试里挑最终那版（2026-11-30 真机）。
 *
 * 现场：780 字的纪要三次分别 523/596/708，越压越长——不是模型偷懒，
 * 是那一章确实塞满了人和线。硬压到 380 就得删事，所以留了一档「次优」：
 * 专名全在、真压下来三成，即使还超字数也用——780 → 520 也是压了三分之一。
 */
describe("压缩：几次尝试里挑哪一版", () => {
  const names = ["沈观澜", "老黄", "照夜刀", "临江渡"];

  const base =
    "沈观澜在临江渡下船，从老黄手里买下一柄裹布长刀，取名照夜刀，刀身有崩口和血锈。" +
    "巡丁在渡口设卡，他绕到栈桥西头从水下石阶上岸，当夜宿在城墙根的旧更房。" +
    "半夜听见隔壁说虞城封了城门，进去要验路引。他把刀抽出来看了半宿，崩口里嵌着一块抠不出的暗色东西。" +
    "天亮前栈桥那艘夜船烧成焦木，老黄没再出现，有人说他撑船往北去了。";

  it("有一条合格就用它（越早越省，不挑最长的）", () => {
    const good =
      "沈观澜在临江渡从老黄手里买下照夜刀，刀有崩口血锈。巡丁设卡，他绕栈桥西头上岸，宿旧更房。" +
      "听说虞城封城要验路引。崩口里嵌着抠不出的东西。天亮夜船烧成焦木，老黄撑船往北去了。";
    const r = pickCompact([good, base.slice(0, 300)], base, names);
    expect(r.accepted).toBe(true);
    expect(r.why).toBe("accepted");
    expect(r.text).toBe(good);
  });

  it("都不合格但有一条「压短三成 + 专名全在」→ 次优收，取其中最短的", () => {
    // 原版 ~760 字；候选 a 只掉一成五（不合格），候选 b 压到 420 字：
    // 既超 380 的上限，又确实压下来三成——这一档才叫「次优」
    const orig = base.repeat(5);
    const a = orig.slice(0, Math.floor(orig.length * 0.85));
    const b = orig.slice(0, 420);
    const r = pickCompact([a, b], orig, names);
    expect(r.why).toBe("partial");
    expect(r.text).toBe(b);
  });

  it("三次都丢了名字 → 保留原版（不许悄悄删记忆）", () => {
    const bad1 = base.slice(0, Math.floor(base.length * 0.5)).replace(/老黄/g, "船家");
    const bad2 = base.slice(0, Math.floor(base.length * 0.45)).replace(/照夜刀/g, "长刀");
    const r = pickCompact([bad1, bad2], base, names);
    expect(r.why).toBe("kept");
  });

  it("一次都没有输出", () => {
    expect(pickCompact(["", "  "], base, names).why).toBe("empty");
  });
});

/**
 * 抬头清理（2026-11-30 真机）：压缩出来第一行是「**纪要（压缩版）**」。
 * 不删它，这条抬头会跟着章纲注入下一章，模型照着学，很快就满篇标题。
 */
describe("cleanDigest：删自述抬头，不删正文", () => {
  it("首行是加粗短标题 → 删", () => {
    expect(cleanDigest("**纪要（压缩版）**\n沈观澜买了刀。")).toBe("沈观澜买了刀。");
    expect(cleanDigest("## 章纲\n沈观澜买了刀。")).toBe("沈观澜买了刀。");
  });

  it("首行就是内容 → 不动", () => {
    const t = "沈观澜在临江渡下船，从老黄手里买下一柄裹布长刀。";
    expect(cleanDigest(t)).toBe(t);
  });

  it("只有一行时不删（那一行就是全部内容）", () => {
    expect(cleanDigest("**很短的一句**")).toBe("**很短的一句**");
  });

  it("正文中间的加粗小标题保留（那是内容结构，不是抬头）", () => {
    const t = "沈观澜买了刀。\n**留下的线**：崩口里嵌着什么。";
    expect(cleanDigest(t)).toBe(t);
  });
});

/**
 * 记忆分层（2026-11-30 晚，用户判断：记不记差别要分三类看）。
 *
 * 事实（谁死了、刀断没断）表里有，纪要不复述；
 * 接续（上一章收在哪）只有最近一章需要；
 * 伏笔（谁欠谁）跨章悬挂，单独拎出来一直挂着。
 */
describe("记忆分层：上一章全文 + 没结的账 + 按名字捞片段", () => {
  const rows: DigestRow[] = [
    {
      index: 1,
      title: "渡口",
      digest:
        "沈观澜在临江渡买下照夜刀，刀有崩口。" +
        "老黄撑船往北去了，船上多了个裹头的人。" +
        "**留下的线**：崩口里嵌着什么；画像上下巴有痣的是谁。",
    },
    {
      index: 2,
      title: "虞城",
      digest:
        "沈观澜进了虞城，住平安客栈。" +
        "镇武司掌事把铁条还他。" +
        "**留下的线**：掌事明早要再问一遍。",
    },
    {
      index: 3,
      title: "夜访",
      digest: "沈观澜夜里翻墙出城，没惊动巡丁。周掌柜替他收了尸。",
    },
  ];

  it("没结的账从纪要里摘出来，正文不带上那一段", () => {
    const { body, threads } = splitOpenThreads(rows[0].digest);
    expect(threads).toContain("崩口里嵌着什么");
    expect(threads).toContain("画像上下巴有痣的是谁");
    expect(body).not.toContain("留下的线");
    expect(body).toContain("买下照夜刀");
  });

  it("没写「留下的线」的纪要不硬造", () => {
    const { body, threads } = splitOpenThreads(rows[2].digest);
    expect(threads).toEqual([]);
    expect(body).toBe(rows[2].digest);
  });

  it("注入结构：上一章全文 + 没结的账 + 接续要求", () => {
    const s = digestMemorySection(rows);
    expect(s).toContain("第 3 章");
    expect(s).toContain("周掌柜替他收了尸"); // 上一章全文
    expect(s).toContain("没结的账");
    expect(s).toContain("掌事明早要再问一遍"); // 上一章的线
    expect(s).toContain("崩口里嵌着什么"); // 更早的线，也挂着
    expect(s).toContain("上一章收在第 3 章");
  });

  it("更早的章只按名字捞句子，不整段灌", () => {
    const s = digestMemorySection(rows, { names: ["照夜刀", "老黄"] });
    expect(s).toContain("更早的、与此刻有关的");
    expect(s).toContain("照夜刀");
    // 第 2 章跟这两个名字无关，不该被捞进来
    expect(s).not.toContain("镇武司掌事把铁条还他");
    // 第 3 章已经是"上一章全文"，不该在检索段里再出现一次
    const recall = s.slice(s.indexOf("更早的、与此刻有关的"), s.indexOf("**接续要求**"));
    expect(recall).not.toContain("翻墙出城");
  });

  it("没有名字可查时，更早的章一句都不给（不猜）", () => {
    const s = digestMemorySection(rows, { names: [] });
    expect(s).not.toContain("更早的、与此刻有关的");
    expect(s).not.toContain("买下照夜刀");
  });

  it("名字多了也不会把预算吃光", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      index: i + 1,
      title: `第${i + 1}章`,
      digest: `照夜刀在第${i + 1}章又出现了一次，这次是在雪地里。`,
    }));
    const s = digestMemorySection(many, { names: ["照夜刀"], recallBudget: 200 });
    const recalled = s.slice(s.indexOf("更早的、与此刻有关的"), s.indexOf("**接续要求**"));
    expect(recalled.length).toBeLessThan(260);
  });

  it("更早的章不会因为「最近一章」的设置被整段带进来", () => {
    const s = digestMemorySection(rows, { recent: 1 });
    // 第 1、2 章正文都不进（只可能以「没结的账」的形式出现）
    expect(s).not.toContain("沈观澜在临江渡买下照夜刀，刀有崩口");
    expect(s).not.toContain("沈观澜进了虞城，住平安客栈");
  });
});

describe("按名字检索：只认专名，不做语义猜测", () => {
  const rows: DigestRow[] = [
    { index: 1, title: "a", digest: "照夜刀在雪地里拔出来时，刃口有血锈。天很冷。" },
    { index: 2, title: "b", digest: "另一把很漂亮的刀挂在墙上，谁都没动它。" },
  ];

  it("名字命中才捞，语义相近不算", () => {
    const r = recallByNames(rows, ["照夜刀"]);
    expect(r).toHaveLength(1);
    expect(r[0].index).toBe(1);
    expect(r[0].lines.join("")).toContain("血锈");
  });

  it("单字名字不当检索键（太容易撞）", () => {
    expect(recallByNames(rows, ["刀"])).toHaveLength(0);
  });
});

/**
 * 章纲与表的分工（2026-11-30 晚）。
 *
 * 判据只有一句：**有表才敢让它别写状态**。
 * 真机里表是空的（独立本还没抽出状态），模型照着「别重复」写，
 * 结果「买下锈铁条」两边都没落下——表没记、纪要也没写。
 */
describe("章纲：表里有货才叫它别重复", () => {
  const body = "沈观澜在临江渡买下一根锈铁条。".repeat(20);

  it("表是空的时候，反过来要求它把状态写清楚", () => {
    const p = buildDigestPrompt({ index: 1, title: "第一章", content: body });
    expect(p).toContain("表还是空的");
    expect(p).not.toContain("表格已经记了的");
  });

  it("表里有货时，摊开给它看，并禁止重复", () => {
    const p = buildDigestPrompt({
      index: 1,
      title: "第一章",
      content: body,
      knownState: "- 物品「照夜刀」：三尺直刀 / 刀身泛青 / 断成两截",
    });
    expect(p).toContain("表格已经记了的，不要再写");
    expect(p).toContain("断成两截");
    expect(p).not.toContain("表还是空的");
  });

  it("无论表里有没有货，都不许省「留下的线」", () => {
    const empty = buildDigestPrompt({ index: 1, title: "第一章", content: body });
    expect(empty).toContain("留下的线");
    expect(empty).toContain("不许省");
  });
});

describe("describeKnownState：把账本摊成几行", () => {
  it("三类都认：地点状态、人物所在、物品外观", () => {
    const s = describeKnownState({
      places: { 临江渡: { brief: "栈桥烧成焦木", round: 12 } },
      sheets: { 老黄: { status: { location: "北去" } } },
      cards: [
        { title: "照夜刀", category: "item", appearance: { form: "三尺直刀", state: "断成两截" } },
        { title: "镇武司", category: "faction", content: "【眼线部署】在临江渡设了眼线" },
      ],
    });
    expect(s).toContain("地点「临江渡」：栈桥烧成焦木（第 12 轮起）");
    expect(s).toContain("人物「老黄」：在 北去");
    expect(s).toContain("物品「照夜刀」：三尺直刀 / 断成两截");
    expect(s).toContain("势力「镇武司」");
  });

  it("什么都没有就返回空串（不许出现「（无）」这种占位）", () => {
    expect(describeKnownState({})).toBe("");
    expect(describeKnownState({ places: {}, sheets: {}, cards: [] })).toBe("");
  });

  it("死人不写所在地（写「已死」）", () => {
    const s = describeKnownState({ sheets: { 沈铁衣: { dead: true, status: { location: "断桥" } } } });
    expect(s).toContain("已死");
  });
});

/**
 * 「没结的账」的保底（2026-11-30 晚，用户：「2 做个保底」）。
 *
 * 原来只靠"几章没人再写就自然退场"——那是赌：
 *   · 真了结了的线会白挂好几章，变成噪声；
 *   · 一直没被提到的老账反而滑出窗口，无声消失。
 * 保底要两头都有：该关的能关（`已了：`）、该留的留得住（窗口 8 章 + 已挂 N 章）。
 */
describe("没结的账：能关，也不许无声滑走", () => {
  const rows: DigestRow[] = [
    { index: 1, title: "渡口", digest: "沈观澜买了刀。\n**留下的线**：崩口里嵌着什么；画像上下巴有痣的是谁。" },
    { index: 2, title: "渡口二", digest: "他宿在旧更房，没睡稳。" },
    { index: 3, title: "虞城", digest: "他进了虞城。\n**留下的线**：掌事明早要再问一遍。" },
    { index: 4, title: "夜访", digest: "他撬开了崩口。\n**留下的线**：已了：崩口里嵌着什么；船上多了个裹头的人。" },
  ];

  it("「已了：」把那条线收口，不再挂着", () => {
    const { threads, closed } = splitOpenThreads(rows[3].digest);
    expect(closed).toContain("崩口里嵌着什么");
    expect(threads).not.toContain("崩口里嵌着什么");
    expect(threads).toContain("船上多了个裹头的人");
  });

  it("收口的那条被剔除，其余照挂（章号是提出那章）", () => {
    const open = openThreads(rows, { lookback: 8 });
    const texts = open.map((t) => t.text);
    expect(texts).not.toContain("崩口里嵌着什么");
    expect(texts).toContain("画像上下巴有痣的是谁");
    expect(open.find((t) => t.text.startsWith("画像"))?.index).toBe(1);
  });

  it("标出挂了多久（老账要看得出来）", () => {
    const open = openThreads(rows, { lookback: 8 });
    expect(open.find((t) => t.text.startsWith("画像"))?.hanging).toBe(3);
    expect(open.find((t) => t.text.startsWith("掌事"))?.hanging).toBe(1);
  });

  it("五章没提也还挂着（窗口 8 章，不是 4 章）", () => {
    const long: DigestRow[] = [{ index: 1, title: "一", digest: "开头。\n**留下的线**：谁在找那把断齿的钥匙。" }];
    for (let i = 2; i <= 6; i++) long.push({ index: i, title: `第${i}章`, digest: "平淡的一章。" });
    expect(openThreads(long, { lookback: 8 }).map((t) => t.text)).toContain("谁在找那把断齿的钥匙");
  });

  it("同一条线被重提，只算一条，章号取最早那次", () => {
    const dup: DigestRow[] = [
      { index: 1, title: "一", digest: "**留下的线**：谁在找那把断齿的钥匙。" },
      { index: 3, title: "三", digest: "**留下的线**：谁在找那把断齿的钥匙。" },
    ];
    const open = openThreads(dup, { lookback: 8 });
    expect(open).toHaveLength(1);
    expect(open[0].index).toBe(1);
    expect(open[0].hanging).toBe(2);
  });

  it("注入时带「已挂 N 章」，让模型知道哪些是老账", () => {
    const s = buildMemorySection(rows, { recent: 1 });
    expect(s).toContain("已挂 3 章");
    expect(s).not.toContain("崩口里嵌着什么");
  });

  it("「已了」这一行本身不许出现在没结的账里", () => {
    const s = buildMemorySection(rows, { recent: 1 });
    expect(s).not.toContain("已了：");
  });

  it("章纲提示词要求报收口（不写就永远挂着）", () => {
    const p = buildDigestPrompt({ index: 4, title: "夜访", content: "正文".repeat(80) });
    expect(p).toContain("已了：");
    expect(p).toContain("收口");
  });
});

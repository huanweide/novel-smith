import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  buildDigestPrompt,
  cleanDigest,
  digestMemorySection,
  shouldWriteDigest,
  DIGEST_MAX_CHARS,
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

  it("章数太多时留最近的，但「上一章」必须在里面", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      index: i + 1,
      title: `第${i + 1}章`,
      digest: "这一章发生了很多事情。".repeat(20),
    }));
    const s = digestMemorySection(many, 2000);
    expect(s).toContain("上一章收在第 40 章");
    expect(s.length).toBeLessThan(2600);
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
    expect(engine).toContain("memorySection: digestMemorySection(pastDigests)");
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

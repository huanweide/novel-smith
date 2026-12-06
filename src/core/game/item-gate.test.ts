import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyLoot, gateLoot, lootNotice, mergeTitles, classifyItemCategory, dropDisposalDuplicates } from "./item-gate";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("拾取门槛：什么不该进背包", () => {
  it("无价值杂物判成 trinket（树枝生火不该进背包）", () => {
    expect(classifyLoot("树枝")).toBe("trinket");
    expect(classifyLoot("一块破布")).toBe("trinket");
    expect(classifyLoot("石子")).toBe("trinket");
    expect(classifyLoot("一碗水")).toBe("trinket");
  });

  it("真正的道具判成 item", () => {
    expect(classifyLoot("屠龙刀")).toBe("item");
    expect(classifyLoot("青铜令牌")).toBe("item");
    expect(classifyLoot("回魂丹")).toBe("item");
  });

  it("带价值标记的杂物也算真物品（防误杀）", () => {
    expect(classifyLoot("桃木枝")).toBe("item");
    expect(classifyLoot("镇派玉印")).toBe("item");
  });

  it("称号不是物，判成 title", () => {
    expect(classifyLoot("天下第一")).toBe("title");
    expect(classifyLoot("剑道之首")).toBe("title");
    expect(classifyLoot("榜首")).toBe("title");
  });

  it("有像样描述的按物品处理（拿不准就放行）", () => {
    expect(classifyLoot("不知名的东西", "从水里捞上来的，摸着发烫")).toBe("item");
  });

  it("空名当杂物，不会建出无名道具", () => {
    expect(classifyLoot("")).toBe("trinket");
    expect(classifyLoot("   ")).toBe("trinket");
  });
});

describe("批量过闸", () => {
  it("只拦 gain，消耗与丢弃照常放行（否则背包删不掉东西）", () => {
    const r = gateLoot([
      { operation: "gain", name: "树枝" },
      { operation: "consume", name: "干粮" },
      { operation: "discard", name: "破布" },
      { operation: "destroy", name: "旧剑" },
    ]);
    expect(r.trinkets.map((x) => x.name)).toEqual(["树枝"]);
    expect(r.keep.map((x) => x.name)).toEqual(["干粮", "破布", "旧剑"]);
  });

  it("称号单独分组，不混进背包也不混进杂物", () => {
    const r = gateLoot([
      { operation: "gain", name: "屠龙刀" },
      { operation: "gain", name: "天下第一" },
      { operation: "gain", name: "枯枝" },
    ]);
    expect(r.keep.map((x) => x.name)).toEqual(["屠龙刀"]);
    expect(r.titles.map((x) => x.name)).toEqual(["天下第一"]);
    expect(r.trinkets.map((x) => x.name)).toEqual(["枯枝"]);
  });
});

describe("称号入册", () => {
  it("去重、新的在前、上限 20", () => {
    const merged = mergeTitles(["旧称号", "天下第一"], ["天下第一", "剑道之首"]);
    expect(merged[0]).toBe("天下第一");
    expect(merged[1]).toBe("剑道之首");
    expect(merged).toContain("旧称号");
    expect(new Set(merged).size).toBe(merged.length);
  });

  it("超长称号截断，空值丢弃", () => {
    const merged = mergeTitles([], ["", "   ", "一".repeat(50)]);
    expect(merged).toHaveLength(1);
    expect(merged[0].length).toBe(20);
  });
});

describe("提示文案", () => {
  it("物品与称号用不同说法", () => {
    expect(lootNotice({ operation: "gain", name: "屠龙刀" }, "item")).toBe("发现物品：屠龙刀");
    expect(lootNotice({ operation: "gain", name: "天下第一" }, "title")).toBe("得到称号：天下第一");
  });
});

/**
 * 物品分类（2026-11-27）。
 *
 * 真机实证：第 1 轮拿到「归字铜牌」，背包里却是「其他」——
 * `applyItemChanges` 把 `category: "other"` 写死了，CI| 也不带分类。
 * 结果网格的类别色边和筛选全是摆设。这一组钉住"按名字定性"的判据。
 */
describe("classifyItemCategory —— 按名字定性", () => {
  it("信物/线索归任务（牌符令印卷册…）——「归字铜牌」是线索，不是装备", () => {
    expect(classifyItemCategory("归字铜牌")).toBe("quest");
    expect(classifyItemCategory("半页名册")).toBe("quest");
    expect(classifyItemCategory("镇武司令牌")).toBe("quest");
  });

  it("兵器防具归装备", () => {
    expect(classifyItemCategory("照夜刀")).toBe("equipment");
    expect(classifyItemCategory("青竹剑")).toBe("equipment");
    expect(classifyItemCategory("蓑衣")).toBe("equipment");
  });

  it("药与吃食归消耗", () => {
    expect(classifyItemCategory("金疮药")).toBe("consumable");
    expect(classifyItemCategory("回气丹")).toBe("consumable");
    expect(classifyItemCategory("热酒")).toBe("consumable");
  });

  it("钱归货币", () => {
    expect(classifyItemCategory("碎银")).toBe("currency");
    expect(classifyItemCategory("一贯铜钱")).toBe("currency");
  });

  it("拿不准就 other——宁可不上色也不乱归", () => {
    expect(classifyItemCategory("一块石头")).toBe("other");
    expect(classifyItemCategory("")).toBe("other");
  });

  it("接线：落库不再写死 other（回合与开局两处都按名字判）", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).not.toContain('category: "other",\n          source: `第${round}轮获得`');
    expect(engine).toContain("category: change.category || classifyItemCategory(change.name)");
    // 至少覆盖回合新增与已有物品分类两条路径；具体调用次数会随复用重构变化，不写死。
    expect(engine.match(/classifyItemCategory\(change\.name\)/g)?.length || 0).toBeGreaterThanOrEqual(2);
  });
});

/**
 * 玩家亲手处置某件东西时的回执去重（2026-11-27）。
 *
 * 真机踩到：「用掉 归字铜牌」后回执同时出现 `equip:归字铜牌` 与 `consume:归字铜牌`——
 * 玩家只做了「收起来」一个动作，屏幕上却像被系统额外装备了一次。
 * 扣减由引擎按玩家意图执行，模型对同一件的处置回执一律清掉。
 */
describe("dropDisposalDuplicates：同一件东西的处置回执只留一条", () => {
  it("清掉同一件的 equip / consume / discard / destroy", () => {
    const got = dropDisposalDuplicates(
      [
        { name: "归字铜牌", operation: "equip" },
        { name: "归字铜牌", operation: "consume" },
        { name: "归字铜牌", operation: "discard" },
        { name: "归字铜牌", operation: "destroy" },
      ],
      "归字铜牌"
    );
    expect(got).toEqual([]);
  });

  it("不动别的物品，也不动 gain / transfer（那是世界给的结果）", () => {
    const got = dropDisposalDuplicates(
      [
        { name: "归字铜牌", operation: "equip" },
        { name: "归字铜牌", operation: "gain" },
        { name: "缺口铜壶", operation: "consume" },
        { name: "铜钱", operation: "transfer" },
      ],
      "归字铜牌"
    );
    expect(got).toEqual([
      { name: "归字铜牌", operation: "gain" },
      { name: "缺口铜壶", operation: "consume" },
      { name: "铜钱", operation: "transfer" },
    ]);
  });

  it("接线：引擎用这个函数而不是在 body 里手写过滤表（规则只能有一份）", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("...dropDisposalDuplicates(storedItemChanges, name),");
    expect(engine).not.toContain('["consume", "discard", "destroy"].includes(c.operation)');
  });
});

/**
 * R7 判别测试 · 状态提案校验 + 自由度（先红 → 改 → 绿）
 *
 * 真缺陷锚点：`game-engine.ts:1148` / `:692` 把 LLM 输出的 itemChanges / newEntities 直接落库，
 * 幻觉字段（负数数量、超长名称、未知 operation、凭空改主角状态）会污染世界状态。
 * 外部基准：ink 5,015★ MIT 状态机 + novel2game「模型只提案、应用层校验后落地」。
 */
import { describe, expect, it } from "vitest";
import { validateStateProposal, normalizeCustomAction } from "./state-proposal";

describe("R7 · 状态提案校验（模型只提案，应用层裁决）", () => {
  it("合法提案原样通过", () => {
    const r = validateStateProposal({
      itemChanges: [{ operation: "gain", name: "青铜钥匙", quantity: 1 }],
      newEntities: [{ name: "赵六", type: "character", description: "账房伙计" }],
    });
    expect(r.accepted.itemChanges).toHaveLength(1);
    expect(r.accepted.newEntities).toHaveLength(1);
    expect(r.rejected).toHaveLength(0);
  });

  it("非法 operation / 负数数量 / 空名称被拒并给出理由", () => {
    const r = validateStateProposal({
      itemChanges: [
        { operation: "delete_all", name: "账册", quantity: 1 },
        { operation: "gain", name: "钥匙", quantity: -5 },
        { operation: "gain", name: "  ", quantity: 1 },
      ],
    });
    expect(r.accepted.itemChanges).toHaveLength(0);
    expect(r.rejected).toHaveLength(3);
    expect(r.rejected.every((x) => x.reason.length > 0)).toBe(true);
  });

  it("判别测试：引擎真实支持的 9 种操作全部放行（旧表会拒掉其中 5 种）", () => {
    // 旧 ALLOWED_OPERATIONS = gain/lose/use/transfer/equip/unequip：
    // consume / discard / destroy / damage / skip 会被当成「未知操作」丢掉，
    // 表现就是玩家吃了药、丢了破布，背包纹丝不动——校验器自己制造了静默失效。
    const ops = ["gain", "consume", "equip", "discard", "unequip", "destroy", "transfer", "damage", "skip"];
    const r = validateStateProposal({
      itemChanges: ops.map((operation) => ({ operation, name: `物-${operation}` })),
    });
    expect(r.rejected).toHaveLength(0);
    expect(r.accepted.itemChanges.map((c) => c.operation)).toEqual(ops);
  });

  it("老别名归一到真实分支，不静默拒绝", () => {
    const r = validateStateProposal({
      itemChanges: [
        { operation: "use", name: "干粮" },
        { operation: "lose", name: "铜钱" },
        { operation: "drop", name: "破布" },
      ],
    });
    expect(r.accepted.itemChanges.map((c) => c.operation)).toEqual(["consume", "consume", "discard"]);
  });

  it("修掉模型把丹方写成“筑基丹丹方”的叠词，保证同名物品能合并", () => {
    const r = validateStateProposal({
      itemChanges: [{ operation: "gain", name: "筑基丹丹方", quantity: 1 }],
    });
    expect(r.accepted.itemChanges[0].name).toBe("筑基丹方");
  });

  it("数量被夹到合理上限，防一次刷出百万道具", () => {
    const r = validateStateProposal({
      itemChanges: [{ operation: "gain", name: "铜钱", quantity: 99999999 }],
    });
    expect(r.accepted.itemChanges[0].quantity).toBeLessThanOrEqual(99);
  });

  it("超长实体名/描述被拒（防提示词注入塞进状态库）", () => {
    const r = validateStateProposal({
      newEntities: [{ name: "甲".repeat(500), type: "character", description: "乙".repeat(5000) }],
    });
    expect(r.accepted.newEntities).toHaveLength(0);
    expect(r.rejected.length).toBeGreaterThan(0);
  });

  it("未知实体类型被拒，不静默归类", () => {
    const r = validateStateProposal({ newEntities: [{ name: "怪东西", type: "root_admin" }] });
    expect(r.accepted.newEntities).toHaveLength(0);
  });

  it("空提案零行为变化", () => {
    const r = validateStateProposal({});
    expect(r.accepted.itemChanges).toEqual([]);
    expect(r.accepted.newEntities).toEqual([]);
    expect(r.rejected).toEqual([]);
  });
});

describe("R7 · 自定义行动自由度", () => {
  it("自由文本行动被识别为 custom 且不被截断成选项编号", () => {
    const a = normalizeCustomAction("悄悄把账册塞进袖子，然后假装什么都没发生");
    expect(a.type).toBe("custom");
    expect(a.text).toContain("袖子");
  });

  it("纯选项编号仍走 option，不破坏既有分支", () => {
    expect(normalizeCustomAction("2").type).toBe("option");
    expect(normalizeCustomAction("选 3").type).toBe("option");
  });

  it("过长输入被安全截断，不炸库", () => {
    const a = normalizeCustomAction("甲".repeat(5000));
    expect(a.text.length).toBeLessThanOrEqual(500);
  });

  it("控制字符被清理（防提示词/日志注入）", () => {
    const a = normalizeCustomAction("打开门\u0000\u001b[31m然后离开");
    expect(a.text).not.toContain("\u0000");
    expect(a.text).not.toContain("\u001b");
  });
});

/**
 * 中文类别归一（2026-11-30 真跑抓到）。
 *
 * 现场日志：`已拒绝异常状态提案: 未知实体类型「地点」/「角色」`——
 * 模型吐的三个新实体一个都没进来，界面照常出字。静默失效的第四种形态：
 * 判据语言（英文白名单）与数据（中文类别）不一致。
 */
describe("实体类别：中文先归一，认不出才拒", () => {
  it("模型写「地点」「角色」也能进", () => {
    const r = validateStateProposal({
      newEntities: [
        { name: "虞城", type: "地点" },
        { name: "韩铁衣", type: "角色" },
        { name: "镇武司", type: "势力" },
        { name: "照夜刀", type: "物品" },
      ],
    });
    expect(r.rejected).toHaveLength(0);
    expect(r.accepted.newEntities.map((e) => e.type)).toEqual([
      "location",
      "character",
      "faction",
      "item",
    ]);
  });

  it("英文本来就认", () => {
    const r = validateStateProposal({ newEntities: [{ name: "Shadow", type: "Character" }] });
    expect(r.accepted.newEntities[0].type).toBe("character");
  });

  it("认不出的中文照样拒（放行才是真污染）", () => {
    const r = validateStateProposal({ newEntities: [{ name: "某物", type: "龙套" }] });
    expect(r.accepted.newEntities).toHaveLength(0);
    expect(r.rejected[0].reason).toContain("龙套");
  });
});

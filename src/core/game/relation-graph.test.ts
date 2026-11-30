import { describe, expect, it } from "vitest";
import { affinityText, buildRelationGraph } from "./relation-graph";

describe("关系图谱 · 身份与好感解耦", () => {
  const sheets = {
    林舟: {
      name: "林舟",
      relations: [
        { name: "苏绾", relation: "师兄" },      // 同门 → 亲族栏
        { name: "铁山", relation: "杀父仇人" },   // 仇敌 → 人际栏
        { name: "沈掌柜", relation: "结义兄弟" }, // 结义 → 人际栏
      ],
    },
    苏绾: { name: "苏绾", role: "药师", title: "坐堂大夫" },
    铁山: { name: "铁山", relations: [{ name: "林舟", relation: "师父" }] }, // 矛盾数据：中心写的是仇人，自己写的是师父
    阿虎: { name: "阿虎", relations: [{ name: "林舟", relation: "恩师" }] }, // 只有他提到中心，测反向边
  };

  it("亲族与人际互斥：同一人只出现一栏，哪怕好感为负", () => {
    const g = buildRelationGraph({
      center: "林舟", sheets,
      affinity: { 苏绾: { level: -80 }, 铁山: { level: 20 } },
    });
    expect(g.kin.map((e) => e.name)).toContain("苏绾");
    expect(g.social.map((e) => e.name)).toContain("铁山");
    expect(g.social.map((e) => e.name)).not.toContain("苏绾");
    // 好感 -80 也不把师兄踢到仇敌栏——身份是身份，好感是好感
    expect(g.kin.find((e) => e.name === "苏绾")?.myLevel).toBe(-80);
  });

  it("双向好感不造假：他对我没账就是 null", () => {
    const g = buildRelationGraph({ center: "林舟", sheets, affinity: { 苏绾: { level: 72, reason: "救过我一命" } } });
    const e = g.kin.find((x) => x.name === "苏绾")!;
    expect(e.myLevel).toBe(72);
    expect(e.theirLevel).toBeNull();
    expect(e.reason).toBe("救过我一命");
    expect(affinityText(e.theirLevel)).toBe("没记他的态度");
  });

  it("别人卡里提到中心 → 反向也连一条", () => {
    const g = buildRelationGraph({ center: "林舟", sheets, affinity: {} });
    // 阿虎写了"林舟：恩师"，对阿虎而言林舟是师父 → 反向边：阿虎是林舟的徒弟
    const tie = g.kin.find((e) => e.name === "阿虎");
    expect(tie).toBeDefined();
    expect(tie?.bond).toBe("disciple");
  });

  it("没有边时给说明，不空着", () => {
    const g = buildRelationGraph({ center: "路人", sheets, affinity: {} });
    expect(g.kin).toHaveLength(0);
    expect(g.social).toHaveLength(0);
    expect(g.emptyHint).toContain("关系不是点出来的");
  });

  it("同一对只留一条，中心自己写的优先", () => {
    const g = buildRelationGraph({ center: "林舟", sheets, affinity: {} });
    const names = [...g.kin, ...g.social].map((e) => e.name);
    expect(names.filter((n) => n === "铁山")).toHaveLength(1);
    expect(g.social.find((e) => e.name === "铁山")?.label).toBe("杀父仇人");
  });
});

import { describe, it, expect } from "vitest";
import { traceOf, pendingOf, depersonalize } from "./npc-trace";

/**
 * 「他的交往」一页（2026-11-28）。
 *
 * 用户真机原话：「npc 面板可以打开其交往信息（可以不看，我们和他的聊天记录也在里头），
 * 查看工整的信息，例如他的头像和一个不认识的头像，混世魔王的聊天密谋，前往灭城，
 * 修炼功法，获得物品」。
 *
 * 所以测的不是"有没有数据"（数据在账本里），是**筛选、合并、称谓、分类**这四件事。
 */
describe("npc-trace · 他的一页", () => {
  it("玩家视角的「你」换成名字——他的页面上不该两个主语一个叫名字一个叫「你」", () => {
    const out = traceOf({
      name: "沈观澜",
      playerName: "沈观澜",
      events: [
        { id: "e1", line: "你与陆沉舟当面谈了几句", kind: "talk", who: ["你", "陆沉舟"], round: 11, weight: "minor", knownBy: [] },
      ],
    });
    // 看自己的卡：不改写（本来就是第一人称视角）
    expect(out[0].line).toBe("你与陆沉舟当面谈了几句");

    const other = traceOf({
      name: "陆沉舟",
      playerName: "沈观澜",
      events: [
        { id: "e2", line: "你与陆沉舟当面谈了几句", kind: "talk", who: ["沈观澜", "陆沉舟"], round: 11, weight: "minor", knownBy: [] },
      ],
    });
    expect(other[0].line).toContain("沈观澜");
    expect(other[0].line).not.toContain("你与");
    expect(other[0].other).toBe("沈观澜");
  });

  it("「你们」不动——换出来是「沈观澜们」这种没人说的话", () => {
    expect(depersonalize("你们谈了几句", "沈观澜", "陆沉舟")).toBe("你们谈了几句");
  });

  it("同一轮里事件与社交流水是同一件事：只留更好读的那条（事件）", () => {
    const out = traceOf({
      name: "陆沉舟",
      playerName: "沈观澜",
      events: [
        { id: "e1", line: "陆沉舟在临江渡码头向人打听沈观澜的去向。", kind: "talk", who: ["陆沉舟", "沈观澜"], round: 16, weight: "notable", knownBy: [] },
      ],
      socialLog: [
        { id: "s1", round: 16, actor: "陆沉舟", target: "沈观澜", verb: "talk", text: "陆沉舟传音给沈观澜说了一句你走得倒快", outcome: "ok", knownBy: [] },
      ],
    });
    expect(out.filter((e) => e.round === 16)).toHaveLength(1);
    expect(out[0].id).toBe("e1");
  });

  it("没搭上的话：有人看见就留着（当众碰壁），没人看见就丢（那是他心里的念头）", () => {
    const seen = traceOf({
      name: "苏问渠",
      socialLog: [
        { id: "s2", round: 16, actor: "苏问渠", target: "裴无咎", verb: "talk", text: "空话递不出去", outcome: "blocked", knownBy: ["苏问渠", "裴无咎"] },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].kind).toBe("talk");
    expect(seen[0].other).toBe("裴无咎");
    expect(seen[0].line).toContain("空话递不出去");

    const silent = traceOf({
      name: "苏问渠",
      socialLog: [
        { id: "s2b", round: 16, actor: "苏问渠", target: "裴无咎", verb: "talk", text: "空话递不出去", outcome: "blocked", knownBy: [] },
      ],
    });
    expect(silent).toEqual([]);
  });

  it("结盟/递帖是「密谋」一类，动手是「做事」一类（分类不按动词名，按改变了什么）", () => {
    const out = traceOf({
      name: "沈观澜",
      socialLog: [
        { id: "s3", round: 15, actor: "沈观澜", target: "陆沉舟", verb: "befriend", text: "沈观澜向陆沉舟递了名帖", outcome: "ok", knownBy: [] },
        { id: "s4", round: 11, actor: "沈观澜", target: "陆沉舟", verb: "spar", text: "沈观澜与陆沉舟过了一手", outcome: "ok", knownBy: [] },
      ],
    });
    expect(out.find((e) => e.id === "s3")?.kind).toBe("plot");
    expect(out.find((e) => e.id === "s4")?.kind).toBe("deed");
  });

  it("只收他自己的东西：别人的物品不上他的页", () => {
    const out = traceOf({
      name: "老周",
      items: [
        { name: "短刀", quantity: 1, category: "equipment", source: "他的手艺（第10轮他自己弄来的）", acquiredRound: 10, owner: "老周" },
        { name: "银子", quantity: 3, category: "currency", source: "工钱", acquiredRound: 9, owner: "沈观澜" },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("item");
    expect(out[0].line).toContain("短刀");
    // source 里的括号后缀不进正文
    expect(out[0].line).not.toContain("第10轮他自己弄来的");
  });

  it("他的一章带全文，但正文不进列表行", () => {
    const out = traceOf({
      name: "老周",
      chapters: [{ title: "漆器残页", round: 14, text: "天还没大亮，老周就出了门。".repeat(20) }],
    });
    expect(out[0].kind).toBe("deed");
    expect(out[0].line).toBe("漆器残页");
    expect(out[0].body).toContain("天还没大亮");
  });

  /**
   * 语义驱动的交往（2026-11-28）。
   *
   * 用户原话：「语义驱动的交往，不一定是接口功能，比如 a 去与没听过的人展开一段 llm 推演……
   * 一定有完整过程，而不是一堆流水账」。
   *
   * 所以「他跟谁」不从动词表里挑，也不等模型多吐一个字段：
   * **他这一章正文里写到了谁，就是跟谁打了交道。**
   */
  it("他这一章里写到了谁，那颗头就挂谁——不从接口动词反推", () => {
    const out = traceOf({
      name: "老周",
      knownNames: ["老周", "陆沉舟", "苏问渠", "沈观澜"],
      chapters: [
        { title: "漆器残页", round: 14, text: "他在南城撞见苏问渠，两个人隔着半条巷子说了几句。" },
        { title: "河沿", round: 13, text: "他一个人蹲在河沿，看水。" },
      ],
    });
    // 正文里写到苏问渠 → 挂她的头像
    expect(out.find((e) => e.round === 14)?.other).toBe("苏问渠");
    // 一个人待着 → 不挂（不硬凑一个"对方"）
    expect(out.find((e) => e.round === 13)?.other).toBeUndefined();
  });

  it("名字从长到短匹配：「陆沉舟」不会被「陆沉」截走", () => {
    const out = traceOf({
      name: "老周",
      knownNames: ["陆沉", "陆沉舟"],
      chapters: [{ title: "码头", round: 9, text: "陆沉舟站在船头，没回头。" }],
    });
    expect(out[0].other).toBe("陆沉舟");
  });

  it("新的在上：轮次倒序，同轮按「密谋→说话→得物→前往→做事」", () => {
    const out = traceOf({
      name: "甲",
      events: [
        { id: "a", line: "甲去了北门", kind: "move", who: ["甲"], round: 5, weight: "minor", knownBy: [] },
        { id: "b", line: "甲与乙结盟", kind: "promise", who: ["甲", "乙"], round: 5, weight: "notable", knownBy: [] },
      ],
    });
    expect(out[0].id).toBe("b");
    expect(out[1].id).toBe("a");
  });

  it("跟谁都没关系的人：空数组，不是 40 条别人的事", () => {
    const out = traceOf({
      name: "路人",
      events: [
        { id: "x", line: "陆沉舟在码头打听消息", kind: "talk", who: ["陆沉舟", "老周"], round: 3, weight: "minor", knownBy: [] },
      ],
    });
    expect(out).toEqual([]);
  });

  /**
   * 真机病（2026-11-28）：用户说「npc 交流混在一起」。
   * 根因是 `npcEvent.who` 把**在场八个人**都写进去了：
   * 「陆沉舟在临江渡码头向人打听沈观澜的去向」→ who=[陆沉舟,沈观澜,鸨母,那小厮,老周,苏问渠,裴无咎,小的]。
   * 于是点开老周，第一行是陆沉舟的事；点开裴无咎，又是同一行。
   */
  it("只有当事人算他的事：在场的人不继承别人的事", () => {
    const crowd = ["陆沉舟", "沈观澜", "鸨母", "那小厮", "老周", "苏问渠", "裴无咎", "小的"];
    const events = [
      { id: "e1", line: "陆沉舟在临江渡码头向人打听沈观澜的去向。", kind: "talk" as const, who: crowd, round: 16, weight: "notable" as const, knownBy: crowd },
    ];
    expect(traceOf({ name: "老周", playerName: "沈观澜", events }).map((e) => e.line)).toEqual([]);
    expect(traceOf({ name: "裴无咎", playerName: "沈观澜", events }).map((e) => e.line)).toEqual([]);
    // 当事人照旧看得到：主语是陆沉舟，被打听的是沈观澜
    expect(traceOf({ name: "陆沉舟", playerName: "沈观澜", events })[0].other).toBe("沈观澜");
    expect(traceOf({ name: "沈观澜", playerName: "沈观澜", events })[0].other).toBe("陆沉舟");
  });

  it("一轮只留一条「谈过话」：模型写一条、引擎补一条，读起来不该像复读", () => {
    const who = ["陆沉舟", "沈观澜"];
    const out = traceOf({
      name: "陆沉舟",
      playerName: "沈观澜",
      events: [
        { id: "e1", line: "陆沉舟在临江渡码头向人打听沈观澜的去向。", kind: "talk", who, round: 16, weight: "notable", knownBy: who },
        { id: "e2", line: "陆沉舟向沈观澜递话询问去向，但沈观澜未回应，陆沉舟再次扑空。", kind: "talk", who, round: 16, weight: "notable", knownBy: who },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0].line).toContain("再次扑空"); // 留信息多的那条
  });

  it("顶部那行：他手上压着的事 + 他应下的话（没有就空，不硬凑）", () => {
    const p = pendingOf({
      name: "老周",
      pursuit: { what: "查一桩压着的旧案", step: 2, of: 5, place: "临江渡" },
      promises: [{ by: "老周", what: "临江渡十五那壶茶", dueRound: 18, status: "open" }],
    });
    expect(p.doing).toContain("临江渡");
    expect(p.doing).toContain("2/5");
    expect(p.promise).toContain("那壶茶");
    expect(p.promise).toContain("18");

    const empty = pendingOf({ name: "老周" });
    expect(empty.doing).toBe("");
    expect(empty.promise).toBe("");
  });
});

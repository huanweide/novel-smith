import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeWorldEvents, selectKnownEvents, type WorldEvent } from "./world-events";

/**
 * 世界面板的「尚不知情」判据（2026-12-12 真机打回）。
 *
 * 故障形状：开世看世界面板，玩家自己刚做完的事（「你与林舟动了手」）
 * 被标成「不在某处 · 尚不知情 · 第 6 轮起」，满屏都是「尚不知情」。
 *
 * 根因不在渲染，也不在事件本身：`/api/game/world/tick` 的两处出口
 * （POST 推演完、GET 打开面板）都把玩家名写死成空串——
 * 等于告诉判定「这局没有玩家」，于是
 *   ① knownBy 含玩家名 → 听说  这条永假；
 *   ② 认识的人在事发地 → 听说  这条因为 acquaintances 传空也永假；
 * 剩下的只有「事件地点 = 此刻所在」，其余全部 unknown。
 */
const ROOT = process.cwd();
const route = readFileSync(join(ROOT, "src/app/api/game/world/tick/route.ts"), "utf8");

const ev = (patch: Partial<WorldEvent>): WorldEvent => ({
  id: "e1",
  tick: 1,
  round: 6,
  scope: "local",
  place: "铁砧巷",
  text: "苏晚与林舟动了手",
  importance: "notable",
  knownBy: [],
  source: "test",
  ...patch,
});

describe("路由必须带玩家身份（数据有、消费端不读＝静默失效）", () => {
  it("两条出口都不许再把玩家名写死成空串", () => {
    expect(route).not.toContain('{ name: "", place: places.current || "", acquaintances: [] }');
    expect(route).not.toContain('const viewerName = "";');
  });

  it("GET 出口带 playAs 与认识的人", () => {
    const get = route.slice(route.indexOf("export async function GET"));
    expect(get).toContain("name: playAs");
    expect(get).toContain("acquaintances: peopleNames");
  });

  it("POST 出口同样带 playAs 与认识的人", () => {
    const post = route.slice(0, route.indexOf("export async function GET"));
    expect(post).toContain("const viewerName = playAs;");
    expect(post).toContain("acquaintances: peopleNames");
  });
});

describe("可见性判据：带名字之后，玩家的事不再全是「尚不知情」", () => {
  const events = normalizeWorldEvents([
    ev({ id: "a", text: "苏晚与林舟动了手", place: "渡口", knownBy: ["苏晚", "林舟"] }),
    ev({ id: "b", text: "铁砧巷的炉子塌了", place: "铁砧巷", knownBy: [] }),
    ev({ id: "c", text: "青云宗封山", place: "青云宗", knownBy: ["周恒"] }),
    ev({ id: "d", text: "北方雪灾", scope: "global", place: "", knownBy: [] }),
  ]);

  const viewer = { name: "苏晚", place: "铁砧巷", acquaintances: ["周恒"] };

  it("被点名（knownBy 含玩家）→ 听说，不是尚不知情", () => {
    const r = selectKnownEvents(events, viewer, { atRound: 6, includeUnknown: true, includeAuthored: true });
    const hit = r.find((k) => k.event.id === "a")!;
    expect(hit.awareness).toBe("heard");
  });

  it("事发地就在脚下 → 此处所见", () => {
    const r = selectKnownEvents(events, viewer, { atRound: 6, includeUnknown: true, includeAuthored: true });
    expect(r.find((k) => k.event.id === "b")!.awareness).toBe("witness");
  });

  it("认识的人在事发地 → 听说（渠道，不是亲眼）", () => {
    const r = selectKnownEvents(events, viewer, {
      atRound: 6, includeUnknown: true, includeAuthored: true,
      witnessPlaces: events.map((e) => e.place).filter(Boolean),
    });
    expect(r.find((k) => k.event.id === "c")!.awareness).toBe("heard");
  });

  it("天下皆知 → 听说", () => {
    const r = selectKnownEvents(events, viewer, { atRound: 6, includeUnknown: true, includeAuthored: true });
    expect(r.find((k) => k.event.id === "d")!.awareness).toBe("heard");
  });

  it("空名字的旧行为仍然复现「全是不知情」——这条就是 bug 的形状，别退回", () => {
    const r = selectKnownEvents(events, { name: "", place: "铁砧巷", acquaintances: [] }, {
      atRound: 6, includeUnknown: true, includeAuthored: true,
    });
    const unknown = r.filter((k) => k.awareness === "unknown").map((k) => k.event.id);
    expect(unknown).toContain("a");
    expect(unknown).toContain("c");
    // 同在脚下的仍然能看见（唯一没被名字影响的判据）
    expect(r.find((k) => k.event.id === "b")!.awareness).toBe("witness");
  });
});

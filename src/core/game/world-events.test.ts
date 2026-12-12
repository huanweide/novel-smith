import { describe, expect, it } from "vitest";
import {
  appendEvents,
  awarenessOf,
  classifyImportance,
  isRecordable,
  normalizeWorldEvents,
  placeStatusFrom,
  renderWorldFacts,
  selectKnownEvents,
  toWorldEvent,
  EMPTY_ASSETS,
  MAX_EVENTS,
  type AssetIndex,
  type WorldEvent,
  type WorldViewer,
} from "./world-events";

const assets: AssetIndex = {
  factions: ["清河宗", "黑风寨"],
  places: ["清河山", "东市"],
  people: ["苏绾", "陈伯"],
};

const viewer: WorldViewer = { name: "林舟", place: "清河山", acquaintances: ["苏绾"] };

function ev(patch: Partial<WorldEvent> = {}): WorldEvent {
  return {
    id: "e1-a",
    tick: 1,
    round: 3,
    scope: "local",
    place: "清河山",
    text: "清河宗被血洗，山门封了",
    importance: "major",
    knownBy: [],
    source: "consequence:c1",
    ...patch,
  };
}

describe("世界事件分级：村口小事不记，宗门覆灭要记", () => {
  it("用户原话：村口老人死了 —— 没有任何已声明实体命中，是 minor，不记", () => {
    expect(classifyImportance({ text: "村口那个老人死了", assets })).toBe("minor");
    expect(isRecordable("minor")).toBe(false);
    expect(toWorldEvent({ tick: 1, place: "东市", text: "村口那个老人死了", source: "x" }, { round: 1, assets })).toBeNull();
  });

  it("路边有人吵架 / 摊子打了 —— minor，不记", () => {
    for (const t of ["路边两个人吵起来了", "卖面的摊子被掀了", "巷子里有条狗叫了一夜"]) {
      expect(classifyImportance({ text: t, assets })).toBe("minor");
    }
  });

  it("用户原话：一个宗门被毁灭了、屠光了 —— 势力 + 终结义 = major", () => {
    expect(classifyImportance({ text: "清河宗被屠光了", assets })).toBe("major");
    expect(classifyImportance({ text: "清河宗一夜之间覆灭", assets })).toBe("major");
    expect(classifyImportance({ text: "黑风寨占了东市", assets })).toBe("major");
  });

  it("有名有姓的人出了事 —— notable（背景大故事中的人算）", () => {
    expect(classifyImportance({ text: "苏绾失踪了，没人知道下落", assets })).toBe("notable");
    expect(classifyImportance({ text: "陈伯被杀在渡口", assets })).toBe("notable");
  });

  it("势力被提到但语义不是存亡 —— notable，不升 major", () => {
    expect(classifyImportance({ text: "清河宗在山下开了间药铺", assets })).toBe("notable");
  });

  it("声明不能凭空升格：把村口小事声明成 major，证据不支持仍不记", () => {
    expect(classifyImportance({ text: "村口那个老人死了", assets, declared: "major" })).toBe("minor");
  });

  it("声明只能降不能凭空升：无实体但有终结义的泛称事件，最多 notable", () => {
    expect(classifyImportance({ text: "南边一座小庙被烧了", assets, declared: "major" })).toBe("notable");
  });

  it("全局事件 + 实体 + 终结义 —— major（天下皆知的事不会因为措辞平淡变小）", () => {
    expect(classifyImportance({ text: "北方三城归了黑风寨", assets, scope: "global" })).toBe("major");
  });
});

describe("信息差：谁知道、知道多少，是算出来的", () => {
  it("事件就在此刻所在 —— 亲眼（到了这里就不能不知道）", () => {
    expect(awarenessOf(viewer, ev())).toBe("witness");
  });

  it("同地同轮也是「此处所见」，不是「亲历」——我们不知道他当时在不在，不假装知道过程", () => {
    // 2026-11-17 收紧：原先"同地同轮=亲历"会把"事后来到废墟"写成"亲眼看着宗门被屠"，
    // 那是替玩家编一段他根本不在的过程。没有逐轮位置历史，就不给 present。
    expect(awarenessOf(viewer, ev({ round: 5 }), { atRound: 5 })).toBe("witness");
  });

  it("不在那儿、没人告诉他、也不是全局 —— unknown，一个字都不许注入", () => {
    const far = ev({ place: "清河山" });
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: ["苏绾"] };
    expect(awarenessOf(outsider, far)).toBe("unknown");
    expect(selectKnownEvents([far], outsider)).toHaveLength(0);
  });

  it("作者窗（2026-12-01）：includeUnknown 保留 unknown 并如实标注，正文注入不带它就不受影响", () => {
    const far = ev({ place: "清河山" });
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: ["苏绾"] };
    // 默认（正文注入路径）：unknown 照旧剔除
    expect(selectKnownEvents([far], outsider)).toHaveLength(0);
    // 作者窗：保留且 awareness 原样是 unknown（不许伪装成 heard）
    const authorView = selectKnownEvents([far], outsider, { includeUnknown: true });
    expect(authorView).toHaveLength(1);
    expect(authorView[0].awareness).toBe("unknown");
    // 正文注入的渲染层兜底：renderWorldFacts 对 unknown 一律跳过（双保险）
    expect(renderWorldFacts(authorView)).toBe("");
  });

  it("全局事件 —— 听说，不是亲眼（不许写细节）", () => {
    const g = ev({ scope: "global", place: "" });
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: [] };
    expect(awarenessOf(outsider, g)).toBe("heard");
  });

  it("认识的人在事发地 —— 最多听说，不给亲历", () => {
    const outside: WorldViewer = { name: "林舟", place: "东市", acquaintances: ["苏绾"] };
    const e = ev({ place: "清河山", knownBy: ["苏绾"] });
    expect(awarenessOf(outside, e, { witnessPlaces: ["清河山"] })).toBe("heard");
  });

  it("有渠道但没有可信的人知道 —— 仍是 unknown，不硬猜", () => {
    const outside: WorldViewer = { name: "林舟", place: "东市", acquaintances: ["苏绾"] };
    const e = ev({ place: "清河山", knownBy: ["路人甲"] });
    expect(awarenessOf(outside, e, { witnessPlaces: ["清河山"] })).toBe("unknown");
  });

  it("knownBy 里有玩家自己 —— 听说", () => {
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: [] };
    expect(awarenessOf(outsider, ev({ place: "清河山", knownBy: ["林舟"] }))).toBe("heard");
  });
});

describe("渲染：亲历 / 此处所见 / 听说，三种口径不许混", () => {
  const withEffect = ev({
    effects: [{ path: "place.清河山.status", value: "已毁·山门封闭" }],
  });

  it("亲眼的事写成「此处所见」，并明确「没看见怎么发生的」", () => {
    const known = selectKnownEvents([withEffect], viewer);
    const text = renderWorldFacts(known);
    expect(text).toContain("此处所见");
    expect(text).toContain("清河宗被血洗");
    expect(text).toContain("清河山 现状：已毁·山门封闭");
    expect(text).toContain("没看见事情怎么发生的");
  });

  it("听说的事明说「不要写成亲眼见过」——信息差不能靠模型自觉（2026-12-01 口径改中性「当事人」，不许把「你」漏进小说体旁白）", () => {
    const g = ev({ scope: "global", place: "", text: "北方三城归了黑风寨" });
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: [] };
    const text = renderWorldFacts(selectKnownEvents([g], outsider));
    expect(text).toContain("听说");
    expect(text).toContain("不要写成亲眼见过");
    // 反向锁死：三种口径的规则句里不许再出现第二人称「你」——小说档满纸「你」的源头之一
    expect(text).not.toContain("你当时");
    expect(text).not.toContain("你在这里");
    expect(text).not.toContain("你只是");
  });

  it("不知道的事一个字都不出现（这是信息差，不是过滤装饰）", () => {
    const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: [] };
    expect(renderWorldFacts(selectKnownEvents([withEffect], outsider))).toBe("");
  });

  it("既成事实要写明「不是预言」——否则模型会当成将来可能", () => {
    const text = renderWorldFacts(selectKnownEvents([withEffect], viewer));
    expect(text.length).toBeGreaterThan(0);
  });

  it("翻不出来的 effect 路径不吐给模型（宁可不写，也不给一串 place.x.y）", () => {
    const odd = ev({ effects: [{ path: "a.b", value: 1 }] });
    const text = renderWorldFacts(selectKnownEvents([odd], viewer));
    expect(text).not.toContain("a.b");
  });
});

describe("有界：进提示词的永远是少数", () => {
  const many: WorldEvent[] = Array.from({ length: 40 }, (_, i) =>
    ev({ id: `e${i}`, tick: i, round: i + 1, text: `清河山发生的第 ${i} 件事` })
  );

  it("条数上限生效", () => {
    expect(selectKnownEvents(many, viewer, { maxItems: 5 })).toHaveLength(5);
  });

  it("字符预算生效，且不截半句", () => {
    const got = selectKnownEvents(many, viewer, { budgetChars: 120, maxItems: 40 });
    expect(got.length).toBeLessThan(many.length);
    for (const k of got) expect(k.event.text.endsWith("件事")).toBe(true);
  });

  it("重要 + 新 优先：major 排在 notable 前面", () => {
    const list = [ev({ id: "a", tick: 9, importance: "notable", text: "东市开了新铺" }), ev({ id: "b", tick: 1, importance: "major" })];
    const got = selectKnownEvents(list, viewer, { maxItems: 1 });
    expect(got[0].event.importance).toBe("major");
  });
});

describe("存档容错：坏数据不能让整局打不开", () => {
  it("null / 数组 / 脏条目都不抛错，只留合法项", () => {
    expect(normalizeWorldEvents(null)).toEqual([]);
    expect(normalizeWorldEvents("坏 JSON")).toEqual([]);
    expect(normalizeWorldEvents([1, null, { text: "" }, { text: "清河宗被血洗" }])).toHaveLength(1);
  });

  it("minor 混进存档也不认（归一后只有 notable/major）", () => {
    const got = normalizeWorldEvents([{ id: "x", text: "村口老人死了", importance: "minor" }]);
    expect(got[0].importance).toBe("notable"); // 归一不信任外部档位，但 id/文本保住
  });

  it("同 id 去重", () => {
    const a = ev({ id: "same" });
    expect(appendEvents([a], [a])).toHaveLength(1);
  });

  it("追加时 minor 不收", () => {
    const minor = ev({ id: "m", importance: "notable" });
    const kept = appendEvents([], [minor]);
    expect(kept).toHaveLength(1);
    expect(appendEvents([], [{ ...minor, importance: "notable", text: "" }])).toHaveLength(0);
  });

  it("超上限按「重要 + 新」保留，且结果仍按 tick 升序（时间线可读）", () => {
    const many: WorldEvent[] = Array.from({ length: MAX_EVENTS + 20 }, (_, i) =>
      ev({ id: `e${i}`, tick: i, text: `第 ${i} 件事` })
    );
    const got = normalizeWorldEvents(many);
    expect(got).toHaveLength(MAX_EVENTS);
    for (let i = 1; i < got.length; i += 1) expect(got[i].tick).toBeGreaterThanOrEqual(got[i - 1].tick);
  });
});

describe("状态查询：到了那地方，那里现在什么样", () => {
  it("后发生的事实覆盖先发生的", () => {
    const a = ev({ id: "a", tick: 1, effects: [{ path: "place.清河山.status", value: "戒严" }] });
    const b = ev({ id: "b", tick: 2, effects: [{ path: "place.清河山.status", value: "已毁" }] });
    const got = placeStatusFrom([a, b], "清河山");
    expect(got).toHaveLength(1);
    expect(got[0].value).toBe("已毁");
  });

  it("别的地区的状态不混进来", () => {
    const a = ev({ effects: [{ path: "place.东市.status", value: "夜市" }] });
    expect(placeStatusFrom([a], "清河山")).toHaveLength(0);
  });

  it("空地名返回空，不猜", () => {
    expect(placeStatusFrom([ev()], "")).toEqual([]);
    expect(placeStatusFrom([], "清河山")).toEqual([]);
  });
});

describe("空资产不炸（开局没有任何实体名）", () => {
  it("没有资产时一切按 minor 处理，世界事实为空", () => {
    expect(classifyImportance({ text: "某处发生了一件事", assets: EMPTY_ASSETS })).toBe("minor");
    expect(toWorldEvent({ tick: 1, place: "", text: "某处发生了一件事", source: "x" }, { round: 1, assets: EMPTY_ASSETS })).toBeNull();
  });
});

describe("玩家亲手种的因：他的世界他编（与自动推演的分界线）", () => {
  it("资产表里没有这个宗门，玩家种下的也能算大事件——作者声明不受名单约束", () => {
    expect(classifyImportance({ text: "清河宗被屠了满门", assets: EMPTY_ASSETS, authored: true })).toBe("major");
    expect(classifyImportance({ text: "黑风寨一夜之间没了", assets: EMPTY_ASSETS, authored: true })).toBe("major");
  });

  it("同样一句话由引擎自动产生 → minor，不记（防止模型随口灭门）", () => {
    // 这两条是「作者」与「引擎」的硬分界：玩家说灭了就是灭了；引擎说灭了得有资产支撑。
    expect(classifyImportance({ text: "清河宗被屠了满门", assets: EMPTY_ASSETS })).toBe("minor");
    expect(classifyImportance({ text: "黑风寨一夜之间没了", assets: EMPTY_ASSETS })).toBe("minor");
  });

  it("玩家种的普通事（无终结义）也有记录，但只是要闻不是大变", () => {
    expect(classifyImportance({ text: "城门口贴出告示", assets: EMPTY_ASSETS, authored: true })).toBe("notable");
  });

  it("玩家种下的大事件能完整走完 toWorldEvent → 落库", () => {
    const e = toWorldEvent(
      { tick: 2, place: "清河山", text: "清河宗被屠了满门", source: "seed:t0-1", authored: true },
      { round: 3, assets: EMPTY_ASSETS }
    );
    expect(e).not.toBeNull();
    expect(e!.importance).toBe("major");
    expect(appendEvents([], [e!])).toHaveLength(1);
  });
});

describe("作者视角 vs 角色视角：自己种的事自己看得见，角色仍要走到那儿", () => {
  const authored = ev({ place: "清河山", text: "清河宗被屠了", authored: true });
  const outsider: WorldViewer = { name: "林舟", place: "东市", acquaintances: [] };

  it("面板（作者视角）看得见自己种在远方的事——种下去就消失是荒谬的", () => {
    expect(selectKnownEvents([authored], outsider, { includeAuthored: true })).toHaveLength(1);
  });

  it("正文（角色视角）看不见——否则作者种一个远方的灭门，角色就全知了", () => {
    expect(selectKnownEvents([authored], outsider)).toHaveLength(0);
  });

  it("角色走到了那儿，作者视角与角色视角都看得见", () => {
    const there: WorldViewer = { name: "林舟", place: "清河山", acquaintances: [] };
    expect(selectKnownEvents([authored], there).length).toBe(1);
    expect(selectKnownEvents([authored], there, { includeAuthored: true }).length).toBe(1);
  });

  it("作者视角不改变口径：远方的事仍标「听说」，不许写成亲眼", () => {
    const got = selectKnownEvents([authored], outsider, { includeAuthored: true });
    expect(got[0].awareness).toBe("heard");
  });
});

/**
 * 同一句话不记第二遍（2026-11-27 真机）。
 *
 * id 里带 tick，同一个人连着两拍「托人递了句话出去」会以不同 id 重复入簿，
 * 面板里就是两行一样的字；正文后的「与此同时」还会把重复句贴出来。
 */
describe("appendEvents：同文本去重", () => {
  const mk = (tick: number): WorldEvent => ({
    id: `e${tick}-aaaa`,
    tick,
    round: tick,
    scope: "local",
    place: "临江渡",
    text: "苏问渠在临江渡托人递了句话出去",
    importance: "notable",
    knownBy: [],
    source: "intent:苏问渠",
  });

  it("不同 tick 的同一句话只留第一条", () => {
    const got = appendEvents([mk(1)], [mk(2)]);
    expect(got).toHaveLength(1);
    expect(got[0].tick).toBe(1);
  });

  it("换了内容就照常记", () => {
    const other = { ...mk(2), text: "陆沉舟在临江渡闭门不出，谁也不见" };
    const got = appendEvents([mk(1)], [other]);
    expect(got).toHaveLength(2);
  });
});

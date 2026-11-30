import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  applySemanticChanges,
  buildSemanticPrompt,
  evidenceMatches,
  parseSemanticChanges,
  placeMoodLine,
  type SemanticScope,
} from "./semantic";
import { normalizePlaces } from "../place-ledger";

/**
 * 语义层的三道闸（2026-11-30）。
 *
 * 这一层最容易坏的地方不是"抽不出来"，是**抽出一堆正文里没有的东西**，
 * 然后世界被幻觉改写。所以测试重点全在「该丢的必须丢」。
 */

const scope: SemanticScope = {
  people: ["林舟", "沈观澜"],
  places: ["临江渡", "虞城"],
  items: ["铜牌"],
  factions: ["绣衣司"],
};

const narrative =
  "火光烧了整夜，天亮时渡口只剩焦木。他把刀埋了，往后我姓陈。他把铜牌塞进沈观澜手里。";

describe("解析：该收的收", () => {
  it("合法的 CHANGE 行原样收下，前后都能对上", () => {
    const raw = "CHANGE|place|临江渡|状态|渡口集市|烧成焦土，只剩焦木|火光烧了整夜，天亮时渡口只剩焦木";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(rejected).toHaveLength(0);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "place", who: "临江渡", field: "状态" });
    expect(changes[0].to).toContain("焦土");
  });

  it("NONE 一行 = 什么都没变，不报错", () => {
    const { changes } = parseSemanticChanges("NONE", scope, narrative);
    expect(changes).toHaveLength(0);
  });

  it("同一件事重复写只算一条", () => {
    const line = "CHANGE|place|临江渡|状态|完好|烧成焦土|火光烧了整夜，天亮时渡口只剩焦木";
    const { changes } = parseSemanticChanges(`${line}\n${line}`, scope, narrative);
    expect(changes).toHaveLength(1);
  });
});

describe("解析：该丢的必须丢（防幻觉）", () => {
  it("名字不在清单里 → 丢（模型爱编「某城」「那位大人」）", () => {
    const raw = "CHANGE|place|某城|状态|完好|烧成焦土|火光烧了整夜，天亮时渡口只剩焦木";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(changes).toHaveLength(0);
    expect(rejected[0].reason).toBe("unknown");
  });

  it("原句在正文里找不到 → 丢（这是编的）", () => {
    const raw = "CHANGE|place|虞城|状态|完好|屠城三日|虞城被屠了三天三夜，鸡犬不留";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(changes).toHaveLength(0);
    expect(rejected[0].reason).toBe("evidence");
  });

  it("抄原句时改了标点仍然算对上（字对就行）", () => {
    const raw = "CHANGE|place|临江渡|状态|完好|烧成焦土|火光烧了整夜 天亮时渡口只剩焦木";
    const { changes } = parseSemanticChanges(raw, scope, narrative);
    expect(changes).toHaveLength(1);
  });

  it("直引号抄成弯引号也算对上（2026-11-30 真机误杀）", () => {
    // 正文用的是直引号，模型抄成了中文弯引号——不能因此判它是编的
    const straight = '他把刀埋进土里。"往后我姓陈。"他对身后的人说。';
    const raw = "CHANGE|person|沈观澜|名号|沈观澜|陈九|“往后我姓陈。”";
    const { changes, rejected } = parseSemanticChanges(raw, scope, straight);
    expect(rejected).toHaveLength(0);
    expect(changes[0]).toMatchObject({ kind: "person", who: "沈观澜", to: "陈九" });
  });

  it("两句合并改写，但有一段 ≥6 字能对上 → 仍算有据（真机会这样）", () => {
    // 原文是「把刀从鞘里抽出来，埋进土里」+「往后我姓陈」两句，模型压成一句
    const raw = "CHANGE|person|沈观澜|名号|沈观澜|陈九|他把刀埋了，往后我姓陈";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(rejected).toHaveLength(0);
    expect(changes[0].to).toBe("陈九");
  });

  it("但编出来的短句过不去（5 字以下不算有据）", () => {
    const raw = "CHANGE|person|沈观澜|生死|活着|死了|他杀了城主";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(changes).toHaveLength(0);
    expect(rejected[0].reason).toBe("evidence");
  });

  it("不可逆的事写成「眼看要」→ 丢（还没发生）", () => {
    const hedged = "他退到门口，眼看渡口要塌。";
    const raw = "CHANGE|place|临江渡|状态|完好|塌了|他退到门口，眼看渡口要塌";
    const { changes, rejected } = parseSemanticChanges(raw, scope, hedged);
    expect(changes).toHaveLength(0);
    expect(rejected[0].reason).toBe("weak");
  });

  it("不可逆的事写成完成式 → 收（正文说了就算）", () => {
    const done = "天亮时他回头看，渡口已经塌了。";
    const raw = "CHANGE|place|临江渡|状态|完好|塌了|渡口已经塌了";
    const { changes } = parseSemanticChanges(raw, scope, done);
    expect(changes).toHaveLength(1);
  });

  it("类别不合法 → 丢", () => {
    const raw = "CHANGE|weather|临江渡|状态|晴|雨|火光烧了整夜，天亮时渡口只剩焦木";
    const { changes, rejected } = parseSemanticChanges(raw, scope, narrative);
    expect(changes).toHaveLength(0);
    expect(rejected[0].reason).toBe("kind");
  });
});

describe("落库：一句话，不做枚举", () => {
  it("地点状态写进 places.states，保留那句话本身", () => {
    const places = normalizePlaces({ current: "临江渡", known: ["临江渡"] });
    const { places: next, applied } = applySemanticChanges({
      places,
      round: 9,
      changes: [
        {
          kind: "place",
          who: "临江渡",
          field: "状态",
          to: "烧成焦土，只剩焦木",
          evidence: "火光烧了整夜",
        },
      ],
    });
    expect(applied).toHaveLength(1);
    expect(next.states?.["临江渡"]).toMatchObject({ brief: "烧成焦土，只剩焦木", round: 9 });
    // 原对象不被改（纯函数）
    expect(places.states).toBeUndefined();
  });

  it("人物变更进人物卡：名号只加不删", () => {
    const places = normalizePlaces({ current: "临江渡" });
    const sheets = { 沈观澜: { name: "沈观澜", role: "校尉" } };
    const out = applySemanticChanges({
      places,
      sheets,
      round: 9,
      changes: [
        { kind: "person", who: "沈观澜", field: "名号", to: "陈九", evidence: "往后我姓陈" },
      ],
    });
    expect(out.applied).toHaveLength(1);
    expect(out.sheets["沈观澜"].aliases).toEqual(["陈九"]);
    // 旧名还在（检索要用），地点一点没动
    expect(out.sheets["沈观澜"].name).toBe("沈观澜");
    expect(out.places).toBe(places);
  });

  it("写「倒下」不算死：只有正文明确写了死才死人", () => {
    const places = normalizePlaces({ current: "临江渡" });
    const out = applySemanticChanges({
      places,
      sheets: { 沈观澜: { name: "沈观澜" } },
      round: 9,
      changes: [
        { kind: "person", who: "沈观澜", field: "生死", to: "死了", evidence: "他倒下，胸口还在起伏" },
      ],
    });
    expect(out.applied).toHaveLength(0);
    expect(out.sheets["沈观澜"].dead).toBeUndefined();
    // 表里装不下的，进 overflow 交给章纲（不许静默丢）
    expect(out.overflow).toHaveLength(1);
  });

  it("明确写了死才落 dead", () => {
    const places = normalizePlaces({ current: "临江渡" });
    const out = applySemanticChanges({
      places,
      sheets: { 沈观澜: { name: "沈观澜" } },
      round: 9,
      changes: [
        { kind: "person", who: "沈观澜", field: "生死", to: "死了", evidence: "他咽了气" },
      ],
    });
    expect(out.applied).toHaveLength(1);
    expect(out.sheets["沈观澜"].dead).toBe(true);
  });

  it("所在跟着变", () => {
    const places = normalizePlaces({ current: "临江渡" });
    const out = applySemanticChanges({
      places,
      sheets: { 沈观澜: { name: "沈观澜", status: { location: "临江渡" } } },
      round: 9,
      changes: [
        { kind: "person", who: "沈观澜", field: "所在", to: "虞城", evidence: "他往虞城去了" },
      ],
    });
    expect(out.sheets["沈观澜"].status).toMatchObject({ location: "虞城" });
  });

  it("物与势还没接：不硬塞，进 overflow", () => {
    const places = normalizePlaces({ current: "临江渡" });
    const out = applySemanticChanges({
      places,
      sheets: {},
      round: 9,
      changes: [
        { kind: "item", who: "铜牌", field: "持有者", to: "沈观澜", evidence: "他把铜牌塞过去" },
      ],
    });
    expect(out.applied).toHaveLength(0);
    expect(out.overflow).toHaveLength(1);
  });
});

describe("normalizePlaces 不许把状态吃掉", () => {
  it("states 能过一遍 normalize 还在", () => {
    const p = normalizePlaces({
      current: "临江渡",
      known: ["临江渡"],
      states: { 临江渡: { brief: "只剩焦木", round: 9 } },
    });
    expect(p.states?.["临江渡"].brief).toBe("只剩焦木");
  });

  it("脏值逐条丢，不拖死整张地图", () => {
    const p = normalizePlaces({
      current: "临江渡",
      known: ["临江渡"],
      states: {
        临江渡: { brief: "", round: 9 },
        虞城: { brief: "城门换了守军", round: "x" },
      },
    });
    expect(p.states?.["临江渡"]).toBeUndefined();
    expect(p.states?.["虞城"].brief).toBe("城门换了守军");
    expect(p.states?.["虞城"].round).toBe(0);
  });

  it("老存档没有 states 时，返回的对象里不出现这个键", () => {
    const p = normalizePlaces({ current: "临江渡", known: [] });
    expect(p.states).toBeUndefined();
  });
});

describe("注入下一轮：没变过就一个字也不加", () => {
  it("变过的地点给出一行，且写明从第几轮起", () => {
    const places = normalizePlaces({
      current: "临江渡",
      known: ["临江渡"],
      states: { 临江渡: { brief: "只剩焦木", round: 9 } },
    });
    const line = placeMoodLine(places);
    expect(line).toContain("只剩焦木");
    expect(line).toContain("第 9 轮");
  });

  it("没变过时返回空串（不写「一切如常」，否则模型会解释它）", () => {
    const places = normalizePlaces({ current: "临江渡", known: ["临江渡"] });
    expect(placeMoodLine(places)).toBe("");
  });
});

describe("提示词：只读不写，且点明三条判据", () => {
  it("已知实体分类列出，禁造新名字", () => {
    const p = buildSemanticPrompt(scope);
    expect(p).toContain("临江渡");
    expect(p).toContain("沈观澜");
    expect(p).toContain("别造新的");
  });

  it("点明「明确写了结果」+「整句复制」（措辞从「原样抄一句」改过，测的是同一件事）", () => {
    const p = buildSemanticPrompt(scope);
    expect(p).toContain("明确写了结果");
    expect(p).toContain("整句复制");
    expect(p).toContain("不许把两句拼成一句");
    expect(p).toContain("NONE");
  });
});

/**
 * 接线守卫。
 *
 * 这一层最典型的死法不是抽错，是**抽出来了没人读**：
 * 状态写进库、提示词里没有那一行，玩家走过去还是集市——功能看着存在，其实全空。
 * 所以这里同时钉两端：引擎真的调了抽取，提示词真的读了状态。
 */
describe("接线：抽出来要用上", () => {
  const engine = readFileSync(join(__dirname, "../game-engine.ts"), "utf8");
  const prompts = readFileSync(join(__dirname, "../game-prompts.ts"), "utf8");

  it("引擎在回合里真的调了抽取（且能在设置里关）", () => {
    expect(engine).toContain("if (worldSettings.semanticExtract)");
    expect(engine).toContain("buildSemanticPrompt(scope)");
    expect(engine).toContain("parseSemanticChanges(raw, scope, parsed.narrative)");
    expect(engine).toContain("applySemanticChanges({");
  });

  it("地名清单带上世界书地理键（否则玩家没去过的地方，NPC 灭了也抽不出来）", () => {
    expect(engine).toContain("...geoWords");
    expect(engine).toContain("nextPlaces.current, ...geoWords");
  });

  it("抽取失败不许拖垮回合", () => {
    expect(engine).toContain("/* 抽取失败不影响本轮 */");
  });

  it("当前地点的状态进了 ctx.worldNow.placeMood", () => {
    expect(engine).toContain("placeMood: placeMoodLine(placesForNow)");
  });

  it("提示词读这一栏（否则状态在库里躺着，正文照旧）", () => {
    expect(prompts).toContain("ctx.worldNow.placeMood");
  });
});

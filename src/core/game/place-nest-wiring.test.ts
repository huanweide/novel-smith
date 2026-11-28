import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 嵌套地图接线（2026-11-28）。
 *
 * 用户要的是「这里是天临城，点击前往，前往后可点击再进入」——
 * 这条链上有四个环节，缺一个就退化成"一张坐标表"：
 *   ① 地名分层（place-grammar）
 *   ② 建树（place-tree，三层证据）
 *   ③ 地图按层输出 + 浏览焦点（saga-map / scene 接口）
 *   ④ 面板点格子区分"前往"与"进入"
 * 这里钉的是 ③④ 的接线，①② 由各自的单测管。
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("地图按层输出", () => {
  const map = read("src/core/game/saga-map.ts");

  it("输出面包屑 / 这一层 / 能进去的", () => {
    expect(map).toContain("nest?: MapNest");
    expect(map).toContain("breadcrumb: level.breadcrumb");
    expect(map).toContain("enterable: level.enterable");
    expect(map).toContain("here: current ? addressOf(tree, current) : \"\"");
  });

  it("没指定 focus 时落在「当前所在的那一层」，不是最外层", () => {
    expect(map).toContain("const autoFocus = hasFocus ? String(input.focus) : (hereNode?.parent || \"\");");
  });

  it("只在这一层里筛，别处的不混进来", () => {
    expect(map).toContain("if (inLevel.has(p)) kept.push(p);");
  });

  it("这一层一个都没留下时退回全量（不让界面变白板）", () => {
    expect(map).toContain("const placeList = (kept.length ? ranked : allPlaces).slice(0, maxCells);");
  });

  it("截断前先按权重排：砍掉的不能是「我现在站的地方」", () => {
    expect(map).toContain("const cellWeight = (p: string) => {");
    expect(map).toContain("if (p === current) return 0;");
    expect(map).toContain("const ranked = [...kept].sort(");
  });

  it("这一层的人数用全量算，不是数格子里的名字（格子封顶 12 个会少报）", () => {
    expect(map).toContain("heads: level.items.reduce((n, p) => n + (byPlace.get(p) || []).length, 0),");
  });

  it("三层证据都接上了：显式归属 / 字面包含 / 世界书正文", () => {
    expect(map).toContain("buildPlaceTree(allPlaces, input.placeParents, loreText)");
    expect(map).toContain("input.placeMeta?.[p]?.content");
  });
});

describe("浏览焦点不改存档", () => {
  const route = read("src/app/api/game/scene/route.ts");
  const scene = read("src/lib/game-scene.ts");

  it("focus 走 query 参数", () => {
    expect(route).toContain('req.nextUrl.searchParams.get("place")');
    expect(route).toContain("loadScene(sessionId, { focus })");
  });

  it("loadScene 只把它传给地图，不写回 places.current", () => {
    expect(scene).toContain("focus: focus,");
    // 焦点不是位置：不许出现"读了 focus 就改 current"的写法
    expect(scene).not.toContain("current: focus");
  });

  it("世界书正文带进地图（判归属要用）", () => {
    expect(scene).toContain("content: String(l.content || \"\").slice(0, 300)");
    expect(scene).toContain("placeParents: ext.places?.parents || null");
  });
});

describe("面板：前往与进入分开", () => {
  const panel = read("src/components/game/saga/SagaMapPanel.tsx");

  it("在自己脚下且有下级 → 进入；在别处 → 前往；在自己脚下没下级 → 什么也不做", () => {
    expect(panel).toContain("const tapCell = (place: string) => {");
    expect(panel).toContain("if (isHere) {");
    expect(panel).toContain("if (enterable.has(place)) gotoLevel(place);");
    expect(panel).toContain("onGoto?.(place);");
    // 已经在这儿又没有里间时不再发一轮"前往我现在站的地方"（白烧模型）
    expect(panel).toMatch(/if \(isHere\) \{\s*if \(enterable\.has\(place\)\) gotoLevel\(place\);\s*return;\s*\}/);
  });

  it("面包屑可点回上层", () => {
    expect(panel).toContain("onClick={() => gotoLevel(\"\")}");
    expect(panel).toContain("onClick={() => gotoLevel(name)}");
  });

  it("换了地方就把焦点收回（人走了还停在上一个下钻里是 bug）", () => {
    expect(panel).toContain("gotoLevel(null);");
    // 首次挂载不能收回：否则刚按 URL 里的 mapplace 打开的那一层会被自己清掉
    expect(panel).toContain("lastPlaceRef");
    expect(panel).toMatch(/if \(lastPlaceRef\.current === undefined\) \{/);
  });
});

describe("远行不拦人，但要写路", () => {
  const engine = read("src/core/game/game-engine.ts");
  const prompts = read("src/core/game/game-prompts.ts");

  it("这一趟多远在组 prompt 之前算（模型才知道该写多长）", () => {
    expect(engine).toContain("const travelNote = (() => {");
    expect(engine).toContain("travelNote: travelNote.note,");
    // 提示词里那句是"不许一句话就到"，不是"不许去"
    expect(prompts).toContain("input.travelNote?.trim()");
  });

  /**
   * 口头出行也要算（2026-11-28 自查）。
   *
   * 点格子的远行会写路上，自己打字说「我去青州」却一句"次日到了"就过去了——
   * 因为那时只看了 `input.travelTo`，而打字这条路它是空的。
   * 更糟的是引擎照样改了 places.current：存档里人已经在青州，正文里他还在收拾行装。
   */
  it("自己打字说要去，也算远近、也要说「已经动身」", () => {
    expect(engine).toContain('const spoken = explicit');
    expect(engine).toContain("detectTravelIntent(input.actionText || \"\", poolNames, now?.current || \"\")");
    expect(engine).toContain("...(travelNote.spokenTo ? { travelTo: travelNote.spokenTo } : {}),");
  });

  it("地名词表只有一份算法（两处各写一份必漂）", () => {
    expect(engine).toContain("function geoWordsOf(");
    expect(engine.match(/geoWordsOf\(/g)?.length).toBeGreaterThanOrEqual(2);
    // 旧的内联写法不许再生
    expect(engine).not.toContain("const geoRaw = Array.from(");
  });
});

/**
 * 前置地理骨架（2026-11-28）。
 *
 * 用户原话：「至少地区需要前置设定，比如这里是东荒-天神州-天临城 三个嵌套」。
 * 这条链要在**建本那一刻**就写进档案，开局第一次打开地图就是三层——
 * 不是等玩家走到、也不是等正文恰好提到才补。
 */
describe("前置地理骨架的接线", () => {
  const route = read("src/app/api/game/saga/route.ts");
  const engine = read("src/core/game/game-engine.ts");
  const setup = read("src/app/gamesaga/setup/page.tsx");
  const worldSetup = read("src/core/game/world-setup.ts");

  it("建本时把 geoChain 存进快照（原样存，解析放用的时候）", () => {
    expect(route).toContain("...(body.geoChain ? { geoChain: body.geoChain } : {})");
    expect(route).toContain("derivedChain.length ? { geoChain: derivedChain } : {}");
  });

  it("派生本从项目 geography 标题推骨架", () => {
    expect(route).toContain("chainFromLoreTitles(");
    expect(route).toContain('filter((l) => String(l.category || "") === "geography")');
  });

  it("开局第一件事：骨架落地成真实的地点关系", () => {
    expect(engine).toContain("const geo = parseGeoChain(snap?.geoChain);");
    expect(engine).toContain("base.places = normalizePlaces({");
    expect(engine).toContain("parents: { ...geo.parents, ...(inherit.parents || {}) }");
    // 只登记骨架，不设 current——"此刻在哪"该由第一轮正文决定
    expect(engine).toContain("current: inherit.current,");
  });

  it("建本页能填，也能从「地理据点」卡里认出来", () => {
    expect(setup).toContain("const [geoChain, setGeoChain] = useState(\"\");");
    expect(setup).toContain("buildSagaPayload(adopted, { title, geoChain })");
    expect(worldSetup).toContain("const typedChain = String(opts.geoChain || \"\").trim();");
    expect(worldSetup).toContain("...(geoChain ? { geoChain } : {})");
  });
});

describe("往外看：最外层是世界的名字", () => {
  const map = read("src/core/game/saga-map.ts");
  const panel = read("src/components/game/saga/SagaMapPanel.tsx");

  it("nest 带 world，面包屑第一格是世界名", () => {
    expect(map).toContain("world: String(input.worldName || \"\").trim().slice(0, 40)");
    expect(panel).toContain("{nest?.world || \"外面\"}");
    expect(panel).toContain("onClick={() => gotoLevel(\"\")}");
  });

  it("世界名从快照的 bookName 来（不是游戏本标题——标题可能带「游戏本 ·」前缀）", () => {
    const scene = read("src/lib/game-scene.ts");
    expect(scene).toContain('worldName: String(snap?.bookName || "").trim()');
    // 快照只解析一次：派生本的快照装着全部章节正文，一局解析三遍是白烧
    expect(scene.match(/JSON\.parse\(saga\.sourceSnapshot\)/g)?.length).toBe(1);
  });
});

describe("骨架地名不能被分量判据挡掉", () => {
  it("有下级的地方必上（不然写进去也点不到）", () => {
    const map = read("src/core/game/saga-map.ts");
    expect(map).toContain("const hasKids = childrenOf(tree, p).length > 0;");
    expect(map).toContain("? hasKids || worthMapping({");
  });
});

describe("骨架补齐是幂等的，不只在新开局那一刻", () => {
  const engine = read("src/core/game/game-engine.ts");

  it("已有会话也要补（改造前开的局、建本时漏写、跨章新会话）", () => {
    expect(engine).toContain("session = await ensureGeoSeeded(session, saga.sourceSnapshot);");
    expect(engine).toContain("async function ensureGeoSeeded<");
    // 有骨架就不动：玩家改过的归属不该被每次开局重置
    expect(engine).toContain('if (Object.keys(places.parents || {}).length > 0) return session;');
    // 只补骨架，不动 current
    expect(engine).toContain("current: places.current,");
    // 走 mergeExtensions 而不是整列覆盖
    expect(engine).toContain("mergeExtensions(session.extensions, { places: next })");
  });
});

describe("往外看：空串是「我要看最外层」，不是「没指定」", () => {
  const map = read("src/core/game/saga-map.ts");
  const scene = read("src/lib/game-scene.ts");
  const panel = read("src/components/game/saga/SagaMapPanel.tsx");

  it("后端把 null（没指定）和空串（看最外层）分开", () => {
    expect(map).toContain("const hasFocus = input.focus !== undefined && input.focus !== null;");
    expect(map).toContain("const autoFocus = hasFocus ? String(input.focus) : (hereNode?.parent || \"\");");
    // getScene 不把空串吞成 null
    expect(scene).toContain('focus: focus,');
    expect(scene).not.toContain('focus: focus || null');
  });

  it("前端也从 URL 的「有没有这个参数」判，而不是「值真不真」", () => {
    expect(panel).toContain('return p.has("mapplace") ? (p.get("mapplace") || "") : null;');
    expect(panel).toContain('if (focus !== null) qs.set("place", focus);');
  });
});

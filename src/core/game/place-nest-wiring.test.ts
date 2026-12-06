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
  /**
   * 2026-12-02 翻面：前往与进入的交互整体搬进了全屏地图（SagaMapFull），
   * 窄栏只留「所在 + 展开入口 + 这儿有什么」。守卫跟着交互搬，钉法不变：
   * 字面量钉在新实现上，行为丢了测试就红。
   */
  const full = read("src/components/game/saga/SagaMapFull.tsx");
  const panel = read("src/components/game/saga/SagaMapPanel.tsx");

  it("在别处 → 前往（带提示词）；在自己脚下 → 不发前往（白烧模型的老坑不再踩）", () => {
    expect(full).toContain("onGoto(sel.name, hint.trim() || undefined)");
    expect(full).toContain('isHere(selId!) ? "就在脚下" : "前往"');
    // 脚下这格：按钮直接禁用，点了没反应就是没反应（不是多发一轮）
    expect(full).toContain("disabled={busy || isHere(selId!)}");
    // 窄栏不 own 全屏地图了（2026-12-02 翻面）：展开＝跳独立页，前往的机器在游戏页
    expect(panel).toContain("router.push(`/gamesaga/${sagaId}/map?session=${encodeURIComponent(sessionId)}`)");
    expect(panel).not.toContain("SagaMapFull");
  });

  it("点块＝选定；徽标＝进入下一层；两条路不许合成一条", () => {
    // 块本体：选定（stopPropagation，别冒泡到「点空白回上层」）
    expect(full).toContain("if (selected) return;");
    expect(full).toContain("select(t.name);");
    // 徽标：进入（同样 stopPropagation——点徽标不该同时选定）
    expect(full).toContain("enter(t.name);");
    expect(full.match(/stopPropagation/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("Esc 逐级退：选定 → 上一层 → 收起", () => {
    expect(full).toContain("if (selId) return clearSel();");
    expect(full).toContain('const parent = data?.nodes[focusId]?.parent || "";');
    expect(full).toContain("onClose();");
  });

  it("面包屑可点回上层；所在高亮跟着权威位置走（props 空时兜底 map API 的 current）", () => {
    expect(full).toContain("onClick={() => enter(b.name)}");
    // 真机踩过：page 侧 places 没轮到更新时 props 是空的，「身在」「所在」徽标全空
    expect(full).toContain('const current = currentPlace || data?.current || "";');
    expect(full).toContain("const isHere = (name: string) => !!current && name === current;");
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
    expect(setup).toContain("buildSagaPayload(adopted, {");
    expect(setup).toContain("geoChain,");
    expect(worldSetup).toContain("const typedChain = String(opts.geoChain || \"\").trim();");
    expect(worldSetup).toContain("...(geoChain ? { geoChain } : {})");
  });
});

describe("往外看：最外层是世界的名字", () => {
  const map = read("src/core/game/saga-map.ts");
  const full = read("src/components/game/saga/SagaMapFull.tsx");
  const scene = read("src/lib/game-scene.ts");

  it("全屏地图面包屑第一格是世界名；窄栏的所在地址也带世界（从 map.nest 来）", () => {
    expect(map).toContain('world: String(input.worldName || "").trim().slice(0, 40)');
    expect(full).toContain('data.world || "世界"');
  });

  it("世界名从快照的 bookName 来（不是游戏本标题——标题可能带「游戏本 ·」前缀）", () => {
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
  const full = read("src/components/game/saga/SagaMapFull.tsx");

  it("后端把 null（没指定）和空串（看最外层）分开", () => {
    expect(map).toContain("const hasFocus = input.focus !== undefined && input.focus !== null;");
    expect(map).toContain('const autoFocus = hasFocus ? String(input.focus) : (hereNode?.parent || "");');
    // getScene 不把空串吞成 null
    expect(scene).toContain('focus: focus,');
    expect(scene).not.toContain('focus: focus || null');
  });

  /**
   * 2026-12-02 翻面：URL 的 mapplace 参数随窄栏格子表一起删了。
   * 全屏地图每次打开都从世界根层看起（focusId 初始空串），浏览位置不进 URL——
   * 「从哪层开始看」由树的 autofocus（scene 接口）决定，前端不再有一份自己的判法。
   */
  it("全屏地图的浏览焦点是本地状态，根层用空串表示（不再从 URL 读）", () => {
    expect(full).toContain('const [focusId, setFocusId] = useState(""); // ""＝世界根层');
    expect(full).not.toContain("mapplace");
  });
});

describe("地图独立页：外接前端入口（2026-12-02 用户令「外接也有一个前端入口」）", () => {
  const page = read("src/app/gamesaga/[sagaId]/map/page.tsx");

  it("URL 直达；没带局就自动挑最近玩的那一局（与游戏页「接着玩」同一套偏好）", () => {
    expect(page).toContain('sp.get("session")');
    expect(page).toContain('live.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0]');
  });

  it("「前往」不在这一页发正文：目的地填回游戏页输入框（回合机器只此一家，不从地图偷偷发）", () => {
    expect(page).toContain("goto: text");
    expect(page).not.toMatch(/\bact\(/);
  });

  it("游戏页接住：顶栏有直达按钮；URL 的 goto 只填输入框、用完即清，不偷偷发", () => {
    const play = read("src/app/gamesaga/[sagaId]/page.tsx");
    expect(play).toContain("/gamesaga/${sagaId}/map");
    expect(play).toContain('new URLSearchParams(window.location.search).get("goto")');
    expect(play).toContain('window.history.replaceState(null, "", window.location.pathname)');
  });
});

describe("地点生图开关（2026-12-02 用户令「设置可开此生图项」）", () => {
  it("四处同闸：设置页能关、settings API 认这个字段、map API 带 imageOn、POST 直接 409", () => {
    const mapRoute = read("src/app/api/game/map/route.ts");
    const imgRoute = read("src/app/api/game/places/image/route.ts");
    const settingsApi = read("src/app/api/settings/route.ts");
    const settingsPage = read("src/app/settings/page.tsx");
    expect(mapRoute).toContain("imageOn: await placeImageEnabled()");
    expect(imgRoute).toContain("placeImageEnabled()");
    expect(imgRoute).toContain("status: 409");
    expect(settingsApi).toContain("data.placeImage = placeImage");
    expect(settingsPage).toContain("setPlaceImage(e.target.checked)");
  });

  it("开关关掉只收按钮，已画的图仍能看（GET 不设闸）", () => {
    const imgRoute = read("src/app/api/game/places/image/route.ts");
    const getBody = imgRoute.split("export async function GET")[1]?.split("export async function POST")[0] || "";
    expect(getBody).not.toContain("placeImageEnabled");
    // 前端：按钮挂在 imageOn 上，图的 <img> 渲染不挂
    const full = read("src/components/game/saga/SagaMapFull.tsx");
    expect(full).toContain("data?.imageOn !== false");
    expect(full).toContain("/api/game/places/image?sessionId=${encodeURIComponent(sessionId)}&place=${encodeURIComponent(t.name)}");
  });

  it("世界层回退不抹图：快照恢复 places 时，地点图版本号与回退前的并集保留", () => {
    // 真机踩过：回退一轮，版本号跟着快照回到过去，图还在盘上却再也不显示
    const stateRoute = read("src/app/api/game/state/route.ts");
    expect(stateRoute).toContain("avatarsMerged");
    expect(stateRoute).toContain("{ ...(snapPlaces.avatars || {}), ...(nowPlaces.avatars || {}) }");
  });

  it("搬家与改名不丢图：travelTo 全账摊开、简称升级全账改名", () => {
    const ledger = read("src/core/game/place-ledger.ts");
    // 换行符因平台而异（CI 是 LF，本地 Windows 检出常是 CRLF）：断言只认代码本身
    expect(ledger.replace(/\r\n/g, "\n")).toContain("...p,\n      current: to,");
    expect(ledger).toContain("const avatars = renameKey(p.avatars) as PlaceState[\"avatars\"];");
  });
});

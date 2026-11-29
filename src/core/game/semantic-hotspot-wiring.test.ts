import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isGenericName, shouldAdmitCard } from "./character-admission";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 语义检测 · 接线门禁（2026-11-25）
 *
 * 用户报的三个症状都是「代码在、接线断」的静默失效：
 *   ① 角色卡对比度太低/看不到   ② 正文语义点击功能没了   ③ 新角色不变成可交互卡
 * 这里把「功能必须在哪几处真的连上」钉成断言——只写组件没人调用，
 * 或实时检测到实体却没进名册，测试就红。
 */
describe("语义热点 · 接线（正文人名可点 → 弹角色卡 → 新角色落卡）", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const css = read("src/app/globals.css");
  const charsRoute = read("src/app/api/game/saga/[sagaId]/characters/route.ts");

  it("① game-hotspot 有独立可读样式（不是只剩一个 Tailwind 淡色类）", () => {
    expect(css).toContain(".game-hotspot {");
    // 纸本皮肤下必须给明确字色、指针手势与悬停实底——否则"看起来像正文"没人点
    expect(css).toMatch(/\.game-hotspot\s*\{[^}]*cursor:\s*pointer/);
    expect(css).toMatch(/\.game-hotspot\s*\{[^}]*color:\s*var\(--zm-zhu/);
    expect(css).toContain(".game-hotspot:hover");
    expect(css).toMatch(/\.game-hotspot:hover[^}]*background:\s*var\(--zm-zhu/);
  });

  it("② 正文段落真的把可点词典渲染成可点热点（2026-11-27 起按类型分色）", () => {
    expect(page).toContain("renderHotspots(para, hotspotIndex, pickHotspot)");
    expect(page).toContain("className={`game-hotspot game-hotspot-${kind}");
    // 点热点 → 打开角色卡（setInteractChar → PersonPanel open）
    expect(page).toContain("onPick(p)");
  });

  it("③ 实时 NE| 检测到的实体当场进 entities（不等轮末）", () => {
    expect(page).toContain('line.startsWith("NE|")');
    expect(page).toMatch(/NE\|[\s\S]*?setEntities\(\(prev\)/);
    // 中文类型归一为英文枚举，否则 charEntities 过滤永远为空（2026-11-26 兼容英文枚举入参）
    expect(page).toContain('type === "角色" || type === "人物" || type === "character"');
  });

  it("④ 新角色同步落角色卡，泛称挡在门外", () => {
    expect(page).toContain("persistDetectedCharacter(sagaId, name, type, desc)");
    expect(page).toContain("isGenericName(name)");
    // 落卡走合并 PATCH，幂等不覆盖玩家手填
    expect(page).toMatch(/persistDetectedCharacter[\s\S]*?method:\s*"PATCH"/);
  });

  it("⑤ 角色卡接口合并三方来源且准入挡泛称（店小二不立卡）", () => {
    expect(charsRoute).toContain("shouldAdmitCard(c.name");
    expect(charsRoute).toContain("sheets: ordered");
    expect(isGenericName("店小二")).toBe(true);
    expect(isGenericName("苏绾")).toBe(false);
    expect(shouldAdmitCard("苏绾")).toBe(true);
    expect(shouldAdmitCard("店小二")).toBe(false);
    // 作者写过简介的泛称角色放行
    expect(shouldAdmitCard("老者", { hasBrief: true })).toBe(true);
  });

  it("⑥ 点开未落卡的新角色有兜底简介（entities.description → fallbackBrief）", () => {
    expect(page).toContain("fallbackBrief={interactChar");
    expect(page).toContain("entities.find((e) => e.name === interactChar)?.description");
  });

  it("⑦ 「我的角色」面板不再自动弹（入口在出发前/顶栏/左栏，自动弹只会盖住正文）", () => {
    // 2026-11-27 第三次改：前两次（ref 挡、localStorage 记忆）都还在"自动弹"这条路上，
    // 真机最常用的"继续玩"一进来就被遮罩压暗、半透明面板压在正文上。
    // 现在彻底不自动弹，只保留 localStorage 标记的清理。
    expect(page).toContain("novel-smith:sheet-prompted:");
    // 只看 load()：玩家自己点开面板（左栏名录 / 顶栏）当然还允许
    const loadBlock = page.slice(
      page.indexOf("const load = useCallback"),
      page.indexOf("const load = useCallback") + 2200
    );
    expect(loadBlock).not.toContain("setSheetOpen(true)");
    expect(page).toContain("角色卡面板**不再自动弹**");
  });

  // ── 2026-11-26 第二轮：换人闸门 / 接着玩 / 语义降级 ──

  it("⑧ 瞬间换人后门已封：顶栏下拉禁用、无限时 PATCH playAsName", () => {
    expect(page).toContain("disabled={!protagonistDead}");
    expect(page).toContain("换人锁定：主角死亡判定成立后才可换视角");
    // 旧的 setPlayAs（随时 PATCH）已删除，只留注释说明
    expect(page).not.toContain("const setPlayAs = async");
    const panel = read("src/components/game/saga/CharacterSheetPanel.tsx");
    expect(panel).toContain("if (!name || !protagonistDead) return;");
    expect(panel).toContain("主角已殁 · 选择故事如何继续");
  });

  it("⑨ 服务端换人闸门：死亡判定 + 两分支 + 账归档", () => {
    const route = read("src/app/api/game/saga/[sagaId]/switch-view/route.ts");
    expect(route).toContain('mode !== "accept-death" && mode !== "take-over"');
    expect(route).toContain("!!sheets[viewer]?.dead");
    expect(route).toContain("resolveViewerSwitch(");
    expect(route).toContain("narrativeMode: result.narrativeMode");
    // 主角活着的请求被拒（400），不是静默放行
    expect(route).toContain("status: 400");
  });

  it("⑩ 进本自动接着玩（有进度的章），且 ?fresh=1 优先", () => {
    expect(page).toContain("const autoResumedRef = useRef(false)");
    expect(page).toContain("c.sessionId && c.sessionRound > 0");
    expect(page).toContain("void resumeChapter(resumable)");
    expect(page).toContain('window.location.search).get("fresh") === "1"');
  });

  // ── 2026-11-26 第三轮：流式时序 / 判定位置 / 语义常驻 / 改名 / 按钮区分 ──

  it("⑰ 老正文补扫：反复出现的称呼进热点，并按归组结果落同一张卡", () => {
    const names = read("src/core/game/semantic-names.ts");
    expect(names).toContain("scanRepeatedAddresses");
    expect(names).toContain("PREFIX_NAME");
    expect(names).toContain("STOP_WORDS");
    expect(page).toContain("scanRepeatedAddresses(turns.map((t) => t.narrative)");
    // 2026-11-26：补扫不再各自建卡，先归组（老黄=老九=黄老九）再落一张
    expect(page).toContain("...addressGroups.flatMap((g) => [g.primary, ...g.aliases])");
    expect(page).toContain("scannedBrief(interactChar)");
  });

  it("⑫ 选择先行：玩家一提交就渲染占位轮，流式正文挂其下，done 同 id 顶替", () => {
    expect(page).toContain("const [pendingTurn, setPendingTurn]");
    expect(page).toContain("setPendingTurn({ round: round + 1, playerAction: actionText })");
    expect(page).toContain("id={`turn-${pendingTurn?.round ?? (round + 1)}`}");
    expect(page).toContain("setPendingTurn(null); // 占位块交给正式 turn");
    // 被拦下/异常/开新章都要清占位，不能留鬼影
    expect(page).toContain("setPendingTurn(null); // 被拦下");
  });

  it("⑬ 判定面板贴正文右侧书口，不居中盖正文；窄屏收底部", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain(".dice-panel-in {");
    expect(css).toMatch(/\.dice-panel-in\s*\{[^}]*right:\s*74px/);
    expect(css).toMatch(/@media \(max-width: 900px\)[\s\S]*?\.dice-panel-in[\s\S]*?bottom:\s*8px/);
    expect(page).toContain('data-dice-state={dice.rolling ? "rolling" : "result"}');
  });

  it("⑭ 语义检测名字常驻，不随 entities 清空；prompt 要求每轮列出场角色", () => {
    expect(page).toContain("const [detectedNames, setDetectedNames]");
    expect(page).toContain("setDetectedNames((prev) => prev.includes(name) ? prev : [...prev, name])");
    expect(page).toContain("...detectedNames, // 语义检测到的名字常驻");    const prompts = read("src/core/game/game-prompts.ts");
    // 2026-11-27 改硬：从"同样要列"改成"每轮出场每轮都要列"（前者被模型读成可省）
    expect(prompts).toContain("老角色每轮出场每轮都要列");
  });

  it("⑮ 世界可改名（点击标题→PATCH title→刷新）", () => {
    expect(page).toContain("const [editingTitle, setEditingTitle]");
    expect(page).toContain("body: JSON.stringify({ title: next })");
    expect(page).toContain("title=\"点击给这个世界改名\"");
  });

  it("⑯ 语/交 按钮有视觉区分与用法说明", () => {
    expect(page).toContain("zm-edge-btn-voice");
    expect(page).toContain("zm-edge-btn-social");
    expect(page).toContain("说话方式：给所有对话定一个调子");
    // 2026-11-26：入口从「交互/社会关系」改叫「走动」——它装的是 13 个动作，
    // 不是一张关系表；NPC 也会自己动，不是只等玩家点。
    expect(page).toContain("<b>交</b><small>走动</small>");
    // 2026-11-29 文案规范（用户：「不能使用口语化前端」）：这句改成书面，
    // 但守的还是同一件事——NPC 有自主行动，不是站在原地等指令。
    expect(page).toContain("NPC 依自身动机行动，并非原地等待指令");
    const css = read("src/app/globals.css");
    expect(css).toContain(".zm-edge-btn-voice {");
    expect(css).toContain(".zm-edge-btn-social {");
  });

  it("⑪ 未建卡角色语义降级（路人·简介），不报错不空白", () => {
    const person = read("src/components/game/saga/PersonPanel.tsx");
    expect(person).toContain("semanticBrief(name");
    expect(person).toContain("semantic.title");
    const chars = read("src/app/api/game/saga/[sagaId]/characters/route.ts");
    expect(chars).toContain("viewRelations"); // 换视角账归档字段落库
  });

  // ── 2026-11-26 第四轮：#310 修复 / 别名定向 / 补扫落卡 / 检测统计 / 物品进世界卡 / 书口五键 ──

  it("⑱ React #310 修复：PersonPanel 所有 hook 都在两处早退 return 之前", () => {
    const person = read("src/components/game/saga/PersonPanel.tsx");
    const firstEarlyReturn = person.indexOf("if (!open || !name) return null;");
    // 头像自动生成 effect（最后一个 hook）必须在早退之前——此前放后面导致 hook 数不一致崩溃
    const avatarEffect = person.indexOf("void postAvatar({ generate: true, roll: Date.now() }, \"gen\")");
    expect(avatarEffect).toBeGreaterThan(0);
    expect(avatarEffect).toBeLessThan(firstEarlyReturn);
    // postAvatar 定义也在早退之前，避免 TDZ
    const postAvatarDef = person.indexOf("const postAvatar = async (");
    expect(postAvatarDef).toBeLessThan(firstEarlyReturn);
    // self 只在早退前定义一次（此前早退后重复定义）
    expect(person.match(/const self = !!isSelf \|\| !!sheet\?\.isPlayer/g) || []).toHaveLength(1);
  });

  it("⑲ 别名定向：点名字先过本地归组，再退回卡上显式 aliases", () => {
    expect(page).toContain("addressGroups.find((g) => g.primary === raw || g.aliases.includes(raw))");
    expect(page).toContain("resolveSemanticTarget(raw, saga?.sheetAliases || [])");
    /* 2026-11-28：点名字不再直接 setInteractChar——先过 openSomeone，
       是主角就开他的角色卡（主角不能对自己发起交互）。 */
    expect(page).toContain("openSomeone(target)");
    expect(page).toContain("name === me");
    expect(page).toContain("setSheetName(me)");
    const detail = read("src/app/api/game/saga/[sagaId]/route.ts");
    expect(detail).toContain("sheetAliases:");
    const chars = read("src/app/api/game/saga/[sagaId]/characters/route.ts");
    expect(chars).toContain('"aliases"'); // PATCH 白名单放行
    const aliasMod = read("src/core/game/semantic-alias.ts");
    expect(aliasMod).toContain("绝不靠字猜");
    expect(aliasMod).toMatch(/via: "none"/); // 没证据就原样返回
  });

  it("⑳ 补扫称呼先归组成一张卡（老黄=老九=黄老九），别名写进同一张，只落一次", () => {
    expect(page).toContain("scanCardSettledRef");
    expect(page).toContain("groupAddresses(turns.map((t) => t.narrative), scannedAddresses)");
    expect(page).toContain('void persistDetectedCharacter(sagaId, g.primary, "character", scannedBrief(g.primary), {');
    expect(page).toContain("aliases: g.aliases");
    expect(page).toMatch(/scanCardSettledRef\.current\.has\(key\)/);
  });

  it("㉑ 语义检测只在后台：前台不摆统计面板，只留会消失的彩色浮体", () => {
    // 用户口径（2026-11-26）：「这个玩意是后台的，不放前台」
    expect(page).not.toContain('data-testid="semantic-audit"');
    expect(page).not.toContain('className="sa-panel"');
    expect(page).not.toContain("detectionSummary");
    const css = read("src/app/globals.css");
    expect(css).not.toContain(".sa-panel {");
    // 玩家能看见的只有浮体：一条一色、4 秒自散
    expect(page).toContain('className="zm-float-stack"');
    expect(page).toContain(", 4000);");
  });

  it("㉒ 物品检测 → 世界卡 item 类链路真实存在（后端落卡 + 前端同源反馈）", () => {
    const sync = read("src/core/game/narrative/sync.ts");
    expect(sync).toContain('category: "item", source: "item"');
    expect(page).toContain("已入世界卡");
    const narrativeTest = read("src/core/game/narrative/narrative.test.ts");
    expect(narrativeTest).toContain('gainedItems: ["屠龙刀"]');
  });

  it("㉔ 正文右侧信息流：一条一色、4秒自散、限流、骰盘打开时让位", () => {
    // 4 秒后自己消失（用户："显示一会后可消失"）
    expect(page).toContain(", 4000);");
    // 限流 6 条，不铺满正文
    expect(page).toContain(".slice(-6)");
    // 骰盘打开时 info-flow 让位，不与投掷动画抢戏
    expect(page).toContain('data-dice={dice ? "1" : "0"}');
    const css = read("src/app/globals.css");
    expect(css).toContain('.zm-float-stack[data-dice="1"] { opacity: 0; pointer-events: none; }');
    expect(css).toMatch(/\.zm-float-stack\s*\{[^}]*max-height:\s*44vh/);
    // 角色卡新定义实时可见（NE| + 补扫两条路径都发"角色卡·X"）
    expect(page).toContain("角色卡·${name}");
    expect(page).toContain("角色卡·${g.primary}${aliasNote}");
    expect(page).toContain("（又名${g.aliases.slice(0, 3).join(\"/\")}）");
  });

  it("㉖ 新卡不再是白板：落卡后按正文自动做初步档案（串行/每卡一次/队列上限）", () => {
    expect(page).toContain("presetQueueRef");
    expect(page).toContain("presetSettledRef");
    expect(page).toContain("const pumpPreset = useCallback");
    // 只对新卡跑（PATCH 返回 created），已存在的卡不重复烧模型
    expect(page).toContain("if (data?.created && !presetSettledRef.current.has(name)");
    expect(page).toContain("presetQueueRef.current.length < 6");
    expect(page).toContain("characters/autofill");
    expect(page).toContain("这是正文里刚出现的人");
    const chars = read("src/app/api/game/saga/[sagaId]/characters/route.ts");
    expect(chars).toContain("created: !existed");
  });

  it("㉗ 不在身边 → 寄信：不再 409，信落账等回合，前端显示驿站提示", () => {
    const chat = read("src/app/api/game/world/chat/route.ts");
    // 不在场不再直接拒绝
    expect(chat).toContain("let needLetter = false");
    expect(chat).toContain("needLetter = true");
    expect(chat).not.toMatch(/if \(!gate\.allowed && !coLocated\) \{\s*return json\(\{ ok: false, error: gate\.reason \}, 409\)/);
    // 信先躺着（awaiting），回复等回合推进
    expect(chat).toContain('status: "awaiting" as const');
    expect(chat).toContain('type: "letter"');
    expect(chat).toContain("arriveRound");
    // 隔两回合能收到回信，否则远距离永远单向
    expect(chat).toContain("sinceLast >= 2");
    expect(chat).toContain("letterArrives = true");
    expect(chat).toContain("他隔了两回合才收到你寄来的信");
    const center = read("src/components/game/saga/ChatCenter.tsx");
    expect(center).toContain('evt.type === "letter"');
    // 选定人就能写（远近只决定即时/驿站，不决定能不能开口）
    expect(center).toContain("const canWrite = !!active;");
  });

  it("㉘ 背包改网格：类别筛选 + 一格一件 + 数量角标 + 悬停操作", () => {
    expect(page).toContain("const [backpackCat, setBackpackCat]");
    expect(page).toContain('className="bp-cats"');
    expect(page).toContain('className="bp-grid"');
    expect(page).toContain("bp-cell bp-${cat}");
    expect(page).toContain('className="bp-qty"');
    expect(page).toContain('className="bp-ops"');
    const css = read("src/app/globals.css");
    expect(css).toContain(".bp-grid {");
    expect(css).toMatch(/\.bp-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4/);
    expect(css).toContain(".bp-cell.bp-equipment");
    expect(css).toContain(".bp-cell:hover .bp-ops");
  });

  it("㉙ 本事页：能力按门类成条目（武/术/体/艺/杂），不是一排 chips", () => {
    const person = read("src/components/game/saga/PersonPanel.tsx");
    expect(person).toContain("const SKILL_KINDS");
    expect(person).toContain('className="zp-skills"');
    expect(person).toContain("zp-skill-tag");
    expect(person).toContain("不判断强弱");
    const css = read("src/app/globals.css");
    expect(css).toContain(".zp-skills {");
    expect(css).toContain(".zp-skill-tag.martial");
  });

  it("㉚ 物品详情：点格子开来历/状态/操作，永远读当前背包那一件", () => {
    expect(page).toContain("const [itemDetail, setItemDetail]");
    expect(page).toContain("const detailItem = useMemo");
    expect(page).toContain("setItemDetail(i)");
    expect(page).toContain('className="bp-detail-mask"');
    expect(page).toContain('className="bp-detail-rows"');
    // 用/丢按钮不能冒泡触发详情
    expect(page).toContain("e.stopPropagation(); useItem(i, action)");
    const css = read("src/app/globals.css");
    expect(css).toContain(".bp-detail {");
    expect(css).toContain(".bp-detail-rows dt");
  });

  it("㉕ 生成完成后兜底落卡：done.newEntities 里漏打 NE| 的新角色也建卡", () => {
    // 在 done 回调里，对未走 NE| 的新实体补一次 persistent
    expect(page).toMatch(/for \(const ne of done\.newEntities \|\| \[\]\) \{[\s\S]*?persistDetectedCharacter/);
    expect(page).toContain("生成完成兜底落卡");
  });

  it("㉓ 书口五键（笺/语/交/世/≡）统一两行视觉，不再有单字弱化按钮", () => {
    for (const cls of ["zm-edge-btn-chat", "zm-edge-btn-voice", "zm-edge-btn-social", "zm-edge-btn-world", "zm-edge-btn-menu"]) {
      expect(page).toContain(cls);
      const css = read("src/app/globals.css");
      expect(css).toContain(`.${cls} {`);
    }
    // 笺/世/≡ 也改成了 b+small 两行
    expect(page).toContain("<b>笺</b><small>往来</small>");
    expect(page).toContain("<b>世</b><small>推演</small>");
    expect(page).toContain("<b>≡</b><small>行囊</small>");
  });
});

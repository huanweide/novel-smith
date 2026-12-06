/**
 * 游戏模式的「世界设定」口径（v3.1.172）
 *
 * 为什么单独有这一份：游戏模式不是小说的一条分支，它是另一件事——
 * 作者写书要定章纲、伏笔、节奏；玩家进世界要定「这是什么规则的地方、我扮演谁、
 * 已经发生过什么」。两者都用聊天＋卡片，但聊的东西不能是同一套话。
 *
 * 复用小说的 11 步**底层枚举**（API / 卡片 / 已采纳都按这个走），
 * 只替换步骤名、引导问题、开场方向——这就是"大幅参考，但页面不一样"。
 */
import type { AdoptedItem, ExploreStep } from "@/core/explore/types";
import { ALL_WORLD_CATEGORIES } from "@/lib/world-category-classifier";
import { looksLikePersonName } from "./character-admission";
import { chainsFromMapCards } from "./geo-chain";

/**
 * 游戏世界的设定顺序——前后是依赖关系，不是十个孤立的问题：
 * 先有地方（map）才谈得上谁占着它（factions）；先有力量与代价（power_system）
 * 才写得出"已经发生过的事"（plot_thread）为什么会有那个后果；有了这段旧事，
 * 才知道"你现在是谁"（protagonist）、"你凭什么"（golden_finger）、"谁在逼你"（core_conflict）。
 * 不使用货币体系：那是小说的经济账，游戏里用不上。
 */
export const WORLD_SETUP_STEPS: readonly ExploreStep[] = [
  "opening", "worldview", "map", "factions", "power_system",
  "plot_thread", "protagonist", "golden_finger", "core_conflict", "free_talk",
];

export const WORLD_SETUP_LABELS: Record<ExploreStep, string> = {
  opening: "世界基调",
  worldview: "世界规则",
  protagonist: "你扮演谁",
  golden_finger: "你的依仗",
  core_conflict: "核心矛盾",
  factions: "势力人群",
  power_system: "力量与代价",
  currency: "货币体系",
  map: "地理据点",
  plot_thread: "事例故事",
  free_talk: "自由补充",
};

/** 每步给一个「张口就能说」的例子，不要让玩家面对空框 */
export const WORLD_SETUP_PROMPTS: Record<ExploreStep, string[]> = {
  opening: [
    "我想去一个药铺开在乱葬岗旁的世界，掌柜只给死人抓药",
    "给我三个基调不同的世界，一个阴冷、一个热闹、一个荒诞",
    "这个世界最反常的一条规矩是什么？",
  ],
  worldview: [
    "这个世界的规则是什么？谁说了算，普通人怎么活下去",
    "给我三条这个世界里人人都知道、但没人敢说破的事",
    "生老病死在这里是怎么被对待的？",
  ],
  factions: [
    "这里有哪些势力/人群在争什么？各自要什么",
    "给我三个会跟玩家打交道的组织，说清他们为什么互相看不顺眼",
    "最底层的人抱团了吗？靠什么活",
  ],
  power_system: [
    "力量从哪里来？用一次付什么代价？谁有资格展开域界（心象的具象化），域内规则是什么",
    "给我一张陷阱型能力：前几招看着没打中，其实叠加到最后一招一起爆——写清算路和破解",
    "给我一张极之卡／反转卡术：反回去多少就自噬多少，是死斗底牌不是搞笑牌",
  ],
  protagonist: [
    "我要扮演谁？姓名、身份、现在的处境、想要什么",
    "给我三个可扮演的角色，各自带着一件麻烦",
    "我这个角色有什么别人不知道的秘密？",
  ],
  golden_finger: [
    "我有什么底牌？它有什么代价和限制",
    "给我三个能撑住前期、但后期会反噬的依仗",
    "这个依仗会不会被别人盯上？为什么",
  ],
  core_conflict: [
    "谁在逼我？不解决会怎样",
    "给我一个会在前三十章一直压着玩家的矛盾",
    "这件事如果玩家不管，世界会变成什么样？",
  ],
  currency: ["这个世界用什么交换？谁定它的价"],
  map: [
    "有哪些有名字、能走到的地方？每处明面是什么、夹层谁在牟利、暗层藏哪个神秘组织",
    "给我一个渡口／废寺／书院，写清触发词——踩到词就翻出隐藏组织",
    "地图边缘有什么？为什么没人往外走？哪个地方能让某人的域界天然强三分？",
  ],
  plot_thread: [
    "写一段已经发生过的具体事：什么时候、谁、在哪、做了什么、留下什么后果",
    "给我一个这个世界的真实传闻，说清它为什么会被人记住",
    "给我一件过去三十年里改变过这里的小事，要有细节和代价",
  ],
  free_talk: [
    "还有什么是你想补进这个世界的？",
    "把前面聊过的设定串成一段别人能看懂的介绍",
    "你觉得还缺什么，才敢真的进去扮演？",
  ],
};

/**
 * 每一步都要说清「为什么现在聊这个」和「它帮后面的故事什么」。
 * 这不是文案装饰：界面上给玩家看，发送时也塞给模型——否则 AI 只会照着步骤名
 * 吐一堆孤立的设定，玩家收下十张卡也不知道它们彼此有什么关系。
 */
export const WORLD_SETUP_PURPOSES: Record<ExploreStep, { why: string; helps: string; example: string }> = {
  opening: {
    why: "先定这是个什么地方、什么调子——后面的规则、人物和事件都得长在同一块地上。",
    helps: "开场第一句就照这个调子写；玩家问「这是哪」时，AI 不会临时编一个不搭的地方。",
    example: "药铺开在乱葬岗旁，活人绕着走，掌柜只跟死人做生意。",
  },
  worldview: {
    why: "先立铁律：什么不可违背、谁说了算、普通人怎么活。后面所有选择和后果都按它裁。",
    helps: "玩家做事前，AI 知道什么能成、什么不能，不会今天能复活明天又不能。",
    example: "名字可以当钱花，被收走名字的人会从所有人的记忆里消失。",
  },
  map: {
    why: "把能走到的地方摆出来——势力要占地方，人物要有落脚点，事件要有发生地。每处还要埋三层皮：明面是什么、夹层谁在牟利、暗层藏着哪个神秘组织，配一句触发词。",
    helps: "走到哪都能翻出一条暗线：「到临江渡可能撞见地听会」不是硬塞，是地图本来就写好了。域界也认地方——守了三十年的断桥，守桥人的域天然强三分。",
    example: "临江渡：明面漕帮、夹层私盐商、暗层地听会；触发词「无字碑、夜香、失踪船」。",
  },
  factions: {
    why: "地方有了，才谈得上谁在这些地方争什么。势力不是空名，是玩家会碰到的人和麻烦。",
    helps: "玩家要找人、谈条件、树敌时，AI 知道对方要什么、为什么挡路。",
    example: "引路人替活人跑腿抓药，药铺不认他们的名字，两边互相用又互相防。",
  },
  power_system: {
    why: "不是列招式：要定力量从哪来、用一次付什么、谁有资格开「域界」——域界是心象的具象化，只有最强的那批人碰得到。还要把「叠势十三式」这类陷阱型能力说透：前十二招不是打空，是叠加到第十三招一起爆。",
    helps: "后面每一场都是死斗，不是切磋：谁能开域、域内规则是什么、反转卡术与卡术反转怎么翻、极之卡拿什么去赌——全靠这一步给参照。没定清，打斗就只剩互相报招名。",
    example: "无量空册（界内灌满垃圾信息）／破万法（界内能力无效）／生生不息（他想让谁复生谁就复生）；叠势十三式一生只有三次出其不意；反转卡术反回去多少就自噬多少。",
  },
  plot_thread: {
    why: "写一段已经发生过的具体事（时间、地点、人、后果）。它是这个世界的样例：定笔法、定代价的分量，也让模型知道「这种事在这里通常怎么收场」。",
    helps: "后面推新事件时照它的风格和因果尺度走，但只做参考、不照抄——新事仍由玩家的选择长出来。",
    example: "三年前霜降后第七天，王老实拿名字换药救儿子；药到了，整条东街从此忘了他。",
  },
  protagonist: {
    why: "前面有了地方、人、规矩和旧事，现在才问：你在这段历史里是谁？",
    helps: "AI 知道你的身份、处境和别人怎么看你，第一幕就能把你放进具体关系里。",
    example: "药铺伙计，从小在柜台后长大，见过太多被抹掉的名字。",
  },
  golden_finger: {
    why: "你凭什么活过第一幕？底牌要有边界，不然第二幕就没戏了。",
    helps: "开局有抓手，但每次用都要付账；AI 不会把底牌写成万能钥匙。",
    example: "能记住被抹掉的名字——但每记一个，自己也忘掉一件事。",
  },
  core_conflict: {
    why: "谁在逼你、不管会怎样——这是接下来三十章压力从哪来。",
    helps: "每轮都有事可做；玩家的选项围着这件事长，而不是在世界里散步。",
    example: "有人想打开黑陶罐把名字放回去，掌柜不许，你夹在中间。",
  },
  free_talk: {
    why: "补前面聊不进去的东西，或者把最想加的一条钉死。",
    helps: "进去之前最后校准一遍，避免" + "带着缺口开局。",
    example: "把上面几条串成一段别人读得懂的设定说明。",
  },
  currency: {
    why: "小说侧的经济账，游戏世界设定里用不到。",
    helps: "无。",
    example: "",
  },
};

/**
 * 塞进 config.direction，借探讨页那套提示词的「用户创作方向」通道
 * 把 AI 从"写小说"掰到"搭一个能进去活的舞台"。
 * 不改后端：这是前端能做的最大 steer。
 */
export const WORLD_SETUP_DIRECTION = [
  "这是一本可玩的游戏本（第一视角扮演）的世界设定，不是连载小说。",
  "我们正在搭一个玩家能进去活的舞台：所有设定必须具体到能当场做选择——在哪里、有谁、付出什么、发生过什么。",
  "优先给能直接落地的规则、场景、人物处境和具体事例；不要写" + "泛泛的世界观套话，不要替玩家决定他下一步怎么做。",
  "每次输出至少给一条能被记住的具体细节（名字、时间、地点、代价、后果）。",
].join("");

const joinItems = (list: AdoptedItem[]): string =>
  list.map((i) => `【${WORLD_SETUP_LABELS[i.step]}】${i.title}：${i.content}`).join("\n\n");

const pick = (adopted: AdoptedItem[], steps: ExploreStep[]) =>
  adopted.filter((a) => steps.includes(a.step));

/**
 * 开局门槛：不能"聊两句就莫名其妙直接开始"。
 * 必须有世界（基调/规则）+ 至少一条已经发生过的事（事例故事），再凑够 3 条设定。
 */
export function setupReadiness(adopted: AdoptedItem[]) {
  const list = Array.isArray(adopted) ? adopted : [];
  const hasWorld = list.some((a) => a.step === "opening" || a.step === "worldview");
  const hasStory = list.some((a) => a.step === "plot_thread" || a.step === "free_talk");
  // 地图聊出来了没有：跟建本时**同一套**推导（panel 与建本各算一次必然漂）
  const geoChains = chainsFromMapCards(
    pick(list, ["map"]).map((a) => ({ title: a.title, content: a.content })),
  ).length;
  const characters = list.filter((a) => inferCardStep(a) === "protagonist" || a.kind === "character");
  return {
    count: list.length,
    hasWorld,
    hasStory,
    hasPlayer: characters.length > 0,
    characterCount: characters.length,
    geoChains,
    ready: list.length >= 3 && hasWorld && hasStory,
  };
}

export interface SagaCreatePayload {
  mode: "explore";
  title: string;
  synopsis: string;
  characters: Array<{ name: string; role: string; background: string }>;
  lore: Array<{ title: string; content: string; category?: string; keys?: string[] }>;
  /**
   * 前置地理骨架（2026-11-28）：一行一条链，最外层在前。
   * 原样传给建本接口，存进快照——开局第一次进地图就是三层。
   */
  geoChain?: string;
  outline: string;
  playAsName?: string;
  chapterTitle: string;
}

/* ────────────────────────────────────────────────────────────
 * 聊出角色（2026-12-01 用户令）：
 * 「开局设定能不能聊出角色」——过去只有主角卡会变成角色，聊出来的
 * 势力头领、旧事仇家全埋在世界书文本里，进游戏后点不了、没好感、没经历。
 * 现在：人物卡（kind=character，含主角步骤的所有卡）全部写进 characters；
 * 武器/法宝卡（kind=item）进世界书 category=item，成可画图的物品卡。
 * AI 在 <ADOPT kind="…"> 上打标；没打标的走启发式兜底（detectCardKind）。
 * ──────────────────────────────────────────────────────────── */

/** 泛称不算人名（与主角名提取同一份黑名单） */
const GENERIC_NAMES = /^(主角|主人公|玩家|我|你|某人|伙计|角色|人物|NPC|反派|配角|头领|领袖|BOSS)$/;

/**
 * 从卡片标题/正文提取人名。
 * 标题常见三种写法：「晁阙 · 墙王」「人物 · 晁阙」「晁阙」；
 * 正文常见「名字：晁阙」。都取不到就用标题原文（建本时引擎还会再验）。
 */
export function characterNameFrom(title: string, content: string): string {
  // 中文全名常带中点（克莱恩·莫雷蒂 / 慕容·复姓），旧字符类在「·」处截断——
  // 真机（2026-12-02 同人预设）把主角截成「克莱恩」，身份与关系全跟着错。
  const named = /(?:名字|姓名)\s*[：:]\s*([一-鿿·]{1,10})/.exec(content || "");
  if (named?.[1] && !GENERIC_NAMES.test(named[1])) return named[1];
  const parts = (title || "").split(/[·:：\-—｜|（(）)\s]+/).map((s) => s.trim()).filter(Boolean);
  const candidates = parts.filter((s) => !GENERIC_NAMES.test(s) && s.length <= 8);
  if (candidates.length) {
    // 「晁阙 · 墙王」取第一段（名在前）；「人物 · 晁阙」取最后一段（泛称已被滤掉）
    return candidates[0] !== parts[0] ? candidates[0] : candidates[candidates.length - 1];
  }
  return (title || "").trim().slice(0, 8);
}

/** 武器/物品关键词：命中即按物品卡处理（外观五格、可画图、可进背包判定） */
const ITEM_TITLE_RE = /武器|法宝|装备|兵刃|锤|剑|刀|弓|弩|甲|盾|图腾|珍珠|炮|水晶|药水|法器|道具|金苹果|三叉戟|静滞舱/;

/**
 * 卡片产物类型判定：AI 的 kind 标记优先，没有就按标题/正文猜。
 * 2026-12-05 用户令「先内容 → 再名字 → 再类型」：
 *   - 标题里出现“人物”两个字不再直接算人物卡（「人物关系」会被误判）；
 *   - 必须有明确的姓名 + 身份/背景字段，且名字像人名，才进人物册；
 *   - 故事/事件卡单独一类，不再混进世界规则。
 */
/**
 * 卡片实际属于哪一步（2026-12-06 QA）。
 *
 * 模型常把人物卡和旧事卡连同境界/战斗设定一起输出，而请求只带一个主意图；
 * parseAdoptCards 会把所有卡先标成这个 step。若直接信它，沈砚卡会落在
 * power_system，buildSagaPayload 就找不到主角，开局把旧事里的 NPC 当成“你”。
 * 这里以更具体的 kind/category 为硬证据，再用标题/正文启发式兜底。
 * 返回 undefined 表示没有足够证据改判，保留模型/请求原 step。
 */
export function isPlayerCharacterCard(card: { title?: string; role?: string; content?: string }): boolean {
  const head = `${card.title || ""} ${card.role || ""}`;
  return /玩家扮演|主角|主人公|我扮演|扮演玩家/.test(head)
    || /^(?:主角|主人公)\s*[：:·]/.test(String(card.title || "").trim());
}

/** 从多张人物卡里挑扮演者：玩家手选 > 明确“主角/玩家扮演” > 主角步骤第一张。 */
export function preferredPlayerCard<T extends AdoptedItem>(list: T[], cardId?: string): T | undefined {
  if (cardId) {
    const picked = list.find((a) => a.id === cardId);
    if (picked) return picked;
  }
  const inPlayerStep = list.filter((a) => a.step === "protagonist");
  return inPlayerStep.find(isPlayerCharacterCard)
    || inPlayerStep[0]
    || list.find((a) => a.kind === "character" && isPlayerCharacterCard(a));
}

export function inferCardStep(card: {
  kind?: string;
  category?: string;
  title: string;
  role?: string;
  content: string;
  step: ExploreStep;
}): ExploreStep | undefined {
  const kind = String(card.kind || "").toLowerCase();
  const category = String(card.category || "").toLowerCase();
  if (kind === "character") {
    // 主角步骤里的候选都可供玩家选择；其他步骤的 NPC 不必全改成“你扮演谁”。
    return card.step === "protagonist" || isPlayerCharacterCard(card) ? "protagonist" : undefined;
  }
  if (kind === "story" || category === "history") return "plot_thread";
  if (category === "geography") return "map";
  if (category === "faction" || category === "public_system" || category === "character_relationship") return "factions";
  if (category === "item" || category === "technique" || category === "magic_system" || category === "fate_system") return "power_system";
  if (["law", "culture", "creature", "physics", "currency"].includes(category)) return "worldview";
  const detected = detectCardKind(card);
  if (detected === "character" && looksLikePersonName(characterNameFrom(card.title, card.content))) return "protagonist";
  if (detected === "story") return "plot_thread";
  return undefined;
}

export function normalizeAdoptedSteps(list: AdoptedItem[]): AdoptedItem[] {
  return (Array.isArray(list) ? list : []).map((a) => {
    const step = inferCardStep(a);
    return step && step !== a.step ? { ...a, step } : a;
  });
}

export function detectCardKind(card: { kind?: string; title: string; content: string; step: ExploreStep }): "character" | "item" | "world" | "story" {
  const k = (card.kind || "").toLowerCase();
  if (k === "character" || k === "item" || k === "world" || k === "story") return k;
  const title = card.title || "";
  const content = card.content || "";
  if (ITEM_TITLE_RE.test(title) && !/人物/.test(title)) return "item";
  if (/(?:故事|事件|旧事|往事|战役|之战|阴谋|起因|经过|后果|传说|历史|旧闻)/.test(title) && !/人物|角色/.test(title)) {
    return "story";
  }
  const hasPersonFields = /(?:名字|姓名)\s*[：:]/.test(content) && /身份|称号|背景|外貌|性格/.test(content);
  if (hasPersonFields && looksLikePersonName(characterNameFrom(title, content))) return "character";
  return "world";
}

/**
 * 把设定卡映射成游戏本创建载荷（POST /api/game/saga 的 explore 模式）。
 * 事例故事同时进 synopsis 与 lore：开场提示词读 synopsis，长期世界书读 lore——
 * 只放一处的话，另一边就"看着有设定，实际没读到"（本项目反复踩的静默失效）。
 */
export function buildSagaPayload(
  adopted: AdoptedItem[],
  opts: { title?: string; playAsName?: string; geoChain?: string; playAsCardId?: string } = {},
): SagaCreatePayload {
  const list = normalizeAdoptedSteps(Array.isArray(adopted) ? adopted : []);
  const world = pick(list, ["opening", "worldview", "core_conflict", "golden_finger"]);
  const story = pick(list, ["plot_thread", "free_talk"]);
  const rules = pick(list, ["opening", "worldview", "factions", "power_system", "map", "plot_thread", "free_talk"]);
  // 不能直接取 protagonist 步骤第一张：AI 常把玩家与多个候选 NPC 一起输出，
  // 苏晚晴排在沈砚前面时，旧逻辑会把 NPC 写成“你”。手选 > 明确主角标记 > 第一张。
  const protagonist = preferredPlayerCard(list, opts.playAsCardId);

  // 卡片标题常写「主角·苏砚」「伙计·阿槐」——名字在后面，不是前面。
  // 泛称（主角/玩家/伙计）一律不算名字，否则会把"伙计"当成角色名送进引擎。
  const nameFromCard = protagonist
    ? ((protagonist.name || "").trim()
      || characterNameFrom(protagonist.title, protagonist.content))
    : "";
  const typedName = opts.playAsName?.trim() || "";
  const playAsName = typedName || nameFromCard || undefined;

  /**
   * 聊出角色（2026-12-01）：
   *  - 「你扮演谁」步骤收下的卡**全部**入角色表（探讨时 AI 常给 3 个候选，
   *    多视角/群像世界里没被选为扮演的也是活人）；
   *  - 其余步骤 kind=character 的卡（聊势力/旧事时附带的经典人物）同样入册；
   *  - 主角排第一，按名字去重。
   */
  const characters: SagaCreatePayload["characters"] = [];
  const seenNames = new Set<string>();
  const characterCardIds = new Set<string>();
  const pushCharacter = (card: AdoptedItem, isProtagonist: boolean) => {
    /* 名字与称号分开（2026-12-05）：AI 新卡带 name/role 就直接用；
       旧卡才从标题拆。拆出来的名字必须像人名——「规矩」「明白了」不建卡。 */
    const name = (card.name || "").trim() || characterNameFrom(card.title, card.content);
    if (!name || GENERIC_NAMES.test(name) || !looksLikePersonName(name) || seenNames.has(name)) return;
    seenNames.add(name);
    characterCardIds.add(card.id);
    const roleLine = /^身份\s*[：:]?\s*(.+)$/m.exec(card.content || "")?.[1]?.trim();
    const titleRole = card.title.split(/[·:：\-—｜|]+/).map((s) => s.trim()).filter((s) => s && s !== name && !GENERIC_NAMES.test(s))[0];
    characters.push({
      name,
      role: isProtagonist ? "玩家扮演" : ((card.role || "").trim() || roleLine || titleRole || "人物"),
      background: card.content || "",
    });
  };
  // 扮演者必须排第一：部分开场/角色池逻辑会把首张角色卡当主视角候选。
  // 先入册并标记“玩家扮演”，后续循环再遇到同一张卡会按名字去重。
  if (protagonist) pushCharacter(protagonist, true);
  // 闸门补丁：同人页把后期人物降级成 kind="world" 后，若这里只看 step 不看 kind，
  // 它们会借 protagonist 这个 step 绕回开场角色池（真机：导入的原作人物全员登场）。
  for (const c of list) {
    // 主角步骤（以及被玩家明确选为扮演者的卡）全部入册；其余人物卡在下面补入。
    if (c.step !== "protagonist" && c.id !== protagonist?.id) continue;
    // kind 缺省的旧卡片仍按原口径放行，只挡明确降成 world 的后期人物
    if (!c.kind || c.kind === "character") pushCharacter(c, c === protagonist);
  }
  for (const c of list) {
    if (c.step === "protagonist") continue;
    /* 2026-12-05 用户令：只有明确的人物卡（或旧卡里确实有姓名+身份字段的）才入册。
       地点/规则/势力卡不再因为正文里出现一个名字就被当成人。 */
    if (c.kind === "character") {
      pushCharacter(c, false);
      continue;
    }
    if (!c.kind && detectCardKind({ title: c.title, content: c.content, step: c.step }) === "character") {
      pushCharacter(c, false);
    }
  }

  // 手动填写的扮演者也必须有角色卡：否则 saga.playAsName 有值、characters 里却查无此人，
  // 开局 persona contract 仍然不会生成。
  if (playAsName && !seenNames.has(playAsName) && looksLikePersonName(playAsName)) {
    characters.unshift({
      name: playAsName,
      role: "玩家扮演",
      background: protagonist?.content || "",
    });
    seenNames.add(playAsName);
  }

  /**
   * 地理骨架：玩家填了就用他填的；没填就从**聊出来的地图卡**里认——
   *   ① 卡片标题/正文里自带分层写法（「东荒 › 天神州 › 天临城」）→ 直接用；
   *   ② 区域卡 + 正文编号地点（「外环——秩序与枷锁」里列着 1. 铁壁岛 2. 白鸥港）
   *      → 串成「外环 › 铁壁岛」「外环 › 白鸥港」（2026-12-01：这条是「地图也能聊出来」的落地——
   *      以前聊出的地图卡只是世界书文本，进游戏地图还是空的）。
   * 都不像就留空，退回"走到才长"的老办法，不编。
   */
  const mapCards = pick(list, ["map"]);
  const typedChain = String(opts.geoChain || "").trim();
  const fromCards = mapCards
    .map((a) => `${a.title || ""}${/[›>→／\/—]/.test(a.title || "") ? "" : ` ${a.content || ""}`}`)
    .filter((s) => /[›>→／\/—]/.test(s))
    .join("\n")
    .trim();
  const fromPlaces = chainsFromMapCards(mapCards.map((a) => ({ title: a.title, content: a.content })));
  const cardChains = Array.from(
    new Set([...fromCards.split("\n").map((s) => s.trim()).filter(Boolean), ...fromPlaces]),
  ).join("\n");
  const geoChain = typedChain || cardChains || undefined;

  // 世界书：入册为人物的卡不再进世界书（一张卡两个身位＝双重注入）；
  // category/keys 从解析结果原样透传（细粒度归位——物品/地理/势力各归各类，
  // 世界书靠触发词「踩到词就翻出来」）；「你扮演谁」的卡不在 rules 里。
  const lore = rules
    .filter((a) => !characterCardIds.has(a.id))
    .map((a) => {
      const kind = detectCardKind({ kind: a.kind, title: a.title, content: a.content, step: a.step });
      /* 世界卡只用 15 类分类（2026-12-05）：AI 给了合法 category 就用它；
         故事卡归历史背景；物品卡归物品列表；其余按旧口径让分类器自己认。 */
      const given = a.category && ALL_WORLD_CATEGORIES.includes(a.category as any) ? a.category : undefined;
      const category = given || (kind === "item" ? "item" : kind === "story" ? "history" : undefined);
      return {
        title: `${WORLD_SETUP_LABELS[a.step]} · ${a.title}`,
        content: a.content,
        ...(category ? { category } : {}),
        ...(a.keys?.length ? { keys: a.keys } : {}),
      };
    });

  return {
    mode: "explore",
    title: opts.title?.trim() || "未命名世界",
    synopsis: [...world, ...story].length ? joinItems([...world, ...story]) : "",
    characters,
    lore,
    ...(geoChain ? { geoChain } : {}),
    outline: story.length ? joinItems(story) : joinItems(pick(list, ["opening"])),
    playAsName,
    chapterTitle: "第一章",
  };
}

/* ────────────────────────────────────────────────────────────
 * 意图路由：用户一句话可能同时问「世界观 + 角色卡 + 战斗体系」。
 * 不能因为当前停在「世界规则」，就把域界卡也贴成世界规则——
 * 真机聊出来过：Discord 式的错标签会让后面的世界书全是乱的。
 * 这里按关键词把话题归到它该去的步骤，按出现顺序返回。
 * ──────────────────────────────────────────────────────────── */
const INTENT_RULES: Array<{ step: ExploreStep; re: RegExp }> = [
  { step: "power_system", re: /功法|能力|域界|领域|心象|心卡|技卡|势卡|奇卡|极之卡|反转|战斗|打斗|死斗|斗法|破万法|无量空册|生生不息|叠势|招式|内力|境界|特级|杀招|克制/ },
  { step: "protagonist", re: /角色卡|人物|主角|扮演|你是谁|身份|人设|我扮演/ },
  { step: "plot_thread", re: /事例故事|已经发生过|旧事|前传|传闻|那一年|三年前|历史|过去的事/ },
  { step: "factions", re: /势力|组织|门派|世家|皇朝|朝廷|武林|隐者|帮会|商会|阵营|神秘组织/ },
  { step: "map", re: /地图|地点|地理|据点|城|渡口|断桥|山谷|荒|裂口|地盘|地方/ },
  { step: "core_conflict", re: /矛盾|冲突|敌人|追杀|危机|逼你|威胁|主线|麻烦/ },
  { step: "golden_finger", re: /依仗|底牌|金手指|天赋|优势|外挂/ },
  { step: "worldview", re: /世界观|世界规则|铁律|规矩|法则|谁说了算|秩序|时代/ },
  { step: "opening", re: /基调|氛围|画风|风格|一个世界|什么调子/ },
];

export function detectIntents(text: string): ExploreStep[] {
  const out: ExploreStep[] = [];
  for (const rule of INTENT_RULES) {
    if (rule.re.test(text) && !out.includes(rule.step)) out.push(rule.step);
  }
  return out;
}

/**
 * 反馈类话语（否掉上一批、要求换、纠正语气）不是新话题，不该被里面的
 * 某个词带去别的步骤——不然用户说"这几张不满意，别黑深长"，
 * 就因为"深"字跳到力量体系，卡就贴错地方了。这种时候贴在用户当前那一步。
 */
const FEEDBACK_RE =
  /^(?:换一批|换几个|再给|重来|不满意|不喜欢|不是这个|不对|改一改|换个|重新|继续|接着|就这样|可以|好的|行)/;

export function primaryIntent(text: string, fallback: ExploreStep): ExploreStep {
  if (FEEDBACK_RE.test(text.trim())) return fallback;
  return detectIntents(text)[0] ?? fallback;
}

/** 大纲/设定稿解析结果 → 设定卡。每条都按内容归到它该去的步骤。 */
export function mapOutlineToAdopted(input: {
  characters?: Array<{ name?: string; role?: string; background?: string }>;
  loreEntries?: Array<{ title?: string; content?: string; category?: string; keys?: string[] }>;
  plotOutline?: string;
}): AdoptedItem[] {
  const out: AdoptedItem[] = [];
  const push = (
    step: ExploreStep,
    title: string,
    content: string,
    extra?: { kind?: AdoptedItem["kind"]; category?: string; keys?: string[] },
  ) => {
    if (!title.trim() || !content.trim()) return;
    out.push({
      id: `import_${out.length}_${Date.now()}`,
      step,
      title: title.trim(),
      content: content.trim(),
      timestamp: Date.now(),
      ...(extra?.kind ? { kind: extra.kind } : {}),
      ...(extra?.category ? { category: extra.category } : {}),
      ...(extra?.keys?.length ? { keys: extra.keys } : {}),
    });
  };

  /**
   * 细粒度归位（2026-12-01 用户令「解析能细致地到对应地方写入」）：
   * 解析引擎给每条词条带 category（15 类，与游戏世界卡完全同名）——
   * 用它精确路由，不再靠关键词猜。角色逐个出卡（kind=character）。
   */
  const CATEGORY_STEP: Record<string, { step: ExploreStep; kind: AdoptedItem["kind"] }> = {
    item: { step: "power_system", kind: "item" },
    geography: { step: "map", kind: "world" },
    faction: { step: "factions", kind: "world" },
    magic_system: { step: "power_system", kind: "world" },
    technique: { step: "power_system", kind: "world" },
    creature: { step: "worldview", kind: "world" },
    culture: { step: "worldview", kind: "world" },
    law: { step: "worldview", kind: "world" },
    currency: { step: "worldview", kind: "world" },
    fate_system: { step: "power_system", kind: "world" },
    physics: { step: "worldview", kind: "world" },
    public_system: { step: "factions", kind: "world" },
    history: { step: "plot_thread", kind: "world" },
    character_relationship: { step: "factions", kind: "world" },
  };
  for (const c of input.characters || []) {
    push(
      "protagonist",
      c.name?.trim() || "未名角色",
      [c.role, c.background].filter(Boolean).join("："),
      { kind: "character" },
    );
  }
  for (const l of input.loreEntries || []) {
    const text = `${l.title || ""} ${l.content || ""}`;
    const routed = l.category ? CATEGORY_STEP[l.category] : undefined;
    if (routed) {
      push(routed.step, l.title?.trim() || "世界设定", l.content?.trim() || "", {
        kind: routed.kind,
        category: l.category,
        keys: l.keys,
      });
    } else {
      // 没有 category 的旧解析结果退回关键词路由（兜底）。
      // 防误入册：关键词路由到「主角」但内容不像人物（没有身份/背景/外貌等标记）的，
      // 归到世界观——「多视角」这类概念卡混进角色表就是这么来的。
      let step = primaryIntent(text, "worldview");
      const looksCharacter = /(名字|姓名)\s*[：:]|身份|称号|外貌|背景故事|性格[:：]/.test(l.content || "");
      if (step === "protagonist" && !looksCharacter) step = "worldview";
      push(step, l.title?.trim() || "世界设定", l.content?.trim() || "");
    }
  }
  if (input.plotOutline?.trim()) push("plot_thread", "事例故事 · 大纲梗概", input.plotOutline);
  return out;
}

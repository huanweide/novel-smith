/**
 * NPC 心境 + 语义判定（2026-11-27）
 *
 * 用户原话（拆解）：
 *  - 「我告诉他求他救救师父，他不救，其实个人 LLM 生成他也备受焦灼自己去救人，
 *     但是我如果不跟着完全不知道。虽然不知道，但是他在他那里真实发生。」
 *  - 「本质上是语义 LLM 行为 + 判定，都是底层的。玩家面板的刺杀杀死只是为了
 *     节省对话时间，npc 是语义驱动。」
 *  - 「什么动作都能做，不就无穷了」。
 *
 * 由此定下两条边界，本文件只为这两条边界提供纯函数底座：
 *
 *  1. **主观状态是一等数据。** NPC 在玩家看不见的地方也要"被事情推着走"，
 *     所以心境（焦灼/犹豫/决心/后悔）必须能从"他身上发生的事"算出来，
 *     并且能反过来影响他下一步的发力。它不能只是 prompt 里的一句形容词，
 *     否则玩家一问就露馅，不问就永远不存在。
 *
 *  2. **不建动作枚举表。** 任何"动作类型 → 效果"的表都会在"什么动作都能做"
 *     面前爆炸，玩家第一句自由输入就会掉出表外。所以 `judgeDeed` 只吃一句
 *     人话，从字面读"这事有多狠"，再叠调用方算好的本钱/防备/难度掷一次点。
 *     动作可以无穷，判定的输入永远只有这五个数。
 *
 * 三条实现纪律：
 *  - 零 IO、零模型调用。判定必须在同一进程内可回放（撤档/重算要能对上）。
 *  - 确定性：一律 FNV-1a 散列，不碰 Math.random / Date.now。
 *  - 数值全部夹在 0..100 并取整，脏存档不猜，直接归零。
 */

export interface NpcMood {
  /** 焦灼 0-100：事情压着他，坐不住 */
  tension: number;
  /** 犹豫 0-100：还没想好要不要 */
  hesitation: number;
  /** 决心 0-100：已经定了 */
  resolve: number;
  /** 后悔 0-100 */
  regret: number;
}

/**
 * 基线是"零"而不是"中等"：所有分量都靠事件往上叠。
 * 这样 `deriveMood` 的算术是纯加法，测试和回放都能一眼对上；
 * 中等的 50 反而会让每个 NPC 天生"有点焦灼"，那是假的。
 */
export const CALM_MOOD: NpcMood = Object.freeze({
  tension: 0,
  hesitation: 0,
  resolve: 0,
  regret: 0,
});

/** 只认 number。字符串/布尔/undefined 一律当没写——存档脏数据不猜。 */
function asNumber(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, Math.round(v)));
}

/** FNV-1a 32 位。同输入同输出，前后端都能跑，不引 crypto。 */
function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function normalizeMood(raw: unknown): NpcMood {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof NpcMood, unknown>>;
  return {
    tension: clamp100(asNumber(o.tension)),
    hesitation: clamp100(asNumber(o.hesitation)),
    resolve: clamp100(asNumber(o.resolve)),
    regret: clamp100(asNumber(o.regret)),
  };
}

/** 压在心上的事是不是"拖不得"：这类事会把焦灼直接顶到坐不住。 */
const URGENT_BURDEN = /救|死|债|仇|拖不得/;
/** 被人撞破的行迹。看见一次就够了，同一件事列十遍不该顶十次。 */
const SEEN = /被看见|当面|撞见/;
/** 办砸了的事。 */
const FAILED = /没成|扑空|被拦/;

/**
 * 从"他身上发生的事"推心境。
 *
 * 为什么用事件而不是"设定性格"：性格是常量，事件才是压力来源。
 * 同一个懦弱的人，师父快死了和被拦了一次，焦灼完全不是一个量级。
 *
 * 同一类关键词只计一次：events 常常是"最近几件事"的列表，同一件事
 * 在生成侧被拆成两条是很常见的，按条累加会让心境虚高。
 */
export function deriveMood(input: {
  /** 他心里压着的事（一句人话，可空） */
  burden?: string;
  /** 跟某人的好感绝对值（0-100） */
  tie?: number;
  /** 他手上有事办到几成 0-1 */
  progress?: number;
  /** 最近发生在他身上的事（一句话一条） */
  events?: string[];
  /** 这一拍他有没有被玩家看见 */
  witnessed?: boolean;
}): NpcMood {
  let tension = 0;
  let hesitation = 0;
  let resolve = 0;
  let regret = 0;

  const burden = (input.burden || "").trim();
  if (burden) {
    tension += 25;
    // 要命/欠债/结仇这类事不只是"有点事"，是会把人从椅子上顶起来的那种。
    if (URGENT_BURDEN.test(burden)) tension += 15;
  }

  const tie = asNumber(input.tie);
  // 好感够深，对方的事就是自己的事，替他悬着。
  if (tie >= 60) tension += 10;

  if (typeof input.progress === "number" && Number.isFinite(input.progress)) {
    if (input.progress >= 0.75) resolve += 20;
    else if (input.progress < 0.3) hesitation += 15;
  }

  const events = Array.isArray(input.events) ? input.events : [];
  let seen = input.witnessed === true;
  let failed = false;
  for (const e of events) {
    if (typeof e !== "string") continue;
    seen = seen || SEEN.test(e);
    failed = failed || FAILED.test(e);
  }
  // 被撞见 → 怕露底，越怕越急（焦灼而不是犹豫：他已经在遮掩了）。
  if (seen) tension += 10;
  // 办砸一次：下次下手前会掂量，同时开始翻旧账。
  if (failed) {
    hesitation += 10;
    regret += 8;
  }

  return {
    tension: clamp100(tension),
    hesitation: clamp100(hesitation),
    resolve: clamp100(resolve),
    regret: clamp100(regret),
  };
}

/**
 * 心境怎么影响他下一步。
 *
 * drive 是"发力系数"，不是成功率——它只回答"这个人现在使多大劲"，
 * 具体成不成由 `judgeDeed` 掷点。犹豫是负项：一个反复掂量的人，
 * 同一件事上出的力确实会被自己吃掉一部分。
 */
export function moodInfluence(mood: NpcMood): { line: string; drive: number } {
  const m = normalizeMood(mood);
  const raw = (m.resolve / 100) * 0.6 + (m.tension / 100) * 0.3 - (m.hesitation / 100) * 0.2;
  const drive = Math.round(Math.min(1, Math.max(0, raw)) * 1000) / 1000;

  // 取最突出的那一维来说话；并列时按 焦灼 > 决心 > 犹豫 > 后悔 定序，
  // 定序是为了确定性，不是价值判断。
  const top = Math.max(m.tension, m.resolve, m.hesitation, m.regret);
  let line = "按老样子行事，没什么起伏";
  if (top >= 45) {
    if (top === m.tension) line = "身上压着事，坐不住，手上这点活干两下就停";
    else if (top === m.resolve) line = "已经拿定主意，一件件往下办";
    else if (top === m.hesitation) line = "来回权衡，话到嘴边又收回去";
    else line = "嘴上不提旧账，下手比平时重";
  }
  return { line, drive };
}

/**
 * 写作用的一行心境描述。
 *
 * 硬规矩：**不许写"他感到焦虑"**。心境只有通过动作才可信，
 * 所以这里只输出别人能看见的东西——停手、看门口、话咽回去。
 * 也不写"他内心/他意识到"：那是上帝视角，会把第三人称叙事写塌。
 */
export function moodToPromptLine(mood: NpcMood, name: string): string {
  const m = normalizeMood(mood);
  const who = (name || "").trim() || "他";
  const parts: string[] = [];

  if (m.tension >= 85) parts.push(`坐不住：手上那点活干两下就停，一趟趟往门口走`);
  else if (m.tension >= 60) parts.push(`坐不住：手上那点活干两下就停，反复看门口`);
  else if (m.tension >= 35) parts.push(`手比平时慢半拍，做一阵停一下`);

  if (m.resolve >= 70) parts.push(`已经动手了，一件事接一件事往下压，不等别人点头`);
  else if (m.resolve >= 45) parts.push(`话少了，问什么答什么，答完就去做`);

  if (m.hesitation >= 60) parts.push(`话到嘴边又咽回去，手在袖口里攥了又松`);
  else if (m.hesitation >= 35) parts.push(`应声之前先看一眼别处`);

  if (m.regret >= 60) parts.push(`把旧事翻出来重提，声音压得低，越说越硬`);
  else if (m.regret >= 35) parts.push(`避开某个名字，绕开话说`);

  if (parts.length === 0) return `${who}照旧做事，看不出什么起伏。`;
  return `${who}${parts.join("；")}。`;
}

/** 要命的活。这些字一出现，事情的性质就变了。 */
const LETHAL = /杀|做掉|除了|毒|推下|放火|灭口/;
/**
 * 只动嘴的活。必须排在最前：中文里"打听/打探"带着"打"，
 * 按伤人读会把一句问话判成 55——语义判定的价值就在于不吃这种字面亏。
 */
const TALKING = /打听|打探|问|劝|求|谈/;
/** 见血的活，但不一定出人命。 */
const HURTFUL = /打|砍|揍|废/;
/** 拿别人的东西。 */
const TAKING = /偷|抢|摸|撬/;

/**
 * 从一句话里读"这事有多狠"。
 *
 * 这是全文件唯一"读字面"的地方，也是唯一可能读错的地方——所以：
 *  - 读不出来给 40，不猜（40 = 一般事，不是"有点狠"）；
 *  - 要命类给 80-95 而不是固定值：同一句"杀了他"，是当街动手还是
 *    夜里翻墙，狠劲不该一模一样，用字面散列在区间里取一个稳定值；
 *  - 顺序：要命 → 动嘴 → 伤人 → 偷抢。先避歧义（打听），再按从重到轻，
 *    这样"劝他别废话"不会因为一个"废"字被判成伤人。
 * 调用方手里有更准的信息时（对方睡熟了），直接传 difficulty，不走这里。
 */
export function readSeverity(what: string): number {
  const text = typeof what === "string" ? what : "";
  if (LETHAL.test(text)) return 80 + (fnv1a(text) % 16); // 80..95
  if (TALKING.test(text)) return 15;
  if (HURTFUL.test(text)) return 55;
  if (TAKING.test(text)) return 40;
  return 40;
}

export type DeedBand = "foiled" | "costly" | "done" | "fatal";

export interface DeedVerdict {
  band: DeedBand;
  /** 掷出的点数（0-99，可回放） */
  roll: number;
  /** 算出来的难度 */
  against: number;
  /** 一句话（面板能念） */
  line: string;
  /** 这件事有多狠（0-100）：>=75 才可能死人 */
  severity: number;
}

export interface DeedIntent {
  /** 谁做的 */
  actor: string;
  /** 他要干什么（一句人话，"派两个刀客去堵他"） */
  what: string;
  /** 他有多大本钱（手下人数/修为/钱/身份，0-100，调用方从状态里算） */
  force?: number;
  /** 对方多防备（0-100） */
  guard?: number;
  /** 这事本身多难（0-100；不给就从 what 的字面读） */
  difficulty?: number;
  round: number;
  seed: number;
}

/**
 * 语义判定：一句话 + 五个数 → 一个可回放的结果。
 *
 * 为什么不建动作表：动作是无穷的，表一定漏。这里只做三件事：
 *  1. 从字面读狠劲（severity），狠劲决定"能不能死人"，不决定成败；
 *  2. 用本钱/防备/难度掷一个点（roll 由 seed|actor|what|round 散列，
 *     同一存档重算必然同一点，撤档不会出现"这次成了上次没成"）；
 *  3. 按 margin 分四档。fatal 是双闸门：既狠（severity>=75）又顺
 *     （margin>25），少一个都不死人——防止"小混混推了掌门一把"就出人命。
 *
 * severity 永远取自字面，不吃 difficulty 覆盖：难度可以被情境改写
 * （对方睡着了当然容易），事情本身的狠劲不会因此变轻。
 */
export function judgeDeed(input: DeedIntent): DeedVerdict {
  const actor = typeof input.actor === "string" ? input.actor : "";
  const what = typeof input.what === "string" ? input.what : "";
  const round = asNumber(input.round);
  const seed = asNumber(input.seed);

  const severity = clamp100(readSeverity(what));
  // difficulty 传 0 是合法的"随手就能办"，所以只认 undefined 为缺省。
  const against = input.difficulty === undefined ? severity : clamp100(asNumber(input.difficulty));
  const force = clamp100(asNumber(input.force));
  const guard = clamp100(asNumber(input.guard));

  const roll = fnv1a(`${seed}|${actor}|${what}|${round}`) % 100;
  const margin = roll + force * 0.5 - (guard * 0.3 + against * 0.4);

  let band: DeedBand;
  if (margin < -20) band = "foiled";
  else if (margin <= 5) band = "costly";
  else band = "done";
  if (band === "done" && severity >= 75 && margin > 25) band = "fatal";

  // 不吹不贬：只陈述发生了什么，评价留给玩家。
  const line =
    band === "foiled"
      ? `${actor || "他"}没得手，退回去了`
      : band === "costly"
        ? `${actor || "他"}办成了，但留下了痕迹`
        : band === "done"
          ? `${actor || "他"}办成了，没留下什么`
          : `事做绝了：${actor || "他"}把人留在了那里，动静压不住`;

  return { band, roll, against, line, severity };
}

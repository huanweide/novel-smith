/**
 * 镜头给谁 · 和我对上（2026-11-27 夜）
 *
 * 两件事，各一个纯函数，零 IO、零模型、确定性：
 *
 *   ① `pickFocusCandidates` —— **镜头给谁**。
 *      他每个人都在过日子（`npc-line` 零模型推进），但一拍只能请模型写几章。
 *      以前按"进度最高"挑，等于永远拍那几个快办完的人；
 *      真正该被看见的是：正在你眼前的人、正朝你走来的人。
 *
 *   ② `reconcileScene` —— **和我对上**。
 *      他的章是模型写的，会写"他手里攥着那半张残页"，而引擎账上他两手空空。
 *      两条线各写各的，一照面就露馅。这一层不拦生成，只把对不上的地方挑出来，
 *      并给"怎么改才不空降"的具体做法——用户的定调是：
 *        「宁可让他早到，不许空降。」
 *
 * 为什么要拆成两个文件级的纯函数：它们都要能被引擎每轮调用几百次而不花钱，
 * 也要能单测（同输入必须同输出）。凡是需要查库、调模型、读时钟的事，都不属于这里。
 */

import type { Pursuit } from "./npc-line";

// ── 一、镜头给谁 ────────────────────────────────────────────────────────

export interface FocusCandidate {
  name: string;
  /** 他此刻在哪 */
  place?: string;
  /** 手上这件事办到第几拍 / 共几拍（没有事就都给 0） */
  step: number;
  of: number;
  /** 他这一拍是不是朝玩家那边移动（引擎给的布尔，不要自己猜坐标） */
  approaching?: boolean;
  /** 他跟玩家有没有关系（好感绝对值，0 = 没关系；负数是仇，一样抓人） */
  tie?: number;
  /** 他上一章是第几轮写的（太久没拍的优先） */
  lastChapterRound?: number;
}

/**
 * 给一个候选打分。口径固定，**不要在调用侧再发明权重**——那样"为什么拍他"
 * 就说不清了，调参也调不动。
 *
 * 同处一地          +3   正在眼前，这一拍不拍他，读者会觉得镜头瞎了
 * 正朝这边来        +3   观众已经看见他往这边走，期待值最高，不接上就是断线
 * 跟玩家有关系      +min(2, |tie| / 30)
 *                       30 点好感（或仇）就顶格；仇和亲一样值钱，所以取绝对值
 * 事情快办成        +(step / of) * 2
 *                       快办成的人有"下一步就能看见结果"的势能；封顶 2，别让一件事
 *                       吃掉整个镜头预算
 * 太久没被拍        每满 3 轮 +0.5，最多 +2
 *                       没有这一项，冷门角色永远轮不上，世界会缩成三五个熟人
 *                       从没拍过的（`lastChapterRound` 缺失）按最久没拍算：
 *                       新面孔本来就该有一次露脸，否则永远排在熟人后面
 *
 * 出处优先级刻意让"同地"和"朝这边来"并列最高：它们都是**空间上的现在进行时**，
 * 比"他快办完了"更该被读者看见。
 */
export function scoreFocus(c: FocusCandidate, ctx: { playerPlace?: string; round: number }): number {
  let score = 0;

  const hisPlace = normText(c.place);
  const playerPlace = normText(ctx.playerPlace);
  if (hisPlace && playerPlace && hisPlace === playerPlace) score += 3;

  if (c.approaching === true) score += 3;

  if (typeof c.tie === "number" && Number.isFinite(c.tie)) {
    score += Math.min(2, Math.abs(c.tie) / 30);
  }

  // 进度：step 越过 of 视作 100%，of 缺失/为 0 视作没有事（不加分）。
  const of = Math.floor(c.of);
  const step = Math.floor(c.step);
  if (of > 0 && step > 0) score += Math.min(1, step / of) * 2;

  const round = Math.floor(ctx.round);
  if (Number.isFinite(round) && round > 0) {
    if (c.lastChapterRound === undefined || c.lastChapterRound === null) {
      // 没有记录 = 从没被拍过。这不是"数据缺失"而是"他还没上过镜"。
      score += 2;
    } else if (Number.isFinite(c.lastChapterRound)) {
      const gap = round - Math.floor(c.lastChapterRound);
      // 满 3 轮算一次"该轮到他了"；差 1~2 轮属于正常轮转，不额外奖励。
      if (gap >= 3) score += Math.min(2, Math.floor(gap / 3) * 0.5);
    }
  }

  return score;
}

/**
 * 挑这一拍的镜头。
 *
 * 排序：分数高的在前；同分按名字的 **Unicode 码点序**。
 * 不用 `localeCompare`——它随 ICU/locale 变，同一份存档在两台机器上会给不同的人写章，
 * 那不是"稳定排序"。名字也相同（理论上不会）就保持传入顺序。
 *
 * 不改入参：`[...list].sort`，调用方拿到的原数组顺序不变。
 */
export function pickFocusCandidates(
  list: FocusCandidate[],
  ctx: { playerPlace?: string; round: number },
  limit: number,
): FocusCandidate[] {
  const n = Math.floor(limit);
  if (!Number.isFinite(n) || n <= 0) return [];

  return [...list]
    .sort((a, b) => {
      const diff = scoreFocus(b, ctx) - scoreFocus(a, ctx);
      if (diff !== 0) return diff;
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      return 0;
    })
    .slice(0, n);
}

/**
 * 把「他手上那件事」直接折成镜头候选。
 *
 * 引擎里 step/of 本来就长在 `Pursuit` 上（`npc-line`），调用方不该为了拼候选
 * 再抄一遍字段——抄错一次，镜头就会永远给错人。
 */
export function focusCandidateFromPursuit(input: {
  name: string;
  pursuit?: Pursuit | null;
  /** 引擎记的他此刻所在地，优先于 pursuit.place */
  place?: string;
  approaching?: boolean;
  tie?: number;
  lastChapterRound?: number;
}): FocusCandidate {
  const p = input.pursuit;
  const place = normText(input.place) || normText(p?.place);
  return {
    name: input.name,
    ...(place ? { place } : {}),
    step: p ? Math.max(0, Math.floor(p.step) || 0) : 0,
    of: p ? Math.max(0, Math.floor(p.of) || 0) : 0,
    ...(input.approaching === true ? { approaching: true } : {}),
    ...(typeof input.tie === "number" && Number.isFinite(input.tie) ? { tie: input.tie } : {}),
    ...(typeof input.lastChapterRound === "number" && Number.isFinite(input.lastChapterRound)
      ? { lastChapterRound: Math.floor(input.lastChapterRound) }
      : {}),
  };
}

// ── 二、和我对上 ────────────────────────────────────────────────────────

export interface SceneClaim {
  /** 他这一章收在什么时刻（游戏内时间描述，可空） */
  time?: string;
  /** 他身上带着的东西名 */
  carries?: string[];
  /** 他这一章里知道了什么（人名/事实） */
  knows?: string[];
  /** 他这一章最后在做什么（一句人话） */
  doing?: string;
}

export interface SceneTruth {
  time?: string;
  /** 引擎账上他真有的东西 */
  items?: string[];
  /** 引擎账上他真认识的人 */
  relations?: string[];
  /** 引擎账上他在哪 */
  place?: string;
}

export interface ReconcileResult {
  ok: boolean;
  /** 对不上的地方，一句话一条（面板/正文侧可显示） */
  gaps: string[];
  /** 给写作用的补救提示（对不上时才有）：怎么改才不空降 */
  repairHint: string;
}

/**
 * 拿他章里的自述去对引擎的账。
 *
 * 只查**多出来的**，不查**没提到的**：
 *   他章里带着「半张残页」，账上没这件东西 —— 错，这是凭空变出来的；
 *   账上有一把刀，他章里没写 —— 不算错，一章不必把家当念一遍。
 * 这条不对称是刻意的：少提是取舍，多出是造假。
 *
 * 时间同理：两边都写了、且不相等，才是矛盾；一边没写就是没约束。
 *
 * 不做模糊匹配（"半张残页" vs "残页"）。宁可漏报，也不要把"他自己起的名"
 * 当成账目错误——那会逼着模型去背物品 ID，正文就没法看了。
 */
export function reconcileScene(claim: SceneClaim, truth: SceneTruth): ReconcileResult {
  const gaps: string[] = [];
  const push = (line: string) => {
    if (!gaps.includes(line)) gaps.push(line);
  };

  // ① 他手上多的东西
  const ledgerItems = truth.items || [];
  const extraItems = uniqueNames(claim.carries).filter((name) => !hasName(ledgerItems, name));
  for (const name of extraItems) {
    push(`他手上多了「${name}」，账上没有这件东西`);
  }

  // ② 他凭空认得的人
  const ledgerPeople = truth.relations || [];
  const unknownPeople = uniqueNames(claim.knows).filter((name) => !hasName(ledgerPeople, name));
  for (const name of unknownPeople) {
    push(`他说认识「${name}」，关系账上没有这个人`);
  }

  // ③ 时刻对不上（都非空才判）
  const claimTime = normText(claim.time);
  const truthTime = normText(truth.time);
  if (claimTime && truthTime && claimTime !== truthTime) {
    push(`章里收在「${claimTime}」，账上的时刻是「${truthTime}」`);
  }

  if (gaps.length === 0) return { ok: true, gaps: [], repairHint: "" };

  return { ok: false, gaps, repairHint: buildRepairHint(extraItems, unknownPeople, claimTime, truthTime, truth.place) };
}

/**
 * 补救提示要写成**能照着改的动作**，不是"请修改"。
 *
 * 核心手法是让时间富余出来：他早到、在门外等过、东西是路上得的。
 * 这样章里的一切都有来路，玩家走到他面前时，时间、身上、他知道什么、
 * 他刚才在干什么，四样都对得上。
 */
function buildRepairHint(
  extraItems: string[],
  unknownPeople: string[],
  claimTime: string,
  truthTime: string,
  place: string | undefined,
): string {
  const where = normText(place) ? `在${normText(place)}门外` : "在门外";
  const parts = [`宁可让他早两个时辰到，${where}等过`];

  if (extraItems.length > 0) {
    parts.push(`「${listShort(extraItems)}」的来路要写清：谁给的、在哪一趟得的，别一开场就在他手上`);
  }
  if (unknownPeople.length > 0) {
    parts.push(`要提「${listShort(unknownPeople)}」，先让他这一章真的见过或听人说起，别凭空认得`);
  }
  if (claimTime && truthTime && claimTime !== truthTime) {
    parts.push(`落点改成「${truthTime}」，或让他提前动身、赶到时天还没黑，别把章收在「${claimTime}」`);
  }

  return `${parts.join("；")}。不要让他此刻凭空出现在这里。`;
}

// ── 小工具（都只做 trim，不做模糊匹配）────────────────────────────────

function normText(v: unknown): string {
  return String(v ?? "").trim();
}

function uniqueNames(list: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of list || []) {
    const name = normText(raw);
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function hasName(list: string[], name: string): boolean {
  return list.some((x) => normText(x) === name);
}

function listShort(names: string[], max = 3): string {
  const head = names.slice(0, max).join("、");
  return names.length > max ? `${head} 等` : head;
}

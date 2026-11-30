/**
 * world-betroth.ts —— 关系的「请求与回应」
 *
 * 一句话：**关系不是点一下得到的东西。**
 *
 * 任何新关系（拜师 / 收徒 / 结义 / 结盟 / 道侣 / 同门 / 战友）都要走一次请求：
 *   你怎么开口 → 他够不够得着、听没听见 → 他怎么想、为什么、回了什么。
 *
 * 判定分两层，跟《鬼谷八荒》一样用**漏斗**而不是加权求和（借逻辑，不搬它的修仙名词）：
 *
 *   第一层 硬门槛（确定性、零模型）：
 *     不认识 → 他在别处又没通道 → 你们已经就是这个关系 → 关系互斥（血亲不能再认义亲等）
 *     任一命中即一票否决，且必须说清是哪一条。
 *
 *   第二层 软门槛 + 修正（交给模型）：
 *     好感够不够、境界差多少、他是什么脾气、站在哪一边——
 *     这些不否决，但决定他**应还是拒**，以及拒绝时怎么说。
 *
 * 关键：这一层只判断「能不能开口」，**不判断成不成**。成不成由模型演出来，
 * 过程与结论一起回给玩家——只给结果不给过程，等于把一场戏压成一个勾。
 */

import type { BondKind } from "./world-contacts";

// ── 一、哪些关系可以请求 ──────────────────────────────────────────────────

/**
 * 只能通过"请求—回应"形成的关系。
 *
 * 血亲（kin）不在其中：那是开局就定死的关系表，只能查看；
 * 血亲也不可解除——血缘断了不合逻辑，改宗改姓也改不掉。
 */
export const REQUESTABLE_BONDS: readonly BondKind[] = [
  "master",   // 拜师：他教我
  "disciple", // 收徒：我教他
  "sworn",    // 结义
  "ally",     // 结盟
  "lover",    // 道侣
  "peer",     // 同门
  "comrade",  // 战友
] as const;

/** 请求这个关系，玩家嘴上说的是什么动作 */
export const REQUEST_VERB: Record<string, string> = {
  master: "拜师",
  disciple: "收徒",
  sworn: "结义",
  ally: "结盟",
  lover: "结为道侣",
  peer: "认作同门",
  comrade: "认作战友",
};

/** 这个关系能不能主动解除：血亲不可断，其余可断但断了不自动复原 */
export function isDissolvable(bond: BondKind | undefined): boolean {
  if (!bond) return false;
  return bond !== "kin" && bond !== "acquaintance";
}

/**
 * 关系互斥表：双方已经是什么关系时，就不能再认什么。
 *
 * 依据（借鬼谷的结构，不搬它的词）：
 *   - 血缘是出生就定的身份，不能再叠一层义亲/道侣；
 *   - 一个身份位只放一个人：已有师父就不能再拜第二个；
 *   - 师徒与道侣不并存——想换先断再求。
 */
const EXCLUSIVE: Partial<Record<BondKind, BondKind[]>> = {
  kin: ["sworn", "lover", "master", "disciple", "peer", "ally", "comrade"],
  // 师徒双向互斥：他既是你师父又是你徒弟，这层身份就说不清了
  master: ["master", "disciple", "lover"],
  disciple: ["disciple", "master", "lover"],
  lover: ["lover", "master", "disciple", "kin"],
  sworn: ["kin", "lover"],
  peer: ["kin", "lover"],
  ally: ["kin"],
  comrade: ["kin"],
};

// ── 二、请求的上下文与门槛 ────────────────────────────────────────────────

export interface BondRequestContext {
  /** 谁在请求（玩家名） */
  me: string;
  /** 向谁请求 */
  target: string;
  /** 想结成的这段关系（从"我"这一侧看，他是什么） */
  want: BondKind;
  round: number;
  /** 此刻是否在同一处（由场景层给，不猜坐标） */
  coLocated: boolean;
  /** 有没有联系通道（递过传音符并通了，才谈得上远程请求） */
  hasChannel: boolean;
  /** 是否知道这个人存在 */
  known: boolean;
  /** 好感 -100..100（他对你的观感） */
  relation: number;
  /** 他目前与"我"是什么关系（没有就 undefined） */
  existingBond?: BondKind;
  /** 你说的话（可以是空的——空就让正文替他挑一句开场） */
  words?: string;
}

export interface BondGate {
  allowed: boolean;
  /** 卡在哪一层；直接放行是 pass */
  stage: "reach" | "exclusive" | "existing" | "pass";
  /** 人话：为什么开不了口。玩家要看得懂，不许"操作失败" */
  reason: string;
  /** 关系标签（用于文案，例如「师父」） */
  wantLabel: string;
}

/** 关系的中文名（本地表，不依赖外部词典，避免循环引用） */
const WANT_LABEL: Record<string, string> = {
  master: "师父",
  disciple: "徒弟",
  sworn: "义亲",
  ally: "盟友",
  lover: "道侣",
  peer: "同门",
  comrade: "战友",
};

/**
 * 第一层：硬门槛。**零模型、确定性。**
 *
 * 这里回答的只是「他有没有机会听见你开口」，
 * 不回答「他会不会答应」——那是下一层、模型的事。
 */
export function gateBondRequest(ctx: BondRequestContext): BondGate {
  const wantLabel = WANT_LABEL[ctx.want] || ctx.want;

  // 不认识的陌生人：连话都递不到，更谈不上拜师
  if (!ctx.known) {
    return {
      allowed: false, stage: "reach", wantLabel,
      reason: `你还不认识${ctx.target}——连他的底细都没摸清，谈${wantLabel}太早。`,
    };
  }

  // 够不着：不在跟前，又没有能传话的路
  if (!ctx.coLocated && !ctx.hasChannel) {
    return {
      allowed: false, stage: "reach", wantLabel,
      reason: `${ctx.target}不在此处，你的话递不过去——先递一份传音符，通了才谈得上开口。`,
    };
  }

  // 已经是这个关系了：不用再求
  if (ctx.existingBond === ctx.want) {
    return {
      allowed: false, stage: "existing", wantLabel,
      reason: `你们已经是${wantLabel}了，不用再求一次。`,
    };
  }

  // 关系互斥：身份位只放一个人，血亲不能叠层
  const blockedBy = ctx.existingBond ? EXCLUSIVE[ctx.existingBond] : undefined;
  if (blockedBy && blockedBy.includes(ctx.want)) {
    const from = WANT_LABEL[ctx.existingBond!] || ctx.existingBond;
    return {
      allowed: false, stage: "exclusive", wantLabel,
      reason: `你们现在是${from}——这个身份不能再叠${wantLabel}。想换，得先断了再求。`,
    };
  }

  return { allowed: true, stage: "pass", wantLabel, reason: "" };
}

/**
 * 软门槛只是提示，不否决。
 *
 * 为什么不在这里判死：好感低不等于一定被拒——
 * 一个看中你资质的人，也可能在好感不高时收你。这种"不讲道理"的余地，
 * 必须留给模型，而不是被一个阈值提前掐死。
 */
export function softHint(ctx: BondRequestContext): string {
  const r = ctx.relation;
  if (r <= -40) return "他对你积怨很深，多半不会给好脸。";
  if (r < 0) return "他对你还有些戒心。";
  if (r < 20) return "你们只是脸熟，谈不上交情。";
  if (r < 60) return "他对你印象不错。";
  return "他一直拿你当自己人。";
}

// ── 三、过程的结构 ────────────────────────────────────────────────────────

export type BondVerdict = "accepted" | "refused" | "undecided";

/** 过程的一步：谁、在做什么、说了什么 */
export interface BondStep {
  /** 阶段：scene＝整段推演（2026-11-28 起只有这一种） */
  stage: "ask" | "reach" | "read" | "answer" | "scene";
  /** 这一步是人话，直接显示给玩家 */
  text: string;
}

export interface BondRequestResult {
  ok: boolean;
  want: BondKind;
  target: string;
  gate: BondGate;
  /** 过程：从开口到回应，一步不省 */
  steps: BondStep[];
  /** 他的结论；卡在门槛上时为空 */
  verdict?: BondVerdict;
  /** 为什么（模型写） */
  hisReason?: string;
  /** 他说的原话（模型写） */
  hisWords?: string;
  /** 写进正文的一小段（模型写） */
  narrative?: string;
}

// ── 四、给模型的任务：演他，不要当裁判 ────────────────────────────────────

export interface BondPromptInput {
  ctx: BondRequestContext;
  /** 他的身份/宗门等一句话简介 */
  targetBrief?: string;
  /** 他的性格关键词 */
  personality?: string;
  /** 双方境界差的口头描述（高/低/相当），由调用方给 */
  realmNote?: string;
  /** 在场的第三方（会影响他要不要顾面子） */
  present?: string[];
  /** 你说的话；空则请他替你补一句开场 */
  words?: string;
  genre?: string;
}

/**
 * 请求关系的提示词。
 *
 * 三条硬要求，全是为了「给过程、不给勾」：
 *   1. 必须写出他怎么想（顾虑什么、图什么），不是只给结论；
 *   2. 必须有原话，用他的语气，不要旁白式的"他表示同意"；
 *   3. 拒绝也要有具体理由，不许"含糊其辞""不置可否"就算完（undecided 必须有由头）。
 */
export function buildBondRequestPrompt(input: BondPromptInput): string {
  const { ctx } = input;
  const verb = REQUEST_VERB[ctx.want] || "结个关系";
  const wantLabel = WANT_LABEL[ctx.want] || ctx.want;
  const lines: string[] = [];

  lines.push(`你正在扮演「${ctx.target}」，不是叙述者，也不是裁判。`);
  lines.push(`玩家「${ctx.me}」向你提出${verb}——把你当成${wantLabel}。你要以「${ctx.target}」的身份当场回应。`);
  lines.push("");
  lines.push(`【这个人】${ctx.target}${input.targetBrief ? `：${input.targetBrief}` : ""}`);
  if (input.personality) lines.push(`【他的脾气】${input.personality}`);
  if (input.realmNote) lines.push(`【境界】${input.realmNote}`);
  lines.push(`【他对玩家的观感】好感 ${ctx.relation}（${softHint(ctx)}）`);
  if (input.present && input.present.length) lines.push(`【在场的人】${input.present.join("、")}——当着人，他会更顾面子，也更在意别人怎么看。`);
  lines.push("");
  if (input.words?.trim()) {
    lines.push(`【玩家刚才说的】「${input.words.trim()}」`);
  } else {
    lines.push(`【玩家刚才说的】（他没多说，只把意思递到了——你替他想一句开口的话，再回应。）`);
  }
  lines.push("");
  lines.push(`【该不该应的标尺】（别一律往"不置可否"上躲——那样谁都结不成关系）`);
  lines.push(`· 好感 60 以上、又没有身份冲突：倾向应。挑一个体面的理由应下（"你这脾气对我路子"），别端着。`);
  lines.push(`· 好感 0–60（陌生到脸熟）：**看他图什么**——这人有没有用、资质如何、应下会不会有麻烦。有好处就应，没好处才推。别因为"不熟"就一律拒绝，江湖上多的是头回见面就收徒结义的。`);
  lines.push(`· 好感 0 以下或有旧怨：倾向拒，把理由说透。`);
  lines.push(`· 身份冲突（师徒/道侣/血亲互相顶）：直接拒，并点明得先断哪一层。`);
  lines.push(`· 只有真的"还得再看看你"才用 undecided；十次请求里最多两三次，不许次次都用它拖。`);
  lines.push(`· 他若答应，别写得像施舍——答应本身要有他的算计（收个能干活的、结个有用的盟）。`);
  lines.push("");
  lines.push(`【你要做的】`);
  lines.push(`1. 先在 thinking 里想清楚：他图什么、顾虑什么、这件事对他有什么好处或麻烦。两三句，具体，不要空泛。`);
  lines.push(`   —— 这段只给系统看，玩家看不到，**不要**把它搬进 narrative。`);
  lines.push(`2. 再按上面的标尺给结论：应、不应，或者不置可否（undecided）。不置可否必须给由头，例如"要看你接下来的本事"，不能只是拖着。`);
  lines.push(`3. 必须有一句他的原话，用他的口气。别写"他表示同意"这种旁白。`);
  lines.push(`4. 拒绝要给能听懂的理由：嫌你境界不够、怕惹麻烦、门派规矩、看你不顺眼、正在气头上——都行，但要具体。理由是给系统记账的，别在 narrative 里写成"他因为…所以…"的旁白。`);
  lines.push(`5. 不要在话里加"系统""判定""成功率"这类词——你是在活人，不是在跑程序。`);
  lines.push("");
  lines.push(`【narrative 怎么写——这是玩家唯一会看到的那一段】`);
  lines.push(`· 一整段连续叙述，100-180 字，**用「你」指玩家**；不要写玩家的姓名，也不要中途切成第三人称。`);
  lines.push(`· 顺序：他听见你这话的第一反应（眼神、动作、停顿、手里的东西）→ 他开口的原话 → 这件事落在他哪句话或哪个动作上。`);
  lines.push(`· **不要出现"他应了——因为…""他回绝了——因为…""他觉得…""他心里…"**这类裁判句与心理旁白。`);
  lines.push(`  他的算计只能从神态和措辞里透出来，让玩家自己读出来。`);
  lines.push(`· 第一句直接接在玩家那句话后面，不要复述玩家说了什么。`);
  lines.push("");
  lines.push(`【只输出这个 JSON，不要别的】`);
  lines.push(`{"thinking":"他心里转的两三句（后台，不显示）","verdict":"accepted|refused|undecided","reason":"一句话理由（后台，不显示）","words":"他的原话","narrative":"一整段叙述：第二人称，含他的反应与原话，100-180字"}`);

  return lines.join("\n");
}

/**
 * 解析模型回的 JSON。宁可空着也不编：
 * 解析不出来就返回 null，调用方退回「没能对上话」的过程，而不是伪造一个结论。
 */
export function parseBondVerdict(raw: string): {
  thinking: string;
  verdict: BondVerdict;
  reason: string;
  words: string;
  narrative: string;
} | null {
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj: any;
  try {
    obj = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const verdict = obj?.verdict;
  if (verdict !== "accepted" && verdict !== "refused" && verdict !== "undecided") return null;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    thinking: str(obj.thinking),
    verdict,
    reason: str(obj.reason),
    words: str(obj.words),
    narrative: str(obj.narrative),
  };
}

/**
 * 把一次关系请求演成**一整段**（2026-11-28，用户口径）。
 *
 * 旧版把过程拆成四帧显示，真机长这样：
 *   开口｜你开口："我要加入 给不给面子"
 *   够不着？｜隔着传音，陆沉舟收到了你的话。
 *   他心里｜他这时开口要认同门，当着鸨母、小厮的面…（直接把 NPC 的脑内摊给玩家）
 *   他回你｜陆沉舟说："你既有这份心…"
 *   他回你｜陆沉舟应了——当众应下不损颜面，且多个可用之人…（裁判句）
 *   他回你｜陆沉舟闻言，目光在沈观澜脸上停了停…（同一件事说第三遍，还叫玩家全名）
 * 用户原话：「交互不需要这样 而是一段整体推演，这样太尬了，判定是后台不是前台的」。
 *
 * 现在只有一段：你在前，他的反应与原话在后，结果从他做了什么里露出来；
 * 判定（accepted/refused/reason）只回数据层，不进这段话——
 * 玩家该从"他便认了你这个同门"里读出来，而不是读一句"他应了——因为…"。
 */
export function composeBondScene(
  ctx: BondRequestContext,
  gate: BondGate,
  verdict?: { thinking?: string; reason?: string; words?: string; narrative?: string; verdict?: BondVerdict },
): string {
  const verb = REQUEST_VERB[ctx.want] || "结个关系";
  const said = ctx.words?.trim() || "";
  const target = ctx.target;
  /** 引号里那句若自带收尾标点，就不再补一个（免得出现「…」。） */
  const stripEnd = (s: string) => s.replace(/[。！？…]+$/, "");

  // 张不开嘴：只交代卡在哪，不替他编任何反应
  if (!gate.allowed) {
    return `${said ? `你开口："${stripEnd(said)}"。` : ""}${gate.reason}`;
  }

  const scene = verdict?.narrative?.trim() || "";
  const parts: string[] = [];

  // 你的话。模型写的叙述里若已经带上这句，就不再说一遍
  if (said && !scene.includes(said)) parts.push(`你开口："${stripEnd(said)}"。`);
  else if (!said) parts.push(`你把意思递了过去：想请${target}与你${verb}。`);

  // 隔着距离才有"传音"这一层；当面说就一句都不必提
  if (!ctx.coLocated && !/传音|隔着/.test(scene)) {
    parts.push(`这话是隔着传音递过去的，${target}收到了。`);
  }

  if (scene) {
    parts.push(scene);
    return parts.join("");
  }

  // 模型没给叙述：只写他做了什么，不替他编理由，也不写裁判句
  const words = verdict?.words?.trim();
  parts.push(words ? `${target}说："${stripEnd(words)}"。` : `${target}听了，没有立刻答话。`);
  if (verdict?.verdict === "accepted") parts.push(`他把这事点了头，算是定下了。`);
  else if (verdict?.verdict === "refused") parts.push(`他没有接这个话头。`);
  else if (verdict?.verdict === "undecided") parts.push(`他把话岔开了，没给你准话。`);
  else parts.push(`话到这里就断了——这一次没能把意思递明白。`);
  return parts.join("");
}

/**
 * 过程（对外仍叫 steps，兼容调用方）。
 * 2026-11-28 起只产出一条 `scene`：碎片化的四帧不再显示。
 */
export function composeBondSteps(
  ctx: BondRequestContext,
  gate: BondGate,
  verdict?: { thinking?: string; reason?: string; words?: string; narrative?: string; verdict?: BondVerdict },
): BondStep[] {
  return [{ stage: "scene", text: composeBondScene(ctx, gate, verdict) }];
}

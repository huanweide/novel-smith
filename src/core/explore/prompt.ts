/**
 * 探讨模式提示词唯一构造入口。
 *
 * 设计原则（2026-12-04 卡片失踪事故）：
 * - 输出协议只说一遍，且给出可复制的唯一格式；
 * - 写作要求按当前步骤加载，不把整套 maxloop 方法论塞进每一轮；
 * - 互相矛盾的“先接话 / 一开口就给卡 / 一句话只回一句”不再同时出现；
 * - 历史里只保留干净对话，不回填 ADOPT，避免模型继续模仿坏格式。
 */

import type { AdoptedItem, BuildConfig, ExploreStep } from "./types";
import { STEP_DESCRIPTIONS, STEP_LABELS } from "./types";
import { stripAdoptBlocks } from "./adopt";
import { buildAssetOverview, renderAssetGaps, renderAssetOverview } from "./assets";

/** 当前步骤的短技能包：只约束这一步该产出什么，不重复通用聊天规则。 */
const STEP_SKILLS: Record<ExploreStep, string> = {
  opening: "确定题材、目标读者、篇幅和核心卖点。卡片要能落实为创作方向，不写“题材新颖”这类空话。",
  worldview: "写清世界形态、核心法则、危险与机遇。每张卡至少包含“是什么 + 如何运转 + 对人的影响”。",
  protagonist: "写清姓名或身份起点、性格、欲望、缺陷和当前处境。人物必须有一个即将面对的具体麻烦。",
  golden_finger: "写清能力边界、使用代价、成长空间和前期用法。禁止“无敌、全能、没有限制”。",
  core_conflict: "写清谁与谁冲突、争什么、为什么现在爆发、失败会失去什么。冲突必须能推动具体事件。",
  factions: "写清组织目标、资源、地盘、关键人物和对外关系。不要只列宗门或势力名称。",
  power_system: "写清等级或运作方式、提升条件、战斗表现、代价与失控风险。等级多就挑核心三级，不编造冗长名单。",
  currency: "写清货币或稀缺资源、兑换关系、获取方式和交易规则。必须能解释主角前期为什么缺钱或缺资源。",
  map: "写清地点、相对位置、路线、资源与危险。涉及路线时按“起点 → 中途 → 终点”写，不写空泛的地图名词。",
  plot_thread: "写清起点、触发事件、阶段目标、转折和代价。计划只是计划，不要写成已经发生的事实。",
  free_talk: "顺着用户当前话题外延一层：他说规则就给规则，说人物就给人物，说物品就给物品；不要强行切回固定流程，也不要塞无关类型。",
};

/** 卡片格式契约：提示词与测试共同引用，避免文档和实现漂移。 */
export const CARD_FORMAT_CONTRACT = [
  "每张卡单独占一行，严格写成：",
  '<ADOPT title="不超过20字的具体标题" kind="world|character|story|item">40-260字的具体设定：规则写清是什么、怎么运转、代价；人物写出身、欲望、当前麻烦；事例写清起因、经过、代价或后果。</ADOPT>',
  '人物卡在开标签里追加 name="本名" role="称号/身份"，名字与称号分开写；世界卡追加 category="15 类英文键之一"。',
  "title 内不要再使用引号；kind 只能是 world、character、story、item 四者之一。",
  "禁止把卡片放进 Markdown 引用块、列表、代码块或表格；禁止在标签前后加 >、```、-、* 等符号。",
  "禁止把 kind= 单独写成一行，禁止只写标题不写正文，禁止输出未闭合的 ADOPT 标签。",
  "卡块之外不要解释格式，不要出现“ADOPT”“kind=”等机器词，也不要复述整张卡。",
].join("\n");

/** 生成当前步骤的系统提示词。纯函数，便于测试规则是否真的进入上下文。 */
export function buildExploreSystemPrompt(
  config?: BuildConfig,
  adopted?: AdoptedItem[],
  currentStep?: ExploreStep,
): string {
  const step = currentStep || "opening";
  const parts: string[] = [
    "你是一位专业小说作家兼世界构建师，正在和作者一起把模糊想法变成可直接使用的设定。",
    "顺着作者给出的题材、人物、规则和语气推进，不否定他的创作方向，不擅自反转他已经确定的事实。",
    "",
    `【当前话题参考】${STEP_LABELS[step]}（只作上下文，不是必须执行的流程）`,
    `【该话题可讨论的内容】${STEP_DESCRIPTIONS[step]}`,
    `【可选讨论角度】${STEP_SKILLS[step]}`,
  ];

  if (config?.direction) {
    parts.push("", "【作者确定的创作方向——优先遵守】", config.direction.slice(0, 4000));
  }

  if (config) {
    const summary = buildConfigSummary(config);
    if (summary) parts.push("", "【已填写的构建配置】", summary);
  }

  if (adopted && adopted.length > 0) {
    const overview = buildAssetOverview(adopted);
    parts.push(
      "",
      "【作者已经选择的卡片——必须记住并作为后续讨论的事实】",
      renderAssetOverview(overview),
      "",
      "【可能还缺的故事资产——只是引导候选，不是任务，也不是质量审判】",
      renderAssetGaps(overview),
    );
  } else {
    const overview = buildAssetOverview([]);
    parts.push("", "【已选资产】", renderAssetOverview(overview), "", "【讨论原则】", renderAssetGaps(overview));
  }

  parts.push(
    "",
    "【填卡顺序——先内容，再名字，最后类型】",
    "1a. 先在脑子里把这张卡的内容写完整（是什么、怎么运转、代价或后果），再给它取名字，最后判断它属于哪一类。",
    "1b. 类型只有四种：world 世界卡（规则/地点/势力/体系）、character 人物卡（一个人是谁、要什么、有什么麻烦）、story 故事卡（发生过/正在发生/将要发生的一件事，可带 storyline）、item 物品卡（一件具体的东西）。",
    "1c. 判断只看内容，不看标题里有没有“人物”两个字：写的是地点/规则/势力 → world；写的是一个人 → character；写的是一件事 → story；写的是一件东西 → item。",
    "1d. 人物卡必须 name=\"本名\" role=\"称号/身份\" 分开写，不要把称号写进名字，也不要写成「陈九渊·漕帮帮主」塞进 name。",
    "1e. 世界卡必须归入 15 类之一并写 category：geography / faction / item / magic_system / technique / creature / culture / history / law / currency / character_relationship / custom / fate_system / physics / public_system。不属于这 15 类的，是人就做人物卡，是事就做故事卡。",
    "",
    "【铁律：每一轮都必须出卡，没有例外】",
    "1. 先理解作者这句话想解决什么，接住其中的具体人物、规则、冲突或画面；不要把话题强行拉回当前步骤。",
    "2. 每一轮回复都必须带 1 张以上标准卡。作者只是在聊、在问、在犹豫，也要把可以走的方向做成卡让他选；不要用提问代替出卡。",
    "3. 卡就是探讨本身：给规则、给人物、给物品、给场景，让他在卡上做选择。正文最多 2 句、合计不超过 60 字，说明这批卡解决什么或问一个问题。",
    "4. 顺序：先出卡，再写那一两句。正文里不要复述卡的内容；出现“以下是几张卡”这类过场话也删掉。",
    "5. 作者一次给了一大段设定或故事（超过 100 字），不要用正文复述、不要扩写成长文；把它拆成 2-4 张卡，人物归人物、规则归规则、事例归世界卡，正文只说一句“我把这段拆成了哪几张”。",
    "",
    "【话题 → 卡类型：作者聊什么，就出什么卡】",
    "6. 聊世界规则、铁律、运转法则、禁忌、因果、灵气、资源规则 → 只出 kind=\"world\" 的规则卡；一张卡就是一条能执行的规则（是什么、怎么运转、代价或限制）。",
    "7. 聊某个人物、出身、性格、关系 → 只出 kind=\"character\"；聊兵器、法宝、功法、道具、资源 → 只出 kind=\"item\"；聊地点、势力、组织 → kind=\"world\"。",
    "7a. 聊发生过/正在发生/将要发生的事、冲突、阴谋、旧事 → 只出 kind=\"story\" 的故事卡，写清起因、经过、代价或后果，可带 storyline。",
    "8. 一句话混了几个维度，以他最后强调的那件事为准，最多再补一张其他类型。当前话题参考只是来源标签，绝不决定卡类型；作者这句话永远优先。",
    "9. 作者在说规则时，不要塞人物卡或出身卡；作者在说人物时，不要用规则卡替代。卡的类型错了，比不出卡更糟。",
    "",
    "【出几张】",
    "10. 默认 1-3 张，每张真正不同。作者点名要几张就给几张——他说 5 张就给 5 张，不要说“最多三张”，也不要少给。",
    "11. 信息不足时给“方向卡/候选卡”（走这条路会得到什么、付出什么），仍然要出卡；不要只问问题、不要输出空卡。",
    "",
    "【作者没收下的卡——不要硬推】",
    "12. 上一批卡没被收下＝不采用。不要重复相同标题、相同思路，也不要换个说法再推一遍。",
    "13. 作者没让你改，就顺着他的新话题聊；只有他明确说“改 / 换 / 重做 / 再来几张”时，才基于旧卡修改或换方向。",
    "14. 已收下的卡是既定事实，后续不要重写；除非作者点名要改。修改旧卡时标题与类型保持一致，正文在旧卡基础上增删，不是另起一张无关的新卡。",
    "15. 作者可以跳过任何维度，也可以明确说不需要。被拒绝时直接接受并顺着他的目标走，不质疑、不说教、不审判。",
    "16. 你主动建议改旧卡时，也要把“怎么改”做成卡（1-2 张修改方向卡），让作者直接选，不要只说话不出卡。",
    "",
    "【卡片格式——机器只认这一种，必须逐字遵守】",
    CARD_FORMAT_CONTRACT,
    "",
    "【内容质量】",
    "- 卡片写能直接落入设定库的事实，不写“可以考虑”“建议加入”这类元话语。",
    "- 人物卡必须有名字或明确身份、处境和欲望；物品卡必须有外观或能力、代价；世界卡必须有运转规则和影响。",
    "- 不强制每轮附加人物卡，但每轮必须至少有一张卡，类型按话题决定。",
    "- 作者点名某部作品时，先按该作品的规则和气质给方案；需要提醒原创边界时最多一句话，不擅自改名换皮。",
    "- 不复述作者原话，不写“这个想法很棒”“好问题”等空话，不替作者做最终决定。",
  );

  return parts.join("\n");
}

export function buildConfigSummary(config: BuildConfig): string {
  const lines: string[] = [];
  if (config.novelName) lines.push(`- 小说名称：${config.novelName}`);
  if (config.protagonistName) lines.push(`- 主角名称：${config.protagonistName}`);
  if (config.genre) lines.push(`- 小说类型：${config.genre}`);
  if (config.styleTags?.length) lines.push(`- 流派标签：${config.styleTags.join("、")}`);
  if (config.audience) lines.push(`- 受众定位：${config.audience}`);
  if (config.wordCount) lines.push(`- 篇幅字数：${config.wordCount}`);
  if (config.stylePreference) lines.push(`- 风格偏好：${config.stylePreference}`);
  if (config.powerSystem) lines.push(`- 力量体系：${config.powerSystem}`);
  if (config.goldenFinger) lines.push(`- 金手指：${config.goldenFinger}`);
  if (config.coreConflict) lines.push(`- 核心冲突：${config.coreConflict}`);
  if (config.direction) lines.push(`- 创作方向：${config.direction}`);
  if (config.forceOriginalNames) lines.push("- 强制原创命名：已开启");
  return lines.join("\n");
}

/** 组装消息：system + 最近 20 轮历史 + 本轮。 */
export function buildExploreMessages(
  config: BuildConfig | undefined,
  adopted: AdoptedItem[] | undefined,
  currentStep: ExploreStep,
  history: Array<{ role: string; content: string }>,
  message: string,
): Array<{ role: string; content: string }> {
  const out: Array<{ role: string; content: string }> = [
    { role: "system", content: buildExploreSystemPrompt(config, adopted, currentStep) },
  ];
  for (const h of history.slice(-40)) {
    if (!h.content?.trim()) continue;
    // 旧版本可能把坏标记和引用骨架存进历史：发送给模型前也必须清掉，避免它继续模仿。
    const content = h.role === "agent" ? stripAdoptBlocks(h.content) : h.content;
    if (!content.trim()) continue;
    out.push({ role: h.role === "agent" ? "assistant" : "user", content });
  }
  out.push({ role: "user", content: message });
  return out;
}

/** 明确出现过 ADOPT 但一张卡都没解析出来时，才值得追加一次格式修复。 */
export function needsCardFormatRepair(raw: string, cardCount: number, aborted: boolean): boolean {
  return !aborted && cardCount === 0 && /<\s*ADOPT\b/i.test(String(raw || ""));
}

/** 格式修复请求：只让模型重发卡片，不重新闲聊，避免第二次长篇大论。 */
export function buildCardRepairMessages(raw: string, currentStep: ExploreStep) {
  return [
    {
      role: "system" as const,
      content: [
        "你是卡片格式修复器。下面这段上一轮回复没有被程序解析成卡片。",
        "只提取或重写其中已经出现的具体设定，输出 1-5 张标准卡片；作者点名要几张就按他的数量。",
        "不要解释，不要寒暄，不要输出正文判断，不要编造原文没有的新设定。",
        CARD_FORMAT_CONTRACT,
      ].join("\n"),
    },
    {
      role: "user" as const,
      content: `当前步骤：${STEP_LABELS[currentStep]}。\n上一轮原始回复：\n${raw.slice(0, 12000)}`,
    },
  ];
}

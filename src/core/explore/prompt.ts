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
  free_talk: "顺着用户当前话题外延一层，给能直接采用的人物、规则或事件；不要强行切回固定流程。",
};

/** 卡片格式契约：提示词与测试共同引用，避免文档和实现漂移。 */
export const CARD_FORMAT_CONTRACT = [
  "每张卡单独占一行，严格写成：",
  '<ADOPT title="不超过20字的具体标题" kind="character|item|world">40-160字的具体设定，写清是什么、怎么运作、代价或限制。</ADOPT>',
  "title 内不要再使用引号；kind 只能是 character、item、world 三者之一。",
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
    `【当前步骤】${STEP_LABELS[step]}`,
    `【这一步要聊透】${STEP_DESCRIPTIONS[step]}`,
    `【本步技能要求】${STEP_SKILLS[step]}`,
  ];

  if (config?.direction) {
    parts.push("", "【作者确定的创作方向——优先遵守】", config.direction.slice(0, 4000));
  }

  if (config) {
    const summary = buildConfigSummary(config);
    if (summary) parts.push("", "【已填写的构建配置】", summary);
  }

  if (adopted && adopted.length > 0) {
    parts.push("", `【已经收下的设定（最近 ${Math.min(adopted.length, 15)} 条，属于既有事实）】`);
    for (const item of adopted.slice(-15)) {
      parts.push(`- [${STEP_LABELS[item.step] || "设定"}] ${item.title}：${item.content.slice(0, 150)}`);
    }
    parts.push("新卡必须与这些事实相容，不要改名重写或重复收录；若作者的新想法确实冲突，先用一句话指出，再按作者选择给方案。");
  }

  parts.push(
    "",
    "【这一轮的回复顺序】",
    "1. 先用一句不超过40字的话接住作者刚说的具体点，不要客套，不要重复他的整句话。",
    "2. 紧接着给 1-3 张真正不同的新卡。信息少就给 1 张完整的卡；不要为了凑数把同一件事换个说法。",
    "3. 卡全部结束后，再写 2-4 句判断：指出一个好处、一个风险或下一步最该补的细节，最后可以给一个明确问题。",
    "4. 如果当前信息不足以形成具体设定，就只问一个最关键的问题；此时不要宣称“三张新卡”，也不要输出空卡。",
    "",
    "【卡片格式——机器只认这一种，必须逐字遵守】",
    CARD_FORMAT_CONTRACT,
    "",
    "【内容质量】",
    "- 卡片写能直接落入设定库的事实，不写“可以考虑”“建议加入”这类元话语。",
    "- 人物卡必须有名字或明确身份、处境和欲望；物品卡必须有外观或能力、代价；世界卡必须有运转规则和影响。",
    "- 不强制每轮附加人物卡；只有当前话题确实需要某个具体人物时才加。",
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
        "只提取或重写其中已经出现的具体设定，输出 1-3 张标准卡片。",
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

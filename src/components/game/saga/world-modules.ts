"use client";

/**
 * 世界卡工作台 · 板块定义（2026-11-29）
 *
 * 用户原话：「把小说模式的都平移过来就好了……功能性、风格、体系架构、端到端，
 * 前端可以不一样，后端学习」。
 *
 * 小说侧的 `components/workspace/worldPanelData.ts` 干的是同一件事：
 *   15 个板块，每个板块有自己的图标、一句人话说明、一套**新建字段模板**。
 * 有模板才是关键——玩家加一条设定时不是对着空 textarea 发呆，
 * 而是按「类型 / 首领 / 领地 / 描述」几格填，填完拼成正文。
 *
 * 平移时改了三处，都是为了游戏本：
 *   ① 字段裁到 2–4 个：游戏本要的是「够 AI 用」，不是一张设定集表；
 *   ② 每个板块多一句「什么时候会用到」，让玩家知道这条设定值不值得写；
 *   ③ 不抄 `character_relationship` 的「角色A/角色B」表单——游戏本的人物关系
 *      由引擎按事件自动长（`world-social` / `npc-trace`），手填一张关系表会和它打架。
 *
 * **板块名不在这里定义**：正本是 `core/game/narrative/types.ts` 的 `WORLD_MODULE_LABELS`。
 * 这里只补它没有的三样（图标、一句说明、新建字段）。同一个名字存两份，
 * 迟早出现「左边叫地理地图、右边叫地理」这种漂移——这项目已经因为两套真相踩过好几次。
 */

import type { IconName } from "@/components/ui/icons";
import type { WorldCategory } from "@/lib/world-category-classifier";
import { WORLD_MODULE_LABELS } from "@/core/game/narrative/types";

export interface WorldFieldDef {
  key: string;
  label: string;
  placeholder: string;
  type: "text" | "textarea";
}

export interface GameWorldModule {
  key: WorldCategory;
  icon: IconName;
  /** 这个板块装什么 */
  desc: string;
  /** 新建时的字段模板 */
  fields: WorldFieldDef[];
}

export const GAME_WORLD_MODULES: GameWorldModule[] = [
  {
    key: "geography",
    icon: "globe",
    desc: "大陆、国家、城市、宗门、秘境",
    fields: [
      { key: "type", label: "类型", placeholder: "大陆 / 国家 / 城市 / 秘境 / 关隘", type: "text" },
      { key: "parent", label: "属于", placeholder: "它上面是哪一级（如：青州）", type: "text" },
      { key: "body", label: "是什么样", placeholder: "环境、地标、这里的人靠什么活着", type: "textarea" },
    ],
  },
  {
    key: "faction",
    icon: "sword",
    desc: "宗门、家族、朝廷、帮派",
    /**
     * 2026-11-29 用户：「势力也是填表卡只是单独出来的一部分，势力内容的话要把整体势力说清楚，
     * 其中人物，宗旨，活动区域，特殊之处等，参考世界卡的填写即可」。
     *
     * 字段顺序就是提示词里的信息优先级：注入只截前 80 字（见 narrative/context），
     * 所以 类型 → 宗旨 → 区域 必须排在最前面，人名和特殊之处在后。
     * 「包含哪些势力」只在综述卡（武林九宗四家 / 五大神秘组织）上写，
     * 单个势力留空——它是「这个格局由谁组成」，不是「我属于谁」。
     */
    fields: [
      { key: "type", label: "类型", placeholder: "宗门 / 家族 / 朝廷 / 帮派", type: "text" },
      { key: "creed", label: "宗旨", placeholder: "信条与所求，一句话", type: "text" },
      { key: "territory", label: "活动区域", placeholder: "地盘、据点、常出没的地方", type: "text" },
      { key: "figures", label: "主要人物", placeholder: "主事者与骨干，以顿号分隔", type: "text" },
      { key: "special", label: "特殊之处", placeholder: "独门手段、资源、门规、忌讳", type: "textarea" },
      { key: "relations", label: "对外关系", placeholder: "交好、结怨、忌惮", type: "text" },
      { key: "status", label: "眼下处境", placeholder: "强弱、所缺、所争", type: "text" },
      { key: "includes", label: "包含哪些势力", placeholder: "综述条目填写，单个势力留空", type: "text" },
    ],
  },
  {
    key: "item",
    icon: "gem",
    desc: "法宝、丹药、材料、随身之物",
    fields: [
      { key: "type", label: "类型", placeholder: "武器 / 丹药 / 法宝 / 材料", type: "text" },
      { key: "owner", label: "在谁手里", placeholder: "人名，或写「无主」", type: "text" },
      { key: "body", label: "有什么用", placeholder: "外观、用处、来历、代价", type: "textarea" },
    ],
  },
  {
    key: "magic_system",
    icon: "sparkles",
    desc: "境界划分、能量规则",
    fields: [
      { key: "levels", label: "等级序列", placeholder: "炼气 → 筑基 → 金丹 → ……", type: "text" },
      { key: "cost", label: "代价", placeholder: "用什么换力量（灵气/寿元/血）", type: "text" },
      { key: "body", label: "怎么算破境", placeholder: "卡在哪儿、靠什么过去", type: "textarea" },
    ],
  },
  {
    key: "technique",
    icon: "scroll",
    desc: "功法、招式、阵法、手艺",
    fields: [
      { key: "type", label: "类型", placeholder: "攻击 / 防御 / 身法 / 阵法 / 手艺", type: "text" },
      { key: "grade", label: "品阶", placeholder: "凡 / 灵 / 宝 / 仙 / 神", type: "text" },
      { key: "body", label: "练成什么样", placeholder: "效果、要求、副作用", type: "textarea" },
    ],
  },
  {
    key: "creature",
    icon: "skull",
    desc: "妖兽、神兽、异族、灵物",
    fields: [
      { key: "type", label: "类型", placeholder: "妖兽 / 神兽 / 异族 / 灵物", type: "text" },
      { key: "habitat", label: "出没在", placeholder: "地名", type: "text" },
      { key: "body", label: "长什么样", placeholder: "外貌、习性、怕什么", type: "textarea" },
    ],
  },
  {
    key: "culture",
    icon: "palette",
    desc: "习俗、节庆、忌讳、规矩",
    fields: [
      { key: "where", label: "哪儿的风俗", placeholder: "地域 / 势力", type: "text" },
      { key: "body", label: "什么规矩", placeholder: "红白事、称呼、忌讳、怎么待客", type: "textarea" },
    ],
  },
  {
    key: "history",
    icon: "book",
    desc: "发生过的大事、纪元更迭",
    fields: [
      { key: "when", label: "什么时候", placeholder: "三十年前 / 上一个朝代", type: "text" },
      { key: "body", label: "发生了什么", placeholder: "谁做了什么，留下了什么后果", type: "textarea" },
    ],
  },
  {
    key: "law",
    icon: "scale",
    desc: "天道规则、世界法则、禁忌",
    fields: [
      { key: "scope", label: "管到哪儿", placeholder: "全天下 / 某座山 / 某族人", type: "text" },
      { key: "penalty", label: "犯了会怎样", placeholder: "天劫 / 反噬 / 逐出", type: "text" },
      { key: "body", label: "规则本身", placeholder: "内容、触发条件、例外", type: "textarea" },
    ],
  },
  {
    key: "currency",
    icon: "coins",
    desc: "货币、兑换、物价",
    fields: [
      { key: "tiers", label: "怎么算", placeholder: "一两银 = 一千文 ……", type: "text" },
      { key: "body", label: "值多少", placeholder: "一碗面几文、一把刀几两、谁在抽税", type: "textarea" },
    ],
  },
  {
    key: "character_relationship",
    icon: "link",
    desc: "谁与谁有什么过节（引擎也会自己记）",
    fields: [
      { key: "who", label: "谁和谁", placeholder: "甲 ↔ 乙", type: "text" },
      { key: "body", label: "什么关系", placeholder: "师徒 / 血仇 / 欠一条命，从哪件事起", type: "textarea" },
    ],
  },
  {
    key: "custom",
    icon: "package",
    desc: "金手指、系统、血脉、世界漏洞",
    fields: [
      { key: "type", label: "类型", placeholder: "系统 / 天赋 / 血脉 / 漏洞", type: "text" },
      { key: "body", label: "有什么用", placeholder: "效果、限制、代价", type: "textarea" },
    ],
  },
  {
    key: "fate_system",
    icon: "compass",
    desc: "天命、命格、预言、因果",
    fields: [
      { key: "bearer", label: "应验在谁身上", placeholder: "人名 / 势力 / 整个天下", type: "text" },
      { key: "body", label: "预言说了什么", placeholder: "内容、什么情形下会显", type: "textarea" },
    ],
  },
  {
    key: "physics",
    icon: "flask",
    desc: "时空、能量、物质的硬规矩",
    fields: [
      { key: "domain", label: "管哪一块", placeholder: "时空 / 能量 / 物质", type: "text" },
      { key: "body", label: "规矩是什么", placeholder: "什么一定成立、什么一定不行", type: "textarea" },
    ],
  },
  {
    key: "public_system",
    icon: "landmark",
    desc: "官府、阶级、税、公共资源",
    fields: [
      { key: "type", label: "类型", placeholder: "阶级 / 律法 / 税制 / 驿路", type: "text" },
      { key: "authority", label: "谁在执行", placeholder: "官府 / 宗门 / 商会", type: "text" },
      { key: "body", label: "具体怎么运转", placeholder: "怎么收税、谁能告状、告了有没有用", type: "textarea" },
    ],
  },
];

export const MODULE_BY_KEY = new Map<WorldCategory, GameWorldModule>(
  GAME_WORLD_MODULES.map((m) => [m.key, m]),
);

/** 侧栏短名；正本在 core（WORLD_MODULE_LABELS），这里只做兜底 */
export function moduleLabel(cat: WorldCategory): string {
  return WORLD_MODULE_LABELS[cat] || cat;
}

export function moduleIcon(cat: WorldCategory): IconName {
  return MODULE_BY_KEY.get(cat)?.icon || "package";
}

/**
 * 字段 → 正文。
 *
 * 保留 `【标签】值` 的形状（小说侧同一套），因为引擎把正文整段塞给模型，
 * 模型看到「【当家的是谁】裴烬」比看到「裴烬」更能分清这是在说谁。
 * 一格没填就给「（待补充）」——空正文的卡进提示词等于占着位置说废话。
 */
export function buildCardContent(
  fields: WorldFieldDef[],
  form: Record<string, string>,
): string {
  const parts: string[] = [];
  for (const f of fields) {
    const v = (form[f.key] || "").trim();
    if (v) parts.push(`【${f.label}】${v}`);
  }
  return parts.join("\n") || "（待补充）";
}

/**
 * 从势力卡正文里取「主要人物」那一行的人名（2026-11-29）。
 *
 * 为什么按正文解析而不是加结构化字段：老卡是导入素材，正文就是一整段；
 * 加字段会让「同一件事两处存」（字段一份、正文一份），改一处忘一处。
 * 新填的卡由 buildCardContent 保证写成「【主要人物】甲、乙」这一行。
 *
 * 放这里而不是放组件里：它是纯函数，要能被单测钉住；组件文件带 React 依赖。
 */
export function factionFigures(content: string): string[] {
  const m = String(content || "").match(/【主要人物】([^\n]+)/);
  if (!m) return [];
  return Array.from(
    new Set(
      m[1]
        .split(/[、,，/／;；\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && s.length <= 12),
    ),
  ).slice(0, 8);
}

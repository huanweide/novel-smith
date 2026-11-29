// ============================================================
// Novel Smith 更新公告 · 轻量元数据（首页专用）
// ============================================================
//
// 为什么要单独拆出这个文件：
//   上一版 changelog-data.ts 已经累积到 **14848 行 / 539 个版本条目**。
//   实测发现首页（home-dashboard）只想要一个 LATEST_VERSION 字符串，
//   却被迫把 819KB 的历史版本数据一起打进首屏产物——tree-shaking 没摇掉，
//   因为它在同一个模块里。首屏为了拿一个版本号下载 800KB，太冤。
//
//   拆开之后：
//    - 首页 / 健康检查 只引本文件（几百行，几 KB）——首屏不再背历史包袱；
//    - /changelog 页面才引完整的 changelog-data.ts（14848 行）。
//
// ⚠️ 单一数据源纪律：
//   LATEST_VERSION / CHANGELOG_BRIEF / CHANGELOG_USER_BRIEF **只在本文件定义**，
//   changelog-data.ts 用 `export * from "./changelog-meta"` 转发出去。
//   所以发版时照旧改这一个地方就行，不存在「改了这里忘了那里」。
//
// 每次发版要改的三处（与 CHANGELOG.md 同步）：
//   1. LATEST_VERSION → 新版本号
//   2. CHANGELOG_BRIEF → 新版本摘要
//   3. CHANGELOG.md（项目根目录）→ 完整公告

export interface VersionEntry {
  version: string;
  date: string;
  title: string;
  sections: Array<{
    label: string;
    items: string[];
  }>;
}

export const LATEST_VERSION = "v3.2.0";

/** 首页公告弹窗摘要（只列最新版本的关键项） */
export const CHANGELOG_BRIEF = [
  "故事线工作台: 明线暗线并列，四页签（总纲/时间轴/线索/因果）；给一句话让 AI 起草（要素+人物+脉络，不写结局），什么都不给就从正文里自己长线，三种走法可选",
  "因果与伏笔合成一份账: 原先同一个因存三份、两处界面只读、提示词里写两遍；现在可手记、可标已了、可直接开成一条故事线，并按线分组进提示词",
  "时间轴第一次有真东西: 每轮模型多写一行「这一拍」，按锚词挂线（真机验证过模型肯写）；同时新增世界卡三栏工作台（势力 8 字段、卡里人物可点）与角色卡头像",
  "两处修正: 版心宽度第四次调（clamp 60vw/1080，1920 不再两侧各空 259）；章节页角色列表恒空——实体 type 是英文、页面按中文过滤；界面文案约 90 处去口语，正文第二人称不动",
];

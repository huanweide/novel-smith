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

export const LATEST_VERSION = "v3.2.2";

/** 首页公告摘要：只写用户能感知的变化，不写实现细节、测试数或命令 */
export const CHANGELOG_BRIEF = [
  "界面风格精简为五套：宣纸朱墨、GitHub 晴白、Notion 文稿三套浅色，以及柔和深夜、墨金书房两套深色；原来的主题选择会自动迁移，不需要重新设置",
  "深色模式逐页检查并修复：正文、次要说明、输入提示、按钮和选中项都提高了可读性，写作区不再出现深灰字落在深底上的情况",
  "游戏模式统一为纸本浅色，小说章节游戏、游戏本和画图中心都不会因为外层使用深色主题而变黑，也移除了容易误触的皮肤切换",
  "新增 GitHub 晴白与 Notion 文稿两套风格：前者清爽高对比，后者接近文档排版；探讨页、阅读器和正文页会一起跟随切换",
];

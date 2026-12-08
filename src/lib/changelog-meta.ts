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

export const LATEST_VERSION = "v3.5.0";

/** 首页公告摘要：只写用户能感知的变化，不写实现细节、测试数或命令 */
export const CHANGELOG_BRIEF = [
  "传音不再是无门槛邮箱：陌生人要先设法结识，由 AI 按剧情推演对方愿不愿意来往；相熟的 NPC 也会主动给你递帖子",
  "聊过的事会真正进入记忆并影响正文；NPC 之间会私下递话，恩怨与传闻顺着关系网传开，话经每个人的嘴都会变个样子",
  "切磋、赠礼、拜师、结道侣、了断恩怨改成先按人设多轮过招，结果由过程表现和双方条件共同决定，不再是点按钮过条件",
  "关系谱册统一收拢家谱、亲密、个人关系与儿女孕育；全站内置可离线播放的 CC0 古风配乐与克制音效",
];

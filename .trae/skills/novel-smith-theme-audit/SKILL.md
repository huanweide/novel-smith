---
name: novel-smith-theme-audit
description: 审计 novel-smith 五套主题的真实页面可读性、游戏纸本作用域和更新面板。用户要求换肤、修深色、检查截图或发版回归时使用。不要用于纯后端逻辑修改。
---

# Novel Smith 主题真机审计

## 完成标准

- 五套主题：`theme-xuan`、`theme-github`、`theme-notion`、`theme-dusk`、`theme-inkgold`。
- 20 个核心路由全部可达，无横向溢出、无页面脚本异常。
- 普通文字与输入控件目标为 WCAG AA 4.5:1；可见禁用文字至少 3:1。
- 游戏页始终为 `data-game-theme="paper"`，即使 `html` 是深色。
- 更新面板、首页更新入口、版本号与用户语言摘要同步。

## 执行顺序

1. 确认真身目录是 `C:\Users\Administrator\Projects\novel-smith`，不要扫描桌面同名旧文档目录。
2. 检查 3001/3003/3004 等端口，优先使用独立开发端口，避免审计过程中反复刷新中断生成任务。
3. 用 `playwright-core` 启动无界面 Chromium。本机模块常见于 `C:\Users\Administrator\node_modules\playwright-core`，浏览器可用 Playwright 缓存中的 Chromium；不要新增项目依赖。
4. 在页面初始化时写入 `nf_onboarded_v1=1`，避免“欢迎来到小说工坊”弹窗遮住工作台。阅读器主题固定为 `default`，防止旧的 night/sepia 干扰全局主题结论。
5. 每个主题逐页设置 `localStorage["nf-theme"]` 后进入页面，等待网络空闲或固定 1.5–3 秒。截图只存系统临时目录，不提交仓库。
6. 用 `getComputedStyle` 检查文字、占位符、图标按钮和禁用按钮。背景必须沿祖先链合成；渐变背景无法取像素时标记“需截图复核”，不要直接判失败。
7. 装饰性箭头、分隔线、超大章节数字单独归类，不按正文 AA 误报。`opacity-0` 的悬停编辑/删除图标必须继续隐藏，不能为了禁用态可读强制 `opacity:1`。
8. 对 `paper-sheet` 直接读取背景、标题和正文颜色；对游戏页读取最近的 `[data-game-theme]` 作用域，而不是只看 `html`。
9. 修复后重跑异常页面，再跑相关 Vitest、`tsc --noEmit` 和全量测试。
10. 发版前同步 `package.json`、`package-lock.json`、`CHANGELOG.md`、README、`changelog-meta.ts` 与 `changelog-data.ts`，最后在真实 3001 检查 `/changelog`。

## 必查路由

首页、工作台、同人、探讨、游戏本、游戏本正文、地图、画图中心、开局设置、设置、更新日志、回收站、检测、发布、拆解、新建拆解、项目工作台、世界表、阅读器、章节游戏页。

测试项目与章节可从 `/api/projects/<id>` 实时获取，不要把历史项目 ID 当成永远存在。没有数据的地图/图片页只能记为“空状态已测”，不能声称已覆盖有图卡片。

## 常见根因

- 实色主按钮误用 `--nv-text-primary`：改用 `--nv-on-primary`，并按主色明暗设置深字或白字。
- 深色占位符规则穿透纸本：用 `html [data-game-theme="paper"] input::placeholder` 提高优先级，并设置 `-webkit-text-fill-color`。
- 写作纸内联浅色变量但没有底色：删除内联变量，让 `.paper-sheet` 继承当前主题。
- 探讨页在浅色全局下强制 `explore-night`：移除 `nightSkin`，直接继承全局主题。
- 旧 `organization`、`power` 分类仍在旧正文里输出：补历史分类颜色，不能只覆盖现行 15 类。
- 主题迁移必须同时处理防闪烁脚本与 `normalizeThemeId`；旧猫布丁是深色，不要误迁到浅色。

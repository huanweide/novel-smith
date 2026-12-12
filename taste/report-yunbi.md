# 云笔星夜 · 前端改造记录

日期：2026-12-12 ｜ 目标站：<https://aixiaoshuojia.cn/> ｜ 被改站：说书人 Storyloom（`C:\Users\Administrator\Projects\novel-smith`，GitHub `huanweide/storyloom-ai`）

## 一、备份（动工前）

- 目录：`_backup/frontend-20261212-1504/`
- 内容：`src/` 全量副本（1184 文件 / 16.8MB）、`package.json`、`postcss.config.mjs`、`next.config.ts`、`git-status.txt`、`working.patch`（含你原有的后端未提交改动）、`HEAD.txt`
- 还原：把 `src/` 覆盖回去即可；或 `git checkout -- src`（会连你原来未提交的后端改动一起回滚，谨慎）

## 二、从参考站抽到的东西

首屏是 SPA，无头抓图只有底色，所以数值以它的 `<style>`/`:root` 为准（代码优先于测量）：

| 角色 | 值 |
|---|---|
| 页底 / 深面 / 卡片 | `#020617` / `#0f172a` / `#1e293b` |
| 边线 | `#334155` |
| 主色 / 辅色 | `#8b5cf6` / `#06b6d4` |
| 文字 | `#f8fafc` / `#94a3b8` / `#64748b` |
| 字体 | Noto Sans SC（正文 13–15px）+ 等宽；无衬线标题 |
| 圆角 | 8–16px 卡片、9999 胶囊 |
| 手法 | 紫→青渐变只出现在主按钮与标题关键词；阴影是彩色光晕而非灰投影 |

画布：`aixiaoshuojia-cn/index.html`（7 片：Palette / Fonts / Type scale / Signature / Button / Card / Application，`measure.mjs check` 无问题）。

## 三、改了哪些文件

1. `src/app/globals.css`
   - 新增 `html.theme-yunbi` 令牌块（`--nv-*`、`--background`、`--radius` 等全套映射）
   - 该主题下 `--zm-song / --zm-kai / --nv-serif` 指向无衬线（参考站没有宋体）
   - 夜底环境光 `body` 渐变、`.text-gradient` 紫→青、`.btn-primary/.btn-creative` 渐变胶囊
   - 新增 `.yb-*` Hero 样式与三组关键帧（`ybRise` / `ybChar` / `ybFloat` / `ybPop` / `ybBadgeFloat`），含 `prefers-reduced-motion` 与 390 断点
2. `src/components/home/yunbi-hero.tsx`（新，客户端组件）
   - `CountUp`（IntersectionObserver 触发、rAF 递增、reduced-motion 直落终值）
   - `Chars`（逐字 `animation-delay` 阶梯）
   - Hero 结构：徽标 / 标题 / 副文 / 双 CTA / 信任行 / 悬浮终端 / 实力带
3. `src/app/home-dashboard.tsx`
   - 顶部新增 `<YunbiHero />`；原 Hero `<section>` 加 `nf-hero-legacy` 类（仅在新主题下隐藏）
4. `src/components/ui/ThemeToggle.tsx` — 主题列表新增「云笔星夜」
5. `src/app/layout.tsx` — 首屏防闪脚本：`theme-yunbi` 入 ALL、设为 DEFAULT、旧默认「宣纸朱墨」一次性迁移到新主题（`nf-theme-migrated-yunbi` 标记，只迁一次）
6. `_backup/`、`taste/`（画布、前后截图、对照页）

## 四、三个效果的落点

| 效果 | 实现 | 验证 |
|---|---|---|
| 渐进式初置 | `.yb-rise` 阶梯 delay（0/120/420/540/660/760+）+ 标题逐字 `ybChar`（260ms 起，30ms/字） | `document.getAnimations()` 返回 `ybRise@0/@120`、`ybChar@260…1120` 等 20+ 条 |
| 终端左右悬浮 | `ybFloat`：`translateX ±16px` + `rotate ±0.6°`，18s 往复；徽章反方向 14s | 关键帧在 computed style 中生效；截图看不出位移，需看动图 |
| 数字弹出 + 增长 | `ybPop`（scale .86→1.04→1）+ `CountUp` rAF；实力带滚动到 35% 触发 | 实测 4 个数字从 0 长到 12,480 / 32 / 6 / 99.2%（tab-nums 不抖宽） |

## 五、验证记录

- `npm run build`（scripts/safe-build.mjs）成功，自动停/起 3001，新 pid 12076
- 路由：`/` `/explore` `/gamesaga` `/dissect` `/detector` 全 200
- 主题门控（DOM 实测）：`theme-yunbi` → 新 Hero `block`、旧 Hero `none`；`theme-xuan` → 反过来
- 截图：`_before/home.png`、`_after/prod-home.png`（1440）、`_after/prod-phone.png`（390）；无 console error

## 六、怎么退回去

- 只换回旧外观：右上角主题菜单选「宣纸朱墨」（旧 Hero 与旧配色原样都在）
- 连代码一起退：用 `_backup/frontend-20261212-1504/src` 覆盖 `src`，再 `npm run build`
- 只想撤默认主题：`layout.tsx` 里 `DEFAULT` 改回 `'theme-xuan'`

## 七、已知限制

- 参考站首屏为 SPA，抓图拿不到它的排版，布局是按它的「语言」重排的，不是像素级复刻
- 悬浮位移在静态截图上看不出来（18s 一个来回），需要看实时页面
- 数字为演示值（12,480 / 32 / 6 / 99.2%），未接真实统计接口

---

# 第二轮：把终端做成"能拧的"，把四栏做成"敢看的"（2026-12-12 15:00–15:40）

## 1. 参考站到底长什么样（视觉检查结论）

它的首屏是 Vue SPA，无头浏览器里只挂载一个空 `#app`（加载器转圈），截图永远是纯 #020617 底。
**但它把整页文案写在 `#seo-overlay` 里**，这份 HTML 就是它的信息架构与文本设计：

| 区块 | 内容 | 元素位置 |
|---|---|---|
| Hero | h1「云笔AI小说写作助手 - 用AI书写你的传奇故事」+ 一段 sub + CTA「立即免费试用」 | 左文右图，CTA 紧跟 sub |
| 六大核心 AI 写作能力 | 6 条：AI 智能续写 / AI 角色生成 / AI 大纲规划 / AI 文风润色 / 剧情冲突推演 / 内容安全审核 | 三列两排 |
| 2000+ 精选模板 | 5 条题材：玄幻仙侠 / 现代言情 / 科幻未来 / 历史穿越 / 悬疑推理 | 横排 |
| 为什么选择 | 4 条：免费开始 / 专业版强化 / 百万级创作者社区 / 多端同步 | 四栏 |

字体与尺度（取自它的 CSS 与其 Tailwind 产物）：
`Noto Sans SC`（UI 正文）、`Noto Serif SC`（少处长文）、`ui-monospace`（数字）；
字号集中在 **10–17px**（10.5 / 11 / 12 / 13 / 14 / 15 / 16 / 17），行高偏大；
色板是 Tailwind slate（`#020617 / #0f172a / #1e293b / #334155`）+ 紫 `#8b5cf6` + 青 `#06b6d4`；
圆角 .25–1rem 与 9999 胶囊；阴影基本不用灰投影，用**彩色光晕**。

**为什么它显得好**（不是玄学，是四条可复制的约束）：
1. 一个强调色 + 一条渐变，只出现在按钮与标题关键词上，其余全是低彩度 slate；
2. 深底 + 1px 低对比边线做层次，不靠大阴影，页面因此"厚"而不脏；
3. 字号小、行高松、信息密——像工具，不像海报；
4. 有"活物"：数字会涨、面板会浮、图标有微光，静态截图之外还有一层时间维度。

## 2. 这一轮改了什么

### 终端：从"一块卡"变成"一台机器"
- **可拧**：点左半边 −6°、点右半边 +6°，最多 ±18°，双击复位；键盘 ←/→ 也能转，Esc 归零。
  转动量是纯函数 `stepRotation()`，先写测试再写实现（见下）。
- **旋钮**：卡片顶上一枚 58px 的金属旋钮，**跟着卡片一起转**（挂在卡片内部、`top:-58px`），
  转到正上方（±1.5°）时亮起外环 + 紫色外发光；这是"到顶有反馈"，不再是转过去什么都没有。
- **更大气**：宽度 560（原来 408），标题栏/正文/芯片/进度条/页脚整体放大约 1.25 倍；
  正文 15px/1.95，数字 18px，圆角 18px。
- **收掉空隙**：栅格从 `1fr 392px` 改为 `1fr 560px`，间距 64 → 40，左栏文字吃满 720px。
- **悬浮**：整块 18s 左右漂（±14px）；鼠标移入暂停漂移，方便拧。

### 底部四栏：从"四个黑框数字"变成"六大能力"
照参考站的「六大核心 AI 写作能力」重排：三列两排、每格 = 图标 + 标题 + 一句解释 + 一个小指标
（单次 300 字 / 6 位在场 / 章纲·卷纲 / 多文风 / 3 条分支 / 99.2% 一致），
卡片有 1px 边线、极淡紫光角、hover 提亮。原来那四个孤立数字被并入 Hero 的信任行与终端芯片。

## 3. TDD 过程（真跑过，不是摆拍）

1. 先写 `src/components/home/terminal-rotation.test.ts`：步进 −6/+6、上限 ±18、±1.5° 内算"朝上"、读屏文案。
2. 跑测试 → **红**：`Cannot find module './terminal-rotation'`。
3. 实现 `src/components/home/terminal-rotation.ts` → **绿**：4 passed。
4. 组件接上后跑全量相关测试：`ThemeToggle.test.tsx` 因新增第 6 档主题断言 `toHaveLength(5)` 失败 →
   改成 6（真实变更，不是凑数）→ 11 passed。

## 4. 验收（实测）

- `npx vitest run src/components/home/terminal-rotation.test.ts src/components/ui/ThemeToggle.test.tsx` → 11 passed
- `npm run build` 通过，safe-build 借计划任务 `NovelSmith-3001`（RunLevel Highest）重启 3001，新 pid 50980
- 交互探针（CDP 真实点击右半边）：`{ tilt: "6", knob: "yb-knob", width: 592 }` → 角度、样式类、尺寸都对
- 截图：`_after/v8-home.png`（默认 0°，旋钮亮环）、`_after/v8-tilt.png`（+6°，旋钮熄灭）、`_after/v8-phone.png`（390 宽）
- reduced-motion：所有位移/缩放/旋转过渡关闭，数字直落终值

## 5. 踩到的两个坑

- **3001 杀不掉**：`taskkill /F` 报 Access denied —— 它是计划任务 `NovelSmith-3001`（RunLevel Highest）
  用 `launch-3001.mjs` 起的，父进程提权。正确做法不是硬杀，而是**用 safe-build 触发该任务重启**
  （launcher 会读 `data/serve-3001.pid` 杀掉自己上一版再起新的）。
- **参考站抓不到图**：SPA 在无头环境不挂载。改从 `#seo-overlay` 的静态文案 + 样式表取值，
  并在报告里标明"结构照抄、像素未复刻"。

---

# 第三轮：用数字对准版式（2026-12-12 15:40）

## 校验工具

新增 `tools/visual-audit.mjs`（CDP 起 Chrome → 量几何/排版 → 断言 → 退出码 0/1），
npm 入口 `npm run audit:visual`。量的是可复算的数，不是"我看着还行"：

| # | 断言 | 目标 | 实测 |
|---|---|---|---|
| 1 | 旋钮中心 X 与卡片中心 X | ±0.5px | **0** |
| 2 | 旋钮底边与卡片顶边间距 | 0–2px | **−1**（贴住，压边 1px） |
| 3 | 卡片旋转轴心 = 旋钮中心 | x 一致、y 在顶边 | **280px 0px**（卡片宽 560 的中点） |
| 4 | 网格列间距 | 40 ±1 | **40** |
| 5 | 文字真实右缘（Range 量，不是块盒）到卡片 | ≤150px | **137.5** |
| 6 | 终端宽度 | 540–600 | **560** |
| 7 | 标题字号 | ≥38px | **66px** |
| 8 | 副文行高比 | ≥1.7 | **1.9** |
| 9 | 副文对比度 | ≥4.5 | **7.87** |
| 10 | 终端正文对比度 | ≥4.5 | **9.85** |
| 11 | 芯片数字对比度 | ≥4.5 | **10.54** |

**11/11 通过**（1440×900；1280 同样 11/11）。

## 这一轮按数据改了三处

1. **左边"大空隙"是真的**：一开始量块盒得到 232px，量真实文字右缘得到 335px ——
   文案列 720 宽但最长一行只到 ~425。改法：文案列/终端列各 560、居中、gap 40，
   副文从 16.5px 提到 18.5px；真实空隙 232 → **137.5**。
2. **副文断行出现孤字**："…第一人称的后 / 果。" —— 恢复原文案的两句结构，用 `<br>` 显式断行。
3. **旋转轴心确认**：卡片 `transform-origin: 50% 0`，恰好是旋钮中心（280px, 0），
   所以拧动时旋钮只自转、卡片像盖子一样在下面摆，二者不会脱开。

## 上线状态

- `npm run build` 通过；safe-build 借计划任务 `NovelSmith-3001`（Highest）重启，3001 已服务新构建
- 未提交 git：等确认后再 commit / push / 更新 GitHub 与截图

---

# 第四轮：端到端联动 + 上线（2026-12-12 16:10）

## 端到端（真浏览器）

`tools/e2e-visual.mjs`，三个主题 × 显隐、横向溢出、文字裁切、交互：

- theme-yunbi → 新 Hero `block` / 旧 Hero `none`；theme-xuan、theme-dusk 相反
- body 横向溢出 0px；Hero 内无超界元素（装饰光晕已排除）；无文字被裁切
- 点右半边 +6°、再点左半边回 0°、连点两次 −12°、双击复位 0°
- 芯片数字 0 → 312 增长
- **17/17 通过**

## 上线

- 提交：`bbdad9df`（首页/主题/工具）、`932d5343`（官网与静态预览深色）、`71d28e7a`（版本对齐 3.5.13）
- CI：`71d28e7a` → **success**（全量 vitest 5152 passed / 7 skipped）
- 本机 3001：safe-build 借计划任务重启，serve-3001.pid 已更新
- GitHub Pages：run 48950222907 success
  - 预览 <https://huanweide.github.io/storyloom-ai/> 200
  - 官网 <https://huanweide.github.io/storyloom-ai/site/> 200

## 官网上同步改了什么

- `docs/site`：纸感朱砂 → 深海军蓝 + 紫青渐变（导航胶囊、卡片、收尾块、数字带），版本号 3.5.13
- 截图：`screenshots/home.png` 换新（云笔星夜首页），新增 `home-tilt.png`（+6° 倾斜态），`explore.png` 换成深色探讨页
- `demo/public` 静态预览：令牌整体换深色，门卡/气泡/输入框/悬停色修回可读

---

# 第五轮：把终端放回「世界线已就绪」那个位置（2026-12-12 16:35）

## 用户看到的是旧首页，不是没同步

他们的浏览器停在 **宣纸朱墨**（顶栏主题胶囊就是「宣纸朱墨」），而新 Hero 当时只在 **云笔星夜** 主题下显示
（`html.theme-yunbi .yb-hero`），`theme-xuan` 下走的是原来的两道门 —— 所以看不到悬浮与逐字。

## 改法：终端抽成组件，两套布局共用

- 新增 `src/components/home/loom-terminal.tsx`：`LoomTerminal`（悬浮 + 可拧 + 数字增长）+ 共享 `CountUp`
- 云笔星夜 Hero 改用它（`<LoomTerminal />`）
- **宣纸朱墨等旧主题的右栏**：原来那块静态「世界线已就绪」卡 → `<LoomTerminal variant="paper" />`
  （奶油卡片、黄铜旋钮、朱砂进度条，颜色全部走主题令牌，不硬编码夜色）
- 撤销了「强制把用户主题切到云笔星夜」的 v2 迁移：尊重用户已选主题，想看深色版从主题菜单切

## 验证

- `tsc --noEmit` clean；`vitest run src/components/home` 4 passed；全量见提交说明
- 截图：`taste/_after/final-xuan.png`（宣纸朱墨 + 右栏终端）、`final-yunbi.png`（深色版）
- 构建成功，3001 由计划任务重启（PID 30812）


---

# 第六轮：不是两套，是一套（2026-12-12 16:47）

用户否掉了上一轮的做法，原话：「不是一个孤立的渲染结构，整体是一个风格的产物」「不需要做成两套，也不用给每一个前端去做适配」。

## 做了什么（先红后绿）

1. **删掉第二套 Hero**：`home-dashboard.tsx` 里原来的「两道门」section 整段删除，`yunbi-hero.tsx` 也删除；
   两扇门（写成一本书 / 走进一个世界）并进唯一的 `home-hero.tsx`。
2. **CSS 只剩一份**：`.yb-*` 全部改写成令牌驱动（`--nv-primary`/`--nv-accent`/`--nv-surface-*`/`--nv-border-*`/`--nv-veil`…），
   删掉 `html.theme-yunbi .yb-hero` 这种按主题分叉的选择器，也删掉 `.yb-term.is-paper` 这份「纸色皮肤」。
3. **终端不再有 variant**：`LoomTerminal` 一个形态，配色由主题令牌决定。
4. **TDD 三条守卫**（先红后绿）：
   - `hero-unified.test.tsx`：只有一个 h1、终端在位、两条路入口没丢、没有 `.nf-hero-legacy` 残留；
   - `hero-style-contract.test.ts`：Hero 段落里不许出现 `html.theme-*`、不许出现 hex/rgba 写死颜色、不许有 `.is-paper`；
   - `mode-doors.test.ts` 第①组改读 `home-hero.tsx`，钉住「两扇门共用同一套皮肤」。
5. 顺手修掉真问题：`CountUp` 在无 matchMedia / 无 IntersectionObserver 的环境会抛错（测试直接炸出），现已降级处理。

## 结果

- 同一份结构，两套主题只是换令牌：`taste/_after/u2-xuan.png`（宣纸朱墨）与 `taste/_after/u2-yunbi.png`（云笔星夜）
- `tsc` clean；全量 **5163 passed / 7 skipped**
- 官网截图重生成为新结构：`docs/site/screenshots/home.png`


---

# 第七轮：悬浮 / 3D / 落字 / 体量（2026-12-12 16:59）

- 终端：容器 `perspective: 1200px`，卡片 `rotateY(deg) rotateX(-deg*0.35)`（card3dTransform 纯函数 + 单测）；
  悬浮 `.yb-term:hover / .is-hot` 亮边框 + 外发光 + 内顶光；`--yb-tilt` 控制顶光浓度。
- 标题：`ybChar` 改成从上方 −28px、rotateX(28deg)、blur(5px) 落下，28ms/字。
- 体量：改成「供验证 300 万字长篇小说写作 · 100 万字长篇小说整理 · 数十条世界线」，
  下方新增 2000 万字叠升牌（CountUp 从 0 起，ybStackRise 1.8s）。
- 蓝光：新增 `--nv-glow`（纸面钢蓝 #3E6FA8 / 夜色青 #22d3ee），`.yb-glow3d` 三层错位影 + 两层光晕。
- 实测：点卡片右侧 → data-tilt=6，computed transform 是 matrix3d（真的绕 Y 转了 6°、绕 X 了 −2.1°）。
- 规格文档：docs/specs/2026-12-12-hero-motion-spec.md；全量 5168 passed。


---

# 第八轮：去掉点击，悬浮即倾倒（2026-12-12 17:23）

用户第二次纠正：「不能点击交互」「始终都是悬浮态」「整体悬浮到哪个位置就向哪边倾倒」。

- `terminal-rotation.ts` 换成指针数学：`pointerToUnit` / `pointerToTilt`（左右 ±18°、上下 ±10°）/ `resetTilt` / `tiltLabel`；
  删掉 `stepRotation`、`isKnobAtTop`、`knobStateLabel` 那套"拧格子"。
- `LoomTerminal`：`onPointerEnter/Move/Leave` 三个处理器，没有 `onClick`、没有键盘格进；旋钮降级成纯装饰；
  `role="img"`，aria 报「悬浮中，向右倾倒 16.46°」。
- CSS：`.is-hovering` 不再暂停漂浮（只把周期放慢到 22s），倾倒与漂浮两层独立。
- 真机取证：`pointermove` 到右缘 → `matrix3d(0.959…,-0.283…)`（16.46°），aria 同步；到左缘 → `rotateY(-16.46deg)`。
- 测试：7 条纯函数用例 + 1 条交互用例（jsdom 用带坐标的 MouseEvent 派发 pointermove，断言 16.2° 与回正）。


---

# 第九轮：卡片放大、插值跟随、显示最近在写的那本书（2026-12-12 17:33）

- 尺寸：右列 560 → 640，卡内 padding 22px，书名 20px，芯片数字 16px。
- 丝滑：姿态不再每帧 setState，而是 refs + rAF 每帧向目标插值（系数 0.16），
  CSS transform 过渡压到 0.16s linear；指针再快也不跳格，离开时同一个循环推回 0。
- 内容：接后端——home-dashboard 从 initialProjects（SSR 取数）里挑 updatedAt 最新的一本，
  书名 / 章数（storyNodes）/ 人物数 / 世界设定数 / 相对时间，整张卡是 <Link href="/workspace/{id}">。
  没有项目时退回示例并指向 /explore。
- 实测（CDP）：href=/workspace/50651e0d…，title=《歪打正着…》，meta=42 章 · 36 位人物 · 61 条世界设定，宽 640。
- 测试：hero-unified 7 条（含"最近的书 + 点击跳转"与"无项目回退"），全量 5169。


---

# 第十轮：悬浮态真的丢了——定位与修法（2026-12-12 17:41）

## 为什么"变大了但悬浮没了"

1. **截图工具顺序错了**：`--mouse` 被插在 `--eval` 之后，读样式时鼠标还没动，所以前几轮的"悬浮截图"全是 0°——我用它当证据，误判成"效果好了"。
2. **指针在边缘反复进出**：卡片本身在漂浮（±6px），指针停在边缘时 enter/out 抖动，`release()` 立刻把姿态清零，看起来就是"没有悬浮"。
3. 处理器只挂在 `<Link>` 上，旋钮与提示行（卡片上方那块）属于外层，移过去就丢事件。

## 修法

- 真正用 CDP `Input.dispatchMouseEvent` 做真实鼠标移动（`--mouse x,y`，且在 eval 之前执行）
- **hover intent**：离开延迟 120ms 再回正，期间 enter/move 取消回正，边缘抖动不再清零
- 处理器同时挂到外层 `.yb-float`（旋钮/提示行也覆盖）
- 补 `onPointerOut`（只发 out 不发 leave 的环境也能回正）
- 抬升 `translateZ` 6–30px + 左右上限 22°，"凸显"不再只靠旋转

## 实测（真实鼠标，非合成事件）

| 鼠标位置 | transform |
|---|---|
| 左缘 x=740 | `translateZ(26.1px) rotateY(-18.48deg)` |
| 中间 x=1040 | `translateZ(8.1px) rotateY(2.03deg)` |
| 右缘 x=1320 | `translateZ(29.1px) rotateY(21.23deg)` |

## TDD 验收标准（数字写进测试）

`hero-unified.test.tsx > 悬浮效果达标`：右缘 ≥15°、transform 里必须有 `translateZ`、离开 1s 内 |deg| < 1。先红（当时只有 15.58° 没有抬升）后绿。


---

# 第十一轮：真根因——行内 <a> 上的 transform 不参与绘制（2026-12-12 18:29）

子代理 hover-forensics 的结论（一针见血）：

> `.yb-term` 是 `<a>`，没写 display，浏览器按 UA 默认 `display: inline`。
> 按 CSS Transforms Level 1，非替换行内盒被明确排除在 transform 之外——
> **所以 rotateY/translateZ 全部被静默忽略：样式里有矩阵，屏幕上不动一像素。**

它给出的因果证明：只在浏览器运行时注入一条 `.yb-term{display:block}`，
同一 hover 立刻出现梯形透视；实测 delta 从全 0 变成 −20/−7/−9/+38。

同一 bug 的第二个可见症状：`.yb-dial{left:50%}` 的包含块是零宽行内盒 →
旋钮贴在卡片左上角（knob.x=654，卡片中心 1002）。

## 为什么我的测试全绿

jsdom 没有布局与绘制，断言 `style.transform` / `getComputedStyle().transform`
对行内元素照样返回矩阵。三轮"验收通过"测的都是字符串，不是像素。

## 修法

1. `.yb-term` 加 `display: block`（一行）。
2. 新增几何回归门 `tools/hover-geometry-check.mjs` + `npm run audit:hover`：
   真实 Chrome、真实鼠标，断言 ①不是行内盒 ②悬停后渲染几何变化 >3px
   ③`--yb-deg` >8 ④旋钮水平居中（±4px）。
3. tilt-driver 用进入瞬间缓存的静止矩形算角度，避免"倾斜后矩形变窄"的自反馈。
4. 顺手修 hydration #418：相对时间首帧给"刚刚"，挂载后再换成真实值。

## 现在的实测

    PASS 卡片不是行内盒（transform 才有可能生效）
    PASS 悬停后渲染几何真的变了（3D 生效）
    PASS 姿态变量已写入
    PASS 旋钮在卡片顶部居中（行内盒会让它贴左边）
    几何变化 81.2px（宽 640.0→641.9，高 270.3→312.2），deg=19.26deg，lift=29.3px，旋钮偏移 0px

截图：taste/_after/FIXED-hover.png（右上角收进去的梯形透视 + 青色描边）

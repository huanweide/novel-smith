<!-- badges -->

[![License](https://img.shields.io/github/license/huanweide/storyloom-ai)](LICENSE)
[![CI](https://github.com/huanweide/storyloom-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/huanweide/storyloom-ai/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/huanweide/storyloom-ai)](https://github.com/huanweide/storyloom-ai/stargazers)
[![官网 · 说书人](https://img.shields.io/badge/%E5%AE%98%E7%BD%91-%E8%AF%B4%E4%B9%A6%E4%BA%BA-C8442B)](https://huanweide.github.io/storyloom-ai/site/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/huanweide/storyloom-ai/pulls)

<!-- /badges -->

<div align="center">

<img src="docs/assets/logo-256.png" width="88" alt="说书人 Storyloom 图标">

<h1>说书人 Storyloom</h1>

<p><strong>本地写百万字长篇不崩人设，写完还能亲自走进去——自带分层记忆与活人江湖的开源 AI 写作工坊。</strong><br>
单文件 SQLite 零上传，自带「小说写作」与「第一人称游戏本」双模式：写到第 100 章伏笔不忘，走进书里还能和 NPC 微信传音、多轮对手戏过招。</p>

<p>
  <a href="https://huanweide.github.io/storyloom-ai/site/"><b>官网</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/huanweide/storyloom-ai/releases/latest"><b>桌面版下载</b></a>
  &nbsp;·&nbsp;
  <a href="#快速开始"><b>快速开始</b></a>
  &nbsp;·&nbsp;
  <a href="#界面一览"><b>界面一览</b></a>
  &nbsp;·&nbsp;
  <a href="README_EN.md">English</a>
</p>

<img src="docs/assets/hero-zh.png" alt="说书人 Storyloom 三张真实截图：首页（鼠标悬停时卡片随指针做 3D 倾斜）、探讨模式、第一人称传音江湖" width="100%">

<p>
  <a href="https://github.com/huanweide/storyloom-ai/stargazers"><img src="https://img.shields.io/badge/⭐_Star-让别人也能找到它-1f2937?style=for-the-badge" alt="Star 这个项目"></a>
  &nbsp;
  <a href="https://huanweide.github.io/storyloom-ai/"><img src="https://img.shields.io/badge/在线预览-不用装就能看-8b5cf6?style=for-the-badge" alt="在线预览"></a>
</p>

</div>

### 为什么值得一个 Star

- **它不是"又一个 AI 写小说壳子"**：分层记忆 + 全书跨章互审，是为"写到第 100 章还认得第 3 章"设计的，不是把提示词包一层。
- **本地优先，稿件零上传**：单文件 SQLite，无账号、无云、无遥测；模型用你自己的 Key。
- **写完还能走进去**：同一份人物与势力，切到第一人称游戏本，微信式传音、关系网裂变、多轮对手戏。
- **可验证的工程**：5100+ 测试、CI 全绿、几何级截图验收（连"会不会真的动"都有回归门）。

> 如果它帮你省下一个通宵，点个 ⭐ 就是最实在的支持。

---

## 你是谁 · 3 秒选入口

| 你想做什么 | 怎么进说书人 | 你会得到什么 |
|---|---|---|
| **写百万字长篇网文** | 首页进「小说模式」或「探讨模式」 | 分层记忆引擎（近章全文+远章压缩）+ 全书跨章互审 + 15 类世界书自动建档 |
| **走进自己的小说当主角** | 首页进「游戏本」或从成书一键转换 | 分区嵌套地图 + 纯净微信传音（6 期关系网裂变）+ LLM 多轮对手戏互动 + 纯净关系谱册 |
| **借原作世界写同人** | 首页进「同人小说」独立入口 | 贴原作即抽人设与世界卡（不改原剧情）、自带《诡秘之主》示例与蝴蝶效应规则 |
| **本地隐私 / 离线配乐党** | 一行 `npm run dev:db` 或桌面安装包 | 本地单一 SQLite 零上传 + 全站 CC0 开源离线 BGM（武侠古风 / 轻流行）+ BGM/SFX 独立静音 |

---

## 和它们比，说书人站在哪

写长篇的人真正的对手不是「生成文字」，而是**写到一半**：第 30 章主角像换了个人，第 12 章埋的线再没提起，AI 越写越水。把三类工具摆在一起看：

| | 通用 AI 聊天窗 | 云端 AI 写作平台 | 📖 说书人 Storyloom |
|---|---|---|---|
| 写到 100 章还记得第 3 章 | ❌ 上下文窗口装不下 | ⚠️ 各家做法不透明 | ✅ 分层记忆引擎：近章全文 + 远章压缩 + 全书互审 |
| 人设 / 伏笔 / 世界观 | ❌ 你自己拿小本本记 | ⚠️ 部分支持 | ✅ 每章自动抽取建档，角色卡 + 世界书 15 类自动生长 |
| 未发表稿件归属 | ⚠️ 看平台条款 | ❌ 存在别人服务器上 | ✅ 本地单一 SQLite 文件，一个字节不上传 |
| 用谁的模型、花多少钱 | 平台说了算 | 订阅制 | ✅ 带你自己的 Key，DeepSeek / OpenAI / 任意兼容服务 |
| 二次创作与活人交互 | — | — | ✅ 微信传音（关系网裂变）+ LLM 多轮对手戏互动 + 纯净关系谱册 |
| 沉浸氛围 | — | — | ✅ 全站 CC0 开源离线配乐（武侠/轻流行）+ 交互轻音效（独立静音） |

> **一句话**：它不替你写书，它把「写长篇时所有记不住、对不上、管不了」的活接走，让你只管创意和拍板。

---

## 我们的三条原则

1. **本地优先，稿件永不离开你的设备** —— 无账号、无云、无遥测。云端部署也只写你自己的库。
2. **AI 干活，你拍板** —— 每一章的章纲和正文都要你点头。作者是你，它是工程台。
3. **永远开源** —— MIT 协议，预设与规则引擎开放扩展，社区共建。

---

## ✨ 核心能力（一句话说清它能干嘛）

- 🤖 **用 AI 写完整长篇** —— 从灵感、世界观、章纲到逐章正文，AI 起草、你拍板；内置「创意工坊」预设市场，文风 / 世界观 / 角色卡 / 世界书模板一键套用，新手立刻上手。
- 🧠 **写再长也不崩人设** —— 「分层记忆引擎」：最近几章看全文、稍远的看摘要、再远的让 AI 压成要点，永远带着上下文写；再加「**全书互审**」兜底——全部设定事实跨章 LLM 互审，能抓出「账册第 3 章送人了、第 9 章又回到抽屉」这种每一单章看都合理、只有跨章对比才暴露的漂移。这是它和普通「让 AI 帮你写」最大的区别。
- 📋 **设定自己长出来** —— 每章写完自动抽取人物 / 地点 / 势力，建成角色卡和世界书（15 类自动分类），关系图一键可看，不用你拿小本本记。
- 🎨 **六档界面主题，全端统一切换** —— 宣纸朱墨 / GitHub 晴白 / Notion 文稿 / 柔和深夜 / 墨金书房 / 云笔星夜，一处切换全站生效；首页 Hero 只有一套结构，颜色全部走主题令牌，鼠标移到哪张卡就往哪边做 3D 倾斜；所有主题配色过 WCAG 对比度守卫。
- 🗺️ **游戏本模式：走进你自己的小说** —— 把写好的书一键变成第一人称互动世界：**分区嵌套地图**按「世界 › 域 › 州 › 城 › 处」组织，点别处是走一趟、点脚下是进去看，每个地点可由 AI 生成一幅画像；人物卡照《鬼谷八荒》的样式看信息对人动手；**选一个动作只是「试着去做」**——得手与否由正文落笔，没落定下一轮还能挽回；探查分「打量 / 打听 / 感知 / 追底细」四层，修为只有你更高时才探得出。
- 💬 **纯净微信传音 + 6 期关系网裂变** —— 传音不再是无门槛邮箱：陌生人须「设法结识」由 LLM 按剧情推演通过；聊天采用服务端后台并发（切人/关窗不断流），聊完即时进入主线正文记忆；NPC 间会私下递话、恩怨随性格沿关系网裂变，传闻甚至能在后续正文里兑现成真实物品。
- 🎭 **LLM 多轮对手戏互动（告别死板按钮）** —— 切磋、赠礼、求拜师/结道侣、了断恩怨不再是点按钮过条件：先和对方按人设真实过招搭话，最终结果由「过程表现 + 双方条件」共同判定并落账；支持对方拍板、玩家确认落定、没耐心直接退出后台自动判三轨收口。
- 📜 **纯净关系谱册** —— 统一收口「家谱（按辈分分层）」「亲密关系」「个人关系（师徒/结义/同门/盟友/仇敌）」「儿女与孕育」，纯览不杂糅，点开人名直达人物卡。
- 🎵 **全站 CC0 开源离线配乐 + 克制音效** —— 顶栏全站统一固定音乐条，切页（小说/探讨/阅读/游戏）不断歌；内置 GitHub CC0 开源武侠古风、轻流行、战意曲库，支持同类循环 / 单曲循环与 BGM / 交互音效独立静音（涵盖正文推演、弹窗、传音与落定盖章）。
- 🌍 **游戏模式先设定世界，再进去扮演** —— 在专属「世界设定」页和 AI 聊出基调、规则、地理、势力、你扮演谁和一段旧事；每一步都说明「为什么聊、对后面的故事有什么用」，聊出能用的东西出候选卡，点一下收下。设定够了才开局。
- 💬 **探讨模式：把一句话聊成完整世界观** —— 先聊明白再收卡；Agent 记得你选过谁、还缺什么，收卡不跳步，旧卡也能讨论后迭代覆盖。聊出的角色 / 物品 / 世界规则自动成卡，右栏按类型筛选。
- 🖌️ **画图中心：一处生成所有图** —— 地点 / 角色 / 物品三栏勾选，一键生图、一键重 roll，配图按名字哈希落盘（改名不重画）；自动生图按类别开关，角色有默认外貌先推演再画。
- ✍️ **同人小说：借一个世界，写你的故事** —— 独立入口，左侧贴原作设定或整本 txt 就**实时解析**出人物、世界卡、世界地图、时间线与剧情走向；右侧填「扮演谁、剧情落地点、开始剧情点、剧情思路」，选小说或游戏模式进入。内置《诡秘之主》完整示例预设（12 位角色、14 张世界卡、8 条时间线脉络），「剧情是脉络不是剧本」的蝴蝶效应规则常驻——你改变了成因，世界就不再硬拽回原作。
- 🧩 **一套解析内核，三个入口共用** —— 同人导入、整本小说导入、小说模式三卡解析收敛到同一个后端模块：人物、世界卡、地图、时间线、故事线从同一份数据出，规则层零 LLM（几百万字也只做常量采样，秒级返回），深精修才走模型调用；同名条目增量合并不覆盖作者已写内容。
- 🔒 **未发表稿件零上传** —— 全部存在你电脑上的一个本地 SQLite 文件里，正文和 API Key 都不出本机；无账号、无云、无遥测。
- 🔍 **（可选）离线过审自检** —— 12 条本地规则逐句标出「哪像 AI、为什么、怎么改」，不联网、不调模型、不花一分钱。它只是质量工具，不是核心。

---

## 30 秒看懂

说书人是一个**写长篇的本地工作台**——它解决的不是「怎么生成文字」，而是「写到第 40 章还记得第 3 章埋的线」：

- **分层记忆引擎** → 近章全文 + 远章摘要 + 事实楼层，写 100 章不降智；
- **全书一致性互审** → 角色 / 地点 / 时间线自动核对，前后矛盾写完就报；
- **创意工坊预设市场** → 17 个内置示范预设，一套提示词沉淀成资产；
- **游戏本模式** → 第一人称亲历你写的世界：分区地图、鬼谷式人物卡、探查判定、故事线工作台；
- **同人小说** → 贴原作即实时解析三卡 + 地图 + 时间线，选扮演角色与剧情三点，双模式进入；
- **五档主题** → 全端统一切换，配色过对比度守卫；
- **一键导出** → TXT / Markdown / HTML / EPUB / DOCX。

先不装，**[打开静态界面预览](https://huanweide.github.io/storyloom-ai/)**：首页两道门、小说工作台、第一人称游戏本、微信式传音都能点着看，人物剧情为内置示例，不调 AI、不保存输入；**[产品官网](https://huanweide.github.io/storyloom-ai/site/)**有完整介绍与真实截图。完整写作与 AI 生成请下载桌面版或本地运行。

**全程你的文字归你**：本地跑一个字节不出本机；云端部署时数据在你自己的 Turso 库里。

**当前版本：v3.5.14** · 本地 SQLite 零配置 · 5176 个测试用例 · 17 个内置示范预设 · 6 档界面主题 · MIT 开源

> 最近几个版本重点打磨：**首页 3D 悬浮终端（鼠标跟随倾斜 + 最近在写的那本书直连）** · **云笔星夜主题** · **导入提炼收成一个入口** · **游戏本连续游玩修复** · **同人小说独立入口** —— 都跑在本地、稿件零上传。

---

## 界面一览

真实运行截图，不是概念图。**[官网界面廊](https://huanweide.github.io/storyloom-ai/site/)**还有更多页面；所有截图都来自本地实际运行的版本。

### 门口先分岔：写成一本书，还是走进一个世界

世界只造一次——同一份人物、势力、地理与力量体系。写成书，它变成章纲和正文；走进去，它变成第一视角和后果。两条路各有各的节奏，不用为了另一种玩法再学一遍：

![首页 · 云笔星夜主题：可拧终端与六大核心能力](docs/site/screenshots/home.png)

### 小说工作台 · 章纲、正文、审稿、人物在同一张桌

左边设定与章纲，中间正文，右边审稿意见和人物卡；改稿按段落对比，不直接覆盖原稿：

![小说工作台 · 章纲、正文、审稿与人物](docs/site/screenshots/workspace.png)

### 探讨模式 · 先聊明白，再收成卡

不用先想好世界观。说一个画面、一句台词、一条规矩，AI 接着往下问；聊到能用了，给你几张能直接收下的卡。收卡不跳步，旧卡可迭代：

![探讨模式 · 先聊明白，再收成卡](docs/site/screenshots/explore.png)

### 游戏本 · 写完这本书，走进去看看

分区地图按「世界 › 域 › 州 › 城 › 处」组织；正文里人名就是热点，点开是人物卡；你说要做什么，世界按自己的规则回应：

![游戏本 · 走进你写的世界](docs/site/screenshots/saga.png)

传音是微信式的：会话、联络人、递名帖分列，陌生人先走结识推演，切人不中断；遇到要赌一把的关头，正中的「命运投掷」会替你掷 d100——骰环、落定、朱印、体力与精神的代价，一眼看清这一掷的输赢：

<table>
<tr>
<td width="50%"><img src="docs/site/screenshots/game-chat.png" alt="传音：微信式会话与联络人"></td>
<td width="50%"><img src="docs/site/screenshots/game-dice.png" alt="检定：命运投掷"></td>
</tr>
<tr>
<td align="center"><sub>传音 · 微信式会话、结识门禁与关系网</sub></td>
<td align="center"><sub>检定 · 命运投掷，骰出什么是什么</sub></td>
</tr>
</table>

### 桌面版 · 双击就开

同一套界面装进桌面壳：Windows 安装版装完自动更新，也有免安装的便携包。作品存在本机，换机器复制 SQLite 文件就能接着写：

![说书人桌面版窗口](docs/assets/desktop-window.png)

### 六档主题 · 全端统一切换（新增云笔星夜）

`宣纸朱墨` · `GitHub 晴白` · `Notion 文稿` · `柔和深夜` · `墨金书房`

---

## 它能做什么

### 按你的目标，找对应能力

| 你想做成的事 | 说书人怎么帮你 |
| --- | --- |
| 用 AI 写一部长篇网文 | AI 起草：从灵感、世界观、章纲到逐章正文，全程 AI 帮你写，你只管拍板 |
| 套用成熟写法，少走弯路 | 创意工坊预设市场：文风 / 世界观 / 角色卡 / 世界书 / 剧情推进模板一键应用 |
| 把一句话灵感变成完整世界观 | 探讨模式：先聊明白再收卡，Agent 记得已选内容并按缺口引导，把灵感聊成设定 / 角色 / 大纲 |
| 想写「自己进入原作」的同人 | 同人小说页：导入原作或选示例预设，只抽人设与世界卡、不改剧情正文；填好扮演者与切入点，小说 / 游戏双模式一键进入 |
| 写长也不崩人设、不丢伏笔 | 分层记忆引擎：近 4 章全文 + 近 3 章摘要 + 远楼层压缩，写 100 章不降智 |
| 写了几十章，怕前后矛盾 | 全书互审：全部设定事实跨章 LLM 互审，抓出「物品凭空移动」「时间线断裂」类漂移，带章号锚点与误报抑制 |
| 不想拿小本本记设定 | 自动填表管线：每章抽人物 / 地点 / 势力 → 角色卡 + 世界书（15 类自动分类） |
| 界面看着舒服再写 | 六档主题全端切换：宣纸朱墨 / GitHub 晴白 / Notion 文稿 / 柔和深夜 / 墨金书房 / 云笔星夜 |
| 给世界和人物配上图 | 画图中心三栏勾选一键生图；地点 / 角色 / 物品可开自动配图 |
| （可选）降低稿子的机器味 | 本地过审自检：12 条规则逐句标「为什么像 AI、怎么改」，不联网不花钱 |
| 稿件别传上云 | 本地 SQLite 单文件库：无账号、无云、无遥测，一个字节不上传 |
| 导出给编辑 / 平台发布 | 一键五格式导出：TXT / Markdown / HTML / EPUB / DOCX |

一条长篇的完整旅程：

```
你：一句话灵感「修真世界里，一个不能用术法的少年」

  Round 1  探讨模式     → 先聊明白再收卡，把一句话聊成完整世界观
  Round 2  自动建档     → 抽取人物/地点/势力 → 建角色卡 + 世界书词条（15 类自动路由）
  Round 3  批量写作     → 先出 1-10 章章纲给你改，确认后后台逐章写正文
  Round 4  分层记忆注入 → 近 4 章全文 + 近 3 章摘要 + 远楼层 AI 压缩，写 100 章不降智
  Round 5  本地过审自检 → 12 条规则逐段扫描，绿/黄/红标出哪句像 AI、为什么、怎么改
  Round 6  一键导出     → TXT / Markdown / HTML / EPUB / DOCX
```

**生成正文、拆书、角色与世界书管理要写数据库文件**：本地跑写你电脑上的 SQLite；云端部署写你自己的 Turso 库（见「免费云端部署」）。不要把未发表稿件放进任何公共演示实例——本地运行或部署到你自己的库，数据才在你手里。

### 哪些功能不需要 API Key

| 功能 | 需要 Key |
|---|---|
| 去 AI 味检测、本地过审自检 | **不需要** —— 纯本地规则引擎 |
| 字数统计、一致性检查、伏笔追踪、角色关系图 | 不需要 |
| 拆书分析、导出 Word / EPUB | 不需要 |
| AI 生成正文、续写、精修、角色对话 | 需要（用你自己的 Key） |

---

## 特性

- 🤖 **AI 写作引擎（核心）** —— 从灵感、世界观、章纲到逐章正文，AI 帮你起草；内置「创意工坊」预设市场。实现见 `src/app/workshop`、`src/core/write-generation.ts`。
- 🧠 **分层记忆引擎（默认）** —— 近 4 章全文 + 近 3 章摘要 + 远楼层 AI 压缩三层装配，配 S/A/B/C 四级事件衰减（S 级永久、C 级 5 章后清理），写 100 章人设/伏笔/设定不丢。实现见 `src/lib/memory-decay.ts`、`src/core/memory/`。
- 🔍 **全书一致性互审（默认）** —— 单章检测抓不到跨章累积矛盾。把全部设定事实交给 LLM 跨章互审，自带误报抑制三准则（悬念反转 / 状态演进 / 行动方式变化不算矛盾）与「凑数过滤」，矛盾带章号锚点。实现见 `src/core/consistency/detectConflicts.ts`。
- 🎨 **六档主题系统** —— CSS 变量驱动、一处切换全站生效（`nf-themechange` 事件广播）；防闪烁脚本开机前定主题；全部主题配色过 WCAG 对比度守卫（静态解析 hex，muted 文字全表面 ≥4.5:1）。实现见 `src/components/ui/ThemeToggle.tsx`、`src/hooks/use-theme-link.ts`、`src/lib/theme-palette.ts`。
- 📚 **同人小说生产线** —— 原作只收人设与世界卡（角色 / 地点 / 势力 / 力量体系 / 蝴蝶效应规则），剧情正文不碰；内置示例预设与自导入原作走同一套装配，角色进角色卡、世界进世界书，开局章标与世界线隔离，一个入口分叉小说 / 游戏双模式。实现见 `src/app/fanfic/page.tsx`、`src/lib/fanfic/`。
- 🗺️ **分区嵌套地图** —— 游戏模式地图按行政层级分区归块（zone 横带 + 嵌套名牌），点选取景自动对焦；地点画像按名字哈希落盘，改名不重画。实现见 `src/core/game/map-view.ts`、`src/components/game/saga/SagaMapFull.tsx`、`src/app/api/game/places/image/route.ts`。
- 🖌️ **画图中心** —— 地点 / 角色 / 物品三栏勾选、全选、一键生图 / 一键重 roll，生成前有确认态；自动生图按类别开关（地点 / 角色 / 物品独立控制）。入口见 `src/app/api/game/figure/route.ts`。
- 📋 **自动填表管线（可选 · 默认关）** —— 每章生成后抽结构化表格 → 自动建角色卡与世界书词条 → 检测角色关系 → 回写故事线。实现见 `src/core/assembly/engine.ts`。
- 📖 **世界书 15 类确定性分类器** —— 地理/势力/力量体系/命运体系…共 15 类，按关键词加权自动路由填表，不做模糊猜测。实现见 `src/lib/world-category-classifier.ts`。
- ⚖️ **写作规则引擎（特异性裁决）** —— 规则带 6 档作用域（全局/卷/章节范围/事件类型/角色场景/条件触发），冲突时按「优先级 vs 特异性」裁决并给出胜出理由。实现见 `src/core/rules.ts`。
- 🧵 **缝合怪推进器** —— 主线完结后自动构造承接的新主线，剧情永不干涸；三档节奏可调。入口见 `src/app/api/storylines/generate/route.ts`。
- 🔒 **网络闸门（默认只认本机）** —— 全部 `/api/*` 带一层访问控制，公网来源默认 403；三种信任模式可选。实现见 `src/lib/net-guard.ts`、`src/proxy.ts`。
- 💾 **本地单一 SQLite 文件库** —— `./data/novelforge.db`，零配置开箱即用；备份就是复制这个文件。
- 📦 **五格式一键导出** —— TXT / Markdown / HTML / EPUB / DOCX，纯本地打包。实现见 `src/core/docx.ts`、`src/core/epub.ts`。
- 🔍 **本地过审自检（可选 · 默认开）** —— 12 条基于正则与统计的规则，零 LLM 调用、零网络请求，逐句标「为什么像 AI、怎么改」。实现见 `src/core/humanize/rules.ts`。

---

<a id="desktop"></a>

## 桌面版：下载即用（无需 Node / 不碰命令行）

> 不想装 Node、不想敲命令？直接下桌面版，双击就开。

- **下载地址**：[GitHub Releases · 最新版](https://github.com/huanweide/storyloom-ai/releases/latest)
- 两个包任选：
  - `Storyloom-<版本>-setup.exe`（安装版）—— 双击安装，自动建桌面 / 开始菜单快捷方式，**装完自动更新**（推荐）。
  - `Storyloom-<版本>.zip`（便携版）—— **解压即用、免安装**，可以放 U 盘随身带；代价是收不到自动更新，想升级时下载新 zip 覆盖即可。
- **自动更新（仅安装版）**：每次启动自动检查新版，后台下载，退出或重启时静默安装；设置页与托盘菜单都可手动触发。更新源是 GitHub Releases 上的 `latest.yml`，不要删除它。
- **首次运行被 Windows SmartScreen 拦？** 这是正常的「未代码签名」提示，不是病毒，点「仍要运行」即可。
- **双击没反应？** 多数是上一次没真正退出，进程还占着单实例锁：任务管理器结束所有 `说书人 Storyloom` 进程再双击；日志在 `%TEMP%\ns-app.log`；端口被占可用环境变量 `NS_PORT` 换端口。
- 数据落在本地单一 SQLite 文件，备份 = 复制那个文件。

---

## 快速开始

### 最省事（一行）

```bash
npm run dev:db     # 生成 .env → 建本地数据库表 → 启动
```

浏览器打开 `http://localhost:3001` 即可。

### 手动分步

```bash
git clone https://github.com/huanweide/storyloom-ai.git
cd novel-smith
cp .env.example .env          # 默认即用本地 SQLite，无需手改
npm install                   # 安装依赖（含 better-sqlite3 原生模块）
npm run dev:db                # 建表 + 启动
# 浏览器打开 http://localhost:3001
```

```
$ npm run dev:db
✔ .env 已生成（DATABASE_URL="file:./data/novelforge.db"）
✔ Prisma schema 已同步到 ./data/novelforge.db
✔ 17 个内置示范预设已播种
  ▲ Next.js 16.3.8
  - Local:   http://localhost:3001
  ✓ Ready in 2.4s
```

> 数据全部存在 `./data/novelforge.db`（一个本地文件），不依赖任何外部数据库服务。`.env` 与 `/data/` 都被 `.gitignore` 忽略，不会上传 GitHub。

### 首次配置 LLM 提供商

1. 右上角 **设置** → 选提供商（推荐 **硅基流动**，国产便宜，DeepSeek 全系可用）
2. 填 API Key → 点 **测试连接** → 确认「连接成功」→ **保存设置**

| 提供商 | 获取 Key | 价格参考 | 推荐模型 |
|---|---|---|---|
| 硅基流动 | [siliconflow.cn](https://siliconflow.cn) | ¥0.001~/1K tokens | `deepseek-ai/DeepSeek-V4-Flash` |
| DeepSeek 官方 | [platform.deepseek.com](https://platform.deepseek.com) | ¥0.002~/1K tokens | `deepseek-v4-flash` |
| OpenAI | [platform.openai.com](https://platform.openai.com) | $0.005~/1K tokens | `gpt-4o` |
| Groq | [console.groq.com](https://console.groq.com) | 免费额度 | `llama-3.3-70b-versatile` |
| 自定义 | 任何 OpenAI 兼容服务 | 看服务商 | 看服务商 |

首次打开「创意工坊」自动播种 **17 个内置示范预设**，应用升级时自动同步到最新版（幂等不重复）。

---

## 命令速查

| 命令 | 用途 |
|---|---|
| `npm run dev:db` | 建本地库 + 启动开发服务器（推荐入口） |
| `npm run dev` | 仅启动开发服务器（`localhost:3001`，Turbopack HMR） |
| `npm run build` | 生产构建（走 `scripts/safe-build.mjs` 守卫） |
| `npm start` | 启动生产服务器 |
| `npm test` | 跑全部 vitest 用例（4826 个） |
| `npm run test:coverage` | 带覆盖率的测试 |
| `npx tsc --noEmit` | TypeScript 严格模式检查（零错误才算过） |
| `npm run lint` | ESLint（**存量技术债，暂不硬门禁**） |
| `npm run lint:colors` | 颜色守卫 ARCH-7（软提醒，不阻断） |
| `npm run doctor` | 环境自检（依赖/数据库/配置） |
| `npx prisma studio` | 数据库可视化面板（`localhost:5555`） |
| `npx prisma db push` | 同步 Prisma schema → 本地 SQLite |
| `npm run db:seed` | 播种内置预设与示例数据 |

---

## 架构

**一句话**：本地 SQLite 单文件为地基，写作流程是一条「装载上下文 → 生成 → 蒸馏回写 → 本地过审」的闭环；设定与记忆不是塞进 prompt 的一次性文本，而是会随每一章自动沉淀、自动衰减的结构化档案。

### 核心概念

| 概念 | 含义 |
|---|---|
| **分层记忆（Tiered Memory）** | 近 4 章全文 + 近 3 章摘要 + 远楼层 AI 压缩的三层上下文装配，解决「写越长越降智」 |
| **事件分级（S/A/B/C）** | 事件重要性四档，配遗忘曲线式衰减：S 永久、A 30 章降 B、B 15 章降 C、C 5 章删除 |
| **蒸馏（Distillation）** | 每章写完后抽取结构化事实，回写角色卡 / 世界书 / 故事线，让设定随写作自动生长 |
| **世界书（World Book）** | 15 类设定词条库，按触发词在生成前注入上下文 |
| **自动填表（Assembly）** | 把 AI 抽出的表格自动建成角色卡与世界书词条，并检测角色关系 |
| **去 AI 味（Humanize）** | 12 条纯本地规则扫描，段落级绿/黄/红评分，给「为什么 + 怎么改」，绝不自动改写正文 |
| **规则特异性（Specificity）** | 写作规则按 6 档作用域加权，冲突时按优先级/特异性裁决并给出胜出理由 |

### 写作闭环

```
        ┌──────────────────────────────────────────┐
        │                                          │
  一句话灵感                                        │
        │                                          │
        ▼                                          │
   探讨模式（自由引导）──► 世界观 / 角色 / 势力        │
        │                                          │
        ▼                                          │
   装载上下文 ◄──── 分层记忆（近章全文 + 摘要 + 远楼压缩）│
        │          ◄──── 世界书触发词注入              │
        │          ◄──── 写作规则（特异性裁决）         │
        ▼                                          │
   章纲生成 ──► 你确认/修改 ──► 正文生成               │
        │                                          │
        ▼                                          │
   蒸馏回写 ──► 角色卡 / 世界书 / 故事线 ──────────────┘
        │
        ▼
   本地过审自检（12 条规则，段落级评分）
        │
        ├── 命中少 ──► 定稿 ──► 导出 TXT/MD/HTML/EPUB/DOCX
        └── 命中多 ──► 回到正文（作者自己改，机器不代笔）
```

### 核心模块

| 模块 | 文件 | 说明 |
|---|---|---|
| 去 AI 味规则库 | `src/core/humanize/rules.ts` | 9 条段落级 + 3 条全文级规则，纯正则与统计 |
| 过审评分入口 | `src/core/humanize/index.ts` | 汇总 5 项可解释统计 → 总分 + 等级 + 逐段报告 |
| 一键修复建议 | `src/core/humanize/fixes.ts` | 只给确定性改法，且**必须作者点「套用」才执行** |
| 记忆衰减引擎 | `src/lib/memory-decay.ts` | S/A/B/C 四级遗忘曲线，与伏笔系统互不干扰 |
| 语义召回 | `src/core/memory/semantic-recall.ts` | 远楼层事件的相关性召回 |
| 蒸馏评分器 | `src/core/distillation/scorer.ts` | 事件重要性与 S/A/B/C 分级打分 |
| 上下文装载 | `src/core/pipeline/context-loader.ts` | 组装分层记忆 + 世界书 + 规则的单次注入上下文 |
| 章纲/正文生成 | `src/core/pipeline/generate-chapter-outline.ts`、`plan-chapter.ts` | 先章纲后正文的两段流 |
| 自动填表管线 | `src/core/assembly/engine.ts` | 表格 → 角色卡/世界书 → 关系检测 → 回写 |
| 世界书分类器 | `src/lib/world-category-classifier.ts` | 15 类确定性路由，单一权威源派生标签 |
| 写作规则引擎 | `src/core/rules.ts` | 6 档作用域权重 + 冲突裁决 |
| 一致性检查（双层） | `src/core/consistency/detectConflicts.ts` | 单章抽取→冲突检测；全书基线 LLM 互审抓跨章累积矛盾 |
| 主题系统 | `src/components/ui/ThemeToggle.tsx` | 六档主题、CSS 变量驱动、WCAG 守卫 |
| 游戏地图视图 | `src/core/game/map-view.ts` | 分区归块、取景对焦、嵌套层级 |
| 伏笔追踪 | `src/core/foreshadowing.ts` | 埋了没收的自动提醒 |
| 故事线推进 | `src/core/storyline/generate.ts`、`execute-task.ts` | 主线/支线七要素 + 缝合怪推进 |
| 拆书与仿写 | `src/core/dissect/engine.ts`、`imitation-engine.ts` | 15 维拆解他人作品 + 仿写 |
| 网络闸门 | `src/lib/net-guard.ts`、`src/proxy.ts` | `/api/*` 访问控制与三种信任模式 |
| 导出 | `src/core/docx.ts`、`src/core/epub.ts` | 本地打包 DOCX / EPUB |

更深的类比式讲解见 [ARCHITECTURE.md](ARCHITECTURE.md)，逐模块细节见 [`docs/architecture-reference/`](docs/architecture-reference/)。

---

## 加一条你自己的规则

去 AI 味引擎是开放的——你发现自己文风里的机器味，可以自己加一条规则（`src/core/humanize/rules.ts`）：

```ts
// 规则示例：识别「双重否定再转折」这个 AI 签名句式
export function detectNegativeParallel(text: string, offset = 0): AiTraceHit[] {
  const hits: AiTraceHit[] = [];
  const re = /不是([^，。！？；\n]{1,20})[，、]不是([^，。！？；\n]{1,20})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    hits.push({
      ruleId: "negative-parallel",
      ruleName: "否定式排比",
      severity: "high",
      excerpt: excerptAt(text, m.index, m[0].length),
      start: offset + m.index,
      end: offset + m.index + m[0].length,
      reason: "连续两次否定再转折，几乎成了 AI 写作的签名句式。",
      suggestion: "直接写「是什么」，别先绕两个「不是什么」。",
    });
  }
  return hits;
}

// 挂进段落级规则表即可生效
export const PARAGRAPH_RULES = [/* ...既有规则, */ detectNegativeParallel] as const;
```

规则写好后 `npm test` 会跑全部 4962 个用例守住既有行为。模板类扩展（大纲 / 风格卡 / 角色卡）直接往 `templates/` 目录提即可。

---

## 路线图

- [x] 本地 SQLite 单文件架构（零配置、无需 Docker）
- [x] 官网产品介绍 + 真实截图廊 + 纯静态本地规则演示（GitHub Pages，零成本、不上传稿件）
- [x] 分层记忆引擎 + 事件分级衰减
- [x] 自动填表管线 + 世界书 15 类分类器
- [x] 批量写作两段流（先章纲后正文）
- [x] 智能审阅 + 五格式导出
- [x] `/api/*` 访问控制与三种信任模式
- [x] 全书一致性互审（跨章累积矛盾检测）
- [x] 游戏本模式：分区嵌套地图 + 地点 AI 画像 + 画图中心
- [x] 六档主题 + 全端统一切换 + WCAG 对比度守卫
- [ ] 清理 ESLint 存量技术债（1134 errors，多为历史 `no-explicit-any`），解除豁免转为硬门禁
- [ ] 预设社区化：内置示范预设的导入/导出与分享闭环
- [ ] 更多内置示范预设与题材开局

完整排期与历史交付台账见 [ROADMAP.md](ROADMAP.md)。

---

## 免费云端部署（Vercel + Turso：一键获得你自己的在线版）

不想装 Node、想要一个**永久在线、数据完全属于你自己**的网页版？三条免费额度（GitHub + Vercel Hobby + Turso Free）就够了，一分钱不花，**一人一库**。

**前提**：一个 GitHub 账号 + 注册 [Vercel](https://vercel.com)（可直接用 GitHub 登录）+ 注册 [Turso](https://turso.tech)（免费档 500 库）。

### 三步上线

```bash
# ① 创建免费云数据库（turso.tech 注册后）
turso db create novel-smith          # 建库
turso db show novel-smith --url      # 拿到 libsql://... 地址
turso db tokens create novel-smith   # 拿到访问 token
```

**② fork 本仓库 → Vercel「Add New Project → Import」选你 fork 的仓库**，环境变量填三项：

| 变量 | 值 |
| --- | --- |
| `DATABASE_URL` | `libsql://你刚拿到的地址` |
| `DATABASE_AUTH_TOKEN` | 你刚拿到的 token |
| `ALLOW_PUBLIC` | `true`（放行公网访问，这是应用内置网段门禁的开关） |

**③ 点 Deploy**——两分钟后你会得到 `https://你的项目名.vercel.app`，打开就是完全属于你的说书人。首次打开后进网页 ⚙️ 设置 填你自己的 LLM Key 即可写作。

> **数据在哪**：不在服务器本地，在你的 Turso 云库里——Vercel 怎么重启都不会丢，换机器连上同一个 Turso 地址数据还在。想搬家：`turso db export` 一条命令导出。

> **没有 Turso CLI？** 网页版 turso.tech 控制台同样能建库拿地址和 token，流程一致。

> **为什么是 libsql**：存储层按 `DATABASE_URL` 协议自动分流——`file:` 走本地 better-sqlite3（零配置本地版不变），`libsql://` / `https://` 走纯 JS 云驱动（Serverless 可用）。本地用户零感知、零迁移。

---

## 生产部署

```bash
npm run build          # 构建生产版本
npm start              # 启动生产服务器
```

> **公网部署前必读**：全部 `/api/*` 带一层内置访问控制——**只接受来自本机或局域网的请求**，公网来源一律返回 403（放行 `localhost` / `127.` / `10.` / `192.168.` / `172.16~31.` / `169.254.` / `::1` / `*.local`）。这是防「误部署到公网」的底线，**不是账号体系**。

> | `TRUSTED_PROXY_MODE` | 采信什么 | 适用 |
> | --- | --- | --- |
> | `trust-proxy-header`（默认） | `CF-Connecting-IP` → `X-Forwarded-For` → `X-Real-IP` → `Host` | 前面确有反代且信任它清洗头 |
> | `trust-cf-only` | 只信 `CF-Connecting-IP` | **暴露公网时推荐** |
> | `direct` | 一个请求头都不信，只认 TCP 对端地址 | 无前置代理 |

> 拿不到可信来源时一律**拦下**。临时放行走 `ALLOW_UNKNOWN_SOURCE=true`；若确实要对外提供服务，`ALLOW_PUBLIC=true` **强烈建议同时**设 `ALLOW_PUBLIC_TOKEN=<自定义长随机串>`。完整说明见 [SECURITY.md](SECURITY.md)。

> ⚠️ 这层是**网段白名单，不是身份认证**。它挡得住误部署到公网，挡不住同一内网里的其他人。真正的防线是只监听 `127.0.0.1` + 防火墙。

---

## 贡献

个人开源项目，欢迎一切形式的参与。**想动手先看 [CONTRIBUTING.md](CONTRIBUTING.md)**——里面有从零起站、目录结构、三道门禁到「怎么提一个好 Issue」的完整路径。

- **开 Issue** —— Bug / 新功能 / 文档错，用 Issue 模板提（附版本号 + 复现步骤）。想聊想法、晒作品去 **Discussions**。
- **提 PR** —— 改前先 `./scripts/git-snapshot.sh create "说明"` 拍快照，改完跑三道门禁（`npx tsc --noEmit` / `npm test` / `npm run build`）。

> 预设是社区共建的最好素材——你打磨出的文风 / 世界观 / 角色卡，可以导出 `.preset.json` 分享，或写进 Issue，我们很乐意把它变成内置示范预设。

本地开发：

```bash
npm run dev            # 开发服务器 (localhost:3001)
npx tsc --noEmit       # 类型检查（零错误才算过）
npm test               # 4826 个用例
npx prisma studio      # 数据库面板 (localhost:5555)
```

---

## 安全边界

- **不上传** —— 正文、设定、API Key 全部在你自己的 SQLite 文件里，无云服务、无遥测、无账号体系。
- **不代笔** —— 去 AI 味只标出痕迹并给建议；即便带「一键套用」的修复，也**永远只在作者亲手点下时执行**，不自动改写正文。
- **不保证过审** —— 规则引擎只能降低机器味，不预测任何具体平台的算法。
- **不是在线服务** —— 没有账号、没有云端同步、没有「会员解锁更多章节」。
- `.env`、`/data/`、`*.db`、证书与凭据文件全部被 `.gitignore` 忽略；CI 含安全检查，代码中无硬编码密钥。

---

## FAQ：它不是什么

- **不是全自动写书机** —— 每一章的章纲和正文都要你点头。作者是你，它是工程台。
- **不需要 Key 的只是检测** —— AI 生成/续写/精修要配你自己的 Key；检测、一致性检查、伏笔追踪、导出这些纯本地功能永远免费、永远离线。
- **不是笔记软件的双向链接套壳** —— 世界书和角色卡是为「写长篇」设计的结构化档案（15 类、自动分类、自动填表）。
- **不是联网服务** —— 没有账号体系；桌面版自动更新是唯一「联网检查」的行为，且只查 GitHub Releases。
- **要不要好电脑？** 不用——它只是个 Next.js 网页应用，重活（文字生成）在你的 LLM 服务商那边。4 核 8G 的旧笔记本照样跑。

---

## License

MIT License — 详见 [LICENSE](LICENSE)

---

## Star

🔨 如果这个工坊帮你把故事写了出来，**点个 Star** 让更多写长篇的人看见它。

[![Star](https://img.shields.io/github/stars/huanweide/storyloom-ai?style=social)](https://github.com/huanweide/storyloom-ai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=huanweide/storyloom-ai&type=Date)](https://star-history.com/#huanweide/storyloom-ai&Date)

> 说书人 Storyloom · AI 长篇写作工坊 · 本地优先 · 数据自有

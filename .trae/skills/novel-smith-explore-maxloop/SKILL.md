---
name: novel-smith-explore-maxloop
description: 诊断和重建 novel-smith 探讨模式的聊天、候选卡、提示词与流式解析。用户说探讨不出卡、格式乱、ADOPT 泄露、maxloop 加载失效时使用。不要用于小说正文生成或游戏回合叙事。
---

# 探讨模式 MaxLoop

## 先分清两条链路

1. **开发期 MaxLoop**：复现故障 → 找证据 → 最小修复 → 判别测试 → 真机验证。它是工作流程，不应整份注入模型。
2. **运行时技能**：`src/core/explore/prompt.ts` 中按 `ExploreStep` 选择的短规则。每轮只加载当前步骤要求，不读 `CHANGELOG`、不扫历史 maxloop 文案、不加载整份方法论文档。

项目里没有通用的 `skill-loader.ts`，不要凭记忆虚构路径。新增运行时规则时，改 `STEP_SKILLS` 与 `CARD_FORMAT_CONTRACT`，并更新 `prompt.test.ts`。

## 故障定位顺序

沿真实数据流逐段取证，不要先改 CSS：

1. `src/app/gamesaga/setup/page.tsx` 或 `src/app/explore/page.tsx`：用户消息如何包装、SSE 如何接收、`cards` 是否写入消息。
2. `src/app/api/explore/chat/route.ts`：系统提示词、上游原始回复、实时 `card` 事件、最终 `cards` 与 `done.markup`。
3. `src/core/explore/prompt.ts`：是否有冲突指令、步骤错位、历史脏文本回填。
4. `src/core/explore/adopt.ts`：`normalizeProtocolText`、`parseAdoptCards`、`collectCards`、`stripAdoptBlocks`。
5. `src/components/explore/ChatPanel.tsx`：只有 `msg.cards.length > 0` 才渲染卡片区；检查消息 id、终态覆盖与历史恢复。

## 必做判别测试

把真实故障原文加入 `adopt.test.ts`，至少覆盖：

- 标准 ADOPT、单引号/全角标题、错误闭合标签、未闭合块；
- Markdown `>` 引用与代码围栏包住的 ADOPT；
- 只有“三张新卡”文字但没有卡内容；
- `kind=` 单独成行、标题含内嵌引号、超长正文；
- 跨 chunk 的半个标记，以及流式结束后的可见文本清洗；
- 历史 assistant 消息回填前清除协议，用户自己的引用不能误删。

修复前应让新增用例至少一个失败；若直接全绿，说明没有复现真实路径，继续查流式时序或前端状态。

## 交互原则（2026-12-04 用户明确）

- 收下一张卡**不得自动跳下一步**。用户可能连续比较多张角色卡，也可能马上转聊势力或剧情。
- `step` 只是来源话题，`kind` 才是角色/物品/世界规则。剧情步骤里产生的角色卡仍按角色处理。
- 每轮把已选资产的类型、标题、内容和可能缺口告诉模型；缺口是候选，不是必须完成的表单。
- Agent 先理解用户这句话，再决定是否引导一个缺口；不审判、不说教，用户明确不需要某维度就接受。
- 讨论阶段可以只建议修改旧卡而不出 ADOPT；用户明确要方案或落地时才出修改版。
- 同名同类型的新卡采纳时覆盖旧卡，保留 id、首次来源与已有分类；同名不同类型不覆盖。
- 小说和游戏共用 `src/core/explore/assets.ts` 的类型、缺口与覆盖逻辑，不各写一套。

## 修复边界

- 不允许为了“每轮必出卡”把闲聊、问句或整段分析硬收成垃圾卡。
- 只有原文明确含 ADOPT 且解析为 0、未中断时，才允许一次格式修复请求；普通无标记回复走本地自然语言兜底。
- 不在每个 chunk 做整段 Markdown 清洗；流式只扣留标记尾巴，终态统一清洗。
- 不把 `opacity-0` 的悬停按钮强制显示，不把用户正常引用当作机器块删除。
- 不新增第三套卡片协议。兼容旧格式只放在解析器，新输出统一使用 `<ADOPT title="..." kind="...">...</ADOPT>`。

## 验收

1. `npx tsc --noEmit` 通过。
2. `npx vitest run src/core/explore src/components/explore/ChatPanel.test.tsx` 通过。
3. 用独立端口启动开发服务，真实发送一条会触发力量体系或人物卡的消息；确认卡片可点击、正文无 `>`/`ADOPT`/`kind=`，刷新后旧脏消息也不显示。
4. 检查浏览器无脚本异常、服务端无格式修复死循环。
5. 更新 vX.Y.Z 更新面板，只写用户能感知的变化，再提交。

# 第 25 课已发布方案摘要

整理日期：2026-11-29。来源为课程资料中第 25 课的两份已发布文档（`apps/home/src/lib/lesson-resources.json` 第 25 课条目，2026-11-25 发布），经用户授权只读：

- 「长任务上下文治理 · 技术方案」：源文件 `main:mai-specs/983-lesson-25-long-task-context/design/TECH_DESIGN.md`
- 「Goal 与 SubAgent · 提示词与工具设计」：源文件 `main:mai-specs/983-lesson-25-long-task-context/design/PROMPT_DESIGN.md`

本地阅读副本：`work/lesson-docs/25/technical-design.html`、`work/lesson-docs/25/prompt-design.html`（Git 忽略）。983 的实施记录、上下文素材与 `lesson-25-checkpoint-20261125` 标签代码未读取。本摘要只作 499 的 PRD 输入，需求与 AC 以 499 自己的 PRD 为准。

## 方案目标

在已有持久 Run 之上补一层目标控制，并把 `sub_agent` 的两次交接改为结构化契约。课次简介：目标账本、跨轮续接、并发子任务与授权轨迹下钻。

## 四项建设

| 能力 | 要点 |
|---|---|
| Goal 循环 | 用户确认目标卡后保存目标契约；独立后台循环每秒结算已终态的 Run，按状态、预算、进展决定是否提交下一轮；连续 3 轮无进展或失败熔断；支持暂停、恢复、取消、插话 |
| 进度账本 | 跨 Run 保存查询、结论、待办、失败、写入与子任务交付；带指纹的查询与写入在后续轮次直接复用；冲突结论不自动取舍 |
| 目标锚点 | 每次模型调用前从数据库读取目标与账本，作为系统提示后的一条 context 消息插入；不属于第 24 课的历史 `TurnGroup`，结构上不可压缩；压缩结果永不回写目标或账本 |
| 双向 Handoff | 委派契约限定子任务可见内容、可用工具与预算；回传契约要求子任务只交付一次，父任务核验证据来源后合入；同一调用最多 4 个任务、同时运行 2 个 |

另有：程序化完成核验（验收项都有证据、无必需待办、无冲突）、恢复核对（失权条目剔除、数据版本变化置 stale 并补查）、子任务子树快照与 Web 下钻。

## 设计原则（摘要）

- 状态不放在聊天历史里，目标与账本是数据库结构化状态。
- 控制权按来源划分：目标只经用户确认修改；主 Agent 只写账本、申请完成或报告受阻；子任务只能通过回传契约影响父任务。
- 每一步都读最新目标，不向活跃 Run 注入 Steering。
- 控制循环与 Run 生命周期解耦，不挂在终态写入点。
- 最大化复用：续轮复用公平队列提交，插话复用取消命令，目标确认复用工具审批，子任务复用第 17 课 SubAgent 与 `child_budget()`。

## 前置条件

`goal` 工具只在同时满足以下条件的 Run 中开放：

- Runtime 处于调度或分布式模式；
- 受控自主模式（存在 `AutonomyBudget`）；
- `contextRuntime.answerProtocol == 2`（受管 Run）。

## 工具与提示词

- 主 Agent 新增 1 个 `goal` 工具，`op` 取 `propose`（逐次审批）/ `record` / `complete` / `block`；`sub_agent` 增加 `tasks` 参数（1～4 个委派任务），旧 `prompt` 兼容。
- 子 Agent 新增宿主拦截的 `report_to_parent`（`progress` / `final`）。
- 决策规则写在按工具声明加入的系统提示片段 `shared/fragments/long-task.md`、`shared/fragments/delegation.md`；工具描述只写操作与参数；锚点只放运行状态。
- 7 个真实模型评测用例：简单问题不建目标、不委派；长任务先 `goal.propose`；两条独立待办一次并行委派；有依赖的待办不委派；partial 按 gaps 补查；收尾提示时不再发起新查询；完成被打回时按 gaps 补齐。

## 数据与接口

- `agent/main` 迁移 `0018 → 0019`，新增 `agent_goal`、`agent_goal_entry` 两张表；`agent_run` 不改，目标归属写在 `config_snapshot["goal"]`。
- 新接口：`GET/POST /v1/analysis/sessions/{id}/goal[/actions]`、`GET /v1/analysis/runs/{run_id}/children/{child_id}`；主事件流不变。
- 不新增环境变量，默认预算为常量：续轮 12（上限 32）、Token 200 万、费用 20 美元、子任务步数默认 3（上限 8）。

## 验收与任务（老师方案口径）

- AC-01～AC-10：子任务并发与卡片（01～03）、账本与复用（04）、锚点不可压缩与对比实验（05）、权限与恢复（06）、Goal 循环与插话（07）、完成核验（08）、委派契约（09）、回传契约（10）。
- 任务 T1～T11：数据库、契约、Goal 循环、账本与锚点、Goal 工具与提示词、Handoff 与并发、恢复核对、子任务快照、Web、对比实验、集成验证。
- 明确不做：独立模型 Verifier、跨会话 Memory、子任务直接通信、孙任务、子任务长于父 Run 存活、主事件流折叠。

## 与课程大纲的关系

大纲第 25 课列出的四种摘要器（step / phase / handoff / childTaskBrief）在老师方案中没有独立实现：历史摘要沿用第 24 课的压缩，跨轮状态由账本与锚点承载，交接由委派与回传契约承载。大纲验收「压缩恢复后不丢目标、不重做、子任务收到最小必要信息」由这三者共同满足。

## 方案中需要注意的点

- `transient` 来源的账本条目只在当前 Run 有效，不参与跨 Run 复用；普通 PostgreSQL 连接的 SQL 结果属于 `transient`，验证查询复用需要能产生持久来源的连接。
- 跨 Run 证据复制是新路径，老师方案在 T4 先做最小验证，不通过时退化为锚点提示。
- 发布前需排空含 subagent step 的活动 Run（交付格式变化导致重放比对失败）。

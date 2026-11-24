# 第 25 课需求来源摘录

整理日期：2026-11-23。用于 499 练习 Feature 的 PRD 输入，需求与 AC 以 499 自己的 PRD 为准。

## 来源一：Home 课程地图（V5 大纲）

文件：`apps/home/src/lib/course-map.ts`，第 25 课。

- 标题：长任务压缩与子任务交接
- 工程产出：`context-lifecycle`、`artifact-store`、`child-run`、`context-drift`。分离 History / State / Checkpoint / Summary；恢复时重装配，子任务限制上下文、权限与预算。
- 算法产出：`stepSummarizer`、`phaseSummarizer`、`handoffSummarizer`、`childTaskBrief`。按用途生成摘要，保留目标、未完成任务、约束、失败记录和证据引用。
- 验收：月度分析压缩恢复后不丢目标、不重复已完成工作，库存 Child Run 收到最小必要信息。

`apps/home/src/lib/lesson-resources.json` 目前只收录到第 24 课，第 25 课实际课次资料尚未发布。

## 来源二：老师 Feature 983 BRIEF（仅 BRIEF，经用户授权读取）

文件：`mai-specs/983-lesson-25-long-task-context/BRIEF.md`，Phase draft，Profile standard。

- 标题：第 25 课｜长任务上下文治理：让数小时运行和多 Agent 协作不丢目标、不重做、不漂移
- 涉及子系统：apps/agent（Child Run 与上下文交接）、apps/web（分析 Chat 与 BFF）、contracts（运行事件与读取契约）
- 一句话：覆盖阶段摘要、压缩、记忆与恢复，并保留首批需求：并发 Child Run、父子上下文交接和分析 Chat 内的授权执行轨迹下钻。
- 背景：第 20 课建立可重连的用户可见运行事件流。月度经营分析中的库存与转化可由不同子任务并发推进，用户需要区分各任务的状态，并能按权限查看单条执行轨迹。
- 关键决策：
  - 父 Run 把库存和转化分析交给独立的 Child Run 并发执行，每个子任务只接收完成自身目标所需的上下文、数据权限和预算。
  - 分析 Chat 先展示子任务的状态和摘要，再按当前访问权限读取选中 Child Run 的执行轨迹，复用第 20 课的事件展示与续接契约。

983 的 PRD 等其他文件未读取，未获授权。

# 素材索引 — 499

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lesson-25-sources.md](./lesson-25-sources.md) | md | Home 课程地图第 25 课大纲，与老师 Feature 983 BRIEF 摘录（用户授权只读 BRIEF） | 第 25 课目标、工程与算法产出、验收口径，以及 983 登记的 Child Run 并发、父子交接与执行轨迹下钻需求 | 2026-11-24 | — |

## 关键发现

- 第 24 课（972）已交付动态上下文选择与压缩，第 25 课在其基础上处理长任务的压缩恢复与子任务交接。
- 老师 983 只登记需求、尚无实现；499 是学员独立练习，不修改 983。
- lesson-resources.json 尚无第 25 课实际课次资料，需求暂以课程地图大纲与 983 BRIEF 为准。

## 开放问题

- 首版范围：只做 Agent 侧压缩恢复与 Child Run 交接，还是同时做 Web 分析 Chat 的子任务状态与执行轨迹下钻？
- 四种摘要器（step / phase / handoff / childTaskBrief）首版全部实现，还是先做恢复与交接所需的子集？
- Child Run 是否复用第 17 课已有的 SubAgent / 动态 Workflow 能力，首版是否要求库存与转化并发执行？
- History / State / Checkpoint / Summary 的持久化是否需要 Agent 数据库迁移；若需要，按数据库规范登记迁移源与恢复顺序。

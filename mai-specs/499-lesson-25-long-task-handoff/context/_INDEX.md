# 素材索引 — 499

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lesson-25-sources.md](./lesson-25-sources.md) | md | Home 课程地图第 25 课大纲，与老师 Feature 983 BRIEF 摘录（用户授权只读 BRIEF） | 第 25 课目标、工程与算法产出、验收口径，以及 983 登记的 Child Run 并发、父子交接与执行轨迹下钻需求 | 2026-11-24 | — |
| [lesson-25-published-design.md](./lesson-25-published-design.md) | md | 第 25 课已发布课程资料：「长任务上下文治理 · 技术方案」「Goal 与 SubAgent · 提示词与工具设计」（用户授权只读这两份） | Goal 循环、进度账本、目标锚点、双向 Handoff 四项建设，前置条件、工具与提示词、数据与接口、老师方案的 AC 与任务口径 | 2026-11-29 | 983 `design/TECH_DESIGN.md`、`design/PROMPT_DESIGN.md` |
| [lesson-24-baseline.md](./lesson-24-baseline.md) | md | 分支起点核对与 498 结项复盘中对老师第 24 课标签的只读对照 | `practice/lesson-25` 的起点构成、第 24 课可能的接入点、工具失败兜底分层、已修复的受管 Run 缺陷、本机环境前提与 498 经验 | 2026-11-29 | `lesson-24-checkpoint-20261123`、498 `IMPLEMENTATION.md` |

## 关键发现

- 第 25 课资料已于 2026-11-25 发布；老师实现已合入 `main`，499 不读其实现。
- 老师方案以「目标账本 + 不可压缩的目标锚点 + 委派与回传契约」满足大纲验收，没有独立实现四种摘要器。
- 起点 `dc57135` 包含老师第 24 课完整能力，且已修复 498 T9 中阻塞受管 Run 的 `epoch=None` 缺陷。
- `goal` 能力要求受管 Run、受控自主与调度模式；本机 `.env` 当前关闭了受管模式与受控自主。
- 工具失败兜底按「dispatcher 归类、Harness 定阈值、Runtime 持状态与跨 Run 熔断」分层；本分支 `StopPolicy` 无调用点，Run 内连续失败熔断未生效，技术方案须明确处理。

## 开放问题

见 [BRIEF](../BRIEF.md)「待 PRD 确认的范围问题」，在 PRD 中逐项确定。

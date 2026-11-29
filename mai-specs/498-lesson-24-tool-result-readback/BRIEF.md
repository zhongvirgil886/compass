# 498: 第 24 课练习｜大工具结果落盘与按需回读

| 项 | 值 |
|---|---|
| Phase | dev |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | zhongvirgil886 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent（tools、runtime、context_runtime、prompts） |

## 一句话描述

工具结果超过 2,048 tokens 时保存原件，模型只收到不超过 512 tokens 的有界回执，并可用 read_tool_result 按引用、范围或游标回读，原工具无需重跑。

## 背景

第 23 课基线的 database_query 按 50 行、4,096 字节裁剪结果，模型拿不到预览之外的数据，大结果也会挤占上下文。本练习在 practice/lesson-24 分支从第 23 课代码起步，自行实现第 24 课技术方案的阶段 1，完成后与老师的 lesson-24 标签对照。

## 关键决策

- 2026-11-24 范围：只做第 24 课方案阶段 1；原件存本地目录、单进程验收；只接 `database_query`，MCP 与子 Agent 回报后续再接。
- 2026-11-24 token 计量与保存边界对齐第 24 课方案：沿用 `utf8_upper_bound`，不设业务行数上限，沿用查询超时与执行资源边界。
- 2026-11-24 不读取 Feature 972，完成后与 `lesson-24-checkpoint-20261123` 对照代码。
- 2026-11-26 方案首评后：只验收同 Run 回读，跨 Run 推迟到阶段 2；大结果回执不带 `resultId`；接受工具空位少 1 个（方案 D11、D12）。
- 2026-11-26 方案复评后：所有模式都原样执行基线语句产出有界行，再在同一快照内完整取数（方案 D13）。
- 2026-11-26 用户确认开始实现，Phase 由 draft 进入 dev。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [PRD](spec/PRD.md)：需求与 AC 的有效维护源（AC-01～AC-12）。
- [技术方案](design/TECH_DESIGN.md)（2026-11-26 修订稿，复评条件已满足）与[代码设计附录](design/CODE_DESIGN.md)：引用 PRD 编号，任务 T1～T9；D9～D12 已确认并同步 PRD。
- [方案评审](review/design_review.md)：2026-11-25 首评需要修改；2026-11-26 复评有条件通过，条件（新 P1-3 选 B、所有模式）已落实，可进入实施。
- [实施记录](IMPLEMENTATION.md)：T1～T8 已完成与验证证据；T9 端到端题卡待 Web 配置。
- [代码评审](review/code_review.md)（2026-11-26）：修改后重新审查，P1-1 慢查询回归、P1-2 子 Agent 回执不可读待修复。

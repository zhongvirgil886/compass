# 955: 第 40 课｜持续评测与受控进化——变更回归、线上观测与反馈迭代

| 项 | 值 |
|---|---|
| Phase | implemented |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | andy |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web、apps/agent、组合发布、PromptOps、MemoryOps |

## 一句话描述

根据变更、定时计划与用户反馈触发回归，支持独立验收、灰度暂停、回退和失败样本回流。

## 背景

第 39 课产出的候选版本需要独立验收。提示词、工具和记忆策略的变化都可能影响查数质量，线上纠正也需要转成可复测的任务。

## 关键决策

- 采用轻量 Evolution Pipeline 复用既有 EvalOps 执行/裁判/数据集基座与 PromptOps 资产库，不另建独立平台。
- 每次进化任务必须从 PromptOps Default-Deny 白名单显式选定 1 个可编辑 Prompt 或无脚本内置 Skill Markdown 资产，并以 `consumed_override_paths` 杜绝安慰剂实验。
- 区分通用 LLM「AI 问题诊断器（Badcase Analyzer）」与现有 System-1「JEV 意图分流」模型。
- Holdout 四层防泄露：显式 Stage 2b 终检（同任务同集限 1 次 + 仅展示聚合指标）、禁捞 `test` 失败试次、联动 `evalops_family_usage`、修复 `splitForPublish()` 锁死已晋升样本在 `validation`。
- PromptOps 新增单目标原子快照发布与精准回滚接口，避免 `action="all"` 误发他人草稿或整库回滚误伤无关资产。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（已通过两轮多 Agent 交叉评审）
- [高保真交互原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（已通过两轮多 Agent 设计评审 · [离线阅读版](design/TECH_DESIGN.html)）
- [受控自进化方案架构图](design/EVOLUTION_ARCHITECTURE.html)（交互式三视图：系统边界 / Loop 状态机 / 存储与资产流转）
- [代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)（[离线阅读版](design/CODE_DESIGN.html)）
- [设计评审记录](review/design_review.md)
- [代码评审记录](review/code_review.md)
- [实施与验收报告](IMPLEMENTATION.md)

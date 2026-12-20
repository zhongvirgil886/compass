# 954: EvalOps 金标与通用评分边界

| 项目       | 值       |
| ---------- | -------- |
| Phase      | review   |
| Profile    | standard |
| 优先级     | P1       |
| 负责人     | andy     |
| 涉及子系统 | web      |

## 一句话描述

将题目级金标准与可复用评估标准分离，使用固定协议承载不同评测集类型。

## 范围

- 金标准保存题目输入、原始预期输出和可选的过程、状态、约束预期。
- 评估标准保存跨题复用的评分方法、维度、权重、档位和通过线。
- 评测集通过已发布标准版本引用评分规则，单题金标准只提供判分所需的事实。
- 本课不引入题目专属评分条款，也不实现评测执行任务。

## 交付

协议与校验位于 `apps/web/src/contracts/`，金标准与评测集管理位于 `apps/web/src/server/modules/evalops/sets/`，标准版本管理位于 `apps/web/src/server/modules/evalops/standards/`。数据库增量为 `0015_evalops_standards`。

## 上下文索引

- [素材索引](context/_INDEX.md)

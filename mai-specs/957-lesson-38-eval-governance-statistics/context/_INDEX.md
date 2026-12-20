# 素材索引 — 957

| 材料                                                                                                                                                                                       | 关键内容                                                 | 设计落点                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 2026-12-18 用户提供的五张第 38 课理论课件                                                                                                                                                  | 判法选择、表达方式、分层复用、版本与依赖、治理和执行分工 | [技术方案](../design/TECH_DESIGN.md)第 1 至 8 节                                                     |
| 第 37 课工作台四套评测集                                                                                                                                                                   | JEV 意图分流、Memory Search、Agentic Search、端到端回答  | [评分定义与修订示例](../spec/standard-v1.examples.json)                                              |
| Web [金标正文](../../../apps/web/src/server/modules/evalops/sets/gold-expected-v1.schema.json)和[离线包](../../../apps/web/src/server/modules/evalops/sets/offline-package-v1.schema.json) | 四类调用方法、输入环境、预期与核验字段                   | [标准 Schema](../spec/standard-v1.schema.json)与[合成校准样例](../spec/calibration-v1.examples.json) |
| 课程仓库第 37 课讲稿 C18 至 C21                                                                                                                                                            | 销售额消歧的首轮决策、业务语义、查询执行和答案交付       | 讲解同一问题的不同观察角度                                                                           |

## 范围约定

- 首版一张标准版本表，每版独立保存一份完整定义。四套任务使用统一结构，按任务选择必要的硬约束与质量分。Final Answer 使用[五维定稿](../spec/prototype/index.html#rules/final-answer/1)，按 25%、30%、20%、15%、10% 计分，试评通过线暂定 85 分。
- 评测集和逐题金标沿用第 37 课。真实运行、结果与明细留给第 39 课。教学输入独立合成，测试组保持封存。
- [产品规格](../spec/PRD.md)与[标准库原型](../spec/prototype/index.html#rules)同步演示四套标准、历史派生、试评和版本预览。

- [Web 评分契约](../../../apps/web/src/contracts/evalops-scoring.ts)和[版本管理](../../../apps/web/src/server/modules/evalops/standards/)已接入标准库。详见[验收记录](../test/ACCEPTANCE.md)。

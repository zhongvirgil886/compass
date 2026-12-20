# 957: 第 38 课｜评测标准设计与治理——评分规则、裁判校准与版本演进

| 项         | 值                          |
| ---------- | --------------------------- |
| Phase      | draft                       |
| Profile    | standard                    |
| 优先级     | P1                          |
| 负责人     | andy                        |
| 目标日期   | 待填                        |
| 涉及子系统 | apps/web、EvalOps、web/main |

## 一句话描述

为 JEV 意图分流、Memory Search、Agentic Search 和端到端回答定义评分规则，管理版本修订和第 39 课的固定引用。

## 背景

第 37 课维护逐题预期。第 38 课维护判法和标准版本，让第 39 课能按固定版本给真实试次打分。

## 关键决策

Web 的 EvalOps 使用一张标准版本表，每个版本一行，定义保存为 JSONB。草稿可编辑，发布后只读，修订时从指定发布版派生。标准库支持本地示例试评，任务页只预览引用。实际执行、判分、结果和明细交给第 39 课。

端到端回答按任务完成度 25%、内容正确性 30%、内容完整性 20%、证据与推理质量 15%、表达与交付质量 10%计分。八类任务使用相同量规和权重，逐题约定交付要求和金标。N/A 按适用权重折算，严重错误直接未通过。

另用两份独立量规检查最终回答的角标和悬停后的证据高亮。查看[六套评分标准定义](design/STANDARDS.md)和[六套 JSON 定义](spec/standards.json)。

## 上下文索引

- [素材索引](context/_INDEX.md)和[产品规格与验收条件](spec/PRD.md)。
- [六套评测集评分标准表（Excel）](spec/第38课-六套评测集评分标准.xlsx)与[端到端回答量规试评](spec/prototype/index.html#rules/final-answer/1)。
- [评分标准 Schema v1](spec/standard-v1.schema.json)、[四套标准](spec/standard-v1.examples.json)和[校准样例](spec/calibration-v1.examples.json)。
- [评估标准原型](spec/prototype/index.html#rules)与[引用预览](spec/prototype/index.html#jobs)。
- [技术方案](design/TECH_DESIGN.md)与[离线阅读版](design/TECH_DESIGN.html)。[Web 使用说明](../../apps/web/README.md#第-38-课-评估标准与任务预览)与[端到端验收](test/ACCEPTANCE.md)。

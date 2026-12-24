Andy，我看完了这份《第38课 · EvalOps 评测集工程规范》。结合已经确定的 Gold v4、Evaluation Standard v4 和 ReleaseSnapshot 设计，之前的 Grader Pipeline 确实需要做一次比较重要的修正。

**最大的变化是：Grader Engine 不需要再建立一套独立的评判配置体系，而应该直接成为 Evaluation Standard v4 协议的执行引擎。**

你在第38课已经定义了相当完整的声明式评测协议。第39课要做的事情，本质上就是让这套协议真正运行起来。

# **一、基于第38课设计，需要修正的六个地方**

| 之前的设计                                                  | 修正后的设计                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| 独立选择 Dataset、Gold、Criteria 版本                          | 直接引用已经发布的 ReleaseSnapshot                                  |
| 四种评分方法为 binary_match、rubric_score、judge_vote、composite | 严格采用 v4 的 binary_match、weighted_metrics、rubric、checklist   |
| 独立 Grader Profile 管理                                   | 直接使用 Standard 中的 `grader`、`evaluation` 配置                  |
| 复杂的 Grading Plan 生成                                    | 直接解析 Standard v4，生成轻量内部执行计划                                |
| 通用 Evidence Resolver                                   | 基于 `requirements`、`output_schema`、Aspect 提取标准化 Observation |
| 单独定义评分组合策略                                             | 直接执行 `scoring`、`comparison_rules` 和 `policy`               |

尤其是四种评分范式、评测集发布冻结机制和 `definition JSONB` 的设计，都已经在第38课中明确，不应该在执行层重新定义。

粘贴的文本 (1).txt



下面按照这个思路重新设计。

# **二、Grader Pipeline 的本质：执行 Evaluation Standard v4**

你的第38课实际上已经完成了一个声明式评测协议的定义。

这个协议回答了：

| 协议字段                 | 回答的问题         |
| -------------------- | ------------- |
| `invocation.profile` | 被测对象是什么，如何接入？ |
| `output_schema`      | 被测对象的输出有哪些字段？ |
| `expected`           | 期望结果是什么？      |
| `requirements`       | 评判需要哪些数据？     |
| `comparison_rules`   | 如何进行比较？       |
| `scoring`            | 如何计算分数？       |
| `evaluation`         | 采用什么评判方式？     |
| `policy`             | 如何处理缺失、违规等情况？ |
| `grader`             | 使用哪个版本的评判器？   |

这些定义来自已有的 Gold v4、Standard v4 和 Invocation 协议。

粘贴的文本 (1).txt



因此，Grader Engine 可以被理解为一个 **Evaluation Protocol Interpreter（评测协议解释执行器）**。

**ReleaseSnapshot**

冻结的评测资产

Gold v4

Standard v4

Output Schema

**Evidence Bundle**

实际执行证据

Outcome

Trace

Artifact

**Grader Registry**

评判器实现

Generic Grader

LLM Judge

Custom Grader

## **Evaluation Standard v4 Interpreter**

协议解析 · 证据提取 · 评判执行 · 分数计算 · 策略判定

**Grading Result**

Score / Verdict / Details / Reason / Evidence References

这套设计的好处是：未来新增评测集，只要遵循已有协议，并具备对应的 Observation 提取能力和 Grader 实现，就可以直接接入执行引擎。

# **三、修正后的 Grader Execution Pipeline**

我建议将 Grader Pipeline 收敛为六个步骤，不引入复杂的动态工作流编排。

**Trial Evidence Ready**

Agent Execution Pipeline 的最终产物

**01**

**加载冻结协议**

Release Loader

读取 ReleaseSnapshot、Gold v4、Standard v4

**02**

**提取实际观测值**

Observation Extractor

根据 Profile、Output Schema、Requirements 提取实际数据

**03**

**检查评判条件**

Requirement Validator

检查金标准、观测值、Aspect 和字段完整性

**04**

**执行质量评判**

Grader Dispatcher

调用指定版本的 Generic / LLM / Custom Grader

**05**

**计算评分与验收**

Scoring & Policy Engine

执行四种评分范式及缺失、违规处理策略

**06**

**持久化评判结果**

Grading Result Store

保存分数、判定、评分明细、依据与版本

**Grading Result Ready**

进入跨 Trial、Case、版本的统计分析

## **3.1 加载冻结协议：Release Loader**

这里是之前方案需要明显简化的地方。

按照第38课的设计，`evalops_set_release` 已经冻结了：

- Invocation Profile。
- Output Schema。
- 字典版本。
- 每个 Membership 对应的金标准 Revision。
- Evaluation Standard 版本。
- Content Digest。

因此，评判时直接加载 ReleaseSnapshot 即可，不需要重新选择和组合多个评测资产版本。

粘贴的文本 (1).txt



正常评测只需要：

```
release_ref:
  set_id: dataagent_core
  version: 3
```

然后通过 `membership_id` 定位当前 Case 对应的 GoldCase。

这也意味着控制平面的实验配置可以进一步简化：正常实验选择已发布的评测集版本，就已经确定了配套的金标准和评估标准。

只有专项 Grader 对比、重新评分等场景，才需要显式指定新的标准版本，并保留独立的评分记录。

## **3.2 提取实际观测值：Observation Extractor**

**这是我认为基于第38课设计，执行平面最需要新增的一个关键抽象。**

金标准已经定义了 `expected.output`，评测集也已经定义了 `output_schema`，但 Agent Runtime 实际产生的是 Trace、Outcome、Tool Result 等原始数据。

中间需要有一个转换过程：

**Expected · 金标准**

Gold v4

```
{
  "result_code": "success",
  "status": "complete"
}
```

**Raw Evidence · 原始证据**

Agent Runtime

```
{
  "response": {
    "code": "success",
    "state": "complete"
  }
}
```

**Observation Extractor**

字段映射与数据提取

Expected Values

**Observed Values**

```
{
  "result_code": "success",
  "status": "complete"
}
```

**Generic Grader**

基于字段 ID 和 comparison_rules 执行比较

这里的 Observation 就是连接 Agent 实际执行结果与评测标准的桥梁。

### **Compass 不同评测对象的 Observation 提取**

| 评测对象           | 原始证据来源                  | 提取的 Observation          |
| -------------- | ----------------------- | ------------------------ |
| 首轮意图分流         | Agent 首轮决策事件            | intent、route、result_code |
| Memory Search  | Memory 调用 Trace         | 召回记忆、排序结果                |
| Agentic Search | Tool Call / Tool Result | 检索结果、搜索次数、执行错误           |
| Final Answer   | Runtime Outcome         | 最终回答、结构化输出               |
| 引用溯源           | 回答及 Evidence Store      | 引用角标、证据映射                |
| 约束遵循           | Trace / Runtime Events  | 工具类型、调用次数、违规事件           |
| 运行效率           | Runtime Telemetry       | Token、Latency、Tool Calls |

第一阶段不需要建设在线字段映射平台。

直接针对不同 Invocation Profile 编写对应的 Extractor，通过代码注册即可。

```
interface ObservationExtractor {
  extract(
    evidence: EvidenceBundle,
    invocation: Invocation
  ): Promise<Observation>;
}
```

例如：

```
const extractors = {
  run_answer: runAnswerExtractor,
  intent_route: intentRouteExtractor,
  memory_search: memorySearchExtractor,
  agentic_search: agenticSearchExtractor,
};
```

这里的 Profile 名称是建议示例，实际应复用 Compass 已有的 Profile Registry。

## **3.3 检查评判条件：Requirement Validator**

Standard v4 已经定义：

```
{
  "requirements": {
    "expected": ["result_code"],
    "observations": ["result_code"]
  }
}
```

所以在真正执行 Grader 之前，需要检查：

| 检查项                | 处理方式                       |
| ------------------ | -------------------------- |
| Expected 字段是否存在    | 根据 Output Schema 读取并校验     |
| Observation 字段是否存在 | 检查实际执行证据                   |
| 字段类型是否正确           | 复用已有 Schema 校验             |
| Aspect 对应证据是否可用    | 检查 Trace、Answer、Artifact 等 |
| 必要证据是否缺失           | 根据 missing policy 处理       |

这一步不需要重新实现复杂的规则引擎。

第38课已经有 JSON Schema、JSON Pointer 和字段类型校验能力，直接复用。

特别注意：**证据缺失不一定意味着 Agent 失败。**

如果 Runtime 已经正常执行，但 Trace 因基础设施原因没有采集完整，应该按照已有的 `unjudged` 策略处理，而不是直接打零分。

# **四、四种评分范式的执行设计**

按照最新的 Standard v4，Compass 的四种评分范式是：

**binary_match**

标准答案匹配

执行字段比较规则，形成二元验收结果。

\\[ S=100\cdot\mathbf{1}(Match) \\]

典型场景：首轮意图分流

**weighted_metrics**

加权指标

计算多个指标，归一化后按权重聚合。

\\[ S=\sum_i w_i s_i \\]

典型场景：多指标质量评估

**rubric**

评分量规

根据等级描述进行分档评分，再计算加权得分。

\\[ S=100\sum_i w_i\frac{l_i}{L_i} \\]

典型场景：Final Answer、Agentic Search

**checklist**

检查清单

逐项验证检查条件，按照验收口径计算结果。

\\[ S=100\frac{\sum_i c_i}{N} \\]

典型场景：约束、功能验收

以上四种评分范式来自 Standard v4；图中的公式是建议采用的执行语义，权重按归一化后的比例计算，具体计算规则还需要在代码契约中明确。

粘贴的文本 (1).txt



## **4.1 评分范式与 Grader 实现必须解耦**

这里依然要坚持之前的一个设计原则：

**Scoring Kind 决定分数怎么算，Grader 决定具体怎么判断。**

| 评分范式             | 确定性代码 | LLM Judge | 业务专用 Grader | 人工评判 |
| ---------------- | ----- | --------- | ----------- | ---- |
| binary_match     | ✓     | ✓         | ✓           | ✓    |
| weighted_metrics | ✓     | ✓         | ✓           | ✓    |
| rubric           | ✓     | ✓         | ✓           | ✓    |
| checklist        | ✓     | ✓         | ✓           | ✓    |

例如：

- `rubric` 可以由 LLM Judge 评分，也可以由人工专家评分。
- `checklist` 可以通过代码检查只读约束，也可以通过 LLM 判断回答是否遗漏必要信息。
- `binary_match` 可以精确匹配字段，也可以进行语义匹配。

因此，不需要为四种评分范式分别建设四套完整的 Grader Engine。

只需要一套统一的评判器执行机制，加上四种确定性的评分计算策略。

## **4.2 评分策略的统一实现**

```
interface ScoringStrategy {
  aggregate(
    items: AtomicGradingResult[],
    scoring: ScoringDefinition
  ): ScoreResult;
}
```

通过 `scoring.kind` 自动路由：

```
const scoringStrategies = {
  binary_match: binaryMatchScoring,
  weighted_metrics: weightedMetricsScoring,
  rubric: rubricScoring,
  checklist: checklistScoring,
};
```

这些策略只负责分数计算，不调用模型，也不读取原始 Trace。

# **五、Grader Registry 应该怎么设计？**

第38课已经定义了：

```
{
  "grader": "generic@1.0.0",
  "evaluation": {
    "mode": "rule",
    "missing_policy": "unjudged"
  }
}
```

因此我建议直接通过 `grader` 字段解析对应实现，而不是增加独立的 Grader Profile 实体。

## **5.1 Compass 第一阶段的 Grader 类型**

| Grader         | 实现方式       | 适用场景             |
| -------------- | ---------- | ---------------- |
| Generic Grader | 通用字段比较器    | 精确匹配、数值比较、枚举判断   |
| LLM Judge      | 模型调用与结构化输出 | Rubric、语义质量评判    |
| Custom Grader  | 注册的业务代码    | SQL 验证、引用校验、复杂指标 |
| Human Grader   | 人工提交结构化评分  | 专家评估、人工复核        |

第一阶段采用代码级 Registry，不需要独立的 Grader 管理页面。

```
const graderRegistry = {
  "generic@1.0.0": genericGrader,
  "rubric_judge@1.0.0": rubricJudge,
  "citation@1.0.0": citationGrader,
};
```

其中 `generic@1.0.0` 沿用现有协议示例，其余为建议的扩展实现名称。

## **5.2 统一 Grader 接口**

```
interface GradingRequest {
  trialId: string;
  membershipId: string;

  invocation: Invocation;
  gold: GoldCaseV4;
  standard: EvaluationStandardV4;

  observation: Observation;
  evidenceRefs: EvidenceRef[];
}

interface Grader {
  evaluate(
    request: GradingRequest
  ): Promise<AtomicGradingResult[]>;
}
```

统一输出原子评判结果：

```
interface AtomicGradingResult {
  itemId: string;

  score?: number;
  maxScore?: number;

  verdict: "pass" | "fail" | "unjudged" | "na";

  reason?: string;
  evidenceRefs: EvidenceRef[];
}
```

之后交给 Scoring Strategy 进行聚合，再由 Policy Engine 形成最终验收结论。

# **六、LLM-as-a-Judge 如何执行 Standard v4？**

对于 `rubric` 类型，Standard v4 已经包含：

- Criterion ID。
- 评价维度名称。
- Description。
- Weight。
- Aspects。
- Levels。
- Not Applicable Policy。

因此没有必要为每一个 Rubric 重新手写一份完整的 Judge Prompt。

建议采用以下机制：

**Gold v4**

Expected Output / Constraints

**Rubric Definition**

Criteria / Levels / Aspects

**Observation**

实际观测结果

**Judge Template**

通用评判指导与输出要求

**Judge Prompt Builder**

动态注入评估标准与必要证据

**LLM Judge**

复用已有 LLM 调用能力

**Structured Output Validation**

Criterion ID / Level / Reason / Evidence References

**Rubric Scoring Strategy**

确定性代码完成等级换算、权重聚合

这里特别需要强调：

**LLM Judge 负责选择评分等级并提供理由，不负责计算最终加权分数。**

例如 Judge 返回：

```
{
  "items": [
    {
      "criterion_id": "reasoning",
      "level_index": 1,
      "reason": "基本合理，但缺少关键证据"
    },
    {
      "criterion_id": "clarity",
      "level_index": 2,
      "reason": "结构清晰，可直接使用"
    }
  ]
}
```

由确定性代码计算最终得分。

## **Standard v4 Rubric 执行示例**

采用文档中的 reasoning、clarity 两个维度及 80 分验收阈值，等级按 0/1/2 计算。

**推理严谨性**

权重 50%

012

**表达清晰度**

权重 50%

012

确定性计算得分

# **75 / 100**

最终验收结果

# **FAIL**

\\[ 1/2\times50+2/2\times50=75 \\]

# **七、Policy Engine：执行已有验收策略**

Standard v4 已经定义了：

```
{
  "policy": {
    "critical_violation": "fail",
    "missing_observation": "unjudged"
  }
}
```

Rubric 中也定义了：

```
{
  "not_applicable": "renormalize"
}
```

这些字段不是普通的说明信息，而是执行引擎必须遵循的策略。

| Policy                        | 执行语义             |
| ----------------------------- | ---------------- |
| critical_violation: fail      | 发现关键违规，最终验收失败    |
| missing_observation: unjudged | 必要证据缺失，标记无法评判    |
| not_applicable: renormalize   | 不适用维度从权重分母中移除    |
| pass_score                    | 根据最终得分判断是否达到验收标准 |

例如三个 Rubric 维度的权重分别为 40%、30%、30%，其中第三个维度不适用。

那么前两个维度需要重新归一化：

\\[ S=\frac{40s_1+30s_2}{70} \\]

而不是把第三个维度直接打零分。

这里建议将 Policy Engine 实现为一组轻量的确定性函数，不需要引入通用规则引擎。

# **八、修正后的核心领域模型**

考虑到第38课已经建立了较完整的资产模型，我建议 Grader Pipeline 只新增三个核心抽象。

**ReleaseSnapshot**

已有 · 冻结质量契约

**Trial Evidence**

Pipeline A · 实际执行证据

**Observation**

运行时提取的标准化实际观测值

**Grading Run**

一次完整评判的执行记录

**Grading Result**

原子评判明细 + 聚合得分 + 验收结论

| 对象               | 是否需要独立持久化 | 说明                          |
| ---------------- | --------- | --------------------------- |
| Observation      | 不一定       | 可以作为 Grading Run 的 JSONB 快照 |
| Grading Run      | 是         | 一次独立评分执行                    |
| Grading Result   | 是         | 保存评分结果                      |
| Grading Plan     | 否         | 内部临时执行结构                    |
| Grading Task     | 复用任务队列    | 不必新增复杂业务实体                  |
| Grader Registry  | 否         | 第一阶段代码注册                    |
| Scoring Strategy | 否         | 代码实现                        |
| Policy Engine    | 否         | 代码实现                        |

这里比之前的方案更加简单。

## **8.1 Observation Schema**

以下为建议新增的执行协议，并非第38课已有 Schema。

```
observation:
  trial_id: trial_001
  method: run_answer
  method_version: 1

  observed:
    output:
      result_code: success
      status: complete

    trajectory: []
    state: {}
    constraints: []

  evidence_refs:
    - runtime://traces/trace_001
    - evidence://outcomes/outcome_001
```

它与 Gold v4 尽量保持对称：

| Gold v4              | Observation          |
| -------------------- | -------------------- |
| expected.output      | observed.output      |
| expected.trajectory  | observed.trajectory  |
| expected.state       | observed.state       |
| expected.constraints | observed.constraints |

这样可以大幅降低 Grader 的实现复杂度。

## **8.2 Grading Run Schema**

```
grading_run:
  id: grading_run_001
  trial_id: trial_001
  membership_id: member_001

  release:
    set_id: dataagent_core
    version: 3
    content_digest: sha256:abc123

  standard:
    standard_id: standard_001
    version: 2

  gold:
    gold_id: gold_001
    expectation_revision: 3

  grader: generic@1.0.0

  evidence_bundle_id: evidence_001
  observation_ref: observation_001

  status: completed

  started_at: "2026-12-20T10:00:00Z"
  finished_at: "2026-12-20T10:00:01Z"
```

这里虽然 ReleaseSnapshot 已经冻结了标准和金标准版本，但在 Grading Run 中保留必要的版本索引，有利于后续查询、重新评分和审计。

## **8.3 Grading Result Schema**

```
grading_result:
  id: grading_result_001
  grading_run_id: grading_run_001
  trial_id: trial_001

  scoring_kind: binary_match

  items:
    - item_id: result_code
      expected: success
      observed: success
      operator: eq
      verdict: pass

    - item_id: status
      expected: complete
      observed: complete
      operator: eq
      verdict: pass

  aggregate:
    score: 100
    max_score: 100
    pass_score: 100
    verdict: pass

  policy_results:
    critical_violation: false
    missing_observation: false

  evidence_refs:
    - evidence://outcomes/outcome_001
```

这是一个包含两项比较规则的扩展示例；原文统一 envelope 示例只配置了 `result_code` 比较规则。

# **九、一个完整的 Grader 执行示例**

以首轮意图分流评测为例，假设已经发布了对应的评测集。

虚构示例 · 确定性答案匹配

**Gold v4**

```
{
  "expected": {
    "output": {
      "intent": "metric_query"
    }
  }
}
```

**Standard v4 核心配置**

```
{
  "scoring": {
    "kind": "binary_match",
    "pass_score": 100
  },
  "comparison_rules": [
    {
      "field": "intent",
      "operator": "eq"
    }
  ]
}
```

**Agent Runtime 实际执行结果**

```
{
  "first_decision": {
    "route": "metric_query"
  }
}
```

**Observation Extractor**

```
{
  "output": {
    "intent": "metric_query"
  }
}
```

**Generic Grader**

metric_query == metric_query

Match

Score

# **100**

Verdict

# **PASS**

整个过程中不需要调用任何 LLM，也不需要人工配置 Grader Workflow。

这才是声明式评测标准带来的工程价值。

# **十、现有 Standard v4 还有哪些执行语义需要补齐？**

这部分是我阅读文档后认为最值得提前解决的问题。

目前的 Schema 已经能够很好地描述评测标准，但从**标准定义走向自动化执行**，还有几个细节需要形成明确的代码契约。

| 待明确的问题                            | 建议解决方式                               |
| --------------------------------- | ------------------------------------ |
| Output Schema 与 Runtime 原始输出如何映射？ | 增加 Profile 对应的 Observation Extractor |
| weighted_metrics 的指标值从哪里获得？       | 由对应 Grader 返回标准化指标结果                 |
| Rubric 的 levels 如何转换成分值？          | 默认按等级索引归一化，明确计算语义                    |
| Checklist 每个 Item 如何执行？           | 由注册 Grader 根据 Item ID 实现对应判断         |
| 关键违规如何识别？                         | 由 Grader 输出结构化 Violation，再执行 Policy  |
| `evaluation.mode` 与 `grader` 的关系  | grader 负责实现路由，mode 用于约束或校验执行方式       |
| 两处 missing policy 如何处理冲突？         | 明确唯一优先级，或在发布时拒绝冲突配置                  |
| 如何支持自动评分与专家评分混合？                  | 允许多个独立 Grading Run，明确最终验收策略          |

尤其是 `weighted_metrics` 和 `checklist`，目前的 Schema 主要定义了指标 ID、名称、权重或检查项，但没有完整声明每个指标或检查项具体如何执行。

粘贴的文本 (1).txt



**我不建议为了补齐这些问题，就立即扩充一套复杂的 Standard v5 DSL。**

更务实的方式是：

- Standard v4 负责声明评测意图和评分结构。
- Grader 实现负责补充具体的执行逻辑。
- Profile Registry 负责 Observation 提取。
- Scoring Strategy 负责分数计算。
- Policy Engine 负责验收判定。

这样既保持 Schema 的通用性，也避免为了实现通用平台而引入过高的工程复杂度。

# **十一、Compass 最终技术选型**

这里还有一个重要修正：之前我建议使用 Python + Pydantic 实现 Grader Engine，但你的第38课文档明确将 EvalOps 管理域放在 `apps/web`，并且已经规划了 TypeScript 协议校验、JSON Pointer 和 Generic Grader 模块。

粘贴的文本 (1).txt



因此，Grader Pipeline 更适合优先沿用现有 TypeScript 技术体系，而不是重新用 Python 实现一遍协议。

| 模块                    | 最终建议                         |
| --------------------- | ---------------------------- |
| EvalOps 所有权           | apps/web                     |
| Gold / Standard 协议    | 复用已有 v4 JSON Schema          |
| Release Loader        | 复用发布快照读取逻辑                   |
| Observation Extractor | TypeScript Profile Registry  |
| Requirement Validator | 复用现有 Schema / JSON Pointer   |
| Generic Grader        | 复用 evalops-generic-grader.ts |
| LLM Judge             | 调用现有 LLM 服务能力                |
| Grader Registry       | TypeScript 代码注册              |
| Scoring Strategy      | 四种确定性评分函数                    |
| Policy Engine         | TypeScript 确定性函数             |
| 异步执行                  | 复用统一任务调度基础设施                 |
| 持久化                   | Web PostgreSQL + JSONB       |
| 人工评判                  | 轻量人工评分页面                     |

如果后续确实需要 Python 专用 Evaluator，可以通过服务接口接入，不需要让整个 Grader Engine 迁移到 Python。

## **建议新增的代码模块**

以下为建议的文件命名，并非现有仓库文件清单。

| 模块                                | 职责                |
| --------------------------------- | ----------------- |
| `evalops-observation.ts`          | Observation 统一类型  |
| `evalops-extractor-registry.ts`   | Profile 对应的证据提取器  |
| `evalops-grader-registry.ts`      | Grader 实现注册与路由    |
| `evalops-grading-engine.ts`       | 统一评判执行入口          |
| `evalops-scoring.ts`              | 四种评分范式计算          |
| `evalops-policy-engine.ts`        | 缺失、违规、验收策略执行      |
| `evalops-llm-judge.ts`            | LLM Judge 调用与结果校验 |
| `server/modules/evalops/grading/` | 异步评判、状态和结果持久化     |

# **十二、最终架构：Compass Grader Pipeline**

**ReleaseSnapshot**

第38课已有能力

Gold v4 / Standard v4

Invocation / Output Schema

**Evidence Store**

Agent Execution Pipeline

Trace / Outcome / Artifact

Reference + Snapshot

**Observation Extractor**

Profile Registry · 原始证据 → 标准化观测值

**Requirement Validator**

Expected / Observation / Aspect / JSON Pointer

## **Grader Engine**

**Grader Dispatcher**

根据 grader\@version 自动路由

Generic Grader

LLM Judge

Custom Grader

Human Grader

**Scoring Strategy**

binary_match

weighted_metrics

rubric

checklist

**Policy Engine**

Pass Score / Critical Violation / Missing / N.A.

## **Grading Result Store**

Score · Verdict · Details · Reason · Evidence

**Analysis Plane**

跨 Trial 统计 · 多维分析 · 版本对比 · 发布决策

共享异步任务队列、Worker、状态管理与异常恢复机制

## **十三、最终设计结论**

我认为结合第38课的协议设计以后，Compass 的 Grader Engine 应该坚持以下架构取舍：

| 设计项       | 最终决策                          |
| --------- | ----------------------------- |
| 评测资产      | 直接复用 ReleaseSnapshot          |
| 金标准       | 严格沿用 Gold v4                  |
| 评估标准      | 严格沿用 Standard v4              |
| 实际观测值     | 新增轻量 Observation 抽象           |
| 证据提取      | Profile 对应的代码级 Extractor      |
| Grader 管理 | 代码级 Registry，不建设独立管理平台        |
| 评分计算      | 四种确定性 Scoring Strategy        |
| 验收策略      | 直接执行 Standard v4 Policy       |
| 评判执行      | 复用统一异步执行基础设施                  |
| 重新评分      | 独立 Grading Run，复用历史 Evidence  |
| 技术实现      | 优先复用 apps/web TypeScript 协议体系 |

需要说明的是，这次修正基于你提供的第38课设计文档，而不是对实际代码仓库的检查。新增的 Observation、Grading Run、Grading Result Schema，以及评分公式和执行语义，都是本次提出的设计建议。

**第38课定义评测协议，第39课实现评测协议的解释执行。**

从这个角度来看，整个 Grader Pipeline 不需要再设计一套新的评测体系。真正需要建设的，就是一个能够消费已有质量契约和实际执行证据，并自动完成质量评判的轻量化执行引擎。
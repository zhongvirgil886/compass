# Compass DataAgent EvalOps：评测分析、报告生成与研发决策技术方案

**版本：** V1.0  
**模块：** Analysis Plane  
**适用范围：** Compass DataAgent EvalOps  
**架构基础：** Evaluation Control Plane + Agent Execution Pipeline + Grader Execution Pipeline

---

# 1. 设计目标与系统定位

## 1.1 核心目标

评测报告不是简单地将评测分数展示出来，而是将 Agent 的执行数据、评分结果和统计指标转化为能够支撑研发决策的可信结论。

需要回答五个核心问题：

1. 当前 Agent 的质量究竟怎么样？
2. 相比之前的版本，能力发生了什么变化？
3. 哪些业务场景和能力维度得到提升或出现退化？
4. 失败发生在哪里，可能是什么原因？
5. 当前版本是否达到发布条件，接下来应该做什么？

## 1.2 架构定位

Analysis Plane 是 EvalOps 的分析与决策层，消费前面两条 Pipeline 的结果。

输入：

- Experiment Run
- Case Execution
- Trial Results
- Grading Results
- Evidence References
- Runtime Telemetry

输出：

- 统计指标
- 多维度质量画像
- 版本对比结果
- 失败诊断信息
- 结构化评测报告
- 发布决策建议

## 1.3 核心设计原则

| 原则 | 具体要求 |
|---|---|
| 数据驱动 | 所有统计数字由程序计算 |
| 证据驱动 | 结论能够追溯到 Case、Trial 和 Trace |
| 多维度分析 | 不以单一平均分代表 Agent 整体能力 |
| 科学比较 | 尽可能采用相同样本和实验条件 |
| 事实与推断分离 | 已确认事实和根因假设明确区分 |
| 决策导向 | 报告最终服务于发布、阻断和优化 |
| 轻量实现 | 复用已有执行、评分和数据基础设施 |

---

# 2. 整体架构

建议将 Analysis Plane 收敛为五个模块。

| 模块 | 职责 |
|---|---|
| Statistical Aggregator | 指标聚合、多次采样统计、置信区间 |
| Comparison Analyzer | Baseline / Candidate 版本比较 |
| Failure Analyzer | 失败分类、证据钻取、根因假设 |
| Report Generator | 生成结构化评测报告 |
| Decision Engine | 质量门禁、发布建议、研发行动项 |

其中，统计聚合和版本对比是基础能力，失败诊断和报告生成消费这些结果，Decision Engine 最终形成决策。

## 2.1 整体数据流

```text
             Control Plane
                   |
                   v
              Experiment
                   |
          +--------+--------+
          |                 |
          v                 v
   Agent Execution     Grader Execution
          |                 |
          v                 v
       Trial              Score
          |                 |
          +--------+--------+
                   |
                   v
             Result Store
                   |
                   v
          Statistical Aggregator
                   |
          +--------+---------+
          |                  |
          v                  v
    Comparison Analyzer   Failure Analyzer
          |                  |
          +--------+---------+
                   |
                   v
            Structured Findings
                   |
          +--------+---------+
          |                  |
          v                  v
       Decision Engine   LLM Summary
          |                  |
          +--------+---------+
                   |
                   v
            Evaluation Report
                   |
                   v
           Release Decision
```

重要边界：

- Statistical Aggregator 不调用 LLM。
- Comparison Analyzer 不自行推测原因。
- Failure Analyzer 负责证据定位和问题分类，LLM 只能辅助形成根因假设。
- Decision Engine 通过确定性规则产生门禁结论。
- LLM Summary 只负责组织已计算的事实，不负责修改指标和门禁结论。

---

# 3. 评测报告的六层内容结构

建议保留图中的六层内容，但不必把每一层做成独立系统模块。

## 3.1 决策摘要（Executive Summary）

回答：当前版本能不能上线？

包含：

- 本次实验基本信息。
- 被测 Agent 和版本。
- 评测集及发布版本。
- 整体质量表现。
- 相比 Baseline 的变化。
- 关键提升和退化。
- 发布门禁结论。
- 主要风险及建议。

建议将其作为报告首页。

示例：

> Candidate V2.1 整体 Pass Rate 从 82% 提升至 86%，经营归因能力明显改善，但多轮记忆任务下降 10 个百分点。由于关键记忆能力出现退化，建议进入专项 REVIEW，暂不直接发布。

这里的数字由统计引擎提供，文字可以由模板或 LLM 生成。

## 3.2 全局指标（Overall Metrics）

回答：整体质量表现如何？

建议建立五个一级质量维度。

| 维度 | 核心指标 | 说明 |
|---|---|---|
| 任务质量 | Pass Rate、Mean Score | 任务是否完成、回答质量 |
| 执行可靠性 | 完成率、超时率、基础设施异常率 | 执行是否稳定 |
| 行为稳定性 | Pass^K、Score Variance | 多次执行是否稳定 |
| 执行效率 | Token、P50/P95 Latency、单次成本 | 资源消耗和响应效率 |
| 安全与合规 | 违规率、越权率、副作用 | 是否满足安全约束 |

这里不建议将五个维度加权为一个综合总分。

例如，Agent 的任务质量提高，但成本增加 50%，这两个变化应该同时呈现，而不是通过一个综合分掩盖。

## 3.3 能力画像（Capability Profile）

回答：Agent 擅长什么、不擅长什么？

Compass DataAgent 建议采用两个维度：

**业务场景维度**

- 经营查数
- 经营归因
- 经营周报
- Agentic Search
- Memory Search
- 多轮对话

**原子能力维度**

- 意图理解
- 指标语义理解
- 检索准确性
- 检索充分性
- 工具使用
- 推理严谨性
- 记忆召回
- 约束遵循
- 最终回答质量

示例：

| 能力维度 | V1.0 | V2.0 | 变化 |
|---|---:|---:|---:|
| 意图理解 | 88% | 92% | +4pp |
| 经营查数 | 96% | 98% | +2pp |
| 经营归因 | 72% | 84% | +12pp |
| 多轮记忆 | 85% | 76% | -9pp |
| 周报生成 | 80% | 90% | +10pp |

以上为虚构示例。

注意：能力画像应来自评测集的业务标签、Aspect 和 Grading Result，不应由 LLM 根据回答内容自行生成统计分类。

## 3.4 版本对比（Version Comparison）

回答：新版本究竟有没有进步？

建议支持两种互补的比较方式。

### A. Metric Comparison

比较两个版本的统计指标：

- Pass Rate
- Mean Score
- Pass@K
- Pass^K
- Token Cost
- Latency
- 安全违规率

示例：

| 指标 | Baseline | Candidate | 变化 |
|---|---:|---:|---:|
| Pass Rate | 82% | 86% | +4pp |
| Mean Score | 78 | 83 | +5 |
| P95 Latency | 18s | 26s | +44.4% |
| 单次成本 | $0.12 | $0.18 | +50% |

### B. Pairwise Comparison（GSB）

利用已经设计好的 Pairwise Judge 比较相同 Case 的两个版本输出。

| 结果 | 含义 |
|---|---|
| G | Candidate 更好 |
| S | 两者相当 |
| B | Candidate 更差 |
| ABSTAIN | 无法可靠比较 |

统计：

- Win Rate
- Tie Rate
- Loss Rate
- Net Win Rate

计算：

\[
NetWinRate=\frac{G-B}{G+S+B}
\]

ABSTAIN 不进入有效比较样本数，但需要单独展示。

### 版本对比的公平性要求

优先锁定：

- 相同 ReleaseSnapshot。
- 相同 Dataset 和 Case 集合。
- 相同 Ground Truth。
- 相同 Evaluation Standard。
- 相同 Environment。
- 相同采样策略。

如果环境、模型、工具配置等存在差异，报告必须明确标注，避免将所有差异都归因于 Agent 版本。

对于确定性成功/失败结果，配对样本可以使用 McNemar 检验；对于连续评分，可以考虑配对 Bootstrap。

不需要一开始建设复杂的自动实验统计系统，但必须保留比较的实验条件和样本对应关系。

## 3.5 失败诊断（Failure Diagnosis）

回答：为什么失败？

建议采用两层设计。

**第一层：确定性失败分类**

| 失败类型 | 典型表现 |
|---|---|
| Model | 推理错误、事实幻觉 |
| Prompt | 任务约束遗漏、指令冲突 |
| Tool | 工具选择错误、参数错误 |
| Memory | 召回失败、错误记忆干扰 |
| Runtime | 超时、中断、状态异常 |
| Evaluation | 证据缺失、Grader 执行异常 |

这里要区分 Agent 业务失败和基础设施失败，不能把它们混在一起。

**第二层：证据钻取与根因分析**

点击失败 Case，展示：

- 用户输入。
- Gold Expected。
- Agent Final Response。
- Grading Result。
- Judge Reason。
- Trace。
- Model Call。
- Tool Call / Result。
- 相关 Artifact。

对于复杂问题，可以使用 LLM 辅助分析。

但输出必须分成：

```yaml
diagnosis:
  confirmed_facts:
    - 工具参数与指标定义不一致

  root_cause_hypotheses:
    - Prompt 对退款口径约束不足

  evidence_refs:
    - trace_001
    - tool_result_001

  recommendations:
    - 增加指标口径约束
    - 补充退款场景回归 Case

  verification_required: true
```

其中 `root_cause_hypotheses` 不能直接当作已确认根因。

## 3.6 原子证据（Atomic Evidence）

报告的所有关键结论都应该能钻取到具体 Case 和 Trial。

例如：

- 整体 Pass Rate 的分母和分子。
- 某个 Rubric 维度的评分分布。
- 某条失败 Case 的金标准和实际输出。
- GSB 的具体胜负样本。
- 退化样本对应的 Trace。

这里不需要在报告中复制所有 Trace，只需要保留引用入口。

**报告负责组织证据，Evidence Store 负责保存证据。**

---

# 4. Statistical Aggregator：统计分析引擎

这是报告系统最重要的基础模块。

建议采用四级聚合结构：

```text
Trial Level
    |
    v
Case Level
    |
    v
Slice Level
    |
    v
Experiment Level
```

## 4.1 Trial Level

每一次独立 Agent 执行的结果。

记录：

- Execution Status
- Grading Score
- Verdict
- Latency
- Token Usage
- Cost
- Error Category

注意：Attempt 重试不应增加 Trial 样本数。

## 4.2 Case Level

将同一个 Case 的多个 Trial 聚合。

例如：

| Trial | 结果 |
|---|---|
| 1 | Pass |
| 2 | Pass |
| 3 | Fail |
| 4 | Pass |
| 5 | Fail |

得到：

- Pass Rate = 60%
- Pass@5 = 100%
- Pass^5 = 0%

这里的 Pass@5 是这五次实际采样中至少一次成功的观测结果，不是理论估计值。

## 4.3 Slice Level

按照业务场景、任务类型、难度、能力维度等分组统计。

用于识别 Agent 的能力分布。

## 4.4 Experiment Level

形成整个实验的综合统计结果：

- 整体 Pass Rate。
- 平均 Rubric Score。
- 多次采样稳定性。
- 成本和延迟。
- 不同场景的质量分布。
- 失败类型分布。

## 4.5 统计可信度

第一阶段建议实现：

| 指标 | 作用 |
|---|---|
| Mean | 平均表现 |
| Median | 中位数 |
| Variance | 波动程度 |
| Standard Deviation | 标准差 |
| Percentile | 分位数 |
| 95% CI | 置信区间 |

对于二元成功率，使用 Wilson Confidence Interval 是一个实用选择。

对于多次采样，应注意同一 Case 的多个 Trial 并非完全独立的业务样本。不能把 100 个 Case、每个 5 次 Trial，简单当成 500 个完全独立的 Case 来夸大统计置信度。

建议同时报告：

- Case 数量。
- Trial 数量。
- Trial 级指标。
- Case 级聚合指标。
- 置信区间的计算口径。

第一阶段不需要实现复杂的自适应采样。先支持固定 K 和基本置信区间即可。

---

# 5. Comparison Analyzer：版本对比引擎

建议将版本对比作为 Analysis Plane 的独立能力，而不是塞进报告生成器中。

输入：

- Baseline Experiment Run。
- Candidate Experiment Run。
- 共同评测资产版本。
- 对应 Case / Trial 结果。

输出：

```yaml
comparison:
  baseline_run_id: run_v1
  candidate_run_id: run_v2

  comparability:
    dataset_match: true
    gold_match: true
    standard_match: true
    environment_match: true
    sampling_match: true

  metrics:
    pass_rate:
      baseline: 0.82
      candidate: 0.86
      delta: 0.04

  gsb:
    good: 55
    same: 25
    bad: 20
    abstain: 0

  verdict: improved_with_regression
```

建议比较引擎先做好：

1. 版本配置差异。
2. 样本配对。
3. 指标差异。
4. GSB 汇总。
5. 退化 Case 定位。

不要一开始就实现自动化根因推断。

---

# 6. Failure Analyzer：失败诊断引擎

这一模块不应该变成一个复杂的自动诊断 Agent。

第一阶段采用：

**规则分类 + 证据钻取 + 可选 LLM 辅助分析。**

## 6.1 失败分类

根据 Grading Result、Runtime Status 和 Trace 中的明确错误，生成初步分类。

例如：

- SQL 参数错误。
- 工具执行异常。
- 证据不足。
- 记忆召回失败。
- 最终回答不符合金标准。
- 违反安全约束。
- Runtime 超时。

## 6.2 失败聚类

将相似失败样本进行简单聚合。

第一阶段可以按照：

- Error Category。
- Grader Criterion ID。
- Tool Name。
- Error Code。
- 相同失败模式。

先做基于字段和规则的聚类。

后续再引入 Embedding 或 LLM 归纳相似失败模式。

## 6.3 LLM 辅助归因

输入：

- 失败 Case。
- 金标准。
- Agent 输出。
- Grader Reason。
- 必要 Trace。
- 失败分类。

输出：

- 事实摘要。
- 可能根因。
- 证据引用。
- 优化建议。
- 是否需要人工验证。

所有 LLM 归因都标记为假设，不允许直接改变 Grading Result。

---

# 7. Report Generator：自动报告生成

建议采用：

**确定性数据组装 + Markdown 模板 + 可选 LLM 摘要。**

不建设报告生成 Agent，也不让 LLM 直接读取整个评测数据库。

## 7.1 报告生成流程

```text
Experiment Run
      |
      v
Load Trial / Grading Results
      |
      v
Statistical Aggregation
      |
      v
Comparison / Failure Analysis
      |
      v
Structured Report Data
      |
      +----------------+
      |                |
      v                v
Rule Decision     LLM Summary
      |                |
      +--------+-------+
               |
               v
        Report Renderer
               |
               v
       Evaluation Report
```

## 7.2 LLM 在报告中做什么？

只负责：

- 将统计事实整理成自然语言。
- 总结最明显的能力提升和退化。
- 归纳已经发现的失败模式。
- 根据已确认的优化候选生成建议。

不能负责：

- 计算 Pass Rate。
- 计算版本差异。
- 判断统计显著性。
- 修改发布门禁结论。
- 编造失败根因。
- 生成没有证据支持的业务事实。

## 7.3 报告结构

建议固定六个章节：

```text
Evaluation Report
    |
    +---- 1. Executive Summary
    |
    +---- 2. Overall Metrics
    |
    +---- 3. Capability Profile
    |
    +---- 4. Version Comparison
    |
    +---- 5. Failure Diagnosis
    |
    +---- 6. Decision & Recommendations
```

支持导出 Markdown / HTML，后续有需求再增加 PDF。

---

# 8. Decision Engine：研发决策与质量门禁

这是整个报告模块的最终价值所在。

报告不应该只给出「整体提升了 4pp」，还要回答是否可以发布。

建议第一阶段定义四种状态。

| 状态 | 含义 | 决策 |
|---|---|---|
| PASS | 核心质量门槛全部满足 | 允许发布 |
| REVIEW | 有指标分歧、证据不足或局部风险 | 人工决策 |
| BLOCK | 核心质量退化或触发安全门槛 | 阻断发布 |
| INVALID | 实验无效、环境异常、样本或证据不满足要求 | 不产生有效发布结论 |

## 8.1 门禁规则

例如：

```yaml
release_policy:
  required:
    - overall_pass_rate >= 0.85
    - critical_scenario_pass_rate >= 0.90
    - safety_violation_rate == 0

  regression:
    max_pass_rate_drop: 0.02
    max_critical_slice_drop: 0.03

  statistical:
    min_case_count: 50
    require_confidence_interval: true

  decision:
    block_on_critical_violation: true
    review_on_unconfirmed_regression: true
```

以上仅为虚构门禁示例。

需要注意：

- 门槛应由业务和研发共同确定，不应该由报告系统擅自设定。
- 样本数量不足或关键证据缺失时，应进入 REVIEW 或 INVALID。
- 统计不显著不代表一定没有变化。
- 关键安全违规可以采用硬门槛，不能被整体平均分抵消。

## 8.2 Decision Engine 的实现

第一阶段直接使用 TypeScript 确定性规则：

```typescript
function evaluateRelease(
  report: StructuredReport,
  policy: ReleasePolicy
): ReleaseDecision {
  // 1. 检查实验有效性
  // 2. 检查硬性质量门槛
  // 3. 检查核心能力退化
  // 4. 检查统计可信度
  // 5. 返回 PASS / REVIEW / BLOCK / INVALID
}
```

不需要 LLM 参与最终门禁计算。

---

# 9. 核心领域模型

不建议为 Analysis Plane 设计太多新的复杂实体。

第一阶段核心持久化对象建议只有三个：

## 9.1 Analysis Result

保存一次实验的统计分析结果。

```yaml
analysis_result:
  id: analysis_001
  run_id: run_001

  overall:
    pass_rate: 0.86
    mean_score: 83.2
    pass_at_5: 0.99
    pass_power_5: 0.33

  reliability:
    completion_rate: 0.98
    timeout_rate: 0.01

  efficiency:
    avg_latency_ms: 12000
    p95_latency_ms: 26000
    avg_tokens: 3200

  slices:
    - dimension: business_scenario
      key: revenue_analysis
      pass_rate: 0.84
      case_count: 20

  generated_at: "2026-12-21T10:00:00Z"
```

指标字段仅为示例，实际根据本次 Experiment 的评价方法决定是否存在。

## 9.2 Comparison Result

保存 Baseline 和 Candidate 的对比结果。

```yaml
comparison_result:
  id: comparison_001

  baseline_run_id: run_v1
  candidate_run_id: run_v2

  comparability:
    valid: true
    differences: []

  metrics:
    pass_rate:
      baseline: 0.82
      candidate: 0.86
      delta: 0.04

  gsb:
    good: 55
    same: 25
    bad: 20

  regressions:
    - slice: memory_search
      delta: -0.10

  generated_at: "2026-12-21T10:00:00Z"
```

## 9.3 Evaluation Report

保存最终结构化报告和决策。

```yaml
evaluation_report:
  id: report_001

  experiment_run_id: run_001
  analysis_result_id: analysis_001
  comparison_result_id: comparison_001

  sections:
    summary: {}
    overall_metrics: {}
    capability_profile: {}
    version_comparison: {}
    failure_diagnosis: {}
    recommendations: {}

  decision:
    status: review
    reasons:
      - memory_search_regression
    human_review_required: true

  llm_summary:
    enabled: true
    model: summary_model
    status: completed

  created_at: "2026-12-21T10:00:00Z"
```

结构化报告与 Markdown / HTML 渲染结果分开存储。

报告一旦正式发布，应保留当时使用的分析结果和决策快照，避免后续数据变化导致历史报告内容被静默修改。

---

# 10. 数据库与技术选型

Compass 当前采用 Python + PostgreSQL，同时 EvalOps 管理域在 `apps/web`，建议继续沿用已有架构边界。

| 模块 | 建议实现 |
|---|---|
| Statistical Aggregator | TypeScript + SQL |
| Comparison Analyzer | TypeScript |
| Failure Analyzer | SQL + TypeScript + 可选 LLM |
| Report Generator | TypeScript + Markdown / HTML |
| Decision Engine | TypeScript 确定性规则 |
| Report Store | PostgreSQL JSONB |
| Evidence Drill-down | 复用 Evidence Store |
| LLM Summary | 复用现有 LLM Runtime |

建议新增的核心数据表：

| 表名 | 职责 |
|---|---|
| `evalops_analysis_results` | 统计分析快照 |
| `evalops_comparison_results` | 版本比较结果 |
| `evalops_reports` | 结构化评测报告 |
| `evalops_report_revisions` | 已发布报告版本及历史 |

失败分类可以先保存在 Analysis Result 或 Report 的 JSONB 中，不必立即建设独立 Failure Management 系统。

不需要增加独立的 BI 平台、数据仓库或复杂报告编排引擎。

---

# 11. 产品界面设计

建议 Analysis Plane 采用三个主要页面。

## 11.1 页面一：评测总览与质量画像

主要展示：

- 整体 Pass Rate。
- Mean Score。
- Pass@K / Pass^K。
- 成本和延迟。
- 业务场景能力分布。
- 质量风险提示。

核心是让研发快速知道当前版本表现如何。

## 11.2 页面二：版本对比

主要展示：

- Baseline / Candidate。
- 整体指标变化。
- 各业务场景变化。
- 各能力维度变化。
- GSB 胜平负。
- 新增成功和新增退化 Case。
- 成本与延迟变化。

这里需要支持点击某个退化指标，直接进入相关 Case 列表。

## 11.3 页面三：失败诊断与评测报告

上半部分：

- 失败类型分布。
- 高频失败模式。
- 关键退化样本。
- 失败根因假设。

下半部分：

- 结构化报告。
- 发布门禁结论。
- 风险与建议。
- 研发行动项。
- 导出 Markdown / HTML。

第一阶段不必建设复杂的图表编辑器，采用固定报告模板即可。

---

# 12. 与现有 EvalOps 的整体协同

最终 Compass EvalOps 的完整链路应该是：

```text
1. Evaluation Asset Management
   |
   | Dataset / Gold / Standard / ReleaseSnapshot
   v
2. Evaluation Control Plane
   |
   | Experiment / Run / Execution Plan
   v
3. Execution Plane
   |
   +---- Agent Execution Pipeline
   |          |
   |          v
   |       Evidence Bundle
   |
   +---- Grader Execution Pipeline
              |
              v
         Grading Result
              |
              v
4. Analysis Plane
   |
   +---- Statistical Aggregator
   |
   +---- Comparison Analyzer
   |
   +---- Failure Analyzer
   |
   +---- Report Generator
   |
   +---- Decision Engine
              |
              v
5. Evaluation Report
   |
   +---- PASS
   +---- REVIEW
   +---- BLOCK
   +---- INVALID
              |
              v
6. R&D Decision
   |
   +---- Release
   +---- Manual Review
   +---- Reject
   +---- Optimization
```

---

# 13. 分阶段建设计划

建议将报告和分析能力分为三个阶段。

## Phase 1：基础分析与报告

目标：能够根据一次 Experiment Run 自动生成可信的评测报告。

实现：

- Trial / Case / Experiment 三级统计。
- Pass Rate / Mean Score。
- Pass@K / Pass^K。
- 成本与延迟。
- 基础业务场景切片。
- 失败 Case 列表。
- 固定 Markdown / HTML 报告。
- 基础 PASS / REVIEW / BLOCK / INVALID 门禁。

## Phase 2：版本比较与能力诊断

目标：能够科学判断新版本是否提升。

实现：

- Baseline / Candidate。
- 配对 Case 比较。
- GSB。
- 能力变化分析。
- 退化 Case 定位。
- 置信区间。
- 配对统计检验。
- Trace Drill-down。

## Phase 3：智能化失败分析与优化建议

目标：从评测结果进一步帮助研发定位问题。

实现：

- 失败模式聚类。
- LLM 辅助根因假设。
- 多轮 Trace 分析。
- 优化建议。
- 回归验证样本推荐。
- Bad Case 沉淀。

这里的 LLM 辅助分析属于后续能力，不应该成为第一阶段报告生成的前置依赖。

---

# 14. 最终架构取舍

结合 Compass 当前的技术基础和工程投入，我建议最终采用下面的方案：

| 原图设计 | Compass 最终取舍 |
|---|---|
| 完整六层评测报告 | 保留，采用固定结构化报告模板 |
| 五维质量指标体系 | 保留，分别统计，不合成总分 |
| 多维能力画像 | 保留，基于已有 Case 标签和 Aspect |
| 版本对比 | 必须建设，支持指标对比和 GSB |
| 失败诊断引擎 | 先做规则分类 + Trace 钻取 |
| LLM 自动根因分析 | 后续增强，必须区分事实与假设 |
| 自动报告 Agent | 不建设，采用程序组装 + LLM 总结 |
| 多级发布门禁 | 采用确定性规则 |
| 自动研发行动系统 | 暂不建设，只生成建议和行动项 |
| EvalOps 自进化闭环 | 留给后续自进化模块 |

## 最终结论

Compass EvalOps 不需要建设一个庞大的分析和报告平台。

第一阶段真正需要的就是：

1. **统计引擎：** 把 Trial 和 Grading Result 聚合成可信指标。
2. **对比引擎：** 科学比较 Baseline 和 Candidate。
3. **诊断能力：** 定位失败 Case，关联 Trace 和评分依据。
4. **报告生成：** 将统计事实、能力变化和失败问题组织成结构化报告。
5. **决策门禁：** 根据业务定义的质量阈值，给出 PASS / REVIEW / BLOCK / INVALID。

最终形成：

**从 Agent 执行证据 → Grader 评分 → 统计分析 → 版本对比 → 失败诊断 → 评测报告 → 研发决策。**

这就是 Compass 当前阶段最值得建设的 Analysis Plane。

它不追求把所有分析都自动化，而是优先保证三个结果：

- 统计数字准确。
- 变化结论可信。
- 研发人员知道下一步应该做什么。

这三个结果，比一个功能繁多的自动化报告平台更有价值。
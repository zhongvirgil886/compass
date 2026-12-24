# Compass DataAgent EvalOps：Agent Execution Pipeline 技术方案

**版本：** V1.1  
**模块：** Execution Plane / Agent Execution  
**技术栈：** Python、PostgreSQL、现有 Compass Agent Runtime、OpenTelemetry、对象存储

---

# 1. 设计目标与架构定位

## 1.1 核心目标

Agent Execution Pipeline 是 Compass EvalOps 执行平面的核心模块。

它负责将控制平面提交的评测运行计划，转换为实际的 Agent 执行任务，调用已有 Agent Runtime，采集执行过程和最终结果，形成标准化的评测证据，并交给 Grader Engine。

核心目标：

1. 支持不同评测集、不同 Case 和不同采样策略的统一执行。
2. 复用现有 Compass Agent Runtime，不重复实现 Agent 执行引擎。
3. 支持单次执行、多次采样、并发执行和复杂多轮任务。
4. 保证每次 Trial 有独立的执行身份和结果记录。
5. 复用 Runtime 的 Trace、Session 和运行状态管理。
6. 形成完整、可追溯、可重复评判的 Evidence Bundle。
7. 严格区分 Agent 业务失败、基础设施失败和 Grader 失败。

## 1.2 核心设计原则

| 原则 | 具体要求 |
|---|---|
| Runtime Reuse | 直接调用已有 Agent Runtime |
| Lightweight Execution | 不重复建设 Session、Memory、Tool 管理 |
| Pre-provisioned Environment | 使用提前准备好的测试环境和专用账号 |
| Trial Isolation | 每次采样具有独立 Trial ID 和 Session |
| Evidence First | 执行过程必须形成可追溯的评测证据 |
| Run Once, Grade Many | 执行证据与评分过程独立 |
| Reference + Snapshot | 原始数据以引用为主，关键评测证据固化副本 |
| Failure Separation | 业务失败与基础设施失败严格区分 |

## 1.3 系统边界

### EvalOps Execution Plane 负责

- 接收 Experiment Run 和 Execution Plan。
- 生成和管理 Trial。
- 分发执行任务。
- 调用 Agent Runtime。
- 关联 Runtime Run、Session 和 Trace。
- 获取最终响应和实际执行结果。
- 固化必要的评测证据。
- 将 Evidence 交给 Grader Engine。

### Compass Agent Runtime 负责

- Agent 推理和执行循环。
- Session 生命周期。
- Memory 读取和写入。
- Model 调用。
- Tool Dispatcher。
- Agent 内部状态管理。
- 原生 OpenTelemetry Trace。
- Runtime Run 和执行状态持久化。

### 其他系统负责

- 测试环境部署和维护：研发及测试环境管理。
- 测试账号和权限：提前准备的测试环境。
- 业务数据初始化：人工、SQL 或离线脚本。
- Grader 评判：Grader Engine。
- 统计分析：Analysis Engine。

**EvalOps 不承担通用测试环境管理、测试账号创建、业务数据初始化和 Agent Runtime 重建设工作。**

---

# 2. 整体架构

## 2.1 执行 Pipeline

```text
Control Plane
     |
     | Experiment Run / Execution Plan
     v
Execution Orchestrator
     |
     | Case × Trial
     v
Task Queue
     |
     v
Agent Execution Worker
     |
     +-------------------------+
     |                         |
     v                         v
Trial Manager            Agent Adapter
     |                         |
     v                         v
Trial Metadata          Compass Agent Runtime
                               |
                   +-----------+-----------+
                   |           |           |
                   v           v           v
                 Model        Tools       Memory
                   |
                   v
              Runtime Trace
                   |
                   v
          Trace / Outcome Collector
                   |
          +--------+---------+
          |                  |
          v                  v
     Runtime Reference   Evidence Snapshot
          |                  |
          +--------+---------+
                   |
                   v
             Evidence Store
                   |
                   v
             Grader Queue
                   |
                   v
              Grader Engine
                   |
                   v
              Analysis Engine
```

## 2.2 核心执行流程

| 阶段 | 模块 | 主要工作 |
|---|---|---|
| 01 | Run Intake | 接收评测运行请求 |
| 02 | Task Expansion | 将 Case 展开为 Trial |
| 03 | Task Scheduling | 任务入队、分发和调度 |
| 04 | Trial Initialization | 创建 Trial 和独立运行身份 |
| 05 | Agent Execution | 调用已有 Agent Runtime |
| 06 | Trace Collection | 关联 Runtime Trace |
| 07 | Outcome Collection | 获取最终回答和执行状态 |
| 08 | Evidence Persistence | 固化关键证据并保存引用 |
| 09 | Grader Handoff | 提交 Evidence 供独立评分 |

---

# 3. 评测执行的核心领域模型

建议将执行领域收敛为以下六个主要对象：

1. Case Execution
2. Trial
3. Attempt
4. Runtime Run
5. Evidence Bundle
6. Grader Task（与执行平面解耦，仅通过接口关联）

## 3.1 Case Execution

定义：某次 Experiment Run 中，一条 Case 的整体执行记录。

例如：

Experiment Run 执行 100 条 Case，每条 Case 执行 5 次，那么会产生 100 个 Case Execution。

```yaml
case_execution:
  id: case_exec_001

  run_id: run_001
  case_id: gmv_01

  trial_policy:
    type: fixed_k
    k: 5

  status: running

  trial_summary:
    total: 5
    completed: 3
    failed: 0
    pending: 2
```

Case Execution 负责汇总该 Case 的采样执行状态，不直接承担 Agent 执行。

## 3.2 Trial

定义：一次独立的 Agent 采样执行，是 EvalOps 最重要的执行单元。

每个 Trial 都对应一次独立 Agent Runtime Run。

```yaml
trial:
  id: trial_001

  run_id: run_001
  case_execution_id: case_exec_001
  case_id: gmv_01

  trial_index: 1

  target:
    agent_id: compass_dataagent
    agent_version: v2.1

  environment:
    environment_id: compass_test

  runtime:
    runtime_run_id: runtime_001
    session_id: session_001

  execution:
    status: completed
    attempt_count: 1

  evidence:
    evidence_bundle_id: evidence_001

  created_at: "2026-12-20T10:00:00Z"
  started_at: "2026-12-20T10:00:01Z"
  finished_at: "2026-12-20T10:00:12Z"
```

核心约束：

- 每次独立采样创建新的 Trial。
- 每个 Trial 使用独立 Session。
- 每个 Trial 记录自己的 Runtime Run ID。
- 每个 Trial 关联一份最终 Evidence Bundle。
- Trial 的执行状态和 Grader 的评分状态分开管理。

## 3.3 Attempt

定义：同一个 Trial 在发生基础设施异常时的一次技术执行尝试。

```yaml
attempt:
  id: attempt_001
  trial_id: trial_001

  attempt_number: 1

  status: completed

  failure:
    category: null
    reason: null

  worker_id: eval_worker_01

  started_at: "2026-12-20T10:00:01Z"
  finished_at: "2026-12-20T10:00:12Z"
```

Trial 和 Attempt 必须分离。

例如：

```text
Trial 1
  ├── Attempt 1: Network Error
  └── Attempt 2: Completed
```

这是一次 Trial 的技术恢复，不是两次 Agent 采样。

基础设施重试不能额外增加 Pass@K 的采样数量，也不能把第一次未完成的尝试当成 Agent 业务失败。

## 3.4 Runtime Run

定义：Compass Agent Runtime 内部的一次实际运行记录。

EvalOps 不重新定义 Runtime Run，而是保存关联标识：

- runtime_run_id
- session_id
- trace_id
- runtime_status
- runtime_started_at
- runtime_finished_at

Runtime Run 是 Agent Runtime 的权威运行记录。

## 3.5 Evidence Bundle

定义：一份 Trial 完成后形成的标准化评测证据清单。

它把 Runtime、Trace、Outcome、Artifact 和必要的业务状态证据关联起来。

```yaml
evidence_bundle:
  id: evidence_001
  trial_id: trial_001

  runtime:
    run_id: runtime_001
    session_id: session_001

  trace:
    provider: opentelemetry
    trace_id: trace_001
    source_ref: runtime://traces/trace_001
    snapshot_ref: null

  outcome:
    execution_status: completed
    final_response_ref: evidence://outcomes/001
    content_hash: sha256:abc123

  artifacts:
    - artifact_id: artifact_001
      uri: s3://compass/eval/artifacts/001
      content_hash: sha256:def456

  evidence_status: ready
```

Evidence Bundle 不是把所有数据复制成一个大文件，而是维护一份证据清单。

---

# 4. 测试环境与运行上下文

## 4.1 环境准备策略

Compass 采用预配置测试环境模式。

环境准备属于离线研发和测试工作，不属于 EvalOps 在线执行 Pipeline。

推荐方式：

- 部署一套独立的 Compass Test Environment。
- 准备固定的测试 Tenant 和专用 User。
- 提前分配必要的角色与权限。
- 提前准备测试数据库及业务数据。
- 如果需要特殊 Memory 或其他初始状态，通过现有工具或人工提前准备。
- 完成环境验证后，直接用于评测。

如果使用生产环境，必须使用经过授权的专用评测账号，并明确数据访问边界和操作权限。

## 4.2 不建设通用 Fixture Preparation 平台

第一阶段不实现：

- 自动创建测试账号。
- 自动分配角色。
- 自动创建订单和商品。
- 自动初始化 Memory。
- 自动恢复数据库快照。
- Case 前置条件自动编排。
- Environment Profile 在线管理系统。

这些工作通过环境准备、SQL、脚本或人工方式完成。

评测集与对应测试环境的关系，由研发配置和部署约定维护，不要求 EvalOps 在线管理。

## 4.3 Trial 的运行上下文

Trial 初始化时，只需要完成必要的运行参数传递：

```yaml
trial_context:
  trial_id: trial_001
  case_id: gmv_01

  identity:
    tenant_id: eval_tenant
    user_id: eval_user

  session:
    session_id: session_001

  input:
    message: "2026-11 已支付扣退款 GMV 是多少？"

  runtime:
    agent_id: compass_dataagent
    agent_version: v2.1
```

这里的 Context 只是调用参数和运行关联信息，不是第二套 Agent Context Manager。

Session、Memory、对话历史、Tool 状态均由 Agent Runtime 管理。

---

# 5. Agent Runtime 接入与执行

## 5.1 统一 Agent Execution Adapter

建立一个轻量的 Adapter，统一不同 Agent 服务的调用协议。

```python
class AgentExecutionAdapter:

    async def execute(
        self,
        request: TrialExecutionRequest
    ) -> AgentExecutionResponse:
        ...
```

输入：

- Trial ID
- Case Input
- Agent Endpoint
- User / Tenant Identity
- Session ID
- Runtime Configuration

输出：

- Runtime Run ID
- Session ID
- Trace ID
- Final Response
- Runtime Status
- Error Information

对于 Compass 内部 Agent，优先使用现有 Runtime API 或内部调用接口。

对于独立部署的 Agent，可以通过 HTTP / SSE 等 Adapter 接入。

## 5.2 Runtime 调用约束

每次 Trial 必须：

1. 生成独立的 Trial ID。
2. 创建或指定独立 Session ID。
3. 将 Trial ID、Run ID 作为关联信息传递给 Runtime。
4. 获取 Runtime Run ID。
5. 等待执行结束或接收完成事件。
6. 获取最终回答和运行状态。

不能把 EvalOps 的 Trial ID 直接等同于 Runtime Run ID。

---

# 6. Trace 采集与管理

## 6.1 设计原则

Compass Agent Runtime 已经具备 OpenTelemetry Trace 能力。

因此 EvalOps 不重复实现一套 Trace Collector，也不重复建设 Observability 系统。

采用：

**Runtime 负责 Trace 生成和原始持久化，EvalOps 负责 Trace 关联、查询、索引和关键证据固化。**

## 6.2 Trace 关联

执行开始时，为每次 Trial 建立关联关系：

```text
Experiment Run ID
      |
      v
Case Execution ID
      |
      v
Trial ID
      |
      v
Runtime Run ID
      |
      v
Trace ID
```

建议将以下信息注入 Runtime 的 Trace Attributes：

```yaml
attributes:
  eval.experiment_run_id: run_001
  eval.case_execution_id: case_exec_001
  eval.trial_id: trial_001
  agent.runtime_run_id: runtime_001
```

这样可以直接通过 Trace ID 或 Trial ID 检索完整执行轨迹。

## 6.3 Trace 处理方式

| Trace 内容 | 处理方式 |
|---|---|
| 原始 Span | 复用 Runtime / OTel 存储 |
| Trace ID | EvalOps 保存 |
| Runtime Run ID | EvalOps 保存 |
| Span 数量 | 可保存统计摘要 |
| Model Call | 原始引用，必要时提取关键字段 |
| Tool Call | 原始引用，必要时提取关键字段 |
| Tool Result | 按需固化评测所需证据 |
| 错误信息 | 保存关键摘要 |
| Token / Latency | 保存统计元数据 |

不需要把完整 Trace 再复制到 EvalOps 的 PostgreSQL 中。

## 6.4 Trace 可用性保障

需要确保：

- Runtime Trace 在评测要求的保留周期内可查询。
- EvalOps 有权限查询对应 Trace。
- Trace ID 与 Trial ID 映射可靠。
- 原始 Trace 删除或过期前，关键评测证据已经固化。

---

# 7. Outcome 与 Artifact 采集

## 7.1 Outcome

Outcome 是一次 Trial 的最终执行结果，不等同于 Grader Score。

主要包括：

- Agent 最终回答。
- Runtime 执行状态。
- 运行错误信息。
- 需要时从业务系统获取的真实终态。
- 必要的结构化执行结果。

Agent 最终回答建议由 EvalOps 固化副本，作为后续评分的直接输入。

Runtime Run ID 和 Session ID 保留引用。

## 7.2 业务终态

对于具有业务副作用的 Case，例如取消订单：

Agent 的回答：

```json
{
  "final_response": "订单 A 已取消",
  "runtime_status": "completed"
}
```

并不能证明订单真的已经取消。

如果该 Case 的评价需要验证真实业务状态，应该通过只读业务 API 查询，并将查询结果固化为证据。

EvalOps 不承担业务数据库管理职责。

## 7.3 Artifact

Artifact 包括：

- SQL 查询结果。
- Tool 输出。
- 导出文件。
- 生成报告。
- 必要的结构化数据。
- 其他需要后续评分的执行产物。

处理原则：

- 大文件保留原存储地址。
- 关键评测证据保存不可变副本。
- 保存 URI、Content Hash、类型和来源。
- 避免将大对象直接写入 PostgreSQL。

---

# 8. Evidence Bundle 与存储架构

## 8.1 证据清单模式

Evidence Bundle 负责统一关联：

```text
Evidence Bundle
    |
    +---- Trial Metadata
    |
    +---- Runtime Run Reference
    |
    +---- Trace Reference
    |
    +---- Final Response Snapshot
    |
    +---- Outcome Snapshot
    |
    +---- Artifact References
    |
    +---- Business State Snapshot (Optional)
```

其中：

- Runtime Run / Trace 主要通过引用复用。
- Final Response / 必要 Outcome 采用固化副本。
- Artifact 根据大小和是否需要长期评判决定引用或复制。
- Business State 只在评测需要时采集。

## 8.2 Reference 与 Snapshot

| 类型 | 含义 | 使用场景 |
|---|---|---|
| Reference | 指向原始系统数据 | Trace、Runtime Run、Session |
| Snapshot | 保存当时的数据内容 | Final Response、关键业务状态 |
| Artifact Reference | 指向文件或对象存储 | SQL 结果、导出文件 |

关键证据建议附带：

- Source ID
- Captured At
- Content Hash
- Storage URI
- Schema Version

这样可以保证重新评分时使用的是原始执行时的证据，而不是后来发生变化的数据。

## 8.3 存储技术选型

| 数据 | 存储 |
|---|---|
| Trial / Attempt 元数据 | PostgreSQL |
| Runtime / Trace ID | PostgreSQL |
| Evidence Manifest | PostgreSQL |
| Final Response Snapshot | PostgreSQL JSONB 或对象存储 |
| 完整 Trace | Runtime 原有存储 |
| 大型 Artifact | S3 兼容对象存储 |
| 业务状态快照 | PostgreSQL / 对象存储 |

---

# 9. 执行状态与异常处理

## 9.1 Trial 状态

```text
Pending
   |
   v
Preparing
   |
   v
Running
   |
   +---- Completed
   |
   +---- Infrastructure Failed
   |
   +---- Cancelled
```

Completed 仅代表执行流程结束，不代表 Agent 质量合格。

## 9.2 三类失败

| 类型 | 示例 | 处理 |
|---|---|---|
| Agent Outcome Failure | SQL 错误、回答错误、任务未完成 | 保留结果，交给 Grader |
| Infrastructure Failure | 网络异常、Worker 崩溃 | Attempt 有界重试 |
| Evidence Collection Failure | Trace 查询失败、关键结果持久化失败 | 独立恢复或标记证据不完整 |

Grader Failure 由独立评分任务管理，不改变已经完成的 Trial 执行记录。

## 9.3 可靠性机制

建议使用：

- PostgreSQL Task Queue。
- `FOR UPDATE SKIP LOCKED`。
- Lease + Heartbeat。
- Fencing Token。
- 幂等任务提交。
- 有界重试。
- 任务取消信号。
- SSE 进度通知。

第一阶段不必引入复杂分布式工作流平台。

---

# 10. Grader Handoff：执行与评分解耦

Trial 完成并且 Evidence Bundle 达到可评分条件后，发送评分任务。

```yaml
grader_task:
  id: grader_task_001

  trial_id: trial_001
  evidence_bundle_id: evidence_001

  grader_profile:
    id: core_grader
    version: v1.0

  status: pending
```

一个 Trial 可以关联多个独立评分任务。

例如：

```text
Trial
  |
  v
Evidence Bundle
  |
  +---- Code Grader
  |
  +---- State Grader
  |
  +---- Trace Grader
  |
  +---- LLM Judge
  |
  +---- Human Review
```

重新评分时复用已有 Evidence，不重新执行 Agent。

评分结果单独保存，关联 Trial、Evidence Bundle 和 Grader 版本。

---

# 11. 数据库核心表设计

建议 PostgreSQL 第一阶段至少包含以下表：

| 表名 | 主要用途 |
|---|---|
| case_executions | Case 在一次 Run 中的执行汇总 |
| trials | 独立 Agent 采样记录 |
| trial_attempts | 技术执行尝试 |
| runtime_run_refs | Runtime Run / Session / Trace 关联 |
| evidence_bundles | Evidence Manifest |
| evidence_artifacts | Artifact 引用与校验信息 |
| trial_outcomes | Final Response 和 Outcome 快照 |
| execution_task_events | 任务状态变化记录 |

Trace 原始数据不在这些表中重复存储。

建议为以下字段建立索引：

- run_id
- case_id
- trial_id
- runtime_run_id
- trace_id
- status
- created_at

对于大量 Trial，可以根据运行规模考虑按时间或 Run 分区。

---

# 12. 核心接口设计

## 12.1 Agent Adapter

```python
async def execute_trial(
    request: TrialExecutionRequest
) -> AgentExecutionResponse:
    ...
```

## 12.2 Runtime Event 接收

```python
async def on_runtime_event(
    event: RuntimeEvent
) -> None:
    ...
```

用于接收 Runtime 完成、异常和关键执行事件。

## 12.3 Trace 查询

```python
async def resolve_trace(
    runtime_run_id: str,
    trace_id: str
) -> TraceReference:
    ...
```

这里主要返回引用和必要摘要，不要求下载完整 Trace。

## 12.4 Evidence 固化

```python
async def persist_evidence(
    trial_id: str,
    outcome: AgentExecutionResponse,
    trace_ref: TraceReference,
    artifacts: list
) -> EvidenceBundle:
    ...
```

## 12.5 Grader Handoff

```python
async def submit_grading(
    evidence_bundle_id: str,
    grader_profile_id: str,
    grader_version: str
) -> GraderTask:
    ...
```

---

# 13. 非功能性要求

| 维度 | 要求 |
|---|---|
| 独立性 | Trial 之间具有独立执行身份和 Session |
| 幂等性 | 技术重试不产生重复采样 |
| 可追溯 | 每次 Trial 可关联 Runtime Run 和 Trace |
| 可评判 | 关键评分证据必须持久化 |
| 可恢复 | Worker 故障不会无记录地丢失任务 |
| 可扩展 | 支持不同 Agent Adapter |
| 可观测 | 执行状态、错误、耗时、Token 可查询 |
| 安全性 | 账号、凭据、业务数据遵循环境权限边界 |
| 数据治理 | 敏感 Trace 和回答按既定保留及脱敏策略管理 |

---

# 14. 分阶段落地

## Phase 1：核心执行 Pipeline

必须实现：

- Case × Trial 任务生成。
- Trial / Attempt 数据模型。
- PostgreSQL 任务队列。
- Agent Runtime Adapter。
- 独立 Session。
- Runtime Run / Trace ID 关联。
- Final Response 持久化。
- Evidence Manifest。
- Grader Handoff。

这一阶段不建设自动化环境准备平台，不重复建设 Trace 系统。

## Phase 2：执行可靠性与证据增强

增加：

- Lease / Heartbeat。
- Fencing Token。
- 基础设施异常恢复。
- Trace 关键内容提取。
- Outcome / Artifact 证据固化。
- 业务终态查询适配。
- 多 Agent Adapter。

## Phase 3：高级执行能力

增加：

- 长时间任务恢复。
- 特殊 Case 的数据准备 Hook。
- 更丰富的 Agent 事件采集。
- 复杂多阶段任务支持。
- 大规模评测的动态资源调度。

---

# 15. 最终架构决策

Compass DataAgent EvalOps 的 Agent Execution Pipeline 最终收敛为：

```text
Experiment Run
      |
      v
Case Execution
      |
      v
Trial Generation
      |
      v
Task Queue / Scheduler
      |
      v
Trial Worker
      |
      v
Agent Runtime Adapter
      |
      v
Existing Compass Agent Runtime
      |
      +----------------+
      |                |
      v                v
   Runtime Trace    Final Outcome
      |                |
      +-------+--------+
              |
              v
       Evidence Collection
              |
              v
       Evidence Manifest
              |
              v
        Evidence Store
              |
              v
         Grader Engine
              |
              v
        Analysis Engine
```

最终坚持五个设计决策：

1. **不重复实现 Agent Runtime**：直接复用 Compass 已有执行能力。
2. **不建设环境准备平台**：测试环境、账号、权限和数据提前准备。
3. **Trial 是核心执行单元**：Attempt 只用于技术执行恢复。
4. **Runtime Trace 以引用为主**：EvalOps 固化必要的评测证据，不重复建设 Observability。
5. **执行证据与评分彻底解耦**：Evidence Bundle 是 Agent Execution Pipeline 的最终交付物。

**最终目标：任何一条评测 Case，都能够被可靠地转换为一次或多次独立 Agent Trial，调用真实 Agent Runtime，完整关联执行轨迹，并产出可追溯、可复用、可重复评判的 Evidence Bundle。**
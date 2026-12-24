# Compass DataAgent EvalOps：Evaluation Control Plane 设计方案

**版本：** V1.0  
**设计范围：** 评测控制平面（Evaluation Control Plane）  
**适用系统：** Compass DataAgent EvalOps

---

# 1. 设计目标与系统定位

## 1.1 核心目标

Evaluation Control Plane 是整个 EvalOps 系统的实验控制中枢，负责将已有的评测资产和运行资源组织起来，形成可执行、可管理、可追踪、可比较的评测实验。

它不直接承担 Agent 任务执行和评分，而是负责：

1. 定义评测实验。
2. 绑定评测资产及其版本。
3. 管理 Agent 评测环境。
4. 生成执行计划并发起评测运行。
5. 管理实验运行生命周期。
6. 跟踪执行进度及运行状态。
7. 关联评测结果、报告和历史实验。

## 1.2 核心设计原则

| 原则 | 设计要求 |
|---|---|
| 资产复用 | 复用已有 Dataset、Ground Truth、Criteria、Grader，不重复建设 |
| 配置驱动 | 通过实验配置描述评测意图 |
| 版本锁定 | 实验运行时锁定所有依赖资产版本 |
| 环境独立 | 环境注册、连接配置与实验定义分离 |
| 执行自治 | 并发、Worker、队列、重试由执行平面内部管理 |
| 生命周期管理 | Experiment 与 Experiment Run 分离 |
| 证据可追溯 | 每次运行都能关联完整配置、执行记录和结果 |
| 轻量化 | 不向普通用户暴露底层调度和基础设施参数 |

## 1.3 控制平面的职责边界

| 系统层 | 主要职责 |
|---|---|
| Control Plane | 实验定义、资产绑定、环境管理、运行控制 |
| Execution Plane | Agent Runner、任务调度、执行恢复、Trace 采集、Grader 执行 |
| Analysis Plane | 统计聚合、版本对比、失败归因、评测报告 |
| Evaluation Asset Management | Dataset、Ground Truth、Evaluation Criteria、Grader 的定义与版本管理 |

控制平面与执行平面之间通过 Experiment Run 和 Execution Plan 进行协作。

---

# 2. 功能模块设计

建议控制平面由三个核心模块和两个辅助能力组成。

## 2.1 Experiment Management：实验管理

这是控制平面的核心模块。

负责定义一次评测实验，以及管理实验的版本、配置和运行实例。

### 功能清单

| 功能 | 说明 |
|---|---|
| 实验创建 | 创建新的评测实验 |
| 实验编辑 | 修改尚未运行的实验定义 |
| 资产绑定 | 选择 Dataset、Ground Truth、Criteria、Grader 及版本 |
| 被测对象绑定 | 选择 Agent 及其版本 |
| 环境绑定 | 选择评测环境 |
| 评测模式 | 定义单次执行、多次采样、Pass@K 等 |
| 对照实验 | 配置 Baseline / Candidate |
| 实验启动 | 创建 Experiment Run 并提交执行 |
| 实验复制 | 基于已有实验快速创建新实验 |
| 历史管理 | 查看历史实验及运行记录 |

### 实验配置的核心内容

**A. 基本信息**

- Experiment Name
- Description
- Business Scenario
- Owner
- Tags

**B. 评测资产**

- Dataset ID + Version
- Ground Truth ID + Version
- Evaluation Criteria ID + Version
- Grader Profile ID + Version

这里的 Grader Profile 表示一次实验使用的评判器组合及其配置引用，不意味着重新建设 Grader 资产管理系统。

**C. 被测对象**

- Agent ID
- Agent Version
- Model / Prompt / Skill 等版本信息（如果需要作为实验变量或对照维度）

**D. 评测环境**

- Environment ID
- Environment 配置版本
- 测试 Tenant / User 身份引用（如有需要）

**E. 评测模式**

建议将执行模式与评分聚合口径分开表达：

| 评测模式 | 执行要求 | 评价方式 |
|---|---|---|
| Single Run | 每个 Case 执行一次 | 单次结果评分 |
| Pass@K | 每个 Case 执行 K 次 | 至少一次成功 |
| Pass^K | 每个 Case 执行 K 次 | 全部成功 |
| Mean Score | 每个 Case 多次执行 | 多次得分均值 |
| Repeated Evaluation | 按指定采样策略执行 | 统计分布及稳定性 |

用户选择评测模式后，系统自动推导所需采样次数，不要求再单独填写执行次数。

需要注意：Pass@K 和 Pass^K 的统计语义不同，前者关注至少一次成功，后者关注全部成功。

**F. 对照实验（可选）**

- Baseline Agent / Version
- Candidate Agent / Version
- Shared Dataset
- Shared Ground Truth
- Shared Evaluation Criteria
- Shared Environment
- Comparison Configuration

对照实验应尽可能锁定相同的评测资产、环境、数据和评价标准，避免将无关变量引入版本比较。

---

## 2.2 Environment Management：评测环境管理

负责注册、配置、维护和选择可用于评测的 Agent 运行环境。

控制平面不负责部署底层环境，只负责管理环境的接入和使用。

### 环境类型

| 类型 | 说明 | 使用场景 |
|---|---|---|
| Test | 独立测试环境 | 日常研发回归，默认推荐 |
| Staging | 预发环境 | 发布前验证 |
| Production | 线上生产环境 | 生产抽检、灰度评测 |
| Sandbox | 临时隔离环境 | 专项实验、隔离测试 |

### 功能清单

| 功能 | 说明 |
|---|---|
| 环境注册 | 新增可用评测环境 |
| 环境编辑 | 修改地址、协议、认证配置 |
| 环境启停 | 启用或禁用环境 |
| 连接测试 | 验证 Endpoint 和认证是否正常 |
| 健康检查 | 检查服务可用性 |
| 权限配置 | 管理 Tenant / User 等身份信息 |
| 环境选择 | 实验创建时绑定环境 |
| 使用记录 | 查看环境被哪些实验使用 |

### 环境管理的基本原则

- 测试环境优先。
- 生产环境使用独立的评测身份。
- Token、API Key 等只保存 Secret Reference，不保存明文。
- 不同实验之间尽量隔离可变的 Session、Memory 和业务状态。
- 业务测试数据准备不属于 Environment Registry 的职责，应作为独立的数据准备能力处理。

---

## 2.3 Task Orchestration：任务编排与调度

这个模块在控制平面中主要体现为执行计划管理、运行发起和状态控制。

实际任务调度由执行平面完成。

### 控制平面负责

1. 将 Experiment 配置转化为 Execution Plan。
2. 创建 Experiment Run。
3. 向执行平面提交运行请求。
4. 接收运行状态和进度。
5. 提供暂停、恢复、取消等操作。
6. 记录运行结果引用。

### 执行平面负责

1. 根据执行计划拆分 Case × Trial。
2. 创建和调度具体 Task。
3. 自动控制并发与资源分配。
4. 执行 Agent Runner。
5. 管理超时、限流、基础设施重试。
6. 采集 Trace、Outcome、Artifact。
7. 执行 Grader 并保存评分结果。

### 用户不需要配置的参数

以下均由执行平面内置管理：

- Worker 数量
- Queue 配置
- 并发度
- 任务分片
- 基础设施重试策略
- 连接池
- 资源调度
- 默认超时策略
- 任务恢复机制

控制平面可以展示运行进度、耗时和异常信息，但不需要把上述底层参数暴露为普通实验配置。

---

## 2.4 Preflight Validation：执行前检查

这是一个辅助能力，不需要单独建设成大型模块。

实验启动之前自动检查：

| 检查项 | 检查内容 |
|---|---|
| 资产完整性 | Dataset、Ground Truth、Criteria、Grader 版本是否存在 |
| Agent 可用性 | 被测 Agent 是否可连接 |
| 环境可用性 | Endpoint、认证、权限是否正常 |
| 配置完整性 | 实验配置是否符合 Schema |
| 版本兼容性 | 相关资产及执行协议是否兼容 |
| 权限检查 | 当前用户是否有权启动该实验 |

检查失败时阻止启动，并给出具体错误信息。

---

## 2.5 Run Monitoring：运行状态监控

该能力主要负责将执行平面的状态反馈到控制平面。

展示：

- Experiment Run 状态
- 总 Case 数
- 已完成 Case 数
- Running / Failed / Pending 数量
- 执行进度
- 已耗时
- 异常信息
- 结果生成状态

不重复建设执行平面的 Trace 观测和分析系统。

---

# 3. 用户界面设计

建议控制平面采用四个主要页面。

## 3.1 页面一：实验管理首页

页面目标：管理所有评测实验，快速了解实验状态。

### 页面布局

**顶部：关键统计**

- 实验总数
- 最近运行次数
- 运行中实验数
- 成功完成实验数

**中间：实验列表**

| 实验名称 | 被测 Agent | 评测集 | 环境 | 最近运行 | 状态 |
|---|---|---|---|---|---|
| DataAgent 核心能力回归 | V2.1 | Core V1.2 | Test | 今天 | Completed |
| Memory Recall 评测 | V2.1 | Memory V1.0 | Test | 今天 | Running |
| Prompt 优化对照 | V2.0/V2.1 | Core V1.2 | Staging | 昨天 | Completed |

**主要操作**

- 创建实验
- 复制实验
- 查看实验
- 编辑实验
- 归档实验

支持按 Agent、Dataset、环境、状态和时间筛选。

## 3.2 页面二：创建实验

建议采用分步骤的 Wizard，不要把所有配置放在一张表单里。

### Step 1：基本信息与被测对象

- 实验名称
- 实验描述
- 业务场景
- Agent
- Agent Version

### Step 2：绑定评测资产

- Dataset 及版本
- Ground Truth 及版本
- Evaluation Criteria 及版本
- Grader Profile 及版本

支持选择已有资产，不在此处编辑资产本身。

### Step 3：运行环境

- 选择 Environment
- 展示环境类型
- 展示 Endpoint 标识
- 展示可用状态
- 测试连接

### Step 4：评测模式

- Single Run
- Pass@K
- Pass^K
- Mean Score
- Repeated Evaluation

选择相应模式后，展示对应的采样和统计口径。

### Step 5：对照实验（可选）

- 是否启用对照
- Baseline
- Candidate
- 对照维度

### Step 6：配置预览与启动

展示最终实验配置摘要。

执行 Preflight Validation，全部通过后允许启动。

## 3.3 页面三：实验详情与运行监控

这是日常研发人员最常使用的页面。

建议分为四个区域：

**A. 实验基本信息**

- Experiment ID
- Agent Version
- Dataset Version
- Criteria Version
- Environment
- 评测模式

**B. 运行状态**

- 当前状态
- 执行进度
- 已完成 / 总任务数
- 运行耗时
- 最近错误

**C. 历史运行**

| Run ID | 启动时间 | Agent Version | 状态 | 结果 |
|---|---|---|---|---|
| Run-001 | 12-20 10:00 | V2.1 | Completed | 查看 |
| Run-002 | 12-20 15:00 | V2.1 | Failed | 查看 |

**D. 操作入口**

- 启动新一轮
- 暂停
- 恢复
- 取消
- 查看结果报告

## 3.4 页面四：环境管理

环境列表：

| 环境名称 | 类型 | Agent Endpoint | 状态 | 操作 |
|---|---|---|---|---|
| Compass Test | Test | api.test.xxx | Available | 编辑 |
| Compass Staging | Staging | api.staging.xxx | Available | 编辑 |
| Compass Production | Production | api.xxx | Available | 编辑 |

环境详情：

- 环境基本信息
- 服务地址与协议
- 认证方式
- Secret Reference
- Tenant / User 配置
- 健康检查记录
- 环境使用记录

新增和编辑环境时支持连接测试。

---

# 4. 核心领域模型设计

建议控制平面核心领域模型采用以下抽象：

1. Experiment：评测实验定义。
2. Experiment Run：一次实际运行。
3. Execution Plan：本次运行的执行计划快照。
4. Environment：评测环境。
5. Asset Binding：评测资产版本引用。
6. Comparison Group：对照实验配置。

Task、Trial、Trace、Grader Result 等属于执行平面的执行领域对象，控制平面只保留必要的关联 ID 和状态摘要。

## 4.1 核心对象关系

```text
Experiment
   |
   | 1:N
   |
Experiment Run
   |
   | 1:1
   |
Execution Plan
   |
   +--------------------+
   |                    |
   |                    |
Asset Binding       Environment
   |                    |
   +---- Dataset         +---- Endpoint
   +---- Ground Truth    +---- Auth Reference
   +---- Criteria        +---- Tenant / Identity
   +---- Grader Profile
   |
   |
Execution Plane
   |
   +---- Task
   |       |
   |       +---- Trial
   |       +---- Trace
   |       +---- Outcome
   |       +---- Artifact
   |       +---- Grader Result
   |
   |
Analysis Plane
   |
   +---- Metrics
   +---- Comparison
   +---- Report
```

这里有三个非常重要的设计关系：

- Experiment 是可复用的实验定义。
- Experiment Run 是每次真实运行的独立实例。
- Execution Plan 是 Run 启动时生成的不可变执行配置快照。

不能将三者合并成一个对象。

---

# 5. 核心 Schema 设计

以下采用 JSON/YAML 风格表达领域 Schema。字段名是 Compass 内部建议命名，不代表已有外部标准。

## 5.1 Experiment Schema

Experiment 保存可复用的实验定义。

```yaml
experiment:
  id: exp_dataagent_core
  name: DataAgent Core Evaluation
  description: 核心能力回归评测
  scenario: data_agent

  target:
    agent_id: compass_dataagent
    agent_version: v2.1

  assets:
    dataset:
      id: core_dataset
      version: v1.2

    ground_truth:
      id: core_ground_truth
      version: v1.0

    evaluation_criteria:
      id: core_criteria
      version: v1.3

    grader_profile:
      id: core_grader
      version: v1.0

  environment:
    environment_id: compass_test
    environment_version: v1

  evaluation:
    mode: pass_at_k
    sampling:
      k: 5
    aggregation:
      metrics:
        - pass_rate
        - pass_at_k
        - mean_score

  comparison:
    enabled: false

  status: draft

  created_by: user_001
  created_at: "2026-12-20T10:00:00Z"
  updated_at: "2026-12-20T10:00:00Z"
```

说明：

- Experiment 不保存明文 Token。
- Experiment 不直接保存 Worker 和并发参数。
- `evaluation.mode` 决定评测模式。
- `sampling.k` 是模式所需的采样参数，而不是另一套独立的执行次数配置。
- `aggregation.metrics` 定义希望得到的评价指标。
- 资产引用必须包含明确版本，不能只保存一个可变的最新版本别名。

## 5.2 Environment Schema

Environment 保存 Agent 运行环境的接入配置。

```yaml
environment:
  id: compass_test
  name: Compass DataAgent Test
  type: test

  endpoint:
    base_url: https://api.test.example.com
    protocol: http
    path: /v1/agent/run

  authentication:
    type: bearer_token
    secret_ref: secret://compass/test/token

  identity:
    tenant_id: eval_tenant
    user_id: eval_user

  isolation:
    data_scope: test_data
    session_isolation: true
    memory_isolation: true

  status: enabled

  owner: compass_team
  created_at: "2026-12-20T10:00:00Z"
```

建议的认证类型：

- None
- Bearer Token
- API Key
- OAuth2
- Custom Header

`secret_ref` 指向外部 Secret Manager 或内部凭据服务，不保存实际密钥。

环境的 `identity` 和 `isolation` 是评测运行的默认配置。具体 Case 如果需要特殊业务数据或身份，应通过独立的数据准备或任务上下文机制处理，不要无限扩充 Environment Schema。

## 5.3 Experiment Run Schema

每次启动实验都会产生一个新的 Experiment Run。

```yaml
experiment_run:
  id: run_20261220_001
  experiment_id: exp_dataagent_core

  status: running

  snapshot:
    target:
      agent_id: compass_dataagent
      agent_version: v2.1

    assets:
      dataset: core_dataset@v1.2
      ground_truth: core_ground_truth@v1.0
      evaluation_criteria: core_criteria@v1.3
      grader_profile: core_grader@v1.0

    environment:
      environment_id: compass_test
      environment_version: v1

    evaluation:
      mode: pass_at_k
      k: 5

  execution_plan_id: plan_001

  progress:
    total_cases: 100
    total_trials: 500
    completed_trials: 120
    failed_trials: 2

  result:
    result_id: null
    report_id: null

  started_at: "2026-12-20T10:30:00Z"
  finished_at: null

  created_by: user_001
```

Run 的 `snapshot` 是关键。

即使之后修改了 Experiment、更新了 Dataset 或者切换了 Environment，已经启动的 Run 也不能跟着发生变化。

## 5.4 Execution Plan Schema

Execution Plan 是系统根据 Experiment 生成的执行计划，不是普通用户需要直接维护的配置。

```yaml
execution_plan:
  id: plan_001
  experiment_run_id: run_20261220_001

  source:
    dataset_id: core_dataset
    dataset_version: v1.2

  selection:
    mode: all
    case_count: 100

  execution:
    trial_policy:
      type: fixed_k
      k: 5

    task_generation:
      strategy: case_trial

  runtime:
    environment_id: compass_test
    agent_id: compass_dataagent
    agent_version: v2.1

  grader:
    profile_id: core_grader
    profile_version: v1.0

  orchestration:
    policy: auto

  status: submitted
  created_at: "2026-12-20T10:30:00Z"
```

这里的 `orchestration.policy: auto` 表示由执行引擎自主决定并发、任务分片、资源分配和故障处理。

实际 Worker、Queue、Lease、Heartbeat 等运行参数属于执行平面的内部模型，不放在这个 Schema 中。

## 5.5 Comparison Group Schema

用于多版本对照实验。

```yaml
comparison:
  enabled: true
  strategy: paired

  groups:
    - id: baseline
      name: Baseline
      target:
        agent_id: compass_dataagent
        agent_version: v2.0

    - id: candidate
      name: Candidate
      target:
        agent_id: compass_dataagent
        agent_version: v2.1

  shared:
    dataset: core_dataset@v1.2
    ground_truth: core_ground_truth@v1.0
    evaluation_criteria: core_criteria@v1.3
    environment: compass_test@v1
```

对照实验应尽量使用相同的 Case 和采样条件。

如果两个版本必须使用不同的环境，则需要在报告中明确标记环境差异，不能直接把结果差异全部归因于 Agent 版本。

---

# 6. 实验与运行生命周期

## 6.1 Experiment 生命周期

```text
Draft
  |
  v
Configured
  |
  v
Ready
  |
  v
Archived
```

含义：

- Draft：新建实验，配置尚未完成。
- Configured：基本配置已经完成。
- Ready：资产引用和配置验证通过，可以运行。
- Archived：实验定义已归档，不再允许普通修改。

实验定义与运行状态分开管理。

## 6.2 Experiment Run 生命周期

```text
Created
   |
   v
Validating
   |
   +---- Validation Failed
   |
   v
Queued
   |
   v
Running
   |
   +---- Pausing ---> Paused
   |                    |
   |                    v
   |                  Running
   |
   +---- Cancelling --> Cancelled
   |
   +---- Completed
   |
   +---- Failed
```

建议状态定义：

| 状态 | 含义 |
|---|---|
| Created | Run 已创建 |
| Validating | 执行前检查 |
| Queued | 已提交执行平面 |
| Running | 正在运行 |
| Pausing | 正在暂停 |
| Paused | 已暂停 |
| Cancelling | 正在取消 |
| Completed | 正常完成 |
| Failed | 运行级错误导致失败 |
| Cancelled | 用户取消 |

注意：单个 Task 的 Agent 业务失败不一定意味着整个 Run Failed。只要执行流程正常完成，失败 Case 应作为正常评测结果参与统计。

---

# 7. 控制平面与其他系统的接口设计

控制平面不直接实现执行引擎，但必须定义清晰的服务契约。

## 7.1 主要接口

| 接口 | 功能 |
|---|---|
| POST /experiments | 创建实验 |
| GET /experiments | 查询实验列表 |
| GET /experiments/{id} | 查看实验详情 |
| PUT /experiments/{id} | 更新实验定义 |
| POST /experiments/{id}/runs | 启动一次实验运行 |
| GET /runs/{id} | 查询运行详情 |
| POST /runs/{id}/pause | 暂停运行 |
| POST /runs/{id}/resume | 恢复运行 |
| POST /runs/{id}/cancel | 取消运行 |
| GET /runs/{id}/progress | 获取运行进度 |
| GET /environments | 查询环境列表 |
| POST /environments | 注册环境 |
| PUT /environments/{id} | 更新环境配置 |
| POST /environments/{id}/health-check | 检查环境可用性 |

## 7.2 与执行平面的交互

建议采用异步任务提交模式。

```text
Control Plane
      |
      | 1. Create Experiment Run
      v
Run Service
      |
      | 2. Generate Execution Plan
      v
Preflight Validation
      |
      | 3. Submit Run
      v
Execution Plane
      |
      | 4. Execute Tasks
      |
      | 5. Emit Status / Progress Events
      v
Run Service
      |
      | 6. Update Run State
      v
Control Plane UI
```

交互机制建议：

- Run 创建：同步返回 Run ID。
- 执行任务提交：异步。
- 状态更新：事件通知或可靠的状态查询。
- 进度展示：SSE 或 WebSocket。
- 结果关联：保存 Result ID 和 Report ID。

需要保证提交操作幂等，避免网络重试造成同一个 Run 被重复执行。

---

# 8. 核心数据存储设计

Compass 当前采用 Python + PostgreSQL，可以先用关系型数据库承载控制平面核心元数据。

建议的核心表：

| 表名 | 主要用途 |
|---|---|
| experiments | 实验定义 |
| experiment_runs | 实验运行实例 |
| execution_plans | 执行计划快照 |
| environments | 环境注册信息 |
| environment_credentials | Secret Reference 等认证元数据 |
| experiment_asset_bindings | 实验与评测资产版本关联 |
| experiment_comparison_groups | Baseline / Candidate |
| run_state_events | 运行状态变更事件 |
| experiment_audit_logs | 操作审计 |
| run_result_refs | 结果和报告引用 |

### 存储设计建议

1. Experiment 配置可以使用 PostgreSQL JSONB 保存可扩展配置。
2. Experiment Run 的 Snapshot 启动后不可修改。
3. Environment 的敏感凭据使用 Secret Reference。
4. Run 状态使用明确的状态字段，并记录状态变更历史。
5. Trace、Artifact 和完整评分明细不建议复制到控制平面数据库。
6. 结果只保存关联 ID、摘要和查询入口。

---

# 9. 非功能性设计要求

| 设计维度 | 要求 |
|---|---|
| 配置一致性 | Run 启动时形成不可变快照 |
| 幂等性 | 重复启动请求不能意外创建重复运行 |
| 状态一致性 | 控制平面与执行平面状态最终一致 |
| 安全性 | 凭据引用、权限隔离、生产环境操作审计 |
| 可扩展性 | 兼容新增 Agent、评测模式和评判器 |
| 可观测性 | Run 状态、执行进度、异常和运行记录可查询 |
| 可恢复性 | 控制平面重启后能够恢复 Run 的管理状态 |
| 可追溯性 | 每次运行都能关联实验定义及完整版本快照 |

特别注意：暂停、恢复、取消等操作属于分布式协作，不应该仅修改控制平面数据库中的状态，还必须与执行平面确认实际执行状态。

---

# 10. 技术实现建议

基于 Compass 当前 Python + PostgreSQL 技术栈，建议先采用模块化单体控制平面，不必一开始就拆分多个微服务。

| 模块 | 建议实现 |
|---|---|
| Control API | Python + FastAPI |
| Experiment Service | 实验定义与运行管理 |
| Environment Service | 环境注册与连接配置 |
| Run Service | Run 创建、状态管理 |
| Execution Plan Builder | 生成执行计划 |
| Preflight Validator | 执行前检查 |
| PostgreSQL | 核心元数据和状态 |
| JSONB | 扩展配置与快照 |
| Event / SSE | 运行状态和进度通知 |
| Secret Manager | 敏感凭据管理 |

执行平面可以独立演进，通过 API 和事件接口与控制平面交互。

---

# 11. 分阶段落地建议

不要一次性把完整控制平面全部实现。

## Phase 1：最小可用控制平面（MVP）

目标：能够定义一次实验，绑定环境，启动评测并查看运行状态。

实现：

- Experiment CRUD
- 评测资产版本绑定
- Environment Registry
- 评测模式配置
- Experiment Run
- Execution Plan
- Preflight Validation
- 执行平面接口
- 运行状态展示

## Phase 2：实验管理增强

目标：支持研发团队日常迭代和对照实验。

实现：

- Experiment 复制
- 多版本对照实验
- 历史 Run 管理
- 暂停、恢复、取消
- 执行进度与异常信息
- 结果和报告关联
- 操作审计

## Phase 3：生产级治理

目标：支持持续回归、灰度评测和生产环境评测。

实现：

- 环境权限与审批
- 生产环境访问治理
- 实验模板
- 定时与事件触发运行
- 更完善的运行审计
- 多租户权限管理

---

# 12. 最终架构结论

Compass DataAgent EvalOps 的控制平面，建议最终收敛为以下架构：

```text
          Evaluation Control Plane
                     |
       +-------------+-------------+
       |             |             |
       v             v             v
  Experiment     Environment    Run / Plan
  Management     Management     Management
       |             |             |
       +-------------+-------------+
                     |
                     v
             Preflight Validation
                     |
                     v
              Experiment Run
                     |
                     v
              Execution Plan
                     |
                     v
              Execution Plane
                     |
                     v
              Analysis Plane
```

控制平面的核心领域对象：

- Experiment
- Experiment Run
- Execution Plan
- Environment
- Asset Binding
- Comparison Group

控制平面的核心工作流：

**引用评测资产 → 定义实验 → 绑定环境 → 生成执行计划 → 启动运行 → 管理生命周期 → 关联评测结果。**

最终需要坚持的三个架构边界：

1. **评测资产管理负责定义质量契约，控制平面负责引用和组合这些资产。**
2. **控制平面负责定义执行意图，执行平面负责自主调度和完成执行。**
3. **控制平面负责管理实验生命周期，分析平面负责生成统计结论和研发决策。**

这套设计既能满足 Compass DataAgent 当前的研发回归需求，也为后续自动化评测、版本对照、灰度验证和 EvalOps 自进化提供统一的实验管理基础。
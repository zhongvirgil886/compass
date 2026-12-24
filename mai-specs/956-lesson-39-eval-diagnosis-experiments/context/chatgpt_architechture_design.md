Andy，我建议把第39课最后的 Compass 架构选型，提升到一个完整的 **Agent Evaluation Runtime & EvalOps 执行体系**来讲，而不是简单地介绍评测平台由哪些模块组成。

这里有一个非常重要的架构判断：

**评测标准解决的是“什么算好”，评测执行系统解决的是“如何可靠地证明它好不好”。**

Compass 的评测执行系统最终要完成一条完整链路：

`评测定义 → 实验配置 → 样本调度 → Agent 执行 → Trace 采集 → Grader 评判 → 统计分析 → 对比报告 → 发布决策`

我会把之前讨论的内容重新归并为四个层次：

1. **架构设计**：系统由哪些模块组成，模块之间如何协作。
2. **执行机制**：实验如何定义、调度、隔离、执行和恢复。
3. **评测与分析**：如何构建可靠 Grader，如何处理非确定性，如何获得可信结论。
4. **Compass 选型决策**：结合现有技术栈，哪些自己实现，哪些复用基础设施，哪些暂时不做。

下面先给出架构总方案，再逐层明确技术选型和工程边界。

# **一、先明确最终架构定位**

我的建议是：

推荐架构方向

# **Lightweight Evaluation Runtime**

**轻量化、自主可控、与 Agent Runtime 解耦的评测执行系统。**

- 复用 Compass 现有 Agent Runtime，不重新实现 Agent 执行能力。
- 基于 Python + PostgreSQL 构建 Eval Runtime。
- 基于异步 Worker 实现实验调度和批量执行。
- 通过 Snapshot + Sandbox + Namespace 实现环境隔离。
- 通过 Trace + Evidence Store 实现证据留存。
- 通过独立 Grader Engine 实现组合评判。
- 通过 Analytics Engine 实现统计分析和版本比较。
- 通过 Release Policy 实现发布门禁。

这里有三个必须坚持的架构边界。

**边界一：Eval Runtime 不应该重新实现 Agent Runtime。**

评测系统负责组织实验、提供评测环境、触发 Agent、采集结果和执行评判。Agent 的推理、工具调用、上下文管理、任务恢复等能力仍然由 Compass 原有 Runtime 负责。

**边界二：Agent Execution 和 Grading 必须解耦。**

Agent 跑完不代表评测完成。执行结果应当持久化，Grader 可以独立运行、重试、升级和重新评分。更换 Grader 不应该要求重新执行 Agent。

**边界三：评测必须以 Trial 为最小执行单元。**

不能简单地把一个 Case 当作一次执行。一个 Case 可能执行多个版本、多个重复轮次，也可能有不同的环境和实验条件。

这是后续调度、成本核算、统计分析和结果追溯的基础。

# **二、整体架构设计**

## **2.1 架构全景**

我建议将 Compass Eval Runtime 划分为七个核心模块，外加底层基础设施。

## **Eval Control Plane**

实验定义与控制平面

Experiment Manager

Dataset Manager

Evaluation Config

实验计划与任务展开

**Execution Plane · 执行平面**

**Scheduler**

任务拆分、调度、限流、重试

**Runner**

Trial 执行、生命周期管理

**Environment Manager**

快照、隔离、环境恢复

**Agent Adapter**

连接 Compass Agent Runtime

运行结果、Trace、Evidence

**Evaluation Plane · 评判与分析平面**

**Trace Store**

轨迹与证据

**Grader Engine**

组合评判

**Analytics**

统计分析

## **Report & Release Decision**

对比报告 · 失败归因 · 质量门禁 · 发布决策

**Shared Infrastructure · 共享基础设施**

PostgreSQL

Object Storage

Async Worker

LLM Runtime

Cloud Sandbox

Observability

推荐架构：控制平面管理实验，执行平面运行任务，评判平面生成结论，发布平面消费评测结果。

这里的七个核心模块分别是：

| 模块                     | 核心职责         | 是否需要独立建设           |
| ---------------------- | ------------ | ------------------ |
| Experiment Manager     | 实验定义与配置      | 是                  |
| Dataset Manager        | 样本集及版本管理     | 轻量建设               |
| Scheduler              | 调度和可靠性       | 是，复用异步底座           |
| Runner                 | Trial 生命周期管理 | 是，复用 Agent Runtime |
| Environment Manager    | 环境快照与隔离      | 是，复用 Sandbox       |
| Trace & Evidence Store | 证据持久化        | 轻量建设，复用 Trace      |
| Grader & Analytics     | 评判和统计        | 是                  |

Report & Release 是面向用户和研发流程的输出层，不必在第一阶段做成复杂的独立服务。

## **2.2 为什么要采用控制平面与执行平面分离？**

这是我认为值得给学员讲透的架构设计。

控制平面负责：

- 实验应该怎么跑。
- 跑哪些 Case。
- 使用哪些 Agent 版本。
- 使用什么评测标准。
- 每个 Case 跑多少次。
- 总预算是多少。
- 哪些结果需要进行比较。

执行平面负责：

- 把实验展开为 Trial。
- 调度 Worker。
- 创建运行环境。
- 调用 Agent。
- 收集 Trace。
- 保存 Outcome。
- 处理超时、重试和中断恢复。

二者分离以后，可以实现：

1. 同一套 Runner 执行不同实验模式。
2. 多个实验共享执行基础设施。
3. 执行失败不影响实验定义。
4. Grader 升级不影响历史 Agent 执行结果。
5. 实验调度和执行资源可以独立扩容。

**不建议一开始就把七个模块拆成七个微服务。**

逻辑模块化即可。首期可以采用模块化 Python 应用 + PostgreSQL + 独立异步 Worker 进程。等到吞吐量、团队边界和故障隔离确实需要时再拆服务。

# **三、核心对象模型与 Experiment 抽象**

这一部分是整个系统的数据建模基础。

## **3.1 先统一五层核心对象**

| 层级  | 对象                                 | 含义       |
| --- | ---------------------------------- | -------- |
| 定义层 | Dataset / Case / Contract          | 测什么、怎么判定 |
| 配置层 | Agent / Environment / Eval Config  | 用什么条件测   |
| 执行层 | Eval Run / Trial / Trace / Outcome | 实际发生了什么  |
| 评判层 | Grader / Grading Result            | 判断结果是否合格 |
| 分析层 | Metric / Comparison / Report       | 得出什么结论   |

这里尤其要区分几个容易混淆的概念。

- Case：一个评测任务及其输入、约束、预期结果。
- Trial：一个 Case 在特定实验条件下的一次实际运行。
- Trace：Trial 执行过程中产生的完整轨迹。
- Outcome：Trial 最终得到的业务结果。
- Grading Result：Grader 对 Outcome、Trace 和 Evidence 的判定。
- Metric：从大量 Grading Result 和执行数据中聚合得到的指标。

关系如下：

**Experiment**

实验定义及其固定配置

**Eval Run**

一次实验执行实例

**Case × Variant × Trial**

每个实验条件下的实际运行单元

**Trace**

执行过程

**Outcome**

最终状态与产物

**Grading Result**

一个或多个 Grader 的评判结果

**Metric → Comparison → Report**

统计、对比、结论与发布决策

其中，一个 Case 可以有多个 Trial，一个 Trial 可以有多份 Grading Result。

这意味着：执行记录和评判记录不能放在同一张表里混合管理。

## **3.2 Experiment 的统一抽象**

我建议 Experiment 包含八个核心配置对象：

| 配置对象        | 主要内容                            |
| ----------- | ------------------------------- |
| Dataset     | 数据集 ID、版本、采样规则                  |
| Candidate   | Baseline、Candidate、实验组          |
| Environment | Snapshot、Sandbox、Session、Memory |
| Contract    | 评测标准版本                          |
| Grader      | Grader 组合与版本                    |
| Sampling    | Trial 次数、采样策略                   |
| Execution   | 并发、超时、重试、预算                     |
| Analysis    | 聚合方式、对比维度、统计方法                  |

它们组合成一个不可变的 Experiment Spec。

特别强调：Experiment 创建后，所有关键依赖都应冻结版本。否则今天跑的实验和下周重新跑的实验，可能实际上使用了不同的标准或运行环境。

### **3.3 评测模式统一化**

不应该为 Smoke、Regression、GSB、Ablation 等模式分别建设 Runner。

建议通过统一的 Experiment 配置来表达：

| 模式         | 实验组织方式                | 主要目的    |
| ---------- | --------------------- | ------- |
| Debug      | 单 Case、单 Trial        | 问题定位    |
| Smoke      | 固定少量 Case             | 快速验证    |
| Regression | 核心集 + 风险集             | 能力防退化   |
| GSB        | Baseline/Candidate 配对 | 新旧版本比较  |
| Ablation   | 多 Variant 控制变量        | 组件贡献验证  |
| Stability  | Case × 多 Trial        | 稳定性分析   |
| Full Eval  | 完整 Dataset            | 阶段性能力基线 |

GSB 这里采用 Good / Same / Bad，具体表示 Candidate 相对 Baseline 的改善、持平和退化。

Ablation 则需要明确控制变量：例如 Memory 关闭、直接召回、分层记忆三个实验组，除 Memory 策略外尽量保持其他条件一致。

# **四、评测执行引擎：调度、运行与可靠性**

这是第39课最核心的工程部分之一。

## **4.1 调度系统的核心设计**

建议采用：

**PostgreSQL Task Queue + 异步 Worker + Lease/Heartbeat + Checkpoint/Resume**

首期不需要专门引入 Kafka 或 Celery 作为完整的调度体系。Compass 已有异步 Worker 能力，直接复用更合理。

任务调度流程：

1. **Experiment Planner**

   根据 Dataset、Variant、Trial 次数展开执行任务。
2. **Task Queue**

   将 Trial 写入 PostgreSQL，状态初始化为 PENDING。
3. **Worker Claim**

   Worker 原子领取任务，获得 Lease 和执行令牌。
4. **Environment Provisioning**

   创建 Trial 隔离环境，加载数据快照。
5. **Agent Execution**

   通过 Adapter 调用 Compass Runtime。
6. **Evidence Commit**

   持久化 Trace、Outcome 和资源消耗。
7. **Grading Dispatch**

   创建独立的 Grading Task。
8. **Aggregation**

   统计所有 Case、Trial 和 Grader 结果。

### **任务状态机**

建议将执行状态和评判状态分开管理。

**Trial Execution State**

PENDING

QUEUED

RUNNING

SUCCEEDED

FAILED

TIMED_OUT

CANCELLED

INTERRUPTED

**Grading State**

PENDING

RUNNING

COMPLETED

FAILED

INCONCLUSIVE

为什么要区分？

例如，Agent 已经成功执行并产生完整 Trace，但 LLM Judge 调用超时。

此时不应该重新执行 Agent，只需要重新执行 Grader。

这也是执行与评判解耦的直接价值。

## **4.2 可靠性保障机制**

| 机制            | 解决的问题           | 技术方案                 |
| ------------- | --------------- | -------------------- |
| Lease         | Worker 异常退出     | 租约过期回收               |
| Heartbeat     | 长任务存活检测         | 定期续租                 |
| Fencing Token | 防止旧 Worker 越权提交 | 单调递增执行令牌             |
| Idempotency   | 重复执行和重复提交       | 唯一任务键                |
| Checkpoint    | 长任务中断           | 阶段性状态持久化             |
| Resume        | 恢复执行            | 从最近有效检查点继续           |
| Timeout       | 无限等待            | Trial 级截止时间          |
| Retry         | 临时故障            | 分类重试与退避              |
| Budget        | 成本失控            | Token、金额、时间、Trial 上限 |

这里有一个重要细节：

**分布式 Worker 不能简单依靠 Lease 就实现严格的 Exactly Once。**

实际工程上应采用 At-least-once 投递 + 幂等写入 + Fencing Token，保证任务可能重复领取，但结果不会被旧 Worker 错误覆盖。

对于存在外部副作用的 Agent 操作，还必须使用独立的模拟环境或受控测试 API，不能依赖普通幂等键解决所有问题。

## **4.3 并发控制与资源治理**

建议在 Scheduler 中支持四层限流：

1. Experiment 级并发上限。
2. Tenant 级资源配额。
3. Model Provider 级 RPM/TPM 限流。
4. Tool / Sandbox 级并发限制。

这样可以避免一次全量评测占满共享 LLM Runtime 或影响 Compass 正常业务流量。

# **五、评测环境管理：隔离、快照与可复现**

这一部分我建议采用三层隔离，而不是每个 Trial 都完整复制一套数据库和业务系统。

## **5.1 三层隔离模型**

**L1：业务数据环境**

共享只读

固定 PostgreSQL 数据快照、指标语义版本、知识库版本。

多个 Trial 可以共享同一份不可变数据。

**L2：Agent 状态环境**

Trial 独立

独立 Session、Memory Namespace、Context、Tool State。

防止 Case 之间发生记忆污染和状态串扰。

**L3：执行计算环境**

按需隔离

Cloud Sandbox、独立文件系统、代码执行权限、网络访问策略。

仅需要代码执行或高风险隔离的任务启用。

### **5.2 Environment Snapshot 包含什么？**

不能只冻结数据库。

建议 Environment Snapshot 由以下内容组成：

| 对象             | 冻结内容                          |
| -------------- | ----------------------------- |
| Business Data  | 数据快照、业务时间                     |
| Semantic       | 指标定义、口径、权限配置                  |
| Knowledge      | RAG 知识库索引版本                   |
| Memory         | 初始记忆状态及命名空间                   |
| Tools          | Tool Schema、实现版本、Mock/API 配置  |
| Agent          | Model、Prompt、Skill、Runtime 版本 |
| Infrastructure | Sandbox 镜像、依赖、资源限制            |

注意：Agent 的版本元组应当与环境版本分别记录，方便分析是 Agent 改动还是环境变化造成了结果差异。

### **5.3 Replay 的三种类型**

这里也需要区分：

- Trace Replay：重放已记录的工具返回和执行事件，用于确定性分析。
- Agent Replay：用相同输入、环境和版本重新调用 Agent，结果可能因模型非确定性而不同。
- Fork Replay：从某个历史执行节点分叉，替换一个组件或参数，分析后续结果变化。

其中 Fork Replay 对 Compass 的问题定位尤其有价值。

例如，某个经营分析 Case 失败，可以从历史 Trace 的 SQL 查询节点开始，替换 Semantic Resolver 或 Memory 策略，比较后续推理和最终报告。

# **六、Trace 与 Evidence：评测可信性的基础**

我建议不要把 Trace 简单理解成一份 Agent 日志。

它实际上是评测系统的证据链。

## **6.1 Trace 采用什么技术？**

推荐：

- Trace 标准：OpenTelemetry。
- 业务事件：结构化 JSON Event。
- Trace Metadata：PostgreSQL。
- 大体积 Trace、模型输入输出、附件：对象存储。
- Trace 查询：PostgreSQL 索引 + 对象存储引用。

不建议把全部模型上下文、工具输出和大段文本都放在 PostgreSQL JSONB 中。

### **Trace 结构**

一个 Trial 的 Trace 应该包含：

| Span / Event    | 关键记录             |
| --------------- | ---------------- |
| Agent Start     | Task ID、输入、版本    |
| Model Call      | 模型、Token、耗时、请求结果 |
| Memory Search   | 查询、召回结果、命中记忆     |
| Semantic Search | 指标语义匹配结果         |
| Tool Call       | 工具名、参数、结果        |
| SQL Execution   | SQL、耗时、查询结果摘要    |
| RAG Retrieval   | 召回文档、相关性、引用      |
| Agent Reasoning | 必要的结构化决策与可审计摘要   |
| Final Output    | 最终回答、结构化产物       |
| Agent End       | 成功状态、耗时、资源消耗     |

这里不需要无差别保存模型内部思维链。应该保存可审计的决策事件、输入输出、工具交互和证据引用。

## **6.2 Evidence Store 的设计**

这是和 Trace Store 有区别的另一个重要概念。

- Trace 记录执行过程中发生了什么。
- Evidence 记录评判某个标准时，依据的具体证据是什么。

例如：

一个 Case 的要求是：

“2026年11月已支付扣退款 GMV 必须等于120万元。”

Evidence 可以包含：

- 数据库查询来源。
- SQL 执行记录。
- 返回值 1,200,000。
- 单位元。
- 统计时间 2026-11。
- Grader 使用的金标引用。

这样 Grader 给出 PASS 时，研发人员不仅知道通过了，还能知道为什么通过。

建议所有 Grading Result 使用 `evidence_refs` 关联 Evidence Store，不复制完整证据正文。

# **七、Grader Engine：独立的评判体系**

这是评测系统另一个核心模块。

建议将 Grader 拆为三个部分：

1. Grader Registry：评判器定义、版本、配置管理。
2. Grader Engine：执行评判及组合逻辑。
3. Grader Evaluation：评判器自身的校准与质量验证。

## **7.1 Grader 技术架构**

## **Grader Engine**

统一评判入口

**Grader Registry**

注册、版本、配置

**Grader Dispatcher**

选择、路由、执行

**Code**

数值、规则

**State**

状态、API

**Trace**

轨迹、约束

**Evidence**

引用、溯源

**Rubric**

主观评分

**Human**

人工复核

**Composite Grader**

ALL / ANY / GATE / WEIGHTED / SEQUENCE

**Grading Result + Evidence Refs**

### **7.2 Grader 类型与使用边界**

| Grader 类型       | 适用任务         | 技术选型           |
| --------------- | ------------ | -------------- |
| Numeric Grader  | 数值、金额、误差     | Python Decimal |
| Semantic Grader | 口径、语义一致性     | 规则 + LLM       |
| Evidence Grader | 引用、溯源、证据充分性  | Code + LLM     |
| Rubric Grader   | 归因、报告质量      | LLM Judge      |
| Trace Grader    | 工具路径、预算、过程约束 | Python         |
| State Grader    | 业务终态、权限、副作用  | API / SQL      |
| Human Grader    | 高风险和争议样本     | 人工复核           |

不要所有场景都依赖 LLM-as-a-Judge。

例如：

- GMV 是否等于 120 万元：用 Python Decimal。
- 订单是否已取消：查询业务状态。
- 证据是否覆盖关键事实：Code + LLM。
- 经营归因是否合理：Rubric + LLM Judge。
- 是否发生跨租户访问：Code 硬门槛。

### **7.3 统一 Grader 接口**

建议 Python Protocol + Pydantic。

```
from typing import Protocol, Literalfrom pydantic import BaseModelfrom decimal import Decimalclass GraderInput(BaseModel):    case_id: str    trial_id: str    outcome: dict    trace_ref: str    evidence_refs: list[str]    contract: dictclass GradingResult(BaseModel):    status: Literal[        "PASS", "FAIL", "INCONCLUSIVE", "ERROR"    ]    score: Decimal | None = None    confidence: float | None = None    reason: str    evidence_refs: list[str]    grader_version: strclass Grader(Protocol):    async def evaluate(        self, request: GraderInput    ) -> GradingResult:        ...
```

组合评判支持：

- ALL：所有子 Grader 必须通过。
- ANY：任一子 Grader 通过即可。
- GATE：硬门槛，不通过即阻断。
- WEIGHTED：加权评分。
- SEQUENCE：按顺序执行。

这里有一个重要规则：`INCONCLUSIVE` 和 `ERROR` 不应直接当作 FAIL，也不应该被当作 PASS。它们必须保留为独立状态，并参与报告中的有效样本率和判定覆盖率统计。

### **7.4 Grader 自身也要评测**

需要专门建立 Grader Eval：

- 专家人工评分作为参考。
- AI Judge 与人工评分一致性。
- 不同 Judge 模型之间的分歧。
- Grader Prompt 版本回归。
- 正反例、边界样本测试。
- 判定稳定性和置信度校准。

Grader 不是天然可信的基础设施，它也是一个需要持续评估的系统组件。

# **八、Analytics Engine：如何从运行结果得出可信结论**

这一部分是评测执行系统与第38课《评测标准》的重要衔接点。

第38课定义了质量契约，第39课要回答的是：大量实际运行结果如何变成可信的评测结论。

## **8.1 分析引擎的四层指标体系**

我建议采用 Outcome、Trajectory、System、Business 四层指标。

| 维度         | 主要指标               | Compass 典型问题   |
| ---------- | ------------------ | -------------- |
| Outcome    | 成功率、准确率、Rubric 得分  | 任务是否完成、结果是否正确  |
| Trajectory | 工具调用正确率、证据覆盖率、违规路径 | Agent 是怎么完成任务的 |
| System     | 延迟、Token、成本、超时、重试  | 工程质量如何         |
| Business   | 分析价值、任务完成效率、业务收益   | 是否真正创造业务价值     |

这里有个容易忽略的问题：

**Outcome 正确，不代表执行过程正确；执行过程正确，也不代表系统具备生产可用性。**

例如：

Compass 最终 GMV 答对了，但调用了无权限的数据源，依然必须判定整体不合格。

因此，指标必须允许硬门槛独立存在，不能全部折算成一个平均分。

## **8.2 非确定性评测的统计机制**

这是 Agent 评测和传统软件测试最大的区别之一。

同一个 Case 执行多次，结果可能不同。

因此必须区分：

- Case Success Rate：不同 Case 的平均成功表现。
- Trial Success Rate：所有实际执行次数的成功比例。
- Pass\@k：k 次执行中至少成功一次的概率。
- Pass^k：k 次执行全部成功的比例。

但对于 Compass 的真实用户场景，我更建议将 Case 级平均成功率和全次通过率作为稳定性指标，而不是仅仅报告 Pass\@k。

### **统计技术选型**

| 统计问题         | 建议方法                     |
| ------------ | ------------------------ |
| 成功率、失败率      | 二项分布及 Wilson 置信区间        |
| 新旧版本配对成功率    | McNemar 检验               |
| 连续评分对比       | 配对 Bootstrap             |
| 多次运行波动       | 均值、标准差、分位数               |
| 多组消融实验       | 分层对比，必要时多重检验校正           |
| 样本构成变化       | 分层加权、固定基准集               |
| Grader 人机一致性 | Cohen's Kappa / 加权 Kappa |

技术选型：

- Pandas：数据聚合与切片。
- NumPy：数值处理。
- SciPy：统计检验。
- Python 自定义统计模块：配对、分层、Bootstrap。

不需要第一阶段就引入独立的数据仓库或复杂的分布式计算引擎。

### **8.3 GSB 版本对比**

GSB 应该基于同一批 Case 的配对结果，而不是直接对比两个版本的独立总体成功率。

## **GSB 对比分析**

# **12**

Good

旧版本失败，新版本成功

# **60**

Same

新旧版本结果一致

# **8**

Bad

旧版本成功，新版本失败

虚构示例：80 个配对 Case

**不能只看 Good 数量。**

还要看 Bad 的严重程度、涉及能力、置信区间和业务风险。

建议报告同时给出：

1. 总体改善、持平、退化数量。
2. 按能力维度的 GSB 分布。
3. 退化 Case 的详细 Trace。
4. 统计显著性和置信区间。
5. Agent 执行成本变化。
6. 是否触发硬门槛。

## **8.4 分析结果必须支持下钻**

建议建设统一 Evaluation Scorecard。

从整体结果可以逐级下钻：

`Experiment → Capability → Dataset Slice → Case → Trial → Trace → Grading Evidence`

例如：

发现 Memory 能力成功率下降，继续下钻：

- 哪种记忆类型下降？
- 是召回失败还是错误采纳？
- 哪些 Case 出现退化？
- 是 Memory Service 变化，还是 Prompt 变化？
- 是否影响其他能力？
- 具体哪个 Trace 节点发生了异常？

这就把统计分析与根因定位连接起来。

# **九、成本控制：从实验预算到单位有效结论成本**

成本控制不能只是一个总金额字段，而应该贯穿 Experiment Planner、Scheduler、Runner 和 Grader Engine。

## **9.1 建立完整成本账本**

每个 Trial 至少统计：

| 成本维度           | 记录内容                    |
| -------------- | ----------------------- |
| LLM            | 模型、输入 Token、输出 Token、费用 |
| Tool           | 工具调用次数、API 费用           |
| Sandbox        | CPU 时间、内存、运行时间          |
| Infrastructure | Worker 运行时间、存储          |
| Grading        | Judge Token、调用费用        |
| Human          | 人工复核时间与成本               |

核心指标：

- Cost per Trial
- Cost per Case
- Cost per Successful Trial
- Cost per Evaluation Run
- Cost per Grading Result
- Cost per Valid Conclusion

最后一个指标尤其值得关注。

因为一次执行花了多少钱，不等于最终产生了多少有效信息。

如果一个 Trial 因环境错误而失败，即使只花了很少的钱，也没有产生有效评测结论。

## **9.2 成本优化的六种机制**

| 优化策略      | 推荐实现                          |
| --------- | ----------------------------- |
| 分层采样      | 固定集、风险集、轮换集                   |
| 分级评测      | Smoke → Targeted → Regression |
| Grader 分级 | Code 优先，LLM 必要时介入             |
| 自适应重复     | 高波动样本追加 Trial                 |
| 历史结果复用    | 相同执行依赖下复用 Trace，重新评分          |
| 预算熔断      | Token、金额、时间、并发限制              |

这里需要强调两个原则：

**第一，不能为了省钱牺牲评测可信性。**

确定性查数任务不应该因为预算不足就减少到无法覆盖关键业务的样本量。

**第二，历史结果复用必须有严格的依赖条件。**

至少需要校验：

- Agent 版本。
- Environment Snapshot。
- Case 输入。
- Tool 版本。
- 模型配置。
- 执行参数。

只有执行语义完全满足复用条件时，才可以复用历史结果。若只改变 Grader 版本，可以复用原始 Trace 和 Outcome，重新运行 Grader，而不需要重新调用 Agent。

## **9.3 实验成本预算配置**

建议每个 Experiment 都具备以下预算字段：

```
budget:
  max_trials: 500
  max_cost: 100
  currency: USD

  max_input_tokens: 5000000
  max_output_tokens: 1000000

  max_duration_seconds: 3600
  max_concurrency: 8

  retry_budget: 10
  grading_budget: 30
```

这是建议配置示例，不是 Compass 已确定的生产限额。

# **十、Report Engine：从评测结果到研发决策**

评测报告不能只是展示成功率的 Dashboard。

它应该回答五个问题：

1. 这次实验测试了什么？
2. 实验是否可靠地执行完成？
3. Agent 的能力发生了什么变化？
4. 哪些地方变好了，哪些地方退化了？
5. 是否应该发布？

## **10.1 报告的标准结构**

| 报告章节                   | 内容                |
| ---------------------- | ----------------- |
| Experiment Overview    | 实验目的、样本、版本、环境     |
| Execution Summary      | Trial 完成率、异常率、重试率 |
| Quality Scorecard      | 多维能力得分            |
| GSB Comparison         | 版本改善、持平、退化        |
| Stability Analysis     | 多次采样、波动、置信区间      |
| Cost & Latency         | Token、费用、P50/P95  |
| Failure Analysis       | 失败分类、Trace、根因假设   |
| Release Recommendation | 发布建议、风险和阻断项       |

建议把报告分为三种形态：

- 实验报告：面向研发，详细分析单次 Experiment。
- 版本对比报告：面向架构决策，比较 Baseline 与 Candidate。
- 发布报告：面向发布流程，输出明确的 Go / No-Go / Hold 结论。

## **10.2 Release Gate：发布决策机制**

建议采用：

**硬门槛 + 非劣效约束 + 目标收益 + 成本约束。**

| 判断维度    | 决策规则            |
| ------- | --------------- |
| 核心业务正确性 | 不允许违反已定义硬门槛     |
| 权限与数据隔离 | 不允许出现已确认的违规     |
| 其他核心能力  | 满足预设非劣效约束       |
| 优化目标能力  | 达到预期提升          |
| 执行稳定性   | 不出现不可接受的失败率变化   |
| 运行成本    | 不超过预算或成本红线      |
| 评判可信性   | 样本、Judge、环境证据完整 |

最终输出三种决策：

**GO**

满足发布条件

**HOLD**

证据不足或待复核

**NO-GO**

违反发布门槛

技术上采用 Policy-as-Code，把发布条件配置化，接入 CI/CD。对于高风险变更，保留人工审批和灰度发布机制。

# **十一、Compass 最终技术选型决策表**

前面讲的是架构设计。现在把它收敛到最重要的事情：Compass 到底选什么技术、自己做什么、不做什么。

## **11.1 核心模块选型**

| 模块        | 最终推荐                              | 选型理由                 |
| --------- | --------------------------------- | -------------------- |
| 应用语言      | Python                            | 与现有 Agent Runtime 一致 |
| 配置模型      | Pydantic                          | 类型约束、Schema 校验       |
| 实验配置      | YAML + JSON Schema                | 可读、可版本化              |
| 元数据存储     | PostgreSQL                        | 统一管理实验和任务状态          |
| JSON 配置   | PostgreSQL JSONB                  | 支持灵活实验参数             |
| 任务调度      | PostgreSQL Queue                  | 轻量、可靠、易治理            |
| 执行 Worker | Async Worker                      | 复用现有异步执行底座           |
| Agent 执行  | Compass Agent Runtime             | 避免重复实现               |
| 运行环境      | Snapshot + Namespace              | 隔离且可复现               |
| 代码执行      | Cloud Sandbox                     | 复用现有云端沙箱             |
| Trace     | OpenTelemetry + Structured Events | 标准化观测                |
| Evidence  | PostgreSQL + Object Storage       | 元数据与大对象分离            |
| Grader    | Python Protocol + Registry        | 可扩展、可组合              |
| LLM Judge | 统一 LLM Runtime                    | 统一模型接入和成本管理          |
| 统计分析      | Pandas + NumPy + SciPy            | 首期足够                 |
| 报告        | 结构化 JSON + Web Console            | 方便展示与自动化消费           |
| 发布门禁      | Policy-as-Code + CI/CD            | 自动判断、人工审批            |

## **11.2 哪些基础设施应该复用？**

这是 Compass 架构避免重复建设的关键。

| 已有或规划基础设施         | Eval Runtime 如何复用       |
| ----------------- | ----------------------- |
| 统一 LLM Runtime    | Agent 和 Judge 共用模型调用底座  |
| Tool Dispatcher   | 直接调用实际 Tool 能力          |
| Cloud Sandbox     | 隔离代码执行环境                |
| PostgreSQL        | 元数据、任务队列、配置、索引          |
| Async Worker      | Trial 与 Grading Task 执行 |
| Lease / Heartbeat | 长任务可靠运行                 |
| SSE               | 实验运行状态实时推送              |
| Memory Service    | Trial 独立 Namespace      |
| Trace 基础设施        | 复用 Span 和事件采集能力         |

这里我特别建议：不要为了 EvalOps 再建设一套独立的模型网关、工具执行器、Memory 系统和任务恢复框架。

Eval Runtime 是建立在 Compass 工程底座之上的专用能力层，而不是另一个 Agent 平台。

## **11.3 哪些东西暂时不引入？**

| 技术或方案            | 当前建议  | 原因                          |
| ---------------- | ----- | --------------------------- |
| 独立 Kubernetes 集群 | 暂不引入  | 现有 Sandbox 和 Worker 足够支撑初期  |
| Kafka            | 暂不引入  | PostgreSQL Queue 足够         |
| 独立数据仓库           | 暂不引入  | 初期数据规模和分析复杂度不需要             |
| 专用分布式计算引擎        | 暂不引入  | Pandas/SciPy 足够             |
| 通用商业评测平台         | 暂不引入  | Compass 的业务契约和 Runtime 深度定制 |
| 全量微服务拆分          | 暂不引入  | 增加部署、运维和调用复杂度               |
| 独立模型网关           | 不重复建设 | 复用统一 LLM Runtime            |

这些是首期架构取舍，不代表以后永远不需要。

# **十二、核心数据模型与模块接口**

前面的架构还需要落实到数据库层，否则很容易停留在模块框图。

我建议 PostgreSQL 作为第一阶段的统一元数据存储，按照领域划分数据表，不需要一开始就拆成独立数据库。

## **12.1 核心数据表**

| 表名                       | 职责        | 关键字段                                |
| ------------------------ | --------- | ----------------------------------- |
| `eval_datasets`          | 数据集定义     | id, version, status                 |
| `eval_cases`             | 测试样本      | id, dataset_id, input, contract_ref |
| `eval_experiments`       | 实验定义      | id, spec, status                    |
| `eval_variants`          | 实验组       | experiment_id, candidate_ref        |
| `eval_runs`              | 实验执行实例    | experiment_id, started_at, status   |
| `eval_trials`            | 最小执行单元    | case_id, variant_id, trial_no       |
| `eval_environments`      | 环境快照      | snapshot_id, manifest               |
| `eval_traces`            | Trace 元数据 | trial_id, trace_id, storage_ref     |
| `eval_outcomes`          | 最终执行结果    | trial_id, result, status            |
| `eval_graders`           | Grader 注册 | id, version, config                 |
| `eval_grading_tasks`     | 评判任务      | trial_id, grader_id, status         |
| `eval_grading_results`   | 评判结果      | status, score, evidence_refs        |
| `eval_metrics`           | 聚合指标      | run_id, metric_name, value          |
| `eval_comparisons`       | 版本对比      | baseline_id, candidate_id           |
| `eval_reports`           | 评测报告      | run_id, report_json                 |
| `eval_release_decisions` | 发布决策      | report_id, policy_version, decision |

这里有三个建模原则：

**1. 配置和运行数据分离。**

Experiment Spec 是实验配置，Eval Run 是一次实际执行。一个实验配置可以执行多次。

**2. Agent 执行结果和 Grader 结果分离。**

同一个 Trial 可以被多个 Grader 评判，也可以在 Grader 升级后重新评分。

**3. 所有关键数据都要有版本引用。**

不能只记录一个 `agent_version`。至少需要：

```
version_manifest:
  model: model_v3
  prompt: prompt_v8
  skill: skill_v5
  runtime: runtime_v12
  tools: tools_v6
  semantic: semantic_v4
  memory: memory_v3
  environment: snapshot_v12
  dataset: compass_eval_v1.3
  contract: contract_v1.2
  grader: grader_v1.5
```

这样才能回答：究竟是哪个组件变化导致了能力变化？

## **12.2 模块之间的接口边界**

建议定义以下核心接口：

| 接口                  | 输入                         | 输出               |
| ------------------- | -------------------------- | ---------------- |
| `create_experiment` | Experiment Spec            | Experiment ID    |
| `plan_experiment`   | Experiment ID              | Trial Task List  |
| `dispatch_trial`    | Trial ID                   | Execution Task   |
| `execute_trial`     | Trial + Environment        | Outcome + Trace  |
| `grade_trial`       | Outcome + Trace + Contract | Grading Result   |
| `aggregate_run`     | Run ID                     | Metric Set       |
| `compare_runs`      | Baseline + Candidate       | Comparison       |
| `generate_report`   | Comparison + Metrics       | Report           |
| `evaluate_release`  | Report + Policy            | Release Decision |

这样每个模块都有明确输入、输出和责任边界。

特别是 `grade_trial` 和 `execute_trial` 应当拥有独立的任务队列与状态管理。

# **十三、一个完整的 Compass 端到端执行实例**

把以上架构串起来，用之前讨论过的 Memory 消融实验作为案例。

目标：验证 Compass 的三种 Memory 策略哪一种更好。

**实验定义**

Ablation Experiment

# **Memory 策略消融实验**

测试样本

**30 Cases**

实验组

**3 Variants**

重复次数

**3 Trials**

总执行次数

**270 Trials**

**实验组**

| Variant A | Memory Disabled |
| --------- | --------------- |
| Variant B | Direct Recall   |
| Variant C | Layered Memory  |

### **第一步：创建 Experiment**

Experiment Manager 冻结：

- Dataset 版本。
- 30 个 Case。
- 三个 Memory Variant。
- Environment Snapshot。
- Grader 组合。
- 3 次重复执行。
- Token、金额、执行时间预算。

### **第二步：展开 Trial**

Planner 自动生成：

\\[ 30 \times 3 \times 3 = 270 \\]

个 Trial。

每个 Trial 具有唯一 ID，分别进入任务队列。

### **第三步：执行与环境隔离**

每个 Trial：

- 读取同一份业务数据快照。
- 使用独立 Session。
- 使用独立 Memory Namespace。
- 加载对应的 Memory 策略。
- 调用 Compass Agent Runtime。
- 采集完整 Trace。

三个 Variant 不能共享运行中产生的记忆状态，否则会造成实验污染。

### **第四步：Grader 执行**

使用多个 Grader：

| Grader        | 检查内容     |
| ------------- | -------- |
| Numeric       | 最终数值是否正确 |
| Memory Recall | 是否正确召回偏好 |
| Evidence      | 证据是否充分   |
| Rubric        | 是否正确使用记忆 |
| Trace         | 是否符合执行预算 |

各 Grader 独立运行，最终进行组合评判。

### **第五步：统计分析**

分析：

- 三组的单次成功率。
- 三组的全次通过率。
- 记忆召回准确率。
- 错误记忆采纳率。
- Agent Token 成本。
- P50/P95 延迟。
- 不同记忆类型的能力差异。

### **第六步：生成对比报告**

报告不只是说 A、B、C 哪个分数最高，还应该回答：

- Layered Memory 是否带来显著收益？
- 收益集中在哪些任务？
- 是否增加了 Token 和延迟？
- 是否引入新的记忆干扰？
- 是否值得增加系统复杂度？

### **第七步：形成研发决策**

最终结论可能是：

Layered Memory 提升复杂多轮任务的成功率，但增加了成本；简单任务收益不明显。因此，建议按任务复杂度动态选择记忆策略，而不是所有任务默认使用最重的记忆模式。

这就是评测执行系统的真正价值：从实验得到证据，从证据得到结论，从结论驱动架构优化。

# **十四、最终建设路线与优先级**

我不建议 Compass 一次性建设完整的 EvalOps 平台。

应该先解决可靠执行和可靠评判，再解决统计分析和自动化决策。

**P0：基础执行能力**

第一优先级

- Experiment Spec 和版本冻结
- Dataset / Case 管理
- Trial Planner 和 PostgreSQL Queue
- Worker Lease / Heartbeat / Retry
- 复用 Agent Runtime
- Outcome / Trace 持久化
- 基础 Code Grader

  交付标准：可以稳定、可恢复地跑完一批评测样本。

**P1：可靠评判与环境治理**

- Snapshot / Session / Memory 隔离
- Trace / Evidence Store
- Grader Registry / Engine
- LLM Judge 接入
- 组合 Grader
- Grader 重新评分

  交付标准：可以对 Agent 结果进行可靠、可追溯的自动评判。

**P2：统计分析与实验体系**

- Smoke / Regression / GSB / Ablation
- Multi-Trial
- 置信区间和显著性分析
- 成本核算
- 失败归因
- 版本对比报告

  交付标准：可以科学地回答版本是否进步，以及为什么进步或退化。

**P3：持续评测与研发闭环**

- CI/CD 自动触发
- 变更影响分析
- 自适应采样
- Badcase 自动回流
- Policy-as-Code
- 发布门禁和灰度

  交付标准：形成自动评测、研发迭代和发布决策闭环。

这里的优先级不是简单的开发顺序。例如 P0 就应该预留 Grader 独立执行和 Trace 引用能力，否则到 P1 时会面临较大的数据模型改造。

# **十五、最终架构决策清单：哪些已经明确，哪些还需要定案？**

这是我认为这次整理最重要的部分。

之前的讨论已经形成了比较明确的技术方向，但并不是所有内容都已经经过真实生产验证。因此，我建议把架构决策分成三类，避免课程中把建议误讲成已落地事实。

## **15.1 已经明确的架构原则**

架构原则已明确

| 决策项      | 明确结论                                          |
| -------- | --------------------------------------------- |
| 系统定位     | 轻量化 Eval Runtime                              |
| Agent 执行 | 复用 Compass Agent Runtime                      |
| 实验抽象     | Experiment → Run → Trial                      |
| 执行与评判    | 独立解耦                                          |
| 任务调度     | 异步 Worker                                     |
| 任务可靠性    | Lease + Heartbeat + 幂等 + 恢复                   |
| 环境隔离     | Snapshot + Session/Memory Namespace + Sandbox |
| 证据管理     | Trace 与 Evidence 分离                           |
| Grader   | 多范式、可组合、可重新执行                                 |
| 统计分析     | 多次采样、配对对比、分层统计                                |
| 发布决策     | 硬门槛 + 非劣效 + 收益 + 成本                           |

## **15.2 推荐采用的具体技术方案**

推荐选型，待工程验证

| 领域       | 推荐方案                       |
| -------- | -------------------------- |
| 核心语言     | Python                     |
| 配置与校验    | Pydantic                   |
| 元数据数据库   | PostgreSQL + JSONB         |
| 调度       | PostgreSQL Queue           |
| 异步执行     | 现有 Async Worker            |
| Trace    | OpenTelemetry              |
| Evidence | PostgreSQL + 对象存储          |
| Sandbox  | 现有 Cloud Sandbox           |
| Grader   | Python Protocol + Registry |
| Judge    | 统一 LLM Runtime             |
| 统计       | Pandas + SciPy             |
| 发布       | Policy-as-Code + CI/CD     |

这些是我建议最终在课程中给出的 Compass 技术选型结论，而不是声称这些模块都已经在生产中完整部署。

## **15.3 还需要进一步做技术决策的事项**

待定案

| 决策问题                        | 我的建议                |
| --------------------------- | ------------------- |
| PostgreSQL Queue 是否需要独立队列表？ | 建议独立，避免与业务任务队列耦合    |
| Trial 是否支持动态追加？             | 支持，但必须保留实验预算和采样策略版本 |
| Trace 是否全部存储？               | 元数据全部保留，大对象按策略存储    |
| Grader 是否允许并行？              | 允许，显式声明依赖关系         |
| Grader 结果是否允许覆盖？            | 不允许覆盖历史版本，采用追加式记录   |
| 环境快照是否全部物理复制？               | 不需要，优先不可变共享快照       |
| 评测是否支持实时看板？                 | 支持，复用 SSE           |
| 统计分析是否独立服务？                 | 首期不拆，独立模块即可         |
| 发布决策是否完全自动化？                | 首期自动给出建议，高风险保留 HITL |

特别是 Grader 结果的追加式管理，我建议明确为系统约束：

同一个 Trial 可以有 Grader v1.0、v1.1 的两份结果，历史判定不能被新版本覆盖。否则无法解释历史报告为什么发生变化。

# **十六、我对第39课最终架构的建议**

如果要把这些内容讲给有2～3年经验、准备转型 AI Agent 工程的后端研发人员，我认为最值得讲透的不是每个组件的技术细节，而是五个架构决策。

# **01**

**为什么必须引入 Experiment 抽象？**

因为评测不只是执行一个 Case，而是对 Dataset、Agent、Environment、Contract、Grader 和 Sampling 的受控实验。

# **02**

**为什么执行与评判必须解耦？**

因为一次 Agent Trial 可以被不同 Grader 反复评判，评判失败不应该导致 Agent 重跑。

# **03**

**为什么 Snapshot、Trace、Evidence 是基础设施？**

因为没有可复现的环境和可追溯的证据，就无法获得可信的评测结论。

# **04**

**为什么不能只看一个成功率？**

因为 Agent 具有非确定性、多路径执行和多维质量约束，必须进行多次采样、分层统计和配对对比。

# **05**

**为什么评测最终要连接研发发布？**

因为评测不是为了产生分数，而是为了证明版本是否变好、风险是否可控，以及是否应该发布。

## **最终架构总结**

我会把 Compass EvalOps 的架构定位总结为一句话：

# **以 Experiment 为中心，以 Trial 为执行单元，以 Trace/Evidence 为事实依据，以 Grader 为质量判定器，以 Analytics 为结论生成器，以 Release Policy 为决策出口。**

底层复用 Compass Runtime、PostgreSQL、异步 Worker 和 Cloud Sandbox，不重复建设 Agent 基础设施。

完整闭环：

**01**

**定义质量契约**

Dataset / Case / Contract

**02**

**创建受控实验**

Experiment / Variant / Snapshot

**03**

**可靠执行任务**

Scheduler / Worker / Runner

**04**

**采集事实证据**

Trace / Outcome / Evidence

**05**

**组合自动评判**

Code / State / LLM / Human

**06**

**统计分析对比**

Metrics / GSB / Ablation / Statistics

**07**

**形成发布决策**

Report / Release Gate / HITL

闭环

## **最后一个建议：第39课的架构内容怎么收敛成 PPT？**

我建议最终把 Compass 架构实战部分控制在 8～9 页，而不是把每个模块都讲成独立的技术介绍。

| 页码 | PPT 主题                 | 重点                                      |
| -- | ---------------------- | --------------------------------------- |
| 1  | Compass EvalOps 整体架构   | 七大模块、控制平面与执行平面                          |
| 2  | Experiment 统一抽象与数据模型   | Experiment / Run / Trial                |
| 3  | 评测执行引擎与可靠调度            | Queue / Worker / Lease / Resume         |
| 4  | 评测环境隔离与可复现机制           | Snapshot / Namespace / Sandbox          |
| 5  | Trace 与 Evidence 全链路管理 | OTel / Evidence Store                   |
| 6  | Grader Engine 架构与组合评判  | Registry / Engine / Multi-Grader        |
| 7  | 多模式评测与统计分析             | Regression / GSB / Ablation / Stability |
| 8  | 成本控制与对比评测报告            | Budget / Metrics / Failure Analysis     |
| 9  | Compass 技术选型与版本发布决策    | Go / Hold / No-Go                       |

**我的核心建议：第39课不要讲成一门“评测平台开发课”，而要讲成一门“如何构建可信的 Agent 实验与决策系统”的工程架构课。**

这会让第38课的质量标准与第39课的执行系统形成非常清晰的前后关系，也更能体现企业级 Agent 工程实践的价值。

如果接下来继续深化，我建议优先把这套架构变成一份正式的 Compass EvalOps 技术架构设计文档，进一步明确模块职责、核心表结构、接口契约、时序图和关键技术决策。

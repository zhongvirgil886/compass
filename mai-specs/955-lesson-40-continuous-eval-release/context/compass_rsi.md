Compass DataAgent 自进化 MVP 技术方案
目标：基于现有 EvalOps 和 PromptOps，让 Compass DataAgent 跑通从线上 Badcase 发现、智能诊断、优化任务生成、Prompt / Skill 候选迭代、自动评测，到人工审核发布的完整自进化闭环。

我重新结合 Compass 目前的架构和已经确定的技术取舍做了一次收敛。

先说结论：这次不建设一套独立的 EvolutionOps 大平台，也不重复实现已有的评测系统、Prompt 管理系统和 Agent Runtime。

我建议只增加一条轻量的 Evolution Pipeline（自进化流水线），用异步 Worker 串联现有能力。
0. 方案设计原则
Compass 目前已经具备：
现有能力	本方案直接复用
Agent Runtime	Agent 执行、Run / Step、Tool Dispatcher
Trace / Evidence	生产执行轨迹、工具调用、执行证据
PromptOps	Prompt 资产、版本、依赖、审批、发布、回滚
Skill Runtime	Skill Loader、渐进式加载、Skill 执行链路记录
EvalOps Dataset	Dataset、Eval Case、Feature
Evaluation Standard	Ground Truth、Rubric、Evaluation Criteria
Grader Engine	Code / LLM Judge / Custom Evaluator
Evaluation Runtime	实验执行、采样、评测结果
Analytics / Report	统计分析、版本对比、评测报告
PostgreSQL	元数据、持久化、异步任务队列
因此，本次真正新增的不是九个微服务，而是五项业务能力：
1. Badcase Mining & Diagnosis：Badcase 发现、智能判定、归因治理。
2. Evaluation Dataset Curation：Badcase 转化为评测样本，增量扩充 Dataset。
3. Evolution Task：优化目标、Prompt / Skill 优化任务管理。
4. Candidate & Experiment：候选生成、实验管理、结果筛选。
5. Human Review & Release：人工审核、版本治理、发布到 PromptOps。
一、整体技术架构：一条流水线，五个核心环节
现有系统 · 复用
生产数据入口
Agent Runtime

生产 Run / Trace / Outcome

人工反馈

Badcase 录入 / 纠错 / 标注



新增 ①
Badcase Mining & Diagnosis

采集 → 信号筛选 → JEV 判断 → 聚类 → 根因归因 → 人工复核
新增 ②
Dataset Curation

典型 Case 提取 → 金标准补充 → 去重 → 审核 → Dataset 新版本
新增 ③
Evolution Task

选择问题 → 确定优化对象 → 设定目标与约束 → 创建优化任务
新增 ④
Candidate Generation & Experiment
Prompt Optimizer

GEPA 式反思、诊断、定向修改

Skill Evolver

经验抽取、Skill 编译、修订


生成候选 → 调用现有 EvalOps → Baseline / Candidate 对照 → 结果筛选
新增 ⑤
Human Review & Release

优化报告 → 人工 Review → 版本确认 → PromptOps 发布 → 生产生效

新版本进入生产，继续采集 Trace，形成下一轮进化


这里有三个明确的系统边界：
- Evolution Pipeline 不接管 Agent 执行，仍然调用原有 Agent Runtime。
- Evolution Pipeline 不实现新的 Grader 和评测执行器，直接调用 EvalOps。
- Evolution Pipeline 不直接修改生产 Prompt / Skill，而是通过 PromptOps 管理候选版本和最终发布。
二、第一部分：线上 Badcase 回捞与治理
这是整个自进化系统的入口。

我的建议不是简单地把生产失败的 Trace 全部交给 LLM 分析，而是建立一套高信号筛选 + JEV 智能判定 + 异步归因的处理机制。
2.1 Badcase 从哪里来？
第一版支持四类输入。
来源	具体信号	处理方式
生产 Trace	工具失败、超时、重试过多、执行异常	自动采集
线上质量信号	评测分数下降、关键 Rubric 失败	自动采集
用户反馈	差评、纠错、重复追问、人工投诉	自动关联 Trace
人工提交	研发、分析师、业务专家提交典型问题	手工录入
不建议把所有正常 Trace 都交给 JEV。

先利用已有系统信号筛出候选：
- Outcome = Failed。
- Tool Error / SQL Error。
- 超时、异常重试。
- 关键 Rubric 未通过。
- 用户明确纠错。
- 相同任务出现明显质量退化。
这些信号只负责发现候选，不直接代表 Badcase。
2.2 JEV：智能判定与归因
建议把 JEV 定位成 Badcase Analyzer，而不是一个简单的分类器。

输入：
- User Query。
- Agent Trace。
- Tool Call 和 Tool Result。
- Final Answer。
- Evaluation Result。
- 用户反馈（如果存在）。
输出统一结构：
badcase_analysis:
  is_badcase: true

  failure_type: reasoning_error

  root_cause:
    category: prompt
    description: >
      将渠道 GMV 下降直接归因为营销活动失败，
      缺少独立证据。

  affected_asset:
    type: prompt
    id: gmv_analysis_prompt
    version: v1.2

  evidence:
    - trace_step: 12
      reason: 缺少因果验证

  severity: high
  business_impact: high
  confidence: 0.91

  suggested_action:
    type: prompt_optimization
    description: >
      增加事实、推断、假设的区分约束。


建议 JEV 采用四步判断：
1. 真实性判断：是否确实存在质量问题？
2. 失败分类：属于意图理解、指标语义、检索、SQL、推理、工具还是输出问题？
3. 根因归因：问题来自 Prompt、Skill、Tool、数据、模型还是 Runtime？
4. 改进建议：是否值得优化 Prompt / Skill，建议修改什么？
这里有一条重要原则：

JEV 可以提出归因，但必须提供 Trace Evidence；不能仅凭模型猜测认定 Prompt 或 Skill 有问题。

对低置信度、重大业务影响、可能涉及数据或权限问题的案例，进入人工复核，不允许自动生成修改生产资产的任务。
2.3 Badcase 聚类与归因治理
单条 Badcase 只是一个问题样本，真正有价值的是发现系统性问题。

建议第一版采用：
- Embedding 相似度聚类。
- 失败类型规则归类。
- 根因标签归并。
- 同一资产版本关联。
不需要先建设复杂的聚类平台。

例如：
Badcase	失败现象	归因
BC001	把相关性当因果	推理约束不足
BC002	缺少反事实验证	推理约束不足
BC003	活动效果归因过度	推理约束不足
BC004	SQL 字段不存在	Schema / Tool 问题
最终形成一个问题簇：

Cluster: attribution_reasoning_overclaim

关联 20 条 Badcase，根因指向同一个 Prompt / Skill，生成一个优化任务。
2.4 Badcase 的人工治理
建议只设置三个状态：
- Pending Review：等待审核。
- Confirmed：确认是有效 Badcase。
- Rejected：不是问题或证据不足。
人工可以：
- 修正 JEV 归因。
- 修改失败类型。
- 补充正确预期。
- 调整优先级。
- 合并或拆分问题簇。
JEV 的判断结果和人工修正结果都要保留，后续可以用于校准 JEV。
三、第二部分：Badcase 如何增量进入 Eval Dataset？
这是整个方案里非常重要的一环。

如果线上发现了问题，却没有把它沉淀成新的评测样本，那么下一次优化很可能再次犯同样的错误。

但也不能把所有 Badcase 无条件加入评测集，否则很容易产生重复样本、错误金标和评测集污染。

我建议增加一个很轻量的 Badcase → Eval Case 晋升流程。
3.1 转化流程
Confirmed Badcase

已经经过 JEV 判断或人工确认

Case Extraction

提取 Query、上下文、关键证据、失败步骤

Ground Truth Construction

补充标准答案、预期条件、评价 Aspect

Human Review

审核样本有效性、金标和评价标准映射

New Dataset Version

加入回归评测集，生成不可变 Dataset 版本


3.2 哪些 Badcase 值得进入评测集？
建议采用三个判断条件：
判断条件	具体要求
代表性	能代表一种真实、可复现的失败模式
可评价	能提供 Ground Truth 或明确 Rubric
有增量价值	不是现有 Dataset 的重复样本
特别注意：有些 Badcase 可以用于问题分析，却无法获得可靠金标准。

例如某个开放式归因问题，没有足够业务证据证明唯一原因。这种样本可以保留为诊断案例，但不能伪造一个确定答案加入确定性评测集。
3.3 Dataset 的增量管理
建议不新建 Dataset 管理系统，直接复用现有 EvalOps Dataset。

只补充一个 Dataset Curation 能力：
- Badcase 转 Eval Case。
- 样本去重。
- Feature 和失败类型标记。
- 金标准及评测标准关联。
- 人工审核。
- Dataset Version 发布。
这里建议明确区分：
Dataset 类型	用途	是否参与 Prompt 优化
Development / Regression	候选生成、日常回归	可以
Holdout	独立效果验证	不参与反复调优
Badcase 新增样本默认进入 Development / Regression 集；经过独立审核和版本规划后，才能调整 Holdout 的内容。

不能让 Optimizer 在每轮实验中看到全部 Holdout 的答案，再据此修改 Prompt。
四、第三部分：Evolution Task——如何从问题变成优化任务？
这里不建议建设一个复杂的自动规划 Agent。

MVP 中，JEV 负责诊断，优化任务由简单的规则和 LLM 辅助生成，人工可以确认或调整。
4.1 什么情况下创建优化任务？
满足以下条件：
- Badcase 已经确认。
- 问题已经完成初步归因。
- 找到了明确的 Prompt / Skill 优化对象。
- 有对应的评测样本或可用的评测标准。
- 优化目标可以度量。
例如：
Evolution Task 示例：GMV 归因推理优化
任务 ID：EVO-001
待执行

字段	定义
问题来源	20 条归因 Badcase
根因	将相关性误判为因果关系
优化对象	gmv_analysis_prompt
当前版本	v1.2
优化目标	提高推理严谨性
约束	查数准确率不得下降
评测集	Attribution Dataset v1.3
优化方式	GEPA 式反思与候选生成
最大迭代	5 轮
4.2 优化对象怎么确定？
这里建议采用一个简单的归因映射规则：
根因类别	优化对象
指令缺失、推理约束不足	Prompt
缺少稳定分析方法、执行步骤	Skill
工具参数或描述错误	Tool（第一版只记录，不自动修改）
Schema / 指标口径错误	业务语义层治理
数据缺失或 SQL 权限错误	数据或 Runtime 治理
模型自身能力不足	暂不纳入本轮自进化
第一版只让 Prompt 和 Skill 两类问题真正进入自动优化流程。

其他问题可以形成治理 Issue，但不能强行通过修改 Prompt 来解决。
五、第四部分：Prompt / Skill 候选生成与优化实验
这是整个系统真正产生改进的环节。

我建议共用一个实验流程，但保留两种候选生成策略。
5.1 Prompt Optimizer：自动优化 Prompt
参考 GEPA，不需要完整复刻。

最小机制：
1. 获取当前 Prompt 和对应 Badcase。
2. 获取 Grader 的分项得分及诊断反馈。
3. LLM 分析 Prompt 中缺失或冲突的指令。
4. 形成明确的优化假设。
5. 生成 2～3 个 Prompt Candidate。
6. 进入 EvalOps 执行对照评测。
例如：

原 Prompt 没有明确要求区分事实、推断和假设。

优化候选可以分别尝试：
- Candidate A：增加证据约束。
- Candidate B：增加因果验证步骤。
- Candidate C：增加竞争性假设检查。
这样可以通过实验识别真正有效的修改，而不是让 LLM 一次性重写整个 Prompt。
5.2 Skill Evolver：自动生成和修改 Skill
参考 Evo-Harness，重点不是把失败案例写进 Skill，而是从多个执行案例中提取可复用的方法。

建议采用：
Trace + Badcase + Successful Examples
                  |
                  v
          Experience Extraction
                  |
                  v
           Candidate Memory
                  |
                  v
            Skill Compiler
                  |
                  v
            Skill Candidate
                  |
                  v
          EvalOps 验证复用效果


Candidate Memory 最小结构：
lesson: 归因分析不能把相关性直接视为因果
trigger: 用户询问经营指标下降原因
evidence:
  - trace_001
  - trace_002
scope: GMV 归因分析
suggested_skill_change:
  - 增加竞争性假设
  - 增加证据验证步骤


Skill 的更新方式只需要支持四种：
- Add：新增 Skill 或经验规则。
- Revise：修改现有 Skill。
- Merge：合并重复能力。
- Skip：放弃无价值经验。
结合 Compass 现有 Skill 包结构，第一版优先修改经过授权的经验规则、references/ 和 templates/ 内容，生成候选 Skill Package。

有两类内容必须保护：
- SKILL.md 中的核心安全边界、权限约束和强制执行规则。
- scripts/ 中的参数校验、权限检查和安全代码。
Skill Evolver 只能生成 Candidate Patch，不得直接覆盖生产文件。
5.3 实验执行：直接复用现有 EvalOps
这里千万不要再做一个 Grader Engine 或 Evaluation Runtime。

只需要增加一个 Evolution Experiment Adapter，将优化实验转换为现有 EvalOps 能够执行的 Experiment Spec。

实验必须锁定：
实验配置	需要固定的内容
Baseline	当前 Prompt / Skill 版本
Candidate	候选版本
Dataset	Dataset Version
Ground Truth	金标准版本
Evaluation Standard	评测标准版本
Grader	Grader 版本
Environment	模型、Tool、Context、Runtime 配置
建议采用一个简单的两阶段评测漏斗：
第一阶段：Smoke Evaluation

少量代表性样本，快速筛选候选
- 先验证目标 Badcase 是否得到修复。
- 检查硬约束。
- 淘汰明显无效候选。
  
  第二阶段：Regression Evaluation
  
  完整回归 Dataset + 独立 Holdout 验证
- 检查目标指标是否提升。
- 检查其他关键能力是否退化。
- 比较成本、延迟和稳定性。
  只有通过全部质量门槛的 Candidate，才能进入人工 Review。

第一版每轮生成 2～3 个候选即可，不需要复杂的 Pareto 搜索，也不需要 RL。
六、第五部分：Prompt / Skill 版本治理与人工 Review 发布
这是整个闭环的最后一个关键环节。

我的建议是：PromptOps 仍然是 Prompt / Skill 生产资产的唯一管理和发布入口。Evolution Pipeline 只负责生成候选、验证候选，不拥有直接修改生产资产的权限。
6.1 候选版本如何管理？
建议复用 PromptOps 现有的资产版本机制。

新增一个 Candidate → Draft Version 的转换流程：
Candidate

LLM 生成的候选内容，尚未经过完整验证。

Experiment Verified

已通过 EvalOps 评测，有完整实验报告。

PromptOps Draft Version

创建不可变的候选资产版本，附带 Diff、实验报告和来源。

Human Review

人工检查修改内容、评测结果、安全边界和适用范围。

Release / Rollback

审批后发布到生产，异常时回退到上一版本。


6.2 Prompt 和 Skill 的版本治理重点
治理项目	Prompt	Skill
内容 Diff	指令修改差异	Skill 文件修改差异
父版本	Parent Prompt Version	Parent Skill Version
优化来源	Badcase / Evolution Task	Experience / Badcase
评测证据	Prompt Evaluation	Skill Evaluation
依赖关系	模型、Context、Tool	Tool、Reference、Template
发布	PromptOps	PromptOps 统一资产发布入口
回滚	切换 Prompt Release	切换 Skill Package Version
如果现有 PromptOps 尚未覆盖 Skill Package 的版本发布，只需要增加一个轻量的 Skill Asset Adapter，复用相同的 Draft、Review、Release、Rollback 流程，不另建一套 SkillOps 平台。

另外，生产 Run 必须记录实际加载的 Prompt / Skill 版本及内容摘要，保证后续可以回放和追溯。
6.3 人工 Review 页面最少展示什么？
不要做复杂的审批中心，第一版一张 Review 页面就够了。
Evolution Review · EVO-001
GMV 归因推理优化
待审核

1. 优化来源

20 条 Badcase，主要问题：相关性误判为因果关系。

2. 资产修改
Baseline
v1.2

Candidate
v1.3


3. 评测结果
指标	Baseline	Candidate
推理严谨性	1.3	1.8
证据充分性	1.5	1.9
查数准确性	2.0	2.0
4. 必须检查
- Prompt Diff
- 失败案例修复情况
- 回归评测结果
- Skill / Tool 依赖
- 安全边界
查看审批设计

示例数据，仅用于说明页面结构。

人工可以批准、拒绝或者要求重新优化。批准后由 PromptOps 执行正式发布。
七、实验管理与报告：不要只保存一个最终分数
这一部分建议最大程度复用现有 EvalOps 的 Experiment 和 Report 能力。

Evolution Pipeline 只需要增加一层「优化任务与实验关联」。
7.1 实验管理对象
建议区分三个概念：
对象	作用
Evolution Task	一次优化目标，例如提升归因质量
Candidate	一份具体的 Prompt / Skill 候选版本
Experiment	对 Baseline 和 Candidate 进行的一组评测实验
关系是：
Evolution Task
    ├── Candidate A
    │      └── Experiment A
    ├── Candidate B
    │      └── Experiment B
    └── Candidate C
           └── Experiment C


一个优化任务可以产生多个 Candidate；每个 Candidate 可以有多次评测记录。

不建议把 Evolution Task 和 EvalOps Experiment 混为一个对象。前者管理「为什么优化、优化什么」，后者管理「怎么执行评测」。
7.2 实验报告应该包含什么？
建议在现有 EvalOps 报告上增加 Evolution Summary，不另做一套报告引擎。
报告模块	需要展示的内容
优化目标	预期提升的指标、质量门槛
问题来源	Badcase 数量、问题类型、根因
Candidate 对比	Baseline / Candidate 版本及 Diff
目标指标	优化前后得分、提升幅度
回归分析	其他指标是否退化
Case 分析	修复案例、新增失败案例
成本分析	Token、评测成本、响应时间
结论	通过、未通过、需要人工判断
后续动作	发布、继续优化、放弃候选
尤其建议报告中保留三类 Case：
- Fixed Cases：原来失败、现在通过。
- Regression Cases：原来通过、现在失败。
- Unchanged Cases：修改前后结果没有变化。
这样人工 Review 不需要重新翻 Trace，就能看到优化到底改变了什么。
7.3 实验状态管理
MVP 只需要简单状态机：
Created
Running
Completed
Selected
Reviewing
Released

异常分支：Failed / Rejected / Cancelled / Rolled Back

八、最小领域模型与数据表
不要为了自进化再建一个复杂数据库。

Compass 已经使用 Python + PostgreSQL，我建议直接在现有业务库增加少量表，Trace 和大文件仍然引用现有存储。
数据表	核心字段	说明
evolution_badcases	id、trace_id、type、root_cause、severity、status	Badcase 主表
badcase_analyses	badcase_id、jev_result、evidence、confidence	JEV 分析结果
badcase_clusters	id、failure_pattern、asset_id、count	问题聚类
badcase_cluster_members	cluster_id、badcase_id	聚类关联
evolution_tasks	id、target_asset、objective、constraints、status	优化任务
evolution_candidates	id、task_id、parent_version、content_ref、diff	候选版本
evolution_experiments	id、task_id、candidate_id、eval_experiment_id、status	实验关联
dataset_case_proposals	badcase_id、eval_case_id、review_status	Badcase 转评测样本审批
注意：
- Prompt Version 继续使用 PromptOps 的现有表。
- Skill Version 优先复用 PromptOps 资产版本机制；如未支持，只增加轻量适配。
- Eval Experiment、Trial、Grading Result 继续使用 EvalOps 现有模型。
- Release、Audit、Approval 优先复用 PromptOps 现有能力。
不建议再复制一套 Prompt Registry、Dataset Registry、Experiment Registry。
8.1 Badcase 和 Evolution Task 的状态
Badcase：
NEW
  ↓
ANALYZING
  ↓
CONFIRMED / REJECTED
  ↓
CLUSTERED
  ↓
REVIEWED
  ↓
PROMOTED_TO_DATASET / LINKED_TO_TASK


Evolution Task：
CREATED
  ↓
GENERATING
  ↓
EVALUATING
  ↓
CANDIDATE_SELECTED
  ↓
HUMAN_REVIEW
  ↓
RELEASED


允许失败、拒绝和取消，并且每个状态都保留操作记录。
九、异步任务执行：第一版不需要复杂基础设施
整个流程会涉及 JEV 分析、聚类、批量标注、Prompt 生成、Skill 编译、评测执行等耗时操作。

这些操作都不应该阻塞生产请求。

但 MVP 没必要引入 Kafka、Temporal 或独立任务编排平台。

建议复用 Compass 现有 PostgreSQL 和 Worker 机制：
Evolution Worker Pipeline
PostgreSQL Task Queue

Badcase Analysis / Clustering / Dataset Curation / Evolution Task / Candidate Evaluation

Badcase Worker

JEV 判定、抽取、聚类

Evolution Worker

Prompt / Skill 候选生成

Evaluation Worker

调用现有 EvalOps

Report Worker

结果汇总与报告生成


PostgreSQL Persistence

Task State / Retry / Lease / Heartbeat / Result


建议统一使用：
- 异步任务入队。
- Worker Lease 和 Heartbeat。
- 失败重试和幂等处理。
- 超时与取消。
- 任务状态持久化。
对于已有 EvalOps 的 Grading Worker 和 Scheduler，直接复用，不重复实现。
十、核心治理要求：MVP 必须守住的六条红线
这一部分我建议明确写入技术设计规范。
治理事项	必须遵守的规则
评测独立性	Optimizer 不能修改 Dataset 金标、Evaluation Standard、Grader
版本一致性	每次实验必须锁定 Prompt、Skill、Model、Tool、Dataset 等版本
候选隔离	Candidate 只能在实验环境运行，不能直接修改生产资产
Skill 安全	禁止修改核心安全规则、权限约束和校验脚本
发布控制	经过人工 Review 才能进入正式 PromptOps Release
可追溯性	每次修改必须关联 Badcase、优化假设、实验结果和发布记录
此外还有一个特别重要的要求：

Prompt / Skill 的优化不能改变 Agent Runtime 的安全边界。

例如：
- 不能通过 Prompt 放宽只读 SQL 约束。
- 不能通过 Skill 自动获得额外 Tool 权限。
- 不能改变租户数据隔离规则。
- 不能通过优化修改安全校验脚本。
这些约束必须由 Runtime 和 Tool Dispatcher 强制执行，而不能依赖 Prompt 自觉遵守。
十一、MVP 实施顺序：建议分四个里程碑
我不建议第一期同时把 Prompt 和 Skill 两条链路全部做完。

先把 Prompt 跑通，再复用这套实验、版本和发布机制扩展 Skill。
M1：Badcase 发现与治理
第一优先级

- Trace 自动回捞。
- JEV Badcase 判断和归因。
- 异步批量分析、聚类、打标。
- 人工录入和复核。
- Badcase 管理页面。
  
  交付：形成可信、可治理的 Badcase 库。

M2：Dataset 增量扩充 + Prompt Evolution
- Badcase 转 Eval Case。
- 人工审核金标准。
- Dataset 版本发布。
- GEPA 风格 Prompt Candidate 生成。
- 复用 EvalOps 执行对照实验。
  
  交付：跑通第一个 Prompt 自主优化闭环。

M3：实验报告 + PromptOps 发布
- Candidate 对比和结果筛选。
- 自动生成 Evolution Report。
- 人工 Review。
- PromptOps Draft / Release。
- 生产版本追踪和回滚。
  
  交付：完成 Prompt 从 Badcase 到生产发布的全链路。

M4：Skill Evolution
- Experience Extraction。
- Candidate Memory。
- Skill Compiler / Evolver。
- Skill Package Diff。
- Skill 复用评测和人工发布。
  
  交付：形成 Prompt + Skill 双进化能力。


十二、最终 MVP 范围：做什么、不做什么
为了避免项目膨胀，我建议把边界明确下来。
能力	MVP
生产 Trace 回捞	做
JEV 智能 Badcase 判断	做
异步归因、聚类和标注	做
人工 Badcase 录入与审核	做
Badcase 转 Eval Dataset	做
Prompt 自动生成与优化	做
Skill 经验提取与编译	做
Baseline / Candidate 实验	做
自动生成实验报告	做
人工 Review 与 PromptOps 发布	做
Skill 版本管理与发布	做
RL / 模型权重自进化	不做
复杂多策略搜索	不做
自动修改 Runtime 代码	不做
完整 Evolution Archive 平台	不做
自动修改金标准和评测标准	禁止
十三、最终交付物：Compass 自进化 MVP 应该长什么样？
我建议第一版只做四个业务页面，不要建设一个庞大的自进化控制台。
1. Badcase Center

问题列表、JEV 分析、根因聚类、人工标注、Dataset 晋升。


2. Evolution Tasks

优化目标、Prompt / Skill 对象、候选版本、实验进度和状态。


3. Evolution Reports

Baseline / Candidate 对比、指标变化、Badcase 修复、回归案例、成本分析。


4. Review & Release

资产 Diff、评测证据、人工审批、PromptOps 发布、版本回滚。



最终完整闭环
Compass DataAgent Evolution Loop
Production Trace / Human Feedback

JEV Badcase Mining & Diagnosis

Badcase Review & Dataset Increment

Prompt Evolution

GEPA 思路

Skill Evolution

Evo-Harness 思路


EvalOps Experiment & Report

Human Review

PromptOps Release → Production Runtime

持续采集新反馈，开启下一轮进化


我认为这才是 Compass 现阶段最合适的方案：
- 不重复建设已经完成的 EvalOps。
- 不重建已有的 PromptOps 和 Skill Runtime。
- 不引入复杂的独立进化平台。
- 用 JEV 和异步 Worker 完成 Badcase 发现与归因。
- 用两种 Optimizer 完成 Prompt / Skill 候选生成。
- 用现有 EvalOps 完成实验和效果验证。
- 用人工 Review + PromptOps 完成版本治理与生产发布。
第一阶段最重要的验收标准不是系统里有多少模块，而是能否选取一个真实的 DataAgent Badcase，完成从问题发现、根因定位、Prompt 优化、评测验证、人工审批，到生产版本发布的完整闭环。

这条链路跑通以后，再扩展 Skill 自进化。这样投入最小，工程风险最低，也最容易真正交付业务价值。
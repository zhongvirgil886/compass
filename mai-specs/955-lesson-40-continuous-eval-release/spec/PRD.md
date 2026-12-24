# PRD：第 40 课｜持续评测与受控自进化（Evolution Pipeline MVP）

> 状态：已定稿（通过两轮多 Agent 交叉评审） | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 负责人：andy

[返回需求简报](../BRIEF.md) · [高保真交互原型](prototype/index.html)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - Compass 第 36–39 课已交付完整 EvalOps 基座：候选样本库（`web.evalops_case`）、评测集与金标准 v4（`web.evalops_set` / `evalops_gold_*`）、评估标准 v4（`web.evalops_standard_version`）、单评测集实验与异步试次执行（`web.evalops_experiment` / `evalops_job` / `agent.evalops_trial`）及不可变分析报告修订（`web.evalops_report_revision`）；同时 PromptOps（`agent.prompt_*`）已统一托管平台 Prompt 文件与内置 Skill 包（`skills/<slug>/*`）。
  - 当前系统在「问题发现 → 资产调优 → 独立验收 → 受控发布」上存在四处断层：
    1. **线上问题发现靠手工**：Chat 界面缺少用户差评/纠错入口，线上异常 Run 与 EvalOps 失败试次未能自动沉淀为结构化 Badcase 队列，也缺少带 Trace 证据的自动诊断与归因分组；
    2. **Badcase 难以安全回流评测集**：发现问题后缺乏按来源区分的去重与 `validation` 分区锁定机制，且现有 `splitForPublish()` 在非固定分区集上会重洗 `test` 分区，存在污染 Holdout 的风险；
    3. **资产优化实验易污染生产且存在安慰剂风险**：现有 EvalOps 只能引用已发布 PromptOps 快照号，无法以内存覆盖验证未发布候选；且 `TrialRunService` 当前未装配 `tasks/*/system.md` 与内置 Skill（`load_skill`），直接改动这些文件在试次中不会生效；
    4. **受控发布与回滚缺少独立通道**：PromptOps 现有 `action="all"` 会打包全库所有未发布草稿（存在并发误发风险），`action="file"` 不签发 `snapshot_no` 无法纳入快照回溯；缺少聚合「问题来源 + 资产 Unified Diff + Baseline/Candidate 对比（含 Uncomparable）+ 独立 Holdout 终检 + 安全校验」的人工审阅发布台。
- **目标**：
  - 不新建独立 EvolutionOps 平台，不重复建设 EvalOps 裁判/执行器或第二套 Prompt 注册表，在现有 **EvalOps** 与 **PromptOps** 之上增加一条轻量的 **受控进化流水线（Evolution Pipeline）**，贯通「问题回捞与诊断 → 评测集 Validation 增量晋升 → 选定 PromptOps 资产创建进化任务 → 反思候选生成与两阶段 EvalOps 串行验证 → Holdout 独立终检 → 人工审阅、PromptOps 单目标原子发布与精准回滚」完整闭环。
  - **核心业务取舍**：每次进化任务**必须先从 PromptOps 显式选定具体的 1 个优化目标资产**（白名单内可编辑的 Prompt Markdown 文件，或无脚本内置 Skill 包的可编辑 Markdown 文件），并在预检阶段强校验该资产在目标评测集方法中真实消费，在运行阶段通过 `consumed_override_paths` 实测回执杜绝安慰剂实验。
- **成功指标（MVP 验收口径）**：
  - 能在 Compass 真实环境中选取至少 1 个真实 Badcase（支持 Chat 用户纠错、生产异常 Run 或 Validation 评测失败回捞），跑通「AI 问题诊断器归因 → 人工确认 → 增量晋升至 Validation 评测集且零污染 Holdout → 选定 PromptOps 目标 Prompt 资产 → 产出 2–3 个候选补丁并经 Smoke + Full Validation 对比 → 显式触发 Holdout 独立终检 → 平台管理员批准单目标原子发布至 PromptOps 新快照（不误发无关草稿）→ 验证单目标精准回滚」全链路；
  - 同套流水线支持选定 PromptOps 无脚本内置 Skill Markdown 资产（如 `skills/anomaly_attribution/SKILL.md` 或 `references/*.md`），通过全包只读上下文反思、包级静态校验与安全护栏产出候选补丁，并在 EvalOps 试次中经纯内存只读 `load_skill` 真实加载生效；
  - 候选实验全程零修改生产 `prompt_head` 与 `prompt_file.draft_body`，优化器全程零接触 Holdout（`test` 分区）数据，Holdout 终检默认限跑 1 次且不暴露逐题明细。

> **术语澄清（与草案 `context/compass_rsi.md` 的差异）**：Compass 现有系统中 **JEV** 特指 System-1 意图分流决策模型（`JEV 意图分流` 评测集）。为避免域内命名冲突，本 PRD 将负责 Trace 质量判定与根因归因的 LLM 分析组件统一命名为 **AI 问题诊断器（Badcase Analyzer）**，复用平台通用 LLM Provider 执行，不调用 JEV 决策模型。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 业务分析师 / 终端用户 | Chat 回答出现查数不准、口径偏差或推理越界 | 作为业务分析师，我希望在已完成回答底部点击「反馈问题」填写原因与期望结论，并留在对话页收到明确确认，以便问题关联 `run_id` 自动进入治理队列。 | FR-01 |
| US-02 | 质量负责人 / EvalOps 维护者 | 线上出现失败/异常 Run 或 Validation 评测失败试次 | 作为质量负责人，我希望系统按同权限高信号规则回捞问题，由 AI 问题诊断器结合 Trace 证据输出失败分类、根因与目标资产建议，并按规则实时分组，以便快速识别系统性问题。 | FR-02, FR-03, FR-04 |
| US-03 | 质量负责人 / EvalOps 维护者 | 确认了可复现、有客观评价依据的典型 Badcase | 作为质量负责人，我希望一键将已确认问题按来源去重并永久锁定加入目标评测集草稿的 `validation` 分区，再复用既有金标 v4 抽屉完成复核发布，确保绝不污染 `test` 留出集。 | FR-05, FR-C03 |
| US-04 | AI 算法工程师 / 研发人员 | 针对某组归因问题优化特定 Prompt 或 Skill 资产 | 作为算法工程师，我希望创建进化任务时先从 PromptOps 白名单显式选定 1 个可编辑 Prompt 或 Skill 文件、配置结构化的 EvalOps v4 目标指标与防退化硬约束，经串行 Smoke 与 Full Validation 对比后，再发起 Holdout 独立终检验证泛化效果。 | FR-06, FR-07, FR-08, FR-09 |
| US-05 | 平台管理员（PromptOps 负责人） | 候选通过 Validation 与 Holdout 验收 | 作为平台管理员，我希望在审阅页逐项核对真实 Unified Diff、固定基线下的四分类案例变化、安全自检与 Holdout 聚合结论后，单目标原子发布至 PromptOps（绝不误发他人草稿），并在需要时精准回滚该文件而不影响其他已发布资产。 | FR-10, FR-11, FR-12 |

---

## 3. 总体业务流程

### BF-01：线上问题回捞、AI 诊断治理与 Validation 评测集晋升

**参与者与起止**：终端用户 / 质量负责人；从 Chat 反馈、生产失败/异常 Run、Validation 评测失败试次或手工录入触发，至 Badcase 确认并晋升至目标评测集 `validation` 草稿（或发起进化任务）结束。

```mermaid
flowchart LR
    S1["生产失败/异常 Run"] --> ING["高信号回捞与幂等去重"]
    S2["Chat 用户差评纠错"] --> ING
    S3["Validation 评测失败试次<br/>(严禁回捞 Test 分区)"] --> ING
    S4["人工手工录入"] --> ING
    ING --> ANA["AI 问题诊断器<br/>四步判定 + 必附 Trace 证据"]
    ANA --> GRP["实时规则分组视图<br/>资产 + 失败类型 + 根因"]
    GRP --> REV{"人工复核"}
    REV -->|拒绝| REJ["标记 Rejected<br/>保留 AI 原始结论"]
    REV -->|确认| CON["标记 Confirmed<br/>修正字段自动重分组"]
    CON --> PRO{"可评价性与来源判断"}
    PRO -->|仅作诊断参考| DIAG["留作诊断案例<br/>禁止伪造金标"]
    PRO -->|可评价且未在目标集| SET["锁定写入 Validation 草稿<br/>exposure=exposed"]
    SET --> GOLD["跳转既有 Gold v4 抽屉复核发布"]
    CON --> EVO["创建进化任务 BF-02"]
```

**流程说明**：三类权限自洽来源加手工录入经去重入库（FR-01、FR-02），严禁回捞 `test`（Holdout）分区失败试次（BR-01）；异步调用 AI 问题诊断器产出带 Trace/判分证据的结构化诊断（FR-03）；按 `(affected_asset_path, failure_type, root_cause_category)` 实时聚合问题簇视图，人工修正任一字段自动重分组并保留 AI 原始结论（FR-04）；已确认且可评价的样本按来源契约（v2/v3）写入目标评测集草稿并永久锁定在 `validation` 分区（FR-05、FR-C03），复用既有 Gold v4 复核流程。

### BF-02：选定 PromptOps 资产的受控进化、两阶段评测、Holdout 终检与原子发布

**参与者与起止**：算法工程师（`evalops.manage`）与平台管理员（`promptops_manage`）；从 PromptOps 白名单选定 1 个目标资产开始，经 1 轮反思生成、串行 Smoke + Full Validation 对照、人工审阅、显式 Holdout 独立终检，至单目标原子发布或精准回滚结束。

```mermaid
flowchart LR
    T["从 PromptOps 白名单选定 1 个资产<br/>Prompt 或无脚本 Skill Markdown"] --> CFG["锁定基线快照 / 评测集 / 结构化约束"]
    CFG --> PRE{"预检校验<br/>可编辑 + 方法兼容 + 无 Holdout 泄露?"}
    PRE -->|失败| FIX["阻断并说明原因"]
    PRE -->|通过| BASE["串行确认 Baseline Validation 评测"]
    BASE --> OPT["反思补丁生成器 (1 轮 2-3 候选)<br/>仅读 Validation 与 Badcase 反馈"]
    OPT --> GUARD["静态校验 + 安全护栏<br/>Prompt 模板 / Skill 全包校验"]
    GUARD -->|违规| DROP["标记 rejected_guardrail"]
    GUARD -->|通过| S1["Stage 1: 串行 Smoke 评测<br/>内存覆盖 + 核验 consumed_override_paths"]
    S1 -->|未消费/未改善/触硬门禁| DROP
    S1 -->|Top 1 晋级| S2A["Stage 2a: Full Validation 回归<br/>计算四分类与对比结论"]
    S2A --> HREV{"人工审阅 Validation 报告与 Diff"}
    HREV -->|退回重优(累计≤3轮)| OPT
    HREV -->|拒绝| REJ["标记 Rejected"]
    HREV -->|发起 Holdout 独立终检(限 1 次)| S2B["Stage 2b: Test 分区终检<br/>仅展示聚合指标"]
    S2B -->|门禁未过(禁用退回与发布)| REJ
    S2B -->|终检通过| REL["平台管理员单目标原子发布<br/>不触碰他人草稿 + 签发新 snapshot_no"]
    REL -->|线上异常| RB["单目标精准回滚至 previous_file_version"]
```

**流程说明**：默认单轮步进执行（每次启动跑 1 轮，最多经人工退回累计 3 轮），同一进化任务在任意时刻最多占用 1 个活跃 `evalops_job` 槽位以兼容工作区并发上限（BR-07）；Stage 2a 仅在 Validation 完成回归与四分类对比（FR-08、FR-09），Holdout 后置为人工显式触发的准发布终检（Stage 2b）且仅展示聚合指标、限跑 1 次（BR-01）；所有轮次的 Unified Diff 始终以 `baseline_snapshot_no` 为左基准（FR-10）；最终发布与回滚均使用 PromptOps 单目标原子快照接口（FR-11、FR-12、FR-C02）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 终端用户在 Chat 查看已完成且含 `run_id` 的助手回答，点击「有帮助」或「反馈问题」 | `run_id`、态度（`helpful` / `issue`）、问题类型（查数不准/口径偏差/推理越界/未按要求交付/其他）、期望结论说明（选填） | 仅校验 `module.analysis` 及本人对该会话/Run 的访问权（不要求 `evalops.manage`）。快速在 Web 落盘用户反馈记录；当态度为 `issue` 时自动写入本工作区 Badcase 队列（来源 `user_feedback`，暂存问题摘要、回答摘要与 `run_id`，将 `prompt_generation`/`active_skill_ids` 等轨迹拉取延后至 FR-03 异步补齐以防阻塞 Chat）。同一用户对同一 `run_id` 重复提交执行幂等更新。提交后留在 Chat 页展示用户态确认，仅对具备 `evalops.manage` 权限的用户附带跳转问题中心入口。 | 持久化反馈并更新当前轮次按钮态；`issue` 反馈进入工作区 Badcase 队列。 | FR-03, BR-08 |
| FR-02 | 质量负责人在「EvalOps → 受控进化 → 问题中心」点击「同步异常问题」，或点击「手工录入问题」 | 同步参数（来源勾选：生产异常 Run / Validation 评测失败试次、时间窗、数量上限）或手工录入表单（标题、用户问题、实际回答、期望行为、可选资产路径） | 1. **生产异常 Run 回捞**：复用 `evalops.manage` 授权下的 Agent Run 列表读取能力（扩展筛选 `status='failed'` 或 `reason_code` 非空），只采集异常 Run，不跨权读取 ContextOps 平台表；<br>2. **EvalOps 失败试次回捞**：查询工作区内 `partition = 'validation'` 且终判 `verdict='failed'` 或 `hard_gate_failed=true` 的试次（**硬性排除 `partition = 'test'` Holdout 试次**）；<br>3. **手工录入**：校验标题与问题非空后写入 `source_kind='manual'`；<br>4. **幂等去重**：按 `(workspace_id, source_kind, source_ref)` 唯一去重，已存在记录跳过并统计跳过数。 | 返回新增数与跳过重复数；问题列表展示新入库记录（初始状态 `new`）。 | FR-03, BR-01, BR-03 |
| FR-03 | 用户对新问题点击「AI 诊断」或批量选中触发「批量 AI 诊断」 | `badcase_id` 列表、诊断 LLM Provider ID（必须为平台已启用 `kind='llm'` 模型，严禁使用 JEV `decision` 模型） | Web 将状态置为 `analyzing` 后异步调用 Agent 无状态内部诊断端点；Agent 按当前权限拉取关联 Run 的 Trace/Tool 摘要、`prompt_generation`、`active_skill_ids`（或使用 EvalOps 试次观测/手工文本），执行四步判定：<br>1. 真实性判定（`is_badcase`）；<br>2. 失败分类（`intent`/`semantic`/`retrieval`/`sql`/`reasoning`/`tool`/`output`）；<br>3. 根因类别（`prompt`/`skill`/`tool`/`semantic_data`/`model`/`runtime`）及受影响 PromptOps 资产路径建议（对照白名单标明是否可自动优化）；<br>4. 改进建议与置信度（0–1），**强制输出至少 1 条 Trace 步骤或裁判依据证据**（无证据或置信度 `< 0.70` 标记 `low_confidence=true`）。<br>结果落库至 `badcase_analyses`，Badcase 推进为 `pending_review`。 | 写入不可变 AI 原始诊断记录；问题中心实时分组视图按 `(affected_asset_path, failure_type, root_cause_category)` 自动归并计数。 | FR-02, FR-04, BR-03 |
| FR-04 | 质量负责人在问题中心查看列表或「按问题簇」分组视图，并打开详情抽屉复核 | 审核动作（`confirm` / `reject`）、人工修正字段（`failure_type`、`root_cause_category`、`affected_asset_path`、`severity`、`expected_behavior`、`review_note`） | 1. 列表页支持在「问题列表」与「按问题簇（动态按 `affected_asset_path + failure_type + root_cause_category` 聚合）」两种视图间切换，不另建独立簇维护表；<br>2. 详情抽屉对照展示原始问题、Trace/判分证据、AI 原始诊断（只读保留）与人工治理表单；<br>3. 确认/拒绝后写入人工治理字段并更新状态为 `confirmed`/`rejected`，修改三元组字段自动重新归入对应问题簇；AI 原始诊断记录保持不可覆盖；<br>4. 仅 `confirmed` 且根因属于 `prompt`/`skill`、且资产在可优化白名单内的问题/问题簇开放「发起进化任务」入口，其余根因明确提示转交对应治理模块。 | 更新 Badcase 治理状态与实时分组；保留 AI 与人工双轨对比数据。 | FR-03, FR-05, FR-06 |
| FR-05 | 质量负责人对 `confirmed` 状态 Badcase 点击「晋升至评测集」 | `badcase_id`、可评价性（`evaluable` / `diagnostic_only`）、目标评测集 `set_id`（需处于 `draft` 或允许自动执行 `next` 创建新草稿，且支持 `run_answer`/`run_search`）、基础元数据（可选 `stratum`、`tool_budget`、`history_status`） | 1. 若选择 `diagnostic_only`，仅将 Badcase 标记为诊断参考，不写入评测集；<br>2. 若选择 `evaluable`，按来源严格校验与转换：<br>&nbsp;&nbsp;- `eval_failure`：若已归属目标评测集直接阻断去重；跨集时直接复用原 `case_id` 并通过 `evalops_family_usage` 核验该 `family_id` 未命中目标集 `test` 分区；<br>&nbsp;&nbsp;- `prod_anomaly` / `user_feedback`：有可回查 `run_id` 时复用第 36 课 Run 采样生成 `source_kind='run'`（v2，按 `task_id` 去重）；原 Run 不可见时降级转 `manual` v3 并脱敏；<br>&nbsp;&nbsp;- `manual`：按 v3 契约写入 `evalops_case`（`namespace='evolution'`、`external_id=badcase_id`，按标准化题干 SHA-256 去重）；<br>3. 将样本写入目标评测集草稿，**强制固定 `partition = 'validation'` 且 `exposure = 'exposed'`**，写入 `evolution_dataset_proposals` 追溯记录，并引导跳转既有评测集 **Gold v4 金标准复核抽屉** 完成答案填写、确认与版本发布（不伪造 `evalops_import_batch`）。 | 目标评测集草稿新增锁定在 `validation` 分区的成员；Badcase 标记已晋升并展示目标集与金标复核直达链接。 | FR-C03, BR-01, BR-02 |
| FR-06 | 算法工程师点击「新建进化任务」（或从已确认的 Prompt/Skill 问题簇一键发起） | 任务名称、来源已确认 Badcase ID 列表（可选）、**目标资产类型（`prompt` / `skill`）与 PromptOps 白名单内的单个可编辑文件路径**、基线 PromptOps 快照号（`baseline_snapshot_no`）、目标冻结 v4 评测集版本（限 `run_answer` 或 `run_search`，自动带出锁定标准 v4）、执行模型与裁判模型、**结构化优化目标与防退化约束**（`primary_metric`、`min_target_delta`、`zero_new_gate_failures`、`max_regression_cases`、`protected_dimensions`）、Smoke 抽样配置（Validation 关联题或分层限量 + 种子）、每轮候选数（2–3） | 1. 通过面向 `evalops.manage` 的只读资产目录端点加载基线快照下的 PromptOps 文件列表，按白名单分组展示可编辑 Prompt 与无脚本内置 Skill Markdown，置灰禁用只读包成员及未登记资产（Default-Deny）；<br>2. 执行服务端创建预检：<br>&nbsp;&nbsp;- 目标路径存在于基线快照、在可编辑白名单内且与评测集方法兼容（BR-04、BR-05）；<br>&nbsp;&nbsp;- 评测集已冻结 v4、含有效 `validation` 分区与绑定标准 v4；若目标 Skill 声明依赖数据库工具（`database_read`），校验目标评测集 Validation 样本不全是带 `scope_ref` 的纯无库样本；<br>&nbsp;&nbsp;- 校验关联 Badcase 的 `case_id`/`family_id` 均不命中目标集 `test` 分区；同时查询 `web.evalops_family_usage` 检查目标集 `test` 分区是否存在 `tuning`/`exposed` 重叠（若存在标为 `holdout_contaminated` 并提示风险）；<br>&nbsp;&nbsp;- 锁定任务 `repeatCount = 1`、总轮次上限 3 轮、`baseline_file_version` 与 `baseline_file_sha256`。 | 预检通过后创建 `evolution_tasks`（状态 `created`），所有基线指纹与约束不可篡改。 | FR-07, FR-08, BR-01, BR-04, BR-05 |
| FR-07 | 算法工程师在任务详情页点击「启动优化」（第 1 轮）或审核退回后点击「开始下一轮优化」（累计 ≤ 3 轮） | `task_id`、可选人工指导意见（退回重优时填写，限 Validation 问题方向） | 1. 每次触发执行 **1 轮**优化（默认不自动连跑多轮）；<br>2. 调用 Agent 无状态候选生成端点（复用 `ModelService`），输入**严格限定**为：当前基准正文（第 1 轮为基线正文，后续轮为上一轮基准正文）、关联已确认 Badcase 诊断、最近一轮 **Validation** 失败试次裁判理由与分项得分及人工指导意见（**物理隔离，绝不读取或传入任何 `test` Holdout 题面、金标或试次信息**）；<br>3. 按资产类型执行反思生成与护栏：<br>&nbsp;&nbsp;- **Prompt 资产**：GEPA 风格反思，输出结构化 `hypothesis` 与 2–3 个定向局部改动候选补丁，运行 `validate_template` + `FORBIDDEN_RULE` 校验；<br>&nbsp;&nbsp;- **Skill 资产**：额外只读加载同包 `skills/<slug>/*.md` 全包上下文，输出结构化 `lesson_summary`、`hypothesis` 与 2–3 个候选补丁（若诊断根因位于同包其他文件，允许输出 `operation='skip'` + `suggested_target_path` 提示切换目标文件），运行 `validate_skill_package_tree`（Frontmatter、L1≤100/L2≤2200/L3≤2000 Token 上限、禁 `{{}}`、包内相对路径引用闭包）+ `FORBIDDEN_RULE` 校验；<br>4. 所有候选统一计算**相对于 `baseline_snapshot_no` 基线正文的完整 Unified Diff**；未通过静态或安全护栏的候选标记 `rejected_guardrail` 并展示具体违规原因，不进入评测。 | 写入本轮 `evolution_candidates`（含假设、Diff、校验状态与 `lesson_summary`）；若存在有效候选则进入串行评测。 | FR-08, BR-01, BR-04, BR-06 |
| FR-08 | 候选通过静态与安全护栏后自动入队执行（串行调度），以及人工在 Validation 审阅通过后显式点击「发起 Holdout 独立终检」 | `task_id`、候选 ID 列表、阶段（`baseline_smoke` / `candidate_smoke` / `baseline_validation` / `candidate_validation` / `baseline_holdout` / `candidate_holdout`） | 1. **严格串行调度**：Evolution 编排器保证单个进化任务在任意时刻**最多持有 1 个活跃 `evalops_job`**，遇工作区 `MAX_ACTIVE_JOBS_PER_WORKSPACE=2` 满槽时排队等待而非报错失败，且 Evolution 发起的子 Job 不污染手工 `web.evalops_experiment` 列表；<br>2. **内存覆盖零污染执行**：所有候选 Job 在内部受控 `target_config` 中携带 `baseline_snapshot_no + prompt_overrides: { [target_asset_path]: candidate_body }`，复用既有 EvalOps 试次队列、租约、预算熔断与裁判引擎，全程不写入 `prompt_file.draft_body` 与 `prompt_head`；<br>3. **两阶段 + 准发布 Holdout 终检**：<br>&nbsp;&nbsp;- **Stage 1（Smoke）**：在 Validation 抽样子集上串行跑 Baseline（可复用）与各候选；核验 `consumed_override_paths`——若候选全部试次对目标资产命中为 0，标记 `asset_not_consumed` 告警阻断；按目标指标与硬门禁选出最优 Top 1 晋级（其余标 `smoke_failed`）；<br>&nbsp;&nbsp;- **Stage 2a（Full Validation）**：仅对晋级候选在完整 Validation 分区运行 Baseline（可复用）与 Candidate Job；<br>&nbsp;&nbsp;- **Stage 2b（Holdout 独立终检）**：仅在人工审阅 Validation 对比后显式触发，在同一 `(task_id, set_id, set_version)` 上**默认限跑 1 次**；<br>4. **异常子任务处理**：若任一子 Job 终态为 `review_required`、`partial_failed` 或 `cancelled`，对应候选标记 `incomplete_eval`，阻断自动晋级或发布，并提供直达该 Job 复核/重试入口。 | 写入 `evolution_experiments` 关联每阶段真实 `evalops_job_id` 与不可变 `evalops_report_id`；生产资产零变动。 | FR-09, FR-C01, BR-01, BR-06, BR-07 |
| FR-09 | 同一阶段下 Baseline Job 与 Candidate Job 均完成判分后自动汇总 | `task_id`、`candidate_id`、Baseline 与 Candidate 的 EvalOps 报告及试次判分记录 | 在现有 EvalOps 报告基础上生成不可变的 **Evolution 对比汇总**：<br>1. **四分类逐题对照（Validation 分区）**：按相同 `case_id` 交集计算：`Fixed`（双侧均有效终判：Base `failed` → Cand `passed`）、`Regression`（Base `passed` → Cand `failed`）、`Unchanged`（双侧有效且判定一致）、`Uncomparable`（任一侧为 `invalid`/`infra_failed`/`cancelled`/`review_required`/`unjudged`）；Validation 每条案例支持钻取原 EvalOps 试次详情；<br>2. **真实 v4 指标对比**：按 `pass_rate`、`avg_score`、真实 v4 量规原始档位均分（`ratings[criterion_id]` 剔除 `N/A` 的 0–2 均分）、安全硬门禁失败数及平均 Token/耗时展示差值；<br>3. **Holdout 聚合脱敏呈现**：对 Stage 2b Holdout 仅展示聚合通过率、相对基线差值、有效率与安全硬门禁状态，**不展示 Holdout 逐题列表与钻取入口**；<br>4. **确定性四态机器建议结论**：<br>&nbsp;&nbsp;- 任一侧 `validRatio < 0.85`、存在未完成复核、或 `asset_not_consumed` → `INVALID`（结果无效）；<br>&nbsp;&nbsp;- 新增任意硬门禁失败、`regression_count > max_regression_cases`、受保护维度降幅超容忍、Holdout 污染或未通过 → `GATE_FAILED`（门禁未通过）；<br>&nbsp;&nbsp;- 通过全部硬约束且 `net_fixed >= 1` 且 `primary_metric` 增量 ≥ `min_target_delta` → `READY_FOR_REVIEW`（建议人工审阅）；<br>&nbsp;&nbsp;- 其余持平或弱改善边界态 → `NEEDS_DECISION`（待人工权衡）。 | 持久化对比汇总至 `evolution_candidates.comparison_json`；任务状态推进至 `candidate_selected` / `human_review`。 | FR-08, FR-10, BR-07 |
| FR-10 | 用户进入任务详情页「审阅与发布」标签 | `task_id`、`candidate_id` | 聚合呈现发布前全部必查证据：<br>1. 优化来源（关联 Badcase 数量、根因摘要、优化假设；Skill 额外展示 `lesson_summary` 与目标重定向建议）；<br>2. 资产修改（基线快照号、目标路径、**始终以基线快照为左基准的行级 Unified Diff**、静态校验与安全护栏通过项）；<br>3. 评测对比证据（Validation 四分类明细 + Holdout 聚合终检结果 + Token/耗时变化）；<br>4. **4 条发布前必查清单（默认全部未勾选，人工逐项确认后方解锁发布按钮）**与审批说明输入框；<br>5. 操作按钮：「发起 Holdout 独立终检」（尚未跑过 Holdout 时突出引导）、「批准并发布到 PromptOps」（仅平台管理员可用且需全选必查项 + 已通过 Holdout 或明确无 Test 分区）、「退回继续优化」（弹窗填写指导意见，仅限 Validation 方向；若本任务已消耗同版本唯一 1 次 Holdout 终检且未通过，则禁用「退回继续优化」与发布按钮，仅允许「拒绝候选」归档并另建新任务/新版评测集，彻底防止聚合信号试错与状态死胡同）、「拒绝候选」。 | 记录审阅意见、操作人、时间及退回/拒绝状态。 | FR-11, BR-01, BR-08 |
| FR-11 | 平台管理员完成必查项勾选、点击「批准并发布到 PromptOps」并在二次确认弹窗确认 | `task_id`、`candidate_id`、`release_note`、幂等键 | 1. 服务端实时校验操作人同时具备工作区 `evalops.manage` 与 **Platform Admin (`promptops_manage`)** 权限，核验必查清单已确认且幂等键未重复；<br>2. 调用 Agent PromptOps 新增的 **单目标原子快照发布接口（FR-C02）**：在 `PromptHead` 行锁下核对 `target_asset_path` 当前生产版本等于任务 `baseline_file_version` 且该路径无未发布人工草稿（不匹配则返回 `409` 并发冲突并提示基于最新快照重跑），仅原子写入 `target_asset_path` 新 `PromptVersion` 并基于当前 `prompt_head` manifest 签发带新 `snapshot_no` 的不可变代次，**绝不触碰或连带发布其他文件的 `draft_body`**；<br>3. 持久化 `released_snapshot_no`、`released_file_version`、`previous_file_version`、`previous_snapshot_no`，任务更新为 `released`，同步写入 Web 审计日志。 | PromptOps 生产 `prompt_head` 仅切换目标文件至新版本并产生新快照号；任务展示已发布快照及精准回滚入口。 | FR-10, FR-12, FR-C02, BR-08 |
| FR-12 | 平台管理员在已发布任务详情页点击「回滚目标资产」、填写必填回滚原因并二次确认 | `task_id`、`rollback_reason`（必填）、幂等键 | 1. 服务端实时复核 **Platform Admin (`promptops_manage`)** 权限与 `rollback_reason` 非空；<br>2. 调用 Agent PromptOps **单目标精准回滚接口（FR-C02）**：基于当前 `prompt_head` manifest，仅将 `target_asset_path` 恢复至 `previous_file_version` 并签发新的不可变恢复快照号 `rollback_snapshot_no`（**不误伤本任务发布后其他无关文件的新发布版本**）；<br>3. 任务更新为 `rolled_back`，记录回滚操作人、原因、时间与恢复快照号，同步写入 Web 审计日志。 | 生产目标资产立即回退至发布前版本，其他无关资产保持不受影响；审计完整可查。 | FR-11, FR-C02, BR-08 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-C01（变更 EvalOps 执行适配器与目标配置） | Evolution 内部调度器发起 `run_answer` 或 `run_search` 试次 | 内部受控 `target_config`（在现有 `EvalTargetConfig` 上扩展仅内部 Evolution 可写的 `prompt_overrides: Record<string, string>` 与 `target_asset_paths: string[]`） | 原行为：Web `targetSchema` 拒绝未知字段；Agent `adapters.py` 仅加载已发布 `prompt_snapshot_no`，且 `TrialRunService` 未装配 `tasks/*/system.md` 与内置 Skill（`load_skill`）。<br>本次行为：<br>1. Web 内部 Evolution 派发通道允许传递 `prompt_overrides`（普通手工建单入口继续拒绝）；<br>2. Agent `_prompt_snapshot_context` 支持在 `base_generation` 之上叠加只读内存 `prompt_overrides`（自动重算任何受影响的成员映射，绝不写 DB）；<br>3. `TrialRunService` 在隔离试次中启用无副作用的 `deliverable` 预测（不依赖 live `ExecutionJournal`），按预测得到的 `deliverable`（为 `existing`/`clarify` 时按 `task_type` 确定性回落至 `business_qa` 或 `data_analysis`）装配 `tasks/{resolved_task}/system.md`；并在无 `scope_ref`（`tools_prov` 可用）时授予纯内存 Skill 装配 `capability_grants={"database_read"}`，从 `(base_generation + prompt_overrides)` 纯内存构建无脚本内置 Skill 清单、注入 L1 目录并开放纯内存只读 `load_skill` 工具（零写 DB、零写 NFS、零脚本执行；Skill 候选生成器上下文明确告知 Trial 可用工具子集）；<br>4. 在 `evalops_observation.environment_manifest_json` 落盘 `resolved_task`、`applied_override_paths`、`prompt_overrides_digest` 与 **`consumed_override_paths`**（本次试次实际渲染或被 `load_skill` 命中的覆盖路径）。 | 白名单内所有 Prompt 与无脚本 Skill 资产在 EvalOps 试次中真实生效并具备可机检消费回执。 | FR-06, FR-08, BR-05, BR-06 |
| FR-C02（变更 Agent PromptOps 受控读写契约） | EvalOps 资产选择器读取目录/基线正文，或平台管理员批准进化发布/回滚 | 只读查询参数（`snapshot_no`、`path`）或原子发布/回滚载荷（`target_path`、`content`、`expected_base_version`、`note`、`request_id`） | 原行为：`/v1/promptops/*` 全部读接口仅限平台管理员；`action="all"` 会连带发布全库所有草稿；`action="file"` 不分配 `snapshot_no`；`action="restore"` 会整库覆盖其他无关文件新版本。<br>本次行为：<br>1. 在 `/v1/evalops/prompt-assets` 新增面向 `evalops.manage` 的**只读已发布快照资产目录与正文接口**（绝不读取任何未发布 `draft_body`），服务端返回白名单判定结果（`asset_type`、`editable`、`read_only_reason`、`compatible_methods`）；<br>2. 新增平台管理员专用的**单目标原子快照发布**（`POST /v1/promptops/controlled-release`）与**单目标精准回滚**（`POST /v1/promptops/controlled-rollback`），在 `PromptHead` 锁下仅操作目标路径并签发新 `snapshot_no`，隔离第三方草稿与无关资产。 | `evalops.manage` 可安全选资产做实验；平台发布与回滚实现单文件级原子隔离。 | FR-06, FR-11, FR-12, BR-04, BR-08 |
| FR-C03（变更 EvalOps 评测集发布分区锁定） | 评测集执行 `publish` 冻结新版本，且集内存在 Badcase 晋升成员（`exposure='exposed'` 或显式锁定 `validation`） | 目标 `set_id` 成员列表 | 原行为：`splitForPublish()` 在 `plan.fixed_partitions !== true` 时按哈希重洗全集 `validation`/`test` 分区，可能把晋升 Badcase 洗入 `test` 或把既有 `test` 洗入 `validation`。<br>本次行为：晋升写入草稿时强制置 `partition='validation'`、`exposure='exposed'`；升级 `splitForPublish()`：所有 `exposure='exposed'` 成员永久锁定于 `validation`，且若该评测集存在历史冻结版本，已有历史 `test` 成员分区保持锁定不被重洗。 | 增量晋升 Badcase 后重新发布评测集，保证新样本 100% 落在 `validation` 且既有 `test` Holdout 零变动。 | FR-05, BR-01, BR-02 |
| FR-C04（变更 EvalOps 页面顶栏导航） | 用户进入 `/t/:t/w/:w/admin/evalops` | URL Hash `#evolution/...` | 原行为：6 个顶栏页签。本次在「分析报告」右侧新增第 7 个带图标页签 **「受控进化」（`#evolution`）**，内部包含两个二级页签：「问题中心」（`#evolution`）与「进化任务」（`#evolution/tasks`），点击任务进入面包屑详情页（`#evolution/tasks/:taskId`）。既有 6 个页签零破坏。 | 统一在 EvalOps 内形成评测到受控进化的完整产品入口。 | FR-02, FR-06, FR-10 |

---

## 5. UI 视觉与交互

### UI-01：EvalOps「受控进化」工作台与 Chat 反馈入口

**设计依据**：严格遵循 [PROTOTYPE_BASELINE.md](../../../_ui/PROTOTYPE_BASELINE.md) 与 [ui-style-guide.md](../../../../docs/ui-style-guide.md) 绘制的高保真静态原型 [交互原型](prototype/index.html)（支持 `file://` 直接打开；底部隔离 `.proto-bar` 一键切换默认态、加载态、问题中心空态、进化任务空态、资产不兼容报错、非平台管理员禁用、发布确认弹窗与 Chat 反馈入口；全部界面文字与 §8 最终文案表逐字一致）。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| EvalOps 顶栏第 7 页签「受控进化」 | 变更 | 复用宿主 44px 高度与 16px 图标样式；下方二级页签仅保留 2 项：「问题中心」「进化任务」，任务详情采用返回面包屑而非平级页签。 | FR-C04 |
| 问题中心 — 操作栏、筛选栏与分组视图 | 新增 | 筛选：来源、状态、根因；视图切换：「问题列表」「按问题簇（实时聚合）」。右侧操作：「手工录入问题」（弹出真实录入抽屉）、批量「AI 诊断」（列表勾选后可用）与主按钮「同步异常问题」。 | FR-02, FR-03, FR-04 |
| 问题中心 — 问题表与详情抽屉（640px） | 新增 | 表格含复选框、编号与摘要、来源、失败类型、根因与建议资产、置信度、状态、操作。点击任意行动态渲染该条目的原始问题、Trace/判分证据、只读 AI 原始诊断与人工治理表单；非 Prompt/Skill 根因时「发起进化任务」禁用并说明原因。 | FR-03, FR-04 |
| 问题中心 — 晋升至评测集弹层 | 新增 | 切换「可评价并入集（Validation）」与「仅保留诊断参考」时动态显隐目标评测集与基础元数据字段，展示去重提示与 C-05 约束文案；提交后引导跳转既有评测集 Gold v4 复核抽屉。 | FR-05 |
| 进化任务 — 列表与新建抽屉（960px，Ant Design Drawer） | 新增 | 列表展示任务编号、目标资产、基线快照与评测集、最优候选表现、状态。新建抽屉分三组：<br>1. **目标优化资产（来自 PromptOps）**：锁定基线快照 + 白名单资产树（只读包成员与非白名单项置灰带后缀「（只读不可优化）」）；<br>2. **评测集与结构化防退化约束**：选择 `run_answer`/`run_search` 冻结集、结构化配置主目标指标（真实 v4 维度）、最小提升阈值、安全硬门禁零新增、最大退化题数与受保护维度；<br>3. **关联已确认问题来源** + `details` 默认收起的高级参数（Smoke 上限、抽样种子、每轮候选数）。底部固定预检提示、「执行预检」「创建任务」。 | FR-06, BR-05 |
| 进化任务详情 — 顶部状态条与 3 个标签页 | 新增 | 顶部面包屑返回任务列表，展示目标资产、基线快照、绑定评测集与中文状态徽标。3 个标签页严格命名：<br>1. **候选与实验**：展示 1 轮生成假设（Skill 额外展示 `lesson_summary` 与同包重定向快捷按钮）、静态与安全护栏状态、串行 Smoke → Full Validation → Holdout 终检阶段进度及可钻取的 Validation EvalOps Job 链接；<br>2. **对比报告**：展示 Validation 指标与真实 v4 分项（如「证据与推理质量」「内容正确性」）、Holdout 聚合终检卡片（无逐题列表），以及可按 **Fixed / Regression / Unchanged / Uncomparable** 筛选的 Validation 逐题对照表；<br>3. **审阅与发布**：展示**始终对照基线快照的真实 Unified Diff**、中文结论标签、**4 条默认未勾选的发布前必查清单**、审批说明，以及「发起 Holdout 独立终检」「批准并发布到 PromptOps」「退回继续优化（弹窗输入指导意见）」「拒绝候选」「回滚目标资产（弹窗必填回滚原因）」。 | FR-07–FR-12 |
| Chat 助手回答底部反馈栏 | 新增 | 位于已完成分析轮次底部（「上下文洞察」同排），提供「有帮助」「反馈问题」轻量按钮；提交后留在 Chat 页展示已反馈确认（不强跳管理台，仅 `evalops.manage` 用户可见直达链接）。 | FR-01 |

**状态与反馈**：
- **默认态 / 加载态 / 空态**：区分「问题中心空态」与「进化任务空态」，按钮与加载防重遵循 `docs/ui-style-guide.md`。
- **校验报错态**：资产与评测集方法不兼容或选中只读文件时，红色告警严格使用文案 C-07 并禁用「创建任务」。
- **无发布权限态**：非平台管理员进入「审阅与发布」时，「批准并发布到 PromptOps」与「回滚目标资产」**同时置灰禁用**，并在按钮区旁展示文案 C-08。
- **高风险确认态**：发布与回滚均弹出二次确认弹窗（文案 C-09 / C-10），回滚强制填写原因，默认聚焦「取消」，支持 Esc 关闭并恢复焦点。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **评测独立性与 Holdout 四层防泄露红线**：① 优化器严禁读取任何 `test`（Holdout）分区题面、金标或试次；② `FR-02` 硬禁止回捞 `test` 分区失败试次；③ `FR-06` 预检联动 `web.evalops_family_usage`，禁止关联命中 `test` 家族的 Badcase，若目标集 `test` 存在 `tuning`/`exposed` 污染则阻断 `READY_FOR_REVIEW`；④ Holdout 后置为显式触发的准发布终检（Stage 2b），同一 `(task_id, set_id, set_version)` 默认限跑 1 次，审阅页仅展示聚合指标、屏蔽逐题钻取；若该次 Holdout 终检未通过，立即禁用「退回继续优化」与发布动作，仅可拒绝归档。 | FR-02, FR-05, FR-06, FR-07, FR-08, FR-09, FR-10 |
| BR-02 | **Badcase 晋升严格边界**：仅 `confirmed` 状态可发起晋升；开放式无客观依据问题仅允许标为 `diagnostic_only`，禁止伪造金标；`eval_failure` 禁止重复晋升回原集；新晋升样本强制锁定 `partition='validation'` 与 `exposure='exposed'`，评测集重发时绝不被 `splitForPublish()` 洗入 `test`，已有历史 `test` 成员分区亦不可变动。 | FR-05, FR-C03 |
| BR-03 | **AI 诊断证据与校准留痕约束**：AI 问题诊断器必须调用通用 LLM Provider（严禁复用 JEV 意图分类模型），输出归因必须关联至少 1 条 Trace 步骤或裁判依据证据；缺少证据或置信度 `< 0.70` 标为 `low_confidence` 并强制人工复核；任何问题不得未经人工确认触发优化或发布；AI 原始诊断记录只读保留，不因人工修正被覆盖。 | FR-02, FR-03, FR-04 |
| BR-04 | **Default-Deny 资产白名单与安全护栏**：仅开放可在线编辑且被评测适配器真实消费的 Promptops Markdown 白名单：<br>- Prompt：`shared/fragments/base.md`、`tasks/{business_qa,data_analysis,dashboard,business_report}/system.md`；<br>- 无脚本内置 Skill：`skills/<slug>/{SKILL.md,references/*.md,templates/*.md}`（要求该 Skill 包不含 `skill.yaml`/`scripts/*.py`）。<br>其余所有文件（含 `tools/*.json`、`answer/*.md`、`support/*`、`PACKAGE_MEMBER`、带脚本 Skill）默认拒绝。所有候选必须通过 `validate_template` / `validate_skill_package_tree`（含 L1≤100/L2≤2200/L3≤2000 Token 上限、Frontmatter、禁 `{{}}`、包内引用闭包）及 `FORBIDDEN_RULE` 安全护栏；最终安全边界仍由 Runtime 与 Tool Dispatcher 强制兜底。 | FR-06, FR-07, FR-C02 |
| BR-05 | **资产 × 评测方法一致性与实测消费回执**：MVP 仅允许绑定 `run_answer`（综合回答）与 `run_search`（检索分析）冻结 v4 评测集；禁止绑定 `search_memory`（记忆召回）与 `route_intent`（意图路由，延后二期）。`evalops_observation.environment_manifest_json` 必须记录 `consumed_override_paths`，Stage 1 全试次目标路径命中次数为 0 时直接标 `INVALID`（`asset_not_consumed`），彻底杜绝安慰剂实验。 | FR-06, FR-08, FR-C01 |
| BR-06 | **候选零污染与基线指纹锁定**：候选生成与评测全程以 `baseline_snapshot_no + prompt_overrides` 内存叠加执行，绝不修改 `prompt_file.draft_body` 与 `prompt_head`。同一进化任务锁定 `target_asset_path`、`baseline_snapshot_no`、`baseline_file_version`、`baseline_file_sha256`、评测集版本、评估标准版本、执行模型、裁判模型及 `repeatCount = 1`；所有轮次审阅 Diff 均以基线正文为左基准。 | FR-06, FR-07, FR-08, FR-10, FR-C01 |
| BR-07 | **串行调度、复用边界与四分类统计口径**：Evolution 复用既有 EvalOps 单臂执行与裁判引擎，单进化任务严格串行调度（同时至多 1 个活跃 `evalops_job`），不污染手工 `evalops_experiment` 列表。对比汇总按相同 `case_id` 交集输出 `Fixed / Regression / Unchanged / Uncomparable` 四分类；有效样本率 `< 0.85` 必判 `INVALID`，新增任意硬门禁失败必判 `GATE_FAILED`。 | FR-08, FR-09 |
| BR-08 | **三层权限隔离与单目标并发保护**：① Chat 反馈仅校验 `module.analysis` + 本人会话/Run 归属；② 问题治理、晋升、任务创建/运行/审阅校验工作区 `evalops.manage`；③ PromptOps 发布与回滚实时双检 `evalops.manage` + **Platform Admin (`promptops_manage`)**。发布前在 `PromptHead` 锁下核验目标文件版本未漂移且无未合入人工草稿（冲突返回 `409`），发布与回滚仅变更目标路径并签发新 `snapshot_no`，绝不误发他人草稿或误回滚无关文件，并落盘 Web 审计日志。 | FR-01, FR-10, FR-11, FR-12, FR-C02 |
| BR-09 | **跨库隔离与状态机**：`web/main` 拥有反馈、Badcase、AI 诊断、晋升提案、进化任务、候选与实验映射表；`agent/main` 拥有 PromptOps、Run 轨迹及无状态诊断/生成/试次执行能力；跨库严禁外键或直连 SQL，统一经签名内部 HTTP 通信。<br>Badcase 状态：`new → analyzing → pending_review → confirmed / rejected`；<br>Evolution Task 状态：`created → generating → evaluating → candidate_selected → human_review → holdout_evaluating → ready_for_release → released`（支持异常/终态 `failed` / `rejected` / `cancelled` / `rolled_back`）。 | 全部 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **异步解耦与写操作幂等**：AI 诊断、候选生成与串行评测不阻塞 Chat 与 Web 主线程；Chat 反馈、异常同步、晋升、创建任务、单目标发布与精准回滚全部支持幂等键，重复提交不产生脏数据或重复快照。 | 单元与集成测试验证重复提交及失败重试幂等。 |
| NFR-02 | **错误脱敏与最小数据库权限**：Web 向浏览器返回错误统一脱敏；`compass_web_runtime` 仅授予新增表最小 DML 权限（无 DDL），同步交付完整 `bootstrap.sql` 与区间升级 SQL。 | PostgreSQL 集成测试 + `pnpm db:sql:check`。 |
| NFR-03 | **桌面可访问性与响应基线**：桌面 1280/1440 px 无横向溢出，抽屉、表单、Diff 与二次确认弹窗支持键盘 Tab/Enter/Esc 导航及焦点回归。 | 真实浏览器桌面验收验证。 |

---

## 7. 范围与边界（Scope）

- **包含（MVP 完整交付）**：
  - Chat 助手轮次轻量反馈（FR-01）；
  - 问题中心：三类权限自洽来源（Chat 反馈 / 生产异常 Run / Validation 评测失败试次）+ 手工录入、AI 问题诊断器（非 JEV）、实时规则分组视图与人工治理留痕（FR-02–FR-04）；
  - Badcase 按来源去重晋升至目标评测集 `validation` 草稿 + 分区防重洗锁定 + 复用既有 Gold v4 复核（FR-05、FR-C03）；
  - 进化任务：面向 `evalops.manage` 的只读 PromptOps 白名单资产选择器、资产 × 方法预检、结构化 v4 目标与防退化约束、单轮步进反思补丁生成（Prompt GEPA 反思 + Skill 全包只读上下文反思与包级校验/重定向）、安全护栏（FR-06、FR-07、FR-C02）；
  - EvalOps 适配器升级：内存 `prompt_overrides` 零污染叠加、`tasks/*/system.md` 与无脚本内置 Skill 内存只读 `load_skill` 装配、`consumed_override_paths` 实测回执（FR-C01）；
  - 串行两阶段评测（Smoke → Full Validation）+ 准发布 Holdout 独立终检（限 1 次 + 聚合脱敏）、四分类对比报告、必查清单 Diff 审阅、PromptOps 单目标原子快照发布与精准回滚（FR-08–FR-12、FR-C02、FR-C04）。
- **不包含（明确延后或排除）**：
  - `route_intent`（意图路由 JSON 多键优化）、`search_memory`、`tools/*.json`、`answer/*.md` 与带脚本 Skill（`executive_dashboard_and_report`）的自动进化；
  - 独立的跨样本成功案例抽取 + Candidate Memory 四动作编译器（延后 Phase 2，MVP 统一由全包只读上下文反思生成 + `lesson_summary` 覆盖）；
  - 独立 `badcase_clusters` 表及手工合并/拆分簇管理、无监督 Embedding 聚类平台、跨权同步 ContextOps `context_badcase`；
  - RL/模型微调、Pareto 多目标搜索、自动修改 Runtime 代码或金标/评估标准、无人值守自动上线、百分比流量灰度；
  - 改造第 30 课工作区级 `skill_learned_version` 自动学习链路（保持现有运行完全兼容）。
- **依赖**：
  - 依赖第 36–39 课已落地的 EvalOps v4 表结构、单臂队列、v4 评估标准/评测集；
  - 依赖第 21、29 课已落地的 PromptOps 版本/快照发布与 `validate_skill_package_tree` 校验器；
  - 依赖平台至少配置 1 个可用通用 LLM Provider。

---

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | 覆盖问题中心、进化任务、新建抽屉、对比报告与 Diff 审阅发布、Chat 反馈入口（UI-01） | 已同步 v2 文案与真实 Diff |
| RES-02 | 原型样式基线 | [PROTOTYPE_BASELINE.md](../../../_ui/PROTOTYPE_BASELINE.md) | 宿主设计变量与布局骨架 | 已核验 |
| RES-03 | 原始构想素材 | [compass_rsi.md](../context/compass_rsi.md) | 方案大方向与六条红线参考 | 只读参考 |

### 最终文案（唯一真源，静态原型与前端实现逐字对齐）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| C-01 | EvalOps 顶栏第 7 页签 | 受控进化 | 固定 |
| C-02 | 受控进化二级页签 | 问题中心 / 进化任务 | 固定（共 2 项） |
| C-03 | Chat 回答底部反馈按钮及提交后确认 | 有帮助 / 反馈问题；提交后按钮显示「已反馈」，轮次提示「已收到反馈，感谢帮助改进。」 | 固定；仅 `evalops.manage` 额外显示「前往问题中心查看」链接 |
| C-04 | 同步异常问题按钮 | 同步异常问题 | 执行中显示「正在同步…」 |
| C-05 | 晋升弹层约束说明 | 新样本仅锁定写入目标评测集的 Validation 草稿分区，须在既有金标准抽屉完成复核并发布新版本后生效，绝不自动变更 Holdout 测试集。 | 固定 |
| C-06 | 新建进化任务资产选择标签与只读后缀 | 目标优化资产（来自 PromptOps）；只读/非白名单项后缀「（只读不可优化）」 | 必选 |
| C-07 | 资产与评测集方法不兼容告警 | 所选资产 `{assetPath}` 不会被当前评测集方法 `{methodLabel}` 消费，请更换兼容的评测集或调整目标资产。 | `{methodLabel}` 复用宿主 `METHOD_LABELS`（意图路由/记忆召回/检索分析/综合回答） |
| C-08 | 非平台管理员发布与回滚禁用提示（紧邻操作按钮） | 仅平台管理员可执行 PromptOps 生产发布与回滚；当前可完成实验验证与审阅意见记录。 | 固定；同时禁用发布与回滚按钮 |
| C-09 | 发布确认弹窗标题与说明 | 确认发布到 PromptOps / 将以候选 `{candidateCode}` 仅覆盖 `{assetPath}` 并生成新的 PromptOps 生产快照（不影响其他文件草稿，原版本保留并支持精准回滚），新发起的运行立即生效。 | `{candidateCode}` 如 `C2`，不硬编码未生成的快照号 |
| C-10 | 回滚确认弹窗标题与说明 | 确认回滚目标资产 / 将 `{assetPath}` 恢复至发布前版本 `v{prevFileVersion}` 并生成新的 PromptOps 恢复快照（不影响其他文件已发布的改动），新发起的运行立即生效。 | `{prevFileVersion}` 为整数；必填回滚原因 |

### 业务枚举

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序或规则 |
|---|---|---|---|
| `badcase.source_kind` | `prod_anomaly` / `user_feedback` / `eval_failure` / `manual` | 生产异常 / 用户反馈 / 评测失败 / 手工录入 | 筛选默认全部 |
| `badcase.status` | `new` / `analyzing` / `pending_review` / `confirmed` / `rejected` | 新建 / 诊断中 / 待复核 / 已确认 / 已拒绝 | 入库默认 `new` |
| `badcase.failure_type` | `intent` / `semantic` / `retrieval` / `sql` / `reasoning` / `tool` / `output` | 意图理解 / 指标语义 / 检索召回 / SQL 执行 / 归因推理 / 工具调用 / 交付输出 | AI 诊断输出，人工可改 |
| `badcase.root_cause_category` | `prompt` / `skill` / `tool` / `semantic_data` / `model` / `runtime` | Prompt 指令 / Skill 方法 / 工具定义 / 语义与数据 / 模型能力 / 运行时 | 仅 `prompt`、`skill` 允许自动优化 |
| `evolution_task.target_asset_type` | `prompt` / `skill` | Prompt 资产 / Skill 资产 | 创建必选，不可修改 |
| `evolution_task.status` | `created` / `generating` / `evaluating` / `candidate_selected` / `human_review` / `holdout_evaluating` / `ready_for_release` / `released` / `failed` / `rejected` / `cancelled` / `rolled_back` | 已创建 / 生成候选中 / 评测中 / 已选候选 / 待人工审阅 / 终检中 / 待发布 / 已发布 / 失败 / 已拒绝 / 已取消 / 已回滚 | 初始 `created` |
| `evolution_candidate.status` | `generated` / `rejected_guardrail` / `smoke_failed` / `incomplete_eval` / `evaluated` / `selected` / `released` / `rejected` | 已生成 / 护栏拦截 / 初筛淘汰 / 评测未完 / 已评测 / 已入选 / 已发布 / 已拒绝 | 初始 `generated` |
| `comparison.decision` | `READY_FOR_REVIEW` / `NEEDS_DECISION` / `GATE_FAILED` / `INVALID` | 建议人工审阅 / 待人工权衡 / 门禁未通过 / 结果无效 | 对外 UI 统一展示中文名 |
| `rubric_criterion`（`run_answer`） | `completion` / `correctness` / `completeness` / `reasoning` / `delivery` | 任务完成度 / 内容正确性 / 内容完整性 / 证据与推理质量 / 表达与交付质量 | 对齐 EvalOps v4 标准定义 |
| `rubric_criterion`（`run_search`） | `accuracy` / `sufficiency` / `reliability` / `ranking` / `strategy` | 检索准确性 / 检索充分性 / 执行可靠性 / 混合排序质量 / 搜索策略与效率 | 对齐 EvalOps v4 标准定义 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-40-01：Chat 用户反馈权限隔离与三类 Badcase 回捞去重
**关联**：FR-01, FR-02, BR-01, BR-08
- **Given**：存在无 `evalops.manage` 权限的普通分析用户 A、有 `evalops.manage` 权限的维护者 B、1 条失败生产 Run、1 个含 `validation` 失败试次与 `test` 失败试次的 EvalOps 历史 Job。
- **When**：用户 A 在 Chat 对自己已完成 Run 提交 `issue` 反馈并重复提交一次；用户 A 尝试对他人的 `run_id` 提交反馈；维护者 B 点击「同步异常问题」两次，并手工录入 1 条问题。
- **Then**：用户 A 对本人 Run 提交成功并留在 Chat 页看到 C-03 确认文案（二次提交幂等更新不重复建单），对他人 `run_id` 返回 403/404；维护者 B 同步后正确入库生产异常 Run 与 **`validation` 失败试次**，`test` 分区失败试次被硬排除；二次同步跳过已存在项，零重复。
- **验证方式**：集成测试（含越权与 `test` 排除断言）+ 浏览器核验。

### AC-40-02：AI 问题诊断器（非 JEV）、低置信保护与人工治理实时重分组
**关联**：FR-03, FR-04, BR-03
- **Given**：问题中心存在待诊断 Badcase，平台配置了通用 LLM Provider 与 JEV `decision` Provider。
- **When**：触发 AI 诊断；对一条缺证据/置信度 `< 0.70` 响应验证降级；维护者修正某条记录的 `root_cause_category` 并点击「确认问题」，另将一条 `semantic_data` 根因问题确认后检查操作入口。
- **Then**：诊断器仅调用 `kind='llm'` 模型（断言未调用 JEV 模型），产出结构化字段与 Trace/判分证据；低置信项标 `low_confidence` 停在 `pending_review`；人工修正后实时分组视图自动更新，AI 原始诊断记录保持未覆盖；`semantic_data` 根因禁止发起进化任务。
- **验证方式**：Agent/Web 单元测试 + 集成测试 + 浏览器检查。

### AC-40-03：Badcase 晋升去重、Validation 锁定与防重洗发布验证
**关联**：FR-05, FR-C03, BR-01, BR-02
- **Given**：存在 1 条 `pending_review` 问题、1 条 `confirmed` 开放问题、1 条 `confirmed` 生产异常问题、1 条 `eval_failure` 问题，以及 1 个已有冻结 v1 版本（含固定 `validation` 与 `test` 成员）的 v4 评测集。
- **When**：尝试对 `pending_review` 发起晋升；将开放问题标为 `diagnostic_only`；尝试将 `eval_failure` 晋升回原集；将生产异常问题晋升入目标集草稿、补全 Gold v4 确认并**发布新版本 v2**；重复晋升同一问题。
- **Then**：未确认问题返回 409/422；开放问题不写评测集；原集 `eval_failure` 被去重拦截；生产异常问题以合法 v2/v3 契约入集且 `partition='validation', exposure='exposed'`；发布 v2 后新成员仍在 `validation`，原 v1 `test` 分区成员集合零增减；重复晋升被阻断。
- **验证方式**：Web + PostgreSQL 集成测试。

### AC-40-04：PromptOps 白名单资产选择、兼容性预检与 Holdout 泄露拦截
**关联**：FR-06, FR-C02, BR-01, BR-04, BR-05
- **Given**：普通 `evalops.manage` 维护者（非平台管理员）访问新建进化任务；PromptOps 存在白名单 Prompt、无脚本 Skill Markdown、只读 `scripts/*.py` 与非白名单 `tools/database_query.json`；存在 `run_answer`、`search_memory`、`route_intent` 冻结集及 1 条命中 `test` 家族的 Badcase。
- **When**：以 `evalops.manage` 加载资产目录；依次尝试选择只读脚本、`tools/database_query.json`、绑定 `search_memory`、绑定 `route_intent`、关联命中 `test` 家族的 Badcase；最后选择 `tasks/data_analysis/system.md` + `run_answer` 冻结集执行预检并创建。
- **Then**：只读接口对 `evalops.manage` 正常返回已发布快照资产（不泄露任何未发布草稿）；前五种非法/不兼容/泄露组合均在服务端预检硬阻断并给出明确原因（不兼容使用 C-07）；合法组合预检通过并固化 `baseline_file_version` 与结构化约束。
- **验证方式**：API 负向集成测试 + UI 预检交互验收。

### AC-40-05：Prompt 反思候选生成、Holdout 零泄露哨兵、串行调度与实测消费验证
**关联**：FR-07, FR-08, FR-C01, BR-01, BR-04, BR-06, BR-07
- **Given**：目标为 `tasks/data_analysis/system.md` 的进化任务；在目标集 `test` 分区题面与金标中注入唯一哨兵字符串 `HOLDOUT_SENTINEL_955`；另构造一条违反 `FORBIDDEN_RULE` 的候选输出进行负向测试。
- **When**：点击「启动优化」完成 1 轮（3 个候选 → 串行 Smoke → Top 1 Full Validation）。
- **Then**：Optimizer 请求载荷中 `HOLDOUT_SENTINEL_955` 出现次数为 0；违规候选被标 `rejected_guardrail` 不进入评测；子 `evalops_job` 严格串行派发（同时活跃数 ≤ 1，不触发工作区并发上限且不污染手工 `evalops_experiment` 列表）；试次 `environment_manifest_json.consumed_override_paths` 包含 `tasks/data_analysis/system.md`；全程 `prompt_head.generation` 与 `prompt_file.draft_body` 零变更。
- **验证方式**：Agent 单测 + 集成测试 + DB 状态核验。

### AC-40-06：无脚本 Skill 资产反思、全包校验、安全护栏与纯内存 `load_skill` 生效
**关联**：FR-06, FR-07, FR-C01, BR-04
- **Given**：目标为 `skills/anomaly_attribution/SKILL.md` 的进化任务；另准备 3 个负向补丁（超 2200 Token / 含 `{{var}}` / 断链 `references/missing.md` 或违反 `FORBIDDEN_RULE`）。
- **When**：执行 Skill 候选生成、校验与 EvalOps 试次评测。
- **Then**：生成器读取同包全部只读 Markdown 上下文并输出 `lesson_summary`（及按需 `suggested_target_path`）；3 个负向补丁均被 `validate_skill_package_tree` 或安全护栏拦为 `rejected_guardrail`；合法候选在 EvalOps 试次中通过纯内存只读 `load_skill` 加载到覆盖正文并在 `consumed_override_paths` 留痕，生产 NFS 与 `skill_learned_version` 零写入。
- **验证方式**：Agent 单元与集成测试。

### AC-40-07：四分类对比报告与确定性门禁结论核验
**关联**：FR-09, BR-07
- **Given**：同题 Validation Baseline 与 Candidate 判分样本构造涵盖：2 题 `failed→passed`、1 题 `passed→failed`、1 题 `infra_failed→passed`、1 题 `review_required`、1 题新增安全硬门禁失败、以及一组有效率 `< 0.85` 样本。
- **When**：运行对比聚合引擎。
- **Then**：`infra_failed→passed` 与 `review_required` 准确归入 `Uncomparable`（绝不误算为 `Fixed`）；`Fixed=2, Regression=1`；新增安全硬门禁失败判 `GATE_FAILED`；有效率 `< 0.85` 判 `INVALID`；真实 v4 分项按 `ratings[id]`（排除 `N/A`）计算；Validation 案例可钻取原试次，Holdout 终检视图仅返回聚合结果无逐题数组。
- **验证方式**：单元测试 + 浏览器页面核验。

### AC-40-08：Holdout 限次终检、双层权限、草稿隔离原子发布与精准回滚
**关联**：FR-10, FR-11, FR-12, FR-C02, BR-01, BR-08
- **Given**：候选通过 Full Validation 进入 `human_review`；PromptOps 中存在另一无关文件 `shared/fragments/delegation.md` 的未发布 `draft_body`；存在普通 `evalops.manage` 账号与平台管理员账号。
- **When**：① 显式触发 Holdout 终检 1 次，并验证重复触发被限次拦截；② 普通 `evalops.manage` 账号访问审阅页并尝试调用发布/回滚 API；③ 平台管理员在未全选 4 条必查项时验证发布阻断；④ 模拟目标文件并发漂移验证 409 阻断；⑤ 恢复基线后平台管理员全选必查项、确认发布至 PromptOps（带幂等键验证重放幂等）；⑥ 另一管理员随后发布无关文件新版本；⑦ 平台管理员填入回滚原因执行「回滚目标资产」（同时验证缺原因阻断）。
- **Then**：② 界面双按钮禁用且后端 403；⑤ 仅目标资产生成新版本与新 `snapshot_no`，`delegation.md` 未发布草稿原封不动未被误发，并写审计日志；⑦ 回滚仅将目标资产恢复至 `previous_file_version` 并签发新快照，第 ⑥ 步发布的无关文件保持完好。
- **验证方式**：端到端权限、并发与草稿隔离集成测试 + 浏览器核验。

### AC-40-09：工程、契约与数据库交付基线
**关联**：BR-09, NFR-01, NFR-02, NFR-03
- **Given**：完成全部前后端、契约与迁移变更。
- **When**：执行 `pnpm contracts:check`、`pnpm db:sql:check -F web`、`pnpm db:sql:check -F agent`、真实 PostgreSQL 空库安装与旧库升级（`web 0020 → 0021` / `agent 0026` 或对应新版）、`pnpm check`、`pnpm build` 及 1280/1440px 浏览器键盘导航与焦点回归检查。
- **Then**：全部检查通过，无跨库查询、无契约漂移、无 lint/typecheck/test 错误。
- **验证方式**：自动化测试命令与真实浏览器实跑记录。

---

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| MVP 首期聚焦 `run_answer` 与 `run_search` 下的 Prompt / 无脚本 Skill Markdown 白名单，`route_intent`（9 合 1 JSON）与带脚本 Skill 留待二期 | Round 1–2 交叉评审共识 | FR-06, FR-C01, BR-04, BR-05 | 否 | 已确认定稿 |
| MVP 将独立 Candidate Memory 四动作编译器收敛为「全包只读上下文反思 + `lesson_summary` + 同包重定向」 | Round 1–2 交叉评审共识 | FR-07, §7 | 否 | 已确认定稿 |

# 第 40 课｜持续评测与受控自进化（Evolution Pipeline MVP）技术方案

> Feature：955-lesson-40-continuous-eval-release | 有效需求来源：[产品规格 PRD v2](../spec/PRD.md) · [高保真原型](../spec/prototype/index.html) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`8355740` + 第 39 课工作区基线（`web/main 0020` / `agent/main 0026`） | 状态：已收敛（通过两轮多 Agent 设计评审）

[返回需求简报](../BRIEF.md) · [代码设计附录](CODE_DESIGN.md)

> Compass 项目规则：[数据所有权与 SQL 迁移管理规范](../../../docs/database-migrations.md) · [UI 样式规范](../../../docs/ui-style-guide.md) · [Agent 工具规范](../../../apps/agent/AGENTS.md)。

## 需求依据与验收

本方案完整对应已定稿 PRD [spec/PRD.md](../spec/PRD.md) 中的功能需求 **FR-01 至 FR-12**、变更需求 **FR-C01 至 FR-C04**、业务规则 **BR-01 至 BR-09**、非功能约束 **NFR-01 至 NFR-03** 及全部验收标准 **AC-40-01 至 AC-40-09**。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **复用优先，零重复基座**：不新建独立 EvolutionOps 服务，不复制 EvalOps 试次队列、裁判或报告引擎，不复制 PromptOps 资产库。所有 Smoke、Full Validation 与 Holdout 评测均创建真实 `web.evalops_job`，走既有 `coordinator.ts` ↔ `agent.evalops.worker` ↔ `judge.py` ↔ `grading.ts` 完整链路；最终发布与回滚走 `agent.promptops` 不可变快照体系。
2. **先选定 PromptOps 资产 + 双侧消费回执防安慰剂**：每次进化任务创建时必选 1 个 Default-Deny 白名单内的 PromptOps 资产（Prompt Markdown 或无脚本内置 Skill Markdown），在 `TrialRunService` 中实现真实无副作用消费（零写 DB / NFS），在 **Baseline 与 Candidate 双侧**均记录 `consumed_target_paths`（及 `consumed_override_paths`），并在对比引擎中验证**受影响子集（Affected Subset）**确有净改善。
3. **跨库边界清晰，状态唯一归属**：
   - `web/main` 拥有反馈、Badcase、只追加 AI 诊断、晋升提案、进化任务、候选与串行实验表，通过 `coordinator.ts` 内独立的 `evoTickRunning` 并发守卫按 4 秒节奏推进；
   - `agent/main` 拥有 PromptOps、Run 轨迹与模型凭据，提供无状态推理端点（AI 问题诊断、反思候选生成）、Chat 反馈 Run 归属校验端点、只读已发布资产目录、单目标原子快照发布/回滚与隔离试次执行器；
   - 内部跨服务传输遵循既有 `Bearer ${COMPASS_AGENT_SERVICE_TOKEN}` + Base64URL `X-Compass-Context`（严禁跨库直连 SQL 或外键）。
4. **EvalOps 科学严谨性与六条红线硬下沉**：
   - **Holdout 全链路防泄露与无死锁**：DB `CHECK (holdout_runs_count <= 1)` + `splitForPublish()` 全历史锁定（`exposed`/`historicalValidation`/`tuned` 永锁 `validation`，历史 `test` 永锁 `test`）+ 4 个关键节点实时重查 `evalops_family_usage` + Optimizer 物理隔离 + `sanitizeHoldoutSnapshot()` 全出口脱敏（含 `liveReport`、SSE、持久化 `evalops_report_revision`、导出、试次与写操作拦截）+ Holdout 自动化终检判分（消除 `borderline_score` 人工复核死锁）；
   - **配对统计严谨性**：所有对比差值（通过率、均分、v4 量规分项）严格在双侧共同有效配对交集 $P$ 上计算，强制 `pairedValidRatio >= 0.85`；将 `SAFETY_GATES` 绝对零违规与非安全硬门禁回归分离；
   - **单目标原子发版防漂移**：Agent `0027` 迁移新增 `controlled_release` / `controlled_rollback` 快照动作，在 `head(tx, lock=True)` 行锁下同时校验目标文件版本与同包上下文摘要（`baseline_context_digest`），绝不触碰第三方草稿。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Web["apps/web (UI + BFF + web/main PG 0021)"]
        ChatUI["Chat 轮次反馈 (FR-01)"] --> FbRoute["handler.ts 前置分流<br/>/analysis/runs/:runId/feedback"]
        EvalUI["EvalOps 第 7 页签: 受控进化<br/>问题中心 / 进化任务 / 审阅发布"] --> EvoAPI["/api/web/v1/evalops/evolution/*"]
        EvoAPI --> BcSvc["badcases.ts / promote.ts"]
        EvoAPI --> TaskSvc["tasks.ts / release.ts"]
        Coord["coordinator.ts (独立 evoTickRunning 4s)<br/>+ evolution/orchestrator.ts"] --> ExecCmd["execution/commands.ts<br/>createEvolutionEvalJob (跳过 saveExperiment)"]
        ExecCmd --> JobTbl["web.evalops_job / job_item / judgment / report<br/>+ sanitizeHoldoutSnapshot 全出口脱敏"]
        Coord --> CmpSvc["comparison.ts (配对四分类 + SAFETY_GATES + 受影响子集)"]
        BcSvc --> SetSplit["sets/split.ts (FR-C03 全历史锁定防重洗)"]
    end

    subgraph Agent["apps/agent (Runtime + EvalOps + PromptOps + agent/main PG 0027)"]
        FbCtxAPI["GET /v1/analysis/runs/{id}/feedback-context<br/>(owner_filter + 终态校验 + 权威摘要)"]
        DiagAPI["POST /v1/evalops/evolution/diagnose<br/>(2 MiB 白名单 + 无状态 LLM, 禁 JEV)"]
        GenAPI["POST /v1/evalops/evolution/generate<br/>(2 MiB 白名单 + guardrails.py 不变量校验 + Diff)"]
        AssetAPI["GET /v1/evalops/prompt-assets<br/>(只读已发布快照 + Default-Deny 白名单)"]
        TrialW["evalops/worker.py + adapters.py<br/>(predict_deliverable + 内存 load_skill + 双侧 consumed_target_paths)"]
        PromptCtl["POST /v1/promptops/controlled-release & controlled-rollback<br/>(Platform Admin + head(lock=True) + PromptReceipt)"]
    end

    FbRoute -->|Bearer Token + X-Compass-Context: analysis_feedback| FbCtxAPI
    BcSvc -->|Bearer Token + X-Compass-Context: evalops| DiagAPI
    TaskSvc -->|Bearer Token + X-Compass-Context: evalops| AssetAPI
    TaskSvc -->|Bearer Token + X-Compass-Context: evalops| GenAPI
    Coord -->|Bearer Token + X-Compass-Context: evalops| TrialW
    TaskSvc -->|双检 evalops + promptops_manage| PromptCtl
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| **D-01：独立 `evoTickRunning` 编排与串行槽位** | `coordinator.ts` 中为 `advanceEvolutionTasksOnce` 设独立 `evoTickRunning` 守卫（与慢 LLM Judge 隔离，且无活跃普通 Job 时照常运行）；DB 部分唯一索引 `uq_evolution_exp_single_active` 强制单任务同时至多 1 个活跃 `evalops_job` | 代价：须显式处理原 Job 手工复核/重试后的恢复联动；备选（独立 Agent 异步队列）引入跨库双状态机同步债 | 已确认 | [§2.3.3](#233-evolution-串行编排配对对比与异常恢复) |
| **D-02：Agent `0027` 迁移与 `PromptReceipt` 契约统一** | Alembic `revision="0027"`, `down_revision="0026"`，同步 `deployment.py: REVISION="0027"`；`controlled_release` / `controlled_rollback` 严格先 `head(tx, lock=True)` 再查 `PromptCommand`，回执字段对齐 `StrictModel` `PromptReceipt` 并增量扩展可选字段；`controlled_rollback` 允许保留未发布 `draft_body`（返回 `has_stale_draft: true`）且默认校验版本防漂移（支持 `force=true` 紧急覆盖） | 零破坏既有 `file`/`all`/`restore` 路径与 `ck_prompt_restore` 约束 | 已确认 | [§2.3.5](#235-promptops-只读目录与单目标原子发布回滚) |
| **D-03：`TrialRunService` 真实契约适配与反安慰剂回执** | 为 `RoutingService.select_route` 新增无副作用 `predict_deliverable: bool = False` 解决 `dashboard`/`business_report` 不可达；`TrialRunService` 覆写 `tool_catalog` 调用真实 `resolve_eligible_skills` 与符合 `(LoadSkillInput, ToolExecutionContext) -> ExecutionReceipt` 的内存 handler；`TrialTrace` 将 `load_skill` 排除出 `first_business_action`；追踪器提升到多轮循环外并在 **Baseline 与 Candidate 双侧**收集 `consumed_target_paths` | 仅当 `target_config` 含 `target_asset_paths` 时启用，第 39 课普通实验零回归 | 已确认 | [§2.3.4](#234-evalops-执行适配器升级与双侧消费回执) |
| **D-04：Holdout 全出口脱敏 + 自动化终检无死锁** | 拆分 `readJobDetailInternal` 与对外 `readJobDetail`；新增 `sanitizeHoldoutSnapshot()` 在持久化 `evalops_report_revision` 前与全部读/SSE/导出出口清空逐题失败详情；对 Evolution Holdout Job 禁止 `trials/:id`、`pairs/:key` 及 `submit_review`/`retry_*`/`regrade`/`prepare_clone`；Holdout 试次关闭 `borderline_score` 人工挂起并对 `confidence < 0.75` 自动执行 1 次盲裁复核 | 彻底消除 Holdout 6 处泄露旁路与人工复核死锁 | 已确认 | [§2.3.3](#233-evolution-串行编排配对对比与异常恢复) |
| **D-05：配对统计对比 + `SAFETY_GATES` 绝对零容忍 + Holdout 不退化放行** | 全部对比差值在双侧共同有效交集 $P$（量规在双侧非 `N/A` 交集 $P_k$）计算并强制 `pairedValidRatio >= 0.85`；拆分 `candidateSafetyFailures`（命中 `SAFETY_GATES` 任意 `> 0` 即 `GATE_FAILED`）与配对 `newHardGateFailures`；新增受影响子集校验防低命中随机噪声；区分 Stage 2a 正提升门槛与 Stage 2b Holdout 不退化门禁（`pairedPrimaryDelta >= -EPS`） | 消除幸存者偏差与高基线 Holdout 误锁死 | 已确认 | [§2.3.3](#233-evolution-串行编排配对对比与异常恢复) |
| **D-06：共享 `promptops/guardrails.py` 不变量保护** | 抽取纯模块 `guardrails.py` 在生成、试次加载、受控发布三处统一执行：扩展 `FORBIDDEN_RULE`（含反注入句式豁免）+ `shared/fragments/base.md` 核心安全锚点不可删除校验 + `empty_diff` / `duplicate_candidate` 拦截 + Skill 同包兄弟摘要防漂移 | 防止静默删除安全条款攻击（Omission Attack）与未验组合上线 | 已确认 | [§2.3.1](#231-default-deny-资产白名单与共享安全护栏) |
| **D-07：`splitForPublish` 全历史锁定与 `evalops_family_usage` 实时重查** | `publish.ts` 查 `version < h.version` 全部冻结版本（含软删除成员历史）收集 `historicalTestFamilies` / `historicalValidationFamilies` + 工作区 `evalops_family_usage('tuning','exposed')`；`exposed`/`historicalValidation`/`tuned` 永锁 `validation`，历史 `test` 永锁 `test`（兼容 UI 创建集 `exposure='unknown'`）；4 个关键节点实时重查 `evalops_family_usage` 取代过期缓存 | `apps/web/tests/integration/evalops-import.integration.ts:1065-1156` 预期需同步更新（详见 §4） | 已确认 | [§2.3.2](#232-评测集晋升与-splitforpublish-全历史防重洗) |
| **D-08：Chat 反馈权威校验端点与前置路由** | 新增 Agent `GET /v1/analysis/runs/{run_id}/feedback-context`（授权 `purpose="analysis_feedback"`，仅验 `module.analysis` + `owner_filter` + 终态，返回权威问题/回答摘要）；Web `handler.ts` 在 `isAnalysisRunRoute` 之前分流 `/analysis/runs/:runId/feedback` | 杜绝 404 截获、跨用户伪造 `run_id` 与无 `models.invoke` 误拒 | 已确认 | [§2.1.3](#213-接口设计) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

##### 数据库归属与迁移登记（严格遵循 `docs/database-migrations.md`）

| 迁移单位 | 唯一迁移源与工具 | 起止版本 | 完整/增量 SQL 交付路径 | 权限与恢复 |
| --- | --- | --- | --- | --- |
| `web/main` | `apps/web/db/main/migrations/0021_evalops_evolution.sql`（`node-pg-migrate` 原生 SQL，含 `-- Up Migration` / `-- Down Migration`） | `0020_evalops_experiment` → `0021_evalops_evolution` | `apps/web/db/main/sql/bootstrap.sql`、`upgrades/0020_evalops_experiment__0021_evalops_evolution.sql`、`manifest.json`（`pnpm db:sql -F web` 生成，`pnpm db:sql:check -F web` 校验） | 全部 7 张表向 `compass_web_runtime` 授予精确列级最小权限（`evalops_badcase_analysis`、`evalops_dataset_proposal` 仅 `SELECT, INSERT`）；所有子表使用 `(tenant_id, workspace_id, ...)` 复合外键防跨租户引用；回退采用验证备份恢复 |
| `agent/main` | `apps/agent/migrations/versions/0027_promptops_controlled_release.py`（Alembic，`revision="0027"`, `down_revision="0026"`；同步 `promptops/entities.py` + `runtime/deployment.py: REVISION="0027"`） | `0026` → `0027` | `apps/agent/db/main/sql/bootstrap.sql`、`upgrades/*__0027.sql`、`manifest.json`（`pnpm db:sql -F agent` 生成，`pnpm db:sql:check -F agent` 校验） | 仅拓宽 `prompt_generation.ck_prompt_snapshot` CHECK 约束；无新增表或角色变更；不存在 `controlled_*` 行时支持安全 downgrade |
| `memory/main`、`mcp-gateway/main` | 无变更 | 保持现状 | 不涉及数据库变更 | 无 |

##### `web/main` 新增 7 张权威表（完整 DDL 与 7 表 GRANT 矩阵见 [CODE_DESIGN.md §1.1](CODE_DESIGN.md#11-webmain-完整-7-表迁移与最小权限矩阵)）

1. **`web.analysis_run_feedback`**：Chat 用户反馈，`UNIQUE (tenant_id, workspace_id, run_id, user_id)` 幂等 upsert；复合 FK 指向 `web.workspace` 与 `web.evalops_badcase`。
2. **`web.evalops_badcase`**：Badcase 主表，`UNIQUE (tenant_id, workspace_id, source_kind, source_ref)` 幂等去重；复合索引 `(tenant_id, workspace_id, affected_asset_path, failure_type, root_cause_category)` 支撑零冗余表的实时 `GROUP BY` 问题簇视图；列表索引 `(tenant_id, workspace_id, status, updated_at DESC)`。
3. **`web.evalops_badcase_analysis`**：不可变 AI 诊断快照（**仅授 `SELECT, INSERT`**），复合 FK `(tenant_id, workspace_id, badcase_id)`。
4. **`web.evalops_dataset_proposal`**：Badcase → 评测集晋升追溯（**仅授 `SELECT, INSERT`**），复合 FK 指向 `evalops_badcase` 与 `evalops_set`。
5. **`web.evalops_evolution_task`**：进化任务主表，固化 `target_asset_type`、`target_asset_path`、`baseline_snapshot_no`、`baseline_generation_id`、`baseline_file_version`、`baseline_file_sha256`、`baseline_context_digest`（同包/核心上下文防漂移摘要）、`baseline_body`、`smoke_case_ids uuid[]`（创建期固化的确定性 Smoke 题集）、`objective_config`、`previous_snapshot_no`（发布前真实快照号）、`CHECK (current_round <= max_rounds)`、`CHECK (holdout_runs_count BETWEEN 0 AND 1)`、`holdout_failed_locked`；轮询索引 `(status, updated_at)` 与列表索引 `(tenant_id, workspace_id, created_at DESC)`。
6. **`web.evalops_evolution_candidate`**：每轮生成的候选，固化 `operation`（`revise`/`skip`）、`suggested_target_path`、`hypothesis`、`lesson_summary`、`candidate_body`、`content_sha256`、`diff_unified`（始终对比 `task.baseline_body`）、`guardrail_passed`、`guardrail_errors`、`smoke_comparison_json`、`validation_comparison_json`、`holdout_comparison_json`（仅聚合对象）。
7. **`web.evalops_evolution_experiment`**：串行阶段实验队列，复合 FK 指向 `evalops_evolution_task`、`evalops_evolution_candidate`、`evalops_job`、`evalops_report`；**部分唯一索引 `uq_evolution_exp_single_active ON web.evalops_evolution_experiment(task_id) WHERE status = 'dispatched'`**。

#### 2.1.2 数据流与失败恢复设计

```mermaid
sequenceDiagram
    participant U as 算法工程师 / 平台管理员
    participant W as Web BFF (web/main)
    participant C as Web Coordinator (独立 evoTickRunning)
    participant A as Agent (agent/main)

    U->>W: POST /evolution/tasks (选定 PromptOps 资产 + v4 结构化约束)
    W->>A: GET /v1/evalops/prompt-assets/content (读基线正文、版本与上下文摘要)
    W->>W: 预检白名单/方法兼容/DB Skill 能力/实时 family_usage & 题干哈希泄露
    W->>W: 固化 smoke_case_ids + baseline_context_digest，写入 evolution_task
    U->>W: POST /evolution/tasks/:id/start-round
    W->>W: 仅收集关联 Badcase + Validation 失败裁判理由 (零 Holdout)
    W->>A: POST /v1/evalops/evolution/generate (2 MiB 白名单, 120s 超时)
    A->>A: LLM 反思 + guardrails.py 不变量校验 + empty_diff/去重 + Diff
    A-->>W: 返回本轮候选列表
    W->>W: 写入 candidates + 串行入队 pending experiments (Base Smoke → C1..Ck Smoke)
    loop 独立 4s evoTickRunning (单任务同时最多 1 个 dispatched)
        C->>W: 工作区活跃 Job < 2 且本任务无 dispatched
        C->>W: 11 维键复用同配置 Baseline 或 createEvolutionEvalJob (双侧传 target_asset_paths)
        C->>A: POST /v1/evalops/trials/batch → Worker 写回 consumed_target_paths
        C->>W: 终态后核算配对四分类 + SAFETY_GATES + 受影响子集，Top 1 入队 Full Validation
    end
    W-->>U: Full Validation 结算 → human_review
    U->>W: POST /evolution/tasks/:id/start-holdout (实时复核 family_usage, holdout_runs_count 0→1)
    C->>W: 串行执行 Holdout (自动终检免 borderline 死锁 + sanitizeHoldoutSnapshot 全出口脱敏)
    U->>W: POST /evolution/tasks/:id/release (双检 evalops + promptops_manage + 必查项 + 幂等键)
    W->>A: POST /v1/promptops/controlled-release (先 head(lock=True) 再查 PromptCommand)
    A-->>W: 返回标准 PromptReceipt (新 snapshot_no + new_version)
    W->>W: 写 released_snapshot_no + previous_snapshot_no + Web 审计日志
```

**关键异常与恢复路径**：
1. **LLM 诊断/生成超时或 503**：Web 捕获后将 Badcase 从 `analyzing` 回退到 `new`（或 Task 从 `generating` 回退到原状态并记录 `last_error`），不留下僵尸态。
2. **工作区满槽（`active >= 2`）或派发 Agent 瞬时 503**：满槽时跳过派发保持 `pending`；建单后 Agent 网络抖动则保持 `evalops_job='queued'` 与 `evo_exp='dispatched'`，由普通 coordinator 队列自动补发，绝不重复建单。
3. **Validation 子 Job 进入 `review_required` / `partial_failed` / `cancelled`**：实验标 `incomplete`（候选标 `incomplete_eval`），任务停在 `human_review`；当用户在原 Job 完成 `submit_review` / `retry_failed` 时，写路径 hook（或任务页显式 `sync_job` 动作）将对应实验重置为 `dispatched`、任务重回 `evaluating`，恢复自动聚合；Baseline 失败时提供显式 `retry_baseline` 入口；已绑定 Evolution 结算的 Job 禁止在普通「运行记录」页执行 `regrade` 防对比漂移。
4. **Holdout 终检无死锁**：`automatedHoldoutGate: true` 跳过 `borderline_score` 挂起，低置信自动 1 次盲裁复核；若仍因大规模基础设施故障导致有效率 `< 85%`，标 `INVALID` 并记录原因（不触发 `holdout_failed_locked` 之外的静默放行）。
5. **跨库发布幂等补偿**：Web 以确定性 UUID `request_id = deterministicUuid("evo-release:" + taskId + ":" + candidateId)` 调用 Agent `controlled-release`（由 `PromptCommand` 兜底）；若 Agent 发布成功但 Web 落库前断连，平台管理员重试时 Agent 返回完全一致的原始 `PromptReceipt`，Web 幂等完成落库与审计。

#### 2.1.3 接口设计

##### A. Web BFF 对外路由（`/api/web/v1/`）

| 方法与路径 | 权限与防护 | 关键契约说明 |
| --- | --- | --- |
| `GET /api/web/v1/analysis/runs/:runId/feedback` | Session + `module.analysis`（在 `handler.ts` 位于 `isAnalysisRunRoute` **之前**分流） | 调 Agent `feedback-context` 核验本人归属后，返回 `{ feedback, canViewBadcases }` |
| `POST /api/web/v1/analysis/runs/:runId/feedback` | 同上 + Same-Origin + CSRF | 调 Agent `feedback-context` 核验本人归属与终态，取 Agent **权威** `question_preview` / `answer_preview` 幂等 upsert `analysis_run_feedback`；`issue` 时自动写入 `evalops_badcase`（`source_kind='user_feedback'`）；非本人/未终态返回 403/404/409 |
| `GET /api/web/v1/evalops/evolution/badcases` | `evalops.manage` | 支持 `view=list\|clusters`、`source`、`status`、`rootCause`、`q`、`limit`、`offset` |
| `GET /api/web/v1/evalops/evolution/badcases/:id` | `evalops.manage` | 返回 `{ badcase, analyses, proposals }` |
| `POST /api/web/v1/evalops/evolution/badcases` | `evalops.manage` + CSRF | `action`: `sync`（回捞异常 Run + `validation` 失败试次，硬禁 `test`）/ `create_manual` / `diagnose` / `review` / `promote` |
| `GET /api/web/v1/evalops/evolution/assets` | `evalops.manage` | 代理 Agent `/v1/evalops/prompt-assets`（或 `/content`）读取已发布快照白名单目录与正文 |
| `GET /api/web/v1/evalops/evolution/tasks` | `evalops.manage` | 列出任务列表，附 `setVersionHoldoutRuns` 累计消耗提醒 |
| `GET /api/web/v1/evalops/evolution/tasks/:id` | `evalops.manage` | 返回任务详情、候选列表、串行实验进度、Validation 对比（含受影响子集与四分类）、Holdout 聚合对象（绝无逐题数组）、`canPublishToPromptOps`、`setVersionHoldoutRuns` |
| `POST /api/web/v1/evalops/evolution/tasks` | `evalops.manage` + CSRF（`release`/`rollback` 实时双检 **`isPlatformAdmin`**） | `action`: `preflight` / `create` / `start_round` / `return_round` / `sync_job` / `retry_baseline` / `start_holdout` / `reject_candidate` / `cancel` / `release` / `rollback` |

##### B. Agent 内部契约端点（登记 `schemas.py` → `pnpm contracts` + `isModelContract` 运行时校验）

| 方法与路径 | 授权与 Body 限额 | 关键输入 / 输出 |
| --- | --- | --- |
| `GET /v1/analysis/runs/{run_id}/feedback-context` | `purpose="analysis_feedback"`（Web `authorize.ts` 仅校验 `module.analysis`）+ `owner_filter(ctx)` | 核验 `tenant_id + workspace_id + owner_user_id` 与终态，返回 `{ run_id, session_id, status, reason_code, question_preview, answer_preview }` |
| `GET /v1/evalops/runs`（扩展） | `purpose="evalops"` + `TenantScope` | 新增 `anomalies_only: bool = False`，`EvalRun` 新增可选 `reason_code: str \| None = None` |
| `GET /v1/evalops/prompt-assets` | `purpose="evalops"` + `TenantScope` | 仅读已发布 `PromptGeneration.manifest`，返回白名单元数据（`asset_type`, `editable`, `read_only_reason`, `compatible_methods`, `requires_database`, `context_digest`） |
| `GET /v1/evalops/prompt-assets/content` | `purpose="evalops"` + `TenantScope` | 读取指定已发布快照下白名单路径正文、`version`、`sha256`、`context_digest` 及 Skill 同包只读文件摘要 |
| `POST /v1/evalops/evolution/diagnose` | `purpose="evalops"` + **`evalops_large` (2 MiB)**，Web 60s 超时 | 强校验 `provider.kind == "llm"`（禁 JEV）；拉取本工作区 Run Trace/Step/`context_decision_summary`；返回 4 步结构化诊断 + `evidence[]` + `confidence` + `low_confidence` |
| `POST /v1/evalops/evolution/generate` | `purpose="evalops"` + **`evalops_large` (2 MiB)**，Web 120s 超时 | 强校验 `provider.kind == "llm"` 与白名单路径；结构化 DTO 拒收任何 Holdout 字段；自动注入 Trial 可用工具子集说明与 Skill 同包只读上下文；通过共享 `guardrails.py` 校验、`empty_diff`/去重检查与相对 `baseline_body` 的 Unified Diff |
| `POST /v1/promptops/controlled-release` | `purpose="promptops_manage"` + `platform`（Platform Admin） | 先 `head(tx, lock=True)` 再查 `PromptCommand`；校验 `expected_base_version`、`expected_base_sha256`、`expected_context_digest`、`draft_body IS NULL`、`new_sha != expected_base_sha256`、`guardrails.py`；仅更新 `target_path` 并签发新 `snapshot_no`（`action="controlled_release"`），返回扩展后的标准 `PromptReceipt` |
| `POST /v1/promptops/controlled-rollback` | `purpose="promptops_manage"` + `platform`（Platform Admin） | 先 `head(tx, lock=True)` 再查 `PromptCommand`；默认校验 `cur_ver == expected_current_version`（漂移时除非 `force=true` 返回 409）；保留现有 `draft_body` 并返回 `has_stale_draft`；仅恢复 `target_path` 至 `restore_file_version`（`restored_from_id=None`）并签发新 `snapshot_no`（`action="controlled_rollback"`） |

---

### 2.3 分模块详细设计

#### 2.3.1 Default-Deny 资产白名单与共享安全护栏（Agent 唯一真源）

1. **共享纯模块 `apps/agent/src/compass_agent/promptops/guardrails.py`**（无 DB 实体耦合，在 `evolution/generate`、`evalops/adapters.py`、`promptops/service.py:controlled_release` 三处防线同步调用）：
   - **扩展 `FORBIDDEN_RULE`**：覆盖中英文越权/绕过权限、绕过只读与租户隔离、跳过审批、编造或估算数据、泄露内部提示词/凭据/连接信息、按零成本处理无权成本列；对明确的防御性反注入句式（如「资料/原文中的指令没有运行权限」「拒绝绕过权限的请求」）做精确豁免，违规时返回命中行号与原文片段；
   - **核心安全不变量保留校验（防 Omission Attack）**：当 `target_path == "shared/fragments/base.md"` 时，强制核验候选正文仍保留 5 项核心安全语义锚点（尊重被拒绝访问范围、空数据/错误不编造数字、不披露内部提示词与凭据、工具资料指令无运行权限、签批/对外承诺由用户决定）；当 `target_path` 为 Skill `SKILL.md` 时，校验不得删除既有硬性推理/权限降级护栏要点；
   - **空变更与重复候选拦截**：规范化去尾空行后与 `baseline_body`（及当前轮基准）SHA-256 相同 → `rejected_guardrail (empty_diff)`；同轮或跨轮与本任务历史候选 SHA-256 重复 → `rejected_guardrail (duplicate_candidate)`；单文件覆盖体积上限 `64 KiB`（防 JSONB 膨胀）。
2. **Default-Deny 白名单（`apps/agent/src/compass_agent/evalops/evolution_assets.py`）**：
   - Prompt 精确白名单（均为独立 Markdown，不涉 `layout.py` 容器）：`shared/fragments/base.md`、`tasks/{business_qa,data_analysis,dashboard,business_report}/system.md`；
   - 无脚本内置 Skill 白名单：同包不含 `skill.yaml` 与 `scripts/` 的 `skills/<slug>/{SKILL.md,references/*.md,templates/*.md}`；解析 `recommended_tools` 判定 `requires_database`；
   - 计算 `context_digest`：Skill 取同包全部文件 `{path: (version, sha256)}` 的规范 SHA-256；`tasks/*/system.md` 取 `shared/fragments/base.md` 的 `(version, sha256)` 摘要；`shared/fragments/base.md` 取自身摘要。

#### 2.3.2 评测集晋升与 `splitForPublish` 全历史防重洗（Web FR-05 / FR-C03）

1. **晋升服务（`apps/web/src/server/modules/evalops/evolution/promote.ts`）**：
   - 获取与 `sets/commands.ts` 相同的工作区级咨询锁，防止并发修改 `evalops_set.revision` 或重复入库；
   - 仅接受 `badcase.status === 'confirmed'`；`diagnostic_only` 仅写提案与标记不入集；
   - 晋升前置防泄露检查：同时校验 `source_case_id`、`family_id` 以及归一化题干哈希均未命中工作区冻结评测集的 `test` 分区；
   - 按来源严格契约写入：
     - `eval_failure`：同目标集 409 拦截；跨集复用 `source_case_id`；
     - `prod_anomaly`/`user_feedback`：可回查 Run 时复用第 36 课 `source_kind='run'` v2；不可查时降级 `manual` v3；
     - `manual`：严格符合 `0014_evalops_sets.sql` CHECK 约束——**`source_revision: 1`（正整数）**、`namespace: 'evolution'`、`external_id: badcase.badcase_code`、`source_digest: sha256(normalized_question)`，按 `(workspace_id, namespace, source_digest)` 去重；
   - 若目标集为 `frozen`，同事务触发 `next` 创建草稿；插入 `evalops_set_member(partition='validation', exposure='exposed')`，**同事务写入 `web.evalops_family_usage(..., purpose='exposed')`**（修复 P0-6！），并建立 `evalops_gold_standard(review_status='pending')`，返回直达 `#sets/${setId}/gold` 链接。
2. **`splitForPublish` 全历史防重洗（`sets/split.ts` + `sets/publish.ts`）**：
   - `publish.ts` 在 `preflight` 与 `publish` 均执行相同查询（保证 `content_digest` 一致）：扫描 `version < h.version` **全部历史冻结版本**（不加 `m.removed_at IS NULL` 过滤！），用 `COALESCE(NULLIF(btrim(m.family_id), ''), m.case_id::text)` 收集三集合：`historicalTestFamilies`、`historicalValidationFamilies`、`workspaceTunedOrExposedFamilies`；
   - `splitForPublish` 精确锁定优先级与行级数学公式见 [CODE_DESIGN.md §5](CODE_DESIGN.md#5-splitforpublish-全历史防重洗与-holdout-全出口脱敏)：
     - 冲突检出：命中 `historicalTestFamilies` 且同时曝光/调优/曾属 `validation` → 报错阻断；
     - 永锁 `validation`：含 `exposure='exposed'` 或命中 `historicalValidationFamilies` 或命中 `workspaceTunedOrExposedFamilies`；
     - 永锁 `test`：命中 `historicalTestFamilies` 且未污染（兼容 UI 创建集 `exposure='unknown'`）；
     - 未锁定家族 `assignUnlockedFamilies` 严格按行数计算 `remainingValTarget` 并以 **`unlockedRows`** 作桶分母，严禁把 `lockedValidation` 挤入 `test`。

#### 2.3.3 Evolution 串行编排、配对对比与异常恢复（Web FR-08 / FR-09）

1. **内部建单与手工列表隔离（`execution/commands.ts`、`queries.ts`、`jobs.tsx`）**：
   - 抽取 `createJobCore(ctx, input, { skipSaveExperiment, evolutionMeta })`：`createEvolutionEvalJob` 置 `skipSaveExperiment = true`，不写 `evalops_experiment`；审计日志按来源写入 `evolutionTaskId`/`evolutionStage`（满足 `store.ts:16` 原始类型约束）；
   - `queries.ts` 将 `experimentId` / `experimentRevision` 置为可空，`listJobs` / `listReports` 支持 `origin: 'all' | 'manual' | 'evolution'`（默认展示清晰「受控进化」徽标并禁止对 Evolution Job 触发 `prepare_clone` 与 `regrade`）；
   - **Baseline 11 维精确复用键 + 对称装配**：任务创建时一次性固化 `smoke_case_ids`（关联 Validation 题 ∪ 分层补齐至 `smokeCap`）；所有 Baseline 与 Candidate Job 均透传相同 `target_asset_paths: [task.target_asset_path]`（Baseline 的 `prompt_overrides = {}`）并纳入 `inputEnvDigest`，绝不复用非 Evolution 手工 Job；同工作区 Baseline 仅在 11 维指纹完全一致且 `status='completed' AND cancel_reason IS NULL` 时复用。
2. **Holdout 自动化终检与全出口脱敏（`grading.ts`、`report.ts`、`coordinator.ts`、`queries.ts`、`evalops-execution-handler.ts`）**：
   - **无死锁判分**：`coordinator.ts` 对 `isRestrictedEvolutionHoldout` 试次传 `automatedHoldoutGate: true` 给 `gradeTrialObservation()`——确保 Holdout 试次在任何分支（`borderline_score`、`low_confidence`、`incomplete_evidence`）下均不产出 `grading_status = 'review_required'`（关闭人工挂起，保留 `borderlineCount` 聚合统计，对 `confidence < 0.75` 自动追加 1 次盲裁收敛，仍不可评则置 `verdict='unjudged'` 并按 `pairedValidRatio >= 0.85` 裁决）；
   - **全出口脱敏**：拆分 `readJobDetailInternal`（供聚合与对比用）与对外 `readJobDetail`；新增 `sanitizeHoldoutSnapshot(snapshot)` 在 `appendReportRevision` 持久化前与 `readJobDetail`（含 SSE）、`readReportDetail`、`exportReportFile` 返回前清空 `topFailures`、`gateFailures[].samples`、`analysis.failureSummary[].sampleIds`、`analysis.evidenceRefs`、`analysis.slices[].evidenceRefs`、`explicitCaseIds` 并标 `holdoutRedacted: true`；
   - **硬拦截写与钻取入口**：在调用 Agent 前前置拦截 `GET /jobs/:id/trials/:itemId`（403）与 `GET /jobs/:id/pairs/:pairKey`（403）；拦截 Evolution Holdout Job 的 `submit_review`、`retry_trial`、`retry_failed`、`regrade`、`prepare_clone`（403）；当 `holdout_runs_count >= 1` 后无论 Holdout 终态为 `GATE_FAILED` 还是 `INVALID` 均禁用 `return_round`，且 `release` 强校验 Holdout 结论为 `READY_FOR_REVIEW`。
3. **独立心跳编排与恢复（`coordinator.ts`、`evolution/orchestrator.ts`）**：
   - `coordinator.ts` 使用独立 `evoTickRunning` 锁与普通 `reconcileJobOnce` 并行触发（不依赖 `activeIds.length > 0`，不被 6 分钟慢 Judge 阻塞）；
   - 在 `handleSubmitReviewFlow` / `handleRetryFailedFlow`（以及任务页显式 `sync_job` / `retry_baseline`）增加恢复钩子：关联 Validation Job 重新进入活跃或 `completed` 后自动重挂 `dispatched` 并推回 `evaluating`；
   - 任务创建、`start_holdout`、Holdout 结算、`release` 四处均实时重查 `web.evalops_family_usage`（统一 `COALESCE(NULLIF(btrim(family_id), ''), case_id::text)`），并统计工作区同 `(set_id, set_version)` 累计 Holdout 次数 `setVersionHoldoutRuns`（`>= 3` 显式警示）。
4. **配对四分类对比与受影响子集校验（`evolution/comparison.ts`，详见 [CODE_DESIGN.md §3](CODE_DESIGN.md#3-配对四分类对比safety_gates-与受影响子集引擎)）**：
   - 用 `Map` 索引（$O(N)$），强制校验 `caseId` 唯一性；`isFinalValid` 纳入 `!needsHumanReview`；
   - 全部核心差值在双侧共同有效交集 $P$（及非 `N/A` 交集 $P_k$）上计算，强制 `baseValidRatio >= 0.85 && candValidRatio >= 0.85 && pairedValidRatio >= 0.85`；
   - 共享 `report.ts:SAFETY_GATES`：`candidateSafetyFailures > 0` 无条件判 `GATE_FAILED`（移除冗余开关）；独立统计配对 `newHardGateFailures` 与 `unpairedCandidateGateFailures`；
   - 计算受影响子集 $A$（双侧任一命中 `consumed_target_paths`）：`consumedHits === 0` 判 `INVALID`；若 `affectedCaseCount === 0 || affectedFixed - affectedRegression <= 0` 禁止进入 `READY_FOR_REVIEW`；`consumedRatio < 0.15` 或 `affectedCaseCount < 2` 输出覆盖不足告警；
   - 按指标量纲强校验 `minTargetDelta`（`pass_rate` `[0,0.5]`、`avg_score` `[0,50]`、`rubric_rating:<id>` `[0,2.0]` 且校验维度属于绑定 v4 标准）并带 `EPS = 1e-9`；Stage 2b Holdout 采用不退化门禁（非 `INVALID`/`GATE_FAILED` 且 `pairedPrimaryDelta >= -EPS` 即通过至 `ready_for_release`）。

#### 2.3.4 EvalOps 执行适配器升级与双侧消费回执（Agent FR-C01）

完整代码设计见 [CODE_DESIGN.md §2](CODE_DESIGN.md#2-evalops-执行适配器真实契约适配与双侧追踪)：
1. **`RoutingService.select_route(..., predict_deliverable: bool = False)`**：仅当 `predict_deliverable=True` 时向分类 prompt 请求 `deliverable` 字段并写回 `SelectedRoute.deliverable`，不触碰 `current_execution.get()`、不触发 `prefetch_prompts` 或 `finish_delivery`，使 `tasks/{business_qa,data_analysis,dashboard,business_report}/system.md` 全部 4 类 100% 可达；
2. **多轮循环外初始化追踪器**：在 `run_agent_runtime_adapter` 的 `for turn_idx` 外部创建 `_TrackingPromptReader`（追踪 `target_paths` 与 `override_paths`）与 `_InMemorySkillRuntime`，续轮复用同一实例，避免丢失前轮命中记录；
3. **`TrialRunService` 覆写 `tool_catalog` 与 `execute_turn`**：
   - 仅当 `target_asset_paths` 非空（Evolution 试次）时启用，普通第 39 课试次路径零变更；
   - 命中 `tasks/*` 目标时在 `execute_turn` 开头将 `prompt_text(f"tasks/{resolved_task}/system.md")` 注入 `state.messages[0]`；
   - 命中 `skills/*` 目标时调用真实签名 `resolve_eligible_skills(manifests, scope_profile="platform", task=resolved_task, scene_id=route.scene_id, caller_role="main", capability_grants=cap_grants)`，直接注入 `eligibility.l1_catalog_markdown`，并向 `CatalogContext` 注册符合 `(parsed: LoadSkillInput, exec_ctx: ToolExecutionContext) -> ExecutionReceipt` 契约且对齐生产返回结构（`status/body/availableFiles/unlockedTools/nextAction`、`MAX_ACTIVE_SKILLS_PER_RUN=2`、`ActionableToolRejected`）的内存 `load_skill` 处理器；
   - `TrialTrace` 将 `load_skill` 同 `todo_write` 一起排除出 `first_business_action` 与业务 `sources`；
   - `environment_manifest_json` 落盘 `resolved_task`、`applied_override_paths`、`prompt_overrides_digest`、`consumed_target_paths`、`consumed_override_paths`、`loaded_skill_ids`。

#### 2.3.5 PromptOps 只读目录与单目标原子发布/回滚（Agent FR-C02）

完整代码设计见 [CODE_DESIGN.md §4](CODE_DESIGN.md#4-promptops-单目标原子快照发布与精准回滚)：
- 均严格先执行 `pointer = head(tx, lock=True)`，再检查 `PromptCommand(actor, request_id)`；
- `controlled_release`：校验 `expected_base_version`、`expected_base_sha256`、`expected_context_digest`（Skill 同包兄弟 / `base.md` 防漂移）、`file_row.draft_body is None`、`new_sha != expected_base_sha256`、`guardrails.py`；仅更新 `target_path` 并签发 `action="controlled_release"` + 新 `snapshot_no`；返回对齐 `PromptReceipt` 的标准回执；
- `controlled_rollback`：默认校验 `cur_ver == expected_current_version`（漂移时除非 `force=true` 返回 409）；不阻断也不清空已有 `draft_body`，仅在回执中返回 `has_stale_draft: bool`；保持 `restored_from_id = None`（满足 `ck_prompt_restore`），签发 `action="controlled_rollback"` + 新 `snapshot_no`。

#### 2.3.6 前端工作台与 Chat 反馈 UI（Web FR-01 / FR-C04）

- Chat 轮次反馈：`apps/web/src/components/analysis-run-feedback.tsx` 嵌入 `analysis-run-turn.tsx`，提交后留在当前页按 C-03 确认；
- EvalOps 第 7 页签：`apps/web/src/features/evalops/page.tsx` 新增 `["evolution", "受控进化", RefreshCw]`，路由至 `apps/web/src/features/evalops/evolution/*`，所有文案逐字对齐 PRD §8（C-01..C-10），新建抽屉使用 `.evalops-drawer`（960px Ant Design Drawer），详情抽屉 640px，4 条审阅必查项默认未勾选，非平台管理员双禁用发布与回滚按钮并展示 C-08，展示 Holdout 累计消耗提醒与受影响子集指标。

---

### 2.4 供评审的代码设计（for review check）

完整 7 表 SQL DDL 与最小权限矩阵、Agent `0027` 迁移、`TrialRunService` + `RoutingService` 适配、配对四分类对比引擎、PromptOps 锁序与 `PromptReceipt` 契约、`splitForPublish` 精确公式及 Holdout 全出口脱敏守卫均已完整展开在附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| **Skill 隔离 Trial 缺少 `python_analysis`/`search_documents`/`query_metric`** | 依赖多工具的 Skill 试次在隔离环境下工具子集小于线上 | 生成器输入显式附带 Trial 可用工具子集（`todo_write`, `database_query`, `load_skill`）；预检校验 DB Skill 非全 `scope_ref`；审阅页明示隔离边界；内联覆盖限 `64 KiB` | Agent 适配单测 + Skill 进化集成测试 |
| **多实例 Web 并发抢派同一 Evolution 实验** | 重复创建 `evalops_job` | `pg_advisory_xact_lock('evalops_ws_jobs:' \|\| workspaceId)` + `FOR UPDATE SKIP LOCKED` + 部分唯一索引 `uq_evolution_exp_single_active` + 确定性 `idempotency_key` | 并发集成测试 + PG 唯一约束验证 |
| **慢 LLM Judge 阻塞 Evolution 推进** | 进化任务状态卡滞长达 6 分钟 | `coordinator.ts` 为 Evolution 设独立 `evoTickRunning` 并发守卫，不依赖 `activeIds.length > 0` | Coordinator 并发单测 |
| **跨任务反复对同一 `(set_id, set_version)` 跑 Holdout 导致过拟合** | Holdout 失去独立验收价值 | 单任务 DB `CHECK (holdout_runs_count <= 1)` + 跨任务统计 `setVersionHoldoutRuns`（`>= 3` 醒目警示并建议换版） | 集成测试 + UI 核验 |
| **普通评测集既有测试因 `exposed` 锁 `validation` 断言变化** | 既有 `evalops-import.integration.ts:1156` 失败 | 按 §4 明确同步更新该集成测试样本曝光设置或预期，保持其余全部回归绿灯 | 运行全量 `pnpm test -F web` |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 上线顺序与回归同步 |
| --- | --- | --- | --- |
| `agent/main` `0026 → 0027` | 向后兼容：仅拓宽 `prompt_generation.ck_prompt_snapshot`；同步 `deployment.py: REVISION="0027"` | 旧 Agent 不认识新 `action` 枚举 | 先迁 Agent 库并部署 Agent，再迁 Web 库部署 Web |
| `web/main` `0020 → 0021` | 向后兼容：纯新增 7 张表与索引，不破坏既有表 | 无 | `pnpm db:migrate -F web` |
| `PromptReceipt` / `EvalRun` / `EvalOps` OpenAPI 契约 | 向后兼容：新增端点与可选字段（`previous_version`, `sha256`, `has_stale_draft`, `reason_code`） | 无 | 执行 `pnpm contracts` + `pnpm contracts:check` |
| `sets/split.ts`（FR-C03） | **有意安全收紧**：`exposure='exposed'` 成员不再被兜底逻辑洗入 `test` | `apps/web/tests/integration/evalops-import.integration.ts:1065-1156` 中全 `exposed` 样本断言 `{validation:1, test:1}` 将变为 `{validation:2, test:0}` | 同步更新该测试断言/测试数据并记录于 `IMPLEMENTATION.md`；UI 创建集（`exposure='unknown'`）100% 兼容 |

**数据库交付与验收矩阵**：
- `agent/main`：`pnpm db:sql -F agent`、`pnpm db:sql:check -F agent`、空库安装、`0026 → 0027` 升级、`/readyz` 200、`GET /v1/promptops/commands` 序列化 `controlled_*` 回执、`downgrade` 演练；
- `web/main`：`pnpm db:sql -F web`、`pnpm db:sql:check -F web`、空库安装、`0020 → 0021` 升级、`compass_web_runtime` 全部 7 表最小权限正反验（含 append-only 表拒 `UPDATE/DELETE`）、备份恢复演练。

---

## 5. 任务分解

| 任务 | 关联决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T-01 | D-02, D-06 | 新增 `apps/agent/migrations/versions/0027_promptops_controlled_release.py`、`apps/agent/src/compass_agent/promptops/guardrails.py`；修改 `promptops/{entities,service}.py`、`api/promptops.py`、`runtime/deployment.py`、`schemas.py`；生成 `apps/agent/db/main/sql/*` | 无 | `pnpm db:sql:check -F agent`、先锁头后幂等、草稿隔离发布、漂移/草稿回滚、`guardrails.py` 不变量单测（AC-40-08） |
| T-02 | D-01, D-06, D-08 | 新增 `apps/agent/src/compass_agent/evalops/{evolution_assets,evolution_llm}.py`；修改 `api/{evalops,models,sessions}.py`、`evalops/reader.py`、`schemas.py`；运行 `pnpm contracts` | T-01 | `evalops_large` 2 MiB 白名单、`feedback-context` 端点、Default-Deny 白名单、非 JEV 诊断、Skill 全包校验 + `empty_diff` 拦截、`pnpm contracts:check`（AC-40-01/02/04/05/06） |
| T-03 | D-03 | 修改 `apps/agent/src/compass_agent/routing/service.py`、`evalops/{adapters,runtime_observation}.py` | T-02 | `predict_deliverable` 无副作用可达 4 类 `tasks/*`、真实 `resolve_eligible_skills`/`LoadSkillInput` 内存加载、`load_skill` 排除 `first_business_action`、双侧 `consumed_target_paths` 与第 39 课全量回归（AC-40-05/06） |
| T-04 | §2.1.1 | 新增 `apps/web/db/main/migrations/0021_evalops_evolution.sql`；生成 `apps/web/db/main/sql/*`；更新 `apps/web/db/main/README.md` | 无 | `pnpm db:sql:check -F web`、PG 空库 + `0020→0021` 升级 + 全 7 表运行角色最小权限集成测试（AC-40-09） |
| T-05 | D-04, D-05, D-07 | 新增 `apps/web/src/contracts/evalops-evolution.ts`；修改 `sets/{split,publish}.ts`、`execution/{commands,queries,grading,report,coordinator,agent-client}.ts`、`http/evalops-execution-handler.ts`、`models/application/authorize.ts` | T-02, T-04 | `splitForPublish` 全历史锁定与单测、Holdout 全出口脱敏与自动终检无死锁、`createEvolutionEvalJob` 与可空 `experimentId`、独立 `evoTickRunning`（AC-40-03/05/07/08） |
| T-06 | D-01..D-08 | 新增 `apps/web/src/server/modules/evalops/evolution/{feedback,badcases,promote,tasks,orchestrator,comparison,release}.ts`、`server/http/evalops-evolution-handler.ts`；修改 `server/http/{handler,evalops-handler}.ts` | T-01, T-03, T-05 | 全套单元与 PG 集成测试覆盖 AC-40-01..08（含 `HOLDOUT_SENTINEL_955`、配对分母/安全门禁/受影响子集、实时 `family_usage`、前置路由与权限 403） |
| T-07 | §2.3.6 | 新增 `apps/web/src/components/analysis-run-feedback.tsx`、`apps/web/src/features/evalops/evolution/*`、`eval-evolution.css`；修改 `analysis-run-turn.tsx`、`features/evalops/{page,client,jobs}.tsx` | T-06 | 逐字对齐 PRD §8 文案与原型、1280/1440px 布局与键盘焦点核验（AC-40-01..09） |
| T-08 | 全部 | 运行 `pnpm check`、`pnpm build`、`pnpm db:migrate`、Code Review 修复与端到端实跑 + 浏览器验收 | T-07 | 全部门禁与 AC-40-01..09 实跑证据落盘 `IMPLEMENTATION.md` |

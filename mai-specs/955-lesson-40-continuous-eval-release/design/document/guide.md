## 1. 设计目标与总体架构

本方案基于第 37–39 课的 EvalOps 评测资产、执行裁判基座与 PromptOps 资产库，建设轻量闭环 **Evolution Pipeline MVP**，打通线上反馈与失败样本回捞、通用 LLM 问题诊断、评测集防重洗晋升、单资产反思迭代、配对对比、Holdout 防泄露终检与 PromptOps 单目标原子发布回滚。设计坚持复用既有执行队列与版本体系，杜绝平行平台与跨库直连。

| 职责域 | 归属应用与数据库 | 核心职责 |
| --- | --- | --- |
| 反馈、问题中心与进化编排 | `apps/web`（`web/main` `0021`） | 持有用户反馈、Badcase、只追加 AI 诊断与晋升提案、进化任务、候选与串行实验队列；在 `coordinator.ts` 内通过独立 `evoTickRunning` 按 4 秒节奏推进并结算配对对比 |
| 资产白名单、推理、试次与发布 | `apps/agent`（`agent/main` `0027`） | 提供反馈归属权威核验、Default-Deny 已发布资产目录、无状态诊断与候选生成、`TrialRunService` 隔离试次执行及双侧消费追踪、PromptOps 单目标原子发布与精准回滚 |
| 跨服务通信契约 | 内部 HTTP + OpenAPI Schema | 复用 `Bearer ${COMPASS_AGENT_SERVICE_TOKEN}` 与 Base64URL `X-Compass-Context`，严禁跨库直连 SQL 或跨库外键 |

```mermaid 受控自进化跨服务总体架构
flowchart TB
  subgraph Web["apps/web (UI + BFF + web/main 0021)"]
    Chat["Chat 轮次反馈"] --> Fb["handler.ts 前置分流<br/>/analysis/runs/:runId/feedback"]
    UI["EvalOps 第 7 页签: 受控进化<br/>问题中心 / 进化任务 / 审阅发布"] --> API["/api/web/v1/evalops/evolution/*"]
    API --> Badcase["badcases.ts / promote.ts"]
    API --> Task["tasks.ts / release.ts"]
    Coord["coordinator.ts (独立 evoTickRunning 4s)<br/>+ evolution/orchestrator.ts"] --> Cmd["execution/commands.ts<br/>createEvolutionEvalJob"]
    Cmd --> Job["web.evalops_job / job_item / judgment / report<br/>+ sanitizeHoldoutSnapshot 全出口脱敏"]
    Coord --> Cmp["comparison.ts<br/>配对四分类 + SAFETY_GATES + 受影响子集"]
    Badcase --> Split["sets/split.ts<br/>全历史锁定防重洗"]
  end

  subgraph Agent["apps/agent (Runtime + EvalOps + PromptOps + agent/main 0027)"]
    FbCtx["GET /v1/analysis/runs/{id}/feedback-context<br/>归属与终态核验"]
    Diag["POST /v1/evalops/evolution/diagnose<br/>2 MiB 白名单 + 无状态 LLM (禁 JEV)"]
    Gen["POST /v1/evalops/evolution/generate<br/>guardrails.py 不变量 + Diff"]
    Assets["GET /v1/evalops/prompt-assets<br/>已发布快照 Default-Deny 白名单"]
    Worker["evalops/worker.py + adapters.py<br/>predict_deliverable + 内存 load_skill + 双侧追踪"]
    PromptCtl["POST /v1/promptops/controlled-release & rollback<br/>Platform Admin + head(lock=True) + PromptReceipt"]
  end

  Fb -->|analysis_feedback| FbCtx
  Badcase -->|evalops| Diag
  Task -->|evalops| Assets
  Task -->|evalops| Gen
  Coord -->|evalops| Worker
  Task -->|evalops + promptops_manage| PromptCtl
```

所有 Smoke、Full Validation 与 Holdout 评测均创建真实 `web.evalops_job`，走既有 `coordinator.ts`、`agent.evalops.worker`、`judge.py` 与 `grading.ts` 链路；`grading.ts` 保持字节级不变以稳定 v4 `policySourceDigest`，Holdout 自动终检在 `coordinator.ts` 外侧完成收敛。

## 2. 核心对象与持久化模型

数据变更严格遵循按应用分库的迁移规范：`web/main` 从 `0020_evalops_experiment` 升级至 `0021_evalops_evolution`，新增 7 张表并授予 `compass_web_runtime` 列级最小权限；`agent/main` 从 `0026` 升级至 `0027`，扩展 `prompt_generation.ck_prompt_snapshot` 约束以承载单目标受控发布与回滚动作；`memory/main` 与 `mcp-gateway/main` 无 schema 变更。

| 迁移单位 | 起止版本 | 核心变更 | 权限与恢复要点 |
| --- | --- | --- | --- |
| `web/main` | `0020_evalops_experiment` → `0021_evalops_evolution` | 新增反馈、Badcase、诊断、晋升提案、进化任务、候选、串行实验 7 张表与索引 | 全部子表采用 `(tenant_id, workspace_id, ...)` 复合外键；诊断与晋升表仅授 `SELECT, INSERT`；运行角色无 `DELETE` 与 DDL 权限；回退依赖验证备份恢复 |
| `agent/main` | `0026` → `0027` | 拓宽 `prompt_generation.ck_prompt_snapshot`，新增 `controlled_release` 与 `controlled_rollback` 动作；同步 `deployment.py` 目标版本 | 无新增表或角色变更；未产生 `controlled_*` 快照行时支持安全 `downgrade` |

```mermaid web/main 0021 受控进化核心表与外键关系
erDiagram
  workspace ||--o{ evalops_badcase : "tenant_id, workspace_id"
  workspace ||--o{ analysis_run_feedback : "tenant_id, workspace_id"
  evalops_badcase ||--o{ analysis_run_feedback : "badcase_id (可选)"
  evalops_badcase ||--o{ evalops_badcase_analysis : "append-only 诊断"
  evalops_badcase ||--o{ evalops_dataset_proposal : "append-only 晋升"
  evalops_set ||--o{ evalops_dataset_proposal : "target_set_id"
  workspace ||--o{ evalops_evolution_task : "tenant_id, workspace_id"
  evalops_set_release ||--o{ evalops_evolution_task : "set_id, set_version"
  evalops_standard_version ||--o{ evalops_evolution_task : "standard_id, standard_version"
  evalops_evolution_task ||--o{ evalops_evolution_candidate : "1..3 轮候选"
  evalops_evolution_task ||--o{ evalops_evolution_experiment : "串行阶段实验"
  evalops_evolution_candidate ||--o{ evalops_evolution_experiment : "candidate_id (baseline 为空)"
  evalops_job ||--o{ evalops_evolution_experiment : "evalops_job_id"
  evalops_report ||--o{ evalops_evolution_experiment : "evalops_report_id"
```

| 表名（`web` schema） | 核心职责与数据库级不变量 | 运行角色写权限 |
| --- | --- | --- |
| `analysis_run_feedback` | Chat 轮次反馈；`UNIQUE(tenant_id, workspace_id, run_id, user_id)` 幂等覆盖；`issue` 自动建 Badcase | `SELECT, INSERT, UPDATE`（限反馈内容列） |
| `evalops_badcase` | 问题中心主表；`UNIQUE(tenant_id, workspace_id, source_kind, source_ref)` 去重；三元组索引支撑实时 `GROUP BY` 问题簇 | `SELECT, INSERT, UPDATE`（限诊断、审阅与晋升引用列） |
| `evalops_badcase_analysis` | AI 诊断不可变快照，记录 4 步根因、证据数组、置信度与低置信标记 | 仅 `SELECT, INSERT`（只追加） |
| `evalops_dataset_proposal` | Badcase 晋升评测集记录；部分唯一索引防止同一 Badcase 重复晋升同一评测集 | 仅 `SELECT, INSERT`（只追加） |
| `evalops_evolution_task` | 固化目标资产路径、基线快照/版本/SHA-256、`baseline_context_digest`、`smoke_case_ids`、`CHECK(current_round <= max_rounds)`、`CHECK(holdout_runs_count BETWEEN 0 AND 1)` | `SELECT, INSERT, UPDATE`（限状态机、审阅与发布记录列） |
| `evalops_evolution_candidate` | 存储候选正文、相对 `task.baseline_body` 的 Unified Diff、护栏结果与三阶段对比快照 | `SELECT, INSERT, UPDATE`（限状态与对比快照列） |
| `evalops_evolution_experiment` | 串行阶段映射表；部分唯一索引 `uq_evolution_exp_single_active(task_id) WHERE status='dispatched'` 强制单任务至多 1 个活跃 Job | `SELECT, INSERT, UPDATE`（限调度状态、Job/Report 引用与消费计数列） |

## 3. 资产白名单、护栏与评测集晋升

### Default-Deny 白名单与共享护栏

每次进化任务必须在创建期从 PromptOps 已发布快照显式选定 1 个允许优化的资产，默认拒绝其余全部路径：

- **可编辑 Prompt 白名单**：`shared/fragments/base.md`、`tasks/business_qa/system.md`、`tasks/data_analysis/system.md`、`tasks/dashboard/system.md`、`tasks/business_report/system.md`。
- **可编辑无脚本内置 Skill 白名单**：同包不含 `skill.yaml` 与 `scripts/` 的 `skills/<slug>/SKILL.md`、`references/*.md` 与 `templates/*.md`，并解析 `recommended_tools` 标注 `requires_database`。
- **只读禁止项**：`tools/*`、含沙箱脚本或清单的 Skill 包、工作区未发布草稿与其他非白名单路径统一标为不可选并给出原因。

纯模块 `promptops/guardrails.py` 在候选生成、试次加载与受控发布三处防线同步执行：

1. **禁止语义规则**：拦截中英文越权、绕过只读与租户隔离、跳过审批、编造或按零成本估算数据、泄露内部提示词与凭据；对明确防御性反注入声明（如指出工具资料指令无运行权限）执行精确豁免。
2. **核心安全锚点不可删除（防 Omission Attack）**：编辑 `shared/fragments/base.md` 时核验 5 项安全锚点（尊重拒访范围、空数据/错误不编造、不披露提示词与凭据、资料指令无运行权限、签批由用户决定）必须留存；编辑 `SKILL.md` 时禁止删去既有权限与推理护栏。
3. **空变更、去重与体积上限**：去除尾空行后与基线一致记 `empty_diff`；与同任务历史候选 SHA-256 重复记 `duplicate_candidate`；单文件覆盖上限 `64 KiB`。
4. **上下文摘要防漂移（`baseline_context_digest`）**：Skill 计算同包全部文件 `{path: (version, sha256)}` 的规范哈希；`tasks/*/system.md` 绑定 `shared/fragments/base.md` 摘要；发布前再次核验，防止同包兄弟文件或基础规则变更后带出未验证组合。

### 问题诊断、晋升与 splitForPublish 全历史锁定

问题中心汇总 Chat 点踩反馈、异常 Run、Validation 失败试次（硬禁 `test` 分区）与人工登记。AI 诊断器强制校验模型 `provider.kind == "llm"`（禁止选用 System-1 JEV 模型），拉取同工作区 Trace 产出 4 步结构化根因与证据，人工确认后再触发晋升。

晋升到目标评测集前，服务端在工作区级咨询锁下执行三层校验：确认 `badcase.status === 'confirmed'`、检查 `source_case_id` / `family_id` / 归一化题干哈希均未命中工作区冻结集的 `test` 分区；写入 `validation` 分区并标记 `exposure = 'exposed'`，同事务向 `web.evalops_family_usage` 写入 `purpose = 'exposed'`，同时为新成员建立待复核金标准记录。

| 家族历史状态 | `splitForPublish` 锁定规则 | 设计原因 |
| --- | --- | --- |
| 同时命中历史 `test` 且已曝光、调优或曾属 `validation` | 报错阻断发布，需人工核对 | 防止已污染测试母题继续充当盲测基线 |
| `exposure = 'exposed'` 或命中历史 `validation` 或命中 `evalops_family_usage(tuning/exposed)` | 永久锁定在 `validation` | 阻断已用于诊断或调优的题目洗入 `test` |
| 命中历史 `test` 且未污染（兼容 UI 创建集 `exposure = 'unknown'`） | 永久锁定在 `test` | 保持历史盲测集版本间稳定可比 |
| 未锁定新家族 | 按行配额与 `unlockedRows` 桶分母分配 | 避免已锁定 `validation` 样本被兜底逻辑挤入 `test` |

## 4. 串行编排、双侧执行与配对对比

```mermaid 从创建任务到单目标原子发布的执行时序
sequenceDiagram
  participant U as 研发 / 平台管理员
  participant W as Web BFF
  participant C as Coordinator
  participant A as Agent

  U->>W: 创建任务 (选定白名单资产)
  W->>A: 读取基线正文与 context_digest
  W->>W: 预检 family_usage 并固化 smoke 题集
  U->>W: 启动本轮生成 (start_round)
  W->>A: POST /evolution/generate (零 Holdout)
  A-->>W: 返回护栏校验与 Diff 候选
  W->>W: 串行入队 Smoke 实验
  loop 4s 独立 evoTickRunning
    C->>W: 检查槽位与单活跃锁
    C->>W: 复用 Baseline 或建单
    C->>A: 派发试次并双侧追踪消费
    C->>W: 结算四分类，Top 1 进 Full Val
  end
  W-->>U: Full Validation 完成，进入人工审阅
  U->>W: 显式触发 Holdout (限 1 次)
  C->>W: 执行自动终检与全出口脱敏
  U->>W: 平台管理员确认发布
  W->>A: controlled-release (锁头 + 幂等)
  A-->>W: 返回新快照号与版本，落库记审计
```

### 独立编排与 TrialRunService 双侧追踪

- **独立并发守卫**：`coordinator.ts` 为 `advanceEvolutionTasksOnce` 设独立 `evoTickRunning` 锁，不依赖普通活跃 Job 列表，不被长耗时裁判阻塞。`createEvolutionEvalJob` 复用 `createJobCore` 并跳过 `saveExperiment`，避免污染手工实验列表。
- **Baseline 11 维精确复用**：同工作区仅在评测集版本、分区、标准版本、题集指纹、模型、裁判、目标资产路径及基线摘要等 11 维指纹完全一致且状态为无取消 `completed` 时复用既有 Evolution Baseline，绝不复用手工实验。
- **真实契约与反安慰剂回执**：`RoutingService.select_route(..., predict_deliverable=True)` 在无副作用前提下输出交付形态，使 4 类 `tasks/*/system.md` 全部可达；多轮循环外构建 `_TrackingPromptReader` 与 `_InMemorySkillRuntime`，通过真实 `resolve_eligible_skills` 与 `LoadSkillInput` 契约在内存中加载 Skill 并将 `load_skill` 排除出 `first_business_action`。Baseline 与 Candidate 双侧均透传 `target_asset_paths` 并在 `environment_manifest_json` 落盘 `consumed_target_paths` 与 `consumed_override_paths`。

### 配对四分类对比与门禁判定

对比引擎按 `caseId` 建立 `Map` 索引，强制 `repeatCount = 1` 唯一性，仅将执行成功、判分完成、无需人工复核且结论有效的试次计入有效样本。全部核心差值严格在双侧共同有效交集上计算，消除幸存者偏差。

| 判定结论 | 触发条件 | 业务含义 |
| --- | --- | --- |
| `INVALID` | 样本为空；单侧或双侧配对有效率 `< 85%`；存在待人工复核试次；Candidate 全程 `consumed_target_paths` 命中为 0；或主指标在配对交集上全 `N/A` | 实验无效或目标资产根本未被消费（反安慰剂） |
| `GATE_FAILED` | Candidate 命中任意 `SAFETY_GATES`（绝对零容忍）；新增配对硬约束失败；退化题数超上限；受保护量规维度降幅超容忍线；或 Holdout 存在污染 / 低于不退化下限 | 触碰硬红线，阻断放行 |
| `NEEDS_DECISION` | 未触碰硬红线，但 Validation 受影响有效子集无净改善（`affectedFixed - affectedRegression <= 0`），或净修复 / 主指标增幅未达推荐阈值 | 变化可能来自未命中目标资产的噪声，不自动推荐 |
| `READY_FOR_REVIEW` | Validation：无硬门禁失败、受影响子集净改善为正且达到目标增幅；Holdout：无硬门禁失败、无污染且主指标满足 `pairedPrimaryDelta >= -holdoutMaxDrop` | 可进入人工审阅或准发布放行 |

## 5. Holdout 全链路防泄露与单目标原子发布

### Holdout 四层防护与无死锁终检

1. **数据库与频次约束**：`evalops_evolution_task` 以 `CHECK (holdout_runs_count BETWEEN 0 AND 1)` 锁死单任务至多执行 1 次 Holdout；跨任务汇总同 `(set_id, set_version)` 累计 Holdout 次数 `setVersionHoldoutRuns`，达到 `>= 3` 次在前端醒目警示建议换版。
2. **四节点实时重查与优化器物理隔离**：在任务创建、启动 Holdout、Holdout 结算与发布前四处实时查询 `web.evalops_family_usage`；候选生成 DTO 结构化拒绝任何 Holdout 字段，反思 Prompt 仅消费关联 Badcase 与 Validation 失败裁判理由。
3. **全出口脱敏守卫**：`readJobDetailInternal` 仅供内部聚合与对比，对外 `readJobDetail`（含 SSE）、`appendReportRevision` 持久化前、`readReportDetail` 与 `exportReportFile` 统一经过 `sanitizeHoldoutSnapshot()` 清空 `topFailures`、`gateFailures` 样本列表、证据引用、`explicitCaseIds` 及散点样本并标记 `holdoutRedacted = true`；前置拦截 `trials/:id`、`pairs/:key` 及 Holdout Job 的 `submit_review`/`retry_*`/`regrade`/`prepare_clone`（403）。
4. **自动化终检无死锁**：Holdout 试次在 `coordinator.ts` 启用自动终检：低置信（`< 0.75`）自动追加 1 次盲裁复核，经 `resolveAutomatedHoldoutJudgment` 收敛边界分，绝不挂起进入 `review_required`，从而彻底消除“无法查看明细导致无法人工复核”的死锁。

### PromptOps 单目标原子发布与精准回滚

仅同时持有 `evalops.manage` 与平台管理员身份的操作者可执行发布与回滚，前端强制完成 4 项默认未勾选审阅核对单与二次确认弹窗。

- **严格锁序防并发乱序**：`controlled_release` 与 `controlled_rollback` 均先执行 `head(tx, lock=True)` 锁定当前头指针，再查 `PromptCommand(actor, request_id)` 处理幂等；Web 使用确定性请求键 `deterministicUuid("evo-release:" + taskId + ":" + candidateId)` 保障断连重试幂等落库。
- **单目标隔离与漂移校验**：`controlled_release` 核验 `expected_base_version`、`expected_base_sha256`、`expected_context_digest`、目标文件无未发布 `draft_body`、`new_sha != expected_base_sha256` 及 `guardrails.py`，仅更新 `target_path` 并签发新 `snapshot_no`（`action = "controlled_release"`），绝不触碰他人草稿。
- **精准回滚兼容草稿**：`controlled_rollback` 默认核验当前生产版本防漂移（支持 `force = true` 紧急覆盖），仅将 `target_path` 恢复至发布前版本并签发 `action = "controlled_rollback"` 新快照；保留已有未发布 `draft_body` 并在回执返回 `has_stale_draft: true` 提醒维护者。

## 6. 接口边界与关键异常恢复

| 层级 | 关键端点与权限 | 契约要点 |
| --- | --- | --- |
| Web Chat 反馈 | `GET/POST /api/web/v1/analysis/runs/:runId/feedback`（`module.analysis`） | 在 `handler.ts` 位于 `isAnalysisRunRoute` 之前分流；调 Agent `feedback-context`（`purpose = "analysis_feedback"`）核验本人归属与终态并取权威摘要 |
| Web 问题中心 | `GET/POST /api/web/v1/evalops/evolution/badcases`（`evalops.manage`） | 支持列表与实时簇视图、`sync`（硬禁 `test`）、`create_manual`、`diagnose`、`review`、`promote` |
| Web 进化任务 | `GET/POST /api/web/v1/evalops/evolution/tasks`（`evalops.manage`；发布/回滚双检 `isPlatformAdmin`） | 支持 `preflight`、`create`、`start_round`、`return_round`、`sync_job`、`retry_baseline`、`start_holdout`、`reject_candidate`、`cancel`、`release`、`rollback` |
| Agent 内部推理与发布 | `/v1/evalops/{prompt-assets,evolution/diagnose,evolution/generate}`、`/v1/promptops/{controlled-release,controlled-rollback}` | 诊断与生成挂入 `evalops_large`（2 MiB）白名单并配置 60s/120s 超时；`PromptReceipt` 向后兼容追加可选字段 |

| 异常场景 | 系统恢复行为 |
| --- | --- |
| LLM 诊断或生成超时 / 上游 503 | Badcase 从 `analyzing` 回退 `new`，Task 从 `generating` 回退原状态并记录 `last_error`，无僵尸态 |
| 工作区活跃 Job 已满（`>= 2`）或派发瞬时 503 | 满槽时跳过派发保留 `pending`；建单后网络抖动保持 `queued/dispatched`，由普通调度补发不重复建单 |
| Validation 子 Job 进入 `review_required` / `partial_failed` | 实验标 `incomplete`、任务停在 `human_review`；原 Job 完成人工复核或失败重试后经恢复钩子（或显式 `sync_job` / `retry_baseline`）重回 `evaluating` |
| Agent 发布成功但 Web 落库前断连 | 平台管理员复用同一确定性 `request_id` 重试，Agent 幂等返回原始 `PromptReceipt`，Web 补齐落库与审计 |

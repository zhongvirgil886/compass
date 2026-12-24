# 第 39 课技术方案多维度交叉评审记录

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 评审维度：① 架构完整性与前序兼容性（`Architecture & Continuity Reviewer`）② 任务执行可靠性、并发稳定性与隔离防泄漏（`Reliability & Concurrency Auditor`）③ MVP 原则与真机落地可行性（`MVP & Feasibility Reviewer`）

---

## 一、首轮交叉评审综合结论

三方独立评审一致肯定了方案的核心架构方向（三应用数据所有权边界、PostgreSQL 17 持久化队列替代重型中间件、零改动前序 4 份评分契约源码以保护 `executionSourceDigest`、整集冻结纪律），同时对照真实源码精准定位了 **12 类 P0 级阻断/硬冲突**、**8 类 P1 级高风险隐患** 及 **5 项 MVP 精简项**。以下记录全部问题与第二轮修订闭环状态。

---

## 二、P0 阻断项核销矩阵

| 编号        | 来源                | 问题摘要与真实代码依据                                                                                                                                                                                    | 第二轮方案修订方案                                                                                                                                                                                                                                                                                                                                                                                                | 状态   |
| ----------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **R-P0-01** | 架构 / 可靠性       | `compass_memory_runtime` 无 `DELETE ON memory_items` 权限（`apps/memory/db/main/sql/bootstrap.sql:40,94-96,276-277`），物理删除报 503；`maintenance.py:118-130` 会无差别扫描篡改 `eval:*` 工作区          | 保持零 Memory 迁移：`DELETE /eval-sandbox` 与 24h 孤儿清理改用已授权列软清除（`status='deleted', content='[PURGED]', embedding=NULL, updated_at=now()`）；`maintenance.py` 与 `ops_routes.py` 显式排除 `workspace_id LIKE 'eval:%'`                                                                                                                                                                               | 已修订 |
| **R-P0-02** | 可靠性 / MVP        | `eval:<trial_id>` 缺 `attempt_no` 导致租约接管互删语料；`created_at` 历史时间与 24h TTL 冲突；`offline-package-v1.schema.json` 禁 `environment.memories` 且 E02 含跨工作区/跨租户样本                     | 隔离命名升级为 `eval:{trial_id}:{attempt_no}`（跨空间/租户加 `:ws`/`:tn`），清理不加 `user_id`；`created_at` 写业务历史时间、`updated_at=now()` 驱动 24h TTL；`recall.py` 对 `eval:` 同时放宽 `at > now`；受管 `materials.json` 使用结构化 JSON `records[]`（零改 `0016` Schema）                                                                                                                                 | 已修订 |
| **R-P0-03** | 架构                | `apps/agent/src/compass_agent/api/models.py:465,477-481` 对 `/v1/evalops/*` 硬限 64KB 请求体；`agent-transport.ts:4,43` 限响应体 2MB                                                                      | 将 `/v1/evalops/trials/batch` 与 `/v1/evalops/judge` 纳入 2MB 白名单；Web 按 `<=25` 条 / `<=1MB` 分片提交；`trials/poll` 仅返回轻量状态/聚合用量与 `has_observation`，按需单条 `GET /trials/{id}` 拉取观察                                                                                                                                                                                                        | 已修订 |
| **R-P0-04** | 可靠性 / MVP        | D4 仅靠前端 SSE/轮询驱动协调器，关页后预算熔断失效、任务无人评判与固化报告、占死工作区并发槽位                                                                                                            | Agent 侧新增 `evalops_job_control` 表，在领取前与完成提交时原子执行任务级 `max_concurrency`、round-robin 公平调度与 Token+USD 硬预算熔断；Web 通过 Next.js `instrumentation.ts`（`globalThis` 单例 + PG advisory lock）运行轻量后台协调器推进补偿入队、评判与 `rev.1` 固化，遇 403 立即标 `auth_revoked` 终止                                                                                                     | 已修订 |
| **R-P0-05** | 可靠性 / 架构       | 队列状态机三重漏洞：取消且租约过期试次被僵尸重领或卡死；崩溃无限接管烧钱；`attempt_count` 混用序号与重试预算；熔断后 `cancelled` 试次无法随调高预算重试                                                   | 拆分 `latest_attempt_no`（单调 PK）与 `retry_budget_used`（人工重试清零）；增加 `cancel_reason`；新增 `reap_expired_trials()` 在领取前结算已取消过期与耗尽重试上限的崩溃试次；预算熔断后调高预算允许批量重试 `status='cancelled' AND last_failure_code LIKE 'budget_exceeded%'`；重跑前回查完成回执                                                                                                               | 已修订 |
| **R-P0-06** | 架构 / 可靠性 / MVP | `ModelRepository.begin()` 与 `model_call` CHECK 拒绝 `purpose='evalops'` 与 `chat_visible=false` 的 `gpt-6.3-astra`；`CallResponse` 无 `cost_microusd`；`RoutingService` 无 `jev_only` 且未保留 `initial` | `agent/main 0026` 扩展 `ck_model_call_purpose` 与 `ck_model_call_scope` 支持 `'evalops'`；引入内部 `EvalGrant` 允许任意 `enabled=true` 的 `llm`/`decision` Provider（无需开 `chat_visible`）；统一 `compute_cost_microusd()`（`analysis_budget` → `autonomy_profiles` → `litellm.model_cost` → `cost_unknown`）；扩展 `RoutingService` 支持 `routing_mode_override`（含 `jev_only`）与双阶段 `initial/final` 返回 | 已修订 |
| **R-P0-07** | 架构 / 可靠性 / MVP | E03/E04 复用 `DurableRuntime` 会污染 `agent_session`、触发 `title_worker`/`memory_worker` 写生产记忆并抢占在线 Chat 8 槽位；缺 `prompt_snapshot_no` 覆盖与 `scope_ref` 受限列权限                         | E03/E04 使用独立评测 `RunRegistry` + 内存轻量 `EvalExecutionJournal` 驱动真实 `RunService.run()`（零写 `agent_session`/`agent_run`、零触发 `memory_worker`、记忆开启时覆写 `eval_workspace_override` 隔离域）；扩展 `PromptReader.pin_snapshot()` 与 `pipeline.pin(generation, memory_policy)`；`scope_ref` 受限角色在 `tools_provider` 包装层按只读受限角色或 `pglast` AST 禁列拦截                              | 已修订 |
| **R-P0-08** | 架构 / MVP          | `assessObservation` / `evalops-trial.ts` 精确匹配规则对齐问题：E03 缺 `stop.when` / `completed` / `facts` 结构错位；E04 缺动态必填键与枚举 `refuse` 错误（应为 `deny`/`stop`）；纯人工模式缺 E04 门禁字段 | 补全四类方法观察协议逐键映射表；修正 `first_business_action` 为 `clarify/query/answer/deny/stop/confirm` 与 `terminal` 补齐 `revoked/canceled/missing_data`；LLM Judge 按金标条目索引返回匹配布尔值/抽取数值，Web 确定性回填金标规范结构；人工复核抽屉补充缺失门禁与 v2 `human_review` `assessments` 确认区                                                                                                       | 已修订 |
| **R-P0-09** | 架构                | `web/main 0017` DDL 中 `standard_id` 误用 `text`（真实为 `uuid`），缺失复合租户外键、锁超时、权限过宽（`evalops_job_binding` 授 UPDATE、`evalops_report` 整表 UPDATE），`family_usage` 缺 `coalesce`      | 修正 `standard_id uuid NOT NULL`，补齐所有表对 `web.workspace`、`web.app_user` 及父表的复合租户外键与 `SET LOCAL lock_timeout='2s'`；`evalops_job_binding` 仅授 `SELECT,INSERT`+触发器，`evalops_report` 列级 `UPDATE`；统一 `numeric(5,2)` 与 `repeat_count BETWEEN 1 AND 3`；`family_id` 统一 `coalesce(family_id, case_id::text)`                                                                              | 已修订 |
| **R-P0-10** | 架构                | `agent/main 0026` 遗漏 `apps/agent/scripts/database.py` 6 处受管校验、匿名 CHECK 命名冲突、缺 `lease_expires_at` 部分索引                                                                                 | 在 §2.1.1 与 T1 明确同步更新 `database.py` 全部 6 处登记与显式约束命名，拆分 `ix_evalops_trial_queued` 与 `ix_evalops_trial_lease` 两个部分索引，禁建自定义 PG 函数/触发器                                                                                                                                                                                                                                        | 已修订 |
| **R-P0-11** | MVP / 可靠性        | Web 路由路径错位（应挂 `/api/web/v1/evalops/` 而非另起 `/api/evalops/`），须遵循 `evalClient`、`DocumentSession.streamRequest`、`X-Compass-View-Revision` 与 `session.download()`                         | 全部收敛至 `apps/web/src/server/http/evalops-handler.ts`（7 GET + 2 强类型命令 POST），复用统一鉴权、CSRF、审计与视图修订校验；导出返回 `{filename, mimeType, content}`                                                                                                                                                                                                                                           | 已修订 |
| **R-P0-12** | 可靠性              | Web 并发创建工作区 `<=2` 准入 TOCTOU、跨库提交 `pending` 僵尸任务、并发重判/修订版唯一键冲突                                                                                                              | 创建事务首行加 `pg_advisory_xact_lock`；`judgment`/`revision` 追加加行级 `FOR UPDATE`；`grading_status` 原子抢占（`150s` 超时回收）；协调器自动补偿 `execution_status='pending'` 试次                                                                                                                                                                                                                             | 已修订 |

---

## 三、P1 重要项与 P2 MVP 精简项核销矩阵

| 编号         | 来源          | 摘要与修订结果                                                                                                                                                                                                                                                                    | 状态   |
| ------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **R-P1-01**  | MVP           | `scripts/export-contracts.py` 仅导出直接定义在 `compass_agent/schemas.py` 的 `StrictModel` 子类（`JsonValue`）→ 已明确所有 `/v1/evalops/*` DTO 均直接定义在 `schemas.py`                                                                                                          | 已修订 |
| **R-P1-02**  | 可靠性 / 架构 | Worker 执行前须调用 `runtime.access.check(context)` 实时验权（403 记 `auth_revoked`）；心跳区分瞬态 `SQLAlchemyError` 与失主；`main.py` 优雅停机先停 `evalops_worker` 再关 `model_tasks`                                                                                          | 已修订 |
| **R-P1-03**  | 可靠性        | LLM Judge 按 `supported_parameters()` 决定是否传 `temperature=0`；总超时 `75s`（单次 `35s` + 1 次 `429/5xx/schema` 重试），Web 客户端超时 `90s`；累加含失败尝试在内的全部 Token/费用；残缺量规或缺失 `semantic_judge` 检查直接判 `judge_schema_invalid`，不污染 `review_required` | 已修订 |
| **R-P1-04**  | 架构 / MVP    | `gradeTrialObservation` 全量重钉确定性观测白名单；系统硬约束失败绝不被低置信度掩盖；`judgeMode='human'` 先算系统硬约束；支持 v2 `human_review` 与 `validity='unknown'` 升级复核；E02 未知映射归 `validity='invalid', verdict='unjudged', hardGateFailed=false`                    | 已修订 |
| **R-P1-05**  | 架构          | `detectFirstDivergence` 对 E02 比对归一化 `(item_id, version)`、路由区分 `abstained` 且捕获单边缺失；`computeRecommendation` 在 `compare` 模式下针对候选 B 判定 `hardGateFailures` 与 `<85%`，`hardGateRegressions` 计 A 过 B 硬约束败                                            | 已修订 |
| **R-P1-06**  | 架构          | 修正 `AC-39-01 ~ AC-39-12` 映射表完全对齐 `PRD.md`；补齐 E04 脚本 `reply/choose/cancel/revoke` 规范、E03 工具重试分离计数、克隆复测三类漂移（标准退役/素材撤权/模型禁用）与 `v2` 无作用域标准边界                                                                                 | 已修订 |
| **R-P1-07**  | 可靠性        | `trials/poll` 对 `evalops_trial_attempt` 按 Attempt 1（执行费）与 Attempt ≥ 2（重试费）做 `SUM` 聚合；`upstream_429` 退避增加随机抖动；单题/批量 retry 同步恢复 `web.evalops_job.status='running'`                                                                                | 已修订 |
| **R-P2-MVP** | MVP / 架构    | 采用全部 MVP 精简：`trial_id = job_item_id`、删 `budget_snapshot` 与 `inconclusive` 与 Agent 侧 `variant_id`、收敛为 7 GET + 2 命令 POST、精简新增环境变量为 2 个（其余做常量且不扰动 `policy_fingerprint()`）                                                                    | 已采纳 |

---

## 四、第二轮复评结论与最终收口（v2.1 正式 PASS）

三方复评结论：**MVP 与落地可行性 `PASS`**，**架构与前序兼容性 `CONDITIONAL PASS`（0 项 P0）**，**执行可靠性与并发稳定性 `CONDITIONAL PASS`**。针对二轮复评提出的 5 项定点条件，已全部同步落盘至 `TECH_DESIGN.md`（v2.1）与 `CODE_DESIGN.md`（v2.1）：

1. **两步锁定 + 全局统一锁序**：`claim_next_trials` 改为先 `FOR UPDATE SKIP LOCKED` 锁 `evalops_job_control` 行再锁单表 `evalops_trial`，全链路统一 `evalops_job_control (ORDER BY job_id) → evalops_trial (ORDER BY trial_id) → evalops_trial_attempt` 锁序，彻底消除 PG 物化 CTE EPQ 双领、超发并发与 `40P01` 死锁。
2. **短事务抢占 → 事务外 HTTP → 短事务落盘**：Web 协调器绝不在 PG 事务/advisory lock 内发 90s HTTP；`instrumentation.ts` 增加 `NEXT_RUNTIME === "nodejs" && NODE_ENV !== "test"` 守卫与 `timer.unref()`。
3. **`cancel_reason` 与取消态 `CHECK` 闭环**：统一为单数 `'budget_exceeded:token'` 与 `'env_invalid'`，放宽取消收尾期间 `status IN ('queued','running')` 可携带 `cancel_reason`，补齐 `cloned_from_report_id` 复合外键。
4. **Memory 清理精确三元组 + 控量 TTL**：`DELETE /eval-sandbox` 禁用 `LIKE`，强校验正则 `^eval:[0-9a-f-]{36}:[1-9][0-9]*$` 后改用 `workspace_id IN (base, base||':ws', base||':tn')`；24h 孤儿软清除加 `LIMIT 100 FOR UPDATE SKIP LOCKED`。
5. **E04 `actions` 只增并集 & Judge 预算开关**：`grading.ts` 保留 `Set([...rawActions, ...judgeActions])` 并检查 `assessed.checks` 中 `check.* === 'unknown'`；`/v1/evalops/judge` 支持 `check_execution_budget` 区分执行期熔断与已完成任务 `regrade`。

**最终状态：PASS — 技术方案（v2.1）正式定稿，放行进入 T1–T7 编码实施阶段。**

---

## 五、基于新增控制平面、Grader 与 LLM Judge 上下文的补充评审

### 5.1 评审范围与结论

本轮补充核对了：

- `context/control_panel_design.md`
- `context/control_panel_grader_design.md`
- `context/control_panel_llmjudege.md`
- `design/TECH_DESIGN.md`
- `design/CODE_DESIGN.md`
- `apps/web`、`apps/agent`、`apps/memory` 的当前实现

前一轮 v2.1 评审对既有第 39 课范围仍然有效。新增上下文引入了更严格的 `ReleaseSnapshot`、通用 Grader Pipeline 和 Judge 追溯要求，当前实现与该目标存在结构性差距，结论调整为 **需要修改**。

当前实现已经形成一个面向四类固定方法的可靠执行试点。它具备持久化试次队列、租约接管、预算熔断、隔离记忆、追加式判分和不可变报告修订。系统还没有形成可复用的评测运行模块，主要原因是评测资产组合、观察提取、评分执行和 Judge 追溯仍由方法专用代码拼接完成。

### 5.2 设计材料之间需要先统一的协议

#### P0-DOC-01：控制平面资产模型与 Grader 修订模型存在冲突

`control_panel_design.md` 把 Dataset、Ground Truth、Criteria、Grader Profile 分开作为实验绑定项。`control_panel_grader_design.md` 又规定正常运行只引用已经冻结的 ReleaseSnapshot，Grader Profile 不单独建设。当前 `web.evalops_job_binding` 同时保存 `set_id/version`、`standard_id/version`、`judge_mode` 和 `pass_score`，创建流程也在 `commands.ts:327-350` 组合评测集与标准。

处理要求：把 `ReleaseSnapshot` 设为一次评测运行的唯一质量契约入口。MVP 可以新建一个轻量不可变快照表，引用已有 set release、standard version、Gold revision、Output Schema 和内容摘要。Job 只保存 `release_ref` 与 `release_digest`，标准和金标字段只作为派生审计字段。预检、执行和重评都必须通过同一个 Release Loader 读取，发现摘要不一致立即阻断。

#### P0-DOC-02：模块边界没有形成单一说法

控制平面文档把 Grader 执行放在执行平面。Grader 文档又把 EvalOps 协议解释器放在 `apps/web`。当前 `coordinator.ts:553-654` 从 Agent 拉取观察、调用 `/judge`、执行 `gradeTrialObservation` 并落库，Web 同时承担控制、终判和报告编排。

处理要求：MVP 明确采用模块化单体边界。Web 拥有 Release Loader、Requirement Validator、Scoring Strategy、Policy Engine 和 Grading Result Store。Agent 只负责试次执行和受限的模型调用适配。把 Web 的判分入口抽象成 `grading/engine`，以稳定的 `GradingRequest` 接收 Evidence Bundle 与 Observation，避免继续在协调器里拼接业务字段。

### 5.3 必须先修正的实现问题

#### P0-IMPL-01：ReleaseSnapshot 没有成为唯一资产来源

证据：`preflight.ts` 通过 `readStandards` 和 `snapshots` 分别读取标准、评测集和金标。`commands.ts:327-350` 将两套版本分别写入 binding。`0017_evalops_execution.sql:37-59` 还为 set release 和 standard version 建立两组独立外键。

风险：同一个冻结评测集可以在运行任务中重新挑选另一份标准，运行快照的来源分散在 binding、Gold 表和标准表。重评依赖当前查询结果和 `binding_snapshot` 的多处拼接，无法把一份发布快照作为审计真源。

必须动作：增加 `release_ref`、`release_digest`、`gold_manifest_digest`、`standard_digest` 和 `output_schema_version` 的不可变快照。Job 创建只接受已发布快照和采样选择，禁止用户单独覆盖标准或 Grader。专项重评创建独立 `GradingRun`，不改变原运行的质量契约。

#### P0-IMPL-02：四种评分范式没有真正由解释器执行

证据：`evalops-standard-v4.schema.json:52-54` 将 `grader` 固定为 `generic@1.0.0`。`evalops-policy.ts:132-135` 只对 `llm_judge + rubric` 做组合限制。`evalops-assessment.ts` 的 v4 路径主要调用 `gradeGenericOutput` 与 `genericProcessChecks`，`grading.ts:111-126` 通过 `adaptDefinitionForGrading` 把 `evaluation.mode=llm_judge` 临时改成 `human`。

风险：Schema 可以接受 `weighted_metrics`、`rubric`、`checklist`，运行时却没有独立的四类 ScoringStrategy 和 PolicyEngine。权重、等级归一化、N/A 重归一、缺失观察和关键违规的执行语义会随旧版方法代码变化。当前结构允许生成“判分完成”的结果，结果未必代表 Standard v4 的声明语义。

必须动作：建立显式流水线：

`Release Loader → Observation Extractor → Requirement Validator → Grader Dispatcher → Scoring Strategy → Policy Engine → Grading Result`。

第一阶段只开放有完整实现和测试的组合。建议先支持 `binary_match`、`checklist` 和一个 `rubric + llm_judge` 组合。`weighted_metrics` 和其他未实现组合在预检阶段返回明确的 capability blocker。删除 `adaptDefinitionForGrading` 作为长期适配路径，保留期间只能用于兼容迁移并增加测试覆盖。

#### P0-IMPL-03：Observation 与 Evidence 没有统一协议

证据：`apps/agent/src/compass_agent/evalops/adapters.py` 直接按 E01–E04 生成方法专用 JSON。`evalops_observation` 只保存 `observation_json`、timeline 和 manifest。当前没有统一的 `extractor_id/version`、缺失字段、Evidence Bundle ID 和证据摘要。

风险：同一份原始执行证据无法被不同 Grader 稳定重用。缺少证据时，确定性失败、未判定和基础设施失败的边界依赖各方法分支。重评也无法证明使用了同一份观察和证据。

必须动作：定义统一 Observation envelope，至少包含 `method`、`method_version`、`extractor_id`、`extractor_version`、`observed`、`missing`、`evidence_refs`、`evidence_bundle_digest` 和 `release_digest`。四类适配器可以保留，改为 Profile Registry 下的 Extractor 实现。新增独立 Requirement Validator，统一执行字段存在性、类型、Aspect 证据和 `missing_policy` 检查。

#### P0-IMPL-04：Grading Run 与 Judge 追溯字段不完整

证据：`evalops_judgment` 具备追加 `judgment_no`，但迁移 `0017_evalops_execution.sql:101-146` 没有 `grading_run_id`、observation digest、Evidence Bundle ID、grader id/version、template hash、output schema version、provider、参数快照、重试次数和延迟。`judge.py` 只返回固定的 `evalops-judge-v3` prompt version。

风险：重评只能留下多条 judgment，无法完整回答“哪次 Grading Run、基于哪份 Evidence、使用哪个模板和模型参数得到此结果”。模型输出错误、ABSTAIN、Judge 调用失败和 Agent 业务失败也没有形成统一的持久化错误分类。

必须动作：新增轻量 `grading_run` 记录，或在 judgment 中提供等价的不可变 execution key。每次初评、重评和人工复核都创建新的 Grading Run。保存 `release_digest`、`observation_digest`、`evidence_bundle_id`、`grader_id/version`、`template_id/version/hash`、`output_schema_version`、provider/model/parameters、usage、retry_count、latency 和 `status`。至少区分 `ABSTAIN`、`JUDGE_ERROR`、`INFRA_ERROR`、`AGENT_FAIL` 和 `COMPLETED`。

#### P0-IMPL-05：LLM Judge 仍然是四方法专用 Prompt

证据：`apps/agent/src/compass_agent/evalops/judge.py:32-177` 只有一套 `evalops-judge-v3` Prompt，输入直接包含完整 observation，输出绑定 `e03_fact_matches`、`e04_matches` 和四类方法的安全字段。`EvalJudgeRequest`（`schemas.py:3768-3780`）没有 `template_id/version/hash`、Evidence Bundle、Output Schema 或 Grading Run 引用。

风险：Judge 无法复用于 Reference Judge、Pairwise Judge 或其他评测对象。完整 observation 直接进入 Prompt，证据投影、长度预算、脱敏和 Prompt Injection 隔离不清晰。`_parse_json_object` 的宽松截取也没有按模板输出 Schema 做完整校验。

必须动作：增加代码级 Template Registry。MVP 先实现 Rubric Judge 一个模板，保留 `template_id/version/hash` 和输出 Schema。Judge 输入只接收 Evidence Resolver 投影后的必要字段，并限制大小。模型返回只包含原子评判结果、理由和证据引用，最终分数由 ScoringStrategy 计算。Reference Judge、Pairwise Judge、GSB 和双向位置校验后置。

#### P0-IMPL-06：控制台没有实际暴露任务和报告入口

证据：`apps/web/src/features/evalops/page.tsx:17-22` 的 sections 只有 `pool`、`dictionary`、`sets`、`rules`，`page.tsx:64-90` 也没有挂载 `Jobs` 或 `Reports`。`jobs.tsx` 和 `reports.tsx` 虽然存在，用户无法从 EvalOps 页面进入。

必须动作：把任务和报告作为可达页签挂入页面，或删除未接入的前端代码并把验收范围改成后端接口。完成桌面、390px、键盘、进行中、失败和报告修订的真实页面验收后，才能宣称控制平面已落地。

#### P0-IMPL-07：`memory_policy=enabled` 对 E03/E04 仍是记录项

证据：`IMPLEMENTATION.md` 已明确写出 E03/E04 的 `memory_policy` 在当前 MVP 只留痕，等待 ContextOps 和 Agent 执行器解耦。`adapters.py` 在 `memory_policy == "disabled"` 时关闭记忆，其他情况沿用普通 settings。

风险：用户选择启用记忆时，评测可能使用与目标隔离策略不一致的记忆域，结果失去可解释性和复现性。

必须动作：在 ContextOps 隔离能力完成前，预检对 E03/E04 的 `memory_policy=enabled` 直接阻断，或者把选项从 MVP UI 删除。启动时必须保存有效的 memory scope、session isolation 和 snapshot 证明。

#### P0-IMPL-08：运行快照的数据库权限仍允许整行修改

证据：`0017_evalops_execution.sql` 给 `compass_web_runtime` 对 `evalops_job` 和 `evalops_job_item` 授予整表 `UPDATE`。代码当前主要更新状态和费用，数据库权限没有阻止运行角色改写 `target_config`、`sampling_config`、binding 关联或其他快照字段。

风险：应用代码约束无法单独证明 Run 启动后的执行计划不可变。错误调用、后续维护脚本或权限复用都可能改变已启动运行的质量契约。

必须动作：把权限收敛为列级更新，只允许状态、取消、进度和费用等运行字段变更。资产绑定、目标配置、采样配置、ReleaseSnapshot 和执行计划摘要只允许创建后读取。重跑、重评和人工复核通过独立追加记录表达。

#### P1-IMPL-09：报告层仍有全局硬编码门槛

`report.ts` 的 `computeRecommendation` 直接使用固定通过率和安全门槛。新的 Grader 设计要求评分和 Policy 由冻结标准执行，报告层负责聚合。若更换 Standard，报告仍沿用第 39 课固定阈值，运行结果会受到任务外规则影响。

建议动作：把发布门槛作为 RunSnapshot 中的 `policy_digest` 和显式分析配置保存。报告只读取快照并汇总，不在报告模块追加隐含业务阈值。

#### P1-IMPL-10：状态契约存在类型漂移

`evalops-execution.ts` 的 `EvalJobStatus` 含 `judging`、`failed`，数据库 `evalops_job.status` 的 CHECK 只允许 queued、running、review_required、partial_failed、completed、cancelled，协调器也不会写入前两种状态。

建议动作：统一状态枚举、迁移约束、API DTO、UI 展示和报告分母。Judge 错误应通过 GradingRun 的错误分类表达，避免继续扩张 Job 状态。

### 5.4 可靠落地与 MVP 的收敛方案

#### MVP 保留的最小闭环

```text
Published ReleaseSnapshot
        ↓
Single-arm Run（当前 Job 的收敛形态）
        ↓
Trial × 1
        ↓
Evidence Bundle
        ↓
Observation Extractor
        ↓
Requirement Validator
        ↓
Generic Grader / Rubric Judge
        ↓
Scoring Strategy + Policy Engine
        ↓
Grading Run + Immutable Report Revision
```

建议第 39 课 MVP 只开放：

1. 一个 ReleaseSnapshot 作为质量契约入口。
2. 单臂、每题一次执行，先验证协议和证据闭环。
3. `binary_match`、`checklist` 和一个 Rubric Judge 组合。
4. 失败试次重跑与同一 Evidence 的独立重评。
5. 不可变 Grading Run、判分结果和报告修订。
6. 30–50 条人工校准集，记录 Exact Agreement、Adjacent Agreement、Severe Disagreement、Abstain Rate 和 Judge 版本。

#### 明确后置的能力

以下能力可以保留设计稿，不纳入本轮可用闭环：

- Experiment 独立实体与完整 Experiment 生命周期。
- 用户维护的 Environment Registry 和生产环境治理。
- Pass@K、Pass^K、Mean Score、Repeated Evaluation 的完整配置面。
- Pairwise Judge、GSB、A/B 展示顺序随机化和双向复评。
- Custom Grader 平台、人工 Grader 平台和自动模型路由。
- 跨运行 Analysis Plane、复杂诊断编排和完整报告克隆治理。

当前 Job 可以继续作为 Run 使用。需要在文档中明确该取舍，并把 `sampling_config`、`target_config`、ReleaseSnapshot 和执行策略固化成不可变 Execution Plan 摘要。等单次运行协议稳定后，再引入可复用 Experiment。

#### 需要隐藏或收敛的配置

`job-create-drawer.tsx` 当前直接暴露 `maxConcurrency`、`maxTokens` 和 `maxCostUsd`。控制平面设计已经规定 Worker、队列和并发由执行平面自治。MVP 页面只保留一个总预算或使用服务端默认值，底层并发和重试策略由执行平面维护。

创建接口必须强制要求幂等键。当前 `commands.ts:209-218` 在缺少幂等键时把 `Date.now()` 纳入摘要，网络重试会产生新 Job。服务端应拒绝缺失幂等键，或使用不含时间的稳定请求摘要。

### 5.5 P1 级后续修正

1. `runCoordinatorTick` 仅通过进程内 `tickRunning` 防重入。Agent 端的幂等接收和 Web 侧行级抢占已经降低风险，仍建议为多 Web 副本增加数据库租约或把协调器移到独立持久 Worker。
2. `comparison_mode` 当前主要由 `variant_id` 和分数差异构造比较结果，尚未执行 Pairwise Judge 的 G/S/B/ABSTAIN、A/B 映射和胜负分母。对照实验在 MVP 中应禁用，或明确标注为“分数并列比较”，不要称为 Pairwise 评测。
3. `requirements()` 与 `inputProblems()` 目前提供预检信息，缺少统一的运行时 Requirement Validator。需要补齐字段类型、Aspect 证据、缺失原因和 `missing_policy` 的矩阵测试。
4. 当前校准能力主要服务标准发布前样例，尚未形成 Judge 专属校准集和准入门槛。Rubric Judge 开放前应把校准集结果纳入报告元数据。
5. 当前 Job 状态主要靠原地字段和少量操作审计维护，没有独立的状态事件历史。MVP 至少应追加状态转移事件，记录 from、to、actor、reason 和 correlation key，便于恢复和解释异常。

### 5.6 最终判断

**结论：需要修改。**

旧评审确认的队列、隔离和报告基础可以继续使用。进入下一轮实现前，必须先完成 P0-DOC-01、P0-IMPL-01 至 P0-IMPL-08 中的协议收敛、评分解释器、证据追溯、Judge 合同和前端入口修正。Experiment、Environment Registry、Pairwise 和高级分析属于后续阶段，当前加入会扩大交付面并增加验收不确定性。

建议下一步先修订 `design/TECH_DESIGN.md` 和 `design/CODE_DESIGN.md`，把本节 MVP 目标改为唯一有效方案，再安排实现与复评。PRD 中仍保留的 A/B、四模式和环境管理验收项需要同步标记为后置，或者由负责人明确继续保留在本 Feature 的验收范围内。

## 六、分析决策平面补充复审与最终方案

### 6.1 新增设计带来的架构结论

本轮新增核对了 [analyasis_report_design.md](../context/analyasis_report_design.md)。该文档把 EvalOps 的完整闭环补成了：

```text
ReleaseSnapshot
    ↓
Run / Trial
    ↓
Evidence Bundle
    ↓
Grading Result
    ↓
Analysis Snapshot
    ↓
Evaluation Report
    ↓
Release Decision
```

这个方向成立，但需要把 Analysis Plane 放在 Grading Pipeline 之后，并固定以下职责边界：

1. Statistical Aggregator 只聚合已固化的 Grading Result、Trial 状态、Evidence 引用和 Runtime Telemetry，不调用 LLM。
2. Comparison Analyzer 只比较可证明同口径的运行，不从分数差异推导 Pairwise 结论。
3. Failure Analyzer 先使用状态、错误码、Criterion 和工具记录做确定性分类。LLM 只生成带 `confirmed_facts`、`root_cause_hypotheses`、`evidence_refs`、`recommendations` 和 `verification_required` 的辅助结果。
4. Decision Engine 只读取 Analysis Snapshot 与冻结的 Policy Snapshot，确定性地产生发布状态。
5. Report Generator 负责组织结构化事实和渲染结果，不能反向修改 Grading Result 或发布门禁。

### 6.2 分析决策平面当前缺口

#### P0-ANALYSIS-01：报告模块没有独立的分析快照

当前 `report.ts` 直接从 Job、Trial 和 Judgment 组装报告，数据库中没有 `AnalysisResult` 或等价的不可变分析快照。报告修订可以保存展示结果，却没有保存统计口径、分析器版本、数据摘要和输入结果摘要。

风险是历史报告可能随底层数据或代码变化失去可复算性。报告也无法区分“没有样本”“样本无效”“评分未完成”和“质量确实未达标”。

必须动作：MVP 先复用 `evalops_report_revision`，增加结构化 `analysis_snapshot`、`analysis_digest`、`policy_snapshot`、`policy_digest`、`validity`、`analyzer_version` 和来源 `grading_digest`。分析完成后写入一次不可变快照，后续修订只能引用该快照或明确创建新的 Analysis Snapshot。暂不强制新增三张独立表，等跨运行比较稳定后再拆分 `analysis_results` 和 `comparison_results`。

#### P0-ANALYSIS-02：五个质量维度和四级聚合没有成为数据契约

设计补充要求 Trial → Case → Slice → Experiment 四级聚合，并分别呈现任务质量、执行可靠性、行为稳定性、执行效率、安全与合规五个维度。当前报告已有部分通过率、均分、耗时、成本和稳定性字段，缺少统一的 Case 聚合口径、能力标签切片、失败类型分布和安全合规维度。

必须动作：固定 `eligible`、`valid`、`judged`、`review_pending`、`invalid`、`infra_failed` 六类分母。Trial 重试不增加 Trial 样本数。每个切片保存 case_count、trial_count、valid_count、metric definition 和 evidence_refs。没有对应评价方法的指标写入 `unavailable`，不能用零值代替。

#### P0-ANALYSIS-03：单次试运行不应展示伪造的 K 次采样和置信结论

当前 Job 的 MVP 目标是每题一次执行。设计补充中的 Pass@K、Pass^K、方差和置信区间依赖重复采样或足够的 Case 数量。单次执行时继续展示这些字段，会让界面把一次观测误读为稳定性结论。

必须动作：MVP 默认只展示 Pass Rate、Mean Score、完成率、失败率、耗时和成本。Pass@K、Pass^K、方差、置信区间在缺少重复采样或未达到统计条件时显示 `不可用`，同时显示 Case 数和 Trial 数。后续开启固定 K 时，必须明确 Case 级和 Trial 级口径，并避免把同一 Case 的多次 Trial 当成完全独立样本。

#### P0-ANALYSIS-04：发布门禁状态与 Policy 来源需要统一

新增设计约定 `PASS / REVIEW / BLOCK / INVALID` 四种状态。当前报告接口和界面使用 `go / hold / no_go`，`report.ts` 还直接写入固定阈值。状态和门槛存在两套来源，`INVALID` 也没有成为实验有效性状态。

必须动作：以 `PASS / REVIEW / BLOCK / INVALID` 作为持久化和 API 的唯一枚举，界面可以提供中文展示。每次 Run 固化 `policy_snapshot` 和 `policy_digest`。Decision Engine 只按这份快照执行，门槛不足、关键证据缺失、环境异常和评分未完成应进入 `REVIEW` 或 `INVALID`，不能落到低通过率上。

#### P0-ANALYSIS-05：当前对比结果不能称为 Pairwise 或 GSB

当前比较主要来自两组分数和 `variant_id`。新增设计要求 Pairwise Judge 的 G/S/B/ABSTAIN、同 Case 配对、环境和采样条件校验。分数相减没有完成这些前置条件。

必须动作：MVP 禁用 A/B 创建入口，或明确标为“分数差异对照”并禁止展示 GSB。Pairwise/GSB 进入后续阶段，前提是两个 Run 使用同一 ReleaseSnapshot、同一 Case 集合、同一 Gold、同一 Standard、同一 Environment 和可审计的采样策略，并创建独立 Pairwise Grading Run。比较结果要保存 comparability、样本配对关系、ABSTAIN 数量和条件差异。

#### P1-ANALYSIS-06：失败诊断仍缺少可钻取的证据结构

报告当前展示典型失败原因文本，尚未形成失败分类、确认事实、根因假设和 Evidence 引用的统一结构。失败诊断若直接读取完整 Trace 交给 LLM，也会扩大隐私、Prompt Injection 和成本边界。

建议动作：第一阶段只按 `AGENT_FAIL`、`GRADER_FAIL`、`INFRA_FAIL`、`REQUIREMENT_MISSING`、`TOOL_ERROR`、`POLICY_VIOLATION` 和业务评分失败等有限类别分类。每个失败项引用 Trial、Grading Run、Observation 和 Evidence Bundle 的受控入口。LLM 归因使用 Evidence Resolver 的最小投影，输出只作为待验证假设，不改变分数和门禁。

### 6.3 可靠落地的最终 MVP

综合控制平面、Grader、LLM Judge 和分析决策平面后，最终 MVP 收敛为以下闭环：

```text
Published ReleaseSnapshot
        ↓
Single-arm Run
        ↓
Trial × 1 / Evidence Bundle
        ↓
Observation Extractor
        ↓
Requirement Validator
        ↓
Generic Grader / Rubric Judge
        ↓
Scoring Strategy + Policy Engine
        ↓
Grading Run
        ↓
Analysis Snapshot
        ↓
Immutable Report Revision
        ↓
PASS / REVIEW / BLOCK / INVALID
```

本轮必须先完成以下工作：

1. 以一个 `ReleaseSnapshot` 作为评测资产和判分策略的唯一入口，Job 只保存该快照及其摘要，不再独立覆盖 Set、Gold、Standard 或 Judge Mode。
2. 补齐统一 Observation、Evidence Bundle、Requirement Validator、Grading Run 和 Judge 模板追溯字段。
3. 让四种评分策略由明确的 ScoringStrategy 执行。Rubric Judge 的等级必须真正进入分数和 Policy 判断。
4. 运行结束后执行确定性 Analysis Snapshot。保存分母、五个质量维度、Case/Trial 统计、能力切片、失败分类、证据引用、分析摘要和 Policy Snapshot。
5. 把同一 Evidence 的重跑和重评表达为新的 Attempt 或 Grading Run，禁止覆盖原评分和原报告。
6. MVP 只开放单版本、单次采样、固定报告模板和人工可追溯证据。完整 K 次采样、Pairwise/GSB、LLM 根因分析和 Experiment 生命周期后置。

### 6.4 Web 界面最终调整方案

当前 `page.tsx` 只挂载候选样本库、特征字典、评测集和评估标准，`jobs.tsx`、`reports.tsx` 虽然存在，用户无法从 EvalOps 页面进入。这是 P0 入口缺失，需要在实现中直接修正。

#### 顶层导航

保留现有四个资产页，新增两个可达页签：

- `评测运行`，负责创建、查看和恢复 Run。
- `分析报告`，负责查看 Analysis Snapshot、报告修订和发布决策。

“版本对比”先作为报告页内的后置区块，数据条件不足时显示不可用原因，不单独暴露未实现的 A/B 入口。

#### 评测运行页

列表只展示 Run 名称、ReleaseSnapshot、目标版本、状态、有效性、进度、有效通过率、费用和决策状态。创建抽屉只保留：

- ReleaseSnapshot 选择和摘要。
- 被测 Agent 目标版本。
- 固定环境摘要。
- 总预算和幂等键。
- 启动前预检结果。

`maxConcurrency`、`maxTokens`、单次重试策略等执行平面参数从 MVP 表单移除。`memory_policy=enabled` 在隔离证明完成前直接阻断，界面不得让用户误以为该选项已经生效。A/B 选择器和 GSB 文案暂时隐藏。

Run 详情页提供进度、分母状态、资产摘要、Trial 列表、错误分类和操作入口。每个 Trial 可以打开 Observation、Grading Run 和 Evidence 引用。重跑与重评按钮要明确创建新 Attempt 或 Grading Run，并显示原记录保持不变。

#### 分析报告页

报告详情采用固定区块，避免把六层内容拆成互相独立、难以定位的页面：

1. 顶部决策条展示 `PASS / REVIEW / BLOCK / INVALID`、有效性、Policy 版本、ReleaseSnapshot digest 和关键原因。
2. 第一屏展示应测、有效、已判、待复核、无效、基础设施失败六类分母，以及任务质量、可靠性、稳定性、效率、安全合规五张指标卡。
3. 能力画像按业务场景和 Aspect 展示，点击切片进入 Case 列表。
4. 失败诊断展示确定性失败分类、高频失败模式和关键退化样本。每行都能打开 Trial、Grading Result 和 Evidence Bundle。
5. 版本比较在没有合法 Comparison Result 时显示“当前 Run 未配置可比基线”，不能显示虚构的 GSB。
6. 报告修订、Policy 快照、分析摘要、导出 Markdown / HTML / JSON 放在末尾，结构化 JSON 与渲染文本分开保存。

报告列表增加有效性和决策状态筛选。`go / hold / no_go` 在接口迁移完成前不得继续作为新的持久化状态。本轮仅验收桌面，覆盖加载、部分失败、无效、待复核、空数据和错误恢复状态，并完成键盘操作验收。

### 6.5 分阶段交付顺序与验收门槛

1. **协议收敛**：先修订 TECH_DESIGN、CODE_DESIGN 和前端契约，统一 ReleaseSnapshot、Grading Run、Observation、Analysis Snapshot、Decision enum。
2. **评分闭环**：补齐 Extractor、Validator、ScoringStrategy、Policy Engine、Judge Template Registry 和证据引用校验。
3. **分析闭环**：实现 Trial/Case/Slice/Run 聚合、失败分类、分析摘要固化和确定性门禁。单次采样的 K 指标明确为不可用。
4. **页面闭环**：挂载“评测运行”和“分析报告”，移除未实现的 A/B 操作，补齐 Run 详情和 Evidence 钻取。
5. **真机验收**：验证空集、部分失败、Judge 错误、环境异常、无效报告、重跑、重评、报告修订、权限撤销和桌面键盘流程。报告中记录实际执行结果与未验证项。

本轮复审确认了运行入口、Analysis Snapshot 基础字段、四态决策和单臂预检。桌面浏览器已在 1440px、1280px 完成验证。第 39 课按本轮约定不要求实现窄屏适配。

联调暴露了三个影响真实执行的问题。任务和报告的 HTTP 处理器需要在 BFF 完成身份与作用域校验后挂载。E02 语料与检索条件要使用同一套记忆类型，`content_ref` 留给 Agent 回填观察。四份内置 v4 模板在没有字段比较声明时，应先核对方法输入结构，再使用对应计算器。以上问题均已修复。判分器变更同步更新 `policySourceDigest`，旧发布摘要继续受保护。

复审结论为桌面运行主流程通过。教学样本触发的 `BLOCK` 属于评测决策。权限中途撤销、故障注入和完整重评矩阵仍单独跟踪。详见[本轮实施与桌面验收](../IMPLEMENTATION.md#7-桌面浏览器补验)。

## 七、单评测集实验 v4.0 设计复审

独立复审覆盖本轮 PRD、TECH_DESIGN 与 CODE_DESIGN。单集、四份标准、固定分区及按题 K 方案可进入开发。下列事项纳入切换条件。

| 风险                       | 采纳的处理                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| 旧数据清理影响原业务       | 本机限定库、工作区、预期清单和指纹。备份恢复演练后先写独立材料文件，核对活跃任务和重建数量再提交。 |
| 参考字段与实际运行输出不同 | 原生方法单独验证参考结构，声明式比较和过程约束优先。保持系统事实权威。                             |
| 异参复用和模型漂移         | 请求键和配置指纹一起校验。显式目标和发布标准失效时阻止运行。                                       |
| AI 生成误标为独立人工确认  | 逐题追踪 AI 来源，专项权限复用课程已有授权，保持测试集隔离。全量校验和实跑分开报告。               |

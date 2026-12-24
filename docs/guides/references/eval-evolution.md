# 第 40 课持续评测与受控进化复验

本专题面向已完成第 40 课开发的工程，覆盖 Chat 反馈回捞、Badcase 问题诊断与评测集晋升、Default-Deny 白名单选型、串行 Smoke / Full Validation 配对对比、Holdout 防泄露终检以及 PromptOps 单目标原子发布与精准回滚。

## 准备环境与数据库迁移

1. 先备份原库，确认 Web 从 `0020_evalops_experiment` 升至 `0021_evalops_evolution`（新增 7 张表与 `compass_web_runtime` 列级最小权限），Agent 从 `0026` 升至 `0027`（拓宽 `prompt_generation.ck_prompt_snapshot`），Memory 保持 `0006_memoryops_governance`。
2. 在根目录执行迁移、SQL 一致性核验与链路启动：

```bash
pnpm db:migrate -F web -F agent -F memory
pnpm db:sql:check -F web -F agent -F memory
pnpm start
pnpm smoke --memory
```

3. 核对运行配置与前置资产：
   - 沿用第 39 课环境变量（`COMPASS_EVALOPS_WORKER_ENABLED=true`、`COMPASS_EVALOPS_WORKER_CONCURRENCY`、`COMPASS_EVALOPS_MATERIALS` 及 Web ↔ Agent 内部服务令牌）。
   - 在「模型管理」确认已启用至少一个通用生成模型（`kind = "llm"`）供 AI 问题诊断器、反思候选生成器和评测裁判使用（诊断与生成拒绝 System-1 `JEV` 模型）。
   - 确认 PromptOps 已完成初始化发布，当前存在有效 `snapshot_no`，且目标资产在 PromptOps 无未发布草稿。

## 角色权限与产品入口

| 角色 / 权限组合                                                                   | 可访问入口与操作边界                                                                                                | 预期拦截行为                                                                                   |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 持有 `module.analysis` 的普通成员                                                 | Chat 轮次反馈（`GET/POST /api/web/v1/analysis/runs/:runId/feedback`），仅限本人已终态 Run                           | 伪造他人 `runId` 返回 `403/404`；未终态 Run 返回 `409`；无 `evalops.manage` 无法进入受控进化页 |
| 持有 `evalops.manage` 的非平台管理员（如 `teaching.admin`）                       | 「管理与治理 → EvalOps → 受控进化」：问题中心、AI 诊断、晋升、新建任务、启动轮次、触发 Holdout、查看脱敏聚合与 Diff | 任务详情提示仅平台管理员可发布与回滚，发布与回滚按钮禁用，直调接口返回 `403`                   |
| 平台管理员（如 `teaching.platform`，同持 `evalops.manage` 与 `promptops_manage`） | 完整进化链路 + 完成 4 项默认未勾选审阅必查清单后执行「批准并发布到 PromptOps」与「回滚目标资产」                    | 未勾选完 4 项清单或 Holdout 未达 `READY_FOR_REVIEW` 时禁止发布                                 |

## 端到端业务复验顺序

### 1. Chat 反馈与问题中心回捞

1. 以普通分析成员身份登录 Web（`http://127.0.0.1:8100`），在 Chat 发起任意经营分析问答，待运行进入终态后点击回答底部「有待改进」，选择原因（如「口径偏差」）并填写预期行为后提交。核对页面停留在当前对话并显示已提交确认。
2. 切换至持有 `evalops.manage` 的账号，进入「管理与治理 → EvalOps → 受控进化 → 问题中心」，点击「同步线上与评测问题」确认刚才的用户反馈与 Validation 失败试次自动入库（核对 `test` 分区失败试次绝不被回捞）。
3. 打开任意 Badcase 详情抽屉（640 px），点击「运行 AI 诊断」核对返回 4 步结构化根因、引用证据与置信度；确认并保存为「已确认」。

### 2. 评测集防重洗晋升

1. 对已确认且评估为可评测（`evaluable`）的 Badcase 点击「晋升到评测集」，选择目标评测集后提交。
2. 核对目标集若为 `frozen` 则自动派生草稿，新成员写入 `validation` 分区且 `exposure = 'exposed'`，同时写入 `web.evalops_family_usage(purpose = 'exposed')` 并生成待复核金标准记录。
3. 执行发布预检，核对已曝光样本与历史 `validation` 家族永久锁定在 `validation`，历史 `test` 家族永久锁定在 `test`，不会因重新切分产生泄露。若尝试晋升命中冻结集 `test` 分区的题干或家族，确认服务端返回 `409` 拦截。

### 3. 单资产进化任务、串行对比与反安慰剂核验

1. 在「问题中心」点击「基于此问题发起进化」或在「进化任务 → 新建进化任务」打开 960 px 抽屉，核对 PromptOps 资产列表仅开放 Default-Deny 白名单（`shared/fragments/base.md`、`tasks/*/system.md`、无脚本内置 Skill Markdown），含脚本 Skill、`tools/*` 等均显示「（只读不可优化）」并禁用。
2. 选定目标资产（如 `tasks/data_analysis/system.md`）、已绑定 v4 标准的冻结评测集、被测模型与裁判模型，完成预检并创建任务；核对任务固化 `baseline_snapshot_no`、`baseline_file_version`、`baseline_context_digest` 与 `smoke_case_ids`。
3. 点击「启动本轮生成」，观察候选列表中的护栏状态（安全规则、`base.md` 核心锚点、空变更与重复候选拦截）及相对基线的 Unified Diff，并在「实验进度」确认串行调度（任意时刻单任务至多 1 个 `dispatched` Job）。
4. 待 Smoke 与 Full Validation 结算进入 `human_review`，核对配对四分类（`修复` / `退化` / `不变` / `不可比`）、`SAFETY_GATES` 零容忍统计以及「受影响子集」消费命中数（`consumed_target_paths`）。

### 4. Holdout 防泄露终检与单目标原子发布 / 回滚

1. 在 `human_review` 任务中显式点击「触发 Holdout 终检」，核对 `holdout_runs_count` 从 `0` 增至 `1`（二次触发被拒绝）。
2. 待 Holdout 终检自动收敛进入 `ready_for_release`（无 `borderline_score` 人工复核死锁），分别打开任务详情、关联「运行记录」与「分析报告」，核对：
   - 仅显示聚合门禁与脱敏统计，隐藏「复制为新实验」按钮；
   - 整页 DOM、SSE 推送、持久化报告修订及导出的 Markdown / JSON 中均不含任何 Holdout 题干或失败样本编号；
   - 直调 `trials/:id`、`pairs/:key` 及 `submit_review` / `retry_failed` / `regrade` / `prepare_clone` 均返回 `403`。
3. 以平台管理员身份逐项核对并勾选 4 条默认未勾选的发布必查清单，点击「批准并发布到 PromptOps」完成二次确认，核对 PromptOps 生成新 `snapshot_no`（`action = "controlled_release"`）且仅更新选定目标文件，不影响其他文件的未发布草稿。
4. 在 `released` 任务点击「回滚目标资产」，填写必填回滚原因后确认，核对 PromptOps 生成新 `snapshot_no`（`action = "controlled_rollback"`）将目标文件精准恢复至发布前版本；若期间该文件存在人工草稿，确认草稿保留且回执提示 `has_stale_draft = true`。

## 失败恢复与漂移边界复测

- **LLM 诊断或生成超时**：上游 503 或超时后，核对 Badcase 自动回退 `new`、Task 自动回退原状态并记录 `last_error`，可重新发起。
- **Validation 子 Job 待复核恢复**：当 Validation 子 Job 因普通边界分进入 `review_required` 时，任务停在 `human_review`；在原 Job 完成人工复核后，核对恢复钩子或任务页「同步实验状态」将其重新推回 `evaluating` 并完成聚合。
- **上下文漂移与草稿冲突**：在 PromptOps 修改目标文件形成草稿，或更新 `shared/fragments/base.md` 后尝试执行受控发布，确认 Agent 返回 `409` 拦截，阻断未验证组合上线。
- **跨库发布断连重试**：重复提交同一确定性 `request_id` 的发布请求，核对 Agent 返回一致的幂等 `PromptReceipt`（`idempotent = true`），不产生重复快照。

## 自动化复测命令（实现后执行）

```bash
pnpm lint -F web -F agent -F memory
pnpm typecheck -F web -F agent -F memory
pnpm test -F web -F agent -F memory
pnpm contracts:check && pnpm db:sql:check -F web -F agent -F memory
```

使用专用 `compass_web_test_*` PostgreSQL 测试库执行迁移、受控进化集成与浏览器验收（步骤见 [Web 第 40 课受控进化验收](../../../apps/web/README.md#第-40-课-持续评测与受控进化)）：

```bash
pnpm test:integration -F web -- tests/integration/migrations.integration.ts tests/integration/evalops-import.integration.ts tests/integration/evalops-evolution.integration.ts
pnpm test:setup -F web -- --fixture teaching
pnpm test:e2e -F web -- tests/e2e/evalops-evolution.spec.ts
```

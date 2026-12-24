# 第 40 课｜持续评测与受控自进化（Evolution Pipeline MVP）实施与验收报告

> 交付日期：2026-12-23
> 基准文档：[PRD](spec/PRD.md)、[高保真原型](spec/prototype/index.html)、[技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（[离线阅读版](design/TECH_DESIGN.html)）、[受控自进化方案架构图](design/EVOLUTION_ARCHITECTURE.html)、[代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)（[离线阅读版](design/CODE_DESIGN.html)）、[设计评审记录](review/design_review.md)、[代码评审记录](review/code_review.md)

---

## 1. 核心架构取舍与交付范围

本期基于第 37–39 课已交付的 EvalOps 样本库、评测集、评估标准、异步执行队列与 PromptOps 资产库，建设轻量闭环 **Evolution Pipeline MVP**，核心边界如下：

1. **单资产显式选定与 Default-Deny 白名单**：每次进化任务必须先从 PromptOps 显式选定 1 个可编辑目标资产（`tasks/*`、`system/*`、`personas/*`、`context/*` 或不含脚本文件的内置 Skill `skills/<slug>/SKILL.md` 等）；`safety/*`、`runtime/*`、含脚本 Skill 与外部只读文件统一禁用并标注「（只读不可优化）」，并在运行期观测 `consumed_override_paths` 校验受影响子集，阻断安慰剂实验。
2. **双模问题诊断与分轨入库**：支持 Chat 对话内点踩反馈、EvalOps 失败试次（严禁 `test` 分区）与人工登记三路入库；提供通用 LLM「AI 问题诊断器（Badcase Analyzer）」（与 System-1 `JEV` 意图分流解耦），诊断后经人工确认再晋升至目标评测集 `validation` 分区或发起进化任务。
3. **串行验证与 Holdout 四层防泄露**：严格执行「Validation 基线 → 反思候选生成 + 护栏静态校验 → 串行 Smoke / 全量配对四分类对比 → 显式触发 Holdout（`test`）准发布终检（每任务限 1 次）」。Holdout 报告与试次仅输出脱敏聚合指标，联动 `evalops_family_usage` 并在 `splitForPublish()` 锁死历史晋升与测试归属，杜绝测试集样本向优化模型、前端页面和接口泄漏。
4. **单目标原子发布与精准回滚**：PromptOps 扩展 `0027_promptops_controlled_release` 迁移与单目标原子发布/精准回滚端点，隔离其他维护者未发布草稿；仅平台管理员可执行生产发布与回滚，发布前必须完成 4 项默认未勾选人工审阅清单与二次确认弹窗。

---

## 2. 变更清单

### 2.1 数据库迁移与派生 SQL

| owner / 库 | 版本演进 | 迁移真源与派生 SQL |
| --- | --- | --- |
| `apps/agent`（`agent/main`） | `0026` → `0027` | [0027_promptops_controlled_release.py](../../apps/agent/migrations/versions/0027_promptops_controlled_release.py)、[database.py](../../apps/agent/scripts/database.py)、[deployment.py](../../apps/agent/src/compass_agent/runtime/deployment.py)、[bootstrap.sql](../../apps/agent/db/main/sql/bootstrap.sql)、[manifest.json](../../apps/agent/db/main/sql/manifest.json) |
| `apps/web`（`web/main`） | `0020_evalops_experiment` → `0021_evalops_evolution` | [0021_evalops_evolution.sql](../../apps/web/db/main/migrations/0021_evalops_evolution.sql)（新增 7 张表与 `compass_web_runtime` 最小权限 GRANT）、[db-common.mjs](../../apps/web/scripts/db-common.mjs)、[db-sql.mjs](../../apps/web/scripts/db-sql.mjs)、[README.md](../../apps/web/db/main/README.md)、[bootstrap.sql](../../apps/web/db/main/sql/bootstrap.sql)、[manifest.json](../../apps/web/db/main/sql/manifest.json) |

### 2.2 `apps/agent`（PromptOps 受控发布、护栏、进化资产观测与 LLM 生成）

- **PromptOps 实体、护栏与单目标发布/回滚**：[entities.py](../../apps/agent/src/compass_agent/promptops/entities.py)、[guardrails.py](../../apps/agent/src/compass_agent/promptops/guardrails.py)、[service.py](../../apps/agent/src/compass_agent/promptops/service.py)、[reader.py](../../apps/agent/src/compass_agent/promptops/reader.py)、[api/promptops.py](../../apps/agent/src/compass_agent/api/promptops.py)
- **资产白名单枚举、反思候选与 AI 问题诊断**：[evolution_assets.py](../../apps/agent/src/compass_agent/evalops/evolution_assets.py)、[evolution_llm.py](../../apps/agent/src/compass_agent/evalops/evolution_llm.py)
- **运行时覆盖追踪与反馈上下文**：[runtime_observation.py](../../apps/agent/src/compass_agent/evalops/runtime_observation.py)、[adapters.py](../../apps/agent/src/compass_agent/evalops/adapters.py)、[reader.py](../../apps/agent/src/compass_agent/evalops/reader.py)、[routing/service.py](../../apps/agent/src/compass_agent/routing/service.py)、[api/sessions.py](../../apps/agent/src/compass_agent/api/sessions.py)、[api/evalops.py](../../apps/agent/src/compass_agent/api/evalops.py)、[api/models.py](../../apps/agent/src/compass_agent/api/models.py)
- **契约真源与生成产物**：[schemas.py](../../apps/agent/src/compass_agent/schemas.py) → [openapi.json](../../contracts/openapi.json)、[model-contracts.schema.json](../../contracts/model-contracts.schema.json)、[api.ts](../../apps/web/src/generated/api.ts)
- **单元测试**：[test_evalops_evolution.py](../../apps/agent/tests/test_evalops_evolution.py)

### 2.3 `apps/web`（Web / BFF 后端与受控进化前端界面）

- **契约与内部鉴权**：[evalops-evolution.ts](../../apps/web/src/contracts/evalops-evolution.ts)、[evalops-execution.ts](../../apps/web/src/contracts/evalops-execution.ts)、[authorize/route.ts](../../apps/web/src/app/api/internal/analysis/authorize/route.ts)、[composition.ts](../../apps/web/src/server/composition.ts)、[authorize.ts](../../apps/web/src/server/modules/models/application/authorize.ts)
- **评测集切分保护与执行基座扩展**：[split.ts](../../apps/web/src/server/modules/evalops/sets/split.ts)、[publish.ts](../../apps/web/src/server/modules/evalops/sets/publish.ts)、[report.ts](../../apps/web/src/server/modules/evalops/execution/report.ts)、[queries.ts](../../apps/web/src/server/modules/evalops/execution/queries.ts)、[commands.ts](../../apps/web/src/server/modules/evalops/execution/commands.ts)、[coordinator.ts](../../apps/web/src/server/modules/evalops/execution/coordinator.ts)、[agent-client.ts](../../apps/web/src/server/modules/evalops/execution/agent-client.ts)（保持 `grading.ts` 字节级不变，确保 v4 `policySourceDigest` 零漂移）
- **Evolution Pipeline 核心服务端模块**：[comparison.ts](../../apps/web/src/server/modules/evalops/evolution/comparison.ts)、[feedback.ts](../../apps/web/src/server/modules/evalops/evolution/feedback.ts)、[badcases.ts](../../apps/web/src/server/modules/evalops/evolution/badcases.ts)、[promote.ts](../../apps/web/src/server/modules/evalops/evolution/promote.ts)、[tasks.ts](../../apps/web/src/server/modules/evalops/evolution/tasks.ts)、[orchestrator.ts](../../apps/web/src/server/modules/evalops/evolution/orchestrator.ts)、[release.ts](../../apps/web/src/server/modules/evalops/evolution/release.ts)
- **HTTP 路由处理**：[evalops-evolution-handler.ts](../../apps/web/src/server/http/evalops-evolution-handler.ts)、[evalops-execution-handler.ts](../../apps/web/src/server/http/evalops-execution-handler.ts)、[evalops-handler.ts](../../apps/web/src/server/http/evalops-handler.ts)、[handler.ts](../../apps/web/src/server/http/handler.ts)
- **Chat 反馈与 EvalOps 受控进化界面**：[analysis-run-feedback.tsx](../../apps/web/src/components/analysis-run-feedback.tsx)、[analysis-run-feedback.css](../../apps/web/src/components/analysis-run-feedback.css)、[analysis-run-turn.tsx](../../apps/web/src/components/analysis-run-turn.tsx)、[client.ts](../../apps/web/src/features/evalops/client.ts)、[page.tsx](../../apps/web/src/features/evalops/page.tsx)、[jobs.tsx](../../apps/web/src/features/evalops/jobs.tsx)、[reports.tsx](../../apps/web/src/features/evalops/reports.tsx)、[eval-evolution.css](../../apps/web/src/features/evalops/evolution/eval-evolution.css)、[evolution-labels.ts](../../apps/web/src/features/evalops/evolution/evolution-labels.ts)、[evolution-root.tsx](../../apps/web/src/features/evalops/evolution/evolution-root.tsx)、[badcase-center.tsx](../../apps/web/src/features/evalops/evolution/badcase-center.tsx)、[task-create-drawer.tsx](../../apps/web/src/features/evalops/evolution/task-create-drawer.tsx)、[task-detail.tsx](../../apps/web/src/features/evalops/evolution/task-detail.tsx)
- **测试套件**：[evalops-evolution.test.ts](../../apps/web/tests/evalops-evolution.test.ts)、[evalops-evolution.integration.ts](../../apps/web/tests/integration/evalops-evolution.integration.ts)、[evalops-evolution.spec.ts](../../apps/web/tests/e2e/evalops-evolution.spec.ts)

---

## 3. 多轮评审与 Code Review 收敛情况

- **PRD 阶段**：两轮多 Agent 交叉评审（产品/EvalOps 严谨性 + 架构师视角）与高保真静态原型互检，收敛 C-01..C-10 核心文案、AC-40-01..AC-40-09 验收标准及单资产 PromptOps 选型取舍。
- **技术方案阶段**：两轮多 Agent 架构与安全/EvalOps 严谨性评审（记录于 [design_review.md](review/design_review.md)），收敛 Holdout 四层防泄露、`policySourceDigest` 零破坏、单资产原子发布幂等与并发状态机守卫。
- **Code Review 阶段**：两位独立 `code-review` Subagent 并行静态审计，共识别 **10 项 P0**（`BE-P0-1..6`、`FE-P0-1..4`）与 **13 项 P1**（`BE-P1-1..5`、`FE-P1-1..8`），全部整改完毕并记录于 [code_review.md](review/code_review.md)。真实 PostgreSQL 集成测试阶段进一步捕获并修复了 `sanitizeHoldoutSnapshot` 对 `gateFailures.sampleRefs` 的字段过滤、`prepare_clone` 的 Holdout 403 前置拦截与 `promote.ts` 插入 `evalops_case` 缺少 `created_at` 的问题。

---

## 4. 实际执行验证结果

### 4.1 静态门禁、契约、SQL 一致性与全量构建

| 验证命令 | 实际结果 |
| --- | --- |
| `pnpm check && pnpm build` | 通过（76 项工具入口测试、Prettier + Ruff 格式、脚本 lint、`contracts:check`、workspace 边界、全仓 ESLint 零 warning、TypeScript strict、Ruff、Pyright standard、Web 51 个单测文件 / 359 项通过、Agent pytest、Next.js 生产构建与 Python 分发包构建全部退出码 0） |
| `pnpm format:check && pnpm lint -F web && pnpm typecheck -F web && pnpm lint -F agent && pnpm typecheck -F agent && pnpm contracts:check && pnpm db:sql:check -F web && pnpm db:sql:check -F agent && git diff --check` | 最终修改 E2E 测试后复跑全部通过（0 warning / 0 error / 0 diff 问题） |

### 4.2 单元测试与真实 PostgreSQL 迁移及集成验收

| 验证项 | 实际结果 |
| --- | --- |
| `pnpm db:up && pnpm db:migrate -F web && pnpm db:migrate -F agent` | 本地 PostgreSQL 17（`55432`）均升级至最新迁移版本（`web/main 0021_evalops_evolution`、`agent/main 0027`） |
| Agent 单元测试（`pnpm test -F agent`） | **1138 passed, 8 skipped**（覆盖 `tests/test_evalops_evolution.py` 的 PromptOps 白名单、护栏拦截、单资产原子发布与草稿隔离、精准回滚及 `consumed_override_paths` 观测） |
| Web 单元测试（`tests/evalops-evolution.test.ts` 等 51 个文件） | **359 passed**（其中 `evalops-evolution.test.ts` 9/9 通过，含四分类配对计算、安全门禁零容忍、受影响子集防安慰剂、Holdout 脱敏、`splitForPublish` 全历史防重排，且 `evalops-policy.test.ts` v4 `policySourceDigest` SHA-256 完全匹配） |
| Web PostgreSQL 迁移集成测试（`tests/integration/migrations.integration.ts`） | **18/18 passed**（原生迁移与派生 SQL 一致性、`0020 → 0021` 升级、`pg_dump`/`pg_restore`、`compass_web_runtime` 对 7 张新表的最小权限隔离） |
| Web PostgreSQL 回归集成测试（`tests/integration/evalops-import.integration.ts`） | **18/18 passed**（第 37–39 课导入、切分与发布兼容） |
| Web PostgreSQL 受控进化集成测试（`tests/integration/evalops-evolution.integration.ts`） | **3/3 passed**（覆盖 `AC-40-01..08`、`analysis_feedback` 仅需 `module.analysis` 授权、`promote.ts` 晋升 v3 样本与 Holdout 409 拦截、`uq_evolution_exp_single_active` 唯一约束、`X-Compass-View-Revision`、非平台管理员发布/回滚 403、6 个 Holdout 出口对 `HOLDOUT_SENTINEL_955` 零泄漏） |

### 4.3 真实 Chromium 浏览器端到端验收

- 测试文件：[evalops-evolution.spec.ts](../../apps/web/tests/e2e/evalops-evolution.spec.ts)
- 运行环境：隔离临时 PostgreSQL 库 `compass_web_test_e2e_l40`（`db-provision` + `db-migrate` + `db-seed --fixture teaching`）+ 真实 `next start`（`127.0.0.1:8120`）+ 真实 `uvicorn compass_agent.main:app`（`127.0.0.1:8122`，注入 `COMPASS_WEB_AUTHZ_URL`）
- 执行结果：**1 passed (4.6s)**，验证项包括：
  1. 平台管理员（`teaching.platform`）进入 `#evolution`，核对 C-01/C-02/C-04 精确文案及 PromptOps 资产接口返回 `X-Compass-View-Revision`（200）。
  2. 手工新建 Badcase → 640px 详情抽屉 → C-05 提示 → 人工确认 → 一键「基于此问题发起进化」自动打开新建抽屉并预填 `tasks/data_analysis/system.md`，加载 Agent 实时资产正文与 C-06「（只读不可优化）」禁用项 → `Escape` 键盘关闭 → 1440px 零横向溢出。
  3. `ready_for_release` 任务详情：验证四分类筛选（`不可比 (1)`）、切换预览非选定候选 `R1-C2` 时触发警示横幅、4 项发布必查清单默认未勾选且按钮禁用、全勾选后点击弹出 C-09 确认框并严格绑定已过 Holdout 的选定候选 `R1-C1`。
  4. `released` 任务详情：点击「回滚目标资产」核对 C-10 精准回滚文案（`v1`）与必填原因校验。
  5. Holdout 运行详情（`#jobs/<id>`）与分析报告（`#reports/<id>`）：展示脱敏聚合提示，隐藏「复制为新实验」按钮，整页 DOM 不包含 `HOLDOUT_SENTINEL_955`。
  6. 390px 窄屏视口检查 `#evolution` 零横向溢出。
  7. 独立浏览器上下文登录非平台管理员（`teaching.admin`，仅持 `evalops.manage`），访问 `ready_for_release` 与 `released` 任务详情，核对 C-08 权限提示及「批准并发布到 PromptOps」「回滚目标资产」按钮均为禁用态。

### 4.4 本轮未覆盖项（如实说明）

- **外部商用 LLM 在线调用**：反思候选生成与 AI 问题诊断链路已通过 Agent 单元测试与契约联调验证；本轮未消耗外部真实 LLM API 额度跑通端到端真实模型生成与多轮实跑。
- **五应用容器全量编排部署（`pnpm run deploy`）**：本轮在本地 PostgreSQL 17 与原生 `next start` + `uvicorn` 进程下完成了迁移、集成与浏览器验收，未在本机额外执行 Docker 镜像全量构建与五容器编排部署。

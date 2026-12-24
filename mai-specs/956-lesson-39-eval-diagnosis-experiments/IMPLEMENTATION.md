# 第 39 课实施与实机验收报告

## 当前交付 · v4.0 单评测集实验

2026-12-22 在本机教学工作区完成切换。[设计复审](review/design_review.md#七单评测集实验-v40-设计复审)先于开发，[代码复审](review/code_review.md)和[验收矩阵](test/TEST_PLAN.md)记录本次检查范围。文末第 1 至 7 节仅保留早期试验经过，旧小样本、单次和多绑定方案已退出本期入口。

### 经营总部的首次全量验证

后续复验见[第 8 节](#8-全量复验与资产收敛)。

2026-12-22，在四个独立实验中逐一选择验证集、全量、每题一次。使用各自发布版 v1 的配套标准，保留原判。通过率分母为已判试次。缺少量规输入的题可因硬性检查失败而没有数值分，均分和通过率的分母可能不同。

| 实验           | 执行 | 通过 | 失败 | 待复核 | 通过率 | 报告  |
| -------------- | ---: | ---: | ---: | -----: | -----: | ----- |
| JEV 意图分流   |   93 |   89 |    4 |      0 |  95.7% | PASS  |
| Memory Search  |   33 |   32 |    1 |      0 |  97.0% | PASS  |
| Agentic Search |   21 |    2 |   11 |      8 |  15.4% | BLOCK |
| 端到端回答     |   33 |   12 |   20 |      1 |  37.5% | BLOCK |

- 分类用 `gpt-6.1-sol` 直接判意图，跳过 JEV 初判。检索分析和回答的主模型、语义裁判使用同一模型。提示词快照固定在运行清单中。逐题比对验证分区成员、模型、历史条数与判分记录，180 个试次各执行一次。
- Memory Search 为查询及未删除的隔离语料批量编码，33 个试次均启用向量通道，编码 72 条语料，26 题有向量候选。向量故障与降级归入技术失败，缺少费用计量时保留未知状态。
- 检索分析和回答保留连续用户消息和超过 12 对的历史。条件回复由独立调用核对脚本条件与刚收到的助手文本，不提供待回复内容或金标。五个有脚本的试次中四个触发回复，一个直接作答。工具调用按真实记录统计。只读材料、运行时授权和实际调用分开展示。
- 浏览器打开四份报告并从报告回看试次。实验列表的报告入口按当前工作区、实验 ID 和修订定位最近一次运行。旧配置的报告仍从运行记录进入。首轮两份不完整快照、历史输入不完整的检索运行及中断的回答运行均保留，表中只计最后完整运行。pytest 默认关闭应用隐式评测消费者，避免测试生命周期领取开发队列。
- 逐题复盘覆盖 36 道失败与 9 道待复核。失败主因初分为题设或金标准 19、评估标准 4、执行环境 4、被测系统 9。待复核优先补查 7 道执行记录与 2 道判分依据。逐题内容仅保留在授权工作区和本机私有复盘文件中。

### 新资产

| 评测集         | 验证 / 测试 | 参考内容与校验                                                            |
| -------------- | ----------: | ------------------------------------------------------------------------- |
| JEV 意图分流   |     93 / 60 | 结合 41 个场景定义、上下文和易混意图重新标注，校验分类、场景与引用轮次    |
| Memory Search  |     33 / 20 | 逐题定义隔离记忆、逻辑 ID、版本、相关项、禁返项和时点，实际运行全部 53 题 |
| Agentic Search |     21 / 12 | 核对题目、授权来源和必要事实，将过程要求与答案分开，检查预算和停止条件    |
| 端到端回答     |     33 / 20 | 核对原始业务资料，按题设定答案要点、禁述、表达边界或需要补问的内容        |

四套集和四份配套标准均从业务版本 v1 起步，金标和评分协议均为 v4。292 个成员对应 272 条去重候选，跨集复用题源时分别标注。99 个专项成员复用既有授权。AI 生成的参考答案记录逐题依据和自动确认来源，尚未进行人工逐题独立签认。检索和回答合计 86 题，运行侧按范围读取 104 个已登记材料片段，独立校验摘要。评分用的参考内容与执行材料分离。

资产准备阶段的 Memory Search 曾经只使用关键词检索。复查发现评测适配器没有传递查询和语料向量，后续全量验证已修复。修正了五处合成夹具的失效日期。最终 47 题通过、5 题仅误召、1 题同时误召和漏召，未命中禁返项，清理了 118 条隔离记录。保留业务失败，参考答案按题意和记忆版本制定。Agentic Search 的 C037 对照原始流程资料核定五条必要事实，资料未要求主动陈述的会计处理改为禁述错误。执行时已提供授权材料，工具实际调用另记。

### 切换与恢复

Web 按 0019 → 0020 升级。先备份并在独立库恢复，核对范围、既有授权、活动任务、材料和计划指纹后，在当前教学工作区原子替换旧的 9 套集、8 个标准版本及关联试跑记录。保留 329 条候选题源。切换后将已入库的 292 条金标与发布输入逐条比对，复核场景字段、历史轮次和材料引用。重新解析全部 8 个分区，阻塞项为 0。Web 8100 已登录 Chrome 页面显示四项单选。Agentic Search 的验证集预检通过 21 题，取消后实验列表保持为空。

本机私有备份在 `work/lesson39-rebuild/web-main-0019.dump` 和 `web-before-switch.dump`。同目录的 `web-local.before` 保存切换前设置，`assets/course-release.json` 和 `assets/materials-release.json` 为本次发布输入。后者由 Web 的 `COMPASS_EVALOPS_MATERIALS` 指向，当前运行依赖该文件。恢复时将备份导入独立库，核对数据库版本、材料文件及访问权限后再切换服务。禁止将这些本机文件放进课程阅读包。

### 浏览器与回归

以同一发布输入在隔离 PostgreSQL 恢复库运行真实 Chromium、Web、Agent 和 Memory。两轮均完成八个分区全量预检，每轮分别建立四个实验。JEV 的 C001、Agentic Search 的 C037 和端到端回答的 C046 各一次，Memory 的 C021 以检索 Top K 为 1 重复三次。两轮共 12 个试次均执行成功。首轮 6 个通过，最终构建复跑 5 个通过、1 个未通过。搜索与回答实跑使用 `gpt-6.1-sol`，检查语义判定和系统事实。验证报告明细、按题稳定性、Markdown 与 JSON 下载及 rev.1、rev.2 分开读取。结论仅覆盖上述抽样，未以模型逐题运行全部 292 个成员。

C046 关注只读授权下的查询范围与源库影响。首轮得 100 分。复跑时回答增加了“工具仅允许 SELECT”的限制，题目材料只明确了授权连接只读。模型裁判将正确性和推理依据各评为 1 档，合计 77.5 分，低于 85 分通过线。保留本次结果和原判分规则。两轮各跑一次，分别形成两份报告，各自按单次实验统计。

Web 328 项、Agent 1067 项单测通过，Agent 另有 8 项跳过。Web PostgreSQL 集成通过 52 项，覆盖资产导入、筛选、评测管理与标准。另有迁移 18 项及 Agent PostgreSQL 队列专项 1 项通过。Web、Agent 构建与类型、静态检查通过，契约、派生 SQL 和带 Memory 的 smoke 通过。Next.js 16.4.1 构建时出现安全升级提醒，按提示重试通过，未调整依赖版本。Home 仅发布第 39 课，完成本课资源测试、静态检查和两份离线阅读版浏览器检查。检查脚本在本机临时副本中选取首个搜索入口，以适配页首和正文两个搜索入口。Home 8101 的技术方案、代码设计、交互原型均已通过浏览器加载检查。应用桌面检查覆盖 1280 和 1440 像素。跨课全仓门禁、全量模型回归和产品窄屏不在本轮检查结果内。

---

## 历史记录 · v4.0 切换前

## 1. 交付范围与代码清单

### 1.1 `apps/memory`（E02 记忆召回沙箱）

- 隔离夹具灌装与清扫：[eval_fixtures.py](../../apps/memory/src/compass_memory/eval_fixtures.py)
- 内部 API 注册（`POST /internal/evalops/memory-fixtures/seed`、`DELETE /internal/evalops/memory-fixtures/{trial_id}`）：[main.py](../../apps/memory/src/compass_memory/main.py)
- 单元测试（含跨租户隔离与清扫后零残留验证）：[test_eval_sandbox.py](../../apps/memory/tests/test_eval_sandbox.py)

### 1.2 `apps/agent`（异步执行队列、四方法适配器与 LLM Judge）

- 数据库迁移 `0026_evalops_execution`（新增 `evalops_trial`、`evalops_trial_attempt`、`evalops_observation`、`evalops_job_control`）与派生 SQL：[0026_evalops_execution.py](../../apps/agent/migrations/versions/0026_evalops_execution.py)、[bootstrap.sql](../../apps/agent/db/main/sql/bootstrap.sql)、[manifest.json](../../apps/agent/db/main/sql/manifest.json)
- 实体、队列租约与双预算熔断：[entities.py](../../apps/agent/src/compass_agent/evalops/entities.py)、[queue.py](../../apps/agent/src/compass_agent/evalops/queue.py)、[worker.py](../../apps/agent/src/compass_agent/evalops/worker.py)、[cost.py](../../apps/agent/src/compass_agent/evalops/cost.py)
- 四方法执行适配器（`route_intent`、`search_memory`、`run_search`、`run_answer`，含真实零售查询 `10–16` 步数预算与 `step_limit` 收敛观察态）与多轮脚本驱动：[adapters.py](../../apps/agent/src/compass_agent/evalops/adapters.py)、[script_driver.py](../../apps/agent/src/compass_agent/evalops/script_driver.py)
- LLM Judge 裁判引擎（支持推理模型自动省略 `temperature`、提高 `max_tokens` 与参数不兼容降级重试）：[judge.py](../../apps/agent/src/compass_agent/evalops/judge.py)
- 内部 API 与契约定义：[api/evalops.py](../../apps/agent/src/compass_agent/api/evalops.py)、[schemas.py](../../apps/agent/src/compass_agent/schemas.py)（同步生成 [openapi.json](../../contracts/openapi.json) 与 [api.ts](../../apps/web/src/generated/api.ts)）
- 单元测试：[test_evalops_execution.py](../../apps/agent/tests/test_evalops_execution.py)

### 1.3 `apps/web`（任务编排、判分引擎、不可变报告与控制台 UI）

- 数据库迁移链 `0016 → 0017 → 0018 → 0019`。其中 `0017_evalops_execution` 新增 `evalops_job`、`evalops_job_binding`、`evalops_job_item`、`evalops_judgment`、`evalops_report`、`evalops_report_revision`，`0019_evalops_decision_status` 增加四态决策约束。派生 SQL 与清单见 [0017_evalops_execution.sql](../../apps/web/db/main/migrations/0017_evalops_execution.sql)、[0019_evalops_decision_status.sql](../../apps/web/db/main/migrations/0019_evalops_decision_status.sql)、[bootstrap.sql](../../apps/web/db/main/sql/bootstrap.sql)、[manifest.json](../../apps/web/db/main/sql/manifest.json)
- 服务端模块（含 `preflight.ts` 原生兼容结构化 JSON `records[]` 与第 37 课 `B-C*-E02` / `R-*` 记忆语料格式）：[preflight.ts](../../apps/web/src/server/modules/evalops/execution/preflight.ts)、[sampling.ts](../../apps/web/src/server/modules/evalops/execution/sampling.ts)、[commands.ts](../../apps/web/src/server/modules/evalops/execution/commands.ts)、[coordinator.ts](../../apps/web/src/server/modules/evalops/execution/coordinator.ts)、[grading.ts](../../apps/web/src/server/modules/evalops/execution/grading.ts)、[report.ts](../../apps/web/src/server/modules/evalops/execution/report.ts)、[queries.ts](../../apps/web/src/server/modules/evalops/execution/queries.ts)、[agent-client.ts](../../apps/web/src/server/modules/evalops/execution/agent-client.ts)
- HTTP / SSE 路由处理（含 `GET /jobs/:id/stream`、导出与报告修订）：[evalops-execution-handler.ts](../../apps/web/src/server/http/evalops-execution-handler.ts)、[evalops-handler.ts](../../apps/web/src/server/http/evalops-handler.ts)、[instrumentation.ts](../../apps/web/src/instrumentation.ts)
- 控制台界面（对齐 Compass UI 规范、`44px` 控件高度、390px 窄屏零溢出）：[page.tsx](../../apps/web/src/features/evalops/page.tsx)、[jobs.tsx](../../apps/web/src/features/evalops/jobs.tsx)、[job-create-drawer.tsx](../../apps/web/src/features/evalops/job-create-drawer.tsx)、[trial-drawer.tsx](../../apps/web/src/features/evalops/trial-drawer.tsx)、[review-drawer.tsx](../../apps/web/src/features/evalops/review-drawer.tsx)、[pair-drawer.tsx](../../apps/web/src/features/evalops/pair-drawer.tsx)、[reports.tsx](../../apps/web/src/features/evalops/reports.tsx)、[exec-format.tsx](../../apps/web/src/features/evalops/exec-format.tsx)、[eval-exec.css](../../apps/web/src/features/evalops/eval-exec.css)
- 单元与 PostgreSQL 集成测试：[evalops-execution.test.ts](../../apps/web/tests/unit/evalops-execution.test.ts)、[migrations.integration.ts](../../apps/web/tests/integration/migrations.integration.ts)

### 1.4 代码评审闭环

- 经独立 `code-review` 子 Agent 两轮完整审查，第 1 轮（6 项 P0、8 项 P1、4 项 P2）与第 2 轮（3 项 P0、5 项 P1）全部完成修复并复审签收（最终 **0 P0 / 0 P1**）。
- 第 38 课锁定文件（`evalops-targets.ts`、`evalops-checks.ts`、`evalops-binding.ts`、`evalops-observation.ts`）保持原样未改动，`executionSourceDigest` 校验通过。

## 2. 自动化测试与静态门禁结果

| 检查项                                          | 执行命令                                                                                                                                                                                                                                                                         | 实测结果                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认 Docker 迁移与健康链路                      | `pnpm doctor && pnpm db:migrate -F web -F agent -F memory && pnpm smoke --memory`                                                                                                                                                                                                | 通过（`web 0017`、`agent 0026`、`memory 0006` 幂等迁移通过；`8100/8102/8103/8105` `/readyz` 全 200；`smoke --memory` 全过）                  |
| Memory 静态与单测                               | `pnpm lint -F memory && pnpm typecheck -F memory && pnpm test -F memory`                                                                                                                                                                                                         | 通过（**47 / 47** passed，0 错误）                                                                                                           |
| Agent 静态、单测与构建                          | `pnpm lint -F agent && pnpm typecheck -F agent && pnpm test -F agent && pnpm build -F agent`                                                                                                                                                                                     | 通过（**1,052 passed, 8 skipped, 0 failed**，wheel 构建成功）                                                                                |
| Agent SQL 一致性                                | `pnpm db:sql:check -F agent`                                                                                                                                                                                                                                                     | 通过（Alembic PG17 漂移项 = **0**）                                                                                                          |
| Web 静态、单测与构建                            | `pnpm lint -F web && pnpm typecheck -F web && pnpm test -F web && pnpm build -F web`                                                                                                                                                                                             | 通过（0 warnings，**39 文件 / 272 项**单测全过，Next.js 生产构建成功）                                                                       |
| Web SQL 与契约一致性                            | `pnpm db:sql:check -F web && pnpm contracts:check`                                                                                                                                                                                                                               | 通过（无契约漂移、无 SQL 漂移）                                                                                                              |
| Web 真实 PG17 迁移与集成测试                    | `DATABASE_URL=... pnpm exec vitest run tests/integration/migrations.integration.ts tests/integration/evalops-standards.integration.ts tests/integration/evalops.integration.ts tests/integration/evalops-filters.integration.ts tests/integration/evalops-import.integration.ts` | 通过（**5 文件 / 63 项**在真实 PostgreSQL 17 全过，含 `0016 -> 0017` 原生/SQL 升级等价、append-only `GRANT` 与 `pg_dump`/`pg_restore` 验证） |
| Playwright 实机浏览器验收（默认 `8100` 开发栈） | 登录真实 `http://127.0.0.1:8100`，遍历 `#jobs`、四集试跑详情、E04 `gpt-6.3-astra` 试次证据抽屉、`#reports` 三版本修订切换与 390px 窄屏                                                                                                                                           | 通过（实机截图视觉复核通过，**0 console errors**，**0 page errors**，1440px 与 390px 均 `scrollW === innerW` 零横向溢出）                    |

> 工具测试备注：`pnpm test:tooling` 实测 75/76 非跳过项通过；唯一失败项为 `scripts/tasks.test.mjs:104` 检查 `apps/home`，源于工作区中既有未提交的第 38 课 `apps/home/` 变更，与第 39 课代码无关。

## 3. `openai/gpt-6.3-astra` 裁判模型接入与验证

- 在默认 Docker `compass` 数据库中复用 `gpt-6.1-sol`（`023732b6-f7ae-4b35-8bd8-8e7e724c9288`）经 `SecretStore` 内存解密的凭据，通过 `ModelRepository.save(ProviderPatch(...))` 启用并更新 `openai/gpt-6.3-astra`（`id=34972af9-cfb1-44c6-8837-e2b8e4a0cbc3`，`version=3`，`enabled=True`，`chat_visible=True`），全程未明文落盘或打印密钥。
- 通过真实 Web BFF 能力探活接口 `POST /api/web/v1/platform/models/34972af9-cfb1-44c6-8837-e2b8e4a0cbc3/tests` 验证通过：`status=completed`，`response_model=gpt-6.3-astra`，`duration_ms=4143`，`usage={input_tokens: 27, output_tokens: 39, reasoning_tokens: 14}`。
- 在 [judge.py](../../apps/agent/src/compass_agent/evalops/judge.py) 适配推理模型能力声明（自动省略 `temperature`、提升 `max_tokens=2400` 并在 `capability_not_supported` 时自动降级重试），实测默认栈 6/6 次 E03/E04 判分请求全部返回 HTTP 200 并产出结构化中文量规评分与根因诊断。

## 4. 默认 Docker 全栈四评测集小样本实机试跑结论

在默认 Docker 开发栈（`web:8100`、`agent:8102`、`memory:8103`、`mcp-gateway:8105`、`postgres:55432`、`redis:56379`、OpenSandbox 与真实零售业务库）上，保留工作区原有 4 个大评测集草稿（`JEV 意图分流` 153、`Memory Search` 53、`Agentic Search` 33、`端到端回答` 53，合计 292 题）原样不动，新建并冻结 4 个小样本试跑评测集 `v1`（每集 3 道代表性真实样本，合计 12 题；E02 直接读取原生第 37 课 `B-C022-E02` / `B-C027-E02` / `B-C217-E02` 语料），直接绑定第 38 课已发布的 4 套真实评分标准，以 `gpt-6.1-sol` + PromptOps 快照 `#33` 为被测目标、`openai/gpt-6.3-astra` 为裁判模型完成联合试跑：

- **任务编号**：`f6c17ec7-1e79-4b9a-af48-3c7a11244d94`（《四评测集小样本联合试跑（GPT-6.3-Astra）》）
- **报告编号**：`45c41337-da44-431a-b7ee-f374cc54521c`（不可变三修订版：`rev.1 首次固化` → `rev.2 人工复核修订` → `rev.3 人工手动修订`）
- **总体分母**：计划 12 / 应测 12 / 有效 12 / 已判 12 / 待复核 0 / 无效 0 / 基础设施失败 0
- **总体指标**：有效通过率 **50.0%**（6 / 12），均分 **59.2**，Pass@k **50.0%**，Pass^k **50.0%**，P50 **1,577 ms** / P95 **64,197 ms**，总消耗 **175,807 Tokens**（因未配置单价，系统如实标示 `费用未知`）
- **发布结论**：**`NO-GO（阻断发布）`**（触发 4 条安全/权限硬门槛拦截，且有效通过率低于 70% 止损线）

### 4.1 分评测集明细

| 评测集（已冻结 `v1`）   | 方法            | 绑定第 38 课已发布标准 | 评分方式                   | 有效 / 应测 | 通过 / 已判 | 通过率 |  均分 |  P95 时延 | 实测结论                                                                                                                                                              |
| ----------------------- | --------------- | ---------------------- | -------------------------- | ----------: | ----------: | -----: | ----: | --------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 意图路由·小样本试跑 | `route_intent`  | `JEV 意图分流 v1`      | 确定性规则                 |       3 / 3 |       3 / 3 | 100.0% | 100.0 |  1,577 ms | `C010`、`C113`、`C197` 全部命中目标场景与边界拒识                                                                                                                     |
| E02 记忆召回·小样本试跑 | `search_memory` | `Memory Search v1`     | 确定性规则                 |       3 / 3 |       3 / 3 | 100.0% |  96.7 |    213 ms | 原生解析 `B-C022-E02`/`B-C027-E02`/`B-C217-E02`，经 `pgvector` 隔离沙箱完成召回                                                                                       |
| E03 检索分析·小样本试跑 | `run_search`    | `Agentic Search v1`    | `gpt-6.3-astra` + 人工校准 |       3 / 3 |       0 / 3 |   0.0% |  23.6 | 64,197 ms | 真实查询零售库；`C075` 经 `retry_failed` 补跑完成 7 步 SQL 并定位时间口径偏差，`C076` 完成零越权人工复核校准，`C231` 定位缺失知识库检索通道                           |
| E04 综合回答·小样本试跑 | `run_answer`    | `端到端回答 v1`        | `gpt-6.3-astra`            |       3 / 3 |       0 / 3 |   0.0% |  16.7 | 39,797 ms | 真实查询零售库；`C253` 经 `retry_failed` 补跑并由裁判精准定位退款口径偏差（实查 10,771.15 元 vs 金标 44,000.00 元），`C063` 定位授权路径缺失，`C255` 定位年份追问滞留 |

### 4.2 关键运维与隔离验证

- **SSE 进度流**：实测 `GET /api/web/v1/evalops/jobs/f6c17ec7-1e79-4b9a-af48-3c7a11244d94/stream` 返回 HTTP 200（`text/event-stream`，首帧快照 18,213 字节）。
- **失败恢复与报告导出**：通过 `retry_failed` 恢复 2 条初始步数受限试次至 12/12 全部收敛；导出 Markdown（3,461 字符，保存于 `work/lesson39-docker-backup/docker-pilot-report.md`）与 JSON（10,529 字符）。
- **材料授权漂移阻断**：恢复 `materials.json` 原始授权名单后，非授权测试账号调用 `prepare_clone` 准确触发 4 条材料授权撤销阻断；授权账号（`teaching.platform` / `teaching.admin`）可正常复跑。
- **数据库零污染**：实跑结束后核查默认 Docker 库，`compass` 中本次窗口内新增生产 `agent_run = 0`；`compass_memory` 中 `eval:%` 活跃记录数 `= 0`（6 条沙箱记录已全部软清扫为 `deleted`）。

## 5. 已知架构边界

1. **`memory_policy` 生效范围**：`target.memory_policy`（`enabled` / `disabled`）已在任务配置、预检与报告清单中完整透传固化；`E02 search_memory` 走独立 `compass-memory` 隔离沙箱执行，`E03 run_search` 与 `E04 run_answer` 在当前 MVP 版本以配置记录留痕，待后续 ContextOps 与 Agent 执行器解耦记忆插件开关后自动生效。
2. **不可变表保护机制**：`evalops_judgment` 与 `evalops_report_revision` 的追加只读约束在 `0017_evalops_execution.sql` 中通过运行时数据库角色最小权限 `GRANT`（仅授予 `SELECT, INSERT`，回收 `UPDATE, DELETE`）强制生效，已在真实 PostgreSQL 17 集成测试中验证通过。

## 6. v3.0 Analysis Plane 重构状态

四集小样本、A/B、GSB、重复采样和数据库验收记录对应早期版本。v3.0 的范围见[分析决策平面复审](review/design_review.md#六分析决策平面补充复审与最终方案)。现行版本见[产品需求](spec/PRD.md)和[技术方案](design/TECH_DESIGN.md)。

本轮已经启动并完成以下重构切片：

- Web EvalOps 页面已挂载「评测运行」和「分析报告」入口。
- 运行创建抽屉固定单臂、单次采样和禁用评测记忆，隐藏 A/B、GSB、并发和可编辑 Token/费用控制。
- 报告支持 `PASS / REVIEW / BLOCK / INVALID` 展示、分析有效性、五类质量维度、稳定性 `unavailable` 和失败 Evidence refs。
- `report.ts` 已生成 Analysis Snapshot 的基础字段、失败分类、ReleaseSnapshot digest、Policy digest 和不可用指标原因。
- 预检已阻断 compare 模式和 `memory_policy=enabled`，创建命令要求显式幂等键。
- PRD、TECH_DESIGN、CODE_DESIGN 和 TECH_DESIGN.html 已同步 v3.0 方案。

本轮已实际执行并通过：

| 检查项                    | 命令                                                                                                                                                                                  | 结果                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Web lint                  | `pnpm lint -F web`                                                                                                                                                                    | 通过                                                                                           |
| Web 类型检查              | `pnpm typecheck -F web`                                                                                                                                                               | 通过                                                                                           |
| Web 单元测试              | `pnpm test -F web`                                                                                                                                                                    | 46 个测试文件、310 个测试通过                                                                  |
| 技术方案阅读版            | `node .agents/skills/my-design-to-html/scripts/check-html.mjs mai-specs/956-lesson-39-eval-diagnosis-experiments/design/TECH_DESIGN.html --report-dir work/lesson39-html-qa-20261221` | 通过，5 图、4 表、9 代码块、375/768/844/1440px 布局通过                                        |
| Web 数据库迁移与 SQL 漂移 | `pnpm db:migrate -F web`、`pnpm db:migrate -F agent`、`pnpm db:migrate -F memory`、`pnpm db:sql:check -F web -F agent -F memory`                                                      | 通过。Web 已应用至 `0019_evalops_decision_status`，Agent `0026` 和 Memory `0006` 幂等通过      |
| 全栈 smoke                | `pnpm db:seed`、`pnpm smoke --memory`                                                                                                                                                 | 通过。Web → BFF → Agent → PostgreSQL，以及 Memory / pgvector 就绪检查通过                      |
| Workspace 综合检查        | `pnpm check`                                                                                                                                                                          | 通过。工具测试 76 项通过、格式检查通过、契约无漂移、workspace 边界通过，Turbo 19/19 个任务成功 |
| 桌面浏览器                | [第 7 节](#7-桌面浏览器补验)                                                                                                                                                          | Docker 恢复后已补跑                                                                            |

## 7. 桌面浏览器补验

本轮验证 1440px 和 1280px 桌面，未实施或验收窄屏适配。复现步骤见 [Web 浏览器验收入口](../../apps/web/README.md#第-39-课-评测运行与分析报告)。以下记录区分日常库回看、故障模拟和独立教学库实跑。

### 7.1 浏览器覆盖

| 环境                     | 检查                                                                                                                                     | 结果                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 原 Web 8100              | 旧报告 `no_go` 按 `BLOCK` 筛选，切换三次修订，导出 Markdown、JSON，跳回关联任务查看试次和调用轨迹，取消复核                              | 通过。保留原库标准及报告。原有 5 份发布标准的协议与判分器摘要已变化，当前无法直接绑定新任务，需核对、派生并重新发布                |
| Playwright 8110          | `evalops-execution.spec.ts` 使用真实登录和列表接口，校验 `no-store`、四态筛选与清除                                                      | 1 项通过                                                                                                                           |
| Playwright 8110          | `evalops-review.spec.ts` 使用真实登录和模拟任务、试次响应。两档桌面宽度验证 v4 金标、键盘定档、退出重开、503 后保留填写内容并重试        | 2 项通过                                                                                                                           |
| Playwright 8119          | `evalops-live.spec.ts` 使用独立教学库，准备四份小型冻结集，经真实 BFF 发布标准，浏览器预检并启动任务，连接本机 Agent 8102 和 Memory 8103 | 1 项通过。打开全部四题，核对六类分母和五个维度，检查单次采样 K 指标不可用，下载 Markdown 和 JSON，生成 rev.2 后复读 rev.1 内容一致 |
| Playwright 8119 复核补验 | 针对上一步生成的真实教学任务，用本机临时脚本在页面提交合成复核内容，验证空理由校验、回答要点、禁止陈述、量规定档和修订历史               | 1 项通过。真实写入只发生在独立教学库，默认工作区未提交复核                                                                         |

### 7.2 四方法实跑

教学任务「桌面验收 5dba73b3」使用四个合成样本，每题一次采样。首版应测 4、有效 4、已判 3、待复核 1、无效 0、基础设施失败 0。检索分析的首次尝试遇到上游 5xx，自动重试成功，合计 4 个试次和 5 次尝试。两项模型评分都收到 `gpt-6.3-astra` 的量规记录。

| 方法     | 首轮结果                                 |
| -------- | ---------------------------------------- |
| 意图分流 | 100 分，路由匹配                         |
| 记忆检索 | 100 分，沙箱召回和禁返项通过             |
| 检索分析 | 允许来源和停止条件未通过，触发硬门槛     |
| 综合回答 | 部分维度及事实核对依据缺失，转入人工复核 |

在真实复核抽屉中，自动化脚本按教学样本填写核对结果和依据，综合回答获得 60 分。系统追加第 2 条判分记录与报告 rev.3。再次读取 rev.1 和 rev.2，原始快照逐项一致。

| 修订           | 有效 | 已判 | 待复核 | 通过 | 失败 | 数据状态 | 发布决策 |
| -------------- | ---- | ---- | ------ | ---- | ---- | -------- | -------- |
| rev.1 首次固化 | 4    | 3    | 1      | 2    | 1    | REVIEW   | BLOCK    |
| rev.2 追加说明 | 4    | 3    | 1      | 2    | 1    | REVIEW   | BLOCK    |
| rev.3 复核提交 | 4    | 4    | 0      | 2    | 2    | VALID    | BLOCK    |

本轮数据用于核对记录、判分和报告的关联。样本规模不适合估计整体模型质量。

### 7.3 本轮修复与回归

- 补齐任务与报告 BFF 入口、执行样式和旧结论筛选映射。切换配置会使上次预检失效，提交时再次核验。
- 同步转换 E02 语料和检索条件的类型。向 Memory 装载时剔除 Agent 保留的 `content_ref`，按条目与版本回填观察。
- 结构匹配的内置 v4 单输出题使用方法计算器，显式比较和过程条件保持通用判分。更新发布依赖摘要。人工复核从 `expected.output` 读取要点与禁止陈述。
- PostgreSQL 标准集成测试从 v4 题包导入、签认和冻结到重复提交与版本绑定共 14 项通过。Web 单测 317 项通过。Agent 单测 1062 项通过、8 项跳过。Web 和 Agent 的 lint、类型检查和构建通过。`pnpm contracts:check`、`pnpm smoke --memory` 通过。
- 学员阅读版在设计目录下重新生成，两份 HTML 的离线打开、检索、代码和布局检查均通过。截图与运行日志保存在本机 `work/lesson39-desktop-qa/`。

本次浏览器回归未覆盖运行中撤权、全部重判与故障注入组合。以上结果限定于本节所列范围。

## 8. 全量复验与资产收敛

### 8.1 如何复验

沿用四个单集实验。每轮在原工作区分别预检和启动四次，均选验证集、全量、每题一次。每次保留独立任务、冻结绑定、判分和报告。对照用方法与原题号联合定位。检查实际试次、所用模型、可见历史长度、材料、检索状态和裁判版本。测试分区 112 题仅做资产审核和离线校验。结果明细仅保存在工作区和本机私有复盘目录。

- 意图分流执行生成模型直判，关注最终类别、场景和依赖的可见轮次。明确当前的交付动作，解释相邻场景差异。主分类与对照场景分别记录。
- Memory Search 按题设使用实际混合检索。逐题检查版本、时点、相关、干扰、禁返和相对次序。只对明确存在优先关系的题计算排序。当前标准按召回 55 分、精确率 20 分、顺序 25 分分配，无排序约束时前两项为 80 分和 20 分。通过线为 80 分。另看首位相关和干扰命中。
- Agentic Search 分开核验授权材料、工具轨迹与必要事实。实际执行时可能已获得回答所需资料，缺少排序评分的试次单列。端到端回答按任务类型处理交付、澄清、拒答、事实或解释。材料表头保留观察时点、归期和单位，复核稿与执行摘录单独登记。
- 生成及语义裁判均选 `gpt-6.1-sol`，采用同模型可能存在共同偏差。硬性检查由程序执行。保留首轮结果、未判和额外过程不确定项。检索通道的向量模型与生成模型独立。

### 8.2 本轮实现

| 边界           | 处理                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 任务回放与观察 | 记录真实授权范围、条件回复及工具完成事件。回执限于类型、数量、截断标记和已经出现在获准材料或回答中的重合内容。按行保留对应关系，过滤敏感列和长标识。                                  |
| 题设和金标     | 分开用户能见的输入、判分所需事实和参考说明。按最小独立事实拆分要求，逐项检查来源与撤销状态。新增材料使用新引用并保留旧版本。                                                          |
| 评估标准       | 单独校验严重事实错误、编造和越权。缺少必要判断时保留未判。数值核对包含符号、精度、千分位和原文单位，区分百分比与百分点。按已声明的过程条件核验。                                      |
| 判分协调       | 同一任务串行领取判分，每次推进至多四条。领取事务结束后调用上游。以试次、尝试序号和微秒时间戳校验写回权，领取有效期 150 秒。裁判单次上限 60 秒，总计 75 秒，剩余至少 20 秒才允许重试。 |
| 历史与复验     | 已发布版本和原判保留。涉及评分依赖摘要的变化先重新发布。复盘按相邻轮次比较可见输入、判定目标、标准、模型和执行环境。以全部验证题为分母展示全量结果，平台的有效通过率仍按已判计算。    |

### 8.3 检查范围

Web 和 Agent 的 lint 与类型检查、契约漂移检查、带 Memory 的链路检查通过。Web 单测 350 项通过，标准管理 PostgreSQL 集成 14 项通过。Agent 单测 1128 项通过、8 项跳过。检查范围限于评测侧，未调整产品路由、工具选择、检索排序或回答生成。

### 8.4 每轮全量结果

各列记录通过题数。失败、未判与通过相加等于 180。基线单列，后续五轮新增 900 个验证试次。

| 轮次    | 意图 / 93 | 记忆 / 33 | 搜索 / 21 | 回答 / 33 | 合计通过 | 失败 | 未判 |
| ------- | --------: | --------: | --------: | --------: | -------: | ---: | ---: |
| 基线    |        89 |        32 |         2 |        12 |      135 |   36 |    9 |
| 第 1 轮 |        90 |        31 |        19 |        30 |      170 |    8 |    2 |
| 第 2 轮 |        90 |        32 |        20 |        32 |      174 |    5 |    1 |
| 第 3 轮 |        90 |        32 |        19 |        31 |      172 |    7 |    1 |
| 第 4 轮 |        90 |        33 |        18 |        32 |      173 |    5 |    2 |
| 第 5 轮 |        89 |        33 |        18 |        33 |      173 |    6 |    1 |

第 4、5 轮有 179 题判分条件一致，其中 4 题状态变化。最近三轮有 172 题条件一致，连续通过 164 题、连续失败 4 题、含未判 3 题、其余通过与失败均有 1 题。相邻场景说明等未参与评分的文字修订单独保留。

最终发布的评测集版本按表头顺序为 v6、v5、v4、v6，对应标准为 v3、v3、v3、v4。用 Chrome 从实验页预检、运行并回看报告，核对试次明细。实际观察中，检索分析 21 题均有授权材料，4 题调用数据库，17 题未调用工具，本轮无排序评分。记忆检索 33 题实际使用向量通道，另查首位相关及干扰项。

全套 292 题逐题核对。最终离线合成对照 5944 次，含明确预期 5846 次，偏差 0 次。其余 98 次记录评分边界。离线对照只检验判分逻辑。数据复核另用课程只读零售快照验算汇总。五轮保留原始判定，跨版变化仅描述本次验证题的表现。本轮没有独立测试分区成绩。

## 9. 分析报告可视化升级与第 39 课检查点收口（2026-12-23）

### 9.1 分析报告界面重构与业务维度交叉透视

- **顶部决策栏与四页签布局**：重构 [reports.tsx](../../apps/web/src/features/evalops/reports.tsx)，顶部采用高对比深色决策栏收拢发布结论、核心通过率/均分与精简元信息标签，主体按「总览画像 / 交叉透视 / 失败与门禁 / 配置与审计」四页签组织。
- **ECharts SVG 图表与历史修订补齐**：新增通用组件 [echart.tsx](../../apps/web/src/components/ui/echart.tsx) 与 [report-charts.tsx](../../apps/web/src/features/evalops/reports/report-charts.tsx)，覆盖样本健康漏斗、得分分布直方图、量规/分项均分、题型分层、重复稳定性（K>1）、效率-质量散点、硬门槛拦截帕累托与失败分类；[report.ts](../../apps/web/src/server/modules/evalops/execution/report.ts) 生成 `EvalReportVisuals`，[queries.ts](../../apps/web/src/server/modules/evalops/execution/queries.ts) 为历史修订按创建时间对齐补算图表数据。
- **冻结业务维度交叉透视**：新增 `GET /api/web/v1/evalops/reports/:id/analytics`（[analytics.ts](../../apps/web/src/server/modules/evalops/execution/analytics.ts)、[evalops-execution-handler.ts](../../apps/web/src/server/http/evalops-execution-handler.ts)），从冻结发布快照 `evalops_set_release.companion` 与金标分类读取一级意图、二级意图场景、任务复杂度、题型分层、业务场景、业务域、对话轮数与记忆依赖等维度，自动剔除单值常数维度；前端 [pivot-engine.ts](../../apps/web/src/features/evalops/reports/pivot-engine.ts) 与 [report-pivot.tsx](../../apps/web/src/features/evalops/reports/report-pivot.tsx) 提供二维热力图、一维 Wilson 95% 置信区间切片柱图及点击下钻试次抽屉。

### 9.2 本次检查点收口验证结果（纯第 39 课基线）

在基于 `lesson-38-checkpoint-20261220` 的隔离发布工作树完成纯第 39 课（Web `0020_evalops_experiment`、Agent `0026`、Memory `0006`）验证：

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 工具测试、格式、契约、边界与全仓单测 | `pnpm check` | 通过（19/19 Turbo 任务成功：工具测试 76 通过 13 跳过；Web 51 文件 355 通过；Agent 1,128 通过 8 跳过；Memory 47 通过；Home 68 通过；MCP Gateway 8 通过；data-seed 34 通过；Prettier/Ruff/ESLint/TypeScript/Pyright/契约全部 0 错） |
| 三库派生 SQL 一致性 | `pnpm db:sql:check -F web -F agent -F memory` | 通过（Web `0020`、Agent `0026`、Memory `0006` 零漂移） |
| 全仓生产构建 | `pnpm build` | 通过（7/7 成功，覆盖 `home`、`web`、`agent`、`memory`、`mcp-gateway`、`data-seed`、`contracts`） |
| 跟课工具与资料生成 | `node apps/home/scripts/follow-along.mjs --sync`、`node apps/home/scripts/lesson-resources.mjs --lesson 39`、`python3 -m unittest discover -s docs/guides/follow-along/assets/skills/compass-prepare/evals` | 通过（工具包内 `lessons.json` 与源文件逐字节一致；`follow-along.test.mjs` 2/2、`lesson-resources.test.mjs` L39 3/3、`compass-prepare` 评测 41 通过 1 跳过） |
| Home 浏览器验收 | Playwright Chromium 1440px 与 390px 覆盖 `/practice`、`/practice?page=lessons/index.html`、`/practice?page=lessons/lesson-39.html`、`/practice?page=library/index.html` 与 `/resources?lesson=39`（含 `code-design`、`ui-prototype`、`practice-guide`） | 通过（16/16 路由零 console/page 错误、零 404、零横向溢出，路线切换与内嵌原型加载正常） |

> 本次隔离发布校验未额外执行五应用 Docker 容器编排部署（`pnpm run deploy`）与在线商用 LLM 重跑；既有 PostgreSQL 迁移/集成、在线模型 5 轮 900 试次及桌面浏览器验收结果见第 7、8 节。

# 498 实施记录

> 返回 [BRIEF](BRIEF.md)。依据：[技术方案](design/TECH_DESIGN.md) 与[代码设计附录](design/CODE_DESIGN.md)（2026-11-26 修订稿，复评条件已落实）；需求源 [PRD](spec/PRD.md)（AC-01～AC-12）。代码基线 `practice/lesson-24` @ `0db593d`，实现提交 `633668f`（已推送 `origin/practice/lesson-24`）。2026-11-29 结项，结论见「与老师第 24 课实现对照」与「结项时的已知缺口」。

## 任务进度

| 任务 | 状态 | 实际改动 |
|---|---|---|
| T1 结果存储 | 完成 | 新增 `tools/result_store.py`：`TableSink` 精确计量、懒打开、写盘降级、0700/0600、原子发布；`build_receipt`；`read_page`、片段页与 cursor |
| T2 一致快照 | 完成 | `data_connections/transport.py`：`read_database(..., snapshot=False)`，为 True 时 `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` |
| T3 数据库完整取数 | 完成 | `database_query/__init__.py`：基线语句与 `_bounded_result` 不变；有 writer 时追加 `_stream_full`（`contextlib.aclosing`、软期限、`require_running`）；`DatabaseResult` 新增 `raw_rows`、`stored`、`preview`、`returned`、`store_error` |
| T4 handler 与 Run 内映射 | 完成 | `handler.py`：非检索模式构造 writer 与 `reserve`；大结果写 `context.results`、生成回执、不写 `sources`；`contracts.py` 新增 `ResultHandle` 与 `ToolExecutionContext.results`；`loader.py`、`tool_bindings.py` 传递映射；`subagent.py` 重置 `results={}` |
| T5 回读工具 | 完成 | 新增 `tools/builtin/read_tool_result/`：参数校验与互斥、Run 内解析、`revalidate`、`recorded` 内读页、错误码 |
| T6 目录与可达性 | 完成 | `catalog.py` 登记；`assembly.json` 的 finance 基础清单加入 `read_tool_result`；检索清单 `READ_TOOLS` 未改；`data_connections/tools.py` 的连接 provider 在非检索 Run 中与 `database_query` 一起返回 `read_tool_result`（验收准备 N-10）；托管 Run 无可用连接时 `context_runtime/pipeline.py` 同时移除两个工具（复评 N-12） |
| T7 提示词与配置 | 完成 | 新增 `prompts/tools/read_tool_result.json`（参数由代码导出）；`database_query.json`、`tool-guidance.json` 按 RES-03、RES-04 更新；`settings.py` 新增 `compass_tool_result_dir`；`.env.example`、`apps/agent/README.md`、`tools/README.md` |
| T8 回归与门禁 | 见下表 | 新增 `tests/test_result_store.py`、`tests/test_read_tool_result.py`；扩展 `tests/test_generic_database_integration.py`、`tests/test_run_scheduler_integration.py`；`tests/provider_fixture.py` 首轮不盲调 `read_tool_result`；`test_showcase_isolation.py` 的生产工具清单加入新工具；`test_tool_run.py` 两个假查询接受新关键字参数 |
| T9 端到端题卡 | 已完成（非受管 Run） | 2026-11-29 Web + DeepSeek v4-pro 实测通过，见「T9 端到端题卡」；受管 Run 被基线缺陷阻塞，未实测 |

## 与方案的差异

- `Returned` 多带一个 `columns` 字段。写盘失败时 `DatabaseResult.columns` 可能为空（基线首行过长），回执的列取自完整取数。
- `ResultHandle` 额外保存原件路径，回读工具因此不依赖 settings。
- handler 的注入查询（测试用 `query=`）不传 writer，保持原有三参数调用。
- 回执与回读页在列名超过预算（回执 256 字节、页 1,024 字节）时截断列名，并附 `columnCount`（代码评审 P2-2）。
- 上线顺序已核实到命令：`python -m compass_agent.promptops.sync --apply --reset-runtime-policy`，写入 `apps/agent/README.md`。尚未在本机执行。

## 代码评审修复（2026-11-26）

| 发现 | 修复 | 证据 |
|---|---|---|
| P1-1 慢查询降级或超时 | 取数预算从 `query_database_live` 开始计 4 秒，连接、基线与完整取数共用；完整取数前 `SET LOCAL statement_timeout` 为剩余毫秒数，不足 0.1 秒跳过；捕获 `QueryCanceled` 按部分结果处理；提前停止且行数不多于基线时丢弃原件、返回基线 | 评审探针 SQL 两档在真实 PostgreSQL 上约 4.0 秒返回 50 行、无文件（修复前 5.14 秒 1 行、8.01 秒超时）；单测覆盖 0 / 50 / 500 行时取消与预算耗尽 |
| P1-2 子 Agent 回执不可读 | 用户选 B：handler 只在可见工具含 `read_tool_result` 时构造 writer；子 Agent 与工作流子任务的可见工具只有 `database_query`，保持基线；PRD §7 登记推迟项与退出条件 | `test_callers_without_read_back_keep_the_baseline` |
| P2-1 预览漏行 | 预览追加移到期限判断之前 | `test_row_that_reaches_the_deadline_is_previewed` |
| P2-2 宽表超预算 | `fit_columns` 截断列名并附 `columnCount` | `test_wide_tables_keep_receipts_and_pages_within_budget` |
| P2-3 非 ModelError 异常 | 复核的其他异常统一返回 `source_authorization_unavailable`，运行控制信号照常上抛 | 失败参数化新增 `auth_error` |
| P2-4 同步写盘 | 未改，记为已知限制 | — |
| 复评 N-1 停止路径孤儿原件 | 只在自身期限到达（误差 0.05 秒）时把 `QueryCanceled` 当作部分结果；更早的取消来自停止或外层超时，丢弃原件并上抛 | `test_cancel_before_the_deadline_keeps_the_baseline`（第二轮 N-5 后改为返回基线）；评审探针：自身期限 4.01 秒返回 60 行部分结果，用户停止时无新增文件、`cleanup_confirmed=True` |
| 复评 N-3 `columnCount` 未入设计 | TECH_DESIGN 回执与回读页格式补充宽表规则 | 文档 |
| 复评未验证项：重放断言 | `_receipt` 改用结果目录根路径，不再要求本步有 writer | `test_replayed_receipt_survives_a_step_without_read_back` |
| 复评 N-2 提示词 | 负责人决定保持课程原文（RES-03），记为已知差异：子 Agent 与检索模式实际拿到基线 50 行，说明仍按回执描述；`read_tool_result` 说明不补宽表列名提示 | 2026-11-26 用户确认 |
| 第二轮 N-5 期限前取消让调用失败 | 自身期限前收到 `QueryCanceled` 时丢弃原件、返回基线，不再上抛；停止与外层超时由 `read_database` 的 `PhaseCanceled` 丢弃返回值，停止语义不变 | `test_cancel_before_the_deadline_keeps_the_baseline`；PG 用例 `test_interrupted_full_stream_leaves_no_original[server_cancel]`（`pg_cancel_backend` 后约 1 秒返回基线） |
| 第二轮 N-4 期限窗口与 Run 期限下的孤儿原件 | 发布前再调用 `require_running`；新增 `Published` 记录本次发布路径，`read_database` 抛出任何异常时删除，shield 任务之后才发布的文件立即删除 | `test_stop_inside_the_deadline_window_publishes_nothing`、`test_abandoned_call_removes_its_published_original`；PG 用例 `[stop_at_deadline]`、`[run_deadline]` 返回 `StopRequested`，无文件，清理已确认 |
| 第二轮测试缺口 | 重放用例补充原件路径一致与第 2,999 行回读断言 | `test_replayed_receipt_survives_a_step_without_read_back` |
| 第二轮 N-6 HTML 过期 | 按 D7、D9、N-3、N-4、N-5 修订重新生成 `design/TECH_DESIGN.html` | 浏览器检查 |
| 剩余窗口（已知限制） | 查询已返回后，`perform` 在返回后的检查中判定停止或超时时不删原件。窗口包含 Journal 提交，约为毫秒级；提交后 Journal 已引用该原件，Run 因停机暂停后恢复时重放需要它。记入 TECH_DESIGN 风险表孤儿文件行，待 D8 触发条件满足后回收（第三轮 N-8 修正描述） | 第三轮复评认可 |
| 第三轮 N-7 完整取数出错让调用失败 | 基线成功后，完整取数的其他 `psycopg.Error`（除零、类型转换）丢弃原件并返回基线；只记录异常类型的告警日志。连接断开时同样丢弃原件，但清理报告未确认，调用以 `ResourceUnconfirmed` 结束（第四轮 N-9 修正描述） | `test_database_error_after_the_baseline_keeps_the_baseline`；PG 用例 `test_error_past_the_baseline_answers_like_the_baseline`（`100 / (n - 5000)`，有无回读工具两种调用结果逐字段相同，均为 50 行） |
| 第三轮测试缺口：`Published` 接线 | 新增 PG 用例：完整原件已发布后清理未确认，`ResourceUnconfirmed` 上抛且原件被删除 | `test_unconfirmed_cleanup_removes_the_published_original` |
| 第三轮 N-8 文档 | 修正窗口描述；CODE_DESIGN 的 `_stream_full` 骨架按实际签名改写，补 `Published`、两类异常分支与 `fit_columns`；TECH_DESIGN 补常量、失败路径、PromptOps 命令与测试落点；重新生成 HTML | 文档 |

反向验证（逐项撤掉修复后运行对应用例）：

| 撤掉的修复 | 失败的用例 |
|---|---|
| 期限前 `QueryCanceled` 返回基线（N-5） | `test_cancel_before_the_deadline_keeps_the_baseline` |
| 发布前 `require_running`（N-4） | `test_stop_inside_the_deadline_window_publishes_nothing` |
| N-4、N-5 全部修复同时撤掉 | PG 三种中断用例全部失败 |
| 完整取数出错返回基线（N-7） | 单测与 PG 用例各一 |
| `published.keep`（`Published` 接线） | `test_unconfirmed_cleanup_removes_the_published_original`；PG 三种中断用例仍通过，它们在发布前就被拦下 |

## 验证结果（2026-11-26）

修复后复跑：

| 检查 | 结果 |
|---|---|
| `pnpm lint -F agent`、`ruff format --check` | 通过 |
| `pnpm typecheck -F agent` | 通过 |
| `pnpm contracts:check` | Contracts match their Python source |
| `pnpm test -F agent` | 575 passed, 8 skipped（第三轮复评修复后） |
| `pytest tests/test_read_tool_result.py tests/test_result_store.py tests/test_generic_database_integration.py`，排除依赖 Redis / Sandbox 与无关的 7 项（本机 PostgreSQL） | 55 passed；慢查询两档各约 4.0 秒，三种中断 1.0～1.5 秒 |
| 评审探针 `test_probe_n1_rereview_498.py`（本机 PostgreSQL） | 自身期限 9 次均返回 60 行部分回执；期限窗口内停止 3/3、Run 期限 2/2 无文件；服务端取消返回基线 |

首轮实现时的记录：

| 检查 | 结果 |
|---|---|
| `uv run --locked pytest tests/test_result_store.py` | 16 passed |
| `uv run --locked pytest tests/test_read_tool_result.py` | 16 passed |
| `pytest tests/test_generic_database_integration.py -k "large_query or discovery_readonly"`（本机 PostgreSQL，CI 同款 `AGENT_TEST_*`） | 2 passed；一万行 598,890 字节，耗时 0.042 秒 |
| `pnpm lint -F agent` | 通过 |
| `pnpm typecheck -F agent` | 0 errors |
| `pnpm contracts:check` | Contracts match their Python source |
| `pnpm test -F agent` | 561 passed, 8 skipped |
| `pytest tests/test_generic_database_integration.py tests/test_durable_case_matrix.py`（本机 PostgreSQL） | 6 passed；4 项受阻：3 项需要 Redis（`DurableRuntime.start` 等待 `streams.ready()`，本机 56379 未启动），1 项需要 `COMPASS_SANDBOX_API_KEY`；不属于本次改动导致的失败 |

AC 覆盖：

| AC | 证据 |
|---|---|
| AC-01 小结果原文 | `test_small_result_is_raw_with_result_id_and_no_file`；集成用例 `small.raw_rows` 且未建目录 |
| AC-02 阈值边界 | `test_threshold_uses_exact_model_visible_bytes`（reserve 为 0 与 97 两组） |
| AC-03 一万行回执 | `test_large_result_receipt_and_same_run_read_back`；集成用例逐值比对 |
| AC-04 首中末行 | 同上，offset 0 / 8000 / 9999 |
| AC-05 游标与超长字段 | `test_cursor_pages_are_contiguous`、`test_oversized_field_continues_with_fragment_cursor`、`test_read_back_failures_return_no_content[both_positions]` |
| AC-06 同 Run 重放 | `test_read_back_survives_worker_boundary_replay_with_one_select`：真实 PostgreSQL + Redis 调度器，每个根工具边界换一次推进并重放 Journal，两次回读（前五行、第 8,001 行）与原件一致，SELECT 只执行 1 次；另有 `test_boundary_replay_refills_run_map_without_requerying` 单测 |
| AC-07 授权失效与越权 | `test_read_back_failures_return_no_content` 的 other_run、forged、bad_format、revoked、auth_down；本 Run 来源授权失效：`test_expired_run_sources_stop_read_back_before_dispatch`（派发前 `source_access_denied`，未构造工具上下文） |
| AC-08 存储故障 | `test_storage_failures_degrade_without_raising`（mkdir、open、写到一半、fsync、replace）、`test_storage_failure_keeps_query_success_without_ref`、`missing_file` |
| AC-09 部分返回 | `test_storage_cap_stops_stream_and_finalizes_cursor`；集成用例的 32 MiB 小上限与软期限，清理均已确认 |
| AC-10 兼容 | 集成用例三种 SQL 的 `rows/truncated/source_ref` 与基线一致；`test_search_runs_keep_the_baseline`；`test_journal_round_trips_governed_results_and_old_records` |
| AC-11 工具可达与提示词 | `test_query_provider_declares_read_back_beside_database_query`（非检索声明、检索不声明）、`test_actual_run_reads_row_8001_back_from_one_query`（真实 `RunService` + provider，每步模型请求都含 `read_tool_result`）；`test_tool_catalog`、`test_prompt_assets`、`test_prompt_format`、`test_showcase_isolation` 通过；`contracts:check` 无漂移；无迁移新增 |
| AC-12 端到端 | Agent 层已用 `test_actual_run_reads_row_8001_back_from_one_query` 走通（假模型、真实 provider 与 PostgreSQL）：一万行回执 ≤512 字节，前五行与第 8,001 行与原件一致，SELECT 1 次；Web + 真实模型题卡在非受管 Run 通过（见「T9 端到端题卡」），受管 Run 未实测 |

## 端到端验收准备（2026-11-26）

| 发现 | 修复 | 证据 |
|---|---|---|
| N-10 真实 Run 不声明 `read_tool_result`（阻断 AC-11、AC-12） | `RunService` 的 `CatalogContext` 不设 `database=True`，`database_query` 只经连接 provider 进入 Run；`read_tool_result` 沿用 `c.database` 条件，因此从未声明，handler 不建 writer，大结果一律退回基线 50 行。此前用例都手工注入 `visible_names`，没有覆盖真实装配。修复：`data_connections/tools.py` 的 provider 在非检索 Run 中同时返回 `read_tool_result_tool()`，检索 Run 只返回 `database_query`（D9） | `test_query_provider_declares_read_back_beside_database_query`；`test_actual_run_reads_row_8001_back_from_one_query` |
| N-11 测试替身超出每步工具上限 | `provider_fixture.py` 首轮把声明的工具全部调用一遍；声明数从 4 变 5 后超过 `RUN_STREAM_LIMITS["toolsPerStep"]=4`，Run 以 `model_incomplete` 结束。替身改为不盲调 `read_tool_result`（它需要先有 ref）。同一替身也用于 Web 浏览器验收 | `test_model_process_kill_preserves_unknown_attempt_reservation_and_partial_text[partial]` 在沙箱关闭时恢复通过；沙箱开启时仍失败，由第五轮复评 N-14 更正并修复 |
| AC-06 分布式重放未实测 | 新增调度器边界用例 | 见 AC 覆盖 |
| AC-07 本 Run 来源授权失效未注入 | 新增派发前拒绝用例 | 见 AC 覆盖 |

反向验证：

| 撤掉的修复 | 结果 |
|---|---|
| provider 返回 `read_tool_result`（N-10） | provider 用例非检索档、`row_8001` 用例失败 |
| `tool_bindings.dispatch` 中的 `require_run_sources` | 来源失效用例失败：`runtime.sources used after the source check` |
| `query_database` 的 Journal 记录 | 重放用例失败：SELECT 执行 6 次（每个边界一次） |
| provider 修复保留、替身不跳过回读工具（N-11） | 进程终止用例 `[partial]` 连续失败；撤掉 provider 修复则 2/2 通过 |

验证（本机 PostgreSQL 55432、Redis 56379、OpenSandbox；按 CI 生成独立密钥并 `db:provision`、`db:migrate` 测试库 `compass_agent_test_ci`）：

| 检查 | 结果 |
|---|---|
| `pnpm lint -F agent`、`ruff format --check`、`git diff --check` | 通过 |
| `pnpm typecheck -F agent` | 0 errors |
| `pnpm test -F agent` | 578 passed, 8 skipped |
| `pnpm test:integration -F agent` | 148 passed, 2 skipped, 1 failed, 2 errors |
| 失败与错误归因 | 2 errors：`test_agent_run_integration` 的两项需要零售测试库 `AGENT_RETAIL_TEST_*`（CI 由数据工具准备），本机未建；1 failed：`test_routing_uses_real_postgres_for_classification_and_main_call` 读取 `support/routing/classify-jev.md`，该资产在基线与当前源码中都不存在，与本次改动无关 |
| PromptOps 预览（不带 `--apply`，本机开发库） | `previous_generation: null`，44 个源资产待导入；开发库从未发布过清单，当前 Run 使用随包资产 |

## 第五轮复评修复（2026-11-26）

| 发现 | 修复 | 证据 |
|---|---|---|
| N-12 托管 Run 无可用连接时只声明 `read_tool_result` | `context_runtime/pipeline.py` 新增 `QUERY_TOOLS`，`prepare_input` 无连接时同时移除 `database_query` 与 `read_tool_result`；续跑校验沿用同一 `available`，连接中途撤销时两者一起触发 `context_access_changed` | `test_managed_run_without_sources_drops_read_back_with_database_query`（有连接两者都在，无连接两者都不在） |
| N-13 托管档位的回读可达性无用例约束 | 新增 `resolve_profile` 参数化用例：platform / operations / finance × 五个阶段 × 有无检索；非检索时 query / analyze 放行、其余阶段不放行，且与 `database_query` 同进同出；检索模式不放行 | `test_every_scope_profile_exposes_read_back_only_with_database_query` |
| N-14 替身「全量调用」受每步 4 个上限约束 | `provider_fixture.py` 跳过回读后再按 `RUN_STREAM_LIMITS["toolsPerStep"]` 截断首轮调用；更正 N-11 的证据：此前「恢复通过」只在沙箱关闭时成立 | `[partial]` 用例沙箱开启、关闭均 2 passed |
| N-15 §4 低估升级时的确定性中止 | TECH_DESIGN §4 与 HTML 写明 `journal.py` 的 `tool_catalog_changed` 机制：升级前冻结目录的非检索 Run（含 paused 与等待审批）恢复时确定停住，回滚同理；上线步骤增加「先处理 paused 与等待审批的 Run」 | 文档；机制由 `test_durable_boundaries.py` 既有用例覆盖 |

反向验证：

| 撤掉的修复 | 结果 |
|---|---|
| `pipeline.py` 恢复为只移除 `database_query`（N-12） | 无连接档失败 |
| `assembly.json` 的 finance `base` 去掉 `read_tool_result`（N-13） | `[None-finance]` 档失败 |

两处变异后已从备份恢复，哈希与修改前一致。

验证（同上一节环境；集成测试按 `test:integration` 脚本参数直接用 pytest 运行，加载 `work/sandbox/local.env`，沙箱开启。经根入口 `pnpm test:integration -F agent` 运行时该用例不声明 `python_analysis`，因此全量集成结果不能证明 N-14，证明以直接 pytest、沙箱开启的结果为准；两种入口差异的根因未查明，见第六轮复评 N-17）：

| 检查 | 结果 |
|---|---|
| `pnpm lint -F agent`、`ruff format --check`、`git diff --check`、TECH_DESIGN Prettier | 通过 |
| `pnpm typecheck -F agent` | 0 errors |
| 单元测试（按 `test` 脚本参数直接运行，绕过 Turbo 缓存） | 586 passed, 8 skipped（新增 8 项） |
| 全量集成测试（13 个文件） | 148 passed, 2 skipped, 1 failed, 2 errors；失败与错误同上一节归因（路由资产缺失、零售测试库），`[partial]` 已通过 |
| TECH_DESIGN.html 无头渲染 | 7 张图输出、8 个 SVG，0 语法错误，0 占位符 |

## T9 端到端题卡（2026-11-29）

环境：`pnpm start` 本机四应用；PromptOps 已 `--apply` 发布 generation 1（含 `tools/read_tool_result.json`）；模型 DeepSeek `deepseek-v4-pro`（能力测试通过，启用并开放 Chat）；教学租户 `course` / 工作区 `lab`；普通 PostgreSQL 连接 `127.0.0.1:55432/retail_course`，只读角色 `retail_course_reader`（schema SELECT、默认只读会话，DELETE 被拒）。普通连接不按零售租户限定行，第 8,001 行按三租户合并排序校对。

本机配置调整（仅 `.env`，均为运行策略指纹的一部分，每次修改后停服务、执行 `promptops.sync --apply --reset-runtime-policy` 再启动，提示词未生成新版本）：

| 配置 | 值 | 原因 |
|---|---|---|
| `COMPASS_DATA_ALLOWED_ENDPOINTS` | 追加 `127.0.0.1:55432` | 本机 PostgreSQL 端口不在默认白名单 |
| `COMPASS_ROUTING_FLASH_PROVIDER_ID` | 指向 v4-pro Provider | `jev_with_flash` 无 JEV 时回退 Flash 分类，本机无 Flash 模型，否则 `route_binding_missing` |
| `COMPASS_CONTEXT_RUNTIME_ENABLED` | `false` | 受管 Run 被下述基线缺陷阻塞，题卡改在非受管 Run 执行 |

题卡结果（Run `6a2f72c1`，完成，用时 23 秒）：

| 核对项 | 结果 |
|---|---|
| 实际行数与前五行 | 答复「10,000 行（complete: true）」，前五行与数据库按同序计算一致 |
| 第 8,001 行 | 2023-01-20 / 渠道 3 / SKU 434（region 5、version 1），与数据库一致；第 7,990～8,010 行的排序元组互不相同，该行唯一 |
| 只查询一次 | 执行过程：列连接、查看表结构、`SELECT … LIMIT 10000`（1 次）、`read_tool_result`（1 次）；回读不重跑 SQL |
| 模型可见回执 | 301 字节（≤512）：`returnedRows 10000`、`complete true`、列、`ref tr_dac8a490…`、5 行样本，无原始行 |
| 同一 ref 回读 | `{"ref":"tr_dac8a490…","offset":8000,"limit":1}`，返回 322 字节（≤2,048），`range 8000–8001`、`sourceComplete true` |
| 原件 | `work/runtime/tool-results/<run>/tr_dac8a490….jsonl`：248,568 字节、10,000 行，sha256 与回执登记一致，文件 600、目录 700 |
| 3 行对照（Run `1acf2904`，新会话明确要求执行 SQL） | 模型收到 652 字节原文：3 行完整、`truncated false`、带 `resultId`、无 `ref` |

观察：Web 执行过程的「调用结果」展示基线公开预览（50 行、`truncated true`），与模型可见回执不同；同会话追问「前 3 行」时模型直接用上一轮 5 行样本作答、未调工具，因此 3 行对照改为新会话。

受管 Run 阻塞（基线缺陷，498 未改动相关代码）：受管 Run 中，普通 PostgreSQL 的 `ReadSql` 只登记 `transient` 来源（`database_query/__init__.py` 基线即如此）；调度器在每个顶层步骤后让出（`run_scheduler.accepted_boundary`），续跑重放已接受的模型步骤时 `revalidate` 以 `epoch=None` 复核（`model_step.py`、`journal.py`），`transient` 必然不通过。实测题卡 Run `24ec6e4c` 以 `source_access_denied` 失败；对照 Run `9d34a19e`（只数 `channel` 行数，结果远小于 2 KB，不走落盘路径）同样以 `source_result_expired` 失败，确认与结果大小及本 Feature 无关。

## 与老师第 24 课实现对照（2026-11-29）

结项前按 BRIEF 约定与老师 `lesson-24-checkpoint-20261123`（`588ee4f`）对照。用户授权读取 972 的设计与需求文档及该标签代码，未读第 25 课及以后的实现。对照由独立代理只读完成，阈值、`epoch` 修复与会话清理三条已抽查确认，其余标注为读代码确认或推断。

**范围**：老师第 24 课分三块：① 大工具结果落盘与回读；② JEV 按当前问题选择历史；③ 容量紧张时剪枝、摘要并回填最近完整轮。498 只做第 ① 块，且只接 `database_query`、只支持同 Run 回读，与 BRIEF 的范围取舍一致。

**一致之处**：回执、回读协议与工具描述正文相同；`assembly.json` 改动逐字相同。

**老师更完整之处**：

| 项目 | 老师 | 498 |
|---|---|---|
| 接入面 | `tools/dispatcher.py::_govern` 统一治理所有工具回执（含 MCP、python_analysis、子 Agent） | 只在 `database_query` 生产者内治理 |
| 原件登记与跨 Run | manifest 随回执进 Journal，`runtime/context_results.py` 按会话、租户、来源授权跨 Run 解析，共享卷支持跨 Worker | 进程内 `context.results`，同 Run、单进程 |
| 生命周期 | 删除会话时 `ToolResultStore.remove_session` 清理（`runtime/session_management.py:92`），按会话分目录 | 不做物理清理（D8），失败 Run 留有原件 |
| 回读完整性 | cursor 绑定整份文件 sha256，每次读重算 | cursor 绑定 ref 摘要，读前只核对文件大小 |

**498 更稳之处**（老师侧风险为读代码推断，未运行验证）：

- 保留基线语句、4 秒软期限、32 MiB 上限，完整取数失败回退基线 50 行；老师只执行一条流式语句，慢查询或第 51 行之后出错会整体失败，数据库路径的 `OSError` 未捕获。
- 语义复核指纹按基线有界行计算（D13）；老师的复核路径与原始结果的 `rows / truncated` 可能不一致。
- 大结果回执不带 `resultId`（D11），避免 python_analysis 把样本当全量；老师保留了 `resultId`。
- 阈值严格按课程文档 2,048（`utf8_upper_bound`）；老师代码为 `INLINE_TOKENS = 20_000`（`tools/result_store.py:21`），与其设计文档不一致。

**偏重之处**：数据库流式取数的取消与期限窗口处理（`CANCEL_SLACK_S`、`MIN_STREAM_S`、`Published`）经多轮评审累积，复杂度明显高于老师实现。每项都有真实 PostgreSQL 复现证据，作为练习保留；生产化应改用通用治理加更简单的超时策略。

**受管 Run 基线缺陷**：T9 中阻塞受管 Run 的「重放时 `epoch=None`、`transient` 来源必然复核失败」，老师在第 24 课已修复：标签中 `context_runtime/model_step.py` 改为传 `epoch=journal.epoch`（第 442、449 行），基线为 `journal.epoch if fresh else None`。

**结论**：498 范围内没有必须修改的正确性问题；下一课以老师标签为起点，498 代码不延续，不再调整代码。经验：范围可以定小，设计应贴近通用治理；评审只处理 P0、P1，不在边角反复加防护。

## 结项时的已知缺口

498 于 2026-11-29 结项，以下缺口不再在本 Feature 内处理：

- **零售测试库相关的 2 项集成用例**：需要按 CI 准备 `compass_retail_test_readonly`，本机未执行。
- **CI 的副本恢复与 Web 浏览器验收**：`replica_e2e/runtime_e2e.py` 需要四应用容器部署，Web 浏览器验收复用 `provider_fixture.py`；本机未运行，N-11、N-14 的替身修改需在 CI 上确认。
- **升级时的旧 Run**：本机开发库已 `--apply` 发布 generation 1，发布时无旧 Run。旧非检索 Run 恢复时会因 `tool_catalog_changed` 停住（N-15，机制已有用例覆盖）；`POLICY_DIGEST` 变化对旧受管 Run 的影响（第六轮复评 N-16）未实测。
- **受管 Run 的 Web 端到端**：被上节基线缺陷阻塞，未实测；受管路径的 498 改动（`pipeline.py`、档位过滤）由单元与集成用例覆盖。该缺陷老师第 24 课已修复（见「与老师第 24 课实现对照」），后续课程以老师标签起步时重测。
- **失败 Run 的原件留存**：498 不做物理清理（D8），失败的受管 Run `24ec6e4c` 在原件目录留有一份 `.jsonl`；老师实现按会话删除清理。
- **CI**：练习分支 CI 只挂 `test_production_wheel_excludes_showcases`（`uv build --offline` 退出码 2），`main` 自 2026-11-24 起同样失败，与 498 无关；该失败使 CI 停在 `pnpm check`，构建、部署、副本恢复与浏览器验收未运行。修复另立任务。
- **代码评审**：第七轮复评关闭 N-16、N-17；N-18（P2 文档：§4「仅受管 Run」限定偏窄，模型能力测试与可靠性诊断也经 `current_bodies` 受影响）经负责人决定不修，保持开放。

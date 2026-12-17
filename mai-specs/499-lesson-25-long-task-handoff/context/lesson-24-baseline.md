# 499 起点基线与第 24 课接入点

整理日期：2026-11-29。

## 分支与起点

- 开发分支 `practice/lesson-25`，从 `main` 上的 `dc57135` 切出。
- `dc57135` = 老师 `lesson-24-checkpoint-20261123`（`588ee4f`）+ 学员自己的工程配置（Claude Code 技能、`turbo.json` 的 `agentGuidance: false`、Home 学习打卡 500、`checkpoint.md`、499 草稿），不含老师第 25 课任何提交。
- Agent 代码与老师第 24 课标签只差一处测试格式化（`apps/agent/tests/test_context_optimization_integration.py`）。
- 学员第 24 课练习 498 在 `practice/lesson-24`，代码不延续到本分支；本分支的大结果回读使用老师实现。
- 练习分支不合并进 `main`；完成后与 `lesson-25-checkpoint-20261125` 对照。

## 第 24 课可能的接入点

来源：2026-11-29 498 结项复盘中对老师第 24 课标签的只读对照（经用户授权）。哪些接口会被第 25 课依赖属于推断，开发前需以代码为准。

| 能力 | 位置 |
|---|---|
| 开关与路径 | `settings.py`：`compass_context_optimization_enabled`、`compass_context_results_root` |
| 受管 Run 配置 | `runtime/store.py`：固定写入 `contextRuntime.answerProtocol=2`、`optimizationVersion=1`；开启优化时历史改由 `load_history` 读取 |
| 大结果治理与回读 | `runtime/context_results.py`（`ContextResults.govern / resolve / read`）、`tools/dispatcher.py::_govern`、`tools/builtin/read_tool_result/` |
| 历史与选择 | `context_runtime/history.py`（`TurnGroup`、`load_history`）、`context_runtime/selection.py` |
| 摘要压缩 | `context_runtime/compaction.py`（`SummarySnapshot`、`summarize`）、`context_runtime/optimizer.py`（`ContextOptimizer`） |
| 模型步骤 | `context_runtime/model_step.py`：子 Agent 与 verify 调用跳过优化器；首步复核 |
| 子任务 | `runtime/subagent.py`（`child_tools`）、`tools/builtin/sub_agent/`（`evidence_adapter`） |
| 答案协议 v2 | `runtime/answer_turn.py`、`context_runtime/evidence.py`、`tools/builtin/final_answer` |
| 提示词装配 | `context_runtime/pipeline.py`：按工具声明追加片段 |

## 已知基线状态

- T9 中阻塞受管 Run 的「重放时 `epoch=None`、`transient` 来源必然复核失败」已在老师第 24 课修复：本分支 `context_runtime/model_step.py` 第 442、449 行传 `epoch=journal.epoch`。开发前需在本机重跑对照实验确认。
- 老师第 24 课的大结果阈值代码为 `INLINE_TOKENS = 20_000`（与其设计文档的 2,048 不一致），回执中保留 `resultId`。

## 工具失败兜底分层（技术方案输入）

2026-12-01 负责人确认写入技术方案。来源：本分支只读核对，行号以 `dc57135` 为准。

| 层 | 现有职责 | 位置 |
|---|---|---|
| 工具派发层 | 异常统一转为结构化回执（`rejected` / `error` / `unknown` + `reason_code`）；结果不确定时隔离执行槽位；搜索类工具对同一来源连续两次故障退避，之后返回 `source_blocked`；结果为 `unknown` 时不再发起物理调用 | `tools/dispatcher.py:282-300`、`context_runtime/search_control.py:37`（`TRANSIENT`）、`:140-201` |
| Harness | 只定判定规则：步数、Token、工具预算；`StopPolicy` 的 `consecutive_failures`（3 次）、`no_progress`（5 次）、`repeated_query`（同一查询 2 次）；模型调用逻辑重试 `LogicalPolicy(max_attempts=2)` | `harness/autonomy.py:228-246`、`harness/executor.py:377` |
| Runtime | 持有计数状态并随 checkpoint 持久化，恢复或跨实例接管后接着算；仲裁终态与原因码 | `runtime/session.py:34`（`RuntimeSession.stop`）、`checkpoint_state()`、`runtime/control.py` |

技术方案须遵守的分工：

1. **单次调用的瞬时错误**由工具适配层或 dispatcher 按可重试码处理；能否重发由工具的幂等性决定，Harness 与 Runtime 不替工具重发。
2. **同一 Run 内的重复失败**：失败回执回填给模型换路；阈值判定在 Harness（`StopPolicy`），计数状态在 `RuntimeSession`，须进入 checkpoint，不能只存内存。
3. **跨 Run 的熔断**（PRD FR-03、FR-04、AC-02：连续 3 轮无进展或失败转 `blocked`）只能在 Runtime 的 Goal 循环结算时判定；失败写入账本 `failure` 条目，下一轮锚点可见，避免重试同一失败查询（FR-06、FR-08）。

**已知缺口**：本分支 `StopPolicy` 只有定义与实例化，`src/` 与 `tests/` 中均无 `record()`、`require_query()`、`start_query()` 调用点，Run 内 `consecutive_failures` 与 `repeated_query` 实际未生效，目前只有搜索工具的 `source_blocked` 起作用。技术方案须明确二选一：接入 `StopPolicy`（在工具结果回填处调用并纳入 checkpoint），或说明 Run 内不熔断、只依赖 Goal 循环的跨 Run 熔断与账本复用；不能假设底座已兜住。

## 本机环境前提

- 499 需在受管模式下验证，且 `goal` 工具要求调度 / 分布式模式与受控自主。本机 `.env` 当前为 498 T9 的临时配置：`COMPASS_CONTEXT_RUNTIME_ENABLED=false`、`COMPASS_CONTROLLED_AUTONOMY_ENABLED=false`，开发前需调整。
- 老师第 24 课的原件目录配置名为 `COMPASS_CONTEXT_RESULTS_ROOT`，另有 `COMPASS_CONTEXT_OPTIMIZATION_ENABLED`；498 的 `COMPASS_TOOL_RESULT_DIR` 在本分支无效。
- 以上配置均属运行策略指纹，修改后须停服、执行 `promptops.sync --apply --reset-runtime-policy` 再启动。

## 来自 498 的经验

- 范围可以定小，设计应贴近老师的通用做法（如 dispatcher 层统一治理），避免只在单个生产者内实现。
- 评审只处理 P0、P1；只剩 P2 时不再开新一轮，不在边角反复叠加防护。

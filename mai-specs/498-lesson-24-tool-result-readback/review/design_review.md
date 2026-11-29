# 498 技术方案评审

> 返回 [BRIEF](../BRIEF.md)。评审对象：[技术方案](../design/TECH_DESIGN.md)、[代码设计附录](../design/CODE_DESIGN.md)；需求源：[PRD](../spec/PRD.md)（2026-11-24 同步 D9、D10 后的版本）；代码基线：`practice/lesson-24` @ `0db593d`。评审由独立的架构评审代理只读完成，主会话对 P0 与关键 P1 做了代码复核。全程没有运行测试。

## 结论：需要修改

方案主干可行：治理点放在生产者内部，manifest 复用 `save_private`，同 Run 走本地映射、跨 Run 走 manifest + `allows`，检索模式保持基线。

有两个 P0 会让本地环境下的 AC-03、AC-04、AC-06、AC-12 不成立：
- **P0-1** 属于范围问题，需要负责人决定。
- **P0-2** 属于设计错误，可以直接修正。

5 个 P1 都有明确的修正方式，修正后复评。

## P0（阻断）

### P0-1 跨 Run 回读在阶段 1 范围内走不通

- **性质**：已证实，需负责人决策。
- **ref 到不了下一个 Run。**
  - 新 Run 只继承往轮问答文本：`runtime/store.py:534-573` 只组装 `AnalysisHistoryTurn(question, answer)`，`harness/context.py:22-50` 只把这两段放进消息。上一 Run 的 tool 消息和回执里的 ref 都不会进入新 Run。
  - 课程方案把「内部读取闭合执行历史，保留原件」列在改动清单**第 2 步**（`context_runtime/history.py` 新增，课程方案第 37 行、第 711 行），不在阶段 1。
- **本地数据只能产生 transient 来源。**
  - 主会话核实：本地 `retail_course` 库只有 `public`、`retail_course` 两个 schema，没有 `core`。`.env` 的 `COMPASS_SEMANTIC_WORKSPACES` 为空。
  - 所以 `retail_projection`（`data_connections/retail_access_refs.py:38-58`）不会生成 retail 见证，`remember_open` 也不会转成 `semantic_open`（`semantic/service.py:581-582`）。
  - 结果有两个：
    - 跨 Run 回读按 FR-06 必然被拒。
    - `store.py:563-565` 调用 `allows` 时不带 epoch，transient 被判失败，上一轮问答会整轮从历史中丢掉。这是基线就有的行为。
- **影响**：AC-06、AC-12 的追问步骤和成功指标在当前环境与范围下无法通过。
- **可选处理**（交负责人选择）：
  - **A**：本练习只验收同 Run 回读。AC-06 与 AC-12 的追问改为在同一个 Run 内完成，例如「取一万行，给出前五行和第 8,001 行」。跨 Run 回读与 ref 继承随阶段 2 的历史读取一起做。与课程方案的分步一致，改动最小。
  - **B**：本次补齐跨 Run，需要同时做两件事：
    - 在 Agent 内部给新 Run 注入本会话已授权原件的简表，这会改动 Context 装配。
    - 为普通 PostgreSQL 查询新增持久来源依据，比如按连接、版本、角色、表和列权限复核。这会改变授权语义，也会改变历史继承行为。
    - 范围明显扩大，需要修订 PRD。
  - **C**：保持 PRD 不变，只把端到端环境换成可产生持久见证的数据。做法是用 data-seed 发布 `core` 零售库，或开启语义注册。这仍然解决不了「ref 到不了下一个 Run」，必须与 A 或 B 之一合用。

### P0-2 分布式运行时下，重放会让 manifest 登记冲突，导致 Run 失败

- **性质**：依据代码推演，未实测。
- **证据链**：
  - 默认以 `distributed=True` 启动（`main.py:62`）。
  - 根步骤提交后，`BoundaryYield` 让新的 `ExecutionJournal` 从头重放本轮（`runtime/run_consumer.py:80-90`），handler 会再执行一遍。
  - CODE_DESIGN §3 给 transient 补 `capturedAt=now()`，每次重放写入的值都不同。
  - `save_private` 遇到同键不同值时抛 `delivery_conflict`（`context_runtime/source_access.py:335-341`）。
  - 该异常经 dispatcher 变成 `unconfirmed`，由 `tool_bindings.py:433-434` 抛出 `ResourceUnconfirmed`。
- **修正**：
  - manifest 只保存确定性内容，transient 直接存 `{"kind":"transient"}`，删除 `normalize` 和 `stamp_transient`。
  - 增加一条 `distributed=True` 下大结果跨边界重放的回归用例。

## P1（重要）

| 编号 | 问题 | 证据 | 修正 |
|---|---|---|---|
| P1-1 | 写盘故障没有降级，小结果也会失败 | CODE_DESIGN §2 的 `writer.open` 在 try 之外，`OSError` 被重新抛出；容器工作目录 `/app/apps/agent` 对 `USER compass` 不可写（`deploy/containers/agent.Dockerfile:9-23`） | 懒打开：观察字节超过 2,048 后才创建文件，并补写已缓冲的前缀；打开、写入、发布阶段的 `OSError` 一律转成 `store_error`；AC-08 故障注入要覆盖 mkdir/open 失败和写到一半失败 |
| P1-2 | `context.sources` 共用命名空间：`python_analysis` 可能拿到 manifest，`resultId` 指向 50 行有界数据却与 `returnedRows=10000` 并列 | `python_analysis/__init__.py:20`、`sandbox/client.py:142-148` | manifest 改存独立的 Run 级映射；大结果回执中的 `resultId` 是否保留、怎样标注，交负责人决定（涉及 BR-09）；增加「ref 传给 python_analysis 被拒」用例 |
| P1-3 | 小结果路径返回超过 50 行的全部行，与基线 `rows/truncated` 不同，语义注册开启时 `verify_open` 指纹比对失败 | `semantic/service.py:564-567,600,647-659` | 立不变量：`DatabaseResult.rows/truncated` 永远与基线逐字节一致；模型可见的原文行放进单独字段 |
| P1-4 | 兼容性判断错误：改 `assembly.json` 会改变 `POLICY_DIGEST`；已固定的清单缺 `read_tool_result.json` 会抛 `missing_prompt`，不会回退随包资产 | `context_runtime/profiles.py:20-48`、`promptops/reader.py:106-113`、`runtime/durable_service.py:623` | 改正 §4；在 T7/T9 写明上线顺序（停服 → PromptOps 同步发布 → 启动 → 验证），具体命令在实现时核实 |
| P1-5 | 静态工具已经 16 个，再与个人 MCP 合并后受「不超过 16 个」约束；方案说的自动让位只覆盖 workflow | `tools/catalog.py:23-40`、`tools/loader.py:74`、`tools/registry.py:91-98` | 把最大能力组合枚举前移到 T5 之前；超限时的取舍交负责人决定 |

## P2（建议）

1. `raw_bytes` 的计量多算约 3 字节，也没包含 `remember_open` 追加的字段。应在最终模型可见 payload 上精确计量，否则 AC-02 的边界可能判反。
2. `ref` 和 `result_id` 统一在 `recorded` 的操作内部生成，避免并行调用时计数路径不确定。
3. cursor 解析的全部异常都映射为 `invalid_position`，并校验位置上下界。
4. 连接级 `statement_timeout=5000`（`data_connections/transport.py:44-48`）可能先于 32 MiB 上限触发。建议在循环里加软期限，到期标 `complete=false`，并在循环内检查 `require_running`。
5. 原件明文落盘：目录设为 0700、文件设为 0600。
6. 用户清空上下文后旧 ref 仍可回读：是否按 `context_start_ordinal` 过滤，交负责人决定。这一条只在选择 P0-1 的 B 时有意义。
7. 引用笔误：`RunJournal.call` 应为 `ExecutionJournal.call`；`semantic/service.py:621` 是 import 行，复核调用在 `:655`。

## 可删减与保持

- **删减**：transient 的 epoch、`capturedAt` 写入和 `stamp_transient`；小结果的预建临时文件；`tool.finished.rowCount` 改为 `returnedRows`（不服务任何 AC，保持基线含义）。
- **保持**：可重复读快照（D6）、32 MiB 上限（D7）、片段 cursor、同 Run 本地解析路径。

## 未核实

- P0-2 的重放链路没有实际运行。
- 本地教学工作区的数据连接是否配置了 `retail_tenant_id`（连接尚未在 Web 配置）。
- 是否存在已用满 16 个工具的真实配置。
- PromptOps 同步发布的确切命令。
- 32 MiB 流式读取的实际耗时。

## 复评（2026-11-26）

> 对象：2026-11-26 修订稿；需求源：PRD 2026-11-26 版（P0-1 选 A、P1-2 大结果不带 `resultId`、P1-5 接受空位少 1 个）。复评由独立架构评审代理只读完成，主会话复核了新 P1-1、P1-2 的代码证据。全程没有运行测试。

### 结论：有条件通过

条件是新 P1-3 由负责人选定方案，并写入方案。新 P1-1、P1-2 和 P2 已由方案作者修正，在 T3、T4 用例中验证，不再做完整复评。

**条件落实（2026-11-26）**：负责人对新 P1-3 选 B，并要求所有模式都这样做。方案 D13 已改为：所有模式都原样执行基线语句，有界行、`truncated` 与见证直接来自它；有 writer 时，再在同一快照内流式完整取数。`BaselineRows` 的复刻逻辑已删除。条件已满足，方案可进入实施。

**已核实的关键假设**：
- InProcess 只读工具不在 dispatcher 层记录（`tools/dispatcher.py:353-357`），重放时 handler 会重新执行。
- `recorded` 提交后才可能抛出 BoundaryYield（`runtime/journal.py:1019-1033`），重放时 `database_query` 一定先于 `read_tool_result` 重填 `results`。
- `RunTools` 在 `freeze` 时组装（`runtime/tool_bindings.py:149`），每次重放都是新对象。
- `TypeAdapter(result_type)`（`journal.py:932`）能编解码嵌套 frozen dataclass，新字段有默认值，旧记录可解码。

### 首评项处理情况

| 项 | 状态 | 依据 |
|---|---|---|
| P0-1 | 已按用户决定处理 | 只验收同 Run，跨 Run 列入 PRD §7 推迟项 |
| P0-2 | 已解决 | 去掉 PG manifest，重放只重写进程内映射 |
| P1-1 | 已解决 | 懒打开；打开、写入、发布阶段的 `OSError` 都转为 `store_error` |
| P1-2 | 已解决 | 独立 `results` 映射；大结果不带 `resultId`（D11） |
| P1-3 | 部分解决 | 已引入 `raw_rows`，但语义注册模式仍有缺口，见新 P1-3；小结果 `sources` 的写法已统一为 `raw_rows` payload |
| P1-4 | 已解决 | §4 已改正并写明上线顺序；旧 Run 的恢复行为仍待实现时核实 |
| P1-5 | 不再适用 | 用户已接受（D12），T6 保留枚举测试 |
| P2-1～P2-3、P2-5、P2-7 | 已解决 | 精确计量含 `reserve`；ID 在 `recorded` 内生成；cursor 异常统一映射；0700 / 0600；引用笔误已改 |
| P2-4 | 已解决 | 软期限与 `require_running`，流式收尾按新 P1-1 修正 |
| P2-6 | 不再适用 | 跨 Run 已推迟 |

### 新发现

| 编号 | 问题 | 证据 | 处理 |
|---|---|---|---|
| P1-1 | `async with cursor.stream(...)` 会抛 TypeError；改成普通 `async for` 后中途 break，生成器挂起时持有 `conn.lock`，回滚拿不到锁，清理变成 `unconfirmed` | `psycopg/cursor_async.py:150-198`、`data_connections/transport.py:141-147,194-195` | **已修正**：改用 `contextlib.aclosing`；AC-09 与停止路径断言清理已确认 |
| P1-2 | 子 Agent 用 `replace(context, ..., sources={})` 构造上下文，新增的 `results` 会按引用沿用父 Run 映射 | `runtime/subagent.py:260-268` | **已修正**：补 `results={}`，列入 T4 并补用例 |
| P1-3 | 语义注册开启时，完整取数 SQL 不带 LIMIT，`verify_open` 用基线 `LIMIT 51` SQL 重算指纹；查询没有全序时，两条 SQL 的前 50 行可能不同，`semantic_open` 复核失败，后续步骤 `database_access_denied` | `semantic/service.py:605,656-659`、`database_query/__init__.py:327-330`、`source_access.py:152-161`；推断，未在 PostgreSQL 实测 | **已处理**：负责人选 B，并扩展到所有模式（D13）。A 会让注册模式下的问题仍未解决，已否决 |
| P2-1 | `preview` 未节选就进 Journal | CODE_DESIGN §2 | **已修正**：入 Journal 前先 `excerpt` |
| P2-2 | 超过 50 行的小结果，`rowCount` 与模型看到的行数不同 | TECH §2.3.2 | **已写明**为已知差异 |
| P2-3 | AC-07「来源失效」是 Run 级 403 失败，不是工具状态；本地需注入非当前 epoch 才能触发 | `source_access.py:292-297` | **已写明**于 TECH §2.1.2 与 CODE_DESIGN §5 |

可删减项 `returned_rows` / `returned_complete` 已合并为 `Returned`。

### 未核验
- `POLICY_DIGEST` 变化后旧 Run 的恢复行为。
- `revalidate` 内 `current()` 不可用时抛出的异常类型（方案只捕获 `ModelError`）。
- 一万行流式读取的实际耗时。
- PromptOps 发布命令。
- 基线语句与完整取数两条查询的实际耗时叠加。

## 处理记录

| 日期 | 事项 | 状态 |
|---|---|---|
| 2026-11-25 | 首次评审 | 需要修改；待负责人决定 P0-1，待方案作者修订 P0-2、P1 |
| 2026-11-26 | 用户决定 P0-1 选 A、P1-2 不带 `resultId`、P1-5 接受；方案修订 | 已完成 |
| 2026-11-26 | 复评 | 有条件通过；新 P1-1、P1-2、P2 已修正；新 P1-3 待负责人选择 |
| 2026-11-26 | 负责人选择新 P1-3 方案 B，并扩展到所有模式；D13 已修订 | 条件满足，可进入实施 |

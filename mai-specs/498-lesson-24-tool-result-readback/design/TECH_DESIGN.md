# 498 大工具结果落盘与按需回读 技术方案

> Feature：[498](../BRIEF.md) | 有效需求来源：[PRD](../spec/PRD.md)（AC-01～AC-12，2026-11-26 版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`practice/lesson-24` @ `0db593d`（课程代码等于 `lesson-23-checkpoint-20261122`） | 状态：修订稿，待复评（首评意见见[方案评审](../review/design_review.md)）

> Compass 项目规则：[数据所有权与 SQL 迁移管理规范](../../../docs/database-migrations.md)。本次不涉及数据库变化。

## 需求依据与验收

需求与 AC 以 [PRD](../spec/PRD.md) 为唯一维护源，本文只引用编号。范围是 FR-01～FR-08、FR-C01、FR-C02，验收是 AC-01～AC-12。课程对照材料是 Home 发布的[第 24 课技术方案](../../../apps/home/public/resources/lessons/24/technical-design.md)中「工具结果治理与渐进加载」「回读工具说明全文」「数据库工具说明全文」三节。按用户决定，本方案不读取 Feature 972 和 `lesson-24-checkpoint-20261123` 的代码。

## 1. 方案概述

### 1.1 设计目标和设计原则

**用户路径**：用户在普通 Chat 中用一个请求要求取一万行渠道日报、展示前五行，并给出第 8,001 行。`database_query` 把这次查询的全部行保存为原件，模型只收到不超过 512 字节的回执。随后模型在**同一个 Run** 内调用 `read_tool_result(ref, offset=8000, limit=1)`，直接从原件读出这一行，不重新查库（AC-03、AC-04、AC-06、AC-12）。

**必做**：
- 只读 SQL 走完整取数与落盘。
- 回执由程序生成。
- 新增通用回读工具，在产生结果的 Run 内回读。
- 每次回读复核授权。
- 写入与读取故障可辨认，且不影响查询本身。
- 更新提示词资产。

**不做**：见 PRD §7。其中跨 Run 回读、检索模式下的治理和文本格式回读都是推迟项，各自写有退出条件。

**硬约束**：
- 不改数据库表与迁移（NFR-01）。
- 公开 HTTP / SSE 契约形状不变。
- 计量使用 `utf8_upper_bound`：序列化后的 UTF-8 字节数视为 token 上界（BR-02）。阈值 2,048、回执 512、页大小 2,048 均按**最终模型可见 payload** 的字节数比较。
- 生产 Runtime 不出现题卡专属分支（BR-10）。

**复用的现有能力**：

| 现有能力 | 位置 | 本次用途 |
|---|---|---|
| Journal 记录与回放 | `execution_context.recorded` → `ExecutionJournal.call` | 落盘写在 `recorded` 的操作内部，ref 与文件元数据随结果一起记录。重放和 Worker 接管时直接拿到已记录结果，不重跑查询（BR-05） |
| Run 内工具状态 | `RunTools`（`tools/loader.py:26`）→ `ToolExecutionContext`（`runtime/tool_bindings.py:366`） | 新增与 `sources` 并列的 `results` 映射，同 Run 回读查这个表；重放时由 handler 重新填充 |
| 步骤级来源授权复核 | `source_access.require_run_sources`（`runtime/tool_bindings.py:270-283`） | 每次工具分派前复核本 Run 已记录的全部来源，回读步骤同样受它约束 |
| 连接授权复核 | `database_query` handler 的 `revalidate`（`handler.py:118`） | 回读时复核原查询所用连接仍在当前授权内，与 `python_analysis` 的 `sandbox_source_stale` 同一做法 |
| 只读事务与连接校验 | `data_connections/transport.read_database` | 完整取数仍在既有只读事务和身份校验之内 |

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph DQ["database_query（修改）"]
    L["query_database_live<br/>op=query 且有 writer 时完整取数"] --> S["TableSink<br/>先缓冲；观察字节超阈值才建文件"]
    S --> D{"最终观察 ≤ 2,048 字节？"}
    D -->|是| RAW["不建文件<br/>raw_rows 携带全部行"]
    D -->|否| PUB["校验 → 原子发布<br/>DatabaseResult 携带 stored"]
    S -. 写盘失败 .-> ERR["store_error<br/>查询结果照常返回"]
  end
  REC["recorded（Journal）<br/>只记录有界行、raw_rows 与 stored 元数据"]
  RAW --> REC
  PUB --> REC
  ERR --> REC
  REC --> H["handler：大结果写入 context.results[ref]<br/>小结果照旧写入 context.sources[resultId]"]
  H --> P["模型可见 payload<br/>小结果：原文；大结果：≤512 字节回执"]
  P --> TB["tool_bindings.record_tool_result<br/>（不改）"]
  TB --> M["主模型"]
  M -->|需要细节| R["read_tool_result（新增）"]
  R --> RES["context.results[ref]<br/>不在本 Run → result_unavailable"]
  RES --> AU["revalidate 复核连接授权<br/>（步骤级 require_run_sources 已复核来源）"]
  AU --> PG["read_page 读一页 ≤ 2,048 字节"]
  PG --> TB
  PUB -. 文件 .-> FS[("Agent 私有目录 0700<br/>work/runtime/tool-results/&lt;run&gt;/&lt;ref&gt;.jsonl 0600")]
  PG -. 读 .-> FS
```

| 部分 | 类型 | 文件 |
|---|---|---|
| 结果存储与回执 | 新增 | `tools/result_store.py` |
| 回读工具 | 新增 | `tools/builtin/read_tool_result/__init__.py` |
| 数据库工具 | 修改 | `tools/builtin/database_query/__init__.py`、`handler.py` |
| Run 内结果映射 | 修改 | `tools/contracts.py`（`ToolExecutionContext.results`）、`tools/loader.py`（`RunTools.results`）、`runtime/tool_bindings.py`（传入映射） |
| 只读事务快照 | 修改 | `data_connections/transport.py`（`read_database` 增加可选参数） |
| 目录与可达性 | 修改 | `tools/catalog.py`、`context_runtime/assembly.json`、`data_connections/tools.py` |
| 配置 | 修改 | `settings.py`、`.env.example` |
| 提示词 | 新增 / 修改 | `prompts/tools/read_tool_result.json`、`prompts/tools/database_query.json`、`prompts/shared/tool-guidance.json` |

治理点放在**工具生产者内部**。课程方案说的「工具产出与模型可见 tool 消息之间」，落到代码上就是 `database_query` 把结果交给 Journal 与 dispatcher 之前。原因有两个，都是代码事实：

1. `recorded` 会把工具返回值完整写入 Journal。一万行如果先返回再治理，Journal 会存下全部行，接管时还要整份解码。
2. dispatcher 的 `bounded_payload` 会以 `result_limit` 拒绝超过 64 KiB 的 payload（`tools/registry.py:84`），大结果到不了 `tool_bindings`。

判定、写文件、生成回执集中在 `tools/result_store.py`。后续 MCP、子 Agent 回报接入时调用同一组函数即可，不必改 `tool_bindings`。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| D1 治理点位置 | 放在生产者内部，即 `recorded` 与 `bounded_payload` 之前，理由见 §1.2 | 备选：在 `tool_bindings` 统一治理。这会让 Journal 存全量结果，并被 64 KiB 上限拒绝。代价是每个生产者各自调用一次 `result_store` | 首评认可 | §2.3.2 |
| D2 原件登记 | 只用 Run 内映射 `context.results`，不写 PG。ref、文件大小与摘要随 `DatabaseResult` 记入 Journal，重放时 handler 重新填充映射 | 首版用 `save_private` 登记 manifest，是为跨 Run 查找；跨 Run 推迟后不再需要，也一并消除了首评 P0-2 的重放冲突与 ordinal 锁。备选：沿用 `context.sources`，会与 `python_analysis` 共用命名空间（首评 P1-2） | 修订，待复评 | §2.1.1 |
| D3 ref 格式与生成 | `tr_<32 位 hex>`，在 `recorded` 的操作内部用 `execution_context.uuid4` 生成，重放与并行调用下都确定 | 不含 Run ID 和路径；文件路径由当前 Run ID 与 ref 拼出 | 修订，待复评 | §2.1.3 |
| D4 回执预算 | 严格不超过 512 字节，按状态、行数、完整性、列、ref、样本行的顺序装入，样本单元格截到 32 字符 | 15 列的 `channel_product_daily` 实际只能装 0～1 行样本，AC-12 的「前五行」要再回读一页 | **需用户知悉**：这是 `utf8_upper_bound` 的直接结果，不放宽 | §2.1.3 |
| D5 回读页大小 | 单页序列化结果不超过 2,048 字节，即原文阈值；`limit` 最大 200 | 回读结果不会再被治理，也不会被 64 KiB 拒绝。宽表每页约 8～10 行 | 首评认可 | §2.3.3 |
| D6 一致快照 | `op=query` 且有 writer 时以 `REPEATABLE READ READ ONLY` 开启事务，基线语句（有界行 + retail 见证）与随后的完整取数共用同一快照，两者看到的数据一致 | 只影响走完整取数的调用；基线与复核路径不变 | 首评认可 | §2.3.2 |
| D7 工程保护上限 | 单个原件不超过 32 MiB。取数预算为 4 秒，从 `query_database_live` 开始计时，连接、基线语句与完整取数共用；完整取数前以剩余毫秒数执行 `SET LOCAL statement_timeout`，剩余不足 0.1 秒则跳过完整取数。任一上限触发都停止读取并标 `complete=false`（AC-09）；提前停止且取到的行数不多于基线有界行时，丢弃原件，返回基线结果。只有自身期限到达（误差 0.05 秒）时的 `QueryCanceled` 算部分结果；更早的取消来自停止、外层超时或服务端，丢弃原件并返回基线。发布前再检查一次 `require_running`；调用方未拿到结果（停止、超时或清理未确认）时，删除本次已发布的原件 | 方案未给数值。按 RES-06，一万行约 2～3 MiB。代码评审 P1-1：先跑基线再完整取数时，若完整取数单独计时，慢查询会降级到 1 行或撞上 8 秒工具超时 | 修订（代码评审 P1-1、N-4、N-5，2026-11-26） | §2.2 |
| D8 物理清理 | 本次不做物理删除。ref 只在所属 Run 内可解析，Run 之外立即不可读（BR-08） | 磁盘随使用增长。触发条件：上 Compose 共享卷、跨 Run 回读接入，或本地目录超过 1 GiB 时补回收任务 | 修订，待复评 | §3 |
| D9 检索模式与无回读调用方 | `search_snapshot` 开启的 Run 保持基线行为：不传 writer、不落盘，`read_tool_result` 不进入检索清单。本次调用的可见工具不含 `read_tool_result` 时同样不传 writer，子 Agent 与工作流子任务（`CHILD_TOOLS` 只有 `database_query`）保持基线 50 行（代码评审 P1-2，2026-11-26 用户确认，推迟项见 PRD §7） | 检索验证（`search_verification.py:82`）对 `columns/rows/truncated` 做摘要比对 | 2026-11-24 用户已确认 | §2.3.4 |
| D10 文本格式 | 原件格式固定为 `table`；文本按字符读取推迟到第一个文本生产者（MCP）接入时 | 当前没有任何 AC 依赖文本 | 2026-11-24 用户已确认 | §2.1.1 |
| D11 大结果不带 `resultId` | 大结果回执不含 `resultId`，也不写 `context.sources`；小结果照旧 | 与课程回执示例一致，避免模型把沙箱里的 50 行样本当成全量计算。代价：大结果暂不能交给 `python_analysis` | 2026-11-26 用户已确认（PRD BR-09） | §2.1.3 |
| D12 工具数量上限 | 不改装配逻辑。`read_tool_result` 与 `database_query` 共用启用条件，非检索模式最多 13 个静态工具（上限 16），workflow 无空位时自动让出 | 代价：未开定时任务、个人 MCP 正好填满余量的配置会多出 1 个而报 `tool_catalog_limit`。备选：让 MCP 在非定时 Run 也按余量裁剪，改动现有装配行为 | 2026-11-26 用户已确认 | §4 |
| D13 有界行取自原样执行的基线语句 | 所有模式下，基线语句（`LIMIT 51` 预览 + retail 见证，`__init__.py:327-340`）都原样执行，`rows/truncated/source_ref` 直接来自它；有 writer 时，再在同一快照内流式完整取数，结果放进 `raw_rows` 或原件 | 语义复核 `verify_open`（`semantic/service.py:655`）用同一条基线 SQL 重算指纹，两边是同一语句，没有执行计划差异（首评 P1-3、复评 P1-3）。代价：每次 `op=query` 多一条最多 51 行的查询。备选：从完整取数中复刻基线截断，对无全序查询无法保证一致；只在注册模式下保持基线，则该模式下问题仍未解决 | 2026-11-26 用户已确认 | §2.3.2 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

**不涉及数据库变化。** owner 仍是 `agent/main`，不新增表、列和迁移，也不新增 `agent_message` 行。

**原件文件**：`{COMPASS_TOOL_RESULT_DIR}/{run_id}/{ref}.jsonl`，UTF-8 编码，每行是一条记录的 JSON 数组，值与 `columns` 一一对应。值的解码规则沿用基线 `_json_value`：浮点以字符串保留精度，JSON 对象保留重复键。目录权限 0700，文件权限 0600。

**`StoredResult`**（随 `DatabaseResult` 进入 Journal，不含数据行）：

| 字段 | 含义 |
|---|---|
| `ref` | `tr_<hex>` |
| `columns` | 列顺序 |
| `rows` | 实际保存的行数，即回执的 `returnedRows` |
| `complete` | 原查询是否完整；触发 32 MiB 或软期限时为 false，回读页中称 `sourceComplete` |
| `bytes` / `sha256` | 发布后文件的大小与摘要 |

**`DatabaseResult` 新增字段**（默认值都为空，旧 Journal 记录按默认值解码）：`raw_rows`（小结果的全部行）、`stored`、`preview`（前 5 行，入 Journal 前已按单元格节选）、`returned`（大结果的行数与完整性，写盘失败时也有值）与 `store_error`。基线字段 `rows`、`truncated` 的含义不变（D13）。

**`ResultHandle`**（只在进程内存中，不进 Journal）：`stored`、`run_id`、`owner`、`revalidate`。handler 每次执行（包括重放）都会写入 `context.results[ref]`。

#### 2.1.2 数据流设计

**大结果主链路**：
1. handler 在非检索模式、且本次可见工具含 `read_tool_result` 时构造 writer，并算出 `reserve`，即 handler 之后会追加到原文 payload 的字节数：语义注册开启时为 `calculation_mode` 与 `semantic_result_ref` 两个定长字段，否则为 0。
2. `query_database` 进入 `recorded`，操作内部用 `execution_context.uuid4` 生成 `result_id` 与 `ref`。
3. `query_database_live` 在 `REPEATABLE READ` 只读事务中执行：
   - 先原样执行基线语句，得到有界行、`truncated` 与 retail 见证（D13）。
   - 再用 `cursor.stream` 对同一 SQL 逐行完整取数，每行交给 `TableSink`。
   - `TableSink` 精确累计原文 payload 的字节数，即基线 `observation()` 的序列化长度加上 `reserve`。不超过 2,048 时只在内存缓冲；一旦超过，就创建临时文件，补写已缓冲的行，之后逐行追加。
   - 完整取数前以剩余预算执行 `SET LOCAL statement_timeout`；循环内每行检查 `require_running`、32 MiB 上限与剩余预算（D7）。
   - 发布前再检查 `require_running`。读取在 `read_database` 中以 shield 任务运行，调用方被停止或超时后它仍可能发布；`query_database_live` 记录已发布路径，`read_database` 抛出任何异常时删除，之后才发布的文件也立即删除。
4. 结束时按累计字节数分两种情况：
   - 不超过 2,048：不建文件，`raw_rows` 返回全部行（AC-01、AC-02）。
   - 超过 2,048：`fsync` 后用 `os.replace` 发布文件，返回携带 `stored` 的 `DatabaseResult`。
5. `recorded` 把 `DatabaseResult` 记入 Journal。它只含有界行、`raw_rows`（不超过 2,048 字节）和 `stored` 元数据，不含一万行。
6. handler 写入 `context.results[ref]`，再构造回执。`recorded` 已提交，满足 BR-05「登记后可见」。

**重放与接管**：`recorded` 直接返回已记录的结果，文件已在磁盘上；handler 重新写入 Run 内映射。整个过程不写 PG，也就不存在登记冲突（AC-06）。本次只验收单进程，原件目录不跨实例共享（NFR-02）。另一实例接管后，回读会返回 `result_read_failed`。

**失败路径**：

| 场景 | 处理 | AC |
|---|---|---|
| 建目录、打开、写入、`fsync` 或发布时出现 `OSError` | 删掉临时文件，停止写盘，继续计数到结束或上限；返回 `store_error="result_store_unavailable"`。回执 `ref: null`，带 `note: "完整结果暂不可读"`，工具状态仍为 ok；小结果不受影响 | AC-08 |
| 基线语句超时 / 失败 | 与基线相同，返回错误码；不进入完整取数 | AC-10 |
| 基线成功后完整取数出错（如第 51 行之后除零、类型转换失败） | 丢弃原件，返回基线结果；只记录异常类型的 `database_query.full_stream_failed` 日志，不记 SQL 或数据。连接断开时同样丢弃原件，但 `read_database` 的清理报告未确认，调用以 `ResourceUnconfirmed` 结束（代码评审 N-7） | AC-10 |
| 达到 32 MiB、取数预算或 `statement_timeout` | 停止读取并关闭游标，`complete=false`，已写部分正常发布；取到的行数不多于基线有界行时丢弃原件，返回基线结果 | AC-09、AC-10 |
| 自身期限前收到 `QueryCanceled`（用户停止、外层超时或服务端取消） | 丢弃原件，返回基线结果；停止或超时时调用方本就丢弃返回值 | AC-10 |
| 停止或 Run 期限与自身期限同时到达 | 发布前的 `require_running` 抛出 `StopRequested`，不发布；`read_database` 已经抛出时删除已发布原件 | AC-09 |

**回读链路**：
1. `read_tool_result` 校验参数。cursor 与 offset/limit 互斥，违反时返回 `invalid_position`。
2. 在 `context.results` 中查 ref，查不到返回 `result_unavailable`。其他 Run、会话、用户的 ref 以及伪造的 ref 都会落到这里（AC-07）。查到后再核对 owner 与 run_id。
3. 调用 `revalidate`：连接授权已撤销返回 `result_access_expired`，授权服务不可用返回 `source_authorization_unavailable`。本 Run 来源授权的失效，由分派前的 `require_run_sources` 以 403 让整个 Run 失败，与其他工具一致，不是回读工具的返回状态。
4. 在 `recorded("tool", "read_tool_result:<call_id>")` 内读页：先解析 offset 或 cursor 得到起始位置，再核对文件大小与 `stored.bytes` 一致，然后顺序读取，直到页预算或 limit 用完。重放时直接返回已记录的页。

#### 2.1.3 接口设计

**`database_query` 回执**（模型可见，大结果，≤ 512 字节）：

```json
{"status":"ok","returnedRows":10000,"complete":true,"columns":["tenant_id","report_date","..."],"ref":"tr_7f2a…","preview":[["101","2025-11-01","…"]]}
```

- 字段装入顺序：`status`、`returnedRows`、`complete`、`columns`、`ref`；语义注册开启时再加 `calculation_mode` 与 `semantic_result_ref`；最后逐行加 `preview`，直到预算用完。
- 不含 `resultId`（D11）。
- 单元格超过 32 字符时截断，并改为 `{"excerpt": "前 32 字符…", "chars": 原长度}`。这是 FR-03「标明节选」的具体形式。
- 写入失败时 `ref` 为 null，另加 `"note":"完整结果暂不可读"`。
- 宽表：列名超过 256 字节时只保留能装下的前若干列名，紧随其后加 `columnCount`（总列数）。`preview` 行仍是全宽数组，后续列名需要按所需列重新查询（代码评审 P2-2、N-3）。
- 小结果的结构与基线 `observation()` 相同：`status/columns/rows/truncated/resultId`，只是 `rows` 取自 `raw_rows`，`truncated=false`。

**`read_tool_result`**：
- 入参：`ref`（`^tr_[0-9a-f]{32}$`）、`offset`（≥0）、`limit`（1～200）、`cursor`（≤256 字符）。
- 出参：

```json
{"status":"ok","ref":"tr_…","range":{"unit":"row","start":8000,"end":8001},"columns":[…],"data":[[…]],"nextCursor":null,"complete":false,"sourceComplete":true}
```

- 宽表：列名超过 1,024 字节时同样截断并加 `columnCount`；`data` 行仍是全宽数组，缺名的列需要按所需列重新查询。
- 片段页：单行超出页预算时，`range.unit` 为 `"char"`，`data` 改为 `{"row":n,"text":"行 JSON 文本片段"}`，`nextCursor` 继续同一行。各片段拼接后等于该行的 JSON 文本（AC-05）。
- 错误统一为 `{"status":"error"|"rejected","code":…}`：

| code | 含义 |
|---|---|
| `invalid_position` | 参数互斥；cursor 无法解码、版本不符、不属于该 ref 或位置越界；offset 超出范围 |
| `result_unavailable` | ref 不在本 Run 的结果映射中，包括其他 Run、会话、用户的 ref 和伪造的 ref；统一返回同一个码，避免泄露存在性 |
| `result_access_expired` | 原查询所用连接的授权已失效 |
| `result_read_failed` | 文件缺失、大小不符或读取 IO 错误 |
| `source_authorization_unavailable` | 授权复核依赖的服务暂时不可用 |

**cursor**：base64url 编码的 `{"v":1,"r":行号,"c":行内字符偏移,"h":ref 摘要前 8 位}`，服务端生成。它只包含位置，不包含路径；`h` 用来拒绝跨 ref 使用。解码时的所有异常，以及行号、偏移的上下界不符，一律映射为 `invalid_position`。不加 HMAC：篡改位置只能读到同一已授权原件的其他位置，不扩大权限。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `COMPASS_TOOL_RESULT_DIR` | 新增，`settings.Settings.compass_tool_result_dir`，原件根目录（NFR-02） | `work/runtime/tool-results`，相对 Agent 进程 cwd。`pnpm dev -F agent` 的 cwd 是 `apps/agent`，根 `.gitignore` 第 29 行已忽略 `/apps/agent/work/runtime/tool-results/`。目录不可写时按写盘失败降级，不影响查询 | 进程启动 |
| 阈值常量 | `result_store.py` 模块常量：`RAW_LIMIT=2048`、`RECEIPT_LIMIT=512`、`PREVIEW_ROWS=5`、`CELL_CHARS=32`、`PAGE_LIMIT=2048`、`MAX_PAGE_ROWS=200`、`MAX_STORED_BYTES=32 MiB`、`READ_SOFT_DEADLINE_S=4`；`database_query/__init__.py` 模块常量：`MIN_STREAM_S=0.1`（剩余预算不足即跳过完整取数）、`CANCEL_SLACK_S=0.05`（`QueryCanceled` 不早于自身期限前 0.05 秒，含期限之后，才算自身超时） | 不做成配置，因为课程方案的数值是固定的；测试通过参数注入小上限 | 代码发布 |

`.env.example` 增加注释说明该项，不填值。

### 2.3 分模块详细设计

代码骨架与审查问题见[代码设计附录](CODE_DESIGN.md)，本节只写行为与定位。

#### 2.3.1 `tools/result_store.py`（新增）

- 职责：判定、写入、发布、生成回执、读取页、cursor 编解码。不依赖 Run、Journal 或数据库，以便 MCP 复用。
- `TableSink(final, result_id, *, reserve, max_bytes)`（由 `ResultWriter(root, reserve).open(run_id, ref, result_id)` 构造，空表骨架字节按基线 `observation()` 与 `result_id` 计算）：
  - `add_row` 返回是否继续读取，并精确累计原文字节。
  - 懒打开：字节超阈值后才建文件。
  - 写盘错误转为 `failed` 状态，不向外抛。
  - `finish(complete)` 返回小结果、`StoredResult` 或 `store_error` 三者之一。
  - `discard` 删除临时文件。
- `build_receipt(...)`：按 §2.1.3 的顺序装入字段，确保不超过 `RECEIPT_LIMIT`。
- `read_page(path, stored, start, limit)`：顺序扫描 JSONL，返回页。32 MiB 上限下顺序扫描耗时在毫秒级，本次不建稀疏索引。触发条件：上限提高或回读耗时超过 100 ms。

#### 2.3.2 `database_query`（修改）

- `__init__.py`：
  - `DatabaseResult` 增加 §2.1.1 所列字段。`observation()` 在 `raw_rows` 存在时输出原文，在 `stored` 或 `store_error` 存在时输出回执，否则保持基线。
  - 基线语句与 `_bounded_result` 一字不改，所有模式都先执行它（D13）。
  - `query_database` / `query_database_live` 增加可选参数 `writer`。它不进入 `recorded` 的输入摘要，`semantic/service.py:655` 的复核调用也不传，保持基线 SQL。
  - `op=query` 且有 writer 时，基线语句之后追加 `cursor.stream` 完整取数，参数与基线语句相同。`list_tables` / `describe_table` 不变（FR-C02）。
- `handler.py`：
  - 非检索模式下构造 writer 与 `reserve`（D9）。
  - 大结果：写入 `context.results[ref]`，生成回执；不写 `context.sources`（D11）。
  - 小结果：`context.sources[resultId]` 指向模型可见的原文 payload（`raw_rows`，≤2,048 字节），沙箱拿到的行不少于基线（BR-09）。超过 50 行的小结果，`tool.finished.rowCount` 仍按基线有界行计，与模型看到的行数不同，属已知差异。
  - 回执合并 `remember_open` 追加的 `calculation_mode`、`semantic_result_ref`，但不合并它改写的 `resultId`。
  - `tool.finished` 的 `rowCount` 与 `resultPreview` 保持基线含义（PRD §5）。
- `data_connections/transport.py`：`read_database(..., snapshot=False)`。`snapshot=True` 时执行 `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`（D6）。

#### 2.3.3 `tools/builtin/read_tool_result/`（新增）

- `SPEC = ToolSpec("read_tool_result", "builtin", "database", definition, lambda c: c.database, parallel_safe=True, factory=read_tool_result_tool)`，与 `database_query` 共用同一启用条件（FR-08、D12）。
- `ToolPolicy()` 为只读、免审批，超时 5 秒，payload 仍经 `bounded_payload`。
- 参数模型按课程方案的 `ReadToolResultInput`，补充 `ref` 格式和 `limit` 上界。

#### 2.3.4 可达性与提示词

- `tools/catalog.py`：把 `READ_TOOL_RESULT` 加到 `DATABASE_QUERY` 之后。静态目录服务于目录一致性测试和 PromptOps 资产枚举（`CatalogContext(database=True)`）。
- `data_connections/tools.py`：真实 Run 的 `CatalogContext` 不设 `database=True`，`database_query` 只由连接 provider 注入。provider 因此在非检索 Run 中同时返回 `read_tool_result_tool()`，检索 Run 只返回 `database_query`（D9）。这是「共用启用条件」在真实装配中的落点（验收准备 N-10）。
- `context_runtime/pipeline.py`：托管 Run 当前没有可用连接时，同时移除 `database_query` 与 `read_tool_result`（`QUERY_TOOLS`），两者不会单独出现（复评 N-12）。
- `context_runtime/assembly.json`：`finance.toolCeiling.base` 增加 `read_tool_result`。这会改变 `POLICY_DIGEST`，影响见 §4。各档位在 query / analyze 阶段放行回读、其他阶段与检索模式不放行，由 `resolve_profile` 参数化用例约束（复评 N-13）。
- `context_runtime/search_control.py`：本次**不**加入 `READ_TOOLS`，检索模式下 `read_tool_result` 被 `profiles.resolve_profile` 排除（D9）。
- 提示词：
  - `read_tool_result.json` 的 description 逐字采用课程方案「回读工具说明全文」。
  - `database_query.json` 的 description 与 `tool-guidance.json` 的 `database-query` 逐字采用「数据库工具说明全文」，按 [Prompt 资产格式规范](../../../docs/prompt-format.md) 排成「**用途与调用规则**」加列表。
  - 课程方案的 `shared/fragments/context-results.md` 含阶段 2、3 的内容，本次不引入。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 新增字段让 Journal 编解码失败（`StoredResult` 嵌套在 `DatabaseResult` 中） | 重放时解码报错，Run 失败 | 实现时按 `recorded` 的 `result_type` 编解码规则补齐；旧记录按默认值解码 | 新旧 Journal 记录解码用例；`distributed=True` 跨边界重放用例 |
| 原件在磁盘上不加密 | 本机磁盘可读到查询明细 | 目录 0700、文件 0600，只属于 Agent 进程，Web 不暴露（NFR-02）；本地单机练习可接受 | 记录为已知限制；上共享卷前另行评审 |
| 4 秒软期限内读不完 32 MiB | 返回 `complete=false`，模型据此说明只取到部分 | 一万行约 2～3 MiB，在本机远低于期限 | 集成测试记录一万行耗时；用小期限注入验证 `complete=false` |
| 跳出流式读取后游标未正确关闭 | psycopg `stream` 是异步生成器，挂起时持有 `conn.lock`，`read_database` 的回滚拿不到锁，清理变成 `unconfirmed`（`transport.py:141-147,194-195`） | 用 `contextlib.aclosing(cursor.stream(...))` 包住循环，break 或异常时立即执行生成器的取消与排空 | 32 MiB、软期限与停止三条路径都断言清理已确认 |
| 孤儿文件（发布后、Journal 提交前崩溃；或查询已返回、`perform` 在返回后的检查中判定停止或超时） | 磁盘占用。后一种窗口包含 Journal 提交，约为毫秒级；提交后 Journal 已引用该原件，Run 因停机暂停后恢复时重放需要它，所以不删除 | 待 D8 触发条件满足后回收；临时文件名带 `.tmp-` 前缀便于清理 | 故障注入用例确认不可被读取 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| Web BFF ↔ Agent HTTP / SSE | 兼容：DTO 与事件字段不变 | 无 | 否；`pnpm contracts:check` 验证 |
| 运行中的旧 Run 升级到新版本 | 旧 Journal 中的 `DatabaseResult` 没有新字段，按默认值解码，走基线观察。恢复时 `runtime/journal.py:205-218` 比对 Run 已冻结的工具目录，别名集合或声明有任何差异就抛 `RecoveryStop("tool_catalog_changed")`，Run 进入 `paused`（`test_durable_boundaries.py` 已覆盖）。按是否受管分两种。**非受管 Run**（无 `context_binding`）：非检索 Run 新增 `read_tool_result` 别名，所以升级前已冻结目录的非检索 Run（含 `paused` 与等待审批的 Run）恢复时**确定**停在 `tool_catalog_changed`；回滚方向同理。检索 Run 的工具集合不变。**受管 Run**（默认开启 context runtime）：`assembly.json` 变化改变了 `POLICY_DIGEST`（`context_runtime/profiles.py:20-48`），基线摘要不在 `LEGACY_POLICY_DIGESTS` 中，也不等于 `FILE_POLICY_DIGEST`，与新代码**确定不兼容**。旧 Run 恢复或续跑时，`pipeline.exact()` 先经 `compatible_policy` 校验绑定的摘要，抛 `context_policy_unavailable`（503），早于 `freeze_catalog` 与 `load_exact`；重新发布 PromptOps 后旧 Run 仍不能续跑，因为它的绑定固定在旧 generation（摘要为实算，调用链为静态推断，复评 N-16） | 旧非受管非检索 Run 停在 `tool_catalog_changed`；旧受管 Run 停在 `context_policy_unavailable`；两者都需要用户新建 Run | 是：上线前先让活动 Run 结束，并处理（完成、取消或告知用户重建）`paused` 与等待审批的 Run；回滚前同样处理 |
| PromptOps 已发布的提示词清单 | **不兼容（仅受管 Run）**：升级后、重新发布前新建的受管 Run，在 `pipeline.pin()` 校验当前 generation 的摘要时抛 `context_policy_unavailable`（503），不会回退随包资产；这一步早于 `load_exact`，所以不会出现 `missing_prompt`。非受管 Run 不进入 `use_prompts`，使用随包资产，不受已发布清单影响 | 新受管 Run 在重新发布前失败 | 是：停服 → 升级代码 → 在 Web PromptOps 导入并整体发布 → 启动 → 新建一个 Run 验证。命令：`python -m compass_agent.promptops.sync --apply --reset-runtime-policy`，写入 `apps/agent/README.md`；2026-11-29 已在本机开发库执行，发布 generation 1 后新建的受管 Run 通过摘要校验（发布前无旧清单，升级场景未实测） |
| 工具数量上限 | 非检索模式静态工具最多 13 个；workflow 无空位时自动让出（`runtime/service.py:446-458`）；定时任务 Run 的 MCP 按余量裁剪（`fit_mcp_tools`） | 未开定时任务、个人 MCP 恰好用满余量的配置，空位少 1 个，会报 `tool_catalog_limit`（D12） | 否；已知限制写入 `tools/README.md` |
| 检索模式 Run | 兼容：保持基线（D9） | 无 | 否 |
| 子 Agent | `runtime/subagent.py:260-268` 用 `replace` 构造子上下文，只重置了 `sources`；本次同时补 `results={}`，子 Agent 看不到父 Run 的原件，也不会写入父 Run 映射。子上下文的可见工具只有 `database_query`，handler 因此不传 writer，子 Agent 保持基线（D9） | 无 | 否 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 结果存储 | §2.3.1、D4、D5、D7 | 新增 `tools/result_store.py`、`tests/test_result_store.py` | 无 | 2,048 / 2,049 边界按最终 payload 判定（含 `reserve`）；回执 ≤512；单元格节选；懒打开；mkdir、open、写到一半、发布失败都降级为 `store_error`；0700 / 0600；页预算；cursor 续页与片段拼接；跨 ref 与越界 cursor 拒绝（AC-02、AC-03 回执部分、AC-05、AC-08 写入部分） |
| T2 一致快照 | D6 | 修改 `data_connections/transport.py` | 无 | `snapshot=True` 发出 RR 语句；默认路径不变；既有 transport 测试通过 |
| T3 数据库完整取数 | §2.3.2、D1、D6、D7、D13 | 修改 `tools/builtin/database_query/__init__.py` | T1、T2 | 小结果原文与基线结构一致（AC-01）；任意结果的 `rows/truncated/source_ref` 与基线逐字节一致（含无全序 ORDER BY 的查询）；同一快照内完整取数与有界行看到相同数据；一万行原件与数据库逐值一致（AC-03，PostgreSQL 集成）；32 MiB、软期限与停止时 `complete=false` 或正常停止，且清理已确认（AC-09）；元数据分页不变（AC-10） |
| T4 handler 与 Run 内映射 | §2.1.2、D2、D3、D11 | 修改 `tools/builtin/database_query/handler.py`、`tools/contracts.py`、`tools/loader.py`、`runtime/tool_bindings.py`、`runtime/subagent.py` | T3 | 大结果回执不含 `resultId`，且不写 `sources`；子 Agent 与父 Run 的结果映射隔离；小结果 `python_analysis` 引用保持基线（AC-10）；写入失败回执无 ref（AC-08）；`distributed=True` 跨边界重放不重跑查询、映射可用（AC-06） |
| T5 回读工具 | §2.3.3 | 新增 `tools/builtin/read_tool_result/__init__.py`、`tests/test_read_tool_result.py` | T1、T4 | 首行、第 8,001 行、末行（AC-04）；互斥参数（AC-05）；同 Run 两次回读一致（AC-06）；撤权、来源失效、其他 Run 的 ref、伪造 ref 均拒绝（AC-07）；文件缺失或大小不符报 `result_read_failed`（AC-08）；ref 传给 `python_analysis` 被拒 |
| T6 目录与可达性 | §2.3.4、D9、D12 | 修改 `tools/catalog.py`、`context_runtime/assembly.json`、`context_runtime/pipeline.py`、`data_connections/tools.py`；更新 `tools/README.md` | T5 | 工具目录一致性测试通过；各档位 × 阶段 × 检索的 `resolve_profile` 用例与无连接时两工具同时移除的用例通过；非检索 query / analyze 阶段可声明、预检、执行，检索模式不出现（AC-11）；最大能力组合枚举测试 ≤16 |
| T7 提示词、配置与上线顺序 | §2.2、§2.3.4、§4 | 新增 `prompts/tools/read_tool_result.json`；修改 `prompts/tools/database_query.json`、`prompts/shared/tool-guidance.json`、`settings.py`、`.env.example`、`apps/agent/README.md` | T5 | `test_prompt_assets`、`test_prompt_format` 通过；文案与 RES-02～RES-04 一致，无残留 50 行文案（AC-11）；PromptOps 发布步骤核实并记录 |
| T8 回归与门禁 | 全部 | 修改 `tests/test_generic_database_integration.py`（PostgreSQL 用例，含真实 `RunService` 回读）、`tests/test_run_scheduler_integration.py`（调度器边界重放，AC-06）、`tests/test_showcase_isolation.py`、`tests/test_tool_run.py`、`tests/provider_fixture.py`（跳过回读并按 `toolsPerStep` 截断首轮调用，沙箱开关两种环境均验证） | T1～T7 | `pnpm lint -F agent`、`pnpm typecheck -F agent`、`pnpm test -F agent`、`pnpm test:integration -F agent`（需 PostgreSQL）、`pnpm contracts:check`、showcase 隔离测试通过；无迁移新增（AC-10、AC-11） |
| T9 端到端题卡 | AC-12 | 无代码变更；在 `IMPLEMENTATION.md` 记录观察点 | T8；Web 已配置 Provider、服务令牌和授权连接，PromptOps 已发布 | 同一个 Run 内：一万行 → 前五行 → 第 8,001 行与讲师校对查询一致；执行详情只有一次 `database_query`；3 行对照为原文（AC-12） |

# 498 代码评审

> 返回 [BRIEF](../BRIEF.md)。契约：[PRD](../spec/PRD.md)（AC-01～AC-12）、[技术方案](../design/TECH_DESIGN.md)（D1～D13）、[代码设计附录](../design/CODE_DESIGN.md)、[方案评审](design_review.md)、[实施记录](../IMPLEMENTATION.md)。首轮评审由独立代码评审代理完成，主会话复核了 P1 的代码证据和复现探针。复评（2026-11-26）由独立代码评审代理完成，结论见下文「复评」各节。

## 第七轮复评（增量，2026-11-29）：建议合并

本节由独立代码评审代理完成，范围只限第六轮未关闭的 N-16、N-17。本节结论替代第六轮中这两项的状态，其余内容不变。

**结论**：建议合并（代码层面）。
- N-16、N-17 已关闭，依据见下文。
- 本轮新增 N-18（P2，文档，非阻断）：§4「不兼容（仅受管 Run）」的限定偏窄，绑定当前发布的平台辅助调用在重新发布前同样失败。不影响 N-16 关闭，可在下次文档修订时顺带处理。
- Feature 结项前仍需：受管 Run 的端到端（被基线缺陷阻塞）、已发布清单上的升级场景实测、CI 确认。

### 比较对象（第七轮）

- HEAD `633668f`（文档修复已并入该提交），`git status` 只有无关的 `apps/web/next-env.d.ts`；受审文件相对 HEAD 无未提交修改（`git diff --stat HEAD` 为空）。
- 关键文件 SHA-256 前 12 位。`pipeline.py` 与第六轮一致，本轮未改代码：

| 文件 | 哈希 |
|---|---|
| `design/TECH_DESIGN.md` | `b5821c704a6b` |
| `design/TECH_DESIGN.html` | `92b411a1fd82` |
| `IMPLEMENTATION.md` | `aa5e734fd20d` |
| `apps/agent/README.md` | `68c92dca1fea` |
| `context_runtime/pipeline.py` | `1da07ca4f181` |
| `context_runtime/profiles.py` | `eecf66505e8c` |
| `promptops/layout.py` / `legacy_layout.json` | `3a057256b7f2` / `3132173e08b8` |
| `promptops/reader.py` | `2d9008890e30` |
| `runtime/durable_service.py` / `runtime/journal.py` | `8f369b0dd7ed` / `5c1c05884b79` |
| `prompt_assets.py` / `api/models.py` | `e5e68e5f7ebe` / `2682b5f13d89` |

### 本轮执行的核对

| 命令或动作 | 退出码 | 观察结果 |
|---|---|---|
| 摘要探针（scratchpad 脚本，`python3 -I`，按 `profiles.py:19-48` 的输入用 `git show` 分别重算 `0db593d` 与 HEAD） | 0 | 基线 `e2b866971776`，HEAD `33965424d752`；基线不在 HEAD 的 `LEGACY_POLICY_DIGESTS` 中，也不等于 `FILE_POLICY_DIGEST`（`afc5fd0aeb8a`）。与第六轮一致 |
| `uv run --locked python -I -c "…POLICY_DIGEST"`（`apps/agent`） | 0 | 运行时 `POLICY_DIGEST` 为 `33965424d752`，与探针一致 |
| `git diff --stat 0db593d HEAD -- …/assembly.json …/promptops/` | 0 | 摘要输入中只有 `assembly.json` 改动（1 行） |
| `git diff --check HEAD~1 HEAD -- <498 目录> apps/agent/README.md` | 0 | 无空白问题 |
| `pnpm exec prettier --check` TECH_DESIGN.md、IMPLEMENTATION.md、apps/agent/README.md | 0 | 通过 |
| 用 Python `html.parser` 检查 TECH_DESIGN.html 的表格标签配对，并核对第 747～748 行列数 | 0 | 0 处不配对；两行均为 3 列，与表头一致 |
| `grep` 498 文档与 README 中的 `missing_prompt`、`尚未验证`、`与 CI 一致`、`覆盖了 shell` | — | 仅 §4 第 278 行以「不会出现 `missing_prompt`」的否定形式出现；其余均无残留 |
| 静态阅读调用链（见 N-16 依据） | — | 见下文 |

未执行：`[partial]` 用例重跑（本机 PostgreSQL 未启动，未为评审启动容器；N-17 的复验要求为文档检查，第六轮已实测直接 pytest 沙箱开启的结果）；已发布基线清单上的升级实测；HTML 无头渲染（只做了标签结构检查）。

### N-16：已关闭

逐条核对 §4 第 277～278 行、HTML 第 747～748 行、`apps/agent/README.md:137`：

1. **非受管 Run 用随包资产，不受已发布清单影响**：成立（对 Run 而言）。
   - `durable_service.py:622-625` 只在 `journal.context_binding` 存在时进入 `use_prompts(journal.prompt)`；否则直接执行。
   - 未设置读取器时，`prompt_assets.py:45-48` 的 `prompt_text` 回退到 `factory_text`（随包资产），`tool_text`（`:55-58`）回退到 `raw_factory_text`。
   - `context_binding` 只由 `store.py:444-449` 在 `context_enabled` 时由 `pin()` 写入；默认 `compass_context_runtime_enabled=True`（`settings.py:70`），与「受管 Run（默认开启 context runtime）」相符。
2. **非受管非检索 Run 恢复时停在 `tool_catalog_changed`**：成立。`journal.py:205-206`（别名集合不同）与 `:217-218`（声明不同）抛 `RecoveryStop("tool_catalog_changed")`，由 `tool_bindings.py:157` 的 `freeze` 调用。
3. **受管新 Run 在 `pin()` 失败、旧 Run 在 `exact()` 失败，早于 `load_exact`，不会出现 `missing_prompt`**：成立。
   - `pipeline.py:52-66`：`pin()` 先 `pin_current`、`describe`，再 `compatible_policy`，不兼容即抛 `context_policy_unavailable`（503），发生在 Run 创建时（`store.py:446-449`）。前提是已有发布；从未发布时为既有的 `baseline_unavailable`（`reader.py:63-66`），§4 该行限定在「已发布」环境，表述无误。
   - `pipeline.py:86-99`：`exact()` 第一步就校验绑定的摘要（`:89-92`），`load_exact` 在 `:99`，所以 `missing_prompt`（`reader.py:109-115`）不会先出现。
   - 受管 Run 的所有提示词读取都经 `journal.prompt` → `prefetch_prompts` → `exact()`（`journal.py:136-148`）；路由在受管时先 `prefetch_prompts`（`routing/service.py:184-188`），工具声明经 `tool_text` 读取同一读取器，二者都先于 `freeze_catalog`。「早于 `freeze_catalog`」成立。
   - `compatible_policy`（`pipeline.py:42-49`）只接受当前摘要、`LEGACY_POLICY_DIGESTS`（`layout.py:8`）或非注册模式下的 `FILE_POLICY_DIGEST`；基线摘要三者都不是（本轮重算确认）。
4. **重新发布后旧受管 Run 仍不能续跑**：成立。`exact()` 校验的是绑定里记录的旧摘要，与当前 head 无关；`promptops/sync.py:184-213` 的 `--reset-runtime-policy` 只检查有效租约并清空 `agent_runtime_control.policy_sha256`，不改写 Run 的绑定。运行策略指纹（`deployment.py` 的 `verify_policy`）不含 `POLICY_DIGEST`，单纯升级代码不会先触发 `runtime_policy_mismatch`。
5. **「尚未验证」已删除，证据状态如实**：§4 第 277 行注明「摘要为实算，调用链为静态推断」；第 278 行注明本机发布 generation 1 后新建受管 Run 通过摘要校验，「发布前无旧清单，升级场景未实测」；IMPLEMENTATION「未验证与缺口」第 192 行保留「对旧受管 Run 的影响未实测」。三处一致，没有把静态推断写成实测。
6. **HTML 与 README**：
   - HTML 两行的错误码、受管 / 非受管划分、「重新发布后仍不能续跑」与 Markdown 一致。HTML 省略了证据状态括注和「不会出现 `missing_prompt`」一句，与第六轮认可的阅读版取舍一致，不影响一致性。
   - README 第 137 行已改为 `context_policy_unavailable`（新建受管 Run）、旧受管 Run 重新发布后不能续跑、非受管非检索 Run 停在 `tool_catalog_changed`，与 §4 一致。
7. **与 T9 一节自洽**：T9 在 `COMPASS_CONTEXT_RUNTIME_ENABLED=false` 下以非受管 Run 执行，与 §4「非受管 Run 用随包资产」不矛盾；受管 Run `24ec6e4c` 创建成功、后续以 `source_access_denied` 失败，与 §4 第 278 行「发布 generation 1 后新建的受管 Run 通过摘要校验」相符。

### N-17：已关闭

- `IMPLEMENTATION.md:150` 的验证说明已改为：集成测试按 `test:integration` 参数直接用 pytest 运行、加载 `work/sandbox/local.env`、沙箱开启；注明经根入口运行时该用例不声明 `python_analysis`，全量集成结果不能证明 N-14，以直接 pytest、沙箱开启的结果为准；根因未查明。满足第六轮的最小修复要求。
- 「与 CI 一致」与「`.env` 覆盖 shell 值」两种说法在 498 文档中已无残留。
- 余留说明（不影响关闭）：第 157 行「全量集成测试……`[partial]` 已通过」现在归入「直接 pytest」口径。该次运行的实际入口属于历史记录，本轮无法独立复核；第六轮已实测直接 pytest、沙箱开启时 `[partial]` 2 passed，能支撑 N-14 的结论。

### 本轮新增发现

#### N-18（P2，非阻断，文档）「不兼容（仅受管 Run）」偏窄：绑定当前发布的平台辅助调用在重新发布前同样返回 `context_policy_unavailable`

- **位置**：`design/TECH_DESIGN.md:278`（「**不兼容（仅受管 Run）**」）及 HTML 第 748 行；代码 `promptops/reader.py:15-27`、`api/models.py:246-250,341-346`。
- **触发条件**：context runtime 开启（默认），升级后、重新发布前，调用模型能力测试 `POST /providers/{id}/tests` 且输出格式不是 text，或调用可靠性诊断 `POST /reliability/runs`。
- **机制**：这两个入口经 `current_bodies` 读取当前发布，`current_bodies` 用当前 generation 的摘要构造绑定后调用 `exact()`（`reader.py:20-27`），`registry` 为假。基线摘要不兼容，抛 `context_policy_unavailable`。这是 `assembly.json` 改变摘要的直接后果，由本次「仅受管 Run」的新限定引入，第六轮未涉及。
- **影响**：较小。上线步骤要求停服、升级、重新发布后再启动，按步骤操作不会暴露这个窗口。只在跳过重新发布或排查升级故障时，运维会误以为只有受管 Run 受影响。
- **证据**：静态推断；未实测。
- **最小修复**：把「仅受管 Run」改为「受管 Run 及绑定当前发布的平台辅助调用（结构化输出的能力测试、可靠性诊断）」，HTML 同步；README 第 137 行可选补一句。
- **复验**：文档检查。

### 待验证事项（第七轮）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| 已发布基线清单上的升级实测（N-16 的错误码） | 未执行 | 先发布基线清单，再升级；观察新建受管 Run（`context_policy_unavailable`）、恢复旧受管 Run（同左）、恢复旧非受管非检索 Run（`tool_catalog_changed`）；重新发布后新建 Run 通过 |
| 受管 Run 的 Web 端到端（AC-12 受管路径） | 被基线缺陷阻塞 | 基线缺陷修复后补测，或由负责人登记为已知范围外项 |
| CI 上的替身修改（Web 浏览器、副本 E2E） | 未执行 | CI 通过 |
| 零售测试库的 2 项集成用例 | 未执行 | 准备 `AGENT_RETAIL_TEST_*` 后通过 |
| 根入口与直接 pytest 的沙箱声明差异（N-17 根因） | 原因未查明 | 可选 |

## 第六轮复评（增量，2026-11-26）：建议合并

本节由独立代码评审代理完成，复核第五轮 N-12～N-15 的修复。本节结论替代第五轮中这四项的状态，其余内容不变。

**结论**：建议合并（代码层面）。
- N-12、N-13、N-14 已关闭，变异实测均被新用例或修复捕获。
- N-15 部分关闭：非托管 Run 的描述准确，托管 Run 的中止原因写错了（见 N-16）。
- 本轮新增 N-16、N-17，均为文档或证据类 P2，不阻断合并。
- Feature 结项前仍需完成 T9 端到端题卡、PromptOps 发布与 CI 确认。

### 比较对象（第六轮）

- HEAD `0db593d`，`git diff --cached` 为空。`git diff --shortstat -- apps .env.example`：22 个文件，747 行新增、28 行删除。
- 内容指纹（取法同第五轮）：`c239b5f10d904061…`。
- 关键文件 SHA-256 前 12 位。评审结束时复核，全部一致：

| 文件 | 哈希 |
|---|---|
| `context_runtime/pipeline.py` | `1da07ca4f181` |
| `tests/test_read_tool_result.py` | `a66885c6f1ce` |
| `tests/provider_fixture.py` | `07128b949808` |
| `data_connections/tools.py`（未变） | `b1947f1941f1` |
| `context_runtime/assembly.json`（未变） | `9e815aa87997` |
| `design/TECH_DESIGN.md` | `0f2e4110a352` |
| `design/TECH_DESIGN.html` | `5f2d5e6e8fd3` |
| `IMPLEMENTATION.md` | `39c0c7cd80c0` |

### 本轮执行的验证

均在 `apps/agent` 下执行，除非另行注明。

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `uv run --locked pytest tests …`（参数与 `test` 脚本相同，绕过 Turbo 缓存） | 0 | 586 passed，8 skipped |
| `ruff check`、`ruff format --check`、`pyright`（pipeline、test_read_tool_result、provider_fixture）、`git diff --check -- apps`、Prettier（TECH_DESIGN.md、IMPLEMENTATION.md） | 0 | 全部通过 |
| 对 pipeline、read_tool_result、catalog、runtime.service、main、promptops.sync、profiles、database_query.handler 各开一个新解释器单独导入（`python -I`） | 0 | 8 个模块均无循环导入 |
| 在 `tests/` 目录下以顶层模块导入 `provider_fixture`（e2e_app 的导入方式） | 0 | `RUN_STREAM_LIMITS` 可用 |
| `[partial]` 进程终止用例，沙箱开启（加载 `local.env`）与关闭各跑一次 | 0 | 两种环境均 2 passed |
| `pnpm test:integration -F agent`（仓库根，shell 已加载 `ci.env` 与 `local.env`） | 1 | 148 passed，2 skipped，1 failed（routing 缺资产），2 errors（零售测试库），均为已知无关项 |
| 探针 `review498_r6/probe/test_probe_r6_registry.py`：把无连接用例改成 `registry=True` 与 `False` 两组 | 0 | 4 passed，两组声明结果相同，见 N-13 |
| `POLICY_DIGEST` 计算探针（用 HEAD 的 `assembly.json` 重算基线摘要） | 0 | 基线 `e2b866971776`，当前 `33965424d752`，`FILE_POLICY_DIGEST` 为 `afc5fd0aeb8a`；基线摘要不在 `LEGACY_POLICY_DIGESTS` 中，也不等于 `FILE_POLICY_DIGEST`，见 N-16 |

**变异结果**。每次只改一处，跑完立即从备份恢复，并复核哈希。

| 变异 | 结果 |
|---|---|
| pipeline 恢复为只去掉 `database_query` | `test_managed_run_without_sources…[sources1]` 失败 |
| finance `base` 去掉 `read_tool_result` | `test_every_scope_profile…[None-finance]` 与 `test_managed_run_without_sources…[sources0]` 失败 |
| 替身去掉 `toolsPerStep` 截断，直接 pytest，沙箱开启 | `[partial]` 失败 |
| 同一变异，改走根入口 `pnpm test:integration -k model_process_kill`，沙箱开启 | 2 passed。根入口下这个用例检测不到截断，见 N-17 |

### N-12：已关闭

- **修复**：`pipeline.py:30,36` 新增 `QUERY_TOOLS`，`pipeline.py:260-262` 在 `not current` 时同时移除两个工具。
- **续跑**：`pipeline.py:298-301` 用 `previous["tools"] ⊆ available` 做校验。
  - 连接中途被撤销时，修复前就会因为缺少 `database_query` 返回 `context_access_changed`（403），修复后两个工具同时缺失，结果仍是 403，行为不变。
  - 不会出现上一步只声明了回读工具、续跑时才缺失的情形，因为两个工具总是同进同出。
- **检索 Run**：`current` 先按检索快照收窄。provider 本来就不返回回读工具，所以移除回读工具这一步不起作用。
- **循环导入**：`read_tool_result` 的导入链（prompt_assets、schemas、tools.*）不引用 `context_runtime`。8 个模块分别在新解释器中单独导入，均无循环。
- **摘要**：`POLICY_DIGEST` 的输入（`profiles.py:19-48`）不包含 `pipeline.py`，`FILE_POLICY_DIGEST` 常量也没有改，所以 N-12 不影响任何摘要。摘要的变化来自更早就修改的 `assembly.json`，见 N-16。

### N-13：已关闭

- **档位用例**（`test_read_tool_result.py:815-835`）：3 个档位 × 有无检索，逐个检查五个阶段。断言回读工具只在非检索的 query 和 analyze 阶段出现；非检索时，`database_query` 也只在这两个阶段出现。finance 档位的变异被它捕获。
- **无连接用例**（`:838` 起）：
  - 走真实的 `prepare_input`，使用 SQLite PromptOps 首次发布，用 monkeypatch 替换 `sources`。断言有连接时两个工具都声明，无连接时两个都不声明。pipeline 回退和 finance 变异都被它捕获。
  - **关于 `registry=True` 是否偏离真实路径**：它在三处改变了路径：`resolve_profile` 会追加 `semantic_*` 能力工具，提示词会加入 `semantics.md`，并且不再调用 `catalog.resolve`（用例传入的 `catalog=None` 因此不会报错）。但被测的门控与 `registry` 无关：一是 `not current` 时的移除，二是 finance `base` 上限，registry 只在 `base` 之上追加工具。
  - 探针把同一用例改为 `registry=False`，并传入一个返回 None 的 catalog 替身，声明结果与 `True` 时逐项相同。所以没有偏离被测行为，只是没有覆盖非注册模式下的字典解析。这一项不需要处理。
- `tests.test_promptops` 中的 `system` 夹具以 `system as system` 的形式再导出，是 pytest 共享夹具的常见写法。ruff 和 pyright 都通过。

### N-14：已关闭

- **修复**：`provider_fixture.py:116-119` 先跳过回读工具，再截断到 `toolsPerStep`。沙箱开启和关闭两种环境下 `[partial]` 都通过；去掉截断后，直接运行 pytest、沙箱开启时，`[partial]` 失败。
- **截断是否丢失覆盖**：
  - 修复前，只要首轮调用超过 4 个，就会以 `model_incomplete` 失败。所以不存在依赖第 5 个及之后工具被盲调、并且原本能通过的用例。
  - 也没有用例依赖替身制造超限：在替身的使用方中搜索 `model_incomplete`、`fixture_tool_5`、`toolsPerStep`，只命中替身自身；Web 规格中也没有这类断言。
  - 截断按声明顺序取前 4 个，结果是确定的。沙箱开启时被截掉的是 `create_workflow`，第五轮的探针已列出声明顺序。

### N-15：部分关闭（托管 Run 的部分见 N-16）

- **已关闭**：
  - TECH_DESIGN §2.3.4、§4「运行中的旧 Run」一行、T6 与 T8 两行都已更新。
  - HTML 中对应的兼容性表格行、§2.3.4 列表项和文件树（`pipeline.py`）已同步。
  - HTML 没有任务分解表，也没有 N-13 的「参数化用例约束」那句，属于阅读版的取舍，不影响内容一致性。
  - 对非托管 Run（没有 `context_binding`）的描述准确：这类 Run 由 provider 和随包资产生成声明，升级后别名集合多了一个、`database_query` 的说明也变了，恢复时 `freeze_catalog` 会给出 `tool_catalog_changed`。
- **未关闭**：托管 Run 的部分，见 N-16。

### 本轮新增发现

#### N-16（P2，非阻断，文档）托管 Run 在升级后会先停在 `context_policy_unavailable`；§4 写成了 `tool_catalog_changed` 与 `missing_prompt`

- **位置**：`design/TECH_DESIGN.md:277-278`（含 HTML 对应行）；`context_runtime/pipeline.py:42-49,52-66,86-98`；`runtime/durable_service.py:622-624`。
- **触发条件**：在已发布过 PromptOps 清单的环境中升级。受影响的有两类：
  - 升级前已经绑定 generation 的托管 Run（默认开启 context runtime），之后恢复或续跑。
  - 升级后、按 README 重新发布之前，新建的托管 Run。
- **机制**：
  1. `assembly.json` 改变了 `POLICY_DIGEST`。本轮探针算出：基线摘要为 `e2b866971776`，它不在 `LEGACY_POLICY_DIGESTS` 中，也不等于 `FILE_POLICY_DIGEST`。
  2. 旧 Run 的绑定和已发布的 generation 都记录着基线摘要。
  3. 托管 Run 在 `use_prompts(journal.prompt)` 下执行，provider 构造回读工具时会经 `exact()` 读取提示词。`exact()` 和新 Run 的 `pin()` 都会先调用 `compatible_policy`，不兼容就抛出 `context_policy_unavailable`（503）。
  4. 这一步早于 `freeze_catalog`，也早于 `load_exact` 的 `missing_prompt`。
- **影响**：
  - 行为与缓解措施不变：Run 无法继续，上线步骤（停掉活动 Run、`sync --apply --reset-runtime-policy`）仍然适用。
  - 但 §4 写的「确定停在 `tool_catalog_changed`」只适用于非托管 Run；PromptOps 行写的「`missing_prompt`」也不是第一个出现的错误。
  - §4 中「`POLICY_DIGEST` 变化……尚未验证」现在可以给出结论：确定不兼容。运维按错误码排查时会被误导。
- **证据**：摘要值是实际计算得到的，调用链为静态推断；没有在已发布清单的库上实跑。
- **最小修复**：
  - §4 两行按托管与非托管分别写出错误码。托管 Run 是 `context_policy_unavailable`，原因是摘要不兼容，重新发布后旧 Run 仍不能续跑，因为它的绑定已经固定；非托管 Run 是 `tool_catalog_changed`。
  - 删掉「尚未验证」。
  - HTML 同步更新。
- **复验**：文档检查。可选：在本机 PromptOps 发布一次基线清单后升级，新建 Run 和恢复旧 Run，观察错误码。

#### N-17（P2，非阻断，证据；包含对第五轮结论的更正）根入口下 `[partial]` 不声明沙箱工具，全量集成结果不能证明 N-14

- **现象**：在 shell 中加载 `local.env`（`COMPASS_SANDBOX_ENABLED=true`）后，通过 `pnpm test:integration -F agent` 运行，即使去掉截断，`[partial]` 仍然通过；直接运行 pytest 则失败。
- **证据影响**：
  - 实施记录「第五轮复评修复」中，「全量集成……沙箱开启，与 CI 一致，`[partial]` 已通过」这条证据，不能证明 N-14 的截断生效。
  - 能证明截断有效的，是直接运行 pytest 在沙箱开启时的结果，本轮已实测。
- **更正第五轮**：第五轮把原因写成「根入口加载的 `.env` 覆盖了 shell 中的值」，这个说法不对。
  - 本轮实测：Node 24 的 `process.loadEnvFile` 不覆盖已存在的环境变量。
  - `COMPASS_SANDBOX_ENABLED` 也在 `apps/agent/turbo.json:17` 的 passThroughEnv 中。
  - 根入口与直接运行之间的差异，本轮没有查明原因。
  - 因此第五轮「CI 中该用例在基线上可能已经失败」的推断也不成立：CI 走的正是根入口。
- **最小修复**：实施记录中把这条证据改为直接运行 pytest、沙箱开启时的结果，并注明根入口下该用例不会声明 `python_analysis`。是否追查差异的根因，由负责人决定。
- **复验**：文档检查。

### 待验证事项（第六轮）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| T9 端到端题卡（AC-12） | 未执行 | 按任务表执行并记录 |
| PromptOps 发布，以及升级时的错误码（N-16） | 未执行 | 先发布基线清单，再升级，观察新 Run 与旧 Run；然后按 README 重新发布，新建 Run 验证 |
| CI 上的替身修改（Web 浏览器、副本 E2E） | 未执行 | CI 通过 |
| 零售测试库的 2 项集成用例 | 未执行 | 准备 `AGENT_RETAIL_TEST_*` 后通过 |
| 根入口与直接运行 pytest 的沙箱声明差异（N-17） | 原因未查明 | 可选：比较两种入口下子进程的环境 |

## 第五轮复评（增量，2026-11-26）：建议合并

本节由独立代码评审代理完成，复核「端到端验收准备」一节的 N-10、N-11 与新增的 4 个测试。本节结论替代处理记录中「N-10、N-11 待复评」的状态，第一至第四轮内容保持不变。

**结论**：建议合并（代码层面）。
- N-10 已关闭。背景主张经独立核实成立。修复把 `read_tool_result` 放在 `database_query` 唯一的进入点，没有破坏 P1-2 方案 B（子 Agent 保持基线），也不会产生重复工具名。
- N-11 已关闭。替身只跳过本次新增的回读工具，没有掩盖其他测试原本要覆盖的行为。它的通过依赖环境：沙箱开启时该用例在修复前后都失败，属于既有问题（见 N-14）。
- 新增 4 个 P2（N-12～N-15），均不阻断合并：
  - N-12：托管 Run 没有可用数据连接时，只声明 `read_tool_result`。
  - N-13：finance 档位与托管档位的回读可达性没有用例约束。
  - N-14：替身的「全量调用」写法易碎，N-11 的证据只在沙箱关闭时成立。
  - N-15：§4 升级兼容的描述不够准确。
- Feature 结项前仍需补齐「待验证事项（第五轮）」，尤其是 T9 端到端题卡与 PromptOps 发布。

### 比较对象（第五轮）

- 分支 `practice/lesson-24`，HEAD `0db593d`。`git diff --cached` 为空，改动全部在工作区。
- `git diff --shortstat -- apps .env.example`：21 个文件，740 行新增、27 行删除（第四轮为 18 个文件，566 / 25）。`apps` 下仍有 5 个未跟踪文件。
- 内容指纹：`git diff -- apps .env.example` 加上按路径排序后拼接的 `apps` 未跟踪文件，取 SHA-256，结果为 `fcd34324…ba5ff63`。本轮取法与前几轮可能不同，指纹不可直接对比，以下表的单文件哈希为准。
- 关键文件 SHA-256 前 12 位。评审结束时逐一复核，与下表一致（变异实验后均已恢复）：

| 文件 | 本轮 | 第四轮 |
|---|---|---|
| `data_connections/tools.py` | `b1947f1941f1` | 本轮新改 |
| `tests/provider_fixture.py` | `f624284e3787` | 本轮新改 |
| `tests/test_read_tool_result.py` | `80c85ad2572a` | `382535f24250` |
| `tests/test_generic_database_integration.py` | `1f5be047389c` | `7b4dadd807d9` |
| `tests/test_run_scheduler_integration.py` | `0f801f006b33` | 本轮新改 |
| `context_runtime/assembly.json` | `9e815aa87997` | 未变 |
| `handler.py`、`database_query/__init__.py`、`result_store.py` | `d6ee1c7295eb`、`2a5ca2149979`、`50b632351e8d` | 未变 |

### 本轮执行的验证

除非另行注明，均在 `apps/agent` 下执行。集成用例的环境按任务说明加载：`../../.env`、`ci.env`、`../../work/sandbox/local.env`。

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `pnpm test -F agent`（仓库根） | 0 | 578 passed，8 skipped。此结果来自 Turbo 缓存（FULL TURBO），所以下一行另做了无缓存复跑 |
| `uv run --locked pytest tests …`（参数与 `package.json` 的 `test` 脚本相同，`-p no:cacheprovider`） | 0 | 578 passed，8 skipped，59 秒 |
| `ruff check src tests`；`ruff format --check src tests`；`pyright data_connections/tools.py tools/`；`git diff --check -- apps` | 0 | 全部通过；0 errors |
| `pytest test_generic_database_integration.py::test_actual_run_reads_row_8001_back_from_one_query`、`test_run_scheduler_integration.py::test_read_back_survives_worker_boundary_replay_with_one_select`、`test_durable_boundaries.py -k catalog_change`（PG 55432、Redis 56379） | 0 | 3 passed |
| `pytest test_durable_runtime_faults.py::test_model_process_kill_…` 与 `tests/test_durable_boundaries.py`（含 `local.env`） | 1 | 5 passed，1 failed：`[partial]` 以 `model_incomplete` 失败，见 N-14 |
| 同一进程终止用例，不加载 `local.env`（沙箱关闭） | 0 | 2 passed |
| `pnpm test:integration -F agent -- -k model_process_kill`（仓库根，shell 中已加载 `local.env`） | 0 | 2 passed。根入口加载的 `.env` 里 `COMPASS_SANDBOX_ENABLED=false`，覆盖了 shell 中的值 |
| 探针 `review498_r5/probe/test_probe_r5_declared_tools.py`（保留临时库，读取 `agent_tool_binding`） | 0 | 沙箱开启时声明 6 个工具：`database_query, read_tool_result, todo_write, python_analysis, sub_agent, create_workflow`，Run 结果为 `model_incomplete`。沙箱关闭时声明 5 个，替身调用 4 个，用例通过 |
| `resolve_profile` 档位探针（platform / finance × 五个阶段 × 有无 `database_query`，另加检索） | 0 | 见 N-12、N-13 |
| `pnpm test:integration -F agent`（仓库根，全量） | 1 | 148 passed，2 skipped，1 failed，2 errors，用时 278 秒。失败项是 `test_routing_uses_real_postgres_for_classification_and_main_call`（缺 `support/routing/classify-jev.md`），错误项是两个需要 `AGENT_RETAIL_TEST_*` 的用例，均为已知的无关问题。与实施记录一致 |

探针与日志放在 `/private/tmp/claude-501/-Users-virgil--claude-spares-spare-BFgOxr/f81f1dc4-6f75-4029-b08b-548e19c176e5/scratchpad/review498_r5/`。

**变异结果**。每次改一个受审文件，运行后立即用备份恢复，并复核哈希与上表一致。

| 变异 | 失败的用例 | 结论 |
|---|---|---|
| provider 恢复为 `return (query,)`（撤掉 N-10，沙箱开启） | `test_query_provider_declares_read_back_beside_database_query[None]`、`test_actual_run_reads_row_8001_back_from_one_query`；进程终止 `[partial]` 同样失败 | 两条用例能捕获 N-10 回退。`[partial]` 在撤掉修复后仍失败，说明沙箱开启时它的失败与本次修复无关。调度器重放用例仍通过，它用的是手写 provider |
| 替身恢复为调用全部工具（撤掉 N-11，沙箱关闭） | `[partial]` | N-11 的修复有效 |
| `assembly.json` 的 finance `base` 去掉 `read_tool_result` | 无：单元 578 passed；`test_context_runtime_integration.py` 3 passed | 档位回退没有用例约束，见 N-13 |

### N-10：已关闭

**背景主张核实**：
- `runtime/service.py:429-436` 构造 `CatalogContext` 时只传能力集、documents、semantics、sandbox 与 schedules，不传 `database`。全仓源码中，只有 `promptops/structured.py:79` 设置 `database=True`，它只用于资产枚举。`runtime/context.py:57` 的 `builtin_definitions` 默认 `database=False`，调用方也没有改写。`tool_bindings.py:140` 的回退 `CatalogContext` 同样不设置。
- 因此在真实 Run 中，`database_query/__init__.py:549` 与 `read_tool_result/__init__.py:136` 的 `c.database` 门控永远为假。`database_query` 只能经 `service.py:184-188` 的 `tools_provider` 进入 Run。修复前 `read_tool_result` 从未被声明，handler 也不会创建 writer。主张成立。撤掉修复的变异实验（见上表）进一步证实了这一点。

**修复检查**（`data_connections/tools.py:43-46`）：
- **调用方**：`provider` 只在 `api/runs.py:171` 的 `build_agent_executor` 中使用，API Run、持久化 Runtime 与定时 Run 共用。没有其他调用方。
- **子 Agent 与工作流子任务**：`subagent.py:86` 用 `CHILD_TOOLS ∩ visible_names` 计算可见工具，结果只有 `database_query`，且 `subagent.py:262-268` 的子上下文 `visible_names=names`、`results={}`。父 registry 中虽然有回读工具，但子模型声明中没有它；dispatcher 也会以 `tool_not_exposed` 拒绝调用（`dispatcher.py:142`）。handler 判断的是子上下文的可见工具，因此不会创建 writer。P1-2 方案 B 保持不变。
- **分支**：
  - 非 `TenantScope` 时返回 `()`。
  - 检索快照不含 detail，或连接为空时，返回 `()`。
  - 停止时 `require_running` 在返回前就抛出。
  - 以上分支都不会声明回读工具。
  - 非检索且连接为空时，返回 `(database_query, read_tool_result)`。这与基线照常声明 `database_query` 一致；托管 Run 中的差异见 N-12。
- **重名**：Run 中静态目录的 `read_tool_result` 被 `c.database` 挡住，MCP 与工作流工具都带前缀。即使重复，`ToolRegistry`（`registry.py:105-106`）也会以 `tool_name_conflict` 拒绝，不会静默覆盖。
- **与 handler 门控一致**：
  - handler 按集合判断 `READ_TOOL_RESULT ∈ visible_names`（`handler.py:164-166`），与 provider 的返回顺序无关。
  - 档位探针确认，platform 与 finance 档位下，query 和 analyze 阶段同时放行两个工具；identify 与 generate 阶段两者都不放行；plan 阶段只放行 `todo_write`；检索 Run 只放行 `database_query`。
  - `tool_bindings.py:276` 的插件门控只去掉 `mcp_` 与 `workflow_` 前缀的工具，不影响回读工具。
- **剩余影响**：
  - 修复前，PromptOps 清单缺少 `tools/read_tool_result.json`（§4）与 `tool_catalog_changed`（N-15）这两类升级风险实际不会触发，因为回读工具从未被声明。修复后两者都会真实发生。
  - 上线顺序的约束因此从理论风险变成必须执行的步骤。

### N-11：已关闭（证据依赖环境，见 N-14）

- **替身改动**：`provider_fixture.py:114-117` 只在首轮全量调用时跳过 `read_tool_result`。修复前回读工具从未被声明，替身从未调用过它，也没有任何用例依赖这次盲调。跳过不会掩盖既有覆盖。
- **对 Web 用例的影响**：
  - Web 浏览器用例（`e2e_app` 复用该替身）的断言中没有出现 `read_tool_result`，也没有出现工具数量。只有 `analysis-composer.spec.ts:212` 提到 `database_query`。
  - 跳过之后，首轮调用集合与修复前相同。
- **覆盖缺口**：浏览器端与副本 E2E 都不会走到回读工具。这只是覆盖缺口，由 AC-12 人工题卡补齐。

### 新增测试的有效性

| 用例 | 证明了什么 | 局限 |
|---|---|---|
| `test_read_tool_result.py:768` provider 声明对比 | 对真实 `provider` 断言：非检索 Run 声明两个工具，检索 Run 只声明 `database_query`。撤掉 N-10 时失败 | 用 SimpleNamespace 代替连接仓库，并手工替换 `client.verify`（没有用 monkeypatch，异常路径下也能在 finally 中恢复）。没有覆盖空连接、非租户范围等分支 |
| `test_read_tool_result.py:700` 来源失效 | 证明 `tool_bindings.dispatch` 在构造工具上下文之前调用 `require_run_sources`；被拒时 runtime 一次也没有被访问 | `require_run_sources` 被替换成直接抛错的函数，用例只证明调用顺序，没有证明真实授权的失效检测。失效检测本身由 `test_search_control`、`test_context_deliveries` 等既有用例覆盖。AC-07 的这一项按设计 §2.1.2 由派发前检查承担，结合起来可以接受 |
| `test_generic_database_integration.py:556` row 8001 | 真实 `RunService`、真实 provider（含 `current` 复核）与真实 PostgreSQL：每步声明都含回读工具；回执 ≤512 字节，没有 `rows`；前五行与第 8,001 行逐值等于数据库；`query_database_live` 只调用 1 次。撤掉 N-10 时失败。这是 AC-11 与 AC-12 在 Agent 层最有力的证据 | 没有 Journal 与 context runtime，托管档位过滤（finance 档位上限、阶段）不在这条路径上（N-13）。`final_answer` 断言是由假模型拼出来的，实际起作用的断言是 `row["data"]` |
| `test_run_scheduler_integration.py:1989` 边界重放 | 真实 PG 与 Redis 调度器，每个根工具边界都推进一次并重放 Journal（`continuations ≥ 3`），两次回读与原件一致，SELECT 只执行 1 次。`freeze_catalog` 每次重放都比对目录，所以也间接证明了 provider 输出在重放之间稳定。AC-06 成立 | 第 2057 行使用手写 provider，没有传 `current=`，因此 `revalidate` 恒为真，重放后没有执行授权复核；撤掉 N-10 时该用例仍通过。这两点不影响 AC-06，但它不能作为 N-10 的回归保护。原件目录是同进程内的同一个 `tmp_path`，与 NFR-02 的单进程范围一致 |

### 本轮新增发现

#### N-12（P2，非阻断，N-10 修复引入）托管 Run 没有可用连接时，只声明 `read_tool_result`

- **位置**：`context_runtime/pipeline.py:256-258`；`data_connections/tools.py:46`。
- **触发条件**：托管 Run（`COMPASS_CONTEXT_RUNTIME_ENABLED` 默认为 true），租户工作区当前没有授权数据连接，或连接在 Run 中途被撤销，且处于 query 或 analyze 阶段。
- **机制**：
  1. provider 在非检索 Run 中无条件返回两个工具。
  2. pipeline 在 `current` 为空时只从 `available` 中去掉 `database_query`。
  3. `resolve_profile` 随后照常放行 `read_tool_result`。档位探针已确认：`available=("todo_write","read_tool_result")` 时，query 和 analyze 阶段的结果为 `['read_tool_result','todo_write']`。
- **影响**：
  - 不涉及越权，也不暴露数据：没有 ref 可读，调用只会返回 `result_unavailable`；撤权后读取旧 ref 也会被 `revalidate` 拒绝。
  - 但它违背了 FR-08「模型声明、预检与执行共用同一启用条件」。模型会看到一个用于「回读 `database_query` 结果」的工具，却没有 `database_query` 可用，可能浪费一步去尝试。它还会多占一个工具名额（D12）与一段说明 token。
- **证据**：静态推断，并经档位探针证实。没有跑完整的托管 Run。
- **最小修复**：在 pipeline 中把这两个工具作为一组一起去掉，例如 `if not current: available = tuple(t for t in available if t not in {"database_query", "read_tool_result"})`。也可以在 `resolve_profile` 中规定：`database_query` 不在 `available` 时，不放行 `read_tool_result`。
- **复验**：补一个档位或 pipeline 用例，断言无连接时两个工具都不声明。

#### N-13（P2，非阻断，测试缺口）托管档位的回读可达性没有用例约束

- **位置**：`context_runtime/assembly.json:12`、`context_runtime/profiles.py:197-221`。
- **问题**：把 finance `base` 中的 `read_tool_result` 去掉后，单元测试全部通过，`test_context_runtime_integration.py` 也通过。这样修改后，finance 档位的托管 Run 会只剩 `database_query`，handler 不创建 writer，大结果静默退回基线 50 行，与 N-10 是同一类故障，而现有用例无法发现。
- **原因**：row 8001 用例走的是非托管路径，没有用例覆盖「托管档位 × 阶段 × 检索」下的声明。
- **影响**：AC-11「非检索 query / analyze 阶段可声明」在托管路径上只有静态证据。本轮档位探针已确认当前行为正确。
- **最小修复**：给 `resolve_profile` 增加参数化用例，覆盖 platform 与 finance、query / analyze / generate、有无检索。也可以同时覆盖 N-12 的无连接情形。
- **复验**：重做本轮的变异，确认用例失败。

#### N-14（P2，非阻断，既有问题被 N-11 证据掩盖）替身的「全量调用」受每步 4 个上限约束，沙箱开启时进程终止用例在修复前后都失败

- **位置**：`tests/provider_fixture.py:113-128`；`RUN_STREAM_LIMITS["toolsPerStep"]=4`（`schemas.py:462`）。
- **观察**：
  - 沙箱开启时（`local.env` 中 `COMPASS_SANDBOX_ENABLED=true`），e2e 主机声明 6 个工具，替身跳过回读工具后仍要调用 5 个，`[partial]` 以 `model_incomplete` 失败。
  - 撤掉 N-10 之后同样失败：此时声明 5 个工具，替身调用 5 个。
  - 沙箱关闭时声明 5 个，替身调用 4 个，用例通过。
- **归因**：沙箱开启时的失败在 Feature 498 之前就存在，不是本次引入的。
  - 实施记录中「`[partial]` 恢复通过」「撤掉 provider 修复则 2/2 通过」都只在沙箱关闭时成立。
  - 根入口 `pnpm test:integration` 会加载 `.env`，其中 `COMPASS_SANDBOX_ENABLED=false`，所以本机通过。
  - CI 没有根 `.env`，并且在 `test:integration` 之前执行了 `. work/sandbox/local.env`（`compass.yml:93-98`）。按本机复现推断，CI 中该用例可能在基线上就已失败。这一点没有在 CI 上验证。
- **影响**：
  - N-11 按工具名跳过，只解决了当前这一个工具。今后再增加任何一个声明工具，这个替身都会再次超限。
  - 实施记录的证据没有说明它依赖沙箱环境。
- **最小修复（任选其一）**：
  - 替身最多调用前 `toolsPerStep` 个声明工具。
  - 在实施记录中注明：该用例只在沙箱关闭时通过，沙箱开启时失败属于既有问题。
- **复验**：沙箱开启与关闭两种环境下，`[partial]` 结果一致。另在 CI 日志中确认该用例在基线上的结果。

#### N-15（P2，非阻断，文档）升级兼容的描述低估了确定性中止

- **位置**：`design/TECH_DESIGN.md:276`；`runtime/journal.py:205-218`。
- **问题**：
  - §4 写的是 `POLICY_DIGEST`「恢复行为尚未验证」「可能中止旧 Run」。
  - 实际上 `freeze_catalog` 在恢复时会比对已冻结的工具别名、声明与策略，任何差异都会触发 `RecoveryStop("tool_catalog_changed")`，Run 进入 paused。`test_durable_boundaries.py::test_catalog_change_blocks_recovery_before_any_repeated_database_call` 已经证明了这一机制。
  - N-10 之后，非检索 Run 的别名集合多了 `read_tool_result`。FR-C01 也修改了 `database_query` 的说明。因此，升级前已冻结目录的 Run，包括等待人工确认、因停机暂停后待恢复的 Run，在升级后恢复时都会确定地停在 `tool_catalog_changed`。
  - 反向回滚时，升级后创建的 Run 也会遇到同样的问题。
- **影响**：缓解措施「上线前确保没有活动 Run」仍然适用。但「活动」需要明确包括 paused 与等待审批的 Run，否则运维可能误判。
- **最小修复**：§4 这一行改为写明 `tool_catalog_changed` 机制，并说明回滚方向的影响；上线步骤加一条「处理或取消 paused 与等待审批的 Run」。HTML 同步更新。
- **复验**：文档检查。

### 待验证事项（第五轮）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| T9 端到端题卡（Web + 真实模型，AC-12） | 未执行 | 按任务表执行，记录工具消息、Journal 与 SELECT 次数 |
| PromptOps 发布 `read_tool_result.json`，以及升级时的旧 Run（N-15） | 未执行 | 在 PromptOps 导入并整体发布后新建 Run 验证；上线前确认没有 paused 或等待审批的 Run |
| CI 中 `test_model_process_kill_…[partial]` 在沙箱开启时的结果（N-14） | 未执行（本机复现为基线已失败） | 查看 CI 日志，或按 N-14 修复替身后在 CI 上通过 |
| 零售测试库相关的 2 项集成用例 | 未执行，需要 `AGENT_RETAIL_TEST_*` | 按 CI 准备测试库后通过 |
| Web 浏览器与副本 E2E 在替身修改后的结果 | 未执行 | CI 通过 |

### 其他建议

- 调度器重放用例可以改用真实 `provider` 搭配假的连接仓库（与 row 8001 的做法相同）。这样重放后也会执行 `revalidate`，同时为 N-10 增加一道回归保护。
- 首轮提出的「回执记录提前停止原因」仍未处理，保持为建议。

## 第四轮复评（增量，2026-11-26）：建议合并

本节由独立代码评审代理完成，复核第三轮的 N-7、N-8、`Published` 接线测试缺口，以及 N-6（`TECH_DESIGN.html`）。本节结论替代第三轮中这几项的状态，其余内容保持不变。

**结论**：建议合并（代码层面）。
- N-7、N-8、`Published` 接线缺口与 N-6 均已关闭。
- 新分支没有吞掉本该上抛的情况。异常分支的先后顺序正确，与 N-5、`require_running`、`Published` 的交互也正确。这些都有变异实测和 PG 探针证据。
- 本轮只发现 1 个文档类 P2（N-9），不阻断合并：设计与实施记录把「连接断开」归入「返回基线」，实际结果是 `ResourceUnconfirmed`。
- Feature 结项前仍要补齐「待验证事项（第四轮）」中的未执行项。

### 比较对象（第四轮）

- 分支 `practice/lesson-24`，HEAD `0db593d`。`git diff --cached` 为空，改动全部在工作区。
- `git diff --shortstat -- apps .env.example`：18 个文件，566 行新增、25 行删除（第三轮为 489 / 25）。`apps` 下仍是 5 个未跟踪文件。
- 内容指纹：取法与第三轮相同，结果为 `de47e170…5c9f651`（第三轮为 `8c54a320…88afc7b3`）。
- 关键文件 SHA-256 前 12 位：

| 文件 | 本轮 | 第三轮 |
|---|---|---|
| `tools/builtin/database_query/__init__.py` | `2a5ca2149979` | `ced0f3b51c66` |
| `handler.py`、`result_store.py` | `d6ee1c7295eb`、`50b632351e8d` | 未变 |
| `tests/test_read_tool_result.py` | `382535f24250` | `a97c3c1f132a` |
| `tests/test_generic_database_integration.py` | `7b4dadd807d9` | `aeccf31e94fb` |
| `design/TECH_DESIGN.md` | `c78215f5667c` | `6cb5b0e885f4` |
| `design/TECH_DESIGN.html` | `af418de722bf` | 未评 |
| `design/CODE_DESIGN.md` | `3c109c9600b5` | `a0f2904740af` |
| `IMPLEMENTATION.md` | `043c631d3802` | `88bd0431dd06` |

### 本轮执行的验证

均在 `apps/agent` 下执行，除非另行注明。PostgreSQL 用例使用任务给出的 `AGENT_TEST_*`。Redis 与 Sandbox 未启动。

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `uv run --locked pytest tests/test_result_store.py tests/test_read_tool_result.py -q -p no:cacheprovider` | 0 | 46 passed |
| `uv run --locked pytest tests/test_generic_database_integration.py -k "large_query or slow_full or interrupted_full or error_past or unconfirmed_cleanup" -q`（本机 PG） | 0 | 8 passed |
| `pnpm test -F agent`（仓库根） | 0 | 575 passed，8 skipped。日志在 `/private/tmp/review498/pnpm_test_agent_r4.log` |
| `ruff check src tests`；`ruff format --check src tests`；`pyright src/compass_agent/tools src/compass_agent/data_connections/transport.py` | 0 | 全部通过；0 errors |
| 变异探针 `/private/tmp/review498/test_probe_r4_mutation_498.py`（`MUT=<变异> PYTHONPATH=. uv run --locked pytest <探针> -q -p no:cacheprovider`，本机 PG） | 见下表 | 把仓库中的 14 个相关用例跑在变异后的代码上 |
| 探针 `/private/tmp/review498/test_probe_r4_terminate_498.py`（本机 PG） | 0 | 在完整取数期间执行 `pg_terminate_backend`，见「连接断开」 |

**变异结果**。变异代码由探针从 `__init__.py` 源文本生成，放在 `/private/tmp/review498/mut/`，受审源码没有改动。

| 变异 | 失败的用例 | 结论 |
|---|---|---|
| 无变异（对照） | 无，14 passed | — |
| 删除 `except psycopg.Error` 分支 | `test_database_error_after_the_baseline_keeps_the_baseline`、`test_error_past_the_baseline_answers_like_the_baseline` | N-7 两条用例有效 |
| 把 `psycopg.Error` 分支挪到 `QueryCanceled` 之前 | `test_statement_timeout_never_returns_less_than_the_baseline[500-True]`、`test_stop_inside_the_deadline_window_publishes_nothing` | 分支顺序有用例约束：错放后自身超时的部分结果会被吞掉，变成基线 |
| `Published.keep` 置空 | `test_unconfirmed_cleanup_removes_the_published_original`、`test_abandoned_call_removes_its_published_original` | 接线用例有效 |
| `Published.abandon` 置空 | 同上两条 | 接线用例有效 |

实施记录第 50-58 行的反向验证表与上表一致。

### N-7：已关闭

修复位于 `__init__.py:514-522`。`except psycopg.Error as error` 位于 `except psycopg.errors.QueryCanceled` 之后，处理是：
1. 记录只含异常类型的 `database_query.full_stream_failed` 告警（`logger` 定义在第 46 行）；
2. 执行 `sink.discard()`；
3. `return bounded`。

docstring（第 461-466 行）已同步更新。

**会不会吞掉本该上抛的情况：**
- **分支顺序**：`QueryCanceled` 是 `OperationalError` 的子类，也就是 `psycopg.Error` 的子类。同一个 `try` 的 `except` 子句只会匹配第一个命中的，所以 `QueryCanceled` 一定先进入 N-5 的分支。晚到的 `QueryCanceled` 执行 `complete = False` 后继续走部分结果，不会落到新分支。变异实测见上表。
- **停止**：`require_running` 抛出 `StopRequested`，期限内外的 `TimeoutError` 也一样，它们都不是 `psycopg.Error`，所以照常由外层 `except BaseException` 丢弃原件并上抛。用户停止时，`cancel_safe` 在服务端引发的是 `QueryCanceled`，仍走 N-5 分支；即使返回 `bounded`，`read_database` 在 `finally` 中也会抛出 `PhaseCanceled`，丢弃这个返回值。
- **`Published`**：新分支在 `finish` 之前就返回，不会发布文件，也不会调用 `keep`，与 `Published` 没有交互。
- **事务状态**：除零等错误让事务进入错误状态，`_settle_connection` 回滚到 IDLE，并确认清理。PG 用例断言 `cleanup_confirmed is True`。
- **日志**：`extra` 中只有异常类名，不含 SQL、参数或数据。`error` 也不是 `LogRecord` 的保留字段。
- **证据**：
  - 单测：`StreamCursor` 在第 120 行抛出 `DivisionByZero`，断言返回 `bounded` 本身，没有文件。
  - PG 用例：执行 `100 / (n - 5000)`，有回读和无回读两次调用的 `status`、`columns`、`rows`、`truncated` 逐字段相同，都是 50 行；`results == {}`，没有文件。

**连接断开（本轮探针，已执行）：**
- 探针在完整取数停顿期间对流式语句执行 `pg_terminate_backend`，结果是 `[(True,)]`。日志记录了 `full_stream_failed`，`error=AdminShutdown`，说明新分支返回了 `bounded`。
- 随后 `_settle_connection` 发现连接的事务状态为 UNKNOWN，`read_database` 抛出 `ResourceUnconfirmed`，调用以「清理未确认」结束，没有文件。同一条 SQL 不带回读时返回 `ok`。
- 这个行为与第三轮相同：修复前 `OperationalError` 上抛，`finally` 中的 `ResourceUnconfirmed` 会替换它。所以不是本轮引入的退化。代码注释（第 515-517 行）也写明了「read_database still … reports cleanup that cannot be confirmed」。
- 判断：连接已断开时，按 transport 的既有策略报告清理未确认，属于保守而正确的处理，不需要改代码。但设计文档把它写成了「返回基线」，见 N-9。

### N-8：已关闭

- `IMPLEMENTATION.md:45` 与 `TECH_DESIGN.md:268` 已改为：毫秒级窗口，包含 Journal 提交；提交后 Journal 已引用原件，Run 因停机暂停后恢复时需要它，所以不删除；待 D8 触发条件满足后回收。这与代码和第三轮的推演一致。
- HTML 中对应的风险行表述相同，只是把「D8 触发条件」写作「物理清理的触发条件」，意思一致。
- 实施记录第 37 行还在用旧测试名，第三轮已列为顺带小项，不阻断。

### `Published` 接线缺口：已关闭

`test_unconfirmed_cleanup_removes_the_published_original` 用真实 PG 跑完整的一万行查询。它把 `_settle_connection` 包装成：先记录目录中已有的 `.jsonl`，再执行真实清理，最后返回 `False`。用例断言四点：
- 抛出 `ResourceUnconfirmed`；
- 清理前恰好有 1 个已发布原件；
- `results == {}`；
- 结束后没有 `.jsonl` 和 `.tmp-*`。

这条用例覆盖了 `query_database_live` 中第 437-441 行的接线，变异实测有效。另一种时序（shield 任务晚于 `abandon` 才发布）由 `Published` 单测和第三轮探针 B 覆盖，可以接受。

### N-6 与文档一致性：已关闭（N-9 除外）

- `TECH_DESIGN.html` 在 `TECH_DESIGN.md` 之后生成（修改时间 19:08:10，MD 为 19:07:53）。提取 HTML 正文后检查了以下内容，均与 MD 一致：
  - D7；
  - 完整取数流程图（含「完整取数出错」分支）；
  - 失败路径表（含新拆出的一行）；
  - 风险表的孤儿文件行；
  - 常量 `MIN_STREAM_S`、`CANCEL_SLACK_S`；
  - `POLICY_DIGEST` 的「尚未验证」；
  - PromptOps 命令；
  - `Published` 类图与 `_stream_full` 代码附录（含两个异常分支）。
- 本轮没有在浏览器中检查视觉效果和交互。
- `TECH_DESIGN.md` 新增内容与代码核对的结果：
  - 常量表第 209 行的数值与 `result_store.py:27-36` 一致。
  - `TableSink(final, result_id, *, reserve, max_bytes)` 与 `ResultWriter(root, reserve).open(run_id, ref, result_id)`（第 220 行）与 `result_store.py:89-97,218-232` 一致。
  - PromptOps 命令的参数确实存在（`promptops/sync.py:154-156`），也已写入 `apps/agent/README.md:137`。
  - 引用的 `promptops/reader.py:106-113`（`missing_prompt`）与 `context_runtime/profiles.py:20-48`（`POLICY_DIGEST`）位置正确。
- `CODE_DESIGN.md`：
  - `fit_columns` 与代码的写法不同（先放全部列再从尾部删，代码是逐列追加），得到的结果相同。
  - `Published` 与代码逐行一致。
  - `_stream_full` 骨架的两个异常分支、发布前检查和 `keep` 都与代码一致。

#### N-9（P2，非阻断，文档）「连接断开」被写成返回基线结果

- **位置**：
  - `design/TECH_DESIGN.md:156` 失败路径表（HTML 中的同一行）：「基线成功后完整取数出错（如……连接断开）｜丢弃原件，返回基线结果」。
  - `design/CODE_DESIGN.md:350` 注释：「除零、类型转换、断连：保留基线」。
  - `IMPLEMENTATION.md:46`：「（除零、类型转换、断连）丢弃原件并返回基线」。
- **实际行为**：`_stream_full` 确实返回 `bounded`，但调用最终以 `ResourceUnconfirmed`（清理未确认）结束，模型拿不到基线结果。证据是本轮 `pg_terminate_backend` 探针。代码注释是准确的。
- **影响**：只影响文档读者的预期，行为本身是正确的。维护者可能误以为断连后工具仍会返回 ok。
- **最小修复**：在三处删去「连接断开 / 断连」，或改为「连接断开时 `read_database` 仍报告清理未确认（`ResourceUnconfirmed`），与基线语句中途断连相同」。修改后重新生成 HTML。
- **顺带的小项（可选）**：
  - 常量说明「`QueryCanceled` 落在自身期限前这个范围内才算自身超时」（`TECH_DESIGN.md:209` 与 HTML）容易读成只有期限前 50 毫秒内才算。代码的判定是「不早于期限前 0.05 秒，包括期限之后」，期限之后才是常见情况。
  - `CODE_DESIGN.md:318` 少了代码中的 `max(1, …)` 下限，`:362` 的 `Returned(done.rows, done.complete)` 少了 `columns` 参数。

### 待验证事项（第四轮）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| N-9 文档措辞 | 待修正 | 三处改写并重新生成 HTML；不需要重新评审代码 |
| HTML 浏览器检查（视觉与交互） | 本轮未执行 | 按技术方案 HTML 阅读规范检查桌面与窄屏 |
| `distributed=True` 跨边界重放、`pnpm test:integration -F agent` 全量、AC-07、AC-12 端到端、旧 Run 恢复时 `POLICY_DIGEST` 的行为 | 未执行，同前几轮 | 不影响代码合并，阻断 Feature 结项 |

## 第三轮复评（增量，2026-11-26）：有条件合并

本节由独立代码评审代理完成。复核范围是第二轮留下的 N-4、N-5 和两个测试缺口，以及相关设计文档的一致性。`design/TECH_DESIGN.html`（N-6）正由另一任务重新生成，本轮没有读取，由主会话另行核对。本节结论替代下文第二轮中 N-4、N-5 的状态，其余内容保持不变。

**结论**：有条件合并。
- N-4、N-5 已关闭。本机 PostgreSQL 探针中，第二轮能复现的 5 个孤儿原件场景都不再产生文件。服务端取消改为返回基线结果。自身期限的部分结果没有被误伤。
- 第二轮的两个测试缺口已关闭。另有一处新缺口：`Published` 的接线（调用方拿不到结果时删除已发布原件）没有仓库用例覆盖，只有本轮探针验证过，见「测试有效性」。
- 本轮新发现 2 个 P2，都不阻断合并：
  - N-7：完整取数在基线 LIMIT 之外遇到运行时错误（除零、非法类型转换等）时，整个调用失败，基线结果已经拿到。PG 已复现。这个问题从首轮实现起就存在，是本轮新发现的。
  - N-8：已知限制窗口的文档描述不准确。按代码，不删除原件的处理是正确的，只需要改写说明。
- 合并条件：负责人对 N-7 作出选择，修复（约 3 行）或登记为已知差异，并按 N-8 修正两处文档。Feature 结项前仍要补齐「待验证事项（第三轮）」中的未执行项。

### 比较对象（第三轮）

- 分支 `practice/lesson-24`，HEAD `0db593d`。`git diff --cached` 为空，改动全部在工作区。
- `git diff --shortstat -- apps .env.example`：18 个文件，489 行新增、25 行删除（第二轮为 366 / 25）。`apps` 下仍是 5 个未跟踪文件。
- 内容指纹：`git diff -- apps .env.example` 加 5 个未跟踪文件内容（按路径排序后拼接），取 SHA-256，结果为 `8c54a320…88afc7b3`（第二轮为 `d542bdcb…b82077`）。
- 关键文件 SHA-256 前 12 位：

| 文件 | 本轮 | 第二轮 |
|---|---|---|
| `tools/builtin/database_query/__init__.py` | `ced0f3b51c66` | `4a51b4c53660` |
| `tools/builtin/database_query/handler.py` | `d6ee1c7295eb` | 未变 |
| `tools/result_store.py` | `50b632351e8d` | 未变 |
| `tests/test_read_tool_result.py` | `a97c3c1f132a` | `3aa8173b9ba4` |
| `tests/test_generic_database_integration.py` | `aeccf31e94fb` | `da1ac2c6ad92` |
| `design/TECH_DESIGN.md` | `6cb5b0e885f4` | `78da87d7180b` |
| `design/CODE_DESIGN.md` | `a0f2904740af` | — |
| `IMPLEMENTATION.md` | `88bd0431dd06` | — |

### 本轮执行的验证

均在 `apps/agent` 下执行，除非另行注明。PostgreSQL 用例使用任务给出的 `AGENT_TEST_*`。Redis 与 Sandbox 未启动。

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `uv run --locked pytest tests/test_result_store.py tests/test_read_tool_result.py -q -p no:cacheprovider` | 0 | 45 passed |
| `uv run --locked pytest tests/test_generic_database_integration.py -k "large_query or slow_full or interrupted_full" -q --durations=6`（本机 PG） | 0 | 6 passed。`slow_full[14]` 4.13 秒，`[400]` 4.02 秒；`interrupted[run_deadline]` 1.52 秒，`[server_cancel]` 1.03 秒，`[stop_at_deadline]` 0.99 秒 |
| `pnpm test -F agent`（仓库根） | 0 | 574 passed，8 skipped。日志在 `/private/tmp/review498/pnpm_test_agent_r3.log` |
| `ruff check src tests`；`ruff format --check src tests` | 0 | All checks passed；318 个文件已格式化 |
| `pyright src/compass_agent/tools src/compass_agent/data_connections/transport.py` | 0 | 0 errors |
| 第二轮探针 `/private/tmp/review498/test_probe_n1_rereview_498.py`（`PYTHONPATH=. uv run --locked pytest <探针> -q -s -p no:cacheprovider`，本机 PG） | 0 | 逐个来源的结果见下表 |
| 新探针 `/private/tmp/review498/test_probe_r3_published_498.py`（同上） | 0 | 覆盖 `Published` 的接线，见「测试有效性」 |
| 新探针 `/private/tmp/review498/test_probe_r3_dataerror_498.py`（同上） | 0 | 复现 N-7 |

本轮没有执行 `pnpm contracts:check`。本轮改动不涉及 DTO 和路由，第二轮已通过。

### N-4：已关闭

修复包括两部分：
- `__init__.py:513`：发布前调用 `control.require_running()`。
- `__init__.py:52-73`、`:433-438`、`:515-516`：`Published` 记录本次已发布的路径。`read_database` 抛出任何 `BaseException` 时调用 `abandon` 删除这些文件。`abandon` 之后才执行的 `keep` 会立即删除新文件。

**探针结果（第二轮同一 SQL，本机 PG）：**

| 来源 | 第二轮 | 本轮 |
|---|---|---|
| 自身预算到期（8 次 0.5 秒、1 次 4 秒） | 部分回执，ref 已登记 | 不变。9/9 返回 `complete=false`、60 行，`finish` 发生在期限后 1.4～3.0 毫秒，清理已确认 |
| 用户停止，距期限 3 秒 | `StopRequested`，无文件 | 不变 |
| 用户停止，期限前 30 毫秒（窗口内） | 3/3 发布孤儿文件 | 3/3 `StopRequested`，`finish=[]`，`discard(60)` 发生在期限前约 25 毫秒，无新文件，`results={}`，清理已确认 |
| Run 剩余 1.5 秒，工具预算 4 秒 | 2/2 发布孤儿文件 | 2/2 `StopRequested`，`finish=[]`，无新文件，清理已确认 |

窗口内的两类场景都由第 513 行的 `require_running` 拦截，没有走到 `Published`，见 `finish=[]`。`Published` 是第二道保护，覆盖不设置 `stop_reason` 的取消来源和 shield 晚到。本轮另用探针单独验证，见「测试有效性」。

**重点时序推演：**
- **shield 任务在调用方离开后才 finish**：`TableSink.finish`（`result_store.py:177`）与 `Published.keep` 都是同步调用，中间没有 `await`，不会被别的协程插入。调用方离开有两种情况。
  - `_settle_connection` 等待 shield 任务期间（最多 5.5 秒）任务完成：先 `keep`，`read_database` 再抛出，`abandon` 删除文件。
  - settle 放弃等待：先 `abandon`，置 `abandoned=True`；任务稍后 `keep` 时立即删除。
  - 两种先后都不会留下文件。探针 B 实测了后一种。
- **`abandon` 与 Journal 记录的一致性**：`abandon` 只在 `query_database_live` 内、`read_database` 抛出时调用（`:436-438`），这时 `recorded` 的 operation 还没有返回。`journal.call` 只在 operation 返回后才 `accept`（`runtime/journal.py:1019-1027`），所以被删除的文件从未被 Journal 记录。反过来，已被 Journal `accept` 的结果，其文件在 `Published` 中不会再被删除。重放走 `saved` 分支直接返回记录（`journal.py:943-953`），不经过 `Published`。两者不会冲突。
- **`require_running` 是否误伤自身期限的部分结果**：
  - 工具级 `CallControl.require_running`（`tools/dispatcher.py:109-112`）先检查父 Run，再检查本调用 20 秒期限。完整取数预算为 4 秒，在 handler 的 8 秒 `perform` 内，到不了 20 秒期限。Run 未临近截止时，第 513 行不会抛出；探针 9/9 的部分结果都正常返回。
  - 只有 `phase_deadline` 等于 Run 截止时，第 513 行才会在部分结果发布前抛出 `StopRequested`。这时 Run 已到期，`commit` 会给出 `run_timeout`，部分结果本来就送不到模型。丢弃部分结果是正确的。

### N-5：已关闭

- `__init__.py:502-508`：在 `deadline - CANCEL_SLACK_S` 之前收到 `QueryCanceled` 时，执行 `sink.discard()` 并 `return bounded`。
- **服务端取消**：这时调用方没有被中断，`read_database` 不进入 `interrupted` 分支。`QueryCanceled` 让事务进入错误状态，`_settle_connection` 回滚到 IDLE，确认清理后返回 `bounded`。handler 中 `governed=False`，按基线路径登记 `resultId`，与基线行为一致。探针 `admin_cancel` 在 1.01 秒后返回 `{"status":"ok","rows":[],"truncated":true,"resultId":…}`，无 ref、无文件，清理已确认。
- **停止和外层取消**：`read_database` 在 `finally` 中无条件抛出 `PhaseCanceled`，返回值被丢弃，停止语义不变。探针 `stop_early` 结果为 `StopRequested`，无文件。

### 已知限制窗口的判断：处理合理，说明需修正（见 N-8）

实施记录第 45 行把以下窗口登记为已知限制：`read_database` 已正常返回，之后 `perform` 或 dispatcher 在返回后的检查中判定停止或超时。在这个窗口里不删除原件，是正确的取舍：
- 返回之后，`recorded` 会先 `accept` 到 Journal，再交回 handler。
- 如果停止原因是 `shutdown`，Run 会进入 `pause_interrupted`（`runtime/durable_service.py:665-666`），恢复时会重放这条记录，需要原件。这时删除反而会让恢复后的回读失败。
- 只有用户停止或 Run 截止时，Run 已终止，原件才会成为孤儿。原件体积有上限，按 D8 的触发条件回收即可。

第二轮待验证项「N-4 情形 (b) 中 `dispatcher.py:302` 的竞态」属于这个窗口，随之归入这条已知限制，不再单独跟踪。

### 第二轮测试缺口：已关闭

| 用例 | 判断 |
|---|---|
| `test_replayed_receipt_survives_a_step_without_read_back` | 已关闭。新增断言 `handle.path == first.path and handle.path.exists()`，并在后续可回读的步骤读第 2,999 行，与源数据逐值比对，根路径算错时会失败。重放返回的是内存对象，没有经过 TypeAdapter；编解码由 `test_journal_round_trips_governed_results_and_old_records` 覆盖，组合起来足够 |
| 期限窗口与 `phase_deadline` 生效的情形 | 已关闭。由 `test_stop_inside_the_deadline_window_publishes_nothing` 和 PG 用例 `[stop_at_deadline]`、`[run_deadline]` 覆盖，见下表 |

### 测试有效性（第三轮）

| 用例 | 约束到的行为 | 缺口 |
|---|---|---|
| `test_cancel_before_the_deadline_keeps_the_baseline` | 期限前 `QueryCanceled` 返回 `bounded` 本身（`result is bounded`），没有文件和临时文件。去掉 N-5 修复后会抛出 `QueryCanceled`，用例失败 | 只直接调用 `_stream_full`；端到端由 `[server_cancel]` 补足 |
| `test_stop_inside_the_deadline_window_publishes_nothing` | 停止落在期限前 20 毫秒，`QueryCanceled` 在期限后到达，走「自身超时」分支。去掉第 513 行后会返回部分结果、不抛异常，用例失败，所以能约束发布前检查 | `QueryCanceled` 的到达时刻在期限之后，不在 `[deadline-0.05, deadline)` 内，但走的是同一分支，不影响结论 |
| `test_abandoned_call_removes_its_published_original` | `Published` 类的语义：先 `keep` 后 `abandon`、先 `abandon` 后 `keep`、幂等、文件不存在时不报错 | 只测这个类本身，没有覆盖 `query_database_live:434-438` 的接线 |
| `test_interrupted_full_stream_leaves_no_original[server_cancel]` | 真实 PG 与 handler：服务端取消后返回基线（`status=ok`、`rows=[]`、`truncated`），无 ref、无文件、3 秒内返回。第二轮实现在这里会返回 `database_query_timeout`，用例能区分 | 无 |
| `[stop_at_deadline]`、`[run_deadline]` | 真实 PG：`StopRequested`，`cleanup_confirmed`，`results={}`，无文件 | 无论 `QueryCanceled` 走早到分支还是晚到分支，结果都相同，这两条用例不能锁定具体走了哪条分支；这一点由单测补足。两条用例都在第 513 行被拦截，不经过 `Published`（探针 `finish=[]`） |

**新缺口（P2 建议，不阻断）：`Published` 的接线没有仓库用例覆盖。**
- 静态推断，未执行变异：去掉 `__init__.py:437` 的 `published.abandon()` 后，现有单测和三个 PG 用例仍会通过。
  - 单测只测 `Published` 类本身。
  - 三个 PG 用例都在发布前就已被丢弃。
- 实施记录第 47 行说「撤掉对应修复后……三个 PG 用例全部失败」。对这处接线，这个说法不成立。它很可能是把几处修复一起撤掉后得到的结果。
- 本轮探针 `test_probe_r3_published_498.py` 验证了接线，均在本机 PG 上执行，退出码 0：
  - 情形 A：完整取数 3,000 行并已发布，把 `_settle_connection` 包装为返回 `False`。调用以 `ResourceUnconfirmed` 结束，`results=[]`，目录中没有 `.jsonl`。
  - 情形 B：调用方被 `asyncio.timeout(0.3)` 取消，`stop_reason` 仍为 `None`，所以第 513 行拦不住。settle 立即放弃等待，读取任务在 0.6 秒后才完成。实测 `finish(complete=True, rows=3000)` 时文件存在，`keep` 后立即被删除，2 秒后目录仍为空。
- 建议：把情形 A 转成仓库用例（PG 或 `StreamCursor` 加假 settle 都可以），断言没有 `.jsonl`。

### 本轮新增发现

#### N-7（P2，非阻断，首轮实现起就存在，本轮新发现）完整取数在基线 LIMIT 之外遇到运行时错误时，整个调用失败

- **位置**：
  - `tools/builtin/database_query/__init__.py:502`：只捕获 `QueryCanceled`。
  - `:517-519`：其他异常执行 `discard` 后上抛。
  - `:445-446`：`psycopg.Error` 被映射为 `database_query_failed`。
  - 与以下陈述不一致：`:460-461` 的 docstring（"The stream never makes the answer worse than the baseline"），以及 `TECH_DESIGN.md:155` 失败路径表中「查询超时 / 失败：与基线相同」。
- **触发条件**：主 Agent（可见工具含 `read_tool_result`，非检索模式）执行的 SQL 在前 51 行之后才会出现运行时错误，例如：
  - 除零；
  - 脏数据上的 `::int`、`::date` 转换；
  - 越界的数值运算。
- **机制**：基线语句带 `LIMIT 51`，PostgreSQL 只计算已输出的行，因此成功。完整取数逐行计算到出错的行时，抛出 `DataError` 一类的 `psycopg.Error`。这类错误不是 `QueryCanceled`，会一路上抛。事务回滚、清理已确认，但已经算好的 `bounded` 被丢弃。
- **证据（已执行，本机 PG）**：探针 `test_probe_r3_dataerror_498.py` 在 `large_fact` 上执行 `SELECT n, 100 / (n - 5000) AS d FROM analytics_978.large_fact`，退出码 0。
  - 可见工具只有 `database_query` 时（基线）：`status=ok`，50 行，`truncated=true`。
  - 主 Agent 可见工具时：`{"status":"error","code":"database_query_failed"}`，无文件，`cleanup_confirmed=True`。
- **影响**：模型拿到的是失败，而不是 50 行预览，需要自己改写 SQL 重试，回答可能变差。不越权，也不留文件。也可以认为，报出错误比返回一个只算了前 51 行的「成功」更诚实。这是产品取舍，但当前代码注释和设计都声称与基线相同。
- **最小修复（二选一，由负责人决定）**：
  - 保持与基线一致：在 `_stream_full` 中把 `except psycopg.errors.QueryCanceled` 之前加一个分支，或放宽为 `except psycopg.Error`。收到非 `QueryCanceled` 的错误时执行 `sink.discard()` 并 `return bounded`。连接已断开等无法清理的情况，仍由 `_settle_connection` 报出 `ResourceUnconfirmed`；停止由 `PhaseCanceled` 丢弃返回值。这两点都不受影响。
  - 保留现状：修改 docstring 和 TECH_DESIGN 失败路径表，写明「完整取数中出现的 SQL 运行时错误按查询失败返回」，并登记为已知差异。
- **复验**：
  - 复跑探针，期望两种可见工具得到相同的基线结构（选第一种修复时）。
  - 补一条单测：`StreamCursor` 在第 120 行抛出 `psycopg.errors.DivisionByZero`，断言 `result is bounded`，且没有文件。

#### N-8（P2，非阻断，文档）已知限制窗口的描述与代码不符

- **位置**：
  - `IMPLEMENTATION.md:45`：「原件无人引用；窗口……宽度为微秒级……由 D8 回收」。
  - `design/TECH_DESIGN.md:267`：风险表孤儿文件行中「宽度为微秒级」。
- **问题**：
  - 在 Durable Run 中，窗口包含 Journal `accept`（`asyncio.to_thread` 写 PG，`journal.py:1019-1027`）、`publisher.flush`，以及 handler 的 `remember_open` 与 `record_source`（`handler.py:204-213`）。窗口宽度是毫秒级，不是微秒级。
  - `accept` 之后原件已被 Journal 引用。`shutdown` 恢复会重放这条记录，需要原件，所以「无人引用」不准确。
  - D8 明确「本次不做物理删除」，「由 D8 回收」应写成「待 D8 触发条件满足后补回收」。
- **影响**：不影响行为。后续维护者如果按文档理解，可能把这个窗口「修复」为删除文件，反而破坏 `shutdown` 恢复后的回读。
- **最小修复**：两处改为类似下面的说法：「查询返回后到 `perform` 或 dispatcher 检查前（含 Journal 提交，毫秒级）判定停止或超时，原件保留。Journal 可能已引用它，`shutdown` 恢复会重放；Run 终止时成为孤儿，待 D8 触发条件满足后回收。」
- **顺带的小项**：
  - `CODE_DESIGN.md` 的 `_stream_full` 骨架与代码有几处不同：带 `values` 参数，调用写作 `writer.open(current_run_id(), ref, base_bytes=…)`、`"tr_" + uuid4().hex`。代码中的写法是 `writer.open(control.id, ref, bounded.id)`、`new_ref()`，且没有 `values`。骨架属于示意，可以顺手对齐。
  - `IMPLEMENTATION.md:37` 仍引用已改名的 `test_cancel_before_the_deadline_publishes_nothing`，可以加注「已改名为 `…_keeps_the_baseline`」。
- **核对结果**：`TECH_DESIGN.md` D7（第 99 行）、§2.1.2 第 3 步（第 140-141 行）、失败路径表新增两行（第 157-158 行），以及 `CODE_DESIGN.md` 第 275-321 行的 `Published` 与 `require_running` 骨架，都与代码一致。

### 待验证事项（第三轮）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| N-6 `TECH_DESIGN.html` 同步 | 本轮未读，由主会话核对 | HTML 包含 D7、D9、N-3、N-4、N-5 的修订（建议一并带上 N-8 的措辞） |
| N-7 处理方式 | 待负责人选择 | 修复并通过复验，或按第二种方式登记 |
| `Published` 接线的仓库用例 | 只有评审探针 | 补用例，或负责人接受只用探针证据 |
| `distributed=True` 跨边界重放、`pnpm test:integration -F agent` 全量、AC-07、AC-12 端到端、旧 Run 恢复时本步工具声明的来源 | 未执行，同上一轮 | 同上一轮；不影响代码合并，阻断 Feature 结项 |

## 第二轮复评（增量，2026-11-26）：有条件合并

本节由独立代码评审代理完成，只复核上一轮留下的 N-1、`_receipt` 重放断言和 N-3。N-2 已由负责人关闭为已知差异，本轮没有复评。本节结论替代下文「复评结论」中 N-1 的状态，其余内容保持不变。

**结论**：有条件合并。
- 重放断言修复与 N-3 设计文档已关闭。
- N-1 的主路径已关闭。行间隙中提前到达的用户停止，现在会丢弃原件、上抛 `StopRequested`，清理也已确认。
- 本机 PostgreSQL 上仍能复现两个残留窗口，见 N-4。另有一处由本次修复引入的基线退化，见 N-5。两者都是 P2，不阻断合并。
- 合并条件：按 N-4、N-5 的最小修复补齐并加用例，或由负责人把两者作为已知限制登记到实施记录。Feature 结项前仍要补齐下文「待验证事项（复评更新）」中的未执行项。

### 比较对象

- 分支 `practice/lesson-24`，HEAD `0db593d`。暂存区为空，改动全部在工作区。
- `git diff --shortstat -- apps .env.example`：18 个文件，366 行新增、25 行删除。上一轮为 359 / 25。`apps` 下仍是 5 个未跟踪文件。
- 内容指纹：`git diff -- apps .env.example` 加 5 个未跟踪文件内容，按路径排序后取 SHA-256，结果为 `d542bdcb…b82077`。上一轮为 `71a40792…53a760c7`。
- 关键文件 SHA-256 前 12 位：

| 文件 | 指纹 |
|---|---|
| `tools/builtin/database_query/__init__.py` | `4a51b4c53660` |
| `tools/builtin/database_query/handler.py` | `d6ee1c7295eb` |
| `tools/result_store.py` | `50b632351e8d` |
| `tests/test_read_tool_result.py` | `3aa8173b9ba4` |
| `tests/test_generic_database_integration.py` | `da1ac2c6ad92` |
| `design/TECH_DESIGN.md` | `78da87d7180b` |

### 本轮执行的验证

均在 `apps/agent` 下执行，除非另行注明。PostgreSQL 用例使用任务给出的 `AGENT_TEST_*`，未启动 Redis 与 Sandbox。

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `uv run --locked pytest tests/test_result_store.py tests/test_read_tool_result.py -q -p no:cacheprovider` | 0 | 43 passed |
| `uv run --locked pytest tests/test_generic_database_integration.py -k "large_query or slow_full" -q --durations=4`（本机 PG） | 0 | 3 passed；`slow_full[14]` 与 `slow_full[400]` 各 4.02 秒 |
| `pnpm test -F agent`（仓库根） | 0 | 572 passed，8 skipped |
| `ruff check src tests`；`ruff format --check src tests` | 0 | All checks passed；318 个文件已格式化 |
| `pyright src/compass_agent/tools src/compass_agent/data_connections/transport.py` | 0 | 0 errors |
| `pnpm contracts:check`（仓库根） | 0 | Contracts match their Python source |
| 探针 `/private/tmp/review498/test_probe_n1_rereview_498.py`（本机 PG，`PYTHONPATH=. uv run --locked pytest <探针> -q -s -p no:cacheprovider`） | 0 | 逐个来源的结果见下文 N-1 表 |
| 同一探针，设 `ONLY_ADMIN=1` | 0 | 服务端 `pg_cancel_backend` 场景，见 N-5 |
| 探针 `/private/tmp/review498/test_probe_replay_root_498.py` | 0 | 用 Journal 编解码重放，见「重放断言」节 |

N-1 探针复用上一轮的 SQL：先快速返回 60 行、每行约 9 KB，随后进入长时间计算，基线有界行数为 0。探针包装了 `query_database_live` 入口与 `TableSink.finish/discard` 来记录时间，没有改动受审代码。

### N-1 复核：部分关闭

修复位于 `tools/builtin/database_query/__init__.py:468-473`。收到 `QueryCanceled` 时，如果 `loop.time() < deadline - CANCEL_SLACK_S`，就判为外部取消并上抛；外层 `except BaseException` 随后丢弃原件。

**自身期限判定没有误判。**
- 静态推演：`remaining` 在 `SET LOCAL` 之前计算，`int()` 取整最多少算 1 毫秒。服务端从收到流式语句后才开始计时，因此 statement_timeout 的实际触发时刻不早于 `deadline - 1 ms` 加一次往返。客户端只会更晚观察到这个错误，事件循环调度延迟也只会让观察时刻更晚，不会早于 `deadline - 0.05`。
- 连接级 5 秒 statement_timeout 不会抢先触发：`SET LOCAL` 的值不超过 `READ_SOFT_DEADLINE_S` 的 4,000 毫秒，`soft_deadline_s` 只有测试会覆盖。
- 32 MiB 上限触发 `break` 后，psycopg 3.3.6 的 `stream()` 在 `finally` 中排空时会吞掉异常（`cursor_async.py:180-198`），所以不会把上限触发变成 `QueryCanceled` 上抛。
- 实测：9 次自身预算到期（8 次 0.5 秒预算、1 次 4 秒预算）中，`finish` 的时刻都在期限之后 1.5～3.1 毫秒，全部返回 `complete=false`、60 行、ref 已登记的部分回执，清理已确认。
- `test_slow_full_query_never_answers_worse_than_the_baseline` 走真实 PG 和 handler。如果自身超时被误判为外部取消，它会得到 `database_query_timeout`，断言会失败，所以这条用例能约束误判。

**逐个取消来源的结果（本机 PG 探针）：**

| 来源 | 结果 | 结论 |
|---|---|---|
| 自身预算到期 | 部分回执，ref 已登记 | 符合 D7 |
| 连接级 5 秒 statement_timeout | 流式语句已被 `SET LOCAL` 调低，不可达；基线语句超时沿用基线的 `database_query_timeout` | 符合 |
| 用户停止，距期限 3 秒 | `StopRequested`，`discard` 60 行，无新文件，`results={}`，清理已确认 | **N-1 主路径关闭** |
| handler 的 `perform(timeout_s=8)` | 4 秒预算从 `perform` 内开始计时，流式取数在 8 秒前结束；静态推演不可达 | 符合 |
| 用户停止，落在期限前 30 毫秒（`CANCEL_SLACK_S` 窗口内） | 3 次都以 `StopRequested` 结束，但 `finish(False, 60)` 发布了 3 个无人引用的 `.jsonl` | **残留**，见 N-4 |
| Run 截止先于工具预算（Run 剩余 1.5 秒） | 2 次都以 `StopRequested` 结束，各发布了 1 个无人引用的 `.jsonl` | **残留**，见 N-4 |
| 服务端主动取消（期限前 1 秒执行 `pg_cancel_backend`） | 原件已丢弃、无新文件，但整个调用返回 `database_query_timeout` | **基线退化**，见 N-5 |

各场景中，Run 内映射 `context.results` 都为空。

### 重放断言修复：已关闭

- `handler.py:214-218`：`root = writer.root if writer else _result_root(result_root)`。`_receipt`（`handler.py:256-267`）不再要求本步有 writer。
- 写入时 writer 的根也来自 `_result_root(result_root)`（`handler.py:168-170`），两者用同一个函数和同一份配置。原件路径是 `result_path(root, context.control.id, ref)`，`control.id` 就是 Run id（`CallControl.id = parent.id`），重放时也一致。
- 本步不含 `read_tool_result` 时，首次执行不会构造 writer，结果不会被治理（`governed=False`），所以不会走到 `writer is None` 的分支。走到这个分支的只有重放已记录回执的情况。
- 探针 `test_probe_replay_root_498.py` 使用测试里的 `ReplayJournal`（真实 TypeAdapter 编解码）。首步可回读时治理 3,000 行；跨边界后用 `visible_names={"database_query"}` 重放同一步。结果如下：
  - 回执与首次逐字节相同。
  - `ResultHandle.path` 与首次相同，文件存在。
  - 后续可回读的步骤用重放回执中的 ref 读第 2,999 行，内容与源数据一致。
  - 查询只执行一次。
- 现有用例 `test_replayed_receipt_survives_a_step_without_read_back` 只断言 ref 进入 `narrowed.results`，没有校验路径和可读性。根路径算错时它仍会通过，见「其他建议」。

### N-3 复核：已关闭（设计文档）

- `TECH_DESIGN.md:175`（回执）与 `:186`（回读页）的规则和实现一致：
  - 预算分别为 256、1,024 字节，即 `fit_columns(columns, RECEIPT_LIMIT // 2)` 与 `fit_columns(stored.columns, PAGE_LIMIT // 2)`，见 `result_store.py:265,337`。
  - 只在截断时附 `columnCount`，窄表不带该字段，见 `result_store.py:241-248`。
  - `columnCount` 紧跟在 `columns` 之后：回执字典的键顺序是 `columns`、`columnCount`、`ref`；页的键顺序是 `columns`、`columnCount`、`data`。
  - `preview` 与 `data` 仍是全宽数组：`build_receipt:276-277` 与 `read_page` 都不按列截断。
- 精确度说明，不阻断：实现按列名 JSON 数组的序列化字节计算预算，包含引号、逗号和方括号；文档写的是「列名超过 256 字节」。两者含义一致，可以顺手写明「按 JSON 数组序列化字节」。
- `read_tool_result` 的说明文本不补宽表提示，负责人已作为已知差异登记（实施记录第 40 行），本轮不复评。

### 本轮新增发现

#### N-4（P2，非阻断）用户停止落在期限前 50 毫秒内，或 Run 截止先于工具预算时，仍会发布无人引用的原件

- **位置**：
  - `tools/builtin/database_query/__init__.py:430-432`：`deadline = min(budget_end, phase_deadline)`。
  - `__init__.py:468-477`：时间窗判定与 `sink.finish`。
  - `data_connections/transport.py:191-199`：中断后必然抛出 `PhaseCanceled`。
  - `runtime/control.py:222-226`：`perform` 到期时取消 phase。
- **触发条件**：完整取数已收到的行数多于 `bounded.rows`，服务端仍在计算，且满足以下任一条件。
  - (a) 用户停止落在 `[deadline - 0.05, deadline]` 内。
  - (b) 本次调用开始时 Run 剩余时间少于 4 秒，`phase_deadline` 成为生效期限。此时自身期限与外层取消在同一时刻发生。工具级 `CallControl` 的期限是 `now + 20` 秒，正常情况下不会成为生效期限。
- **机制**：
  - 外层取消使 `read_database` 进入 `interrupted` 分支，并调用 `cancel_safe`。
  - 受 shield 保护的 `read` 任务在 `deadline - 0.05` 之后才收到 `QueryCanceled`，于是按自身超时处理：`finish(complete=False)` 执行 fsync 并 `os.replace`，发布原件。
  - `read_database` 随后无条件抛出 `PhaseCanceled`，返回值被丢弃，ref 从不进入 `context.results`，也不进入 Journal。
  - 情形 (b) 中，即使服务端恰好在 Run 截止前几毫秒触发，`_settle_connection` 的回滚和关闭也会越过截止时刻，结果同样被丢弃。如果结果碰巧在工具期限前返回，`dispatcher.py:302` 仍可能把它记为 `tool_timeout`，此时 ref 已登记在 Run 映射里，模型却拿不到。这个竞态只做了静态推演，没有复现。
- **证据（已执行，本机 PG）**：情形 (a) 3/3 复现，`finish` 在期限前 26 毫秒；情形 (b) 2/2 复现，`finish` 发生在 Run 截止时刻。每次都新增 1 个 `.jsonl`，`results={}`，清理已确认。
- **影响**：与原 N-1 相同，只是触发面窄得多。每次最多 32 MiB 不可达的落盘数据，D8 不做物理删除，目录权限 0700，不越权。情形 (b) 是确定性的：Run 临近截止时发起的大查询，每次都会留下孤儿文件。
- **归因**：属于 N-1 的残留，由本次修复的时间窗判定方式决定。
- **最小修复（任选其一）**：
  - 推荐：在 `query_database_live` 中记录 `_stream_full` 已发布的路径；`read_database` 抛出任何 `BaseException` 时删除该文件并上抛。这与取消来源和时序都无关，可以同时覆盖 (a)、(b) 和后续新增的取消来源。
  - 较小的改法：`sink.finish` 前加一次 `control.require_running()`，可以覆盖 (a) 和已标记的 Run 截止。同时让 `phase_deadline` 生效时，期限取 `phase_deadline` 减去清理余量（例如 1 秒），或直接跳过完整取数，以避开 (b) 的同刻竞态。
- **复验**：
  - 复跑 `test_probe_n1_rereview_498.py`，`stop_in_slack*` 与 `run_deadline*` 都不应新增 `.jsonl`。
  - 补一条单测：给 `RunControl` 设 `lifetime_s` 小于预算，用 `StreamCursor` 在期限后抛出 `QueryCanceled`，断言调用以 `StopRequested` 结束、`tmp_path` 中没有 `.jsonl`。

#### N-5（P2，非阻断，本次修复引入）期限前的服务端取消让整个调用失败，基线结果本来已经拿到

- **位置**：`tools/builtin/database_query/__init__.py:471-472` 上抛，`:410-411` 映射为 `database_query_timeout`。
- **触发条件**：调用方仍在等待时，完整取数语句在期限前被服务端取消，例如 DBA 执行 `pg_cancel_backend`，或连接池、运维脚本发出取消。
- **机制**：这类取消不是外部中断，`read_database` 不会进入 `interrupted` 分支。上抛的 `QueryCanceled` 一路传到 `query_database_live`，被映射为超时错误，已经算好的 `bounded` 结果也被丢弃。基线没有第二条语句，不存在这个失败窗口。上一轮实现在这种情况下会返回部分结果或基线结果。
- **证据（已执行，本机 PG）**：期限前 1 秒 `pg_cancel_backend` 命中流式语句，调用 1.01 秒后返回 `{"status":"error","code":"database_query_timeout"}`，原件已丢弃，清理已确认。
- **影响**：发生频率低，但违背了 D7 中「完整取数不让回答比基线差」的约定（AC-10）。
- **最小修复**：期限前收到 `QueryCanceled` 时，执行 `sink.discard()` 并 `return bounded`，不再上抛。停止和外层取消照样会由 `read_database:198-199` 抛出 `PhaseCanceled` 并丢弃返回值，所以这个改动不会改变停止语义，也不会留下文件。
- **复验**：`ONLY_ADMIN=1` 复跑探针，期望返回基线结构（`rows`、`truncated`），且没有 ref 和文件。`test_cancel_before_the_deadline_publishes_nothing` 相应改为断言返回 `bounded`、没有文件。

#### N-6（P2，非阻断，文档）`TECH_DESIGN.html` 没有随 Markdown 修订

- **位置**：`design/TECH_DESIGN.html`，修改时间 01:12；`design/TECH_DESIGN.md` 修改时间 05:45。
- **证据**：在 HTML 中检索「连接、基线语句与完整取数共用」「无回读调用方」「丢弃原件」「columnCount」，均无命中。D7、D9 与 N-3 的修订都不在 HTML 里。
- **影响**：阅读 HTML 版的人会看到 P1-1 修复前的方案。项目规则要求 HTML 与 Markdown 一致。
- **最小修复**：用 `my-render-design-html` 从当前 Markdown 重新生成，或在 HTML 顶部标注其已过期。

### 测试有效性评估

| 用例 | 约束到的行为 | 缺口 |
|---|---|---|
| `test_cancel_before_the_deadline_publishes_nothing` | 期限远未到时收到取消：上抛，`.jsonl` 与 `.tmp-*` 都为空 | 只直接调用 `_stream_full`，没有经过 `read_database` 与停止路径；没有覆盖窗口边界和 `phase_deadline` 生效的情形 |
| `test_statement_timeout_never_returns_less_than_the_baseline` | 模拟取消发生在期限后 50 毫秒：0 / 50 行回落基线，500 行返回部分结果；`SET LOCAL` 毫秒值在 (0, 300] | 模拟时刻比真实服务端晚约 47 毫秒，不能证明临界附近的判定；真实临界行为由 PG 用例 `slow_full` 补足 |
| `test_slow_full_query_never_answers_worse_than_the_baseline` | 真实 PG、handler 全路径：自身超时不被误判，回答不差于基线，没有文件 | 只覆盖行数不多于基线的情形；行数多于基线时的部分回执只在探针中验证过 |
| `test_exhausted_budget_skips_the_full_stream` | 剩余预算不足时不执行 `SET LOCAL`，也不开始流式取数 | 无 |
| `test_replayed_receipt_survives_a_step_without_read_back` | 重放到不含回读工具的步骤时不再因断言崩溃，ref 进入映射 | 没有断言路径与首次一致，也没有断言可回读；不是 Journal 编解码重放 |

### 待验证事项（本轮更新）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| 部署回退或目录变化后的恢复（上一轮） | `assert writer is not None` 崩溃已关闭，有探针证据。旧 Run 恢复时本步工具声明的来源，以及 `POLICY_DIGEST` 与 PromptOps 的发布顺序，仍未验证 | 同上一轮 |
| `distributed=True` 跨边界重放 | 未执行；本机没有 Redis | 同上一轮 |
| `pnpm test:integration -F agent` 全量 | 未执行；依赖 Redis 与 Sandbox 的用例受阻 | 环境齐备后全量通过 |
| AC-07「本 Run 来源授权失效」、AC-12 端到端 | 未执行 | 同上一轮 |
| N-4 情形 (b) 中 `dispatcher.py:302` 的竞态 | 只做了静态推演 | 按 N-4 修复后不需要单独验证 |

### 其他建议

- `test_replayed_receipt_survives_a_step_without_read_back` 补两条断言：`narrowed.results[ref].path == context.results[ref].path`，以及之后可回读的步骤能读到正确的行。可以直接参考 `test_probe_replay_root_498.py`。
- 期限判定依赖 `CANCEL_SLACK_S` 的时间窗。如果采用 N-4 的推荐修复（中断时删除已发布的文件）和 N-5 的修复（期限前返回 `bounded`），时间窗只用于区分「部分结果」与「回落基线」，误判的代价也只剩比基线差的那一种，可以保留。

---

## 复评结论：有条件合并

首轮 P1-1、P1-2、P2-1～P2-3 均已在代码中关闭，P2-4 按已知限制保留。依据是实际代码、新增用例和本机 PostgreSQL 复跑，没有只依据实施记录。

复评新增 1 个 P2 行为回归（N-1）和 2 个 P2 文本与文档问题（N-2、N-3），都不阻断合并。成立条件：
- **N-1**：修复后补一条用例；或由负责人确认作为已知限制登记到实施记录。N-1 是这次修复新引入的，修复只需改两三行。
- 首轮遗留的待验证项（`distributed=True` 重放、AC-12 端到端、`pnpm test:integration -F agent` 全量）不影响代码合并。它们阻断 Feature 结项，必须有当期通过证据。

## 复评范围与基线

- 分支 `practice/lesson-24`，HEAD `0db593d`。暂存区为空，改动全部在工作区。
- 修改 18 个文件：`git diff --shortstat -- apps .env.example` 为 359 行新增、25 行删除。首轮为 287 / 25。
- 新增文件仍是 5 个，与首轮相同。
- 复评时的内容指纹：`git diff -- apps .env.example` 加 5 个新文件内容的 SHA-256 为 `71a40792…53a760c7`。首轮为 `c59dfe00…f917a`。
- 重点复核了以下代码：
  - `tools/builtin/database_query/__init__.py:301-484`：`query_database_live` 与 `_stream_full`。
  - `tools/builtin/database_query/handler.py:161-178,251-274`：writer 门控与 `_receipt`。
  - `tools/builtin/read_tool_result/__init__.py:94-102`：异常映射。
  - `tools/result_store.py:241-281`：`fit_columns` 与 `build_receipt`。
  - `data_connections/transport.py:91-201`：`_settle_connection` 与 `read_database`。
  - `runtime/subagent.py:86-87,260-268` 和 `runtime/control.py:196-260`：子 Agent 可见工具与停止路径。

## 复评执行的验证

均在 `apps/agent` 下执行。PostgreSQL 用例使用任务给出的 `AGENT_TEST_*`，未启动 Redis。

| 命令 | 结果 |
|---|---|
| `uv run --locked pytest tests/test_result_store.py tests/test_read_tool_result.py -q` | 41 passed，退出码 0 |
| `uv run --locked pytest tests/test_generic_database_integration.py -k "large_query or slow_full" -q --durations=5` | 3 passed，退出码 0；`slow_full[14]` 与 `slow_full[400]` 均为 4.02 秒 |
| `pnpm test -F agent`（仓库根） | 570 passed，8 skipped |
| `ruff check src tests`、`ruff format --check src tests` | 通过；318 个文件已格式化 |
| `pyright src/compass_agent/tools src/compass_agent/data_connections/transport.py` | 0 errors |
| `pnpm contracts:check`（仓库根） | Contracts match their Python source |
| 探针 `/private/tmp/review498/test_probe_budget_498.py`（本机 PG） | 正常大查询不受 4 秒共用预算影响：1 万行 0.09 秒完整；10 万行 0.39 秒完整；30 万行（18.8 MB）1.04 秒完整；53.5 万行 1.76 秒触发 32 MiB 上限，`complete=false` |
| 探针 `/private/tmp/review498/test_probe_cancel_498.py`（本机 PG） | 自身预算：4.01 秒返回 `complete=false` 的部分回执，ref 已登记，符合 D7。用户停止：每行约 9 KB、取到 60 行后进入长计算，此时 `request_stop("user")`，调用以 `StopRequested` 结束且清理已确认，但磁盘上多出一个无 ref 引用的 `.jsonl` 原件，复现了 N-1 |

另行执行过 `uv run --locked pytest -q`，因为当前 shell 未设置 `AGENT_TEST_DATABASE_URL`，集成文件产生 132 个 `KeyError` 收集错误。`pnpm test -F agent` 会排除这些集成文件，所以上述错误不算失败。

## 首轮发现的复核结论

| 发现 | 复核结论 | 依据 |
|---|---|---|
| P1-1 慢查询降级或超时 | **已关闭** | 下文 P1-1 节 |
| P1-2 子 Agent 回执不可读 | **已关闭（方案 B）** | 下文 P1-2 节 |
| P2-1 预览漏行 | **已关闭** | `__init__.py:462-466` 先追加 preview，再判断期限。`test_row_that_reaches_the_deadline_is_previewed` 断言保存 2 行、预览 2 行 |
| P2-2 宽表超预算 | **已关闭**，残留见 N-3 | `result_store.py:241-248,265,337`：回执列名预算 256 字节，页列名预算 1,024 字节，超出时附 `columnCount`。`test_wide_tables_keep_receipts_and_pages_within_budget` 断言回执 ≤512、页 ≤2,048、`columnCount=100`，窄表不带该字段 |
| P2-3 非 ModelError 异常 | **已关闭** | `read_tool_result/__init__.py:97-102`：`StopRequested`、`ExecutionError`（含 `ToolRejected`）、`ResourceUnconfirmed`、`TimeoutError` 照常上抛。`PhaseCanceled` 与 `CancelledError` 属于 `BaseException`，不会被捕获，`current()` 取消时抛出的 `PhaseCanceled` 也能正常上抛。其余异常记录日志，并返回 `source_authorization_unavailable`。参数化用例 `auth_error` 覆盖 `RuntimeError` |
| P2-4 事件循环阻塞 | **保留为已知限制** | 未改动，实施记录已登记 |

## AC 对应

| AC | 首轮状态 | 复评状态 | 证据 |
|---|---|---|---|
| AC-01 | 已证实 | 已证实 | 单测与 PG 集成用例 |
| AC-02 | 已证实 | 已证实 | 同首轮 |
| AC-03 | 已证实 | 已证实 | 单测加 PG 一万行逐值比对；预算探针 30 万行完整 |
| AC-04、AC-05 | 已证实 | 已证实 | 单测 |
| AC-06 | 部分 | 部分 | 仍未在 `distributed=True` 下运行 |
| AC-07 | 部分 | 部分 | 非 `ModelError` 异常已补用例。「本 Run 来源授权失效」仍无注入用例 |
| AC-08 | 已证实 | 已证实 | 故障注入 |
| AC-09 | 部分 | 已证实 | statement_timeout 与预算路径在 PG 上返回部分结果或基线，不再整体失败。停止路径的副作用见 N-1 |
| AC-10 | 部分 | 已证实 | P1-1、P1-2 已关闭；PG 上三种 SQL 的 `rows/truncated/source_ref` 与基线一致；子 Agent 与检索模式保持基线行为。子 Agent 的工具说明文本与行为不一致，见 N-2 |
| AC-11 | 部分 | 已证实 | 目录与提示词测试、lint、pyright、`contracts:check` 本次复跑通过 |
| AC-12 | 未覆盖 | 未覆盖 | 端到端未执行 |

---

## 首轮内容（2026-11-26，保留原文，复核结论附在各节末尾）

### 首轮范围与基线

- 分支 `practice/lesson-24`，HEAD `0db593d`。暂存区为空，改动全部在工作区。
- 修改 18 个文件：`git diff -- apps .env.example` 为 287 行新增、25 行删除。
- 新增 5 个文件：`tools/result_store.py`、`tools/builtin/read_tool_result/__init__.py`、`prompts/tools/read_tool_result.json`、`tests/test_result_store.py`、`tests/test_read_tool_result.py`。
- 评审时的内容指纹：`git diff -- apps .env.example` 加上述 5 个新文件内容的 SHA-256 为 `c59dfe00…f917a`。
- 评审代理复跑了 `tests/test_result_store.py` 和 `tests/test_read_tool_result.py`，32 项通过；又用本机 PostgreSQL 探针复现了 P1-1，探针位于 `/private/tmp/review498/`，未改动受审文件。lint、typecheck 和 `contracts:check` 本次没有复跑，最近一次通过结果见实施记录。

### 首轮结论：修改后重新审查

存储、回执、回读、Journal 编解码和权限隔离的主体实现正确，测试也确实约束了契约。但有两处相对基线的行为回归，违背 BR-09 / AC-10 的兼容要求：
- **P1-1**：已在真实 PostgreSQL 上复现。
- **P1-2**：有确定的代码证据。

两处都要修复后复评。

已核对、未发现问题的部分：
- `TableSink.observed` 与 `observation()` 逐字节一致，含 0 行、reserve 和列来源。
- `finish` 各分支，以及写盘失败后的句柄与临时文件清理。
- 页预算、片段续读和 cursor 异常覆盖。
- 跳出循环后由 `aclosing` 与 `_settle_connection` 协作回滚，已在 PG 上确认。
- `recorded` 内用 `uuid4` 生成的 ref 是确定的。
- `read_tool_result:{call_id}` 的 Journal key 不与其他调用冲突。
- 文件路径不可由模型控制，`python_analysis` 拿不到 ref。
- `tool.finished` 保持基线含义；语义注册模式下回执合并正确。

### P1-1（阻断）完整取数没有和工具预算对齐，基线可答的查询被降级或超时

- **位置**：`tools/builtin/database_query/__init__.py:422,436`，`tools/builtin/database_query/handler.py:174`。
- **触发条件**：带 LIMIT 时很快、去掉 LIMIT 后很慢的查询，例如大表的 ORDER BY、稀疏过滤、交叉连接。
- **机制**：
  - 软期限从流式取数开始时才计时，且只在收到一行时检查，没有扣除基线语句已经用掉的时间。
  - `perform(timeout_s=8)` 要同时容纳两条语句。
  - 流式语句被 statement_timeout 取消，或被 `require_running` / 超时打断时，整个调用失败，不会回落到已经拿到的有界行。
- **复现（已执行，本机 PG）**：
  - 中等负载：基线 0.13 秒返回 50 行（truncated）。新实现 5.14 秒后返回 `returnedRows=1, complete=false, preview=[]`。
  - 较重负载：基线 3.47 秒返回 50 行。新 handler 在 8.01 秒抛出 `TimeoutError`，dispatcher 记为 `tool_timeout/unconfirmed` 并隔离执行槽位，同时留下一个无人引用的原件文件。
- **影响**：模型拿到的信息少于基线，甚至整个工具失败。提示词删掉了「设置 LIMIT」的建议，会放大这个问题。
- **最小修复**：
  1. 流式期限按 `perform` 的剩余时间计算，并在流式语句前执行 `SET LOCAL statement_timeout` 为剩余毫秒数。
  2. 在 `_stream_full` 内捕获 `QueryCanceled` 与超时，按部分结果处理。
  3. 提前停止且保存的行数不多于 `bounded.rows` 时，丢弃原件，回落到基线观察。
- **复验**：用探针 SQL 走 handler，结果不少于基线的 50 行且不超时；补一条集成用例。

**复评结论：已关闭。**

修复内容（`__init__.py`）：
- `:309`：预算从 `query_database_live` 入口开始计时。
- `:429-434`：期限取预算与 `phase_deadline` 的较小值，剩余不足 0.1 秒时直接返回基线。
- `:436`：`SET LOCAL statement_timeout` 设为剩余毫秒数，下限 1 毫秒。连接级默认为 5,000 毫秒，这里只会调低，不会放宽。
- `:467-471`：捕获 `QueryCanceled`；取到的行数不多于 `bounded.rows` 时丢弃原件、返回基线。

逐项核对：
- **事务状态**：QueryCanceled 后事务处于 INERROR。`read` 正常返回后，`_settle_connection`（`transport.py:141-147`）执行 rollback 并确认回到 IDLE。PG 探针中自身预算路径正常返回，没有出现 `ResourceUnconfirmed`。
- **正常大查询**：预算探针显示，本机 30 万行在 1.04 秒内完整保存，先触发的是 32 MiB 上限，4 秒共用预算没有造成不必要的截断。如果连接很慢，或基线语句本身就要 2 秒以上（例如无索引的全量排序），完整取数的时间会被压缩，此时回落基线或返回部分结果，都不会比基线差。这是设计上的取舍，D7 已写明。
- **ref 生成**：回落时 `new_ref()` 已消耗一个确定性 uuid。`Journal.identifier` 按 `recorded` 的 key 路径计数（`journal.py:158-161`，`journal.call` 在 `execution_scope(key)` 内运行 operation），不影响其他调用；重放直接读 Journal，不再调用 live。
- **测试约束**：
  - `test_slow_full_query_never_answers_worse_than_the_baseline[14/400]` 用首轮的探针 SQL 走 handler，断言耗时 <6 秒、50 行、`truncated=true`、无 ref、目录中没有 `.jsonl` 和 `.tmp-*`。复跑耗时均为 4.02 秒。
  - 集成用例中的 `late`（`soft_deadline_s=0`）断言没有剩余预算时跳过完整取数、不建目录。
  - `test_statement_timeout_never_returns_less_than_the_baseline` 覆盖 0 / 50 / 500 行取消，并断言 `SET LOCAL` 的毫秒值在 (0, 4000] 内。

新问题见 N-1：用户停止或外部取消同样会以 `QueryCanceled` 的形式出现，被当成了自身超时处理。

### P1-2（阻断）子 Agent 与工作流子节点会收到无法回读的回执

- **位置**：`runtime/subagent.py:27,86,268`，`tools/builtin/database_query/handler.py:161-166`。
- **机制**：
  - `CHILD_TOOLS = {"database_query"}`，子 Agent 没有 `read_tool_result`。
  - handler 只要不是检索模式就构造 writer，子 Agent 的大结果也会被治理，只返回 0～5 行预览和一个 ref，原件写进随后丢弃的 `results={}`。
  - `database_query` 的说明文本却指示模型去用 `read_tool_result`。
- **影响**：子 Agent 和 workflow 子任务拿到的数据从基线的 50 行降到 0～5 行，并留下孤儿文件。
- **证据状态**：静态推断，代码证据确定，主会话已复核 `subagent.py:27,86`。现有测试只覆盖主 Run，或使用 `query=` 注入，所以没有发现这个问题。
- **最小修复（二选一，待负责人选择）**：
  - A：`CHILD_TOOLS` 加入 `read_tool_result`。子 Agent 的映射本身独立，隔离不变。
  - B：子 Agent 上下文不传 writer，子 Agent 保持基线；PRD §7 已把子 Agent 回报接入列为不包含。
- **复验**：补一条子 Agent 大结果用例，断言能回读（A）或与基线行数一致（B）。

**复评结论：已关闭（负责人选择方案 B）。**

- **门控**：`handler.py:164-170` 只在 `READ_TOOL_RESULT in context.visible_names` 且不是检索模式时构造 writer。
- **子 Agent 与工作流子任务**：`subagent.py:86` 的可见工具是 `CHILD_TOOLS ∩ visible_names`，只有 `database_query`；工作流子任务（`workflow_tools.py:81`）也经 `subagent.run` 执行，结果相同。
- **确定性**：门控取决于本步工具声明，不取决于时间或运行状态。主 Run 的 query / analyze 阶段同时声明 `database_query` 与 `read_tool_result`（`assembly.json` 的 finance `base`、`profiles.py:197-221`）；generate 阶段两者都不声明。语义注册模式只在 `base` 之上追加能力，不会去掉 `read_tool_result`。多步 Run 中，每一步都按该步声明独立判断。
- **重放**：重放读的是 Journal 中已记录的结果。门控只决定首次执行时是否传 writer。
- **用例**：`test_callers_without_read_back_keep_the_baseline` 用两组不含 `read_tool_result` 的可见集断言：50 行、`truncated=true`、有 `resultId`、无 ref、`seen == [None]`、目录为空。这条用例直接约束 handler 门控；`CHILD_TOOLS` 的取交集是静态代码，没有经过真实 SubAgent 端到端验证。
- **文档**：PRD §7 已登记推迟项和退出条件（第 25 课），TECH_DESIGN D9 已同步。
- **残留**：子 Agent 看到的 `database_query` 说明文本仍按回执和 `read_tool_result` 描述，见 N-2。

### 首轮 P2（非阻断）

1. **预览漏行**：`__init__.py:436-440`，触发软期限的那一行已经保存，但没有进入 preview。把 preview 追加移到期限判断之前。
2. **宽表超预算**：`result_store.py:260-263`，宽表的 `columns` 本身超过 512 字节时回执会超预算；`columns` 超过 2,048 字节时，读页每页都会超预算。建议截断列名并附上列数，补一条用例。
3. **非 ModelError 异常**：`read_tool_result/__init__.py:92` 只捕获 `ModelError`。`current()` 抛出的其他异常会落到 dispatcher 的 `tool_failed/unconfirmed`。这与基线 `database_query` 同构，建议统一映射为 `source_authorization_unavailable`。
4. **事件循环阻塞**：写文件与 `fsync` 都在事件循环线程中同步执行，最多 32 MiB，会阻塞同进程的其他 Run。上限内可接受，记为已知限制。

**复评结论**：1～3 已关闭，4 保留为已知限制，依据见「首轮发现的复核结论」表。

---

## 复评新增发现

### N-1（P2，非阻断，本次修复引入）用户停止或外部取消落在行间隙时，会发布无人引用的原件

- **位置**：
  - `tools/builtin/database_query/__init__.py:467-472`：`QueryCanceled` 一律按部分结果处理，随后调用 `sink.finish`。
  - `data_connections/transport.py:119-121,191-199`：中断时 `cancel_safe` 取消服务端语句。
- **触发条件**：同时满足以下三点。
  - 完整取数已收到的行数多于 `bounded.rows`。
  - 服务端正在计算，暂时没有新行到达。
  - 此时发生外部中断：用户停止 `request_stop`（经 `control.py:191` 取消 phase），或 `CallControl.perform` 的 `asyncio.timeout`、Run 截止触发取消。
- **机制**：
  1. 外部取消使 `read_database` 进入 `interrupted` 分支。
  2. `_settle_connection` 发出 `cancel_safe`，受 shield 保护的 `read` 任务在 `cursor.stream` 处收到 `QueryCanceled`。
  3. `_stream_full` 无法区分这是自身的 `statement_timeout` 还是外部取消，于是执行 `finish(complete=False)`，fsync 并 `os.replace` 出正式原件。
  4. 外层随后抛出 `PhaseCanceled → StopRequested`，结果被丢弃，ref 没有登记到 `context.results`，也没有写入 Journal。
  - 首轮实现中，`QueryCanceled` 会走 `except BaseException: sink.discard()`，不会留下文件。所以这是修复引入的回归。
  - 如果被取消时服务端缓冲区里还有行，这些行会先于错误送达，循环内的 `require_running` 抛出 `StopRequested` 并 discard。这条路径已在探针中确认会正常 discard。
- **证据（已执行，本机 PG）**：探针 `/private/tmp/review498/test_probe_cancel_498.py` 用每行约 9 KB 的 60 行 `UNION ALL` 一段长计算，基线有界行为 0。在 1.5 秒时停止，调用以 `StopRequested()` 结束，`cleanup_confirmed=True`，`context.results == {}`，磁盘新增 `tr_63362abd….jsonl`，跟踪显示 `FINISH False 60`。
- **影响**：
  - 用户已经停止的查询，仍有最多 32 MiB 的数据被持久化，且在 Run 内不可达。D8 本次不做物理删除，这类文件会一直留在磁盘上。
  - 停止路径上会同步执行一次大文件 fsync，延长停止耗时，并阻塞事件循环（叠加 P2-4）。
  - 权限隔离不受影响：目录权限 0700，ref 没有登记，模型和 `python_analysis` 都拿不到。
- **最小修复**：只在自身期限到达时把 `QueryCanceled` 当作部分结果，其余情况丢弃原件并上抛。例如在 `except psycopg.errors.QueryCanceled` 中，当 `loop.time() < deadline - 0.05` 时 `raise`；服务端的 statement_timeout 从语句开始计时，触发时 `loop.time()` 已越过 `deadline`。不要用错误消息文本区分，它受 `lc_messages` 影响。
- **复验**：
  - 单测：`StreamCursor` 在期限远未到时抛出 `QueryCanceled`，且已收到的行数多于基线，断言异常上抛、`tmp_path` 中没有 `.jsonl`。现有 `test_statement_timeout_never_returns_less_than_the_baseline` 在预算未到时就模拟超时，改为时间判断后，需要把它的 `budget_end` 设为已过期，或让模拟取消发生在期限之后。
  - PG：复跑上述探针，断言没有新增文件。

### N-2（P2，非阻断）保持基线的调用方仍收到按回执描述的 `database_query` 说明

- **位置**：
  - `prompts/tools/database_query.json:5`：「小结果直接返回，大结果返回……原件引用」「使用 read_tool_result」，并删除了「最多返回 50 行、4 KiB」。
  - `runtime/subagent.py:86-87`：子 Agent 用同一份 registry 定义。检索模式的 `READ_TOOLS` 也包含 `database_query`。
- **触发条件**：子 Agent、工作流子任务或检索模式 Run 查询大结果。
- **影响**：
  - 这些调用方实际拿到的是基线 50 行加 `truncated=true`，没有 `read_tool_result` 可用。说明文本与行为不一致，模型可能尝试调用不存在的工具，被拒为 `tool_not_exposed`。
  - 说明中不再给出「50 行」上限，模型也可能把截断的样本当成完整数据来概括。`truncated` 字段仍然存在，这能缓解一部分风险。
  - 首轮 P1-2 的「机制」一项已经指出了这段文本；方案 B 关闭了行为问题，文本问题没有处理。
- **最小修复（二选一）**：
  - 说明改为中性表述：「结果为原文、带 `truncated` 的有界行，或带 ref 的回执，以返回字段为准；只有回执带 ref 时才可回读」。
  - 子 Agent 与检索模式使用不提回读的变体。
  - 两种方式都要随 PromptOps 发布，并核对 `POLICY_DIGEST`。
- **复验**：`test_prompt_assets` / `test_prompt_format` 通过；子 Agent 声明中不出现回读指引，或文本同时覆盖两种返回形态。

### N-3（P2，非阻断）`columnCount` 与列名截断没有写入设计和提示词，回读页无法取到被截断的列名

- **位置**：
  - `tools/result_store.py:241-248`。
  - TECH_DESIGN 回执字段（§2.3，第 122、168、171、182 行附近）。
  - `prompts/tools/read_tool_result.json:5`。
- **问题**：
  - 回执与回读页的字段契约里新增了 `columnCount`，同时 `columns` 可能只是前缀。但设计和工具说明都没有说明这一点。
  - 回读页的 `data` 仍是全宽数组。列名超过 1,024 字节时（约 45 列以上的长列名表），后面各列的值找不到对应列名，模型也没有入口去取剩余列名。
- **影响**：只影响超宽表的可用性，不越权，也不丢数据。模型可以改为选列查询来绕过。
- **最小修复**：
  - TECH_DESIGN 回执与页格式补上 `columnCount` 的语义（出现即表示 `columns` 是前缀）。
  - `read_tool_result` 说明补一句：列名被截断时，可按所需列重新查询。
  - 是否增加列名分页，留到后续需求决定。
- **复验**：文档链接与提示词测试通过。

## 待验证事项（复评更新）

| 事项 | 状态 | 完成条件 |
|---|---|---|
| `distributed=True` 跨边界重放 | 未执行；需要 Redis（56379），本机未启动 | 启动 Redis 后运行 `pnpm test:integration -F agent` 中的分布式重放用例，确认 `results` 回填、不重复查询 |
| 停止与外部取消的清理和孤儿文件（首轮遗留） | 已执行，发现 N-1 | 修复 N-1 后复跑探针，断言没有新增文件 |
| 部署回退或目录变化后的恢复 | 未执行 | 已记录治理结果的 Run，恢复时如果本步可见工具已不含 `read_tool_result`，`handler.py:255` 的 `assert writer is not None` 会让该工具调用失败。需要和 `POLICY_DIGEST`、PromptOps 发布顺序一起验证，确认旧 Run 恢复时本步工具声明来自原步骤，不是按当前目录重算 |
| `pnpm test:integration -F agent` 全量 | 未执行；其中依赖 Redis 与 Sandbox 的用例受阻 | 环境齐备后全量通过 |
| AC-07「本 Run 来源授权失效」 | 无注入用例 | 补用例，或在实施记录中注明由 `require_run_sources` 覆盖 |
| AC-12 端到端 | 未执行 | 按任务表的 T9 题卡执行并记录实际结论 |

## 其他建议

- 回执或日志中记录提前停止的原因（容量上限、期限、超时），便于排查。首轮已提，仍未处理。
- 软期限已改用事件循环时钟，与 `control.phase_deadline` 一致。首轮这条建议已采纳。

## 处理记录

| 日期 | 事项 | 状态 |
|---|---|---|
| 2026-11-26 | 首次代码评审 | 修改后重新审查；P1-1、P1-2 待修复，P1-2 修复方式待负责人选择 |
| 2026-11-26 | 修复 P1-1、P1-2（用户选 B）、P2-1～P2-3，修复内容见实施记录 | 待复评 |
| 2026-11-26 | 复评：指纹 `71a40792…53a760c7`；首轮 P1-1、P1-2、P2-1～P2-3 已关闭，P2-4 保留为已知限制；新增 N-1（修复引入的停止路径孤儿原件，PG 已复现）、N-2、N-3，均为 P2 | 有条件合并：修复 N-1 并补用例，或由负责人接受为已知限制并登记；Feature 结项前补齐待验证项 |
| 2026-11-26 | 主会话修复 N-1：期限前收到 QueryCanceled 时上抛、丢弃原件，评审探针停止路径无新增文件、清理已确认；补齐 N-3 的设计文档；`_receipt` 不再断言 writer（重放到不含回读工具的步骤时仍可登记）。N-2 及 `read_tool_result` 说明补充涉及课程提示词，待负责人决定 | N-1 已修复，满足有条件合并的条件；N-2 待定 |
| 2026-11-26 | 负责人决定 N-2 保持课程原文（RES-03），作为已知差异登记在实施记录 | N-2 关闭为已知差异 |
| 2026-11-26 | 第二轮复评：指纹 `d542bdcb…b82077`。重放断言修复与 N-3 设计文档已关闭；N-1 部分关闭（主停止路径已关闭）。新增 N-4（期限前 50 毫秒内的停止，或 Run 截止先于工具预算时，仍会发布孤儿原件，PG 分别复现 3/3、2/2）、N-5（期限前的服务端取消让调用失败，PG 已复现）、N-6（HTML 未同步），均为 P2 | 有条件合并：修复 N-4、N-5 并补用例，或由负责人作为已知限制登记；N-6 重新生成 HTML 或标注已过期；Feature 结项前补齐待验证项 |
| 2026-11-26 | 第三轮复评：指纹 `8c54a320…88afc7b3`。N-4、N-5 与第二轮两个测试缺口已关闭（PG 探针 5 个孤儿场景均无文件，服务端取消返回基线）；已知限制窗口的取舍合理。新增 N-7（基线 LIMIT 之外的 SQL 运行时错误让调用失败，PG 已复现，首轮起存在）、N-8（窗口文档描述不准确），以及 `Published` 接线缺仓库用例，均为 P2；N-6 本轮未评 | 有条件合并：负责人对 N-7 选择修复或登记已知差异，按 N-8 修正文档；Feature 结项前补齐待验证项 |
| 2026-11-26 | 负责人选择 N-7 改代码。主会话修复：完整取数的其他 `psycopg.Error` 丢弃原件并返回基线（只记异常类型日志）；新增单测与 PG 用例（`100 / (n - 5000)` 两种调用结果相同）；新增 `Published` 接线 PG 用例（清理未确认时删除已发布原件），逐项反向验证；N-8 窗口描述、CODE_DESIGN 骨架、常量、PromptOps 命令与测试落点已修正。`pnpm test -F agent` 575 passed、8 skipped | N-7、N-8 与接线缺口待复核 |
| 2026-11-26 | 第四轮复评：指纹 `de47e170…5c9f651`。N-7、N-8、`Published` 接线缺口、N-6 已关闭；变异实测（删分支、换分支顺序、`keep` / `abandon` 置空）均被用例捕获；`pg_terminate_backend` 探针确认断连仍以 `ResourceUnconfirmed` 结束，行为与第三轮相同。新增 N-9（文档把断连写成返回基线），P2 | 建议合并；N-9 修正文档并重新生成 HTML；Feature 结项前补齐待验证项 |
| 2026-11-26 | 主会话修正 N-9：TECH_DESIGN 失败路径、CODE_DESIGN 骨架注释、实施记录与 HTML 不再把连接断开归入「返回基线」，注明断连时清理报未确认、以 `ResourceUnconfirmed` 结束；顺带修正 `CANCEL_SLACK_S` 措辞，骨架补 `max(1, …)` 与 `Returned` 的 `columns`。只改文档 | N-9 关闭 |
| 2026-11-26 | 端到端验收准备中，主会话发现 N-10：真实 Run 的 `CatalogContext` 不设 `database=True`，`database_query` 只经连接 provider 注入，`read_tool_result` 因此从未声明，大结果一律退回基线（阻断 AC-11、AC-12，此前各轮用例均手工注入 `visible_names`）。修复：`data_connections/tools.py` 在非检索 Run 中同时返回 `read_tool_result`。连带 N-11：`provider_fixture.py` 首轮调用全部声明工具，超过每步 4 个上限，替身改为不盲调回读工具。补真实 `RunService` 回读、调度器边界重放（AC-06）、来源授权失效（AC-07）用例，逐项反向验证。`pnpm test -F agent` 578 passed；`pnpm test:integration -F agent` 148 passed，余下 3 项归因于环境或既有问题，见实施记录 | N-10、N-11 待复评 |
| 2026-11-26 | 第五轮复评：指纹 `fcd34324…ba5ff63`。N-10、N-11 已关闭：背景主张独立核实成立；子 Agent 保持基线、无重名；变异实测确认 provider 用例与 row 8001 用例能捕获 N-10 回退，替身跳过能捕获 N-11。新增 N-12（托管 Run 无连接时单独声明回读工具）、N-13（托管档位可达性无用例约束，finance 档位变异未被发现）、N-14（替身全量调用受每步 4 个上限约束，沙箱开启时 `[partial]` 修复前后都失败，属既有问题，N-11 证据依赖环境）、N-15（§4 未写明 `tool_catalog_changed` 确定性中止），均为 P2 | 建议合并；N-12～N-15 按发现修复或登记；Feature 结项前补齐 T9、PromptOps 发布与 CI 确认 |
| 2026-11-26 | 负责人选择修复 N-12～N-15。主会话修复：`pipeline.py` 以 `QUERY_TOOLS` 在无连接时同时移除两个工具（N-12）；新增 `resolve_profile` 三档位 × 五阶段 × 检索参数化用例与无连接 `prepare_input` 用例（N-13），两处变异均被捕获；替身按 `toolsPerStep` 截断首轮调用，`[partial]` 沙箱开关均通过，并更正 N-11 证据（N-14）；TECH_DESIGN §4、任务表与 HTML 写明 `tool_catalog_changed` 确定停住及上线前处理 paused / 等待审批 Run（N-15）。单元 586 passed；沙箱开启全量集成 148 passed，剩余 1 failed / 2 errors 为既有环境项 | N-12～N-15 待复评 |
| 2026-11-26 | 第六轮复评：指纹 `c239b5f1…`。N-12、N-13、N-14 已关闭（pipeline 回退、finance 档位、去掉截断三组变异均被捕获；`registry=True` 不影响被测门控，探针对照 `False` 结果相同；续跑、检索、循环导入、摘要均无影响）。N-15 部分关闭。新增 N-16（托管 Run 升级后先停在 `context_policy_unavailable`：基线 `POLICY_DIGEST` `e2b866971776` 不兼容，§4 错写为 `tool_catalog_changed` / `missing_prompt`）、N-17（根入口下 `[partial]` 不声明沙箱工具，全量集成不能证明 N-14；更正第五轮关于 `.env` 覆盖与 CI 基线失败的推断），均为 P2 文档 / 证据 | 建议合并；N-16、N-17 修正文档；Feature 结项前补齐 T9、PromptOps 发布与 CI 确认 |
| 2026-11-29 | 第七轮复评：HEAD `633668f`，TECH_DESIGN.md `b5821c704a6b`、HTML `92b411a1fd82`、IMPLEMENTATION `aa5e734fd20d`、README `68c92dca1fea`，代码未变（`pipeline.py` `1da07ca4f181`）。N-16 关闭：受管 / 非受管错误码、`pin()` / `exact()` 早于 `load_exact`、重新发布后旧受管 Run 不能续跑均经代码核实，基线摘要重算仍为 `e2b866971776`，「尚未验证」已删，证据状态如实，HTML 与 README 一致。N-17 关闭：验证说明改为直接 pytest、沙箱开启，注明根入口不声明 `python_analysis`，「与 CI 一致」已无残留。新增 N-18（§4「仅受管 Run」偏窄，能力测试与可靠性诊断经 `current_bodies` 同样失败），P2 文档 | 建议合并；N-18 可在下次文档修订时处理；Feature 结项前补齐升级实测、受管 Run 端到端与 CI 确认 |

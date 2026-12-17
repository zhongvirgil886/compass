# Run c6fb3db9 的完整 trace 包

案例原题经 Chat 同一接口重跑（teaching.analyst，deepseek-v4-pro，代码 d6b45ee，2026-12-07 06:52–06:53 UTC，completed）。
生成命令：`PYTHONPATH=apps/agent/src .venv/bin/python learning/全流程/_build/export/export_trace_bundle.py <run_id> <本目录>`。
每个文件的字节数与 sha256、各来源说明、交叉核对结果都在 `manifest.json`。

## 用哪个文件看什么

| 要看 | 文件 | 来源 | 稳定性 |
| --- | --- | --- | --- |
| 每一步真正发给模型的消息、工具声明、参数、装配回执 | `request-frames.json` | Agent 库 `agent_step.prepared_context`（解密） | 随 Run 永久保存，没有清理任务 |
| 模型输出、工具调用参数与结果、最终回答 | `messages.json` | Agent 库 `agent_message`（公开内容 + 解密私有内容） | 随 Run 永久保存 |
| 每次模型调用的用量与耗时 | `model-calls.json` | Agent 库 `model_call` | 永久 |
| 全链路节点（轮次、步骤、耗时、token） | `contextops-flow.json` | ContextOps 官方接口 `runs/{run}/flow` | 永久（由库记录投影） |
| 入窗上下文快照（含候选、裁剪、工具与技能装配） | `snapshots/*.json` | ContextOps 官方接口 `snapshots/{ref}` | 14 天后被 Scheduler 清理；读取时实时复核来源权限 |
| 标准 OTel 时间线（父子关系、span 类型） | `../langfuse-c6fb3db9.json` | Langfuse v2 observations | 随 Langfuse 数据卷保存；持久 Run 不含正文 |

## 交叉核对（manifest.json 的 checks）

- Langfuse 12 个 generation 与 `model_call` 12 行一一对应，每次输入 tokens 完全相同。
- ContextOps flow 引用的 12 份快照都在库里，sha256 一致。
- 官方接口能读出的业务步骤快照，`assembled` 与同一步请求帧的 `messages` 逐字相同。
- **未通过：** 12 份快照里 7 份被官方接口拒绝（`snapshot_expired_or_revoked`，未到期）。被拒的 7 份都含 `semantic_open` 来源引用，复核走 `semantic/service.py` 的 `verify_open`，没有通过；只含 semantic / metadata 引用的 5 份能读。拒绝原因没有继续排查（导出时这 8 条开放结果 `semantic_metric_offer` 都还是 active，到 2026-12-08 06:52 起陆续过期，过期后这 7 份快照即使复核逻辑正常也会被拒）。这 7 步的正文仍可从 `request-frames.json` 取得。

## 结论

正文以 `request-frames.json` + `messages.json` 为准：它们就是模型实际收到和返回的内容，不会过期，也不受事后权限复核影响。ContextOps 和 Langfuse 用于结构与时间线，并作为核对。

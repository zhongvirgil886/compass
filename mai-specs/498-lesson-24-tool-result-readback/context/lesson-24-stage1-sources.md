# 第 24 课阶段 1 练习：素材与范围

## 需求来源

- 第 24 课技术方案（Home 已发布）：`apps/home/public/resources/lessons/24/technical-design.md`，阅读版同名 `.html`。本练习只取其中「工具结果治理与渐进加载」「回读工具说明全文」「数据库工具说明全文」三节，以及「验收与课程展示」中的“一万行渠道日报，先看前五行”题卡和“消息边界”验收层次。
- 代码改动清单中顺序为 1 的条目即本练习范围：`tools/result_store.py`（新增）、`tools/builtin/database_query/`、`tools/mcp/service.py`、`tools/dispatcher.py`、`runtime/tool_bindings.py`、`tools/builtin/read_tool_result/`（新增）、`tools/catalog.py`、`tools/contracts.py`；以及让回读工具到达模型所需的 `context_runtime/profiles.py`、`assembly.json`、`search_control.py` 与提示词资产。

## 练习方式

- 分支 `practice/lesson-24`：基于 `main`，把 `apps/agent`、`apps/web`、`contracts`、`deploy`、`examples/showcases`、`.env.example` 恢复到标签 `lesson-23-checkpoint-20261122`。第 24 课没有数据库迁移，本地库可直接使用。
- 不读取老师的 Feature 972；完成后与标签 `lesson-24-checkpoint-20261123` 的代码做 diff 对照。
- JEV 动态历史选择（阶段 2）与历史摘要压缩（阶段 3）不在本次范围，后续另开练习。

## 已核实的基线事实（lesson-23 代码）

- `tools/builtin/database_query/__init__.py:35-36`：`MAX_ROWS = 50`、`MAX_RESULT_BYTES = 4096`，查询结果在进入模型前即被裁剪，模型无法取得预览之外的行。
- `tools/registry.py:84` 定义 `bounded_payload`，由 `tools/catalog_contracts.py` 使用。
- 基线没有 `read_tool_result` 工具和工具结果原件存储。

## 方案给出的关键数值

- 单次工具结果原文阈值 2,048 tokens，等于阈值仍走原文；超限回执目标 ≤ 512 tokens，最多 5 行预览。
- 回读参数 `ref + offset + limit` 或 `ref + cursor`，二者互斥；返回 `ref / range / data / nextCursor / complete / sourceComplete`。

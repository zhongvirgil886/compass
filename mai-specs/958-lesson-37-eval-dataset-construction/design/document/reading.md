## 1. 总体架构

{{figure:architecture}}

**同一道销售额问题**可以同时进入搜索集与回答集。搜索集检查 Agent 是否先追问口径，回答集检查确认收入的金额。两次入集各有一个 `membership_id`，分别保存预期和签认。

## 2. 数据库 ER 图

`web/main` 从 `0013` 升至 `0014_evalops_sets`，扩展候选表，新增 10 张表。图中列出关键字段，省略公共的租户、工作区和审计列。箭头由被引用表指向引用表，N 表示零至多条。PK 为主键，FK 为外键，U 为唯一约束。

{{figure:er1}}

成员通过 `case_id + case_version` 选定题面。同一集合内，一道题只能有一个有效成员。移出后再加入会获得新的成员 ID。每个导入批次对每个成员最多追加一份建议。

{{figure:er2}}

金标准在首次写入复核动作时创建。`current_revision` 指向当前判定稿，`confirmed_review_id` 指向本次签认。冻结明细用 `gold_id + expectation_revision + review_id + basis_digest` 绑定原签认，后续改稿保留旧版的判断依据。

## 3. 核心数据结构与存储规范

多个评测集可以共用一个调用方法。集合用 `set_id` 区分，成员用 `membership_id` 区分，判定稿用 `gold_id + expectation_revision` 定位。新增同类评测集只需新建记录。新增调用方法还要注册协议并补充正文校验。

[集合定义](#section-3) · [集合成员](#section-5) · [金标准与复核](#section-7) · [冻结与重载](#section-10)

下列 TypeScript 类型按 Web 的数据库列和写入代码整理。`&` 表示同一行合并多组字段，`?` 表示 JSON 键可省略，`null` 表示字段可为空。标注 JSONB 的列可以逐层查看内部结构。

### 3.1 评测集定义

`version` 标识交付版本，`revision` 跟踪每次编辑。集合改名或增删题目会更新修订号。冻结后开启下一版，两个编号都会递增。

{{storage:set}}

**集合如何安排题量、调用和复核。** 导入时，验证组和测试组配额之和、各主分层配额之和都要等于 `target`。实际题数按有效成员统计。`review_policy.graded` 记录是否分级，具体复核等级还取决于题型、风险、方法和成员环境。

{{storage:plan}}

#### 查看建集示例 · 意图分流的配额和覆盖要求

以下示例沿用首批公开验证题。为便于对照，示例将同一行的多个 JSONB 列并排展示，最外层的键就是列名。

{{example:plan}}

### 3.2 评测集成员

同一道题在不同集合中可有不同的标签、执行环境和金标准。成员用 `case_id + case_version` 引用题源，移出再加入会产生新的 `membership_id`。

{{storage:member}}

**被测对象能看到什么。** `visible_input` 给出本轮问题和可见前文。只有命中 `script` 中的触发条件，才给出对应的后续交互。记忆检索另需范围、受理时点和查询条件，搜索过程另需工具预算。

{{storage:input}}

**同名字段的区别。** `labels.environment` 是一组环境特征标签，成员的 `environment` 列保存回放配置。读取时先取题源特征，再用 `labels` 中同名字段覆盖，最后计算历史对话轮数。

{{storage:labels}}

#### 查看入集示例 · “换到华南，这项是多少？”

前文给出品牌、月份和指标，本轮只换地区。刚导入时成员标注是空对象，原始特征仍保存在题源中。

{{example:input}}

### 3.3 金标准及版本

**一条成员关系最多对应一个金标准。** 导入候选建议时，建议直接关联成员。第一次写入复核操作才建立金标准主记录。主记录保存当前稿号和确认记录，正文按稿次另存。

{{storage:gold}}

**建议如何变成判定稿。** 建议的 `payload` 把方法、方法版本、正文版本和答案放在一起。保存判定稿时，前三项分别写入普通列，预期答案写入 `expected`。下文用 `T` 表示选定方法和版本对应的正文结构。

{{storage:proposal}}

{{storage:revision}}

`material_snapshot` 复用上节的四列 JSONB，另存题源 ID 和版本。修改标签或回放条件导致题设摘要变化时，系统开启新一轮复核，清空当前稿号和签认指针，保留原稿。

{{storage:review}}

#### 查看同一道题的候选建议和判定稿快照

“换到华南，这项是多少？”延续了前文的指标，目标意图为经营指标快查。直接采纳时，下面的 `payload.expected` 原样进入判定稿的 `expected` 列。快照中的题源 ID 使用演示值。

{{example:proposal}}

{{example:snapshot}}

#### 按方法查阅 expected 的完整字段

每份评测集按调用协议选用一种正文。第 37 课检查点使用正文 v1，整合版另支持 v2 扩展。方法版本与正文版本分别记录。候选建议外层的 `checks` 记录资料核验状态，正文 v2 内的 `checks` 定义检查项。

{{storage:intent}}

{{storage:memory}}

{{storage:search}}

{{storage:answer}}

{{storage:extension}}

### 3.4 评测集版本冻结

发布时同时写入版本快照和逐成员绑定。以 `set_id + version` 读取当时的集合，沿 `gold_id + expectation_revision` 找到当时的正文，再用 `review_id` 核对签认记录。

{{storage:release}}

**基础清单。** `manifest` 列出该版选了哪些题、题源版本和分组。每个成员在清单中只有五个字段。

{{storage:manifest}}

**同版配套资料。** `companion.head` 保留集合配置，`companion.rows` 保留当时的成员和签认引用。重载时核对两份 JSONB 的联合摘要及逐成员绑定。运行答案和执行轨迹留在原系统。

下方展示整合版的完整结构。与第 37 课检查点相比，每个成员额外保存了 `effective_features`、`feature_projection_version` 和 `payload.dictionary_version`。

{{storage:companion}}

#### 查看快照中保留的题源与特征

运行题和离线题共用特征字典。运行题前文未采集时，`history_turns` 为 `null`。确认单轮且前文为空时写入 0。多轮题只统计本轮之前的用户发言。

{{storage:source}}

{{storage:features}}

#### 查看冻结清单示例 · 只发布一条已确认的成员

沿用前面的集合和题面，用演示 ID、时间和版本号展示一份最小清单。计划题量保存在 `companion.head.plan`，这里按实际发布的成员逐条列出。

{{example:manifest}}

## 4. 管理时序

{{figure:sequence}}

## 5. 状态变更

{{figure:lifecycle}}

无 AI 建议时，复核人先提交独立稿。有建议时可直接复核或修订。退回后清空当前稿和签认指针，保留历史记录。`Silver` 与 `Gold` 表示确认等级，只有 `confirmed` 计入确认进度。

## 6. 变更文件清单

第 37 课的应用改动集中在 `apps/web/`。下表路径相对于该目录，同一行的文件共用目录前缀。

| 目录                               | 变更        | 文件                                                                                                                     | 用途                           |
| ---------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `db/main/migrations/`              | 新增        | `0014_evalops_sets.sql`                                                                                                  | 扩展题源，建集、复核和冻结     |
| `db/main/sql/`                     | 生成        | `bootstrap.sql`、`manifest.json`、`upgrades/*__0014_evalops_sets.sql`                                                    | 完整 SQL、摘要和 14 份升级脚本 |
| `scripts/`                         | 修改        | `db-common.mjs`、`db-sql.mjs`                                                                                            | 登记迁移及运行权限             |
| `scripts/`                         | 新增        | `evalops-import.mjs`                                                                                                     | 题包预检、提交与重放           |
| `src/contracts/`                   | 新增        | `evalops-sets.ts`、`evalops-gold-display.ts`                                                                             | 集合接口与预期展示             |
| `src/contracts/`                   | 修改        | `evalops-registry.ts`                                                                                                    | 历史对话轮数                   |
| `src/server/http/`                 | 修改 / 新增 | `evalops-handler.ts` / `evalops-sets-handler.ts`                                                                         | 接入集合读写请求               |
| `src/server/modules/evalops/sets/` | 新增        | `offline-package-v1.schema.json`、`gold-expected-v1.schema.json`、`import-validation.ts`、`import.ts`                    | 校验题包并事务入库             |
| `src/server/modules/evalops/sets/` | 新增        | `state.ts`、`commands.ts`、`materials.ts`、`gold.ts`、`publish.ts`                                                       | 草稿、材料授权、复核与发布     |
| `src/server/modules/evalops/`      | 修改        | `coverage.ts`                                                                                                            | 特征覆盖统计                   |
| `src/features/evalops/`            | 新增        | `sets.tsx`、`set-config.tsx`、`set-members.tsx`、`set-gold.tsx`、`set-common.tsx`、`sets.css`                            | 集合、成员与复核界面           |
| `src/features/evalops/`            | 新增        | `set-metrics.tsx`、`turn-chart.tsx`                                                                                      | 成员分布与轮数筛选             |
| `src/features/evalops/`            | 修改        | `page.tsx`、`client.ts`、`pool.tsx`、`dictionary.tsx`、`coverage.tsx`、`widgets.tsx`、`evalops.css`                      | 接入工作台、候选库和字典       |
| `tests/`                           | 新增        | `evalops-gold-display.test.ts`、`fixtures/sets37.mjs`、`integration/evalops-import.integration.ts`、`e2e/sets37.spec.ts` | 复核、导入和版本重载           |
| `tests/`                           | 修改        | `evalops-registry.test.ts`、`evalops-view.test.ts`、`e2e/evalops.spec.ts`                                                | 特征与页面回归                 |
| `tests/integration/`               | 修改        | `evalops.integration.ts`、`foundation.integration.ts`、`migrations.integration.ts`、`models.integration.ts`              | 权限、迁移和旧库兼容           |
| 应用根目录                         | 修改        | `README.md`、`db/main/README.md`、`turbo.json`                                                                           | 导入说明与构建输入             |

本课的制题和阅读版文件位于 `mai-specs/958-lesson-37-eval-dataset-construction/`。

| 目录                 | 新增文件                                                                                       | 用途                         |
| -------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------- |
| `spec/schema/`       | `set-v1.schema.json`、`gold-expected-v1.schema.json`、`offline-package-v1.schema.json`         | 清单、预期与导入包校验       |
| `spec/`              | `benchmark-plans.json`、`cases/topics.json`                                                    | 集合规划与逐题任务           |
| `design/production/` | `pack.mjs`、`validation.mjs`、`verify-first.mjs`、`check-ledger.mjs`、`register-materials.mjs` | 装包、独立核验与材料登记     |
| `design/document/`   | `check-package.mjs`、`check-gold.mjs`                                                          | 题包和金标准校验             |
| `design/document/`   | `reading.md`、`storage.ts`、`figures.mjs`、`check-storage.mjs`、`prepare.mjs`                  | 阅读稿、存储结构、图表与校验 |

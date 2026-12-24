# 第 39 课评测实验运行与报告复验

本专题面向已完成第 39 课开发的工程，覆盖四套单评测集实验的预检、异步执行、失败恢复、人工复核与多维分析报告核验。

## 准备环境与数据库迁移

1. 先备份原库，确认 Web 从 `0015_evalops_standards` 升至 `0020_evalops_experiment`，Agent 从 `0025` 升至 `0026`，Memory 保持 `0006_memoryops_governance`。
2. 在根目录执行迁移与链路自检：

```bash
pnpm db:migrate -F web -F agent -F memory
pnpm db:sql:check -F web -F agent -F memory
pnpm start
pnpm smoke --memory
```

3. 核对运行配置：
   - `COMPASS_EVALOPS_MATERIALS` 指向授权材料登记 JSON 的绝对路径，供 Agentic Search 与端到端回答按工作区授权读取只读材料片段。
   - `COMPASS_EVALOPS_WORKER_ENABLED=true` 开启 Agent 后台评测消费者；`COMPASS_EVALOPS_WORKER_CONCURRENCY`（默认 `4`，范围 `1–8`）控制单进程并发度。
   - 在「模型管理」启用被测主模型、裁判模型及 Memory Search 使用的向量服务；缺少单价配置时报告保留「费用未知」。

## 角色权限与入口

- 使用平台管理员或当前工作区持有 `evalops.manage` 权限的账号登录 Web（`http://127.0.0.1:8100`）。
- 入口位于「管理与治理 → EvalOps → 评测运行」与「分析报告」。无 `evalops.manage` 权限的成员访问相关接口返回 `403`。跨工作区访问实验、运行或报告返回 `404`。

## 四套单集实验复验顺序

在「评测运行 → 评测实验 → 新建实验」依次选择冻结版本与分区，核对版本随附的已发布标准（单集单绑定，不可在运行抽屉临时换标准）。

| 评测对象       | 建议复验参数                                             | 核对要点                                                                           |
| -------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| JEV 意图分流   | 验证集全量或分层限量，K=1，策略选「仅生成模型」或默认    | 核对分类模型、可见历史轮次与二值匹配通过率；缺必要历史轮次时标为无效               |
| Memory Search  | 验证集分层限量（固定种子），K=3，先设 Top K=1 再复制为 5 | 核对向量编码、隔离 `eval:` 命名空间装载与清扫，验证 Pass@3 / Pass^3 及前后对照差异 |
| Agentic Search | 验证集分层限量，K=1，指定主模型、PromptOps 快照与裁判    | 核对授权材料片段、真实工具调用、预算与硬门槛；缺失依据时保留待复核                 |
| 端到端回答     | 验证集分层限量，K=1，指定主模型、PromptOps 快照与裁判    | 核对五维量规打分、严重错误硬门槛、澄清轮次与模型裁判依据                           |

1. 填写名称、抽样策略与预算，点「保存实验」记录修订号，再点「执行预检」确认入选题目数、试次数、Token 与费用上限，确认阻断项为 0 后点「启动评测」。
2. 在「运行详情」观察 SSE 实时进度、六类分母（计划、应测、有效、已判、待复核、无效/基建失败）与试次列表。点开任意试次核对可见输入、授权材料、工具轨迹、金标与判分依据。
3. 复制已保存的 Memory Search 实验，保持题集版本、分区与随机种子不变，仅将检索 Top K 从 `1` 改为 `5` 后再次启动，对照两份报告的召回、精确率与误召表现。

## 多维分析报告与人工复核

1. 从实验列表「查看报告」或「分析报告」进入对应修订，核对顶部决策栏的状态（`PASS` / `REVIEW` / `BLOCK` / `INVALID`）、核心通过率/均分、运行模型与采样元信息。
2. 依次检查四个报告页签：
   - **总览画像**：核对样本漏斗、得分分布直方图、量规/分项均分、分层通过率、重复稳定性（K>1）与效率-质量散点图；点击散点可直接打开试次抽屉。
   - **交叉透视**：核对后端从冻结发布快照读取的业务维度（如一级意图、任务复杂度、题型分层、对话轮数、记忆依赖等），切换二维热力图、一维切片置信区间与指标（通过率、均分、硬门槛拦截率、P95 时延、单维量规分），点击格子或柱条下钻试次。
   - **失败与门禁**：按硬门槛帕累托筛选典型未通过样本并展开证据抽屉。
   - **配置与审计**：核对执行清单、绑定标准摘要、预算消耗与修订历史。
3. 对处于「待复核」的试次在抽屉内完成人工定档并提交理由，核对系统追加新的判分记录并生成 `rev.N+1`；切回 `rev.1` 确认历史快照逐项不变。分别导出指定修订的 Markdown 与 JSON 文件。

## 失败恢复与隔离边界复测

- **单题与批量重试**：遇到上游超时或限流导致基础设施失败时，使用「重试失败试次」或单题重试，确认复用原试次、累加尝试序号且通过率分母不变。
- **撤权与摘要漂移阻断**：从材料清单移除某题授权或修改原文后重新预检/派发，确认系统阻断并给出明确原因，不放行未授权材料。
- **沙箱零污染**：Memory Search 运行结束后核查 `compass_memory` 中 `eval:%` 活跃记录数为 `0`，生产会话表 `agent_run` 无评测写入。

## 自动化复测命令（实现后执行）

```bash
pnpm lint -F web -F agent -F memory
pnpm typecheck -F web -F agent -F memory
pnpm test -F web -F agent -F memory
pnpm contracts:check && pnpm db:sql:check -F web -F agent -F memory
```

使用专用 `compass_web_test_*` 测试库执行 PostgreSQL 迁移、标准集成与浏览器验收（步骤见 [Web 第 39 课运行与验收](../../../apps/web/README.md#第-39-课-评测运行与分析报告)）：

```bash
pnpm test:integration -F web -- tests/integration/migrations.integration.ts tests/integration/evalops-standards.integration.ts tests/integration/evalops-import.integration.ts
pnpm test:setup -F web -- --fixture teaching
pnpm test:e2e -F web -- tests/e2e/evalops-execution.spec.ts tests/e2e/evalops-review.spec.ts --grep '(1440|1280)px'
```

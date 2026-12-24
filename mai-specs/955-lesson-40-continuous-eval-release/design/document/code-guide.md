## 1. 代码组织与关键模块索引

本附录按数据迁移、Agent 隔离执行适配、Web 配对对比引擎、PromptOps 单目标原子发布与评测集防重洗脱敏五个切面展开第 40 课的核心实现设计（以下片段源自评审通过的设计示意代码）。

| 切面 | 核心源文件 | 守住的关键不变量 |
| --- | --- | --- |
| `web/main` 迁移与授权 | `apps/web/db/main/migrations/0021_evalops_evolution.sql` | 7 张新表复合外键、单任务单活跃实验部分唯一索引、Holdout `CHECK (0..1)`、运行角色列级最小权限与只追加审计表 |
| `agent/main` 迁移 | `apps/agent/migrations/versions/0027_promptops_controlled_release.py` | 拓宽 `ck_prompt_snapshot` 容纳 `controlled_release` / `controlled_rollback`，保持既有动作与 `ck_prompt_restore` 零破坏 |
| 执行适配与双侧追踪 | `apps/agent/src/compass_agent/routing/service.py`、`evalops/adapters.py`、`evalops/runtime_observation.py` | `predict_deliverable` 无副作用路由、多轮循环外构建双侧追踪器、内存 `load_skill` 对齐生产契约 |
| 配对四分类与反安慰剂 | `apps/web/src/server/modules/evalops/evolution/comparison.ts` | `O(N)` `Map` 配对、`pairedValidRatio >= 0.85`、`SAFETY_GATES` 零容忍、受影响子集净改善校验、Stage 2b 不退化放行 |
| 单目标原子发布与回滚 | `apps/agent/src/compass_agent/promptops/service.py`、`schemas.py` | 严格先 `head(tx, lock=True)` 后查 `PromptCommand`、`baseline_context_digest` 防漂移、草稿隔离、`PromptReceipt` 向后兼容 |
| 防重洗切分与全出口脱敏 | `apps/web/src/server/modules/evalops/sets/split.ts`、`execution/report.ts` | 全历史锁定 `validation`/`test`、`unlockedRows` 桶分母、`sanitizeHoldoutSnapshot` 覆盖 6 处读/写/持久化/导出入口 |

## 2. 数据库迁移与最小权限矩阵

### web/main 0020 → 0021 完整 7 表与列级 GRANT

所有业务子表均带 `(tenant_id, workspace_id, ...)` 复合外键，从数据库层阻断跨工作区引用；`evalops_badcase_analysis` 与 `evalops_dataset_proposal` 仅授 `SELECT, INSERT`，确保诊断与晋升历史不可篡改；`uq_evolution_exp_single_active` 部分唯一索引保证多实例并发下单个任务同时至多有 1 条 `dispatched` 实验记录。

{{code:web_migration}}

### agent/main 0026 → 0027 快照动作约束扩展

迁移仅调整 `prompt_generation.ck_prompt_snapshot`，并同步更新 `apps/agent/src/compass_agent/runtime/deployment.py` 的 `REVISION = "0027"`，使 `/readyz` 与原生 SQL 一致性校验同步识别新版。

{{code:agent_migration}}

## 3. EvalOps 执行适配器与双侧消费追踪

普通第 39 课试次在未设置 `target_asset_paths` 时不触发本层扩展；当 Evolution 试次透传 `target_asset_paths` 时，需要同时解决三个工程问题：让 `tasks/{dashboard,business_report}/system.md` 在无 `ExecutionJournal` 的隔离运行中可达；让无脚本内置 Skill 在零写 DB / NFS 条件下对齐生产 `load_skill` 契约；在 Baseline 与 Candidate 双侧精确记录本次试次是否真正消费了目标资产。

### 无副作用交付形态预测

`select_route` 新增 `predict_deliverable: bool = False`，在不触碰 `current_execution.get()` 或触发 `prefetch_prompts` 的前提下让分类器返回 `deliverable` 字段。

{{code:routing_deliverable}}

### 多轮循环外追踪器与内存 Skill 运行时

`_TrackingPromptReader` 与 `_InMemorySkillRuntime` 必须在 `run_agent_runtime_adapter` 的多轮 `for turn_idx` 外部构造并跨轮复用，避免续轮覆盖前轮命中记录；`TrialTrace` 将 `load_skill` 同 `todo_write` 一并排除出 `first_business_action` 与业务 `sources`，保证轨迹判分不被元工具干扰。

{{code:trial_tracking}}

## 4. 配对四分类对比、SAFETY_GATES 与受影响子集引擎

对比引擎在严格配对交集上核算通过率、均分与量规分项差值，将「安全与完整性红线（`SAFETY_GATES`）」与「非安全硬约束回归」分开裁决，并通过 `consumedTarget` 计算受影响子集（Affected Subset）阻断未命中目标资产引起的随机波动误判。Holdout 分区（`partition === "test"`）绝不返回逐题明细数组，且在无硬门禁失败与无污染的前提下采用不退化门禁放行。

```mermaid 配对对比四层裁决流
flowchart TD
  S["共享 caseId 交集"] --> V{"有效率均不低于 85%<br/>无待复核且消费命中大于 0"}
  V -->|否| INV["INVALID (无效 / 安慰剂)"]
  V -->|是| G{"SAFETY_GATES 失败大于 0<br/>或新增硬门禁 / 退化超限 / 受保护维度下降 / Holdout 污染"}
  G -->|是| FAIL["GATE_FAILED (硬门禁拦截)"]
  G -->|否| P{"分区类型"}
  P -->|test Holdout| H{"primaryDelta ≥ -holdoutMaxDrop"}
  H -->|是| OK["READY_FOR_REVIEW (准发布通过)"]
  H -->|否| FAIL
  P -->|validation| A{"受影响子集净改善大于 0<br/>且净修复不少于 1 题并达标"}
  A -->|是| OK
  A -->|否| DEC["NEEDS_DECISION (需人工决策)"]
```

{{code:comparison_engine}}

## 5. PromptOps 单目标原子发布与精准回滚

`PromptReceipt` 保留既有 10 个字段与默认值，以可选字段向后兼容追加 `command_id`、`status`、`idempotent`、`previous_version`、`sha256`、`has_stale_draft`。`controlled_release` 与 `controlled_rollback` 严格先获取 `head(tx, lock=True)` 行锁，再查 `PromptCommand` 幂等记录，防止并发事务在同一头指针上交错判定。发布前叠加核验版本、SHA-256、上下文摘要、草稿冲突、非空变更与共享 `guardrails.py` 安全不变量，仅更新单个 `target_path` 并签发新 `snapshot_no`。

{{code:promptops_release}}

## 6. splitForPublish 全历史防重洗与 Holdout 全出口脱敏

### 全历史锁定与行级配额

`publish.ts` 在预检与正式发布两侧执行相同的历史查询（覆盖 `version < h.version` 全部冻结版本及软删除历史），确保 `content_digest` 一致。未锁定家族分配时使用 `unlockedRows` 作为桶分母，避免已锁定 `validation` 家族挤压新样本的配额。

{{code:split_history}}

### Holdout 全出口脱敏守卫

实现中保持 `grading.ts` 字节级不变以维持 v4 `policySourceDigest` 零漂移，在 `coordinator.ts` 经 `resolveAutomatedHoldoutJudgment` 完成无死锁自动终检，并在持久化报告修订与全部读、SSE、导出出口前统一执行 `sanitizeHoldoutSnapshot`，同时在路由层前置 403 拦截试次钻取与写操作。

{{code:holdout_sanitize}}

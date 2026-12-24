# 第 40 课｜受控自进化（Evolution Pipeline MVP）多轮设计评审记录

> 关联方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · [PRD.md](../spec/PRD.md)

## 评审总结

本需求共执行 **2 轮多 Agent PRD 交叉评审** 与 **2 轮多 Agent 技术设计评审**（架构/并发/数据边界专家 + EvalOps 科学严谨性/安全/统计专家），全部 P0 与 P1 发现均已逐项闭环收敛，结论：**通过（准予实施）**。

## Round 1 核心阻断修复清单（12 项 P0 + 13 项 P1）

1. **Agent `0027` 迁移与 `PromptReceipt` 契约**：修正 Alembic `revision="0027"` / `down_revision="0026"` 与 `deployment.py: REVISION="0027"`；严格先 `head(tx, lock=True)` 后查 `PromptCommand`；保留 `PromptReceipt` 全部 10 个既有字段并仅增量追加可选字段。
2. **`TrialRunService` 真实契约适配**：为 `RoutingService.select_route` 增加无副作用 `predict_deliverable: bool = False`；将 `_TrackingPromptReader` 与 `_InMemorySkillRuntime` 提升至多轮循环外并在双侧追踪 `consumed_target_paths`；覆写 `tool_catalog` 对齐真实 5 参 `resolve_eligible_skills`、`(LoadSkillInput, ToolExecutionContext) -> ExecutionReceipt`、`f["path"]`、L3 `"content"` 返回与 `load_skill` 排除 `first_business_action`。
3. **Web `0021` 完整 7 表 DDL 与最小权限**：补齐全 7 表 DDL、全表 `compass_web_runtime` 列级最小授权、全跨表 `(tenant_id, workspace_id, ...)` 复合外键、2 条表级防脏数据 CHECK、`-- Up/Down Migration` 及 `source_revision = 1` 整数修正。
4. **Holdout 6 处旁路全封堵与无死锁终检**：拆分 `readJobDetailInternal` 与对外 `readJobDetail`；新增 `sanitizeHoldoutSnapshot()` 覆盖持久化 `evalops_report_revision` 及全部读/SSE/导出出口（含 `analysis.slices[].evidenceRefs`）；前置 403 拦截 `trials/:id`、`pairs/:key` 及 Holdout 全部写/克隆命令；启用 `automatedHoldoutGate` 消除 `borderline_score`/`low_confidence`/`incomplete_evidence` 人工复核死锁。
5. **配对统计交集、`SAFETY_GATES` 零容忍与受影响子集**：全部指标差值在双侧共同有效交集 $P$（及非 `N/A` 交集 $P_k$）计算，强制 `pairedValidRatio >= 0.85`；复用 `export const SAFETY_GATES` 将安全违规与非安全硬约束分离；新增受影响子集反安慰剂守卫（`affectedCount === 0 || affectedNet <= 0` 禁推荐）；区分 Stage 2a 正提升与 Stage 2b 不退化放行。
6. **`splitForPublish` 全历史防重洗与 `evalops_family_usage` 4 点实时复核**：全历史冻结版（含软删除历史）锁定 `exposed`/`historicalValidation`/`tuned` 于 `validation`，历史 `test` 锁于 `test`（兼容 UI 集 `exposure='unknown'`）；`promote.ts` 同事务写 `purpose='exposed'` 并复用工作区锁；4 个节点实时重查 `evalops_family_usage` 并统计 `setVersionHoldoutRuns`。
7. **Chat 反馈权威校验、前置路由与 2 MiB 白名单**：新增 Agent `GET /v1/analysis/runs/{run_id}/feedback-context`（双端同步 `purpose="analysis_feedback"`，仅验 `module.analysis`）；`handler.ts` 在 `isAnalysisRunRoute` 前分流；`evolution/diagnose` 与 `evolution/generate` 加入 `models.py` `evalops_large` 2 MiB 白名单。
8. **共享 `promptops/guardrails.py` 与 `baseline_context_digest`**：三防线统一执行扩展正则 + `base.md` 核心安全不变量不可删除校验 + `empty_diff`/重复候选拦截 + Skill 同包兄弟与 `base.md` 防漂移摘要。

## Round 2 复评签字

- **EvalOps 科学严谨性、防泄露安全与统计逻辑专家**：通过（Approved），3 项编码级微观细节已同步落入 `TECH_DESIGN.md` / `CODE_DESIGN.md`。
- **Compass EvalOps 架构、并发可靠性与数据边界专家**：有条件通过（无需 Round 3），4 项源码契约对齐条件已同步落入 `CODE_DESIGN.md` 并作为 T-01..T-06 硬性验收项。

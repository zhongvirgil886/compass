# Lesson 40｜持续评测与受控自进化 — Code Review 记录

> 审查日期：2026-12-22
> 审查方式：两位独立 `code-review` Subagent 并行静态审计（后端与 EvalOps 严谨性审查员 + 前端与契约/文案审查员）
> 基准文档：`spec/PRD.md`、`design/TECH_DESIGN.md`、`design/CODE_DESIGN.md`、`docs/ui-style-guide.md`

---

## 一、首轮多 Agent 审查发现汇总（10 项 P0 + 13 项 P1）

### 后端与 EvalOps 严谨性（6 项 P0 / 5 项 P1）

| 编号 | 级别 | 位置 | 问题描述 | 修复状态 |
| --- | --- | --- | --- | --- |
| BE-P0-1 | P0 | `apps/web/src/app/api/internal/analysis/authorize/route.ts`、`apps/web/src/server/composition.ts` | 内部鉴权路由枚举与 `authorizeRuntime` 缺少 `analysis_feedback` 分支，导致 Chat 反馈调用 Agent 时全员 403 | 已修复 |
| BE-P0-2 | P0 | `apps/web/src/server/modules/evalops/evolution/promote.ts:378` | `evalops_set_change.affected_ids` 为 `text[]`，代码错写 `$9::uuid[]` 导致 PG `42804` 必崩 | 已修复 |
| BE-P0-3 | P0 | `apps/web/src/server/modules/evalops/evolution/tasks.ts:173-330, 971-999` | 任务预检未硬阻断与目标集 `test` 碰撞或未确认的 `sourceBadcaseIds`，存在测试集向优化模型泄漏风险 | 已修复 |
| BE-P0-4 | P0 | `apps/web/src/server/modules/evalops/evolution/promote.ts:135-297` | 晋升 Holdout 碰撞漏查 `family_key` 与工作区其他冻结集；丢弃原 `family_id`；同集重复/跨集再晋升触发 PG `23505` | 已修复 |
| BE-P0-5 | P0 | `apps/web/src/server/modules/evalops/evolution/orchestrator.ts`、`tasks.ts:1500` | 候选失败或派发抛错致任务永久卡死；`baseline_smoke` 进 `review_required` 被跳过死锁；`retry-baseline` 复用旧 `evo_exp_id` 必重绑旧失败 Job | 已修复 |
| BE-P0-6 | P0 | `apps/web/tests/integration/evalops-evolution.integration.ts` | PG 集成测试 DDL 列名、枚举与契约失配，未真实跑通 PostgreSQL 验证 | 已修复 |
| BE-P1-1 | P1 | `apps/agent/src/compass_agent/api/sessions.py:221-236` | `feedback-context` 读 `run.public_view["finalAnswer"]` 恒为空，应从 `AgentMessage(channel='conversation', role='assistant')` 读取 | 已修复 |
| BE-P1-2 | P1 | `apps/agent/src/compass_agent/promptops/guardrails.py:51-136` | 同行防御词整行跳过、跨行拆分可绕过禁用模式，安全锚点缺否定词约束 | 已修复 |
| BE-P1-3 | P1 | `apps/web/src/server/http/evalops-evolution-handler.ts:542`、`tasks.ts:1064` | `start-round` 缺少 `generating` 状态 CAS 锁与提交乐观锁校验，并发双击重复生成 | 已修复 |
| BE-P1-4 | P1 | `apps/web/src/server/modules/evalops/evolution/orchestrator.ts` | `loadConsumedMapFromAgent` 瞬态异常误判 `consumed_hits=0`；Holdout 结算未实时复检污染；Phase 3 未锁任务行且瞬态槽满误标 `failed` | 已修复 |
| BE-P1-5 | P1 | `apps/web/src/server/modules/evalops/evolution/release.ts`、`apps/agent/src/compass_agent/promptops/service.py` | 可变 `reviewNote` 扰动幂等摘要、`previous_snapshot_no` 未记录真实前序快照、回滚缺状态守卫与空回滚校验 | 已修复 |

### 前端、契约与样式规范（4 项 P0 / 8 项 P1）

| 编号 | 级别 | 位置 | 问题描述 | 修复状态 |
| --- | --- | --- | --- | --- |
| FE-P0-1 | P0 | `apps/web/src/server/http/evalops-evolution-handler.ts:249, 438, 448` | `GET evolution/assets` 与 `/assets/content` 漏传 `X-Compass-View-Revision`，导致进入 `#evolution` 触发无限重载 | 已修复 |
| FE-P0-2 | P0 | `apps/web/src/components/analysis-run-turn.tsx:648-652` | Chat「前往问题中心查看」链接错拼 `/evalops`（真实路径为 `/admin/evalops`），点击必然 404 | 已修复 |
| FE-P0-3 | P0 | `apps/web/src/features/evalops/page.tsx:117` | `<EvolutionRoot>` `key` 包含 `param`，切至 `#evolution/tasks` 瞬间卸载组件清空新建抽屉与预填数据 | 已修复 |
| FE-P0-4 | P0 | `apps/web/src/features/evalops/client.ts:16-22` | `evalClient.post()` 沿用 15s 默认超时，强杀 20–60s 真实 LLM 诊断与反思候选生成 | 已修复 |
| FE-P1-1 | P1 | `apps/web/src/features/evalops/evolution/eval-evolution.css` | AntD Drawer Portal 脱离 `.evalops` 作用域，抽屉内 C-07/C-05 告警与卡片失样式 | 已修复 |
| FE-P1-2 | P1 | `apps/web/src/features/evalops/evolution/task-detail.tsx:332, 913` | 发布确认弹窗 C-09 引用浏览态 `activeCand`，与后端实际发布的 `selectedCandidateId` 可能错配 | 已修复 |
| FE-P1-3 | P1 | `apps/web/src/features/evalops/evolution/task-detail.tsx:260-266` | 5 秒轮询调 `useRead.retry()` 导致整页卸载闪烁与定时器高频重建 | 已修复 |
| FE-P1-4 | P1 | `apps/web/src/features/evalops/reports.tsx`、`jobs.tsx` | Holdout 报告未显式标注脱敏聚合且未隐藏必报 403/409 的复制与重评按钮 | 已修复 |
| FE-P1-5 | P1 | `apps/web/src/features/evalops/evolution/task-detail.tsx:171-217` | 对比报告缺四分类筛选（隐藏 `Unchanged`/`Uncomparable`）、缺均分展示及单题试次深链 | 已修复 |
| FE-P1-6 | P1 | `apps/web/src/server/modules/evalops/evolution/badcases.ts:210`、`badcase-center.tsx` | 问题分组 `sample_badcase_ids` 混入未确认记录；前端未校验资产白名单与非 Prompt/Skill 禁用提示 | 已修复 |
| FE-P1-7 | P1 | `apps/web/src/features/evalops/evolution/task-create-drawer.tsx` | 切评测集不重置量规主指标；缺 `protectedDimensions` 选择、`<details>` 折叠与同载荷 `idempotencyKey` 缓存 | 已修复 |
| FE-P1-8 | P1 | `badcase-center.tsx`、`task-create-drawer.tsx`、`task-detail.tsx`、`analysis-run-feedback.tsx` | 搜索框未复用 `SearchBox`、双主按钮、`BadcaseDetailDrawer` 宽 960 应 640、缺 `htmlFor` 与批量诊断、高危弹窗未默认聚焦取消、Chat 反馈错误不可见/焦点错位 | 已修复 |

---

## 二、整改记录与复验结论

- 全部 10 项 P0（BE-P0-1..6、FE-P0-1..4）与 13 项 P1（BE-P1-1..5、FE-P1-1..8）及关键 P2 均已完成代码修复。
- 实测验证结果详见 `IMPLEMENTATION.md`。

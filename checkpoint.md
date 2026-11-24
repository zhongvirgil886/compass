# Checkpoint

## 最后更新

2026-11-23

## 当前版本

- 分支 `main` = `origin/main` = `b6115b6`，已合并老师仓库 `upstream/main@588ee4f`（标签 `lesson-24-checkpoint-20261123`）。
- 远程：`origin` 为个人仓库 `zhongvirgil886/compass`；`upstream` 为老师仓库 `shanggqm/compass`，课次标签已拉取。

## 最近完成

- 课前练习 Feature 编号 975 → `mai-specs/500-learning-checkin/`（老师第 21 课占用 975；编号脚本取“现有最小号 − 1”，学员 Feature 从 500 向下，老师从 97x 向下）。验收记录全部 pass，BRIEF Phase 仍为 draft，ROADMAP 仍列在“规划中”。
- 合并老师第 21–24 课代码；ROADMAP 冲突两边保留。`.env` 补齐新 example 的 14 个键（本地默认值）。
- 验证（2026-11-23，本机 macOS）：Home 44/44、Agent 578 通过 8 跳过、Web 171、data-seed 34、memory 1；各 app lint/typecheck、格式、契约漂移、workspace 边界通过。`scripts/restart.test.mjs` 失败（Corepack 下载 pnpm 12.21.0 超时，环境原因）。
- 未运行：`pnpm doctor` 的 Docker 项、`db:migrate`、`db:seed`、`smoke`（本机未安装 Docker）。

## 进行中

- 选择下一个练习需求：倾向第 25 课长任务上下文治理（老师 983 仅登记需求、无实现），备选重做第 24 课。尚未创建 Feature。
- 工作区 `apps/agent/tests/test_context_optimization_integration.py` 被会话外进程反复改为 ruff 格式（疑似编辑器保存格式化），未提交，来源待确认。

## 下一步

- 本机安装 Docker Desktop，补跑 `pnpm doctor`、`pnpm db:up`、`pnpm db:migrate`、`pnpm smoke`。
- 确认练习起点后用 `my-create-feature` 建 Feature（预计编号 499）；练习旧课从上一课标签切分支，如 `lesson-23-checkpoint-20261122`。
- 决定 500 打卡的 Phase 与 ROADMAP 是否改为已完成。
- 同步老师代码：`git fetch upstream --tags` 后 `git merge upstream/main`；推送大包遇代理断开时分批推送。
- 课程入口：Home `apps/home/src/lib/course-map.ts`（V5 大纲与验收）、`lesson-resources.json`（实际课次资料）；四次检查点的对应与提交方式老师尚未公布。

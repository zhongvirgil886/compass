# Checkpoint

## 最后更新

2026-11-24

## 当前版本

- 分支 `main` = `origin/main` = `d04b685`，已合并老师仓库 `upstream/main@588ee4f`（标签 `lesson-24-checkpoint-20261123`）。
- 远程：`origin` 为个人仓库 `zhongvirgil886/compass`；`upstream` 为老师仓库 `shanggqm/compass`，课次标签已拉取。

## 最近完成

- 本机 macOS 环境跑通（2026-11-23）：Homebrew 装 Docker Desktop 4.99，`pnpm doctor` 全 OK；`db:provision`、`db:migrate`（Agent 0018）、`db:seed` 三次幂等；`pnpm start` 后 `pnpm smoke` 通过，`local.admin` 能登录。
- 环境修复：`.venv` 残留项目搬迁前旧路径，已 `uv sync --locked --all-packages --reinstall` 并修正 activate；`.env` 补 `COMPASS_RUNTIME_STATE_KEY`（Fernet，空值时 Agent `/readyz` 503），需随 Agent 数据保留。
- 零售学员快照：装 git-lfs，`pnpm data:prepare` 校验通过，导入本地库 `retail_course`（72 表，租户 101 订单 102,606）。账号与连接参数见 `work/local-accounts.md`（Git 忽略）。
- 500 学习打卡结项：Home 命令检查与浏览器 S-001～S-003 复验通过，Phase done，ROADMAP 已完成；本地 4 个提交已推送。
- turbo 检测到 AI agent 会改写 `AGENTS.md` 软链接；已在 `turbo.json` 设 `agentGuidance: false`，guidance 块保留在 `docs/agent-rules.md`。
- 课件 PDF 在 `../../01_class`，只到第五篇（第 15–20 课），无逐课作业；课程资料发布到第 24 课。
- 已知失败：`scripts/restart.test.mjs`（Corepack 下载 pnpm 12.21.0 超时，环境原因）。

## 进行中

- 499 第 25 课练习 Feature（standard）已初始化：`mai-specs/499-lesson-25-long-task-handoff/` 与 ROADMAP 行未提交。第 25 课资料未发布，PRD 暂停；素材与四个首版范围问题记在其 `context/_INDEX.md`。
- `.idea/` 为 JetBrains 生成，其中 2 个文件已暂存，来源与是否忽略待用户决定。

## 下一步

- 用户在 DBeaver 连 `127.0.0.1:55432`（库 `retail_course`），完成课前任务最后一项。
- 第 25 课需求文档发布后恢复 499 PRD；此前可从 `lesson-23-checkpoint-20261122` 切分支重做第 24 课。
- 分析 Chat 需另配 `COMPASS_AGENT_SERVICE_TOKEN`、模型加密密钥与 Provider，并在 Web 完成 PromptOps 导入和整体发布。
- 同步老师代码：`git fetch upstream --tags` 后 `git merge upstream/main`；保留 `agentGuidance: false`。
- 课程入口：Home `apps/home/src/lib/course-map.ts`（V5 大纲与验收）、`lesson-resources.json`（实际课次资料）；四次检查点的对应与提交方式老师尚未公布。

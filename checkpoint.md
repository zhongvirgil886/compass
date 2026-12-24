# Checkpoint

## 最后更新

2026-12-24

## 当前版本

- 分支 `main` 与 `origin/main` 一致，代码基线 `44681dd`（其后只有 checkpoint 提交），已合并老师仓库 `upstream/main@5d3d557`（第 40 课及第 38–40 课 SDD 复盘；合并提交 `9d9cd0a`、`44681dd`）。合并后未运行 `pnpm check` / 测试，只做代码与课件同步。
- 练习分支均已推送：`practice/lesson-24` = `d928c19`，`practice/lesson-25` = `dc57135`。
- 远程：`origin` 为个人仓库 `zhongvirgil886/compass`（公开）；`upstream` 为老师仓库 `shanggqm/compass`，只拉取，课次标签已拉取。

## 最近完成

- 同步老师至第 40 课（2026-12-18～24）：第 38 课评测标准治理、第 39 课单评测集实验、第 40 课持续评测与受控自进化均已合并推送。第 37 课首次合并因 LFS 对象只在老师仓库（origin 404）中途失败，此后先 `git lfs fetch upstream upstream/main` 再合并。课程配套仓库仍为 `81daf78`（第 35 课）。
- 课件镜像 `learning/raw/`（不进 Git）：`sync.sh` 覆盖 95x 需求目录、随课附件、跟随开发手册与工具包。最近一次（`5d3d557`，2026-12-24）清单 162 份齐全，第 38–40 课 10 / 6 / 7 份；58 份第 21–34 课旧附件官网已 404，沿用上次镜像；唯一缺第 9 课 `dependencies.lock.json`。
- 学习笔记 `learning/笔记/`、`learning/全流程/` 与 499 PRD 草稿已提交并推送（`70a1b38`，用户确认公开，含 Run 私有上下文证据）；`learning/raw/` 继续本地忽略。
- 本项目 `.claude/settings.local.json` 加命令白名单（git、curl、`.venv/bin/python`、sync.sh、只读文本命令）；push、clean、reset --hard、restore、rm 仍需确认。
- 全流程案例展示（`learning/全流程/`）：案例 Run 换为 `c6fb3db9`（旧 `5036e40e` 留作历史）；总图与阶段 3 改为 key/value 实录（请求摘要、3.4 tool_calls 与执行结果）；表格适配约 283px 预览窗。`python3 learning/全流程/_build/check.py`：16 页 0 问题（2026-12-08）。
- 本机 macOS 环境跑通（2026-11-23）：Homebrew 装 Docker Desktop 4.99，`pnpm doctor` 全 OK；`db:provision`、`db:migrate`（Agent 0018）、`db:seed` 三次幂等；`pnpm start` 后 `pnpm smoke` 通过，`local.admin` 能登录。
- 环境修复：`.venv` 残留项目搬迁前旧路径，已 `uv sync --locked --all-packages --reinstall` 并修正 activate；`.env` 补 `COMPASS_RUNTIME_STATE_KEY`（Fernet，空值时 Agent `/readyz` 503），需随 Agent 数据保留。
- 零售学员快照：装 git-lfs，`pnpm data:prepare` 校验通过，导入本地库 `retail_course`（72 表，租户 101 订单 102,606）。账号与连接参数见 `work/local-config/`（Git 忽略，入口 README.md）。
- 500 学习打卡结项：Home 命令检查与浏览器 S-001～S-003 复验通过，Phase done，ROADMAP 已完成；本地 4 个提交已推送。
- turbo 检测到 AI agent 会改写 `AGENTS.md` 软链接；已在 `turbo.json` 设 `agentGuidance: false`，guidance 块保留在 `AGENTS.md` 正文 `.agents/rules/AGENTS.md` 末尾（原 `docs/agent-rules.md` 已删除）。
- 课件 PDF 在 `../../01_class`，只到第五篇（第 15–20 课）；课程资料发布到第 40 课，四篇课程作业已迁入 `docs/assignments/`。
- 已知失败：`scripts/restart.test.mjs`（Corepack 下载 pnpm 12.21.0 超时，环境原因）。

## 进行中

- 全流程展示审核：总图与阶段 3 待用户定稿，定稿后去掉阶段 3“待审核”横幅；生成 `_build/build.py`，检查 `_build/check.py`，待审事项在 `_build/待审核问题.md`。
- 499 第 25 课练习（standard）：PRD 草稿 `mai-specs/499-lesson-25-long-task-handoff/spec/PRD.md`（2026-11-29）待评审，已随 `main` 提交；BRIEF 约定在 `practice/lesson-25` 开发，该分支尚未包含 PRD 草稿，且落后 `main` 约 60 个提交。

## 下一步

- 下次本地启动前先 `pnpm db:up`、`pnpm db:migrate`：第 38–40 课新增 Web 迁移 0015–0021、Agent 迁移 0026–0027；本地库当前版本未核实（2026-12-24 Docker 未运行）。
- 阶段 3 定稿后逐页把阶段 1、2、4–7 与 4.2.x 切到 Run `c6fb3db9`；可选把 3.4 标题改为“请求得到的响应（进入阶段四）”。未核实：检索模式受理时如何写入 `context_binding.search`。
- 用户在 DBeaver 连 `127.0.0.1:55432`（库 `retail_course`），完成课前任务最后一项。
- 评审 499 PRD（默认预算、插话语义、数据版本口径、对比实验与 UI 文案待确认），再在 `practice/lesson-25` 写技术方案。
- 分析 Chat 需另配 `COMPASS_AGENT_SERVICE_TOKEN`、模型加密密钥与 Provider，并在 Web 完成 PromptOps 导入和整体发布。
- 同步老师代码：`git fetch upstream --tags`，`git lfs fetch upstream upstream/main`，再 `git merge upstream/main`；保留 `agentGuidance: false`；合并后后台跑 `bash learning/raw/sync.sh`（串行下载，约 25 分钟）。脚本运行中不要中断重跑：启动时会先删 `.site.prev`，那 58 份官网已下线的附件会丢失。
- 课程入口：Home `apps/home/src/lib/course-map.ts`（V5 大纲与验收）、`lesson-resources.json`（实际课次资料）；课程作业见 `docs/assignments/`。

# Checkpoint

## 最后更新

2026-11-29

## 当前版本

- 分支 `main` = `origin/main` = `45ce561`，已合并老师仓库 `upstream/main@f31263e`（标签 `lesson-27-checkpoint-20261128`，第 27 课）。
- 工作分支 `practice/lesson-24` @ `0db593d`（代码重置为第 23 课基线），498 练习改动在此分支、未提交；不跟进 `main`。
- 远程：`origin` 为个人长期维护仓库 `zhongvirgil886/compass`；`upstream` 为老师仓库 `shanggqm/compass`，只拉取合入本地 `main`，从不推送。

## 最近完成

- 498 第 24 课练习（大结果落盘与同 Run 回读）：T1～T8 实现与六轮代码评审完成，无 P0/P1；T9（AC-12）2026-11-29 在 Web + DeepSeek v4-pro 非受管 Run 通过（一万行只查一次、301 字节回执、同 ref 回读第 8,001 行，原件 sha256 一致），证据见 `mai-specs/498-…/IMPLEMENTATION.md`；N-16 文档已修，N-16/N-17 待复评。
- 老师第 25～27 课已合入 `main` 并推送（冲突：`.agents/rules/AGENTS.md` 两边保留、ROADMAP 三行保留）。规则正文已从 `docs/agent-rules.md` 迁到 `.agents/rules/AGENTS.md`。
- 本机 T9 环境：`.env` 已填 `COMPASS_AGENT_SERVICE_TOKEN`、`COMPASS_MODEL_ENCRYPTION_KEY`（备份 `work/model-encryption-key.backup`）；PromptOps 发布 generation 1；Web 有教学租户 `course`/工作区 `lab`、模型 `deepseek-v4-pro`（启用、Chat 可见）、连接 `retail_course`（只读角色 `retail_course_reader`，密码在 `work/local-accounts.md`）。
- 本机 macOS 环境跑通（2026-11-23）：Docker Desktop 4.99，`pnpm doctor` 全 OK；`db:provision`、`db:migrate`、`db:seed` 幂等；`pnpm smoke` 通过。`.env` 的 `COMPASS_RUNTIME_STATE_KEY`（Fernet，空值时 Agent `/readyz` 503）需随 Agent 数据保留。
- 零售学员快照导入本地库 `retail_course`（72 表；`channel_product_daily` 三租户 442,914 行）。
- 500 学习打卡已结项；turbo `agentGuidance: false` 防止改写 `AGENTS.md` 软链接。
- 课件 PDF 在 `../../01_class`，只到第五篇（第 15–20 课）。

## 进行中

- 498：Phase `dev`，已跟踪 24 个文件修改、新增 12 个文件，均未提交（`apps/web/next-env.d.ts` 为 `next dev` 自动改写，不属于 498）。
- 本机 `.env` 为 T9 临时改动，均属运行策略指纹，改动后须停服、`promptops.sync --apply --reset-runtime-policy` 再启动：`COMPASS_CONTEXT_RUNTIME_ENABLED=false`（关闭受管模式）、`COMPASS_ROUTING_FLASH_PROVIDER_ID` 指向 v4-pro、`COMPASS_DATA_ALLOWED_ENDPOINTS` 加 `127.0.0.1:55432`；改前备份在 `work/.env.bak-*`。
- 499 第 25 课练习草稿已提交到 `main`（Phase 暂停）。
- `.idea/` 来源与是否忽略待用户决定。

## 已知问题

- 基线缺陷：受管 Run 中普通 PostgreSQL 的 SQL 只登记 `transient` 来源，步骤重放以 `epoch=None` 复核必然失败（`source_access_denied`/`source_result_expired`），与 498 无关，超出范围。
- Next.js 16.4.1 安全升级提醒会让 `pnpm start` 隔一次退出一次，再启动即可；是否升级待用户决定。
- `scripts/restart.test.mjs` 因 Corepack 下载 pnpm 超时失败（环境原因）。

## 下一步

- 498 收尾：复评 N-16/N-17；补 CI（副本 E2E、Web 浏览器）与零售测试库 2 项集成用例；结项后按需对照老师 `lesson-24-checkpoint-20261123`。
- 练习分支合入新 `main` 时，本地 `CLAUDE.md` 软链接改指 `.agents/rules/AGENTS.md`。
- 第 25 课需求文档发布后恢复 499 PRD。
- 同步老师代码：`git fetch upstream --tags`，在 `main` 合入 `upstream/main`，提交 `chore: merge teacher upstream through lesson NN`，只推 `origin`。
- 用户在 DBeaver 连 `127.0.0.1:55432`（库 `retail_course`），完成课前任务最后一项。
- 课程入口：Home `apps/home/src/lib/course-map.ts`（V5 大纲与验收）、`lesson-resources.json`（实际课次资料）；四次检查点的对应与提交方式老师尚未公布。

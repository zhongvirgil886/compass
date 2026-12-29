# 学习区入口

本目录是《企业级Agent工程架构实战营》的个人学习层。各课笔记以老师发布的为准，放在 [`老师笔记/`](老师笔记/README.md)，随仓库提交；`raw/` 是老师资料的完整本地镜像，不进 Git。

## 资料来源

| 来源 | 地址 | 本地位置 |
| --- | --- | --- |
| 老师代码仓库（只拉取） | https://github.com/shanggqm/compass（remote `upstream`） | 合入本地 `main`；按课次的需求与方案另镜像到 `raw/repo/` |
| 自己的仓库 | https://github.com/zhongvirgil886/compass（remote `origin`） | 本仓库 |
| 课程说明站点 | https://shanggqm.github.io/compass/ | `raw/site/<页面>/index.html` 与同名 `.txt` 正文 |
| 历次课程详细笔记 | https://shanggqm.github.io/compass/resources/ | `老师笔记/第NN课/`；原始镜像在 `raw/site/resources/lessons/<课号>/` |
| 课程配套仓库（只拉取） | https://github.com/shanggqm/agent-engineering-course-kit | 仓库外 `01_class/agent-engineering-course-kit/`（git clone，已禁用推送） |
| 配套在线工具（第 02 课选型） | https://shanggqm.github.io/agent-engineering-course-kit/agent-architecture-composer/ | — |
| 课件 PDF | 仓库外 `01_class/` | 目前只有第一至第五篇 |

资料页 `/resources/` 是阅读器（`?lesson=N&doc=id`），文档清单来自上游 `apps/home/src/lib/lesson-resources.json`。逐份文档与仓库源文件的对照见自动生成的 [raw/README.md](raw/README.md)。

课程配套仓库按篇章和课次组织，有以下三类站点上没有的内容：

- 篇章作业：第二、五、六、七篇各一份 `assignment/README.md`。第五至七篇的作业注明了 Compass 基线标签。
- 每课资料：第 21–30 课有 PRD、TECH_DESIGN、CODE_DESIGN 等 Markdown 与 HTML，以及配图；第 11–20 课是资料包 zip。站点上同名文档的版本可能不同。
- 第 02 课选型工具 Composer 和开营直播的 JEV Playground。

PPT 和课程大纲在老师的非公开课程开发仓库，配套仓库里没有。课件以 `01_class/` 的 PDF 为准。

老师 2026-12-08 在配套仓库 README 里说明：后续课件与配套资料统一迁到 Compass，入口是课程站点和上游的 `mai-specs/`。因此第 31 课以后的资料以课程站点镜像为主，配套仓库主要保留第 30 课以前的内容和篇章作业。

## 同步约定

每次合入老师上游后，执行：

```bash
bash learning/raw/sync.sh
```

1. 先对比新旧 `lesson-resources.json`，记下站点新增、删除和改动的课程资料。
2. 运行脚本重建 `raw/`。它会删除并重新生成 `raw/repo`、`raw/site` 和 `raw/README.md`，所以不要在 `raw/` 里写笔记。最后由 `learning/export-notes.py` 把老师当前发布的笔记导出到 `老师笔记/`；老师已下线的旧附件只留在 `raw/`。
3. 查看 `raw/README.md` 的“失败或跳过的项”，然后汇报这次新增了哪些课次资料。
4. 提交并推送 `老师笔记/` 的变化，只有内容改过的文件会上传。
5. 更新课程配套仓库，并汇报它新增了什么：

   ```bash
   K=../../01_class/agent-engineering-course-kit; old=$(git -C "$K" rev-parse HEAD); git -C "$K" pull --ff-only && git -C "$K" log --stat --format='%h %cs %s' "$old"..HEAD
   ```

脚本只做 `git fetch upstream`、`git archive`、`curl` 和笔记导出，不切分支；工作区里只会更新 `老师笔记/`。完整下载约 25 分钟。

## 目录

| 目录 | 内容 |
| --- | --- |
| `老师笔记/` | 老师当前发布的各课笔记，自动生成，不要手改 |
| `raw/` | 老师资料的只读镜像，自动生成，不要手改 |
| `笔记/` | 自己写的内容，目前只有第 22 课的《意图分流提示词治理方案》 |

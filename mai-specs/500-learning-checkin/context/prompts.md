# Prompt 记录 — 500 Home 学习打卡工具

返回 [BRIEF](../BRIEF.md)

记录本 Feature 开发中实际使用的 Prompt 和 Skill 调用，便于复现与演示。工具：Claude Code（桌面版 Code 标签页），项目已用 my-ai-infra 接入 SDD Skill。日期均为 2026-11-18。

## 1. 用户 Prompt（原话）

| 顺序 | Prompt | 作用 |
|---|---|---|
| 1 | 继续盘点本项目，看有哪些具体需要完成作业需求。课件参考 `01_class\` 第三 第四篇 | 从课件梳理作业，定位课前练习“给 Home App 增加学习打卡工具” |
| 2 | 先搭好开发环境 | 在 WSL2 中准备 Compass 运行环境（与本 Feature 的产物无关，只为能运行和演示） |
| 3 | 开始做打卡 Feature | 启动本 Feature：创建 SDD 目录，出对齐卡 |
| 4 | 按建议确认 | 确认对齐卡的 3 项决定与全部假设 |
| 5 | 通过 | 确认首份成品，进入验收补齐 |

## 2. Skill 调用

| 阶段 | Skill | 输入 | 产物 |
|---|---|---|---|
| 创建 Feature | `my-create-feature` | slug `learning-checkin`、标题“Home 学习打卡工具”、simple、模块 `apps/home`（先 `--check` 预检，再正式执行） | [BRIEF.md](../BRIEF.md)、[_INDEX.md](_INDEX.md)、ROADMAP 登记 |
| 需求 | `my-create-prd` | `mai-specs/500-learning-checkin（simple 档位，输入以已确认的 alignment.md 为准）` | [PRD.md](../spec/PRD.md) |
| 技术方案 | `my-create-design` → `my-render-design-html` | `mai-specs/500-learning-checkin（simple，需求源 spec/PRD.md）` | [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) |
| 实现与验收 | 按全局规则（先把样例写成失败的检查，再实现） | 已确认的 S-001～S-003 与 PRD AC | `apps/home` 代码与单测、[ACCEPTANCE.md](../test/ACCEPTANCE.md) |

创建 Feature 的参数（`init-feature.mjs`）：

```bash
node .claude/skills/my-create-feature/scripts/init-feature.mjs \
  --project "$HOME/projects/compass" \
  --slug learning-checkin \
  --title "Home 学习打卡工具" \
  --summary "在 Home 学习指南中记录所学课次、学习日期和一句学习收获，查看打卡历史，记录保存在当前浏览器。" \
  --background "课前练习·最小 SDD Feature：学员用一次小功能开发走通需求、设计、实现与验收；学习指南目前只有练习描述，没有可用的打卡工具。" \
  --profile simple \
  --modules "apps/home"
```

## 3. 起作用的项目与全局约束

这些规则不是本次输入的 Prompt，但决定了 AI 的做法：

- 用户级 `AGENTS.md`：
  - 新增用户可见行为前先出[对齐卡](../alignment.md)，用户明确确认后才写实现；
  - 确认后先把样例写成检查并确认它在实现前失败；
  - 默认“先看样品”，首份成品后停下等“通过 / 改 / 停”。
- 项目 `AGENTS.md`（`docs/agent-rules.md`）：
  - 改 UI 前读 `docs/ui-style-guide.md`；改 Next.js 前读 `apps/home/AGENTS.md` 和已安装的 Next 文档；
  - 单应用代码须通过 `pnpm lint/typecheck/test -F home`；
  - Feature 文件访问只限当前 Feature。
- `docs/ui-style-guide.md`：
  - 输入必须有可见标签，错误紧邻字段并有程序关联；
  - 失败提交保留输入；
  - 支持 390px 窄屏和键盘操作。

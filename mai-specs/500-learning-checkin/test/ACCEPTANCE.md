# 验收记录 — 500 Home 学习打卡工具

返回 [BRIEF](../BRIEF.md) · 需求与 AC：[PRD](../spec/PRD.md) · 样例：[对齐卡](../alignment.md)

- 执行日期：2026-11-18
- 环境：WSL2 Ubuntu-24.04，Node 24.12.0，pnpm 11.3.0；`pnpm start` 启动的 Home dev 服务 `http://127.0.0.1:8101`；Claude 桌面版内置浏览器（Chromium），视口 1024×768 与 390×844。
- 代码基线：`main@ce360a9` 加本 Feature 未提交改动。
- 结果取值：pass / fail / not_run / blocked / error。

## 命令检查

| 检查 | 命令 | 结果 | 证据 |
|---|---|---|---|
| 样例先失败 | `node --test tests/checkin.test.mjs`（实现前） | pass | 模块不存在，用例失败（fail 1） |
| 单测 | `pnpm test -F home` | pass | tests 29 / pass 29 / fail 0，其中 `checkin.test.mjs` 8 个用例 |
| Lint | `pnpm lint -F home` | pass | exit 0，`--max-warnings 0`。首次运行报 2 个 `react-hooks/refs` 错误，已改为独立 ref 修复 |
| 类型 | `pnpm typecheck -F home` | pass | exit 0 |
| 构建 | `pnpm build -F home` | pass | exit 0，`/learning` 静态生成（○） |
| 格式 | `pnpm exec prettier --check`（本次 5 个代码文件） | pass | All matched files use Prettier code style |

## 样例与 AC

| 样例 / AC | 操作 | 结果 | 证据 |
|---|---|---|---|
| S-001 / AC-01 | 清空存储，选第 11 课，日期默认 2026-11-18，键入“Harness 管任务，Runtime 管一次逻辑调用。”，按 Enter；再刷新 | pass | 显示“共 1 条”和“已打卡：第 11 课 · 2026-11-18”；收获清空，课次保留，焦点回到收获；刷新后仍为 1 条，存储为 1 条合法 JSON |
| S-002 / AC-02 | 再次提交第 11 课 + 同一天（收获“另一句收获”）；另对第 13 课在同一任务里连续触发两次 `click()` | pass | 第一种：仍 1 条，课次下方显示“第 11 课在 2026-11-18 已打卡”，`aria-invalid` 和 `aria-describedby` 关联正确，输入保留，焦点在课次。第二种：click 计数 2，只新增 1 条，并显示重复提示 |
| S-003 / AC-03 | 让 `Storage.prototype.setItem` 抛 `QuotaExceededError`，提交第 14 课；恢复后刷新 | pass | 页面显示 4 条（原 3 条 + 新 1 条），存储仍为 3 条；状态区显示“当前浏览器无法保存，这条记录刷新后会丢失。”；刷新后为 3 条 |
| AC-04 空 / 超长收获 | 单测：空串、纯空格、141 字、前后有空格的 140 字 | pass | 错误文案与 PRD 一致，140 字去空格后保存 |
| AC-05 日期与课次 | 单测：明天、空、2026-02-30、课次 0 / 44 / 1 | pass | 错误文案与 PRD 一致，第 1 课可保存 |
| AC-06 损坏数据 | 单测：非 JSON、非数组、混入坏条目；浏览器：在存储里追加一条 `{id:"bad", lesson:"x"}` 后刷新 | pass | 单测中只保留合法条目，`corrupted` 为 true。浏览器显示 5 条合法记录和“部分历史记录无法读取，已跳过。”，验证后已移除坏条目 |
| AC-07 排序 | 单测：不同日期、同日不同创建时间 | pass | 日期倒序，同日按创建时间倒序 |
| AC-08 键盘 | 从课次开始逐次按 Tab；在收获中键入后 Tab 到“打卡”，按 Space | pass | 顺序为：课次 → 学习日期（年 / 月 / 日 / 日历按钮，Chromium 原生 4 个停靠点）→ 学习收获 → 打卡。按钮 `:focus-visible` 有焦点环；Space 提交成功，焦点回到收获 |
| AC-08 窄屏 | 视口 390×844 刷新 | pass | `scrollWidth` 等于 390，无横向滚动；表单在历史之上 |
| AC-09 回归 | 课前清单勾选再取消；顶部导航数量；控制台 | pass | 清单 0/7 → 1/7 → 0/7，打卡记录不受影响；顶部导航 7 项；控制台无错误和水合警告 |
| 多标签页同步 | 两个标签页同时打开 `/learning#checkin`，在 B 页打卡第 16 课 | pass | A 页不刷新，从“共 4 条”变为“共 5 条”，顶部为“第 16 课 自主分析闭环” |
| 暗色主题 | — | not_run | Home 未提供暗色主题，不适用 |

## 未覆盖与说明

- 组件交互没有自动化 UI 测试，靠上述浏览器手工步骤验证。项目当前没有 Home 的 UI 测试框架，本次不引入。
- 技术方案 HTML 审阅版：通过 Home dev 服务临时托管验证，4 张 Mermaid 图都能解析并渲染，代码高亮 3 处，390px 无横向滚动。验证后已删除临时副本。
- 以上为 2026-11-18 首次验收，当时改动未提交 Git；实现随后在 `a9c8e54` 提交。

## 结项复验（2026-11-23）

- 环境：macOS，`main@e5b8a85`（已合并老师第 21–24 课）；`pnpm dev -F home` 启动的 `http://localhost:8101`；Claude 桌面版内置浏览器。
- 自 `a9c8e54` 起，打卡模块、组件、样式、单测与 `learning/page.tsx` 均无改动。

| 检查 | 结果 | 证据 |
|---|---|---|
| `pnpm test -F home` | pass | tests 44 / pass 44 / fail 0 |
| `pnpm lint -F home`、`pnpm typecheck -F home` | pass | exit 0 |
| `pnpm build -F home` | pass | exit 0，`/learning` 静态生成（○） |
| Prettier（打卡相关 5 个文件） | pass | All matched files use Prettier code style |
| S-001 / AC-01 | pass | 清空存储后第 11 课 + 当天打卡：“共 1 条”，状态“已打卡：第 11 课 · 2026-11-23”，收获清空、焦点回到收获；刷新后仍 1 条 |
| S-002 / AC-02 | pass | 同课次同日再提交：存储仍 1 条，课次下方“第 11 课在 2026-11-23 已打卡”，`aria-invalid=true`，焦点在课次，收获保留 |
| S-003 / AC-03 | pass | `setItem` 抛 `QuotaExceededError` 后提交第 14 课：页面“共 2 条”，存储仍 1 条，状态区显示刷新后会丢失 |
| AC-08 窄屏 | pass | 390×844：`scrollWidth` 390，表单在历史之上 |
| 控制台 | pass | 无错误 |

- 复验后已清除测试用存储。AC-04～AC-07 由单测覆盖，键盘 Tab 顺序沿用首次验收结果，本次未重走。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Web UI 约束

- 改动页面、组件、代码展示或交互状态前，必须阅读并遵循 [Compass UI 样式规范](../../docs/ui-style-guide.md)。
- 复用 [设计变量](src/app/ui-system.css)和 [共用组件](src/components/ui)。新增通用变体时同步更新规范和产品内的「体验指南」。
- 在实际页面检查桌面、窄屏和键盘操作。对有请求的组件检查进行中、成功和失败，对代码展示检查长行、换行和复制。

### EvalOps Ant Design 约束

- EvalOps 抽屉和抽屉表单统一使用 Ant Design 组件。抽屉正文保持 24 px 内边距，字段标签与控件间隔 8 px，字段之间间隔 16 px，默认控件高度 40 px。
- Ant Design 样式必须限定在 `.evalops-drawer` 或 `.compass-set-drawer` 下。禁止用未限定范围的 `label`、`input`、`select`、`textarea` 或 `.ant-*` 选择器覆盖产品全局样式。
- 枚举项不超过 3 个时使用 `Radio.Group`。多选使用 `Checkbox.Group`。每个操作区只保留一个主按钮，取消使用文本按钮。
- 修改抽屉表单后必须截图检查标签、控件、按钮、内边距、焦点状态和窄屏换行。

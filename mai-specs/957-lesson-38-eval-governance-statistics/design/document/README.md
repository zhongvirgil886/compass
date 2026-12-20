# 第 38 课技术方案阅读版

`TECH_DESIGN.md` 是 EvalOps 评测集工程规范的维护源，`guide.md` 是离线阅读稿，`edition.json` 是阅读版生成配置。当前主线围绕 v4 统一协议、领域模型、金标准、评估标准、Aspect、版本生命周期、校验、API 和第 39 课执行交接展开。四个历史场景仅保留在代码兼容说明中。

Web 运行时契约位于 `apps/web/src/contracts/` 和 `apps/web/src/server/modules/evalops/sets/`。修改协议、判分器或执行绑定后，先核对主方案中的实体、字段和 API，再重新生成 HTML。阅读版不复制一套可编辑的协议定义。

```bash
lesson=mai-specs/957-lesson-38-eval-governance-statistics
for file in standard-v1.schema.json standard-v1.examples.json calibration-v1.examples.json; do
  cp "apps/web/src/contracts/evalops-$file" "$lesson/spec/$file"
done
cp "$lesson/spec/第38课-六套评测集评分标准.xlsx" apps/web/public/evalops-standards.xlsx
node scripts/course-design/reader.mjs mai-specs/957-lesson-38-eval-governance-statistics/design/document/edition.json
pnpm exec prettier --write --ignore-path /dev/null mai-specs/957-lesson-38-eval-governance-statistics/design/TECH_DESIGN.html
```

按[课程阅读规范](../../../../docs/ui-style-guide.md#技术方案-html-阅读版)检查独立文件。断网后分别从顶栏和课程页头检索，检查章节跳转、Esc 返回、代码展开与复制、图表缩放与导出。桌面与 390 px 窄屏均检查表格和长行，阅读器使用系统明暗主题。

四个历史场景的评分示例仍由 `STANDARDS.md` 单独维护。它不属于本技术方案的主线。主方案更新后执行 `node apps/home/scripts/lesson-resources.mjs --lesson 38`，同步 Home 的离线资源。

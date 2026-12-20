# 第 37 课 · 评测集技术设计与制题分工

[技术方案](TECH_DESIGN.md) · [离线阅读版](TECH_DESIGN.html) · [PRD](../spec/PRD.md) · [逐题资料](../spec/cases/README.md)

**借助 AI 构建评测集** · [Markdown 指南](AI_DATASET_GUIDE.md) · [离线 HTML](AI_DATASET_GUIDE.html)

指南按时间呈现开发对话，保留当时的追问和改口。AI 回复摘要和调优复盘与提问分开展示。[早期对话摘录](document/prompt-notes.md)保留了当时的背景说明。题量、判据与复核的关键调整见 [SDD 全链路踩坑与调优复盘](../review/sdd_retrospective.html)。

文末四张题表由[生成脚本](document/question-tables.mjs)从[公开选题稿](../spec/cases/topics.json)和[验证题](production/README.md)生成。[补充资料](document/question-notes.json)记录复核后的标签变更、记忆召回要点和 12 道多轮验证题。180 个验证成员使用实际题面。112 个测试题位展示公开题稿，封存题面和答案留在受控环境。修改正文或题源后，从 Compass 根目录运行 `node mai-specs/958-lesson-37-eval-dataset-construction/design/document/render-ai-guide.mjs`，同步更新 Markdown 文末题表和离线 HTML。

技术方案 HTML 依次展示分层架构、数据库 ER 图、集合与金标准的通用存储结构、时序、状态变化和变更文件清单。Markdown 保留工程设计、制题计划和验收映射。数据库以 Web 的 `0014_evalops_sets` 迁移为准。

[金标准正文 Schema](../spec/schema/gold-expected-v1.schema.json) · [八个分项预期示例](../spec/schema/example-gold-expected.json) · [版本与签认的对应关系](../spec/SET_SCHEMA.md#金标准与签认如何对应)

## 实际运行

[实施与验收](production/IMPLEMENTATION.md) · [模型输出和复建](production/README.md) · [首批独立核验](production/verify-first.md) · [Web 导入说明](../../../apps/web/db/main/README.md#导入草稿)

## 原型预览

在 Compass 根目录运行以下命令。原型随课附带公开离线版的 EvalOps 界面与特征字典，环形图使用内置 SVG。预览服务只读取本课原型、公共样式和 Compass 标识。

```bash
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/preview.mjs
```

打开[通用评测集](http://127.0.0.1:8370/#sets)或[端到端回答的金标准](http://127.0.0.1:8370/#sets/answer/gold)。从 C080 开始，独立作答后再对照建议、保存判定稿、确认或退回，查看修订记录和发布预检。也可以切换到[意图](http://127.0.0.1:8370/#sets/intent/gold)、[记忆](http://127.0.0.1:8370/#sets/memory/gold)、[搜索](http://127.0.0.1:8370/#sets/search/gold)或[运行题示例](http://127.0.0.1:8370/#sets/retail/gold)。演示中「产品人员」具备专项签认资格，可用「平台管理员」对照本人独立稿和资格限制。正式资格由服务端按名单核验。页面使用内存样例，刷新复位。服务只监听本机，结束预览时按 Ctrl+C。

## 从生成到入库

[分批说明](GENERATION.md) · [27 批任务清单](generation-plan.jsonl) · [导入包 v1](../spec/schema/offline-package-v1.schema.json) · [C080 样例](../spec/schema/example-offline-package.json) · [包校验器](document/check-package.mjs)

按母题分批生成一份可见题面，再按去向生成可选建议。独立核对目录、权限、资料和数值。装包时记录题源、环境、脚本、判定建议与校验引用。技术方案第 5 节规定写库脚本的预检、显式提交、回滚与重放。[Web 导入脚本](../../../apps/web/scripts/evalops-import.mjs)支持预检、按摘要提交与回执重放。下面的本地工具可复算计划并校验合成样例，均不联网调用模型或写库。

### 在本地检查一份题包

```bash
lesson=mai-specs/958-lesson-37-eval-dataset-construction
node "$lesson/design/document/check-package.mjs" --file "$lesson/spec/schema/example-offline-package.json"
```

此命令只检查文件内的字段、引用、去重和成员关系，输出内容摘要及数量。C080 示例预期为 3 集、1 题、3 成员、3 份建议、3 份 Pending、0 份签认。实际授权、核算材料、跨包同源、历史版本、重复 JSON 键检查与变更计划由后续 Web 导入端负责。示例文件给出待核的确认收入建议。交互原型另设一份混用支付 GMV 的草稿，供演练如何查出并纠正口径错误。

## 两张表怎么用

| 模板                            | 谁使用                                           | 怎么填                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [逐题生产表](case-plan.csv)     | 制题人和环境负责人，每个公开位置 1 行，共 260 行 | 按原始题设准备前文、授权和材料。按模型批次备题，登记实际取材、入库类型、题源与包修订、摘要和回执。直接选用已结算 Run 时登记目标任务                                                               |
| [逐成员复核表](review-plan.csv) | 复核组织者，每个位置与集合的组合 1 行，共 280 行 | 按实际引用找到集合成员，登记建议和独立校验状态，独立稿提交后核对差异及处理，登记成员代次、金标准 ID、稿次、核验引用、判定摘要、签认回执和实际等级。表内目标等级用于安排人选，初始状态均为 Pending |

两张表仅供备课和分工，含公开题设与判定线索。标注人独立作答时只读获准的题面和资料。表格重建会覆盖这两份空模板，工作副本保存到受控位置。实际测试题、身份映射、授权材料与答案留在受控工作区。脚本导入和第 36 课运行入库共享候选库。金标准按成员代次复核。

1. **先留独立题源**。C 批 104 个公开测试位置来自 99 个公开母题。按考点整族替换，重新核验与验证组的独立性。找不到未曝光任务时保留缺口。
2. **跑通 A 批**。从 A01 的 9 个位置中先取 7 个，C053 和 C153 留在 B 波，按复核表分别准备 2、2、1、3 份资料。C080 在搜索和回答两集引用同一个 Case，分别核对过程与金额。用第二个获权账号重开四份冻结版本。
3. **逐层增补**。B 批再取 149 题，补做 160 份验证材料，其中 2 份沿用 A 批题源。C 批在整族替换后完成 112 份测试材料。最后按实际 Case、母题和成员分别去重统计。

备料提示沿用技术方案的代号。J 为路由目录，R 为零售数据，H 为华东专项账本，M 为隔离记忆，W 为产品说明，P 为权限环境。该列给出准备起点，仍须逐条核对题设中的材料和权限。

## 在 Compass 根目录重建

下载的 HTML 可直接离线阅读。重新生成 HTML 需要在本地安装项目的 `my-design-to-html` Skill 和渲染依赖。第 37 课检查点校验金标准正文 v1，整合版在 Web 提供 v2 契约时一并校验扩展字段。

使用仓库指定的 Node.js 和已安装的依赖。[正文检查脚本](document/check-gold.mjs)复用 Web 依赖中的 Ajv，检查 8 个正文样例、T2 交接示例和 15 个反例。计划和分工脚本校对[公开题稿](../spec/cases/topics.json)、[建设计划](../spec/benchmark-plans.json)与[意图目录](../../../apps/agent/src/compass_agent/prompts/support/routing/scenes.json)，生成分工表。准备脚本调用[结构检查](document/check-storage.mjs)，核对 Web 的八张表、特征和 JSONB 契约，把五幅 SVG、带字段注释的类型和存储示例填入阅读稿，再按[阅读版配置](document/edition.json)生成单文件 HTML。

```bash
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/plan-batches.mjs
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/check-package.mjs
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/check-gold.mjs
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/worksheets.mjs
node mai-specs/958-lesson-37-eval-dataset-construction/design/document/prepare.mjs
```

只重建两张表时执行 `node mai-specs/958-lesson-37-eval-dataset-construction/design/document/worksheets.mjs`。脚本检查去重题数、母题分组、批次、用途、分层配额、目标等级、41 项意图和 15 对易混题。题稿或目录变化时先检查报错的分层和两张表的统计，再同步技术方案。

[阅读稿](document/guide.md)、CSV 和 HTML 都由脚本生成。工程方案维护在 [TECH_DESIGN.md](TECH_DESIGN.md)。阅读版只需运行最后一条命令。修改[阅读文案](document/reading.md)、[矢量图](document/figures.mjs)或[存储类型](document/storage.ts)后用 [prepare.mjs](document/prepare.mjs) 重新装配。分工字段由 [worksheets.mjs](document/worksheets.mjs) 维护。离线验收时将 HTML 单独放到空目录，断网打开，检查目录、两个搜索入口、代码复制、图表放大与导出，检查桌面与窄屏的表内滚动。

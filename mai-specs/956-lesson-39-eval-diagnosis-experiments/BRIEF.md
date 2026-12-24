# 956: 第 39 课｜EvalOps 系统实战——自动评测、问题诊断与调优实验

| 项         | 值                                                              |
| ---------- | --------------------------------------------------------------- |
| Phase      | dev                                                             |
| Profile    | standard                                                        |
| 优先级     | P1                                                              |
| 负责人     | andy                                                            |
| 目标日期   | 2026-12-19                                                      |
| 涉及子系统 | apps/web、apps/agent、apps/memory、质量门禁、执行追踪、受控实验 |

## 目标与范围

第 38 课将 Gold v4、Standard v4 与评测集冻结版绑定。第 39 课从一套集保存实验、按题重复、独立复跑、分析与复核。当前版本只保留四套课程集及四份配套标准，为 292 个评测集成员重新建立参考内容。旧协议与多集联合不进入新实验。多集套件与版本对照后置。

## 有效约定

以 [PRD v4.0](spec/PRD.md) 为验收源。web/main 迁移至 0020，Agent 沿用 0026。课程资产重建独立于结构迁移，先备份、隔离演练，再在课程工作区切换。历史评审及实施记录按版本阅读。

## 上下文索引

- [素材索引](context/_INDEX.md)

## 阶段产物

- [产品规格 PRD（第 39 课评测执行与报告管理）](spec/PRD.md)（Profile：`standard`，模板：`mai-specs/_templates/PRD.tmpl.md`）
- [静态高保真交互原型](spec/prototype/index.html)
- [技术方案设计（主方案）](design/TECH_DESIGN.md)
- [代码实现设计附录](design/CODE_DESIGN.md)
- [离线图解审阅版 HTML](design/TECH_DESIGN.html)
- [代码设计离线阅读版](design/CODE_DESIGN.html)
- [架构与多视角评审结论](review/design_review.md)
- [代码复审与修复](review/code_review.md)
- [验收计划与结果](test/TEST_PLAN.md)
- [实施与实机验收报告](IMPLEMENTATION.md)

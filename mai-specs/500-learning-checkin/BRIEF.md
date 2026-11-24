# 500: Home 学习打卡工具

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | simple |
| 优先级 | P1 |
| 负责人 | 待填 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/home |

## 一句话描述

在 Home 学习指南中记录所学课次、学习日期和一句学习收获，查看打卡历史，记录保存在当前浏览器。

## 背景

课前练习·最小 SDD Feature：学员用一次小功能开发走通需求、设计、实现与验收；学习指南目前只有练习描述，没有可用的打卡工具。

## 关键决策

- 2026-11-18 用户确认[对齐卡](alignment.md)：入口 `/learning#checkin`；课次第 1–43 课；最小版本不支持删除；收获上限 140 字。
- 阶段选择：simple PRD → simple 技术方案 → 实现 → 验收记录。PRD 为需求与 AC 唯一维护源。
- 2026-11-18 首份成品经用户“通过”。验收结果见验收记录：命令检查、S-001～S-003 与 AC-04～AC-09 全部 pass。Phase 保持 draft，未提交。
- 2026-11-23 编号由 975 改为 500：老师仓库第 21 课占用 975，且编号脚本按“现有最小号减一”分配；学员 Feature 从 500 起递减，与老师 97x 区段分开。
- 2026-11-23 用户要求收尾。在 `main@e5b8a85`（macOS）复验：Home 命令检查全部通过，浏览器重走 S-001～S-003 与窄屏均 pass，详见验收记录“结项复验”。Phase 改为 done，ROADMAP 移入已完成。

## 上下文索引

- [对齐卡](alignment.md)
- [PRD](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)）
- [验收记录](test/ACCEPTANCE.md)
- [Prompt 记录](context/prompts.md)
- [素材索引](context/_INDEX.md)

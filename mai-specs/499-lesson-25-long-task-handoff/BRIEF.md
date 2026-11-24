# 499: 第 25 课练习｜长任务压缩与子任务交接

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | zhongvirgil886 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent（上下文生命周期、压缩恢复与 Child Run 交接）；apps/web 与 contracts 是否纳入待 PRD 确认 |

## 一句话描述

月度经营分析长任务在压缩与恢复后不丢目标、不重做已完成工作；父 Run 把库存子任务交给 Child Run 时只传最小必要的上下文、权限与预算。

## 背景

第 24 课已交付动态上下文选择与压缩。第 25 课要求分离 History / State / Checkpoint / Summary，恢复时重新装配，并支持父子任务交接。老师 983 只登记需求、尚无实现，学员以独立 Feature 练习本课。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)

# 498: 第 24 课练习｜大工具结果落盘与按需回读

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | zhongvirgil886 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/agent（tools、runtime、context_runtime、prompts） |

## 一句话描述

工具结果超过 2,048 tokens 时保存原件，模型只收到不超过 512 tokens 的有界回执，并可用 read_tool_result 按引用、范围或游标回读，原工具无需重跑。

## 背景

第 23 课基线的 database_query 按 50 行、4,096 字节裁剪结果，模型拿不到预览之外的数据，大结果也会挤占上下文。本练习在 practice/lesson-24 分支从第 23 课代码起步，自行实现第 24 课技术方案的阶段 1，完成后与老师的 lesson-24 标签对照。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)

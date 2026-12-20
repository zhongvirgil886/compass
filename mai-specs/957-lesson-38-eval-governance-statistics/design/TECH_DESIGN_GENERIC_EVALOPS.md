# 第 38 课 · 通用 EvalOps 协议改造方案

> 状态：技术方案
>
> 范围：金标准、评估标准、评测集字段定义和金标准编辑界面
>
> 原则：保留当前协议和历史数据，增加通用协议能力，逐步迁移新评测集

## 1. 方案结论

Compass 当前的金标准和评估标准已经具备可复用的外层结构。改造重点放在业务特异字段、评测对象名称和评分逻辑的解耦，数据库实体、冻结机制、版本依赖和历史回放继续沿用。

本方案采用以下决策。

1. 保留当前金标准 envelope、标准 v4、`evalops_set`、金标准复核和版本冻结流程。
2. 保留 `route_intent`、`search_memory`、`run_search`、`run_answer`、`manual` 作为历史兼容能力。
3. 为新评测集增加一个通用金标准协议版本。新协议只保存评测对象的原始预期输出，以及可选的轨迹、状态和约束预期。
4. 评测集通过 `evalops_set.invocation` 中的 `output_schema` 定义输出字段、JSON Pointer、展示名称、值类型和字典引用。第一阶段不新增字典表。
5. 评估标准继续使用当前标准 v4。自动核对通过字段 ID 找到 JSON Pointer，再使用有限的通用比较操作。人工量规继续使用现有 `rubric`。
6. 金标准界面根据 `output_schema` 动态生成表单。业务字段不再写入 React 组件和评分器的分支逻辑。
7. `facts`、`evidence`、`attribution`、`required_points` 等复杂业务结构不进入通用协议第一阶段。

这套方案对当前代码的改动集中在协议分支、字段解析器、动态表单和通用判分器。现有业务场景可以继续使用旧分支，新评测集通过配置完成定义。

## 2. 当前实现与改造边界

### 2.1 可以直接复用的部分

| 现有能力                             | 复用方式                                                               |
| ------------------------------------ | ---------------------------------------------------------------------- |
| 金标准 envelope                      | 保留 `method`、`method_version`、`expected_schema_version`、`expected` |
| 金标准和标准的 JSON Schema 校验      | 增加通用分支，保留旧版本校验                                           |
| 评测集和金标准的 JSONB 存储          | 继续使用 `evalops_set`、金标准表和标准表                               |
| 评估标准 v4                          | 保留 `binary_match`、`rubric`、`weighted_metrics`、`checklist`         |
| 版本、冻结、复核、审计和历史回放     | 继续使用现有生命周期                                                   |
| 统一执行结果、观察记录和评测运行实体 | 只增加通用输出和通用观察字段                                           |
| 静态字典默认值                       | 继续使用 `evalops-values.ts` 和 `evalops-registry.ts`                  |

### 2.2 需要收敛的部分

当前代码中有几处业务特异逻辑需要迁移到配置层。

| 位置                           | 当前问题                                | 改造方向                                                    |
| ------------------------------ | --------------------------------------- | ----------------------------------------------------------- |
| `gold-expected-v3.schema.json` | `fact` 绑定 GMV、周期、金额和验证引用   | 新协议使用原始 `expected.output`                            |
| `evalops-trial.ts`             | JEV 比较 `category_id` 和 `scene_id`    | 通用比较器按字段路径执行                                    |
| `evalops-observation.ts`       | 按方法硬编码观察结果形状                | 记录统一的 `output`、`trajectory`、`state`、`constraints`   |
| `evalops-gold-display.ts`      | 固定展示类别、场景和工具名称            | 展示名称来自字段定义和字典                                  |
| `set-gold.tsx`                 | 固定答案、意图、复算和要点表单          | 根据 `output_schema.fields` 动态生成                        |
| `evalops-targets.ts`           | 评测对象选项固定为少数平台能力          | UI 展示评测集定义的 profile，内部执行绑定使用 adapter       |
| `evalops-scoring.ts`           | `StandardMethod` 仅覆盖当前四类执行方式 | 保留旧 union，增加通用 profile 标识，不让业务名称进入执行器 |

### 2.3 运行时边界

评测集可以通过配置定义输出结构和判定字段。执行环境仍需要平台级 adapter 采集实际观察结果，例如工具调用记录、浏览器状态、数据库执行结果或代码测试结果。adapter 是平台能力注册点，不为每个业务评测集新增执行分支。

## 3. 领域模型

### 3.1 核心实体

```text
EvaluationSet
  ├─ invocation.profile       评测对象与执行能力的配置
  ├─ invocation.output_schema 输出字段字典
  ├─ GoldCase[]               每题一份金标准
  └─ StandardBinding[]        评估标准版本绑定

GoldCase
  ├─ input                    题目输入，继续沿用现有题目模型
  ├─ expected.output          评测对象应产生的原始输出
  ├─ expected.trajectory      可选的行为预期
  ├─ expected.state           可选的环境终态预期
  └─ expected.constraints     可选的硬约束

EvaluationStandard
  ├─ scoring                  判分方式和权重
  ├─ requirements             需要核对的字段 ID
  ├─ comparison_rules         可选的通用比较规则
  └─ policy                   通过线、硬约束和人工复核策略

EvaluationRun
  ├─ gold_snapshot             执行时冻结的金标准
  ├─ standard_snapshot         执行时冻结的评估标准
  ├─ observation               adapter 采集的实际输出
  └─ result                    分项结果、总分和判定状态
```

### 3.2 三个层次的职责

| 层次         | 保存内容                                     | 变化频率                   |
| ------------ | -------------------------------------------- | -------------------------- |
| 评测对象定义 | 输出字段、字段路径、类型、字典和执行 adapter | 一个评测集多次复用         |
| 金标准       | 某一道题的原始预期输出和可选任务预期         | 每道题不同                 |
| 评估标准     | 对哪些字段判分、如何比较、如何加权和如何通过 | 一个评测集或一组评测集复用 |

评估标准不保存某一道题的业务答案。金标准不保存一套评测集的权重。两者通过评测集绑定和字段 ID 建立关系。

## 4. 通用金标准协议

### 4.1 版本策略

当前 `expected_schema_version: 3` 的历史数据继续有效。新增 `expected_schema_version: 4` 的通用分支，旧数据不做原地重写。导入、冻结、复核和运行读取时根据版本选择对应校验器。

通用分支继续使用现有 envelope，避免引入一套平行的顶层协议。

```json
{
  "method": "run_answer",
  "method_version": 1,
  "expected_schema_version": 4,
  "expected": {
    "output": {
      "category_id": "business_channel",
      "scene_id": "SC-22",
      "reason": "用户要求查询经营指标"
    },
    "trajectory": [],
    "state": {},
    "constraints": []
  },
  "evidenceRefs": []
}
```

`expected.output` 保存评测对象真实产生的原始输出。界面可以将它解析成字段表单，保存时仍还原为原始 JSON。评测器只在判分阶段按字段定义读取路径。

### 4.2 固定字段与扩展字段

通用协议只规定五类顶层能力。

| 字段           | 类型                                                | 用途                                  |
| -------------- | --------------------------------------------------- | ------------------------------------- |
| `output`       | JSON object、array、string、number、boolean 或 null | 评测对象的原始预期输出                |
| `trajectory`   | array                                               | 必须、允许、禁止和顺序等行为预期      |
| `state`        | object                                              | 环境或业务对象的目标状态              |
| `constraints`  | array                                               | 硬约束和资源预算                      |
| `evidenceRefs` | array                                               | 可选的资料引用，第一阶段仅保存引用 ID |

业务字段放入 `output` 内部。`output` 的结构由评测集的 `output_schema` 描述。平台协议不规定 `facts`、GMV、意图类别或售后字段。

### 4.3 轨迹、状态和约束的最小表达

第一阶段采用稳定的通用原语，具体工具名、状态路径和规则 ID 来自评测集字典。

```json
{
  "trajectory": [
    { "kind": "required_action", "ref": "query_metric" },
    { "kind": "forbidden_action", "ref": "execute_write_sql" },
    { "kind": "before", "left": "query_metric", "right": "search_knowledge" }
  ],
  "state": {
    "/order/status": "cancelled"
  },
  "constraints": [
    {
      "id": "readonly_access",
      "type": "hard",
      "severity": "critical",
      "expression": "/tool_calls[*].operation == 'SELECT'"
    }
  ]
}
```

轨迹、状态和约束先支持平台定义的有限原语。涉及复杂业务规则时使用 adapter 或人工复核，避免在金标准 JSON 中嵌入自由脚本。

## 5. 评测集输出字段字典

### 5.1 存储位置

第一阶段扩展现有 `evalops_set.invocation` JSONB，不增加数据库表和跨应用迁移。评测集发布或冻结时，将 `output_schema` 与金标准一起写入快照。

```json
{
  "method": "run_answer",
  "version": 1,
  "output_schema": {
    "schema_version": 1,
    "root_type": "object",
    "fields": [
      {
        "id": "intent.category_id",
        "path": "/category_id",
        "label": "意图类别",
        "type": "enum",
        "dictionary": "intent_category",
        "required": true
      },
      {
        "id": "intent.scene_id",
        "path": "/scene_id",
        "label": "意图场景",
        "type": "enum",
        "dictionary": "intent_scene",
        "required": true
      },
      {
        "id": "reason",
        "path": "/reason",
        "label": "判定理由",
        "type": "text",
        "required": false
      }
    ]
  }
}
```

### 5.2 字段类型

首期只开放有限类型。

| 类型         | 表单             | 校验                       |
| ------------ | ---------------- | -------------------------- |
| `text`       | 单行或多行文本   | 字符串、长度和必填         |
| `number`     | 数字输入         | 数值范围和精度             |
| `boolean`    | 开关             | 布尔值                     |
| `enum`       | 字典选择         | 值必须存在于当前字典版本   |
| `date`       | 日期选择         | ISO 日期                   |
| `date_range` | 起止日期         | 两个 ISO 日期              |
| `array`      | 可重复字段       | 元素类型由 `items` 指定    |
| `object`     | 嵌套字段         | 子字段由 `properties` 指定 |
| `json`       | 高级 JSON 编辑器 | 只做 JSON 语法校验         |

字段定义由评测集维护者配置。常用字典继续内置在注册表，业务自定义字典先作为 `invocation` 快照的一部分保存。后续多个评测集需要共享和治理时，再把字典提升为独立实体。

### 5.3 JSON Pointer 规范

路径统一采用 RFC 6901 风格 JSON Pointer。

```text
/category_id
/answer/value
/items/0/id
/state/order/status
```

字段 ID 用于标准引用。`path` 用于从实际输出和金标准中取值。数组的动态匹配在第一阶段只支持下标和全数组比较，复杂过滤逻辑暂不进入协议。

## 6. 评估标准协议

### 6.1 保留标准 v4 外层结构

标准仍然使用当前 `schema_version: 4`、`method: generic`、`scoring`、`requirements`、`evaluation` 和 `policy`。第一阶段优先复用已有评分类型。

```json
{
  "schema_version": 4,
  "method": "generic",
  "semver": "1.1.0",
  "name": "意图路由通用标准",
  "description": "核对输出中的类别和场景字段",
  "change_note": "增加通用字段路径核对",
  "baseline": "compass.core@1.0.0",
  "grader": "generic@1.0.0",
  "scoring": {
    "kind": "binary_match",
    "pass_score": 100,
    "stage": "final"
  },
  "applicable_methods": ["run_answer"],
  "requirements": {
    "expected": ["intent.category_id", "intent.scene_id"],
    "observations": ["intent.category_id", "intent.scene_id"]
  },
  "comparison_rules": [
    { "field": "intent.category_id", "operator": "eq" },
    { "field": "intent.scene_id", "operator": "eq" }
  ],
  "evaluation": {},
  "policy": {}
}
```

`comparison_rules` 是标准 v4 的小幅可选扩展。已有标准没有该字段时，继续使用现有行为。旧标准的 `requirements.expected` 和 `requirements.observations` 仍可以保存字符串字段 ID。

### 6.2 有限比较操作

第一阶段只实现确定性、可解释的比较操作。

| 操作                | 含义                           |
| ------------------- | ------------------------------ |
| `eq`                | 值完全相等                     |
| `neq`               | 值不相等                       |
| `exists`            | 路径存在                       |
| `contains`          | 字符串或数组包含目标值         |
| `set_equal`         | 数组按集合比较，忽略顺序       |
| `numeric_tolerance` | 数值在绝对或相对误差内         |
| `ordered_subset`    | 预期序列按顺序出现在实际序列中 |

比较规则只描述判定方式。具体目标值来自金标准 `expected.output`，具体路径来自 `output_schema.fields`。这样可以让一条标准复用于同一评测集的全部题目。

### 6.3 评分方式

| 场景             | 首选评分类型       |
| ---------------- | ------------------ |
| 所有字段必须命中 | `binary_match`     |
| 多字段分项计分   | `weighted_metrics` |
| 开放式质量评价   | `rubric`           |
| 多个硬检查点     | `checklist`        |

硬约束保持独立于质量分。硬约束失败时输出 `failed`，同时保留可计算分数供复盘。无法采集所需观察结果时输出 `unrated`，避免把缺数据误算成失败。

## 7. 金标准编辑界面

### 7.1 页面结构

通用金标准页面保持三个区域。

1. 题目输入
2. 预期输出
3. 可选执行要求

预期输出区域由 `output_schema.fields` 生成。字段标题、输入控件、字典选项和必填状态全部来自字段定义。高级模式提供原始 JSON 编辑器，用于数组、嵌套对象和尚未配置表单的字段。

### 7.2 页面不再依赖业务场景

页面代码不判断 `jev`、GMV、售后、记忆或经营分析。它只处理字段类型、JSON Pointer、字典和校验错误。评测对象名称来自评测集 profile，平台默认提供常用 profile，用户也可以创建自定义 profile。

执行方式由 profile 的 adapter 能力决定。用户创建售后评测集时选择售后 profile，页面不会把记忆搜索作为默认执行选项。需要复用记忆搜索能力时，由 profile 明确声明依赖，界面展示依赖关系和可用能力。

### 7.3 编辑校验

保存前完成以下校验。

- 字段 ID 在当前评测集内唯一
- JSON Pointer 格式正确
- 字段类型和默认值匹配
- 字典值属于当前字典版本
- 金标准原始 `output` 符合 `output_schema`
- 标准引用的字段 ID 在当前 `output_schema` 中存在
- 轨迹、状态和约束引用的字典项存在

## 8. 兼容、迁移和生命周期

### 8.1 历史数据

历史金标准继续按版本 1、2、3 的现有校验和判分路径运行。历史数据不强制迁移成通用协议，避免改变已经冻结的评测结果。

### 8.2 新数据

新评测集默认使用通用协议版本 4。创建评测集时先选择或创建 profile，再配置输出字段和字典。创建题目时只填写该题的预期输出和可选执行要求。

### 8.3 冻结快照

评测集发布时同时冻结以下内容。

- `output_schema` 的版本和摘要
- 使用到的字典版本
- 金标准正文
- 评估标准版本
- 执行 adapter 版本

运行记录只读取冻结快照，不读取当前编辑中的字段定义和字典。修改字段路径、字典值或 adapter 都产生新的评测集版本。

### 8.4 版本依赖

版本依赖沿用现有标准绑定和冻结模型。通用协议增加 `output_schema.schema_version`，字段定义变化遵循以下规则。

| 变化               | 处理                                     |
| ------------------ | ---------------------------------------- |
| 只改展示名称       | 可生成新草稿，已发布版本保持原名称       |
| 增加可选字段       | 新建 schema 小版本                       |
| 修改字段路径或类型 | 新建 schema 主版本，旧题目继续使用旧版本 |
| 修改比较器语义     | 新建评估标准版本                         |
| 修改执行采集方式   | 新建 adapter 版本并重新冻结              |

## 9. 最小实现计划

### P0 协议和保存

- 新增通用金标准 v4 JSON Schema
- 为 `invocation` 增加 `output_schema` 校验和默认值
- 增加 JSON Pointer 读取器和字段 ID 解析器
- 保留旧协议校验、历史判分和冻结数据
- 使用已有 `run_answer` adapter 作为首个通用执行入口，避免立即修改数据库方法约束

### P1 判分和界面

- 将 `binary_match` 接入通用字段比较器
- 增加 `comparison_rules` 的 Schema 和校验
- 将金标准表单改为根据字段定义渲染
- 将字典展示接入字段选择器
- 增加缺字段、路径错误和类型错误的可读提示

### P2 平台能力扩展

- 增加轨迹、状态、约束的通用观察 adapter
- 扩展 `numeric_tolerance`、`set_equal` 和 `ordered_subset`
- 将跨评测集复用的自定义字典提升为独立字典实体
- 将 adapter 能力、评测对象 profile 和标准绑定纳入权限与发布清单

## 10. 预计改动文件

| 文件或模块                                                              | 变更                             |
| ----------------------------------------------------------------------- | -------------------------------- |
| `apps/web/src/server/modules/evalops/sets/gold-expected-v4.schema.json` | 新增通用金标准协议               |
| `apps/web/src/contracts/evalops-standard-v4.schema.json`                | 增加可选 `comparison_rules`      |
| `apps/web/src/contracts/evalops-json-pointer.ts`                        | 新增 JSON Pointer 读取和类型校验 |
| `apps/web/src/contracts/evalops-generic-grader.ts`                      | 新增通用比较器                   |
| `apps/web/src/contracts/evalops-observation.ts`                         | 增加通用输出观察记录             |
| `apps/web/src/features/evalops/set-gold.tsx`                            | 增加字段定义驱动的表单           |
| `apps/web/src/contracts/evalops-registry.ts`                            | 增加 profile 和字段字典注册能力  |
| `apps/web/src/contracts/evalops-values.ts`                              | 保留默认字典，增加快照字典读取   |
| Web EvalOps BFF 和相关测试                                              | 增加版本兼容、冻结和通用判分测试 |

第一阶段不要求新增数据库表，不删除已有字段，不改写历史金标准。若后续字典需要跨评测集共享，再单独设计字典实体和迁移。

## 11. 验收条件

1. 可以创建一个没有平台预置名称的新评测集 profile。
2. 可以在 UI 中定义任意对象输出的文本、数字、布尔、枚举、数组和嵌套对象字段。
3. 金标准保存的是评测对象的原始 JSON，页面重新打开后可以按字段定义还原展示。
4. 同一评估标准可以绑定同一评测集的多道题，并按字段 ID 和 JSON Pointer 读取每道题的金标准。
5. 通过修改字段定义可以支持新的业务输出结构，新增业务场景不需要修改评分器分支。
6. 历史 v1、v2、v3 金标准和已冻结标准的校验、回放结果保持不变。
7. 字段路径错误、字典值错误和观察结果缺失都能产生明确的未通过或未判定状态。
8. 冻结后的字段定义、字典、金标准和评估标准可以在运行记录中完整还原。

## 12. 取舍和后续决策

本方案选择配置驱动的最小增量，保留现有 v3 金标准和标准 v4。通用协议先覆盖原始输出、字段路径、确定性比较和基础执行预期。自由 DSL、任意脚本、复杂证据事实图和全量业务规则引擎不纳入第一阶段。

如果后续出现以下需求，再单独升级协议。

- 需要对任意事件流执行复杂查询
- 需要跨多个数组元素做条件匹配
- 需要表达可执行的业务规则脚本
- 需要跨评测集共享、审批和治理自定义字典

这些能力进入协议前，需要先确定安全边界、可解释性、版本兼容和运行时成本。

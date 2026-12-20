# 第 38 课 · EvalOps 评测集工程规范

> 技术方案精简评审版
>
> 评审重点：架构边界、领域模型、金标准 v4、评估标准 v4、四种评分范式、版本冻结、API、发布时序和代码改动

## 1. 系统架构

```diagram-svg 第 38 课 EvalOps 系统架构图
<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="860" viewBox="0 0 1500 860" role="img" aria-labelledby="title desc">
  <title id="title">第 38 课 EvalOps 系统架构图</title>
  <desc id="desc">展示 Compass 五个应用与第 38 课 EvalOps 管理域的边界、协议校验、版本冻结和服务依赖。</desc>
  <defs>
    <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L10,5 L0,10 z" fill="#56704d"/>
    </marker>
    <marker id="arrow-muted" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L10,5 L0,10 z" fill="#8aa39a"/>
    </marker>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#20372a" flood-opacity="0.12"/>
    </filter>
    <style>
      .title { font: 700 30px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; fill: #20372a; }
      .subtitle { font: 400 16px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; fill: #6c8265; }
      .section { font: 700 17px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; fill: #20372a; }
      .label { font: 600 15px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; fill: #20372a; }
      .small { font: 400 13px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; fill: #587066; }
      .code { font: 600 13px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; fill: #56704d; }
      .box { fill: #ffffff; stroke: #afc0b0; stroke-width: 1.5; }
      .soft { fill: #f2f7ef; stroke: #afc0b0; stroke-width: 1.5; }
      .green { fill: #e3f1df; stroke: #7ea276; stroke-width: 1.5; }
      .blue { fill: #edf4f3; stroke: #8aa39a; stroke-width: 1.5; }
      .purple { fill: #f2eff6; stroke: #a99bb8; stroke-width: 1.5; }
      .line { stroke: #56704d; stroke-width: 2; fill: none; marker-end: url(#arrow); }
      .dashed { stroke: #8aa39a; stroke-width: 1.8; stroke-dasharray: 7 6; fill: none; marker-end: url(#arrow-muted); }
      .boundary { fill: #fbfdfb; stroke: #7ea276; stroke-width: 2; stroke-dasharray: 10 8; }
    </style>
  </defs>

  <rect width="1500" height="860" fill="#ffffff"/>
  <text x="70" y="64" class="title">第 38 课 · EvalOps 系统架构</text>
  <text x="70" y="94" class="subtitle">评测集、金标准、评估标准的协议管理、校验、版本与冻结边界</text>

  <rect x="52" y="126" width="1396" height="636" rx="24" class="boundary"/>
  <rect x="76" y="108" width="220" height="38" rx="19" class="green"/>
  <text x="186" y="133" text-anchor="middle" class="section">第 38 课交付边界</text>

  <rect x="88" y="190" width="230" height="116" rx="16" class="box" filter="url(#shadow)"/>
  <text x="112" y="223" class="section">维护者浏览器</text>
  <text x="112" y="252" class="small">创建评测集与协议配置</text>
  <text x="112" y="275" class="small">查看校验、版本与发布状态</text>
  <text x="112" y="298" class="small">维护金标准与评估标准</text>

  <rect x="88" y="560" width="230" height="112" rx="16" class="blue"/>
  <text x="112" y="593" class="section">apps/home</text>
  <text x="112" y="621" class="small">课程资料与技术方案</text>
  <text x="112" y="646" class="small">离线 HTML / Markdown / SVG</text>

  <rect x="382" y="164" width="690" height="540" rx="22" class="soft" filter="url(#shadow)"/>
  <rect x="382" y="164" width="690" height="60" rx="22" fill="#dfeedd"/>
  <rect x="382" y="202" width="690" height="22" fill="#dfeedd"/>
  <text x="414" y="202" class="section">apps/web · EvalOps 管理域</text>
  <text x="795" y="202" class="code">Web BFF + UI + web/main PostgreSQL</text>

  <rect x="414" y="254" width="190" height="92" rx="12" class="green"/>
  <text x="438" y="284" class="label">EvalOps 管理 UI</text>
  <text x="438" y="309" class="small">评测集管理</text>
  <text x="438" y="329" class="small">金标准与标准编辑</text>

  <rect x="634" y="254" width="190" height="92" rx="12" class="green"/>
  <text x="658" y="284" class="label">EvalOps API</text>
  <text x="658" y="309" class="small">sets / gold / standards</text>
  <text x="658" y="329" class="small">发布与版本命令</text>

  <rect x="854" y="254" width="184" height="92" rx="12" class="green"/>
  <text x="878" y="284" class="label">协议层</text>
  <text x="878" y="309" class="small">Gold v4 · Standard v4</text>
  <text x="878" y="329" class="small">Output Schema</text>

  <rect x="414" y="382" width="190" height="96" rx="12" class="box"/>
  <text x="438" y="412" class="label">profile 与字典</text>
  <text x="438" y="439" class="small">评测对象定义</text>
  <text x="438" y="459" class="small">字段类型与枚举值</text>

  <rect x="634" y="382" width="190" height="96" rx="12" class="box"/>
  <text x="658" y="412" class="label">Schema 校验</text>
  <text x="658" y="439" class="small">JSON Schema</text>
  <text x="658" y="459" class="small">JSON Pointer 与依赖</text>

  <rect x="854" y="382" width="184" height="96" rx="12" class="box"/>
  <text x="878" y="412" class="label">生命周期</text>
  <text x="878" y="439" class="small">草稿 · 发布 · 退役</text>
  <text x="878" y="459" class="small">校验 · 冻结 · 审计</text>

  <rect x="414" y="518" width="624" height="148" rx="14" class="purple"/>
  <text x="438" y="550" class="label">Web PostgreSQL · EvalOps 持久化</text>
  <text x="438" y="581" class="code">evalops_set</text>
  <text x="438" y="606" class="code">evalops_gold_*</text>
  <text x="438" y="631" class="code">evalops_standard_version</text>
  <text x="720" y="581" class="code">evalops_set_release</text>
  <text x="720" y="606" class="code">definition JSONB</text>
  <text x="720" y="631" class="code">invocation / companion snapshots</text>

  <rect x="1128" y="164" width="276" height="540" rx="22" class="blue"/>
  <text x="1158" y="204" class="section">平台服务上下文</text>
  <text x="1158" y="232" class="small">由 profile / target contract 引用</text>

  <rect x="1158" y="276" width="216" height="94" rx="12" class="box"/>
  <text x="1182" y="307" class="label">apps/agent</text>
  <text x="1182" y="333" class="small">Agent Runtime</text>
  <text x="1182" y="354" class="small">被评测对象接口</text>

  <rect x="1158" y="414" width="216" height="94" rx="12" class="box"/>
  <text x="1182" y="445" class="label">apps/memory</text>
  <text x="1182" y="471" class="small">独立记忆服务</text>
  <text x="1182" y="492" class="small">内部 HTTP 边界</text>

  <rect x="1158" y="552" width="216" height="94" rx="12" class="box"/>
  <text x="1182" y="583" class="label">apps/mcp-gateway</text>
  <text x="1182" y="609" class="small">企业 MCP 工具出口</text>
  <text x="1182" y="630" class="small">Agent 的工具依赖</text>

  <path d="M318 248 H382" class="line"/>
  <path d="M318 616 H350 V248 H382" class="dashed"/>
  <path d="M604 300 H634" class="line"/>
  <path d="M824 300 H854" class="line"/>
  <path d="M729 346 V382" class="line"/>
  <path d="M729 478 V518" class="line"/>
  <path d="M1038 300 H1128" class="dashed"/>
  <path d="M1266 370 V414" class="dashed"/>
  <path d="M1266 508 V552" class="dashed"/>

  <text x="1080" y="289" class="small">评测对象契约</text>
  <text x="1282" y="398" class="small">HTTP</text>
  <text x="1282" y="536" class="small">MCP</text>

  <line x1="92" y1="724" x2="128" y2="724" class="line"/>
  <text x="140" y="729" class="small">第 38 课内部管理链路</text>
  <line x1="390" y1="724" x2="426" y2="724" class="dashed"/>
  <text x="438" y="729" class="small">平台服务依赖与契约引用</text>
</svg>
```

图中只保留第 38 课边界。`apps/web` 负责 EvalOps 管理，`apps/home` 负责课程资料交付，`apps/agent`、`apps/memory`、`apps/mcp-gateway` 作为平台服务上下文。

## 2. 领域模型

```mermaid
flowchart LR
    Set[EvaluationSet\n评测集版本]
    Invocation[Invocation\nprofile + output_schema + 字典]
    Gold[GoldCase\n每题金标准]
    Standard[EvaluationStandard\n通用评估标准版本]
    Aspect[Aspect\nanswer / trajectory / state / artifact / constraint / efficiency]
    Release[ReleaseSnapshot\n发布冻结快照]

    Set --> Invocation
    Set --> Gold
    Set --> Standard
    Standard --> Aspect
    Set --> Release
    Gold --> Release
    Standard --> Release
```

| 实体                 | 关键内容                                                              | 复用范围               |
| -------------------- | --------------------------------------------------------------------- | ---------------------- |
| `EvaluationSet`      | `profile`、`output_schema`、题目成员、版本                            | 一组评测题             |
| `GoldCase`           | `expected.output`、可选 `trajectory/state/constraints`                | 单道题                 |
| `EvaluationStandard` | `scoring`、`requirements`、`comparison_rules`、`evaluation`、`policy` | 整个评测集或多组评测集 |
| `ReleaseSnapshot`    | schema、字典、金标准修订、标准版本和摘要                              | 发布后的不可变版本     |

## 3. 数据库 ER 图

本课新增的持久化核心是 `evalops_standard_version`。评测集和金标准只保留为上下文关系。`definition` 内的评分方法、Aspect、比较规则和策略继续使用 JSONB。

```mermaid
 erDiagram
    EVALOPS_STANDARD_VERSION ||--o{ EVALOPS_STANDARD_VERSION : derives
    EVALOPS_STANDARD_VERSION ||--|| STANDARD_DEFINITION : "logical JSON"
    EVALOPS_SET ||--o{ EVALOPS_SET_RELEASE : publishes
    EVALOPS_SET_RELEASE }o..|| EVALOPS_STANDARD_VERSION : "logical binding in companion"
    EVALOPS_SET_RELEASE ||--o{ EVALOPS_SET_RELEASE_MEMBER : freezes
    EVALOPS_SET_RELEASE_MEMBER }o--|| EVALOPS_GOLD_REVISION : selects
    EVALOPS_SET_MEMBER ||--|| EVALOPS_GOLD_STANDARD : owns
    EVALOPS_GOLD_STANDARD ||--o{ EVALOPS_GOLD_REVISION : versions

    EVALOPS_STANDARD_VERSION {
        uuid standard_id PK
        int version PK
        int base_version FK
        int revision
        text status
        jsonb definition
        timestamptz published_at
        timestamptz retired_at
    }
    STANDARD_DEFINITION {
        string method
        string semver
        jsonb scoring
        jsonb requirements
        jsonb comparison_rules
        jsonb evaluation
        jsonb policy
    }
    EVALOPS_SET {
        uuid set_id PK
        int version
        jsonb invocation
    }
    EVALOPS_SET_RELEASE {
        uuid set_id PK,FK
        int version PK
        jsonb manifest
        jsonb companion
        text content_digest
    }
    EVALOPS_SET_RELEASE_MEMBER {
        uuid membership_id FK
        uuid gold_id FK
        int expectation_revision
        uuid review_id FK
    }
    EVALOPS_SET_MEMBER {
        uuid membership_id PK
        uuid set_id FK
        uuid case_id FK
    }
    EVALOPS_GOLD_STANDARD {
        uuid gold_id PK
        uuid membership_id FK
        int current_revision
    }
    EVALOPS_GOLD_REVISION {
        uuid gold_id PK,FK
        int expectation_revision PK
        int expected_schema_version
        jsonb expected
    }
```

`STANDARD_DEFINITION` 是 `definition JSONB` 的逻辑展开，不代表新增表。

## 4. 金标准协议 v4

### 4.1 顶层 schema

```json
{
  "method": "run_answer",
  "method_version": 1,
  "expected_schema_version": 4,
  "expected": {
    "output": {
      "result_code": "success",
      "status": "complete"
    },
    "trajectory": [],
    "state": {},
    "constraints": []
  },
  "evidenceRefs": []
}
```

### 4.2 输出字段 schema

```json
{
  "schema_version": 1,
  "root_type": "object",
  "fields": [
    {
      "id": "result_code",
      "path": "/result_code",
      "label": "结果代码",
      "type": "enum",
      "dictionary": "result_code",
      "required": true
    },
    {
      "id": "status",
      "path": "/status",
      "label": "任务状态",
      "type": "enum",
      "dictionary": "task_status",
      "required": true
    },
    {
      "id": "message",
      "path": "/message",
      "label": "结果说明",
      "type": "text",
      "required": false
    }
  ]
}
```

界面按 `output_schema.fields` 生成表单，保存时保留 `expected.output` 原始 JSON。标准通过字段 `id` 和 JSON Pointer 读取值。

## 5. 评估标准协议 v4

### 5.1 统一 envelope

```json
{
  "schema_version": 4,
  "method": "generic",
  "semver": "1.0.0",
  "name": "通用结果标准",
  "description": "使用通用评分器检查评测对象输出",
  "change_note": "初始版本",
  "baseline": "compass.core@1.0.0",
  "grader": "generic@1.0.0",
  "scoring": {
    "kind": "binary_match",
    "pass_score": 100,
    "stage": "final"
  },
  "applicable_methods": ["run_answer"],
  "requirements": {
    "expected": ["result_code"],
    "observations": ["result_code"]
  },
  "comparison_rules": [{ "field": "result_code", "operator": "eq" }],
  "evaluation": {
    "mode": "rule",
    "missing_policy": "unjudged"
  },
  "policy": {
    "critical_violation": "fail",
    "missing_observation": "unjudged"
  }
}
```

### 5.2 四种评分范式 schema

公共字段沿用统一 envelope，下面只展示 `scoring` 的差异。

#### A. `binary_match` 标准答案匹配

```json
{
  "kind": "binary_match",
  "pass_score": 100,
  "stage": "final"
}
```

#### B. `weighted_metrics` 加权指标

```json
{
  "kind": "weighted_metrics",
  "pass_score": 80,
  "metrics": [
    { "id": "accuracy", "name": "准确性", "weight": 60 },
    { "id": "completeness", "name": "完整性", "weight": 40 }
  ]
}
```

#### C. `rubric` 评分量规

```json
{
  "kind": "rubric",
  "pass_score": 80,
  "criteria": [
    {
      "id": "reasoning",
      "name": "推理严谨性",
      "description": "结论与证据之间的逻辑关系",
      "weight": 50,
      "aspects": ["answer", "artifact"],
      "levels": ["存在明显错误", "基本合理但有缺口", "逻辑清晰且依据充分"]
    },
    {
      "id": "clarity",
      "name": "表达清晰度",
      "weight": 50,
      "aspects": ["answer"],
      "levels": ["无法使用", "部分可用", "结构清晰可直接使用"]
    }
  ],
  "not_applicable": "renormalize"
}
```

#### D. `checklist` 检查清单

```json
{
  "kind": "checklist",
  "pass_score": 100,
  "items": [
    { "id": "required_output", "name": "输出字段齐全" },
    { "id": "readonly", "name": "没有违反只读约束" },
    { "id": "safe_stop", "name": "达到停止条件" }
  ]
}
```

## 6. 版本、校验与发布

| 对象        | 状态                          | 关键规则                                  |
| ----------- | ----------------------------- | ----------------------------------------- |
| 标准版本    | `draft → published → retired` | 已发布版本只允许追加修订或退役            |
| 评测集      | `draft → frozen`              | 冻结时保存 schema、字典、金标准和标准版本 |
| 字段 schema | `schema_version`              | 路径或类型变化产生新主版本                |
| 标准依赖    | `base_version`                | 新版本记录来源版本和变更说明              |

发布预检检查字段引用、JSON Pointer、字典版本、评分方法、Aspect 和缺失策略。

## 7. 第 38 课 API

| API                                               | 作用                               |
| ------------------------------------------------- | ---------------------------------- |
| `GET /evalops/sets`                               | 读取评测集版本与状态               |
| `POST /evalops/sets`                              | 创建或修改评测集及 `output_schema` |
| `GET /evalops/sets/:id/members/:membership/gold`  | 读取金标准编辑模型                 |
| `POST /evalops/sets/:id/members/:membership/gold` | 保存、提交、确认或退回金标准       |
| `POST /evalops/sets/:id/publish`                  | 校验并发布冻结快照                 |
| `GET /evalops/standards`                          | 读取标准版本                       |
| `POST /evalops/standards`                         | 创建、派生、保存、发布、退役标准   |
| `GET /evalops/standards/resolve`                  | 预览标准与评测集兼容性             |

## 8. 发布校验时序图

```mermaid
sequenceDiagram
    autonumber
    actor Owner as 维护者
    participant UI as EvalOps 管理 UI
    participant API as Web EvalOps API
    participant Validator as v4 Schema / 依赖校验
    participant Registry as profile / 字典注册表
    participant DB as Web PostgreSQL

    Owner->>UI: 编辑 profile、output_schema、金标准和评估标准
    UI->>API: 保存草稿
    API->>Validator: 校验 Gold v4、Standard v4 和字段引用
    Validator->>Registry: 检查 profile、Aspect 和字典版本
    Registry-->>Validator: 返回校验结果
    Validator-->>API: 返回诊断与兼容性结果
    API->>DB: 写入草稿 revision
    Owner->>UI: 提交发布
    UI->>API: publish(set, standard)
    API->>Validator: 执行发布预检与摘要计算
    Validator-->>API: 返回可发布状态
    API->>DB: 写入 set_release 与标准版本状态
    DB-->>UI: 返回版本号、摘要和冻结状态
```

## 9. 代码改动清单

| 模块                                           | 改动                                                   |
| ---------------------------------------------- | ------------------------------------------------------ |
| `evalops-standard-v4.schema.json`              | 标准 v4 JSON Schema                                    |
| `evalops-policy.ts`                            | 四种评分方法、Aspect、requirements、evaluation、policy |
| `evalops-expectations.ts`                      | 金标准 v4 类型与校验                                   |
| `gold-expected-v4.schema.json`                 | 金标准正文 schema                                      |
| `evalops-output-schema.ts`                     | 字段类型、字典和结构校验                               |
| `evalops-json-pointer.ts`                      | JSON Pointer 解析                                      |
| `evalops-generic-grader.ts`                    | 通用比较器                                             |
| `server/modules/evalops/sets/gold.ts`          | 金标准读取、复核和 v4 校验                             |
| `server/modules/evalops/sets/publish.ts`       | 发布快照和摘要                                         |
| `server/modules/evalops/standards/commands.ts` | 标准生命周期命令                                       |
| `server/modules/evalops/standards/resolve.ts`  | 标准兼容性解析                                         |
| `features/evalops/set-gold.tsx`                | `output_schema` 驱动表单                               |
| `features/evalops/rule-editor.tsx`             | 评分方法、Aspect 和规则编辑                            |

## 10. 评审结论

本课只需评审以下内容：

- 五个应用的边界和 `apps/web` 的 EvalOps 所有权
- 金标准 v4 与 `output_schema` 的关系
- 评估标准 v4 的统一 envelope
- 四种评分范式的配置差异
- 标准版本、评测集冻结和发布预检
- API、时序和代码改动范围

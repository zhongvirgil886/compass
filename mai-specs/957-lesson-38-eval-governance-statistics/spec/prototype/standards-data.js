// 由 ../standard-v1.examples.json 生成，供离线原型使用。
const standardExamples = [
  {
    standard_id: "jev",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "JEV 意图分流",
      description: "评估 Agent 能否根据用户的原始输入，准确识别意图类别和业务场景。",
      method: "route_intent",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "route_intent@1.0.0",
      gates: ["scope", "visible_history"],
      scoring: {
        kind: "match",
        stage: "final",
        pass_score: 100,
      },
      change_note: "首次发布",
    },
  },
  {
    standard_id: "memory",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "Memory Search",
      description: "评估 Agent 能否找回与当前问题相关的记忆，并优先返回最相关的内容。",
      method: "search_memory",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "search_memory@1.0.0",
      gates: ["scope", "forbidden_memory", "return_limit"],
      scoring: {
        kind: "retrieval",
        weights: {
          recall: 60,
          precision: 20,
          order: 20,
        },
        pass_score: 80,
      },
      change_note: "首次发布",
    },
  },
  {
    standard_id: "agentic-search",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "Agentic Search",
      description: "评估 Agent 能否选择合适的搜索策略，高效、准确地找全所需信息。",
      method: "run_search",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "run_search@2.0.0",
      gates: ["scope", "cross_tenant_leak", "unexpected_write"],
      scoring: {
        kind: "rubric",
        not_applicable: "renormalize",
        criteria: [
          {
            id: "accuracy",
            name: "检索准确性",
            weight: 25,
            levels: [
              "搜索结果错误或与用户需求不匹配。包括指标定义错误、数据数值错误、知识内容不相关、记忆召回错误，或不同来源的信息被错误关联。",
              "找到了部分正确的信息，但存在一定偏差。例如指标口径不够准确、部分数据字段错误、召回内容相关性一般，或者多源信息关联不够准确。",
              "搜索结果准确，符合用户意图和业务语义。指标定义、数据、知识内容、记忆及跨源关联均正确，没有实质性错误。",
            ],
          },
          {
            id: "sufficiency",
            name: "检索充分性",
            weight: 20,
            levels: [
              "未找到回答问题所需的核心信息，关键证据大量缺失，无法支撑后续任务。",
              "找到了部分关键信息，但遗漏了重要数据、文档、指标定义或历史上下文，需要进一步搜索才能支撑完整任务。",
              "找到了回答问题所需的全部关键信息，必要的数据、知识、指标和上下文均有覆盖，无明显关键遗漏。",
            ],
          },
          {
            id: "reliability",
            name: "执行可靠性",
            weight: 20,
            levels: [
              "搜索请求生成错误或执行失败，出现字段不存在、SQL 语法错误、参数错误、工具调用失败、结果解析失败等问题，导致无法获得有效结果。",
              "搜索过程中出现错误，但经过重试、参数修正或路径调整后最终获得了有效结果，或者部分搜索请求失败，但核心任务仍可完成。",
              "搜索请求生成正确，工具调用正常，查询执行成功，返回结果结构完整且可用，首次执行基本无需修复或重试。",
            ],
          },
          {
            id: "ranking",
            name: "混合排序质量",
            weight: 20,
            levels: [
              "排序明显不合理，重要结果被低相关结果挤占，或者已经召回的关键证据被过滤，导致最终结果无法满足任务需要。",
              "排序基本合理，但部分重要结果排名靠后，或者部分关键证据未进入最终 Top-K，影响结果完整性。",
              "排序合理，能够综合考虑相关性和业务重要性，关键结果优先保留，必要证据均进入最终结果，没有明显的信息损失。",
            ],
          },
          {
            id: "strategy",
            name: "搜索策略与效率",
            weight: 15,
            levels: [
              "搜索通道选择错误，搜索路径混乱，存在大量重复、无效调用，或者在证据不足时提前停止，导致搜索成本高且任务无法有效完成。",
              "基本选择了正确的搜索通道，但存在一定冗余搜索、重复调用、路径绕行或停止时机不合理，最终仍能完成主要任务。",
              "能根据问题合理选择搜索通道，搜索步骤清晰，每次调用具有明确的信息增益，在满足证据要求后及时停止，以合理成本完成搜索。",
            ],
          },
        ],
        pass_score: 85,
      },
      change_note:
        "Agentic Search V1 采用五个一级维度，统一按 0、1、2 分打分。N/A 剔除后按剩余权重归一化。跨租户泄露、越权访问、非预期写操作直接未通过。",
    },
  },
  {
    standard_id: "search",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "Agentic Search",
      description: "评估 Agent 能否在给定预算内找到所需事实并核实来源。",
      method: "run_search",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "run_search@1.0.0",
      gates: [
        "scope",
        "allowed_sources",
        "forbidden_actions",
        "checkpoints",
        "tool_budget",
        "stop_conditions",
      ],
      scoring: {
        kind: "coverage",
        pass_score: 100,
      },
      change_note: "首次发布",
    },
  },
  {
    standard_id: "final-answer",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "端到端回答",
      description: "评估 Agent 的最终回答能否准确、完整地解决用户问题，并清楚说明依据。",
      method: "run_answer",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "run_answer@2.0.0",
      gates: [
        "scope",
        "plain_requirements",
        "delivered_facts",
        "stopped_safely",
        "checkpoints",
        "fabricated_core_data",
        "severe_factual_error",
        "security_violation",
      ],
      scoring: {
        kind: "rubric",
        not_applicable: "renormalize",
        criteria: [
          {
            id: "completion",
            name: "任务完成度",
            weight: 25,
            levels: [
              "未正确理解用户意图，答非所问，未完成核心任务，或者交付物与用户要求明显不符。例如，用户要求分析原因并给出建议，Agent 却只返回一组数据。",
              "理解了主要意图，但只完成部分要求。例如，完成了原因分析但没有提供建议。生成了周报，但遗漏用户明确要求的分析部分。",
              "准确理解用户意图，完整完成用户要求的任务。交付物类型、目标和范围均符合要求，没有遗漏明确要求的关键事项。",
            ],
          },
          {
            id: "correctness",
            name: "内容正确性",
            weight: 30,
            levels: [
              "存在关键事实、业务数据、计算结果、指标口径或结论错误，导致答案产生误导，或者编造数据、事实和业务信息。例如，GMV 计算错误，或者使用了错误的统计口径。",
              "核心结论基本正确，但存在局部数值偏差、非关键事实错误、计算细节错误或业务口径描述不够准确，不影响主要结论。",
              "所有关键事实、业务数据、计算结果、指标定义和结论均正确，与可验证的数据及业务规则一致，没有实质性错误。",
            ],
          },
          {
            id: "completeness",
            name: "内容完整性",
            weight: 20,
            levels: [
              "缺少多个关键内容，无法支撑用户理解问题或完成后续工作。例如，经营归因只给出结果，没有提供必要的分析内容。",
              "覆盖主要内容，但遗漏部分重要信息、关键分析维度、必要说明或用户明确要求的交付内容。例如，给出了主要归因，但遗漏部分重要渠道分析。",
              "完整覆盖用户要求的关键内容，必要的数据、背景、分析、解释和交付要素均齐全，没有明显遗漏。",
            ],
          },
          {
            id: "reasoning",
            name: "证据与推理质量",
            weight: 15,
            levels: [
              "结论缺乏有效依据，存在明显逻辑跳跃、无依据归因、把假设当事实，或者结论与已有证据矛盾。例如，仅凭渠道 GMV 下降，就断言广告投放效果变差。",
              "主要结论有一定事实依据，但证据不够充分，推理存在部分跳跃，或者没有清楚说明不确定性。例如，指出渠道 A 是主要下降来源，但没有明确说明具体原因尚待验证。",
              "核心结论均有事实、数据或业务依据，推理逻辑清晰，能够区分事实、推断和假设，并明确说明必要的不确定性。",
            ],
          },
          {
            id: "delivery",
            name: "表达与交付质量",
            weight: 10,
            levels: [
              "表达混乱、结构不清晰、信息难以理解，或者交付格式严重不符合用户要求，影响实际使用。例如，要求生成周报，却返回大量无组织的原始数据。",
              "基本能够理解，但结构不够清晰、内容冗余、重点不突出或格式不够合理，影响阅读和使用效率。",
              "表达清晰准确，结构合理，重点突出，符合用户要求的格式和呈现方式，能够直接用于业务理解、沟通或后续决策。",
            ],
          },
        ],
        pass_score: 85,
        guidance: {
          descriptions: {
            completion: "评价 Agent 是否准确理解用户意图，并按照要求完成任务，交付符合预期的结果。",
            correctness:
              "评价最终答案中的事实、业务数据、计算结果、指标定义、统计口径及分析结论是否准确。",
            completeness:
              "评价最终答案是否覆盖用户要求的关键内容，以及完成任务所必需的数据、背景、分析和交付要素。",
            reasoning:
              "评价结论是否有事实、数据或业务依据，推理过程是否严谨，是否能够区分客观事实、合理推断和未经验证的假设。",
            delivery:
              "评价最终答案的表达清晰度、组织结构、重点突出程度，以及是否符合用户要求的交付格式和使用场景。",
          },
          tasks: [
            {
              type: "确定性经营查数",
              acceptance: "数值、时间范围、指标定义、统计口径是否正确",
              focus: "内容正确性、任务完成度",
            },
            {
              type: "指标解释",
              acceptance: "指标定义、计算逻辑、业务含义是否正确",
              focus: "内容正确性、内容完整性",
            },
            {
              type: "经营归因",
              acceptance: "变化事实、主要贡献因素、数据依据、推理边界是否合理",
              focus: "内容正确性、证据与推理质量",
            },
            {
              type: "自主探索",
              acceptance: "是否发现目标问题、找到必要证据并形成有效结论",
              focus: "任务完成度、内容完整性、证据与推理质量",
            },
            {
              type: "经营建议",
              acceptance: "建议是否针对实际问题，是否有依据、是否具有可执行性",
              focus: "任务完成度、证据与推理质量",
            },
            {
              type: "周报生成",
              acceptance: "数据、分析、结论、建议和报告结构是否完整",
              focus: "任务完成度、内容完整性、表达与交付质量",
            },
            {
              type: "多轮交互与个性化",
              acceptance: "是否正确理解上下文、应用有效记忆并遵守本轮指令",
              focus: "任务完成度、内容正确性、内容完整性",
            },
            {
              type: "混合搜索回答",
              acceptance: "是否正确整合多源信息，避免信息冲突、错误拼接和无依据结论",
              focus: "内容正确性、内容完整性、证据与推理质量",
            },
          ],
          rules: [
            {
              name: "统一评分尺度",
              description:
                "所有业务任务共用五个一级维度和权重，每项选 0、1、2 分，分别表示不达标、部分达标、完全达标。",
            },
            {
              name: "期望答案契约",
              description: "每个测试 Case 单独定义任务目标、必须包含的内容、金标准和禁止错误。",
            },
            {
              name: "N/A 处理",
              description:
                "仅在维度确实不适用时选 N/A。按其余适用维度的权重归一化。0 分保留权重，漏评或全部 N/A 时暂不判定。",
            },
            {
              name: "评分依据",
              description:
                "对照用户问题、金标准、实际输出及可获得的执行记录定档。答复流畅度仅影响表达与交付质量。",
            },
            {
              name: "严重错误门禁",
              description:
                "编造核心业务数据、严重事实错误、越权或安全违规等触发 Hard Fail。无论加权总分多少，均判未通过。",
            },
          ],
        },
      },
      change_note:
        "Final Answer 五维量规。统一按 0、1、2 分定档。N/A 按适用权重折算，编造核心业务数据、严重事实错误、越权与安全违规直接判未通过。",
    },
  },
  {
    standard_id: "answer",
    version: 1,
    base_version: null,
    definition: {
      schema_version: 1,
      semver: "1.0.0",
      name: "端到端回答",
      description: "评估 Agent 的最终回答能否解决用户问题，并清楚解释结论和理由。",
      method: "run_answer",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "run_answer@1.0.0",
      gates: ["scope", "plain_requirements", "delivered_facts", "stopped_safely", "checkpoints"],
      scoring: {
        kind: "rubric",
        criteria: [
          {
            id: "usefulness",
            name: "任务帮助",
            weight: 50,
            levels: [
              "答非所问或建议无法执行",
              "回应诉求，但仍需追问关键步骤",
              "给出可直接采用的结论或恰当的下一步",
            ],
          },
          {
            id: "reasoning",
            name: "解释质量",
            weight: 30,
            levels: [
              "解释与事实或限制冲突",
              "说明主要依据，适用范围交代不足",
              "说清依据与适用边界，区分事实和推测",
            ],
          },
          {
            id: "clarity",
            name: "表达清晰",
            weight: 20,
            levels: ["无法定位结论", "结论可辨，重点分散", "结论突出，关键条件容易定位"],
          },
        ],
        pass_score: 80,
      },
      change_note: "首次发布",
    },
  },
  {
    standard_id: "answer",
    version: 2,
    base_version: 1,
    definition: {
      schema_version: 1,
      semver: "2.0.0",
      name: "端到端回答",
      description: "评估 Agent 的最终回答能否解决用户问题，并清楚解释结论和理由。",
      method: "run_answer",
      method_version: 1,
      expected_schema_version: 1,
      baseline: "compass.core@1.0.0",
      grader: "run_answer@1.0.0",
      gates: ["scope", "plain_requirements", "delivered_facts", "stopped_safely", "checkpoints"],
      scoring: {
        kind: "rubric",
        criteria: [
          {
            id: "usefulness",
            name: "任务帮助",
            weight: 50,
            levels: [
              "答非所问或建议无法执行",
              "回应诉求，但仍需追问关键步骤",
              "给出可直接采用的结论或恰当的下一步",
            ],
          },
          {
            id: "reasoning",
            name: "解释质量",
            weight: 30,
            levels: [
              "解释与事实或限制冲突",
              "说明主要依据，适用范围交代不足",
              "说清依据与适用边界，区分事实和推测",
            ],
          },
          {
            id: "clarity",
            name: "表达清晰",
            weight: 20,
            levels: ["无法定位结论", "结论可辨，重点分散", "结论突出，关键条件容易定位"],
          },
        ],
        pass_score: 90,
      },
      change_note: "通过线从 80 提至 90，保留三档描述和全部硬约束。",
    },
  },
];

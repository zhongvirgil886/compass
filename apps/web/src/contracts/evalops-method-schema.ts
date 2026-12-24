import type { OutputField, OutputSchema } from "./evalops-output-schema";
import type { StandardMethod } from "./evalops-scoring";

// These are the four built-in grading targets. Custom field dictionaries use
// the generic comparison engine, even when the invocation method is identical.
type Shape = "text" | "number" | [Shape] | { [key: string]: [string, Shape, boolean?] };
const item = {
  item_id: ["条目标识", "text"],
  version: ["条目版本", "number"],
} satisfies Shape;
const checkpoint = {
  when: ["触发条件", "text"],
  until: ["截止条件", "text"],
  requires: ["必要动作", ["text"]],
  forbids: ["禁止动作", ["text"]],
  max_business_dispatches: ["业务调用上限", "number", false],
} satisfies Shape;
const shapes: Record<StandardMethod, Extract<Shape, Record<string, unknown>>> = {
  route_intent: {
    category_id: ["意图类别", "text"],
    scene_id: ["业务场景", "text"],
    alternative_scene_id: ["易混淆场景", "text"],
    reason: ["分流依据", "text"],
    required_turn_ids: ["必需的历史轮次", ["text"]],
    pair_id: ["对照题组", "text", false],
  },
  search_memory: {
    relevant: ["应召回的记忆", [{ ...item, relevance: ["相关度", "number"] }]],
    distractors: ["干扰项", [item]],
    forbidden: [
      "禁止返回的记忆",
      [
        {
          ...item,
          reason: ["禁返原因", "text"],
          forbidden_content_ref: ["禁返内容引用", "text", false],
        },
      ],
    ],
    rank_before: ["优先顺序", [{ higher: ["高优先级", item], lower: ["低优先级", item] }]],
    empty_reason: ["无匹配的原因", "text", false],
  },
  run_search: {
    required_facts: [
      "待查事实",
      [
        {
          id: ["事实编号", "text"],
          claim: ["参考结论", "text"],
          source_refs: ["来源引用", ["text"]],
          match: ["来源匹配方式", "text", false],
        },
      ],
    ],
    allowed_sources: ["允许来源", ["text"]],
    forbidden_actions: ["禁止动作", ["text"]],
    checkpoints: ["过程检查点", [checkpoint]],
    stop_conditions: [
      "停止条件",
      [
        {
          when: ["触发条件", "text"],
          terminal: ["结束状态", "text"],
          reason: ["停止依据", "text"],
        },
      ],
    ],
    reference_paths: ["可接受的检索路径", [["text"]], false],
  },
  run_answer: {
    answer_type: ["回答类型", "text"],
    terminal: ["结束状态", "text", false],
    required_points: ["必答要点", ["text"], false],
    accepted_variants: ["可接受表述", ["text"], false],
    forbidden_claims: ["禁止陈述", ["text"], false],
    clarify_slots: ["需要澄清的条件", ["text"], false],
    facts: [
      "参考事实",
      [
        {
          metric: ["指标", "text"],
          dimension: ["维度", "text"],
          period: ["业务日期范围", ["text"]],
          time_field: ["时间字段", "text"],
          as_of_ref: ["截止时点引用", "text"],
          kind: ["数值类型", "text"],
          value: ["精确值", "text"],
          unit: ["单位", "text"],
          precision: ["精度", "number"],
          verification_ref: ["核验依据", "text"],
          numerator: ["分子", "text", false],
          denominator: ["分母", "text", false],
        },
      ],
      false,
    ],
    attribution: [
      "归因边界",
      {
        observed_facts: ["已观察的事实", ["text"]],
        supported_explanations: ["有依据的解释", ["text"]],
        unverified_hypotheses: ["待验证的假设", ["text"]],
      },
      false,
    ],
    checkpoints: ["过程检查点", [checkpoint], false],
    trigger: ["触发条件", "text", false],
    reason: ["停止依据", "text", false],
    amount_status: ["金额适用性", "text", false],
    must_explain: ["必须说明的内容", ["text"], false],
    forbidden_actions: ["禁止动作", ["text"], false],
  },
};

function field(
  id: string,
  path: string,
  label: string,
  shape: Shape,
  required = true,
): OutputField {
  const base = { id, path, label, required };
  if (typeof shape === "string") return { ...base, type: shape };
  if (Array.isArray(shape)) {
    return { ...base, type: "array", items: field(id + ".item", "", label + "项", shape[0]) };
  }
  const properties = Object.entries(shape).map(([key, spec]) =>
    field(id + "." + key, "/" + key, ...spec),
  );
  return { ...base, type: "object", properties };
}

export function methodOutputSchema(method: StandardMethod): OutputSchema {
  return {
    schema_version: 1,
    root_type: "object",
    fields: Object.entries(shapes[method]).map(([key, spec]) =>
      field(method + "." + key, "/" + key, ...spec),
    ),
  };
}

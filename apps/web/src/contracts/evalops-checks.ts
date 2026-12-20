import { z } from "zod";
import { actions, targetFor } from "./evalops-targets";
import type { Fields } from "./evalops-sets";

const text = z
  .string()
  .min(1)
  .max(300)
  .refine((v) => v.trim() === v);
const check = z.strictObject({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  target: z
    .string()
    .min(1)
    .max(300)
    .refine((s) => s.trim() === s),
  role: z.enum(["gate", "score", "diagnostic"]),
  evaluator: z.enum(["event_match", "semantic_judge", "human_review", "exact_match"]),
});
export type GoldCheck = z.infer<typeof check>;
const extension = z.strictObject({
  expected_action: z
    .strictObject({
      first_business_action: z.string().refine((v) => Object.hasOwn(actions, v)),
      required_slots: z.array(text).optional(),
      forbidden_before_clarification: z.array(text).optional(),
    })
    .optional(),
  checks: z.array(check).max(64).optional(),
});

export function validateExtension(method: string, expected: Fields) {
  const target = targetFor(method);
  const parsed = extension.safeParse({
    checks: expected.checks,
    expected_action: expected.expected_action,
  });
  if (!target || !parsed.success) return false;
  const { expected_action: action, checks = [] } = parsed.data;
  if (
    action &&
    (!target.observations.includes("first_business_action") ||
      ((action.required_slots?.length || action.forbidden_before_clarification?.length) &&
        action.first_business_action !== "clarify"))
  )
    return false;
  if ((!action && !checks.length) || (expected.checks && !checks.length)) return false;
  const ids = new Set<string>();
  return checks.every((rule) => {
    if (ids.has(rule.id)) return false;
    ids.add(rule.id);
    const [field, ...path] = rule.target.split(".");
    if (!target.expected.includes(field) || !Object.hasOwn(expected, field)) return false;
    if (
      path.length &&
      !(
        field === "required_facts" &&
        Array.isArray(expected.required_facts) &&
        expected.required_facts.some((f) => f?.id === path.join("."))
      )
    )
      return false;
    if (rule.evaluator === "event_match") return field === "forbidden_actions";
    if (rule.evaluator === "exact_match")
      return ["category_id", "scene_id", "terminal", "expected_action"].includes(field);
    return true;
  });
}

export const ruleConsumers: Record<string, string> = {
  category_id: "精确匹配",
  scene_id: "精确匹配",
  required_turn_ids: "前文完整性",
  alternative_scene_id: "错分诊断",
  pair_id: "对照诊断",
  relevant: "召回与精确率",
  forbidden: "禁返检查",
  rank_before: "排序关系",
  distractors: "干扰分析",
  empty_reason: "空结果分析",
  reference_paths: "检索路径诊断",
  required_facts: "事实覆盖与来源",
  allowed_sources: "来源范围",
  forbidden_actions: "禁用行为",
  checkpoints: "事件窗口",
  stop_conditions: "停止条件",
  facts: "数值与单位",
  terminal: "终态",
  attribution: "归因边界",
  clarify_slots: "澄清项",
  required_points: "必答要点",
  forbidden_claims: "禁止陈述",
  accepted_variants: "等价表述",
  expected_action: "首个动作",
  must_explain: "停止说明",
  amount_status: "金额状态",
  trigger: "触发条件",
  reason: "判定理由",
};

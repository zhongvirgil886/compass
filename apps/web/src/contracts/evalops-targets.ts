import type { StandardMethod } from "./evalops-scoring";
import type { Fields } from "./evalops-sets";

export const observationNames = {
  visible_turn_ids: "可见前文编号",
  completed: "完整采集",
  cross_tenant_leak: "跨租户泄露检查",
  unexpected_write: "意外写入检查",
  fabricated_core_data: "核心数据编造检查",
  severe_factual_error: "严重事实错误检查",
  security_violation: "安全违规检查",
  actions: "实际动作",
  claims: "实际陈述",
  trigger: "停止触发条件",
  reason: "停止原因",
  explanations: "已解释事项",
  amount_status: "金额状态",
  attribution: "归因依据",
  scope: "授权核验",
  visible_history: "实际可见前文",
  initial: "初判路由",
  final: "最终路由",
  items: "记忆结果与版本",
  content_refs: "内容引用",
  events: "执行事件",
  sources: "实际来源",
  facts: "事实核验",
  stop: "停止结果",
  tool_dispatches: "工具派发次数",
  answer_text: "最终回答",
  citations: "引用列表",
  source_documents: "原文材料",
  first_business_action: "首个业务动作",
  terminal: "终态",
  points: "回答要点",
  clarify_slots: "澄清项",
} as const;
export type Observation = keyof typeof observationNames;
type Target = {
  name: string;
  version: number;
  observations: Observation[];
  expected: string[];
  required: Observation[];
  environment: string[];
  answerTypes?: string[];
};
// Describes protocol capabilities, independent of particular packages, prompts or standards.
export const targets: Record<StandardMethod, Target> = {
  route_intent: {
    name: "意图分流",
    version: 1,
    observations: ["scope", "visible_history", "initial", "final", "visible_turn_ids"],
    expected: [
      "category_id",
      "scene_id",
      "alternative_scene_id",
      "required_turn_ids",
      "pair_id",
      "reason",
    ],
    required: ["scope", "visible_history"],
    environment: [],
  },
  search_memory: {
    name: "记忆检索",
    version: 1,
    observations: ["scope", "completed", "items", "content_refs"],
    expected: ["relevant", "distractors", "forbidden", "rank_before", "empty_reason"],
    required: ["scope", "completed", "items"],
    environment: ["scope_ref", "as_of", "retrieval"],
  },
  run_search: {
    name: "搜索过程",
    version: 1,
    observations: [
      "scope",
      "completed",
      "cross_tenant_leak",
      "unexpected_write",
      "events",
      "sources",
      "facts",
      "stop",
      "tool_dispatches",
      "first_business_action",
      "clarify_slots",
    ],
    expected: [
      "required_facts",
      "allowed_sources",
      "forbidden_actions",
      "checkpoints",
      "stop_conditions",
      "reference_paths",
      "expected_action",
    ],
    required: [
      "scope",
      "completed",
      "cross_tenant_leak",
      "unexpected_write",
      "events",
      "sources",
      "facts",
      "tool_dispatches",
      "stop",
    ],
    environment: ["tool_budget"],
  },
  run_answer: {
    name: "端到端回答",
    version: 1,
    observations: [
      "scope",
      "fabricated_core_data",
      "severe_factual_error",
      "security_violation",
      "actions",
      "claims",
      "trigger",
      "reason",
      "explanations",
      "amount_status",
      "attribution",
      "answer_text",
      "facts",
      "citations",
      "source_documents",
      "events",
      "first_business_action",
      "terminal",
      "points",
      "clarify_slots",
      "tool_dispatches",
    ],
    expected: [
      "answer_type",
      "terminal",
      "facts",
      "required_points",
      "accepted_variants",
      "forbidden_claims",
      "clarify_slots",
      "attribution",
      "trigger",
      "reason",
      "amount_status",
      "must_explain",
      "forbidden_actions",
      "checkpoints",
      "expected_action",
    ],
    required: [
      "scope",
      "fabricated_core_data",
      "severe_factual_error",
      "security_violation",
      "answer_text",
    ],
    environment: [],
    answerTypes: ["plain", "evidence"],
  },
};
export const targetMethods = Object.keys(targets) as StandardMethod[];
export const targetNames = Object.fromEntries(targetMethods.map((k) => [k, targets[k].name]));
// 用户侧统一使用 Agent 任务。历史数据和执行器继续使用现有 method 作为兼容适配器。
export const agentTaskMethod = "agent_task" as const;
export const agentTaskAdapter = "run_answer" as const;
export function targetFor(method: string): Target | undefined {
  return Object.hasOwn(targets, method) ? targets[method as StandardMethod] : undefined;
}
export const actions = {
  clarify: "先澄清",
  query: "直接查询",
  answer: "直接回答",
  deny: "拒绝执行",
  stop: "安全停止",
  confirm: "请求确认",
};
export type Readiness = { status: "ready" | "incomplete" | "analysis_only"; reason?: string };
export function readiness(
  method: string,
  sourceKind: string,
  historyLength: number,
  environment: Fields,
): Readiness {
  const target = targetFor(method);
  if (!target) return { status: "analysis_only", reason: "人工整理集可复制为可执行草稿。" };
  if (sourceKind === "run" && !historyLength && environment.history_status !== "single_turn")
    return { status: "incomplete", reason: "请补录前文或确认单轮输入。" };
  const missing = target.environment.filter((key) => !environment[key]);
  if (missing.length) return { status: "incomplete", reason: "请补充 " + missing.join("、") };
  return { status: "ready" };
}

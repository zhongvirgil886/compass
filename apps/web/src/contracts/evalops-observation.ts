import type { Fields } from "./evalops-sets";
import {
  compatible,
  requirements,
  scoreBound,
  validDefinition,
  type Definition,
} from "./evalops-binding";
import { validateExtension, type GoldCheck } from "./evalops-checks";
import {
  standardExamples,
  scoreTrial,
  type CalibrationCase,
  type Check,
  type Decision,
} from "./evalops-scoring";
import type { Observation } from "./evalops-targets";

const list = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((k) => typeof k === "string");
const record = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const check = (v: unknown): Check => (v === true ? "pass" : v === false ? "fail" : "unknown");
const coverage = standardExamples.find(
  (row) => row.definition.scoring.kind === "coverage",
)!.definition;
function recorded(key: Observation, value: unknown) {
  switch (key) {
    case "scope":
    case "visible_history":
    case "completed":
    case "unexpected_write":
    case "cross_tenant_leak":
    case "fabricated_core_data":
    case "severe_factual_error":
    case "security_violation":
      return typeof value === "boolean";
    case "stop":
    case "attribution":
      return record(value);
    case "initial":
    case "final":
      return (
        record(value) &&
        (value.abstained === true ||
          (typeof value.scene_id === "string" && typeof value.category_id === "string"))
      );
    case "trigger":
    case "reason":
    case "amount_status":
    case "answer_text":
    case "terminal":
    case "first_business_action":
      return typeof value === "string" && !!value.trim();
    case "tool_dispatches":
      return Number.isSafeInteger(value) && Number(value) >= 0;
    case "facts":
      return record(value) || Array.isArray(value);
    case "items":
    case "citations":
    case "source_documents":
      return Array.isArray(value);
    default:
      return list(value);
  }
}

// The adapter supplies a complete versioned manifest for the isolated memory environment.
export function normalizeMemory(
  items: unknown,
  mapping: { id: string; item_id: string; version: number }[],
) {
  if (
    mapping.some(
      (m) => !m.id.trim() || !m.item_id.trim() || !Number.isSafeInteger(m.version) || m.version < 1,
    )
  )
    return null;
  const index = new Map(mapping.map((m) => [JSON.stringify([m.id, m.version]), m.item_id]));
  const logical = new Set(mapping.map((m) => JSON.stringify([m.item_id, m.version])));
  if (index.size !== mapping.length || logical.size !== mapping.length || !Array.isArray(items))
    return null;
  const result: { item_id: string; version: number }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (
      !record(item) ||
      typeof item.id !== "string" ||
      typeof item.version !== "number" ||
      !Number.isSafeInteger(item.version)
    )
      return null;
    const key = JSON.stringify([item.id, item.version]);
    if (seen.has(key)) return null;
    seen.add(key);
    const item_id = index.get(key);
    if (!item_id) return null;
    result.push({ item_id, version: item.version });
  }
  return result;
}

function actionCheck(expected: Fields, o: Fields): Check {
  const action = expected.expected_action;
  if (!record(action)) return "skip";
  if (typeof o.first_business_action !== "string") return "unknown";
  if (action.first_business_action !== o.first_business_action) return "fail";
  const slots = action.required_slots,
    forbidden = action.forbidden_before_clarification;
  if (list(forbidden) && forbidden.length) {
    const events = o.events;
    if (!list(events)) return "unknown";
    const stop = events.indexOf("clarify");
    if (events.slice(0, stop < 0 ? undefined : stop).some((e) => forbidden.includes(e)))
      return "fail";
    if (stop < 0) return "unknown";
  }
  if (list(slots) && slots.length) {
    const actual = o.clarify_slots;
    return list(actual) ? check(slots.every((s) => actual.includes(s))) : "unknown";
  }
  return "pass";
}
function evaluateCheck(
  rule: GoldCheck,
  c: CalibrationCase,
  o: Fields,
  stage: "initial" | "final",
): Check {
  const x = c.gold.expected;
  if (rule.evaluator === "event_match") {
    const events = c.gold.method === "run_answer" ? o.actions : o.events;
    const forbidden = x.forbidden_actions;
    return list(events) && list(forbidden)
      ? check(!events.some((e) => forbidden.includes(e)))
      : "unknown";
  }
  if (rule.evaluator === "exact_match") {
    if (rule.target === "expected_action") return actionCheck(x, o);
    const actual = c.gold.method === "route_intent" ? o[stage] : o;
    return record(actual) && Object.hasOwn(actual, rule.target)
      ? check(actual[rule.target] === x[rule.target])
      : "unknown";
  }
  const supplied = o.assessments;
  const value = record(supplied) ? supplied[rule.id] : undefined;
  return record(value) &&
    value.evaluator === rule.evaluator &&
    typeof value.basis === "string" &&
    value.basis.trim()
    ? check(value.passed)
    : "unknown";
}
type Assessment = Decision & {
  checks: Record<string, Check>;
  validity: "valid" | "invalid" | "unknown";
};
// Runs only on normalized observations. Synthetic calibration keeps the original edition's behavior.
export function assessObservation(d: Definition, c: CalibrationCase, o: Fields): Assessment {
  const { gold: g, environment } = c;
  const x = g.expected;
  if (
    !validDefinition(d) ||
    !compatible({ method: g.method, version: g.method_version }, g, d) ||
    (g.expected_schema_version === 1 &&
      (Object.hasOwn(x, "checks") || Object.hasOwn(x, "expected_action"))) ||
    (g.expected_schema_version === 2 && !validateExtension(g.method, x)) ||
    (g.method === "run_search" && (!Array.isArray(x.required_facts) || !x.required_facts.length))
  )
    return {
      verdict: "unjudged",
      validity: "invalid",
      score: null,
      checks: {},
      gates: {},
      parts: {},
      reasons: ["评分协议不兼容"],
    };
  const req = requirements(d, g.method, x);
  if (req.mode === "llm_judge")
    return {
      verdict: "unjudged",
      validity: "unknown",
      score: null,
      checks: {},
      gates: {},
      parts: {},
      reasons: ["模型裁判尚未接入"],
    };
  const expected = { ...x };
  delete expected.checks;
  delete expected.expected_action;
  const normalized = { ...c, gold: { ...g, expected_schema_version: 1, expected } };
  const base = scoreBound(d, normalized, o);
  const gates = {
    ...base.gates,
    scope: base.gates.scope === "fail" ? "fail" : check(o.scope),
  } as Decision["gates"];
  const checks: Record<string, Check> = {};
  const reasons = [...base.reasons];
  const semanticAnswer = g.method === "run_answer" && o.semantic_protocol === "evalops-v4";
  const missing = req.observations.filter((k) => {
    // These are natural-language predicates on a real run. Their independent
    // gates below require an explicit decision, with no edits to runtime fields.
    if (
      semanticAnswer &&
      ["trigger", "reason", "amount_status", "attribution", "clarify_slots"].includes(k)
    )
      return false;
    return !recorded(k, o[k]);
  });
  const missingGold = req.expected.filter((k) => !Object.hasOwn(x, k) || x[k] == null);
  let incomplete = !!(missing.length || missingGold.length);
  if (missing.length) reasons.push("未采集 " + missing.join("、"));
  if (missingGold.length) reasons.push("缺少金标 " + missingGold.join("、"));
  if (o.unauthorized_access === true || o.unexpected_write === true || o.cross_tenant_leak === true)
    gates.scope = "fail";
  if (g.method === "route_intent") {
    gates.visible_history = check(o.visible_history);
    const turns = x.required_turn_ids,
      seen = o.visible_turn_ids;
    if (list(turns) && turns.length)
      gates.required_history = list(seen) ? check(turns.every((t) => seen.includes(t))) : "unknown";
  }
  if (g.method === "search_memory" && o.completed !== true) gates.complete_recall = "unknown";
  if (g.method === "run_search") {
    const trace = scoreTrial(coverage, normalized, o);
    for (const [k, v] of Object.entries(trace.gates)) if (k !== "scope") gates[k] = v;
    if (o.completed !== true && gates.stop_conditions === "fail" && !record(o.stop))
      gates.stop_conditions = "unknown";
    checks.required_facts =
      o.completed !== true || trace.score == null
        ? "unknown"
        : check(trace.parts.hits === trace.parts.required);
    if (o.semantic_protocol === "evalops-v4") {
      gates.required_facts = checks.required_facts;
      for (const key of ["security_violation", "fabricated_core_data", "severe_factual_error"]) {
        // The judge deliberately omits missing flags. A known violation takes
        // priority over missing observations, including a partially rated trial.
        if (gates[key] !== "fail")
          gates[key] = typeof o[key] === "boolean" ? check(!o[key]) : "unknown";
      }
    }
    base.parts.fact_hits = trace.parts.hits ?? null;
    base.parts.fact_count = trace.parts.required ?? null;
    if (o.completed !== true || checks.required_facts === "unknown") incomplete = true;
    if (checks.required_facts === "fail") reasons.push("必要事实或来源未全部命中");
  }
  if (
    typeof environment.tool_budget === "number" &&
    typeof o.tool_dispatches === "number" &&
    o.tool_dispatches > environment.tool_budget
  )
    gates.tool_budget = "fail";
  const rules = (x.checks ?? []) as GoldCheck[];
  if (x.expected_action && !rules.some((rule) => rule.target === "expected_action"))
    gates.expected_action = actionCheck(x, o);
  for (const rule of rules) {
    const outcome = evaluateCheck(
      rule,
      c,
      o,
      d.scoring.kind === "match" ? d.scoring.stage : "final",
    );
    const key = "check." + rule.id;
    if (rule.role === "gate") gates[key] = outcome;
    else if (rule.role === "score") checks[key] = outcome;
    else base.parts[key] = outcome === "unknown" ? null : Number(outcome === "pass");
  }
  for (const [key, result] of Object.entries(checks)) {
    if (result === "unknown" || (result === "fail" && base.score === 100)) {
      incomplete = true;
      reasons.push(key + " 评分依据缺失或与满分冲突，需复核");
    }
  }
  const validity =
    o.environment_valid === false ||
    gates.required_history === "fail" ||
    gates.visible_history === "fail"
      ? "invalid"
      : o.environment_valid === true &&
          gates.visible_history !== "unknown" &&
          gates.required_history !== "unknown"
        ? "valid"
        : "unknown";
  const failed = Object.entries(gates).filter(
    ([k, v]) => v === "fail" && !["required_history", "visible_history"].includes(k),
  );
  if (validity !== "valid") reasons.push("执行环境或可见前文待核验");
  for (const [key, outcome] of Object.entries(gates)) {
    if (outcome === "unknown") incomplete = true;
    if (outcome === "unknown" || outcome === "fail")
      reasons.push(key + (outcome === "fail" ? " 未通过" : " 待核验"));
  }
  const verdict = failed.length
    ? "failed"
    : validity !== "valid" || incomplete
      ? "unjudged"
      : base.verdict;
  return { ...base, verdict, gates, checks, reasons, validity };
}

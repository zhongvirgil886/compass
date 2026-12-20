import Ajv2020 from "ajv/dist/2020.js";
import genericSchema from "./evalops-standard-v2.schema.json";
import scopedSchema from "./evalops-standard-v3.schema.json";
import * as previous from "./evalops-standard";
import * as sample from "./evalops-generic-trial";
import {
  targets,
  targetMethods,
  targetFor,
  observationNames,
  type Observation,
} from "./evalops-targets";
import type { CalibrationCase, Rating, StandardMethod } from "./evalops-scoring";
import type { Fields } from "./evalops-sets";
export { entriesOf, type Scoring, type Item, type Kind } from "./evalops-standard";

export const judgeNames = { rule: "确定性规则", human: "人工评分", llm_judge: "模型裁判" };
type Execution = {
  applicable_methods: StandardMethod[];
  requirements: { observations: Observation[]; expected: string[] };
  evaluation: { mode: keyof typeof judgeNames; missing_policy: "unjudged" };
};
export type ScopedDefinition = Omit<previous.GenericDefinition, "schema_version"> &
  Execution & { schema_version: 3 };
export type Definition = previous.Definition | ScopedDefinition;
const validateScoped = new Ajv2020({ strict: true, ownProperties: true })
  .addSchema(genericSchema, "evalops-standard-v2.schema.json")
  .compile<ScopedDefinition>(scopedSchema);

// Preserve the published v1/v2 calculators and their calibration hashes byte for byte.
export function scoringDefinition(d: Definition): previous.Definition {
  if (d.schema_version !== 3) return d;
  const base = { ...d };
  for (const key of ["applicable_methods", "requirements", "evaluation"])
    Reflect.deleteProperty(base, key);
  return { ...base, schema_version: 2 };
}
// Metric labels can be translated. Only the registered metric IDs identify the calculator.
function retrievalMetrics(
  s: Definition["scoring"],
): s is Extract<previous.Scoring, { kind: "weighted" }> {
  const ids = Object.keys(previous.metricNames);
  return (
    s.kind === "weighted" &&
    s.metrics.length === ids.length &&
    ids.every((id) => s.metrics.some((metric) => metric.id === id))
  );
}
function calculator(d: Definition) {
  const base = scoringDefinition(d);
  if (
    d.schema_version !== 3 ||
    base.schema_version !== 2 ||
    !retrievalMetrics(base.scoring) ||
    d.evaluation.mode !== "rule"
  )
    return base;
  return {
    ...base,
    scoring: {
      ...base.scoring,
      metrics: base.scoring.metrics.map((m) => ({
        ...m,
        name: previous.metricNames[m.id as keyof typeof previous.metricNames],
      })),
    },
  };
}
export function scopeStandard(
  d: previous.GenericDefinition,
  methods: StandardMethod[],
): ScopedDefinition {
  const mode = d.scoring.kind === "match" || retrievalMetrics(d.scoring) ? "rule" : "human";
  return {
    ...d,
    schema_version: 3,
    applicable_methods: methods,
    requirements: { observations: [], expected: [] },
    evaluation: { mode, missing_policy: "unjudged" },
  };
}
export const blankStandard = (kind: previous.Kind) =>
  scopeStandard(previous.blankStandard(kind), targetMethods);
export const fromTemplate = (method: StandardMethod) =>
  scopeStandard(previous.fromTemplate(method), [method]);

function capabilityError(d: ScopedDefinition, method: StandardMethod) {
  const t = targets[method];
  const unavailable = d.requirements.observations.find((k) => !t.observations.includes(k));
  if (unavailable)
    return t.name + "无法提供" + (observationNames[unavailable] ?? unavailable) + "。";
  const field = d.requirements.expected.find((k) => !t.expected.includes(k));
  if (field) return t.name + "的金标不支持 " + field + "。";
  if (
    d.scoring.kind === "match" &&
    d.scoring.stage === "initial" &&
    !t.observations.includes("initial")
  )
    return "初判匹配需要初判路由。";
  if (
    d.evaluation.mode === "rule" &&
    d.scoring.kind !== "match" &&
    !(retrievalMetrics(d.scoring) && method === "search_memory")
  )
    return "该组合没有自动计算规则，请选择人工评分或模型裁判。";
  if (
    d.evaluation.mode !== "rule" &&
    (d.scoring.kind === "match" || (method === "search_memory" && retrievalMetrics(d.scoring)))
  )
    return "自动匹配与内置检索指标请使用确定性规则。";
}
export function definitionError(input: unknown): string | null {
  if (
    !input ||
    typeof input !== "object" ||
    !("schema_version" in input) ||
    input.schema_version !== 3
  )
    return previous.definitionError(input);
  if (!validateScoped(input) || !input.applicable_methods.every((method) => targetFor(method)))
    return "请选择适用对象，核对必需输入和判分方式。";
  const d = input;
  const { applicable_methods } = d;
  const issue = previous.definitionError(scoringDefinition(d));
  if (issue) return issue;
  for (const method of applicable_methods) {
    const message = capabilityError(d, method);
    if (message) return message;
  }
  return null;
}
export function validDefinition(input: unknown): input is Definition {
  return definitionError(input) === null;
}
export function canBind(d: Definition, method: string, version: number): method is StandardMethod {
  if (d.schema_version === 2) return false;
  if (d.schema_version === 1) return previous.canBind(d, method, version);
  return (
    targetFor(method)?.version === version &&
    d.applicable_methods.includes(method as StandardMethod) &&
    !capabilityError(d, method as StandardMethod)
  );
}
type Invocation = { method: string; version: number };
type Gold = {
  method: string;
  method_version: number;
  expected_schema_version: number;
  expected: Fields;
};
export function compatible(i: Invocation, g: Gold, d: Definition) {
  return (
    canBind(d, i.method, i.version) &&
    g.method === i.method &&
    g.method_version === i.version &&
    (g.expected_schema_version === 1 || g.expected_schema_version === 2)
  );
}
export function requirements(d: Definition, method: StandardMethod, gold: Fields = {}) {
  const declared = d.schema_version === 3 ? d.requirements : { observations: [], expected: [] };
  const observations = new Set<Observation>([
    ...targets[method].required,
    ...declared.observations,
  ]);
  if (method === "route_intent")
    observations.add(d.scoring.kind === "match" ? d.scoring.stage : "final");
  const needed = (k: string) => Array.isArray(gold[k]) && gold[k].length > 0;
  if (needed("required_turn_ids")) observations.add("visible_turn_ids");
  if (Array.isArray(gold.forbidden) && gold.forbidden.some((v) => v?.forbidden_content_ref))
    observations.add("content_refs");
  const actionChecks = Array.isArray(gold.checks)
    ? gold.checks.filter((r) => r.target === "expected_action")
    : [];
  if (
    gold.expected_action &&
    (!actionChecks.length || actionChecks.some((r) => r.role !== "diagnostic"))
  ) {
    observations.add("first_business_action");
    const action = gold.expected_action as Fields;
    if (Array.isArray(action.required_slots) && action.required_slots.length)
      observations.add("clarify_slots");
    if (
      Array.isArray(action.forbidden_before_clarification) &&
      action.forbidden_before_clarification.length
    )
      observations.add("events");
  }
  if (method === "run_answer") {
    if (needed("checkpoints")) observations.add("events");
    if (needed("required_points")) observations.add("points");
    if (needed("forbidden_claims")) observations.add("claims");
    if (needed("clarify_slots")) observations.add("clarify_slots");
    if (gold.attribution) observations.add("attribution");
    if (gold.terminal) {
      observations.add("terminal");
      if (gold.terminal === "delivered") observations.add("facts");
      else {
        observations.add("trigger");
        observations.add("reason");
        observations.add("amount_status");
        if (needed("must_explain")) observations.add("explanations");
        if (needed("forbidden_actions")) observations.add("actions");
      }
    }
  }
  const mode =
    d.schema_version === 3 ? d.evaluation.mode : d.scoring.kind === "rubric" ? "human" : "rule";
  return { observations: [...observations], expected: declared.expected, mode };
}
export function inputProblems(d: Definition, method: StandardMethod, gold: Fields, env: Fields) {
  const req = requirements(d, method, gold);
  const issues = req.expected
    .filter((k) => !Object.hasOwn(gold, k) || gold[k] == null)
    .map((k) => "缺少金标字段 " + k);
  if (
    req.observations.includes("source_documents") &&
    (!Array.isArray(env.fixture_refs) || !env.fixture_refs.length)
  )
    issues.push("缺少原文材料");
  if (
    req.mode === "llm_judge" ||
    (Array.isArray(gold.checks) &&
      gold.checks.some((rule) => rule.role !== "diagnostic" && rule.evaluator === "semantic_judge"))
  )
    issues.push("模型裁判尚未接入");
  return issues;
}
export function definitionDiff(latest: Definition | null, next: Definition) {
  const diff = previous.definitionDiff(
    latest && scoringDefinition(latest),
    scoringDefinition(next),
  );
  if (latest && (latest.schema_version === 3 || next.schema_version === 3)) {
    const signature = (d: Definition) =>
      d.schema_version !== 3
        ? null
        : JSON.stringify([
            [...d.applicable_methods].sort(),
            [...d.requirements.observations].sort(),
            [...d.requirements.expected].sort(),
            d.evaluation.mode,
          ]);
    if (signature(latest) !== signature(next))
      return {
        ...diff,
        level: "major" as const,
        changes: [...diff.changes, "适用对象、评分输入或裁判"],
        semver: BigInt(latest.semver.split(".")[0]) + 1n + ".0.0",
      };
  }
  return diff;
}
export const scoringKey = (d: Definition) => previous.scoringKey(scoringDefinition(d));
export function scoreInput(d: Definition, method: string) {
  return previous.scoreInput(calculator(d), method);
}
export const exampleDefinition = (d: Definition) => previous.exampleDefinition(calculator(d));
export const calibrationInputs = (d: Definition) => sample.calibrationInputs(calculator(d));
export function calibrate(
  d: Definition,
  latest: Definition | null = null,
  ratings: Record<string, Record<string, Rating>> = {},
) {
  const error = definitionError(d);
  if (error) return { rows: [], errors: [error] };
  return sample.calibrate(calculator(d), latest && calculator(latest), ratings);
}
export const scoreBound = (d: Definition, c: CalibrationCase, o: Fields) =>
  sample.scoreBound(calculator(d), c, o);
export const inputExamples = (d: ScopedDefinition | previous.GenericDefinition) =>
  sample.inputExamples(calculator(d) as previous.GenericDefinition);
export const scoreInputs = sample.scoreInputs;
export const supportedInvocations = Object.fromEntries(
  targetMethods.map((method) => [method, targets[method].version]),
);

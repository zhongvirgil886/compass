import Ajv2020 from "ajv/dist/2020.js";
import policySchema from "./evalops-standard-v4.schema.json";
import * as legacy from "./evalops-binding";
import type { Aspect } from "./evalops-aspects";
import { approvedProbes, expectationIssue } from "./evalops-expectations";
import { metricNames, type GenericDefinition, type Kind, type Scoring } from "./evalops-standard";
import type { ComparisonRule } from "./evalops-generic-grader";
import type {
  CalibrationCase,
  Criterion,
  Decision,
  Rating,
  StandardMethod,
} from "./evalops-scoring";
import type { Fields } from "./evalops-sets";
import { observationNames as baseNames } from "./evalops-targets";
export {
  judgeNames,
  supportedInvocations,
  type Kind,
  type Item,
  type Scoring,
} from "./evalops-binding";

export type RubricCriterion = Criterion & { description?: string; aspects?: Aspect[] };
export type ScoringV4 =
  | (Omit<Extract<Scoring, { kind: "match" }>, "kind"> & { kind: "binary_match" })
  | (Omit<Extract<Scoring, { kind: "weighted" }>, "kind"> & { kind: "weighted_metrics" })
  | (Omit<Extract<Scoring, { kind: "rubric" }>, "criteria" | "guidance"> & {
      criteria: RubricCriterion[];
    })
  | Extract<Scoring, { kind: "checklist" }>;
export type StandardV4 = Omit<legacy.ScopedDefinition, "schema_version" | "scoring"> & {
  schema_version: 4;
  scoring: ScoringV4;
  comparison_rules?: ComparisonRule[];
  policy: { critical_violation: "fail"; missing_observation: "unjudged" };
};
export type ScopedDefinition = StandardV4;
export type Definition = legacy.Definition | StandardV4;
const validate = new Ajv2020({ strict: true, ownProperties: true }).compile<StandardV4>(
  policySchema,
);

export function upgradeStandard(d: legacy.ScopedDefinition): StandardV4 {
  const s = d.scoring;
  return {
    ...d,
    schema_version: 4,
    scoring:
      s.kind === "match"
        ? { ...s, kind: "binary_match" }
        : s.kind === "weighted"
          ? { ...s, kind: "weighted_metrics" }
          : s,
    policy: { critical_violation: "fail", missing_observation: "unjudged" },
  };
}
export const blankStandard = (kind: Kind) => upgradeStandard(legacy.blankStandard(kind));
export const fromTemplate = (method: StandardMethod) =>
  upgradeStandard(legacy.fromTemplate(method));
export const scopeStandard = (d: GenericDefinition, methods: StandardMethod[]) =>
  upgradeStandard(legacy.scopeStandard(d, methods));

// v1 专项标准复制到独立的通用标准，旧版本所属的专项血缘保持不变。
export function copyLegacyStandard(d: Extract<Definition, { schema_version: 1 }>): StandardV4 {
  const copy = fromTemplate(d.method);
  copy.name = d.name;
  copy.description = d.description;
  copy.change_note = "从专项标准 " + d.name + " " + d.semver + " 复制";
  const source = structuredClone(d.scoring);
  switch (source.kind) {
    case "match":
      copy.scoring = { ...source, kind: "binary_match" };
      break;
    case "retrieval":
      copy.scoring = {
        kind: "weighted_metrics",
        pass_score: source.pass_score,
        metrics: (Object.keys(metricNames) as (keyof typeof metricNames)[]).map((id) => ({
          id,
          name: metricNames[id],
          weight: source.weights[id],
        })),
      };
      break;
    case "rubric":
      copy.scoring = {
        kind: "rubric",
        pass_score: source.pass_score,
        criteria: source.criteria.map((c) => ({
          ...c,
          ...(source.guidance?.descriptions[c.id]
            ? { description: source.guidance.descriptions[c.id] }
            : {}),
        })),
        ...(source.not_applicable ? { not_applicable: source.not_applicable } : {}),
      };
      break;
    case "coverage":
      throw Error("历史覆盖率标准仅供回看");
  }
  return copy;
}

// 计算器只读取计分参数。发布、裁判和审计始终使用带完整维度语义的原始定义。
function scoring(s: ScoringV4 | Scoring): Scoring {
  if (s.kind === "binary_match") return { ...s, kind: "match" };
  if (s.kind === "weighted_metrics") return { ...s, kind: "weighted" };
  if (s.kind === "rubric")
    return {
      ...s,
      criteria: s.criteria.map(({ id, name, weight, levels }) => ({ id, name, weight, levels })),
    };
  return s;
}
export function calculatorDefinition(d: Definition): legacy.Definition {
  if (d.schema_version !== 4) return d;
  const rest = { ...d };
  Reflect.deleteProperty(rest, "policy");
  Reflect.deleteProperty(rest, "comparison_rules");
  return { ...rest, schema_version: 3, scoring: scoring(d.scoring) };
}
export function definitionError(input: unknown): string | null {
  if (
    !input ||
    typeof input !== "object" ||
    !("schema_version" in input) ||
    input.schema_version !== 4
  )
    return legacy.definitionError(input);
  if (!validate(input)) return "请核对评分方式、量规维度、材料类型和判分策略。";
  if (input.evaluation.mode === "llm_judge" && input.scoring.kind !== "rubric")
    return "模型裁判需要评分量规。";
  return legacy.definitionError(calculatorDefinition(input));
}
export function validDefinition(input: unknown): input is Definition {
  return definitionError(input) === null;
}
/** Canonical protocol guard used by runtime binding and migration invariants. */
export function isV4Definition(input: unknown): input is StandardV4 {
  return (
    !!input &&
    typeof input === "object" &&
    "schema_version" in input &&
    input.schema_version === 4 &&
    definitionError(input) === null
  );
}
/** Read-only validator retained for the one-time v4 migration command. */
export function legacyDefinitionError(input: unknown): string | null {
  return legacy.definitionError(input);
}
export function canBind(d: Definition, method: string, version: number): method is StandardMethod {
  // Runtime bindings are v4-only. Legacy definitions remain readable by the
  // migration tools through the conversion helpers above.
  if (d.schema_version !== 4) return false;
  return legacy.canBind(calculatorDefinition(d), method, version);
}
type Gold = Parameters<typeof legacy.compatible>[1];
export function compatible(i: Parameters<typeof legacy.compatible>[0], g: Gold, d: Definition) {
  return (
    d.schema_version === 4 &&
    g.expected_schema_version === 4 &&
    canBind(d, i.method, i.version) &&
    g.method === i.method &&
    g.method_version === i.version &&
    Object.hasOwn(g.expected, "output")
  );
}

export const observationNames = {
  ...baseNames,
  tool_calls: "工具调用与回执",
  state: "执行前后状态",
  output: "评测对象原始输出",
};
export type Observation = keyof typeof observationNames;
// 采集要求由标准确定。N/A 只能调整评分权重，不能改变本次应采集的材料。
export function ratingMaterials(d: Definition) {
  const materials = new Set<Aspect>();
  if (d.schema_version === 4 && d.scoring.kind === "rubric") {
    for (const criterion of d.scoring.criteria) {
      for (const aspect of criterion.aspects ?? []) materials.add(aspect);
    }
  }
  return materials;
}
export function requirements(d: Definition, method: StandardMethod, gold: Fields = {}) {
  const req = legacy.requirements(calculatorDefinition(d), method, gold);
  const observations = new Set<Observation>(req.observations);
  const materials = ratingMaterials(d);
  if (gold.trajectory || gold.constraints || materials.has("trajectory"))
    observations.add("tool_calls");
  if (gold.state || materials.has("state")) observations.add("state");
  if (Object.hasOwn(gold, "output")) observations.add("output");
  if (materials.has("efficiency")) observations.add("tool_dispatches");
  return { ...req, observations: [...observations] };
}
export function inputProblems(d: Definition, method: StandardMethod, gold: Fields, env: Fields) {
  const issues = legacy
    .inputProblems(calculatorDefinition(d), method, gold, env)
    .filter((msg) => msg !== "模型裁判尚未接入");
  if (gold.trajectory || gold.state || gold.constraints) {
    const issue = expectationIssue(method, gold, env);
    if (issue) issues.push(issue);
    if (d.schema_version !== 4) issues.push("过程与状态预期需要 v4 标准。");
  }
  if (d.schema_version === 4 && d.scoring.kind === "rubric") {
    const materials = ratingMaterials(d);
    if (
      materials.has("state") &&
      !gold.state &&
      (!Array.isArray(env.state_probes) ||
        !env.state_probes.some((p) => approvedProbes.includes(p)))
    )
      issues.push("评分需要执行前后状态，请先为该题开启状态采集。");
    if (
      method !== "run_search" &&
      method !== "run_answer" &&
      (materials.has("trajectory") || materials.has("state") || materials.has("efficiency"))
    )
      issues.push("当前对象无法提供量规要求的工具或状态材料。");
  }
  return issues;
}
function rubricMeaning(d: Definition) {
  if (d.scoring.kind !== "rubric") return null;
  return JSON.stringify(
    d.scoring.criteria.map((c: RubricCriterion) => [
      c.id,
      c.description ?? "",
      [...(c.aspects ?? [])].sort(),
    ]),
  );
}
export function definitionDiff(latest: Definition | null, next: Definition) {
  const diff = legacy.definitionDiff(
    latest && calculatorDefinition(latest),
    calculatorDefinition(next),
  );
  if (!latest || next.schema_version !== 4) return diff;
  const changed = rubricMeaning(latest) !== rubricMeaning(next);
  const comparisonChanged =
    JSON.stringify(latest?.schema_version === 4 ? (latest.comparison_rules ?? []) : []) !==
    JSON.stringify(next.comparison_rules ?? []);
  if (!changed && !comparisonChanged && latest.schema_version === 4) return diff;
  return {
    ...diff,
    level: "major" as const,
    anchorsChanged: diff.anchorsChanged || changed,
    changes: [
      ...diff.changes,
      ...(latest.schema_version === 4 ? [] : ["金标验收协议"]),
      ...(changed ? ["维度定义或评分材料"] : []),
      ...(comparisonChanged ? ["字段比较规则"] : []),
    ],
    semver: BigInt(latest.semver.split(".")[0]) + 1n + ".0.0",
  };
}
export const scoringKey = (d: Definition) => legacy.scoringKey(calculatorDefinition(d));
export const scoringDefinition = (d: Definition) =>
  legacy.scoringDefinition(calculatorDefinition(d));
export const entriesOf = (s: ScoringV4 | Scoring) => legacy.entriesOf(scoring(s));
export const scoreInput = (d: Definition, method: string) =>
  legacy.scoreInput(calculatorDefinition(d), method);
export const exampleDefinition = (d: Definition) =>
  legacy.exampleDefinition(calculatorDefinition(d));
export const calibrationInputs = (d: Definition) =>
  legacy.calibrationInputs(calculatorDefinition(d));
export const scoreBound = (d: Definition, c: CalibrationCase, o: Fields) =>
  legacy.scoreBound(calculatorDefinition(d), c, o);
export const scoreInputs = (s: ScoringV4 | Scoring, input: Fields, gates: Decision["gates"] = {}) =>
  legacy.scoreInputs(scoring(s), input, gates);
export const inputExamples = (d: StandardV4 | legacy.ScopedDefinition | GenericDefinition) =>
  legacy.inputExamples(calculatorDefinition(d) as legacy.ScopedDefinition | GenericDefinition);
export function calibrate(
  d: Definition,
  latest: Definition | null = null,
  ratings: Record<string, Record<string, Rating>> = {},
) {
  const issue = definitionError(d);
  if (issue) return { rows: [], errors: [issue] };
  const current = calculatorDefinition(d);
  const previous = latest && calculatorDefinition(latest);
  if (
    !latest ||
    d.schema_version !== 4 ||
    d.scoring.kind !== "rubric" ||
    rubricMeaning(latest) === rubricMeaning(d)
  )
    return legacy.calibrate(current, previous, ratings);
  const result = legacy.calibrate(current, previous);
  if (result.rows.some((r) => r.needsRating)) return legacy.calibrate(current, previous, ratings);

  // 维度定义或所读材料改变时，即使三档文案相同也须重新定档。
  for (const row of result.rows) {
    if (row.after.score === null || Object.values(row.after.gates).includes("fail")) continue;
    row.needsRating = true;
    const levels = ratings[row.id] ?? {};
    row.after = scoreInputs(d.scoring, { ratings: levels }, row.after.gates);
    if (Object.keys(levels).length !== d.scoring.criteria.length || row.after.score === null)
      result.errors.push("请按新的维度定义重新评定“" + row.label + "”。");
  }
  if (
    Object.keys(ratings).some((id) => !result.rows.some((row) => row.id === id && row.needsRating))
  )
    result.errors.push("请只提交需要重评的样例。");
  return result;
}

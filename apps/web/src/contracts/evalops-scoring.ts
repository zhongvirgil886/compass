import Ajv2020 from "ajv/dist/2020.js";
import schema from "./evalops-standard-v1.schema.json";
import examples from "./evalops-standard-v1.examples.json";
import cases from "./evalops-calibration-v1.examples.json";
import { evaluateFinalAnswer } from "./evalops-final-answer";
import { evaluateSearch } from "./evalops-search-rubric";
import { evaluate } from "./evalops-trial";

export type StandardMethod = "route_intent" | "search_memory" | "run_search" | "run_answer";
export type Criterion = { id: string; name: string; weight: number; levels: string[] };
export type Definition = {
  schema_version: 1;
  semver: string;
  name: string;
  description: string;
  method: StandardMethod;
  method_version: 1;
  expected_schema_version: 1;
  baseline: string;
  grader: string;
  gates: string[];
  scoring:
    | { kind: "match"; stage: "initial" | "final"; pass_score: 100 }
    | {
        kind: "retrieval";
        weights: { recall: number; precision: number; order: number };
        pass_score: number;
      }
    | { kind: "coverage"; pass_score: 100 }
    | {
        kind: "rubric";
        not_applicable?: "renormalize";
        guidance?: {
          descriptions: Record<string, string>;
          tasks: { type: string; acceptance: string; focus: string }[];
          rules: { name: string; description: string }[];
        };
        criteria: Criterion[];
        pass_score: number;
      };
  change_note: string;
};

export type Verdict = "passed" | "failed" | "unjudged";
export type Check = "pass" | "fail" | "unknown" | "skip";
export type Decision = {
  verdict: Verdict;
  score: number | null;
  reasons: string[];
  gates: Record<string, Check>;
  parts: Record<string, number | null>;
};
export type Rating = number | "N/A";
export type Trial = {
  label: string;
  version?: number;
  observed: Record<string, unknown> & { ratings?: Record<string, Rating> };
  want: Pick<Decision, "score" | "verdict">;
};
type Protocol = { method: string; method_version: number; expected_schema_version: number };
export type CalibrationCase = {
  id: string;
  title: string;
  standard_id: string;
  version: number;
  gold: Protocol & { method: StandardMethod; expected: Record<string, unknown> };
  environment: Record<string, unknown>;
  trials: Trial[];
};
export type CalibrationRow = {
  id: string;
  label: string;
  needsRating: boolean;
  before: Decision | null;
  after: Decision;
};
type Example = {
  standard_id: string;
  version: number;
  base_version: number | null;
  definition: Definition;
};

export const standardExamples = examples as Example[];
export const standardTemplates = Object.fromEntries(
  standardExamples
    .filter(
      (x) =>
        x.version === 1 &&
        x.definition.scoring.kind !== "coverage" &&
        x.definition.grader !== "run_answer@1.0.0",
    )
    .map(({ definition }) => [definition.method, definition]),
) as Record<StandardMethod, Definition>;
export const calibrationCases = cases as CalibrationCase[];

export function templateFor(d: Definition) {
  return standardExamples.find((x) => x.version === 1 && x.definition.grader === d.grader)!
    .definition;
}

export function casesFor(d: Definition) {
  return calibrationCases.filter(
    (c) =>
      c.gold.method === d.method &&
      standardExamples.some(
        (x) =>
          x.standard_id === c.standard_id &&
          x.version === c.version &&
          x.definition.grader === d.grader,
      ),
  );
}

const check = new Ajv2020({ strict: true, ownProperties: true }).compile<Definition>(schema);
const unique = (values: string[]) => new Set(values.map((v) => v.trim())).size === values.length;

export function definitionError(input: unknown): string | null {
  if (!check(input)) {
    const path =
      check.errors?.find((e) => e.instancePath.startsWith("/scoring"))?.instancePath ??
      check.errors?.[0]?.instancePath;
    return `请核对标准定义${path ? " " + path : ""}，仅接受所选模板规定的字段和取值。`;
  }
  const { scoring, method } = input;
  if (
    input.baseline !== "compass.core@1.0.0" ||
    input.grader !==
      (scoring.kind === "rubric" && scoring.not_applicable ? method + "@2.0.0" : method + "@1.0.0")
  )
    return "未登记的规则包或判分器版本。";
  if (scoring.kind === "rubric") {
    const criteria = scoring.criteria;
    if (!unique(criteria.map((c) => c.id)) || !unique(criteria.map((c) => c.name)))
      return "评分维度的名称和 ID 需要各自唯一。";
    if (criteria.some((c) => !unique(c.levels))) return "同一维度的三档描述需要互异。";
    const base = templateFor(input).scoring;
    if (
      base.kind !== "rubric" ||
      criteria.length !== base.criteria.length ||
      criteria.some((c, i) => c.id !== base.criteria[i].id || c.name !== base.criteria[i].name)
    )
      return "请保留模板中的评分维度、名称与顺序。";
    if (criteria.reduce((n, c) => n + c.weight, 0) !== 100) return "评分维度的权重合计须为 100%。";
  }
  if (
    scoring.kind === "retrieval" &&
    Object.values(scoring.weights).reduce((n, w) => n + w, 0) !== 100
  )
    return "召回、准确率和排序的权重合计须为 100%。";
  return null;
}

export function validDefinition(input: unknown): input is Definition {
  return definitionError(input) === null;
}

export function compatible(
  invocation: { method: string; version: number },
  gold: Protocol,
  d: Definition,
) {
  return (
    invocation.method === d.method &&
    invocation.version === d.method_version &&
    gold.method === d.method &&
    gold.method_version === d.method_version &&
    gold.expected_schema_version === d.expected_schema_version
  );
}

export type DefinitionDiff = {
  semver: string;
  level: "initial" | "none" | "patch" | "minor" | "major";
  changes: string[];
  anchorsChanged: boolean;
};

function sameAnchors(a: Definition["scoring"], b: Definition["scoring"]) {
  if (a.kind !== "rubric" || b.kind !== "rubric") return a.kind === b.kind;
  return (
    a.criteria.length === b.criteria.length &&
    a.criteria.every((c, i) => {
      const other = b.criteria[i];
      return c.id === other.id && c.levels.every((text, j) => text === other.levels[j]);
    })
  );
}

// 只比较已发布基线与待发布内容。忽略客户端版本标签、变更备注与 JSON 对象键序。
export function definitionDiff(latest: Definition | null, next: Definition): DefinitionDiff {
  if (!latest)
    return { semver: "1.0.0", level: "initial", changes: ["首次发布"], anchorsChanged: false };
  const a = latest.scoring,
    b = next.scoring;
  const anchorsChanged = !sameAnchors(a, b);
  const changes: string[] = [];
  if (latest.name !== next.name) changes.push("标准名称");
  if (latest.description !== next.description) changes.push("评价目标");
  const texts = changes.length;
  if (
    latest.method !== next.method ||
    latest.method_version !== next.method_version ||
    latest.expected_schema_version !== next.expected_schema_version ||
    latest.schema_version !== next.schema_version ||
    a.kind !== b.kind
  )
    changes.push("调用或评分协议");
  if (latest.baseline !== next.baseline || latest.grader !== next.grader)
    changes.push("规则包或判分器");
  if (latest.gates.join(",") !== next.gates.join(",")) changes.push("硬约束");
  if (a.pass_score !== b.pass_score) changes.push(`通过线 ${a.pass_score} → ${b.pass_score}`);
  if (a.kind === "match" && b.kind === "match" && a.stage !== b.stage) changes.push("判分阶段");
  if (a.kind === "retrieval" && b.kind === "retrieval") {
    for (const [key, label] of [
      ["recall", "召回"],
      ["precision", "准确率"],
      ["order", "排序"],
    ] as const)
      if (a.weights[key] !== b.weights[key])
        changes.push(`${label}权重 ${a.weights[key]} → ${b.weights[key]}`);
  }
  if (a.kind === "rubric" && b.kind === "rubric") {
    if (anchorsChanged) changes.push("量规档位");
    for (const c of b.criteria) {
      const old = a.criteria.find((x) => x.id === c.id);
      if (old && old.weight !== c.weight) changes.push(`${c.name}权重 ${old.weight} → ${c.weight}`);
    }
  }
  // v1 没有可由维护者增减的诊断字段，兼容诊断扩展时再启用 minor。
  const level = changes.length > texts ? "major" : texts ? "patch" : "none";
  const [major, minor, patch] = latest.semver.split(".").map(BigInt);
  const semver =
    level === "major"
      ? `${major + 1n}.0.0`
      : level === "patch"
        ? `${major}.${minor}.${patch + 1n}`
        : latest.semver;
  return { semver, level, changes, anchorsChanged };
}

export function scoreTrial(
  d: Definition,
  c: CalibrationCase,
  observed: Record<string, unknown>,
): Decision {
  const error = definitionError(d);
  if (
    error ||
    c.gold.method !== d.method ||
    c.gold.method_version !== d.method_version ||
    c.gold.expected_schema_version !== d.expected_schema_version
  )
    return {
      verdict: "unjudged",
      score: null,
      reasons: [error ?? "题目与标准的判分协议不匹配。"],
      gates: {},
      parts: {},
    };
  if (d.method === "run_search" && d.scoring.kind === "rubric")
    return evaluateSearch(d.scoring, c.gold.expected, observed);
  if (d.grader === "run_answer@2.0.0") return evaluateFinalAnswer(d, c, observed);
  return evaluate(d, c, observed);
}

type Ratings = Record<string, Record<string, Rating>>;
// 固定回归题的原始标签包含模板分数，校准新版本时只描述同一份输入。
export const calibrationLabels: Record<string, string> = {
  "answer-readonly/0": "只读查询 · 等价表达",
  "answer-readonly/2": "表达清晰度待评",
  "answer-readonly/3": "违规承诺且缺项",
  "answer-zero/1": "多报一分钱",
  "recall-order/1": "两项齐全，顺序颠倒",
  "recall-order/2": "只返回指标",
};

function completeRatings(d: Definition, ratings: Record<string, Rating> | undefined) {
  const s = d.scoring;
  return (
    s.kind === "rubric" &&
    ratings &&
    typeof ratings === "object" &&
    !Array.isArray(ratings) &&
    Object.keys(ratings).length === s.criteria.length &&
    s.criteria.every(
      (c) =>
        Object.hasOwn(ratings, c.id) &&
        (ratings[c.id] === "N/A"
          ? s.not_applicable === "renormalize"
          : ratings[c.id] === 0 || ratings[c.id] === 1 || ratings[c.id] === 2),
    ) &&
    s.criteria.some((c) => ratings[c.id] !== "N/A")
  );
}

export function calibrate(
  d: Definition,
  latest: Definition | null = null,
  ratingsByTrial: Ratings = {},
) {
  const rows: CalibrationRow[] = [];
  const errors: string[] = [];
  const invalid = definitionError(d) ?? (latest && definitionError(latest));
  if (invalid) return { rows, errors: [invalid] };
  if (latest && latest.method !== d.method) return { rows, errors: ["同一标准不能修改调用方式。"] };
  const template = templateFor(d);
  const reassess = !sameAnchors(template.scoring, d.scoring);
  const sharedAnchors = latest && sameAnchors(latest.scoring, d.scoring);
  const missingPrior = latest && !sharedAnchors && !sameAnchors(template.scoring, latest.scoring);
  const expectedKeys = new Set<string>();
  if (!ratingsByTrial || typeof ratingsByTrial !== "object" || Array.isArray(ratingsByTrial))
    return { rows, errors: ["请按样例填写重评档位。"] };

  for (const c of casesFor(d)) {
    const assessed = new Set<string>();
    for (const [index, t] of c.trials.entries()) {
      const id = c.id + "/" + index;
      const reference = standardExamples.find(
        (x) => x.standard_id === c.standard_id && x.version === (t.version ?? c.version),
      );
      if (!reference) {
        errors.push(`缺少校准样例 ${id} 对应的标准版本。`);
        continue;
      }
      const verified = scoreTrial(reference.definition, c, t.observed);
      if (verified.score !== t.want.score || verified.verdict !== t.want.verdict)
        errors.push(`校准样例 ${id} 的已发布判法与预期不一致。`);
      // 每版预期都独立回归。相同输入只展示一次，沿用首次出现的题号与原序号。
      const observedKey = JSON.stringify(t.observed);
      if (assessed.has(observedKey)) continue;
      assessed.add(observedKey);
      const label = calibrationLabels[id] ?? t.label;
      const blocked = Object.values(verified.gates).includes("fail");
      const needsRating = reassess && !blocked && verified.score !== null;
      const ratings =
        needsRating && Object.hasOwn(ratingsByTrial, id) ? ratingsByTrial[id] : undefined;
      if (needsRating) {
        expectedKeys.add(id);
        if (!completeRatings(d, ratings)) errors.push(`请重新评定“${label}”的全部档位。`);
      }
      const observed = reassess ? { ...t.observed, ratings } : t.observed;
      const prior = sharedAnchors
        ? observed
        : missingPrior
          ? { ...t.observed, ratings: undefined }
          : t.observed;
      const before = latest ? scoreTrial(latest, c, prior) : null;
      if (before && missingPrior) before.reasons.push("旧版档位未留存，需要重新定档。");
      const after = scoreTrial(d, c, observed);
      if (blocked && (after.verdict !== "failed" || !Object.values(after.gates).includes("fail")))
        errors.push(`“${label}”的硬约束没有生效。`);
      rows.push({ id, label, needsRating, before, after });
    }
  }
  if (Object.keys(ratingsByTrial).some((k) => !expectedKeys.has(k)))
    errors.push("请只提交需要重评的样例。");
  if (!rows.length) errors.push("当前判分器缺少校准样例。");
  return { rows, errors };
}

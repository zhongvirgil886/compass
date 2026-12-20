import { deepEqual, readJsonPointer } from "./evalops-json-pointer";

export type GenericOperator =
  "eq" | "neq" | "exists" | "contains" | "set_equal" | "numeric_tolerance" | "ordered_subset";

export type OutputField = { id: string; path: string };
export type ComparisonRule = {
  field: string;
  operator: GenericOperator;
  absolute_tolerance?: number;
  relative_tolerance?: number;
  weight?: number;
};
export type GenericCheck = {
  field: string;
  path: string | null;
  operator: GenericOperator;
  status: "pass" | "fail" | "unknown";
  expected?: unknown;
  actual?: unknown;
  reason?: string;
};
export type GenericGrade = {
  verdict: "passed" | "failed" | "unjudged";
  score: number | null;
  checks: GenericCheck[];
  reasons: string[];
};

function contains(actual: unknown, expected: unknown) {
  if (typeof actual === "string" && typeof expected === "string") return actual.includes(expected);
  return Array.isArray(actual) && actual.some((item) => deepEqual(item, expected));
}

function setEqual(actual: unknown, expected: unknown) {
  if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length)
    return false;
  const remaining = [...actual];
  return expected.every((item) => {
    const index = remaining.findIndex((candidate) => deepEqual(candidate, item));
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

function orderedSubset(actual: unknown, expected: unknown) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
  let cursor = 0;
  for (const item of actual) {
    if (cursor < expected.length && deepEqual(item, expected[cursor])) cursor += 1;
  }
  return cursor === expected.length;
}

function numericTolerance(actual: unknown, expected: unknown, rule: ComparisonRule) {
  if (typeof actual !== "number" || !Number.isFinite(actual)) return false;
  if (typeof expected !== "number" || !Number.isFinite(expected)) return false;
  const absolute = Math.abs(actual - expected);
  const absoluteLimit = rule.absolute_tolerance ?? 0;
  const relativeLimit = rule.relative_tolerance ?? 0;
  const relative = Math.abs(expected) === 0 ? absolute : absolute / Math.abs(expected);
  return absolute <= absoluteLimit || relative <= relativeLimit;
}

function evaluateValue(
  operator: GenericOperator,
  actual: unknown,
  expected: unknown,
  rule: ComparisonRule,
) {
  switch (operator) {
    case "eq":
      return deepEqual(actual, expected);
    case "neq":
      return !deepEqual(actual, expected);
    case "contains":
      return contains(actual, expected);
    case "set_equal":
      return setEqual(actual, expected);
    case "numeric_tolerance":
      return numericTolerance(actual, expected, rule);
    case "ordered_subset":
      return orderedSubset(actual, expected);
    case "exists":
      return true;
  }
}

function resolveField(field: string, fields: OutputField[]) {
  return fields.find((item) => item.id === field)?.path ?? (field.startsWith("/") ? field : null);
}

export function compareRule(
  rule: ComparisonRule,
  expectedOutput: unknown,
  actualOutput: unknown,
  fields: OutputField[] = [],
): GenericCheck {
  const path = resolveField(rule.field, fields);
  if (!path)
    return {
      field: rule.field,
      path: null,
      operator: rule.operator,
      status: "unknown",
      reason: "字段定义中不存在该字段。",
    };
  const expected = readJsonPointer(expectedOutput, path);
  const actual = readJsonPointer(actualOutput, path);
  if (rule.operator === "exists")
    return {
      field: rule.field,
      path,
      operator: rule.operator,
      status: actual.found ? "pass" : "fail",
      actual: actual.value,
      reason: actual.found ? undefined : "实际输出缺少该字段。",
    };
  if (!expected.found)
    return {
      field: rule.field,
      path,
      operator: rule.operator,
      status: "unknown",
      reason: "金标准输出缺少该字段。",
    };
  if (!actual.found)
    return {
      field: rule.field,
      path,
      operator: rule.operator,
      status: "fail",
      expected: expected.value,
      reason: "实际输出缺少该字段。",
    };
  const passed = evaluateValue(rule.operator, actual.value, expected.value, rule);
  return {
    field: rule.field,
    path,
    operator: rule.operator,
    status: passed ? "pass" : "fail",
    expected: expected.value,
    actual: actual.value,
    reason: passed ? undefined : "实际值与金标准不匹配。",
  };
}

function rounded(value: number) {
  return Math.round(value * 100) / 100;
}

export function gradeGenericOutput(input: {
  expectedOutput: unknown;
  actualOutput: unknown;
  fields?: OutputField[];
  rules: ComparisonRule[];
  passScore?: number;
  hardFailure?: boolean;
}): GenericGrade {
  if (!Array.isArray(input.rules) || input.rules.length === 0)
    return {
      verdict: "unjudged",
      score: null,
      checks: [],
      reasons: ["缺少通用比较规则。"],
    };
  const checks = input.rules.map((rule) =>
    compareRule(rule, input.expectedOutput, input.actualOutput, input.fields ?? []),
  );
  const unknown = checks.some((check) => check.status === "unknown");
  const failed = checks.some((check) => check.status === "fail");
  const totalWeight = input.rules.reduce((sum, rule) => sum + (rule.weight ?? 1), 0);
  const passedWeight = input.rules.reduce(
    (sum, rule, index) => sum + (checks[index].status === "pass" ? (rule.weight ?? 1) : 0),
    0,
  );
  const score = unknown ? null : rounded((passedWeight / totalWeight) * 100);
  const passScore = input.passScore ?? 100;
  const reasons = checks
    .filter((check) => check.status !== "pass")
    .map((check) => `${check.field}：${check.reason ?? "未通过"}`);
  const verdict =
    input.hardFailure && failed
      ? "failed"
      : unknown
        ? "unjudged"
        : failed || score === null || score < passScore
          ? "failed"
          : "passed";
  return { verdict, score, checks, reasons };
}

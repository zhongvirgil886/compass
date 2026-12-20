import { createHash } from "node:crypto";
import {
  copyLegacyStandard,
  definitionError,
  scopeStandard,
  upgradeStandard,
  type Definition,
  type StandardV4,
} from "../../../../contracts/evalops-policy";
import type { OutputSchema, SetInvocation } from "../../../../contracts/evalops-output-schema";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";

export type MigrationIssue = {
  code: string;
  path: string;
  message: string;
};

export type V4GoldPayload = {
  method: string;
  method_version: number;
  expected_schema_version: 4;
  expected: {
    output: unknown;
    trajectory?: unknown[];
    state?: Record<string, unknown>;
    constraints?: unknown[];
  };
  evidenceRefs?: unknown[];
};

export type GoldConversion = {
  payload?: V4GoldPayload;
  issues: MigrationIssue[];
};

const processKeys = new Set(["output", "trajectory", "state", "constraints"]);
const idPattern = /^[a-z][a-z0-9_.-]{0,63}$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fieldId(key: string, fallback: number) {
  const id = key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .slice(0, 64);
  return idPattern.test(id) ? id : `field_${fallback + 1}`;
}

function fieldType(value: unknown): OutputSchema["fields"][number]["type"] {
  if (typeof value === "string") return "text";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "array";
  if (record(value)) return "object";
  return "json";
}

/**
 * Builds a conservative output contract for a legacy expected object. The
 * inferred contract is intentionally shallow so migration never invents a
 * business dictionary or a method-specific parser.
 */
export function inferOutputSchema(output: unknown): OutputSchema {
  if (!record(output)) {
    const root_type =
      typeof output === "string"
        ? "text"
        : typeof output === "number"
          ? "number"
          : typeof output === "boolean"
            ? "boolean"
            : Array.isArray(output)
              ? "array"
              : "json";
    return { schema_version: 1, root_type, fields: [] };
  }
  const fields = Object.entries(output).map(([key, value], index) => ({
    id: fieldId(key, index),
    path: `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
    label: key,
    type: fieldType(value),
    required: true,
  }));
  return { schema_version: 1, root_type: "object", fields };
}

function trajectoryFromLegacy(expected: Record<string, unknown>) {
  const result: unknown[] = Array.isArray(expected.trajectory)
    ? expected.trajectory.filter(
        (item) =>
          record(item) &&
          typeof item.kind === "string" &&
          ["required_action", "forbidden_action", "before"].includes(item.kind),
      )
    : [];
  const forbidden = expected.forbidden_actions;
  if (Array.isArray(forbidden))
    for (const action of forbidden)
      if (typeof action === "string" && action.trim())
        result.push({ kind: "forbidden_action", ref: action });
  return result.length ? result : undefined;
}

function constraintsFromLegacy(expected: Record<string, unknown>): unknown[] | undefined {
  if (!Array.isArray(expected.constraints)) return undefined;
  return expected.constraints.map((item, index) => {
    if (!record(item)) return item;
    if (typeof item.id === "string" && typeof item.type === "string") return item;
    return {
      id: fieldId(String(item.rule ?? `constraint_${index + 1}`), index),
      type: item.type === "soft" ? "soft" : "hard",
      severity: ["low", "medium", "high", "critical"].includes(String(item.severity))
        ? item.severity
        : "medium",
      expression: String(item.expression ?? item.condition ?? item.rule ?? "legacy constraint"),
    };
  });
}

export function toV4Gold(
  payload: Record<string, unknown>,
  _invocation?: SetInvocation,
): GoldConversion {
  void _invocation;
  if (
    payload.expected_schema_version === 4 &&
    record(payload.expected) &&
    Object.hasOwn(payload.expected, "output")
  )
    return { payload: structuredClone(payload) as V4GoldPayload, issues: [] };

  const issues: MigrationIssue[] = [];
  const expected = record(payload.expected) ? structuredClone(payload.expected) : {};
  if (Object.hasOwn(expected, "checks"))
    issues.push({
      code: "checks_requires_review",
      path: "/expected/checks",
      message: "旧 checks 同时包含题目预期和评分语义，需要人工拆分。",
    });
  const output = Object.hasOwn(expected, "output")
    ? expected.output
    : Object.fromEntries(Object.entries(expected).filter(([key]) => !processKeys.has(key)));
  const next: V4GoldPayload = {
    method: typeof payload.method === "string" ? payload.method : "manual",
    method_version:
      Number.isInteger(payload.method_version) && Number(payload.method_version) > 0
        ? Number(payload.method_version)
        : 1,
    expected_schema_version: 4,
    expected: { output },
  };
  const trajectory = trajectoryFromLegacy(expected);
  if (trajectory) next.expected.trajectory = trajectory;
  if (record(expected.state)) next.expected.state = expected.state;
  const constraints = constraintsFromLegacy(expected);
  if (constraints) next.expected.constraints = constraints;
  if (Array.isArray(payload.evidenceRefs)) next.evidenceRefs = payload.evidenceRefs;
  return { payload: next, issues };
}

export function toV4Standard(definition: Definition, methods: string[]): StandardV4 {
  let result: StandardV4;
  switch (definition.schema_version) {
    case 1:
      result = copyLegacyStandard(definition);
      break;
    case 2:
      result = scopeStandard(definition, methods as never);
      break;
    case 3:
      result = upgradeStandard(definition);
      break;
    case 4:
      result = structuredClone(definition) as StandardV4;
      break;
    default:
      throw new Error("Unknown evaluation standard schema version");
  }
  if (methods.length) result.applicable_methods = [...new Set(methods)] as StandardMethod[];
  const issue = definitionError(result);
  if (issue) throw new Error(issue);
  return result;
}

export function migrationFingerprint(value: unknown) {
  const json = JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
  return createHash("sha256").update(json).digest("hex");
}

import Ajv2020 from "ajv/dist/2020.js";
import schema from "./evalops-expectations.schema.json";
import { validateExtension } from "./evalops-checks";
import type { Fields } from "./evalops-sets";

export type RequiredTool = {
  name: string;
  status: "succeeded" | "called";
  arguments?: Record<string, string | number | boolean>;
  min_calls?: number;
};
type Comparison = { field: string; operator: "eq"; value: number };
export type GoldExtensions = {
  trajectory?: {
    required_tools?: RequiredTool[];
    forbidden_tools?: string[];
    ordering?: [string, string][];
  };
  state?: {
    preconditions?: Comparison[];
    postconditions: (Comparison | { field: string; operator: "unchanged"; value?: never })[];
  };
  constraints?: { rule: "tool_budget"; limit: number }[];
};

export const approvedProbes = schema.$defs.probes.items.enum;
export const stateFields = schema.$defs.field.enum;
export const toolOperations: Record<string, string[]> = Object.fromEntries(
  schema.properties.trajectory.properties.required_tools.items.oneOf.map(({ properties }) => [
    properties.name.const,
    properties.arguments.properties.op.enum,
  ]),
);

const ajv = new Ajv2020({ strict: true, ownProperties: true });
const valid = ajv.compile<GoldExtensions>(schema);
const probes = ajv.compile<string[]>(schema.$defs.probes);
export function supportsExpectations(method: string) {
  return method === "run_answer" || method === "run_search";
}
export function hasExpectations(expected: Fields) {
  return ["trajectory", "state", "constraints", "expected_action"].some(
    (key) => expected[key] !== undefined,
  );
}

// The editor, import and confirmation share this semantic check. The surrounding
// payload and method-specific answer are validated by the versioned gold Schema.
export function expectationIssue(
  method: string,
  expected: Fields,
  environment?: Fields,
): string | undefined {
  if (Object.hasOwn(expected, "checks")) return "请移除旧版检查规则，按本题的具体预期重新填写。";
  if (!hasExpectations(expected)) return;
  if (!supportsExpectations(method)) return "仅端到端回答和检索任务支持工具与环境预期。";
  if (
    Object.hasOwn(expected, "expected_action") &&
    !validateExtension(method, { expected_action: expected.expected_action })
  )
    return "请核对首个业务动作。仅先澄清时可指定澄清项和澄清前禁止动作。";
  const ext = {
    trajectory: expected.trajectory,
    state: expected.state,
    constraints: expected.constraints,
  };
  if (!valid(ext)) {
    const path = valid.errors?.[0]?.instancePath ?? "";
    if (path.startsWith("/state")) return "请选择状态字段并填写非负整数，至少保留一项执行后预期。";
    if (path.startsWith("/constraints")) return "工具调用上限须为正整数。";
    return "请核对工具名、调用次数、参数与顺序，移除空白项。";
  }
  const { trajectory, state, constraints } = ext;
  const required = trajectory?.required_tools ?? [];
  const dependencies = new Map<string, Set<string>>();
  let minimum = 0;
  for (const tool of required) {
    if (dependencies.has(tool.name) || trajectory?.forbidden_tools?.includes(tool.name))
      return "必调工具须唯一，且与禁止工具互斥。";
    dependencies.set(tool.name, new Set());
    minimum += tool.min_calls ?? 1;
  }
  const budget = constraints?.[0]?.limit;
  const available =
    typeof environment?.tool_budget === "number" ? environment.tool_budget : Infinity;
  if (minimum > Math.min(available, budget ?? Infinity)) return "必调次数之和超过工具调用上限。";
  if (budget !== undefined && budget > available) return "本题的调用上限超过固定环境的工具预算。";
  for (const [before, after] of trajectory?.ordering ?? []) {
    if (!dependencies.has(before) || !dependencies.has(after))
      return "调用顺序只能引用已声明的必调工具。";
    dependencies.get(after)!.add(before);
  }
  while (dependencies.size) {
    const ready = [...dependencies].find(([, prior]) => prior.size === 0);
    if (!ready) return "调用顺序存在循环，请调整先后关系。";
    dependencies.delete(ready[0]);
    for (const prior of dependencies.values()) prior.delete(ready[0]);
  }
  if (state) {
    for (const conditions of [state.preconditions ?? [], state.postconditions]) {
      if (new Set(conditions.map((c) => c.field)).size !== conditions.length)
        return "同一时点的每个状态字段只需填写一次。";
    }
    if (environment) {
      const resources = environment.state_probes;
      if (
        !probes(resources) ||
        [...(state.preconditions ?? []), ...state.postconditions].some(
          ({ field }) => !resources.includes(field.split(".")[0]),
        )
      )
        return "请先在回放输入中开启对应的状态采集，再设置状态预期。";
    }
  }
}

export function validateExpectations(method: string, expected: Fields): boolean {
  return expectationIssue(method, expected) === undefined;
}

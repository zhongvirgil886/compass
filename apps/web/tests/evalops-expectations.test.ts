import { expect, it, vi } from "vitest";
import { executionDetails, goldPreview } from "@/contracts/evalops-gold-display";
import {
  expectationIssue,
  validateExpectations,
  type GoldExtensions,
} from "@/contracts/evalops-expectations";
import {
  currentGold,
  parsePackage,
  plannedInput,
  validateGold,
  type OfflinePackage,
} from "@/server/modules/evalops/sets/import-validation";
import { fromTemplate, validDefinition, calibrate } from "@/contracts/evalops-policy";
import current from "./fixtures/evalops-current.json";
import offline from "./fixtures/offline-validation.json";

vi.mock("server-only", () => ({}));

const ext: GoldExtensions = {
  trajectory: {
    required_tools: [
      { name: "database_query", status: "succeeded", arguments: { op: "query" } },
      { name: "todo_write", status: "called", min_calls: 2 },
    ],
    ordering: [["database_query", "todo_write"]],
  },
  state: {
    preconditions: [{ field: "todo_plan.count", operator: "eq", value: 0 }],
    postconditions: [
      { field: "todo_plan.count", operator: "eq", value: 1 },
      { field: "todo_plan.verified_count", operator: "unchanged" },
    ],
  },
  constraints: [{ rule: "tool_budget", limit: 4 }],
};
const answer = {
  answer_type: "plain",
  required_points: ["说明收入变化"],
  accepted_variants: [],
  clarify_slots: [],
  forbidden_claims: [],
};
const gold = {
  method: "run_answer",
  method_version: 1,
  expected_schema_version: 4,
  expected: { output: answer },
};

it("keeps answer and evidence payloads separate from grading decisions", () => {
  expect(validateGold(gold)).toBe(true);
  expect(validateGold({ ...gold, expected: { output: answer } })).toBe(true);
  expect(
    validateGold({
      ...gold,
      expected: { output: { ...answer, expected_action: { first_business_action: "deny" } } },
    }),
  ).toBe(true);
  expect(
    validateGold({
      ...gold,
      expected: {
        output: { ...answer, trajectory: [{ kind: "forbidden_action", ref: "todo_write" }] },
      },
    }),
  ).toBe(true);
  expect(validateGold({ ...gold, expected_schema_version: 1 })).toBe(false);
  expect(validateGold({ ...gold, expected_schema_version: 2 })).toBe(false);
  expect(validateGold({ ...gold, expected: { ...ext } })).toBe(false);
  expect(validateGold({ ...gold, expected: { ...gold.expected, checks: [] } })).toBe(false);
  expect(
    validateGold({
      ...gold,
      expected: {
        output: { ...answer, expected_action: { first_business_action: "query" } },
      },
    }),
  ).toBe(true);
  expect(
    validateGold({
      ...gold,
      expected: {
        output: {
          ...answer,
          expected_action: { first_business_action: "query", required_slots: ["时间"] },
        },
      },
    }),
  ).toBe(true);
  expect(validateExpectations("search_memory", ext)).toBe(false);
  expect(validateExpectations("route_intent", ext)).toBe(false);
  expect(() => parsePackage(JSON.stringify(offline))).toThrow();
  const legacy = {
    ...gold,
    expected_schema_version: 3,
    expected: { output: answer },
  };
  expect(validateGold(legacy)).toBe(false);
  expect(() => currentGold(legacy)).toThrow();
  expect(validateGold({ ...legacy, expected_schema_version: 3 })).toBe(false);
});

it("shows concrete expectations and keeps zero-valued state checks in the review", () => {
  expect(goldPreview(gold.expected)).toBe("plain；说明收入变化");
  expect(executionDetails(ext)).toEqual([
    { label: "必调工具", text: "查询数据（database_query） · 执行查询（query） · 至少成功 1 次" },
    { label: "必调工具", text: "更新任务计划（todo_write） · 至少调用 2 次" },
    { label: "先后关系", text: "查询数据 → 更新任务计划" },
    { label: "执行前", text: "任务总数等于 0" },
    { label: "执行后", text: "任务总数等于 1" },
    { label: "执行后", text: "已核验任务数保持不变" },
    { label: "工具预算", text: "累计调用不超过 4 次" },
  ]);
});

it("rejects missing observations, unknown resources and impossible rule combinations", () => {
  expect(expectationIssue("run_answer", ext, {})).toMatch(/状态采集/);
  expect(
    expectationIssue("run_answer", ext, { state_probes: ["todo_plan"], tool_budget: 3 }),
  ).toMatch(/预算/);
  expect(expectationIssue("run_answer", ext, { state_probes: ["todo_plan"] })).toBeUndefined();
  for (const trajectory of [
    {},
    {
      required_tools: [
        { name: "database_query", status: "succeeded", arguments: { sql: "select 1" } },
      ],
    },
    {
      required_tools: [
        { name: "database_query", status: "succeeded", arguments: { op: "replace" } },
      ],
    },
    { required_tools: [{ name: "database_query", status: "succeeded", role: "gate" }] },
    { required_tools: [{ name: "todo_write", status: "called", min_calls: 0 }] },
    { ordering: [["database_query", "todo_write"]] },
    { ...ext.trajectory, forbidden_tools: ["database_query"] },
    {
      ...ext.trajectory,
      ordering: [
        ["database_query", "todo_write"],
        ["todo_write", "database_query"],
      ],
    },
    {
      ...ext.trajectory,
      required_tools: [...ext.trajectory!.required_tools!, ...ext.trajectory!.required_tools!],
    },
  ])
    expect(validateExpectations("run_search", { trajectory })).toBe(false);
  for (const state of [
    { postconditions: [] },
    { postconditions: [{ field: "todo_plan.version", operator: "eq" }] },
    { postconditions: [{ field: "todo_plan.version", operator: "unchanged", value: 3 }] },
    { postconditions: [{ field: "todo_plan.version", operator: "eq", value: -1 }] },
    { postconditions: [{ field: "todo_plan.title", operator: "eq", value: 0 }] },
    {
      postconditions: [
        { field: "todo_plan.count", operator: "eq", value: 1 },
        { field: "todo_plan.count", operator: "unchanged" },
      ],
    },
    { postconditions: [{ field: "order.status", operator: "eq", value: 1 }] },
  ])
    expect(validateExpectations("run_answer", { state })).toBe(false);
  for (const constraints of [
    [],
    [{ rule: "tool_budget", limit: 0 }],
    [{ rule: "tool_budget", limit: 2 }],
    [{ rule: "tool_budget", limit: 4, role: "score" }],
  ])
    expect(validateExpectations("run_search", { ...ext, constraints })).toBe(false);
});

it("checks v3 package, input and state requirements for both supported methods", () => {
  const pkg: OfflinePackage = parsePackage(
    JSON.stringify({
      ...offline,
      members: offline.members.map((member) =>
        member.proposal
          ? {
              ...member,
              proposal: {
                ...member.proposal,
                payload: {
                  ...member.proposal.payload,
                  expected_schema_version: 4,
                  expected: { output: member.proposal.payload.expected },
                },
              },
            }
          : member,
      ),
    }),
  );
  pkg.schema_version = 3;
  for (const member of pkg.members) {
    const payload = member.proposal!.payload;
    expect(validateGold(payload)).toBe(true);
  }
  expect(parsePackage(JSON.stringify(pkg))).toEqual(pkg);
  const unapproved = {
    ...pkg.members[1],
    environment: { ...pkg.members[1].environment, state_probes: ["order"] },
  };
  expect(plannedInput(pkg.sets[1], unapproved).reason).toContain("state_probes");
  const unsupported = {
    ...pkg.members[0],
    environment: { ...pkg.members[0].environment, state_probes: ["todo_plan"] },
  };
  expect(plannedInput(pkg.sets[0], unsupported).reason).toContain("state_probes");
  expect(() => parsePackage(JSON.stringify({ ...pkg, schema_version: 2 }))).toThrow();
  delete pkg.members[1].environment.state_probes;
  expect(parsePackage(JSON.stringify(pkg))).toEqual(pkg);
});

it("keeps every example on the current gold and standard definitions", () => {
  expect(current.templates).toHaveLength(4);
  for (const d of current.templates) {
    if (!validDefinition(d) || d.schema_version !== 4) throw Error("Invalid current template");
    expect(d).toEqual(fromTemplate(d.applicable_methods[0]));
    expect(calibrate(d).errors).toEqual([]);
  }
  const examples = [
    ...current.samples.map((s) => s.gold),
    {
      method: "manual",
      method_version: 1,
      expected_schema_version: 4,
      expected: { output: { required_points: ["核对口径"] } },
    },
  ];
  expect(new Set(examples.map((x) => x.method))).toEqual(
    new Set(["manual", "route_intent", "search_memory", "run_search", "run_answer"]),
  );
  for (const sample of examples) {
    expect(sample.expected_schema_version).toBe(4);
    expect(currentGold(sample)).toEqual(sample);
    const source = { ...sample, expected_schema_version: 1 };
    expect(() => currentGold(source)).toThrow();
    if (!["run_search", "run_answer"].includes(sample.method)) {
      expect(validateGold({ ...sample, expected: { ...sample.expected, ...ext } })).toBe(false);
    }
  }
});

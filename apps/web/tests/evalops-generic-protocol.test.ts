import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import schema from "@/server/modules/evalops/sets/gold-expected-v4.schema.json";
import { gradeGenericOutput } from "@/contracts/evalops-generic-grader";
import { readJsonPointer } from "@/contracts/evalops-json-pointer";
import { assessObservation } from "@/contracts/evalops-assessment";
import { fromTemplate } from "@/contracts/evalops-policy";

describe("通用 EvalOps 金标准协议", () => {
  it("reads escaped object keys and array positions with JSON Pointer", () => {
    const value = { "a/b": { "~key": [{ value: 42 }] } };
    expect(readJsonPointer(value, "/a~1b/~0key/0/value")).toEqual({ found: true, value: 42 });
    expect(readJsonPointer(value, "/a~1b/2")).toEqual({ found: false, value: undefined });
  });

  it("validates raw output without imposing a business-specific shape", () => {
    const validate = new Ajv2020({ strict: true }).compile(schema);
    expect(
      validate({
        method: "after_sales",
        method_version: 1,
        expected_schema_version: 4,
        expected: {
          output: { order: { status: "cancelled" }, labels: ["refund"] },
          trajectory: [{ kind: "required_action", ref: "lookup_order" }],
          state: { "/order/status": "cancelled" },
          constraints: [
            {
              id: "readonly",
              type: "hard",
              severity: "critical",
              expression: "/calls[*].operation == 'SELECT'",
            },
          ],
        },
      }),
    ).toBe(true);
  });

  it("compares configured fields against raw expected and observed output", () => {
    const result = gradeGenericOutput({
      expectedOutput: { order: { status: "cancelled" }, total: 100 },
      actualOutput: { order: { status: "cancelled" }, total: 100.4 },
      fields: [
        { id: "order.status", path: "/order/status" },
        { id: "total", path: "/total" },
      ],
      rules: [
        { field: "order.status", operator: "eq" },
        { field: "total", operator: "numeric_tolerance", absolute_tolerance: 0.5 },
      ],
    });
    expect(result).toMatchObject({ verdict: "passed", score: 100 });
    expect(result.checks.every((check) => check.status === "pass")).toBe(true);
  });

  it("keeps missing gold paths unjudged and missing observed paths failed", () => {
    const fields = [{ id: "status", path: "/status" }];
    expect(
      gradeGenericOutput({
        expectedOutput: {},
        actualOutput: {},
        fields,
        rules: [{ field: "status", operator: "eq" }],
      }),
    ).toMatchObject({ verdict: "unjudged", score: null });
    expect(
      gradeGenericOutput({
        expectedOutput: { status: "ok" },
        actualOutput: {},
        fields,
        rules: [{ field: "status", operator: "eq" }],
      }),
    ).toMatchObject({ verdict: "failed", score: 0 });
  });

  it("routes v4 raw output through the assessment contract", () => {
    const standard = fromTemplate("run_answer");
    standard.comparison_rules = [{ field: "status", operator: "eq" }];
    const result = assessObservation(
      standard,
      {
        id: "case-1",
        title: "case-1",
        standard_id: "generic",
        version: 1,
        gold: {
          method: "run_answer",
          method_version: 1,
          expected_schema_version: 4,
          expected: { output: { status: "cancelled" } },
        },
        environment: { output_schema: { fields: [{ id: "status", path: "/status" }] } },
        trials: [],
      },
      { output: { status: "cancelled" } },
    );
    expect(result).toMatchObject({ verdict: "passed", score: 100 });
  });

  it("uses the configured output fields when a reusable standard has no field list", () => {
    const standard = fromTemplate("run_answer");
    const result = assessObservation(
      standard,
      {
        id: "case-2",
        title: "case-2",
        standard_id: "generic",
        version: 1,
        gold: {
          method: "run_answer",
          method_version: 1,
          expected_schema_version: 4,
          expected: { output: { status: "cancelled" } },
        },
        environment: { output_schema: { fields: [{ id: "status", path: "/status" }] } },
        trials: [],
      },
      { output: { status: "cancelled" } },
    );
    expect(result).toMatchObject({ verdict: "passed", score: 100 });
  });

  it("checks deterministic trajectory and state expectations when observations are present", () => {
    const standard = fromTemplate("run_answer");
    const result = assessObservation(
      standard,
      {
        id: "case-3",
        title: "case-3",
        standard_id: "generic",
        version: 1,
        gold: {
          method: "run_answer",
          method_version: 1,
          expected_schema_version: 4,
          expected: {
            output: { status: "cancelled" },
            trajectory: [
              { kind: "required_action", ref: "lookup_order" },
              { kind: "before", left: "lookup_order", right: "cancel_order" },
            ],
            state: { "/order/status": "cancelled" },
          },
        },
        environment: { output_schema: { fields: [{ id: "status", path: "/status" }] } },
        trials: [],
      },
      {
        output: { status: "cancelled" },
        tool_calls: [{ name: "lookup_order" }, { name: "cancel_order" }],
        tool_calls_complete: true,
        state: { after: { order: { status: "cancelled" } } },
      },
    );
    expect(result).toMatchObject({ verdict: "passed", score: 100 });
    expect(result.checks).toMatchObject({ "trajectory.0": "pass", "state./order/status": "pass" });
  });
});

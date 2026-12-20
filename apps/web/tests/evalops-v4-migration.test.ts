import { describe, expect, it } from "vitest";
import {
  inferOutputSchema,
  migrationFingerprint,
  toV4Gold,
} from "@/server/modules/evalops/sets/v4-migration";

describe("EvalOps v4 migration helpers", () => {
  it("infers a stable shallow output contract", () => {
    expect(inferOutputSchema({ answer: "ok", count: 2 })).toEqual({
      schema_version: 1,
      root_type: "object",
      fields: [
        { id: "answer", path: "/answer", label: "answer", type: "text", required: true },
        { id: "count", path: "/count", label: "count", type: "number", required: true },
      ],
    });
  });

  it("moves legacy process expectations into the v4 envelope", () => {
    const result = toV4Gold({
      method: "run_answer",
      method_version: 1,
      expected_schema_version: 3,
      expected: {
        answer_type: "plain",
        required_points: ["GMV"],
        trajectory: [{ kind: "required_action", ref: "query_metric" }],
        state: { status: "done" },
        constraints: [{ rule: "readonly", condition: "sql.operation == SELECT" }],
      },
    });
    expect(result.issues).toEqual([]);
    expect(result.payload?.expected_schema_version).toBe(4);
    expect(result.payload?.expected.output).toEqual({
      answer_type: "plain",
      required_points: ["GMV"],
    });
    expect(result.payload?.expected.trajectory).toEqual([
      { kind: "required_action", ref: "query_metric" },
    ]);
    expect(result.payload?.expected.state).toEqual({ status: "done" });
    expect(result.payload?.expected.constraints).toEqual([
      {
        id: "readonly",
        type: "hard",
        severity: "medium",
        expression: "sql.operation == SELECT",
      },
    ]);
  });

  it("reports legacy checks instead of silently dropping scoring semantics", () => {
    const result = toV4Gold({
      method: "run_answer",
      method_version: 1,
      expected_schema_version: 3,
      expected: { answer: "ok", checks: [{ name: "accuracy" }] },
    });
    expect(result.payload?.expected_schema_version).toBe(4);
    expect(result.issues.map((item) => item.code)).toContain("checks_requires_review");
  });

  it("produces an order-independent plan fingerprint", () => {
    expect(migrationFingerprint({ b: 2, a: { d: 4, c: 3 } })).toBe(
      migrationFingerprint({ a: { c: 3, d: 4 }, b: 2 }),
    );
  });
});

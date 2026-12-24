import { describe, expect, it } from "vitest";
import { assessObservation } from "@/contracts/evalops-assessment";
import {
  compatible,
  fromTemplate,
  isV4Definition,
  type Definition,
} from "@/contracts/evalops-policy";

describe("EvalOps v4 运行时协议", () => {
  it("拒绝旧版评估标准进入 canonical binding", () => {
    const legacy = {
      ...fromTemplate("run_answer"),
      schema_version: 3 as const,
    } as unknown as Definition;
    expect(isV4Definition(legacy)).toBe(false);
    expect(
      compatible(
        { method: "run_answer", version: 1 },
        {
          method: "run_answer",
          method_version: 1,
          expected_schema_version: 3,
          expected: { answer_type: "plain" },
        },
        legacy,
      ),
    ).toBe(false);
  });

  it("拒绝旧版金标准进入 v4 判分器", () => {
    const standard = fromTemplate("run_answer");
    const result = assessObservation(
      standard,
      {
        id: "legacy-case",
        title: "legacy-case",
        standard_id: "legacy",
        version: 1,
        gold: {
          method: "run_answer",
          method_version: 1,
          expected_schema_version: 3,
          expected: { answer_type: "plain" },
        },
        environment: {},
        trials: [],
      },
      { output: "legacy" },
    );
    expect(result).toMatchObject({ verdict: "unjudged", validity: "invalid", score: null });
  });
});

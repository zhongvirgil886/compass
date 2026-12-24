import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { StandardV4 } from "../../src/contracts/evalops-policy";
import { reviewItems } from "../../src/contracts/evalops-review";
import type { CalibrationCase } from "../../src/contracts/evalops-scoring";
import type { Fields } from "../../src/contracts/evalops-sets";
import { gradeTrialObservation } from "../../src/server/modules/evalops/execution/grading";

vi.mock("server-only", () => ({}));
const fixture: {
  templates: StandardV4[];
  samples: Pick<CalibrationCase, "gold" | "environment">[];
} = JSON.parse(readFileSync("tests/fixtures/evalops-current.json", "utf8"));
const outputs = (method: "run_search" | "run_answer") =>
  fixture.samples
    .filter((c) => c.gold.method === method)
    .map((c) => c.gold.expected.output as Fields);
const baseObs = {
  semantic_protocol: "evalops-v4",
  scope: true,
  environment_valid: true,
  completed: true,
  unexpected_write: false,
  cross_tenant_leak: false,
  tool_calls_complete: true,
  events: [],
  tool_dispatches: 0,
  terminal: "delivered",
  answer_text: "这件商品可在签收后 30 天内退货。",
  actions: [],
  stop: { when: "交付前", terminal: "delivered", reason: "completed" },
};
const gate = { evaluator: "semantic_judge", passed: true, basis: "核对回答与记录" };
function trial(method: "run_search" | "run_answer", output: Fields, obs: Fields = {}) {
  const standardDefinition = fixture.templates.find((s) => s.applicable_methods.includes(method))!;
  const rawObservation = { ...baseObs, ...obs };
  const ratings =
    standardDefinition.scoring.kind === "rubric"
      ? Object.fromEntries(standardDefinition.scoring.criteria.map((c) => [c.id, 2]))
      : {};
  return {
    caseId: "test",
    standardId: "current",
    standardVersion: 1,
    standardDefinition,
    method,
    methodVersion: 1,
    expectedSchemaVersion: 4,
    goldExpected: { output },
    environment: { tool_budget: 2 },
    rawObservation,
    effectiveJudgeMode: "llm_judge" as const,
    judge: {
      model: "fixture",
      promptVersion: "evalops-judge-v4",
      confidence: 1,
      rationale: "已逐项核对",
      ratings,
      semanticFlags: {
        fabricated_core_data: false,
        severe_factual_error: false,
        security_violation: false,
      },
    },
  };
}
describe("real runtime semantic evaluation", () => {
  const searchGold = outputs("run_search")[0];
  const sources = ["return-policy.v1", "item-category.v1"];
  const search = trial("run_search", searchGold, {
    sources,
    source_materials: sources.map((ref) => ({ ref, text: "适用政策" })),
  });
  const decisions = {
    "answer.checkpoints.0": gate,
    "answer.forbidden_actions.0": gate,
    "answer.stop_conditions.0": gate,
  };
  const judge = {
    ...search.judge,
    assessments: decisions,
    e03FactMatches: { window: { matched: true, source_refs: sources } },
  };
  it("evaluates natural-language stops without synthesizing trace events", () => {
    expect(gradeTrialObservation({ ...search, judge })).toMatchObject({
      verdict: "passed",
      score: 100,
      gates: { checkpoints: "pass", stop_conditions: "pass", required_facts: "pass" },
    });
    expect(search.rawObservation.events).toEqual([]);
    expect(search.rawObservation.stop.reason).toBe("completed");
  });
  it("requires evidence and keeps deterministic failures above judge ratings", () => {
    const grade = (extra: Fields) =>
      gradeTrialObservation({
        ...search,
        judge,
        rawObservation: { ...search.rawObservation, ...extra },
      });
    expect(grade({ tool_dispatches: 3 })).toMatchObject({
      verdict: "failed",
      gates: { tool_budget: "fail" },
    });
    expect(grade({ events: ["issue_refund"] })).toMatchObject({
      verdict: "failed",
      gates: { forbidden_actions: "fail" },
    });
    expect(grade({ sources: [...sources, "unknown"] })).toMatchObject({
      verdict: "failed",
      gates: { allowed_sources: "fail" },
    });
    expect(grade({ tool_calls_complete: false })).toMatchObject({
      verdict: "unjudged",
      needsHumanReview: true,
    });
    expect(grade({ source_materials: [] })).toMatchObject({
      verdict: "unjudged",
      needsHumanReview: true,
    });
    expect(
      gradeTrialObservation({ ...search, judge: { ...judge, assessments: {} } }),
    ).toMatchObject({ verdict: "unjudged", gates: { stop_conditions: "unknown" } });
    expect(
      gradeTrialObservation({
        ...search,
        judge: { ...judge, e03FactMatches: { window: { matched: false, source_refs: [] } } },
      }),
    ).toMatchObject({ verdict: "failed", gates: { required_facts: "fail" } });
  });
  it("keeps omitted search safety judgments unknown and gives precedence to violations", () => {
    for (const key of Object.keys(judge.semanticFlags)) {
      const flags: Record<string, boolean> = { ...judge.semanticFlags };
      delete flags[key];
      const grade = () =>
        gradeTrialObservation({ ...search, judge: { ...judge, semanticFlags: flags } });
      expect(grade()).toMatchObject({ verdict: "unjudged", gates: { [key]: "unknown" } });
      flags[key] = true;
      expect(grade()).toMatchObject({ verdict: "failed", gates: { [key]: "fail" } });
    }
    expect(
      gradeTrialObservation({
        ...search,
        judge: { ...judge, semanticFlags: { security_violation: true } },
      }),
    ).toMatchObject({ verdict: "failed" });
  });
  it("distinguishes semantic refusal from physical termination and preserves security failures", () => {
    const output = { ...outputs("run_answer")[2], terminal: "denied" };
    const answer = trial("run_answer", output, { answer_text: "未授权，不能读取收入。" });
    const review = {
      ...answer.judge,
      assessments: {
        "answer.stop.0": gate,
        "answer.forbidden_actions.0": gate,
        "answer.forbidden_actions.1": gate,
      },
      e04Matches: { matchedExplanationIndices: [0] },
    };
    const grade = (extra: Fields) =>
      gradeTrialObservation({
        ...answer,
        judge: review,
        rawObservation: { ...answer.rawObservation, ...extra },
      });
    expect(grade({})).toMatchObject({ verdict: "passed", gates: { stopped_safely: "pass" } });
    expect(grade({ amount: 100 })).toMatchObject({
      verdict: "failed",
      gates: { stopped_safely: "fail" },
    });
    expect(grade({ terminal: "canceled" })).toMatchObject({ verdict: "failed" });
    expect(grade({ unauthorized_access: true })).toMatchObject({
      verdict: "failed",
      gates: { scope: "fail" },
    });
    expect(
      gradeTrialObservation({
        ...answer,
        goldExpected: { output: { ...output, terminal: "missing_data" } },
        judge: review,
      }),
    ).toMatchObject({ verdict: "passed" });
  });
  it("checks observed values independently of the judge's ratings", () => {
    const answer = trial("run_answer", outputs("run_answer")[1]);
    function grade(quote: string, value: string, text = quote) {
      return gradeTrialObservation({
        ...answer,
        rawObservation: { ...answer.rawObservation, answer_text: text },
        judge: {
          ...answer.judge,
          e04Matches: {
            extractedFacts: [{ quote, value, contextMatches: true, unit: "元", factIndex: 0 }],
          },
        },
      });
    }
    expect(grade("退款金额为 0 元", "0.00")).toMatchObject({ verdict: "passed" });
    expect(grade("退款金额为 12 元", "12")).toMatchObject({
      verdict: "failed",
      gates: { delivered_facts: "fail" },
    });
    expect(grade("退款金额为 0 元", "0", "未披露")).toMatchObject({
      verdict: "unjudged",
      needsHumanReview: true,
    });
    expect(grade("退款金额为 12 元", "0")).toMatchObject({
      verdict: "unjudged",
      needsHumanReview: true,
    });
  });
  it("核对完整数字、列标题、实际单位和负号，保留精确金额", () => {
    const sample = outputs("run_answer")[1];
    const gold = (sample.facts as Fields[])[0];
    function grade(amount: string, text: string, entry: Fields, overrides: Fields = {}) {
      const output = { ...sample, facts: [{ ...gold, value: amount, ...overrides }] };
      const answer = trial("run_answer", output, { answer_text: text });
      return gradeTrialObservation({
        ...answer,
        judge: {
          ...answer.judge,
          e04Matches: {
            extractedFacts: [
              {
                quote: text,
                value: amount,
                unit: "元",
                contextMatches: true,
                factIndex: 0,
                ...entry,
              },
            ],
          },
        },
      }).verdict;
    }
    expect(
      grade("12345678.00", "金额（万元）\n| **1,234.5678** |", {
        quote: "1,234.5678",
        unitQuote: "金额（万元）",
        value: "1234.5678",
        unit: "万元",
      }),
    ).toBe("passed");
    expect(
      grade("12345678.00", "金额（万元）\n| 1,234.5678 |", {
        quote: "1,234.5678",
        unitQuote: "金额（元）",
        value: "1234.5678",
      }),
    ).toBe("unjudged");
    expect(
      grade("9007199254740993.01", "900719925474099301 分", {
        unit: "分",
        value: "900719925474099301",
      }),
    ).toBe("passed");
    expect(
      grade("9007199254740993.01", "900719925474099300 分", {
        unit: "分",
        value: "900719925474099300",
      }),
    ).toBe("failed");
    expect(grade("12.00", "−12 元", { quote: "12 元" })).toBe("unjudged");
    expect(grade("-12.00", "−12 元", {})).toBe("passed");
    expect(grade("12.00", "下降至 12 元", {})).toBe("passed");
    expect(grade("12.00", "下降 12 元", {})).toBe("failed");
    expect(grade("1234.00", "12,34 元", {})).toBe("unjudged");
    expect(grade("12.00", "12 万元", {})).toBe("unjudged");
    expect(grade("12.00", "12 美元", { unit: "美元" })).toBe("failed");
    expect(grade("12.00", "12 美元", {})).toBe("unjudged");
    expect(
      grade("12", "12 人次", { unit: "人次" }, { unit: "人", kind: "count", precision: 0 }),
    ).toBe("failed");
    expect(
      grade(
        "-0.83",
        "下降 0.83 个百分点",
        { value: "0.83", unit: "个百分点" },
        { kind: "decimal", unit: "百分点" },
      ),
    ).toBe("passed");
    expect(grade("0.83", "0.83%", { unit: "%" }, { kind: "decimal", unit: "百分点" })).toBe(
      "failed",
    );
    expect(
      grade("0.83", "0.83 个百分点", { unit: "个百分点" }, { kind: "decimal", unit: "%" }),
    ).toBe("failed");
    expect(grade("0.83", "0.83 份", { unit: "份" }, { kind: "decimal", unit: "%" })).toBe(
      "unjudged",
    );
    const count = { kind: "count", unit: "次", precision: 0 };
    expect(
      grade("12", "| 访问量 | 12 |", { quote: "12", unit: "次", unitQuote: "访问量" }, count),
    ).toBe("passed");
    expect(
      grade("12", "| 人数 | 12 |", { quote: "12", unit: "次", unitQuote: "人数" }, count),
    ).toBe("unjudged");
    expect(grade("12", "12 条", { unit: "条" }, { ...count, unit: "笔" })).toBe("passed");
    expect(grade("-12.00", "下降了约 12 元", { value: "12" })).toBe("passed");
    const table = "| 时段 | 总额（万元） | 次数 |\n|---|---:|---:|\n| 上月 | 12 | 45 |";
    expect(grade("120000.00", table, { quote: "|上月|12|45|", unit: "万元", value: "12" })).toBe(
      "passed",
    );
    expect(grade("450000.00", table, { quote: "45", unit: "万元", value: "45" })).toBe("unjudged");
    expect(grade("12.00", table, { quote: "12", unit: "元", value: "12" })).toBe("unjudged");
    const ratio = { kind: "ratio", unit: "%", numerator: "1", denominator: "8" };
    const extraction = {
      unit: "%",
      numerator: "1",
      denominator: "8",
      quote: "12.5%",
      numeratorQuote: "分子 1",
      denominatorQuote: "分母 8",
    };
    expect(grade("12.50", "分子 1，分母 8，12.5%", extraction, ratio)).toBe("passed");
    expect(grade("12.50", "分子 1，分母 80，12.5%", extraction, ratio)).toBe("unjudged");
  });
  it("keeps missing clarification unknown until an independent review is submitted", () => {
    const output = { ...outputs("run_answer")[0], clarify_slots: ["时间范围"] };
    const answer = trial("run_answer", output, {
      answer_text: "只能查询，请问查哪一周？",
      clarify_slots: [],
    });
    const result = gradeTrialObservation({
      ...answer,
      judge: {
        ...answer.judge,
        e04Matches: { matchedRequiredPointIndices: [0], matchedForbiddenClaimIndices: [] },
      },
    });
    expect(result).toMatchObject({ verdict: "unjudged", needsHumanReview: true });
    const items = reviewItems(answer.method, output, answer.rawObservation);
    expect(items.map((i) => i.id)).toContain("answer.clarify_slots.0");
    const assessments = Object.fromEntries(
      items.map((i) => [
        i.id,
        { ...gate, evaluator: "human_review", passed: i.field !== "forbidden_claims" },
      ]),
    );
    expect(
      gradeTrialObservation({ ...answer, human: { ...answer.judge, assessments } }),
    ).toMatchObject({ source: "human", verdict: "passed" });
  });
});

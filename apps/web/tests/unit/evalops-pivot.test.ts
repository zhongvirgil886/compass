import { describe, expect, it } from "vitest";
import type {
  EvalPivotDimensionMeta,
  EvalPivotMetricOption,
  EvalReportAnalyticsFact,
} from "../../src/contracts/evalops-execution";
import {
  computePivot2D,
  computeSlice1D,
  getPivotPresets,
  wilsonCI,
} from "../../src/features/evalops/reports/pivot-engine";

function makeFact(
  id: string,
  overrides: Partial<EvalReportAnalyticsFact> = {},
): EvalReportAnalyticsFact {
  return {
    itemId: id,
    caseId: `case-${id}`,
    externalId: `C-${id}`,
    question: `问题 ${id}`,
    repeatIndex: 1,
    status: "succeeded",
    gradingStatus: "completed",
    verdict: "passed",
    validity: "valid",
    needsHumanReview: false,
    score: 90,
    hardGateFailed: false,
    failedGates: [],
    latencyMs: 2000,
    totalTokens: 1000,
    rubricScores: {},
    parts: {},
    dimensions: {},
    ...overrides,
  };
}

describe("EvalOps report pivot engine (Phase 2)", () => {
  it("computes bounded 95% Wilson confidence intervals", () => {
    expect(wilsonCI(0, 0)).toBeNull();
    const ci = wilsonCI(8, 10);
    expect(ci).not.toBeNull();
    expect(ci!.low).toBeGreaterThan(0.45);
    expect(ci!.low).toBeLessThan(0.8);
    expect(ci!.high).toBeGreaterThan(0.8);
    expect(ci!.high).toBeLessThan(0.98);
    expect(wilsonCI(10, 10)!.high).toBe(1);
    expect(wilsonCI(0, 10)!.low).toBe(0);
  });

  it("ranks nominal slices weakest-first while keeping ordinal order for difficulty and turns", () => {
    const facts: EvalReportAnalyticsFact[] = [
      makeFact("1", {
        verdict: "passed",
        score: 100,
        dimensions: {
          intentCategory: ["经营与渠道"],
          difficulty: ["L1 原子任务"],
          historyTurns: ["0 轮（单轮）"],
        },
      }),
      makeFact("2", {
        verdict: "failed",
        score: 0,
        hardGateFailed: true,
        failedGates: ["scope"],
        dimensions: {
          intentCategory: ["输入边界"],
          difficulty: ["L3 复杂分析"],
          historyTurns: ["10 轮"],
        },
      }),
      makeFact("3", {
        verdict: "passed",
        score: 100,
        dimensions: {
          intentCategory: ["输入边界"],
          difficulty: ["L2 多步任务"],
          historyTurns: ["5 轮"],
        },
      }),
    ];

    const passMetric: EvalPivotMetricOption = {
      key: "pass_rate",
      label: "通过率",
      unit: "pct",
      higherIsBetter: true,
    };

    const intentDim: EvalPivotDimensionMeta = {
      key: "intentCategory",
      label: "一级意图",
      values: ["经营与渠道", "输入边界"],
    };
    const intentSlice = computeSlice1D(facts, intentDim, passMetric);
    // Weakest first: 输入边界 (50%) before 经营与渠道 (100%)
    expect(intentSlice.rows.map((r) => r.key)).toEqual(["输入边界", "经营与渠道"]);
    expect(intentSlice.rows[0]).toMatchObject({ value: 50, passedCount: 1, judgedCount: 2 });
    expect(intentSlice.rows[1]).toMatchObject({ value: 100, passedCount: 1, judgedCount: 1 });

    // Ordinal dimension keeps L1 -> L2 -> L3 order
    const diffDim: EvalPivotDimensionMeta = {
      key: "difficulty",
      label: "任务复杂度",
      values: ["L1 原子任务", "L2 多步任务", "L3 复杂分析"],
    };
    const diffSlice = computeSlice1D(facts, diffDim, passMetric);
    expect(diffSlice.rows.map((r) => r.key)).toEqual(["L1 原子任务", "L2 多步任务", "L3 复杂分析"]);
  });

  it("computes 2D cross-tab pivot cells with multi-value dimensions and rubric metrics", () => {
    const facts: EvalReportAnalyticsFact[] = [
      makeFact("a", {
        verdict: "passed",
        score: 95,
        rubricScores: { correctness: 100 },
        dimensions: {
          difficulty: ["L2 多步任务"],
          risk: ["权限不足", "敏感数据"],
        },
      }),
      makeFact("b", {
        verdict: "failed",
        score: 40,
        hardGateFailed: true,
        rubricScores: { correctness: 50 },
        dimensions: {
          difficulty: ["L2 多步任务"],
          risk: ["权限不足"],
        },
      }),
    ];

    const riskDim: EvalPivotDimensionMeta = {
      key: "risk",
      label: "风险类型",
      multi: true,
      values: ["权限不足", "敏感数据"],
    };
    const diffDim: EvalPivotDimensionMeta = {
      key: "difficulty",
      label: "任务复杂度",
      values: ["L2 多步任务"],
    };
    const rubricMetric: EvalPivotMetricOption = {
      key: "rubric:correctness",
      label: "量规 · 内容正确性",
      unit: "score",
      higherIsBetter: true,
    };

    const matrix = computePivot2D(facts, riskDim, diffDim, rubricMetric);
    expect(matrix.rowKeys).toEqual(["权限不足", "敏感数据"]);
    const cellPerm = matrix.cells.find((c) => c.rowKey === "权限不足");
    const cellSens = matrix.cells.find((c) => c.rowKey === "敏感数据");
    expect(cellPerm).toMatchObject({ value: 75, trialCount: 2, itemIds: ["a", "b"] });
    expect(cellSens).toMatchObject({ value: 100, trialCount: 1, itemIds: ["a"] });
  });

  it("selects method-specific high-value presets and filters unavailable dimensions", () => {
    const jevDims: EvalPivotDimensionMeta[] = [
      { key: "intentCategory", label: "一级意图", values: ["经营与渠道", "输入边界"] },
      { key: "difficulty", label: "任务复杂度", values: ["L1 原子任务", "L2 多步任务"] },
      { key: "historyTurns", label: "对话轮数", values: ["0 轮（单轮）", "5 轮"] },
    ];
    const presets = getPivotPresets("route_intent", jevDims);
    expect(presets.map((p) => p.label)).toEqual(["一级意图 × 复杂度", "一级意图 × 对话轮数"]);
  });
});

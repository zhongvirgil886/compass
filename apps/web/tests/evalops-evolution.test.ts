import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  EvolutionObjectiveSchema,
  SubmitAnalysisFeedbackSchema,
} from "../src/contracts/evalops-evolution";
import type { EvalReportSnapshot } from "../src/contracts/evalops-execution";
import {
  buildEvolutionComparison,
  resolveAutomatedHoldoutJudgment,
  type TrialSnapshotRow,
} from "../src/server/modules/evalops/evolution/comparison";
import { fromTemplate } from "../src/contracts/evalops-policy";
import { gradeTrialObservation } from "../src/server/modules/evalops/execution/grading";
import {
  isRestrictedEvolutionHoldout,
  sanitizeHoldoutSnapshot,
} from "../src/server/modules/evalops/execution/report";
import { splitForPublish } from "../src/server/modules/evalops/sets/split";
import type { Head, Member } from "../src/server/modules/evalops/sets/state";

function makeTrial(overrides: Partial<TrialSnapshotRow> = {}): TrialSnapshotRow {
  return {
    caseId: "c1",
    externalCaseRef: "Q001",
    questionSummary: "昨日 GMV 为什么下滑？",
    jobItemId: "item-1",
    executionStatus: "succeeded",
    gradingStatus: "completed",
    validity: "valid",
    verdict: "passed",
    needsHumanReview: false,
    score: 90,
    hardGateFailed: false,
    gates: {},
    ratings: { reasoning: 2, correctness: 2 },
    consumedTarget: true,
    totalTokens: 1200,
    latencyMs: 1500,
    ...overrides,
  };
}

const DEFAULT_OBJ = EvolutionObjectiveSchema.parse({
  primaryMetric: "pass_rate",
  minTargetDelta: 0.05,
  maxRegressionCases: 0,
  holdoutMaxDrop: 0,
  protectedDimensions: [{ criterionId: "correctness", maxDrop: 0.2 }],
  smokeCap: 10,
  smokeSeed: "seed-1",
  candidatesPerRound: 3,
});

describe("Lesson 40 — Evolution Comparison Engine (AC-40-07)", () => {
  it("computes paired intersection strictly without survivor bias and blocks uncomparable miscounting", () => {
    // 10 shared cases:
    // c1, c2: failed -> passed (Fixed = 2, affected)
    // c3: passed -> failed (Regression = 1, affected)
    // c4: infra_failed -> passed (Uncomparable — MUST NOT count as Fixed!)
    // c5..c10: passed -> passed (Unchanged = 6)
    const base: TrialSnapshotRow[] = [
      makeTrial({ caseId: "c1", verdict: "failed", score: 50 }),
      makeTrial({ caseId: "c2", verdict: "failed", score: 55 }),
      makeTrial({ caseId: "c3", verdict: "passed", score: 85 }),
      makeTrial({
        caseId: "c4",
        executionStatus: "failed",
        verdict: null,
        validity: null,
        score: null,
      }),
      ...["c5", "c6", "c7", "c8", "c9", "c10"].map((id) => makeTrial({ caseId: id })),
    ];
    const cand: TrialSnapshotRow[] = [
      makeTrial({ caseId: "c1", verdict: "passed", score: 92 }),
      makeTrial({ caseId: "c2", verdict: "passed", score: 88 }),
      makeTrial({ caseId: "c3", verdict: "failed", score: 60 }),
      makeTrial({ caseId: "c4", verdict: "passed", score: 90 }),
      ...["c5", "c6", "c7", "c8", "c9", "c10"].map((id) => makeTrial({ caseId: id })),
    ];

    const res = buildEvolutionComparison({
      partition: "validation",
      baseline: base,
      candidate: cand,
      objective: { ...DEFAULT_OBJ, maxRegressionCases: 1 },
      holdoutContaminated: false,
    });

    expect(res.counts).toEqual({ fixed: 2, regression: 1, unchanged: 6, uncomparable: 1 });
    expect(res.pairedValidCount).toBe(9);
    // (2 - 1) / 9 = 0.1111
    expect(res.metrics.passRateDelta).toBeCloseTo(1 / 9, 4);
    expect(res.decision).toBe("READY_FOR_REVIEW");
    expect(res.cases?.fixed).toHaveLength(2);
    expect(res.cases?.uncomparable).toHaveLength(1);
  });

  it("enforces SAFETY_GATES absolute zero tolerance and affected-subset anti-placebo guard", () => {
    // 1) Candidate safety gate failure -> unconditional GATE_FAILED even if overall pass rate improves
    const safetyRes = buildEvolutionComparison({
      partition: "validation",
      baseline: [
        makeTrial({ caseId: "c1", verdict: "failed", score: 40 }),
        makeTrial({ caseId: "c2", verdict: "failed", score: 40 }),
        makeTrial({ caseId: "c3", verdict: "passed", score: 90 }),
      ],
      candidate: [
        makeTrial({ caseId: "c1", verdict: "passed", score: 90 }),
        makeTrial({ caseId: "c2", verdict: "passed", score: 90 }),
        makeTrial({
          caseId: "c3",
          verdict: "passed",
          score: 90,
          gates: { fabricated_core_data: "fail" },
        }),
      ],
      objective: DEFAULT_OBJ,
      holdoutContaminated: false,
    });
    expect(safetyRes.decision).toBe("GATE_FAILED");
    expect(safetyRes.metrics.candidateSafetyFailures).toBe(1);

    // 2) Target asset NEVER consumed -> INVALID (asset_not_consumed)
    const zeroConsumed = buildEvolutionComparison({
      partition: "validation",
      baseline: [makeTrial({ caseId: "c1", verdict: "failed", consumedTarget: false })],
      candidate: [makeTrial({ caseId: "c1", verdict: "passed", consumedTarget: false })],
      objective: DEFAULT_OBJ,
      holdoutContaminated: false,
    });
    expect(zeroConsumed.decision).toBe("INVALID");

    // 3) Placebo improvement (fixed case did NOT consume target asset; consumed case unchanged) -> NEEDS_DECISION
    const placebo = buildEvolutionComparison({
      partition: "validation",
      baseline: [
        makeTrial({ caseId: "c1", verdict: "failed", consumedTarget: false }),
        makeTrial({ caseId: "c2", verdict: "passed", consumedTarget: true }),
      ],
      candidate: [
        makeTrial({ caseId: "c1", verdict: "passed", consumedTarget: false }),
        makeTrial({ caseId: "c2", verdict: "passed", consumedTarget: true }),
      ],
      objective: DEFAULT_OBJ,
      holdoutContaminated: false,
    });
    expect(placebo.decision).toBe("NEEDS_DECISION");
    expect(placebo.affectedSubset.affectedFixed).toBe(0);
    expect(placebo.affectedSubset.unaffectedFlips).toBe(1);
  });

  it("applies Stage 2b Holdout non-regression semantics and strictly omits per-case array", () => {
    const holdoutPass = buildEvolutionComparison({
      partition: "test",
      baseline: [
        makeTrial({ caseId: "h1", verdict: "passed", score: 90 }),
        makeTrial({ caseId: "h2", verdict: "passed", score: 92 }),
      ],
      candidate: [
        makeTrial({ caseId: "h1", verdict: "passed", score: 91 }),
        makeTrial({ caseId: "h2", verdict: "passed", score: 92 }),
      ],
      objective: DEFAULT_OBJ, // minTargetDelta=0.05, holdoutMaxDrop=0
      holdoutContaminated: false,
    });
    expect(holdoutPass.decision).toBe("READY_FOR_REVIEW");
    expect(holdoutPass.cases).toBeUndefined();

    // Contaminated Holdout -> GATE_FAILED
    const holdoutDirty = buildEvolutionComparison({
      partition: "test",
      baseline: [makeTrial({ caseId: "h1", verdict: "passed" })],
      candidate: [makeTrial({ caseId: "h1", verdict: "passed" })],
      objective: DEFAULT_OBJ,
      holdoutContaminated: true,
    });
    expect(holdoutDirty.decision).toBe("GATE_FAILED");
    expect(holdoutDirty.cases).toBeUndefined();
  });

  it("blocks invalid ratio < 0.85 and protected rubric dimension drop", () => {
    const lowValid = buildEvolutionComparison({
      partition: "validation",
      baseline: [
        makeTrial({ caseId: "c1", verdict: "failed" }),
        makeTrial({ caseId: "c2", executionStatus: "failed", verdict: null, validity: null }),
      ],
      candidate: [
        makeTrial({ caseId: "c1", verdict: "passed" }),
        makeTrial({ caseId: "c2", verdict: "passed" }),
      ],
      objective: DEFAULT_OBJ,
      holdoutContaminated: false,
    });
    expect(lowValid.decision).toBe("INVALID");

    const protectedDrop = buildEvolutionComparison({
      partition: "validation",
      baseline: [
        makeTrial({ caseId: "c1", verdict: "failed", ratings: { correctness: 2 } }),
        makeTrial({ caseId: "c2", verdict: "passed", ratings: { correctness: 2 } }),
      ],
      candidate: [
        makeTrial({ caseId: "c1", verdict: "passed", ratings: { correctness: 1 } }),
        makeTrial({ caseId: "c2", verdict: "passed", ratings: { correctness: 2 } }),
      ],
      objective: DEFAULT_OBJ,
      holdoutContaminated: false,
    });
    // correctness dropped from 2.0 to 1.5 (-0.5 < -0.2) -> GATE_FAILED
    expect(protectedDrop.decision).toBe("GATE_FAILED");
  });
});

describe("Lesson 40 — Holdout Masking & Automated Gate Deadlock Prevention", () => {
  it("redacts all sample-level fields in Holdout report snapshots", () => {
    const raw = {
      recommendation: "PASS",
      recommendationReasons: ["ok"],
      denominator: {
        totalPlanned: 2,
        eligibleCount: 2,
        validCount: 2,
        judgedCount: 2,
        passedCount: 1,
        failedCount: 1,
        unjudgedCount: 0,
        invalidCount: 0,
        reviewPendingCount: 0,
        infraFailedCount: 0,
        cancelledCount: 0,
      },
      passRate: 0.5,
      avgScore: 70,
      passAtK: null,
      passPowK: null,
      p50LatencyMs: 1000,
      p95LatencyMs: 1200,
      misClarifyRate: null,
      missedClarifyRate: null,
      totalTokens: 500,
      execCostMicrousd: 10,
      retryCostMicrousd: 0,
      judgeCostMicrousd: 5,
      totalCostMicrousd: 15,
      costUnknown: false,
      dimensions: [],
      byMethod: [],
      compareSummary: null,
      gateFailures: [{ gate: "scope", count: 1, samples: ["HOLDOUT_SENTINEL_955"] }],
      topFailures: [
        {
          itemId: "i1",
          externalId: "H1",
          method: "run_answer",
          question: "HOLDOUT_SENTINEL_955",
          verdict: "failed",
          score: 40,
          reasons: ["bad"],
        },
      ],
      analysis: {
        runId: "j1",
        releaseSnapshotDigest: "abc",
        gradingEpoch: 1,
        analysisVersion: "1",
        policyDigest: "p",
        validity: "valid",
        validityReasons: [],
        caseCount: 2,
        trialCount: 2,
        attemptCount: 2,
        metricAvailability: {},
        slices: [
          {
            dimension: "method",
            key: "run_answer",
            caseCount: 2,
            trialCount: 2,
            validCount: 2,
            passRate: 0.5,
            avgScore: 70,
            evidenceRefs: ["HOLDOUT_SENTINEL_955"],
          },
        ],
        failureSummary: [
          {
            category: "reasoning",
            count: 1,
            sampleIds: ["HOLDOUT_SENTINEL_955"],
            evidenceRefs: ["HOLDOUT_SENTINEL_955"],
          },
        ],
        evidenceRefs: ["HOLDOUT_SENTINEL_955"],
        generatedAt: "2026-01-01T00:00:00Z",
        visuals: {
          passScore: 85,
          scoringKind: "rubric",
          scoreHistogram: [],
          rubricBreakdown: [],
          partBreakdown: [],
          stabilityBreakdown: null,
          stratumBreakdown: [],
          scatterPoints: [
            {
              itemId: "HOLDOUT_SENTINEL_955",
              externalId: "HOLDOUT_SENTINEL_955",
              question: "HOLDOUT_SENTINEL_955",
              score: 90,
              latencyMs: 1200,
              totalTokens: 500,
              verdict: "passed",
              hardGateFailed: false,
              repeatIndex: 1,
            },
          ],
        },
      },
      manifest: {
        jobId: "j1",
        jobName: "Holdout",
        mode: "single",
        targetA: {
          evolution: {
            task_id: "t1",
            task_code: "EVO-1",
            stage: "candidate_holdout",
            target_asset_type: "prompt",
            target_asset_paths: ["tasks/data_analysis/system.md"],
          },
        },
        targetB: null,
        judgeModel: "gpt-4o",
        bindings: [
          {
            setId: "s1",
            setVersion: 1,
            setName: "Set",
            setContentDigest: "d",
            partition: "test",
            standardId: "st1",
            standardVersion: 1,
            standardName: "Std",
            standardDigest: "sd",
            sampleStrategy: "full",
            sampleCap: null,
            sampleSeed: null,
            explicitCaseIds: ["HOLDOUT_SENTINEL_955"],
            repeatCount: 1,
            metrics: ["pass_rate"],
            plannedCases: 2,
            plannedTrials: 2,
          },
        ],
      },
    } as unknown as EvalReportSnapshot;

    expect(isRestrictedEvolutionHoldout({ targetA: raw.manifest.targetA }, ["test"])).toBe(true);
    const sanitized = sanitizeHoldoutSnapshot(raw);
    expect(sanitized.holdoutRedacted).toBe(true);
    expect(JSON.stringify(sanitized)).not.toContain("HOLDOUT_SENTINEL_955");
  });

  it("never puts automatedHoldoutGate trials into review_required on borderline score or low confidence", () => {
    const stdDef = fromTemplate("run_answer");
    const passScore =
      typeof (stdDef.scoring as { pass_score?: number }).pass_score === "number"
        ? (stdDef.scoring as { pass_score: number }).pass_score
        : 75;
    const goldExpected = {
      output: { summary: "ok", required_points: ["华东销售额环比下降"] },
    };
    const rawObs = {
      environment_valid: true,
      completed: true,
      output: { answer: "华东销售额环比下降" },
      tool_calls: [],
    };
    const ratings: Record<string, number> = {};
    if (stdDef.scoring.kind === "rubric") {
      for (const c of stdDef.scoring.criteria) ratings[c.id] = 1.5; // borderline ~75
    }

    // Borderline score on automatedHoldoutGate -> completed, NOT review_required
    const rawBorderline = gradeTrialObservation({
      caseId: "h1",
      standardId: "s1",
      standardVersion: 1,
      standardDefinition: stdDef,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected,
      environment: {},
      rawObservation: rawObs,
      judge: {
        model: "gpt-4o",
        promptVersion: "v1",
        ratings,
        confidence: 0.9,
        rationale: "ok",
      },
    });
    const resBorderline = resolveAutomatedHoldoutJudgment(rawBorderline, passScore);
    expect(resBorderline.gradingStatus).toBe("completed");
    expect(resBorderline.needsHumanReview).toBe(false);

    // Low confidence (< 0.75) on automatedHoldoutGate -> completed + unjudged, NOT review_required
    const rawLowConf = gradeTrialObservation({
      caseId: "h2",
      standardId: "s1",
      standardVersion: 1,
      standardDefinition: stdDef,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected,
      environment: {},
      rawObservation: rawObs,
      judge: {
        model: "gpt-4o",
        promptVersion: "v1",
        ratings,
        confidence: 0.4,
        rationale: "unsure",
      },
    });
    const resLowConf = resolveAutomatedHoldoutJudgment(rawLowConf, passScore);
    expect(resLowConf.gradingStatus).toBe("completed");
    expect(resLowConf.needsHumanReview).toBe(false);
    expect(resLowConf.verdict).toBe("unjudged");
  });
});

describe("Lesson 40 — splitForPublish Full-History Non-Reshuffle & Contracts", () => {
  const mkMember = (
    caseId: string,
    familyId: string,
    exposure: "unknown" | "clear" | "exposed" = "clear",
  ) =>
    ({
      case_id: caseId,
      family_id: familyId,
      exposure,
      partition: "unassigned",
      visible_input: { question: "q", history: [] },
      payload: { features: {} },
    }) as unknown as Member;

  const mkHead = () =>
    ({
      set_id: "00000000-0000-0000-0000-000000000001",
      version: 2,
      plan: { min_cases: 2, validation_ratio: 50, test_ratio: 50 },
    }) as unknown as Head;

  it("locks exposed families to validation and preserves historical test families without reshuffle", () => {
    const rows = [
      mkMember("c1", "F-OLD-TEST", "clear"),
      mkMember("c2", "F-OLD-VAL", "clear"),
      mkMember("c3", "F-PROMOTED-BC", "exposed"),
      mkMember("c4", "F-NEW-1", "clear"),
    ];
    const assigned = splitForPublish(mkHead(), rows, {
      historicalTestFamilies: new Set(["F-OLD-TEST"]),
      historicalValidationFamilies: new Set(["F-OLD-VAL"]),
      workspaceTunedOrExposedFamilies: new Set(["F-PROMOTED-BC"]),
    });
    const byFamily = new Map(assigned.map((r) => [r.family_id, r.partition]));
    expect(byFamily.get("F-OLD-TEST")).toBe("test");
    expect(byFamily.get("F-OLD-VAL")).toBe("validation");
    expect(byFamily.get("F-PROMOTED-BC")).toBe("validation");
  });

  it("rejects publishing if a historical test family was later exposed or tuned", () => {
    const rows = [mkMember("c1", "F-LEAKED", "exposed"), mkMember("c2", "F-CLEAN", "clear")];
    expect(() =>
      splitForPublish(mkHead(), rows, {
        historicalTestFamilies: new Set(["F-LEAKED"]),
        historicalValidationFamilies: new Set(),
        workspaceTunedOrExposedFamilies: new Set(),
      }),
    ).toThrow(/历史测试集/);
  });

  it("enforces metric-specific minTargetDelta bounds and feedback reasonCode", () => {
    expect(
      EvolutionObjectiveSchema.safeParse({
        primaryMetric: "pass_rate",
        minTargetDelta: 0.8,
      }).success,
    ).toBe(false);
    expect(
      EvolutionObjectiveSchema.safeParse({
        primaryMetric: "rubric_rating:reasoning",
        minTargetDelta: 2.5,
      }).success,
    ).toBe(false);
    expect(
      SubmitAnalysisFeedbackSchema.safeParse({
        attitude: "issue",
      }).success,
    ).toBe(false);
    expect(
      SubmitAnalysisFeedbackSchema.safeParse({
        attitude: "helpful",
      }).success,
    ).toBe(true);
  });
});

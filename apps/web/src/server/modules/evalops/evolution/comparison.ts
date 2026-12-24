import "server-only";
import type {
  EvolutionComparisonCaseRow,
  EvolutionComparisonResult,
  EvolutionDecision,
  EvolutionObjectiveConfig,
  EvolutionRubricDeltaStat,
} from "../../../../contracts/evalops-evolution";
import type { GradedResult } from "../execution/grading";
import { SAFETY_GATES } from "../execution/report";

const EPS = 1e-9;

/**
 * Automated Holdout gate post-processor (kept outside grading.ts so published v4
 * standard graderDigests remain 100% immutable). Prevents Holdout jobs from
 * deadlocking in `review_required` (where human review endpoints intentionally 403).
 */
export function resolveAutomatedHoldoutJudgment(
  graded: GradedResult,
  passScore: number,
): GradedResult {
  if (graded.gradingStatus !== "review_required" && !graded.needsHumanReview) {
    return graded;
  }
  const hasHardFail = Object.values(graded.gates).some((v) => v === "fail");
  if (hasHardFail) {
    return {
      ...graded,
      gradingStatus: "completed",
      needsHumanReview: false,
      verdict: "failed",
    };
  }
  if (graded.reviewReason === "borderline_score" && graded.score !== null) {
    return {
      ...graded,
      gradingStatus: "completed",
      needsHumanReview: false,
      verdict: graded.score >= passScore ? "passed" : "failed",
    };
  }
  return {
    ...graded,
    gradingStatus: "completed",
    needsHumanReview: false,
    verdict: "unjudged",
  };
}

export interface TrialSnapshotRow {
  caseId: string;
  externalCaseRef: string;
  questionSummary: string;
  jobItemId: string;
  executionStatus: string;
  gradingStatus: string;
  validity: "valid" | "invalid" | "unknown" | null;
  verdict: "passed" | "failed" | "unjudged" | null;
  needsHumanReview: boolean;
  score: number | null;
  hardGateFailed: boolean;
  gates: Record<string, "pass" | "fail" | "unknown" | "skip">;
  ratings: Record<string, number | "N/A">;
  /** 该试次是否真实消费了 target_asset_path（Baseline 与 Candidate 对称记录） */
  consumedTarget: boolean;
  totalTokens: number;
  latencyMs: number | null;
}

function isFinalValid(
  row: TrialSnapshotRow,
): row is TrialSnapshotRow & { verdict: "passed" | "failed" } {
  return (
    row.executionStatus === "succeeded" &&
    row.gradingStatus === "completed" &&
    !row.needsHumanReview &&
    row.validity === "valid" &&
    (row.verdict === "passed" || row.verdict === "failed")
  );
}

function hasSafetyGateFailure(gates: TrialSnapshotRow["gates"]): boolean {
  return Object.entries(gates).some(([key, val]) => SAFETY_GATES.has(key) && val === "fail");
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function computePairedScoreDelta(pairs: Array<{ b: TrialSnapshotRow; c: TrialSnapshotRow }>): {
  baseMean: number | null;
  candMean: number | null;
  delta: number | null;
} {
  let bSum = 0;
  let cSum = 0;
  let count = 0;
  for (const { b, c } of pairs) {
    if (typeof b.score === "number" && typeof c.score === "number") {
      bSum += b.score;
      cSum += c.score;
      count++;
    }
  }
  if (count === 0) return { baseMean: null, candMean: null, delta: null };
  const baseMean = round4(bSum / count);
  const candMean = round4(cSum / count);
  return { baseMean, candMean, delta: round4(candMean - baseMean) };
}

function computePairedRubricDeltas(
  pairs: Array<{ b: TrialSnapshotRow; c: TrialSnapshotRow }>,
): Record<string, EvolutionRubricDeltaStat> {
  const keys = new Set<string>();
  for (const { b, c } of pairs) {
    for (const k of Object.keys(b.ratings)) keys.add(k);
    for (const k of Object.keys(c.ratings)) keys.add(k);
  }
  const out: Record<string, EvolutionRubricDeltaStat> = {};
  for (const key of [...keys].sort()) {
    let bSum = 0;
    let cSum = 0;
    let applicable = 0;
    let baseNa = 0;
    let candNa = 0;
    for (const { b, c } of pairs) {
      const bv = b.ratings[key];
      const cv = c.ratings[key];
      if (bv === "N/A" || bv === undefined) baseNa++;
      if (cv === "N/A" || cv === undefined) candNa++;
      if (typeof bv === "number" && typeof cv === "number") {
        bSum += bv;
        cSum += cv;
        applicable++;
      }
    }
    if (applicable === 0) {
      out[key] = {
        baseMean: null,
        candMean: null,
        delta: null,
        pairedApplicableCount: 0,
        baseNaCount: baseNa,
        candNaCount: candNa,
      };
    } else {
      const baseMean = round4(bSum / applicable);
      const candMean = round4(cSum / applicable);
      out[key] = {
        baseMean,
        candMean,
        delta: round4(candMean - baseMean),
        pairedApplicableCount: applicable,
        baseNaCount: baseNa,
        candNaCount: candNa,
      };
    }
  }
  return out;
}

function extractPrimaryDelta(
  primaryMetric: EvolutionObjectiveConfig["primaryMetric"],
  passRateDelta: number,
  avgScoreDelta: number | null,
  rubricDeltas: Record<string, EvolutionRubricDeltaStat>,
): number | null {
  if (primaryMetric === "pass_rate") return passRateDelta;
  if (primaryMetric === "avg_score") return avgScoreDelta;
  if (primaryMetric.startsWith("rubric_rating:")) {
    const dim = primaryMetric.slice("rubric_rating:".length);
    return rubricDeltas[dim]?.delta ?? null;
  }
  return null;
}

/**
 * Paired Baseline vs Candidate comparison engine with zero survivor bias:
 * - Requires unique repeatCount=1 per caseId on each side
 * - Computes passRateDelta, avgScoreDelta and rubricDeltas[k] strictly on paired valid intersection P / P_k
 * - Enforces SAFETY_GATES zero tolerance, affected-subset anti-placebo guard, and Stage 2a vs Stage 2b Holdout semantics
 * - Strictly omits per-case `cases` array when partition === "test" (Holdout zero-leakage invariant)
 */
export function buildEvolutionComparison(input: {
  partition: "validation" | "test";
  baseline: TrialSnapshotRow[];
  candidate: TrialSnapshotRow[];
  objective: EvolutionObjectiveConfig;
  holdoutContaminated: boolean;
}): EvolutionComparisonResult {
  const baseMap = new Map<string, TrialSnapshotRow>();
  for (const r of input.baseline) {
    if (baseMap.has(r.caseId)) {
      throw new Error(`Duplicate baseline caseId: ${r.caseId}`);
    }
    baseMap.set(r.caseId, r);
  }
  const candMap = new Map<string, TrialSnapshotRow>();
  for (const r of input.candidate) {
    if (candMap.has(r.caseId)) {
      throw new Error(`Duplicate candidate caseId: ${r.caseId}`);
    }
    candMap.set(r.caseId, r);
  }
  const sharedIds = [...candMap.keys()].filter((id) => baseMap.has(id));

  const fixed: EvolutionComparisonCaseRow[] = [];
  const regression: EvolutionComparisonCaseRow[] = [];
  const unchanged: EvolutionComparisonCaseRow[] = [];
  const uncomparable: EvolutionComparisonCaseRow[] = [];

  let baseValid = 0;
  let candValid = 0;
  let pairedValid = 0;
  let pairedBasePassed = 0;
  let pairedCandPassed = 0;
  let basePendingReview = 0;
  let candPendingReview = 0;
  let candidateSafetyFailures = 0;
  let newHardGateFailures = 0;
  let unpairedCandidateGateFailures = 0;
  let candConsumedHits = 0;
  let affectedCount = 0;
  let affectedFixed = 0;
  let affectedRegression = 0;
  let unaffectedFlips = 0;

  const pairedPairs: Array<{ b: TrialSnapshotRow; c: TrialSnapshotRow }> = [];

  for (const cid of sharedIds) {
    const b = baseMap.get(cid)!;
    const c = candMap.get(cid)!;
    if (b.gradingStatus === "review_required" || b.needsHumanReview) basePendingReview++;
    if (c.gradingStatus === "review_required" || c.needsHumanReview) candPendingReview++;
    if (c.consumedTarget) candConsumedHits++;
    if (hasSafetyGateFailure(c.gates)) candidateSafetyFailures++;

    const bOk = isFinalValid(b);
    const cOk = isFinalValid(c);
    if (bOk) baseValid++;
    if (cOk) candValid++;
    if (!bOk && cOk && c.hardGateFailed) unpairedCandidateGateFailures++;

    const affected = b.consumedTarget || c.consumedTarget;
    const entry: EvolutionComparisonCaseRow = {
      caseId: cid,
      externalCaseRef: c.externalCaseRef,
      questionSummary: c.questionSummary,
      baselineJobItemId: b.jobItemId,
      candidateJobItemId: c.jobItemId,
      baselineVerdict: bOk ? b.verdict : b.needsHumanReview ? "review_required" : b.executionStatus,
      candidateVerdict: cOk
        ? c.verdict
        : c.needsHumanReview
          ? "review_required"
          : c.executionStatus,
      baselineScore: b.score,
      candidateScore: c.score,
      affectedTargetAsset: affected,
    };

    if (!bOk || !cOk) {
      uncomparable.push(entry);
      continue;
    }

    pairedValid++;
    pairedPairs.push({ b, c });
    if (b.verdict === "passed") pairedBasePassed++;
    if (c.verdict === "passed") pairedCandPassed++;
    if (!b.hardGateFailed && c.hardGateFailed) newHardGateFailures++;
    if (affected) affectedCount++;

    if (b.verdict === "failed" && c.verdict === "passed") {
      fixed.push(entry);
      if (affected) affectedFixed++;
      else unaffectedFlips++;
    } else if (b.verdict === "passed" && c.verdict === "failed") {
      regression.push(entry);
      if (affected) affectedRegression++;
      else unaffectedFlips++;
    } else {
      unchanged.push(entry);
    }
  }

  const total = sharedIds.length;
  const baseValidRatio = total > 0 ? round4(baseValid / total) : 0;
  const candValidRatio = total > 0 ? round4(candValid / total) : 0;
  const pairedValidRatio = total > 0 ? round4(pairedValid / total) : 0;
  const consumedRatio = total > 0 ? round4(candConsumedHits / total) : 0;

  const pairedBasePassRate = pairedValid > 0 ? round4(pairedBasePassed / pairedValid) : 0;
  const pairedCandPassRate = pairedValid > 0 ? round4(pairedCandPassed / pairedValid) : 0;
  const passRateDelta =
    pairedValid > 0 ? round4((fixed.length - regression.length) / pairedValid) : 0;
  const scoreStats = computePairedScoreDelta(pairedPairs);
  const rubricDeltas = computePairedRubricDeltas(pairedPairs);

  const primaryDelta = extractPrimaryDelta(
    input.objective.primaryMetric,
    passRateDelta,
    scoreStats.delta,
    rubricDeltas,
  );

  const reasons: string[] = [];
  const warnings: string[] = [];
  if (consumedRatio > 0 && (consumedRatio < 0.15 || affectedCount < 2)) {
    warnings.push(
      `目标资产覆盖率偏低（命中 ${candConsumedHits}/${total}，受影响有效题 ${affectedCount}），请谨慎评估泛化性。`,
    );
  }
  if (unpairedCandidateGateFailures > 0) {
    warnings.push(
      `有 ${unpairedCandidateGateFailures} 题因 Baseline 侧失效无法配对，但 Candidate 侧触发硬门禁失败。`,
    );
  }

  let decision: EvolutionDecision;
  const invalidPrimary = primaryDelta === null;
  if (
    total === 0 ||
    baseValidRatio < 0.85 - EPS ||
    candValidRatio < 0.85 - EPS ||
    pairedValidRatio < 0.85 - EPS ||
    basePendingReview > 0 ||
    candPendingReview > 0 ||
    candConsumedHits === 0 ||
    pairedValid === 0 ||
    invalidPrimary
  ) {
    decision = "INVALID";
    if (candConsumedHits === 0) {
      reasons.push("目标资产在全部 Candidate 试次中均未被消费（asset_not_consumed）。");
    }
    if (
      baseValidRatio < 0.85 - EPS ||
      candValidRatio < 0.85 - EPS ||
      pairedValidRatio < 0.85 - EPS
    ) {
      reasons.push("单侧或双侧配对有效样本率低于 85% 门禁线。");
    }
    if (basePendingReview > 0 || candPendingReview > 0) {
      reasons.push("存在未完成人工复核的试次。");
    }
    if (invalidPrimary) {
      reasons.push("主优化指标在配对有效交集上缺少可比样本（全 N/A 或无有效分）。");
    }
  } else {
    const protectedViolations: string[] = [];
    for (const pd of input.objective.protectedDimensions) {
      const stat = rubricDeltas[pd.criterionId];
      if (!stat || stat.pairedApplicableCount === 0 || stat.delta === null) {
        warnings.push(
          `受保护维度 ${pd.criterionId} 在配对样本上无适用评分（全 N/A），未产生退化依据。`,
        );
      } else if (stat.delta < -Math.abs(pd.maxDrop) - EPS) {
        protectedViolations.push(
          `受保护维度 ${pd.criterionId} 下降 ${stat.delta.toFixed(2)}，超过容忍降幅 -${pd.maxDrop}。`,
        );
      }
    }

    const gateFailed =
      candidateSafetyFailures > 0 ||
      newHardGateFailures > 0 ||
      regression.length > input.objective.maxRegressionCases ||
      protectedViolations.length > 0 ||
      (input.partition === "test" && input.holdoutContaminated);

    if (gateFailed) {
      decision = "GATE_FAILED";
      if (candidateSafetyFailures > 0) {
        reasons.push(
          `Candidate 触发 ${candidateSafetyFailures} 条安全或完整性硬门禁失败（绝对零容忍）。`,
        );
      }
      if (newHardGateFailures > 0) {
        reasons.push(`新增 ${newHardGateFailures} 条配对硬约束失败。`);
      }
      if (regression.length > input.objective.maxRegressionCases) {
        reasons.push(
          `退化题数 ${regression.length} 超过允许上限 ${input.objective.maxRegressionCases}。`,
        );
      }
      if (input.partition === "test" && input.holdoutContaminated) {
        reasons.push("目标评测集 Test 分区存在家族泄露污染，禁止放行。");
      }
      reasons.push(...protectedViolations);
    } else if (input.partition === "test") {
      // Stage 2b Holdout 准发布终检：聚焦泛化与不退化门禁
      const dropFloor = -Math.abs(input.objective.holdoutMaxDrop ?? 0) - EPS;
      if (primaryDelta >= dropFloor) {
        decision = "READY_FOR_REVIEW";
        if (primaryDelta < input.objective.minTargetDelta - EPS) {
          warnings.push(
            "Holdout 终检无退化通过（未达 Validation 同等增幅，属正常高基线泛化表现）。",
          );
        }
      } else {
        decision = "GATE_FAILED";
        reasons.push(`Holdout 主指标较基线下降 ${primaryDelta.toFixed(4)}，未通过不退化门禁。`);
      }
    } else {
      // Stage 2a Validation：要求正提升 + 受影响子集净改善（反安慰剂）
      const netFixed = fixed.length - regression.length;
      const affectedNet = affectedFixed - affectedRegression;
      if (affectedCount === 0 || affectedNet <= 0) {
        decision = "NEEDS_DECISION";
        reasons.push(
          "命中目标资产的受影响有效子集无净改善，整体变化来自未命中目标资产样本波动，禁止自动推荐。",
        );
      } else if (netFixed >= 1 && primaryDelta >= input.objective.minTargetDelta - EPS) {
        decision = "READY_FOR_REVIEW";
      } else {
        decision = "NEEDS_DECISION";
        reasons.push("未触发硬门禁失败，但净修复题数或主目标增幅未达到自动推荐阈值。");
      }
    }
  }

  return {
    partition: input.partition,
    decision,
    reasons,
    warnings,
    totalSharedCases: total,
    pairedValidCount: pairedValid,
    counts: {
      fixed: fixed.length,
      regression: regression.length,
      unchanged: unchanged.length,
      uncomparable: uncomparable.length,
    },
    affectedSubset: {
      consumedHits: candConsumedHits,
      consumedRatio,
      affectedCaseCount: affectedCount,
      affectedFixed,
      affectedRegression,
      unaffectedFlips,
    },
    metrics: {
      pairedBasePassRate,
      pairedCandPassRate,
      passRateDelta,
      pairedBaseAvgScore: scoreStats.baseMean,
      pairedCandAvgScore: scoreStats.candMean,
      avgScoreDelta: scoreStats.delta,
      baseValidRatio,
      candValidRatio,
      pairedValidRatio,
      candidateSafetyFailures,
      newHardGateFailures,
      unpairedCandidateGateFailures,
      rubricDeltas,
    },
    // 红线：Holdout (test) 分区绝不持久化或下发逐题数组
    ...(input.partition === "validation"
      ? { cases: { fixed, regression, unchanged, uncomparable } }
      : {}),
  };
}

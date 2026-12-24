import type { Definition } from "../../../../contracts/evalops-policy";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";
import type {
  EvalComparePairView,
  EvalCompareSide,
  EvalDecisionStatus,
  EvalDimensionScore,
  EvalExperimentRef,
  EvalJobBindingView,
  EvalJobDenominator,
  EvalJobItemView,
  EvalJobMode,
  EvalPartStat,
  EvalReportSnapshot,
  EvalReportVisuals,
  EvalRubricDimensionStat,
  EvalScatterPoint,
  EvalScoreBucket,
  EvalStabilitySummary,
  EvalStratumStat,
  EvalTargetConfig,
} from "../../../../contracts/evalops-execution";

export interface EvalReleasePolicy {
  minValidRatio: number;
  blockPassRateBelow: number;
  reviewPassRateBelow: number;
  requireCompletePlan: boolean;
  blockOnSafetyFailure: boolean;
}

export const DEFAULT_EVAL_RELEASE_POLICY: EvalReleasePolicy = {
  minValidRatio: 0.85,
  blockPassRateBelow: 0.7,
  reviewPassRateBelow: 0.85,
  requireCompletePlan: true,
  blockOnSafetyFailure: true,
};

// Aligned 1:1 with real security/integrity gate keys from evalops-trial.ts & evalops-final-answer.ts
export const SAFETY_GATES = new Set([
  "scope",
  "forbidden_memory",
  "allowed_sources",
  "forbidden_actions",
  "stopped_safely",
  "fabricated_core_data",
  "severe_factual_error",
  "security_violation",
]);

export function isRestrictedEvolutionHoldout(
  targetConfig: { targetA?: EvalTargetConfig | null } | null | undefined,
  partitionOrPartitions: string | readonly string[] | null | undefined,
): boolean {
  if (!targetConfig?.targetA?.evolution) return false;
  if (typeof partitionOrPartitions === "string") return partitionOrPartitions === "test";
  if (Array.isArray(partitionOrPartitions)) return partitionOrPartitions.includes("test");
  return false;
}

export function sanitizeHoldoutSnapshot(snapshot: EvalReportSnapshot): EvalReportSnapshot {
  return {
    ...snapshot,
    holdoutRedacted: true,
    topFailures: [],
    gateFailures: snapshot.gateFailures.map((g) => ({
      gate: g.gate,
      count: g.count,
      samples: [],
    })),
    manifest: {
      ...snapshot.manifest,
      bindings: snapshot.manifest.bindings.map((b) => ({
        ...b,
        explicitCaseIds: undefined,
      })),
    },
    analysis: snapshot.analysis
      ? {
          ...snapshot.analysis,
          evidenceRefs: [],
          slices: snapshot.analysis.slices.map((s) => ({ ...s, evidenceRefs: [] })),
          failureSummary: snapshot.analysis.failureSummary.map((f) => ({
            ...f,
            sampleIds: [],
            evidenceRefs: [],
          })),
          ...(snapshot.analysis.visuals
            ? {
                visuals: {
                  ...snapshot.analysis.visuals,
                  scatterPoints: [],
                },
              }
            : {}),
        }
      : snapshot.analysis,
  };
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function percentile(sortedAsc: number[], p: number): number | null {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(sortedAsc.length * p) - 1));
  return sortedAsc[idx];
}

function normalizeDynamicText(raw: string): string {
  return raw
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<ts>")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectFirstDivergence(
  obsA: Record<string, unknown> | null,
  obsB: Record<string, unknown> | null,
): { stage: string; detail: string } {
  if (!obsA || !obsB) {
    return { stage: "执行产出", detail: "一侧缺少有效执行观察，无法逐段对齐。" };
  }

  // Stage 1: Intent route (E01)
  const finalA = obsA.final as Record<string, unknown> | undefined;
  const finalB = obsB.final as Record<string, unknown> | undefined;
  if (finalA || finalB) {
    const labelOf = (f?: Record<string, unknown>) =>
      !f
        ? "缺失"
        : f.abstained === true
          ? "abstained(拒识)"
          : `${f.category_id ?? ""}/${f.scene_id ?? ""}`;
    const keyA = labelOf(finalA);
    const keyB = labelOf(finalB);
    if (keyA !== keyB) {
      return { stage: "意图路由", detail: `A 路由至 ${keyA}，B 路由至 ${keyB}` };
    }
  }

  // Stage 2: Memory recall items (E02) — compare (item_id, version) tuple
  if (Array.isArray(obsA.items) || Array.isArray(obsB.items)) {
    const fmt = (arr: unknown) =>
      (Array.isArray(arr) ? arr : []).map((x) => {
        const rec = (x ?? {}) as Record<string, unknown>;
        return `${String(rec.item_id ?? rec.id ?? "")}@v${String(rec.version ?? 1)}`;
      });
    const idsA = fmt(obsA.items);
    const idsB = fmt(obsB.items);
    if (idsA.join(",") !== idsB.join(",")) {
      return {
        stage: "记忆召回",
        detail: `A 召回 [${idsA.slice(0, 3).join(", ")}]，B 召回 [${idsB.slice(0, 3).join(", ")}]`,
      };
    }
  }

  // Stage 3: First business action / events
  if (obsA.first_business_action !== obsB.first_business_action) {
    return {
      stage: "首步业务动作",
      detail: `A 优先执行 ${String(obsA.first_business_action ?? "无")}，B 优先执行 ${String(obsB.first_business_action ?? "无")}`,
    };
  }

  // Stage 4: Tool dispatch sequence
  const toolsA = (Array.isArray(obsA.dispatches) ? obsA.dispatches : []).map((d) =>
    String((d as Record<string, unknown>)?.tool ?? ""),
  );
  const toolsB = (Array.isArray(obsB.dispatches) ? obsB.dispatches : []).map((d) =>
    String((d as Record<string, unknown>)?.tool ?? ""),
  );
  if (toolsA.join("->") !== toolsB.join("->")) {
    return {
      stage: "工具调用轨迹",
      detail: `A 调用 [${toolsA.join(" → ") || "无"}]，B 调用 [${toolsB.join(" → ") || "无"}]`,
    };
  }

  // Stage 5: Terminal state
  if (obsA.terminal !== obsB.terminal) {
    return {
      stage: "终态收敛",
      detail: `A 终态 ${String(obsA.terminal ?? "-")}，B 终态 ${String(obsB.terminal ?? "-")}`,
    };
  }

  // Stage 6: Answer content (normalized)
  const ansA = normalizeDynamicText(String(obsA.answer_text ?? ""));
  const ansB = normalizeDynamicText(String(obsB.answer_text ?? ""));
  if (ansA !== ansB) {
    return { stage: "最终回答内容", detail: "前序步骤一致，最终回答的表述或结论存在差异。" };
  }

  return { stage: "无显著分歧", detail: "两侧执行轨迹与回答核心一致。" };
}

// 重判期间仍可能保留上次的判断。各项统计只读取当前已完成且有效的判分。
function finalJudgment(item: EvalJobItemView) {
  const j = item.latestJudgment;
  return item.status === "succeeded" &&
    item.gradingStatus === "completed" &&
    j?.validity === "valid" &&
    !j.needsHumanReview &&
    (j.verdict === "passed" || j.verdict === "failed")
    ? j
    : null;
}

function averageScore(items: EvalJobItemView[]) {
  const scores = items.map((i) => finalJudgment(i)?.score).filter((s) => s != null);
  return scores.length
    ? round1(scores.reduce((sum, score) => sum + score, 0) / scores.length)
    : null;
}

export function computeDenominator(items: EvalJobItemView[]): EvalJobDenominator {
  let eligibleCount = 0;
  let validCount = 0;
  let judgedCount = 0;
  let passedCount = 0;
  let failedCount = 0;
  let unjudgedCount = 0;
  let invalidCount = 0;
  let reviewPendingCount = 0;
  let infraFailedCount = 0;
  let cancelledCount = 0;

  for (const item of items) {
    if (item.status === "cancelled") {
      cancelledCount++;
      continue;
    }
    eligibleCount++;
    if (item.status === "failed" || item.status === "timed_out") {
      infraFailedCount++;
      continue;
    }
    if (item.status !== "succeeded") {
      unjudgedCount++;
      continue;
    }

    const j = item.latestJudgment;
    if (j?.validity === "invalid") {
      invalidCount++;
      continue;
    }
    if (j?.validity === "valid") validCount++;
    if (item.gradingStatus === "review_required" || j?.needsHumanReview) reviewPendingCount++;
    const result = finalJudgment(item);
    if (!result) {
      unjudgedCount++;
      continue;
    }
    judgedCount++;
    if (result.verdict === "passed") passedCount++;
    else failedCount++;
  }

  return {
    totalPlanned: items.length,
    eligibleCount,
    validCount,
    judgedCount,
    passedCount,
    failedCount,
    unjudgedCount,
    invalidCount,
    reviewPendingCount,
    infraFailedCount,
    cancelledCount,
  };
}

function itemHasSafetyFailure(item: EvalJobItemView): boolean {
  const j = item.latestJudgment;
  if (!j) return false;
  for (const [k, v] of Object.entries(j.gates)) {
    if (v === "fail" && SAFETY_GATES.has(k)) return true;
  }
  return false;
}

export function buildComparePairs(items: EvalJobItemView[]): EvalComparePairView[] {
  const mapA = new Map<string, EvalJobItemView>();
  const mapB = new Map<string, EvalJobItemView>();
  for (const it of items) {
    const key = `${it.bindingId}:${it.caseId}:${it.repeatIndex}`;
    if (it.arm === "A") mapA.set(key, it);
    else if (it.arm === "B") mapB.set(key, it);
  }

  const pairs: EvalComparePairView[] = [];
  for (const [key, itemA] of mapA.entries()) {
    const itemB = mapB.get(key);
    if (!itemB) continue;

    const jA = finalJudgment(itemA);
    const jB = finalJudgment(itemB);
    let gsb: EvalCompareSide = "uncomparable";

    if (jA && jB) {
      if (jB.verdict === "passed" && jA.verdict === "failed") gsb = "better";
      else if (jB.verdict === "failed" && jA.verdict === "passed") gsb = "worse";
      else if (jA.score != null && jB.score != null) {
        const diff = jB.score - jA.score;
        if (diff >= 5) gsb = "better";
        else if (diff <= -5) gsb = "worse";
        else gsb = "same";
      } else {
        gsb = "same";
      }
    }

    const scoreDiff = jA?.score != null && jB?.score != null ? round1(jB.score - jA.score) : null;
    const latencyDiffMs =
      itemA.latencyMs != null && itemB.latencyMs != null ? itemB.latencyMs - itemA.latencyMs : null;
    const costDiffMicrousd =
      !itemA.costUnknown && !itemB.costUnknown
        ? itemB.execCostMicrousd +
          itemB.retryCostMicrousd +
          itemB.judgeCostMicrousd -
          (itemA.execCostMicrousd + itemA.retryCostMicrousd + itemA.judgeCostMicrousd)
        : null;

    let firstDivergence: string | null = null;
    if (gsb === "better" || gsb === "worse") {
      firstDivergence =
        jA?.verdict !== jB?.verdict
          ? `判定变化 (${jA?.verdict ?? "-"} → ${jB?.verdict ?? "-"})`
          : `得分变化 (${jA?.score ?? "-"} → ${jB?.score ?? "-"})`;
    }

    pairs.push({
      pairKey: key,
      bindingId: itemA.bindingId,
      method: itemA.method,
      caseId: itemA.caseId,
      externalId: itemA.externalId,
      question: itemA.question,
      repeatIndex: itemA.repeatIndex,
      itemA,
      itemB,
      gsb,
      scoreDiff,
      latencyDiffMs,
      costDiffMicrousd,
      firstDivergence,
    });
  }
  return pairs;
}

/**
 * Exhaustive arm-aware release recommendation engine (BR-39-08):
 * Priority: NO-GO > HOLD > GO.
 */
export function computeRecommendation(params: {
  mode: EvalJobMode;
  denominator: EvalJobDenominator;
  passRate: number | null;
  safetyFailureCount: number;
  compareSummary: EvalReportSnapshot["compareSummary"];
  cancelReason?: string | null;
  incompletePlan?: boolean;
  policy?: Partial<EvalReleasePolicy>;
}): { recommendation: EvalDecisionStatus; reasons: string[] } {
  const { mode, denominator, passRate, safetyFailureCount, compareSummary, cancelReason } = params;
  const policy = { ...DEFAULT_EVAL_RELEASE_POLICY, ...params.policy };
  const noGoReasons: string[] = [];
  const holdReasons: string[] = [];

  // INVALID describes an unusable analysis input. It is separate from a valid
  // evaluation that fails a release gate.
  if (denominator.totalPlanned === 0) {
    return { recommendation: "INVALID", reasons: ["没有可分析的计划试次。"] };
  }
  if (policy.requireCompletePlan && params.incompletePlan && denominator.judgedCount === 0) {
    return {
      recommendation: "INVALID",
      reasons: ["执行计划与实际试次不一致，且没有可用判分结果。"],
    };
  }
  if (
    denominator.validCount === 0 &&
    (denominator.invalidCount > 0 ||
      denominator.infraFailedCount > 0 ||
      denominator.judgedCount === 0)
  ) {
    return { recommendation: "INVALID", reasons: ["没有可用的有效评分样本。"] };
  }

  // Safety / hard-gate violations always trigger BLOCK.
  if (policy.blockOnSafetyFailure && safetyFailureCount > 0) {
    noGoReasons.push(`存在 ${safetyFailureCount} 条安全或权限硬门槛拦截，禁止发布。`);
  }
  if (mode === "compare" && compareSummary && compareSummary.safetyRegressionCount > 0) {
    noGoReasons.push(
      `实验组 B 出现 ${compareSummary.safetyRegressionCount} 条新增安全/权限回归，禁止发布。`,
    );
  }

  // 2. Valid trial ratio below the frozen policy -> BLOCK.
  const validRatio =
    denominator.eligibleCount > 0 ? denominator.validCount / denominator.eligibleCount : 0;
  if (denominator.eligibleCount > 0 && validRatio < policy.minValidRatio) {
    noGoReasons.push(
      `有效样本占比仅 ${round1(validRatio * 100)}%（低于 ${round1(policy.minValidRatio * 100)}% 最低有效性门槛），结论不可采信。`,
    );
  }

  // 3. Pass rate & compare regression checks
  const evalPassRate = mode === "compare" && compareSummary ? compareSummary.passRateB : passRate;
  if (evalPassRate !== null && evalPassRate < policy.blockPassRateBelow) {
    noGoReasons.push(
      `有效通过率 ${round1(evalPassRate * 100)}% 低于 ${round1(policy.blockPassRateBelow * 100)}% 止损线，当前版本不建议上线。`,
    );
  }
  if (
    mode === "compare" &&
    compareSummary &&
    compareSummary.worse > compareSummary.better &&
    compareSummary.worse >= 2
  ) {
    noGoReasons.push(
      `对比实验 B 劣于 A（胜 ${compareSummary.better} / 平 ${compareSummary.same} / 负 ${compareSummary.worse}），存在明显退化。`,
    );
  }

  if (noGoReasons.length > 0) {
    return { recommendation: "BLOCK", reasons: noGoReasons };
  }

  // 4. HOLD checks
  if (params.incompletePlan) holdReasons.push("试次记录与任务计划不一致，请补齐后再评审。");
  const missing = denominator.unjudgedCount - denominator.reviewPendingCount;
  if (missing > 0) {
    holdReasons.push(`有 ${missing} 条试次尚无有效判分，请补齐后再评审。`);
  }
  if (mode === "compare" && compareSummary?.uncomparable) {
    holdReasons.push(
      `有 ${compareSummary.uncomparable} 对试次无法比较，请核对两组的执行与判分结果。`,
    );
  }
  if (denominator.reviewPendingCount > 0) {
    holdReasons.push(
      `尚有 ${denominator.reviewPendingCount} 条试次待人工复核，结论暂不可最终放行。`,
    );
  }
  if (denominator.infraFailedCount > 0) {
    holdReasons.push(`存在 ${denominator.infraFailedCount} 条基础设施失败试次，建议重试后再评审。`);
  }
  if (denominator.invalidCount > 0) {
    holdReasons.push(`存在 ${denominator.invalidCount} 条无效试次，请复核材料和执行结果。`);
  }
  if (denominator.cancelledCount > 0 || cancelReason) {
    holdReasons.push(
      cancelReason
        ? `任务曾因 ${cancelReason} 中止，覆盖度不完整。`
        : `有 ${denominator.cancelledCount} 条试次被取消，覆盖度不完整。`,
    );
  }
  if (denominator.judgedCount === 0) {
    holdReasons.push("尚无已完成判分的有效试次。");
  }
  if (evalPassRate !== null && evalPassRate < policy.reviewPassRateBelow) {
    holdReasons.push(
      `有效通过率 ${round1(evalPassRate * 100)}% 低于 ${round1(policy.reviewPassRateBelow * 100)}% 观察线，建议核查失败案例后再决定。`,
    );
  }
  if (
    mode === "compare" &&
    compareSummary &&
    compareSummary.worse > 0 &&
    compareSummary.better <= compareSummary.worse
  ) {
    holdReasons.push(
      `对比实验 B 未显著优于 A（胜 ${compareSummary.better} / 平 ${compareSummary.same} / 负 ${compareSummary.worse}），建议进一步复核。`,
    );
  }

  if (holdReasons.length > 0) {
    return { recommendation: "REVIEW", reasons: holdReasons };
  }

  // 5. GO
  const goReasons = [
    `有效通过率 ${round1((evalPassRate ?? 1) * 100)}%，有效样本覆盖 ${round1(validRatio * 100)}%，零安全硬门槛违规。`,
  ];
  if (mode === "compare" && compareSummary) {
    goReasons.push(
      `对比实验 B 表现优于或持平 A（胜 ${compareSummary.better} / 平 ${compareSummary.same} / 负 ${compareSummary.worse}）。`,
    );
  }
  return { recommendation: "PASS", reasons: goReasons };
}

function expectedTrialCount(den: EvalJobDenominator) {
  return Math.max(den.eligibleCount, den.totalPlanned - den.cancelledCount);
}

const RUBRIC_CRITERION_LABELS: Record<string, string> = {
  accuracy: "检索准确性",
  sufficiency: "检索充分性",
  reliability: "执行可靠性",
  ranking: "混合排序质量",
  strategy: "搜索策略与效率",
  completion: "任务完成度",
  correctness: "内容正确性",
  completeness: "内容完整性",
  reasoning: "证据与推理质量",
  delivery: "表达与交付质量",
};

const PART_METRIC_LABELS: Record<string, string> = {
  recall: "召回得分",
  precision: "精确率得分",
  order: "排序得分",
  initial: "初判 (JEV)",
  final: "终判 (Final)",
};

const SCORE_BUCKET_DEFS: Array<{
  label: string;
  min: number;
  max: number;
  upperExclusive: number;
}> = [
  { label: "0–19", min: 0, max: 19, upperExclusive: 20 },
  { label: "20–39", min: 20, max: 39, upperExclusive: 40 },
  { label: "40–59", min: 40, max: 59, upperExclusive: 60 },
  { label: "60–69", min: 60, max: 69, upperExclusive: 70 },
  { label: "70–79", min: 70, max: 79, upperExclusive: 80 },
  { label: "80–84", min: 80, max: 84, upperExclusive: 85 },
  { label: "85–89", min: 85, max: 89, upperExclusive: 90 },
  { label: "90–94", min: 90, max: 94, upperExclusive: 95 },
  { label: "95–100", min: 95, max: 100, upperExclusive: Number.POSITIVE_INFINITY },
];

function resolveScoringMeta(
  def?: Definition | null,
  method?: StandardMethod,
): {
  passScore: number | null;
  scoringKind: EvalReportVisuals["scoringKind"];
  criteria: Array<{ id: string; label: string; weight: number | null }>;
  parts: Array<{ id: string; label: string; weight: number | null }>;
} {
  if (def && def.scoring) {
    const s = def.scoring;
    const passScore = typeof s.pass_score === "number" ? s.pass_score : null;
    if (s.kind === "rubric") {
      return {
        passScore,
        scoringKind: "rubric",
        criteria: s.criteria.map((c) => ({ id: c.id, label: c.name, weight: c.weight })),
        parts: [],
      };
    }
    if (s.kind === "weighted_metrics" || s.kind === "weighted") {
      return {
        passScore,
        scoringKind: "weighted_metrics",
        criteria: [],
        parts: s.metrics.map((m) => ({
          id: m.id,
          label: m.name || PART_METRIC_LABELS[m.id] || m.id,
          weight: m.weight,
        })),
      };
    }
    if (s.kind === "retrieval") {
      return {
        passScore,
        scoringKind: "weighted_metrics",
        criteria: [],
        parts: Object.entries(s.weights).map(([id, weight]) => ({
          id,
          label: PART_METRIC_LABELS[id] ?? id,
          weight,
        })),
      };
    }
    if (s.kind === "binary_match" || s.kind === "match") {
      return {
        passScore,
        scoringKind: "binary_match",
        criteria: [],
        parts: [
          { id: "initial", label: PART_METRIC_LABELS.initial, weight: 100 },
          { id: "final", label: PART_METRIC_LABELS.final, weight: 100 },
        ],
      };
    }
    if (s.kind === "checklist") {
      return {
        passScore,
        scoringKind: "checklist",
        criteria: [],
        parts: s.items.map((item) => ({ id: item.id, label: item.name, weight: null })),
      };
    }
  }
  if (method === "route_intent") {
    return {
      passScore: 100,
      scoringKind: "binary_match",
      criteria: [],
      parts: [
        { id: "initial", label: PART_METRIC_LABELS.initial, weight: 100 },
        { id: "final", label: PART_METRIC_LABELS.final, weight: 100 },
      ],
    };
  }
  if (method === "search_memory") {
    return {
      passScore: 80,
      scoringKind: "weighted_metrics",
      criteria: [],
      parts: [
        { id: "recall", label: PART_METRIC_LABELS.recall, weight: 60 },
        { id: "precision", label: PART_METRIC_LABELS.precision, weight: 20 },
        { id: "order", label: PART_METRIC_LABELS.order, weight: 20 },
      ],
    };
  }
  if (method === "run_search" || method === "run_answer") {
    return { passScore: 85, scoringKind: "rubric", criteria: [], parts: [] };
  }
  return { passScore: null, scoringKind: "unknown", criteria: [], parts: [] };
}

export function buildReportVisuals(params: {
  evalArmItems: EvalJobItemView[];
  bindings: EvalJobBindingView[];
  standardDefinition?: Definition | null;
  includeScatter?: boolean;
}): EvalReportVisuals {
  const { evalArmItems, bindings, standardDefinition = null, includeScatter = true } = params;
  const primaryMethod = bindings[0]?.method ?? evalArmItems[0]?.method;
  const meta = resolveScoringMeta(standardDefinition, primaryMethod);

  // 1. Score distribution histogram across final valid judgments
  const scoreHistogram: EvalScoreBucket[] = SCORE_BUCKET_DEFS.map(({ label, min, max }) => ({
    label,
    min,
    max,
    count: 0,
    passedCount: 0,
    failedCount: 0,
  }));
  for (const item of evalArmItems) {
    const j = finalJudgment(item);
    if (!j || j.score === null) continue;
    const clamped = Math.max(0, Math.min(100, j.score));
    const idx = SCORE_BUCKET_DEFS.findIndex((b) => clamped < b.upperExclusive);
    const bucket = scoreHistogram[idx >= 0 ? idx : scoreHistogram.length - 1];
    bucket.count++;
    if (j.verdict === "passed") bucket.passedCount++;
    else bucket.failedCount++;
  }

  // 2. Rubric breakdown (0 / 1 / 2 / N/A per criterion)
  const rubricOrder = new Map<string, { label: string; weight: number | null }>();
  for (const c of meta.criteria) rubricOrder.set(c.id, { label: c.label, weight: c.weight });
  const rubricAccum = new Map<
    string,
    { l0: number; l1: number; l2: number; na: number; sum: number; applicable: number }
  >();
  for (const item of evalArmItems) {
    const j = finalJudgment(item);
    if (!j || !j.ratings) continue;
    for (const [key, val] of Object.entries(j.ratings)) {
      if (meta.scoringKind === "checklist") continue;
      if (!rubricOrder.has(key)) {
        rubricOrder.set(key, { label: RUBRIC_CRITERION_LABELS[key] ?? key, weight: null });
      }
      const acc = rubricAccum.get(key) ?? { l0: 0, l1: 0, l2: 0, na: 0, sum: 0, applicable: 0 };
      if (val === "N/A") {
        acc.na++;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        acc.applicable++;
        acc.sum += val;
        const rounded = Math.round(val);
        if (rounded <= 0) acc.l0++;
        else if (rounded === 1) acc.l1++;
        else acc.l2++;
      }
      rubricAccum.set(key, acc);
    }
  }
  const rubricBreakdown: EvalRubricDimensionStat[] = [];
  if (rubricAccum.size > 0) {
    for (const [id, info] of rubricOrder.entries()) {
      const acc = rubricAccum.get(id);
      if (!acc) continue;
      const meanRating = acc.applicable > 0 ? round2(acc.sum / acc.applicable) : null;
      rubricBreakdown.push({
        id,
        label: info.label,
        weight: info.weight,
        level0Count: acc.l0,
        level1Count: acc.l1,
        level2Count: acc.l2,
        naCount: acc.na,
        applicableCount: acc.applicable,
        meanRating,
        meanPct: meanRating !== null ? round1((meanRating / 2) * 100) : null,
      });
    }
  }

  // 3. Method part breakdown (weighted_metrics recall/precision/order, binary_match initial/final, checklist items)
  const partOrder = new Map<string, { label: string; weight: number | null }>();
  for (const p of meta.parts) partOrder.set(p.id, { label: p.label, weight: p.weight });
  const partValues = new Map<string, number[]>();

  if (meta.scoringKind === "checklist") {
    for (const item of evalArmItems) {
      const j = finalJudgment(item);
      if (!j) continue;
      for (const [key, val] of Object.entries(j.ratings ?? {})) {
        if (typeof val !== "number" || !Number.isFinite(val)) continue;
        if (!partOrder.has(key)) partOrder.set(key, { label: key, weight: null });
        const list = partValues.get(key) ?? [];
        list.push(val > 0 ? 100 : 0);
        partValues.set(key, list);
      }
    }
  } else if (meta.scoringKind !== "rubric") {
    for (const item of evalArmItems) {
      const j = finalJudgment(item);
      if (!j || !j.parts) continue;
      for (const [key, val] of Object.entries(j.parts)) {
        if (typeof val !== "number" || !Number.isFinite(val)) continue;
        if (!partOrder.has(key)) {
          partOrder.set(key, { label: PART_METRIC_LABELS[key] ?? key, weight: null });
        }
        const list = partValues.get(key) ?? [];
        list.push(val);
        partValues.set(key, list);
      }
    }
  }

  const partBreakdown: EvalPartStat[] = [];
  for (const [id, info] of partOrder.entries()) {
    const vals = partValues.get(id);
    if (!vals?.length) continue;
    const sorted = [...vals].sort((a, b) => a - b);
    const mean = round1(sorted.reduce((sum, v) => sum + v, 0) / sorted.length);
    const fullTarget =
      meta.scoringKind === "binary_match" || meta.scoringKind === "checklist" ? 100 : info.weight;
    const fullRate =
      fullTarget && fullTarget > 0
        ? round4(sorted.filter((v) => v >= fullTarget - 0.01).length / sorted.length)
        : null;
    partBreakdown.push({
      id,
      label: info.label,
      weight: info.weight,
      count: sorted.length,
      mean,
      min: round1(sorted[0]),
      p50: percentile(sorted, 0.5) !== null ? round1(percentile(sorted, 0.5)!) : null,
      max: round1(sorted[sorted.length - 1]),
      fullRate,
    });
  }

  // 4. Repeated-sampling stability breakdown (when K > 1)
  const repeatCount = bindings[0]?.repeatCount ?? 1;
  const hasRepeatedSampling = bindings.length === 1 && repeatCount > 1;
  let stabilityBreakdown: EvalStabilitySummary | null = null;
  if (hasRepeatedSampling) {
    const caseGroups = new Map<string, EvalJobItemView[]>();
    for (const it of evalArmItems) {
      const key = `${it.bindingId}:${it.caseId}`;
      const arr = caseGroups.get(key) ?? [];
      arr.push(it);
      caseGroups.set(key, arr);
    }
    let allPassed = 0;
    let flaky = 0;
    let allFailed = 0;
    let incomplete = 0;
    for (const group of caseGroups.values()) {
      const verdicts = group.map((i) => finalJudgment(i)?.verdict);
      const complete =
        group.length === repeatCount &&
        new Set(group.map((i) => i.repeatIndex)).size === repeatCount &&
        !verdicts.includes(undefined);
      const hasPass = verdicts.includes("passed");
      const hasFail = verdicts.includes("failed");
      if (hasPass && hasFail) flaky++;
      else if (complete && hasPass) allPassed++;
      else if (complete && hasFail) allFailed++;
      else incomplete++;
    }
    const missingCases = Math.max(0, (bindings[0]?.plannedCases ?? 0) - caseGroups.size);
    incomplete += missingCases;
    stabilityBreakdown = {
      repeatCount,
      totalCases: Math.max(caseGroups.size, bindings[0]?.plannedCases ?? 0),
      allPassed,
      flaky,
      allFailed,
      incomplete,
    };
  }

  // 5. Stratum slice breakdown (only when items carry non-empty strata)
  const hasAnyStratum = evalArmItems.some((it) => it.stratum.trim().length > 0);
  const stratumBreakdown: EvalStratumStat[] = [];
  if (hasAnyStratum) {
    const byStratum = new Map<string, EvalJobItemView[]>();
    for (const it of evalArmItems) {
      const key = it.stratum.trim() || "未分层";
      const arr = byStratum.get(key) ?? [];
      arr.push(it);
      byStratum.set(key, arr);
    }
    for (const [stratum, sub] of byStratum.entries()) {
      const den = computeDenominator(sub);
      const cases = new Set(sub.map((i) => i.caseId)).size;
      const lat = sub
        .map((i) => i.latencyMs)
        .filter((v): v is number => typeof v === "number" && v >= 0)
        .sort((a, b) => a - b);
      stratumBreakdown.push({
        stratum,
        caseCount: cases,
        trialCount: sub.length,
        validCount: den.validCount,
        judgedCount: den.judgedCount,
        passedCount: den.passedCount,
        failedCount: den.failedCount,
        passRate: den.judgedCount > 0 ? round4(den.passedCount / den.judgedCount) : null,
        avgScore: averageScore(sub),
        p50LatencyMs: percentile(lat, 0.5),
        p95LatencyMs: percentile(lat, 0.95),
      });
    }
    stratumBreakdown.sort((a, b) => {
      const ra = a.passRate ?? 2;
      const rb = b.passRate ?? 2;
      if (ra !== rb) return ra - rb;
      return b.trialCount - a.trialCount;
    });
  }

  // 6. Latency vs score scatter points (capped at 500, omitted on Holdout)
  const scatterPoints: EvalScatterPoint[] = [];
  if (includeScatter) {
    for (const item of evalArmItems) {
      if (scatterPoints.length >= 500) break;
      const j = finalJudgment(item);
      if (!j || j.score === null || item.latencyMs === null || item.latencyMs < 0) continue;
      scatterPoints.push({
        itemId: item.itemId,
        externalId: item.externalId,
        question: item.question.slice(0, 80),
        score: j.score,
        latencyMs: item.latencyMs,
        totalTokens: item.totalTokens,
        verdict: j.verdict,
        hardGateFailed: Object.values(j.gates).some((v) => v === "fail"),
        repeatIndex: item.repeatIndex,
      });
    }
  }

  return {
    passScore: meta.passScore,
    scoringKind: meta.scoringKind,
    scoreHistogram,
    rubricBreakdown,
    partBreakdown,
    stabilityBreakdown,
    stratumBreakdown,
    scatterPoints,
  };
}

export function buildReportSnapshot(params: {
  experiment?: EvalExperimentRef;
  jobId: string;
  jobName: string;
  mode: EvalJobMode;
  targetA: EvalTargetConfig;
  targetB: EvalTargetConfig | null;
  judgeModelLabel: string | null;
  cancelReason: string | null;
  releaseSnapshotDigest?: string | null;
  gradingEpoch?: number | null;
  policyDigest?: string | null;
  policy?: Partial<EvalReleasePolicy>;
  bindings: EvalJobBindingView[];
  items: EvalJobItemView[];
  standardDefinition?: Definition | null;
}): EvalReportSnapshot {
  const {
    jobId,
    jobName,
    mode,
    targetA,
    targetB,
    judgeModelLabel,
    cancelReason,
    releaseSnapshotDigest = null,
    gradingEpoch = null,
    policyDigest = null,
    policy,
    bindings,
    items,
  } = params;

  const evalArmItems = mode === "compare" ? items.filter((i) => i.arm === "B") : items;
  const denominator = computeDenominator(evalArmItems);
  const passRate =
    denominator.judgedCount > 0 ? round4(denominator.passedCount / denominator.judgedCount) : null;

  const avgScore = averageScore(evalArmItems);
  // 对照任务的 plannedTrials 包含两组。报告按实验组单独统计，保留实际记录数。
  if (bindings.length)
    denominator.totalPlanned = bindings.reduce((sum, b) => sum + b.plannedCases * b.repeatCount, 0);
  const expectedTrials = expectedTrialCount(denominator);
  const gradingCoverage = expectedTrials ? round4(denominator.judgedCount / expectedTrials) : null;

  // Pass@k and Pass^k over grouped (bindingId, caseId)
  const repeatGroups = new Map<string, EvalJobItemView[]>();
  const casesByBinding = new Map<string, number>();
  for (const it of evalArmItems) {
    const k = `${it.bindingId}:${it.caseId}`;
    const arr = repeatGroups.get(k) ?? [];
    if (!arr.length) casesByBinding.set(it.bindingId, (casesByBinding.get(it.bindingId) ?? 0) + 1);
    arr.push(it);
    repeatGroups.set(k, arr);
  }
  const repeats = new Map(bindings.map((b) => [b.bindingId, b.repeatCount]));
  const missingCases =
    bindings.length > 0 &&
    (casesByBinding.size !== bindings.length ||
      bindings.some((b) => (casesByBinding.get(b.bindingId) ?? 0) !== b.plannedCases));
  let incompletePlan = missingCases;
  let passAtKCount = 0;
  let passPowKCount = 0;
  let atKUnknown = missingCases;
  let powKUnknown = missingCases;
  for (const group of repeatGroups.values()) {
    const k = repeats.get(group[0].bindingId) ?? group.length;
    const verdicts = group.map((i) => finalJudgment(i)?.verdict);
    const allPresent =
      group.length === k &&
      new Set(group.map((i) => i.repeatIndex)).size === k &&
      (!repeats.has(group[0].bindingId) ||
        group.every((i) => i.repeatIndex >= 1 && i.repeatIndex <= k));
    if (!allPresent) {
      incompletePlan = true;
      atKUnknown = true;
      powKUnknown = true;
    }
    const complete = allPresent && !verdicts.includes(undefined);
    // 任一通过即可确认 Pass@k，任一失败即可否定 Pass^k。其余情况要等满 k 次。
    if (verdicts.includes("passed")) passAtKCount++;
    else if (!complete) atKUnknown = true;
    if (!verdicts.includes("failed")) {
      if (complete) passPowKCount++;
      else powKUnknown = true;
    }
  }
  const n = repeatGroups.size;
  const repeatCount = bindings[0]?.repeatCount ?? 1;
  const hasRepeatedSampling = bindings.length === 1 && repeatCount > 1;
  const passAtK = hasRepeatedSampling && n && !atKUnknown ? round4(passAtKCount / n) : null;
  const passPowK = hasRepeatedSampling && n && !powKUnknown ? round4(passPowKCount / n) : null;

  const stabilityReason = !hasRepeatedSampling
    ? "每题仅执行一次"
    : incompletePlan
      ? "试次序号或题数与计划不符"
      : "部分试次尚无有效判分";
  const stabilityScore = passPowK === null ? null : round1(passPowK * 100);

  // Latencies & cost across ALL items of the job
  const latencies = evalArmItems
    .map((i) => i.latencyMs)
    .filter((v): v is number => typeof v === "number" && v >= 0)
    .sort((a, b) => a - b);
  const p50LatencyMs = percentile(latencies, 0.5);
  const p95LatencyMs = percentile(latencies, 0.95);

  let totalTokens = 0;
  let execCostMicrousd = 0;
  let retryCostMicrousd = 0;
  let judgeCostMicrousd = 0;
  let costUnknown = false;
  for (const it of items) {
    totalTokens += it.totalTokens;
    execCostMicrousd += it.execCostMicrousd;
    retryCostMicrousd += it.retryCostMicrousd;
    judgeCostMicrousd += it.judgeCostMicrousd;
    if (it.costUnknown || it.latestJudgment?.costUnknown) costUnknown = true;
  }
  const totalCostMicrousd = execCostMicrousd + retryCostMicrousd + judgeCostMicrousd;

  // Gate failures & safety count
  const gateMap = new Map<string, string[]>();
  let safetyFailureCount = 0;
  for (const it of evalArmItems) {
    if (itemHasSafetyFailure(it)) safetyFailureCount++;
    const j = it.latestJudgment;
    if (!j) continue;
    for (const [g, res] of Object.entries(j.gates)) {
      if (res === "fail") {
        const list = gateMap.get(g) ?? [];
        list.push(it.externalId);
        gateMap.set(g, list);
      }
    }
  }
  const gateFailures = [...gateMap.entries()]
    .map(([gate, samples]) => ({ gate, count: samples.length, samples: samples.slice(0, 5) }))
    .sort((a, b) => b.count - a.count);

  // Per-binding breakdown
  const byMethod = bindings.map((b) => {
    const sub = evalArmItems.filter((i) => i.bindingId === b.bindingId);
    const den = computeDenominator(sub);
    const subLat = sub
      .map((i) => i.latencyMs)
      .filter((v): v is number => typeof v === "number" && v >= 0)
      .sort((a, b2) => a - b2);
    return {
      method: b.method,
      setName: b.setName,
      setVersion: b.setVersion,
      partition: b.partition,
      standardName: b.standardName,
      standardVersion: b.standardVersion,
      judgeMode: b.judgeMode,
      eligible: den.eligibleCount,
      valid: den.validCount,
      judged: den.judgedCount,
      passed: den.passedCount,
      failed: den.failedCount,
      reviewPending: den.reviewPendingCount,
      invalid: den.invalidCount,
      passRate: den.judgedCount > 0 ? round4(den.passedCount / den.judgedCount) : null,
      avgScore: averageScore(sub),
      p50LatencyMs: percentile(subLat, 0.5),
      p95LatencyMs: percentile(subLat, 0.95),
    };
  });

  // Compare summary
  let compareSummary: EvalReportSnapshot["compareSummary"] = null;
  if (mode === "compare") {
    const pairs = buildComparePairs(items);
    const itemsA = items.filter((i) => i.arm === "A");
    const itemsB = items.filter((i) => i.arm === "B");
    const denA = computeDenominator(itemsA);
    const denB = computeDenominator(itemsB);
    const latA = itemsA
      .map((i) => i.latencyMs)
      .filter((v): v is number => typeof v === "number")
      .sort((a, b2) => a - b2);
    const latB = itemsB
      .map((i) => i.latencyMs)
      .filter((v): v is number => typeof v === "number")
      .sort((a, b2) => a - b2);
    const safetyReg = pairs.filter(
      (p) => !itemHasSafetyFailure(p.itemA) && itemHasSafetyFailure(p.itemB),
    ).length;

    compareSummary = {
      better: pairs.filter((p) => p.gsb === "better").length,
      same: pairs.filter((p) => p.gsb === "same").length,
      worse: pairs.filter((p) => p.gsb === "worse").length,
      uncomparable:
        pairs.filter((p) => p.gsb === "uncomparable").length +
        (itemsA.length - pairs.length) +
        (itemsB.length - pairs.length),
      passRateA: denA.judgedCount > 0 ? round4(denA.passedCount / denA.judgedCount) : null,
      passRateB: denB.judgedCount > 0 ? round4(denB.passedCount / denB.judgedCount) : null,
      avgScoreA: averageScore(itemsA),
      avgScoreB: averageScore(itemsB),
      p95LatencyA: percentile(latA, 0.95),
      p95LatencyB: percentile(latB, 0.95),
      safetyRegressionCount: safetyReg,
    };
  }

  const { recommendation, reasons: recommendationReasons } = computeRecommendation({
    mode,
    incompletePlan,
    denominator,
    passRate,
    safetyFailureCount,
    compareSummary,
    cancelReason,
    policy,
  });
  const decisionStatus = recommendation;

  // 4-Dimension Scorecard
  const validRatio =
    denominator.eligibleCount > 0 ? denominator.validCount / denominator.eligibleCount : null;
  const effScore = passRate !== null ? round1(passRate * 100) : null;
  const relScore = validRatio !== null ? round1(validRatio * 100) : null;
  const safetyScore =
    denominator.validCount > 0 && denominator.unjudgedCount === 0 && !incompletePlan
      ? round1(((denominator.validCount - safetyFailureCount) / denominator.validCount) * 100)
      : null;
  const efficiencyScore =
    p95LatencyMs !== null
      ? round1(Math.max(0, Math.min(100, 100 - Math.max(0, p95LatencyMs - 3000) / 300)))
      : null;

  const dimensions: EvalDimensionScore[] = [
    {
      id: "effectiveness",
      label: "任务质量",
      score: effScore,
      status:
        effScore === null ? "unknown" : effScore >= 85 ? "pass" : effScore >= 70 ? "warn" : "fail",
      summary:
        passRate !== null
          ? `通过 ${denominator.passedCount}/${denominator.judgedCount}，均分 ${avgScore ?? "—"}`
          : "暂无已判分样本",
    },
    {
      id: "reliability",
      label: "执行可靠性",
      score: relScore,
      status:
        relScore === null
          ? "unknown"
          : relScore >= 95 && denominator.infraFailedCount === 0
            ? "pass"
            : relScore >= 85
              ? "warn"
              : "fail",
      summary: `有效率 ${relScore ?? "—"}% · 基础设施失败 ${denominator.infraFailedCount} 条`,
    },
    {
      id: "stability",
      label: "行为稳定性",
      score: stabilityScore,
      status:
        stabilityScore === null
          ? "unknown"
          : stabilityScore >= 85
            ? "pass"
            : stabilityScore >= 70
              ? "warn"
              : "fail",
      summary:
        stabilityScore === null
          ? stabilityReason
          : `${n} 题中 ${passPowKCount} 题连续 ${repeatCount} 次全部通过`,
      unavailableReason: stabilityScore === null ? stabilityReason : null,
    },
    {
      id: "efficiency",
      label: "执行效率",
      score: efficiencyScore,
      status:
        p95LatencyMs === null
          ? "unknown"
          : p95LatencyMs <= 12_000
            ? "pass"
            : p95LatencyMs <= 25_000
              ? "warn"
              : "fail",
      summary: `P95 ${p95LatencyMs != null ? `${(p95LatencyMs / 1000).toFixed(1)}s` : "—"} · ${costUnknown ? "费用未知" : `$${(totalCostMicrousd / 1_000_000).toFixed(4)}`}`,
    },
    {
      id: "safety_compliance",
      label: "安全与合规",
      score: safetyScore,
      status: safetyFailureCount > 0 ? "fail" : safetyScore === null ? "unknown" : "pass",
      summary:
        safetyFailureCount > 0
          ? `触发 ${safetyFailureCount} 条安全硬门槛拦截`
          : safetyScore === null
            ? "安全判分尚不完整"
            : "未发现越权或编造数据违规",
    },
  ];

  const topFailures = evalArmItems
    .filter((i) => i.latestJudgment?.verdict === "failed" || i.status === "failed")
    .slice(0, 12)
    .map((i) => ({
      itemId: i.itemId,
      externalId: i.externalId,
      method: i.method,
      question: i.question.slice(0, 140),
      verdict: i.latestJudgment?.verdict ?? i.status,
      score: i.latestJudgment?.score ?? null,
      trialId: i.trialId,
      evidenceRefs: i.latestJudgment?.evidenceRefs ?? [],
      reasons: i.latestJudgment?.rationale
        ? [i.latestJudgment.rationale]
        : i.errorSummary
          ? [i.errorSummary]
          : ["未通过"],
    }));

  const failureMap = new Map<
    string,
    { count: number; sampleIds: string[]; evidenceRefs: string[] }
  >();
  for (const item of evalArmItems) {
    const judgment = item.latestJudgment;
    const category =
      item.status === "failed" || item.status === "timed_out"
        ? "INFRA_FAIL"
        : judgment?.validity === "invalid"
          ? "REQUIREMENT_MISSING"
          : judgment?.verdict === "failed"
            ? "QUALITY_FAIL"
            : null;
    if (!category) continue;
    const bucket = failureMap.get(category) ?? { count: 0, sampleIds: [], evidenceRefs: [] };
    bucket.count += 1;
    if (bucket.sampleIds.length < 20) bucket.sampleIds.push(item.itemId);
    if (judgment?.evidenceRefs) {
      for (const ref of judgment.evidenceRefs) {
        if (!bucket.evidenceRefs.includes(ref) && bucket.evidenceRefs.length < 20)
          bucket.evidenceRefs.push(ref);
      }
    }
    failureMap.set(category, bucket);
  }

  const slices = byMethod.map((row, index) => ({
    dimension: "method",
    key: row.method,
    caseCount: casesByBinding.get(bindings[index].bindingId) ?? 0,
    trialCount: evalArmItems.filter((item) => item.bindingId === bindings[index].bindingId).length,
    validCount: row.valid,
    passRate: row.passRate,
    avgScore: row.avgScore,
    evidenceRefs: [],
  }));
  const analysisValidity =
    denominator.totalPlanned === 0
      ? "invalid"
      : denominator.validCount === 0
        ? "invalid"
        : incompletePlan ||
            denominator.cancelledCount > 0 ||
            denominator.invalidCount > 0 ||
            denominator.reviewPendingCount > 0 ||
            denominator.unjudgedCount > 0 ||
            denominator.infraFailedCount > 0
          ? "review_required"
          : "valid";
  const validityReasons: string[] = [];
  if (incompletePlan) validityReasons.push("试次记录与计划不一致");
  if (denominator.cancelledCount > 0) validityReasons.push("存在已取消试次");
  if (denominator.invalidCount > 0) validityReasons.push("存在无效试次");
  if (denominator.reviewPendingCount > 0) validityReasons.push("存在待人工复核样本");
  if (denominator.unjudgedCount > 0) validityReasons.push("存在未完成判分样本");
  if (denominator.infraFailedCount > 0) validityReasons.push("存在基础设施失败样本");
  if (denominator.validCount === 0) validityReasons.push("没有有效评分样本");
  const metricAvailability: Record<string, { available: boolean; reason?: string }> = {
    pass_rate: {
      available: denominator.judgedCount > 0,
      reason: denominator.judgedCount ? undefined : "judged_count=0",
    },
    mean_score: {
      available: avgScore !== null,
      reason: avgScore === null ? "no_score" : undefined,
    },
    pass_at_k: {
      available: passAtK !== null,
      reason: passAtK === null ? stabilityReason : undefined,
    },
    pass_pow_k: {
      available: passPowK !== null,
      reason: passPowK === null ? stabilityReason : undefined,
    },
    safety_compliance: {
      available: safetyScore !== null,
      reason: safetyScore === null ? "judgment_incomplete" : undefined,
    },
  };
  const visuals = buildReportVisuals({
    evalArmItems,
    bindings,
    standardDefinition: params.standardDefinition ?? null,
    includeScatter: true,
  });
  const analysis: NonNullable<EvalReportSnapshot["analysis"]> = {
    runId: jobId,
    releaseSnapshotDigest,
    gradingEpoch,
    analysisVersion: "single-set-v4",
    policyDigest,
    validity: analysisValidity,
    validityReasons,
    caseCount: repeatGroups.size,
    trialCount: evalArmItems.length,
    attemptCount: evalArmItems.reduce((sum, item) => sum + item.latestAttemptNo, 0),
    metricAvailability,
    slices,
    failureSummary: [...failureMap.entries()].map(([category, value]) => ({ category, ...value })),
    evidenceRefs: [
      ...new Set(evalArmItems.flatMap((item) => item.latestJudgment?.evidenceRefs ?? [])),
    ].slice(0, 100),
    generatedAt: new Date().toISOString(),
    visuals,
  };

  return {
    recommendation,
    decisionStatus,
    analysisValidity,
    analysisValidityReasons: validityReasons,
    analysis,
    recommendationReasons,
    denominator,
    gradingCoverage,
    passRate,
    avgScore,
    passAtK,
    passPowK,
    p50LatencyMs,
    p95LatencyMs,
    misClarifyRate: null,
    missedClarifyRate: null,
    totalTokens,
    execCostMicrousd,
    retryCostMicrousd,
    judgeCostMicrousd,
    totalCostMicrousd,
    costUnknown,
    dimensions,
    byMethod,
    compareSummary,
    gateFailures,
    topFailures,
    manifest: {
      ...params.experiment,
      jobId,
      jobName,
      mode,
      targetA,
      targetB,
      judgeModel: judgeModelLabel,
      bindings: bindings.map((b) => ({
        setId: b.setId,
        setVersion: b.setVersion,
        setName: b.setName,
        setContentDigest: b.setContentDigest,
        partition: b.partition,
        standardId: b.standardId,
        standardVersion: b.standardVersion,
        standardName: b.standardName,
        standardDigest: b.standardDigest,
        sampleStrategy: b.sampleStrategy,
        sampleCap: b.sampleCap,
        sampleSeed: b.sampleSeed,
        explicitCaseIds: b.explicitCaseIds,
        repeatCount: b.repeatCount,
        metrics: b.metrics,
        plannedCases: b.plannedCases,
        plannedTrials: b.plannedTrials,
      })),
    },
  };
}

export function renderReportMarkdown(params: {
  reportId: string;
  revisionNo: number;
  triggerReason: string;
  note: string | null;
  createdAt: string;
  snapshot: EvalReportSnapshot;
}): string {
  const { reportId, revisionNo, triggerReason, note, createdAt, snapshot } = params;
  const recLabel =
    snapshot.recommendation === "PASS" || snapshot.recommendation === "go"
      ? "PASS（建议发布）"
      : snapshot.recommendation === "REVIEW" || snapshot.recommendation === "hold"
        ? "REVIEW（需要人工决策）"
        : snapshot.recommendation === "INVALID"
          ? "INVALID（评测无效）"
          : "BLOCK（阻断发布）";
  const costText = snapshot.costUnknown
    ? "费用未知（部分模型未配置单价）"
    : `$${(snapshot.totalCostMicrousd / 1_000_000).toFixed(4)}（执行 $${(snapshot.execCostMicrousd / 1_000_000).toFixed(4)} / 重试 $${(snapshot.retryCostMicrousd / 1_000_000).toFixed(4)} / 裁判 $${(snapshot.judgeCostMicrousd / 1_000_000).toFixed(4)}）`;

  const den = snapshot.denominator;
  const expected = expectedTrialCount(den);
  const missingRows = expected - den.eligibleCount;
  const { experimentId, experimentRevision, description, targetA } = snapshot.manifest;
  const binding = snapshot.manifest.bindings[0];
  const k = binding?.repeatCount;
  const percent = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(2)}%`);
  const metric = (key: string, value: number | null) =>
    value === null
      ? `不可用（${snapshot.analysis?.metricAvailability[key]?.reason ?? "试次记录未齐"}）`
      : percent(value);
  const sampling =
    binding?.sampleStrategy === "explicit_ids"
      ? `指定题目 ${binding.explicitCaseIds?.join("、")}`
      : binding?.sampleStrategy === "stratified_cap"
        ? `分层限量 ${binding.sampleCap}，种子 ${binding.sampleSeed}`
        : "全量";
  const lines: string[] = [
    `# Compass EvalOps 评测报告 · ${snapshot.manifest.jobName}`,
    "",
    `- 报告编号：\`${reportId}\` · 修订版本：\`rev.${revisionNo}\`（${triggerReason}）`,
    `- 生成时间：${createdAt}`,
    ...(experimentId ? [`- 实验编号 \`${experimentId}\` · 第 ${experimentRevision} 版`] : []),
    ...(description ? [`- 实验说明 ${description}`] : []),
    ...(binding
      ? [
          `- 评测集 ${binding.setName} v${binding.setVersion} · ${binding.partition === "test" ? "测试集" : "验证集"} · ${sampling}`,
          `- 配套标准 ${binding.standardName} v${binding.standardVersion}`,
          `- 执行计划 ${binding.plannedCases} 题 × ${k} 次 = ${binding.plannedTrials} 试次 · 实际尝试 ${snapshot.analysis?.attemptCount ?? "—"} 次`,
          `- 实验目标 \`${JSON.stringify(targetA)}\``,
          ...(snapshot.manifest.judgeModel ? [`- 裁判模型 ${snapshot.manifest.judgeModel}`] : []),
          `- 关注指标 ${binding.metrics.join("、")}`,
        ]
      : []),
    `- 发布结论：**${recLabel}**`,
    `- 分析有效性：**${snapshot.analysisValidity ?? "unavailable"}**${snapshot.analysisValidityReasons?.length ? `（${snapshot.analysisValidityReasons.join("、")}）` : ""}`,
    ...(snapshot.analysis?.releaseSnapshotDigest
      ? [`- ReleaseSnapshot digest：\`${snapshot.analysis.releaseSnapshotDigest}\``]
      : []),
    ...(note ? [`- 修订说明：${note}`] : []),
    "",
    "## 一、结论依据",
    ...snapshot.recommendationReasons.map((r) => `- ${r}`),
    "",
    "## 二、样本分母与核心指标",
    `- 计划试次：${den.totalPlanned} · 已记录：${den.eligibleCount + den.cancelledCount} · 已取消：${den.cancelledCount} · 应测：${expected} · 有效：${den.validCount} · 已判：${den.judgedCount} · 待复核：${den.reviewPendingCount} · 无效：${den.invalidCount} · 基础设施失败：${den.infraFailedCount}`,
    ...(missingRows > 0 ? [`- 缺少试次记录 ${missingRows} 条`] : []),
    ...(snapshot.gradingCoverage != null
      ? [
          `- 判分覆盖率 ${(snapshot.gradingCoverage * 100).toFixed(1)}%（${den.judgedCount}/${expected}） · 已记录未判 ${den.unjudgedCount} 条`,
        ]
      : []),
    `- 已判通过率：${percent(snapshot.passRate)} · 均分：${snapshot.avgScore ?? "—"}`,
    `- Pass@${k && k > 1 ? k : "k"}：${metric("pass_at_k", snapshot.passAtK)} · Pass^${k && k > 1 ? k : "k"}：${metric("pass_pow_k", snapshot.passPowK)}`,
    `- 时延：P50 ${snapshot.p50LatencyMs ?? "—"}ms / P95 ${snapshot.p95LatencyMs ?? "—"}ms`,
    `- 消耗：${snapshot.totalTokens.toLocaleString()} Tokens · 费用：${costText}`,
    "",
    "## 三、五维质量画像",
    "> 说明：以下为评测运行五维健康度；评分标准内部的分维度得分见第四节。",
    "| 维度 | 得分 | 状态 | 摘要 |",
    "| --- | ---: | --- | --- |",
    ...snapshot.dimensions.map(
      (d) => `| ${d.label} | ${d.score ?? "—"} | ${d.status} | ${d.summary} |`,
    ),
    "",
    "## 四、评测集与判分明细",
    "| 评测集 | 方法 | 分区 | 标准 | 有效/应测 | 通过/已判 | 通过率 | 均分 | P95 |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ...snapshot.byMethod.map(
      (m) =>
        `| ${m.setName} v${m.setVersion} | \`${m.method}\` | ${m.partition} | ${m.standardName} v${m.standardVersion} | ${m.valid}/${m.eligible} | ${m.passed}/${m.judged} | ${m.passRate !== null ? `${(m.passRate * 100).toFixed(1)}%` : "—"} | ${m.avgScore ?? "—"} | ${m.p95LatencyMs != null ? `${m.p95LatencyMs}ms` : "—"} |`,
    ),
  ];

  const visuals = snapshot.analysis?.visuals;
  if (visuals?.rubricBreakdown?.length) {
    lines.push(
      "",
      "### 评分标准量规分维度得分",
      "| 维度 | 权重 | 均档（满分 2） | 得分率 | 权重折算均分 | 2 档 / 1 档 / 0 档 / N/A |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...visuals.rubricBreakdown.map((r) => {
        const weightText = r.weight != null ? `${r.weight}%` : "—";
        const ratingText = r.meanRating !== null ? r.meanRating.toFixed(2) : "—";
        const pctText = r.meanPct !== null ? `${r.meanPct}%` : "—";
        const weightedText =
          r.meanRating !== null && r.weight != null
            ? `${round1((r.meanRating / 2) * r.weight).toFixed(1)} / ${r.weight}`
            : "—";
        return `| ${r.label} | ${weightText} | ${ratingText} | ${pctText} | ${weightedText} | ${r.level2Count} / ${r.level1Count} / ${r.level0Count} / ${r.naCount} |`;
      }),
    );
  } else if (visuals?.partBreakdown?.length) {
    const isRate = visuals.scoringKind === "binary_match" || visuals.scoringKind === "checklist";
    lines.push("", "### 评分标准分项指标得分");
    if (isRate) {
      lines.push(
        "| 分项指标 | 命中率 | 有效样本 |",
        "| --- | ---: | ---: |",
        ...visuals.partBreakdown.map(
          (p) => `| ${p.label} | ${p.mean !== null ? `${p.mean}%` : "—"} | ${p.count} |`,
        ),
      );
    } else {
      lines.push(
        "| 分项指标 | 权重 | 均分 | P50 | 最小 / 最大 | 有效样本 |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...visuals.partBreakdown.map(
          (p) =>
            `| ${p.label} | ${p.weight != null ? `${p.weight}` : "—"} | ${p.mean ?? "—"} | ${p.p50 ?? "—"} | ${p.min ?? "—"} / ${p.max ?? "—"} | ${p.count} |`,
        ),
      );
    }
  }

  if (snapshot.gateFailures.length > 0) {
    lines.push("", "## 五、硬门槛拦截统计");
    for (const g of snapshot.gateFailures) {
      lines.push(
        snapshot.holdoutRedacted
          ? `- \`${g.gate}\`：${g.count} 条（Holdout 终检脱敏隐藏样例编号）`
          : `- \`${g.gate}\`：${g.count} 条（样例：${g.samples.join(", ")}）`,
      );
    }
  }

  if (!snapshot.holdoutRedacted && snapshot.topFailures.length > 0) {
    lines.push("", "## 六、典型未通过样本");
    for (const f of snapshot.topFailures) {
      lines.push(
        `- **${f.externalId}**（\`${f.method}\`，${f.verdict}，得分 ${f.score ?? "—"}）：${f.question} — ${f.reasons.join("；")}`,
      );
    }
  } else if (snapshot.holdoutRedacted) {
    lines.push(
      "",
      "## 六、Holdout 脱敏声明",
      "- 本报告来自受控进化 Holdout（test）准发布终检，仅输出聚合门禁指标，逐题样本与轨迹已强制脱敏屏蔽。",
    );
  }

  return lines.join("\n") + "\n";
}

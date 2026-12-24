import type { Definition } from "./evalops-policy";
import type { Check, Rating, StandardMethod, Verdict } from "./evalops-scoring";

export type EvalJobMode = "single" | "compare";
export type EvalJobStatus =
  | "queued"
  | "running"
  | "judging"
  | "review_required"
  | "completed"
  | "partial_failed"
  | "cancelled"
  | "failed";

export type EvalPartition = "validation" | "test";
export type EvalSampleStrategy = "full" | "stratified_cap" | "explicit_ids";
export type EvalMetric = "pass_rate" | "mean_score" | "pass_at_k" | "pass_pow_k";
export type EvalArm = "single" | "A" | "B";
/**
 * DecisionStatus is the persisted release decision for newly generated reports.
 * The lower-case values remain readable for historical revisions created before
 * the Analysis Plane contract was introduced.
 */
export type EvalDecisionStatus = "PASS" | "REVIEW" | "BLOCK" | "INVALID";
export type EvalRecommendation = EvalDecisionStatus | "go" | "hold" | "no_go";
export type EvalAnalysisValidity = "valid" | "review_required" | "invalid" | "unavailable";
export type EvalCompareSide = "better" | "same" | "worse" | "uncomparable";

export interface EvalTargetEvolutionConfig {
  task_id: string;
  task_code: string;
  stage:
    | "baseline_smoke"
    | "candidate_smoke"
    | "baseline_validation"
    | "candidate_validation"
    | "baseline_holdout"
    | "candidate_holdout";
  candidate_id?: string | null;
  candidate_code?: string | null;
  target_asset_type: "prompt" | "skill";
  target_asset_paths: string[];
  prompt_overrides?: Record<string, string>;
}

export interface EvalTargetConfig {
  label?: string;
  provider_id?: string | null;
  model_label?: string;
  prompt_snapshot_no?: number | null;
  prompt_label?: string;
  e01_mode?: "jev_with_flash" | "jev_only" | "flash_only";
  memory_top_k?: number;
  memory_policy?: "enabled" | "disabled";
  evolution?: EvalTargetEvolutionConfig | null;
}

export interface EvalJobBudget {
  max_concurrency: number;
  max_tokens: number;
  max_cost_microusd: number;
}

export interface EvalExecutionPromptOption {
  snapshotNo: number;
  generationId: number;
  label: string;
  createdAt: string;
  compatible: boolean;
}

export interface EvalExecutionModelOption {
  providerId: string;
  catalogId: string;
  apiModel: string;
  vendor: string;
  kind: "llm" | "decision";
  adapter: string;
  chatVisible: boolean;
  hasPricing: boolean;
}

export type EvalStandardDefault = { standardId: string; version: number };

export interface EvalExecutionSetOption {
  unavailableReason?: string;
  cases?: Array<{ caseId: string; externalId: string; partition: EvalPartition }>;
  defaultStandard?: EvalStandardDefault | null;
  requiresV4?: EvalPartition[];
  setId: string;
  version: number;
  name: string;
  method: StandardMethod;
  methodVersion: number;
  validation: number;
  test: number;
}

export interface EvalExecutionStandardOption {
  standardId: string;
  version: number;
  name: string;
  semver: string;
  method: StandardMethod;
  judgeMode: "rule" | "human" | "llm_judge";
  definition: Definition;
}

export interface EvalExecutionOptions {
  sets: EvalExecutionSetOption[];
  standards: EvalExecutionStandardOption[];
  models: EvalExecutionModelOption[];
  promptSnapshots: EvalExecutionPromptOption[];
  activeJobCount: number;
  maxActiveJobs: number;
}

export interface EvalBindingDraft {
  setId: string;
  setVersion: number;
  partition: EvalPartition;
  standardId: string;
  standardVersion: number;
  judgeMode?: "rule" | "llm_judge" | "human";
  sampleStrategy: EvalSampleStrategy;
  sampleCap?: number;
  sampleSeed?: string;
  explicitCaseIds?: string[];
  repeatCount: number;
  metrics: EvalMetric[];
}

export interface EvalPreflightInput {
  mode: "single";
  bindings: EvalBindingDraft[];
  targetA: EvalTargetConfig;
  targetB?: null;
  judgeProviderId?: string | null;
  budget: EvalJobBudget;
}

export interface EvalExperimentDraft extends EvalPreflightInput {
  name: string;
  description?: string;
  experimentId?: string;
  expectedRevision?: number;
}

export interface EvalExperiment {
  experimentId: string;
  revision: number;
  name: string;
  description: string;
  setName?: string;
  standardName?: string;
  latestReportId?: string | null;
  input: EvalPreflightInput;
  updatedAt: string;
}

export interface EvalExperimentRef {
  experimentId?: string;
  experimentRevision?: number;
  description?: string;
}

export interface EvalPreflightBindingSummary {
  setId: string;
  setVersion: number;
  setName: string;
  method: StandardMethod;
  partition: EvalPartition;
  standardId: string;
  standardVersion: number;
  standardName: string;
  judgeMode: "rule" | "human" | "llm_judge";
  totalInPartition: number;
  selectedCount: number;
  repeatCount: number;
  metrics: EvalMetric[];
  trialCount: number;
  needsJudgeModel: boolean;
  needsHumanReview: boolean;
  testExposureWarning: string | null;
}

export interface EvalPreflightResult {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  totalCases: number;
  totalTrials: number;
  estimatedTokens: number;
  estimatedCostMicrousd: number | null;
  costUnknown: boolean;
  needsJudgeModel: boolean;
  needsHumanReview: boolean;
  bindings: EvalPreflightBindingSummary[];
}

export interface EvalJobDenominator {
  totalPlanned: number;
  eligibleCount: number;
  validCount: number;
  judgedCount: number;
  passedCount: number;
  failedCount: number;
  unjudgedCount: number;
  invalidCount: number;
  reviewPendingCount: number;
  infraFailedCount: number;
  cancelledCount: number;
}

export interface EvalJobSummary extends EvalExperimentRef {
  jobId: string;
  name: string;
  mode: EvalJobMode;
  status: EvalJobStatus;
  methods: StandardMethod[];
  setNames: string[];
  partitions: EvalPartition[];
  recommendation: EvalRecommendation | null;
  passRate: number | null;
  avgScore: number | null;
  totalPlanned: number;
  completedTrials: number;
  reviewPendingCount: number;
  infraFailedCount: number;
  usedTokens: number;
  usedCostMicrousd: number;
  costUnknown: boolean;
  reportId: string | null;
  reportRevision: number | null;
  evolutionMeta?: {
    taskId: string;
    taskCode: string;
    stage: string;
    candidateId: string | null;
    candidateCode: string | null;
    targetAssetPath: string;
    targetAssetType: "prompt" | "skill";
  } | null;
  holdoutDetailMasked?: boolean;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface EvalJobBindingView {
  bindingId: string;
  setId: string;
  setVersion: number;
  setName: string;
  setContentDigest: string;
  partition: EvalPartition;
  method: StandardMethod;
  methodVersion: number;
  standardId: string;
  standardVersion: number;
  standardName: string;
  standardDigest: string;
  judgeMode: "rule" | "human" | "llm_judge";
  sampleStrategy: EvalSampleStrategy;
  sampleSeed: string | null;
  sampleCap: number | null;
  repeatCount: number;
  metrics: EvalMetric[];
  explicitCaseIds?: string[];
  plannedCases: number;
  plannedTrials: number;
}

export interface EvalJudgmentView {
  judgmentId: string;
  judgmentNo: number;
  source: "rule" | "llm_judge" | "human";
  judgeModel: string | null;
  promptVersion: string | null;
  verdict: Verdict;
  validity: "valid" | "invalid" | "unknown";
  score: number | null;
  gates: Record<string, Check>;
  checks: Record<string, Check>;
  parts: Record<string, number | null>;
  ratings: Record<string, Rating>;
  confidence: number | null;
  needsHumanReview: boolean;
  reviewReason: string | null;
  rationale: string;
  evidenceRefs: string[];
  costMicrousd: number;
  costUnknown: boolean;
  createdBy: string | null;
  createdAt: string;
}

export interface EvalJobItemView {
  itemId: string;
  bindingId: string;
  arm: EvalArm;
  caseId: string;
  caseVersion: number;
  externalId: string;
  question: string;
  method: StandardMethod;
  stratum: string;
  partition: EvalPartition;
  repeatIndex: number;
  trialId: string;
  status: string;
  gradingStatus: string;
  latestAttemptNo: number;
  failureCode: string | null;
  errorSummary: string | null;
  latencyMs: number | null;
  totalTokens: number;
  execCostMicrousd: number;
  retryCostMicrousd: number;
  judgeCostMicrousd: number;
  costUnknown: boolean;
  latestJudgment: EvalJudgmentView | null;
}

export interface EvalComparePairView {
  pairKey: string;
  bindingId: string;
  method: StandardMethod;
  caseId: string;
  externalId: string;
  question: string;
  repeatIndex: number;
  itemA: EvalJobItemView;
  itemB: EvalJobItemView;
  gsb: EvalCompareSide;
  scoreDiff: number | null;
  latencyDiffMs: number | null;
  costDiffMicrousd: number | null;
  firstDivergence: string | null;
}

export interface EvalJobDetail {
  job: EvalJobSummary & {
    budget: EvalJobBudget;
    targetA: EvalTargetConfig;
    targetB: EvalTargetConfig | null;
    judgeProviderId: string | null;
    judgeModelLabel: string | null;
    cancelReason: string | null;
    clonedFromJobId: string | null;
    regradeCount: number;
    execCostMicrousd: number;
    retryCostMicrousd: number;
    judgeCostMicrousd: number;
  };
  denominator: EvalJobDenominator;
  bindings: EvalJobBindingView[];
  items: EvalJobItemView[];
  pairs: EvalComparePairView[];
  methodBreakdown: Array<{
    method: StandardMethod;
    setName: string;
    standardName: string;
    total: number;
    valid: number;
    judged: number;
    passed: number;
    failed: number;
    reviewPending: number;
    passRate: number | null;
    avgScore: number | null;
  }>;
  failureBuckets: Array<{ code: string; count: number }>;
  liveReport: EvalReportSnapshot | null;
}

export interface EvalTrialDetailView {
  item: EvalJobItemView;
  visibleInput: Record<string, unknown>;
  environment: Record<string, unknown>;
  script: Record<string, unknown>[];
  goldExpected: Record<string, unknown>;
  standardDefinition: Definition;
  attempts: Array<{
    attemptNo: number;
    status: string;
    failureCode: string | null;
    errorSummary: string | null;
    latencyMs: number | null;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costMicrousd: number;
    costUnknown: boolean;
    startedAt: string;
    finishedAt: string | null;
  }>;
  selectedAttemptNo: number | null;
  observation: Record<string, unknown> | null;
  timeline: Array<Record<string, unknown>>;
  environmentManifest: Record<string, unknown>;
  judgments: EvalJudgmentView[];
}

export interface EvalComparePairDetailView {
  pair: EvalComparePairView;
  detailA: EvalTrialDetailView;
  detailB: EvalTrialDetailView;
  divergenceSummary: {
    stage: string;
    detail: string;
  };
}

export interface EvalDimensionScore {
  id: "effectiveness" | "efficiency" | "reliability" | "stability" | "safety" | "safety_compliance";
  label: string;
  score: number | null;
  status: "pass" | "warn" | "fail" | "unknown";
  summary: string;
  unavailableReason?: string | null;
}

export interface EvalScoreBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  passedCount: number;
  failedCount: number;
}

export interface EvalRubricDimensionStat {
  id: string;
  label: string;
  weight: number | null;
  level0Count: number;
  level1Count: number;
  level2Count: number;
  naCount: number;
  applicableCount: number;
  meanRating: number | null;
  meanPct: number | null;
}

export interface EvalPartStat {
  id: string;
  label: string;
  weight: number | null;
  count: number;
  mean: number | null;
  min: number | null;
  p50: number | null;
  max: number | null;
  fullRate: number | null;
}

export interface EvalStabilitySummary {
  repeatCount: number;
  totalCases: number;
  allPassed: number;
  flaky: number;
  allFailed: number;
  incomplete: number;
}

export interface EvalStratumStat {
  stratum: string;
  caseCount: number;
  trialCount: number;
  validCount: number;
  judgedCount: number;
  passedCount: number;
  failedCount: number;
  passRate: number | null;
  avgScore: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
}

export interface EvalScatterPoint {
  itemId: string;
  externalId: string;
  question: string;
  score: number;
  latencyMs: number;
  totalTokens: number;
  verdict: "passed" | "failed" | "unjudged";
  hardGateFailed: boolean;
  repeatIndex: number;
}

export interface EvalReportVisuals {
  passScore: number | null;
  scoringKind: "binary_match" | "weighted_metrics" | "rubric" | "checklist" | "unknown";
  scoreHistogram: EvalScoreBucket[];
  rubricBreakdown: EvalRubricDimensionStat[];
  partBreakdown: EvalPartStat[];
  stabilityBreakdown: EvalStabilitySummary | null;
  stratumBreakdown: EvalStratumStat[];
  scatterPoints: EvalScatterPoint[];
}

export interface EvalAnalysisSnapshot {
  runId: string;
  releaseSnapshotDigest: string | null;
  gradingEpoch: number | null;
  analysisVersion: string;
  policyDigest: string | null;
  validity: EvalAnalysisValidity;
  validityReasons: string[];
  caseCount: number;
  trialCount: number;
  attemptCount: number;
  metricAvailability: Record<string, { available: boolean; reason?: string }>;
  slices: Array<{
    dimension: string;
    key: string;
    caseCount: number;
    trialCount: number;
    validCount: number;
    passRate: number | null;
    avgScore: number | null;
    evidenceRefs: string[];
  }>;
  failureSummary: Array<{
    category: string;
    count: number;
    sampleIds: string[];
    evidenceRefs: string[];
  }>;
  evidenceRefs: string[];
  generatedAt: string;
  visuals?: EvalReportVisuals;
}

export interface EvalReportSnapshot {
  holdoutRedacted?: boolean;
  recommendation: EvalRecommendation;
  decisionStatus?: EvalDecisionStatus;
  analysisValidity?: EvalAnalysisValidity;
  analysisValidityReasons?: string[];
  analysis?: EvalAnalysisSnapshot;
  recommendationReasons: string[];
  denominator: EvalJobDenominator;
  /** 已完成有效判分的试次占应测试次的比例，历史快照可能没有此项。 */
  gradingCoverage?: number | null;
  passRate: number | null;
  avgScore: number | null;
  passAtK: number | null;
  passPowK: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  misClarifyRate: number | null;
  missedClarifyRate: number | null;
  totalTokens: number;
  execCostMicrousd: number;
  retryCostMicrousd: number;
  judgeCostMicrousd: number;
  totalCostMicrousd: number;
  costUnknown: boolean;
  dimensions: EvalDimensionScore[];
  byMethod: Array<{
    method: StandardMethod;
    setName: string;
    setVersion: number;
    partition: EvalPartition;
    standardName: string;
    standardVersion: number;
    judgeMode: string;
    eligible: number;
    valid: number;
    judged: number;
    passed: number;
    failed: number;
    reviewPending: number;
    invalid: number;
    passRate: number | null;
    avgScore: number | null;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
  }>;
  compareSummary: {
    better: number;
    same: number;
    worse: number;
    uncomparable: number;
    passRateA: number | null;
    passRateB: number | null;
    avgScoreA: number | null;
    avgScoreB: number | null;
    p95LatencyA: number | null;
    p95LatencyB: number | null;
    safetyRegressionCount: number;
  } | null;
  gateFailures: Array<{ gate: string; count: number; samples: string[] }>;
  topFailures: Array<{
    itemId: string;
    externalId: string;
    method: StandardMethod;
    question: string;
    verdict: string;
    score: number | null;
    reasons: string[];
    trialId?: string;
    evidenceRefs?: string[];
  }>;
  manifest: EvalExperimentRef & {
    jobId: string;
    jobName: string;
    mode: EvalJobMode;
    targetA: EvalTargetConfig;
    targetB: EvalTargetConfig | null;
    judgeModel: string | null;
    bindings: Array<{
      setId: string;
      setVersion: number;
      setName: string;
      setContentDigest: string;
      partition: EvalPartition;
      standardId: string;
      standardVersion: number;
      standardName: string;
      standardDigest: string;
      sampleStrategy: EvalSampleStrategy;
      sampleCap: number | null;
      sampleSeed: string | null;
      explicitCaseIds?: string[];
      repeatCount: number;
      metrics: EvalMetric[];
      plannedCases: number;
      plannedTrials: number;
    }>;
  };
}

export interface EvalReportSummary {
  reportId: string;
  jobId: string;
  jobName: string;
  mode: EvalJobMode;
  methods: StandardMethod[];
  latestRevisionNo: number;
  recommendation: EvalRecommendation;
  passRate: number | null;
  avgScore: number | null;
  totalCostMicrousd: number;
  costUnknown: boolean;
  validCount: number;
  eligibleCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvalReportRevisionView {
  revisionNo: number;
  triggerReason: string;
  note: string | null;
  recommendation: EvalRecommendation;
  snapshot: EvalReportSnapshot;
  createdBy: string;
  createdAt: string;
}

export interface EvalReportDetail {
  report: EvalReportSummary;
  revisions: EvalReportRevisionView[];
  selectedRevision: EvalReportRevisionView;
}

export type EvalPivotDimensionKey =
  | "intentCategory"
  | "intentScene"
  | "difficulty"
  | "stratum"
  | "scene"
  | "domain"
  | "historyTurns"
  | "memoryDependency"
  | "environment"
  | "risk"
  | "subsystems"
  | "answerType";

export interface EvalPivotDimensionMeta {
  key: EvalPivotDimensionKey;
  label: string;
  multi?: boolean;
  /** Distinct values in display order. */
  values: string[];
}

export interface EvalPivotMetricOption {
  key: string;
  label: string;
  unit: "pct" | "score" | "ms" | "count";
  higherIsBetter: boolean;
}

export interface EvalReportAnalyticsFact {
  itemId: string;
  caseId: string;
  externalId: string;
  question: string;
  repeatIndex: number;
  status: string;
  gradingStatus: string;
  verdict: "passed" | "failed" | "unjudged";
  validity: "valid" | "invalid" | "unknown";
  needsHumanReview: boolean;
  score: number | null;
  hardGateFailed: boolean;
  failedGates: string[];
  latencyMs: number | null;
  totalTokens: number;
  /** Rubric criteria normalized to 0..100 (or null when N/A / missing). */
  rubricScores: Record<string, number>;
  /** Weighted retrieval / binary match parts. */
  parts: Record<string, number>;
  /** Normalized Chinese labels per business dimension (single or multi-value arrays). */
  dimensions: Partial<Record<EvalPivotDimensionKey, string[]>>;
}

export interface EvalHoldoutSliceSummary {
  dimension: EvalPivotDimensionKey;
  label: string;
  buckets: Array<{
    key: string;
    trialCount: number;
    judgedCount: number;
    passedCount: number;
    passRate: number | null;
    avgScore: number | null;
    p95LatencyMs: number | null;
  }>;
}

export interface EvalReportAnalyticsResponse {
  reportId: string;
  revisionNo: number;
  method: StandardMethod;
  passScore: number | null;
  holdoutRedacted: boolean;
  dimensions: EvalPivotDimensionMeta[];
  metrics: EvalPivotMetricOption[];
  /** Empty on Holdout reports to enforce zero case-level leakage. */
  facts: EvalReportAnalyticsFact[];
  /** Populated only on Holdout reports (suppresses n < 3 small buckets). */
  holdoutSummaries?: EvalHoldoutSliceSummary[];
}

export interface EvalClonePrepared {
  draft: EvalExperimentDraft & { clonedFromJobId: string };
  driftWarnings: string[];
  driftBlockers: string[];
}

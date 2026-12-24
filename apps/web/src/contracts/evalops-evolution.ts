import { z } from "zod";

export const BADCASE_SOURCE_KINDS = [
  "prod_anomaly",
  "user_feedback",
  "eval_failure",
  "manual",
] as const;
export type BadcaseSourceKind = (typeof BADCASE_SOURCE_KINDS)[number];

export const BADCASE_FAILURE_TYPES = [
  "intent",
  "semantic",
  "retrieval",
  "sql",
  "reasoning",
  "tool",
  "output",
] as const;
export type BadcaseFailureType = (typeof BADCASE_FAILURE_TYPES)[number];

export const BADCASE_ROOT_CAUSE_CATEGORIES = [
  "prompt",
  "skill",
  "tool",
  "semantic_data",
  "model",
  "runtime",
] as const;
export type BadcaseRootCauseCategory = (typeof BADCASE_ROOT_CAUSE_CATEGORIES)[number];

export const BADCASE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type BadcaseSeverity = (typeof BADCASE_SEVERITIES)[number];

export const BADCASE_STATUSES = [
  "new",
  "analyzing",
  "pending_review",
  "confirmed",
  "rejected",
] as const;
export type BadcaseStatus = (typeof BADCASE_STATUSES)[number];

export const BADCASE_EVALUABILITIES = ["unassessed", "evaluable", "diagnostic_only"] as const;
export type BadcaseEvaluability = (typeof BADCASE_EVALUABILITIES)[number];

export const FEEDBACK_REASON_CODES = [
  "inaccurate_number",
  "metric_mismatch",
  "overclaim_reasoning",
  "delivery_gap",
  "other",
] as const;
export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

export const EVOLUTION_METHODS = ["run_answer", "run_search"] as const;
export type EvolutionMethod = (typeof EVOLUTION_METHODS)[number];

export const EVOLUTION_TASK_STATUSES = [
  "created",
  "generating",
  "evaluating",
  "candidate_selected",
  "human_review",
  "holdout_evaluating",
  "ready_for_release",
  "released",
  "failed",
  "rejected",
  "cancelled",
  "rolled_back",
] as const;
export type EvolutionTaskStatus = (typeof EVOLUTION_TASK_STATUSES)[number];

export const EVOLUTION_CANDIDATE_STATUSES = [
  "generated",
  "rejected_guardrail",
  "smoke_failed",
  "incomplete_eval",
  "evaluated",
  "selected",
  "released",
  "rejected",
] as const;
export type EvolutionCandidateStatus = (typeof EVOLUTION_CANDIDATE_STATUSES)[number];

export const EVOLUTION_EXPERIMENT_STAGES = [
  "baseline_smoke",
  "candidate_smoke",
  "baseline_validation",
  "candidate_validation",
  "baseline_holdout",
  "candidate_holdout",
] as const;
export type EvolutionExperimentStage = (typeof EVOLUTION_EXPERIMENT_STAGES)[number];

export type EvolutionDecision = "READY_FOR_REVIEW" | "NEEDS_DECISION" | "GATE_FAILED" | "INVALID";

export interface AnalysisRunFeedbackView {
  feedbackId: string;
  runId: string;
  attitude: "helpful" | "issue";
  reasonCode: FeedbackReasonCode | null;
  expectedBehavior: string;
  badcaseId: string | null;
  badcaseCode: string | null;
  canViewBadcases: boolean;
  createdAt: string;
  updatedAt: string;
}

export const SubmitAnalysisFeedbackSchema = z
  .object({
    attitude: z.enum(["helpful", "issue"]),
    reasonCode: z.enum(FEEDBACK_REASON_CODES).nullable().optional(),
    expectedBehavior: z.string().trim().max(4000).optional().default(""),
  })
  .superRefine((val, ctx) => {
    if (val.attitude === "issue" && !val.reasonCode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reasonCode"],
        message: "反馈存在问题时必须选择具体问题原因。",
      });
    }
  });

export interface BadcaseEvidenceItem {
  stepRef: string;
  reason: string;
}

export interface BadcaseAnalysisSnapshot {
  analysisId: string;
  badcaseId: string;
  providerId: string;
  modelLabel: string;
  isBadcase: boolean;
  failureType: BadcaseFailureType;
  rootCauseCategory: BadcaseRootCauseCategory;
  rootCauseDescription: string;
  affectedAssetType: "prompt" | "skill" | null;
  affectedAssetPath: string | null;
  evidence: BadcaseEvidenceItem[];
  severity: BadcaseSeverity;
  confidence: number;
  lowConfidence: boolean;
  suggestedAction: { type: string; description: string };
  createdBy: string;
  createdAt: string;
}

export interface BadcaseProposalView {
  proposalId: string;
  badcaseId: string;
  evaluability: "evaluable" | "diagnostic_only";
  targetSetId: string | null;
  targetSetName: string | null;
  targetSetVersion: number | null;
  createdCaseId: string | null;
  createdMembershipId: string | null;
  status: "promoted" | "diagnostic_only" | "rejected";
  note: string;
  createdBy: string;
  createdAt: string;
}

export interface BadcaseSummary {
  badcaseId: string;
  badcaseCode: string;
  sourceKind: BadcaseSourceKind;
  sourceRef: string;
  sourceRunId: string | null;
  sourceJobId: string | null;
  sourceJobItemId: string | null;
  sourceSetId: string | null;
  sourceCaseId: string | null;
  title: string;
  question: string;
  actualAnswer: string;
  expectedBehavior: string;
  failureType: BadcaseFailureType | null;
  rootCauseCategory: BadcaseRootCauseCategory | null;
  affectedAssetPath: string | null;
  severity: BadcaseSeverity;
  status: BadcaseStatus;
  evaluability: BadcaseEvaluability;
  promotedSetId: string | null;
  promotedCaseId: string | null;
  promotedMembershipId: string | null;
  latestAnalysisId: string | null;
  latestAnalysisConfidence: number | null;
  latestAnalysisLowConfidence: boolean | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BadcaseDetail extends BadcaseSummary {
  contextJson: Record<string, unknown>;
  analyses: BadcaseAnalysisSnapshot[];
  proposals: BadcaseProposalView[];
}

export interface BadcaseClusterSummary {
  affectedAssetPath: string | null;
  failureType: BadcaseFailureType | null;
  rootCauseCategory: BadcaseRootCauseCategory | null;
  totalCount: number;
  confirmedCount: number;
  pendingReviewCount: number;
  highestSeverity: BadcaseSeverity;
  latestUpdatedAt: string;
  sampleBadcaseIds: string[];
}

export interface EvolutionPromptAssetOption {
  path: string;
  assetType: "prompt" | "skill";
  version: number;
  sha256: string;
  editable: boolean;
  readOnlyReason: string | null;
  compatibleMethods: EvolutionMethod[];
  requiresDatabase: boolean;
  title: string;
  byteCount: number;
}

export interface EvolutionPromptAssetCatalog {
  snapshotNo: number;
  generationId: number;
  items: EvolutionPromptAssetOption[];
}

export interface EvolutionPromptAssetContent {
  snapshotNo: number;
  generationId: number;
  path: string;
  version: number;
  sha256: string;
  contextDigest: string;
  assetType: "prompt" | "skill";
  editable: boolean;
  readOnlyReason: string | null;
  compatibleMethods: EvolutionMethod[];
  requiresDatabase: boolean;
  body: string;
  siblingFiles: Record<string, string>;
}

export const EvolutionObjectiveSchema = z
  .object({
    primaryMetric: z.union([
      z.literal("pass_rate"),
      z.literal("avg_score"),
      z.string().regex(/^rubric_rating:[a-zA-Z0-9_.-]+$/),
    ]),
    minTargetDelta: z.number().min(0),
    maxRegressionCases: z.number().int().min(0).max(50).default(0),
    holdoutMaxDrop: z.number().min(0).max(10).default(0),
    protectedDimensions: z
      .array(
        z.object({
          criterionId: z.string().min(1).max(64),
          maxDrop: z.number().min(0).max(2),
        }),
      )
      .max(10)
      .default([]),
    smokeCap: z.number().int().min(1).max(50).default(10),
    smokeSeed: z.string().min(1).max(64).default("evo-smoke-v1"),
    candidatesPerRound: z.union([z.literal(2), z.literal(3)]).default(3),
  })
  .superRefine((val, ctx) => {
    if (val.primaryMetric === "pass_rate" && val.minTargetDelta > 0.5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["minTargetDelta"],
        message: "pass_rate 目标增幅须在 [0, 0.5] 范围内（小数比例）。",
      });
    } else if (val.primaryMetric === "avg_score" && val.minTargetDelta > 50) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["minTargetDelta"],
        message: "avg_score 目标增幅须在 [0, 50] 分范围内。",
      });
    } else if (val.primaryMetric.startsWith("rubric_rating:") && val.minTargetDelta > 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["minTargetDelta"],
        message: "量规分项维度目标增幅须在 [0, 2.0] 范围内。",
      });
    }
  });

export type EvolutionObjectiveConfig = z.infer<typeof EvolutionObjectiveSchema>;

export interface EvolutionRubricDeltaStat {
  baseMean: number | null;
  candMean: number | null;
  delta: number | null;
  pairedApplicableCount: number;
  baseNaCount: number;
  candNaCount: number;
}

export interface EvolutionComparisonCaseRow {
  caseId: string;
  externalCaseRef: string;
  questionSummary: string;
  baselineJobItemId: string;
  candidateJobItemId: string;
  baselineVerdict: string;
  candidateVerdict: string;
  baselineScore: number | null;
  candidateScore: number | null;
  affectedTargetAsset: boolean;
}

export interface EvolutionComparisonResult {
  partition: "validation" | "test";
  decision: EvolutionDecision;
  reasons: string[];
  warnings: string[];
  totalSharedCases: number;
  pairedValidCount: number;
  counts: {
    fixed: number;
    regression: number;
    unchanged: number;
    uncomparable: number;
  };
  affectedSubset: {
    consumedHits: number;
    consumedRatio: number;
    affectedCaseCount: number;
    affectedFixed: number;
    affectedRegression: number;
    unaffectedFlips: number;
  };
  metrics: {
    pairedBasePassRate: number;
    pairedCandPassRate: number;
    passRateDelta: number;
    pairedBaseAvgScore: number | null;
    pairedCandAvgScore: number | null;
    avgScoreDelta: number | null;
    baseValidRatio: number;
    candValidRatio: number;
    pairedValidRatio: number;
    candidateSafetyFailures: number;
    newHardGateFailures: number;
    unpairedCandidateGateFailures: number;
    rubricDeltas: Record<string, EvolutionRubricDeltaStat>;
  };
  /** 仅在 validation 分区存在；test (Holdout) 分区严格省略。 */
  cases?: {
    fixed: EvolutionComparisonCaseRow[];
    regression: EvolutionComparisonCaseRow[];
    unchanged: EvolutionComparisonCaseRow[];
    uncomparable: EvolutionComparisonCaseRow[];
  };
}

export interface EvolutionExperimentView {
  evoExpId: string;
  taskId: string;
  candidateId: string | null;
  candidateCode: string | null;
  roundNo: number;
  stage: EvolutionExperimentStage;
  queueOrder: number;
  status: "pending" | "dispatched" | "completed" | "failed" | "incomplete" | "cancelled";
  evalopsJobId: string | null;
  evalopsReportId: string | null;
  consumedHits: number | null;
  totalTrials: number | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionCandidateView {
  candidateId: string;
  taskId: string;
  roundNo: number;
  candidateCode: string;
  operation: "revise" | "skip";
  suggestedTargetPath: string | null;
  hypothesis: string;
  lessonSummary: string | null;
  candidateBody: string;
  contentSha256: string;
  diffUnified: string;
  guardrailPassed: boolean;
  guardrailErrors: string[];
  status: EvolutionCandidateStatus;
  smokeComparison: EvolutionComparisonResult | null;
  validationComparison: EvolutionComparisonResult | null;
  holdoutComparison: EvolutionComparisonResult | null;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionReviewChecklist {
  diffReviewed?: boolean;
  validationReviewed?: boolean;
  holdoutChecked?: boolean;
  rollbackPrepared?: boolean;
}

export interface EvolutionTaskSummary {
  taskId: string;
  taskCode: string;
  revision: number;
  name: string;
  description: string;
  targetAssetType: "prompt" | "skill";
  targetAssetPath: string;
  baselineSnapshotNo: number;
  baselineFileVersion: number;
  setId: string;
  setName: string;
  setVersion: number;
  method: EvolutionMethod;
  standardId: string;
  standardName: string;
  standardVersion: number;
  providerId: string;
  judgeProviderId: string;
  status: EvolutionTaskStatus;
  currentRound: number;
  maxRounds: number;
  selectedCandidateId: string | null;
  holdoutRunsCount: number;
  holdoutFailedLocked: boolean;
  holdoutContaminated: boolean;
  releasedSnapshotNo: number | null;
  rollbackSnapshotNo: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionTaskDetail extends EvolutionTaskSummary {
  baselineGenerationId: number;
  baselineFileSha256: string;
  baselineContextDigest: string;
  baselineBody: string;
  smokeCaseIds: string[];
  objectiveConfig: EvolutionObjectiveConfig;
  sourceBadcaseIds: string[];
  baselineSmokeJobId: string | null;
  baselineValidationJobId: string | null;
  baselineHoldoutJobId: string | null;
  humanGuidance: string;
  lastError: string | null;
  reviewChecklist: EvolutionReviewChecklist;
  reviewNote: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  previousSnapshotNo: number | null;
  releasedFileVersion: number | null;
  releasedBy: string | null;
  releasedAt: string | null;
  rollbackReason: string | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  setVersionHoldoutRuns: number;
  canRelease: boolean;
  candidates: EvolutionCandidateView[];
  experiments: EvolutionExperimentView[];
  sourceBadcases: BadcaseSummary[];
}

export interface EvolutionTaskPreflightResult {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  asset: EvolutionPromptAssetOption | null;
  validationCount: number;
  testCount: number;
  smokeCaseIds: string[];
  holdoutContaminated: boolean;
  setVersionHoldoutRuns: number;
}

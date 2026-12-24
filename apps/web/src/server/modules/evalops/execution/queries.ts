import "server-only";
import { createHash } from "node:crypto";
import {
  isV4Definition,
  requirements,
  type Definition,
} from "../../../../contracts/evalops-policy";
import type { OutputSchema } from "../../../../contracts/evalops-output-schema";
import type {
  EvalArm,
  EvalComparePairDetailView,
  EvalDecisionStatus,
  EvalExecutionModelOption,
  EvalExecutionOptions,
  EvalExecutionPromptOption,
  EvalExperimentRef,
  EvalJobBindingView,
  EvalMetric,
  EvalJobBudget,
  EvalJobDetail,
  EvalJobItemView,
  EvalJobStatus,
  EvalJobSummary,
  EvalJudgmentView,
  EvalPartition,
  EvalRecommendation,
  EvalReportDetail,
  EvalReportRevisionView,
  EvalReportSnapshot,
  EvalReportSummary,
  EvalTargetConfig,
  EvalTrialDetailView,
} from "../../../../contracts/evalops-execution";
import type { Check, Rating, StandardMethod, Verdict } from "../../../../contracts/evalops-scoring";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import type { Context } from "../sets/state";
import { listExperimentSets } from "./experiments";
import { executionEnvironment } from "./preflight";
import { options as standardOptions } from "../standards/resolve";
import type { AgentTrialDetailResponse } from "./agent-client";
import {
  buildComparePairs,
  buildReportSnapshot,
  buildReportVisuals,
  computeDenominator,
  DEFAULT_EVAL_RELEASE_POLICY,
  detectFirstDivergence,
  isRestrictedEvolutionHoldout,
  renderReportMarkdown,
  sanitizeHoldoutSnapshot,
} from "./report";

export const MAX_ACTIVE_JOBS_PER_WORKSPACE = 2;

// 运行任务只接受 v4 绑定和金标准。
export const boundGoldVersionSql = "gr.expected_schema_version AS expected_schema_version";

export interface JobTargetStorage extends EvalExperimentRef {
  requestDigest?: string;
  targetA: EvalTargetConfig;
  targetB?: EvalTargetConfig | null;
  judgeProviderId?: string | null;
  judgeModelLabel?: string | null;
  clonedFromJobId?: string | null;
  releaseSnapshotDigest?: string | null;
}

export interface BindingSnapshotStorage {
  dependencies?: Record<string, string>;
  setName: string;
  setContentDigest: string;
  standardName: string;
  standardDigest: string;
  standardDefinition: Definition;
  sampleStrategy: "full" | "stratified_cap" | "explicit_ids";
  sampleCap: number | null;
  sampleSeed: string | null;
  repeatCount: number;
  metrics: EvalMetric[];
  explicitCaseIds?: string[];
  memoryFixturesByCaseId?: Record<string, Record<string, unknown>[]>;
  sourceDigestByCaseId?: Record<string, string>;
  outputSchema?: OutputSchema;
}

function variantToArm(mode: "single" | "compare", variantId: string): EvalArm {
  if (mode === "single") return "single";
  return variantId === "candidate" ? "B" : "A";
}

const decisionAliases = {
  PASS: ["PASS", "go"],
  REVIEW: ["REVIEW", "hold"],
  BLOCK: ["BLOCK", "no_go"],
  INVALID: ["INVALID"],
} satisfies Record<EvalDecisionStatus, EvalRecommendation[]>;

function normalizeRecommendation(value: EvalRecommendation | null): EvalDecisionStatus | null {
  if (value === null) return null;
  return (
    (Object.keys(decisionAliases) as EvalDecisionStatus[]).find((key) =>
      decisionAliases[key].some((alias) => alias === value),
    ) ?? null
  );
}

function mapJudgmentRow(row: {
  judgment_id: string;
  judgment_no: number;
  source_kind: string;
  judge_model: string | null;
  judge_prompt_version: string | null;
  verdict: string;
  validity: string;
  score: string | number | null;
  confidence: string | number | null;
  review_trigger: string | null;
  gates_json: Record<string, Check>;
  checks_json: Record<string, Check>;
  parts_json: Record<string, number | null>;
  ratings_json: Record<string, Rating> | null;
  rationale: string;
  evidence_refs_json: string[];
  judge_cost_microusd: string | number;
  judge_cost_unknown: boolean;
  reviewer_name: string | null;
  created_at: string;
  grading_status?: string | null;
}): EvalJudgmentView {
  return {
    judgmentId: row.judgment_id,
    judgmentNo: Number(row.judgment_no),
    source:
      row.source_kind === "human_review" ? "human" : (row.source_kind as "rule" | "llm_judge"),
    judgeModel: row.judge_model,
    promptVersion: row.judge_prompt_version,
    verdict: row.verdict as Verdict,
    validity: row.validity as "valid" | "invalid" | "unknown",
    score: row.score !== null && row.score !== undefined ? Number(row.score) : null,
    gates: row.gates_json ?? {},
    checks: row.checks_json ?? {},
    parts: row.parts_json ?? {},
    ratings: row.ratings_json ?? {},
    confidence:
      row.confidence !== null && row.confidence !== undefined ? Number(row.confidence) : null,
    needsHumanReview: row.grading_status
      ? row.grading_status === "review_required"
      : Boolean(row.review_trigger) &&
        row.review_trigger !== "judge_failed" &&
        row.source_kind !== "human_review",
    reviewReason: row.review_trigger,
    rationale: row.rationale ?? "",
    evidenceRefs: Array.isArray(row.evidence_refs_json) ? row.evidence_refs_json : [],
    costMicrousd: Number(row.judge_cost_microusd ?? 0),
    costUnknown: Boolean(row.judge_cost_unknown),
    createdBy: row.reviewer_name,
    createdAt: row.created_at,
  };
}

export async function readAdmission(ctx: Context) {
  const {
    rows: [row],
  } = await ctx.db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM web.evalops_job
     WHERE tenant_id=$1 AND workspace_id=$2 AND status IN ('queued','running')`,
    [ctx.scope.tenantId, ctx.scope.workspaceId],
  );
  return { activeJobCount: row.cnt, maxActiveJobs: MAX_ACTIVE_JOBS_PER_WORKSPACE };
}

export async function readExecutionOptions(
  ctx: Context,
  agentAssets: {
    models: EvalExecutionModelOption[];
    promptSnapshots: EvalExecutionPromptOption[];
  },
): Promise<EvalExecutionOptions> {
  const preview = await standardOptions(ctx);
  const standards = preview.standards.flatMap((s) => {
    const def = s.definition;
    if (!isV4Definition(def)) return [];
    const method: StandardMethod = def.applicable_methods[0] ?? "run_answer";
    const req = requirements(def, method);
    return [
      {
        standardId: s.standardId,
        version: s.version,
        name: def.name,
        semver: def.semver,
        method,
        judgeMode: req.mode,
        definition: def,
      },
    ];
  });

  return {
    sets: await listExperimentSets(ctx, standards),
    standards,
    models: agentAssets.models,
    promptSnapshots: agentAssets.promptSnapshots,
    ...(await readAdmission(ctx)),
  };
}

function extractEvolutionMeta(targetConfig: JobTargetStorage | null | undefined) {
  const evo = targetConfig?.targetA?.evolution;
  if (!evo) return null;
  return {
    taskId: evo.task_id,
    taskCode: evo.task_code,
    stage: evo.stage,
    candidateId: evo.candidate_id ?? null,
    candidateCode: evo.candidate_code ?? null,
    targetAssetPath: evo.target_asset_paths[0] ?? "",
    targetAssetType: evo.target_asset_type,
  };
}

export async function isJobRestrictedHoldout(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
): Promise<boolean> {
  const { rows } = await db.query<{ target_config: JobTargetStorage; has_test: boolean }>(
    `SELECT j.target_config,
            EXISTS(
              SELECT 1 FROM web.evalops_job_binding b
              WHERE b.tenant_id = j.tenant_id
                AND b.workspace_id = j.workspace_id
                AND b.job_id = j.job_id
                AND b.partition = 'test'
            ) AS has_test
     FROM web.evalops_job j
     WHERE j.tenant_id = $1 AND j.workspace_id = $2 AND j.job_id = $3`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  if (!rows[0]) return false;
  return isRestrictedEvolutionHoldout(
    rows[0].target_config,
    rows[0].has_test ? "test" : "validation",
  );
}

export async function listJobs(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  filters: {
    q?: string;
    status?: string;
    mode?: string;
    experimentId?: string;
    origin?: "all" | "experiment" | "evolution";
  } = {},
): Promise<{ items: EvalJobSummary[] }> {
  const { rows } = await db.query<{
    job_id: string;
    experiment_id: string | null;
    experiment_revision: number | null;
    description: string | null;
    target_config: JobTargetStorage;
    name: string;
    comparison_mode: "single" | "compare";
    status: EvalJobStatus;
    created_by_name: string;
    created_at: string;
    finished_at: string | null;
    methods: StandardMethod[] | null;
    set_names: string[] | null;
    partitions: EvalPartition[] | null;
    total_planned: number;
    completed_trials: number;
    review_pending: number;
    infra_failed: number;
    used_tokens: string;
    used_cost: string;
    cost_unknown: boolean;
    passed_cnt: number;
    judged_cnt: number;
    avg_score: string | null;
    report_id: string | null;
    report_revision: number | null;
    recommendation: EvalRecommendation | null;
  }>(
    `SELECT j.job_id,
            j.target_config->>'experimentId' AS experiment_id,
            (j.target_config->>'experimentRevision')::int AS experiment_revision,
            j.target_config->>'description' AS description,
            j.target_config,
            j.name,
            j.comparison_mode,
            j.status,
            u.display_name AS created_by_name,
            to_char(j.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(j.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finished_at,
            b.methods,
            b.set_names,
            b.partitions,
            COALESCE(it.total_planned, 0)::int AS total_planned,
            COALESCE(it.completed_trials, 0)::int AS completed_trials,
            COALESCE(it.review_pending, 0)::int AS review_pending,
            COALESCE(it.infra_failed, 0)::int AS infra_failed,
            COALESCE(it.used_tokens, 0)::text AS used_tokens,
            COALESCE(it.used_cost, 0)::text AS used_cost,
            COALESCE(it.cost_unknown, false) AS cost_unknown,
            COALESCE(it.passed_cnt, 0)::int AS passed_cnt,
            COALESCE(it.judged_cnt, 0)::int AS judged_cnt,
            it.avg_score::text AS avg_score,
            r.report_id,
            r.latest_revision AS report_revision,
            rr.recommendation
     FROM web.evalops_job j
     JOIN web.app_user u ON u.id = j.created_by
     LEFT JOIN LATERAL (
       SELECT array_agg(DISTINCT jb.method) AS methods,
              array_agg(DISTINCT jb.binding_snapshot->>'setName') AS set_names,
              array_agg(DISTINCT jb.partition) AS partitions
       FROM web.evalops_job_binding jb
       WHERE jb.job_id = j.job_id
     ) b ON true
     LEFT JOIN LATERAL (
       SELECT count(*) AS total_planned,
              count(*) FILTER (WHERE i.execution_status IN ('succeeded','failed','timed_out','cancelled')) AS completed_trials,
              count(*) FILTER (WHERE i.grading_status = 'review_required') AS review_pending,
              count(*) FILTER (WHERE i.execution_status IN ('failed','timed_out')) AS infra_failed,
              SUM(i.total_tokens) AS used_tokens,
              SUM(i.exec_cost_microusd + i.retry_cost_microusd + i.judge_cost_microusd) AS used_cost,
              BOOL_OR(i.cost_unknown OR COALESCE(jg.judge_cost_unknown, false)) AS cost_unknown,
              count(*) FILTER (
                WHERE (j.comparison_mode = 'single' OR i.variant_id = 'candidate')
                  AND jg.validity = 'valid'
                  AND i.grading_status = 'completed'
                  AND i.execution_status = 'succeeded'
                  AND jg.verdict = 'passed'
              ) AS passed_cnt,
              count(*) FILTER (
                WHERE (j.comparison_mode = 'single' OR i.variant_id = 'candidate')
                  AND jg.validity = 'valid'
                  AND i.grading_status = 'completed'
                  AND i.execution_status = 'succeeded'
                  AND jg.verdict IN ('passed','failed')
              ) AS judged_cnt,
              AVG(jg.score) FILTER (
                WHERE (j.comparison_mode = 'single' OR i.variant_id = 'candidate')
                  AND jg.validity = 'valid'
                  AND i.grading_status = 'completed'
                  AND i.execution_status = 'succeeded'
                  AND jg.verdict IN ('passed','failed')
                  AND jg.score IS NOT NULL
              ) AS avg_score
       FROM web.evalops_job_item i
       LEFT JOIN web.evalops_judgment jg ON jg.judgment_id = i.active_judgment_id
       WHERE i.job_id = j.job_id
     ) it ON true
     LEFT JOIN web.evalops_report r ON r.job_id = j.job_id
     LEFT JOIN web.evalops_report_revision rr
       ON rr.report_id = r.report_id AND rr.revision = r.latest_revision
     WHERE j.tenant_id = $1 AND j.workspace_id = $2
       AND ($3::text IS NULL OR strpos(lower(j.name || ' ' || j.job_code), lower($3)) > 0)
       AND ($4::text IS NULL OR j.status = $4)
       AND ($5::text IS NULL OR j.comparison_mode = $5)
       AND ($6::text IS NULL OR j.target_config->>'experimentId' = $6)
       AND (
         $7::text IS NULL OR $7 = 'all'
         OR ($7 = 'evolution' AND (j.target_config #> '{targetA,evolution}') IS NOT NULL)
         OR ($7 = 'experiment' AND (j.target_config #> '{targetA,evolution}') IS NULL)
       )
     ORDER BY j.created_at DESC, j.job_id DESC
     LIMIT 100`,
    [
      scope.tenantId,
      scope.workspaceId,
      filters.q?.trim() || null,
      filters.status || null,
      filters.mode || null,
      filters.experimentId || null,
      filters.origin || null,
    ],
  );

  return {
    items: rows.map((r) => ({
      jobId: r.job_id,
      ...(r.experiment_id ? { experimentId: r.experiment_id } : {}),
      ...(r.experiment_revision !== null ? { experimentRevision: r.experiment_revision } : {}),
      ...(r.description ? { description: r.description } : {}),
      name: r.name,
      mode: r.comparison_mode,
      status: r.status,
      methods: r.methods ?? [],
      setNames: (r.set_names ?? []).filter(Boolean),
      partitions: r.partitions ?? [],
      recommendation: normalizeRecommendation(r.recommendation),
      passRate:
        r.judged_cnt > 0 ? Math.round((r.passed_cnt / r.judged_cnt) * 10_000) / 10_000 : null,
      avgScore: r.avg_score !== null ? Math.round(Number(r.avg_score) * 10) / 10 : null,
      totalPlanned: r.total_planned,
      completedTrials: r.completed_trials,
      reviewPendingCount: r.review_pending,
      infraFailedCount: r.infra_failed,
      usedTokens: Number(r.used_tokens ?? 0),
      usedCostMicrousd: Number(r.used_cost ?? 0),
      costUnknown: Boolean(r.cost_unknown),
      reportId: r.report_id,
      reportRevision: r.report_revision,
      evolutionMeta: extractEvolutionMeta(r.target_config),
      holdoutDetailMasked: isRestrictedEvolutionHoldout(r.target_config, r.partitions),
      createdBy: r.created_by_name,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    })),
  };
}

export async function readJobDetailInternal(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
): Promise<EvalJobDetail & { restrictedHoldout: boolean }> {
  const { rows: jRows } = await db.query<{
    job_id: string;
    name: string;
    comparison_mode: "single" | "compare";
    status: EvalJobStatus;
    cancel_reason: string | null;
    judgment_epoch: number;
    target_config: JobTargetStorage;
    budget_config: EvalJobBudget;
    created_by_name: string;
    created_at: string;
    finished_at: string | null;
    report_id: string | null;
    report_revision: number | null;
    recommendation: EvalRecommendation | null;
  }>(
    `SELECT j.job_id, j.name, j.comparison_mode, j.status, j.cancel_reason,
            j.judgment_epoch, j.target_config, j.budget_config,
            u.display_name AS created_by_name,
            to_char(j.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(j.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finished_at,
            r.report_id, r.latest_revision AS report_revision, rr.recommendation
     FROM web.evalops_job j
     JOIN web.app_user u ON u.id = j.created_by
     LEFT JOIN web.evalops_report r ON r.job_id = j.job_id
     LEFT JOIN web.evalops_report_revision rr
       ON rr.report_id = r.report_id AND rr.revision = r.latest_revision
     WHERE j.tenant_id = $1 AND j.workspace_id = $2 AND j.job_id = $3`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  const jobRow = jRows[0];
  if (!jobRow) reject("not_found", "评测任务不存在。");

  const { rows: bRows } = await db.query<{
    binding_id: string;
    set_id: string;
    set_version: number;
    method: StandardMethod;
    method_version: number;
    partition: EvalPartition;
    standard_id: string;
    standard_version: number;
    judge_mode: "rule" | "human" | "llm_judge";
    sample_count: number;
    binding_snapshot: BindingSnapshotStorage;
  }>(
    `SELECT binding_id, set_id, set_version, method, method_version, partition,
            standard_id, standard_version, judge_mode, sample_count, binding_snapshot
     FROM web.evalops_job_binding
     WHERE tenant_id = $1 AND workspace_id = $2 AND job_id = $3
     ORDER BY created_at ASC`,
    [scope.tenantId, scope.workspaceId, jobId],
  );

  const armFactor = jobRow.comparison_mode === "compare" ? 2 : 1;
  const bindings: EvalJobBindingView[] = bRows.map((b) => {
    const snap = b.binding_snapshot;
    const rep = snap.repeatCount ?? 1;
    return {
      bindingId: b.binding_id,
      setId: b.set_id,
      setVersion: b.set_version,
      setName: snap.setName,
      setContentDigest: snap.setContentDigest,
      partition: b.partition,
      method: b.method,
      methodVersion: b.method_version,
      standardId: b.standard_id,
      standardVersion: b.standard_version,
      standardName: snap.standardName,
      standardDigest: snap.standardDigest,
      judgeMode: b.judge_mode,
      sampleStrategy: snap.sampleStrategy ?? "full",
      sampleSeed: snap.sampleSeed ?? null,
      sampleCap: snap.sampleCap ?? null,
      repeatCount: rep,
      metrics: snap.metrics,
      explicitCaseIds: snap.explicitCaseIds,
      plannedCases: b.sample_count,
      plannedTrials: b.sample_count * rep * armFactor,
    };
  });
  const bindingById = new Map(bindings.map((b) => [b.bindingId, b]));

  const { rows: itemRows } = await db.query<{
    job_item_id: string;
    binding_id: string;
    variant_id: string;
    case_id: string;
    case_version: number;
    external_case_ref: string | null;
    stratum: string;
    repeat_index: number;
    execution_status: string;
    grading_status: string | null;
    latest_attempt_no: number;
    failure_code: string | null;
    latency_ms: number | null;
    total_tokens: number;
    exec_cost_microusd: string;
    retry_cost_microusd: string;
    judge_cost_microusd: string;
    cost_unknown: boolean;
    question: string | null;
    judgment_id: string | null;
    judgment_no: number | null;
    source_kind: string | null;
    judge_model: string | null;
    judge_prompt_version: string | null;
    verdict: string | null;
    validity: string | null;
    score: string | null;
    confidence: string | null;
    review_trigger: string | null;
    gates_json: Record<string, Check> | null;
    checks_json: Record<string, Check> | null;
    parts_json: Record<string, number | null> | null;
    ratings_json: Record<string, Rating> | null;
    rationale: string | null;
    evidence_refs_json: string[] | null;
    jg_cost: string | null;
    jg_cost_unknown: boolean | null;
    reviewer_name: string | null;
    jg_created_at: string | null;
  }>(
    `SELECT i.job_item_id, i.binding_id, i.variant_id, i.case_id, i.case_version,
            i.external_case_ref, i.stratum, i.repeat_index, i.execution_status,
            i.grading_status, i.latest_attempt_no, i.failure_code, i.latency_ms,
            i.total_tokens, i.exec_cost_microusd::text, i.retry_cost_microusd::text,
            i.judge_cost_microusd::text, i.cost_unknown,
            COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question,
            jg.judgment_id, jg.judgment_no, jg.source_kind, jg.judge_model,
            jg.judge_prompt_version, jg.verdict, jg.validity, jg.score::text,
            jg.confidence::text, jg.review_trigger, jg.gates_json, jg.checks_json,
            jg.parts_json, jg.ratings_json, jg.rationale, jg.evidence_refs_json,
            jg.judge_cost_microusd::text AS jg_cost, jg.judge_cost_unknown AS jg_cost_unknown,
            ru.display_name AS reviewer_name,
            to_char(jg.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS jg_created_at
     FROM web.evalops_job_item i
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     LEFT JOIN web.evalops_judgment jg ON jg.judgment_id = i.active_judgment_id
     LEFT JOIN web.app_user ru ON ru.id = jg.reviewer_id
     WHERE i.tenant_id = $1 AND i.workspace_id = $2 AND i.job_id = $3
     ORDER BY i.binding_id, i.external_case_ref NULLS LAST, i.case_id, i.repeat_index, i.variant_id`,
    [scope.tenantId, scope.workspaceId, jobId],
  );

  const items: EvalJobItemView[] = itemRows.map((r) => {
    const b = bindingById.get(r.binding_id);
    const latestJudgment: EvalJudgmentView | null = r.judgment_id
      ? mapJudgmentRow({
          judgment_id: r.judgment_id,
          judgment_no: r.judgment_no ?? 1,
          source_kind: r.source_kind ?? "rule",
          judge_model: r.judge_model,
          judge_prompt_version: r.judge_prompt_version,
          verdict: r.verdict ?? "unjudged",
          validity: r.validity ?? "unknown",
          score: r.score,
          confidence: r.confidence,
          review_trigger: r.review_trigger,
          gates_json: r.gates_json ?? {},
          checks_json: r.checks_json ?? {},
          parts_json: r.parts_json ?? {},
          ratings_json: r.ratings_json,
          rationale: r.rationale ?? "",
          evidence_refs_json: r.evidence_refs_json ?? [],
          judge_cost_microusd: r.jg_cost ?? 0,
          judge_cost_unknown: Boolean(r.jg_cost_unknown),
          reviewer_name: r.reviewer_name,
          created_at: r.jg_created_at ?? jobRow.created_at,
          grading_status: r.grading_status,
        })
      : null;

    return {
      itemId: r.job_item_id,
      bindingId: r.binding_id,
      arm: variantToArm(jobRow.comparison_mode, r.variant_id),
      caseId: r.case_id,
      caseVersion: r.case_version,
      externalId: r.external_case_ref || r.case_id.slice(0, 8),
      question: r.question || "",
      method: b?.method ?? "run_answer",
      stratum: r.stratum,
      partition: b?.partition ?? "validation",
      repeatIndex: r.repeat_index,
      trialId: r.job_item_id,
      status: r.execution_status,
      gradingStatus: r.grading_status ?? "none",
      latestAttemptNo: r.latest_attempt_no,
      failureCode: r.failure_code,
      errorSummary: null,
      latencyMs: r.latency_ms,
      totalTokens: r.total_tokens,
      execCostMicrousd: Number(r.exec_cost_microusd ?? 0),
      retryCostMicrousd: Number(r.retry_cost_microusd ?? 0),
      judgeCostMicrousd: Number(r.judge_cost_microusd ?? 0),
      costUnknown: Boolean(r.cost_unknown || latestJudgment?.costUnknown),
      latestJudgment,
    };
  });

  const evalArmItems =
    jobRow.comparison_mode === "compare" ? items.filter((i) => i.arm === "B") : items;
  const denominator = computeDenominator(evalArmItems);
  const pairs = jobRow.comparison_mode === "compare" ? buildComparePairs(items) : [];
  const derivedReleaseSnapshotDigest = createHash("sha256")
    .update(
      JSON.stringify(
        bindings.map((binding) => ({
          setId: binding.setId,
          setVersion: binding.setVersion,
          setContentDigest: binding.setContentDigest,
          standardId: binding.standardId,
          standardVersion: binding.standardVersion,
          standardDigest: binding.standardDigest,
          partition: binding.partition,
        })),
      ),
    )
    .digest("hex");
  const releaseSnapshotDigest =
    jobRow.target_config.releaseSnapshotDigest ?? derivedReleaseSnapshotDigest;
  const policyDigest = createHash("sha256")
    .update(JSON.stringify(DEFAULT_EVAL_RELEASE_POLICY))
    .digest("hex");

  const { experimentId, experimentRevision, description } = jobRow.target_config;
  const experiment = { experimentId, experimentRevision, description };
  const liveReport = buildReportSnapshot({
    experiment,
    jobId: jobRow.job_id,
    jobName: jobRow.name,
    mode: jobRow.comparison_mode,
    targetA: jobRow.target_config.targetA ?? {},
    targetB: jobRow.target_config.targetB ?? null,
    judgeModelLabel: jobRow.target_config.judgeModelLabel ?? null,
    cancelReason: jobRow.cancel_reason,
    releaseSnapshotDigest,
    gradingEpoch: jobRow.judgment_epoch,
    policyDigest,
    bindings,
    items,
    standardDefinition: bRows[0]?.binding_snapshot.standardDefinition ?? null,
  });

  const failureMap = new Map<string, number>();
  for (const it of items) {
    if (it.failureCode) {
      failureMap.set(it.failureCode, (failureMap.get(it.failureCode) ?? 0) + 1);
    }
  }
  const failureBuckets = [...failureMap.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count);

  const methodBreakdown = liveReport.byMethod.map((m) => ({
    method: m.method,
    setName: m.setName,
    standardName: m.standardName,
    total: m.eligible + m.invalid,
    valid: m.valid,
    judged: m.judged,
    passed: m.passed,
    failed: m.failed,
    reviewPending: m.reviewPending,
    passRate: m.passRate,
    avgScore: m.avgScore,
  }));

  const completedTrials = items.filter((i) =>
    ["succeeded", "failed", "timed_out", "cancelled"].includes(i.status),
  ).length;

  const restrictedHoldout = isRestrictedEvolutionHoldout(
    jobRow.target_config,
    bindings.map((b) => b.partition),
  );

  return {
    restrictedHoldout,
    job: {
      ...experiment,
      jobId: jobRow.job_id,
      name: jobRow.name,
      mode: jobRow.comparison_mode,
      status: jobRow.status,
      methods: [...new Set(bindings.map((b) => b.method))],
      setNames: [...new Set(bindings.map((b) => b.setName))],
      partitions: [...new Set(bindings.map((b) => b.partition))],
      recommendation: normalizeRecommendation(jobRow.recommendation) ?? liveReport.recommendation,
      passRate: liveReport.passRate,
      avgScore: liveReport.avgScore,
      totalPlanned: items.length,
      completedTrials,
      reviewPendingCount: denominator.reviewPendingCount,
      infraFailedCount: denominator.infraFailedCount,
      usedTokens: liveReport.totalTokens,
      usedCostMicrousd: liveReport.totalCostMicrousd,
      costUnknown: liveReport.costUnknown,
      reportId: jobRow.report_id,
      reportRevision: jobRow.report_revision,
      evolutionMeta: extractEvolutionMeta(jobRow.target_config),
      holdoutDetailMasked: restrictedHoldout,
      createdBy: jobRow.created_by_name,
      createdAt: jobRow.created_at,
      finishedAt: jobRow.finished_at,
      budget: jobRow.budget_config,
      targetA: jobRow.target_config.targetA ?? {},
      targetB: jobRow.target_config.targetB ?? null,
      judgeProviderId: jobRow.target_config.judgeProviderId ?? null,
      judgeModelLabel: jobRow.target_config.judgeModelLabel ?? null,
      cancelReason: jobRow.cancel_reason,
      clonedFromJobId: jobRow.target_config.clonedFromJobId ?? null,
      regradeCount: Math.max(0, jobRow.judgment_epoch - 1),
      execCostMicrousd: liveReport.execCostMicrousd,
      retryCostMicrousd: liveReport.retryCostMicrousd,
      judgeCostMicrousd: liveReport.judgeCostMicrousd,
    },
    denominator,
    bindings,
    items,
    pairs,
    methodBreakdown,
    failureBuckets,
    liveReport,
  };
}

export async function readJobDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
): Promise<EvalJobDetail> {
  const { restrictedHoldout, ...detail } = await readJobDetailInternal(db, scope, jobId);
  if (!restrictedHoldout) return detail;
  return {
    ...detail,
    bindings: detail.bindings.map((b) => ({ ...b, explicitCaseIds: undefined })),
    items: [],
    pairs: [],
    liveReport: detail.liveReport ? sanitizeHoldoutSnapshot(detail.liveReport) : null,
  };
}

export async function readTrialDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
  itemId: string,
  agentDetail: AgentTrialDetailResponse | null,
  requestedAttempt?: number,
): Promise<EvalTrialDetailView> {
  const internal = await readJobDetailInternal(db, scope, jobId);
  if (internal.restrictedHoldout) {
    reject(
      "forbidden",
      "Holdout（test）终检分区禁止查看逐题样本与轨迹明细，请仅依据聚合通过率与门禁结果决策。",
    );
  }
  const detail = internal;
  const item = detail.items.find((i) => i.itemId === itemId);
  if (!item) reject("not_found", "试次记录不存在。");

  const { rows: metaRows } = await db.query<{
    binding_snapshot: BindingSnapshotStorage;
    gold_expected: Record<string, unknown>;
    visible_input: Record<string, unknown>;
    environment: Record<string, unknown>;
    script: Record<string, unknown>[];
  }>(
    `SELECT b.binding_snapshot,
            gr.expected AS gold_expected,
            COALESCE(gr.material_snapshot->'visible_input', c.payload->'visible_input', jsonb_build_object('question', c.payload->>'question', 'history', '[]'::jsonb)) AS visible_input,
            COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment,
            COALESCE(gr.material_snapshot->'script', '[]'::jsonb) AS script
     FROM web.evalops_job_item i
     JOIN web.evalops_job_binding b
       ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
      AND b.job_id = i.job_id AND b.binding_id = i.binding_id
     JOIN web.evalops_gold_revision gr
       ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     WHERE i.tenant_id = $1 AND i.workspace_id = $2 AND i.job_id = $3 AND i.job_item_id = $4`,
    [scope.tenantId, scope.workspaceId, jobId, itemId],
  );
  const meta = metaRows[0];
  if (!meta) reject("not_found", "试次元数据不存在。");

  const { rows: jgRows } = await db.query<{
    judgment_id: string;
    judgment_no: number;
    source_kind: string;
    judge_model: string | null;
    judge_prompt_version: string | null;
    verdict: string;
    validity: string;
    score: string | null;
    confidence: string | null;
    review_trigger: string | null;
    gates_json: Record<string, Check>;
    checks_json: Record<string, Check>;
    parts_json: Record<string, number | null>;
    ratings_json: Record<string, Rating> | null;
    rationale: string;
    evidence_refs_json: string[];
    judge_cost_microusd: string;
    judge_cost_unknown: boolean;
    reviewer_name: string | null;
    created_at: string;
  }>(
    `SELECT jg.judgment_id, jg.judgment_no, jg.source_kind, jg.judge_model,
            jg.judge_prompt_version, jg.verdict, jg.validity, jg.score::text,
            jg.confidence::text, jg.review_trigger, jg.gates_json, jg.checks_json,
            jg.parts_json, jg.ratings_json, jg.rationale, jg.evidence_refs_json,
            jg.judge_cost_microusd::text, jg.judge_cost_unknown,
            u.display_name AS reviewer_name,
            to_char(jg.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM web.evalops_judgment jg
     LEFT JOIN web.app_user u ON u.id = jg.reviewer_id
     WHERE jg.tenant_id = $1 AND jg.workspace_id = $2 AND jg.job_item_id = $3
     AND jg.attempt_no = $4 ORDER BY jg.judgment_no DESC`,
    [scope.tenantId, scope.workspaceId, itemId, requestedAttempt ?? item.latestAttemptNo],
  );

  const attempts = (agentDetail?.attempts ?? []).map((a) => ({
    attemptNo: a.attempt_no,
    status: a.status,
    failureCode: a.failure_code ?? null,
    errorSummary: a.error_summary ?? null,
    latencyMs: a.latency_ms ?? null,
    inputTokens: a.input_tokens,
    outputTokens: a.output_tokens,
    totalTokens: a.total_tokens,
    costMicrousd: a.cost_microusd,
    costUnknown: a.cost_unknown,
    startedAt: a.started_at,
    finishedAt: a.finished_at ?? null,
  }));

  return {
    item,
    visibleInput: meta.visible_input ?? {},
    environment: executionEnvironment(item.method, meta.environment ?? {}, detail.job.targetA),
    script: Array.isArray(meta.script) ? meta.script : [],
    goldExpected: meta.gold_expected ?? {},
    standardDefinition: meta.binding_snapshot.standardDefinition,
    attempts,
    selectedAttemptNo:
      requestedAttempt ?? (attempts.length ? attempts[attempts.length - 1].attemptNo : null),
    observation: (agentDetail?.observation as Record<string, unknown> | null) ?? null,
    timeline: (agentDetail?.timeline as Array<Record<string, unknown>>) ?? [],
    environmentManifest: (agentDetail?.environment_manifest as Record<string, unknown>) ?? {},
    judgments: jgRows.map((row) => mapJudgmentRow(row)),
  };
}

export async function readComparePairDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
  pairKey: string,
  agentDetailA: AgentTrialDetailResponse | null,
  agentDetailB: AgentTrialDetailResponse | null,
): Promise<EvalComparePairDetailView> {
  const internal = await readJobDetailInternal(db, scope, jobId);
  if (internal.restrictedHoldout) {
    reject("forbidden", "Holdout（test）终检分区禁止查看逐题对比明细，请仅依据聚合门禁指标决策。");
  }
  const detail = internal;
  const pair = detail.pairs.find((p) => p.pairKey === pairKey);
  if (!pair) reject("not_found", "对比样本对不存在。");

  const detailA = await readTrialDetail(db, scope, jobId, pair.itemA.itemId, agentDetailA);
  const detailB = await readTrialDetail(db, scope, jobId, pair.itemB.itemId, agentDetailB);
  const divergenceSummary = detectFirstDivergence(detailA.observation, detailB.observation);

  return { pair, detailA, detailB, divergenceSummary };
}

// 旧修订可能没有固化单集的指标。只在读取时标记，筛选必须在 LIMIT 之前使用同一判断。
const incompleteReportSnapshotSql = `NOT COALESCE(
  jsonb_typeof(rr.snapshot_json #> '{manifest,targetA}') = 'object'
  AND jsonb_typeof(rr.snapshot_json #> '{manifest,bindings}') = 'array'
  AND rr.snapshot_json #> '{manifest,bindings,1}' IS NULL
  AND jsonb_typeof(rr.snapshot_json #> '{manifest,bindings,0,metrics}') = 'array'
  AND rr.snapshot_json #> '{manifest,bindings,0,metrics}' <> '[]'::jsonb
  AND (rr.snapshot_json #> '{manifest,bindings,0,metrics}') <@ '["pass_rate","mean_score","pass_at_k","pass_pow_k"]'::jsonb,
  false
)`;

type ReportRevision = EvalReportRevisionView & { snapshotIncomplete: boolean };

export async function listReports(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  filters: {
    q?: string;
    recommendation?: EvalRecommendation;
    mode?: string;
    rangeDays?: number;
    origin?: "all" | "experiment" | "evolution";
  } = {},
): Promise<{ items: Array<EvalReportSummary & { snapshotIncomplete: boolean }> }> {
  const decision = normalizeRecommendation(filters.recommendation ?? null);
  const { rows } = await db.query<{
    report_id: string;
    job_id: string;
    title: string;
    comparison_mode: "single" | "compare";
    latest_revision: number;
    recommendation: EvalRecommendation;
    snapshot_json: EvalReportSnapshot;
    snapshot_incomplete: boolean;
    created_by_name: string;
    created_at: string;
    rev_created_at: string;
  }>(
    `SELECT r.report_id, r.job_id, r.title, r.comparison_mode, r.latest_revision,
            rr.recommendation, rr.snapshot_json, check_result.snapshot_incomplete,
            u.display_name AS created_by_name,
            to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(rr.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS rev_created_at
     FROM web.evalops_report r
     JOIN web.evalops_job j ON j.job_id = r.job_id
     JOIN web.evalops_report_revision rr
       ON rr.report_id = r.report_id AND rr.revision = r.latest_revision
     CROSS JOIN LATERAL (SELECT ${incompleteReportSnapshotSql} AS snapshot_incomplete) check_result
     JOIN web.app_user u ON u.id = r.created_by
     WHERE r.tenant_id = $1 AND r.workspace_id = $2
       AND ($3::text IS NULL OR strpos(lower(r.title || ' ' || r.report_code), lower($3)) > 0)
       AND ($4::text[] IS NULL OR
         (CASE WHEN check_result.snapshot_incomplete THEN 'INVALID' ELSE rr.recommendation END) = ANY($4))
       AND ($5::text IS NULL OR r.comparison_mode = $5)
       AND ($6::int IS NULL OR r.created_at >= now() - make_interval(days => $6))
       AND (
         $7::text IS NULL OR $7 = 'all'
         OR ($7 = 'evolution' AND (j.target_config #> '{targetA,evolution}') IS NOT NULL)
         OR ($7 = 'experiment' AND (j.target_config #> '{targetA,evolution}') IS NULL)
       )
     ORDER BY r.created_at DESC, r.report_id DESC
     LIMIT 100`,
    [
      scope.tenantId,
      scope.workspaceId,
      filters.q?.trim() || null,
      decision ? decisionAliases[decision] : null,
      filters.mode || null,
      filters.rangeDays ?? null,
      filters.origin || null,
    ],
  );

  return {
    items: rows.map((r) => {
      const snap = r.snapshot_json;
      return {
        reportId: r.report_id,
        jobId: r.job_id,
        jobName: r.title,
        mode: r.comparison_mode,
        methods: [...new Set((snap.byMethod ?? []).map((m) => m.method))],
        latestRevisionNo: r.latest_revision,
        snapshotIncomplete: r.snapshot_incomplete,
        recommendation: r.snapshot_incomplete
          ? "INVALID"
          : (normalizeRecommendation(r.recommendation) ?? "INVALID"),
        passRate: r.snapshot_incomplete ? null : (snap.passRate ?? null),
        avgScore: r.snapshot_incomplete ? null : (snap.avgScore ?? null),
        totalCostMicrousd: snap.totalCostMicrousd ?? 0,
        costUnknown: Boolean(snap.costUnknown),
        validCount: snap.denominator?.validCount ?? 0,
        eligibleCount: snap.denominator?.eligibleCount ?? 0,
        createdBy: r.created_by_name,
        createdAt: r.created_at,
        updatedAt: r.rev_created_at,
      };
    }),
  };
}

async function backfillReportVisuals(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  params: {
    jobId: string;
    reportId: string;
    revisionNo: number;
    comparisonMode: "single" | "compare";
    includeScatter: boolean;
  },
) {
  const { jobId, reportId, revisionNo, comparisonMode, includeScatter } = params;
  const { rows: bRows } = await db.query<{
    binding_id: string;
    set_id: string;
    set_version: number;
    method: StandardMethod;
    method_version: number;
    partition: EvalPartition;
    standard_id: string;
    standard_version: number;
    judge_mode: "rule" | "human" | "llm_judge";
    sample_count: number;
    binding_snapshot: BindingSnapshotStorage;
  }>(
    `SELECT binding_id, set_id, set_version, method, method_version, partition,
            standard_id, standard_version, judge_mode, sample_count, binding_snapshot
     FROM web.evalops_job_binding
     WHERE tenant_id = $1 AND workspace_id = $2 AND job_id = $3
     ORDER BY created_at ASC`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  if (!bRows.length) return null;

  const armFactor = comparisonMode === "compare" ? 2 : 1;
  const bindings: EvalJobBindingView[] = bRows.map((b) => {
    const snap = b.binding_snapshot;
    const rep = snap.repeatCount ?? 1;
    return {
      bindingId: b.binding_id,
      setId: b.set_id,
      setVersion: b.set_version,
      setName: snap.setName,
      setContentDigest: snap.setContentDigest,
      partition: b.partition,
      method: b.method,
      methodVersion: b.method_version,
      standardId: b.standard_id,
      standardVersion: b.standard_version,
      standardName: snap.standardName,
      standardDigest: snap.standardDigest,
      judgeMode: b.judge_mode,
      sampleStrategy: snap.sampleStrategy ?? "full",
      sampleSeed: snap.sampleSeed ?? null,
      sampleCap: snap.sampleCap ?? null,
      repeatCount: rep,
      metrics: snap.metrics,
      explicitCaseIds: snap.explicitCaseIds,
      plannedCases: b.sample_count,
      plannedTrials: b.sample_count * rep * armFactor,
    };
  });
  const bindingById = new Map(bindings.map((b) => [b.bindingId, b]));

  const { rows: itemRows } = await db.query<{
    job_item_id: string;
    binding_id: string;
    variant_id: string;
    case_id: string;
    case_version: number;
    external_case_ref: string | null;
    stratum: string;
    repeat_index: number;
    execution_status: string;
    grading_status: string | null;
    latest_attempt_no: number;
    failure_code: string | null;
    latency_ms: number | null;
    total_tokens: number;
    exec_cost_microusd: string;
    retry_cost_microusd: string;
    judge_cost_microusd: string;
    cost_unknown: boolean;
    question: string | null;
    judgment_id: string | null;
    judgment_no: number | null;
    source_kind: string | null;
    judge_model: string | null;
    judge_prompt_version: string | null;
    verdict: string | null;
    validity: string | null;
    score: string | null;
    confidence: string | null;
    review_trigger: string | null;
    gates_json: Record<string, Check> | null;
    checks_json: Record<string, Check> | null;
    parts_json: Record<string, number | null> | null;
    ratings_json: Record<string, Rating> | null;
    rationale: string | null;
    evidence_refs_json: string[] | null;
    jg_cost: string | null;
    jg_cost_unknown: boolean | null;
    jg_created_at: string | null;
  }>(
    `SELECT i.job_item_id, i.binding_id, i.variant_id, i.case_id, i.case_version,
            i.external_case_ref, i.stratum, i.repeat_index, i.execution_status,
            i.grading_status, i.latest_attempt_no, i.failure_code, i.latency_ms,
            i.total_tokens, i.exec_cost_microusd::text, i.retry_cost_microusd::text,
            i.judge_cost_microusd::text, i.cost_unknown,
            COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question,
            jg.judgment_id, jg.judgment_no, jg.source_kind, jg.judge_model,
            jg.judge_prompt_version, jg.verdict, jg.validity, jg.score::text,
            jg.confidence::text, jg.review_trigger, jg.gates_json, jg.checks_json,
            jg.parts_json, jg.ratings_json, jg.rationale, jg.evidence_refs_json,
            jg.judge_cost_microusd::text AS jg_cost, jg.judge_cost_unknown AS jg_cost_unknown,
            to_char(jg.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS jg_created_at
     FROM web.evalops_report_revision rr
     JOIN web.evalops_job_item i
       ON i.tenant_id = rr.tenant_id AND i.workspace_id = rr.workspace_id AND i.job_id = $3
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     LEFT JOIN LATERAL (
       SELECT jg1.*
       FROM web.evalops_judgment jg1
       WHERE jg1.tenant_id = i.tenant_id
         AND jg1.workspace_id = i.workspace_id
         AND jg1.job_item_id = i.job_item_id
         AND jg1.created_at <= rr.created_at
       ORDER BY jg1.judgment_no DESC
       LIMIT 1
     ) jg ON true
     WHERE rr.tenant_id = $1 AND rr.workspace_id = $2
       AND rr.report_id = $4 AND rr.revision = $5`,
    [scope.tenantId, scope.workspaceId, jobId, reportId, revisionNo],
  );

  const items: EvalJobItemView[] = itemRows.map((r) => {
    const b = bindingById.get(r.binding_id);
    const latestJudgment: EvalJudgmentView | null = r.judgment_id
      ? mapJudgmentRow({
          judgment_id: r.judgment_id,
          judgment_no: r.judgment_no ?? 1,
          source_kind: r.source_kind ?? "rule",
          judge_model: r.judge_model,
          judge_prompt_version: r.judge_prompt_version,
          verdict: r.verdict ?? "unjudged",
          validity: r.validity ?? "unknown",
          score: r.score,
          confidence: r.confidence,
          review_trigger: r.review_trigger,
          gates_json: r.gates_json ?? {},
          checks_json: r.checks_json ?? {},
          parts_json: r.parts_json ?? {},
          ratings_json: r.ratings_json,
          rationale: r.rationale ?? "",
          evidence_refs_json: r.evidence_refs_json ?? [],
          judge_cost_microusd: r.jg_cost ?? 0,
          judge_cost_unknown: Boolean(r.jg_cost_unknown),
          reviewer_name: null,
          created_at: r.jg_created_at ?? "",
        })
      : null;

    const effectiveGradingStatus = latestJudgment
      ? latestJudgment.needsHumanReview
        ? "review_required"
        : latestJudgment.verdict === "passed" || latestJudgment.verdict === "failed"
          ? "completed"
          : (r.grading_status ?? "none")
      : (r.grading_status ?? "none");

    return {
      itemId: r.job_item_id,
      bindingId: r.binding_id,
      arm: variantToArm(comparisonMode, r.variant_id),
      caseId: r.case_id,
      caseVersion: r.case_version,
      externalId: r.external_case_ref || r.case_id.slice(0, 8),
      question: r.question || "",
      method: b?.method ?? "run_answer",
      stratum: r.stratum,
      partition: b?.partition ?? "validation",
      repeatIndex: r.repeat_index,
      trialId: r.job_item_id,
      status: r.execution_status,
      gradingStatus: effectiveGradingStatus,
      latestAttemptNo: r.latest_attempt_no,
      failureCode: r.failure_code,
      errorSummary: null,
      latencyMs: r.latency_ms,
      totalTokens: r.total_tokens,
      execCostMicrousd: Number(r.exec_cost_microusd ?? 0),
      retryCostMicrousd: Number(r.retry_cost_microusd ?? 0),
      judgeCostMicrousd: Number(r.judge_cost_microusd ?? 0),
      costUnknown: Boolean(r.cost_unknown || latestJudgment?.costUnknown),
      latestJudgment,
    };
  });

  const evalArmItems = comparisonMode === "compare" ? items.filter((i) => i.arm === "B") : items;
  return buildReportVisuals({
    evalArmItems,
    bindings,
    standardDefinition: bRows[0]?.binding_snapshot.standardDefinition ?? null,
    includeScatter,
  });
}

export async function readReportDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  reportId: string,
  revisionNo?: number,
): Promise<EvalReportDetail & { selectedRevision: ReportRevision }> {
  const { rows: rRows } = await db.query<{
    report_id: string;
    job_id: string;
    title: string;
    comparison_mode: "single" | "compare";
    latest_revision: number;
    conclusion: string;
    created_by_name: string;
    created_at: string;
  }>(
    `SELECT r.report_id, r.job_id, r.title, r.comparison_mode, r.latest_revision, r.conclusion,
            u.display_name AS created_by_name,
            to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM web.evalops_report r
     JOIN web.app_user u ON u.id = r.created_by
     WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.report_id = $3`,
    [scope.tenantId, scope.workspaceId, reportId],
  );
  const rep = rRows[0];
  if (!rep) reject("not_found", "评测报告不存在。");

  const { rows: revRows } = await db.query<{
    revision: number;
    recommendation: EvalRecommendation;
    recommendation_reason: string;
    snapshot_json: EvalReportSnapshot;
    snapshot_incomplete: boolean;
    created_by_name: string;
    created_at: string;
  }>(
    `SELECT rr.revision, rr.recommendation, rr.recommendation_reason, rr.snapshot_json,
            ${incompleteReportSnapshotSql} AS snapshot_incomplete,
            u.display_name AS created_by_name,
            to_char(rr.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM web.evalops_report_revision rr
     JOIN web.app_user u ON u.id = rr.created_by
     WHERE rr.tenant_id = $1 AND rr.workspace_id = $2 AND rr.report_id = $3
     ORDER BY rr.revision DESC`,
    [scope.tenantId, scope.workspaceId, reportId],
  );
  if (!revRows.length) reject("not_found", "报告修订记录缺失。");

  const restrictedHoldout = await isJobRestrictedHoldout(db, scope, rep.job_id);
  const revisions: ReportRevision[] = revRows.map((rr) => {
    const [triggerPart, ...noteRest] = (rr.recommendation_reason || "auto_freeze").split("｜");
    const safeSnapshot =
      restrictedHoldout || rr.snapshot_json.holdoutRedacted
        ? sanitizeHoldoutSnapshot(rr.snapshot_json)
        : rr.snapshot_json;
    return {
      revisionNo: rr.revision,
      triggerReason: triggerPart || "auto_freeze",
      note: noteRest.length ? noteRest.join("｜") : null,
      snapshotIncomplete: rr.snapshot_incomplete,
      recommendation: rr.snapshot_incomplete
        ? "INVALID"
        : (normalizeRecommendation(rr.recommendation) ?? "INVALID"),
      snapshot: safeSnapshot,
      createdBy: rr.created_by_name,
      createdAt: rr.created_at,
    };
  });

  const selectedRevision =
    revisionNo === undefined ? revisions[0] : revisions.find((x) => x.revisionNo === revisionNo);
  if (!selectedRevision) reject("not_found", "指定报告修订不存在。");

  // Historical revisions persisted before visuals were added get epoch-aligned chart data on read.
  if (
    !selectedRevision.snapshotIncomplete &&
    selectedRevision.snapshot.analysis &&
    !selectedRevision.snapshot.analysis.visuals
  ) {
    const visuals = await backfillReportVisuals(db, scope, {
      jobId: rep.job_id,
      reportId: rep.report_id,
      revisionNo: selectedRevision.revisionNo,
      comparisonMode: rep.comparison_mode,
      includeScatter: !(restrictedHoldout || selectedRevision.snapshot.holdoutRedacted),
    });
    if (visuals) {
      selectedRevision.snapshot = {
        ...selectedRevision.snapshot,
        analysis: {
          ...selectedRevision.snapshot.analysis,
          visuals,
        },
      };
    }
  }

  const latest = revisions[0];
  const snap = latest.snapshot;

  return {
    report: {
      reportId: rep.report_id,
      jobId: rep.job_id,
      jobName: rep.title,
      mode: rep.comparison_mode,
      methods: [...new Set((snap.byMethod ?? []).map((m) => m.method))],
      latestRevisionNo: rep.latest_revision,
      recommendation: latest.recommendation,
      passRate: latest.snapshotIncomplete ? null : (snap.passRate ?? null),
      avgScore: latest.snapshotIncomplete ? null : (snap.avgScore ?? null),
      totalCostMicrousd: snap.totalCostMicrousd ?? 0,
      costUnknown: Boolean(snap.costUnknown),
      validCount: snap.denominator?.validCount ?? 0,
      eligibleCount: snap.denominator?.eligibleCount ?? 0,
      createdBy: rep.created_by_name,
      createdAt: rep.created_at,
      updatedAt: latest.createdAt,
    },
    revisions,
    selectedRevision,
  };
}

export async function exportReportFile(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  reportId: string,
  format: "md" | "json",
  revisionNo?: number,
): Promise<{ filename: string; mimeType: string; content: string }> {
  const detail = await readReportDetail(db, scope, reportId, revisionNo);
  const rev = detail.selectedRevision;
  if (rev.snapshotIncomplete)
    reject("validation_failed", "该修订的单评测集配置不完整，无法导出报告。请查看关联运行。");
  const safeName = detail.report.jobName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-").slice(0, 48);
  if (format === "json") {
    return {
      filename: `compass-eval-report-${safeName}-rev${rev.revisionNo}.json`,
      mimeType: "application/json; charset=utf-8",
      content: JSON.stringify(
        {
          reportId: detail.report.reportId,
          revisionNo: rev.revisionNo,
          triggerReason: rev.triggerReason,
          note: rev.note,
          createdAt: rev.createdAt,
          snapshot: rev.snapshot,
        },
        null,
        2,
      ),
    };
  }
  return {
    filename: `compass-eval-report-${safeName}-rev${rev.revisionNo}.md`,
    mimeType: "text/markdown; charset=utf-8",
    content: renderReportMarkdown({
      reportId: detail.report.reportId,
      revisionNo: rev.revisionNo,
      triggerReason: rev.triggerReason,
      note: rev.note,
      createdAt: rev.createdAt,
      snapshot: rev.snapshot,
    }),
  };
}

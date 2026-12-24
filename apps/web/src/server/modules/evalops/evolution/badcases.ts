import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  BADCASE_EVALUABILITIES,
  BADCASE_FAILURE_TYPES,
  BADCASE_ROOT_CAUSE_CATEGORIES,
  BADCASE_SEVERITIES,
  BADCASE_SOURCE_KINDS,
  BADCASE_STATUSES,
  type BadcaseAnalysisSnapshot,
  type BadcaseClusterSummary,
  type BadcaseDetail,
  type BadcaseFailureType,
  type BadcaseProposalView,
  type BadcaseRootCauseCategory,
  type BadcaseSeverity,
  type BadcaseSourceKind,
  type BadcaseStatus,
  type BadcaseSummary,
} from "../../../../contracts/evalops-evolution";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import type {
  AgentEvalRunsResponse,
  AgentEvolutionDiagnoseResponse,
} from "../execution/agent-client";
import { auditEvalOps } from "../store";
import { normalizeQuestionHash } from "./feedback";

export const BadcaseListFilterSchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  sourceKind: z.enum(BADCASE_SOURCE_KINDS).optional(),
  status: z.enum(BADCASE_STATUSES).optional(),
  severity: z.enum(BADCASE_SEVERITIES).optional(),
  rootCauseCategory: z.enum(BADCASE_ROOT_CAUSE_CATEGORIES).optional(),
  affectedAssetPath: z.string().trim().max(512).optional(),
  evaluability: z.enum(BADCASE_EVALUABILITIES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const CreateManualBadcaseSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  question: z.string().trim().min(1).max(4000),
  actualAnswer: z.string().trim().max(12000).optional().default(""),
  expectedBehavior: z.string().trim().max(4000).optional().default(""),
  severity: z.enum(BADCASE_SEVERITIES).optional().default("medium"),
  failureType: z.enum(BADCASE_FAILURE_TYPES).nullable().optional(),
  rootCauseCategory: z.enum(BADCASE_ROOT_CAUSE_CATEGORIES).nullable().optional(),
  affectedAssetPath: z.string().trim().max(512).nullable().optional(),
});

export const ReviewBadcaseSchema = z.strictObject({
  decision: z.enum(["confirmed", "rejected"]),
  failureType: z.enum(BADCASE_FAILURE_TYPES).nullable().optional(),
  rootCauseCategory: z.enum(BADCASE_ROOT_CAUSE_CATEGORIES).nullable().optional(),
  affectedAssetPath: z.string().trim().max(512).nullable().optional(),
  severity: z.enum(BADCASE_SEVERITIES).optional(),
  reviewNote: z.string().trim().max(2000).optional().default(""),
});

function makeBadcaseCode(id: string): string {
  return `BC-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${id.slice(0, 6).toUpperCase()}`;
}

type BadcaseDbRow = {
  badcase_id: string;
  badcase_code: string;
  source_kind: BadcaseSourceKind;
  source_ref: string;
  source_run_id: string | null;
  source_job_id: string | null;
  source_job_item_id: string | null;
  source_set_id: string | null;
  source_case_id: string | null;
  title: string;
  question: string;
  actual_answer: string;
  expected_behavior: string;
  context_json: Record<string, unknown>;
  failure_type: BadcaseFailureType | null;
  root_cause_category: BadcaseRootCauseCategory | null;
  affected_asset_path: string | null;
  severity: BadcaseSeverity;
  status: BadcaseStatus;
  evaluability: "unassessed" | "evaluable" | "diagnostic_only";
  promoted_set_id: string | null;
  promoted_case_id: string | null;
  promoted_membership_id: string | null;
  latest_analysis_id: string | null;
  latest_confidence: string | null;
  latest_low_confidence: boolean | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
};

function mapBadcaseSummary(r: BadcaseDbRow): BadcaseSummary {
  return {
    badcaseId: r.badcase_id,
    badcaseCode: r.badcase_code,
    sourceKind: r.source_kind,
    sourceRef: r.source_ref,
    sourceRunId: r.source_run_id,
    sourceJobId: r.source_job_id,
    sourceJobItemId: r.source_job_item_id,
    sourceSetId: r.source_set_id,
    sourceCaseId: r.source_case_id,
    title: r.title,
    question: r.question,
    actualAnswer: r.actual_answer,
    expectedBehavior: r.expected_behavior,
    failureType: r.failure_type,
    rootCauseCategory: r.root_cause_category,
    affectedAssetPath: r.affected_asset_path,
    severity: r.severity,
    status: r.status,
    evaluability: r.evaluability,
    promotedSetId: r.promoted_set_id,
    promotedCaseId: r.promoted_case_id,
    promotedMembershipId: r.promoted_membership_id,
    latestAnalysisId: r.latest_analysis_id,
    latestAnalysisConfidence:
      r.latest_confidence !== null && r.latest_confidence !== undefined
        ? Number(r.latest_confidence)
        : null,
    latestAnalysisLowConfidence: r.latest_low_confidence ?? null,
    reviewedBy: r.reviewed_by_name,
    reviewedAt: r.reviewed_at,
    reviewNote: r.review_note,
    createdBy: r.created_by_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listBadcases(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  filters: z.infer<typeof BadcaseListFilterSchema> = {},
): Promise<{ items: BadcaseSummary[]; clusters: BadcaseClusterSummary[] }> {
  const { rows } = await db.query<BadcaseDbRow>(
    `SELECT b.badcase_id, b.badcase_code, b.source_kind, b.source_ref,
            b.source_run_id, b.source_job_id, b.source_job_item_id,
            b.source_set_id, b.source_case_id, b.title, b.question,
            b.actual_answer, b.expected_behavior, b.context_json,
            b.failure_type, b.root_cause_category, b.affected_asset_path,
            b.severity, b.status, b.evaluability,
            b.promoted_set_id, b.promoted_case_id, b.promoted_membership_id,
            b.latest_analysis_id,
            la.confidence::text AS latest_confidence,
            la.low_confidence AS latest_low_confidence,
            ru.display_name AS reviewed_by_name,
            to_char(b.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reviewed_at,
            b.review_note,
            cu.display_name AS created_by_name,
            to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(b.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_badcase b
     JOIN web.app_user cu ON cu.id = b.created_by
     LEFT JOIN web.app_user ru ON ru.id = b.reviewed_by
     LEFT JOIN web.evalops_badcase_analysis la ON la.analysis_id = b.latest_analysis_id
     WHERE b.tenant_id = $1 AND b.workspace_id = $2
       AND ($3::text IS NULL OR strpos(lower(b.badcase_code || ' ' || b.title || ' ' || b.question), lower($3)) > 0)
       AND ($4::text IS NULL OR b.source_kind = $4)
       AND ($5::text IS NULL OR b.status = $5)
       AND ($6::text IS NULL OR b.severity = $6)
       AND ($7::text IS NULL OR b.root_cause_category = $7)
       AND ($8::text IS NULL OR b.affected_asset_path = $8)
       AND ($9::text IS NULL OR b.evaluability = $9)
     ORDER BY b.updated_at DESC, b.badcase_id DESC
     LIMIT $10`,
    [
      scope.tenantId,
      scope.workspaceId,
      filters.q?.trim() || null,
      filters.sourceKind || null,
      filters.status || null,
      filters.severity || null,
      filters.rootCauseCategory || null,
      filters.affectedAssetPath || null,
      filters.evaluability || null,
      filters.limit ?? 100,
    ],
  );

  // Dynamic SQL GROUP BY cluster view — zero cluster CRUD tables
  const { rows: clusterRows } = await db.query<{
    affected_asset_path: string | null;
    failure_type: BadcaseFailureType | null;
    root_cause_category: BadcaseRootCauseCategory | null;
    total_count: number;
    confirmed_count: number;
    pending_review_count: number;
    highest_severity_rank: number;
    latest_updated_at: string;
    sample_badcase_ids: string[];
  }>(
    `SELECT b.affected_asset_path,
            b.failure_type,
            b.root_cause_category,
            count(*)::int AS total_count,
            count(*) FILTER (WHERE b.status = 'confirmed')::int AS confirmed_count,
            count(*) FILTER (WHERE b.status IN ('new', 'analyzing', 'pending_review'))::int AS pending_review_count,
            MAX(CASE b.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END)::int AS highest_severity_rank,
            to_char(MAX(b.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS latest_updated_at,
            COALESCE(
              (array_agg(b.badcase_id::text ORDER BY b.updated_at DESC) FILTER (WHERE b.status = 'confirmed'))[1:10],
              '{}'::text[]
            ) AS sample_badcase_ids
     FROM web.evalops_badcase b
     WHERE b.tenant_id = $1 AND b.workspace_id = $2
       AND b.status <> 'rejected'
     GROUP BY b.affected_asset_path, b.failure_type, b.root_cause_category
     ORDER BY confirmed_count DESC, total_count DESC, latest_updated_at DESC
     LIMIT 50`,
    [scope.tenantId, scope.workspaceId],
  );

  const rankToSeverity = (rank: number): BadcaseSeverity =>
    rank >= 4 ? "critical" : rank === 3 ? "high" : rank === 2 ? "medium" : "low";

  return {
    items: rows.map(mapBadcaseSummary),
    clusters: clusterRows.map((c) => ({
      affectedAssetPath: c.affected_asset_path,
      failureType: c.failure_type,
      rootCauseCategory: c.root_cause_category,
      totalCount: c.total_count,
      confirmedCount: c.confirmed_count,
      pendingReviewCount: c.pending_review_count,
      highestSeverity: rankToSeverity(c.highest_severity_rank),
      latestUpdatedAt: c.latest_updated_at,
      sampleBadcaseIds: c.sample_badcase_ids ?? [],
    })),
  };
}

export async function readBadcaseDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  badcaseId: string,
): Promise<BadcaseDetail> {
  const { rows } = await db.query<BadcaseDbRow>(
    `SELECT b.badcase_id, b.badcase_code, b.source_kind, b.source_ref,
            b.source_run_id, b.source_job_id, b.source_job_item_id,
            b.source_set_id, b.source_case_id, b.title, b.question,
            b.actual_answer, b.expected_behavior, b.context_json,
            b.failure_type, b.root_cause_category, b.affected_asset_path,
            b.severity, b.status, b.evaluability,
            b.promoted_set_id, b.promoted_case_id, b.promoted_membership_id,
            b.latest_analysis_id,
            la.confidence::text AS latest_confidence,
            la.low_confidence AS latest_low_confidence,
            ru.display_name AS reviewed_by_name,
            to_char(b.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reviewed_at,
            b.review_note,
            cu.display_name AS created_by_name,
            to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(b.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_badcase b
     JOIN web.app_user cu ON cu.id = b.created_by
     LEFT JOIN web.app_user ru ON ru.id = b.reviewed_by
     LEFT JOIN web.evalops_badcase_analysis la ON la.analysis_id = b.latest_analysis_id
     WHERE b.tenant_id = $1 AND b.workspace_id = $2 AND b.badcase_id = $3`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );
  const row = rows[0];
  if (!row) reject("not_found", "Badcase 记录不存在。");

  const { rows: analysisRows } = await db.query<{
    analysis_id: string;
    badcase_id: string;
    provider_id: string;
    model_label: string;
    is_badcase: boolean;
    failure_type: BadcaseFailureType;
    root_cause_category: BadcaseRootCauseCategory;
    root_cause_description: string;
    affected_asset_type: "prompt" | "skill" | null;
    affected_asset_path: string | null;
    evidence_json: Array<{ step_ref?: string; stepRef?: string; reason?: string }>;
    severity: BadcaseSeverity;
    confidence: string;
    low_confidence: boolean;
    suggested_action_json: { type?: string; description?: string };
    created_by_name: string;
    created_at: string;
  }>(
    `SELECT a.analysis_id, a.badcase_id, a.provider_id, a.model_label, a.is_badcase,
            a.failure_type, a.root_cause_category, a.root_cause_description,
            a.affected_asset_type, a.affected_asset_path, a.evidence_json,
            a.severity, a.confidence::text, a.low_confidence, a.suggested_action_json,
            u.display_name AS created_by_name,
            to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM web.evalops_badcase_analysis a
     JOIN web.app_user u ON u.id = a.created_by
     WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.badcase_id = $3
     ORDER BY a.created_at DESC`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );

  const { rows: proposalRows } = await db.query<{
    proposal_id: string;
    badcase_id: string;
    evaluability: "evaluable" | "diagnostic_only";
    target_set_id: string | null;
    target_set_name: string | null;
    target_set_version: number | null;
    created_case_id: string | null;
    created_membership_id: string | null;
    status: "promoted" | "diagnostic_only" | "rejected";
    note: string;
    created_by_name: string;
    created_at: string;
  }>(
    `SELECT p.proposal_id, p.badcase_id, p.evaluability, p.target_set_id,
            s.name AS target_set_name, p.target_set_version, p.created_case_id,
            p.created_membership_id, p.status, p.note,
            u.display_name AS created_by_name,
            to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM web.evalops_dataset_proposal p
     JOIN web.app_user u ON u.id = p.created_by
     LEFT JOIN web.evalops_set s ON s.set_id = p.target_set_id
     WHERE p.tenant_id = $1 AND p.workspace_id = $2 AND p.badcase_id = $3
     ORDER BY p.created_at DESC`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );

  const analyses: BadcaseAnalysisSnapshot[] = analysisRows.map((a) => ({
    analysisId: a.analysis_id,
    badcaseId: a.badcase_id,
    providerId: a.provider_id,
    modelLabel: a.model_label,
    isBadcase: a.is_badcase,
    failureType: a.failure_type,
    rootCauseCategory: a.root_cause_category,
    rootCauseDescription: a.root_cause_description,
    affectedAssetType: a.affected_asset_type,
    affectedAssetPath: a.affected_asset_path,
    evidence: (Array.isArray(a.evidence_json) ? a.evidence_json : []).map((ev) => ({
      stepRef: String(ev.stepRef ?? ev.step_ref ?? "trace"),
      reason: String(ev.reason ?? ""),
    })),
    severity: a.severity,
    confidence: Number(a.confidence),
    lowConfidence: a.low_confidence,
    suggestedAction: {
      type: String(a.suggested_action_json?.type ?? ""),
      description: String(a.suggested_action_json?.description ?? ""),
    },
    createdBy: a.created_by_name,
    createdAt: a.created_at,
  }));

  const proposals: BadcaseProposalView[] = proposalRows.map((p) => ({
    proposalId: p.proposal_id,
    badcaseId: p.badcase_id,
    evaluability: p.evaluability,
    targetSetId: p.target_set_id,
    targetSetName: p.target_set_name,
    targetSetVersion: p.target_set_version,
    createdCaseId: p.created_case_id,
    createdMembershipId: p.created_membership_id,
    status: p.status,
    note: p.note,
    createdBy: p.created_by_name,
    createdAt: p.created_at,
  }));

  return {
    ...mapBadcaseSummary(row),
    contextJson: row.context_json ?? {},
    analyses,
    proposals,
  };
}

/**
 * Syncs two automated Badcase signals into `web.evalops_badcase` (idempotent on (source_kind, source_ref)):
 * 1) Production anomalies from Agent `/v1/evalops/runs?anomalies_only=true`
 * 2) EvalOps Validation-only failed trials (`WHERE b.partition = 'validation'`, strictly excluding `test`!)
 */
export async function syncBadcasesInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  anomalyRuns: AgentEvalRunsResponse["items"];
}): Promise<{ importedAnomalies: number; importedEvalFailures: number }> {
  const { db, scope, actor, anomalyRuns } = params;
  let importedAnomalies = 0;
  let importedEvalFailures = 0;

  for (const run of anomalyRuns) {
    const runId = run.run_id;
    const question = (run.question || "（无问题摘要）").trim().slice(0, 4000);
    const reason = (run.reason_code || run.reason || run.status || "failed").trim();
    const id = randomUUID();
    const res = await db.query(
      `INSERT INTO web.evalops_badcase (
         badcase_id, tenant_id, workspace_id, badcase_code,
         source_kind, source_ref, source_run_id,
         title, question, question_norm_hash, actual_answer, expected_behavior,
         context_json, severity, status, created_by
       ) VALUES (
         $1,$2,$3,$4,'prod_anomaly',$5,$6,$7,$8,$9,$10,'',$11::jsonb,$12,'new',$13
       )
       ON CONFLICT (tenant_id, workspace_id, source_kind, source_ref) DO NOTHING`,
      [
        id,
        scope.tenantId,
        scope.workspaceId,
        makeBadcaseCode(id),
        `run:${runId}`,
        runId,
        `线上异常（${reason}）：${question.slice(0, 72)}`.slice(0, 200),
        question,
        normalizeQuestionHash(question),
        `运行状态：${run.status}；异常码：${reason}`,
        JSON.stringify({
          run_status: run.status,
          reason: run.reason ?? null,
          reason_code: run.reason_code ?? null,
          scene_id: run.scene_id ?? null,
          ended_at: run.ended_at ?? null,
        }),
        run.status === "failed" ? "high" : "medium",
        actor,
      ],
    );
    if (res.rowCount && res.rowCount > 0) importedAnomalies++;
  }

  // Strictly validation-only failed trials (Holdout `test` is NEVER queried or synced!)
  const { rows: failedTrials } = await db.query<{
    job_item_id: string;
    job_id: string;
    set_id: string;
    case_id: string;
    external_case_ref: string | null;
    question: string;
    rationale: string;
    verdict: string;
    score: string | null;
    hard_gate_failed: boolean;
    reasons_json: string[];
    method: string;
    job_name: string;
  }>(
    `SELECT i.job_item_id, i.job_id, b.set_id, i.case_id, i.external_case_ref,
            COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '（无问题）') AS question,
            COALESCE(jg.rationale, '') AS rationale,
            jg.verdict, jg.score::text, jg.hard_gate_failed,
            COALESCE(jg.reasons_json, '[]'::jsonb) AS reasons_json,
            b.method, j.name AS job_name
     FROM web.evalops_job_item i
     JOIN web.evalops_job j
       ON j.tenant_id = i.tenant_id AND j.workspace_id = i.workspace_id AND j.job_id = i.job_id
     JOIN web.evalops_job_binding b
       ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
      AND b.job_id = i.job_id AND b.binding_id = i.binding_id
     JOIN web.evalops_judgment jg ON jg.judgment_id = i.active_judgment_id
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     WHERE i.tenant_id = $1 AND i.workspace_id = $2
       AND b.partition = 'validation'
       AND i.execution_status = 'succeeded'
       AND i.grading_status = 'completed'
       AND jg.validity = 'valid'
       AND jg.verdict = 'failed'
     ORDER BY i.updated_at DESC
     LIMIT 60`,
    [scope.tenantId, scope.workspaceId],
  );

  for (const t of failedTrials) {
    const q = (t.question || "（无问题）").trim().slice(0, 4000);
    const id = randomUUID();
    const res = await db.query(
      `INSERT INTO web.evalops_badcase (
         badcase_id, tenant_id, workspace_id, badcase_code,
         source_kind, source_ref, source_job_id, source_job_item_id, source_set_id, source_case_id,
         title, question, question_norm_hash, actual_answer, expected_behavior,
         context_json, severity, status, created_by
       ) VALUES (
         $1,$2,$3,$4,'eval_failure',$5,$6,$7,$8,$9,$10,$11,$12,$13,'',$14::jsonb,$15,'new',$16
       )
       ON CONFLICT (tenant_id, workspace_id, source_kind, source_ref) DO NOTHING`,
      [
        id,
        scope.tenantId,
        scope.workspaceId,
        makeBadcaseCode(id),
        `job_item:${t.job_item_id}`,
        t.job_id,
        t.job_item_id,
        t.set_id,
        t.case_id,
        `评测失败（${t.external_case_ref || t.case_id.slice(0, 8)}）：${q.slice(0, 68)}`.slice(
          0,
          200,
        ),
        q,
        normalizeQuestionHash(q),
        t.rationale.slice(0, 12000),
        JSON.stringify({
          method: t.method,
          job_name: t.job_name,
          score: t.score !== null ? Number(t.score) : null,
          hard_gate_failed: t.hard_gate_failed,
          reasons: t.reasons_json ?? [],
        }),
        t.hard_gate_failed ? "high" : "medium",
        actor,
      ],
    );
    if (res.rowCount && res.rowCount > 0) importedEvalFailures++;
  }

  await auditEvalOps(db, scope, actor, "badcase.sync", null, {
    importedAnomalies,
    importedEvalFailures,
  });
  return { importedAnomalies, importedEvalFailures };
}

export async function createManualBadcaseInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  input: z.infer<typeof CreateManualBadcaseSchema>;
}): Promise<BadcaseDetail> {
  const { db, scope, actor, input } = params;
  const id = randomUUID();
  const code = makeBadcaseCode(id);
  await db.query(
    `INSERT INTO web.evalops_badcase (
       badcase_id, tenant_id, workspace_id, badcase_code,
       source_kind, source_ref, title, question, question_norm_hash,
       actual_answer, expected_behavior, failure_type, root_cause_category,
       affected_asset_path, severity, status, created_by
     ) VALUES (
       $1,$2,$3,$4,'manual',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'new',$15
     )`,
    [
      id,
      scope.tenantId,
      scope.workspaceId,
      code,
      `manual:${id}`,
      input.title,
      input.question,
      normalizeQuestionHash(input.question),
      input.actualAnswer,
      input.expectedBehavior,
      input.failureType ?? null,
      input.rootCauseCategory ?? null,
      input.affectedAssetPath || null,
      input.severity,
      actor,
    ],
  );
  await auditEvalOps(db, scope, actor, "badcase.create_manual", id, { badcaseCode: code });
  return readBadcaseDetail(db, scope, id);
}

export async function saveBadcaseDiagnosisInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  badcaseId: string;
  providerId: string;
  diagnosis: AgentEvolutionDiagnoseResponse;
}): Promise<BadcaseDetail> {
  const { db, scope, actor, badcaseId, providerId, diagnosis } = params;
  const { rows } = await db.query<{ status: string }>(
    `SELECT status FROM web.evalops_badcase
     WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );
  if (!rows[0]) reject("not_found", "Badcase 记录不存在。");

  const analysisId = randomUUID();
  await db.query(
    `INSERT INTO web.evalops_badcase_analysis (
       analysis_id, tenant_id, workspace_id, badcase_id, provider_id, model_label,
       is_badcase, failure_type, root_cause_category, root_cause_description,
       affected_asset_type, affected_asset_path, evidence_json,
       severity, confidence, low_confidence, suggested_action_json, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17::jsonb,$18
     )`,
    [
      analysisId,
      scope.tenantId,
      scope.workspaceId,
      badcaseId,
      providerId,
      diagnosis.model_label,
      diagnosis.is_badcase,
      diagnosis.failure_type,
      diagnosis.root_cause_category,
      diagnosis.root_cause_description,
      diagnosis.affected_asset_type ?? null,
      diagnosis.affected_asset_path ?? null,
      JSON.stringify(diagnosis.evidence),
      diagnosis.severity,
      diagnosis.confidence,
      diagnosis.low_confidence,
      JSON.stringify(diagnosis.suggested_action ?? {}),
      actor,
    ],
  );

  // Never overwrite already-confirmed human review status; otherwise move to pending_review
  await db.query(
    `UPDATE web.evalops_badcase
     SET latest_analysis_id = $1,
         failure_type = CASE WHEN status = 'confirmed' THEN failure_type ELSE $2 END,
         root_cause_category = CASE WHEN status = 'confirmed' THEN root_cause_category ELSE $3 END,
         affected_asset_path = CASE WHEN status = 'confirmed' THEN affected_asset_path ELSE $4 END,
         severity = CASE WHEN status = 'confirmed' THEN severity ELSE $5 END,
         status = CASE WHEN status IN ('confirmed', 'rejected') THEN status ELSE 'pending_review' END,
         updated_at = now()
     WHERE tenant_id=$6 AND workspace_id=$7 AND badcase_id=$8`,
    [
      analysisId,
      diagnosis.failure_type,
      diagnosis.root_cause_category,
      diagnosis.affected_asset_path ?? null,
      diagnosis.severity,
      scope.tenantId,
      scope.workspaceId,
      badcaseId,
    ],
  );

  await auditEvalOps(db, scope, actor, "badcase.diagnose", badcaseId, {
    analysisId,
    rootCause: diagnosis.root_cause_category,
    lowConfidence: diagnosis.low_confidence,
  });

  return readBadcaseDetail(db, scope, badcaseId);
}

export async function reviewBadcaseInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  badcaseId: string;
  input: z.infer<typeof ReviewBadcaseSchema>;
}): Promise<BadcaseDetail> {
  const { db, scope, actor, badcaseId, input } = params;
  const { rows } = await db.query<{ status: string }>(
    `SELECT status FROM web.evalops_badcase
     WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );
  if (!rows[0]) reject("not_found", "Badcase 记录不存在。");

  await db.query(
    `UPDATE web.evalops_badcase
     SET status = $1,
         failure_type = COALESCE($2, failure_type),
         root_cause_category = COALESCE($3, root_cause_category),
         affected_asset_path = CASE WHEN $4::boolean THEN $5 ELSE affected_asset_path END,
         severity = COALESCE($6, severity),
         reviewed_by = $7,
         reviewed_at = now(),
         review_note = $8,
         updated_at = now()
     WHERE tenant_id=$9 AND workspace_id=$10 AND badcase_id=$11`,
    [
      input.decision,
      input.failureType ?? null,
      input.rootCauseCategory ?? null,
      input.affectedAssetPath !== undefined,
      input.affectedAssetPath || null,
      input.severity ?? null,
      actor,
      input.reviewNote,
      scope.tenantId,
      scope.workspaceId,
      badcaseId,
    ],
  );

  await auditEvalOps(db, scope, actor, "badcase.review", badcaseId, {
    decision: input.decision,
  });
  return readBadcaseDetail(db, scope, badcaseId);
}

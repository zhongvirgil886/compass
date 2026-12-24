import "server-only";
import { randomUUID } from "node:crypto";
import { matchesSnapshot } from "../standards/dependencies";
import { requirements } from "../../../../contracts/evalops-policy";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";
import { withTransaction, type SqlClient } from "../../../platform/db";
import { ApplicationError } from "../../../platform/errors";
import type { TrustedModelContext } from "../../models/public";
import { createEvalAgentClient } from "./agent-client";
import { gradeTrialObservation, type JudgeOutputInput } from "./grading";
import {
  executionEnvironment,
  gradingEnvironment,
  verifiedTrialSources,
  type TrialSource,
} from "./preflight";
import {
  boundGoldVersionSql,
  readJobDetailInternal,
  type BindingSnapshotStorage,
  type JobTargetStorage,
} from "./queries";
import { isRestrictedEvolutionHoldout, sanitizeHoldoutSnapshot } from "./report";
import { resolveAutomatedHoldoutJudgment } from "../evolution/comparison";

// Keep helper type alias clean
type TrialItemPayload = Parameters<
  ReturnType<typeof createEvalAgentClient>["submitTrialsChunked"]
>[0]["trials"][number];

function jobContext(row: {
  created_by: string;
  tenant_id: string;
  workspace_id: string;
}): TrustedModelContext {
  return {
    actor_user_id: row.created_by,
    scope: {
      kind: "tenant",
      tenant_id: row.tenant_id,
      workspace_id: row.workspace_id,
    },
    purpose: "evalops",
  };
}

function resolvePassScore(def: BindingSnapshotStorage["standardDefinition"]): number {
  const s = def.scoring as { pass_score?: number };
  return typeof s.pass_score === "number" ? s.pass_score : 100;
}

export async function appendReportRevision(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
  actorId: string,
  triggerReason = "auto_freeze",
  note?: string | null,
): Promise<{ reportId: string; revisionNo: number } | null> {
  // Serialize explicit revisions and terminal transitions so none can overwrite or skip a revision.
  await db.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('evalops_report:' || $1::text, 0))`,
    [jobId],
  );

  const detail = await readJobDetailInternal(db, scope, jobId);
  const rawSnapshot = detail.liveReport;
  if (!rawSnapshot) return null;
  const snapshot = detail.restrictedHoldout ? sanitizeHoldoutSnapshot(rawSnapshot) : rawSnapshot;

  const { rows: jobRows } = await db.query<{
    job_code: string;
    name: string;
    comparison_mode: "single" | "compare";
    is_pilot: boolean;
    judgment_epoch: number;
  }>(
    `SELECT job_code, name, comparison_mode, is_pilot, judgment_epoch
     FROM web.evalops_job
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  const job = jobRows[0];
  if (!job) return null;

  const { rows: existing } = await db.query<{ report_id: string; latest_revision: number }>(
    `SELECT report_id, latest_revision
     FROM web.evalops_report
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3
     FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, jobId],
  );

  const reasonStr = note ? `${triggerReason}｜${note}` : triggerReason;

  if (!existing.length) {
    const reportId = randomUUID();
    const reportCode = `RPT-${job.job_code.replace(/^JOB-/, "")}`;
    await db.query(
      `INSERT INTO web.evalops_report (
         report_id, tenant_id, workspace_id, report_code, job_id, title,
         comparison_mode, is_pilot, latest_revision, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)`,
      [
        reportId,
        scope.tenantId,
        scope.workspaceId,
        reportCode,
        jobId,
        job.name,
        job.comparison_mode,
        job.is_pilot,
        actorId,
      ],
    );
    await db.query(
      `INSERT INTO web.evalops_report_revision (
         report_id, revision, tenant_id, workspace_id, judgment_epoch,
         recommendation, recommendation_reason, snapshot_json, created_by
       ) VALUES ($1,1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
      [
        reportId,
        scope.tenantId,
        scope.workspaceId,
        job.judgment_epoch,
        snapshot.recommendation,
        reasonStr,
        JSON.stringify(snapshot),
        actorId,
      ],
    );
    return { reportId, revisionNo: 1 };
  }

  const nextRev = existing[0].latest_revision + 1;
  await db.query(
    `INSERT INTO web.evalops_report_revision (
       report_id, revision, tenant_id, workspace_id, judgment_epoch,
       recommendation, recommendation_reason, snapshot_json, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
    [
      existing[0].report_id,
      nextRev,
      scope.tenantId,
      scope.workspaceId,
      job.judgment_epoch,
      snapshot.recommendation,
      reasonStr,
      JSON.stringify(snapshot),
      actorId,
    ],
  );
  await db.query(
    `UPDATE web.evalops_report
     SET latest_revision = $1
     WHERE report_id = $2`,
    [nextRev, existing[0].report_id],
  );
  return { reportId: existing[0].report_id, revisionNo: nextRev };
}

export async function recomputeJobStatus(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
  actorId: string,
): Promise<string> {
  const { rows: jRows } = await db.query<{
    status: string;
    cancel_reason: string | null;
    has_report: boolean;
  }>(
    `SELECT status, cancel_reason, EXISTS(SELECT 1 FROM web.evalops_report WHERE job_id=$3) AS has_report
     FROM web.evalops_job
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3
     FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  const job = jRows[0];
  if (!job) return "completed";

  const { rows: cRows } = await db.query<{
    total: number;
    exec_active: number;
    exec_running: number;
    exec_failed: number;
    exec_cancelled: number;
    grade_active: number;
    grade_failed: number;
    review_pending: number;
  }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE execution_status IN ('pending','queued','running'))::int AS exec_active,
            count(*) FILTER (WHERE execution_status = 'running')::int AS exec_running,
            count(*) FILTER (WHERE execution_status IN ('failed','timed_out'))::int AS exec_failed,
            count(*) FILTER (WHERE execution_status = 'cancelled')::int AS exec_cancelled,
            count(*) FILTER (WHERE execution_status = 'succeeded' AND grading_status IN ('pending','running'))::int AS grade_active,
            count(*) FILTER (WHERE execution_status = 'succeeded' AND grading_status = 'failed')::int AS grade_failed,
            count(*) FILTER (WHERE grading_status = 'review_required')::int AS review_pending
     FROM web.evalops_job_item
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
    [scope.tenantId, scope.workspaceId, jobId],
  );
  const c = cRows[0];

  let nextStatus = job.status;
  let clearCancel = false;
  let setFinished = false;

  if (c.exec_active > 0 || c.grade_active > 0) {
    nextStatus = c.exec_running > 0 || c.grade_active > 0 ? "running" : "queued";
  } else if (job.cancel_reason) {
    nextStatus = "cancelled";
    setFinished = true;
  } else if (c.exec_cancelled === c.total && c.total > 0) {
    nextStatus = "cancelled";
    setFinished = true;
  } else if (c.review_pending > 0) {
    nextStatus = "review_required";
    clearCancel = true;
    setFinished = true;
  } else if (c.exec_failed > 0 || c.grade_failed > 0) {
    nextStatus = "partial_failed";
    clearCancel = true;
    setFinished = true;
  } else {
    nextStatus = "completed";
    clearCancel = true;
    setFinished = true;
  }

  await db.query(
    `UPDATE web.evalops_job
     SET status = $1,
         cancel_reason = CASE WHEN $2 THEN NULL ELSE cancel_reason END,
         started_at = CASE WHEN started_at IS NULL AND $1 = 'running' THEN now() ELSE started_at END,
         finished_at = CASE WHEN $3 THEN COALESCE(finished_at, now()) ELSE NULL END,
         updated_at = now()
     WHERE tenant_id=$4 AND workspace_id=$5 AND job_id=$6`,
    [nextStatus, clearCancel, setFinished, scope.tenantId, scope.workspaceId, jobId],
  );

  // The job is locked above. A retry starts a new active period, a repeated poll does not.
  if (setFinished && (!job.has_report || job.status === "queued" || job.status === "running")) {
    await appendReportRevision(
      db,
      scope,
      jobId,
      actorId,
      "auto_freeze",
      job.has_report ? "重试完成" : null,
    );
  }
  return nextStatus;
}

/**
 * Dispatch any `execution_status = 'pending'` trials for a job to Agent, outside a DB transaction.
 */
export async function dispatchPendingTrialsForJob(jobId: string): Promise<void> {
  const loaded = await withTransaction("query", async (db) => {
    const { rows: jRows } = await db.query<{
      job_id: string;
      tenant_id: string;
      workspace_id: string;
      created_by: string;
      comparison_mode: "single" | "compare";
      target_config: JobTargetStorage;
      budget_config: { max_concurrency: number; max_tokens: number; max_cost_microusd: number };
    }>(
      `SELECT job_id, tenant_id, workspace_id, created_by, comparison_mode, target_config, budget_config
       FROM web.evalops_job
       WHERE job_id = $1 AND status IN ('queued','running') AND cancel_reason IS NULL`,
      [jobId],
    );
    const job = jRows[0];
    if (!job) return null;

    const { rows: items } = await db.query<
      TrialSource & {
        job_item_id: string;
        trial_key: string;
        variant_id: string;
        case_id: string;
        method_version: number;
        memory_fixtures: Record<string, unknown>[] | null;
        visible_input: Record<string, unknown>;
        script: Record<string, unknown>[];
      }
    >(
      `SELECT i.job_item_id, i.trial_key, i.variant_id, i.case_id,
              b.method, b.method_version, b.partition,
              b.binding_snapshot->'memoryFixturesByCaseId'->(i.case_id::text) AS memory_fixtures,
              b.binding_snapshot->'sourceDigestByCaseId'->>(i.case_id::text) AS source_digest,
              COALESCE(gr.material_snapshot->'visible_input', c.payload->'visible_input', jsonb_build_object('question', c.payload->>'question', 'history', '[]'::jsonb)) AS visible_input,
              COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment,
              COALESCE(gr.material_snapshot->'script', '[]'::jsonb) AS script
       FROM web.evalops_job_item i
       JOIN web.evalops_job_binding b
         ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
        AND b.job_id = i.job_id AND b.binding_id = i.binding_id
       LEFT JOIN web.evalops_gold_revision gr
         ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
       LEFT JOIN web.evalops_case c
         ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
        AND c.case_id = i.case_id AND c.case_version = i.case_version
       WHERE i.job_id = $1 AND i.execution_status = 'pending'
       ORDER BY i.job_item_id ASC`,
      [jobId],
    );
    if (!items.length) return null;
    return { job, items };
  });

  if (!loaded) return;
  const { job, items } = loaded;
  const client = createEvalAgentClient(jobContext(job));

  const scope = { tenantId: job.tenant_id, workspaceId: job.workspace_id };
  const sources = new Map<string, ReturnType<typeof verifiedTrialSources>>();
  const blocked: string[] = [];
  const trials: TrialItemPayload[] = [];
  for (const it of items) {
    const target =
      job.comparison_mode === "compare" && it.variant_id === "candidate"
        ? (job.target_config.targetB ?? job.target_config.targetA)
        : job.target_config.targetA;
    const fixtures = it.memory_fixtures ?? [];
    let sourceMaterials = sources.get(it.case_id);
    if (!sourceMaterials) {
      try {
        sourceMaterials = verifiedTrialSources(scope, job.created_by, it);
        sources.set(it.case_id, sourceMaterials);
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        blocked.push(it.job_item_id);
        continue;
      }
    }
    trials.push({
      trial_id: it.job_item_id,
      trial_key: it.trial_key,
      method: it.method,
      method_version: it.method_version,
      max_retries: 1,
      timeout_seconds: it.method === "run_answer" || it.method === "run_search" ? 180 : 60,
      input_payload: {
        visible_input: it.visible_input,
        environment: executionEnvironment(it.method, it.environment, target, sourceMaterials),
        script: it.script,
        ...(sourceMaterials.length ? { source_materials: sourceMaterials } : {}),
        ...(fixtures.length ? { memory_fixtures: fixtures } : {}),
      } as TrialItemPayload["input_payload"],
      target_config: target as unknown as TrialItemPayload["target_config"],
    });
  }
  if (blocked.length) {
    await withTransaction("command", async (db) => {
      await db.query(
        `UPDATE web.evalops_job_item SET execution_status='failed', failure_code='runtime_material_changed', updated_at=now()
         WHERE job_id=$1 AND job_item_id=ANY($2::uuid[]) AND execution_status='pending'`,
        [jobId, blocked],
      );
      await recomputeJobStatus(db, scope, jobId, job.created_by);
    });
  }
  if (!trials.length) return;

  try {
    const res = await client.submitTrialsChunked({
      job_id: job.job_id,
      max_concurrency: job.budget_config.max_concurrency,
      max_tokens: job.budget_config.max_tokens,
      max_cost_microusd: job.budget_config.max_cost_microusd,
      trials,
    });
    const dispatched = [...res.accepted_ids, ...res.existing_ids];
    if (dispatched.length) {
      await withTransaction("command", async (db) => {
        await db.query(
          `UPDATE web.evalops_job_item
           SET execution_status = 'queued', updated_at = now()
           WHERE job_id = $1 AND job_item_id = ANY($2::uuid[]) AND execution_status = 'pending'`,
          [job.job_id, dispatched],
        );
      });
    }
  } catch (err) {
    if (err instanceof ApplicationError && err.code === "forbidden") {
      await withTransaction("command", async (db) => {
        await db.query(
          `UPDATE web.evalops_job
           SET status = 'cancelled', cancel_reason = 'auth_revoked',
               finished_at = now(), updated_at = now()
           WHERE job_id = $1`,
          [job.job_id],
        );
        await db.query(
          `UPDATE web.evalops_job_item
           SET execution_status = 'cancelled', failure_code = 'auth_revoked', updated_at = now()
           WHERE job_id = $1 AND execution_status IN ('pending','queued','running')`,
          [job.job_id],
        );
        await settleStoppedGrading(db, job.job_id, "auth_revoked");
      });
    }
    // Transient errors leave execution_status='pending' so the next coordinator tick retries cleanly.
  }
}

// PostgreSQL keeps microseconds. Never pass the claim through a JS Date.
const ownsGrade = `job_item_id = $1 AND latest_attempt_no = $2
  AND execution_status = 'succeeded' AND grading_status = 'running'
  AND updated_at = $3::timestamptz
  AND updated_at >= statement_timestamp() - interval '150 seconds'`;

async function settleStoppedGrading(db: SqlClient, jobId: string, reason: string) {
  // Preserve completed trials and a current judge's right to settle its usage.
  await db.query(
    `UPDATE web.evalops_job_item
     SET grading_status = 'failed', failure_code = $2, updated_at = clock_timestamp()
     WHERE job_id = $1 AND execution_status = 'succeeded'
       AND (grading_status = 'pending' OR (grading_status = 'running'
         AND ($2 = 'auth_revoked' OR updated_at < statement_timestamp() - interval '150 seconds')))`,
    [jobId, reason],
  );
  await db.query(
    `UPDATE web.evalops_job_item
     SET execution_status = 'cancelled', failure_code = $2, updated_at = clock_timestamp()
     WHERE job_id = $1 AND execution_status = 'pending'`,
    [jobId, reason],
  );
}

/**
 * Reconcile one job:
 * 1. Dispatch any pending trials.
 * 2. Poll Agent outside TX, then apply status/cost updates inside a short TX.
 * 3. Claim up to four grades, one at a time (recover stale claims after 150s),
 *    call Agent `/trials/{id}` & `/judge` outside TX, then commit append-only judgments in short TX.
 * 4. Recompute job status and freeze a revision at the end of each execution.
 */
export async function reconcileJobOnce(jobId: string): Promise<void> {
  await dispatchPendingTrialsForJob(jobId);

  // Step 1: Read active job metadata in short TX
  const jobMeta = await withTransaction("query", async (db) => {
    const { rows } = await db.query<{
      job_id: string;
      tenant_id: string;
      workspace_id: string;
      created_by: string;
      status: string;
      target_config: JobTargetStorage;
    }>(
      `SELECT job_id, tenant_id, workspace_id, created_by, status, target_config
       FROM web.evalops_job
       WHERE job_id = $1`,
      [jobId],
    );
    return rows[0] ?? null;
  });
  if (!jobMeta || !["queued", "running"].includes(jobMeta.status)) return;

  const scope = { tenantId: jobMeta.tenant_id, workspaceId: jobMeta.workspace_id };
  const client = createEvalAgentClient(jobContext(jobMeta));

  // Step 2: Poll Agent outside TX if any trials are queued/running
  const hasInflight = await withTransaction("query", async (db) => {
    const { rows } = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM web.evalops_job_item
       WHERE job_id = $1 AND execution_status IN ('queued','running')`,
      [jobId],
    );
    return Number(rows[0]?.cnt ?? 0) > 0;
  });

  if (hasInflight) {
    try {
      const poll = await client.pollTrials({ job_id: jobId, trial_ids: null });
      await withTransaction("command", async (db) => {
        if (poll.control?.cancel_requested && poll.control.cancel_reason) {
          await db.query(
            `UPDATE web.evalops_job
             SET cancel_reason = COALESCE(cancel_reason, $1), updated_at = now()
             WHERE job_id = $2`,
            [poll.control.cancel_reason, jobId],
          );
        }
        for (const t of poll.trials) {
          const isSucceeded = t.status === "succeeded";
          await db.query(
            `UPDATE web.evalops_job_item
             SET execution_status = $1,
                 latest_attempt_no = GREATEST(latest_attempt_no, $2),
                 failure_code = $3,
                 latency_ms = COALESCE($4, latency_ms),
                 total_tokens = $5 + COALESCE(
                   (SELECT SUM(jg.judge_tokens) FROM web.evalops_judgment jg WHERE jg.job_item_id = evalops_job_item.job_item_id),
                   0
                 ),
                 exec_cost_microusd = $6,
                 retry_cost_microusd = $7,
                 cost_unknown = (cost_unknown OR $8),
                 grading_status = CASE
                   WHEN $9 AND grading_status IS NULL THEN 'pending'
                   WHEN NOT $9 THEN NULL
                   ELSE grading_status
                 END,
                 updated_at = now()
             WHERE job_id = $10 AND job_item_id = $11
               AND execution_status IN ('queued','running')
               AND latest_attempt_no <= $2`,
            [
              t.status,
              t.latest_attempt_no,
              t.last_failure_code ?? null,
              t.latency_ms ?? null,
              t.total_tokens,
              t.exec_cost_microusd,
              t.retry_cost_microusd,
              t.cost_unknown,
              isSucceeded,
              jobId,
              t.trial_id,
            ],
          );
        }
      });
    } catch (err) {
      if (err instanceof ApplicationError && err.code === "forbidden") {
        await withTransaction("command", async (db) => {
          await db.query(
            `UPDATE web.evalops_job
             SET status = 'cancelled', cancel_reason = 'auth_revoked',
                 finished_at = now(), updated_at = now()
             WHERE job_id = $1`,
            [jobId],
          );
          await db.query(
            `UPDATE web.evalops_job_item
             SET execution_status = 'cancelled', failure_code = 'auth_revoked', updated_at = now()
             WHERE job_id = $1 AND execution_status IN ('pending','queued','running')`,
            [jobId],
          );
          await settleStoppedGrading(db, jobId, "auth_revoked");
        });
        return;
      }
    }
  }

  // Serialize claims across SSE and background workers. No network call holds a DB lock.
  for (let n = 0; n < 4; n++) {
    const item = await withTransaction("command", async (db) => {
      const { rows: jobs } = await db.query<{ cancel_reason: string | null }>(
        `SELECT cancel_reason FROM web.evalops_job
       WHERE job_id = $1 AND status IN ('queued', 'running') FOR UPDATE`,
        [jobId],
      );
      if (!jobs[0]) return null;
      if (jobs[0].cancel_reason) {
        await settleStoppedGrading(db, jobId, jobs[0].cancel_reason);
        return null;
      }
      const { rows } = await db.query<{
        job_item_id: string;
        claim_token: string;
        case_id: string;
        latest_attempt_no: number;
        method: StandardMethod;
        method_version: number;
        partition: "validation" | "test";
        standard_id: string;
        standard_version: number;
        judge_mode: "rule" | "llm_judge" | "human";
        binding_snapshot: BindingSnapshotStorage;
        gold_expected: Record<string, unknown>;
        expected_schema_version: number;
        visible_input: Record<string, unknown>;
        environment: Record<string, unknown>;
      }>(
        `WITH picked AS (
         SELECT job_item_id
         FROM web.evalops_job_item
         WHERE job_id = $1
           AND execution_status = 'succeeded'
           AND (
             grading_status = 'pending'
             OR (grading_status = 'running' AND updated_at < statement_timestamp() - interval '150 seconds')
           )
           AND NOT EXISTS (
             SELECT 1 FROM web.evalops_job_item active
             WHERE active.job_id = $1 AND active.grading_status = 'running'
               AND active.updated_at >= statement_timestamp() - interval '150 seconds'
           )
         ORDER BY updated_at ASC, job_item_id ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       ),
       updated AS (
         UPDATE web.evalops_job_item i
         SET grading_status = 'running', updated_at = clock_timestamp()
         FROM picked p
         WHERE i.job_item_id = p.job_item_id
         RETURNING i.job_item_id, i.tenant_id, i.workspace_id, i.job_id, i.binding_id,
                   i.membership_id, i.case_id, i.case_version, i.gold_id,
                   i.expectation_revision, i.latest_attempt_no, i.updated_at::text AS claim_token
       )
       SELECT i.job_item_id, i.case_id, i.latest_attempt_no, i.claim_token,
              b.method, b.method_version, b.partition, b.standard_id, b.standard_version,
              b.judge_mode, b.binding_snapshot,
              gr.expected AS gold_expected,
              ${boundGoldVersionSql},
              COALESCE(gr.material_snapshot->'visible_input', c.payload->'visible_input', jsonb_build_object('question', c.payload->>'question', 'history', '[]'::jsonb)) AS visible_input,
              COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment
       FROM updated i
       JOIN web.evalops_job_binding b
         ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
        AND b.job_id = i.job_id AND b.binding_id = i.binding_id
       JOIN web.evalops_gold_revision gr
         ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
       LEFT JOIN web.evalops_case c
         ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
        AND c.case_id = i.case_id AND c.case_version = i.case_version`,
        [jobId],
      );
      return rows[0] ?? null;
    });
    if (!item) break;
    const claim = [item.job_item_id, item.latest_attempt_no, item.claim_token];
    const release = async (failure: string | null, cancel = false) =>
      withTransaction("command", async (db) => {
        const changed = await db.query(
          `UPDATE web.evalops_job_item
         SET grading_status = CASE WHEN $4::text IS NULL THEN 'pending' ELSE 'failed' END,
             failure_code = $4, updated_at = clock_timestamp()
         WHERE ${ownsGrade}`,
          [...claim, failure],
        );
        if (changed.rowCount && cancel && failure) {
          await db.query(
            `UPDATE web.evalops_job SET cancel_reason = COALESCE(cancel_reason, $2),
          updated_at = now() WHERE job_id = $1`,
            [jobId, failure],
          );
          await settleStoppedGrading(db, jobId, failure);
        }
      });
    // Step 4: Execute trialDetail + optional Judge HTTP OUTSIDE any DB transaction
    let rawObs: Record<string, unknown> = { environment_valid: false, completed: false };
    let attemptNo = Math.max(1, item.latest_attempt_no);

    try {
      const detail = await client.trialDetail(item.job_item_id);
      if (detail.observation && typeof detail.observation === "object") {
        rawObs = detail.observation as Record<string, unknown>;
      }
      if (detail.latest_attempt_no > 0) {
        attemptNo = detail.latest_attempt_no;
      }
    } catch (err) {
      if (err instanceof ApplicationError && ["forbidden", "not_found"].includes(err.code)) {
        await release("grading_detail_" + err.code);
        continue;
      }
      await release(null);
      break; // Don't immediately reclaim a failed detail request.
    }

    const def = item.binding_snapshot.standardDefinition;
    if (!matchesSnapshot(item.binding_snapshot) || attemptNo !== item.latest_attempt_no) {
      await release("grading_snapshot_mismatch");
      continue;
    }
    const req = requirements(def, item.method, item.gold_expected);
    const needsJudge =
      item.judge_mode === "llm_judge" || (item.judge_mode !== "human" && req.mode === "llm_judge");

    let judgeOut: JudgeOutputInput | null = null;
    let judgeError: string | null = null;
    let judgeTokens = 0;
    let budgetTripped: string | null = null;

    if (needsJudge) {
      const providerId = jobMeta.target_config.judgeProviderId;
      if (!providerId) {
        judgeError = "missing_judge_provider";
      } else {
        // A failed judge can still consume the remaining budget. Recheck the Agent's
        // authoritative control even if all executions have already settled.
        let control;
        try {
          ({ control } = await client.pollTrials({ job_id: jobId, trial_ids: [item.job_item_id] }));
        } catch (err) {
          if (err instanceof ApplicationError && err.code === "forbidden") {
            await release("auth_revoked", true);
          } else {
            await release(null);
          }
          break;
        }
        if (!control) {
          await release("grading_control_missing");
          break;
        }
        const stop = control.cancel_requested
          ? (control.cancel_reason ?? "user_cancelled")
          : control.used_tokens >= control.max_tokens
            ? "budget_exceeded:token"
            : control.used_cost_microusd >= control.max_cost_microusd
              ? "budget_exceeded:cost"
              : null;
        if (stop) {
          await release(stop, true);
          break;
        }
        const valid = await withTransaction("query", async (db) =>
          db.query(
            `SELECT job_item_id FROM web.evalops_job_item
           WHERE ${ownsGrade} AND EXISTS (
             SELECT 1 FROM web.evalops_job WHERE job_id=$4 AND cancel_reason IS NULL
               AND status IN ('queued','running')
           )`,
            [...claim, jobId],
          ),
        );
        if (!valid.rowCount) {
          await release(null);
          break;
        }
        try {
          const jRes = await client.judge({
            job_id: jobId,
            trial_id: item.job_item_id,
            provider_id: providerId,
            method: item.method,
            standard_definition: def as unknown as Record<string, never>,
            visible_input: item.visible_input as Record<string, never>,
            observation: rawObs as Record<string, never>,
            gold_expected: item.gold_expected as Record<string, never>,
            check_execution_budget: true,
          });
          judgeTokens = jRes.total_tokens;
          budgetTripped = jRes.budget_tripped_reason ?? null;
          judgeOut = {
            model: jRes.model,
            promptVersion: jRes.prompt_version,
            ratings: jRes.ratings as Record<string, number | "N/A">,
            assessments: jRes.assessments as Record<string, Record<string, unknown>>,
            semanticFlags: jRes.semantic_flags,
            e03FactMatches: jRes.e03_fact_matches as Record<string, Record<string, unknown>>,
            e04Matches: jRes.e04_matches as Record<string, unknown>,
            confidence: jRes.confidence,
            rationale: jRes.rationale,
            evidenceRefs: jRes.evidence_refs,
            costMicrousd: jRes.cost_microusd,
            costUnknown: jRes.cost_unknown,
          };
          // Holdout 自动化终检遇低置信度时追加 1 次盲评复核，避免进入 review_required 死锁
          const isHoldoutAutomated = isRestrictedEvolutionHoldout(
            jobMeta.target_config,
            item.partition,
          );
          if (isHoldoutAutomated && !budgetTripped && judgeOut.confidence < 0.75) {
            try {
              const second = await client.judge({
                job_id: jobId,
                trial_id: item.job_item_id,
                provider_id: providerId,
                method: item.method,
                standard_definition: def as unknown as Record<string, never>,
                visible_input: item.visible_input as Record<string, never>,
                observation: rawObs as Record<string, never>,
                gold_expected: item.gold_expected as Record<string, never>,
                check_execution_budget: true,
              });
              judgeTokens += second.total_tokens;
              budgetTripped = second.budget_tripped_reason ?? budgetTripped;
              const combinedCost = (judgeOut.costMicrousd ?? 0) + second.cost_microusd;
              const combinedUnknown = Boolean(judgeOut.costUnknown || second.cost_unknown);
              if (second.confidence > judgeOut.confidence) {
                judgeOut = {
                  model: second.model,
                  promptVersion: second.prompt_version,
                  ratings: second.ratings as Record<string, number | "N/A">,
                  assessments: second.assessments as Record<string, Record<string, unknown>>,
                  semanticFlags: second.semantic_flags,
                  e03FactMatches: second.e03_fact_matches as Record<
                    string,
                    Record<string, unknown>
                  >,
                  e04Matches: second.e04_matches as Record<string, unknown>,
                  confidence: second.confidence,
                  rationale: second.rationale,
                  evidenceRefs: second.evidence_refs,
                  costMicrousd: combinedCost,
                  costUnknown: combinedUnknown,
                };
              } else {
                judgeOut.costMicrousd = combinedCost;
                judgeOut.costUnknown = combinedUnknown;
              }
            } catch {
              // Keep first judge output on second-opinion failure
            }
          }
        } catch (err) {
          judgeError = err instanceof ApplicationError ? err.code : "judge_unavailable";
        }
      }
    }

    const automatedHoldoutGate = isRestrictedEvolutionHoldout(
      jobMeta.target_config,
      item.partition,
    );
    const rawGraded = gradeTrialObservation({
      caseId: item.case_id,
      standardId: item.standard_id,
      standardVersion: item.standard_version,
      standardDefinition: def,
      effectiveJudgeMode: item.judge_mode,
      method: item.method,
      methodVersion: item.method_version,
      expectedSchemaVersion: item.expected_schema_version,
      goldExpected: item.gold_expected,
      environment: gradingEnvironment(item, jobMeta.target_config.targetA),
      rawObservation: rawObs,
      judge: judgeOut,
      judgeError,
    });
    const passScore =
      typeof (def.scoring as { pass_score?: number }).pass_score === "number"
        ? (def.scoring as { pass_score: number }).pass_score
        : 100;
    const graded = automatedHoldoutGate
      ? resolveAutomatedHoldoutJudgment(rawGraded, passScore)
      : rawGraded;
    // A lost judge response provides no usage receipt, even if the upstream ran.
    if (judgeError && judgeError !== "missing_judge_provider") graded.costUnknown = true;

    // Step 5: Short TX append-only judgment insert & item update
    await withTransaction("command", async (db) => {
      const locked = await db.query(
        `SELECT job_item_id FROM web.evalops_job_item WHERE ${ownsGrade} FOR UPDATE`,
        claim,
      );
      if (!locked.rowCount) return;
      const { rows: maxRows } = await db.query<{ next_no: number }>(
        `SELECT COALESCE(MAX(judgment_no), 0)::int + 1 AS next_no
         FROM web.evalops_judgment
         WHERE job_item_id = $1`,
        [item.job_item_id],
      );
      const judgmentId = randomUUID();
      const judgmentNo = maxRows[0]?.next_no ?? 1;
      const sourceKind = graded.source === "human" ? "human_review" : graded.source;
      const hardGateFailed = Object.values(graded.gates).some((v) => v === "fail");

      await db.query(
        `INSERT INTO web.evalops_judgment (
           judgment_id, tenant_id, workspace_id, job_id, job_item_id,
           judgment_no, attempt_no, standard_id, standard_version, standard_digest,
           source_kind, judge_model, judge_prompt_version, verdict, validity,
           score, pass_score, hard_gate_failed, confidence, review_trigger,
           gates_json, checks_json, parts_json, ratings_json, reasons_json,
           evidence_refs_json, rationale, judge_tokens, judge_cost_microusd, judge_cost_unknown
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
           $16,$17,$18,$19,$20,$21::jsonb,$22::jsonb,$23::jsonb,$24::jsonb,$25::jsonb,
           $26::jsonb,$27,$28,$29,$30
         )`,
        [
          judgmentId,
          scope.tenantId,
          scope.workspaceId,
          jobId,
          item.job_item_id,
          judgmentNo,
          attemptNo,
          item.standard_id,
          item.standard_version,
          item.binding_snapshot.standardDigest,
          sourceKind,
          graded.judgeModel,
          graded.promptVersion,
          graded.verdict,
          graded.validity,
          graded.score,
          resolvePassScore(def),
          hardGateFailed,
          graded.confidence,
          graded.reviewReason,
          JSON.stringify(graded.gates),
          JSON.stringify(graded.checks),
          JSON.stringify(graded.parts),
          Object.keys(graded.ratings).length ? JSON.stringify(graded.ratings) : null,
          JSON.stringify(graded.reasons),
          JSON.stringify(graded.evidenceRefs),
          graded.rationale,
          judgeTokens,
          graded.costMicrousd,
          graded.costUnknown,
        ],
      );

      await db.query(
        `UPDATE web.evalops_job_item
         SET active_judgment_id = $1,
             grading_status = $2,
             total_tokens = total_tokens + $3,
             judge_cost_microusd = judge_cost_microusd + $4,
             cost_unknown = (cost_unknown OR $5),
             updated_at = now()
         WHERE job_item_id = $6`,
        [
          judgmentId,
          graded.gradingStatus,
          judgeTokens,
          graded.costMicrousd,
          graded.costUnknown,
          item.job_item_id,
        ],
      );

      if (budgetTripped) {
        await db.query(
          `UPDATE web.evalops_job
           SET cancel_reason = COALESCE(cancel_reason, $1), updated_at = now()
           WHERE job_id = $2`,
          [budgetTripped, jobId],
        );
        await settleStoppedGrading(db, jobId, budgetTripped);
      }
    });
    if (budgetTripped) break;
  }

  // Step 6: Recompute job status and freeze a report revision when settled
  await withTransaction("command", async (db) => {
    await recomputeJobStatus(db, scope, jobId, jobMeta.created_by);
  });
}

/**
 * Background tick run every 4 seconds by `instrumentation.ts` singleton timer.
 * Uses two independent non-blocking guards so slow LLM Judge reconciliation
 * never starves serial Evolution task dispatching.
 */
let tickRunning = false;
let evoTickRunning = false;

async function runEvolutionTickOnce(): Promise<void> {
  if (evoTickRunning) return;
  evoTickRunning = true;
  try {
    const { advanceEvolutionTasksOnce } = await import("../evolution/orchestrator");
    await advanceEvolutionTasksOnce();
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "42P01") {
      console.error("evalops.evolution.tick_failed", err);
    }
  } finally {
    evoTickRunning = false;
  }
}

export async function runCoordinatorTick(): Promise<void> {
  // Always kick off Evolution orchestration independently of job reconciliation lock
  void runEvolutionTickOnce();

  if (tickRunning) return;
  tickRunning = true;
  try {
    const activeIds = await withTransaction("query", async (db) => {
      const { rows } = await db.query<{ job_id: string }>(
        `SELECT job_id
         FROM web.evalops_job
         WHERE status IN ('queued','running')
         ORDER BY created_at ASC
         LIMIT 10`,
      );
      return rows.map((r) => r.job_id);
    });
    // A slow judge in one job must not serialize other jobs in the same tick.
    const results = await Promise.allSettled(activeIds.map(reconcileJobOnce));
    for (const result of results) {
      if (result.status === "rejected")
        console.error("evalops.coordinator.job_failed", result.reason);
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== "42P01") {
      console.error("evalops.coordinator.tick_failed", err);
    }
  } finally {
    tickRunning = false;
  }
}

import "server-only";
import { randomUUID } from "node:crypto";
import type {
  EvolutionComparisonResult,
  EvolutionExperimentStage,
  EvolutionMethod,
  EvolutionObjectiveConfig,
} from "../../../../contracts/evalops-evolution";
import type {
  EvalBindingDraft,
  EvalJobBudget,
  EvalTargetConfig,
} from "../../../../contracts/evalops-execution";
import { withTransaction, type SqlClient } from "../../../platform/db";
import type { TrustedModelContext } from "../../models/public";
import { createEvalAgentClient } from "../execution/agent-client";
import { createEvolutionEvalJob } from "../execution/commands";
import { dispatchPendingTrialsForJob } from "../execution/coordinator";
import {
  MAX_ACTIVE_JOBS_PER_WORKSPACE,
  readAdmission,
  readJobDetailInternal,
} from "../execution/queries";
import { evalSources } from "../sources";
import { buildEvolutionComparison, type TrialSnapshotRow } from "./comparison";
import { checkHoldoutContamination } from "./tasks";

interface TaskOrchestratorRow {
  task_id: string;
  tenant_id: string;
  workspace_id: string;
  task_code: string;
  name: string;
  target_asset_type: "prompt" | "skill";
  target_asset_path: string;
  baseline_snapshot_no: number;
  set_id: string;
  set_version: number;
  method: EvolutionMethod;
  standard_id: string;
  standard_version: number;
  provider_id: string;
  judge_provider_id: string;
  smoke_case_ids: string[];
  objective_config: EvolutionObjectiveConfig;
  holdout_contaminated: boolean;
  status: string;
  current_round: number;
  selected_candidate_id: string | null;
  baseline_smoke_job_id: string | null;
  baseline_validation_job_id: string | null;
  baseline_holdout_job_id: string | null;
  created_by: string;
}

interface ExpRow {
  evo_exp_id: string;
  task_id: string;
  candidate_id: string | null;
  round_no: number;
  stage: EvolutionExperimentStage;
  queue_order: number;
  status: string;
  evalops_job_id: string | null;
  evalops_report_id: string | null;
}

const DEFAULT_EVO_BUDGET: EvalJobBudget = {
  max_concurrency: 2,
  max_tokens: 2_000_000,
  max_cost_microusd: 20_000_000,
};

function evalTrustedContext(task: {
  tenant_id: string;
  workspace_id: string;
  created_by: string;
}): TrustedModelContext {
  return {
    actor_user_id: task.created_by,
    scope: {
      kind: "tenant",
      tenant_id: task.tenant_id,
      workspace_id: task.workspace_id,
    },
    purpose: "evalops",
  };
}

/**
 * Fetches `consumed_target_paths` per trial from Agent outside DB transaction
 * so comparison engine can compute accurate affected-subset anti-placebo metrics.
 */
async function loadConsumedMapFromAgent(
  client: ReturnType<typeof createEvalAgentClient>,
  itemIds: string[],
  targetAssetPath: string,
): Promise<Map<string, boolean>> {
  const consumed = new Map<string, boolean>();
  for (const itemId of itemIds) {
    // Do NOT silently swallow transient Agent errors (503/timeout) as consumed=false;
    // throwing keeps the experiment dispatched and retries safely on the next 4s tick.
    const det = await client.trialDetail(itemId);
    const manifest = (det.environment_manifest ?? {}) as Record<string, unknown>;
    const targets = Array.isArray(manifest.consumed_target_paths)
      ? manifest.consumed_target_paths.map(String)
      : [];
    const overrides = Array.isArray(manifest.consumed_override_paths)
      ? manifest.consumed_override_paths.map(String)
      : [];
    consumed.set(itemId, targets.includes(targetAssetPath) || overrides.includes(targetAssetPath));
  }
  return consumed;
}

async function buildTrialSnapshotsForJob(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
  consumedByItemId: Map<string, boolean>,
): Promise<{ rows: TrialSnapshotRow[]; reportId: string | null }> {
  const detail = await readJobDetailInternal(db, scope, jobId);
  const rows: TrialSnapshotRow[] = detail.items.map((item) => {
    const jg = item.latestJudgment;
    const hardGateFailed = jg ? Object.values(jg.gates).some((v) => v === "fail") : false;
    return {
      caseId: item.caseId,
      externalCaseRef: item.externalId,
      questionSummary: item.question.slice(0, 140),
      jobItemId: item.itemId,
      executionStatus: item.status,
      gradingStatus: item.gradingStatus,
      validity: jg?.validity ?? null,
      verdict: jg?.verdict ?? null,
      needsHumanReview: Boolean(jg?.needsHumanReview || item.gradingStatus === "review_required"),
      score: jg?.score ?? null,
      hardGateFailed,
      gates: (jg?.gates ?? {}) as TrialSnapshotRow["gates"],
      ratings: (jg?.ratings ?? {}) as TrialSnapshotRow["ratings"],
      consumedTarget: consumedByItemId.get(item.itemId) ?? false,
      totalTokens: item.totalTokens,
      latencyMs: item.latencyMs,
    };
  });
  return { rows, reportId: detail.job.reportId };
}

/**
 * 11-dimension strict Baseline reuse lookup inside the same workspace:
 * matches (setId, setVersion, partition, method, standardId, standardVersion,
 * providerId, judgeProviderId, baselineSnapshotNo, targetAssetPath, explicitCaseIds/full).
 */
async function findReusableBaselineJob(
  db: SqlClient,
  task: TaskOrchestratorRow,
  stage: "baseline_smoke" | "baseline_validation" | "baseline_holdout",
): Promise<{ jobId: string; reportId: string | null } | null> {
  const partition = stage === "baseline_holdout" ? "test" : "validation";
  const wantStrategy = stage === "baseline_smoke" ? "explicit_ids" : "full";
  const expectedIdsJson =
    stage === "baseline_smoke" ? JSON.stringify([...task.smoke_case_ids].sort()) : null;

  const { rows } = await db.query<{
    job_id: string;
    report_id: string | null;
    binding_snapshot: { sampleStrategy?: string; explicitCaseIds?: string[] };
  }>(
    `SELECT j.job_id, r.report_id, b.binding_snapshot
     FROM web.evalops_job j
     JOIN web.evalops_job_binding b
       ON b.tenant_id = j.tenant_id AND b.workspace_id = j.workspace_id AND b.job_id = j.job_id
     LEFT JOIN web.evalops_report r ON r.job_id = j.job_id
     WHERE j.tenant_id = $1 AND j.workspace_id = $2
       AND j.status = 'completed'
       AND j.comparison_mode = 'single'
       AND j.repeat_count = 1
       AND b.set_id = $3 AND b.set_version = $4 AND b.partition = $5
       AND b.method = $6 AND b.standard_id = $7 AND b.standard_version = $8
       AND j.target_config->'targetA'->>'provider_id' = $9
       AND j.target_config->>'judgeProviderId' = $10
       AND (j.target_config->'targetA'->>'prompt_snapshot_no')::int = $11
       AND j.target_config->'targetA'->'evolution'->'target_asset_paths' = $12::jsonb
       AND COALESCE(j.target_config->'targetA'->'evolution'->'prompt_overrides', '{}'::jsonb) = '{}'::jsonb
     ORDER BY j.finished_at DESC NULLS LAST
     LIMIT 10`,
    [
      task.tenant_id,
      task.workspace_id,
      task.set_id,
      task.set_version,
      partition,
      task.method,
      task.standard_id,
      task.standard_version,
      task.provider_id,
      task.judge_provider_id,
      task.baseline_snapshot_no,
      JSON.stringify([task.target_asset_path]),
    ],
  );

  for (const r of rows) {
    const snap = r.binding_snapshot ?? {};
    if (wantStrategy === "full") {
      if ((snap.sampleStrategy ?? "full") === "full") {
        return { jobId: r.job_id, reportId: r.report_id };
      }
    } else if (snap.sampleStrategy === "explicit_ids") {
      const ids = Array.isArray(snap.explicitCaseIds) ? [...snap.explicitCaseIds].sort() : [];
      if (JSON.stringify(ids) === expectedIdsJson) {
        return { jobId: r.job_id, reportId: r.report_id };
      }
    }
  }
  return null;
}

function rankCandidateScore(comp: EvolutionComparisonResult | null, metric: string): number {
  if (!comp) return -9999;
  const tier =
    comp.decision === "READY_FOR_REVIEW" ? 1000 : comp.decision === "NEEDS_DECISION" ? 500 : -1000;
  let delta = comp.metrics.passRateDelta;
  if (metric === "avg_score") delta = (comp.metrics.avgScoreDelta ?? 0) / 100;
  else if (metric.startsWith("rubric_rating:")) {
    const k = metric.slice("rubric_rating:".length);
    delta = comp.metrics.rubricDeltas[k]?.delta ?? 0;
  }
  return tier + delta * 100 + comp.metrics.passRateDelta * 10;
}

async function advanceSingleTask(taskId: string): Promise<void> {
  // Phase 1: Inspect task + active/pending experiment in a short read TX
  const state = await withTransaction("query", async (db) => {
    const { rows: tRows } = await db.query<TaskOrchestratorRow>(
      `SELECT task_id, tenant_id, workspace_id, task_code, name,
              target_asset_type, target_asset_path, baseline_snapshot_no,
              set_id, set_version, method, standard_id, standard_version,
              provider_id, judge_provider_id, smoke_case_ids, objective_config,
              holdout_contaminated, status, current_round, selected_candidate_id,
              baseline_smoke_job_id, baseline_validation_job_id, baseline_holdout_job_id,
              created_by
       FROM web.evalops_evolution_task
       WHERE task_id = $1`,
      [taskId],
    );
    const task = tRows[0];
    if (!task || !["evaluating", "holdout_evaluating"].includes(task.status)) return null;

    const { rows: exps } = await db.query<ExpRow>(
      `SELECT evo_exp_id, task_id, candidate_id, round_no, stage, queue_order,
              status, evalops_job_id, evalops_report_id
       FROM web.evalops_evolution_experiment
       WHERE task_id = $1
       ORDER BY queue_order ASC`,
      [taskId],
    );
    const dispatched = exps.find((e) => e.status === "dispatched") ?? null;
    const hasIncomplete = exps.some((e) => e.status === "incomplete");
    const nextPending = !hasIncomplete ? (exps.find((e) => e.status === "pending") ?? null) : null;

    let dispatchedJob: {
      status: string;
      cancel_reason: string | null;
      itemIds: string[];
    } | null = null;
    let baselineItemIds: string[] = [];
    let baselineJobIdForStage: string | null = null;

    if (dispatched?.evalops_job_id) {
      const { rows: jRows } = await db.query<{ status: string; cancel_reason: string | null }>(
        `SELECT status, cancel_reason FROM web.evalops_job WHERE job_id = $1`,
        [dispatched.evalops_job_id],
      );
      if (jRows[0]) {
        const { rows: itRows } = await db.query<{ job_item_id: string }>(
          `SELECT job_item_id FROM web.evalops_job_item WHERE job_id = $1`,
          [dispatched.evalops_job_id],
        );
        dispatchedJob = {
          status: jRows[0].status,
          cancel_reason: jRows[0].cancel_reason,
          itemIds: itRows.map((r) => r.job_item_id),
        };
      }
      if (dispatched.stage === "candidate_smoke")
        baselineJobIdForStage = task.baseline_smoke_job_id;
      else if (dispatched.stage === "candidate_validation")
        baselineJobIdForStage = task.baseline_validation_job_id;
      else if (dispatched.stage === "candidate_holdout")
        baselineJobIdForStage = task.baseline_holdout_job_id;

      if (baselineJobIdForStage) {
        const { rows: bItems } = await db.query<{ job_item_id: string }>(
          `SELECT job_item_id FROM web.evalops_job_item WHERE job_id = $1`,
          [baselineJobIdForStage],
        );
        baselineItemIds = bItems.map((r) => r.job_item_id);
      }
    }

    return {
      task,
      exps,
      dispatched,
      nextPending,
      dispatchedJob,
      baselineJobIdForStage,
      baselineItemIds,
    };
  });

  if (!state) return;
  const { task, dispatched, nextPending, dispatchedJob, baselineJobIdForStage, baselineItemIds } =
    state;
  const scope = { tenantId: task.tenant_id, workspaceId: task.workspace_id };
  const trusted = evalTrustedContext(task);
  const client = createEvalAgentClient(trusted);

  // Phase 2: Settle a currently dispatched experiment if its underlying EvalOps Job reached a terminal state
  if (dispatched && dispatched.evalops_job_id && dispatchedJob) {
    if (["queued", "running"].includes(dispatchedJob.status)) {
      return; // Still running; wait for coordinator's reconcileJobOnce
    }

    if (dispatchedJob.status === "review_required") {
      await withTransaction("command", async (db) => {
        await db.query(
          `UPDATE web.evalops_evolution_experiment
           SET status = 'incomplete',
               error_message = '关联验证集评测存在待人工复核试次，请前往 EvalOps 运行页完成人工复核后自动恢复。',
               updated_at = now()
           WHERE evo_exp_id = $1 AND status = 'dispatched'`,
          [dispatched.evo_exp_id],
        );
        await db.query(
          `UPDATE web.evalops_evolution_task
           SET last_error = '验证集子运行存在待人工复核试次，请完成复核后自动继续对比。',
               updated_at = now()
           WHERE task_id = $1`,
          [task.task_id],
        );
      });
      return;
    }

    if (dispatchedJob.status !== "completed") {
      const errMsg = `子实验运行结束状态为 ${dispatchedJob.status}${dispatchedJob.cancel_reason ? `（${dispatchedJob.cancel_reason}）` : ""}`;
      await withTransaction("command", async (db) => {
        await db.query(
          `UPDATE web.evalops_evolution_experiment
           SET status = 'failed', error_message = $1, updated_at = now()
           WHERE evo_exp_id = $2 AND status = 'dispatched'`,
          [errMsg, dispatched.evo_exp_id],
        );
        if (dispatched.stage.startsWith("baseline_")) {
          const nextTaskStatus =
            dispatched.stage === "baseline_holdout" ? "human_review" : "failed";
          await db.query(
            `UPDATE web.evalops_evolution_task
             SET status = $1,
                 holdout_failed_locked = CASE WHEN $2 THEN true ELSE holdout_failed_locked END,
                 last_error = $3, revision = revision + 1, updated_at = now()
             WHERE task_id = $4`,
            [
              nextTaskStatus,
              dispatched.stage === "baseline_holdout",
              `基线子实验失败：${errMsg}`,
              task.task_id,
            ],
          );
        } else if (dispatched.candidate_id) {
          const { rows: lockRows } = await db.query<{
            baseline_smoke_job_id: string | null;
            baseline_validation_job_id: string | null;
          }>(
            `SELECT baseline_smoke_job_id, baseline_validation_job_id
             FROM web.evalops_evolution_task WHERE task_id = $1 FOR UPDATE`,
            [task.task_id],
          );
          await db.query(
            `UPDATE web.evalops_evolution_candidate
             SET status = 'incomplete_eval', updated_at = now()
             WHERE candidate_id = $1`,
            [dispatched.candidate_id],
          );
          if (dispatched.stage === "candidate_smoke") {
            const { rows: remRows } = await db.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM web.evalops_evolution_experiment
               WHERE task_id = $1 AND round_no = $2 AND stage = 'candidate_smoke'
                 AND status IN ('pending', 'dispatched')`,
              [task.task_id, dispatched.round_no],
            );
            if ((remRows[0]?.cnt ?? 0) === 0 && lockRows[0]) {
              await settleSmokeRoundAndPromoteTop1(db, task, dispatched.round_no, lockRows[0]);
            }
          } else if (dispatched.stage === "candidate_validation") {
            await db.query(
              `UPDATE web.evalops_evolution_task
               SET status = 'human_review',
                   last_error = $1, revision = revision + 1, updated_at = now()
               WHERE task_id = $2`,
              [`候选全量 Validation 评测失败：${errMsg}`, task.task_id],
            );
          } else if (dispatched.stage === "candidate_holdout") {
            await db.query(
              `UPDATE web.evalops_evolution_task
               SET status = 'human_review', holdout_failed_locked = true,
                   last_error = $1, revision = revision + 1, updated_at = now()
               WHERE task_id = $2`,
              [`Holdout 候选终检未完整结束：${errMsg}`, task.task_id],
            );
          }
        }
      });
      return;
    }

    // Job is completed! Fetch Agent consumed_target_paths OUTSIDE DB TX
    const candConsumed = await loadConsumedMapFromAgent(
      client,
      dispatchedJob.itemIds,
      task.target_asset_path,
    );
    const baseConsumed =
      baselineJobIdForStage && baselineItemIds.length
        ? await loadConsumedMapFromAgent(client, baselineItemIds, task.target_asset_path)
        : new Map<string, boolean>();

    const consumedHits = [...candConsumed.values()].filter(Boolean).length;
    const totalTrials = dispatchedJob.itemIds.length;

    await withTransaction("command", async (db) => {
      // Lock task row to serialize settlement
      const { rows: lockRows } = await db.query<{
        status: string;
        baseline_smoke_job_id: string | null;
        baseline_validation_job_id: string | null;
        baseline_holdout_job_id: string | null;
      }>(
        `SELECT status, baseline_smoke_job_id, baseline_validation_job_id, baseline_holdout_job_id
         FROM web.evalops_evolution_task WHERE task_id = $1 FOR UPDATE`,
        [task.task_id],
      );
      if (!lockRows[0] || !["evaluating", "holdout_evaluating"].includes(lockRows[0].status)) {
        return;
      }

      const candSnap = await buildTrialSnapshotsForJob(
        db,
        scope,
        dispatched.evalops_job_id!,
        candConsumed,
      );

      await db.query(
        `UPDATE web.evalops_evolution_experiment
         SET status = 'completed',
             evalops_report_id = COALESCE(evalops_report_id, $1),
             consumed_hits = $2,
             total_trials = $3,
             error_message = NULL,
             updated_at = now()
         WHERE evo_exp_id = $4 AND status = 'dispatched'`,
        [candSnap.reportId, consumedHits, totalTrials, dispatched.evo_exp_id],
      );

      // Update task baseline job pointer when baseline completes
      if (dispatched.stage === "baseline_smoke") {
        await db.query(
          `UPDATE web.evalops_evolution_task SET baseline_smoke_job_id = $1, updated_at = now() WHERE task_id = $2`,
          [dispatched.evalops_job_id, task.task_id],
        );
        return;
      }
      if (dispatched.stage === "baseline_validation") {
        await db.query(
          `UPDATE web.evalops_evolution_task SET baseline_validation_job_id = $1, updated_at = now() WHERE task_id = $2`,
          [dispatched.evalops_job_id, task.task_id],
        );
        return;
      }
      if (dispatched.stage === "baseline_holdout") {
        await db.query(
          `UPDATE web.evalops_evolution_task SET baseline_holdout_job_id = $1, updated_at = now() WHERE task_id = $2`,
          [dispatched.evalops_job_id, task.task_id],
        );
        return;
      }

      // Candidate stage settlement -> compute paired comparison against corresponding Baseline
      if (!dispatched.candidate_id || !baselineJobIdForStage) return;
      const baseSnap = await buildTrialSnapshotsForJob(
        db,
        scope,
        baselineJobIdForStage,
        baseConsumed,
      );
      const partition = dispatched.stage === "candidate_holdout" ? "test" : "validation";
      let holdoutContaminatedNow = task.holdout_contaminated;
      if (dispatched.stage === "candidate_holdout") {
        holdoutContaminatedNow =
          holdoutContaminatedNow ||
          (await checkHoldoutContamination(db, scope, task.set_id, task.set_version));
        if (holdoutContaminatedNow && !task.holdout_contaminated) {
          await db.query(
            `UPDATE web.evalops_evolution_task
             SET holdout_contaminated = true, updated_at = now()
             WHERE task_id = $1`,
            [task.task_id],
          );
        }
      }
      const comparison = buildEvolutionComparison({
        partition,
        baseline: baseSnap.rows,
        candidate: candSnap.rows,
        objective: task.objective_config,
        holdoutContaminated: holdoutContaminatedNow,
      });

      if (dispatched.stage === "candidate_smoke") {
        const candStatus =
          comparison.decision === "GATE_FAILED" || comparison.decision === "INVALID"
            ? "smoke_failed"
            : "evaluated";
        await db.query(
          `UPDATE web.evalops_evolution_candidate
           SET smoke_comparison_json = $1::jsonb, status = $2, updated_at = now()
           WHERE candidate_id = $3`,
          [JSON.stringify(comparison), candStatus, dispatched.candidate_id],
        );

        // Check if ALL candidate_smoke experiments in this round are now finished
        const { rows: remRows } = await db.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM web.evalops_evolution_experiment
           WHERE task_id = $1 AND round_no = $2 AND stage = 'candidate_smoke'
             AND status IN ('pending', 'dispatched')`,
          [task.task_id, dispatched.round_no],
        );
        if ((remRows[0]?.cnt ?? 0) === 0) {
          await settleSmokeRoundAndPromoteTop1(db, task, dispatched.round_no, lockRows[0]);
        }
      } else if (dispatched.stage === "candidate_validation") {
        const candStatus = comparison.decision === "READY_FOR_REVIEW" ? "selected" : "evaluated";
        await db.query(
          `UPDATE web.evalops_evolution_candidate
           SET validation_comparison_json = $1::jsonb, status = $2, updated_at = now()
           WHERE candidate_id = $3`,
          [JSON.stringify(comparison), candStatus, dispatched.candidate_id],
        );
        await db.query(
          `UPDATE web.evalops_evolution_task
           SET selected_candidate_id = $1,
               status = 'human_review',
               revision = revision + 1,
               last_error = NULL,
               updated_at = now()
           WHERE task_id = $2`,
          [dispatched.candidate_id, task.task_id],
        );
      } else if (dispatched.stage === "candidate_holdout") {
        const passedHoldout = comparison.decision === "READY_FOR_REVIEW";
        await db.query(
          `UPDATE web.evalops_evolution_candidate
           SET holdout_comparison_json = $1::jsonb,
               status = CASE WHEN $2 THEN 'selected' ELSE 'evaluated' END,
               updated_at = now()
           WHERE candidate_id = $3`,
          [JSON.stringify(comparison), passedHoldout, dispatched.candidate_id],
        );
        await db.query(
          `UPDATE web.evalops_evolution_task
           SET status = CASE WHEN $1 THEN 'ready_for_release' ELSE 'human_review' END,
               holdout_failed_locked = CASE WHEN $1 THEN false ELSE true END,
               last_error = CASE WHEN $1 THEN NULL ELSE $2 END,
               revision = revision + 1,
               updated_at = now()
           WHERE task_id = $3`,
          [
            passedHoldout,
            comparison.reasons.join("；") || "Holdout 准发布终检未通过不退化门禁。",
            task.task_id,
          ],
        );
      }
    });
    return;
  }

  // Phase 3: Dispatch next pending experiment serially when nothing is dispatched
  if (!dispatched && nextPending) {
    // 1) Check 11-dimension Baseline reuse before creating a new Job
    if (
      nextPending.stage === "baseline_smoke" ||
      nextPending.stage === "baseline_validation" ||
      nextPending.stage === "baseline_holdout"
    ) {
      const reused = await withTransaction("query", (db) =>
        findReusableBaselineJob(db, task, nextPending.stage as "baseline_smoke"),
      );
      if (reused) {
        await withTransaction("command", async (db) => {
          const col =
            nextPending.stage === "baseline_smoke"
              ? "baseline_smoke_job_id"
              : nextPending.stage === "baseline_validation"
                ? "baseline_validation_job_id"
                : "baseline_holdout_job_id";
          await db.query(
            `UPDATE web.evalops_evolution_experiment
             SET status = 'completed', evalops_job_id = $1, evalops_report_id = $2, updated_at = now()
             WHERE evo_exp_id = $3 AND status = 'pending'`,
            [reused.jobId, reused.reportId, nextPending.evo_exp_id],
          );
          await db.query(
            `UPDATE web.evalops_evolution_task SET ${col} = $1, updated_at = now() WHERE task_id = $2`,
            [reused.jobId, task.task_id],
          );
        });
        return;
      }
    }

    // 2) Check workspace job admission slot BEFORE calling Agent for execution assets
    const admission = await withTransaction("query", (db) =>
      readAdmission({ db, scope, actor: task.created_by, available: new Map() }),
    );
    if (admission.activeJobCount >= MAX_ACTIVE_JOBS_PER_WORKSPACE) {
      return; // Wait gracefully for another job slot to free up
    }

    // 3) Fetch Agent execution assets + run availability outside TX
    const partition: "validation" | "test" =
      nextPending.stage === "baseline_holdout" || nextPending.stage === "candidate_holdout"
        ? "test"
        : "validation";

    const [rawAssets, runIds] = await Promise.all([
      client.executionAssets(),
      withTransaction("query", async (db) => {
        const { rows } = await db.query<{ task_id: string }>(
          `SELECT DISTINCT c.task_id
           FROM web.evalops_set_release_member m
           JOIN web.evalops_case c USING (tenant_id, workspace_id, case_id, case_version)
           WHERE m.tenant_id=$1 AND m.workspace_id=$2
             AND m.set_id=$3 AND m.version=$4 AND m.partition=$5
             AND c.source_kind='run' AND c.task_id IS NOT NULL`,
          [task.tenant_id, task.workspace_id, task.set_id, task.set_version, partition],
        );
        return rows.map((r) => r.task_id);
      }),
    ]);
    const available = await evalSources(trusted, AbortSignal.timeout(15_000)).availability(runIds);
    const assets = {
      models: rawAssets.models.map((m) => ({
        providerId: m.provider_id,
        catalogId: m.catalog_id,
        apiModel: m.api_model,
        vendor: m.vendor,
        kind: m.kind,
        adapter: m.adapter,
        chatVisible: m.chat_visible,
        hasPricing: m.has_pricing,
      })),
      promptSnapshots: rawAssets.promptops_snapshots.map((s) => ({
        snapshotNo: s.snapshot_no,
        generationId: s.generation_id,
        label: s.label,
        createdAt: s.created_at,
        compatible: s.compatible,
      })),
    };

    let createdJobId: string | null = null;
    try {
      createdJobId = await withTransaction("command", async (db) => {
        // Lock task row first to serialize concurrent dispatchers & honor cancellations/incomplete gates
        const { rows: lockTask } = await db.query<{ status: string }>(
          `SELECT status FROM web.evalops_evolution_task WHERE task_id = $1 FOR UPDATE`,
          [task.task_id],
        );
        if (!lockTask[0] || !["evaluating", "holdout_evaluating"].includes(lockTask[0].status)) {
          return null;
        }
        const { rows: activeOrBlocked } = await db.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM web.evalops_evolution_experiment
           WHERE task_id = $1 AND status IN ('dispatched', 'incomplete')`,
          [task.task_id],
        );
        if ((activeOrBlocked[0]?.cnt ?? 0) > 0) return null;

        // Re-check experiment still pending
        const { rows: lockExp } = await db.query<{
          status: string;
          candidate_id: string | null;
        }>(
          `SELECT status, candidate_id FROM web.evalops_evolution_experiment
           WHERE evo_exp_id = $1 FOR UPDATE`,
          [nextPending.evo_exp_id],
        );
        if (!lockExp[0] || lockExp[0].status !== "pending") return null;

        let candidateCode: string | null = null;
        let promptOverrides: Record<string, string> | undefined;
        if (lockExp[0].candidate_id) {
          const { rows: cRows } = await db.query<{
            candidate_code: string;
            candidate_body: string;
          }>(
            `SELECT candidate_code, candidate_body FROM web.evalops_evolution_candidate
             WHERE candidate_id = $1`,
            [lockExp[0].candidate_id],
          );
          if (!cRows[0]) return null;
          candidateCode = cRows[0].candidate_code;
          promptOverrides = { [task.target_asset_path]: cRows[0].candidate_body };
        }

        const isSmoke =
          nextPending.stage === "baseline_smoke" || nextPending.stage === "candidate_smoke";
        const binding: EvalBindingDraft = {
          setId: task.set_id,
          setVersion: task.set_version,
          partition,
          standardId: task.standard_id,
          standardVersion: task.standard_version,
          sampleStrategy: isSmoke ? "explicit_ids" : "full",
          ...(isSmoke ? { explicitCaseIds: task.smoke_case_ids } : {}),
          repeatCount: 1,
          metrics: ["pass_rate", "mean_score"],
        };

        const targetA: EvalTargetConfig = {
          label: candidateCode
            ? `${task.task_code} · ${candidateCode}`
            : `${task.task_code} · Baseline`,
          provider_id: task.provider_id,
          prompt_snapshot_no: task.baseline_snapshot_no,
          memory_policy: "disabled",
          evolution: {
            task_id: task.task_id,
            task_code: task.task_code,
            stage: nextPending.stage,
            candidate_id: lockExp[0].candidate_id,
            candidate_code: candidateCode,
            target_asset_type: task.target_asset_type,
            target_asset_paths: [task.target_asset_path],
            ...(promptOverrides ? { prompt_overrides: promptOverrides } : {}),
          },
        };

        const stageLabelMap: Record<EvolutionExperimentStage, string> = {
          baseline_smoke: "基线 Smoke",
          candidate_smoke: `候选 ${candidateCode ?? ""} Smoke`,
          baseline_validation: "基线全量 Validation",
          candidate_validation: `候选 ${candidateCode ?? ""} 全量 Validation`,
          baseline_holdout: "基线 Holdout 终检",
          candidate_holdout: `候选 ${candidateCode ?? ""} Holdout 终检`,
        };

        const { jobId } = await createEvolutionEvalJob({
          ctx: { db, scope, actor: task.created_by, available },
          name: `[进化] ${task.task_code} R${nextPending.round_no} ${stageLabelMap[nextPending.stage]}`,
          description: `受控进化任务 ${task.name}（目标资产 ${task.target_asset_path}）`,
          idempotencyKey: `evo-exp:${nextPending.evo_exp_id}`,
          binding,
          targetA,
          judgeProviderId: task.judge_provider_id,
          budget: DEFAULT_EVO_BUDGET,
          agentAssets: assets,
        });

        await db.query(
          `UPDATE web.evalops_evolution_experiment
           SET status = 'dispatched', evalops_job_id = $1, updated_at = now()
           WHERE evo_exp_id = $2`,
          [jobId, nextPending.evo_exp_id],
        );
        return jobId;
      });
    } catch (err) {
      const pgCode = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : "派发受控进化子实验失败";
      // Transient slot exhaustion or concurrent dispatcher race: keep pending for next 4s tick
      if (
        pgCode === "23505" ||
        msg.includes("并行评测任务上限") ||
        msg.includes("并发任务上限") ||
        msg.includes("active_limit")
      ) {
        return;
      }
      await withTransaction("command", async (db) => {
        const { rows: lockRows } = await db.query<{
          baseline_smoke_job_id: string | null;
          baseline_validation_job_id: string | null;
        }>(
          `SELECT baseline_smoke_job_id, baseline_validation_job_id
           FROM web.evalops_evolution_task WHERE task_id = $1 FOR UPDATE`,
          [task.task_id],
        );
        await db.query(
          `UPDATE web.evalops_evolution_experiment
           SET status = 'failed', error_message = $1, updated_at = now()
           WHERE evo_exp_id = $2 AND status = 'pending'`,
          [msg.slice(0, 500), nextPending.evo_exp_id],
        );
        if (nextPending.stage.startsWith("baseline_")) {
          await db.query(
            `UPDATE web.evalops_evolution_task
             SET status = CASE WHEN $1 THEN 'human_review' ELSE 'failed' END,
                 holdout_failed_locked = CASE WHEN $1 THEN true ELSE holdout_failed_locked END,
                 last_error = $2, revision = revision + 1, updated_at = now()
             WHERE task_id = $3`,
            [nextPending.stage === "baseline_holdout", msg.slice(0, 500), task.task_id],
          );
        } else {
          if (nextPending.candidate_id) {
            await db.query(
              `UPDATE web.evalops_evolution_candidate
               SET status = 'incomplete_eval', updated_at = now()
               WHERE candidate_id = $1`,
              [nextPending.candidate_id],
            );
          }
          if (nextPending.stage === "candidate_smoke") {
            const { rows: remRows } = await db.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM web.evalops_evolution_experiment
               WHERE task_id = $1 AND round_no = $2 AND stage = 'candidate_smoke'
                 AND status IN ('pending', 'dispatched')`,
              [task.task_id, nextPending.round_no],
            );
            if ((remRows[0]?.cnt ?? 0) === 0 && lockRows[0]) {
              await settleSmokeRoundAndPromoteTop1(db, task, nextPending.round_no, lockRows[0]);
            }
          } else if (nextPending.stage === "candidate_validation") {
            await db.query(
              `UPDATE web.evalops_evolution_task
               SET status = 'human_review', last_error = $1, revision = revision + 1, updated_at = now()
               WHERE task_id = $2`,
              [`派发候选全量 Validation 评测失败：${msg.slice(0, 400)}`, task.task_id],
            );
          } else if (nextPending.stage === "candidate_holdout") {
            await db.query(
              `UPDATE web.evalops_evolution_task
               SET status = 'human_review', holdout_failed_locked = true,
                   last_error = $1, revision = revision + 1, updated_at = now()
               WHERE task_id = $2`,
              [`派发 Holdout 候选终检失败：${msg.slice(0, 400)}`, task.task_id],
            );
          }
        }
      });
      return;
    }

    if (createdJobId) {
      await dispatchPendingTrialsForJob(createdJobId);
    }
  }
}

async function settleSmokeRoundAndPromoteTop1(
  db: SqlClient,
  task: TaskOrchestratorRow,
  roundNo: number,
  lockRow: { baseline_smoke_job_id: string | null; baseline_validation_job_id: string | null },
) {
  const { rows: cands } = await db.query<{
    candidate_id: string;
    candidate_code: string;
    smoke_comparison_json: EvolutionComparisonResult | null;
  }>(
    `SELECT candidate_id, candidate_code, smoke_comparison_json
     FROM web.evalops_evolution_candidate
     WHERE task_id = $1 AND round_no = $2 AND guardrail_passed = true
     ORDER BY candidate_code ASC`,
    [task.task_id, roundNo],
  );

  const eligible = cands
    .filter(
      (c) =>
        c.smoke_comparison_json &&
        (c.smoke_comparison_json.decision === "READY_FOR_REVIEW" ||
          c.smoke_comparison_json.decision === "NEEDS_DECISION"),
    )
    .toSorted(
      (a, b) =>
        rankCandidateScore(b.smoke_comparison_json, task.objective_config.primaryMetric) -
          rankCandidateScore(a.smoke_comparison_json, task.objective_config.primaryMetric) ||
        a.candidate_code.localeCompare(b.candidate_code),
    );

  if (!eligible.length) {
    await db.query(
      `UPDATE web.evalops_evolution_task
       SET status = 'human_review',
           last_error = '本轮全部候选在 Validation Smoke 阶段均未通过门禁或无有效提升，请查看原因并补充人工指引后进入下一轮。',
           revision = revision + 1, updated_at = now()
       WHERE task_id = $1`,
      [task.task_id],
    );
    return;
  }

  const top1 = eligible[0];
  // Check whether Full Validation has more cases than Smoke
  const { rows: valCntRows } = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM web.evalops_set_release_member
     WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4 AND partition='validation'`,
    [task.tenant_id, task.workspace_id, task.set_id, task.set_version],
  );
  const totalValCount = valCntRows[0]?.cnt ?? 0;

  // If Smoke already covers 100% of Validation cases, reuse Smoke comparison as Validation comparison directly!
  if (totalValCount <= task.smoke_case_ids.length) {
    const comp = top1.smoke_comparison_json!;
    await db.query(
      `UPDATE web.evalops_evolution_candidate
       SET validation_comparison_json = $1::jsonb,
           status = CASE WHEN $2 = 'READY_FOR_REVIEW' THEN 'selected' ELSE 'evaluated' END,
           updated_at = now()
       WHERE candidate_id = $3`,
      [JSON.stringify(comp), comp.decision, top1.candidate_id],
    );
    await db.query(
      `UPDATE web.evalops_evolution_task
       SET selected_candidate_id = $1,
           baseline_validation_job_id = COALESCE(baseline_validation_job_id, $2),
           status = 'human_review',
           revision = revision + 1,
           last_error = NULL,
           updated_at = now()
       WHERE task_id = $3`,
      [top1.candidate_id, lockRow.baseline_smoke_job_id, task.task_id],
    );
    return;
  }

  // Otherwise promote Top 1 to Full Validation (queue baseline_validation if needed + candidate_validation)
  const { rows: maxOrderRows } = await db.query<{ max_q: number }>(
    `SELECT COALESCE(MAX(queue_order), 0)::int AS max_q
     FROM web.evalops_evolution_experiment WHERE task_id = $1`,
    [task.task_id],
  );
  let nextQueueOrder = (maxOrderRows[0]?.max_q ?? 0) + 1;

  if (!lockRow.baseline_validation_job_id) {
    await db.query(
      `INSERT INTO web.evalops_evolution_experiment (
         evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
         round_no, stage, queue_order, status
       ) VALUES ($1,$2,$3,$4,NULL,$5,'baseline_validation',$6,'pending')`,
      [randomUUID(), task.tenant_id, task.workspace_id, task.task_id, roundNo, nextQueueOrder++],
    );
  }
  await db.query(
    `INSERT INTO web.evalops_evolution_experiment (
       evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
       round_no, stage, queue_order, status
     ) VALUES ($1,$2,$3,$4,$5,$6,'candidate_validation',$7,'pending')`,
    [
      randomUUID(),
      task.tenant_id,
      task.workspace_id,
      task.task_id,
      top1.candidate_id,
      roundNo,
      nextQueueOrder++,
    ],
  );
}

/**
 * Called by coordinator's independent `evoTickRunning` loop (every ~4s) AND explicitly by `sync_job`.
 */
export async function advanceEvolutionTasksOnce(specificTaskId?: string): Promise<void> {
  const taskIds = specificTaskId
    ? [specificTaskId]
    : await withTransaction("query", async (db) => {
        const { rows } = await db.query<{ task_id: string }>(
          `SELECT task_id FROM web.evalops_evolution_task
           WHERE status IN ('evaluating', 'holdout_evaluating')
           ORDER BY updated_at ASC
           LIMIT 10`,
        );
        return rows.map((r) => r.task_id);
      });

  for (const tid of taskIds) {
    try {
      await advanceSingleTask(tid);
    } catch (err) {
      console.error("evalops.evolution.advance_task_failed", tid, err);
    }
  }
}

/**
 * Recovery hook invoked when an EvalOps Validation job linked to an Evolution experiment
 * transitions out of `review_required` (submit_review) or `partial_failed` (retry_failed).
 */
export async function reopenEvolutionExperimentIfLinked(
  scope: { tenantId: string; workspaceId: string },
  jobId: string,
): Promise<void> {
  const taskId = await withTransaction("command", async (db) => {
    const { rows } = await db.query<{ evo_exp_id: string; task_id: string; stage: string }>(
      `SELECT evo_exp_id, task_id, stage
       FROM web.evalops_evolution_experiment
       WHERE tenant_id=$1 AND workspace_id=$2 AND evalops_job_id=$3
         AND status IN ('incomplete', 'failed')
         AND stage IN ('baseline_smoke', 'candidate_smoke', 'baseline_validation', 'candidate_validation')
       FOR UPDATE`,
      [scope.tenantId, scope.workspaceId, jobId],
    );
    const exp = rows[0];
    if (!exp) return null;

    // Lock parent task row and verify no other experiment is already dispatched (uq_evolution_exp_single_active)
    await db.query(`SELECT task_id FROM web.evalops_evolution_task WHERE task_id = $1 FOR UPDATE`, [
      exp.task_id,
    ]);
    const { rows: otherDisp } = await db.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM web.evalops_evolution_experiment
       WHERE task_id = $1 AND status = 'dispatched' AND evo_exp_id <> $2`,
      [exp.task_id, exp.evo_exp_id],
    );
    if ((otherDisp[0]?.cnt ?? 0) > 0) return null;

    await db.query(
      `UPDATE web.evalops_evolution_experiment
       SET status = 'dispatched', error_message = NULL, updated_at = now()
       WHERE evo_exp_id = $1`,
      [exp.evo_exp_id],
    );
    await db.query(
      `UPDATE web.evalops_evolution_task
       SET status = 'evaluating', last_error = NULL, updated_at = now()
       WHERE task_id = $1 AND status IN ('evaluating', 'failed')`,
      [exp.task_id],
    );
    return exp.task_id;
  });

  if (taskId) {
    await advanceEvolutionTasksOnce(taskId);
  }
}

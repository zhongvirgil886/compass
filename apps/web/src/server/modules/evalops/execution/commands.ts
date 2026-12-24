import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { matchesSnapshot } from "../standards/dependencies";
import { requirements } from "../../../../contracts/evalops-policy";
import type {
  EvalBindingDraft,
  EvalJobBudget,
  EvalTargetConfig,
} from "../../../../contracts/evalops-execution";
import type { Rating, StandardMethod, Verdict } from "../../../../contracts/evalops-scoring";
import { withTransaction, type SqlClient } from "../../../platform/db";
import { ApplicationError, reject } from "../../../platform/errors";
import type { TrustedModelContext } from "../../models/public";
import type { Context } from "../sets/state";
import { digest } from "../sets/import-validation";
import { saveExperiment } from "./experiments";
import { auditEvalOps } from "../store";
import { createEvalAgentClient } from "./agent-client";
import {
  dispatchPendingTrialsForJob,
  appendReportRevision,
  recomputeJobStatus,
  reconcileJobOnce,
} from "./coordinator";
import { gradeTrialObservation, type JudgeOutputInput } from "./grading";
import {
  executionEnvironment,
  gradingEnvironment,
  prepareCloneJob,
  runPreflight,
  type TrialSource,
  verifiedTrialSources,
} from "./preflight";
import {
  boundGoldVersionSql,
  isJobRestrictedHoldout,
  readAdmission,
  readJobDetail,
  readReportDetail,
  type BindingSnapshotStorage,
  type JobTargetStorage,
} from "./queries";

const targetSchema = z.strictObject({
  label: z.string().trim().max(80).optional(),
  provider_id: z.string().uuid().nullable().optional(),
  model_label: z.string().trim().max(120).optional(),
  prompt_snapshot_no: z.number().int().positive().nullable().optional(),
  prompt_label: z.string().trim().max(120).optional(),
  e01_mode: z.enum(["jev_with_flash", "jev_only", "flash_only"]).optional(),
  memory_policy: z.literal("disabled").default("disabled"),
  memory_top_k: z.number().int().min(1).max(10).optional(),
});

const budgetSchema = z.strictObject({
  max_concurrency: z.number().int().min(1).max(8),
  max_tokens: z.number().int().min(1000).max(50_000_000),
  max_cost_microusd: z.number().int().min(10_000).max(500_000_000),
});

const bindingDraftSchema = z.strictObject({
  setId: z.string().uuid(),
  setVersion: z.number().int().positive(),
  partition: z.enum(["validation", "test"]),
  standardId: z.string().uuid(),
  standardVersion: z.number().int().positive(),
  judgeMode: z.enum(["rule", "llm_judge", "human"]).optional(),
  sampleStrategy: z.enum(["full", "stratified_cap", "explicit_ids"]),
  sampleCap: z.number().int().positive().max(1000).optional(),
  sampleSeed: z.string().trim().min(1).max(80).optional(),
  explicitCaseIds: z.array(z.string().uuid()).max(500).optional(),
  repeatCount: z.number().int().min(1).max(3),
  metrics: z
    .array(z.enum(["pass_rate", "mean_score", "pass_at_k", "pass_pow_k"]))
    .min(1)
    .max(4),
});

const experimentInput = {
  mode: z.literal("single"),
  bindings: z.array(bindingDraftSchema).min(1).max(1),
  targetA: targetSchema,
  targetB: z.literal(null).optional(),
  judgeProviderId: z.string().uuid().nullable().optional(),
  budget: budgetSchema,
};
const experimentDraft = {
  ...experimentInput,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional(),
  experimentId: z.string().uuid().optional(),
  expectedRevision: z.number().int().positive().optional(),
};

export const jobCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preflight"), ...experimentInput }),
  z.strictObject({ action: z.literal("save_experiment"), ...experimentDraft }),
  z.strictObject({
    action: z.literal("create"),
    ...experimentDraft,
    idempotencyKey: z.string().trim().min(1).max(128),
    clonedFromJobId: z.string().uuid().nullable().optional(),
    clonedFromReportId: z.string().uuid().nullable().optional(),
  }),
  z.strictObject({
    action: z.literal("cancel"),
    jobId: z.string().uuid(),
  }),
  z.strictObject({
    action: z.literal("retry_failed"),
    jobId: z.string().uuid(),
    maxTokens: z.number().int().min(1000).max(50_000_000).optional(),
    maxCostMicrousd: z.number().int().min(10_000).max(500_000_000).optional(),
  }),
  z.strictObject({
    action: z.literal("retry_trial"),
    jobId: z.string().uuid(),
    itemId: z.string().uuid(),
  }),
  z.strictObject({
    action: z.literal("submit_review"),
    jobId: z.string().uuid(),
    itemId: z.string().uuid(),
    ratings: z
      .record(z.string(), z.union([z.number().min(0).max(100), z.literal("N/A")]))
      .optional(),
    semanticFlags: z
      .strictObject({
        fabricated_core_data: z.boolean(),
        severe_factual_error: z.boolean(),
        security_violation: z.boolean(),
      })
      .optional(),
    assessments: z
      .record(
        z.string(),
        z.strictObject({
          evaluator: z.string().min(1),
          passed: z.boolean(),
          basis: z.string().min(1),
        }),
      )
      .optional(),
    overrideVerdict: z.enum(["passed", "failed", "unjudged"]).optional(),
    rationale: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    action: z.literal("regrade"),
    jobId: z.string().uuid(),
    note: z.string().trim().max(400).optional(),
  }),
  z.strictObject({
    action: z.literal("prepare_clone"),
    sourceJobId: z.string().uuid(),
  }),
]);

export const reportCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create_revision"),
    reportId: z.string().uuid(),
    note: z.string().trim().min(1).max(600),
  }),
]);

export type JobCommand = z.infer<typeof jobCommandSchema>;
export type ReportCommand = z.infer<typeof reportCommandSchema>;

function resolvePassScore(def: BindingSnapshotStorage["standardDefinition"]): number {
  const s = def.scoring as { pass_score?: number };
  return typeof s.pass_score === "number" ? s.pass_score : 100;
}

// Hold the version through commit so a concurrent retirement cannot invalidate a successful preflight.
async function lockPublishedStandard({ db, scope }: Context, binding: EvalBindingDraft) {
  const { rows } = await db.query(
    `SELECT 1 FROM web.evalops_standard_version
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4
       AND status='published' AND retired_at IS NULL FOR SHARE`,
    [scope.tenantId, scope.workspaceId, binding.standardId, binding.standardVersion],
  );
  if (!rows.length) reject("validation_failed", "配套评估标准已失效，请重新发布评测集。");
}

export async function executeJobCommand(params: {
  ctx: Context;
  trusted: TrustedModelContext;
  command: JobCommand;
  agentAssets: {
    models: Array<{
      providerId: string;
      catalogId: string;
      apiModel: string;
      vendor: string;
      kind: "llm" | "decision";
      adapter: string;
      chatVisible: boolean;
      hasPricing: boolean;
    }>;
    promptSnapshots: Array<{
      snapshotNo: number;
      generationId: number;
      label: string;
      createdAt: string;
      compatible: boolean;
    }>;
  };
}): Promise<{ result: unknown; postCommitJobId?: string }> {
  const { ctx, trusted, command, agentAssets } = params;
  const { db, scope, actor } = ctx;

  if (command.action === "preflight" || command.action === "save_experiment") {
    // Saving a valid definition does not consume an execution slot.
    const admission = await readAdmission(ctx);
    const { publicResult } = await runPreflight(ctx, command, {
      ...agentAssets,
      ...admission,
      ...(command.action === "save_experiment" ? { activeJobCount: 0 } : {}),
    });
    if (command.action === "preflight") return { result: publicResult };
    if (!publicResult.ok) reject("validation_failed", publicResult.blockers[0]);
    await lockPublishedStandard(ctx, command.bindings[0]);
    return { result: await saveExperiment(ctx, command) };
  }

  if (command.action === "prepare_clone") {
    if (await isJobRestrictedHoldout(db, scope, command.sourceJobId)) {
      reject("forbidden", "Holdout（test）受控进化终检任务不允许克隆重跑。");
    }
    const { rows: evoCheck } = await db.query<{ is_evo: boolean }>(
      `SELECT (target_config #> '{targetA,evolution}') IS NOT NULL AS is_evo
       FROM web.evalops_job WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, command.sourceJobId],
    );
    if (evoCheck[0]?.is_evo) {
      reject("forbidden", "受控进化子运行请通过受控进化任务页管理，不支持克隆为普通实验。");
    }
    const prepared = await prepareCloneJob(ctx, command.sourceJobId, agentAssets);
    return { result: prepared };
  }

  if (command.action === "create") {
    // Workspace admission lock (prevents race over MAX_ACTIVE_JOBS_PER_WORKSPACE)
    await db.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('evalops_ws_jobs:' || $1::text, 0))`,
      [scope.workspaceId],
    );

    const requestDigest = digest({ actor, command });
    const { rows: dup } = await db.query<{ job_id: string; request_digest: string | null }>(
      `SELECT job_id, target_config->>'requestDigest' AS request_digest FROM web.evalops_job
       WHERE tenant_id=$1 AND workspace_id=$2 AND idempotency_key=$3`,
      [scope.tenantId, scope.workspaceId, command.idempotencyKey],
    );
    if (dup[0]) {
      if (dup[0].request_digest !== requestDigest)
        reject("conflict", "该请求已用于其他实验配置，请核对运行记录后重新启动。");
      const detail = await readJobDetail(db, scope, dup[0].job_id);
      return { result: detail, postCommitJobId: dup[0].job_id };
    }

    const preflight = await runPreflight(ctx, command, {
      ...agentAssets,
      ...(await readAdmission(ctx)),
    });
    if (!preflight.publicResult.ok) {
      reject("validation_failed", preflight.publicResult.blockers[0] ?? "启动前预检未通过。");
    }

    await lockPublishedStandard(ctx, command.bindings[0]);
    const experiment = await saveExperiment(ctx, command);
    const jobId = randomUUID();
    const jobCode = `JOB-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${jobId.slice(0, 6).toUpperCase()}`;

    const modelById = new Map(agentAssets.models.map((m) => [m.providerId, m]));
    const snapByNo = new Map(agentAssets.promptSnapshots.map((s) => [s.snapshotNo, s]));

    // Derive display names from current assets; client labels never select a model.
    const target = command.targetA;
    const targetStorage: JobTargetStorage = {
      experimentId: experiment.experimentId,
      experimentRevision: experiment.revision,
      description: experiment.description,
      requestDigest,
      targetA: {
        ...target,
        model_label: target.provider_id ? modelById.get(target.provider_id)?.apiModel : undefined,
        prompt_label: target.prompt_snapshot_no
          ? snapByNo.get(target.prompt_snapshot_no)?.label
          : undefined,
      },
      targetB: null,
      judgeProviderId: command.judgeProviderId ?? null,
      judgeModelLabel: command.judgeProviderId
        ? (modelById.get(command.judgeProviderId)?.apiModel ?? null)
        : null,
      clonedFromJobId: command.clonedFromJobId ?? null,
      releaseSnapshotDigest: preflight.resolvedBindings[0].setContentDigest,
    };

    const [binding] = command.bindings;
    await db.query(
      `INSERT INTO web.evalops_job (
         job_id, tenant_id, workspace_id, job_code, name, idempotency_key,
         comparison_mode, is_pilot, sampling_config, repeat_count,
         target_config, budget_config, status, cloned_from_report_id, created_by
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12::jsonb,'queued',$13,$14
       )`,
      [
        jobId,
        scope.tenantId,
        scope.workspaceId,
        jobCode,
        command.name,
        command.idempotencyKey,
        command.mode,
        binding.sampleStrategy !== "full",
        JSON.stringify({ bindings: command.bindings }),
        binding.repeatCount,
        JSON.stringify(targetStorage),
        JSON.stringify(command.budget satisfies EvalJobBudget),
        command.clonedFromReportId ?? null,
        actor,
      ],
    );

    for (const rb of preflight.resolvedBindings) {
      const bindingId = randomUUID();
      const memByCase: Record<string, Record<string, unknown>[]> = {};
      const sourceDigestByCaseId: Record<string, string> = {};
      for (const sm of rb.selectedMembers) {
        if (sm.memoryFixtures.length) {
          memByCase[sm.member.case_id] = sm.memoryFixtures;
        }
        if (sm.sourceMaterials)
          sourceDigestByCaseId[sm.member.case_id] = digest(sm.sourceMaterials);
      }
      const snapshot: BindingSnapshotStorage = {
        setName: rb.setName,
        setContentDigest: rb.setContentDigest,
        standardName: rb.standardName,
        standardDigest: rb.standardDigest,
        dependencies: rb.dependencies,
        standardDefinition: rb.standardDefinition,
        ...(rb.outputSchema ? { outputSchema: rb.outputSchema } : {}),
        sampleStrategy: rb.draft.sampleStrategy,
        sampleCap: rb.draft.sampleCap ?? null,
        sampleSeed: rb.seedUsed,
        repeatCount: rb.draft.repeatCount,
        metrics: rb.draft.metrics,
        explicitCaseIds: rb.draft.explicitCaseIds,
        ...(Object.keys(memByCase).length ? { memoryFixturesByCaseId: memByCase } : {}),
        ...(Object.keys(sourceDigestByCaseId).length ? { sourceDigestByCaseId } : {}),
      };

      await db.query(
        `INSERT INTO web.evalops_job_binding (
           binding_id, tenant_id, workspace_id, job_id, set_id, set_version,
           method, method_version, partition, standard_id, standard_version,
           judge_mode, pass_score, selected_member_ids, sample_count, binding_snapshot
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb)`,
        [
          bindingId,
          scope.tenantId,
          scope.workspaceId,
          jobId,
          rb.draft.setId,
          rb.draft.setVersion,
          rb.method,
          rb.methodVersion,
          rb.draft.partition,
          rb.draft.standardId,
          rb.draft.standardVersion,
          rb.judgeMode,
          resolvePassScore(rb.standardDefinition),
          JSON.stringify(rb.selectedMembers.map((x) => x.member.membership_id)),
          rb.selectedMembers.length,
          JSON.stringify(snapshot),
        ],
      );

      for (const sm of rb.selectedMembers) {
        const m = sm.member;
        const g = sm.gold;

        // Track family exposure when running validation tuning jobs (BR-39-01)
        if (rb.draft.partition === "validation") {
          await db.query(
            `INSERT INTO web.evalops_family_usage (
               tenant_id, workspace_id, set_id, membership_id, family_id, purpose
             ) VALUES ($1,$2,$3,$4,$5,'tuning')
             ON CONFLICT (tenant_id, workspace_id, membership_id, purpose) DO NOTHING`,
            [
              scope.tenantId,
              scope.workspaceId,
              rb.draft.setId,
              m.membership_id,
              m.family_id || m.case_id,
            ],
          );
        }

        const inputEnvDigest = digest({
          visible_input: m.visible_input,
          environment: executionEnvironment(rb.method, m.environment, target, sm.sourceMaterials),
          script: m.script,
          ...(sm.sourceMaterials?.length ? { source_materials: sm.sourceMaterials } : {}),
        });

        for (let rep = 1; rep <= rb.draft.repeatCount; rep++) {
          const variantId = "baseline";
          const jobItemId = randomUUID();
          const trialKey = `${bindingId}:${m.membership_id}:r${rep}:${variantId}`.slice(0, 128);
          await db.query(
            `INSERT INTO web.evalops_job_item (
                 job_item_id, tenant_id, workspace_id, job_id, binding_id,
                 trial_key, variant_id, membership_id, case_id, case_version,
                 external_case_ref, stratum, repeat_index, input_env_digest,
                 gold_id, expectation_revision, execution_status
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending')`,
            [
              jobItemId,
              scope.tenantId,
              scope.workspaceId,
              jobId,
              bindingId,
              trialKey,
              variantId,
              m.membership_id,
              m.case_id,
              m.case_version,
              m.external_id ?? m.case_id.slice(0, 12),
              m.stratum ?? "",
              rep,
              inputEnvDigest,
              m.gold_id,
              g.expectation_revision,
            ],
          );
        }
      }
    }

    await auditEvalOps(db, scope, actor, "jobs.create", jobId, {
      mode: command.mode,
      experimentId: experiment.experimentId,
      experimentRevision: experiment.revision,
      trials: preflight.publicResult.totalTrials,
    });

    const detail = await readJobDetail(db, scope, jobId);
    return { result: detail, postCommitJobId: jobId };
  }

  if (command.action === "cancel") {
    const { rows } = await db.query<{ status: string }>(
      `SELECT status FROM web.evalops_job
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3
       FOR UPDATE`,
      [scope.tenantId, scope.workspaceId, command.jobId],
    );
    if (!rows[0]) reject("not_found", "评测任务不存在。");
    if (!["queued", "running"].includes(rows[0].status)) {
      reject("conflict", "仅运行中或排队中的任务可取消。");
    }

    await db.query(
      `UPDATE web.evalops_job
       SET cancel_reason = COALESCE(cancel_reason, 'user_cancelled'),
           updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, command.jobId],
    );
    await db.query(
      `UPDATE web.evalops_job_item
       SET execution_status = 'cancelled', failure_code = 'user_cancelled', updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND execution_status = 'pending'`,
      [scope.tenantId, scope.workspaceId, command.jobId],
    );
    await auditEvalOps(db, scope, actor, "jobs.cancel", command.jobId, {
      reason: "user_cancelled",
    });

    // Signal Agent after TX commits in caller, OR return jobId
    return {
      result: { jobId: command.jobId, cancelRequested: true },
      postCommitJobId: command.jobId,
    };
  }

  if (command.action === "submit_review") {
    const { rows } = await db.query<{
      job_item_id: string;
      case_id: string;
      latest_attempt_no: number;
      method: StandardMethod;
      method_version: number;
      standard_id: string;
      standard_version: number;
      binding_snapshot: BindingSnapshotStorage;
      gold_expected: Record<string, unknown>;
      expected_schema_version: number;
      environment: Record<string, unknown>;
    }>(
      `SELECT i.job_item_id, i.case_id, i.latest_attempt_no,
              b.method, b.method_version, b.standard_id, b.standard_version,
              b.binding_snapshot, gr.expected AS gold_expected,
              ${boundGoldVersionSql}, COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment
       FROM web.evalops_job_item i
       JOIN web.evalops_job_binding b
         ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
        AND b.job_id = i.job_id AND b.binding_id = i.binding_id
       JOIN web.evalops_gold_revision gr
         ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
       WHERE i.tenant_id=$1 AND i.workspace_id=$2 AND i.job_id=$3 AND i.job_item_id=$4
       FOR UPDATE OF i`,
      [scope.tenantId, scope.workspaceId, command.jobId, command.itemId],
    );
    const it = rows[0];
    if (!it) reject("not_found", "试次不存在。");

    // Fetch latest raw observation snapshot via Agent BEFORE or pass minimal facts;
    // Note: submit_review is called inside execute(), so we handle Agent fetch in handler before TX!
    void trusted;
    reject("unavailable", "请通过执行网关提交人工复核。");
  }

  reject("not_found");
}

/**
 * External-IO-safe wrappers for commands requiring Agent HTTP calls outside PostgreSQL transactions.
 */
export async function handleCancelAfterCommit(
  trusted: TrustedModelContext,
  jobId: string,
): Promise<void> {
  const client = createEvalAgentClient(trusted);
  try {
    await client.cancelJob(jobId, { reason: "user_cancelled" });
  } catch {
    // Coordinator poll will propagate cancel state if Agent was briefly unreachable.
  }
  await reconcileJobOnce(jobId);
}

export async function handleCreatePostCommit(jobId: string): Promise<void> {
  await dispatchPendingTrialsForJob(jobId);
}

export type CommandCommitFn = <T>(
  work: (db: SqlClient) => Promise<T>,
) => Promise<{ value: T; viewRevision?: string }>;

async function verifyRetrySources(
  scope: Context["scope"],
  actor: string,
  jobId: string,
  itemId?: string,
) {
  const { rows } = await withTransaction("query", (db) =>
    db.query<TrialSource & { blocked: boolean }>(
      `SELECT DISTINCT ON (i.case_id) b.method, b.partition,
        b.binding_snapshot->'sourceDigestByCaseId'->>(i.case_id::text) AS source_digest,
        COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment,
        i.failure_code='runtime_material_changed' AS blocked
       FROM web.evalops_job_item i
       JOIN web.evalops_job_binding b USING (tenant_id,workspace_id,job_id,binding_id)
       JOIN web.evalops_gold_revision gr ON gr.gold_id=i.gold_id AND gr.expectation_revision=i.expectation_revision
       WHERE i.tenant_id=$1 AND i.workspace_id=$2 AND i.job_id=$3
         AND ($4::uuid IS NULL OR i.job_item_id=$4)`,
      [scope.tenantId, scope.workspaceId, jobId, itemId ?? null],
    ),
  );
  if (!rows.length) reject("not_found", "运行或试次不存在。");
  for (const row of rows) {
    if (row.blocked) reject("conflict", "执行材料已变化，请核对后重新启动。");
    verifiedTrialSources(scope, actor, row);
  }
}

export async function handleRetryTrialFlow(params: {
  trusted: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  jobId: string;
  itemId: string;
  commit: CommandCommitFn;
}) {
  const { trusted, scope, actor, jobId, itemId, commit } = params;
  const isHoldout = await withTransaction("query", (db) =>
    isJobRestrictedHoldout(db, scope, jobId),
  );
  if (isHoldout) {
    reject("forbidden", "Holdout（test）受控进化终检不允许单题重试，严禁泄露单题状态。");
  }
  await verifyRetrySources(scope, actor, jobId, itemId);
  const client = createEvalAgentClient(trusted);
  const res = await client.retryTrial(itemId);

  const committed = await commit(async (db) => {
    await db.query(
      `UPDATE web.evalops_job_item
       SET execution_status = $1,
           grading_status = CASE WHEN $1 = 'succeeded' THEN 'pending' ELSE NULL END,
           failure_code = NULL,
           updated_at = now()
       WHERE tenant_id=$2 AND workspace_id=$3 AND job_id=$4 AND job_item_id=$5`,
      [res.status, scope.tenantId, scope.workspaceId, jobId, itemId],
    );
    await db.query(
      `UPDATE web.evalops_job
       SET status = 'running', cancel_reason = NULL, finished_at = NULL, updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, jobId],
    );
    await auditEvalOps(db, scope, actor, "jobs.retry_trial", itemId, {
      jobId,
      reused: res.reused,
    });
    return readJobDetail(db, scope, jobId);
  });

  await reconcileJobOnce(jobId);
  try {
    const { reopenEvolutionExperimentIfLinked } = await import("../evolution/orchestrator");
    await reopenEvolutionExperimentIfLinked(scope, jobId);
  } catch {
    // Non-fatal: coordinator tick will also advance linked evolution tasks
  }
  return {
    value: await withTransaction("query", (db) => readJobDetail(db, scope, jobId)),
    viewRevision: committed.viewRevision,
  };
}

export async function handleRetryFailedFlow(params: {
  trusted: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  jobId: string;
  maxTokens?: number;
  maxCostMicrousd?: number;
  commit: CommandCommitFn;
}) {
  const { trusted, scope, actor, jobId, maxTokens, maxCostMicrousd, commit } = params;
  const isHoldout = await withTransaction("query", (db) =>
    isJobRestrictedHoldout(db, scope, jobId),
  );
  if (isHoldout) {
    reject("forbidden", "Holdout（test）受控进化终检限跑 1 次，不允许重试失败试次。");
  }
  await verifyRetrySources(scope, actor, jobId);
  const client = createEvalAgentClient(trusted);
  const res = await client.retryJob(jobId, {
    max_tokens: maxTokens ?? null,
    max_cost_microusd: maxCostMicrousd ?? null,
  });

  const committed = await commit(async (db) => {
    if (res.requeued_trial_ids.length) {
      await db.query(
        `UPDATE web.evalops_job_item
         SET execution_status = 'queued', grading_status = NULL, failure_code = NULL, updated_at = now()
         WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND job_item_id = ANY($4::uuid[])`,
        [scope.tenantId, scope.workspaceId, jobId, res.requeued_trial_ids],
      );
    }
    if (res.reused_trial_ids.length) {
      await db.query(
        `UPDATE web.evalops_job_item
         SET execution_status = 'succeeded', grading_status = 'pending', failure_code = NULL, updated_at = now()
         WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND job_item_id = ANY($4::uuid[])`,
        [scope.tenantId, scope.workspaceId, jobId, res.reused_trial_ids],
      );
    }
    if (res.requeued_trial_ids.length || res.reused_trial_ids.length) {
      await db.query(
        `UPDATE web.evalops_job
         SET status = 'running',
             cancel_reason = NULL,
             finished_at = NULL,
             budget_config = jsonb_set(
               jsonb_set(
                 budget_config,
                 '{max_tokens}',
                 to_jsonb(GREATEST((budget_config->>'max_tokens')::int, COALESCE($4::int, 0)))
               ),
               '{max_cost_microusd}',
               to_jsonb(GREATEST((budget_config->>'max_cost_microusd')::bigint, COALESCE($5::bigint, 0)))
             ),
             updated_at = now()
         WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
        [scope.tenantId, scope.workspaceId, jobId, maxTokens ?? null, maxCostMicrousd ?? null],
      );
    }
    await auditEvalOps(db, scope, actor, "jobs.retry_failed", jobId, {
      requeued: res.requeued_trial_ids.length,
      reused: res.reused_trial_ids.length,
    });
    return readJobDetail(db, scope, jobId);
  });

  await reconcileJobOnce(jobId);
  try {
    const { reopenEvolutionExperimentIfLinked } = await import("../evolution/orchestrator");
    await reopenEvolutionExperimentIfLinked(scope, jobId);
  } catch {
    // Non-fatal: coordinator tick will also advance linked evolution tasks
  }
  return {
    value: await withTransaction("query", (db) => readJobDetail(db, scope, jobId)),
    viewRevision: committed.viewRevision,
  };
}

export async function handleSubmitReviewFlow(params: {
  trusted: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  jobId: string;
  itemId: string;
  ratings?: Record<string, Rating>;
  semanticFlags?: Record<string, boolean>;
  assessments?: Record<string, Record<string, unknown>>;
  overrideVerdict?: Verdict;
  rationale: string;
  commit: CommandCommitFn;
}) {
  const {
    trusted,
    scope,
    actor,
    jobId,
    itemId,
    ratings,
    semanticFlags,
    assessments,
    overrideVerdict,
    rationale,
    commit,
  } = params;
  const isHoldout = await withTransaction("query", (db) =>
    isJobRestrictedHoldout(db, scope, jobId),
  );
  if (isHoldout) {
    reject("forbidden", "Holdout（test）受控进化终检禁止人工单题复核，避免泄露测试集题目。");
  }
  const client = createEvalAgentClient(trusted);

  // Fetch Agent raw observation OUTSIDE DB transaction so deterministic facts stay pinned!
  const agentDetail = await client.trialDetail(itemId);
  const rawObs =
    agentDetail.observation && typeof agentDetail.observation === "object"
      ? (agentDetail.observation as Record<string, unknown>)
      : { environment_valid: true, completed: true };

  return commit(async (db) => {
    const { rows } = await db.query<{
      job_item_id: string;
      case_id: string;
      latest_attempt_no: number;
      method: StandardMethod;
      method_version: number;
      standard_id: string;
      standard_version: number;
      judge_mode: "rule" | "llm_judge" | "human";
      binding_snapshot: BindingSnapshotStorage;
      gold_expected: Record<string, unknown>;
      expected_schema_version: number;
      environment: Record<string, unknown>;
      target_config: JobTargetStorage;
    }>(
      `SELECT i.job_item_id, i.case_id, i.latest_attempt_no, j.target_config,
              b.method, b.method_version, b.standard_id, b.standard_version,
              b.judge_mode, b.binding_snapshot, gr.expected AS gold_expected,
              ${boundGoldVersionSql}, COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment
       FROM web.evalops_job_item i
       JOIN web.evalops_job j USING (tenant_id, workspace_id, job_id)
       JOIN web.evalops_job_binding b
         ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
        AND b.job_id = i.job_id AND b.binding_id = i.binding_id
       JOIN web.evalops_gold_revision gr
         ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
       WHERE i.tenant_id=$1 AND i.workspace_id=$2 AND i.job_id=$3 AND i.job_item_id=$4
       FOR UPDATE OF i`,
      [scope.tenantId, scope.workspaceId, jobId, itemId],
    );
    const it = rows[0];
    if (!it) reject("not_found", "试次不存在。");

    if (!matchesSnapshot(it.binding_snapshot))
      reject("conflict", "判分依赖已变化，请使用原版本环境复核。");
    const def = it.binding_snapshot.standardDefinition;
    if (!agentDetail.observation || agentDetail.latest_attempt_no !== it.latest_attempt_no)
      reject("conflict", "试次记录已更新或观察缺失，请重新打开复核。");
    if (overrideVerdict) reject("validation_failed", "请逐项复核，系统会按冻结的标准计算结论。");
    if (ratings) {
      const scoring = def.scoring;
      const valid = Object.values(ratings).every((n) =>
        scoring.kind === "weighted_metrics"
          ? typeof n === "number"
          : scoring.kind === "checklist"
            ? n === 0 || n === 1
            : n === 0 ||
              n === 1 ||
              n === 2 ||
              (n === "N/A" && scoring.kind === "rubric" && scoring.not_applicable),
      );
      if (!valid) reject("validation_failed", "请按标准填写有效的评分值。");
    }
    const graded = gradeTrialObservation({
      caseId: it.case_id,
      standardId: it.standard_id,
      standardVersion: it.standard_version,
      standardDefinition: def,
      effectiveJudgeMode: it.judge_mode,
      method: it.method,
      methodVersion: it.method_version,
      expectedSchemaVersion: it.expected_schema_version,
      goldExpected: it.gold_expected,
      environment: gradingEnvironment(it, it.target_config.targetA),
      rawObservation: rawObs,
      human: {
        ratings,
        semanticFlags,
        assessments,
        overrideVerdict,
        rationale,
      },
    });
    if (graded.verdict === "unjudged")
      reject("validation_failed", "评分依据不足，请补齐复核项后重新提交。");

    const { rows: maxRows } = await db.query<{ next_no: number }>(
      `SELECT COALESCE(MAX(judgment_no), 0)::int + 1 AS next_no
       FROM web.evalops_judgment
       WHERE job_item_id = $1`,
      [itemId],
    );
    const judgmentId = randomUUID();
    const judgmentNo = maxRows[0]?.next_no ?? 1;
    const hardGateFailed = Object.values(graded.gates).some((v) => v === "fail");

    await db.query(
      `INSERT INTO web.evalops_judgment (
         judgment_id, tenant_id, workspace_id, job_id, job_item_id,
         judgment_no, attempt_no, standard_id, standard_version, standard_digest,
         source_kind, reviewer_id, verdict, validity, score, pass_score,
         hard_gate_failed, confidence, gates_json, checks_json, parts_json,
         ratings_json, reasons_json, evidence_refs_json, rationale
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'human_review',$11,$12,$13,$14,$15,
         $16,$17,$18::jsonb,$19::jsonb,$20::jsonb,$21::jsonb,$22::jsonb,$23::jsonb,$24
       )`,
      [
        judgmentId,
        scope.tenantId,
        scope.workspaceId,
        jobId,
        itemId,
        judgmentNo,
        Math.max(1, it.latest_attempt_no),
        it.standard_id,
        it.standard_version,
        it.binding_snapshot.standardDigest,
        actor,
        graded.verdict,
        graded.validity,
        graded.score,
        resolvePassScore(def),
        hardGateFailed,
        1.0,
        JSON.stringify(graded.gates),
        JSON.stringify(graded.checks),
        JSON.stringify(graded.parts),
        ratings ? JSON.stringify(ratings) : null,
        JSON.stringify(graded.reasons),
        JSON.stringify([]),
        rationale,
      ],
    );

    await db.query(
      `UPDATE web.evalops_job_item
       SET active_judgment_id = $1, grading_status = 'completed', updated_at = now()
       WHERE job_item_id = $2`,
      [judgmentId, itemId],
    );

    await db.query(
      `UPDATE web.evalops_job
       SET judgment_epoch = judgment_epoch + 1, updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, jobId],
    );

    await recomputeJobStatus(db, scope, jobId, actor);
    await appendReportRevision(
      db,
      scope,
      jobId,
      actor,
      "human_review",
      `人工复核试次 ${itemId.slice(0, 8)}：${rationale.slice(0, 120)}`,
    );
    await auditEvalOps(db, scope, actor, "jobs.submit_review", itemId, {
      jobId,
      verdict: graded.verdict,
      ...(graded.score !== null ? { score: graded.score } : {}),
    });

    const detail = await readJobDetail(db, scope, jobId);
    return detail;
  }).then(async (res) => {
    try {
      const { reopenEvolutionExperimentIfLinked } = await import("../evolution/orchestrator");
      await reopenEvolutionExperimentIfLinked(scope, jobId);
    } catch {
      // Non-fatal: coordinator tick will pick up recovered validation jobs
    }
    return res;
  });
}

/**
 * Regrade ALL succeeded trials (both single and compare A+B arms!) using existing observations
 * without re-executing the target Agent Runtime; creates a new report revision.
 */
export async function handleRegradeJobFlow(params: {
  trusted: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  jobId: string;
  note?: string;
  commit: CommandCommitFn;
}) {
  const { trusted, scope, actor, jobId, note, commit } = params;
  const regradeBlocked = await withTransaction("query", async (db) => {
    const { rows } = await db.query<{ is_evo: boolean; has_test: boolean }>(
      `SELECT (j.target_config #> '{targetA,evolution}') IS NOT NULL AS is_evo,
              EXISTS(
                SELECT 1 FROM web.evalops_job_binding b
                WHERE b.tenant_id=j.tenant_id AND b.workspace_id=j.workspace_id
                  AND b.job_id=j.job_id AND b.partition='test'
              ) AS has_test
       FROM web.evalops_job j
       WHERE j.tenant_id=$1 AND j.workspace_id=$2 AND j.job_id=$3`,
      [scope.tenantId, scope.workspaceId, jobId],
    );
    return rows[0] ?? null;
  });
  if (regradeBlocked?.is_evo && regradeBlocked.has_test) {
    reject("forbidden", "Holdout（test）受控进化终检禁止重新判分。");
  }
  if (regradeBlocked?.is_evo) {
    reject("conflict", "受控进化子运行已与候选对比结果绑定，不允许独立重评。");
  }
  const client = createEvalAgentClient(trusted);

  const loaded = await withTransaction("query", async (db) => {
    const { rows: jRows } = await db.query<{
      target_config: JobTargetStorage;
    }>(
      `SELECT target_config FROM web.evalops_job
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, jobId],
    );
    if (!jRows[0]) reject("not_found", "评测任务不存在。");

    const { rows: items } = await db.query<{
      job_item_id: string;
      case_id: string;
      latest_attempt_no: number;
      method: StandardMethod;
      method_version: number;
      standard_id: string;
      standard_version: number;
      judge_mode: "rule" | "llm_judge" | "human";
      binding_snapshot: BindingSnapshotStorage;
      gold_expected: Record<string, unknown>;
      expected_schema_version: number;
      visible_input: Record<string, unknown>;
      environment: Record<string, unknown>;
    }>(
      `SELECT i.job_item_id, i.case_id, i.latest_attempt_no,
              b.method, b.method_version, b.standard_id, b.standard_version,
              b.judge_mode, b.binding_snapshot, gr.expected AS gold_expected,
              ${boundGoldVersionSql},
              COALESCE(gr.material_snapshot->'visible_input', c.payload->'visible_input', jsonb_build_object('question', c.payload->>'question', 'history', '[]'::jsonb)) AS visible_input,
              COALESCE(gr.material_snapshot->'environment', '{}'::jsonb) AS environment
       FROM web.evalops_job_item i
       JOIN web.evalops_job_binding b
         ON b.tenant_id = i.tenant_id AND b.workspace_id = i.workspace_id
        AND b.job_id = i.job_id AND b.binding_id = i.binding_id
       JOIN web.evalops_gold_revision gr
         ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
       LEFT JOIN web.evalops_case c
         ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
        AND c.case_id = i.case_id AND c.case_version = i.case_version
       WHERE i.tenant_id=$1 AND i.workspace_id=$2 AND i.job_id=$3
         AND i.execution_status = 'succeeded'
       ORDER BY i.job_item_id ASC`,
      [scope.tenantId, scope.workspaceId, jobId],
    );
    return { targetConfig: jRows[0].target_config, items };
  });

  if (!loaded.items.length) {
    reject("conflict", "当前任务没有已成功执行的试次可供重评。");
  }

  if (loaded.items.some((it) => !matchesSnapshot(it.binding_snapshot)))
    reject("conflict", "判分依赖已变化，请使用原版本环境重评。");
  // Re-evaluate each succeeded trial outside DB TX
  const results: Array<{
    item: (typeof loaded.items)[number];
    graded: ReturnType<typeof gradeTrialObservation>;
    judgeTokens: number;
  }> = [];

  for (const item of loaded.items) {
    const agentDetail = await client.trialDetail(item.job_item_id);
    if (!agentDetail.observation || agentDetail.latest_attempt_no !== item.latest_attempt_no)
      reject("conflict", "重评对应的执行记录已更新或观察缺失。");
    const rawObs =
      agentDetail.observation && typeof agentDetail.observation === "object"
        ? (agentDetail.observation as Record<string, unknown>)
        : { environment_valid: false, completed: false };

    const def = item.binding_snapshot.standardDefinition;
    const req = requirements(def, item.method, item.gold_expected);
    const needsJudge =
      item.judge_mode === "llm_judge" || (item.judge_mode !== "human" && req.mode === "llm_judge");

    let judgeOut: JudgeOutputInput | null = null;
    let judgeError: string | null = null;
    let judgeTokens = 0;

    if (needsJudge && loaded.targetConfig.judgeProviderId) {
      try {
        const jRes = await client.judge({
          job_id: jobId,
          trial_id: item.job_item_id,
          provider_id: loaded.targetConfig.judgeProviderId,
          method: item.method,
          standard_definition: def as unknown as Record<string, never>,
          visible_input: item.visible_input as Record<string, never>,
          observation: rawObs as Record<string, never>,
          gold_expected: item.gold_expected as Record<string, never>,
          check_execution_budget: false,
        });
        judgeTokens = jRes.total_tokens;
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
      } catch (err) {
        judgeError = err instanceof ApplicationError ? err.code : "judge_unavailable";
      }
    }

    const graded = gradeTrialObservation({
      caseId: item.case_id,
      standardId: item.standard_id,
      standardVersion: item.standard_version,
      standardDefinition: def,
      effectiveJudgeMode: item.judge_mode,
      method: item.method,
      methodVersion: item.method_version,
      expectedSchemaVersion: item.expected_schema_version,
      goldExpected: item.gold_expected,
      environment: gradingEnvironment(item, loaded.targetConfig.targetA),
      rawObservation: rawObs,
      judge: judgeOut,
      judgeError,
    });
    // A lost judge response provides no usage receipt, even if the upstream ran.
    if (judgeError && judgeError !== "missing_judge_provider") graded.costUnknown = true;
    results.push({ item, graded, judgeTokens });
  }

  return commit(async (db) => {
    for (const { item, graded, judgeTokens } of results) {
      const locked = await db.query(
        `SELECT job_item_id FROM web.evalops_job_item WHERE job_item_id = $1 AND latest_attempt_no=$2 AND execution_status='succeeded' FOR UPDATE`,
        [item.job_item_id, item.latest_attempt_no],
      );
      if (!locked.rowCount) reject("conflict", "执行记录已变化，请重新发起重评。");
      const { rows: maxRows } = await db.query<{ next_no: number }>(
        `SELECT COALESCE(MAX(judgment_no), 0)::int + 1 AS next_no
         FROM web.evalops_judgment WHERE job_item_id = $1`,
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
          Math.max(1, item.latest_attempt_no),
          item.standard_id,
          item.standard_version,
          item.binding_snapshot.standardDigest,
          sourceKind,
          graded.judgeModel,
          graded.promptVersion,
          graded.verdict,
          graded.validity,
          graded.score,
          resolvePassScore(item.binding_snapshot.standardDefinition),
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
    }

    await db.query(
      `UPDATE web.evalops_job
       SET judgment_epoch = judgment_epoch + 1, updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
      [scope.tenantId, scope.workspaceId, jobId],
    );

    await recomputeJobStatus(db, scope, jobId, actor);
    await appendReportRevision(db, scope, jobId, actor, "regrade", note ?? "按既有产出重新判分");
    await auditEvalOps(db, scope, actor, "jobs.regrade", jobId, {
      regradedCount: results.length,
    });

    return readJobDetail(db, scope, jobId);
  });
}

export async function executeReportCommand(params: { ctx: Context; command: ReportCommand }) {
  const { ctx, command } = params;
  const { db, scope, actor } = ctx;

  if (command.action === "create_revision") {
    const { rows } = await db.query<{ job_id: string }>(
      `SELECT job_id FROM web.evalops_report
       WHERE tenant_id=$1 AND workspace_id=$2 AND report_id=$3`,
      [scope.tenantId, scope.workspaceId, command.reportId],
    );
    const rep = rows[0];
    if (!rep) reject("not_found", "评测报告不存在。");

    await appendReportRevision(db, scope, rep.job_id, actor, "manual_revision", command.note);
    await db.query(
      `UPDATE web.evalops_report
       SET conclusion = $1, conclusion_updated_by = $2, conclusion_updated_at = now()
       WHERE report_id = $3`,
      [command.note, actor, command.reportId],
    );
    await auditEvalOps(db, scope, actor, "reports.create_revision", command.reportId, {
      note: command.note.slice(0, 120),
    });

    return readReportDetail(db, scope, command.reportId);
  }
  reject("not_found");
}

/**
 * Create an EvalOps Job specifically for the Controlled Evolution Pipeline:
 * - Skips `saveExperiment()` (does not pollute Lesson 39's experiments table)
 * - Injects `targetA.evolution` (`target_asset_paths` + optional `prompt_overrides`)
 * - Includes `target_asset_paths` and `prompt_overrides` in `inputEnvDigest`
 * - Enforces `repeatCount === 1` and workspace `evalops_ws_jobs` admission lock
 */
export async function createEvolutionEvalJob(params: {
  ctx: Context;
  name: string;
  description: string;
  idempotencyKey: string;
  binding: EvalBindingDraft;
  targetA: EvalTargetConfig;
  judgeProviderId: string;
  budget: EvalJobBudget;
  agentAssets: Parameters<typeof executeJobCommand>[0]["agentAssets"];
}): Promise<{ jobId: string }> {
  const {
    ctx,
    name,
    description,
    idempotencyKey,
    binding,
    targetA,
    judgeProviderId,
    budget,
    agentAssets,
  } = params;
  const { db, scope, actor } = ctx;
  if (binding.repeatCount !== 1) {
    reject("validation_failed", "首期受控进化子实验仅支持单次运行（repeatCount=1）。");
  }

  await db.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('evalops_ws_jobs:' || $1::text, 0))`,
    [scope.workspaceId],
  );

  const requestDigest = digest({
    evolution: true,
    name,
    binding,
    targetA,
    judgeProviderId,
    budget,
  });
  const { rows: dup } = await db.query<{ job_id: string; request_digest: string | null }>(
    `SELECT job_id, target_config->>'requestDigest' AS request_digest
     FROM web.evalops_job
     WHERE tenant_id=$1 AND workspace_id=$2 AND idempotency_key=$3`,
    [scope.tenantId, scope.workspaceId, idempotencyKey],
  );
  if (dup[0]) {
    if (dup[0].request_digest !== requestDigest) {
      reject("conflict", "受控进化子实验幂等键冲突。");
    }
    return { jobId: dup[0].job_id };
  }

  const preflightInput = {
    mode: "single" as const,
    bindings: [binding],
    targetA,
    targetB: null,
    judgeProviderId,
    budget,
  };
  const preflight = await runPreflight(ctx, preflightInput, {
    ...agentAssets,
    ...(await readAdmission(ctx)),
  });
  if (!preflight.publicResult.ok) {
    reject("validation_failed", preflight.publicResult.blockers[0] ?? "受控进化子实验预检未通过。");
  }

  await lockPublishedStandard(ctx, binding);
  const jobId = randomUUID();
  const jobCode = `EVOJOB-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${jobId.slice(0, 6).toUpperCase()}`;
  const modelById = new Map(agentAssets.models.map((m) => [m.providerId, m]));
  const snapByNo = new Map(agentAssets.promptSnapshots.map((s) => [s.snapshotNo, s]));

  const targetStorage: JobTargetStorage = {
    description,
    requestDigest,
    targetA: {
      ...targetA,
      model_label: targetA.provider_id ? modelById.get(targetA.provider_id)?.apiModel : undefined,
      prompt_label: targetA.prompt_snapshot_no
        ? snapByNo.get(targetA.prompt_snapshot_no)?.label
        : undefined,
    },
    targetB: null,
    judgeProviderId,
    judgeModelLabel: modelById.get(judgeProviderId)?.apiModel ?? null,
    clonedFromJobId: null,
    releaseSnapshotDigest: preflight.resolvedBindings[0].setContentDigest,
  };

  await db.query(
    `INSERT INTO web.evalops_job (
       job_id, tenant_id, workspace_id, job_code, name, idempotency_key,
       comparison_mode, is_pilot, sampling_config, repeat_count,
       target_config, budget_config, status, cloned_from_report_id, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,'single',$7,$8::jsonb,1,$9::jsonb,$10::jsonb,'queued',NULL,$11
     )`,
    [
      jobId,
      scope.tenantId,
      scope.workspaceId,
      jobCode,
      name.slice(0, 120),
      idempotencyKey,
      binding.sampleStrategy !== "full",
      JSON.stringify({ bindings: [binding] }),
      JSON.stringify(targetStorage),
      JSON.stringify(budget),
      actor,
    ],
  );

  for (const rb of preflight.resolvedBindings) {
    const bindingId = randomUUID();
    const memByCase: Record<string, Record<string, unknown>[]> = {};
    const sourceDigestByCaseId: Record<string, string> = {};
    for (const sm of rb.selectedMembers) {
      if (sm.memoryFixtures.length) memByCase[sm.member.case_id] = sm.memoryFixtures;
      if (sm.sourceMaterials) sourceDigestByCaseId[sm.member.case_id] = digest(sm.sourceMaterials);
    }
    const snapshot: BindingSnapshotStorage = {
      setName: rb.setName,
      setContentDigest: rb.setContentDigest,
      standardName: rb.standardName,
      standardDigest: rb.standardDigest,
      dependencies: rb.dependencies,
      standardDefinition: rb.standardDefinition,
      ...(rb.outputSchema ? { outputSchema: rb.outputSchema } : {}),
      sampleStrategy: rb.draft.sampleStrategy,
      sampleCap: rb.draft.sampleCap ?? null,
      sampleSeed: rb.seedUsed,
      repeatCount: 1,
      metrics: rb.draft.metrics,
      explicitCaseIds: rb.draft.explicitCaseIds,
      ...(Object.keys(memByCase).length ? { memoryFixturesByCaseId: memByCase } : {}),
      ...(Object.keys(sourceDigestByCaseId).length ? { sourceDigestByCaseId } : {}),
    };

    await db.query(
      `INSERT INTO web.evalops_job_binding (
         binding_id, tenant_id, workspace_id, job_id, set_id, set_version,
         method, method_version, partition, standard_id, standard_version,
         judge_mode, pass_score, selected_member_ids, sample_count, binding_snapshot
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb)`,
      [
        bindingId,
        scope.tenantId,
        scope.workspaceId,
        jobId,
        rb.draft.setId,
        rb.draft.setVersion,
        rb.method,
        rb.methodVersion,
        rb.draft.partition,
        rb.draft.standardId,
        rb.draft.standardVersion,
        rb.judgeMode,
        resolvePassScore(rb.standardDefinition),
        JSON.stringify(rb.selectedMembers.map((x) => x.member.membership_id)),
        rb.selectedMembers.length,
        JSON.stringify(snapshot),
      ],
    );

    for (const sm of rb.selectedMembers) {
      const m = sm.member;
      const g = sm.gold;

      if (rb.draft.partition === "validation") {
        await db.query(
          `INSERT INTO web.evalops_family_usage (
             tenant_id, workspace_id, set_id, membership_id, family_id, purpose
           ) VALUES ($1,$2,$3,$4,$5,'tuning')
           ON CONFLICT (tenant_id, workspace_id, membership_id, purpose) DO NOTHING`,
          [
            scope.tenantId,
            scope.workspaceId,
            rb.draft.setId,
            m.membership_id,
            m.family_id?.trim() || m.case_id,
          ],
        );
      }

      const inputEnvDigest = digest({
        visible_input: m.visible_input,
        environment: executionEnvironment(rb.method, m.environment, targetA, sm.sourceMaterials),
        script: m.script,
        ...(sm.sourceMaterials?.length ? { source_materials: sm.sourceMaterials } : {}),
        ...(targetA.evolution
          ? {
              evolution_targets: targetA.evolution.target_asset_paths,
              evolution_overrides: targetA.evolution.prompt_overrides ?? {},
            }
          : {}),
      });

      const jobItemId = randomUUID();
      const trialKey = `${bindingId}:${m.membership_id}:r1:baseline`.slice(0, 128);
      await db.query(
        `INSERT INTO web.evalops_job_item (
           job_item_id, tenant_id, workspace_id, job_id, binding_id,
           trial_key, variant_id, membership_id, case_id, case_version,
           external_case_ref, stratum, repeat_index, input_env_digest,
           gold_id, expectation_revision, execution_status
         ) VALUES ($1,$2,$3,$4,$5,$6,'baseline',$7,$8,$9,$10,$11,1,$12,$13,$14,'pending')`,
        [
          jobItemId,
          scope.tenantId,
          scope.workspaceId,
          jobId,
          bindingId,
          trialKey,
          m.membership_id,
          m.case_id,
          m.case_version,
          m.external_id ?? m.case_id.slice(0, 12),
          m.stratum ?? "",
          inputEnvDigest,
          m.gold_id,
          g.expectation_revision,
        ],
      );
    }
  }

  await auditEvalOps(db, scope, actor, "evolution.job.create", jobId, {
    taskId: targetA.evolution?.task_id ?? "",
    stage: targetA.evolution?.stage ?? "",
    partition: binding.partition,
    trials: preflight.publicResult.totalTrials,
  });

  return { jobId };
}

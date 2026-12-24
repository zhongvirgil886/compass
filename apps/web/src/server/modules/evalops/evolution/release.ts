import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  EvolutionReviewChecklist,
  EvolutionTaskDetail,
} from "../../../../contracts/evalops-evolution";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import type { TrustedModelContext } from "../../models/public";
import {
  callPromptOpsControlledRelease,
  callPromptOpsControlledRollback,
} from "../execution/agent-client";
import { auditEvalOps } from "../store";
import { checkHoldoutContamination, readEvolutionTaskDetail } from "./tasks";

export const ReleaseEvolutionTaskSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  checklist: z.strictObject({
    diffReviewed: z.literal(true),
    validationReviewed: z.literal(true),
    holdoutChecked: z.literal(true),
    rollbackPrepared: z.literal(true),
  }),
  reviewNote: z.string().trim().max(2000).optional().default(""),
});

export const RollbackEvolutionTaskSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().min(2, "请填写明确的回滚原因。").max(2000),
  force: z.boolean().optional().default(false),
});

/** Deterministic RFC-4122-shaped UUID derived from stable key for idempotent PromptOps release/rollback */
function deterministicUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32);
  const chars = hex.split("");
  chars[12] = "5";
  chars[16] = ((parseInt(chars[16], 16) & 0x3) | 0x8).toString(16);
  const s = chars.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

export async function loadTaskForRelease(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  taskId: string,
  expectedRevision: number,
  isPlatformAdmin: boolean,
) {
  if (!isPlatformAdmin) {
    reject(
      "forbidden",
      "当前操作需要平台管理员（PromptOps 发布）权限，请联系平台管理员在人工复核后执行发布或回滚。",
    );
  }
  const { rows } = await db.query<{
    task_id: string;
    task_code: string;
    revision: number;
    status: string;
    target_asset_path: string;
    baseline_snapshot_no: number;
    baseline_file_version: string;
    baseline_file_sha256: string;
    baseline_context_digest: string;
    set_id: string;
    set_version: number;
    selected_candidate_id: string | null;
    holdout_contaminated: boolean;
    released_snapshot_no: number | null;
  }>(
    `SELECT task_id, task_code, revision, status, target_asset_path,
            baseline_snapshot_no, baseline_file_version::text, baseline_file_sha256,
            baseline_context_digest, set_id, set_version, selected_candidate_id,
            holdout_contaminated, released_snapshot_no
     FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const task = rows[0];
  if (!task) reject("not_found", "受控进化任务不存在。");
  if (task.revision !== expectedRevision) {
    reject("conflict", "进化任务状态已变化，请刷新页面核对最新结果后重试。");
  }
  if (task.status !== "ready_for_release") {
    reject(
      "conflict",
      "仅在完成 Holdout（test）准发布终检并达到可发布状态后，才允许执行受控发布。",
    );
  }
  if (!task.selected_candidate_id) {
    reject("conflict", "尚未选定通过 Holdout 终检的候选版本。");
  }

  // Live Holdout family contamination re-check immediately before release
  const liveContaminated = await checkHoldoutContamination(
    db,
    scope,
    task.set_id,
    task.set_version,
  );
  if (task.holdout_contaminated || liveContaminated) {
    reject("conflict", "目标评测集 Test 分区存在家族泄露污染，已阻断发布。");
  }

  const { rows: candRows } = await db.query<{
    candidate_id: string;
    candidate_code: string;
    candidate_body: string;
    guardrail_passed: boolean;
    holdout_comparison_json: { decision?: string } | null;
  }>(
    `SELECT candidate_id, candidate_code, candidate_body, guardrail_passed, holdout_comparison_json
     FROM web.evalops_evolution_candidate
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND candidate_id=$4`,
    [scope.tenantId, scope.workspaceId, taskId, task.selected_candidate_id],
  );
  const cand = candRows[0];
  if (!cand || !cand.guardrail_passed) {
    reject("conflict", "选定候选未通过安全与语法护栏，禁止发布。");
  }
  if (cand.holdout_comparison_json?.decision !== "READY_FOR_REVIEW") {
    reject("conflict", "选定候选尚未通过 Holdout（test）不退化门禁，禁止发布。");
  }

  return {
    task,
    candidate: cand,
    requestId: deterministicUuid(`compass:evo:release:${task.task_id}:${cand.candidate_id}`),
  };
}

export async function executeControlledReleaseFlow(params: {
  platformContext: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof ReleaseEvolutionTaskSchema>;
  query: <T>(work: (db: SqlClient) => Promise<T>) => Promise<{ value: T; viewRevision?: string }>;
  commit: <T>(work: (db: SqlClient) => Promise<T>) => Promise<{ value: T; viewRevision?: string }>;
  signal?: AbortSignal;
}): Promise<{ value: EvolutionTaskDetail; viewRevision?: string }> {
  const { platformContext, scope, actor, isPlatformAdmin, taskId, input, query, commit, signal } =
    params;

  const { value: prep } = await query((db) =>
    loadTaskForRelease(db, scope, taskId, input.expectedRevision, isPlatformAdmin),
  );

  // Execute atomic single-asset release against Agent PromptOps OUTSIDE Web DB transaction
  const receipt = await callPromptOpsControlledRelease(
    platformContext,
    {
      request_id: prep.requestId,
      target_path: prep.task.target_asset_path,
      content: prep.candidate.candidate_body,
      expected_base_version: Number(prep.task.baseline_file_version),
      expected_base_sha256: prep.task.baseline_file_sha256,
      expected_context_digest: prep.task.baseline_context_digest,
      // Deterministic note keeps Agent idempotency replay stable across retries;
      // detailed human reviewNote is persisted in Web DB & audit events.
      note: `受控进化 ${prep.task.task_code} 候选 ${prep.candidate.candidate_code} 受控发布`,
    },
    signal,
  );

  const releasedSnapshotNo = receipt.snapshot_no;
  const releasedFileVersion = receipt.version;
  const previousSnapshotNo = receipt.previous_snapshot_no ?? prep.task.baseline_snapshot_no;
  if (!releasedSnapshotNo || !releasedFileVersion) {
    reject("unavailable", "PromptOps 受控发布未返回有效快照号与文件版本。");
  }

  return commit(async (db) => {
    const checklist: EvolutionReviewChecklist = input.checklist;
    const updated = await db.query(
      `UPDATE web.evalops_evolution_task
       SET status = 'released',
           revision = revision + 1,
           review_checklist_json = $1::jsonb,
           review_note = $2,
           reviewed_by = $3,
           reviewed_at = now(),
           previous_snapshot_no = $9,
           released_snapshot_no = $4,
           released_file_version = $5,
           released_by = $3,
           released_at = now(),
           updated_by = $3,
           updated_at = now()
       WHERE tenant_id=$6 AND workspace_id=$7 AND task_id=$8 AND status IN ('ready_for_release', 'released')`,
      [
        JSON.stringify(checklist),
        input.reviewNote,
        actor,
        releasedSnapshotNo,
        releasedFileVersion,
        scope.tenantId,
        scope.workspaceId,
        taskId,
        previousSnapshotNo,
      ],
    );
    if (!updated.rowCount) {
      reject("conflict", "进化任务状态在发布期间发生变化。");
    }

    await db.query(
      `UPDATE web.evalops_evolution_candidate
       SET status = 'released', updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND candidate_id=$4`,
      [scope.tenantId, scope.workspaceId, taskId, prep.candidate.candidate_id],
    );

    await auditEvalOps(db, scope, actor, "evolution.release", taskId, {
      taskCode: prep.task.task_code,
      targetAssetPath: prep.task.target_asset_path,
      candidateCode: prep.candidate.candidate_code,
      previousSnapshotNo,
      releasedSnapshotNo,
      releasedFileVersion,
      idempotent: Boolean(receipt.idempotent),
    });

    return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
  });
}

export async function executeControlledRollbackFlow(params: {
  platformContext: TrustedModelContext;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof RollbackEvolutionTaskSchema>;
  query: <T>(work: (db: SqlClient) => Promise<T>) => Promise<{ value: T; viewRevision?: string }>;
  commit: <T>(work: (db: SqlClient) => Promise<T>) => Promise<{ value: T; viewRevision?: string }>;
  signal?: AbortSignal;
}): Promise<{
  value: { task: EvolutionTaskDetail; hasStaleDraft: boolean; rollbackSnapshotNo: number };
  viewRevision?: string;
}> {
  const { platformContext, scope, actor, isPlatformAdmin, taskId, input, query, commit, signal } =
    params;

  const { value: prep } = await query(async (db) => {
    if (!isPlatformAdmin) {
      reject(
        "forbidden",
        "当前操作需要平台管理员（PromptOps 发布）权限，请联系平台管理员执行回滚。",
      );
    }
    const { rows } = await db.query<{
      task_id: string;
      task_code: string;
      revision: number;
      status: string;
      target_asset_path: string;
      baseline_file_version: string;
      released_snapshot_no: number | null;
      released_file_version: string | null;
    }>(
      `SELECT task_id, task_code, revision, status, target_asset_path,
              baseline_file_version::text, released_snapshot_no, released_file_version::text
       FROM web.evalops_evolution_task
       WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3`,
      [scope.tenantId, scope.workspaceId, taskId],
    );
    const task = rows[0];
    if (!task) reject("not_found", "受控进化任务不存在。");
    if (task.revision !== input.expectedRevision) {
      reject("conflict", "进化任务状态已变化，请刷新页面后重试回滚。");
    }
    if (task.status !== "released") {
      reject("conflict", "仅已发布的受控进化任务可执行精准单资产回滚。");
    }
    return {
      task,
      requestId: deterministicUuid(
        `compass:evo:rollback:${task.task_id}:${task.released_snapshot_no ?? 0}:${input.force ? "force" : "safe"}`,
      ),
    };
  });

  const receipt = await callPromptOpsControlledRollback(
    platformContext,
    {
      request_id: prep.requestId,
      target_path: prep.task.target_asset_path,
      restore_file_version: Number(prep.task.baseline_file_version),
      expected_current_version: prep.task.released_file_version
        ? Number(prep.task.released_file_version)
        : null,
      force: input.force,
      // Deterministic reason keeps Agent idempotency replay stable across retries;
      // operator reason is persisted in Web DB & audit log.
      reason: `受控进化 ${prep.task.task_code} 精准单资产回滚至 v${prep.task.baseline_file_version}`,
    },
    signal,
  );

  const rollbackSnapshotNo = receipt.snapshot_no;
  if (!rollbackSnapshotNo) {
    reject("unavailable", "PromptOps 精准回滚未返回有效快照号。");
  }

  return commit(async (db) => {
    const updated = await db.query(
      `UPDATE web.evalops_evolution_task
       SET status = 'rolled_back',
           revision = revision + 1,
           rollback_snapshot_no = $1,
           rollback_reason = $2,
           rolled_back_by = $3,
           rolled_back_at = now(),
           updated_by = $3,
           updated_at = now()
       WHERE tenant_id=$4 AND workspace_id=$5 AND task_id=$6 AND status = 'released'`,
      [rollbackSnapshotNo, input.reason, actor, scope.tenantId, scope.workspaceId, taskId],
    );
    if (!updated.rowCount) {
      reject("conflict", "进化任务状态在回滚期间发生变化。");
    }

    await auditEvalOps(db, scope, actor, "evolution.rollback", taskId, {
      taskCode: prep.task.task_code,
      targetAssetPath: prep.task.target_asset_path,
      restoredFileVersion: Number(prep.task.baseline_file_version),
      rollbackSnapshotNo,
      force: input.force,
      hasStaleDraft: Boolean(receipt.has_stale_draft),
    });

    const task = await readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
    return {
      task,
      hasStaleDraft: Boolean(receipt.has_stale_draft),
      rollbackSnapshotNo,
    };
  });
}

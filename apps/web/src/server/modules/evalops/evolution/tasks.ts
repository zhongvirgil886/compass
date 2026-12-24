import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  EVOLUTION_METHODS,
  EvolutionObjectiveSchema,
  type BadcaseSummary,
  type EvolutionCandidateView,
  type EvolutionComparisonResult,
  type EvolutionExperimentView,
  type EvolutionMethod,
  type EvolutionObjectiveConfig,
  type EvolutionPromptAssetContent,
  type EvolutionPromptAssetOption,
  type EvolutionReviewChecklist,
  type EvolutionTaskDetail,
  type EvolutionTaskPreflightResult,
  type EvolutionTaskSummary,
} from "../../../../contracts/evalops-evolution";
import {
  isV4Definition,
  requirements,
  type Definition,
} from "../../../../contracts/evalops-policy";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import type { AgentEvolutionGenerateResponse } from "../execution/agent-client";
import { auditEvalOps } from "../store";
import { normalizeQuestionHash } from "./feedback";

export const EvolutionTaskDraftSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional().default(""),
  targetAssetPath: z.string().trim().min(1).max(512),
  baselineSnapshotNo: z.number().int().positive(),
  setId: z.string().uuid(),
  setVersion: z.number().int().positive(),
  method: z.enum(EVOLUTION_METHODS),
  standardId: z.string().uuid(),
  standardVersion: z.number().int().positive(),
  providerId: z.string().uuid(),
  judgeProviderId: z.string().uuid(),
  objectiveConfig: EvolutionObjectiveSchema,
  sourceBadcaseIds: z.array(z.string().uuid()).max(20).optional().default([]),
  maxRounds: z.number().int().min(1).max(3).optional().default(3),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const ReturnRoundSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  humanGuidance: z.string().trim().max(2000).optional().default(""),
});

export const StartHoldoutSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  candidateId: z.string().uuid(),
});

export const RejectCandidateSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  candidateId: z.string().uuid().optional(),
  reason: z.string().trim().min(1).max(2000),
});

export const CancelTaskSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().max(1000).optional().default(""),
});

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeTaskCode(id: string): string {
  return `EVO-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${id.slice(0, 6).toUpperCase()}`;
}

export function selectDeterministicSmokeCaseIds(
  validationCaseIds: string[],
  smokeCap: number,
  smokeSeed: string,
): string[] {
  const unique = [...new Set(validationCaseIds)];
  const ordered = unique.toSorted((a, b) =>
    stableHash(`${smokeSeed}:${a}`).localeCompare(stableHash(`${smokeSeed}:${b}`)),
  );
  return ordered.slice(0, Math.min(smokeCap, ordered.length));
}

/**
 * Checks whether a frozen set release's `test` (Holdout) partition has any family or
 * normalized-question leakage against `evalops_family_usage('tuning','exposed')`,
 * member `exposure='exposed'`, or workspace Badcases (`status <> 'rejected'`).
 */
export async function checkHoldoutContamination(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  setId: string,
  setVersion: number,
): Promise<boolean> {
  const { rows } = await db.query<{
    case_id: string;
    family_key: string;
    exposure: string | null;
    question: string | null;
  }>(
    `SELECT rm.case_id,
            COALESCE(NULLIF(btrim(m.family_id), ''), rm.case_id::text) AS family_key,
            m.exposure,
            COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question
     FROM web.evalops_set_release_member rm
     LEFT JOIN web.evalops_set_member m
       ON m.tenant_id = rm.tenant_id AND m.workspace_id = rm.workspace_id
      AND m.membership_id = rm.membership_id
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = rm.tenant_id AND c.workspace_id = rm.workspace_id
      AND c.case_id = rm.case_id AND c.case_version = rm.case_version
     WHERE rm.tenant_id = $1 AND rm.workspace_id = $2
       AND rm.set_id = $3 AND rm.version = $4 AND rm.partition = 'test'`,
    [scope.tenantId, scope.workspaceId, setId, setVersion],
  );
  if (!rows.length) return false;

  if (rows.some((r) => r.exposure === "exposed")) return true;

  const familyKeys = [...new Set(rows.map((r) => r.family_key))];
  const { rows: usageHits } = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM web.evalops_family_usage
     WHERE tenant_id = $1 AND workspace_id = $2
       AND family_id = ANY($3::text[])
       AND purpose IN ('tuning', 'exposed')`,
    [scope.tenantId, scope.workspaceId, familyKeys],
  );
  if ((usageHits[0]?.cnt ?? 0) > 0) return true;

  const qHashes = [
    ...new Set(
      rows
        .map((r) => (r.question || "").trim())
        .filter(Boolean)
        .map(normalizeQuestionHash),
    ),
  ];
  if (qHashes.length) {
    const { rows: bcHits } = await db.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM web.evalops_badcase
       WHERE tenant_id = $1 AND workspace_id = $2
         AND status <> 'rejected'
         AND question_norm_hash = ANY($3::char(64)[])`,
      [scope.tenantId, scope.workspaceId, qHashes],
    );
    if ((bcHits[0]?.cnt ?? 0) > 0) return true;
  }

  return false;
}

export async function countSetVersionHoldoutRuns(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  setId: string,
  setVersion: number,
): Promise<number> {
  const { rows } = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM web.evalops_evolution_task
     WHERE tenant_id = $1 AND workspace_id = $2
       AND set_id = $3 AND set_version = $4
       AND holdout_runs_count > 0`,
    [scope.tenantId, scope.workspaceId, setId, setVersion],
  );
  return rows[0]?.cnt ?? 0;
}

export async function preflightEvolutionTask(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  draft: z.infer<typeof EvolutionTaskDraftSchema>;
  assetOption: EvolutionPromptAssetOption | null;
  availableModels: Array<{ providerId: string; kind: "llm" | "decision" }>;
}): Promise<EvolutionTaskPreflightResult> {
  const { db, scope, draft, assetOption, availableModels } = params;
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!assetOption) {
    blockers.push(
      `未在当前快照 v${draft.baselineSnapshotNo} 中找到目标资产 ${draft.targetAssetPath}。`,
    );
  } else {
    if (!assetOption.editable) {
      blockers.push(
        assetOption.readOnlyReason ??
          `目标资产 ${assetOption.path} 不在受控进化白名单内，当前仅支持只读。`,
      );
    }
    if (!assetOption.compatibleMethods.includes(draft.method)) {
      const mName = draft.method === "run_answer" ? "综合回答" : "检索分析";
      blockers.push(
        `所选资产（${assetOption.path}）在当前评测方法（${mName}）的执行链路中不会被消费，无法衡量优化效果。请更换匹配的评测集或资产。`,
      );
    }
  }

  const targetModel = availableModels.find((m) => m.providerId === draft.providerId);
  const judgeModel = availableModels.find((m) => m.providerId === draft.judgeProviderId);
  if (!targetModel || targetModel.kind !== "llm") {
    blockers.push("被测目标模型不可用或不是生成模型（LLM）。");
  }
  if (!judgeModel || judgeModel.kind !== "llm") {
    blockers.push("裁判/反思模型不可用或不是生成模型（LLM，禁止选择路由分类模型）。");
  }

  // Load frozen set release
  const { rows: relRows } = await db.query<{
    set_id: string;
    version: number;
    companion: {
      head?: { name?: string; invocation?: { method?: string } };
    };
  }>(
    `SELECT set_id, version, companion
     FROM web.evalops_set_release
     WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4`,
    [scope.tenantId, scope.workspaceId, draft.setId, draft.setVersion],
  );
  const rel = relRows[0];
  if (!rel) {
    blockers.push("指定的冻结评测集版本不存在。");
  } else {
    const setMethod = rel.companion?.head?.invocation?.method;
    if (setMethod && setMethod !== draft.method) {
      blockers.push(`评测集绑定方法为 ${setMethod}，与所选评测方法 ${draft.method} 不一致。`);
    }
  }

  // Load release members by partition + check scope_ref for DB-dependent Skill
  const { rows: memRows } = await db.query<{
    case_id: string;
    partition: "validation" | "test";
    has_scope_ref: boolean;
  }>(
    `SELECT rm.case_id,
            rm.partition,
            COALESCE((gr.material_snapshot->'environment'->>'scope_ref') IS NOT NULL, false) AS has_scope_ref
     FROM web.evalops_set_release_member rm
     JOIN web.evalops_gold_revision gr
       ON gr.gold_id = rm.gold_id AND gr.expectation_revision = rm.expectation_revision
     WHERE rm.tenant_id=$1 AND rm.workspace_id=$2 AND rm.set_id=$3 AND rm.version=$4`,
    [scope.tenantId, scope.workspaceId, draft.setId, draft.setVersion],
  );
  const valRows = memRows.filter((r) => r.partition === "validation");
  const valIds = valRows.map((r) => r.case_id);
  const testIds = memRows.filter((r) => r.partition === "test").map((r) => r.case_id);
  const allValHaveScopeRef = valRows.length > 0 && valRows.every((r) => r.has_scope_ref);

  if (valIds.length === 0) {
    blockers.push("目标冻结评测集的 Validation 分区为空，无法执行受控迭代验证。");
  }
  if (testIds.length === 0) {
    warnings.push(
      "目标冻结评测集的 Test（Holdout）分区为空，完成 Validation 验证后将无法执行 Holdout 准发布终检与受控发布。",
    );
  }
  if (assetOption?.requiresDatabase && allValHaveScopeRef) {
    blockers.push(
      `所选 Skill（${assetOption.path}）依赖只读数据库查询能力，但目标评测集 Validation 样本全部绑定不透明 scope_ref（隔离评测禁用工作区数据库连接），无法在评测中激活该 Skill。`,
    );
  }

  // Load published v4 standard
  const { rows: stdRows } = await db.query<{
    definition: Definition;
    retired_at: string | null;
    status: string;
  }>(
    `SELECT definition, retired_at, status
     FROM web.evalops_standard_version
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4`,
    [scope.tenantId, scope.workspaceId, draft.standardId, draft.standardVersion],
  );
  const std = stdRows[0];
  if (!std || std.status !== "published" || std.retired_at) {
    blockers.push("指定的评估标准未发布或已停用。");
  } else if (!isV4Definition(std.definition)) {
    blockers.push("受控进化仅支持 v4 评估标准。");
  } else {
    const req = requirements(std.definition, draft.method);
    if (req.mode === "human") {
      blockers.push(
        "首期受控进化不支持纯人工评分标准（Holdout 准发布终检须由规则或 LLM 裁判自动判分）。",
      );
    }
    if (draft.objectiveConfig.primaryMetric.startsWith("rubric_rating:")) {
      const dim = draft.objectiveConfig.primaryMetric.slice("rubric_rating:".length);
      const criteria =
        std.definition.scoring.kind === "rubric" ? std.definition.scoring.criteria : [];
      if (!criteria.some((c) => c.id === dim)) {
        blockers.push(`主优化指标指定的量规维度 ${dim} 不存在于所选评估标准中。`);
      }
    }
    if (draft.objectiveConfig.protectedDimensions.length > 0) {
      const criteria =
        std.definition.scoring.kind === "rubric" ? std.definition.scoring.criteria : [];
      const validIds = new Set(criteria.map((c) => c.id));
      for (const pd of draft.objectiveConfig.protectedDimensions) {
        if (!validIds.has(pd.criterionId)) {
          blockers.push(`防退化保护维度 ${pd.criterionId} 不存在于所选评估标准的量规维度中。`);
        }
      }
    }
  }

  // Hard-block any sourceBadcaseIds that are missing, unconfirmed, or collide with Holdout (test)
  const prioritizedBadcaseCaseIds: string[] = [];
  if (draft.sourceBadcaseIds.length > 0) {
    const { rows: srcBcRows } = await db.query<{
      badcase_id: string;
      badcase_code: string;
      status: string;
      source_case_id: string | null;
      promoted_case_id: string | null;
      question_norm_hash: string;
    }>(
      `SELECT badcase_id, badcase_code, status, source_case_id, promoted_case_id, question_norm_hash
       FROM web.evalops_badcase
       WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id = ANY($3::uuid[])`,
      [scope.tenantId, scope.workspaceId, draft.sourceBadcaseIds],
    );
    const foundMap = new Map(srcBcRows.map((r) => [r.badcase_id, r]));
    const missingIds = draft.sourceBadcaseIds.filter((id) => !foundMap.has(id));
    if (missingIds.length > 0) {
      blockers.push(`存在 ${missingIds.length} 条关联 Badcase 不属于当前工作区或已被移除。`);
    }
    const unconfirmed = srcBcRows.filter((r) => r.status !== "confirmed");
    if (unconfirmed.length > 0) {
      blockers.push(
        `关联 Badcase（${unconfirmed.map((u) => u.badcase_code).join("、")}）尚未人工确认（confirmed），禁止纳入受控进化优化输入。`,
      );
    }

    // Check against target set (all frozen versions) + workspace frozen test partitions
    const { rows: holdoutRows } = await db.query<{
      case_id: string;
      family_key: string;
      question: string | null;
    }>(
      `SELECT DISTINCT rm.case_id,
              COALESCE(NULLIF(btrim(m.family_id), ''), rm.case_id::text) AS family_key,
              COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question
       FROM web.evalops_set_release_member rm
       LEFT JOIN web.evalops_set_member m
         ON m.tenant_id = rm.tenant_id AND m.workspace_id = rm.workspace_id
        AND m.membership_id = rm.membership_id
       LEFT JOIN web.evalops_case c
         ON c.tenant_id = rm.tenant_id AND c.workspace_id = rm.workspace_id
        AND c.case_id = rm.case_id AND c.case_version = rm.case_version
       WHERE rm.tenant_id = $1 AND rm.workspace_id = $2
         AND rm.partition = 'test'`,
      [scope.tenantId, scope.workspaceId],
    );
    const testCaseSet = new Set(holdoutRows.map((r) => r.case_id));
    const testFamSet = new Set(holdoutRows.map((r) => r.family_key));
    const testHashSet = new Set(
      holdoutRows.filter((r) => r.question).map((r) => normalizeQuestionHash(r.question!)),
    );

    // Resolve families of any case_ids referenced by sourceBadcaseIds
    const refCaseIds = srcBcRows
      .flatMap((r) => [r.source_case_id, r.promoted_case_id])
      .filter((x): x is string => Boolean(x));
    const caseFamilyMap = new Map<string, string>();
    if (refCaseIds.length > 0) {
      const { rows: fRows } = await db.query<{ case_id: string; family_id: string }>(
        `SELECT DISTINCT case_id, COALESCE(NULLIF(btrim(family_id), ''), case_id::text) AS family_id
         FROM web.evalops_set_member
         WHERE tenant_id=$1 AND workspace_id=$2 AND case_id = ANY($3::uuid[])`,
        [scope.tenantId, scope.workspaceId, refCaseIds],
      );
      for (const fr of fRows) caseFamilyMap.set(fr.case_id, fr.family_id);
    }

    for (const bc of srcBcRows) {
      const cids = [bc.source_case_id, bc.promoted_case_id].filter((x): x is string => Boolean(x));
      const collidesCase = cids.some((cid) => testCaseSet.has(cid));
      const collidesFam = cids.some((cid) => {
        const f = caseFamilyMap.get(cid);
        return Boolean(f && testFamSet.has(f));
      });
      const collidesHash = testHashSet.has(bc.question_norm_hash);
      if (collidesCase || collidesFam || collidesHash) {
        blockers.push(
          `关联 Badcase「${bc.badcase_code}」命中 Holdout（test）测试集题目或母题家族，为防止测试集信息泄露给优化模型已硬阻断创建。`,
        );
      } else {
        for (const cid of cids) {
          if (valIds.includes(cid)) prioritizedBadcaseCaseIds.push(cid);
        }
      }
    }
  }

  const holdoutContaminated =
    rel && testIds.length > 0
      ? await checkHoldoutContamination(db, scope, draft.setId, draft.setVersion)
      : false;
  if (holdoutContaminated) {
    warnings.push(
      "检测到目标评测集 Test（Holdout）分区存在家族曝光或 Badcase 题目重合污染：Validation 阶段仍可运行，但 Holdout 终检与发布将被门禁阻断，建议更换干净的冻结评测集版本。",
    );
  }

  const setVersionHoldoutRuns = rel
    ? await countSetVersionHoldoutRuns(db, scope, draft.setId, draft.setVersion)
    : 0;
  if (setVersionHoldoutRuns >= 3) {
    warnings.push(
      `当前评测集版本 v${draft.setVersion} 的 Holdout 分区已被累计终检 ${setVersionHoldoutRuns} 次，建议轮换或扩充测试集版本以防间接过拟合。`,
    );
  }

  const prioritizedUnique = [...new Set(prioritizedBadcaseCaseIds)].slice(
    0,
    draft.objectiveConfig.smokeCap,
  );
  const remainingValIds = valIds.filter((id) => !prioritizedUnique.includes(id));
  const fillCount = Math.max(0, draft.objectiveConfig.smokeCap - prioritizedUnique.length);
  const smokeCaseIds = [
    ...prioritizedUnique,
    ...(fillCount > 0
      ? selectDeterministicSmokeCaseIds(remainingValIds, fillCount, draft.objectiveConfig.smokeSeed)
      : []),
  ];

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    asset: assetOption,
    validationCount: valIds.length,
    testCount: testIds.length,
    smokeCaseIds,
    holdoutContaminated,
    setVersionHoldoutRuns,
  };
}

export async function createEvolutionTaskInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  draft: z.infer<typeof EvolutionTaskDraftSchema>;
  assetContent: EvolutionPromptAssetContent;
  preflight: EvolutionTaskPreflightResult;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, draft, assetContent, preflight } = params;
  if (!preflight.ok) {
    reject("validation_failed", preflight.blockers[0] ?? "进化任务预检未通过。");
  }

  const idempotencyKey = draft.idempotencyKey || `evo:${randomUUID()}`;
  const { rows: dup } = await db.query<{ task_id: string }>(
    `SELECT task_id FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND idempotency_key=$3`,
    [scope.tenantId, scope.workspaceId, idempotencyKey],
  );
  if (dup[0]) {
    return readEvolutionTaskDetail(db, scope, dup[0].task_id, isPlatformAdmin);
  }

  // Validate source badcases belong to workspace
  let validBadcaseIds: string[] = [];
  if (draft.sourceBadcaseIds.length) {
    const { rows: bcRows } = await db.query<{ badcase_id: string }>(
      `SELECT badcase_id FROM web.evalops_badcase
       WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id = ANY($3::uuid[])`,
      [scope.tenantId, scope.workspaceId, draft.sourceBadcaseIds],
    );
    validBadcaseIds = bcRows.map((r) => r.badcase_id);
  }

  const taskId = randomUUID();
  const taskCode = makeTaskCode(taskId);
  await db.query(
    `INSERT INTO web.evalops_evolution_task (
       task_id, tenant_id, workspace_id, task_code, idempotency_key,
       name, description, target_asset_type, target_asset_path,
       baseline_snapshot_no, baseline_generation_id, baseline_file_version,
       baseline_file_sha256, baseline_context_digest, baseline_body,
       set_id, set_version, method, standard_id, standard_version,
       provider_id, judge_provider_id, smoke_case_ids, objective_config,
       source_badcase_ids, holdout_contaminated, status, current_round, max_rounds,
       created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,
       $10,$11,$12,$13,$14,$15,
       $16,$17,$18,$19,$20,
       $21,$22,$23::uuid[],$24::jsonb,$25::uuid[],$26,'created',0,$27,$28,$28
     )`,
    [
      taskId,
      scope.tenantId,
      scope.workspaceId,
      taskCode,
      idempotencyKey,
      draft.name,
      draft.description,
      assetContent.assetType,
      assetContent.path,
      assetContent.snapshotNo,
      assetContent.generationId,
      assetContent.version,
      assetContent.sha256,
      assetContent.contextDigest,
      assetContent.body,
      draft.setId,
      draft.setVersion,
      draft.method,
      draft.standardId,
      draft.standardVersion,
      draft.providerId,
      draft.judgeProviderId,
      preflight.smokeCaseIds,
      JSON.stringify(draft.objectiveConfig),
      validBadcaseIds,
      preflight.holdoutContaminated,
      draft.maxRounds,
      actor,
    ],
  );

  await auditEvalOps(db, scope, actor, "evolution.task.create", taskId, {
    taskCode,
    targetAssetPath: assetContent.path,
    baselineSnapshotNo: assetContent.snapshotNo,
    setVersion: draft.setVersion,
  });

  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

export async function listEvolutionTasks(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  filters: { status?: string; targetAssetPath?: string } = {},
): Promise<{ items: EvolutionTaskSummary[] }> {
  const { rows } = await db.query<{
    task_id: string;
    task_code: string;
    revision: number;
    name: string;
    description: string;
    target_asset_type: "prompt" | "skill";
    target_asset_path: string;
    baseline_snapshot_no: number;
    baseline_file_version: string;
    set_id: string;
    set_name: string | null;
    set_version: number;
    method: EvolutionMethod;
    standard_id: string;
    standard_name: string | null;
    standard_version: number;
    provider_id: string;
    judge_provider_id: string;
    status: EvolutionTaskSummary["status"];
    current_round: number;
    max_rounds: number;
    selected_candidate_id: string | null;
    holdout_runs_count: number;
    holdout_failed_locked: boolean;
    holdout_contaminated: boolean;
    released_snapshot_no: number | null;
    rollback_snapshot_no: number | null;
    created_by_name: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT t.task_id, t.task_code, t.revision, t.name, t.description,
            t.target_asset_type, t.target_asset_path, t.baseline_snapshot_no,
            t.baseline_file_version::text, t.set_id, s.name AS set_name, t.set_version,
            t.method, t.standard_id, sv.definition->>'name' AS standard_name, t.standard_version,
            t.provider_id, t.judge_provider_id, t.status, t.current_round, t.max_rounds,
            t.selected_candidate_id, t.holdout_runs_count, t.holdout_failed_locked,
            t.holdout_contaminated, t.released_snapshot_no, t.rollback_snapshot_no,
            u.display_name AS created_by_name,
            to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(t.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_evolution_task t
     JOIN web.app_user u ON u.id = t.created_by
     LEFT JOIN web.evalops_set s ON s.set_id = t.set_id
     LEFT JOIN web.evalops_standard_version sv
       ON sv.tenant_id = t.tenant_id AND sv.workspace_id = t.workspace_id
      AND sv.standard_id = t.standard_id AND sv.version = t.standard_version
     WHERE t.tenant_id = $1 AND t.workspace_id = $2
       AND ($3::text IS NULL OR t.status = $3)
       AND ($4::text IS NULL OR t.target_asset_path = $4)
     ORDER BY t.created_at DESC, t.task_id DESC
     LIMIT 100`,
    [scope.tenantId, scope.workspaceId, filters.status || null, filters.targetAssetPath || null],
  );

  return {
    items: rows.map((r) => ({
      taskId: r.task_id,
      taskCode: r.task_code,
      revision: r.revision,
      name: r.name,
      description: r.description,
      targetAssetType: r.target_asset_type,
      targetAssetPath: r.target_asset_path,
      baselineSnapshotNo: r.baseline_snapshot_no,
      baselineFileVersion: Number(r.baseline_file_version),
      setId: r.set_id,
      setName: r.set_name ?? r.set_id.slice(0, 8),
      setVersion: r.set_version,
      method: r.method,
      standardId: r.standard_id,
      standardName: r.standard_name ?? r.standard_id.slice(0, 8),
      standardVersion: r.standard_version,
      providerId: r.provider_id,
      judgeProviderId: r.judge_provider_id,
      status: r.status,
      currentRound: r.current_round,
      maxRounds: r.max_rounds,
      selectedCandidateId: r.selected_candidate_id,
      holdoutRunsCount: r.holdout_runs_count,
      holdoutFailedLocked: r.holdout_failed_locked,
      holdoutContaminated: r.holdout_contaminated,
      releasedSnapshotNo: r.released_snapshot_no,
      rollbackSnapshotNo: r.rollback_snapshot_no,
      createdBy: r.created_by_name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  };
}

export async function readEvolutionTaskDetail(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  taskId: string,
  canRelease: boolean,
): Promise<EvolutionTaskDetail> {
  const { rows } = await db.query<{
    task_id: string;
    task_code: string;
    revision: number;
    name: string;
    description: string;
    target_asset_type: "prompt" | "skill";
    target_asset_path: string;
    baseline_snapshot_no: number;
    baseline_generation_id: string;
    baseline_file_version: string;
    baseline_file_sha256: string;
    baseline_context_digest: string;
    baseline_body: string;
    set_id: string;
    set_name: string | null;
    set_version: number;
    method: EvolutionMethod;
    standard_id: string;
    standard_name: string | null;
    standard_version: number;
    provider_id: string;
    judge_provider_id: string;
    smoke_case_ids: string[];
    objective_config: EvolutionObjectiveConfig;
    source_badcase_ids: string[];
    holdout_contaminated: boolean;
    status: EvolutionTaskSummary["status"];
    current_round: number;
    max_rounds: number;
    selected_candidate_id: string | null;
    holdout_runs_count: number;
    holdout_failed_locked: boolean;
    baseline_smoke_job_id: string | null;
    baseline_validation_job_id: string | null;
    baseline_holdout_job_id: string | null;
    human_guidance: string;
    last_error: string | null;
    review_checklist_json: EvolutionReviewChecklist;
    review_note: string;
    reviewed_by_name: string | null;
    reviewed_at: string | null;
    previous_snapshot_no: number | null;
    released_snapshot_no: number | null;
    released_file_version: string | null;
    released_by_name: string | null;
    released_at: string | null;
    rollback_snapshot_no: number | null;
    rollback_reason: string | null;
    rolled_back_by_name: string | null;
    rolled_back_at: string | null;
    created_by_name: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT t.task_id, t.task_code, t.revision, t.name, t.description,
            t.target_asset_type, t.target_asset_path,
            t.baseline_snapshot_no, t.baseline_generation_id::text,
            t.baseline_file_version::text, t.baseline_file_sha256,
            t.baseline_context_digest, t.baseline_body,
            t.set_id, s.name AS set_name, t.set_version,
            t.method, t.standard_id, sv.definition->>'name' AS standard_name, t.standard_version,
            t.provider_id, t.judge_provider_id, t.smoke_case_ids, t.objective_config,
            t.source_badcase_ids, t.holdout_contaminated, t.status, t.current_round, t.max_rounds,
            t.selected_candidate_id, t.holdout_runs_count, t.holdout_failed_locked,
            t.baseline_smoke_job_id, t.baseline_validation_job_id, t.baseline_holdout_job_id,
            t.human_guidance, t.last_error, t.review_checklist_json, t.review_note,
            rvu.display_name AS reviewed_by_name,
            to_char(t.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reviewed_at,
            t.previous_snapshot_no, t.released_snapshot_no, t.released_file_version::text,
            rlu.display_name AS released_by_name,
            to_char(t.released_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS released_at,
            t.rollback_snapshot_no, t.rollback_reason,
            rbu.display_name AS rolled_back_by_name,
            to_char(t.rolled_back_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS rolled_back_at,
            cu.display_name AS created_by_name,
            to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(t.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_evolution_task t
     JOIN web.app_user cu ON cu.id = t.created_by
     LEFT JOIN web.app_user rvu ON rvu.id = t.reviewed_by
     LEFT JOIN web.app_user rlu ON rlu.id = t.released_by
     LEFT JOIN web.app_user rbu ON rbu.id = t.rolled_back_by
     LEFT JOIN web.evalops_set s ON s.set_id = t.set_id
     LEFT JOIN web.evalops_standard_version sv
       ON sv.tenant_id = t.tenant_id AND sv.workspace_id = t.workspace_id
      AND sv.standard_id = t.standard_id AND sv.version = t.standard_version
     WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.task_id = $3`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const t = rows[0];
  if (!t) reject("not_found", "受控进化任务不存在。");

  const { rows: candRows } = await db.query<{
    candidate_id: string;
    task_id: string;
    round_no: number;
    candidate_code: string;
    operation: "revise" | "skip";
    suggested_target_path: string | null;
    hypothesis: string;
    lesson_summary: string | null;
    candidate_body: string;
    content_sha256: string;
    diff_unified: string;
    guardrail_passed: boolean;
    guardrail_errors: string[];
    status: EvolutionCandidateView["status"];
    smoke_comparison_json: EvolutionComparisonResult | null;
    validation_comparison_json: EvolutionComparisonResult | null;
    holdout_comparison_json: EvolutionComparisonResult | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT candidate_id, task_id, round_no, candidate_code, operation,
            suggested_target_path, hypothesis, lesson_summary, candidate_body,
            content_sha256, diff_unified, guardrail_passed, guardrail_errors, status,
            smoke_comparison_json, validation_comparison_json, holdout_comparison_json,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_evolution_candidate
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3
     ORDER BY round_no ASC, candidate_code ASC`,
    [scope.tenantId, scope.workspaceId, taskId],
  );

  const candCodeById = new Map(candRows.map((c) => [c.candidate_id, c.candidate_code]));
  const { rows: expRows } = await db.query<{
    evo_exp_id: string;
    task_id: string;
    candidate_id: string | null;
    round_no: number;
    stage: EvolutionExperimentView["stage"];
    queue_order: number;
    status: EvolutionExperimentView["status"];
    evalops_job_id: string | null;
    evalops_report_id: string | null;
    consumed_hits: number | null;
    total_trials: number | null;
    error_message: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT evo_exp_id, task_id, candidate_id, round_no, stage, queue_order,
            status, evalops_job_id, evalops_report_id, consumed_hits, total_trials, error_message,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3
     ORDER BY queue_order ASC, created_at ASC`,
    [scope.tenantId, scope.workspaceId, taskId],
  );

  let sourceBadcases: BadcaseSummary[] = [];
  if (t.source_badcase_ids?.length) {
    const { rows: bcRows } = await db.query<{
      badcase_id: string;
      badcase_code: string;
      source_kind: BadcaseSummary["sourceKind"];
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
      failure_type: BadcaseSummary["failureType"];
      root_cause_category: BadcaseSummary["rootCauseCategory"];
      affected_asset_path: string | null;
      severity: BadcaseSummary["severity"];
      status: BadcaseSummary["status"];
      evaluability: BadcaseSummary["evaluability"];
      promoted_set_id: string | null;
      promoted_case_id: string | null;
      promoted_membership_id: string | null;
      latest_analysis_id: string | null;
      reviewed_by_name: string | null;
      reviewed_at: string | null;
      review_note: string;
      created_by_name: string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT b.badcase_id, b.badcase_code, b.source_kind, b.source_ref,
              b.source_run_id, b.source_job_id, b.source_job_item_id,
              b.source_set_id, b.source_case_id, b.title, b.question,
              b.actual_answer, b.expected_behavior, b.failure_type,
              b.root_cause_category, b.affected_asset_path, b.severity, b.status,
              b.evaluability, b.promoted_set_id, b.promoted_case_id, b.promoted_membership_id,
              b.latest_analysis_id, ru.display_name AS reviewed_by_name,
              to_char(b.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reviewed_at,
              b.review_note, cu.display_name AS created_by_name,
              to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
              to_char(b.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
       FROM web.evalops_badcase b
       JOIN web.app_user cu ON cu.id = b.created_by
       LEFT JOIN web.app_user ru ON ru.id = b.reviewed_by
       WHERE b.tenant_id=$1 AND b.workspace_id=$2 AND b.badcase_id = ANY($3::uuid[])`,
      [scope.tenantId, scope.workspaceId, t.source_badcase_ids],
    );
    sourceBadcases = bcRows.map((r) => ({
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
      latestAnalysisConfidence: null,
      latestAnalysisLowConfidence: null,
      reviewedBy: r.reviewed_by_name,
      reviewedAt: r.reviewed_at,
      reviewNote: r.review_note,
      createdBy: r.created_by_name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  const setVersionHoldoutRuns = await countSetVersionHoldoutRuns(
    db,
    scope,
    t.set_id,
    t.set_version,
  );

  // Defense-in-depth: strip any `cases` field from holdoutComparison if ever present
  const stripHoldoutCases = (
    comp: EvolutionComparisonResult | null,
  ): EvolutionComparisonResult | null => {
    if (!comp) return null;
    const { cases: _omitted, ...rest } = comp;
    void _omitted;
    return rest;
  };

  return {
    taskId: t.task_id,
    taskCode: t.task_code,
    revision: t.revision,
    name: t.name,
    description: t.description,
    targetAssetType: t.target_asset_type,
    targetAssetPath: t.target_asset_path,
    baselineSnapshotNo: t.baseline_snapshot_no,
    baselineGenerationId: Number(t.baseline_generation_id),
    baselineFileVersion: Number(t.baseline_file_version),
    baselineFileSha256: t.baseline_file_sha256,
    baselineContextDigest: t.baseline_context_digest,
    baselineBody: t.baseline_body,
    setId: t.set_id,
    setName: t.set_name ?? t.set_id.slice(0, 8),
    setVersion: t.set_version,
    method: t.method,
    standardId: t.standard_id,
    standardName: t.standard_name ?? t.standard_id.slice(0, 8),
    standardVersion: t.standard_version,
    providerId: t.provider_id,
    judgeProviderId: t.judge_provider_id,
    smokeCaseIds: t.smoke_case_ids ?? [],
    objectiveConfig: t.objective_config,
    sourceBadcaseIds: t.source_badcase_ids ?? [],
    holdoutContaminated: t.holdout_contaminated,
    status: t.status,
    currentRound: t.current_round,
    maxRounds: t.max_rounds,
    selectedCandidateId: t.selected_candidate_id,
    holdoutRunsCount: t.holdout_runs_count,
    holdoutFailedLocked: t.holdout_failed_locked,
    baselineSmokeJobId: t.baseline_smoke_job_id,
    baselineValidationJobId: t.baseline_validation_job_id,
    baselineHoldoutJobId: t.baseline_holdout_job_id,
    humanGuidance: t.human_guidance,
    lastError: t.last_error,
    reviewChecklist: t.review_checklist_json ?? {},
    reviewNote: t.review_note,
    reviewedBy: t.reviewed_by_name,
    reviewedAt: t.reviewed_at,
    previousSnapshotNo: t.previous_snapshot_no,
    releasedSnapshotNo: t.released_snapshot_no,
    releasedFileVersion: t.released_file_version ? Number(t.released_file_version) : null,
    releasedBy: t.released_by_name,
    releasedAt: t.released_at,
    rollbackSnapshotNo: t.rollback_snapshot_no,
    rollbackReason: t.rollback_reason,
    rolledBackBy: t.rolled_back_by_name,
    rolledBackAt: t.rolled_back_at,
    setVersionHoldoutRuns,
    canRelease,
    createdBy: t.created_by_name,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    candidates: candRows.map((c) => ({
      candidateId: c.candidate_id,
      taskId: c.task_id,
      roundNo: c.round_no,
      candidateCode: c.candidate_code,
      operation: c.operation,
      suggestedTargetPath: c.suggested_target_path,
      hypothesis: c.hypothesis,
      lessonSummary: c.lesson_summary,
      candidateBody: c.candidate_body,
      contentSha256: c.content_sha256,
      diffUnified: c.diff_unified,
      guardrailPassed: c.guardrail_passed,
      guardrailErrors: Array.isArray(c.guardrail_errors) ? c.guardrail_errors : [],
      status: c.status,
      smokeComparison: c.smoke_comparison_json,
      validationComparison: c.validation_comparison_json,
      holdoutComparison: stripHoldoutCases(c.holdout_comparison_json),
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    })),
    experiments: expRows.map((e) => ({
      evoExpId: e.evo_exp_id,
      taskId: e.task_id,
      candidateId: e.candidate_id,
      candidateCode: e.candidate_id ? (candCodeById.get(e.candidate_id) ?? null) : null,
      roundNo: e.round_no,
      stage: e.stage,
      queueOrder: e.queue_order,
      status: e.status,
      evalopsJobId: e.evalops_job_id,
      evalopsReportId: e.evalops_report_id,
      consumedHits: e.consumed_hits,
      totalTrials: e.total_trials,
      errorMessage: e.error_message,
      createdAt: e.created_at,
      updatedAt: e.updated_at,
    })),
    sourceBadcases,
  };
}

/**
 * Prepares inputs for Agent `evolution/generate` strictly using:
 * - source Badcase diagnostics, and
 * - Validation-only failed trials from prior rounds (ZERO Holdout leakage!).
 */
export async function prepareNextRoundInputs(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  actor: string,
  taskId: string,
  expectedRevision?: number,
) {
  const { rows } = await db.query<{
    task_id: string;
    revision: number;
    status: string;
    target_asset_path: string;
    baseline_snapshot_no: number;
    baseline_body: string;
    judge_provider_id: string;
    objective_config: EvolutionObjectiveConfig;
    source_badcase_ids: string[];
    current_round: number;
    max_rounds: number;
    holdout_runs_count: number;
    human_guidance: string;
    selected_candidate_id: string | null;
  }>(
    `SELECT task_id, revision, status, target_asset_path, baseline_snapshot_no,
            baseline_body, judge_provider_id, objective_config, source_badcase_ids,
            current_round, max_rounds, holdout_runs_count, human_guidance, selected_candidate_id
     FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3
     FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const task = rows[0];
  if (!task) reject("not_found", "受控进化任务不存在。");
  if (expectedRevision !== undefined && task.revision !== expectedRevision) {
    reject("conflict", "进化任务状态已变化，请刷新页面后重试。");
  }
  if (task.holdout_runs_count >= 1) {
    reject(
      "conflict",
      "当前任务已完成 Holdout 终检，禁止基于测试集结果继续迭代优化；请基于新假设或新验证样本另建进化任务。",
    );
  }
  if (task.current_round >= task.max_rounds) {
    reject("conflict", `已达到最大进化轮次上限（${task.max_rounds} 轮）。`);
  }
  if (!["created", "human_review", "candidate_selected", "failed"].includes(task.status)) {
    reject("conflict", `当前任务状态（${task.status}）不允许启动新一轮候选生成。`);
  }

  // Acquire exclusive CAS generation lock inside this short write TX before calling Agent LLM
  const prevStatus = task.status;
  await db.query(
    `UPDATE web.evalops_evolution_task
     SET status = 'generating', revision = revision + 1, last_error = NULL,
         updated_by = $1, updated_at = now()
     WHERE tenant_id=$2 AND workspace_id=$3 AND task_id=$4`,
    [actor, scope.tenantId, scope.workspaceId, taskId],
  );

  // Load previous candidates for dedup + working body selection
  const { rows: prevCands } = await db.query<{
    candidate_id: string;
    candidate_body: string;
    content_sha256: string;
    guardrail_passed: boolean;
    validation_comparison_json: EvolutionComparisonResult | null;
  }>(
    `SELECT candidate_id, candidate_body, content_sha256, guardrail_passed, validation_comparison_json
     FROM web.evalops_evolution_candidate
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3
     ORDER BY round_no DESC, created_at DESC`,
    [scope.tenantId, scope.workspaceId, taskId],
  );

  let workingBody = task.baseline_body;
  if (task.selected_candidate_id) {
    const sel = prevCands.find(
      (c) => c.candidate_id === task.selected_candidate_id && c.guardrail_passed,
    );
    if (sel) workingBody = sel.candidate_body;
  }

  // Collect source badcase diagnostics
  const badcaseDiagnostics: Array<{
    badcase_code: string;
    question: string;
    expected_behavior: string;
    failure_type: string | null;
    root_cause_description: string;
  }> = [];
  if (task.source_badcase_ids?.length) {
    const { rows: bcRows } = await db.query<{
      badcase_code: string;
      question: string;
      expected_behavior: string;
      failure_type: string | null;
      root_cause_description: string | null;
    }>(
      `SELECT b.badcase_code, b.question, b.expected_behavior, b.failure_type,
              la.root_cause_description
       FROM web.evalops_badcase b
       LEFT JOIN web.evalops_badcase_analysis la ON la.analysis_id = b.latest_analysis_id
       WHERE b.tenant_id=$1 AND b.workspace_id=$2
         AND b.badcase_id = ANY($3::uuid[])
         AND b.status = 'confirmed'
         AND NOT EXISTS (
           SELECT 1
           FROM web.evalops_set_release_member rm
           LEFT JOIN web.evalops_case c
             ON c.tenant_id = rm.tenant_id AND c.workspace_id = rm.workspace_id
            AND c.case_id = rm.case_id AND c.case_version = rm.case_version
           WHERE rm.tenant_id = b.tenant_id AND rm.workspace_id = b.workspace_id
             AND rm.partition = 'test'
             AND (
               rm.case_id = b.source_case_id
               OR rm.case_id = b.promoted_case_id
             )
         )
       LIMIT 12`,
      [scope.tenantId, scope.workspaceId, task.source_badcase_ids],
    );
    for (const r of bcRows) {
      badcaseDiagnostics.push({
        badcase_code: r.badcase_code,
        question: r.question.slice(0, 1000),
        expected_behavior: r.expected_behavior.slice(0, 1000),
        failure_type: r.failure_type,
        root_cause_description: (r.root_cause_description || r.expected_behavior || "").slice(
          0,
          1000,
        ),
      });
    }
  }

  // Collect ONLY Validation failed trial rationales from this task's prior Validation experiments
  // (NEVER touch baseline_holdout or candidate_holdout!)
  const { rows: valFails } = await db.query<{
    case_ref: string;
    question: string;
    score: string | null;
    rationale: string;
    gates_json: Record<string, string>;
  }>(
    `SELECT COALESCE(i.external_case_ref, i.case_id::text) AS case_ref,
            COALESCE(c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question,
            jg.score::text AS score, jg.rationale, jg.gates_json
     FROM web.evalops_evolution_experiment ee
     JOIN web.evalops_job_binding b
       ON b.tenant_id = ee.tenant_id AND b.workspace_id = ee.workspace_id
      AND b.job_id = ee.evalops_job_id AND b.partition = 'validation'
     JOIN web.evalops_job_item i
       ON i.tenant_id = ee.tenant_id AND i.workspace_id = ee.workspace_id
      AND i.job_id = ee.evalops_job_id AND i.binding_id = b.binding_id
     JOIN web.evalops_judgment jg ON jg.judgment_id = i.active_judgment_id
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     WHERE ee.tenant_id=$1 AND ee.workspace_id=$2 AND ee.task_id=$3
       AND ee.stage IN ('baseline_smoke', 'candidate_smoke', 'baseline_validation', 'candidate_validation')
       AND jg.verdict = 'failed'
     ORDER BY ee.round_no DESC, i.updated_at DESC
     LIMIT 15`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const validationFailures = valFails.map((f) => ({
    case_ref: (f.case_ref || "case").slice(0, 64),
    question: (f.question || "").slice(0, 1000),
    rationale: (f.rationale || "").slice(0, 1000),
    score: f.score !== null ? Number(f.score) : null,
    failed_gates: Object.entries(f.gates_json ?? {})
      .filter(([, v]) => v === "fail")
      .map(([k]) => k),
  }));

  const nextRound = task.current_round + 1;
  const obj = task.objective_config;
  const objectiveSummary = `主指标 ${obj.primaryMetric}，目标提升 >= ${obj.minTargetDelta}，允许退化题数 <= ${obj.maxRegressionCases}`;

  return {
    task,
    prevStatus,
    nextRound,
    generateRequest: {
      provider_id: task.judge_provider_id,
      target_asset_path: task.target_asset_path,
      baseline_snapshot_no: task.baseline_snapshot_no,
      round_no: nextRound,
      candidates_count: obj.candidatesPerRound ?? 3,
      working_body: workingBody,
      objective_summary: objectiveSummary,
      badcase_diagnostics: badcaseDiagnostics,
      validation_failures: validationFailures,
      human_guidance: task.human_guidance || "",
      existing_candidate_sha256s: prevCands.map((c) => c.content_sha256),
    },
  };
}

export async function revertFailedRoundGenerationInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  taskId: string;
  prevStatus: string;
  errorMessage: string;
}): Promise<void> {
  const { db, scope, actor, taskId, prevStatus, errorMessage } = params;
  const fallbackStatus = ["created", "human_review", "candidate_selected", "failed"].includes(
    prevStatus,
  )
    ? prevStatus
    : "human_review";
  await db.query(
    `UPDATE web.evalops_evolution_task
     SET status = $1, last_error = $2, revision = revision + 1,
         updated_by = $3, updated_at = now()
     WHERE tenant_id=$4 AND workspace_id=$5 AND task_id=$6 AND status = 'generating'`,
    [fallbackStatus, errorMessage.slice(0, 500), actor, scope.tenantId, scope.workspaceId, taskId],
  );
}

export async function commitGeneratedRoundInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  nextRound: number;
  generated: AgentEvolutionGenerateResponse;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, taskId, nextRound, generated } = params;
  const { rows: tRows } = await db.query<{
    status: string;
    current_round: number;
    baseline_smoke_job_id: string | null;
  }>(
    `SELECT status, current_round, baseline_smoke_job_id
     FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  if (!tRows[0]) reject("not_found", "受控进化任务不存在。");
  if (tRows[0].status !== "generating" || tRows[0].current_round + 1 !== nextRound) {
    reject("conflict", "进化任务生成状态已变更，请刷新页面核对最新轮次。");
  }

  const { rows: maxOrderRows } = await db.query<{ max_q: number }>(
    `SELECT COALESCE(MAX(queue_order), 0)::int AS max_q
     FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  let nextQueueOrder = (maxOrderRows[0]?.max_q ?? 0) + 1;

  const passedCandidateIds: string[] = [];
  for (const c of generated.candidates) {
    const candidateId = randomUUID();
    const status = c.guardrail_passed ? "generated" : "rejected_guardrail";
    await db.query(
      `INSERT INTO web.evalops_evolution_candidate (
         candidate_id, tenant_id, workspace_id, task_id, round_no,
         candidate_code, operation, suggested_target_path, hypothesis, lesson_summary,
         candidate_body, content_sha256, diff_unified, guardrail_passed, guardrail_errors, status
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16
       )`,
      [
        candidateId,
        scope.tenantId,
        scope.workspaceId,
        taskId,
        nextRound,
        c.candidate_code,
        c.operation,
        c.suggested_target_path ?? null,
        c.hypothesis,
        c.lesson_summary ?? generated.lesson_summary ?? null,
        c.body,
        c.content_sha256,
        c.diff_unified,
        c.guardrail_passed,
        JSON.stringify(c.guardrail_errors ?? []),
        status,
      ],
    );
    if (c.guardrail_passed && c.operation === "revise") {
      passedCandidateIds.push(candidateId);
    }
  }

  if (passedCandidateIds.length === 0) {
    const skipSuggestions = generated.candidates
      .filter((c) => c.operation === "skip" && c.suggested_target_path)
      .map((c) => c.suggested_target_path)
      .join("、");
    const msg = skipSuggestions
      ? `本轮反思建议改选同包其他资产（${skipSuggestions}），无可执行修订候选。`
      : "本轮生成的全部候选均未通过安全/语法护栏校验，请补充人工优化指引后重试。";
    await db.query(
      `UPDATE web.evalops_evolution_task
       SET current_round = $1, status = 'human_review', revision = revision + 1,
           last_error = $2, updated_by = $3, updated_at = now()
       WHERE tenant_id=$4 AND workspace_id=$5 AND task_id=$6`,
      [nextRound, msg, actor, scope.tenantId, scope.workspaceId, taskId],
    );
  } else {
    // Queue Baseline Smoke once (reused across rounds), then each passed candidate Smoke serially
    if (!tRows[0].baseline_smoke_job_id) {
      await db.query(
        `INSERT INTO web.evalops_evolution_experiment (
           evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
           round_no, stage, queue_order, status
         ) VALUES ($1,$2,$3,$4,NULL,$5,'baseline_smoke',$6,'pending')`,
        [randomUUID(), scope.tenantId, scope.workspaceId, taskId, nextRound, nextQueueOrder++],
      );
    }
    for (const cid of passedCandidateIds) {
      await db.query(
        `INSERT INTO web.evalops_evolution_experiment (
           evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
           round_no, stage, queue_order, status
         ) VALUES ($1,$2,$3,$4,$5,$6,'candidate_smoke',$7,'pending')`,
        [randomUUID(), scope.tenantId, scope.workspaceId, taskId, cid, nextRound, nextQueueOrder++],
      );
    }
    await db.query(
      `UPDATE web.evalops_evolution_task
       SET current_round = $1, status = 'evaluating', revision = revision + 1,
           last_error = NULL, updated_by = $2, updated_at = now()
       WHERE tenant_id=$3 AND workspace_id=$4 AND task_id=$5`,
      [nextRound, actor, scope.tenantId, scope.workspaceId, taskId],
    );
  }

  await auditEvalOps(db, scope, actor, "evolution.round.start", taskId, {
    roundNo: nextRound,
    generatedCount: generated.candidates.length,
    passedGuardrailCount: passedCandidateIds.length,
  });

  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

export async function returnForNextRoundInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof ReturnRoundSchema>;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, taskId, input } = params;
  const { rows } = await db.query<{
    revision: number;
    status: string;
    current_round: number;
    max_rounds: number;
    holdout_runs_count: number;
  }>(
    `SELECT revision, status, current_round, max_rounds, holdout_runs_count
     FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const t = rows[0];
  if (!t) reject("not_found", "受控进化任务不存在。");
  if (t.revision !== input.expectedRevision) reject("conflict", "任务状态已变化，请刷新。");
  if (t.holdout_runs_count >= 1) {
    reject(
      "conflict",
      "当前任务已完成 Holdout 终检，禁止基于测试集结果返回继续迭代优化；请新建进化任务。",
    );
  }
  if (t.current_round >= t.max_rounds) {
    reject("conflict", `已达到最大迭代轮次（${t.max_rounds} 轮），无法继续打回下一轮。`);
  }
  if (!["human_review", "candidate_selected", "failed"].includes(t.status)) {
    reject("conflict", "仅在人工复核或失败状态下支持填写指引并准备下一轮。");
  }

  await db.query(
    `UPDATE web.evalops_evolution_task
     SET human_guidance = $1, status = 'human_review', revision = revision + 1,
         updated_by = $2, updated_at = now()
     WHERE tenant_id=$3 AND workspace_id=$4 AND task_id=$5`,
    [input.humanGuidance, actor, scope.tenantId, scope.workspaceId, taskId],
  );

  await auditEvalOps(db, scope, actor, "evolution.round.guidance", taskId, {
    roundNo: t.current_round,
  });

  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

export async function startHoldoutInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof StartHoldoutSchema>;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, taskId, input } = params;
  const { rows } = await db.query<{
    revision: number;
    status: string;
    current_round: number;
    set_id: string;
    set_version: number;
    holdout_runs_count: number;
    holdout_contaminated: boolean;
    baseline_holdout_job_id: string | null;
  }>(
    `SELECT revision, status, current_round, set_id, set_version,
            holdout_runs_count, holdout_contaminated, baseline_holdout_job_id
     FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const t = rows[0];
  if (!t) reject("not_found", "受控进化任务不存在。");
  if (t.revision !== input.expectedRevision) reject("conflict", "任务状态已变化，请刷新。");
  if (t.holdout_runs_count >= 1) {
    reject("conflict", "每个受控进化任务仅允许运行 1 次 Holdout（test）准发布终检。");
  }
  if (!["human_review", "candidate_selected"].includes(t.status)) {
    reject("conflict", "仅在 Validation 阶段完成并进入复核后才可发起 Holdout 准发布终检。");
  }

  // Verify test partition has cases
  const { rows: testCntRows } = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM web.evalops_set_release_member
     WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4 AND partition='test'`,
    [scope.tenantId, scope.workspaceId, t.set_id, t.set_version],
  );
  if ((testCntRows[0]?.cnt ?? 0) === 0) {
    reject("conflict", "目标冻结评测集不含 Test（Holdout）题目，无法执行准发布终检。");
  }

  // Live contamination check
  const liveContaminated = await checkHoldoutContamination(db, scope, t.set_id, t.set_version);
  if (t.holdout_contaminated || liveContaminated) {
    await db.query(
      `UPDATE web.evalops_evolution_task SET holdout_contaminated = true, updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3`,
      [scope.tenantId, scope.workspaceId, taskId],
    );
    reject(
      "conflict",
      "目标评测集 Test 分区存在家族泄露或 Badcase 题目重合污染，已阻断 Holdout 终检。",
    );
  }

  // Verify selected candidate passed guardrails and completed Validation without GATE_FAILED/INVALID
  const { rows: candRows } = await db.query<{
    candidate_id: string;
    round_no: number;
    guardrail_passed: boolean;
    validation_comparison_json: EvolutionComparisonResult | null;
  }>(
    `SELECT candidate_id, round_no, guardrail_passed, validation_comparison_json
     FROM web.evalops_evolution_candidate
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND candidate_id=$4`,
    [scope.tenantId, scope.workspaceId, taskId, input.candidateId],
  );
  const cand = candRows[0];
  if (!cand || !cand.guardrail_passed) {
    reject("validation_failed", "所选候选不存在或未通过安全护栏。");
  }
  const valDec = cand.validation_comparison_json?.decision;
  if (!valDec || valDec === "GATE_FAILED" || valDec === "INVALID") {
    reject(
      "conflict",
      "仅 Validation 阶段未触发硬门禁阻断且评测有效的候选才允许进入 Holdout 准发布终检。",
    );
  }

  const { rows: maxOrderRows } = await db.query<{ max_q: number }>(
    `SELECT COALESCE(MAX(queue_order), 0)::int AS max_q
     FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  let nextQueueOrder = (maxOrderRows[0]?.max_q ?? 0) + 1;

  if (!t.baseline_holdout_job_id) {
    await db.query(
      `INSERT INTO web.evalops_evolution_experiment (
         evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
         round_no, stage, queue_order, status
       ) VALUES ($1,$2,$3,$4,NULL,$5,'baseline_holdout',$6,'pending')`,
      [
        randomUUID(),
        scope.tenantId,
        scope.workspaceId,
        taskId,
        Math.max(1, t.current_round),
        nextQueueOrder++,
      ],
    );
  }
  await db.query(
    `INSERT INTO web.evalops_evolution_experiment (
       evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
       round_no, stage, queue_order, status
     ) VALUES ($1,$2,$3,$4,$5,$6,'candidate_holdout',$7,'pending')`,
    [
      randomUUID(),
      scope.tenantId,
      scope.workspaceId,
      taskId,
      cand.candidate_id,
      cand.round_no,
      nextQueueOrder++,
    ],
  );

  await db.query(
    `UPDATE web.evalops_evolution_task
     SET selected_candidate_id = $1,
         holdout_runs_count = 1,
         status = 'holdout_evaluating',
         revision = revision + 1,
         last_error = NULL,
         updated_by = $2,
         updated_at = now()
     WHERE tenant_id=$3 AND workspace_id=$4 AND task_id=$5`,
    [cand.candidate_id, actor, scope.tenantId, scope.workspaceId, taskId],
  );
  await db.query(
    `UPDATE web.evalops_evolution_candidate
     SET status = 'selected', updated_at = now()
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND candidate_id=$4`,
    [scope.tenantId, scope.workspaceId, taskId, cand.candidate_id],
  );

  await auditEvalOps(db, scope, actor, "evolution.holdout.start", taskId, {
    candidateId: cand.candidate_id,
    setVersion: t.set_version,
  });

  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

export async function rejectCandidateInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof RejectCandidateSchema>;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, taskId, input } = params;
  const { rows } = await db.query<{ revision: number; status: string }>(
    `SELECT revision, status FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  if (!rows[0]) reject("not_found", "受控进化任务不存在。");
  if (rows[0].revision !== input.expectedRevision) reject("conflict", "任务状态已变化，请刷新。");
  if (["released", "rolled_back", "cancelled"].includes(rows[0].status)) {
    reject("conflict", "终态任务不支持驳回操作。");
  }

  if (input.candidateId) {
    await db.query(
      `UPDATE web.evalops_evolution_candidate
       SET status = 'rejected', updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND candidate_id=$4`,
      [scope.tenantId, scope.workspaceId, taskId, input.candidateId],
    );
  }
  await db.query(
    `UPDATE web.evalops_evolution_task
     SET status = 'rejected', review_note = $1, reviewed_by = $2, reviewed_at = now(),
         revision = revision + 1, updated_by = $2, updated_at = now()
     WHERE tenant_id=$3 AND workspace_id=$4 AND task_id=$5`,
    [input.reason, actor, scope.tenantId, scope.workspaceId, taskId],
  );
  await auditEvalOps(db, scope, actor, "evolution.task.reject", taskId, {
    reason: input.reason.slice(0, 120),
  });
  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

export async function cancelEvolutionTaskInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  input: z.infer<typeof CancelTaskSchema>;
}): Promise<{ detail: EvolutionTaskDetail; activeJobId: string | null }> {
  const { db, scope, actor, isPlatformAdmin, taskId, input } = params;
  const { rows } = await db.query<{ revision: number; status: string }>(
    `SELECT revision, status FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  if (!rows[0]) reject("not_found", "受控进化任务不存在。");
  if (rows[0].revision !== input.expectedRevision) reject("conflict", "任务状态已变化，请刷新。");
  if (["released", "rolled_back", "cancelled"].includes(rows[0].status)) {
    reject("conflict", "任务已处于终态，无需取消。");
  }

  const { rows: activeExps } = await db.query<{ evalops_job_id: string | null }>(
    `SELECT evalops_job_id FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND status = 'dispatched'`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  const activeJobId = activeExps[0]?.evalops_job_id ?? null;

  await db.query(
    `UPDATE web.evalops_evolution_experiment
     SET status = 'cancelled', updated_at = now()
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND status IN ('pending', 'dispatched')`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  await db.query(
    `UPDATE web.evalops_evolution_task
     SET status = 'cancelled', last_error = COALESCE(NULLIF($1, ''), '用户主动取消'),
         revision = revision + 1, updated_by = $2, updated_at = now()
     WHERE tenant_id=$3 AND workspace_id=$4 AND task_id=$5`,
    [input.reason, actor, scope.tenantId, scope.workspaceId, taskId],
  );
  await auditEvalOps(db, scope, actor, "evolution.task.cancel", taskId, {});

  const detail = await readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
  return { detail, activeJobId };
}

export async function retryFailedBaselineInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  isPlatformAdmin: boolean;
  taskId: string;
  expectedRevision: number;
}): Promise<EvolutionTaskDetail> {
  const { db, scope, actor, isPlatformAdmin, taskId, expectedRevision } = params;
  const { rows } = await db.query<{ revision: number; status: string; current_round: number }>(
    `SELECT revision, status, current_round FROM web.evalops_evolution_task
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  if (!rows[0]) reject("not_found", "受控进化任务不存在。");
  if (rows[0].revision !== expectedRevision) reject("conflict", "任务状态已变化，请刷新。");
  if (rows[0].status !== "failed") {
    reject("conflict", "仅失败状态的任务支持重跑基线评测。");
  }

  const { rows: failedBases } = await db.query<{
    evo_exp_id: string;
    stage: string;
    round_no: number;
    queue_order: number;
  }>(
    `SELECT evo_exp_id, stage, round_no, queue_order FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3
       AND stage IN ('baseline_smoke', 'baseline_validation')
       AND status IN ('failed', 'incomplete')
     ORDER BY queue_order DESC LIMIT 1`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  if (!failedBases[0]) {
    reject("conflict", "未找到可重试的 Validation 基线实验记录（Holdout 基线不提供重复重试）。");
  }

  // Keep failed experiment audit intact and insert a brand-new pending row with a fresh evo_exp_id
  // (so createEvolutionEvalJob gets a new idempotencyKey and does NOT rebind to the old failed Job!)
  const retryExpId = randomUUID();
  const { rows: minPendingRows } = await db.query<{ min_q: number | null }>(
    `SELECT MIN(queue_order)::int AS min_q FROM web.evalops_evolution_experiment
     WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND status = 'pending'`,
    [scope.tenantId, scope.workspaceId, taskId],
  );
  // Place retried baseline ahead of any waiting candidate experiments via queue_order
  const retryOrder =
    minPendingRows[0]?.min_q !== null && minPendingRows[0]?.min_q !== undefined
      ? Math.max(0, minPendingRows[0].min_q - 1)
      : failedBases[0].queue_order;
  if (minPendingRows[0]?.min_q === 0) {
    await db.query(
      `UPDATE web.evalops_evolution_experiment
       SET queue_order = queue_order + 1
       WHERE tenant_id=$1 AND workspace_id=$2 AND task_id=$3 AND status = 'pending'`,
      [scope.tenantId, scope.workspaceId, taskId],
    );
  }
  await db.query(
    `INSERT INTO web.evalops_evolution_experiment (
       evo_exp_id, tenant_id, workspace_id, task_id, candidate_id,
       round_no, stage, queue_order, status
     ) VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,'pending')`,
    [
      retryExpId,
      scope.tenantId,
      scope.workspaceId,
      taskId,
      failedBases[0].round_no,
      failedBases[0].stage,
      retryOrder,
    ],
  );
  await db.query(
    `UPDATE web.evalops_evolution_task
     SET status = 'evaluating', last_error = NULL, revision = revision + 1,
         updated_by = $1, updated_at = now()
     WHERE tenant_id=$2 AND workspace_id=$3 AND task_id=$4`,
    [actor, scope.tenantId, scope.workspaceId, taskId],
  );
  return readEvolutionTaskDetail(db, scope, taskId, isPlatformAdmin);
}

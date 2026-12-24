import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BadcaseDetail } from "../../../../contracts/evalops-evolution";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import { digest, materialDigest } from "../sets/import-validation";
import { heads } from "../sets/state";
import { auditEvalOps } from "../store";
import { readBadcaseDetail } from "./badcases";
import { normalizeQuestionHash } from "./feedback";

export const PromoteBadcaseSchema = z
  .strictObject({
    evaluability: z.enum(["evaluable", "diagnostic_only"]),
    targetSetId: z.string().uuid().optional(),
    stratum: z.string().trim().max(100).optional(),
    note: z.string().trim().max(2000).optional().default(""),
  })
  .superRefine((val, ctx) => {
    if (val.evaluability === "evaluable" && !val.targetSetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetSetId"],
        message: "可评测样本晋升必须选择目标评测集。",
      });
    }
  });

/**
 * Promotes a confirmed Badcase into a target EvalOps Set's Validation partition
 * (`partition='validation', exposure='exposed'`), OR records it as `diagnostic_only`.
 *
 * Guarantees:
 * - Acquires the exact same workspace advisory lock as `sets/commands.ts` (`evalops:import:<t>:<w>`)
 * - Rejects any Holdout (`test`) collision on case_id, family_id, or normalized question hash (409)
 * - Uses strict v3 manual `evalops_case` contract (integer `source_revision = 1`) when no existing case exists
 * - Writes `evalops_family_usage(..., purpose='exposed')` in the SAME transaction
 * - Writes append-only `evalops_dataset_proposal` traceability row and updates `evalops_badcase`
 * - Leaves Gold Standard at unconfirmed (`review_status = 'pending'`) so reviewer signs Gold v4 explicitly
 */
export async function promoteBadcaseInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  actor: string;
  badcaseId: string;
  input: z.infer<typeof PromoteBadcaseSchema>;
}): Promise<{
  badcase: BadcaseDetail;
  proposalId: string;
  targetSetId: string | null;
  targetSetVersion: number | null;
  createdCaseId: string | null;
  createdMembershipId: string | null;
  needsGoldReview: boolean;
}> {
  const { db, scope, actor, badcaseId, input } = params;

  // Match sets/commands.ts workspace lock so promotion & set publishing cannot interleave
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `evalops:import:${scope.tenantId}:${scope.workspaceId}`,
  ]);

  const { rows: bcRows } = await db.query<{
    badcase_id: string;
    badcase_code: string;
    source_kind: string;
    source_case_id: string | null;
    promoted_case_id: string | null;
    title: string;
    question: string;
    question_norm_hash: string;
    expected_behavior: string;
    status: string;
    promoted_set_id: string | null;
  }>(
    `SELECT badcase_id, badcase_code, source_kind, source_case_id, promoted_case_id,
            title, question, question_norm_hash, expected_behavior, status, promoted_set_id
     FROM web.evalops_badcase
     WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3
     FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, badcaseId],
  );
  const bc = bcRows[0];
  if (!bc) reject("not_found", "Badcase 记录不存在。");
  if (bc.status !== "confirmed") {
    reject("conflict", "仅已人工确认（confirmed）的 Badcase 允许执行评测集晋升或标记仅用于诊断。");
  }

  // Path A: Mark as diagnostic_only (no dataset write)
  if (input.evaluability === "diagnostic_only") {
    const proposalId = randomUUID();
    await db.query(
      `INSERT INTO web.evalops_dataset_proposal (
         proposal_id, tenant_id, workspace_id, badcase_id,
         evaluability, status, note, created_by
       ) VALUES ($1,$2,$3,$4,'diagnostic_only','diagnostic_only',$5,$6)`,
      [proposalId, scope.tenantId, scope.workspaceId, badcaseId, input.note, actor],
    );
    await db.query(
      `UPDATE web.evalops_badcase
       SET evaluability = 'diagnostic_only', updated_at = now()
       WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3`,
      [scope.tenantId, scope.workspaceId, badcaseId],
    );
    await auditEvalOps(db, scope, actor, "badcase.mark_diagnostic", badcaseId, { proposalId });
    return {
      badcase: await readBadcaseDetail(db, scope, badcaseId),
      proposalId,
      targetSetId: null,
      targetSetVersion: null,
      createdCaseId: null,
      createdMembershipId: null,
      needsGoldReview: false,
    };
  }

  // Path B: Promote to target EvalOps Set (Validation partition, exposed)
  const targetSetId = input.targetSetId!;
  const [setHead] = await heads({ db, scope, actor, available: new Map() }, targetSetId, true);
  if (!setHead) reject("not_found", "目标评测集不存在。");
  if (setHead.status === "frozen") {
    // Automatically open next draft version so users aren't blocked on frozen sets?
    // Per PRD/TECH_DESIGN: require a draft set or instruct user to open next draft version!
    reject(
      "conflict",
      `目标评测集「${setHead.name}」当前版本 v${setHead.version} 已冻结，请先在评测集页新建下一版草稿后再晋升。`,
    );
  }

  // Check duplicate promotion to same set
  const { rows: dupProp } = await db.query<{ proposal_id: string }>(
    `SELECT proposal_id FROM web.evalops_dataset_proposal
     WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3
       AND target_set_id=$4 AND status='promoted'`,
    [scope.tenantId, scope.workspaceId, badcaseId, targetSetId],
  );
  if (dupProp[0]) {
    reject("conflict", "该 Badcase 已晋升至目标评测集，无需重复入库。");
  }

  // Resolve case_id & real family_id BEFORE Holdout collision check so family-level check is exact
  const reusableCaseId = bc.promoted_case_id ?? bc.source_case_id;
  let caseId: string;
  let caseVersion = 1;
  let familyId: string;
  let sourceKindForMember = "manual";
  let externalId = bc.badcase_code;
  let needsNewCaseInsert = true;

  if (reusableCaseId) {
    const { rows: existingCase } = await db.query<{
      case_id: string;
      case_version: number;
      source_kind: string;
      external_id: string | null;
    }>(
      `SELECT case_id, case_version, source_kind, external_id
       FROM web.evalops_case
       WHERE tenant_id=$1 AND workspace_id=$2 AND case_id=$3
       ORDER BY case_version DESC LIMIT 1`,
      [scope.tenantId, scope.workspaceId, reusableCaseId],
    );
    if (existingCase[0]) {
      caseId = existingCase[0].case_id;
      caseVersion = existingCase[0].case_version;
      sourceKindForMember = existingCase[0].source_kind;
      externalId = existingCase[0].external_id ?? bc.badcase_code;
      needsNewCaseInsert = false;
      const { rows: famRows } = await db.query<{ family_id: string | null }>(
        `SELECT NULLIF(btrim(family_id), '') AS family_id
         FROM web.evalops_set_member
         WHERE tenant_id=$1 AND workspace_id=$2 AND case_id=$3 AND NULLIF(btrim(family_id), '') IS NOT NULL
         ORDER BY updated_at DESC LIMIT 1`,
        [scope.tenantId, scope.workspaceId, caseId],
      );
      familyId = famRows[0]?.family_id ?? caseId;
    } else {
      caseId = randomUUID();
      familyId = `bc:${bc.badcase_code}`;
    }
  } else {
    caseId = randomUUID();
    familyId = `bc:${bc.badcase_code}`;
  }

  // Check duplicate active membership in target set before inserting (avoids PG 23505)
  if (!needsNewCaseInsert) {
    const { rows: activeDup } = await db.query<{ membership_id: string }>(
      `SELECT membership_id FROM web.evalops_set_member
       WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3
         AND case_id=$4 AND removed_at IS NULL
       LIMIT 1`,
      [scope.tenantId, scope.workspaceId, targetSetId, caseId],
    );
    if (activeDup[0]) {
      reject("conflict", "该题目已在目标评测集当前活跃成员中，无需重复晋升。");
    }
  }

  // Workspace-wide Holdout protection: forbid promoting any case / family / normalized question
  // appearing in ANY frozen `test` partition in this workspace, or target draft's `test` partition.
  const normHash = normalizeQuestionHash(bc.question);
  const { rows: testRows } = await db.query<{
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
  for (const tr of testRows) {
    if (
      tr.case_id === caseId ||
      (bc.source_case_id && tr.case_id === bc.source_case_id) ||
      tr.family_key === familyId ||
      (tr.question && normalizeQuestionHash(tr.question) === normHash)
    ) {
      reject(
        "conflict",
        "该 Badcase 与工作区历史 Holdout（test）题目或母题家族重合，为防止测试集泄露已拦截晋升。",
      );
    }
  }

  // Also check current draft members already marked partition='test'
  const { rows: draftTestRows } = await db.query<{
    case_id: string;
    family_key: string;
    question: string | null;
  }>(
    `SELECT m.case_id,
            COALESCE(NULLIF(btrim(m.family_id), ''), m.case_id::text) AS family_key,
            COALESCE(m.visible_input->>'question', '') AS question
     FROM web.evalops_set_member m
     WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.set_id=$3
       AND m.removed_at IS NULL AND m.partition='test'`,
    [scope.tenantId, scope.workspaceId, targetSetId],
  );
  for (const dr of draftTestRows) {
    if (
      dr.case_id === caseId ||
      (bc.source_case_id && dr.case_id === bc.source_case_id) ||
      dr.family_key === familyId ||
      (dr.question && normalizeQuestionHash(dr.question) === normHash)
    ) {
      reject(
        "conflict",
        "该 Badcase 与目标评测集草稿中的 Test（Holdout）题目或母题家族重合，已拦截晋升。",
      );
    }
  }

  // Insert strict v3 manual evalops_case if not reusing existing case
  if (needsNewCaseInsert) {
    const namespace = "evolution-badcase";
    const sourceRevision = 1; // Strict integer > 0 required by evalops_case_source CHECK
    const visibleInput = { question: bc.question, history: [] };
    const sourceDigest = createHash("sha256")
      .update(
        JSON.stringify({
          namespace,
          external_id: bc.badcase_code,
          source_revision: sourceRevision,
          visible_input: visibleInput,
        }),
      )
      .digest("hex");

    const payload = {
      schema_version: 3,
      dictionary_version: 2,
      tenant_id: scope.tenantId,
      workspace_id: scope.workspaceId,
      case_id: caseId,
      case_version: caseVersion,
      state: "candidate",
      gold: null,
      origin: "manual",
      source_ref: {
        kind: "manual",
        namespace,
        external_id: bc.badcase_code,
        source_revision: sourceRevision,
        digest: sourceDigest,
      },
      visible_input: visibleInput,
      features: {
        difficulty: "L2",
      },
      missing: {},
      provenance: {
        material_refs: [],
        badcase_id: bc.badcase_id,
        badcase_code: bc.badcase_code,
        note: input.note || bc.expected_behavior.slice(0, 400),
      },
    };

    await db.query(
      `INSERT INTO web.evalops_case (
         tenant_id, workspace_id, source_kind, task_id,
         namespace, external_id, source_revision, source_digest,
         case_id, case_version, created_at, payload
       ) VALUES ($1,$2,'manual',NULL,$3,$4,$5,$6,$7,$8,now(),$9::jsonb)`,
      [
        scope.tenantId,
        scope.workspaceId,
        namespace,
        bc.badcase_code,
        sourceRevision,
        sourceDigest,
        caseId,
        caseVersion,
        JSON.stringify(payload),
      ],
    );
  }

  // Insert set member strictly into Validation partition with exposure='exposed'
  const membershipId = randomUUID();
  const visibleInput = { question: bc.question, history: [] as unknown[] };
  const environment = {};
  const script: unknown[] = [];
  const labels = {};
  const matDigest = materialDigest(
    {
      membership_id: membershipId,
      case_id: caseId,
      case_version: caseVersion,
      visible_input: visibleInput,
      environment,
      script,
      labels,
    },
    setHead.invocation,
    digest([]),
  );

  await db.query(
    `INSERT INTO web.evalops_set_member (
       tenant_id, workspace_id, set_id, membership_id, case_id, case_version,
       added_by, updated_by, added_in_version,
       family_id, family_status, partition, exposure, exposure_ref,
       visible_input, environment, script, labels, material_digest,
       stratum, topic_ref, origin, failure_ref
     ) VALUES (
       $1,$2,$3,$4,$5,$6,
       $7,$7,$8,
       $9,'verified','validation','exposed',$10,
       $11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15,
       $16,$17,$18,$19
     )`,
    [
      scope.tenantId,
      scope.workspaceId,
      targetSetId,
      membershipId,
      caseId,
      caseVersion,
      actor,
      setHead.version,
      familyId,
      `badcase:${bc.badcase_code}`,
      JSON.stringify(visibleInput),
      JSON.stringify(environment),
      JSON.stringify(script),
      JSON.stringify(labels),
      matDigest,
      input.stratum ?? null,
      externalId,
      sourceKindForMember,
      bc.badcase_code,
    ],
  );

  // Write evalops_family_usage(purpose='exposed') in the SAME transaction (prevents future test leakage!)
  await db.query(
    `INSERT INTO web.evalops_family_usage (
       tenant_id, workspace_id, set_id, membership_id, family_id, purpose
     ) VALUES ($1,$2,$3,$4,$5,'exposed')
     ON CONFLICT (tenant_id, workspace_id, membership_id, purpose) DO NOTHING`,
    [scope.tenantId, scope.workspaceId, targetSetId, membershipId, familyId],
  );

  // Bump set revision & record set_change for audit/consistency
  const nextRevision = setHead.revision + 1;
  await db.query(
    `UPDATE web.evalops_set SET revision = $1, updated_by = $2, updated_at = now()
     WHERE tenant_id=$3 AND workspace_id=$4 AND set_id=$5`,
    [nextRevision, actor, scope.tenantId, scope.workspaceId, targetSetId],
  );
  const changeReqId = randomUUID();
  await db.query(
    `INSERT INTO web.evalops_set_change (
       tenant_id, workspace_id, actor_id, request_id, request_digest,
       set_id, version, revision, action, affected_ids, receipt
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'add',$9::text[],$10::jsonb)`,
    [
      scope.tenantId,
      scope.workspaceId,
      actor,
      changeReqId,
      digest({ action: "badcase_promote", badcaseId, targetSetId, membershipId }),
      targetSetId,
      setHead.version,
      nextRevision,
      [membershipId],
      JSON.stringify({ setId: targetSetId, version: setHead.version, revision: nextRevision }),
    ],
  );

  // Record append-only proposal & update badcase pointers
  const proposalId = randomUUID();
  await db.query(
    `INSERT INTO web.evalops_dataset_proposal (
       proposal_id, tenant_id, workspace_id, badcase_id,
       evaluability, target_set_id, target_set_version,
       created_case_id, created_membership_id, status, note, created_by
     ) VALUES ($1,$2,$3,$4,'evaluable',$5,$6,$7,$8,'promoted',$9,$10)`,
    [
      proposalId,
      scope.tenantId,
      scope.workspaceId,
      badcaseId,
      targetSetId,
      setHead.version,
      caseId,
      membershipId,
      input.note,
      actor,
    ],
  );
  await db.query(
    `UPDATE web.evalops_badcase
     SET evaluability = 'evaluable',
         promoted_set_id = $1,
         promoted_case_id = $2,
         promoted_membership_id = $3,
         updated_at = now()
     WHERE tenant_id=$4 AND workspace_id=$5 AND badcase_id=$6`,
    [targetSetId, caseId, membershipId, scope.tenantId, scope.workspaceId, badcaseId],
  );

  await auditEvalOps(db, scope, actor, "badcase.promote", badcaseId, {
    proposalId,
    targetSetId,
    targetSetVersion: setHead.version,
    createdCaseId: caseId,
    createdMembershipId: membershipId,
  });

  return {
    badcase: await readBadcaseDetail(db, scope, badcaseId),
    proposalId,
    targetSetId,
    targetSetVersion: setHead.version,
    createdCaseId: caseId,
    createdMembershipId: membershipId,
    needsGoldReview: true,
  };
}

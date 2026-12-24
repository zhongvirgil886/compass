import { canRunStandard } from "../../../../contracts/evalops-experiment-policy";

import { readStandards } from "../standards/store";
import { verifyPublication } from "../standards/dependencies";
import { reject } from "../../../platform/errors";
import type { SetCommand, SetResult } from "../../../../contracts/evalops-sets";
import { normalizeSetPlan } from "../../../../contracts/evalops-sets";
import {
  basis,
  requiresSpecialist,
  visible,
  viewMember,
  type Context,
  type Head,
  type Member,
} from "./state";
import { digest, plannedInput } from "./import-validation";
import { checkExpected, draft, revision } from "./gold";
import { splitForPublish, type SplitHistoryContext } from "./split";

async function loadSplitHistoryContext(ctx: Context, h: Head): Promise<SplitHistoryContext> {
  const { db, scope } = ctx;
  const { tenantId: t, workspaceId: w } = scope;
  const historicalTestFamilies = new Set<string>();
  const historicalValidationFamilies = new Set<string>();
  const workspaceTunedOrExposedFamilies = new Set<string>();

  if (h.version > 1) {
    const histRes = await db.query<{ family_key: string; partition: string }>(
      `SELECT DISTINCT COALESCE(NULLIF(btrim(m.family_id), ''), rm.case_id::text) AS family_key,
              rm.partition
       FROM web.evalops_set_release_member rm
       LEFT JOIN web.evalops_set_member m
         ON m.tenant_id = rm.tenant_id
        AND m.workspace_id = rm.workspace_id
        AND m.membership_id = rm.membership_id
       WHERE rm.tenant_id = $1
         AND rm.workspace_id = $2
         AND rm.set_id = $3
         AND rm.version < $4`,
      [t, w, h.set_id, h.version],
    );
    for (const r of histRes.rows) {
      if (r.partition === "test") historicalTestFamilies.add(r.family_key);
      else if (r.partition === "validation") historicalValidationFamilies.add(r.family_key);
    }
  }

  const usageRes = await db.query<{ family_id: string }>(
    `SELECT DISTINCT family_id
     FROM web.evalops_family_usage
     WHERE tenant_id = $1
       AND workspace_id = $2
       AND purpose IN ('tuning', 'exposed')`,
    [t, w],
  );
  for (const r of usageRes.rows) {
    if (r.family_id) workspaceTunedOrExposedFamilies.add(r.family_id);
  }

  return {
    historicalTestFamilies,
    historicalValidationFamilies,
    workspaceTunedOrExposedFamilies,
  };
}

export async function publish(
  ctx: Context,
  h: Head,
  rows: Member[],
  command: SetCommand,
): Promise<SetResult> {
  const { db, scope, actor } = ctx;
  const blockers: string[] = [];
  const plan = normalizeSetPlan(h.plan);
  const splitHistory = await loadSplitHistoryContext(ctx, h);
  const assigned = splitForPublish(h, rows, splitHistory);

  if (rows.length === 0) blockers.push("至少需要一名成员。");
  if (rows.length < plan.min_cases)
    blockers.push(`当前有 ${rows.length} 条样本，达到 ${plan.min_cases} 条后才能发布。`);
  for (const m of assigned) {
    if (!visible(ctx, m)) reject("forbidden");

    const id = m.external_id ?? m.case_id;
    if (h.plan && Array.isArray(h.plan.strata)) {
      const checked = plannedInput(h, m);
      const status = viewMember(h, m).readiness;
      if (status?.reason) blockers.push(id + " " + status.reason);
      if (checked.reason) blockers.push(id + " " + checked.reason);
      else if (checked.answerType !== (m.answer_type ?? undefined))
        blockers.push(id + " 回答类型与主分层不符，请重新增补。");
    }
    if (
      !m.confirmed_review_id ||
      !m.current_revision ||
      !m.basis_digest ||
      m.review_status !== "confirmed"
    )
      blockers.push(id + " 尚未确认金标准");
    else {
      const current = basis(ctx, m, h) === m.material_digest && (await revision(ctx, m));
      if (!current) blockers.push(id + " 材料或金标准已变化，请重新确认");
      else {
        if (current.expected_schema_version !== 4)
          blockers.push(id + " 金标准必须迁移到 v4 后才能发布");
        else checkExpected(m, h, draft(current));
        if (requiresSpecialist(h, m) && (m.specialty !== h.invocation.method || !m.roster_revision))
          blockers.push(id + " 需要有专项权限的人员确认金标准");
      }
    }
  }
  const { tenantId: t, workspaceId: w } = scope;
  let standard;
  if (command.standardId !== undefined || command.standardVersion !== undefined) {
    if (!command.standardId || !command.standardVersion)
      reject("validation_failed", "请选择完整的标准版本。");
    const { rows } = await db.query(
      "SELECT 1 FROM web.evalops_standard_version WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4 AND status='published' AND retired_at IS NULL FOR SHARE",
      [t, w, command.standardId, command.standardVersion],
    );
    if (!rows.length) reject("conflict", "标准已停用或尚未发布。");
    const {
      versions: [v],
    } = await readStandards(ctx, {
      standardId: command.standardId,
      version: command.standardVersion,
    });
    if (!canRunStandard(v.definition, h.invocation.method, h.invocation.version))
      reject("validation_failed", "标准与当前评测对象不匹配。");
    standard = {
      standardId: v.standardId,
      version: v.version,
      name: v.definition.name,
      dependencies: await verifyPublication(ctx, v),
    };
  }
  const manifest = {
    schema_version: 1,
    tenant_id: t,
    workspace_id: w,
    set_id: h.set_id,
    version: h.version,
    revision: h.revision,
    status: "frozen",
    name: h.name,
    description: h.description,
    purposes: h.purposes,
    sampling_goal: h.sampling_goal,
    tags: h.tags,
    created_by: h.created_by,
    created_at: h.created_at,
    members: assigned.map(({ case_id, case_version, partition, added_by, added_at }) => ({
      case_id,
      case_version,
      partition,
      added_by,
      added_at,
    })),
  };
  // Materialize only the claims needed for the historical view. Run answers and traces stay outside the release.
  const companion = {
    ...(standard ? { standard } : {}),
    head: { ...h, status: "frozen" },
    rows: assigned.map((m) => ({
      ...m,
      effective_features: viewMember(h, m).features,
      feature_projection_version: 1,
      payload: {
        features: m.payload.features,
        dictionary_version: m.payload.dictionary_version,
        visible_input: m.visible_input,
        ...("provenance" in m.payload ? { provenance: m.payload.provenance } : {}),
        ...("source_ref" in m.payload ? { source_ref: m.payload.source_ref } : {}),
      },
    })),
  };
  const content = digest({ manifest, companion });
  const result = {
    setId: h.set_id,
    version: h.version,
    revision: h.revision,
    digest: content,
    blockers,
  };
  if (command.action === "preflight") return result;
  if (blockers.length || command.digest !== content)
    reject("conflict", blockers[0] ?? "预检已过期，请重新预检。");
  for (const m of assigned)
    await db.query(
      "UPDATE web.evalops_set_member SET partition=$1,updated_by=$2,updated_at=now() WHERE tenant_id=$3 AND workspace_id=$4 AND set_id=$5 AND membership_id=$6",
      [m.partition, actor, scope.tenantId, scope.workspaceId, h.set_id, m.membership_id],
    );
  await db.query(
    `INSERT INTO web.evalops_set_release(tenant_id,workspace_id,set_id,version,revision,manifest,companion,content_digest,published_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [t, w, h.set_id, h.version, h.revision, manifest, companion, content, actor],
  );
  for (const m of assigned)
    await db.query(
      `INSERT INTO web.evalops_set_release_member(tenant_id,workspace_id,set_id,version,case_id,case_version,membership_id,partition,gold_id,expectation_revision,review_id,basis_digest)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        t,
        w,
        h.set_id,
        h.version,
        m.case_id,
        m.case_version,
        m.membership_id,
        m.partition,
        m.gold_id,
        m.current_revision,
        m.confirmed_review_id,
        m.basis_digest,
      ],
    );
  await db.query(
    `INSERT INTO web.evalops_family_usage(tenant_id,workspace_id,set_id,membership_id,family_id,purpose)
     SELECT tenant_id,workspace_id,set_id,membership_id,coalesce(family_id,case_id::text),partition
     FROM web.evalops_set_member WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND removed_at IS NULL ON CONFLICT DO NOTHING`,
    [t, w, h.set_id],
  );
  await db.query(
    "UPDATE web.evalops_set SET status='frozen',updated_by=$1,updated_at=now() WHERE set_id=$2",
    [actor, h.set_id],
  );
  return result;
}

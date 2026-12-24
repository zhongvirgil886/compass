import { canRunStandard } from "../../../../contracts/evalops-experiment-policy";
import { randomUUID } from "node:crypto";
import type {
  EvalBindingDraft,
  EvalExperiment,
  EvalExperimentDraft,
  EvalExecutionOptions,
  EvalPreflightInput,
} from "../../../../contracts/evalops-execution";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";
import { requirements } from "../../../../contracts/evalops-policy";
import { reject } from "../../../platform/errors";
import { auditEvalOps } from "../store";
import { digest } from "../sets/import-validation";
import { visible, type Context, type Head, type Member, type FrozenStandard } from "../sets/state";
import { publicationDigests } from "../standards/dependencies";
import { readStandards } from "../standards/store";

// Companion and member data remain on the server. Never list held-out question identifiers.
export async function listExperimentSets(
  ctx: Context,
  availableStandards: EvalExecutionOptions["standards"],
): Promise<EvalExecutionOptions["sets"]> {
  const { rows } = await ctx.db.query<{
    set_id: string;
    version: number;
    name: string;
    invocation: Head["invocation"];
    standard: FrozenStandard | null;
    members: Member[] | null;
    v4: boolean;
  }>(
    `
 SELECT r.set_id,r.version,r.manifest->>'name' AS name,r.companion#>'{head,invocation}' AS invocation,
   r.companion->'standard' AS standard,r.companion->'rows' AS members,
   r.bundle_schema_version=1 AND NOT EXISTS (
    SELECT 1 FROM web.evalops_set_release_member l
    LEFT JOIN web.evalops_gold_revision g USING (tenant_id,workspace_id,set_id,gold_id,expectation_revision)
    WHERE l.tenant_id=r.tenant_id AND l.workspace_id=r.workspace_id AND l.set_id=r.set_id AND l.version=r.version
      AND g.expected_schema_version IS DISTINCT FROM 4
   ) AS v4
 FROM web.evalops_set_release r WHERE r.tenant_id=$1 AND r.workspace_id=$2
 UNION ALL SELECT set_id,version,name,invocation,NULL,NULL,false FROM web.evalops_set
 WHERE tenant_id=$1 AND workspace_id=$2 AND status='draft'
 ORDER BY name,version DESC`,
    [ctx.scope.tenantId, ctx.scope.workspaceId],
  );
  return rows.map((row) => {
    const { standard, invocation, members } = row;
    const st = availableStandards.find(
      (s) => s.standardId === standard?.standardId && s.version === standard.version,
    );
    const unavailableReason = !members
      ? "编辑中，请完成金标准确认并发布。"
      : !row.v4
        ? "请按当前金标准协议重新发布。"
        : !standard
          ? "缺少配套标准，请绑定标准后发布新版本。"
          : !st ||
              !canRunStandard(st.definition, invocation.method, invocation.version) ||
              digest(publicationDigests(st.definition)) !== digest(standard.dependencies)
            ? "配套标准已失效，请核对标准和判分依赖后发布新版本。"
            : undefined;
    const validation = members?.filter((m) => m.partition === "validation") ?? [];
    return {
      setId: row.set_id,
      version: row.version,
      name: row.name,
      method: invocation.method as StandardMethod,
      profile: invocation.profile,
      methodVersion: invocation.version,
      validation: validation.length,
      test: members?.filter((m) => m.partition === "test").length ?? 0,
      defaultStandard: standard
        ? { standardId: standard.standardId, version: standard.version }
        : null,
      unavailableReason,
      cases: unavailableReason
        ? []
        : validation
            .filter((m) => visible(ctx, m))
            .map((m) => ({
              caseId: m.case_id,
              externalId: m.external_id ?? m.case_id,
              partition: "validation" as const,
            })),
    };
  });
}

// Preflight also verifies the full release digest and the publication audit record.
export async function assertReleaseBinding(ctx: Context, b: EvalBindingDraft): Promise<void> {
  const {
    rows: [row],
  } = await ctx.db.query<{ standard: FrozenStandard | null; method: StandardMethod }>(
    `
 SELECT companion->'standard' AS standard,companion#>>'{head,invocation,method}' AS method
 FROM web.evalops_set_release WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4 AND bundle_schema_version=1`,
    [ctx.scope.tenantId, ctx.scope.workspaceId, b.setId, b.setVersion],
  );
  const ref = row?.standard;
  if (!ref || ref.standardId !== b.standardId || ref.version !== b.standardVersion)
    reject("validation_failed", "请使用评测集发布时锁定的配套标准。");
  const {
    versions: [std],
  } = await readStandards(ctx, { standardId: b.standardId, version: b.standardVersion });
  if (
    std.status !== "published" ||
    std.retiredAt ||
    std.definition.schema_version !== 4 ||
    !ref.dependencies ||
    digest(publicationDigests(std.definition)) !== digest(ref.dependencies)
  )
    reject("conflict", "配套评估标准已失效，请重新发布评测集。");
  if (b.judgeMode && b.judgeMode !== requirements(std.definition, row.method).mode)
    reject("validation_failed", "判分方式须与发布版一致。");
}

const experimentFields = `experiment_id AS "experimentId",revision,name,description,input,
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`;

export async function listExperiments({ db, scope }: Pick<Context, "db" | "scope">) {
  const { rows } = await db.query<EvalExperiment>(
    `
  WITH visible AS (SELECT ${experimentFields} FROM web.evalops_experiment WHERE tenant_id=$1 AND workspace_id=$2)
  SELECT e.*,r.manifest->>'name' AS "setName",r.companion#>>'{standard,name}' AS "standardName",
    report.report_id AS "latestReportId"
  FROM visible e LEFT JOIN web.evalops_set_release r
   ON r.tenant_id=$1 AND r.workspace_id=$2 AND r.set_id::text=e.input#>>'{bindings,0,setId}'
   AND r.version::text=e.input#>>'{bindings,0,setVersion}'
  LEFT JOIN LATERAL (
    SELECT j.job_id FROM web.evalops_job j
    WHERE j.tenant_id=$1 AND j.workspace_id=$2
      AND j.target_config->>'experimentId'=e."experimentId"::text
      AND j.target_config->>'experimentRevision'=e.revision::text
    ORDER BY j.created_at DESC,j.job_id DESC LIMIT 1
  ) latest ON true
  LEFT JOIN web.evalops_report report
    ON report.job_id=latest.job_id AND report.tenant_id=$1 AND report.workspace_id=$2
  ORDER BY e."updatedAt" DESC,e."experimentId"`,
    [scope.tenantId, scope.workspaceId],
  );
  return { items: rows };
}

export async function saveExperiment(
  { db, scope, actor }: Context,
  draft: EvalExperimentDraft,
): Promise<EvalExperiment> {
  const {
    experimentId,
    expectedRevision,
    name,
    description = "",
    bindings,
    targetA,
    judgeProviderId,
    budget,
  } = draft;
  if (Boolean(experimentId) !== (expectedRevision !== undefined))
    reject("validation_failed", "保存实验需要同时提供实验编号和修订号。");
  const input: EvalPreflightInput = {
    mode: "single",
    bindings,
    targetA,
    targetB: null,
    judgeProviderId: judgeProviderId ?? null,
    budget,
  };
  const key = [scope.tenantId, scope.workspaceId, experimentId ?? randomUUID()];
  if (experimentId) {
    const {
      rows: [prior],
    } = await db.query<EvalExperiment>(
      `SELECT ${experimentFields} FROM web.evalops_experiment
      WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3 FOR UPDATE`,
      key,
    );
    if (!prior) reject("not_found");
    if (prior.revision !== expectedRevision) reject("conflict", "实验已更新，请重新加载后再保存。");
    if (
      prior.name === name &&
      prior.description === description &&
      digest(prior.input) === digest(input)
    )
      return prior;
  }
  const statement = experimentId
    ? `UPDATE web.evalops_experiment SET name=$4,description=$5,input=$6,updated_by=$7,updated_at=clock_timestamp(),revision=revision+1
    WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3`
    : `INSERT INTO web.evalops_experiment(tenant_id,workspace_id,experiment_id,name,description,input,created_by,updated_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$7)`;
  const {
    rows: [saved],
  } = await db.query<EvalExperiment>(statement + " RETURNING " + experimentFields, [
    ...key,
    name,
    description,
    JSON.stringify(input),
    actor,
  ]);
  await auditEvalOps(db, scope, actor, "experiments.save", saved.experimentId, {
    revision: saved.revision,
  });
  return saved;
}

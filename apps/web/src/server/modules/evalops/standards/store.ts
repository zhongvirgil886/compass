import type {
  StandardQuery,
  StandardResponse,
  StandardVersion,
} from "../../../../contracts/evalops-standards";
import { reject } from "../../../platform/errors";
import type { Context } from "../sets/state";

export async function readStandards(
  { db, scope }: Context,
  q: StandardQuery = {},
): Promise<StandardResponse> {
  if (q.version !== undefined && !q.standardId) reject("validation_failed", "请指定标准 ID。");
  // 筛选命中同一版本时展示整条修订历史，按版读取只返回指定版本。
  const result = await db.query<StandardVersion>(
    `WITH matches AS (
      SELECT standard_id, max(coalesce(retired_at,updated_at)) AS last_change
      FROM web.evalops_standard_version
      WHERE tenant_id=$1 AND workspace_id=$2
        AND ($3::uuid IS NULL OR standard_id=$3)
        AND ($4::integer IS NULL OR version=$4)
        AND ($5::text IS NULL OR strpos(lower(concat_ws(' ',definition->>'name',definition->>'description',standard_id)),lower($5))>0)
        AND ($6::text IS NULL OR definition->>'method'=$6 OR (definition->'applicable_methods') ? $6)
        AND ($7::text IS NULL OR (CASE WHEN retired_at IS NOT NULL THEN 'retired' ELSE status END)=$7)
        AND ($8::text IS NULL OR definition->>'grader'=$8)
        AND ($9::text IS NULL OR definition->>'baseline'=$9)
      GROUP BY standard_id
    )
    SELECT s.standard_id AS "standardId",s.version,s.base_version AS "baseVersion",s.revision,s.status,s.definition,
      creator.display_name AS "createdBy",editor.display_name AS "updatedBy",
      to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      to_char(s.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
      to_char(s.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "publishedAt",
      to_char(s.retired_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "retiredAt",
      retiree.display_name AS "retiredBy",s.retired_reason AS "retirementReason"
    FROM matches m
    JOIN web.evalops_standard_version s ON s.standard_id=m.standard_id AND s.tenant_id=$1 AND s.workspace_id=$2
    JOIN web.app_user creator ON creator.id=s.created_by
    JOIN web.app_user editor ON editor.id=s.updated_by
    LEFT JOIN web.audit_event e ON s.retired_at IS NOT NULL AND e.tenant_id=s.tenant_id AND e.workspace_id=s.workspace_id
      AND e.target_id=s.standard_id AND e.action='evalops.standards.retire' AND e.outcome='success'
      AND e.safe_summary->>'version'=s.version::text AND e.safe_summary->>'revision'=s.revision::text
    LEFT JOIN web.app_user retiree ON retiree.id=e.actor_user_id
    WHERE $4::integer IS NULL OR s.version=$4
    ORDER BY m.last_change DESC,s.standard_id,s.version DESC`,
    [
      scope.tenantId,
      scope.workspaceId,
      q.standardId,
      q.version,
      q.q?.trim(),
      q.method,
      q.status,
      q.grader,
      q.baseline,
    ],
  );
  if (q.standardId && !result.rows.length) reject("not_found");
  return { versions: result.rows };
}

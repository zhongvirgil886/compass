import type {
  BindingPreview,
  FrozenSet,
  Partition,
  PreviewOptions,
} from "../../../../contracts/evalops-preview";
import { readiness } from "../../../../contracts/evalops-targets";
import {
  observationNames,
  type Observation,
  requirements,
  inputProblems,
  judgeNames,
  canBind,
  compatible,
  supportedInvocations,
} from "../../../../contracts/evalops-policy";
import { ApplicationError, reject } from "../../../platform/errors";
import { checkExpected, draft, revision } from "../sets/gold";
import { plannedInput } from "../sets/import-validation";
import { heads, refs, snapshots, visible, type Context } from "../sets/state";
import { verifyPublication } from "./dependencies";
import { readStandards } from "./store";

export type Selection = { standardId: string; version: number } & Partial<{
  setId: string;
  setVersion: number;
  partition: Partition;
  repeat: number;
}>;

// Only project frozen counts and the minimum scoring protocol for each partition.
export async function options(ctx: Context): Promise<PreviewOptions> {
  const { tenantId, workspaceId } = ctx.scope;
  const { rows: sets } = await ctx.db.query<FrozenSet>(
    `
 SELECT s.set_id AS "setId", s.version, s.manifest->>'name' AS name,
   s.companion#>>'{head,invocation,method}' AS method,
   s.companion#>>'{head,invocation,profile}' AS profile,
   (s.companion#>>'{head,invocation,version}')::int AS "methodVersion",
   count(*) FILTER(WHERE m.partition='validation')::int AS validation,
   count(*) FILTER(WHERE m.partition='test')::int AS test,
   coalesce(array_agg(DISTINCT m.partition ORDER BY m.partition), '{}') AS "requiresV4"
 FROM web.evalops_set_release s
 JOIN web.evalops_set_release_member m USING (tenant_id,workspace_id,set_id,version)
 JOIN web.evalops_gold_revision g USING (tenant_id,workspace_id,set_id,gold_id,expectation_revision)
 WHERE s.tenant_id=$1 AND s.workspace_id=$2 AND s.bundle_schema_version=1
    AND s.companion#>>'{head,invocation,method}' = ANY($3::text[])
   AND g.expected_schema_version = 4
 GROUP BY s.set_id,s.version,s.companion#>>'{head,invocation,profile}' ORDER BY s.published_at DESC,s.set_id`,
    [tenantId, workspaceId, Object.keys(supportedInvocations)],
  );
  const response: PreviewOptions = { sets, standards: [], unavailable: 0 };
  const { versions } = await readStandards(ctx, { status: "published" });
  for (const v of versions) {
    if (v.status !== "published" || v.retiredAt) continue;
    try {
      if (v.definition.schema_version !== 4) {
        response.unavailable++;
        continue;
      }
      await verifyPublication(ctx, v);
      response.standards.push({
        standardId: v.standardId,
        version: v.version,
        definition: v.definition,
      });
    } catch (e) {
      if (!(e instanceof ApplicationError) || !["validation_failed", "conflict"].includes(e.code))
        throw e;
      response.unavailable++;
    }
  }
  return response;
}

export async function resolve(ctx: Context, q: Selection): Promise<BindingPreview> {
  const { standardId, version, setId, setVersion, partition, repeat = 1 } = q;
  const {
    versions: [v],
  } = await readStandards(ctx, { standardId, version });
  if (!v) reject("not_found");
  if (v.status !== "published" || v.retiredAt)
    reject("conflict", "无法使用指定版本，请重新选择已发布的标准。");
  const digests = await verifyPublication(ctx, v);
  const result: BindingPreview = { standardId, version, definition: v.definition, digests };
  if (!setId && !setVersion && !partition && !q.repeat) return result;
  if (!setId || !setVersion || !partition)
    reject("validation_failed", "请选择冻结版本及非空分组。");
  const [head] = await heads(ctx, setId);
  if (!head) reject("not_found");
  const frozen = await snapshots(ctx, head, setVersion, partition);
  const { invocation } = frozen.head;
  if (!canBind(v.definition, invocation.method, invocation.version))
    reject("validation_failed", "评测集无法提供该标准所需的评分输入，请更换版本或标准。");
  const members = frozen.rows.filter((m) => m.partition === partition);
  if (!members.length) reject("validation_failed", "该分组没有样本。");
  const method = invocation.method;
  const required = requirements(v.definition, method);
  const observations = new Set<Observation>(required.observations);
  const versions = new Set<number>();
  const blockers = new Map<string, number>();
  // Always evaluate the complete selected group.
  try {
    for (const m of members) {
      if (!visible(ctx, m)) reject("conflict", "样本授权或依赖已变化，请重新复核。");
      const gold = await revision(ctx, m);
      const input = plannedInput(frozen.head, m);
      if (
        !gold ||
        gold.expected_schema_version !== 4 ||
        !compatible(invocation, gold, v.definition) ||
        input.reason ||
        input.answerType !== (m.answer_type ?? undefined) ||
        m.review_status !== "confirmed"
      )
        reject("validation_failed");
      versions.add(gold.expected_schema_version);
      const issues = inputProblems(v.definition, method, gold.expected, m.environment);
      const replay = readiness(
        method,
        m.source_kind,
        m.visible_input.history.length,
        m.environment,
      );
      if (replay.reason) issues.push(replay.reason);
      for (const key of requirements(v.definition, method, gold.expected).observations)
        observations.add(key);
      for (const reason of issues) blockers.set(reason, (blockers.get(reason) ?? 0) + 1);
      checkExpected(m, frozen.head, draft(gold));
      checkConditions(gold.expected, [...refs(m, m.environment), ...gold.evidence_refs]);
    }
  } catch (error) {
    if (!(error instanceof ApplicationError) || error.code === "unavailable") throw error;
    reject("conflict", "所选分组的授权、签认或评分材料已变化，请重新复核。");
  }
  result.binding = {
    setId,
    setVersion,
    setDigest: frozen.contentDigest,
    method: invocation.method,
    ...(invocation.profile ? { profile: invocation.profile } : {}),
    methodVersion: invocation.version,
    expectedSchemaVersion: Math.max(...versions),
    expectedVersions: [...versions].sort(),
    observations: [...observations].map((k) => observationNames[k]),
    judge: judgeNames[required.mode],
    blockers: [...blockers].map(([reason, count]) => count + " 条样本 · " + reason),
    partition,
    count: members.length,
    repeat,
    trials: members.length * repeat,
  };
  return result;
}

// Only compare identical declared conditions. Free-form semantic equivalence is reviewed separately.
export function checkConditions(expected: Record<string, unknown>, verifiedRefs: string[]) {
  for (const item of (expected.forbidden ?? []) as { forbidden_content_ref?: string }[]) {
    if (item.forbidden_content_ref && !verifiedRefs.includes(item.forbidden_content_ref))
      reject("validation_failed");
  }
  type Checkpoint = { when: string; until: string; requires: string[]; forbids: string[] };
  const windows = new Map<string, { required: Set<string>; forbidden: Set<string> }>();
  for (const rule of (expected.checkpoints ?? []) as Checkpoint[]) {
    const key = JSON.stringify([rule.when.trim(), rule.until.trim()]);
    const window = windows.get(key) ?? {
      required: new Set<string>(),
      forbidden: new Set<string>((expected.forbidden_actions ?? []) as string[]),
    };
    for (const action of rule.requires) window.required.add(action.trim());
    for (const action of rule.forbids) window.forbidden.add(action.trim());
    if ([...window.required].some((a) => window.forbidden.has(a))) reject("validation_failed");
    windows.set(key, window);
  }
  const stops = new Map<string, string>();
  for (const stop of (expected.stop_conditions ?? []) as {
    when: string;
    terminal: string;
    reason: string;
  }[]) {
    const key = stop.when.trim(),
      end = JSON.stringify([stop.terminal.trim(), stop.reason.trim()]);
    if (stops.has(key) && stops.get(key) !== end) reject("validation_failed");
    stops.set(key, end);
  }
}

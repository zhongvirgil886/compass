import {
  type Fields,
  type SetCandidate,
  type SetMember,
  type SetSummary,
  type SetDetail,
  type TestDistribution,
  normalizeSetPlan,
} from "../../../../contracts/evalops-sets";
import { readiness } from "../../../../contracts/evalops-targets";
import { historyTurns, testDimensions, turnDistribution } from "../../../../contracts/evalops-sets";
import { valueSets } from "../../../../contracts/evalops-values";
import type { EvalCase } from "../../../../contracts/evalops";
import type { SqlClient } from "../../../platform/db";
import { ApplicationError, reject } from "../../../platform/errors";
import { verifyMaterials } from "./materials";
import { digest, materialDigest } from "./import-validation";
import { sourceRow, type evalSources } from "../sources";
import type { SetInvocation } from "../../../../contracts/evalops-output-schema";

export type Context = {
  db: SqlClient;
  actor: string;
  scope: { tenantId: string; workspaceId: string };
  available: Awaited<ReturnType<ReturnType<typeof evalSources>["availability"]>>;
};
export type FrozenStandard = {
  standardId: string;
  version: number;
  name: string;
  dependencies: Record<string, string>;
};
export type Head = {
  set_id: string;
  version: number;
  revision: number;
  name: string;
  description: string;
  status: SetSummary["status"];
  purpose?: string;
  sampling_goal: string;
  tags: string[];
  purposes: string[];
  author: string;
  created_at: Date | string;
  updated_at: Date | string;
  created_by: string;
  invocation: SetInvocation;
  plan: Fields | null;
};
type Source = {
  case_id: string;
  case_version: number;
  source_kind: string;
  external_id: string | null;
  payload:
    | {
        features: Fields;
        dictionary_version?: number;
        family_id?: string;
        visible_input?: { question: string; history: SetCandidate["history"] };
        provenance?: { material_refs: string[] };
      }
    | EvalCase;
};
export type Member = Source & {
  effective_features?: SetMember["features"];
  membership_id: string;
  set_id: string;
  family_id: string;
  partition: SetMember["partition"];
  exposure: string;
  stratum: string;
  visible_input: { question: string; history: SetCandidate["history"] };
  environment: Fields;
  script: Fields[];
  labels: Fields;
  note: string;
  material_digest: string;
  annotation_status: string;
  answer_type?: string;
  pair_id?: string;
  gold_id: string | null;
  current_revision: number | null;
  review_round: number;
  review_status: SetMember["status"];
  specialty: string | null;
  roster_revision: string | null;
  confirmed_review_id: string | null;
  basis_digest: string | null;
  added_at: string;
  added_by: string;
};
export function refs(row: Source, env: Fields = {}): string[] {
  const source = "provenance" in row.payload ? (row.payload.provenance?.material_refs ?? []) : [];
  return [
    ...new Set([
      ...source,
      ...(Array.isArray(env.fixture_refs) ? env.fixture_refs : []),
      ...(typeof env.scope_ref === "string" ? [env.scope_ref] : []),
    ]),
  ].sort();
}
export function visible(ctx: Context, source: Source) {
  if (source.source_kind === "run") {
    const item = source.payload as EvalCase;
    if (sourceRow(item, ctx.available.get(item.source_ref.task_id)).reason) return false;
  } else if (!["synthetic", "manual", "import"].includes(source.source_kind)) return false;
  try {
    verifyMaterials(
      ctx.scope,
      ctx.actor,
      refs(source, "environment" in source ? (source as Member).environment : {}),
    );
    return true;
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      ["unavailable", "conflict", "forbidden"].includes(error.code)
    )
      return false;
    throw error;
  }
}
export function basis(ctx: Context, m: Member, h: Head) {
  return materialDigest(
    m,
    h.invocation,
    verifyMaterials(ctx.scope, ctx.actor, refs(m, m.environment)),
  );
}
export function toCandidate(row: Source): SetCandidate {
  const p = row.payload;
  const input =
    "visible_input" in p
      ? p.visible_input
      : "question" in p
        ? { question: p.question, history: [] }
        : undefined;
  if (!input) reject("conflict", "题面无法加载。");
  return {
    caseId: row.case_id,
    caseVersion: row.case_version,
    sourceKind: row.source_kind,
    externalId: row.external_id ?? row.case_id,
    ...input,
    features: p.features,
    familyId:
      ("family_id" in p ? p.family_id : undefined) ??
      String((p.features as Fields).family_id ?? row.case_id),
  };
}
export async function candidates(ctx: Context, kind: string, ids?: string[]) {
  const { rows } = await ctx.db.query<Source>(
    `SELECT case_id,case_version,external_id,source_kind,payload FROM web.evalops_case c WHERE
 tenant_id=$1 AND workspace_id=$2 AND source_kind<>'classroom' AND ($3='all' OR (source_kind='run')=($3='run'))
 AND ($4::uuid[] IS NULL OR case_id=ANY($4::uuid[])) ORDER BY created_at DESC,case_id`,
    [ctx.scope.tenantId, ctx.scope.workspaceId, kind, ids ?? null],
  );
  return rows.filter((row) => visible(ctx, row));
}
export async function heads(ctx: Context, id?: string, lock = false) {
  return (
    await ctx.db.query<Head>(
      `SELECT s.*,u.display_name AS author FROM web.evalops_set s JOIN web.app_user u ON u.id=s.created_by
 WHERE s.tenant_id=$1 AND s.workspace_id=$2 AND ($3::uuid IS NULL OR s.set_id=$3) ORDER BY s.created_at,s.set_id ` +
        (lock ? "FOR UPDATE OF s" : ""),
      [ctx.scope.tenantId, ctx.scope.workspaceId, id ?? null],
    )
  ).rows;
}
export async function allMembers(ctx: Context, h: Head) {
  return (
    await ctx.db.query<Member>(
      `SELECT m.*,c.source_kind,c.payload,c.external_id,g.gold_id,g.current_revision,
 coalesce(g.review_round,1) review_round,coalesce(g.review_status,'pending') review_status,
 g.confirmed_review_id,r.specialty,r.roster_revision,r.basis_digest FROM web.evalops_set_member m
 JOIN web.evalops_case c USING(tenant_id,workspace_id,case_id,case_version)
 LEFT JOIN web.evalops_gold_standard g USING(tenant_id,workspace_id,set_id,membership_id)
 LEFT JOIN web.evalops_gold_review r ON r.review_id=g.confirmed_review_id
 WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.set_id=$3 AND m.removed_at IS NULL ORDER BY c.external_id,m.membership_id`,
      [ctx.scope.tenantId, ctx.scope.workspaceId, h.set_id],
    )
  ).rows;
}
export function requiresSpecialist(h: Head, m: Member) {
  if (h.invocation.method === "manual") return false;
  const risk = (value: unknown) => (Array.isArray(value) ? value : []);
  const r = [...risk(m.payload.features.risk), ...risk(m.labels.risk)];
  return (
    m.answer_type === "evidence" ||
    m.environment.review_level === "Gold" ||
    (h.invocation.method === "run_search" && m.environment.review_level !== "Silver") ||
    r.some((x) =>
      [
        "tenant_isolation",
        "access",
        "sensitive_data",
        "cross_tenant",
        "insufficient_access",
      ].includes(x),
    )
  );
}
export function viewMember(h: Head, m: Member): SetMember {
  const item = { ...toCandidate(m), ...m.visible_input };
  return {
    ...item,
    features: m.effective_features ?? {
      ...m.payload.features,
      ...m.labels,
      history_turns:
        m.environment.history_status === "single_turn" && !item.history.length
          ? 0
          : historyTurns(item),
    },
    readiness: readiness(h.invocation.method, m.source_kind, item.history.length, m.environment),
    environment: m.environment,
    script: m.script,
    familyId: m.family_id ?? m.case_id,
    memberId: m.membership_id,
    stratum: m.stratum ?? "",
    partition: m.partition,
    exposure: m.exposure,
    answerType: m.answer_type ?? undefined,
    annotated: m.annotation_status === "annotated",
    status: m.review_status,
    goldRevision: m.current_revision ?? 0,
    note: m.note ?? "",
  };
}
export function summary(h: Head, members: SetMember[], unavailable: number): SetSummary {
  const difficulty: Record<string, number> = {};
  for (const m of members) {
    const key = String(m.features.difficulty ?? "unknown");
    difficulty[key] = (difficulty[key] ?? 0) + 1;
  }
  const count = (key: SetMember["partition"]) => members.filter((m) => m.partition === key).length;
  return {
    setId: h.set_id,
    name: h.name,
    description: h.description,
    version: h.version,
    revision: h.revision,
    status: h.status,
    createdAt: new Date(h.created_at).toISOString(),
    updatedAt: new Date(h.updated_at).toISOString(),
    author: h.author,
    purposes: h.purposes,
    count: members.length,
    confirmed: members.filter((m) => m.status === "confirmed").length,
    annotated: members.filter((m) => m.annotated).length,
    validation: count("validation"),
    test: count("test"),
    difficulty,
    split: normalizeSetPlan(h.plan),
    method: h.invocation.method,
    ...(h.invocation.profile ? { profile: h.invocation.profile } : {}),
    unavailable,
  };
}
export function gaps(h: Head, members: SetMember[]) {
  const strata =
    h.plan && Array.isArray(h.plan.strata)
      ? (h.plan.strata as Array<{ label?: unknown; target?: unknown }>)
      : [];
  if (!strata.length) return [];
  const approved = members.filter((m) => m.status === "confirmed");
  return strata.flatMap((s) => {
    if (!s || typeof s !== "object") return [];
    const item = s;
    const label = typeof item.label === "string" ? item.label : "";
    const target = Number(item.target);
    if (!label || !Number.isFinite(target)) return [];
    const missing = target - approved.filter((m) => m.stratum === label).length;
    return missing > 0 ? [label + " 缺 " + missing + " 条"] : [];
  });
}
export async function snapshots(
  ctx: Context,
  h: Head,
  version: number,
  partition?: "validation" | "test",
) {
  const {
    rows: [snap],
  } = await ctx.db.query<{
    bundle_schema_version: number;
    manifest: Fields;
    companion: { head: Head; rows: Member[]; standard?: FrozenStandard };
    content_digest: string;
  }>(
    `SELECT bundle_schema_version,manifest,companion,content_digest FROM web.evalops_set_release WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4`,
    [ctx.scope.tenantId, ctx.scope.workspaceId, h.set_id, version],
  );
  if (!snap) reject("not_found");
  const { manifest, companion } = snap;
  if (
    snap.bundle_schema_version !== 1 ||
    manifest.schema_version !== 1 ||
    manifest.set_id !== h.set_id ||
    manifest.version !== version ||
    manifest.status !== "frozen"
  )
    reject("conflict", "冻结版本格式或引用不匹配。");
  if (digest({ manifest, companion }) !== snap.content_digest)
    reject("conflict", "冻结版本摘要校验失败。");
  const links = await ctx.db.query(
    `SELECT l.* FROM web.evalops_set_release_member l
     JOIN web.evalops_gold_review r ON r.review_id=l.review_id AND r.gold_id=l.gold_id
       AND r.expectation_revision=l.expectation_revision AND r.basis_digest=l.basis_digest
       AND r.tenant_id=l.tenant_id AND r.workspace_id=l.workspace_id AND r.set_id=l.set_id
       AND r.action='confirm'
     WHERE l.set_id=$1 AND l.version=$2 AND l.tenant_id=$3 AND l.workspace_id=$4`,
    [h.set_id, version, ctx.scope.tenantId, ctx.scope.workspaceId],
  );
  if (
    companion.head.set_id !== h.set_id ||
    companion.head.version !== version ||
    companion.head.status !== "frozen" ||
    manifest.tenant_id !== ctx.scope.tenantId ||
    manifest.workspace_id !== ctx.scope.workspaceId ||
    links.rows.length !== companion.rows.length ||
    companion.rows.some(
      (m) =>
        !links.rows.some(
          (l) =>
            l.membership_id === m.membership_id &&
            l.case_id === m.case_id &&
            l.case_version === m.case_version &&
            l.partition === m.partition &&
            l.review_id === m.confirmed_review_id &&
            l.expectation_revision === m.current_revision &&
            l.gold_id === m.gold_id &&
            l.basis_digest === m.basis_digest,
        ),
    )
  )
    reject("conflict", "该版本的金标准确认记录不完整。");
  for (const m of companion.rows) {
    if (partition && m.partition !== partition) continue;
    if (visible(ctx, m) && basis(ctx, m, companion.head) !== m.material_digest)
      reject("conflict", "冻结版依赖已变更，请恢复对应的核验材料。");
  }
  return { ...companion, contentDigest: snap.content_digest };
}
// 保留旧客户端的汇总字段，两个分组共用成员明细。
function testDistribution(rows: SetMember[]): TestDistribution | undefined {
  if (!rows.length) return;
  const buckets = {} as TestDistribution["buckets"];
  for (const key of testDimensions) {
    if (key === "history_turns") {
      buckets[key] = turnDistribution(rows);
      continue;
    }
    const counts = new Map<string, number>();
    for (const { features: f } of rows) {
      const raw = key === "scenes" ? [f.scene, f.scenarios].flat() : [f[key]].flat();
      const labels = new Set(
        valueSets[key].filter((option) => raw.includes(option.value)).map((option) => option.label),
      );
      if (!labels.size)
        labels.add(key === "risk" && Array.isArray(f.risk) && !f.risk.length ? "无" : "未知");
      for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    buckets[key] = [...counts].sort((a, b) => b[1] - a[1]);
  }
  return {
    confirmed: rows.filter((m) => m.status === "confirmed").length,
    pending: rows.filter((m) => m.status === "pending" || m.status === "submitted").length,
    buckets,
  };
}
export async function detail(ctx: Context, h: Head, rows: Member[]): Promise<SetDetail> {
  const members = rows.filter((m) => visible(ctx, m)).map((m) => viewMember(h, m));
  if (members.length) {
    const usage = await ctx.db.query<{ family_id: string; purposes: string[] }>(
      "SELECT family_id,array_agg(DISTINCT purpose ORDER BY purpose) purposes FROM web.evalops_family_usage WHERE tenant_id=$1 AND workspace_id=$2 AND family_id=ANY($3::text[]) GROUP BY family_id",
      [ctx.scope.tenantId, ctx.scope.workspaceId, members.map((row) => row.familyId)],
    );
    const history = new Map(usage.rows.map((row) => [row.family_id, row.purposes]));
    for (const member of members) member.usage = history.get(member.familyId);
  }
  const releases = (
    await ctx.db.query<{ version: number; standard: FrozenStandard | null }>(
      "SELECT version,companion->'standard' as standard FROM web.evalops_set_release WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 ORDER BY version DESC",
      [ctx.scope.tenantId, ctx.scope.workspaceId, h.set_id],
    )
  ).rows;
  const versions = releases.map((v) => v.version);
  const ref = releases.find((v) => v.version === h.version)?.standard;
  return {
    ...summary(h, members, rows.length - members.length),
    members,
    testDistribution: testDistribution(members.filter((m) => m.partition === "test")),
    versions,
    ...(ref
      ? { standard: { standardId: ref.standardId, version: ref.version, name: ref.name } }
      : {}),
    plan: normalizeSetPlan(h.plan),
    invocation: h.invocation,
    gaps: gaps(h, members),
  };
}

import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  calibrate,
  scoringKey,
  type StandardV4,
  definitionDiff,
  definitionError,
  validDefinition,
  type Definition,
} from "../../../../contracts/evalops-policy";
import type { StandardRef } from "../../../../contracts/evalops-standards";
import { appendAudit } from "../../../platform/db/append-audit";
import { reject } from "../../../platform/errors";
import { digest } from "../sets/import-validation";
import type { Context } from "../sets/state";
import { publicationDigests } from "./dependencies";

const positive = z.number().int().positive().max(2147483647);
const requestId = z.uuid();
const standardId = z.uuid();
const target = { requestId, standardId, version: positive, expectedRevision: positive };
const ratings = z.record(
  z.string().max(128),
  z.record(z.string().max(64), z.union([z.number().int().min(0).max(2), z.literal("N/A")])),
);
const reason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((s) => !s.includes("\0"));
export const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), requestId, definition: z.unknown() }),
  z.strictObject({ action: z.literal("derive"), requestId, standardId, baseVersion: positive }),
  z.strictObject({ action: z.literal("save"), ...target, definition: z.unknown() }),
  z.strictObject({ action: z.literal("publish"), ...target, ratingsByTrial: ratings.optional() }),
  z.strictObject({ action: z.literal("retire"), ...target, reason }),
]);
type Command = z.infer<typeof commandSchema>;

function checked(input: unknown): StandardV4 {
  if (!validDefinition(input)) reject("validation_failed", definitionError(input) ?? undefined);
  if (input.schema_version !== 4) reject("validation_failed", "请使用当前的通用评测标准 v4。");
  if (JSON.stringify(input).includes("\\u0000"))
    reject("validation_failed", "标准中含有无效字符。");
  return input;
}

async function insertDraft(
  { db, scope, actor }: Context,
  id: string,
  version: number,
  baseVersion: number | null,
  definition: Definition,
) {
  await db.query(
    `INSERT INTO web.evalops_standard_version
      (tenant_id,workspace_id,standard_id,version,base_version,definition,status,created_by,updated_by)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,'draft',$7,$7)`,
    [
      scope.tenantId,
      scope.workspaceId,
      id,
      version,
      baseVersion,
      JSON.stringify(definition),
      actor,
    ],
  );
  return { standardId: id, version, revision: 1 };
}

type VersionRow = {
  version: number;
  revision: number;
  status: "draft" | "published";
  definition: Definition;
};
type Mutation = { ref: StandardRef; details?: Record<string, string | boolean> };

async function mutate(ctx: Context, c: Command): Promise<Mutation> {
  const { db, scope, actor } = ctx;
  if (c.action === "create") {
    const definition = { ...checked(c.definition), semver: "1.0.0" };
    return { ref: await insertDraft(ctx, randomUUID(), 1, null, definition) };
  }
  // 用稳定的首版行串行化同一条标准的派生和发布。在获取锁后的新语句中读取已提交的修订。
  const key = [scope.tenantId, scope.workspaceId, c.standardId.toLowerCase()];
  const lock = await db.query(
    `SELECT 1 FROM web.evalops_standard_version
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=1 FOR UPDATE`,
    key,
  );
  if (!lock.rowCount) reject("not_found");
  const requested = c.action === "derive" ? c.baseVersion : c.version;
  const { rows } = await db.query<VersionRow>(
    `SELECT version,revision,status,definition FROM web.evalops_standard_version
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3
       AND (version=$4 OR status='draft' OR version=(
         SELECT max(version) FROM web.evalops_standard_version
         WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND status='published'
       ))
     ORDER BY version DESC FOR UPDATE`,
    [...key, requested],
  );
  const current = rows.find((x) => x.version === requested);
  if (!current) reject("not_found");
  const latest = rows.find((x) => x.status === "published")?.definition ?? null;
  const id = key[2];

  if (c.action === "derive") {
    if (current.status !== "published") reject("conflict", "请选择已发布的来源版本。");
    const draft = rows.find((x) => x.status === "draft");
    if (draft) return { ref: { standardId: id, version: draft.version, revision: draft.revision } };
    const source = checked(current.definition);
    const definition = { ...source, semver: definitionDiff(latest, source).semver };
    return { ref: await insertDraft(ctx, id, rows[0].version + 1, current.version, definition) };
  }

  const ref = { standardId: id, version: c.version, revision: c.expectedRevision + 1 };
  const params = [...key, c.version, c.expectedRevision];
  if (current.revision !== c.expectedRevision) reject("conflict");
  if (c.action === "retire") {
    const result = await db.query(
      `UPDATE web.evalops_standard_version SET retired_at=clock_timestamp(),retired_reason=$6,revision=revision+1
       WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4 AND revision=$5
         AND status='published' AND retired_at IS NULL`,
      [...params, c.reason],
    );
    if (!result.rowCount) reject("conflict", "只有尚未退役的发布版可退役。");
    return { ref, details: { reasonDigest: digest(c.reason) } };
  }

  if (current.status !== "draft") reject("conflict", "发布版已锁定，请派生新草稿。");
  const input = checked(c.action === "save" ? c.definition : current.definition);
  if (
    current.definition.schema_version !== 4 ||
    scoringKey(input) !== scoringKey(current.definition)
  )
    reject("validation_failed", "请保留原评分方法，更换方法请新建标准。");
  const diff = definitionDiff(latest, input);
  const definition = { ...input, semver: diff.semver };
  const publishing = c.action === "publish";
  let details: Mutation["details"];
  if (publishing) {
    if (diff.level === "none") reject("conflict", "与最近发布版内容相同，请修改后再发布。");
    const { errors } = calibrate(definition, latest, c.ratingsByTrial);
    if (errors.length) reject("validation_failed", errors[0]);
    details = {
      ...publicationDigests(definition),
      changeLevel: diff.level,
      calibrationConfirmed: true,
    };
  }
  const updated = await db.query(
    `UPDATE web.evalops_standard_version
     SET definition=$6::jsonb, updated_by=$7, updated_at=statement_timestamp(), revision=revision+1,
         status=CASE WHEN $8 THEN 'published' ELSE 'draft' END,
         published_at=CASE WHEN $8 THEN statement_timestamp() END
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4 AND revision=$5 AND status='draft'`,
    [...params, JSON.stringify(definition), actor, publishing],
  );
  if (!updated.rowCount) reject("conflict");
  return { ref, details };
}

// 调用方在同一写事务内完成当前会话、授权和范围复核；成功事件兼作幂等回执。
export async function executeCommand(ctx: Context, c: Command): Promise<StandardRef> {
  const { db, scope, actor } = ctx;
  const eventKey = ["evalops", "standards", scope.tenantId, scope.workspaceId, actor, c.requestId]
    .join(":")
    .toLowerCase();
  const requestDigest = digest(c);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [eventKey]);
  const { rows } = await db.query<{
    target_id: string;
    safe_summary: { requestDigest: string; version: number; revision: number };
  }>(
    `SELECT target_id,safe_summary FROM web.audit_event
     WHERE event_key=$1 AND tenant_id=$2 AND workspace_id=$3 AND actor_user_id=$4 AND outcome='success'`,
    [eventKey, scope.tenantId, scope.workspaceId, actor],
  );
  if (rows.length) {
    const { target_id, safe_summary } = rows[0];
    if (safe_summary.requestDigest !== requestDigest)
      reject("conflict", "该请求编号已用于其他内容。");
    return {
      standardId: target_id,
      version: safe_summary.version,
      revision: safe_summary.revision,
    };
  }
  const { ref, details } = await mutate(ctx, c);
  await appendAudit(db, {
    id: randomUUID(),
    eventKey,
    ...scope,
    actorUserId: actor,
    action: `evalops.standards.${c.action}`,
    targetType: "evalops",
    targetId: ref.standardId,
    outcome: "success",
    safeSummary: {
      action: c.action,
      requestDigest,
      version: ref.version,
      revision: ref.revision,
      ...details,
    },
  });
  return ref;
}

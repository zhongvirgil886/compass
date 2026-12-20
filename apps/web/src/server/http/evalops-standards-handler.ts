import "server-only";
import { z } from "zod";
import { execute, recordFailure } from "../composition";
import { reject } from "../platform/errors";
import { evalSources } from "../modules/evalops/sources";
import { auditEvalOps } from "../modules/evalops/store";
import { readStandards } from "../modules/evalops/standards/store";
import { commandSchema, executeCommand } from "../modules/evalops/standards/commands";
import { options, resolve } from "../modules/evalops/standards/resolve";
import { jsonResponse, readJson } from "./responses";

const version = z.coerce.number().int().positive().max(2147483647);
const filter = z.strictObject({
  q: z.string().trim().max(256).optional(),
  standardId: z.uuid().optional(),
  version: version.optional(),
  method: z.string().max(64).optional(),
  status: z.enum(["published", "draft", "retired"]).optional(),
  grader: z.string().max(128).optional(),
  baseline: z.string().max(128).optional(),
});
const reference = z.strictObject({
  standardId: z.uuid(),
  version,
  setId: z.uuid().optional(),
  setVersion: version.optional(),
  partition: z.enum(["validation", "test"]).optional(),
  repeat: z.coerce.number().int().min(1).max(3).optional(),
});

export async function handleStandards(
  request: Request,
  token: string,
  scope: { tenantId: string; workspaceId: string },
  route: string,
  params: Record<string, string>,
) {
  const list = route === "evalops/standards";
  const post = request.method === "POST";
  if (request.method !== "GET" && (!post || !list)) reject("not_found");
  let actor: string | undefined;
  try {
    const c = post ? commandSchema.parse(await readJson(request, 65536, true)) : undefined;
    const q = list && !post ? filter.parse(params) : undefined;
    const ref = route === "evalops/standards/resolve" ? reference.parse(params) : undefined;
    if (
      ref &&
      (ref.setId || ref.setVersion || ref.partition || ref.repeat) &&
      !(ref.setId && ref.setVersion && ref.partition)
    )
      reject("validation_failed");
    if (!q && !ref) z.strictObject({}).parse(params);
    const { value: initial } = await execute(token, "query", async ({ models, queries, db }) => {
      const context = await models.authorize(token, {
        ...scope,
        kind: "tenant",
        purpose: "evalops",
      });
      const view = await queries.session(token, scope);
      const ids =
        ref?.setId && ref.setVersion
          ? (
              await db.query<{ task_id: string }>(
                `
   SELECT DISTINCT c.task_id FROM web.evalops_set_release_member m
   JOIN web.evalops_case c USING(tenant_id,workspace_id,case_id,case_version)
   WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.set_id=$3 AND m.version=$4
   AND c.source_kind='run' AND m.partition=$5`,
                [scope.tenantId, scope.workspaceId, ref.setId, ref.setVersion, ref.partition],
              )
            ).rows.map((r) => r.task_id)
          : [];
      return { context, ids, version: view.authzVersion, sessionId: view.sessionId };
    });
    const user = initial.context.actor_user_id;
    actor = user;
    // Do not hold transaction locks across a callback to the Run owner.
    const available = initial.ids.length
      ? await evalSources(initial.context, request.signal).availability(initial.ids)
      : new Map();
    const result = await execute(token, "command", async ({ db, queries }) => {
      await db.query("SELECT id FROM web.app_user WHERE id=$1 FOR SHARE", [user]);
      await db.query("SELECT id FROM web.web_session WHERE id=$1 FOR SHARE", [initial.sessionId]);
      await db.query("SELECT id FROM web.tenant WHERE id=$1 FOR SHARE", [scope.tenantId]);
      const view = await queries.session(token, scope);
      if (
        !view.capabilities.includes("evalops.manage") ||
        view.user.id !== user ||
        view.sessionId !== initial.sessionId ||
        view.authzVersion !== initial.version
      )
        reject("forbidden");
      const ctx = { db, scope, actor: user, available };
      if (c) return executeCommand(ctx, c);
      const value = q
        ? await readStandards(ctx, q)
        : ref
          ? await resolve(ctx, ref)
          : await options(ctx);
      await auditEvalOps(
        db,
        scope,
        user,
        ref ? "standards.resolve" : "standards.read",
        ref?.standardId ?? q?.standardId ?? null,
        { version: ref?.version ?? q?.version ?? 0, preview: !!ref?.setId },
      );
      return value;
    });
    return jsonResponse(result.value, result.viewRevision);
  } catch (e) {
    await recordFailure(post ? "evalops.standards.write" : "evalops.standards.read", e, actor);
    throw e;
  }
}

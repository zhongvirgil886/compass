import "server-only";
import { z } from "zod";
import {
  SubmitAnalysisFeedbackSchema,
  type EvolutionMethod,
  type EvolutionPromptAssetContent,
  type EvolutionPromptAssetOption,
} from "../../contracts/evalops-evolution";
import { uuid } from "../../contracts/web";
import { execute, recordFailure, type WebUseCases } from "../composition";
import {
  BadcaseListFilterSchema,
  CreateManualBadcaseSchema,
  ReviewBadcaseSchema,
  createManualBadcaseInTx,
  listBadcases,
  readBadcaseDetail,
  reviewBadcaseInTx,
  saveBadcaseDiagnosisInTx,
  syncBadcasesInTx,
} from "../modules/evalops/evolution/badcases";
import {
  readRunFeedback,
  saveRunFeedbackInTx,
  verifyAndFetchFeedbackContext,
} from "../modules/evalops/evolution/feedback";
import { advanceEvolutionTasksOnce } from "../modules/evalops/evolution/orchestrator";
import { PromoteBadcaseSchema, promoteBadcaseInTx } from "../modules/evalops/evolution/promote";
import {
  ReleaseEvolutionTaskSchema,
  RollbackEvolutionTaskSchema,
  executeControlledReleaseFlow,
  executeControlledRollbackFlow,
} from "../modules/evalops/evolution/release";
import {
  CancelTaskSchema,
  EvolutionTaskDraftSchema,
  RejectCandidateSchema,
  ReturnRoundSchema,
  StartHoldoutSchema,
  cancelEvolutionTaskInTx,
  commitGeneratedRoundInTx,
  createEvolutionTaskInTx,
  listEvolutionTasks,
  preflightEvolutionTask,
  prepareNextRoundInputs,
  readEvolutionTaskDetail,
  rejectCandidateInTx,
  retryFailedBaselineInTx,
  returnForNextRoundInTx,
  revertFailedRoundGenerationInTx,
  startHoldoutInTx,
} from "../modules/evalops/evolution/tasks";
import { createEvalAgentClient } from "../modules/evalops/execution/agent-client";
import { handleCancelAfterCommit } from "../modules/evalops/execution/commands";
import { reconcileJobOnce } from "../modules/evalops/execution/coordinator";
import type { SqlClient } from "../platform/db";
import { reject } from "../platform/errors";
import { jsonResponse, readJson } from "./responses";
import { requireCsrf, requireSameOrigin } from "./security";

const scopeSchema = z.strictObject({ tenantId: uuid, workspaceId: uuid });

const diagnoseBodySchema = z.strictObject({
  providerId: uuid,
});

const startRoundBodySchema = z.strictObject({
  expectedRevision: z.number().int().positive().optional(),
});

const retryBaselineBodySchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
});

const assetCatalogQuerySchema = z.strictObject({
  snapshotNo: z.coerce.number().int().positive().optional(),
});

const assetContentQuerySchema = z.strictObject({
  snapshotNo: z.coerce.number().int().positive(),
  path: z.string().trim().min(1).max(512),
});

const taskListQuerySchema = z.strictObject({
  status: z.string().trim().max(40).optional(),
  targetAssetPath: z.string().trim().max(512).optional(),
});

function mapPromptAssetOption(
  item: Awaited<
    ReturnType<ReturnType<typeof createEvalAgentClient>["promptAssets"]>
  >["items"][number],
): EvolutionPromptAssetOption {
  const parts = item.path.split("/");
  return {
    path: item.path,
    assetType: item.asset_type,
    version: item.version,
    sha256: item.sha256,
    editable: item.editable,
    readOnlyReason: item.read_only_reason ?? null,
    compatibleMethods: (item.compatible_methods ?? []) as EvolutionMethod[],
    requiresDatabase: item.requires_database,
    title: parts.length >= 2 ? parts.slice(-2).join("/") : item.path,
    byteCount: 0,
  };
}

function mapPromptAssetContent(
  raw: Awaited<ReturnType<ReturnType<typeof createEvalAgentClient>["promptAssetContent"]>>,
): EvolutionPromptAssetContent {
  return {
    snapshotNo: raw.snapshot_no,
    generationId: raw.generation_id,
    path: raw.path,
    version: raw.version,
    sha256: raw.sha256,
    contextDigest: raw.context_digest,
    assetType: raw.asset_type,
    editable: raw.editable,
    readOnlyReason: raw.read_only_reason ?? null,
    compatibleMethods: raw.compatible_methods as EvolutionMethod[],
    requiresDatabase: raw.requires_database,
    body: raw.body,
    siblingFiles: raw.sibling_files ?? {},
  };
}

/**
 * Handles Chat result feedback routes (`GET/POST /api/web/v1/analysis/runs/:runId/feedback`).
 * Requires ONLY `module.analysis` (NOT `evalops.manage`), plus authoritative Agent run ownership check.
 */
export async function handleAnalysisRunFeedback(
  request: Request,
  token: string,
  route: string,
  query: Record<string, string>,
): Promise<Response> {
  if (!token) reject("unauthenticated");
  const match = route.match(/^analysis\/runs\/([^/]+)\/feedback$/);
  if (!match) reject("not_found");
  const runId = uuid.parse(match[1]);
  const { tenantId, workspaceId, ...rest } = query;
  const scope = scopeSchema.parse({ tenantId, workspaceId });
  z.strictObject({}).parse(rest);

  const method = request.method;
  if (method !== "GET" && method !== "POST") reject("not_found");
  if (method === "POST") {
    requireSameOrigin(request);
    requireCsrf(request, token);
  }

  let actor: string | undefined;
  try {
    const { value: auth } = await execute(token, "query", async ({ models, queries }) => {
      const context = await models.authorize(token, {
        ...scope,
        kind: "tenant",
        purpose: "analysis_feedback",
      });
      const view = await queries.session(token, scope);
      return {
        context,
        actor: context.actor_user_id,
        sessionId: view.sessionId,
        authzVersion: view.authzVersion,
        canViewBadcases: view.capabilities.includes("evalops.manage"),
      };
    });
    actor = auth.actor;

    if (method === "GET") {
      const res = await execute(token, "query", ({ db }) =>
        readRunFeedback(db, scope, auth.actor, runId, auth.canViewBadcases),
      );
      return jsonResponse(
        { ...res.value, canViewBadcases: auth.canViewBadcases },
        res.viewRevision,
      );
    }

    const input = SubmitAnalysisFeedbackSchema.parse(await readJson(request, 64 * 1024, true));
    // Verify ownership, terminal status, and authoritative question/answer preview via Agent OUTSIDE DB TX
    const runCtx = await verifyAndFetchFeedbackContext(auth.context, runId, request.signal);

    const saved = await execute(token, "command", async ({ db, queries }) => {
      await db.query("SELECT id FROM web.app_user WHERE id=$1 FOR SHARE", [auth.actor]);
      await db.query("SELECT id FROM web.web_session WHERE id=$1 FOR SHARE", [auth.sessionId]);
      const view = await queries.session(token, scope);
      if (
        !view.capabilities.includes("module.analysis") ||
        view.user.id !== auth.actor ||
        view.sessionId !== auth.sessionId ||
        view.authzVersion !== auth.authzVersion
      ) {
        reject("forbidden");
      }
      return saveRunFeedbackInTx({
        db,
        scope,
        userId: auth.actor,
        runId,
        attitude: input.attitude,
        reasonCode: input.attitude === "issue" ? (input.reasonCode ?? "other") : null,
        expectedBehavior: input.expectedBehavior,
        questionPreview: runCtx.question_preview,
        answerPreview: runCtx.answer_preview,
        runStatus: runCtx.status,
        runReasonCode: runCtx.reason_code ?? null,
        canViewBadcases: view.capabilities.includes("evalops.manage"),
      });
    });

    return jsonResponse({ feedback: saved.value }, saved.viewRevision);
  } catch (error) {
    await recordFailure(
      method === "POST" ? "analysis.feedback.write" : "analysis.feedback.read",
      error,
      actor,
    );
    throw error;
  }
}

/**
 * Handles all Lesson 40 EvalOps Badcase Center & Controlled Evolution endpoints:
 * - `/evalops/badcases*`
 * - `/evalops/evolution/*`
 */
export async function handleEvalEvolution(
  request: Request,
  token: string,
  scope: { tenantId: string; workspaceId: string },
  route: string,
  params: Record<string, string>,
): Promise<Response> {
  const method = request.method;
  let actor: string | undefined;

  const badcaseDetailMatch = route.match(/^evalops\/badcases\/([^/]+)$/);
  const badcaseDiagnoseMatch = route.match(/^evalops\/badcases\/([^/]+)\/diagnose$/);
  const badcaseReviewMatch = route.match(/^evalops\/badcases\/([^/]+)\/review$/);
  const badcasePromoteMatch = route.match(/^evalops\/badcases\/([^/]+)\/promote$/);

  const taskDetailMatch = route.match(/^evalops\/evolution\/tasks\/([^/]+)$/);
  const taskActionMatch = route.match(
    /^evalops\/evolution\/tasks\/([^/]+)\/(start-round|return-round|start-holdout|sync|retry-baseline|reject|cancel|release|rollback)$/,
  );

  try {
    const { value: auth, viewRevision: initialViewRev } = await execute(
      token,
      "query",
      async ({ models, queries }) => {
        const context = await models.authorize(token, {
          ...scope,
          kind: "tenant",
          purpose: "evalops",
        });
        const view = await queries.session(token, scope);
        if (!view.capabilities.includes("evalops.manage")) reject("forbidden");
        let platformContext = null;
        try {
          platformContext = await models.authorize(token, {
            kind: "platform",
            purpose: "promptops_manage",
          });
        } catch {
          platformContext = null;
        }
        const isPlatformAdmin = platformContext !== null;
        return {
          context,
          platformContext,
          actor: context.actor_user_id,
          sessionId: view.sessionId,
          authzVersion: view.authzVersion,
          isPlatformAdmin,
        };
      },
    );
    actor = auth.actor;
    const agentClient = createEvalAgentClient(auth.context, request.signal);

    const verifySession = async (
      queries: WebUseCases["queries"],
      models: WebUseCases["models"],
      lock?: SqlClient,
      requirePlatformAdmin = false,
    ) => {
      if (lock) {
        await lock.query("SELECT id FROM web.app_user WHERE id=$1 FOR SHARE", [auth.actor]);
        await lock.query("SELECT id FROM web.web_session WHERE id=$1 FOR SHARE", [auth.sessionId]);
        await lock.query("SELECT id FROM web.tenant WHERE id=$1 FOR SHARE", [scope.tenantId]);
      }
      const view = await queries.session(token, scope);
      if (
        !view.capabilities.includes("evalops.manage") ||
        view.user.id !== auth.actor ||
        view.sessionId !== auth.sessionId ||
        view.authzVersion !== auth.authzVersion
      ) {
        reject("forbidden");
      }
      if (requirePlatformAdmin) {
        try {
          await models.authorize(token, {
            kind: "platform",
            purpose: "promptops_manage",
          });
        } catch {
          reject(
            "forbidden",
            "当前操作需要平台管理员（PromptOps 发布）权限，请联系平台管理员在人工复核后执行发布或回滚。",
          );
        }
      }
    };

    const commitWithAuthz = <T>(
      work: (db: SqlClient) => Promise<T>,
      requirePlatformAdmin = false,
    ) =>
      execute(token, "command", async ({ db, queries, models }) => {
        await verifySession(queries, models, db, requirePlatformAdmin);
        return work(db);
      });

    const queryWithAuthz = <T>(work: (db: SqlClient) => Promise<T>) =>
      execute(token, "query", async ({ db, queries, models }) => {
        await verifySession(queries, models);
        return work(db);
      });

    // -----------------------------------------------------------------------
    // A. Badcase Center
    // -----------------------------------------------------------------------

    if (route === "evalops/badcases" && method === "GET") {
      const f = BadcaseListFilterSchema.parse(params);
      const res = await queryWithAuthz((db) => listBadcases(db, scope, f));
      return jsonResponse(res.value, res.viewRevision);
    }

    if (route === "evalops/badcases" && method === "POST") {
      z.strictObject({}).parse(params);
      const input = CreateManualBadcaseSchema.parse(await readJson(request, 64 * 1024, true));
      const res = await commitWithAuthz((db) =>
        createManualBadcaseInTx({ db, scope, actor: auth.actor, input }),
      );
      return jsonResponse({ detail: res.value }, res.viewRevision, 201);
    }

    if (route === "evalops/badcases/sync" && method === "POST") {
      z.strictObject({}).parse(params);
      let anomalyRuns: Awaited<ReturnType<typeof agentClient.listAnomalyRuns>>["items"] = [];
      try {
        const resRuns = await agentClient.listAnomalyRuns(40);
        anomalyRuns = resRuns.items;
      } catch {
        // If Agent runs lookup is temporarily unavailable, still sync Validation eval failures cleanly
      }
      const res = await commitWithAuthz((db) =>
        syncBadcasesInTx({ db, scope, actor: auth.actor, anomalyRuns }),
      );
      return jsonResponse(res.value, res.viewRevision);
    }

    if (badcaseDetailMatch && route !== "evalops/badcases/sync" && method === "GET") {
      z.strictObject({}).parse(params);
      const badcaseId = uuid.parse(badcaseDetailMatch[1]);
      const res = await queryWithAuthz((db) => readBadcaseDetail(db, scope, badcaseId));
      return jsonResponse({ detail: res.value }, res.viewRevision);
    }

    if (badcaseDiagnoseMatch && method === "POST") {
      z.strictObject({}).parse(params);
      const badcaseId = uuid.parse(badcaseDiagnoseMatch[1]);
      const body = diagnoseBodySchema.parse(await readJson(request, 16 * 1024, true));
      const { value: bc } = await queryWithAuthz((db) => readBadcaseDetail(db, scope, badcaseId));

      const evalFeedback =
        bc.sourceKind === "eval_failure"
          ? {
              reasons: Array.isArray(bc.contextJson.reasons)
                ? (bc.contextJson.reasons as string[])
                : [],
              score:
                typeof bc.contextJson.score === "number" ? (bc.contextJson.score as number) : null,
              hard_gate_failed: Boolean(bc.contextJson.hard_gate_failed),
            }
          : null;

      const diagnosis = await agentClient.diagnoseBadcase({
        provider_id: body.providerId,
        source_kind: bc.sourceKind,
        question: bc.question,
        actual_answer: bc.actualAnswer,
        expected_behavior: bc.expectedBehavior,
        source_run_id: bc.sourceRunId,
        ...(evalFeedback ? { eval_feedback: evalFeedback } : {}),
      });

      const res = await commitWithAuthz((db) =>
        saveBadcaseDiagnosisInTx({
          db,
          scope,
          actor: auth.actor,
          badcaseId,
          providerId: body.providerId,
          diagnosis,
        }),
      );
      return jsonResponse({ detail: res.value }, res.viewRevision);
    }

    if (badcaseReviewMatch && method === "POST") {
      z.strictObject({}).parse(params);
      const badcaseId = uuid.parse(badcaseReviewMatch[1]);
      const input = ReviewBadcaseSchema.parse(await readJson(request, 32 * 1024, true));
      const res = await commitWithAuthz((db) =>
        reviewBadcaseInTx({ db, scope, actor: auth.actor, badcaseId, input }),
      );
      return jsonResponse({ detail: res.value }, res.viewRevision);
    }

    if (badcasePromoteMatch && method === "POST") {
      z.strictObject({}).parse(params);
      const badcaseId = uuid.parse(badcasePromoteMatch[1]);
      const input = PromoteBadcaseSchema.parse(await readJson(request, 32 * 1024, true));
      const res = await commitWithAuthz((db) =>
        promoteBadcaseInTx({ db, scope, actor: auth.actor, badcaseId, input }),
      );
      return jsonResponse(res.value, res.viewRevision);
    }

    // -----------------------------------------------------------------------
    // B. PromptOps Published Whitelisted Assets (Read-Only)
    // -----------------------------------------------------------------------

    if (route === "evalops/evolution/assets" && method === "GET") {
      const q = assetCatalogQuerySchema.parse(params);
      const raw = await agentClient.promptAssets(q.snapshotNo);
      return jsonResponse(
        {
          snapshotNo: raw.snapshot_no,
          generationId: raw.generation_id,
          items: raw.items.map(mapPromptAssetOption),
        },
        initialViewRev,
      );
    }

    if (route === "evalops/evolution/assets/content" && method === "GET") {
      const q = assetContentQuerySchema.parse(params);
      const raw = await agentClient.promptAssetContent(q.snapshotNo, q.path);
      return jsonResponse({ asset: mapPromptAssetContent(raw) }, initialViewRev);
    }

    // -----------------------------------------------------------------------
    // C. Controlled Evolution Tasks
    // -----------------------------------------------------------------------

    if (route === "evalops/evolution/tasks" && method === "GET") {
      const q = taskListQuerySchema.parse(params);
      const res = await queryWithAuthz((db) => listEvolutionTasks(db, scope, q));
      return jsonResponse({ ...res.value, canRelease: auth.isPlatformAdmin }, res.viewRevision);
    }

    if (route === "evalops/evolution/tasks/preflight" && method === "POST") {
      z.strictObject({}).parse(params);
      const draft = EvolutionTaskDraftSchema.parse(await readJson(request, 64 * 1024, true));
      const [rawAssets, rawCatalog] = await Promise.all([
        agentClient.executionAssets(),
        agentClient.promptAssets(draft.baselineSnapshotNo),
      ]);
      const assetOpt =
        rawCatalog.items.map(mapPromptAssetOption).find((i) => i.path === draft.targetAssetPath) ??
        null;
      const models = rawAssets.models.map((m) => ({
        providerId: m.provider_id,
        kind: m.kind,
      }));
      const res = await queryWithAuthz((db) =>
        preflightEvolutionTask({
          db,
          scope,
          draft,
          assetOption: assetOpt,
          availableModels: models,
        }),
      );
      return jsonResponse(res.value, res.viewRevision);
    }

    if (route === "evalops/evolution/tasks" && method === "POST") {
      z.strictObject({}).parse(params);
      const draft = EvolutionTaskDraftSchema.parse(await readJson(request, 64 * 1024, true));
      const [rawAssets, rawCatalog, rawContent] = await Promise.all([
        agentClient.executionAssets(),
        agentClient.promptAssets(draft.baselineSnapshotNo),
        agentClient.promptAssetContent(draft.baselineSnapshotNo, draft.targetAssetPath),
      ]);
      const assetOpt =
        rawCatalog.items.map(mapPromptAssetOption).find((i) => i.path === draft.targetAssetPath) ??
        null;
      const assetContent = mapPromptAssetContent(rawContent);
      const models = rawAssets.models.map((m) => ({
        providerId: m.provider_id,
        kind: m.kind,
      }));
      const res = await commitWithAuthz(async (db) => {
        const preflight = await preflightEvolutionTask({
          db,
          scope,
          draft,
          assetOption: assetOpt,
          availableModels: models,
        });
        return createEvolutionTaskInTx({
          db,
          scope,
          actor: auth.actor,
          isPlatformAdmin: auth.isPlatformAdmin,
          draft,
          assetContent,
          preflight,
        });
      });
      return jsonResponse({ detail: res.value }, res.viewRevision, 201);
    }

    if (taskDetailMatch && route !== "evalops/evolution/tasks/preflight" && method === "GET") {
      z.strictObject({}).parse(params);
      const taskId = uuid.parse(taskDetailMatch[1]);
      const res = await queryWithAuthz((db) =>
        readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
      );
      return jsonResponse({ detail: res.value }, res.viewRevision);
    }

    if (taskActionMatch && method === "POST") {
      z.strictObject({}).parse(params);
      const taskId = uuid.parse(taskActionMatch[1]);
      const action = taskActionMatch[2];

      if (action === "start-round") {
        const body = startRoundBodySchema.parse(await readJson(request, 16 * 1024, true));
        // Acquire exclusive `generating` CAS lock in a short write TX before invoking Agent LLM
        const { value: prep } = await commitWithAuthz((db) =>
          prepareNextRoundInputs(db, scope, auth.actor, taskId, body.expectedRevision),
        );
        let generated;
        try {
          generated = await agentClient.generateCandidates(prep.generateRequest);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "生成候选方案失败";
          await commitWithAuthz((db) =>
            revertFailedRoundGenerationInTx({
              db,
              scope,
              actor: auth.actor,
              taskId,
              prevStatus: prep.prevStatus,
              errorMessage: msg,
            }),
          ).catch(() => {});
          throw err;
        }
        const committed = await commitWithAuthz((db) =>
          commitGeneratedRoundInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            nextRound: prep.nextRound,
            generated,
          }),
        );
        // Kick off first serial experiment dispatch immediately outside TX
        await advanceEvolutionTasksOnce(taskId).catch((err) =>
          console.error("evalops.evolution.start_round_dispatch_failed", err),
        );
        const refreshed = await queryWithAuthz((db) =>
          readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
        );
        return jsonResponse({ detail: refreshed.value }, committed.viewRevision);
      }

      if (action === "return-round") {
        const input = ReturnRoundSchema.parse(await readJson(request, 32 * 1024, true));
        const res = await commitWithAuthz((db) =>
          returnForNextRoundInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            input,
          }),
        );
        return jsonResponse({ detail: res.value }, res.viewRevision);
      }

      if (action === "start-holdout") {
        const input = StartHoldoutSchema.parse(await readJson(request, 16 * 1024, true));
        const committed = await commitWithAuthz((db) =>
          startHoldoutInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            input,
          }),
        );
        await advanceEvolutionTasksOnce(taskId).catch((err) =>
          console.error("evalops.evolution.start_holdout_dispatch_failed", err),
        );
        const refreshed = await queryWithAuthz((db) =>
          readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
        );
        return jsonResponse({ detail: refreshed.value }, committed.viewRevision);
      }

      if (action === "sync") {
        const { value: detail } = await queryWithAuthz((db) =>
          readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
        );
        const activeExp = detail.experiments.find(
          (e) => e.status === "dispatched" && e.evalopsJobId,
        );
        if (activeExp?.evalopsJobId) {
          await reconcileJobOnce(activeExp.evalopsJobId).catch(() => {});
        }
        await advanceEvolutionTasksOnce(taskId).catch(() => {});
        const refreshed = await queryWithAuthz((db) =>
          readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
        );
        return jsonResponse({ detail: refreshed.value }, refreshed.viewRevision);
      }

      if (action === "retry-baseline") {
        const body = retryBaselineBodySchema.parse(await readJson(request, 16 * 1024, true));
        const committed = await commitWithAuthz((db) =>
          retryFailedBaselineInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            expectedRevision: body.expectedRevision,
          }),
        );
        await advanceEvolutionTasksOnce(taskId).catch(() => {});
        const refreshed = await queryWithAuthz((db) =>
          readEvolutionTaskDetail(db, scope, taskId, auth.isPlatformAdmin),
        );
        return jsonResponse({ detail: refreshed.value }, committed.viewRevision);
      }

      if (action === "reject") {
        const input = RejectCandidateSchema.parse(await readJson(request, 32 * 1024, true));
        const res = await commitWithAuthz((db) =>
          rejectCandidateInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            input,
          }),
        );
        return jsonResponse({ detail: res.value }, res.viewRevision);
      }

      if (action === "cancel") {
        const input = CancelTaskSchema.parse(await readJson(request, 32 * 1024, true));
        const res = await commitWithAuthz((db) =>
          cancelEvolutionTaskInTx({
            db,
            scope,
            actor: auth.actor,
            isPlatformAdmin: auth.isPlatformAdmin,
            taskId,
            input,
          }),
        );
        if (res.value.activeJobId) {
          await handleCancelAfterCommit(auth.context, res.value.activeJobId).catch(() => {});
        }
        return jsonResponse({ detail: res.value.detail }, res.viewRevision);
      }

      if (action === "release") {
        const input = ReleaseEvolutionTaskSchema.parse(await readJson(request, 32 * 1024, true));
        if (!auth.isPlatformAdmin || !auth.platformContext) {
          reject(
            "forbidden",
            "当前操作需要平台管理员（PromptOps 发布）权限，请联系平台管理员在人工复核后执行发布或回滚。",
          );
        }
        const res = await executeControlledReleaseFlow({
          platformContext: auth.platformContext,
          scope,
          actor: auth.actor,
          isPlatformAdmin: auth.isPlatformAdmin,
          taskId,
          input,
          query: queryWithAuthz,
          commit: (work) => commitWithAuthz(work, true),
          signal: request.signal,
        });
        return jsonResponse({ detail: res.value }, res.viewRevision);
      }

      if (action === "rollback") {
        const input = RollbackEvolutionTaskSchema.parse(await readJson(request, 32 * 1024, true));
        if (!auth.isPlatformAdmin || !auth.platformContext) {
          reject(
            "forbidden",
            "当前操作需要平台管理员（PromptOps 发布）权限，请联系平台管理员执行回滚。",
          );
        }
        const res = await executeControlledRollbackFlow({
          platformContext: auth.platformContext,
          scope,
          actor: auth.actor,
          isPlatformAdmin: auth.isPlatformAdmin,
          taskId,
          input,
          query: queryWithAuthz,
          commit: (work) => commitWithAuthz(work, true),
          signal: request.signal,
        });
        return jsonResponse(res.value, res.viewRevision);
      }
    }

    reject("not_found");
  } catch (error) {
    await recordFailure(
      method === "POST" ? "evalops.evolution.write" : "evalops.evolution.read",
      error,
      actor,
    );
    throw error;
  }
}

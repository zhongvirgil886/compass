import "server-only";
import { z } from "zod";
import { uuid } from "../../contracts/web";
import type { EvalBindingDraft } from "../../contracts/evalops-execution";
import { execute, recordFailure, type WebUseCases } from "../composition";
import { createEvalAgentClient } from "../modules/evalops/execution/agent-client";
import {
  executeJobCommand,
  executeReportCommand,
  handleCancelAfterCommit,
  handleCreatePostCommit,
  handleRegradeJobFlow,
  handleRetryFailedFlow,
  handleRetryTrialFlow,
  handleSubmitReviewFlow,
  jobCommandSchema,
  reportCommandSchema,
} from "../modules/evalops/execution/commands";
import { reconcileJobOnce } from "../modules/evalops/execution/coordinator";
import {
  exportReportFile,
  isJobRestrictedHoldout,
  listJobs,
  listReports,
  readComparePairDetail,
  readExecutionOptions,
  readJobDetail,
  readReportDetail,
  readTrialDetail,
} from "../modules/evalops/execution/queries";
import { readReportAnalytics } from "../modules/evalops/execution/analytics";
import { listExperiments } from "../modules/evalops/execution/experiments";
import { evalSources } from "../modules/evalops/sources";
import type { SqlClient } from "../platform/db";
import { reject } from "../platform/errors";
import { jsonResponse, privateHeaders, readJson } from "./responses";

const inflightReconcile = new Map<string, Promise<void>>();
function triggerBackgroundReconcile(jobId: string) {
  if (inflightReconcile.has(jobId)) return;
  const task = reconcileJobOnce(jobId)
    .catch((err) => {
      console.error("evalops.sse.reconcile_failed", err);
    })
    .finally(() => {
      inflightReconcile.delete(jobId);
    });
  inflightReconcile.set(jobId, task);
}

const jobListFilter = z.strictObject({
  experimentId: uuid.optional(),
  q: z.string().trim().max(200).optional(),
  status: z.string().trim().max(40).optional(),
  mode: z.enum(["single", "compare"]).optional(),
  origin: z.enum(["all", "experiment", "evolution"]).optional(),
});

const reportListFilter = z.strictObject({
  q: z.string().trim().max(200).optional(),
  recommendation: z.enum(["PASS", "REVIEW", "BLOCK", "INVALID", "go", "hold", "no_go"]).optional(),
  mode: z.enum(["single", "compare"]).optional(),
  rangeDays: z.coerce.number().int().min(1).max(365).optional(),
  origin: z.enum(["all", "experiment", "evolution"]).optional(),
});

const attemptQuery = z.strictObject({
  attempt: z.coerce.number().int().positive().max(100).optional(),
});

const reportDetailQuery = z.strictObject({
  revision: z.coerce.number().int().positive().max(1000).optional(),
});

const reportExportQuery = z.strictObject({
  format: z.enum(["md", "json"]).default("md"),
  revision: z.coerce.number().int().positive().max(1000).optional(),
});

function mapAgentAssets(
  raw: Awaited<ReturnType<ReturnType<typeof createEvalAgentClient>["executionAssets"]>>,
) {
  return {
    models: raw.models.map((m) => ({
      providerId: m.provider_id,
      catalogId: m.catalog_id,
      apiModel: m.api_model,
      vendor: m.vendor,
      kind: m.kind,
      adapter: m.adapter,
      chatVisible: m.chat_visible,
      hasPricing: m.has_pricing,
    })),
    promptSnapshots: raw.promptops_snapshots.map((s) => ({
      snapshotNo: s.snapshot_no,
      generationId: s.generation_id,
      label: s.label,
      createdAt: s.created_at,
      compatible: s.compatible,
    })),
  };
}

export async function handleEvalExecution(
  request: Request,
  token: string,
  scope: { tenantId: string; workspaceId: string },
  route: string,
  params: Record<string, string>,
): Promise<Response> {
  const method = request.method;
  let actor: string | undefined;

  const jobDetailMatch = route.match(/^evalops\/jobs\/([^/]+)$/);
  const jobStreamMatch = route.match(/^evalops\/jobs\/([^/]+)\/stream$/);
  const trialDetailMatch = route.match(/^evalops\/jobs\/([^/]+)\/trials\/([^/]+)$/);
  const pairDetailMatch = route.match(/^evalops\/jobs\/([^/]+)\/pairs\/([^/]+)$/);
  const reportDetailMatch = route.match(/^evalops\/reports\/([^/]+)$/);
  const reportExportMatch = route.match(/^evalops\/reports\/([^/]+)\/export$/);
  const reportAnalyticsMatch = route.match(/^evalops\/reports\/([^/]+)\/analytics$/);

  try {
    // Initial authorization + session lock metadata (short query TX, released before HTTP)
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
        return {
          context,
          actor: context.actor_user_id,
          sessionId: view.sessionId,
          authzVersion: view.authzVersion,
        };
      },
    );
    actor = auth.actor;
    const agentClient = createEvalAgentClient(auth.context, request.signal);
    const verifySession = async (queries: WebUseCases["queries"], lock?: SqlClient) => {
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
      )
        reject("forbidden");
    };

    // Only fetch source authorizations for the relevant partition(s), outside the write transaction.
    const releaseAvailability = async (
      selection: EvalBindingDraft | { sourceJobId: string } | "options",
    ) => {
      const { value: ids } = await execute(token, "query", async ({ db }) => {
        const filter =
          selection === "options"
            ? { sql: "m.partition='validation'", values: [] }
            : "sourceJobId" in selection
              ? {
                  sql: `EXISTS (SELECT 1 FROM web.evalops_job_binding b
                 WHERE b.tenant_id=m.tenant_id AND b.workspace_id=m.workspace_id
                   AND b.job_id=$3 AND b.set_id=m.set_id AND b.set_version=m.version AND b.partition=m.partition)`,
                  values: [selection.sourceJobId],
                }
              : {
                  sql: "m.set_id=$3 AND m.version=$4 AND m.partition=$5",
                  values: [selection.setId, selection.setVersion, selection.partition],
                };
        const { rows } = await db.query<{ task_id: string }>(
          `SELECT DISTINCT c.task_id FROM web.evalops_set_release_member m
           JOIN web.evalops_case c USING (tenant_id, workspace_id, case_id, case_version)
           WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND c.source_kind='run' AND c.task_id IS NOT NULL AND ${filter.sql}`,
          [scope.tenantId, scope.workspaceId, ...filter.values],
        );
        return rows.map((r) => r.task_id);
      });
      return evalSources(auth.context, request.signal).availability(ids);
    };

    // 1. GET /evalops/jobs/options
    if (route === "evalops/jobs/options" && method === "GET") {
      z.strictObject({}).parse(params);
      const [rawAssets, available] = await Promise.all([
        agentClient.executionAssets(),
        releaseAvailability("options"),
      ]);
      const assets = mapAgentAssets(rawAssets);
      const result = await execute(token, "query", async ({ db, queries }) => {
        await verifySession(queries);
        const ctx = { db, scope, actor: auth.actor, available };
        return readExecutionOptions(ctx, assets);
      });
      return jsonResponse(result.value, result.viewRevision);
    }

    if (route === "evalops/jobs/experiments" && method === "GET") {
      z.strictObject({}).parse(params);
      const result = await execute(token, "query", ({ db }) => listExperiments({ db, scope }));
      return jsonResponse(result.value, result.viewRevision);
    }

    // 2. GET /evalops/jobs
    if (route === "evalops/jobs" && method === "GET") {
      const f = jobListFilter.parse(params);
      const result = await execute(token, "query", ({ db }) => listJobs(db, scope, f));
      return jsonResponse(result.value, result.viewRevision);
    }

    // 3. GET /evalops/jobs/:id/stream (SSE with X-Compass-View-Revision & per-tick auth check)
    if (jobStreamMatch && method === "GET") {
      const jobId = uuid.parse(jobStreamMatch[1]);
      z.strictObject({}).parse(params);

      // Verify job exists before opening SSE stream
      await execute(token, "query", ({ db }) => readJobDetail(db, scope, jobId));

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let lastDigest = "";
          let lastHeartbeat = Date.now();
          let closed = false;

          const safeEnqueue = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              closed = true;
            }
          };

          const onAbort = () => {
            closed = true;
          };
          request.signal.addEventListener("abort", onAbort);

          try {
            while (!closed && !request.signal.aborted) {
              // Per-tick live permission check
              const { value: detail } = await execute(token, "query", async ({ db, queries }) => {
                const view = await queries.session(token, scope);
                if (!view.capabilities.includes("evalops.manage")) reject("forbidden");
                return readJobDetail(db, scope, jobId);
              });

              const digest = JSON.stringify({
                status: detail.job.status,
                completed: detail.job.completedTrials,
                review: detail.job.reviewPendingCount,
                failed: detail.job.infraFailedCount,
                tokens: detail.job.usedTokens,
                reportRev: detail.job.reportRevision,
                items: detail.items.map((i) => [
                  i.itemId,
                  i.status,
                  i.gradingStatus,
                  i.latestJudgment?.judgmentId ?? null,
                ]),
              });

              if (digest !== lastDigest) {
                lastDigest = digest;
                safeEnqueue(`event: snapshot\ndata: ${JSON.stringify(detail)}\n\n`);
                lastHeartbeat = Date.now();
              } else if (Date.now() - lastHeartbeat >= 15_000) {
                safeEnqueue(`: heartbeat\n\n`);
                lastHeartbeat = Date.now();
              }

              if (
                ["completed", "partial_failed", "review_required", "failed", "cancelled"].includes(
                  detail.job.status,
                )
              ) {
                safeEnqueue(
                  `event: done\ndata: ${JSON.stringify({ status: detail.job.status })}\n\n`,
                );
                break;
              }

              // Non-blocking deduped background reconciliation keeps 2s snapshots & 15s heartbeats responsive
              if (["queued", "running"].includes(detail.job.status)) {
                triggerBackgroundReconcile(jobId);
              }

              await new Promise((r) => setTimeout(r, 2000));
            }
          } catch {
            safeEnqueue(`event: error\ndata: ${JSON.stringify({ code: "stream_closed" })}\n\n`);
          } finally {
            request.signal.removeEventListener("abort", onAbort);
            if (!closed) {
              try {
                controller.close();
              } catch {
                // ignore
              }
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          ...privateHeaders,
          "Content-Type": "text/event-stream; charset=utf-8",
          "X-Accel-Buffering": "no",
          ...(initialViewRev ? { "X-Compass-View-Revision": initialViewRev } : {}),
        },
      });
    }

    // 4. GET /evalops/jobs/:id
    if (jobDetailMatch && route !== "evalops/jobs/options" && method === "GET") {
      const jobId = uuid.parse(jobDetailMatch[1]);
      z.strictObject({}).parse(params);
      const result = await execute(token, "query", ({ db }) => readJobDetail(db, scope, jobId));
      return jsonResponse(result.value, result.viewRevision);
    }

    // 5. GET /evalops/jobs/:id/trials/:itemId (Pre-check Holdout BEFORE calling Agent!)
    if (trialDetailMatch && method === "GET") {
      const jobId = uuid.parse(trialDetailMatch[1]);
      const itemId = uuid.parse(trialDetailMatch[2]);
      const q = attemptQuery.parse(params);
      const { value: isHoldout } = await execute(token, "query", ({ db }) =>
        isJobRestrictedHoldout(db, scope, jobId),
      );
      if (isHoldout) {
        reject(
          "forbidden",
          "Holdout（test）终检分区禁止查看逐题样本与轨迹明细，请仅依据聚合通过率与门禁结果决策。",
        );
      }
      let agentDetail = null;
      try {
        agentDetail = await agentClient.trialDetail(itemId, q.attempt);
      } catch {
        // Trial might still be pending before dispatch; show Web metadata cleanly.
      }
      const result = await execute(token, "query", ({ db }) =>
        readTrialDetail(db, scope, jobId, itemId, agentDetail, q.attempt),
      );
      return jsonResponse(result.value, result.viewRevision);
    }

    // 6. GET /evalops/jobs/:id/pairs/:pairKey (Pre-check Holdout BEFORE calling Agent!)
    if (pairDetailMatch && method === "GET") {
      const jobId = uuid.parse(pairDetailMatch[1]);
      const pairKey = decodeURIComponent(pairDetailMatch[2]);
      z.strictObject({}).parse(params);

      const { value: isHoldout } = await execute(token, "query", ({ db }) =>
        isJobRestrictedHoldout(db, scope, jobId),
      );
      if (isHoldout) {
        reject(
          "forbidden",
          "Holdout（test）终检分区禁止查看逐题对比明细，请仅依据聚合门禁指标决策。",
        );
      }

      const { value: jobDetail } = await execute(token, "query", ({ db }) =>
        readJobDetail(db, scope, jobId),
      );
      const pair = jobDetail.pairs.find((p) => p.pairKey === pairKey);
      if (!pair) reject("not_found", "对比样本对不存在。");

      const [detA, detB] = await Promise.all([
        agentClient.trialDetail(pair.itemA.itemId).catch(() => null),
        agentClient.trialDetail(pair.itemB.itemId).catch(() => null),
      ]);
      const result = await execute(token, "query", ({ db }) =>
        readComparePairDetail(db, scope, jobId, pairKey, detA, detB),
      );
      return jsonResponse(result.value, result.viewRevision);
    }

    // 7. POST /evalops/jobs (unified command gateway)
    if (route === "evalops/jobs" && method === "POST") {
      z.strictObject({}).parse(params);
      const cmd = jobCommandSchema.parse(await readJson(request, 256 * 1024, true));

      // Shared command commit helper enforcing FOR SHARE + live authzVersion + fresh viewRevision
      const commitWithAuthz = <T>(work: (db: SqlClient) => Promise<T>) =>
        execute(token, "command", async ({ db, queries }) => {
          await verifySession(queries, db);
          return work(db);
        });

      // Commands that perform Agent HTTP outside DB transactions, then commit inside FOR SHARE tx
      if (cmd.action === "retry_trial") {
        const res = await handleRetryTrialFlow({
          trusted: auth.context,
          scope,
          actor: auth.actor,
          jobId: cmd.jobId,
          itemId: cmd.itemId,
          commit: commitWithAuthz,
        });
        return jsonResponse(res.value, res.viewRevision);
      }
      if (cmd.action === "retry_failed") {
        const res = await handleRetryFailedFlow({
          trusted: auth.context,
          scope,
          actor: auth.actor,
          jobId: cmd.jobId,
          maxTokens: cmd.maxTokens,
          maxCostMicrousd: cmd.maxCostMicrousd,
          commit: commitWithAuthz,
        });
        return jsonResponse(res.value, res.viewRevision);
      }
      if (cmd.action === "submit_review") {
        const res = await handleSubmitReviewFlow({
          trusted: auth.context,
          scope,
          actor: auth.actor,
          jobId: cmd.jobId,
          itemId: cmd.itemId,
          ratings: cmd.ratings,
          semanticFlags: cmd.semanticFlags,
          assessments: cmd.assessments,
          overrideVerdict: cmd.overrideVerdict,
          rationale: cmd.rationale,
          commit: commitWithAuthz,
        });
        return jsonResponse(res.value, res.viewRevision);
      }
      if (cmd.action === "regrade") {
        const res = await handleRegradeJobFlow({
          trusted: auth.context,
          scope,
          actor: auth.actor,
          jobId: cmd.jobId,
          note: cmd.note,
          commit: commitWithAuthz,
        });
        return jsonResponse(res.value, res.viewRevision);
      }

      // Commands needing Agent execution assets & run availability BEFORE TX
      let assets = {
        models: [] as ReturnType<typeof mapAgentAssets>["models"],
        promptSnapshots: [] as ReturnType<typeof mapAgentAssets>["promptSnapshots"],
      };
      let available = new Map<string, { run_id: string; revision: string; run_ids: string[] }>();

      if (cmd.action === "prepare_clone") {
        await execute(token, "query", async ({ db }) => {
          if (await isJobRestrictedHoldout(db, scope, cmd.sourceJobId)) {
            reject("forbidden", "Holdout（test）受控进化终检任务不允许克隆重跑。");
          }
          const { rows: evoCheck } = await db.query<{ is_evo: boolean }>(
            `SELECT (target_config #> '{targetA,evolution}') IS NOT NULL AS is_evo
             FROM web.evalops_job WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
            [scope.tenantId, scope.workspaceId, cmd.sourceJobId],
          );
          if (evoCheck[0]?.is_evo) {
            reject("forbidden", "受控进化子运行请通过受控进化任务页管理，不支持克隆为普通实验。");
          }
        });
      }

      if (
        cmd.action === "preflight" ||
        cmd.action === "create" ||
        cmd.action === "save_experiment" ||
        cmd.action === "prepare_clone"
      ) {
        const [rawAssets, refs] = await Promise.all([
          agentClient.executionAssets(),
          releaseAvailability(cmd.action === "prepare_clone" ? cmd : cmd.bindings[0]),
        ]);
        assets = mapAgentAssets(rawAssets);
        available = refs;
      }

      const mode =
        cmd.action === "preflight" || cmd.action === "prepare_clone" ? "query" : "command";
      const result = await execute(token, mode, async ({ db, queries }) => {
        await verifySession(queries, mode === "command" ? db : undefined);
        return executeJobCommand({
          ctx: { db, scope, actor: auth.actor, available },
          trusted: auth.context,
          command: cmd,
          agentAssets: assets,
        });
      });

      // Post-commit external IO outside TX
      if (cmd.action === "create" && result.value.postCommitJobId) {
        await handleCreatePostCommit(result.value.postCommitJobId);
        const refreshed = await execute(token, "query", ({ db }) =>
          readJobDetail(db, scope, result.value.postCommitJobId!),
        );
        return jsonResponse(refreshed.value, refreshed.viewRevision);
      }
      if (cmd.action === "cancel" && result.value.postCommitJobId) {
        await handleCancelAfterCommit(auth.context, result.value.postCommitJobId);
        const refreshed = await execute(token, "query", ({ db }) =>
          readJobDetail(db, scope, result.value.postCommitJobId!),
        );
        return jsonResponse(refreshed.value, refreshed.viewRevision);
      }

      return jsonResponse(result.value.result, result.viewRevision);
    }

    // 8. GET /evalops/reports
    if (route === "evalops/reports" && method === "GET") {
      const f = reportListFilter.parse(params);
      const result = await execute(token, "query", ({ db }) => listReports(db, scope, f));
      return jsonResponse(result.value, result.viewRevision);
    }

    // 9. GET /evalops/reports/:id/export (JSON wrapper for session.download())
    if (reportExportMatch && method === "GET") {
      const reportId = uuid.parse(reportExportMatch[1]);
      const q = reportExportQuery.parse(params);
      const result = await execute(token, "query", ({ db }) =>
        exportReportFile(db, scope, reportId, q.format, q.revision),
      );
      return jsonResponse(result.value, result.viewRevision);
    }

    // 9b. GET /evalops/reports/:id/analytics (business-dimension pivot facts, Holdout-redacted)
    if (reportAnalyticsMatch && method === "GET") {
      const reportId = uuid.parse(reportAnalyticsMatch[1]);
      const q = reportDetailQuery.parse(params);
      const result = await execute(token, "query", ({ db }) =>
        readReportAnalytics(db, scope, reportId, q.revision),
      );
      return jsonResponse(result.value, result.viewRevision);
    }

    // 10. GET /evalops/reports/:id
    if (reportDetailMatch && method === "GET") {
      const reportId = uuid.parse(reportDetailMatch[1]);
      const q = reportDetailQuery.parse(params);
      const result = await execute(token, "query", ({ db }) =>
        readReportDetail(db, scope, reportId, q.revision),
      );
      return jsonResponse(result.value, result.viewRevision);
    }

    // 11. POST /evalops/reports
    if (route === "evalops/reports" && method === "POST") {
      z.strictObject({}).parse(params);
      const cmd = reportCommandSchema.parse(await readJson(request, 65536, true));
      const result = await execute(token, "command", async ({ db, queries }) => {
        await verifySession(queries, db);
        return executeReportCommand({
          ctx: { db, scope, actor: auth.actor, available: new Map() },
          command: cmd,
        });
      });
      return jsonResponse(result.value, result.viewRevision);
    }

    reject("not_found");
  } catch (error) {
    await recordFailure(
      method === "POST" ? "evalops.execution.write" : "evalops.execution.read",
      error,
      actor,
    );
    throw error;
  }
}

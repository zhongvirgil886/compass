import "server-only";
import { isModelContract } from "../../../../contracts/model-contract";
import type { components } from "../../../../generated/api";
import { boundedJson, fetchAgent } from "../../../agent-transport";
import { ApplicationError, reject } from "../../../platform/errors";
import type { TrustedModelContext } from "../../models/public";

export type AgentExecutionAssets = components["schemas"]["EvalExecutionAssets"];
export type AgentTrialBatchRequest = components["schemas"]["EvalTrialBatchRequest"];
export type AgentTrialBatchResponse = components["schemas"]["EvalTrialBatchResponse"];
export type AgentTrialPollRequest = components["schemas"]["EvalTrialPollRequest"];
export type AgentTrialPollResponse = components["schemas"]["EvalTrialPollResponse"];
export type AgentTrialDetailResponse = components["schemas"]["EvalTrialDetailResponse"];
export type AgentTrialRetryResponse = components["schemas"]["EvalTrialRetryResponse"];
export type AgentJobRetryRequest = components["schemas"]["EvalJobRetryRequest"];
export type AgentJobRetryResponse = components["schemas"]["EvalJobRetryResponse"];
export type AgentJobCancelRequest = components["schemas"]["EvalJobCancelRequest"];
export type AgentJobCancelResponse = components["schemas"]["EvalJobCancelResponse"];
export type AgentJudgeRequest = components["schemas"]["EvalJudgeRequest"];
export type AgentJudgeResponse = components["schemas"]["EvalJudgeResponse"];
export type AgentPromptAssetsResponse = components["schemas"]["EvalPromptAssetsResponse"];
export type AgentPromptAssetContentResponse =
  components["schemas"]["EvalPromptAssetContentResponse"];
export type AgentEvolutionDiagnoseRequest = components["schemas"]["EvalEvolutionDiagnoseRequest"];
export type AgentEvolutionDiagnoseResponse = components["schemas"]["EvalEvolutionDiagnoseResponse"];
export type AgentEvolutionGenerateRequest = components["schemas"]["EvalEvolutionGenerateRequest"];
export type AgentEvolutionGenerateResponse = components["schemas"]["EvalEvolutionGenerateResponse"];
export type AgentEvalRunsResponse = components["schemas"]["EvalRuns"];
export type AgentRunFeedbackContext = components["schemas"]["RunFeedbackContext"];
export type AgentPromptControlledRelease = components["schemas"]["PromptControlledRelease"];
export type AgentPromptControlledRollback = components["schemas"]["PromptControlledRollback"];
export type AgentPromptReceipt = components["schemas"]["PromptReceipt"];

type ContractName =
  | "EvalExecutionAssets"
  | "EvalTrialBatchResponse"
  | "EvalTrialPollResponse"
  | "EvalTrialDetailResponse"
  | "EvalTrialRetryResponse"
  | "EvalJobRetryResponse"
  | "EvalJobCancelResponse"
  | "EvalJudgeResponse"
  | "EvalPromptAssetsResponse"
  | "EvalPromptAssetContentResponse"
  | "EvalEvolutionDiagnoseResponse"
  | "EvalEvolutionGenerateResponse"
  | "EvalRuns"
  | "RunFeedbackContext"
  | "PromptReceipt";

const MAX_BATCH_TRIALS = 25;
const MAX_BATCH_BYTES = 1024 * 1024; // 1MB safety margin under Agent's 2MB route cap

const unavailable = (msg = "评测执行引擎暂时不可用，请稍后重试。") =>
  new ApplicationError("unavailable", msg);

export function createEvalAgentClient(context: TrustedModelContext, signal?: AbortSignal) {
  if (context.scope.kind !== "tenant" || context.purpose !== "evalops") {
    reject("forbidden");
  }

  async function call<T>(
    path: string,
    schema: ContractName,
    options: { method?: "GET" | "POST"; input?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const credential = process.env.COMPASS_AGENT_SERVICE_TOKEN;
    if (!credential) throw unavailable("未配置 Agent 服务凭据。");
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 20_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetchAgent(
        {
          context,
          path: `/v1/evalops/${path}`,
          method: options.method ?? (options.input !== undefined ? "POST" : "GET"),
          input: options.input,
        },
        credential,
        combined,
      );
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
        await response.body?.cancel();
        if (response.status === 401) reject("unauthenticated");
        if (response.status === 403) reject("forbidden");
        if (response.status === 404) reject("not_found");
        if (response.status === 409) reject("conflict", "当前试次或模型状态不允许此操作。");
        if (response.status === 422) reject("validation_failed", "试次或裁判参数不符合契约要求。");
        throw unavailable();
      }
      const data = await boundedJson(response, unavailable);
      if (!isModelContract(schema, data)) {
        throw unavailable("评测引擎返回契约不兼容。");
      }
      return data as T;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw unavailable();
    }
  }

  return {
    executionAssets(): Promise<AgentExecutionAssets> {
      return call<AgentExecutionAssets>("execution-assets", "EvalExecutionAssets", {
        method: "GET",
        timeoutMs: 12_000,
      });
    },

    async submitTrialsChunked(req: AgentTrialBatchRequest): Promise<AgentTrialBatchResponse> {
      const accepted_ids: string[] = [];
      const existing_ids: string[] = [];
      let chunk: AgentTrialBatchRequest["trials"] = [];
      let chunkBytes = 256;

      const flush = async () => {
        if (!chunk.length) return;
        const res = await call<AgentTrialBatchResponse>("trials/batch", "EvalTrialBatchResponse", {
          method: "POST",
          input: {
            job_id: req.job_id,
            max_concurrency: req.max_concurrency,
            max_tokens: req.max_tokens,
            max_cost_microusd: req.max_cost_microusd,
            trials: chunk,
          },
          timeoutMs: 30_000,
        });
        accepted_ids.push(...res.accepted_ids);
        existing_ids.push(...res.existing_ids);
        chunk = [];
        chunkBytes = 256;
      };

      for (const trial of req.trials) {
        const size = Buffer.byteLength(JSON.stringify(trial), "utf8");
        if (
          chunk.length >= MAX_BATCH_TRIALS ||
          (chunk.length > 0 && chunkBytes + size > MAX_BATCH_BYTES)
        ) {
          await flush();
        }
        chunk.push(trial);
        chunkBytes += size;
      }
      await flush();

      return { job_id: req.job_id, accepted_ids, existing_ids };
    },

    pollTrials(req: AgentTrialPollRequest): Promise<AgentTrialPollResponse> {
      return call<AgentTrialPollResponse>("trials/poll", "EvalTrialPollResponse", {
        method: "POST",
        input: req,
        timeoutMs: 15_000,
      });
    },

    trialDetail(trialId: string, attempt?: number): Promise<AgentTrialDetailResponse> {
      const qs = attempt !== undefined ? `?attempt=${attempt}` : "";
      return call<AgentTrialDetailResponse>(
        `trials/${encodeURIComponent(trialId)}${qs}`,
        "EvalTrialDetailResponse",
        { method: "GET", timeoutMs: 20_000 },
      );
    },

    retryTrial(trialId: string): Promise<AgentTrialRetryResponse> {
      return call<AgentTrialRetryResponse>(
        `trials/${encodeURIComponent(trialId)}/retry`,
        "EvalTrialRetryResponse",
        { method: "POST", input: {}, timeoutMs: 15_000 },
      );
    },

    retryJob(
      jobId: string,
      req: Partial<AgentJobRetryRequest> = {},
    ): Promise<AgentJobRetryResponse> {
      return call<AgentJobRetryResponse>(
        `jobs/${encodeURIComponent(jobId)}/retry`,
        "EvalJobRetryResponse",
        {
          method: "POST",
          input: {
            max_tokens: req.max_tokens ?? null,
            max_cost_microusd: req.max_cost_microusd ?? null,
          },
          timeoutMs: 20_000,
        },
      );
    },

    cancelJob(jobId: string, req: AgentJobCancelRequest): Promise<AgentJobCancelResponse> {
      return call<AgentJobCancelResponse>(
        `jobs/${encodeURIComponent(jobId)}/cancel`,
        "EvalJobCancelResponse",
        { method: "POST", input: req, timeoutMs: 15_000 },
      );
    },

    judge(req: AgentJudgeRequest): Promise<AgentJudgeResponse> {
      return call<AgentJudgeResponse>("judge", "EvalJudgeResponse", {
        method: "POST",
        input: req,
        timeoutMs: 90_000,
      });
    },

    promptAssets(snapshotNo?: number | null): Promise<AgentPromptAssetsResponse> {
      const qs =
        snapshotNo !== undefined && snapshotNo !== null ? `?snapshot_no=${snapshotNo}` : "";
      return call<AgentPromptAssetsResponse>(`prompt-assets${qs}`, "EvalPromptAssetsResponse", {
        method: "GET",
        timeoutMs: 15_000,
      });
    },

    promptAssetContent(
      snapshotNo: number,
      assetPath: string,
    ): Promise<AgentPromptAssetContentResponse> {
      const qs = new URLSearchParams({
        snapshot_no: String(snapshotNo),
        path: assetPath,
      }).toString();
      return call<AgentPromptAssetContentResponse>(
        `prompt-assets/content?${qs}`,
        "EvalPromptAssetContentResponse",
        { method: "GET", timeoutMs: 15_000 },
      );
    },

    diagnoseBadcase(req: AgentEvolutionDiagnoseRequest): Promise<AgentEvolutionDiagnoseResponse> {
      return call<AgentEvolutionDiagnoseResponse>(
        "evolution/diagnose",
        "EvalEvolutionDiagnoseResponse",
        { method: "POST", input: req, timeoutMs: 65_000 },
      );
    },

    generateCandidates(
      req: AgentEvolutionGenerateRequest,
    ): Promise<AgentEvolutionGenerateResponse> {
      return call<AgentEvolutionGenerateResponse>(
        "evolution/generate",
        "EvalEvolutionGenerateResponse",
        { method: "POST", input: req, timeoutMs: 125_000 },
      );
    },

    listAnomalyRuns(limit = 30): Promise<AgentEvalRunsResponse> {
      const qs = new URLSearchParams({
        anomalies_only: "true",
        limit: String(limit),
      }).toString();
      return call<AgentEvalRunsResponse>(`runs?${qs}`, "EvalRuns", {
        method: "GET",
        timeoutMs: 15_000,
      });
    },
  };
}

async function readAgentErrorDetail(response: Response): Promise<string | null> {
  try {
    if (!response.headers.get("content-type")?.includes("application/json")) {
      await response.body?.cancel();
      return null;
    }
    const body = (await response.json()) as { detail?: unknown; message?: unknown };
    if (typeof body.message === "string" && body.message.trim()) return body.message.trim();
    if (typeof body.detail === "string" && body.detail.trim()) return body.detail.trim();
    if (
      body.detail &&
      typeof body.detail === "object" &&
      "message" in body.detail &&
      typeof (body.detail as { message?: unknown }).message === "string"
    ) {
      return String((body.detail as { message: string }).message).trim();
    }
  } catch {
    // ignore parse failure
  }
  return null;
}

export async function fetchRunFeedbackContext(
  context: TrustedModelContext,
  runId: string,
  signal?: AbortSignal,
): Promise<AgentRunFeedbackContext> {
  if (context.scope.kind !== "tenant" || context.purpose !== "analysis_feedback") {
    reject("forbidden");
  }
  const credential = process.env.COMPASS_AGENT_SERVICE_TOKEN;
  if (!credential) throw unavailable("未配置 Agent 服务凭据。");
  const timeout = AbortSignal.timeout(10_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetchAgent(
      {
        context,
        path: `/v1/analysis/runs/${encodeURIComponent(runId)}/feedback-context`,
        method: "GET",
      },
      credential,
      combined,
    );
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      const msg = await readAgentErrorDetail(response);
      if (response.status === 401) reject("unauthenticated");
      if (response.status === 403) reject("forbidden");
      if (response.status === 404) reject("not_found", "未找到该分析运行或无权提交反馈。");
      if (response.status === 409)
        reject("conflict", msg ?? "仅已结束的分析运行支持提交结果反馈。");
      throw unavailable();
    }
    const data = await boundedJson(response, unavailable);
    if (!isModelContract("RunFeedbackContext", data)) {
      throw unavailable("运行上下文返回契约不兼容。");
    }
    return data as AgentRunFeedbackContext;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw unavailable();
  }
}

export async function callPromptOpsControlledRelease(
  context: TrustedModelContext,
  req: AgentPromptControlledRelease,
  signal?: AbortSignal,
): Promise<AgentPromptReceipt> {
  if (context.scope.kind !== "platform" || context.purpose !== "promptops_manage") {
    reject("forbidden");
  }
  const credential = process.env.COMPASS_AGENT_SERVICE_TOKEN;
  if (!credential) throw unavailable("未配置 Agent 服务凭据。");
  const timeout = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetchAgent(
      {
        context,
        path: "/v1/promptops/controlled-release",
        method: "POST",
        input: req,
      },
      credential,
      combined,
    );
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      const msg = await readAgentErrorDetail(response);
      if (response.status === 401) reject("unauthenticated");
      if (response.status === 403) reject("forbidden");
      if (response.status === 404) reject("not_found", msg ?? "目标 PromptOps 资产不存在。");
      if (response.status === 409)
        reject("conflict", msg ?? "目标资产版本已变化或存在未发布草稿。");
      if (response.status === 422)
        reject("validation_failed", msg ?? "候选内容未通过发布护栏校验。");
      throw unavailable();
    }
    const data = await boundedJson(response, unavailable);
    if (!isModelContract("PromptReceipt", data)) {
      throw unavailable("PromptOps 受控发布回执契约不兼容。");
    }
    return data as AgentPromptReceipt;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw unavailable();
  }
}

export async function callPromptOpsControlledRollback(
  context: TrustedModelContext,
  req: AgentPromptControlledRollback,
  signal?: AbortSignal,
): Promise<AgentPromptReceipt> {
  if (context.scope.kind !== "platform" || context.purpose !== "promptops_manage") {
    reject("forbidden");
  }
  const credential = process.env.COMPASS_AGENT_SERVICE_TOKEN;
  if (!credential) throw unavailable("未配置 Agent 服务凭据。");
  const timeout = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetchAgent(
      {
        context,
        path: "/v1/promptops/controlled-rollback",
        method: "POST",
        input: req,
      },
      credential,
      combined,
    );
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      const msg = await readAgentErrorDetail(response);
      if (response.status === 401) reject("unauthenticated");
      if (response.status === 403) reject("forbidden");
      if (response.status === 404) reject("not_found", msg ?? "历史目标版本不存在。");
      if (response.status === 409)
        reject("conflict", msg ?? "目标资产当前生产版本已发生漂移，请确认后再强制回滚。");
      if (response.status === 422)
        reject("validation_failed", msg ?? "历史版本与当前同包上下文不兼容。");
      throw unavailable();
    }
    const data = await boundedJson(response, unavailable);
    if (!isModelContract("PromptReceipt", data)) {
      throw unavailable("PromptOps 精准回滚回执契约不兼容。");
    }
    return data as AgentPromptReceipt;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw unavailable();
  }
}

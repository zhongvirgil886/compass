import "server-only";
import {
  canBind,
  compatible,
  inputProblems,
  requirements,
  type Definition,
} from "../../../../contracts/evalops-policy";
import type {
  EvalBindingDraft,
  EvalClonePrepared,
  EvalExecutionModelOption,
  EvalExecutionPromptOption,
  EvalMetric,
  EvalPreflightBindingSummary,
  EvalPreflightInput,
  EvalPreflightResult,
  EvalTargetConfig,
} from "../../../../contracts/evalops-execution";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";
import { readiness } from "../../../../contracts/evalops-targets";
import { ApplicationError, reject } from "../../../platform/errors";
import { checkExpected, draft, revision } from "../sets/gold";
import { digest, plannedInput } from "../sets/import-validation";
import { readMaterials, readRuntimeMaterials } from "../sets/materials";
import { heads, refs, snapshots, visible, type Context, type Member } from "../sets/state";
import { verifyPublication } from "../standards/dependencies";
import { checkConditions } from "../standards/resolve";
import { readStandards } from "../standards/store";
import { assertReleaseBinding } from "./experiments";
import { selectMembers } from "./sampling";

export interface ResolvedBindingData {
  draft: EvalBindingDraft;
  setName: string;
  setContentDigest: string;
  method: StandardMethod;
  methodVersion: number;
  standardName: string;
  standardDigest: string;
  dependencies: Record<string, string>;
  standardDefinition: Definition;
  outputSchema?: import("../../../../contracts/evalops-output-schema").OutputSchema;
  judgeMode: "rule" | "human" | "llm_judge";
  totalInPartition: number;
  seedUsed: string | null;
  selectedMembers: Array<{
    member: Member;
    gold: NonNullable<Awaited<ReturnType<typeof revision>>>;
    memoryFixtures: Record<string, unknown>[];
    sourceMaterials?: ReturnType<typeof readRuntimeMaterials>;
  }>;
  needsJudgeModel: boolean;
  needsHumanReview: boolean;
  testExposureWarning: string | null;
}

export interface PreflightInternalResult {
  publicResult: EvalPreflightResult;
  resolvedBindings: ResolvedBindingData[];
}

const VALID_MEMORY_TYPES = new Set([
  "business_exception",
  "action_tracking",
  "user_preference",
  "personal_profile",
  "decision_trace",
  "analytical_heuristic",
  "entity_alias",
]);

function memoryType(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (VALID_MEMORY_TYPES.has(v)) return v;
  return null;
}

export function memoryEnvironment(env: Record<string, unknown>): Record<string, unknown> | null {
  const retrieval = env.retrieval as Record<string, unknown> | undefined;
  const types = retrieval?.memory_types;
  if (types == null) return env;
  if (!Array.isArray(types) || types.length > 6) return null;
  const normalized = types.map(memoryType);
  if (normalized.includes(null)) return null;
  return { ...env, retrieval: { ...retrieval, memory_types: normalized } };
}

export function parseStructuredMemoryFixtures(
  materials: Array<{ ref: string; text: string }>,
  expected?: Record<string, unknown> | null,
): {
  fixtures: Record<string, unknown>[];
  error: string | null;
} {
  const fixtures: Record<string, unknown>[] = [];
  for (const mat of materials) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(mat.text);
    } catch {
      return {
        fixtures: [],
        error: `材料 ${mat.ref} 须为包含 records[] 的结构化 JSON。`,
      };
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { records?: unknown }).records)
    ) {
      return { fixtures: [], error: `材料 ${mat.ref} 缺少合法的 records[] 字段。` };
    }
    const records = (parsed as { records: unknown[] }).records;
    for (const rec of records) {
      if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
        return { fixtures: [], error: `材料 ${mat.ref} 的 records 中存在无效语料。` };
      }
      const obj = rec as Record<string, unknown>;
      if (
        typeof obj.item_id !== "string" ||
        !obj.item_id.trim() ||
        obj.item_id.trim().length > 64 ||
        typeof obj.content !== "string" ||
        !obj.content.trim() ||
        [...obj.content.trim()].length > 500
      ) {
        return {
          fixtures: [],
          error: `材料 ${mat.ref} 的语料记录缺少 item_id 或 content，或内容超过长度限制。`,
        };
      }
      const type = memoryType(obj.memory_type);
      if (!type) {
        return { fixtures: [], error: `材料 ${mat.ref} 的语料记录缺少有效的 memory_type。` };
      }
      if (
        obj.version !== undefined &&
        (!Number.isSafeInteger(obj.version) || Number(obj.version) < 1)
      )
        return { fixtures: [], error: `材料 ${mat.ref} 的条目版本应为正整数。` };
      fixtures.push({ ...obj, item_id: obj.item_id.trim(), memory_type: type });
    }
  }
  if (fixtures.length > 100) return { fixtures: [], error: "隔离语料每题最多接受 100 条记录。" };
  const identities = new Set(fixtures.map((f) => JSON.stringify([f.item_id, f.version ?? 1])));
  if (identities.size !== fixtures.length)
    return { fixtures: [], error: "隔离语料包含重复条目与版本。" };
  for (const key of ["relevant", "forbidden", "distractors"]) {
    const refs = expected?.[key];
    if (
      Array.isArray(refs) &&
      refs.some((item) => !identities.has(JSON.stringify([item?.item_id, item?.version])))
    )
      return { fixtures: [], error: "金标准引用的记忆条目或版本在隔离语料中缺失。" };
  }
  return { fixtures, error: null };
}

// The experiment may vary the recall limit without changing the frozen query or material.
export function executionEnvironment(
  method: StandardMethod,
  environment: Record<string, unknown>,
  target: EvalTargetConfig,
  sourceMaterials?: ReturnType<typeof readRuntimeMaterials>,
) {
  if (sourceMaterials && (method === "run_answer" || method === "run_search")) {
    const env = { ...environment };
    delete env.review_level;
    delete env.fixture_refs;
    if (sourceMaterials.length) env.fixture_refs = sourceMaterials.map((m) => m.ref);
    return env;
  }
  if (method !== "search_memory") return environment;
  const normalized = memoryEnvironment(environment);
  if (!normalized) reject("validation_failed", "记忆检索类型无效。");
  if (target.memory_top_k == null) return normalized;
  return {
    ...normalized,
    retrieval: { ...(normalized.retrieval as Record<string, unknown>), k: target.memory_top_k },
  };
}

/** Every grading path must use the same retrieval limit as the submitted trial. */
export function gradingEnvironment(
  item: {
    method: StandardMethod;
    environment: Record<string, unknown>;
    binding_snapshot: { outputSchema?: ResolvedBindingData["outputSchema"] };
  },
  target: EvalTargetConfig,
) {
  const env = executionEnvironment(item.method, item.environment, target);
  const schema = item.binding_snapshot.outputSchema;
  return schema ? { ...env, output_schema: schema } : env;
}

export type TrialSource = {
  method: StandardMethod;
  partition: EvalBindingDraft["partition"];
  environment: Record<string, unknown>;
  source_digest: string | null;
};

export function verifiedTrialSources(scope: Context["scope"], actor: string, trial: TrialSource) {
  if (trial.method !== "run_answer" && trial.method !== "run_search") return [];
  const entries = readRuntimeMaterials(scope, actor, trial.environment, trial.partition);
  if (digest(entries) !== trial.source_digest)
    reject("conflict", "执行材料与启动时不一致，请核对后重新启动。");
  return entries;
}

// Only declared fixture references require local excerpts. Other sources are resolved by live tools.
export function checkSearchSources(
  output: unknown,
  environment: Record<string, unknown>,
  excerpts: ReturnType<typeof readRuntimeMaterials>,
) {
  if (!output || typeof output !== "object" || Array.isArray(output)) return;
  const { required_facts, allowed_sources } = output as Record<string, unknown>;
  if (!Array.isArray(required_facts) || !required_facts.length) return;
  const configured = new Set(
    Array.isArray(environment.fixture_refs) ? environment.fixture_refs : [],
  );
  const available = new Set(excerpts.map((m) => m.ref));
  if (Array.isArray(allowed_sources) && excerpts.some((m) => !allowed_sources.includes(m.ref)))
    reject("validation_failed", "执行材料包含金标准允许范围之外的来源。");
  for (const fact of required_facts) {
    const refs: unknown = fact?.source_refs;
    if (!Array.isArray(refs) || !refs.length) continue;
    const usable = (ref: string) => !configured.has(ref) || available.has(ref);
    if (!(fact.match === "any_of" ? refs.some(usable) : refs.every(usable)))
      reject("validation_failed", "必需事实依赖的环境材料缺少运行授权。");
  }
}

export function bindingProblem(b: EvalBindingDraft): string | null {
  if (!Number.isInteger(b.repeatCount) || b.repeatCount < 1 || b.repeatCount > 3)
    return "每题执行次数应为 1、2 或 3。";
  if (!b.metrics.length || new Set(b.metrics).size !== b.metrics.length)
    return "请至少选择一个统计指标并去除重复项。";
  if (b.repeatCount === 1 && b.metrics.some((m) => m === "pass_at_k" || m === "pass_pow_k"))
    return "Pass@K 和 Pass^K 需要每题至少执行 2 次。";
  if (b.partition === "test" && b.sampleStrategy !== "full") return "测试集只允许全量执行。";
  if (b.sampleStrategy === "stratified_cap") {
    if (!b.sampleCap || !b.sampleSeed?.trim()) return "分层抽样需要上限和固定种子。";
  } else if (b.sampleCap !== undefined || b.sampleSeed !== undefined)
    return "只有分层抽样可以设置上限和种子。";
  if (b.sampleStrategy === "explicit_ids") {
    if (!b.explicitCaseIds?.length || new Set(b.explicitCaseIds).size !== b.explicitCaseIds.length)
      return "请至少选择一道验证题并去除重复题号。";
  } else if (b.explicitCaseIds !== undefined) return "只有指定样本方式可以传入题号。";
  return null;
}

export function targetProblem(
  method: StandardMethod,
  target: EvalTargetConfig,
  judgeProviderId?: string | null,
): string | null {
  if (
    (method !== "route_intent" && target.e01_mode) ||
    (method !== "search_memory" && target.memory_top_k !== undefined)
  )
    return "当前实验参数与评测对象不匹配。";
  if (method === "run_search" || method === "run_answer")
    return target.provider_id ? null : "请选择可用的主执行模型。";
  if (target.prompt_snapshot_no || judgeProviderId)
    return "路由和记忆检索实验不接受提示词或裁判模型。";
  if (target.provider_id && !(method === "route_intent" && target.e01_mode === "flash_only"))
    return "仅在生成模型独立分类时可指定路由模型。";
  return null;
}

function estimatedTokensPerTrial(method: StandardMethod): number {
  switch (method) {
    case "route_intent":
      return 600;
    case "search_memory":
      return 0;
    case "run_search":
      return 4500;
    case "run_answer":
      return 6000;
  }
}

export async function runPreflight(
  ctx: Context,
  input: EvalPreflightInput,
  assets: {
    models: EvalExecutionModelOption[];
    promptSnapshots: EvalExecutionPromptOption[];
    activeJobCount: number;
    maxActiveJobs: number;
  },
): Promise<PreflightInternalResult> {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const resolvedBindings: ResolvedBindingData[] = [];
  const bindingSummaries: EvalPreflightBindingSummary[] = [];

  if (input.bindings.length !== 1) {
    blockers.push("一次实验只能选择一个冻结评测集的一个分区。");
  }
  if (assets.activeJobCount >= assets.maxActiveJobs) {
    blockers.push(
      `当前工作区活跃任务已达上限（${assets.maxActiveJobs}），请等待任务完成后再发起。`,
    );
  }

  if (input.mode !== "single" || input.targetB) blockers.push("一次实验只允许一个被测目标。");
  if (input.targetA.memory_policy === "enabled") blockers.push("独立评测运行禁用线上长期记忆。");

  const modelById = new Map(assets.models.map((m) => [m.providerId, m]));
  const snapByNo = new Map(assets.promptSnapshots.map((s) => [s.snapshotNo, s]));

  const validateTarget = (label: string, target: EvalTargetConfig) => {
    if (target.provider_id) {
      const m = modelById.get(target.provider_id);
      if (!m || m.kind !== "llm" || !m.chatVisible) blockers.push(`${label}所选模型不可用。`);
    }
    if (target.prompt_snapshot_no !== undefined && target.prompt_snapshot_no !== null) {
      const snap = snapByNo.get(target.prompt_snapshot_no);
      if (!snap)
        blockers.push(`${label} 所选 PromptOps 快照 #${target.prompt_snapshot_no} 不存在。`);
      else if (!snap.compatible)
        blockers.push(
          `${label} 所选 PromptOps 快照 #${target.prompt_snapshot_no} 完整性校验失败。`,
        );
    }
  };
  validateTarget("被测目标", input.targetA);

  // Validate Judge provider if selected
  let judgeProvider: EvalExecutionModelOption | null = null;
  if (input.judgeProviderId) {
    judgeProvider = modelById.get(input.judgeProviderId) ?? null;
    if (!judgeProvider || judgeProvider.kind !== "llm") {
      blockers.push("所选裁判模型已停用或不是文本生成模型（LLM）。");
    }
  }

  // Budget checks
  if (input.budget.max_concurrency < 1 || input.budget.max_concurrency > 8) {
    blockers.push("任务并发数必须在 1 到 8 之间。");
  }
  if (input.budget.max_tokens < 1000) {
    blockers.push("Token 预算下限为 1,000。");
  }
  if (input.budget.max_cost_microusd < 10_000) {
    blockers.push("费用预算下限为 $0.01（10,000 microUSD）。");
  }

  let anyNeedsJudgeModel = false;

  let totalCases = 0;
  let totalTrials = 0;
  let estimatedTokens = 0;
  for (const b of input.bindings.length === 1 ? input.bindings : []) {
    const problem = bindingProblem(b);
    if (problem) {
      blockers.push(problem);
      continue;
    }
    try {
      await assertReleaseBinding(ctx, b);
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        !["validation_failed", "conflict", "not_found"].includes(error.code)
      )
        throw error;
      blockers.push(error.message);
      continue;
    }

    const { versions } = await readStandards(ctx, {
      standardId: b.standardId,
      version: b.standardVersion,
    });
    const std = versions[0];
    if (!std || std.status !== "published" || std.retiredAt) {
      blockers.push(
        `标准 ${b.standardId} v${b.standardVersion} 未发布或已停用，请更换已发布标准。`,
      );
      continue;
    }
    let digests: Record<string, string>;
    try {
      digests = await verifyPublication(ctx, std);
    } catch {
      blockers.push(
        `标准「${std.definition.name}」v${std.version} 发布摘要校验未通过，请重新发布。`,
      );
      continue;
    }

    const [head] = await heads(ctx, b.setId);
    if (!head) {
      blockers.push(`评测集 ${b.setId} 不存在。`);
      continue;
    }

    let frozen: Awaited<ReturnType<typeof snapshots>>;
    try {
      frozen = await snapshots(ctx, head, b.setVersion, b.partition);
    } catch {
      blockers.push(
        `评测集「${head.name}」v${b.setVersion} 的 ${b.partition} 分组不存在或未冻结。`,
      );
      continue;
    }

    const inv = frozen.head.invocation;
    if (!canBind(std.definition, inv.method, inv.version)) {
      blockers.push(`标准「${std.definition.name}」与评测集「${head.name}」的评测对象不兼容。`);
      continue;
    }
    const method = inv.method as StandardMethod;
    const partitionMembers = frozen.rows.filter((m) => m.partition === b.partition);
    if (!partitionMembers.length) {
      blockers.push(`评测集「${head.name}」v${b.setVersion} 的 ${b.partition} 分组为空。`);
      continue;
    }

    const target = input.targetA;
    const usesMainModel = method === "run_search" || method === "run_answer";
    const targetIssue = targetProblem(method, target, input.judgeProviderId);
    if (targetIssue) {
      blockers.push(targetIssue);
      continue;
    }

    const { selected, seedUsed } = selectMembers(partitionMembers, {
      strategy: b.sampleStrategy,
      cap: b.sampleCap,
      seed: b.sampleSeed,
      explicitCaseIds: b.explicitCaseIds,
    });
    if (b.sampleStrategy === "explicit_ids" && selected.length !== b.explicitCaseIds?.length) {
      blockers.push("指定样本包含当前验证分区以外的题号，请重新选择。");
      continue;
    }
    if (!selected.length) {
      blockers.push(`评测集「${head.name}」抽样后有效样本为 0。`);
      continue;
    }

    const judgeMode = requirements(std.definition, method).mode;
    const expectedJudge = usesMainModel ? "llm_judge" : "rule";
    if (judgeMode !== expectedJudge || (b.judgeMode && b.judgeMode !== judgeMode)) {
      blockers.push(`请沿用与评测对象匹配的发布判分方式（${expectedJudge}）。`);
      continue;
    }
    const bindingNeedsJudge = judgeMode === "llm_judge";

    const validatedMembers: ResolvedBindingData["selectedMembers"] = [];
    let memberErrorCount = 0;

    for (const m of selected) {
      if (!visible(ctx, m)) {
        blockers.push(
          `评测集「${head.name}」样本 ${m.external_id ?? m.case_id} 来源或材料授权已变化。`,
        );
        memberErrorCount++;
        continue;
      }
      let gold: Awaited<ReturnType<typeof revision>>;
      try {
        gold = await revision(ctx, m);
      } catch (e) {
        const msg = e instanceof ApplicationError ? e.message : "金标签认校验失败";
        blockers.push(`样本 ${m.external_id ?? m.case_id}：${msg}`);
        memberErrorCount++;
        continue;
      }
      const plan = plannedInput(frozen.head, m);
      if (
        !gold ||
        !compatible(inv, gold, std.definition) ||
        plan.reason ||
        plan.answerType !== (m.answer_type ?? undefined) ||
        m.review_status !== "confirmed"
      ) {
        blockers.push(`样本 ${m.external_id ?? m.case_id} 未签认或与标准协议不兼容。`);
        memberErrorCount++;
        continue;
      }

      const effectiveProblems = inputProblems(std.definition, method, gold.expected, m.environment);
      const replay = readiness(
        method,
        m.source_kind,
        m.visible_input.history.length,
        m.environment,
      );
      if (replay.reason) effectiveProblems.push(replay.reason);

      if (effectiveProblems.length) {
        for (const p of effectiveProblems) {
          blockers.push(`样本 ${m.external_id ?? m.case_id}：${p}`);
        }
        memberErrorCount++;
        continue;
      }

      try {
        checkExpected(m, frozen.head, draft(gold));
        checkConditions(gold.expected, [...refs(m, m.environment), ...gold.evidence_refs]);
      } catch {
        blockers.push(`样本 ${m.external_id ?? m.case_id} 金标规则校验未通过。`);
        memberErrorCount++;
        continue;
      }

      let memoryFixtures: Record<string, unknown>[] = [];
      if (method === "search_memory") {
        if (!memoryEnvironment(m.environment)) {
          blockers.push(`E02 样本 ${m.external_id ?? m.case_id} 检索类型无效，最多支持 6 项。`);
          memberErrorCount++;
          continue;
        }
        const fixtureRefs = Array.isArray(m.environment.fixture_refs)
          ? (m.environment.fixture_refs as string[])
          : [];
        if (!fixtureRefs.length) {
          blockers.push(
            `E02 样本 ${m.external_id ?? m.case_id} 缺少 fixture_refs 结构化语料引用。`,
          );
          memberErrorCount++;
          continue;
        }
        try {
          const mats = readMaterials(ctx.scope, ctx.actor, fixtureRefs);
          const parsed = parseStructuredMemoryFixtures(
            mats,
            gold.expected.output as Record<string, unknown> | null,
          );
          if (parsed.error) {
            blockers.push(`E02 样本 ${m.external_id ?? m.case_id}：${parsed.error}`);
            memberErrorCount++;
            continue;
          }
          memoryFixtures = parsed.fixtures;
        } catch (e) {
          const msg = e instanceof ApplicationError ? e.message : "核验材料不可用";
          blockers.push(`E02 样本 ${m.external_id ?? m.case_id}：${msg}`);
          memberErrorCount++;
          continue;
        }
      }

      let sourceMaterials: ReturnType<typeof readRuntimeMaterials> | undefined;
      if (usesMainModel) {
        try {
          sourceMaterials = readRuntimeMaterials(ctx.scope, ctx.actor, m.environment, b.partition);
          if (method === "run_search")
            checkSearchSources(gold.expected.output, m.environment, sourceMaterials);
        } catch (error) {
          if (!(error instanceof ApplicationError)) throw error;
          blockers.push(`样本 ${m.external_id ?? m.case_id} 执行材料不可用。 ${error.message}`);
          memberErrorCount++;
          continue;
        }
      }
      validatedMembers.push({ member: m, gold, memoryFixtures, sourceMaterials });
    }

    if (memberErrorCount > 0) continue;

    // Check test partition exposure warning (BR-39-01: tuning & exposed)
    let testExposureWarning: string | null = null;
    if (b.partition === "test") {
      const familyIds = selected.map((m) => m.family_id || m.case_id);
      const { rows: exposed } = await ctx.db.query<{ cnt: string }>(
        `SELECT count(DISTINCT family_id)::text AS cnt
         FROM web.evalops_family_usage
         WHERE tenant_id=$1 AND workspace_id=$2
           AND purpose IN ('tuning','exposed')
           AND family_id = ANY($3::text[])`,
        [ctx.scope.tenantId, ctx.scope.workspaceId, familyIds],
      );
      const exposedCount = Number(exposed[0]?.cnt ?? 0);
      if (exposedCount > 0) {
        testExposureWarning = `评测集「${head.name}」的 test 留出集中有 ${exposedCount} 个题目家族曾用于调优（tuning），存在数据泄漏风险。`;
        warnings.push(testExposureWarning);
      } else {
        warnings.push(`评测集「${head.name}」使用 test 正式留出集，建议仅用于发布前最终门禁。`);
      }
    }

    if (bindingNeedsJudge) anyNeedsJudgeModel = true;

    const trialCount = validatedMembers.length * b.repeatCount;
    totalCases += validatedMembers.length;
    totalTrials += trialCount;
    estimatedTokens +=
      trialCount * (estimatedTokensPerTrial(method) + (bindingNeedsJudge ? 1400 : 0));

    resolvedBindings.push({
      draft: b,
      setName: frozen.head.name,
      setContentDigest: frozen.contentDigest,
      method,
      methodVersion: inv.version,
      standardName: std.definition.name,
      standardDigest: digests.definitionDigest,
      dependencies: digests,
      standardDefinition: std.definition,
      ...(inv.output_schema ? { outputSchema: inv.output_schema } : {}),
      judgeMode,
      totalInPartition: partitionMembers.length,
      seedUsed,
      selectedMembers: validatedMembers,
      needsJudgeModel: bindingNeedsJudge,
      needsHumanReview: false,
      testExposureWarning,
    });

    bindingSummaries.push({
      setId: b.setId,
      setVersion: b.setVersion,
      setName: frozen.head.name,
      method,
      partition: b.partition,
      standardId: b.standardId,
      standardVersion: b.standardVersion,
      standardName: std.definition.name,
      judgeMode,
      totalInPartition: partitionMembers.length,
      selectedCount: validatedMembers.length,
      repeatCount: b.repeatCount,
      metrics: b.metrics,
      trialCount,
      needsJudgeModel: bindingNeedsJudge,
      needsHumanReview: false,
      testExposureWarning,
    });
  }

  if (anyNeedsJudgeModel && !judgeProvider) {
    blockers.push(
      "当前包含需要模型裁判（LLM Judge）的评分标准或语义检查项，请先选择可用的裁判模型。",
    );
  }

  const targetAModel = input.targetA.provider_id ? modelById.get(input.targetA.provider_id) : null;
  const costUnknown = Boolean(
    (targetAModel && !targetAModel.hasPricing) ||
    (!targetAModel && resolvedBindings.some((b) => b.method === "route_intent")) ||
    (anyNeedsJudgeModel && judgeProvider && !judgeProvider.hasPricing),
  );
  if (costUnknown) {
    warnings.push(
      "自动路由或所选模型的单价未确定，费用统计将标注为「费用未知」，Token 预算硬熔断仍正常生效。",
    );
  }

  // Rough cost estimate (approx $4 / 1M blended tokens = 4 microUSD/token) when priced
  const estimatedCostMicrousd = costUnknown ? null : estimatedTokens * 4;
  if (estimatedTokens > input.budget.max_tokens) {
    warnings.push(
      `预估消耗约 ${estimatedTokens.toLocaleString()} Tokens，高于当前预算上限 ${input.budget.max_tokens.toLocaleString()}，可能中途触发熔断。`,
    );
  }

  return {
    publicResult: {
      ok: blockers.length === 0,
      blockers: [...new Set(blockers)],
      warnings: [...new Set(warnings)],
      totalCases,
      totalTrials,
      estimatedTokens,
      estimatedCostMicrousd,
      costUnknown,
      needsJudgeModel: anyNeedsJudgeModel,
      needsHumanReview: false,
      bindings: bindingSummaries,
    },
    resolvedBindings,
  };
}

export async function prepareCloneJob(
  ctx: Context,
  sourceJobId: string,
  assets: {
    models: EvalExecutionModelOption[];
    promptSnapshots: EvalExecutionPromptOption[];
  },
): Promise<EvalClonePrepared> {
  const { rows: jobRows } = await ctx.db.query<{
    job_id: string;
    name: string;
    comparison_mode: "single" | "compare";
    target_config: {
      targetA: EvalTargetConfig;
      targetB?: EvalTargetConfig | null;
      judgeProviderId?: string | null;
      description?: string;
    };
    budget_config: { max_concurrency: number; max_tokens: number; max_cost_microusd: number };
    repeat_count: number;
  }>(
    `SELECT job_id, name, comparison_mode, target_config, budget_config, repeat_count
     FROM web.evalops_job
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3`,
    [ctx.scope.tenantId, ctx.scope.workspaceId, sourceJobId],
  );
  const job = jobRows[0];
  if (!job) {
    throw new ApplicationError("not_found", "源评测任务不存在。");
  }

  const { rows: bRows } = await ctx.db.query<{
    set_id: string;
    set_version: number;
    partition: "validation" | "test";
    standard_id: string;
    standard_version: number;
    judge_mode: "rule" | "llm_judge" | "human";
    selected_member_ids: string[];
    binding_snapshot: {
      sampleStrategy?: "full" | "stratified_cap" | "explicit_ids";
      sampleCap?: number | null;
      sampleSeed?: string | null;
      repeatCount?: number;
      metrics: EvalMetric[];
      explicitCaseIds?: string[];
    };
  }>(
    `SELECT set_id, set_version, partition, standard_id, standard_version,
            judge_mode, selected_member_ids, binding_snapshot
     FROM web.evalops_job_binding
     WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3
     ORDER BY created_at ASC`,
    [ctx.scope.tenantId, ctx.scope.workspaceId, sourceJobId],
  );

  if (job.comparison_mode !== "single" || bRows.length !== 1 || !bRows[0].binding_snapshot.metrics)
    reject("conflict", "仅支持复制单评测集实验。");
  const driftWarnings: string[] = [];
  const driftBlockers: string[] = [];
  const modelIds = new Set(assets.models.map((m) => m.providerId));
  const snapNos = new Set(
    assets.promptSnapshots.filter((s) => s.compatible).map((s) => s.snapshotNo),
  );

  const targetA = job.target_config.targetA ?? {};
  const judgeProviderId = job.target_config.judgeProviderId ?? null;

  const checkTarget = (label: string, t: EvalTargetConfig | null) => {
    if (!t) return;
    if (t.provider_id && !modelIds.has(t.provider_id)) {
      driftBlockers.push(`原任务${label}所绑定的模型已停用或移除，请在克隆前重新选择模型。`);
    }
    if (t.prompt_snapshot_no != null && !snapNos.has(t.prompt_snapshot_no)) {
      driftWarnings.push(
        `原任务${label}所绑定的 PromptOps 快照 #${t.prompt_snapshot_no} 不在可用列表中。`,
      );
    }
  };
  checkTarget("目标 A", targetA);
  if (judgeProviderId && !modelIds.has(judgeProviderId)) {
    driftBlockers.push("原任务所选裁判模型已停用，请在克隆前重新选择裁判模型。");
  }

  const bindings: EvalBindingDraft[] = [];
  for (const b of bRows) {
    const { versions } = await readStandards(ctx, {
      standardId: b.standard_id,
      version: b.standard_version,
    });
    const std = versions[0];
    if (!std || std.status !== "published" || std.retiredAt) {
      driftBlockers.push(
        `原任务绑定的评分标准 ${b.standard_id} v${b.standard_version} 已停用，请改选已发布标准。`,
      );
    }
    const [head] = await heads(ctx, b.set_id);
    const explicitCaseIds = b.binding_snapshot.explicitCaseIds;
    if (head) {
      try {
        const frozen = await snapshots(ctx, head, b.set_version, b.partition);
        const memberSet = new Set(b.selected_member_ids ?? []);
        const selected = frozen.rows.filter(
          (m) => m.partition === b.partition && (!memberSet.size || memberSet.has(m.membership_id)),
        );
        const revokedCnt = selected.filter((m) => !visible(ctx, m)).length;
        if (revokedCnt > 0) {
          driftBlockers.push(
            `评测集「${head.name}」中有 ${revokedCnt} 条原样本的材料或来源授权已撤销。`,
          );
        }
      } catch {
        driftWarnings.push(`无法核验原评测集 v${b.set_version} 的最新材料状态。`);
      }
    }
    bindings.push({
      setId: b.set_id,
      setVersion: b.set_version,
      partition: b.partition,
      standardId: b.standard_id,
      standardVersion: b.standard_version,
      judgeMode: b.judge_mode,
      sampleStrategy: b.binding_snapshot?.sampleStrategy ?? "full",
      sampleCap: b.binding_snapshot?.sampleCap ?? undefined,
      sampleSeed: b.binding_snapshot?.sampleSeed ?? undefined,
      ...(explicitCaseIds ? { explicitCaseIds } : {}),
      repeatCount: b.binding_snapshot.repeatCount ?? job.repeat_count,
      metrics: b.binding_snapshot.metrics,
    });
  }

  return {
    draft: {
      name: `${job.name}（复跑）`.slice(0, 120),
      clonedFromJobId: job.job_id,
      mode: job.comparison_mode,
      bindings,
      targetA,
      targetB: null,
      description: job.target_config.description ?? "",
      judgeProviderId,
      budget: job.budget_config,
    },
    driftWarnings,
    driftBlockers,
  };
}

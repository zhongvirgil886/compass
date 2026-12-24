import "server-only";
import type { Definition } from "../../../../contracts/evalops-policy";
import {
  intentCategoryLabels,
  intentSceneLabels,
} from "../../../../contracts/evalops-gold-display";
import type {
  EvalHoldoutSliceSummary,
  EvalPivotDimensionKey,
  EvalPivotDimensionMeta,
  EvalPivotMetricOption,
  EvalReportAnalyticsFact,
  EvalReportAnalyticsResponse,
  EvalReportSnapshot,
} from "../../../../contracts/evalops-execution";
import type { Check, Rating, StandardMethod, Verdict } from "../../../../contracts/evalops-scoring";
import { valueSets, type EvalOption } from "../../../../contracts/evalops-values";
import type { SqlClient } from "../../../platform/db";
import { reject } from "../../../platform/errors";
import { isJobRestrictedHoldout, type BindingSnapshotStorage } from "./queries";

const DIMENSION_LABELS: Record<EvalPivotDimensionKey, string> = {
  intentCategory: "一级意图",
  intentScene: "二级意图场景",
  difficulty: "任务复杂度",
  stratum: "题型分层",
  scene: "业务场景",
  domain: "业务域",
  historyTurns: "对话轮数",
  memoryDependency: "记忆依赖",
  environment: "环境条件",
  risk: "风险类型",
  subsystems: "核心子系统",
  answerType: "回答类型",
};

const MULTI_DIMENSIONS = new Set<EvalPivotDimensionKey>(["risk", "subsystems", "environment"]);

const METHOD_DIMENSION_ORDER: Record<StandardMethod, EvalPivotDimensionKey[]> = {
  route_intent: [
    "intentCategory",
    "difficulty",
    "stratum",
    "historyTurns",
    "intentScene",
    "scene",
    "domain",
    "environment",
    "risk",
    "subsystems",
  ],
  search_memory: [
    "memoryDependency",
    "stratum",
    "difficulty",
    "environment",
    "historyTurns",
    "domain",
    "scene",
    "risk",
    "subsystems",
  ],
  run_search: [
    "stratum",
    "difficulty",
    "scene",
    "domain",
    "historyTurns",
    "environment",
    "risk",
    "subsystems",
  ],
  run_answer: [
    "difficulty",
    "stratum",
    "scene",
    "domain",
    "historyTurns",
    "answerType",
    "risk",
    "subsystems",
    "environment",
    "memoryDependency",
  ],
};

const RUBRIC_FALLBACK_LABELS: Record<string, string> = {
  accuracy: "检索准确性",
  sufficiency: "检索充分性",
  reliability: "执行可靠性",
  ranking: "混合排序质量",
  strategy: "搜索策略与效率",
  completion: "任务完成度",
  correctness: "内容正确性",
  completeness: "内容完整性",
  reasoning: "证据与推理质量",
  delivery: "表达与交付质量",
};

const PART_FALLBACK_LABELS: Record<string, string> = {
  recall: "召回得分",
  precision: "精确率得分",
  order: "排序得分",
  initial: "初判 (JEV)",
  final: "终判 (Final)",
};

const ANSWER_TYPE_LABELS: Record<string, string> = {
  plain: "普通回答",
  evidence: "证据核验",
};

function labelMap(options: readonly EvalOption[]) {
  return new Map(options.map((o) => [o.value, o.label]));
}

const VALUE_MAPS = {
  difficulty: labelMap(valueSets.difficulty),
  scenes: labelMap(valueSets.scenes),
  domain: labelMap(valueSets.domain),
  memory_dependency: labelMap(valueSets.memory_dependency),
  environment: labelMap(valueSets.environment),
  risk: labelMap(valueSets.risk),
  subsystems: labelMap(valueSets.subsystems),
};

const DIFFICULTY_ORDER = new Map(valueSets.difficulty.map((o, i) => [o.label, i]));

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStrings(v: unknown): string[] {
  if (typeof v === "string" && v.trim()) return [v.trim()];
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  }
  return [];
}

function mapLabels(values: string[], map: Map<string, string>): string[] {
  return [...new Set(values.map((v) => map.get(v) ?? v))];
}

function formatTurnsLabel(turns: number | null, useBuckets: boolean): string | null {
  if (turns === null || !Number.isFinite(turns) || turns < 0) return null;
  if (!useBuckets) return turns === 0 ? "0 轮（单轮）" : `${turns} 轮`;
  if (turns === 0) return "0 轮（单轮）";
  if (turns === 1) return "1 轮";
  if (turns <= 3) return "2–3 轮";
  if (turns <= 6) return "4–6 轮";
  if (turns <= 10) return "7–10 轮";
  return "11+ 轮";
}

function turnSortKey(label: string): number {
  const m = label.match(/^(\d+)/);
  return m ? Number(m[1]) : 9999;
}

function percentile(sortedAsc: number[], p: number): number | null {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(sortedAsc.length * p) - 1));
  return sortedAsc[idx];
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function resolvePassScore(
  def: Definition | null | undefined,
  method: StandardMethod,
): number | null {
  if (def?.scoring && typeof (def.scoring as { pass_score?: number }).pass_score === "number") {
    return (def.scoring as { pass_score: number }).pass_score;
  }
  if (method === "route_intent") return 100;
  if (method === "search_memory") return 80;
  return 85;
}

interface FrozenCaseFeatures {
  features: Record<string, unknown>;
  stratum: string;
  answerType: string | null;
  historyTurns: number | null;
}

function extractFrozenFeatures(companion: unknown): Map<string, FrozenCaseFeatures> {
  const map = new Map<string, FrozenCaseFeatures>();
  const comp = asRecord(companion);
  const rows = Array.isArray(comp.rows) ? comp.rows : [];
  for (const raw of rows) {
    const m = asRecord(raw);
    const caseId = typeof m.case_id === "string" ? m.case_id : null;
    if (!caseId) continue;
    const payload = asRecord(m.payload);
    const merged: Record<string, unknown> = {
      ...asRecord(payload.features),
      ...asRecord(m.labels),
      ...asRecord(m.effective_features),
    };
    const vis = asRecord(m.visible_input);
    const history = Array.isArray(vis.history) ? vis.history : [];
    const env = asRecord(m.environment);
    let historyTurns: number | null = null;
    if (env.history_status === "single_turn" && history.length === 0) {
      historyTurns = 0;
    } else if (Array.isArray(vis.history)) {
      historyTurns = history.filter((t) => asRecord(t).role === "user").length;
    } else if (typeof merged.history_turns === "number") {
      historyTurns = merged.history_turns;
    }
    map.set(caseId, {
      features: merged,
      stratum: typeof m.stratum === "string" ? m.stratum.trim() : "",
      answerType: typeof m.answer_type === "string" ? m.answer_type : null,
      historyTurns,
    });
  }
  return map;
}

function sortDimensionValues(
  key: EvalPivotDimensionKey,
  values: string[],
  counts: Map<string, number>,
) {
  if (key === "difficulty") {
    return [...values].sort(
      (a, b) => (DIFFICULTY_ORDER.get(a) ?? 99) - (DIFFICULTY_ORDER.get(b) ?? 99),
    );
  }
  if (key === "historyTurns") {
    return [...values].sort((a, b) => turnSortKey(a) - turnSortKey(b));
  }
  if (key === "intentScene") {
    return [...values].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }
  return [...values].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
}

function buildHoldoutSummaries(
  facts: EvalReportAnalyticsFact[],
  dimensions: EvalPivotDimensionMeta[],
): EvalHoldoutSliceSummary[] {
  const summaries: EvalHoldoutSliceSummary[] = [];
  for (const dim of dimensions) {
    const groups = new Map<string, EvalReportAnalyticsFact[]>();
    for (const f of facts) {
      const vals = f.dimensions[dim.key];
      if (!vals?.length) continue;
      for (const v of vals) {
        const list = groups.get(v) ?? [];
        list.push(f);
        groups.set(v, list);
      }
    }
    const buckets: EvalHoldoutSliceSummary["buckets"] = [];
    for (const key of dim.values) {
      const list = groups.get(key) ?? [];
      // Suppress small buckets (n < 3) on Holdout to prevent single-case reverse engineering.
      if (list.length < 3) continue;
      const judged = list.filter(
        (x) =>
          x.status === "succeeded" &&
          x.gradingStatus === "completed" &&
          x.validity === "valid" &&
          !x.needsHumanReview &&
          (x.verdict === "passed" || x.verdict === "failed"),
      );
      const passed = judged.filter((x) => x.verdict === "passed").length;
      const scores = judged.map((x) => x.score).filter((s): s is number => typeof s === "number");
      const lat = list
        .map((x) => x.latencyMs)
        .filter((ms): ms is number => typeof ms === "number" && ms >= 0)
        .sort((a, b) => a - b);
      buckets.push({
        key,
        trialCount: list.length,
        judgedCount: judged.length,
        passedCount: passed,
        passRate: judged.length > 0 ? round4(passed / judged.length) : null,
        avgScore: scores.length
          ? round1(scores.reduce((sum, v) => sum + v, 0) / scores.length)
          : null,
        p95LatencyMs: percentile(lat, 0.95),
      });
    }
    if (buckets.length >= 2) {
      summaries.push({ dimension: dim.key, label: dim.label, buckets });
    }
  }
  return summaries;
}

export async function readReportAnalytics(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  reportId: string,
  revisionNo?: number,
): Promise<EvalReportAnalyticsResponse> {
  const { rows: repRows } = await db.query<{
    report_id: string;
    job_id: string;
    comparison_mode: "single" | "compare";
    revision: number;
    snapshot_json: EvalReportSnapshot;
  }>(
    `SELECT r.report_id, r.job_id, r.comparison_mode, rr.revision, rr.snapshot_json
     FROM web.evalops_report r
     JOIN web.evalops_report_revision rr
       ON rr.tenant_id = r.tenant_id
      AND rr.workspace_id = r.workspace_id
      AND rr.report_id = r.report_id
      AND rr.revision = COALESCE($4::int, r.latest_revision)
     WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.report_id = $3`,
    [scope.tenantId, scope.workspaceId, reportId, revisionNo ?? null],
  );
  const rep = repRows[0];
  if (!rep) reject("not_found", "评测报告或指定修订不存在。");

  const restrictedHoldout = await isJobRestrictedHoldout(db, scope, rep.job_id);
  const holdoutRedacted = Boolean(restrictedHoldout || rep.snapshot_json?.holdoutRedacted);

  const { rows: bRows } = await db.query<{
    binding_id: string;
    set_id: string;
    set_version: number;
    method: StandardMethod;
    binding_snapshot: BindingSnapshotStorage;
  }>(
    `SELECT binding_id, set_id, set_version, method, binding_snapshot
     FROM web.evalops_job_binding
     WHERE tenant_id = $1 AND workspace_id = $2 AND job_id = $3
     ORDER BY created_at ASC
     LIMIT 1`,
    [scope.tenantId, scope.workspaceId, rep.job_id],
  );
  const binding = bRows[0];
  if (!binding) {
    return {
      reportId: rep.report_id,
      revisionNo: rep.revision,
      method: "run_answer",
      passScore: null,
      holdoutRedacted,
      dimensions: [],
      metrics: [],
      facts: [],
    };
  }

  // Load immutable frozen features from evalops_set_release.companion (never mutable draft table)
  const { rows: relRows } = await db.query<{ companion: unknown }>(
    `SELECT companion
     FROM web.evalops_set_release
     WHERE tenant_id = $1 AND workspace_id = $2 AND set_id = $3 AND version = $4`,
    [scope.tenantId, scope.workspaceId, binding.set_id, binding.set_version],
  );
  const frozenByCaseId = extractFrozenFeatures(relRows[0]?.companion);

  // Load epoch-aligned job items, gold output taxonomy, and judgments as of rr.created_at
  const { rows: itemRows } = await db.query<{
    job_item_id: string;
    variant_id: string;
    case_id: string;
    external_case_ref: string | null;
    stratum: string;
    repeat_index: number;
    execution_status: string;
    grading_status: string | null;
    latency_ms: number | null;
    total_tokens: number;
    question: string | null;
    case_features: Record<string, unknown> | null;
    gold_category_id: string | null;
    gold_scene_id: string | null;
    verdict: string | null;
    validity: string | null;
    score: string | null;
    review_trigger: string | null;
    source_kind: string | null;
    gates_json: Record<string, Check> | null;
    parts_json: Record<string, number | null> | null;
    ratings_json: Record<string, Rating> | null;
  }>(
    `SELECT i.job_item_id, i.variant_id, i.case_id, i.external_case_ref, i.stratum,
            i.repeat_index, i.execution_status, i.grading_status, i.latency_ms, i.total_tokens,
            COALESCE(gr.material_snapshot->'visible_input'->>'question', c.payload->'visible_input'->>'question', c.payload->>'question', '') AS question,
            c.payload->'features' AS case_features,
            gr.expected->'output'->>'category_id' AS gold_category_id,
            gr.expected->'output'->>'scene_id' AS gold_scene_id,
            jg.verdict, jg.validity, jg.score::text, jg.review_trigger, jg.source_kind,
            jg.gates_json, jg.parts_json, jg.ratings_json
     FROM web.evalops_report_revision rr
     JOIN web.evalops_job_item i
       ON i.tenant_id = rr.tenant_id AND i.workspace_id = rr.workspace_id AND i.job_id = $3
     LEFT JOIN web.evalops_gold_revision gr
       ON gr.gold_id = i.gold_id AND gr.expectation_revision = i.expectation_revision
     LEFT JOIN web.evalops_case c
       ON c.tenant_id = i.tenant_id AND c.workspace_id = i.workspace_id
      AND c.case_id = i.case_id AND c.case_version = i.case_version
     LEFT JOIN LATERAL (
       SELECT jg1.*
       FROM web.evalops_judgment jg1
       WHERE jg1.tenant_id = i.tenant_id
         AND jg1.workspace_id = i.workspace_id
         AND jg1.job_item_id = i.job_item_id
         AND jg1.created_at <= rr.created_at
       ORDER BY jg1.judgment_no DESC
       LIMIT 1
     ) jg ON true
     WHERE rr.tenant_id = $1 AND rr.workspace_id = $2
       AND rr.report_id = $4 AND rr.revision = $5
       AND ($6 = 'single' OR i.variant_id = 'candidate')
     ORDER BY i.external_case_ref NULLS LAST, i.case_id, i.repeat_index`,
    [
      scope.tenantId,
      scope.workspaceId,
      rep.job_id,
      rep.report_id,
      rep.revision,
      rep.comparison_mode,
    ],
  );

  // Check whether exact turn counts fit cleanly (<= 8 distinct values) or should be bucketed
  const distinctTurns = new Set<number>();
  for (const r of itemRows) {
    const fz = frozenByCaseId.get(r.case_id);
    if (fz?.historyTurns !== null && fz?.historyTurns !== undefined) {
      distinctTurns.add(fz.historyTurns);
    }
  }
  const useTurnBuckets = distinctTurns.size > 8;

  const standardDef = binding.binding_snapshot?.standardDefinition ?? null;
  const scoringKind = standardDef?.scoring?.kind;
  const rubricNameMap = new Map<string, string>();
  const partNameMap = new Map<string, string>();
  if (standardDef?.scoring?.kind === "rubric") {
    for (const c of standardDef.scoring.criteria) rubricNameMap.set(c.id, c.name);
  } else if (
    standardDef?.scoring?.kind === "weighted_metrics" ||
    standardDef?.scoring?.kind === "weighted"
  ) {
    for (const m of standardDef.scoring.metrics) {
      partNameMap.set(m.id, m.name || PART_FALLBACK_LABELS[m.id] || m.id);
    }
  } else if (standardDef?.scoring?.kind === "retrieval") {
    for (const id of Object.keys(standardDef.scoring.weights)) {
      partNameMap.set(id, PART_FALLBACK_LABELS[id] ?? id);
    }
  }

  const seenRubricIds = new Set<string>();
  const seenPartIds = new Set<string>();

  const facts: EvalReportAnalyticsFact[] = itemRows.map((r) => {
    const fz = frozenByCaseId.get(r.case_id);
    const feat = fz?.features ?? asRecord(r.case_features);

    const dims: Partial<Record<EvalPivotDimensionKey, string[]>> = {};

    // Level-1 & Level-2 intent taxonomy from gold expected output
    if (r.gold_category_id) {
      dims.intentCategory = [intentCategoryLabels[r.gold_category_id] ?? r.gold_category_id];
    }
    if (r.gold_scene_id) {
      const zh = intentSceneLabels[r.gold_scene_id];
      dims.intentScene = [zh ? `${r.gold_scene_id} ${zh}` : r.gold_scene_id];
    }

    // Difficulty (L1..L4)
    const diffVals = mapLabels(asStrings(feat.difficulty), VALUE_MAPS.difficulty);
    if (diffVals.length) dims.difficulty = diffVals;

    // Stratum
    const stratumVal = (r.stratum || fz?.stratum || "").trim();
    if (stratumVal) dims.stratum = [stratumVal];

    // Primary business scene
    const primaryScene = asStrings(feat.scene)[0] ?? asStrings(feat.scenarios)[0];
    if (primaryScene) {
      dims.scene = [VALUE_MAPS.scenes.get(primaryScene) ?? primaryScene];
    }

    // Domain
    const domainVals = mapLabels(asStrings(feat.domain), VALUE_MAPS.domain);
    if (domainVals.length) dims.domain = domainVals;

    // History turns
    const turnsLabel = formatTurnsLabel(fz?.historyTurns ?? null, useTurnBuckets);
    if (turnsLabel) dims.historyTurns = [turnsLabel];

    // Memory dependency
    const memVals = mapLabels(asStrings(feat.memory_dependency), VALUE_MAPS.memory_dependency);
    if (memVals.length) dims.memoryDependency = memVals;

    // Environment
    const envVals = mapLabels(asStrings(feat.environment), VALUE_MAPS.environment);
    if (envVals.length) dims.environment = envVals;

    // Risk tags (explicit empty array => 无风险)
    if (Array.isArray(feat.risk)) {
      const riskVals = mapLabels(asStrings(feat.risk), VALUE_MAPS.risk);
      dims.risk = riskVals.length ? riskVals : ["无风险"];
    }

    // Subsystems
    const subVals = mapLabels(asStrings(feat.subsystems), VALUE_MAPS.subsystems);
    if (subVals.length) dims.subsystems = subVals;

    // Answer type
    if (fz?.answerType) {
      dims.answerType = [ANSWER_TYPE_LABELS[fz.answerType] ?? fz.answerType];
    }

    const needsHumanReview = Boolean(
      r.review_trigger && r.review_trigger !== "judge_failed" && r.source_kind !== "human_review",
    );
    const verdict = (r.verdict ?? "unjudged") as Verdict;
    const validity = (r.validity ?? "unknown") as "valid" | "invalid" | "unknown";
    const effectiveGradingStatus = r.verdict
      ? needsHumanReview
        ? "review_required"
        : verdict === "passed" || verdict === "failed"
          ? "completed"
          : (r.grading_status ?? "none")
      : (r.grading_status ?? "none");

    const gates = r.gates_json ?? {};
    const failedGates = Object.entries(gates)
      .filter(([, v]) => v === "fail")
      .map(([k]) => k);

    const rubricScores: Record<string, number> = {};
    if (scoringKind !== "checklist" && r.ratings_json) {
      for (const [k, v] of Object.entries(r.ratings_json)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          rubricScores[k] = round1((v / 2) * 100);
          seenRubricIds.add(k);
        }
      }
    }

    const parts: Record<string, number> = {};
    if (r.parts_json && scoringKind !== "rubric") {
      for (const [k, v] of Object.entries(r.parts_json)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          parts[k] = round1(v);
          seenPartIds.add(k);
        }
      }
    }

    return {
      itemId: r.job_item_id,
      caseId: r.case_id,
      externalId: r.external_case_ref || r.case_id.slice(0, 8),
      question: (r.question || "").slice(0, 120),
      repeatIndex: r.repeat_index,
      status: r.execution_status,
      gradingStatus: effectiveGradingStatus,
      verdict,
      validity,
      needsHumanReview,
      score: r.score !== null && r.score !== undefined ? Number(r.score) : null,
      hardGateFailed: failedGates.length > 0,
      failedGates,
      latencyMs: r.latency_ms,
      totalTokens: r.total_tokens,
      rubricScores,
      parts,
      dimensions: dims,
    };
  });

  // Build auto-pruned dimension metadata ordered by relevance to current method
  const order = METHOD_DIMENSION_ORDER[binding.method] ?? METHOD_DIMENSION_ORDER.run_answer;
  const dimensions: EvalPivotDimensionMeta[] = [];
  for (const key of order) {
    const counts = new Map<string, number>();
    for (const f of facts) {
      const vals = f.dimensions[key];
      if (!vals?.length) continue;
      for (const v of vals) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    // Omit dimensions with <= 1 distinct value — they carry zero comparative insight.
    if (counts.size < 2) continue;
    dimensions.push({
      key,
      label: DIMENSION_LABELS[key],
      ...(MULTI_DIMENSIONS.has(key) ? { multi: true } : {}),
      values: sortDimensionValues(key, [...counts.keys()], counts),
    });
  }

  // Build available metrics
  const metrics: EvalPivotMetricOption[] = [
    { key: "pass_rate", label: "通过率", unit: "pct", higherIsBetter: true },
    { key: "avg_score", label: "平均分", unit: "score", higherIsBetter: true },
    { key: "hard_gate_rate", label: "硬门槛拦截率", unit: "pct", higherIsBetter: false },
    { key: "p95_latency", label: "P95 时延", unit: "ms", higherIsBetter: false },
    { key: "count", label: "试次数", unit: "count", higherIsBetter: true },
  ];

  if (seenRubricIds.size > 0) {
    const orderedIds = [
      ...[...rubricNameMap.keys()].filter((id) => seenRubricIds.has(id)),
      ...[...seenRubricIds].filter((id) => !rubricNameMap.has(id)),
    ];
    for (const id of orderedIds) {
      metrics.push({
        key: `rubric:${id}`,
        label: `量规 · ${rubricNameMap.get(id) ?? RUBRIC_FALLBACK_LABELS[id] ?? id}`,
        unit: "score",
        higherIsBetter: true,
      });
    }
  }

  if (seenPartIds.size > 0 && binding.method === "search_memory") {
    const orderedParts = [
      ...[...partNameMap.keys()].filter((id) => seenPartIds.has(id)),
      ...[...seenPartIds].filter((id) => !partNameMap.has(id)),
    ];
    for (const id of orderedParts) {
      metrics.push({
        key: `part:${id}`,
        label: `分项 · ${partNameMap.get(id) ?? PART_FALLBACK_LABELS[id] ?? id}`,
        unit: "score",
        higherIsBetter: true,
      });
    }
  }

  return {
    reportId: rep.report_id,
    revisionNo: rep.revision,
    method: binding.method,
    passScore: resolvePassScore(standardDef, binding.method),
    holdoutRedacted,
    dimensions,
    metrics,
    facts: holdoutRedacted ? [] : facts,
    ...(holdoutRedacted ? { holdoutSummaries: buildHoldoutSummaries(facts, dimensions) } : {}),
  };
}

import type {
  EvalPivotDimensionKey,
  EvalPivotDimensionMeta,
  EvalPivotMetricOption,
  EvalReportAnalyticsFact,
} from "@/contracts/evalops-execution";
import type { StandardMethod } from "@/contracts/evalops-scoring";
import { formatLatency } from "../exec-format";

export interface PivotCellStats {
  trialCount: number;
  judgedCount: number;
  passedCount: number;
  failedCount: number;
  hardGateCount: number;
  passRate: number | null;
  avgScore: number | null;
  hardGateRate: number | null;
  p95LatencyMs: number | null;
  value: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  itemIds: string[];
}

export interface PivotSliceRow extends PivotCellStats {
  key: string;
}

export interface PivotMatrixCell extends PivotCellStats {
  rowKey: string;
  colKey: string;
  rowIndex: number;
  colIndex: number;
}

export interface PivotMatrixResult {
  rowKeys: string[];
  colKeys: string[];
  cells: PivotMatrixCell[];
  minValue: number;
  maxValue: number;
}

export interface PivotPreset {
  id: string;
  label: string;
  mode: "2d" | "1d";
  rowDim: EvalPivotDimensionKey;
  colDim?: EvalPivotDimensionKey;
  metric: string;
}

const NATURAL_ORDER_DIMS = new Set<EvalPivotDimensionKey>(["difficulty", "historyTurns"]);

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function percentile(sortedAsc: number[], p: number): number | null {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(sortedAsc.length * p) - 1));
  return sortedAsc[idx];
}

/** 95% Wilson score confidence interval for binary proportions (z = 1.96). */
export function wilsonCI(passed: number, total: number): { low: number; high: number } | null {
  if (total <= 0) return null;
  const z = 1.96;
  const z2 = z * z;
  const p = passed / total;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    low: round4(Math.max(0, center - margin)),
    high: round4(Math.min(1, center + margin)),
  };
}

function isFinalValid(f: EvalReportAnalyticsFact): boolean {
  return (
    f.status === "succeeded" &&
    f.gradingStatus === "completed" &&
    f.validity === "valid" &&
    !f.needsHumanReview &&
    (f.verdict === "passed" || f.verdict === "failed")
  );
}

export function aggregateFacts(
  items: EvalReportAnalyticsFact[],
  metricKey: string,
): PivotCellStats {
  const judged = items.filter(isFinalValid);
  const passedCount = judged.filter((x) => x.verdict === "passed").length;
  const failedCount = judged.length - passedCount;
  const hardGateCount = judged.filter((x) => x.hardGateFailed).length;

  const passRate = judged.length > 0 ? round4(passedCount / judged.length) : null;
  const hardGateRate = judged.length > 0 ? round4(hardGateCount / judged.length) : null;

  const scores = judged
    .map((x) => x.score)
    .filter((s): s is number => typeof s === "number" && Number.isFinite(s));
  const avgScore = scores.length
    ? round1(scores.reduce((sum, v) => sum + v, 0) / scores.length)
    : null;

  const latencies = items
    .map((x) => x.latencyMs)
    .filter((ms): ms is number => typeof ms === "number" && ms >= 0)
    .sort((a, b) => a - b);
  const p95LatencyMs = percentile(latencies, 0.95);

  let value: number | null = null;
  if (metricKey === "pass_rate") {
    value = passRate !== null ? round1(passRate * 100) : null;
  } else if (metricKey === "avg_score") {
    value = avgScore;
  } else if (metricKey === "hard_gate_rate") {
    value = hardGateRate !== null ? round1(hardGateRate * 100) : null;
  } else if (metricKey === "p95_latency") {
    value = p95LatencyMs;
  } else if (metricKey === "count") {
    value = items.length;
  } else if (metricKey.startsWith("rubric:")) {
    const id = metricKey.slice("rubric:".length);
    const vals = judged
      .map((x) => x.rubricScores[id])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    value = vals.length ? round1(vals.reduce((sum, v) => sum + v, 0) / vals.length) : null;
  } else if (metricKey.startsWith("part:")) {
    const id = metricKey.slice("part:".length);
    const vals = judged
      .map((x) => x.parts[id])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    value = vals.length ? round1(vals.reduce((sum, v) => sum + v, 0) / vals.length) : null;
  }

  const ci = metricKey === "pass_rate" ? wilsonCI(passedCount, judged.length) : null;

  return {
    trialCount: items.length,
    judgedCount: judged.length,
    passedCount,
    failedCount,
    hardGateCount,
    passRate,
    avgScore,
    hardGateRate,
    p95LatencyMs,
    value,
    ciLow: ci ? round1(ci.low * 100) : null,
    ciHigh: ci ? round1(ci.high * 100) : null,
    itemIds: items.map((x) => x.itemId),
  };
}

export function computeSlice1D(
  facts: EvalReportAnalyticsFact[],
  dimMeta: EvalPivotDimensionMeta,
  metric: EvalPivotMetricOption,
): { rows: PivotSliceRow[]; overall: PivotCellStats } {
  const groups = new Map<string, EvalReportAnalyticsFact[]>();
  for (const f of facts) {
    const vals = f.dimensions[dimMeta.key];
    if (!vals?.length) continue;
    for (const v of vals) {
      const list = groups.get(v) ?? [];
      list.push(f);
      groups.set(v, list);
    }
  }

  const rows: PivotSliceRow[] = [];
  for (const key of dimMeta.values) {
    const list = groups.get(key);
    if (!list?.length) continue;
    rows.push({ key, ...aggregateFacts(list, metric.key) });
  }

  // Keep natural order for ordinal dimensions (L1->L4, 0->20 turns); otherwise surface weaknesses first.
  if (!NATURAL_ORDER_DIMS.has(dimMeta.key)) {
    rows.sort((a, b) => {
      if (metric.key === "count") return b.trialCount - a.trialCount;
      const va = a.value;
      const vb = b.value;
      if (va === null && vb === null) return b.trialCount - a.trialCount;
      if (va === null) return 1;
      if (vb === null) return -1;
      if (va !== vb) return metric.higherIsBetter ? va - vb : vb - va;
      return b.trialCount - a.trialCount;
    });
  }

  return { rows, overall: aggregateFacts(facts, metric.key) };
}

export function computePivot2D(
  facts: EvalReportAnalyticsFact[],
  rowDim: EvalPivotDimensionMeta,
  colDim: EvalPivotDimensionMeta,
  metric: EvalPivotMetricOption,
): PivotMatrixResult {
  const bucketMap = new Map<string, EvalReportAnalyticsFact[]>();
  const rowActive = new Set<string>();
  const colActive = new Set<string>();

  for (const f of facts) {
    const rVals = f.dimensions[rowDim.key];
    const cVals = f.dimensions[colDim.key];
    if (!rVals?.length || !cVals?.length) continue;
    for (const rv of rVals) {
      rowActive.add(rv);
      for (const cv of cVals) {
        colActive.add(cv);
        const k = `${rv}\u0000${cv}`;
        const list = bucketMap.get(k) ?? [];
        list.push(f);
        bucketMap.set(k, list);
      }
    }
  }

  // Order rows & cols using 1D slice ranking for clear visual pattern discovery
  const rowOrder = computeSlice1D(facts, rowDim, metric)
    .rows.map((r) => r.key)
    .filter((k) => rowActive.has(k));
  const colOrder = (
    NATURAL_ORDER_DIMS.has(colDim.key)
      ? colDim.values
      : computeSlice1D(facts, colDim, metric).rows.map((r) => r.key)
  ).filter((k) => colActive.has(k));

  const cells: PivotMatrixCell[] = [];
  let minValue = Number.POSITIVE_INFINITY;
  let maxValue = Number.NEGATIVE_INFINITY;

  for (let ri = 0; ri < rowOrder.length; ri++) {
    const rowKey = rowOrder[ri];
    for (let ci = 0; ci < colOrder.length; ci++) {
      const colKey = colOrder[ci];
      const list = bucketMap.get(`${rowKey}\u0000${colKey}`);
      if (!list?.length) continue;
      const stats = aggregateFacts(list, metric.key);
      if (stats.value !== null) {
        if (stats.value < minValue) minValue = stats.value;
        if (stats.value > maxValue) maxValue = stats.value;
      }
      cells.push({ ...stats, rowKey, colKey, rowIndex: ri, colIndex: ci });
    }
  }

  if (!Number.isFinite(minValue)) minValue = 0;
  if (!Number.isFinite(maxValue))
    maxValue = metric.unit === "pct" || metric.unit === "score" ? 100 : 1;

  return {
    rowKeys: rowOrder,
    colKeys: colOrder,
    cells,
    minValue,
    maxValue,
  };
}

export function formatPivotMetricValue(
  value: number | null,
  unit: EvalPivotMetricOption["unit"],
): string {
  if (value === null) return "—";
  if (unit === "pct") return `${value}%`;
  if (unit === "ms") return formatLatency(value);
  if (unit === "count") return `${value}`;
  return `${value}`;
}

export function getPivotPresets(
  method: StandardMethod,
  dimensions: EvalPivotDimensionMeta[],
): PivotPreset[] {
  const has = (k: EvalPivotDimensionKey) => dimensions.some((d) => d.key === k);
  const candidates: PivotPreset[] = [];

  if (method === "route_intent") {
    candidates.push(
      {
        id: "intent-diff",
        label: "一级意图 × 复杂度",
        mode: "2d",
        rowDim: "intentCategory",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "intent-turns",
        label: "一级意图 × 对话轮数",
        mode: "2d",
        rowDim: "intentCategory",
        colDim: "historyTurns",
        metric: "pass_rate",
      },
      {
        id: "stratum-diff",
        label: "题型分层 × 复杂度",
        mode: "2d",
        rowDim: "stratum",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "intent-scene-1d",
        label: "二级意图薄弱榜",
        mode: "1d",
        rowDim: "intentScene",
        metric: "pass_rate",
      },
    );
  } else if (method === "search_memory") {
    candidates.push(
      {
        id: "mem-turns",
        label: "记忆依赖 × 对话轮数",
        mode: "2d",
        rowDim: "memoryDependency",
        colDim: "historyTurns",
        metric: "pass_rate",
      },
      {
        id: "stratum-env",
        label: "题型分层 × 环境条件",
        mode: "2d",
        rowDim: "stratum",
        colDim: "environment",
        metric: "pass_rate",
      },
      {
        id: "domain-diff",
        label: "业务域 × 复杂度",
        mode: "2d",
        rowDim: "domain",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "mem-1d",
        label: "记忆依赖排行",
        mode: "1d",
        rowDim: "memoryDependency",
        metric: "pass_rate",
      },
    );
  } else {
    candidates.push(
      {
        id: "stratum-diff",
        label: "题型分层 × 复杂度",
        mode: "2d",
        rowDim: "stratum",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "scene-diff",
        label: "业务场景 × 复杂度",
        mode: "2d",
        rowDim: "scene",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "domain-diff",
        label: "业务域 × 复杂度",
        mode: "2d",
        rowDim: "domain",
        colDim: "difficulty",
        metric: "pass_rate",
      },
      {
        id: "risk-sub",
        label: "风险类型 × 子系统",
        mode: "2d",
        rowDim: "risk",
        colDim: "subsystems",
        metric: "hard_gate_rate",
      },
      {
        id: "turns-diff",
        label: "对话轮数 × 复杂度",
        mode: "2d",
        rowDim: "historyTurns",
        colDim: "difficulty",
        metric: "pass_rate",
      },
    );
  }

  return candidates.filter((p) => has(p.rowDim) && (!p.colDim || has(p.colDim))).slice(0, 4);
}

"use client";

import { useMemo } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart, RadarChart, ScatterChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  RadarComponent,
  TooltipComponent,
} from "echarts/components";
import { CHART_COLORS, UiEChart } from "@/components/ui/echart";
import type {
  EvalDimensionScore,
  EvalJobDenominator,
  EvalPartStat,
  EvalReportSnapshot,
  EvalRubricDimensionStat,
  EvalScatterPoint,
  EvalScoreBucket,
  EvalStabilitySummary,
  EvalStratumStat,
} from "@/contracts/evalops-execution";
import { formatLatency, formatPct } from "../exec-format";
import { gateLabel } from "../trial-materials";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  RadarComponent,
  TooltipComponent,
]);

const C = CHART_COLORS;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** 1. Horizontal stacked outcome bar for the sample denominator funnel. */
export function DenominatorFunnelChart({ denominator }: { denominator: EvalJobDenominator }) {
  const unjudgedOther = Math.max(0, denominator.unjudgedCount - denominator.reviewPendingCount);
  const segments = useMemo(
    () =>
      [
        { name: "通过", value: denominator.passedCount, color: C.focus },
        { name: "未通过", value: denominator.failedCount, color: C.danger },
        { name: "待复核", value: denominator.reviewPendingCount, color: C.warning },
        { name: "无效", value: denominator.invalidCount, color: C.purple },
        { name: "基础设施失败", value: denominator.infraFailedCount, color: C.coral },
        {
          name: "未判 / 取消",
          value: unjudgedOther + denominator.cancelledCount,
          color: C.neutral,
        },
      ].filter((s) => s.value > 0),
    [denominator, unjudgedOther],
  );

  const total = segments.reduce((sum, s) => sum + s.value, 0);

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    return {
      grid: { left: 2, right: 2, top: 6, bottom: 26, containLabel: false },
      tooltip: {
        trigger: "item",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (params: { seriesName?: string; value?: number }) => {
          const val = Number(params.value ?? 0);
          const pct = total > 0 ? ((val / total) * 100).toFixed(1) : "0.0";
          return `<strong>${escapeHtml(params.seriesName ?? "")}</strong><br/>${val} 条（${pct}%）`;
        },
      },
      legend: {
        bottom: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        icon: "roundRect",
        textStyle: { fontSize: 12, color: C.muted },
      },
      xAxis: { type: "value", max: Math.max(1, total), show: false },
      yAxis: { type: "category", data: ["样本分布"], show: false },
      series: segments.map((seg, idx) => ({
        name: `${seg.name} ${seg.value}`,
        type: "bar",
        stack: "denom",
        barWidth: 20,
        itemStyle: {
          color: seg.color,
          borderRadius:
            segments.length === 1
              ? [6, 6, 6, 6]
              : idx === 0
                ? [6, 0, 0, 6]
                : idx === segments.length - 1
                  ? [0, 6, 6, 0]
                  : 0,
        },
        data: [seg.value],
      })),
    };
  }, [segments, total]);

  if (!total) return <p className="exec-sub">暂无计划试次样本</p>;

  const ariaSummary = segments
    .map((s) => `${s.name} ${s.value} 条（${((s.value / total) * 100).toFixed(1)}%）`)
    .join("，");

  return (
    <UiEChart
      option={option}
      height={64}
      label={`样本执行与判分结果分布：共 ${total} 条，${ariaSummary}`}
    />
  );
}

/** 2. 5-axis quality scorecard radar chart. */
export function QualityRadarChart({ dimensions }: { dimensions: EvalDimensionScore[] }) {
  const hasAnyScore = dimensions.some((d) => d.score !== null);

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    return {
      tooltip: {
        trigger: "item",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: () => {
          return dimensions
            .map((d) => {
              const val = d.score !== null ? `${d.score} 分` : "不可用";
              return `${escapeHtml(d.label)}：<strong>${val}</strong>`;
            })
            .join("<br/>");
        },
      },
      radar: {
        shape: "polygon",
        radius: "64%",
        center: ["50%", "54%"],
        splitNumber: 4,
        axisNameGap: 10,
        indicator: dimensions.map((d) => ({
          name: d.score !== null ? `${d.label}\n${d.score}` : `${d.label}\n—`,
          max: 100,
          color:
            d.status === "fail"
              ? C.danger
              : d.status === "warn"
                ? C.warningDark
                : d.status === "unknown"
                  ? C.muted
                  : C.ink,
        })),
        axisName: {
          fontSize: 11.5,
          fontWeight: 600,
          lineHeight: 16,
        },
        axisLine: { lineStyle: { color: C.border } },
        splitLine: { lineStyle: { color: C.border } },
        splitArea: { areaStyle: { color: [C.surface, "#f7f9f7"] } },
      },
      series: [
        {
          name: "达标基线 (85)",
          type: "radar",
          silent: true,
          symbol: "none",
          lineStyle: { color: C.neutral, width: 1, type: "dashed" },
          data: [{ value: dimensions.map(() => 85) }],
        },
        {
          name: "当前表现",
          type: "radar",
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { color: C.primary, width: 2 },
          itemStyle: { color: C.focus },
          areaStyle: { color: C.focus, opacity: 0.18 },
          data: [{ value: dimensions.map((d) => d.score ?? 0) }],
        },
      ],
    };
  }, [dimensions]);

  if (!dimensions.length || !hasAnyScore) {
    return <p className="exec-sub">当前修订尚无可用维度评分</p>;
  }

  const label =
    "五维质量画像雷达图：" + dimensions.map((d) => `${d.label} ${d.score ?? "不可用"}`).join("，");

  return <UiEChart option={option} height={248} label={label} />;
}

/** 3. Score distribution histogram with pass-score threshold line. */
export function ScoreHistogramChart({
  buckets,
  passScore,
}: {
  buckets: EvalScoreBucket[];
  passScore: number | null;
}) {
  const totalScored = buckets.reduce((sum, b) => sum + b.count, 0);

  const passMarkIndex = useMemo(() => {
    if (passScore === null) return null;
    const idx = buckets.findIndex((b) => passScore >= b.min && passScore <= b.max);
    return idx >= 0 ? idx : null;
  }, [buckets, passScore]);

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    return {
      grid: { left: 10, right: 14, top: 34, bottom: 26, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (items: Array<{ dataIndex?: number }>) => {
          const idx = items[0]?.dataIndex;
          if (typeof idx !== "number") return "";
          const b = buckets[idx];
          if (!b) return "";
          const share = totalScored > 0 ? ((b.count / totalScored) * 100).toFixed(1) : "0.0";
          return [
            `<strong>得分区间 ${escapeHtml(b.label)}</strong>`,
            `试次数：${b.count}（占比 ${share}%）`,
            `通过：${b.passedCount} · 未通过：${b.failedCount}`,
          ].join("<br/>");
        },
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 11.5, color: C.muted },
      },
      xAxis: {
        type: "category",
        data: buckets.map((b) => b.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: { color: C.muted, fontSize: 11, interval: 0 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: { color: C.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      series: [
        {
          name: "通过",
          type: "bar",
          stack: "score",
          barMaxWidth: 32,
          itemStyle: { color: C.focus, borderRadius: [3, 3, 0, 0] },
          data: buckets.map((b) => b.passedCount),
          markLine:
            passMarkIndex !== null && passScore !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: C.danger, type: "dashed", width: 1.5 },
                  label: {
                    formatter: `通过线 ${passScore}`,
                    position: "insideEndTop",
                    color: C.danger,
                    fontSize: 11,
                    fontWeight: 600,
                  },
                  data: [{ xAxis: passMarkIndex }],
                }
              : undefined,
        },
        {
          name: "未通过",
          type: "bar",
          stack: "score",
          barMaxWidth: 32,
          itemStyle: { color: C.danger, borderRadius: [3, 3, 0, 0] },
          data: buckets.map((b) => b.failedCount),
        },
      ],
    };
  }, [buckets, passMarkIndex, passScore, totalScored]);

  if (!totalScored) {
    return <p className="exec-sub">尚无有效数值评分可绘制分布图</p>;
  }

  const label = `有效试次得分分布直方图，共 ${totalScored} 条${passScore !== null ? `，通过线 ${passScore} 分` : ""}`;
  return <UiEChart option={option} height={228} label={label} />;
}

/** 4a. Rubric criteria 0/1/2/N/A 100% stacked horizontal bars (run_search / run_answer). */
export function RubricBreakdownChart({ rows }: { rows: EvalRubricDimensionStat[] }) {
  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const labels = rows.map((r) => (r.weight ? `${r.label} (${r.weight}%)` : r.label));
    const pct = (count: number, r: EvalRubricDimensionStat) => {
      const total = r.applicableCount + r.naCount;
      return total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
    };

    return {
      grid: { left: 8, right: 64, top: 32, bottom: 10, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (items: Array<{ dataIndex?: number }>) => {
          const idx = items[0]?.dataIndex;
          if (typeof idx !== "number") return "";
          const r = rows[idx];
          if (!r) return "";
          return [
            `<strong>${escapeHtml(r.label)}</strong>${r.weight ? `（权重 ${r.weight}%）` : ""}`,
            `2 档达标：${r.level2Count} · 1 档部分：${r.level1Count} · 0 档未达标：${r.level0Count}${r.naCount ? ` · N/A：${r.naCount}` : ""}`,
            `适用均分：<strong>${r.meanRating !== null ? `${r.meanRating} / 2（${r.meanPct}%）` : "—"}</strong>`,
          ].join("<br/>");
        },
      },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 11.5, color: C.muted },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: C.muted, fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: { color: C.ink, fontSize: 12, fontWeight: 500 },
      },
      series: [
        {
          name: "2 档 · 优秀",
          type: "bar",
          stack: "rubric",
          barWidth: 18,
          itemStyle: { color: C.focus },
          data: rows.map((r) => pct(r.level2Count, r)),
        },
        {
          name: "1 档 · 部分",
          type: "bar",
          stack: "rubric",
          barWidth: 18,
          itemStyle: { color: C.warning },
          data: rows.map((r) => pct(r.level1Count, r)),
        },
        {
          name: "0 档 · 未达标",
          type: "bar",
          stack: "rubric",
          barWidth: 18,
          itemStyle: { color: C.danger },
          data: rows.map((r) => pct(r.level0Count, r)),
        },
        {
          name: "N/A",
          type: "bar",
          stack: "rubric",
          barWidth: 18,
          itemStyle: { color: C.neutral },
          label: {
            show: true,
            position: "right",
            distance: 8,
            color: C.ink,
            fontSize: 11.5,
            fontWeight: 600,
            formatter: (params: { dataIndex?: number }) => {
              const r = typeof params.dataIndex === "number" ? rows[params.dataIndex] : undefined;
              return r?.meanPct != null ? `${r.meanPct}%` : "—";
            },
          },
          data: rows.map((r) => pct(r.naCount, r)),
        },
      ],
    };
  }, [rows]);

  if (!rows.length) return <p className="exec-sub">当前报告无量规分项评分数据</p>;

  const label =
    "量规维度档位分布图：" + rows.map((r) => `${r.label} 均分 ${r.meanPct ?? "—"}%`).join("，");

  return <UiEChart option={option} height={Math.max(180, rows.length * 42 + 44)} label={label} />;
}

/** 4b. Method sub-metric breakdown (search_memory recall/precision/order, route_intent initial/final, checklist). */
export function PartBreakdownChart({
  rows,
  scoringKind,
}: {
  rows: EvalPartStat[];
  scoringKind: "binary_match" | "weighted_metrics" | "checklist" | "rubric" | "unknown";
}) {
  const isRate = scoringKind === "binary_match" || scoringKind === "checklist";

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const maxAxis = isRate
      ? 100
      : Math.max(10, ...rows.map((r) => Math.max(r.weight ?? 0, r.max ?? 0, r.mean ?? 0)));

    return {
      grid: { left: 8, right: 64, top: 24, bottom: 24, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (items: Array<{ dataIndex?: number }>) => {
          const idx = items[0]?.dataIndex;
          if (typeof idx !== "number") return "";
          const r = rows[idx];
          if (!r) return "";
          if (isRate) {
            return [
              `<strong>${escapeHtml(r.label)}</strong>`,
              `命中率：<strong>${r.mean !== null ? `${r.mean}%` : "—"}</strong>（有效 ${r.count} 条）`,
            ].join("<br/>");
          }
          return [
            `<strong>${escapeHtml(r.label)}</strong>${r.weight ? `（标准权重 ${r.weight}）` : ""}`,
            `均值：<strong>${r.mean ?? "—"}</strong> · P50：${r.p50 ?? "—"}`,
            `最小 / 最大：${r.min ?? "—"} / ${r.max ?? "—"} · 样本 ${r.count} 条`,
          ].join("<br/>");
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: isRate ? 100 : Math.ceil(maxAxis / 10) * 10,
        axisLabel: {
          color: C.muted,
          fontSize: 11,
          formatter: isRate ? "{value}%" : "{value}",
        },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rows.map((r) => (!isRate && r.weight ? `${r.label} (满分 ${r.weight})` : r.label)),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: { color: C.ink, fontSize: 12, fontWeight: 500 },
      },
      series: [
        ...(!isRate && rows.some((r) => r.weight != null)
          ? [
              {
                name: "配置权重",
                type: "bar",
                barGap: "-100%",
                barWidth: 20,
                silent: true,
                itemStyle: { color: C.primarySoft, borderRadius: [0, 4, 4, 0] },
                data: rows.map((r) => r.weight ?? 0),
                z: 1,
              },
            ]
          : []),
        {
          name: isRate ? "命中率" : "平均得分",
          type: "bar",
          barWidth: 20,
          itemStyle: { color: C.focus, borderRadius: [0, 4, 4, 0] },
          label: {
            show: true,
            position: "right",
            distance: 8,
            color: C.ink,
            fontSize: 12,
            fontWeight: 600,
            formatter: (params: { dataIndex?: number }) => {
              const r = typeof params.dataIndex === "number" ? rows[params.dataIndex] : undefined;
              if (!r || r.mean === null) return "—";
              return isRate ? `${r.mean}%` : `${r.mean} 分`;
            },
          },
          data: rows.map((r) => r.mean ?? 0),
          z: 2,
        },
      ],
    };
  }, [rows, isRate]);

  if (!rows.length) return <p className="exec-sub">当前报告无分项得分数据</p>;

  const label =
    "分项指标表现图：" +
    rows.map((r) => `${r.label} ${r.mean ?? "—"}${isRate ? "%" : " 分"}`).join("，");

  return <UiEChart option={option} height={Math.max(150, rows.length * 46 + 52)} label={label} />;
}

/** 5. Repeated-sampling stability bar (when repeatCount > 1). */
export function StabilityBreakdownChart({ stability }: { stability: EvalStabilitySummary }) {
  const segments = useMemo(
    () =>
      [
        {
          name: `全通过 (Pass^${stability.repeatCount})`,
          value: stability.allPassed,
          color: C.focus,
        },
        { name: "结果波动 (Flaky)", value: stability.flaky, color: C.warning },
        { name: "全部未通过", value: stability.allFailed, color: C.danger },
        { name: "未完成 / 缺失", value: stability.incomplete, color: C.neutral },
      ].filter((s) => s.value > 0),
    [stability],
  );
  const total = Math.max(1, stability.totalCases);

  const option = useMemo<echarts.EChartsCoreOption>(
    () => ({
      grid: { left: 2, right: 2, top: 6, bottom: 26 },
      tooltip: {
        trigger: "item",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (params: { seriesName?: string; value?: number }) => {
          const val = Number(params.value ?? 0);
          return `<strong>${escapeHtml(params.seriesName ?? "")}</strong><br/>${val} / ${stability.totalCases} 题（${((val / total) * 100).toFixed(1)}%）`;
        },
      },
      legend: {
        bottom: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        textStyle: { fontSize: 12, color: C.muted },
      },
      xAxis: { type: "value", max: total, show: false },
      yAxis: { type: "category", data: ["稳定性"], show: false },
      series: segments.map((seg, idx) => ({
        name: `${seg.name} · ${seg.value} 题`,
        type: "bar",
        stack: "stab",
        barWidth: 20,
        itemStyle: {
          color: seg.color,
          borderRadius:
            segments.length === 1
              ? [6, 6, 6, 6]
              : idx === 0
                ? [6, 0, 0, 6]
                : idx === segments.length - 1
                  ? [0, 6, 6, 0]
                  : 0,
        },
        data: [seg.value],
      })),
    }),
    [segments, stability.totalCases, total],
  );

  return (
    <UiEChart
      option={option}
      height={64}
      label={`每题重复 ${stability.repeatCount} 次稳定性分布：全通过 ${stability.allPassed} 题，波动 ${stability.flaky} 题，全未通过 ${stability.allFailed} 题`}
    />
  );
}

/** 6. Stratum pass-rate horizontal bar chart (sorted weakest first). */
export function StratumBreakdownChart({
  rows,
  overallPassRate,
}: {
  rows: EvalStratumStat[];
  overallPassRate: number | null;
}) {
  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const overallPct = overallPassRate !== null ? Math.round(overallPassRate * 1000) / 10 : null;
    return {
      grid: { left: 8, right: 64, top: 24, bottom: 24, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (items: Array<{ dataIndex?: number }>) => {
          const idx = items[0]?.dataIndex;
          if (typeof idx !== "number") return "";
          const r = rows[idx];
          if (!r) return "";
          return [
            `<strong>分层：${escapeHtml(r.stratum)}</strong>`,
            `通过率：<strong>${formatPct(r.passRate)}</strong>（${r.passedCount}/${r.judgedCount}）`,
            `题数：${r.caseCount} · 试次：${r.trialCount} · 均分：${r.avgScore ?? "—"}`,
            `时延：P50 ${formatLatency(r.p50LatencyMs)} / P95 ${formatLatency(r.p95LatencyMs)}`,
          ].join("<br/>");
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: C.muted, fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rows.map((r) => `${r.stratum} (n=${r.judgedCount})`),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: { color: C.ink, fontSize: 12 },
      },
      series: [
        {
          name: "分层通过率",
          type: "bar",
          barWidth: 18,
          data: rows.map((r) => {
            const val = r.passRate !== null ? Math.round(r.passRate * 1000) / 10 : 0;
            const color =
              r.passRate === null
                ? C.neutral
                : r.passRate >= 0.85
                  ? C.focus
                  : r.passRate >= 0.7
                    ? C.warning
                    : C.danger;
            return { value: val, itemStyle: { color, borderRadius: [0, 4, 4, 0] } };
          }),
          label: {
            show: true,
            position: "right",
            distance: 8,
            color: C.ink,
            fontSize: 11.5,
            fontWeight: 600,
            formatter: (params: { dataIndex?: number }) => {
              const r = typeof params.dataIndex === "number" ? rows[params.dataIndex] : undefined;
              return r ? formatPct(r.passRate) : "—";
            },
          },
          markLine:
            overallPct !== null
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: C.primary, type: "dashed", width: 1.4 },
                  label: {
                    formatter: `整体 ${overallPct}%`,
                    position: "insideEndTop",
                    color: C.primary,
                    fontSize: 11,
                  },
                  data: [{ xAxis: overallPct }],
                }
              : undefined,
        },
      ],
    };
  }, [rows, overallPassRate]);

  if (!rows.length) return null;

  return (
    <UiEChart
      option={option}
      height={Math.max(160, rows.length * 36 + 52)}
      label={`按分层统计通过率，共 ${rows.length} 个分层`}
    />
  );
}

/** 7. Latency vs score quadrant scatter plot with click-to-inspect drilldown. */
export function EfficiencyScatterChart({
  points,
  passScore,
  p50LatencyMs,
  onSelectTrial,
}: {
  points: EvalScatterPoint[];
  passScore: number | null;
  p50LatencyMs: number | null;
  onSelectTrial?: (itemId: string) => void;
}) {
  const { passed, failed, hardFailed } = useMemo(() => {
    const p: EvalScatterPoint[] = [];
    const f: EvalScatterPoint[] = [];
    const h: EvalScatterPoint[] = [];
    for (const pt of points) {
      if (pt.hardGateFailed) h.push(pt);
      else if (pt.verdict === "passed") p.push(pt);
      else f.push(pt);
    }
    return { passed: p, failed: f, hardFailed: h };
  }, [points]);

  const maxTokens = useMemo(() => Math.max(1, ...points.map((p) => p.totalTokens)), [points]);

  const toSeriesPoint = (pt: EvalScatterPoint) => ({
    value: [pt.latencyMs, pt.score, pt.totalTokens],
    itemId: pt.itemId,
    externalId: pt.externalId,
    question: pt.question,
    repeatIndex: pt.repeatIndex,
    hardGateFailed: pt.hardGateFailed,
  });

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const symbolSize = (val: number[]) => {
      const ratio = Math.sqrt(Math.max(0, val[2] ?? 0) / maxTokens);
      return Math.round(7 + ratio * 11);
    };

    const markLines: Array<Record<string, unknown>> = [];
    if (passScore !== null) {
      markLines.push({
        yAxis: passScore,
        lineStyle: { color: C.danger, type: "dashed", width: 1.2 },
        label: {
          formatter: `通过线 ${passScore}`,
          position: "insideEndTop",
          color: C.danger,
          fontSize: 11,
        },
      });
    }
    if (p50LatencyMs !== null) {
      markLines.push({
        xAxis: p50LatencyMs,
        lineStyle: { color: C.info, type: "dashed", width: 1.2 },
        label: {
          formatter: `P50 ${formatLatency(p50LatencyMs)}`,
          position: "insideEndTop",
          color: C.info,
          fontSize: 11,
        },
      });
    }

    return {
      grid: { left: 10, right: 20, top: 34, bottom: 28, containLabel: true },
      tooltip: {
        trigger: "item",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (params: {
          data?: {
            externalId?: string;
            question?: string;
            value?: number[];
            repeatIndex?: number;
            hardGateFailed?: boolean;
          };
          seriesName?: string;
        }) => {
          const d = params.data;
          if (!d?.value) return "";
          return [
            `<strong>${escapeHtml(d.externalId ?? "")}</strong> · 第 ${d.repeatIndex ?? 1} 次（${escapeHtml(params.seriesName ?? "")}）`,
            d.question ? `<span style="color:${C.muted}">${escapeHtml(d.question)}</span>` : "",
            `得分：<strong>${d.value[1]}</strong> · 时延：${formatLatency(d.value[0])} · ${Number(d.value[2] ?? 0).toLocaleString()} tok`,
            onSelectTrial ? `<span style="color:${C.primary}">点击圆点查看试次详情</span>` : "",
          ]
            .filter(Boolean)
            .join("<br/>");
        },
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 11.5, color: C.muted },
      },
      xAxis: {
        type: "value",
        name: "时延",
        nameTextStyle: { color: C.muted, fontSize: 11 },
        min: 0,
        axisLabel: { color: C.muted, fontSize: 11, formatter: (v: number) => formatLatency(v) },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      yAxis: {
        type: "value",
        name: "得分",
        nameTextStyle: { color: C.muted, fontSize: 11 },
        min: 0,
        max: 105,
        axisLabel: { color: C.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      series: [
        {
          name: `通过 (${passed.length})`,
          type: "scatter",
          symbolSize,
          itemStyle: { color: C.focus, opacity: 0.8 },
          data: passed.map(toSeriesPoint),
          markLine: markLines.length
            ? { symbol: ["none", "none"], silent: true, data: markLines }
            : undefined,
        },
        {
          name: `未通过 (${failed.length})`,
          type: "scatter",
          symbolSize,
          itemStyle: { color: C.warning, opacity: 0.9 },
          data: failed.map(toSeriesPoint),
        },
        {
          name: `硬门槛拦截 (${hardFailed.length})`,
          type: "scatter",
          symbolSize,
          itemStyle: { color: C.danger, opacity: 0.95 },
          data: hardFailed.map(toSeriesPoint),
        },
      ],
    };
  }, [passed, failed, hardFailed, maxTokens, passScore, p50LatencyMs, onSelectTrial]);

  if (!points.length) return <p className="exec-sub">暂无同时包含得分与时延的有效试次</p>;

  return (
    <UiEChart
      option={option}
      height={264}
      label={`时延与得分分布散点图，共 ${points.length} 个试次，通过 ${passed.length}，未通过 ${failed.length}，硬门槛拦截 ${hardFailed.length}`}
      onPointClick={
        onSelectTrial
          ? (ev) => {
              const item = ev.data as { itemId?: string } | undefined;
              if (item?.itemId) onSelectTrial(item.itemId);
            }
          : undefined
      }
    />
  );
}

/** 8. Hard-gate failure Pareto chart (count bars + cumulative percentage line). */
export function GateParetoChart({
  gateFailures,
  selectedGate,
  onSelectGate,
}: {
  gateFailures: EvalReportSnapshot["gateFailures"];
  selectedGate?: string | null;
  onSelectGate?: (gate: string) => void;
}) {
  const total = gateFailures.reduce((sum, g) => sum + g.count, 0);

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const cumPct: number[] = [];
    let running = 0;
    for (const g of gateFailures) {
      running += g.count;
      cumPct.push(total > 0 ? Math.round((running / total) * 1000) / 10 : 0);
    }

    return {
      grid: { left: 10, right: 16, top: 32, bottom: 32, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (items: Array<{ dataIndex?: number }>) => {
          const idx = items[0]?.dataIndex;
          if (typeof idx !== "number") return "";
          const g = gateFailures[idx];
          if (!g) return "";
          return [
            `<strong>${escapeHtml(gateLabel(g.gate))}</strong> <code style="font-size:11px">${escapeHtml(g.gate)}</code>`,
            `拦截次数：<strong>${g.count}</strong> · 累计占比：${cumPct[idx]}%`,
          ].join("<br/>");
        },
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 11.5, color: C.muted },
      },
      xAxis: {
        type: "category",
        data: gateFailures.map((g) => gateLabel(g.gate)),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: {
          color: C.ink,
          fontSize: 11.5,
          interval: 0,
          rotate: gateFailures.length > 5 ? 18 : 0,
        },
      },
      yAxis: [
        {
          type: "value",
          minInterval: 1,
          axisLabel: { color: C.muted, fontSize: 11 },
          splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
        },
        {
          type: "value",
          min: 0,
          max: 100,
          axisLabel: { color: C.muted, fontSize: 11, formatter: "{value}%" },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "拦截条数",
          type: "bar",
          barMaxWidth: 34,
          data: gateFailures.map((g) => ({
            value: g.count,
            gateKey: g.gate,
            itemStyle: {
              color: selectedGate && selectedGate !== g.gate ? "#dfb6af" : C.danger,
              borderRadius: [4, 4, 0, 0],
            },
          })),
        },
        {
          name: "累计占比",
          type: "line",
          yAxisIndex: 1,
          symbol: "circle",
          symbolSize: 6,
          lineStyle: { color: C.primary, width: 2 },
          itemStyle: { color: C.primary },
          data: cumPct,
        },
      ],
    };
  }, [gateFailures, selectedGate, total]);

  if (!gateFailures.length) {
    return <p className="exec-sub">零硬门槛拦截，所有已检查约束均通过。</p>;
  }

  return (
    <UiEChart
      option={option}
      height={230}
      label={`硬门槛拦截帕累托图，共触发 ${total} 次拦截，涉及 ${gateFailures.length} 项门槛`}
      onPointClick={
        onSelectGate
          ? (ev) => {
              const g = gateFailures[ev.dataIndex];
              if (g) onSelectGate(g.gate);
            }
          : undefined
      }
    />
  );
}

const FAILURE_CATEGORY_META: Record<string, { label: string; color: string }> = {
  QUALITY_FAIL: { label: "质量未达标", color: C.danger },
  INFRA_FAIL: { label: "基础设施失败", color: C.coral },
  REQUIREMENT_MISSING: { label: "材料 / 前置无效", color: C.purple },
};

/** 9. Failure category breakdown donut chart. */
export function FailureCategoryChart({
  failureSummary,
  reviewPendingCount,
}: {
  failureSummary: NonNullable<EvalReportSnapshot["analysis"]>["failureSummary"];
  reviewPendingCount: number;
}) {
  const slices = useMemo(() => {
    const items = failureSummary.map((f) => {
      const meta = FAILURE_CATEGORY_META[f.category] ?? { label: f.category, color: C.info };
      return { name: meta.label, value: f.count, color: meta.color };
    });
    if (reviewPendingCount > 0) {
      items.push({ name: "待人工复核", value: reviewPendingCount, color: C.warning });
    }
    return items.filter((s) => s.value > 0);
  }, [failureSummary, reviewPendingCount]);

  const total = slices.reduce((sum, s) => sum + s.value, 0);

  const option = useMemo<echarts.EChartsCoreOption>(
    () => ({
      tooltip: {
        trigger: "item",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (params: { name?: string; value?: number; percent?: number }) =>
          `<strong>${escapeHtml(params.name ?? "")}</strong><br/>${params.value ?? 0} 条（${params.percent ?? 0}%）`,
      },
      legend: {
        orient: "vertical",
        right: 8,
        top: "middle",
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { fontSize: 12, color: C.ink },
      },
      series: [
        {
          name: "异常与未决分类",
          type: "pie",
          radius: ["50%", "76%"],
          center: ["32%", "50%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: C.surface, borderWidth: 2, borderRadius: 4 },
          label: {
            show: true,
            position: "center",
            formatter: `{count|${total}}\n{sub|异常/待定}`,
            rich: {
              count: { fontSize: 22, fontWeight: 650, color: C.ink, lineHeight: 26 },
              sub: { fontSize: 11, color: C.muted, lineHeight: 16 },
            },
          },
          labelLine: { show: false },
          data: slices.map((s) => ({
            name: `${s.name} (${s.value})`,
            value: s.value,
            itemStyle: { color: s.color },
          })),
        },
      ],
    }),
    [slices, total],
  );

  if (!total) {
    return <p className="exec-sub">当前修订无失败或待人工复核样本。</p>;
  }

  return (
    <UiEChart
      option={option}
      height={230}
      label={`异常与未决分类分布，共 ${total} 条：${slices.map((s) => `${s.name} ${s.value} 条`).join("，")}`}
    />
  );
}

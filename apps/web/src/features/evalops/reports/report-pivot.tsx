"use client";

import { useMemo, useState } from "react";
import { Select } from "antd";
import { ArrowLeftRight, Grid2x2, BarChart3, X } from "lucide-react";
import * as echarts from "echarts/core";
import { BarChart, CustomChart, HeatmapChart, type CustomSeriesOption } from "echarts/charts";
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { UiButton } from "@/components/ui/button";
import { CHART_COLORS, UiEChart } from "@/components/ui/echart";
import type {
  EvalHoldoutSliceSummary,
  EvalPivotDimensionKey,
  EvalPivotMetricOption,
  EvalReportAnalyticsFact,
  EvalReportAnalyticsResponse,
} from "@/contracts/evalops-execution";
import { useRead, type ExecClient } from "../client";
import { formatLatency, formatPct, verdictMeta } from "../exec-format";
import { Reading } from "../widgets";
import {
  computePivot2D,
  computeSlice1D,
  formatPivotMetricValue,
  getPivotPresets,
  type PivotMatrixResult,
  type PivotPreset,
  type PivotSliceRow,
} from "./pivot-engine";

echarts.use([
  BarChart,
  CustomChart,
  HeatmapChart,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
]);

const C = CHART_COLORS;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function PivotHeatmapChart({
  matrix,
  rowLabel,
  colLabel,
  metric,
  selectedKey,
  onSelectCell,
}: {
  matrix: PivotMatrixResult;
  rowLabel: string;
  colLabel: string;
  metric: EvalPivotMetricOption;
  selectedKey: string | null;
  onSelectCell: (rowKey: string, colKey: string, itemIds: string[]) => void;
}) {
  const { rowKeys, colKeys, cells, minValue, maxValue } = matrix;
  const rangeMin = metric.unit === "pct" || metric.unit === "score" ? 0 : minValue;
  const rangeMax =
    metric.unit === "pct" || metric.unit === "score" ? 100 : Math.max(rangeMin + 1, maxValue);

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const palette =
      metric.unit === "count"
        ? ["#eef4f0", "#b8d7c7", "#5b9e84", "#1c5145"]
        : metric.higherIsBetter
          ? ["#c85a4b", "#e3a758", "#9dcbb5", "#1f6a56"]
          : ["#e6f0ea", "#f0c878", "#d6775c", "#a34236"];
    const data = cells.map((cell) => {
      const val = cell.value;
      const isSelected = selectedKey === `${cell.rowKey}\u0000${cell.colKey}`;
      const mainText = formatPivotMetricValue(val, metric.unit);
      const subText =
        metric.unit === "pct" && cell.judgedCount > 0
          ? `${cell.passedCount}/${cell.judgedCount}`
          : `n=${cell.trialCount}`;
      // Choose crisp text contrast against cell background luminance
      const ratio =
        val === null
          ? 0.5
          : Math.max(0, Math.min(1, (val - rangeMin) / Math.max(1e-6, rangeMax - rangeMin)));
      const darkBg =
        metric.unit === "count"
          ? ratio > 0.55
          : metric.higherIsBetter
            ? ratio < 0.25 || ratio > 0.72
            : ratio > 0.65;

      return {
        value: [cell.colIndex, cell.rowIndex, val ?? "-"],
        cell,
        label: {
          show: true,
          formatter: `${mainText}\n{sub|${subText}}`,
          color: darkBg ? "#ffffff" : C.ink,
          fontSize: 12,
          fontWeight: 650,
          lineHeight: 16,
          rich: {
            sub: {
              fontSize: 10.5,
              fontWeight: 400,
              color: darkBg ? "rgba(255,255,255,0.86)" : C.muted,
              lineHeight: 14,
            },
          },
        },
        itemStyle: isSelected
          ? { borderColor: C.ink, borderWidth: 2.5, borderRadius: 4 }
          : { borderColor: C.surface, borderWidth: 2, borderRadius: 4 },
      };
    });

    return {
      grid: { left: 10, right: 16, top: 14, bottom: 52, containLabel: true },
      tooltip: {
        position: "top",
        confine: true,
        textStyle: { fontSize: 12, color: C.ink },
        formatter: (params: { data?: { cell?: PivotMatrixResult["cells"][number] } }) => {
          const c = params.data?.cell;
          if (!c) return "";
          return [
            `<strong>${escapeHtml(c.rowKey)} × ${escapeHtml(c.colKey)}</strong>`,
            `${escapeHtml(metric.label)}：<strong>${formatPivotMetricValue(c.value, metric.unit)}</strong>`,
            `通过：${c.passedCount}/${c.judgedCount} · 试次：${c.trialCount} · 均分：${c.avgScore ?? "—"}`,
            `P95 时延：${formatLatency(c.p95LatencyMs)}${c.trialCount < 3 ? ` · <span style="color:${C.warningDark}">样本偏少 (n&lt;3)</span>` : ""}`,
            `<span style="color:${C.primary}">点击单元格下钻查看命中试次</span>`,
          ].join("<br/>");
        },
      },
      xAxis: {
        type: "category",
        data: colKeys,
        position: "top",
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          color: C.ink,
          fontSize: 12,
          fontWeight: 600,
          interval: 0,
          rotate: colKeys.length > 6 ? 18 : 0,
        },
        splitArea: { show: true, areaStyle: { color: ["#fafbfa", "#f5f7f5"] } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rowKeys,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          color: C.ink,
          fontSize: 12,
          fontWeight: 550,
          width: 132,
          overflow: "truncate",
        },
        splitArea: { show: true, areaStyle: { color: ["#fafbfa", "#f5f7f5"] } },
      },
      visualMap: {
        min: rangeMin,
        max: rangeMax,
        orient: "horizontal",
        left: "center",
        bottom: 4,
        itemWidth: 12,
        itemHeight: 140,
        text: [
          formatPivotMetricValue(rangeMax, metric.unit),
          formatPivotMetricValue(rangeMin, metric.unit),
        ],
        textStyle: { color: C.muted, fontSize: 11 },
        inRange: { color: palette },
        calculable: false,
      },
      series: [
        {
          name: `${rowLabel} × ${colLabel}`,
          type: "heatmap",
          data,
          emphasis: {
            itemStyle: { shadowBlur: 6, shadowColor: "rgba(28,81,69,0.22)" },
          },
        },
      ],
    };
  }, [cells, colKeys, colLabel, metric, rangeMax, rangeMin, rowKeys, rowLabel, selectedKey]);

  if (!rowKeys.length || !colKeys.length) {
    return <p className="exec-sub">当前维度组合下暂无交叉样本</p>;
  }

  const height = Math.max(220, Math.min(640, rowKeys.length * 46 + 108));
  return (
    <UiEChart
      option={option}
      height={height}
      label={`${rowLabel}与${colLabel}交叉透视热力图，指标${metric.label}，共 ${rowKeys.length} 行 ${colKeys.length} 列`}
      onPointClick={(ev) => {
        const c = (ev.data as { cell?: PivotMatrixResult["cells"][number] } | undefined)?.cell;
        if (c) onSelectCell(c.rowKey, c.colKey, c.itemIds);
      }}
    />
  );
}

function PivotSliceBarChart({
  rows,
  overallValue,
  dimLabel,
  metric,
  selectedRowKey,
  onSelectRow,
}: {
  rows: PivotSliceRow[];
  overallValue: number | null;
  dimLabel: string;
  metric: EvalPivotMetricOption;
  selectedRowKey: string | null;
  onSelectRow: (row: PivotSliceRow) => void;
}) {
  const showCI = metric.key === "pass_rate";
  const maxVal =
    metric.unit === "pct" || metric.unit === "score"
      ? 100
      : Math.max(1, ...rows.map((r) => r.value ?? 0));

  const option = useMemo<echarts.EChartsCoreOption>(() => {
    const renderWhisker: CustomSeriesOption["renderItem"] = (params, api) => {
      const row = rows[params.dataIndex];
      if (!row || row.ciLow === null || row.ciHigh === null) return null;
      const start = api.coord([row.ciLow, params.dataIndex]);
      const end = api.coord([row.ciHigh, params.dataIndex]);
      const cap = 4;
      return {
        type: "group",
        children: [
          {
            type: "line",
            shape: { x1: start[0], y1: start[1], x2: end[0], y2: end[1] },
            style: { stroke: C.ink, lineWidth: 1.5, opacity: 0.65 },
          },
          {
            type: "line",
            shape: { x1: start[0], y1: start[1] - cap, x2: start[0], y2: start[1] + cap },
            style: { stroke: C.ink, lineWidth: 1.5, opacity: 0.65 },
          },
          {
            type: "line",
            shape: { x1: end[0], y1: end[1] - cap, x2: end[0], y2: end[1] + cap },
            style: { stroke: C.ink, lineWidth: 1.5, opacity: 0.65 },
          },
        ],
      };
    };

    return {
      grid: { left: 10, right: 86, top: 24, bottom: 24, containLabel: true },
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
            `<strong>${escapeHtml(r.key)}</strong>`,
            `${escapeHtml(metric.label)}：<strong>${formatPivotMetricValue(r.value, metric.unit)}</strong>`,
            showCI && r.ciLow !== null && r.ciHigh !== null
              ? `95% 置信区间：${r.ciLow}% – ${r.ciHigh}%`
              : "",
            `通过：${r.passedCount}/${r.judgedCount} · 均分：${r.avgScore ?? "—"} · P95：${formatLatency(r.p95LatencyMs)}`,
            `<span style="color:${C.primary}">点击查看该切片下的试次明细</span>`,
          ]
            .filter(Boolean)
            .join("<br/>");
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: metric.unit === "pct" || metric.unit === "score" ? 100 : undefined,
        axisLabel: {
          color: C.muted,
          fontSize: 11,
          formatter: (v: number) =>
            metric.unit === "pct" ? `${v}%` : metric.unit === "ms" ? formatLatency(v) : String(v),
        },
        splitLine: { lineStyle: { color: C.grid, type: "dashed" } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        data: rows.map((r) => `${r.key} (n=${r.trialCount})`),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: C.border } },
        axisLabel: { color: C.ink, fontSize: 12, width: 170, overflow: "truncate" },
      },
      series: [
        {
          name: metric.label,
          type: "bar",
          barWidth: 18,
          data: rows.map((r) => {
            const val = r.value ?? 0;
            let color: string = C.focus;
            if (r.value === null) color = C.neutral;
            else if (metric.unit === "count") color = C.info;
            else if (metric.higherIsBetter) {
              color = val >= 85 ? C.focus : val >= 70 ? C.warning : C.danger;
            } else if (metric.unit === "pct") {
              color = val === 0 ? C.focus : val <= 15 ? C.warning : C.danger;
            } else {
              color = val <= maxVal * 0.5 ? C.focus : val <= maxVal * 0.8 ? C.warning : C.danger;
            }
            return {
              value: val,
              row: r,
              itemStyle: {
                color,
                opacity: selectedRowKey && selectedRowKey !== r.key ? 0.45 : 1,
                borderRadius: [0, 4, 4, 0],
              },
            };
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
              return r ? formatPivotMetricValue(r.value, metric.unit) : "—";
            },
          },
          markLine:
            overallValue !== null && metric.unit !== "count"
              ? {
                  symbol: ["none", "none"],
                  silent: true,
                  lineStyle: { color: C.primary, type: "dashed", width: 1.4 },
                  label: {
                    formatter: `整体 ${formatPivotMetricValue(overallValue, metric.unit)}`,
                    position: "insideEndTop",
                    color: C.primary,
                    fontSize: 11,
                  },
                  data: [{ xAxis: overallValue }],
                }
              : undefined,
        },
        ...(showCI
          ? [
              {
                name: "95% 置信区间",
                type: "custom" as const,
                silent: true,
                renderItem: renderWhisker,
                data: rows.map((r, i) => [r.ciLow ?? 0, i, r.ciHigh ?? 0]),
                z: 4,
              },
            ]
          : []),
      ],
    };
  }, [rows, overallValue, metric, showCI, maxVal, selectedRowKey]);

  const height = Math.max(180, Math.min(720, rows.length * 36 + 56));
  return (
    <UiEChart
      option={option}
      height={height}
      label={`按${dimLabel}统计${metric.label}，共 ${rows.length} 组`}
      onPointClick={(ev) => {
        const row = rows[ev.dataIndex];
        if (row) onSelectRow(row);
      }}
    />
  );
}

function HoldoutAggregatePivot({ summaries }: { summaries: EvalHoldoutSliceSummary[] }) {
  const [selectedDim, setSelectedDim] = useState<EvalPivotDimensionKey | undefined>(
    summaries[0]?.dimension,
  );
  const current = summaries.find((s) => s.dimension === selectedDim) ?? summaries[0];
  if (!current) {
    return (
      <div className="rep-card">
        <p className="exec-sub" style={{ margin: 0 }}>
          Holdout 报告当前无满足最小样本量（n ≥ 3）的聚合维度切片。
        </p>
      </div>
    );
  }
  const rows: PivotSliceRow[] = current.buckets.map((b) => ({
    key: b.key,
    trialCount: b.trialCount,
    judgedCount: b.judgedCount,
    passedCount: b.passedCount,
    failedCount: b.judgedCount - b.passedCount,
    hardGateCount: 0,
    passRate: b.passRate,
    avgScore: b.avgScore,
    hardGateRate: null,
    p95LatencyMs: b.p95LatencyMs,
    value: b.passRate !== null ? Math.round(b.passRate * 1000) / 10 : null,
    ciLow: null,
    ciHigh: null,
    itemIds: [],
  }));
  const metric: EvalPivotMetricOption = {
    key: "pass_rate",
    label: "通过率",
    unit: "pct",
    higherIsBetter: true,
  };
  return (
    <div className="rep-tab-stack">
      <div className="exec-banner info" role="status" style={{ marginBottom: 0 }}>
        Holdout 脱敏模式：仅展示样本数 ≥ 3 的一维聚合切片，屏蔽二维细粒度交叉与逐题下钻。
      </div>
      <section className="rep-card">
        <div className="rep-card-head">
          <div>
            <h3>聚合业务维度切片</h3>
            <p className="rep-card-sub">按业务维度查看通过率分布</p>
          </div>
          <Select
            className="eval-select"
            aria-label="选择聚合维度"
            value={current.dimension}
            onChange={(v) => setSelectedDim(v as EvalPivotDimensionKey)}
            options={summaries.map((s) => ({ value: s.dimension, label: s.label }))}
          />
        </div>
        <PivotSliceBarChart
          rows={rows}
          overallValue={null}
          dimLabel={current.label}
          metric={metric}
          selectedRowKey={null}
          onSelectRow={() => {}}
        />
      </section>
    </div>
  );
}

export function ReportPivotTab({
  client,
  reportId,
  revisionNo,
  onInspectTrial,
}: {
  client: ExecClient;
  reportId: string;
  revisionNo: number;
  onInspectTrial?: (itemId: string) => void;
}) {
  const path = `reports/${encodeURIComponent(reportId)}/analytics?revision=${revisionNo}`;
  const { value, error, retry } = useRead<EvalReportAnalyticsResponse>(client, path);

  if (error) {
    return (
      <div className="exec-banner danger">
        {error}{" "}
        <button type="button" className="exec-link-btn" onClick={retry}>
          重试
        </button>
      </div>
    );
  }
  if (!value) return <Reading error={error} retry={retry} label="正在加载业务维度与透视数据…" />;

  if (value.holdoutRedacted) {
    return <HoldoutAggregatePivot summaries={value.holdoutSummaries ?? []} />;
  }

  if (!value.dimensions.length || !value.facts.length) {
    return (
      <section className="rep-card">
        <p className="exec-sub" style={{ margin: 0 }}>
          当前评测报告缺少可供交叉对比的多值业务维度（各题特征一致或尚未标注）。
        </p>
      </section>
    );
  }

  return (
    <InteractivePivotWorkbench
      key={`${reportId}:${revisionNo}`}
      analytics={value}
      onInspectTrial={onInspectTrial}
    />
  );
}

function InteractivePivotWorkbench({
  analytics,
  onInspectTrial,
}: {
  analytics: EvalReportAnalyticsResponse;
  onInspectTrial?: (itemId: string) => void;
}) {
  const { dimensions, metrics, facts, method } = analytics;
  const presets = useMemo(() => getPivotPresets(method, dimensions), [method, dimensions]);
  const initialPreset = presets[0];

  const [mode, setMode] = useState<"2d" | "1d">(
    initialPreset ? initialPreset.mode : dimensions.length >= 2 ? "2d" : "1d",
  );
  const [rowDimKey, setRowDimKey] = useState<EvalPivotDimensionKey>(
    initialPreset?.rowDim ?? dimensions[0].key,
  );
  const [colDimKey, setColDimKey] = useState<EvalPivotDimensionKey>(
    initialPreset?.colDim ?? dimensions[1]?.key ?? dimensions[0].key,
  );
  const [metricKey, setMetricKey] = useState<string>(initialPreset?.metric ?? "pass_rate");
  const [activePresetId, setActivePresetId] = useState<string | null>(initialPreset?.id ?? null);
  const [selection, setSelection] = useState<{
    title: string;
    key: string;
    itemIds: string[];
  } | null>(null);

  const rowDim = dimensions.find((d) => d.key === rowDimKey) ?? dimensions[0];
  const colDim =
    dimensions.find((d) => d.key === colDimKey && d.key !== rowDim.key) ??
    dimensions.find((d) => d.key !== rowDim.key) ??
    rowDim;
  const metric = metrics.find((m) => m.key === metricKey) ?? metrics[0];
  const can2D = dimensions.length >= 2 && rowDim.key !== colDim.key;
  const effectiveMode = mode === "2d" && can2D ? "2d" : "1d";

  const slice1D = useMemo(
    () => (effectiveMode === "1d" ? computeSlice1D(facts, rowDim, metric) : null),
    [effectiveMode, facts, rowDim, metric],
  );

  const matrix2D = useMemo(
    () => (effectiveMode === "2d" ? computePivot2D(facts, rowDim, colDim, metric) : null),
    [effectiveMode, facts, rowDim, colDim, metric],
  );

  const factById = useMemo(() => new Map(facts.map((f) => [f.itemId, f])), [facts]);

  const selectedFacts = useMemo(() => {
    if (!selection) return [];
    return selection.itemIds
      .map((id) => factById.get(id))
      .filter((f): f is EvalReportAnalyticsFact => Boolean(f));
  }, [selection, factById]);

  function applyPreset(preset: PivotPreset) {
    setMode(preset.mode);
    setRowDimKey(preset.rowDim);
    if (preset.colDim) setColDimKey(preset.colDim);
    setMetricKey(preset.metric);
    setActivePresetId(preset.id);
    setSelection(null);
  }

  function swapAxes() {
    if (!can2D) return;
    setRowDimKey(colDim.key);
    setColDimKey(rowDim.key);
    setActivePresetId(null);
    setSelection(null);
  }

  return (
    <div className="rep-tab-stack">
      {/* Control Card: Presets + Free Dimension/Metric Picker */}
      <section className="rep-card rep-pivot-controls" aria-label="交叉透视维度配置">
        {presets.length > 0 && (
          <div className="rep-preset-row" role="group" aria-label="推荐业务透视视角">
            <span className="rep-preset-label">推荐视角</span>
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                className="exec-capsule rep-pill"
                aria-pressed={activePresetId === p.id}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        <div className="rep-pivot-toolbar">
          <div className="rep-mode-switch" role="group" aria-label="透视图表模式">
            <button
              type="button"
              className="rep-mode-btn"
              aria-pressed={effectiveMode === "2d"}
              disabled={!can2D}
              onClick={() => {
                setMode("2d");
                setActivePresetId(null);
                setSelection(null);
              }}
            >
              <Grid2x2 size={14} aria-hidden="true" />
              二维交叉热力图
            </button>
            <button
              type="button"
              className="rep-mode-btn"
              aria-pressed={effectiveMode === "1d"}
              onClick={() => {
                setMode("1d");
                setActivePresetId(null);
                setSelection(null);
              }}
            >
              <BarChart3 size={14} aria-hidden="true" />
              一维切片排行
            </button>
          </div>

          <div className="rep-axis-pickers">
            <label className="rep-axis-field">
              <span>{effectiveMode === "2d" ? "行维度" : "分析维度"}</span>
              <Select
                className="eval-select"
                aria-label="选择行维度"
                value={rowDim.key}
                onChange={(v) => {
                  const next = v as EvalPivotDimensionKey;
                  setRowDimKey(next);
                  if (next === colDim.key) {
                    const fallback = dimensions.find((d) => d.key !== next);
                    if (fallback) setColDimKey(fallback.key);
                  }
                  setActivePresetId(null);
                  setSelection(null);
                }}
                options={dimensions.map((d) => ({
                  value: d.key,
                  label: `${d.label} (${d.values.length})`,
                }))}
              />
            </label>

            {effectiveMode === "2d" && (
              <>
                <button
                  type="button"
                  className="rep-swap-btn"
                  aria-label="交换行维度与列维度"
                  title="交换行列"
                  onClick={swapAxes}
                >
                  <ArrowLeftRight size={15} aria-hidden="true" />
                </button>
                <label className="rep-axis-field">
                  <span>列维度</span>
                  <Select
                    className="eval-select"
                    aria-label="选择列维度"
                    value={colDim.key}
                    onChange={(v) => {
                      setColDimKey(v as EvalPivotDimensionKey);
                      setActivePresetId(null);
                      setSelection(null);
                    }}
                    options={dimensions
                      .filter((d) => d.key !== rowDim.key)
                      .map((d) => ({
                        value: d.key,
                        label: `${d.label} (${d.values.length})`,
                      }))}
                  />
                </label>
              </>
            )}

            <label className="rep-axis-field">
              <span>透视指标</span>
              <Select
                className="eval-select"
                aria-label="选择透视指标"
                value={metric.key}
                onChange={(v) => {
                  setMetricKey(v);
                  setActivePresetId(null);
                }}
                options={metrics.map((m) => ({ value: m.key, label: m.label }))}
              />
            </label>
          </div>
        </div>
      </section>

      {/* Main Chart Card */}
      <section className="rep-card" aria-label="透视分析图表">
        <div className="rep-card-head">
          <div>
            <h3>
              {effectiveMode === "2d"
                ? `${rowDim.label} × ${colDim.label} · ${metric.label}`
                : `${rowDim.label} · ${metric.label}切片排行`}
            </h3>
            <p className="rep-card-sub">
              {effectiveMode === "2d"
                ? `格内显示指标值与通过/总计，点击任意单元格下钻查看命中试次${rowDim.multi || colDim.multi ? "（多值标签样本可计入多个分组）" : ""}`
                : `${metric.key === "pass_rate" ? "黑色短线为 95% Wilson 置信区间，防止小样本切片误判；" : ""}点击任意切片条下钻查看明细`}
            </p>
          </div>
          <span className="rep-card-meta">覆盖 {facts.length} 条试次</span>
        </div>

        {effectiveMode === "2d" && matrix2D ? (
          <PivotHeatmapChart
            matrix={matrix2D}
            rowLabel={rowDim.label}
            colLabel={colDim.label}
            metric={metric}
            selectedKey={selection?.key ?? null}
            onSelectCell={(rk, ck, itemIds) => {
              const key = `${rk}\u0000${ck}`;
              setSelection((prev) =>
                prev?.key === key
                  ? null
                  : { title: `${rowDim.label}：${rk} × ${colDim.label}：${ck}`, key, itemIds },
              );
            }}
          />
        ) : slice1D ? (
          <>
            <PivotSliceBarChart
              rows={slice1D.rows}
              overallValue={slice1D.overall.value}
              dimLabel={rowDim.label}
              metric={metric}
              selectedRowKey={selection?.key ?? null}
              onSelectRow={(row) => {
                setSelection((prev) =>
                  prev?.key === row.key
                    ? null
                    : { title: `${rowDim.label}：${row.key}`, key: row.key, itemIds: row.itemIds },
                );
              }}
            />
            <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
              <table className="exec-table compact">
                <thead>
                  <tr>
                    <th>{rowDim.label}</th>
                    <th>试次数</th>
                    <th>通过 / 已判</th>
                    <th>通过率</th>
                    <th>平均分</th>
                    <th>硬门槛拦截</th>
                    <th>P95 时延</th>
                  </tr>
                </thead>
                <tbody>
                  {slice1D.rows.map((r) => (
                    <tr
                      key={r.key}
                      className="clickable"
                      onClick={() =>
                        setSelection((prev) =>
                          prev?.key === r.key
                            ? null
                            : {
                                title: `${rowDim.label}：${r.key}`,
                                key: r.key,
                                itemIds: r.itemIds,
                              },
                        )
                      }
                    >
                      <td>
                        <button type="button" className="exec-link-btn">
                          {r.key}
                        </button>
                      </td>
                      <td>{r.trialCount}</td>
                      <td>
                        {r.passedCount} / {r.judgedCount}
                      </td>
                      <td>
                        <strong>{formatPct(r.passRate)}</strong>
                      </td>
                      <td>{r.avgScore ?? "—"}</td>
                      <td>{r.hardGateCount}</td>
                      <td>{formatLatency(r.p95LatencyMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>

      {/* Interactive Drilldown List */}
      {selection && (
        <section className="rep-card rep-drilldown" aria-label="透视切片下钻试次">
          <div className="rep-card-head">
            <div>
              <h3>
                下钻试次 · {selection.title}（{selectedFacts.length} 条）
              </h3>
              <p className="rep-card-sub">点击样本编号或「证据」直接核对原题、金标与执行轨迹</p>
            </div>
            <UiButton variant="quiet" onClick={() => setSelection(null)}>
              <X size={14} aria-hidden="true" />
              关闭下钻
            </UiButton>
          </div>
          <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
            <table className="exec-table compact">
              <thead>
                <tr>
                  <th>样本</th>
                  <th>判定 / 得分</th>
                  <th>关键标签</th>
                  <th>时延 / 消耗</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {selectedFacts.map((f) => {
                  const vm = verdictMeta(f.verdict);
                  const tags = [
                    f.dimensions.intentCategory?.[0],
                    f.dimensions.difficulty?.[0],
                    f.dimensions.stratum?.[0],
                    f.dimensions.historyTurns?.[0],
                  ].filter(Boolean);
                  return (
                    <tr key={f.itemId}>
                      <td>
                        <div className="exec-stack">
                          {onInspectTrial ? (
                            <button
                              type="button"
                              className="exec-link-btn"
                              onClick={() => onInspectTrial(f.itemId)}
                            >
                              {f.externalId}
                            </button>
                          ) : (
                            <strong>{f.externalId}</strong>
                          )}
                          <span className="exec-sub exec-clip">{f.question}</span>
                        </div>
                      </td>
                      <td>
                        <span className="eval-tag" data-tone={vm.tone}>
                          {vm.label}
                          {f.score !== null ? ` · ${f.score}` : ""}
                        </span>
                        {f.hardGateFailed && (
                          <div className="exec-sub" style={{ color: "var(--danger)" }}>
                            硬门槛拦截
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="exec-meta-row" style={{ marginTop: 0 }}>
                          {tags.map((t) => (
                            <span key={t} className="eval-tag">
                              {t}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="exec-sub">
                        {formatLatency(f.latencyMs)} · {f.totalTokens.toLocaleString()} tok
                      </td>
                      <td>
                        {onInspectTrial && (
                          <UiButton variant="secondary" onClick={() => onInspectTrial(f.itemId)}>
                            证据
                          </UiButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

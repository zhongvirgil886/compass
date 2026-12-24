import { RadarComponent } from "echarts/components";
import { PieChart, RadarChart } from "echarts/charts";
import { use as registerCharts } from "echarts/core";
import type { Definition } from "@/contracts/evalops-policy";
import { EChart } from "@/features/contextops/charts";
import { metrics } from "./rule-trial";

registerCharts([PieChart, RadarChart, RadarComponent]);

type Scoring = Definition["scoring"];
type Weight = { name: string; weight: number };

function dimensions(c: Scoring): Weight[] {
  if (c.kind === "weighted" || c.kind === "weighted_metrics") return c.metrics;
  if (c.kind === "rubric") return c.criteria;
  if (c.kind === "retrieval")
    return (Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => ({
      name: metrics[key],
      weight: c.weights[key],
    }));
  return [];
}

function conditions(c: Scoring): [string, string][] {
  if (c.kind === "checklist")
    return [
      ["检查项", c.items.length + " 项"],
      ["计分规则", "按满足比例计分"],
    ];
  if (c.kind === "match" || c.kind === "binary_match")
    return [
      ["计分阶段", c.stage === "final" ? "最终结果" : "原判"],
      ["全部匹配", "100 分"],
      ["任一不匹配", "0 分"],
    ];
  if (c.kind === "coverage")
    return [
      ["必要事实覆盖率", "权重 100%"],
      ["关键动作", "硬约束"],
      ["预算与停止", "硬约束"],
    ];
  return [];
}

const color = (index: number) => `var(--slice-${index})`;

function radarOption(weights: Weight[]) {
  const count = weights.length;
  const max = Math.max(...weights.map(({ weight }) => weight));
  return {
    animation: false,
    radar: {
      shape: "polygon",
      startAngle: count === 4 ? 135 : 90,
      center: ["50%", count === 3 ? "62%" : "50%"],
      // 四边形沿对角线量半径，给各顶点的图例色点留出空间。
      radius: count === 4 ? 52 : count === 3 ? 44 : 38,
      splitNumber: 3,
      axisNameGap: 3,
      axisName: { formatter: "●", fontSize: 11 },
      indicator: weights.map(({ name }, index) => ({ name, max, color: color(index) })),
      axisLine: { lineStyle: { color: "var(--border-strong)" } },
      splitLine: { lineStyle: { color: "var(--border-strong)" } },
      splitArea: { show: false },
    },
    series: [
      {
        type: "radar",
        silent: true,
        symbolSize: 4,
        color: "var(--method-color)",
        areaStyle: { opacity: 0.24 },
        data: [{ value: weights.map(({ weight }) => weight) }],
      },
    ],
  };
}

export function ScoringOverview({ scoring }: { scoring: Scoring }) {
  const weights = dimensions(scoring);
  const weighted = weights.length > 0;
  const rows = weighted
    ? weights.map(({ name, weight }) => [name, weight + "%"])
    : conditions(scoring);
  const axes =
    scoring.kind === "checklist" && scoring.items.length <= 10
      ? scoring.items.map(({ name }) => ({ name, weight: 1 }))
      : weights;
  const radar = axes.length >= 3;
  return (
    <div className="rule-overview">
      <div className={radar ? "rule-radar" : "rule-dial"}>
        {axes.length > 0 && (
          <EChart
            key={axes.length}
            label={
              scoring.kind === "checklist"
                ? scoring.items.length + " 项等权检查"
                : "评分权重，" + rows.map(([label, value]) => label + " " + value).join("，")
            }
            height={104}
            option={
              radar
                ? radarOption(axes)
                : {
                    animation: false,
                    series: [
                      {
                        type: "pie",
                        radius: ["73%", "98%"],
                        silent: true,
                        label: { show: false },
                        itemStyle: {
                          borderColor: "var(--surface)",
                          borderWidth: 2,
                          borderRadius: 3,
                        },
                        data: axes.map(({ name, weight }, index) => ({
                          value: weight,
                          name,
                          itemStyle: { color: color(index) },
                        })),
                      },
                    ],
                  }
            }
          />
        )}
        <div className="rule-threshold">
          <strong>
            {scoring.pass_score}
            <span> 分</span>
          </strong>
          通过线
        </div>
      </div>
      <dl className="rule-legend">
        {rows.map(([label, value], index) => (
          <div key={label}>
            <dt>
              {weighted && <i aria-hidden="true" style={{ backgroundColor: color(index) }} />}
              {label}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

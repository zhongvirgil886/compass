"use client";

import type {
  EvalPartStat,
  EvalReportSnapshot,
  EvalReportVisuals,
  EvalRubricDimensionStat,
} from "@/contracts/evalops-execution";
import { formatLatency, formatPct } from "../exec-format";
import {
  DenominatorFunnelChart,
  EfficiencyScatterChart,
  PartBreakdownChart,
  QualityRadarChart,
  RubricBreakdownChart,
  ScoreHistogramChart,
  StabilityBreakdownChart,
  StratumBreakdownChart,
} from "./report-charts";

function methodPanelTitle(kind: EvalReportVisuals["scoringKind"]) {
  switch (kind) {
    case "rubric":
      return {
        title: "量规维度打分与档位分布",
        subtitle: "按评分标准各维度展示平均档位、得分率、权重折算均分与 2 / 1 / 0 / N/A 分布",
      };
    case "weighted_metrics":
      return {
        title: "检索分项得分剖析",
        subtitle: "对比召回、精确率与排序的均分、中位数与配置权重",
      };
    case "binary_match":
      return {
        title: "意图分流阶段命中率",
        subtitle: "对比初判 (JEV) 与终判 (Final) 精确匹配表现",
      };
    case "checklist":
      return {
        title: "检查项通过率分布",
        subtitle: "逐项核对规则检查清单的满足比例",
      };
    default:
      return {
        title: "方法判分剖析",
        subtitle: "当前评测集绑定方法的分项统计",
      };
  }
}

function RubricDimensionTable({ rows }: { rows: EvalRubricDimensionStat[] }) {
  const hasNa = rows.some((r) => r.naCount > 0);
  return (
    <div className="rep-table-col">
      <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
        <table className="exec-table rep-compact-table" aria-label="评分标准量规分维度得分明细">
          <thead>
            <tr>
              <th>评分维度</th>
              <th className="num">均档</th>
              <th className="num">得分率</th>
              <th className="num">折算均分</th>
              <th className="num">2 / 1 / 0 / N/A</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const weightedMean =
                r.meanRating !== null && r.weight != null
                  ? (Math.round((r.meanRating / 2) * r.weight * 10) / 10).toFixed(1)
                  : null;
              const pctTone =
                r.meanPct === null
                  ? undefined
                  : r.meanPct >= 85
                    ? "A"
                    : r.meanPct >= 70
                      ? "B"
                      : "D";
              return (
                <tr key={r.id}>
                  <td>
                    <div className="exec-stack">
                      <strong>{r.label}</strong>
                      {r.weight != null && <span className="exec-sub">权重 {r.weight}%</span>}
                    </div>
                  </td>
                  <td className="num">
                    {r.meanRating !== null ? `${r.meanRating.toFixed(2)} / 2` : "—"}
                  </td>
                  <td className="num">
                    {r.meanPct !== null ? (
                      <span className="eval-tag" data-tone={pctTone}>
                        {r.meanPct}%
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="num">
                    {weightedMean !== null && r.weight != null
                      ? `${weightedMean} / ${r.weight}`
                      : "—"}
                  </td>
                  <td className="num">
                    {r.level2Count} / {r.level1Count} / {r.level0Count} / {r.naCount}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasNa && (
        <p className="rep-table-note">
          注：均档与折算均分按适用题统计（排除 N/A）；单题存在 N/A 时总分按适用权重重归一。
        </p>
      )}
    </div>
  );
}

function PartDimensionTable({
  rows,
  scoringKind,
}: {
  rows: EvalPartStat[];
  scoringKind: EvalReportVisuals["scoringKind"];
}) {
  const isRate = scoringKind === "binary_match" || scoringKind === "checklist";
  return (
    <div className="rep-table-col">
      <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
        <table className="exec-table rep-compact-table" aria-label="评分标准分项指标得分明细">
          <thead>
            <tr>
              <th>分项指标</th>
              {!isRate && <th className="num">权重</th>}
              <th className="num">{isRate ? "命中率" : "均分"}</th>
              {!isRate && <th className="num">P50</th>}
              {!isRate && <th className="num">最小 / 最大</th>}
              <th className="num">有效样本</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.label}</strong>
                </td>
                {!isRate && <td className="num">{r.weight != null ? r.weight : "—"}</td>}
                <td className="num">
                  <strong>
                    {r.mean !== null ? (isRate ? `${r.mean}%` : `${r.mean} 分`) : "—"}
                  </strong>
                </td>
                {!isRate && <td className="num">{r.p50 ?? "—"}</td>}
                {!isRate && (
                  <td className="num">
                    {r.min ?? "—"} / {r.max ?? "—"}
                  </td>
                )}
                <td className="num">{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ReportOverviewTab({
  snap,
  onInspectTrial,
}: {
  snap: EvalReportSnapshot;
  onInspectTrial?: (itemId: string) => void;
}) {
  const visuals = snap.analysis?.visuals;
  const scoringKind = visuals?.scoringKind ?? "unknown";
  const methodHeading = methodPanelTitle(scoringKind);
  const hasRubric = Boolean(visuals && visuals.rubricBreakdown.length > 0);
  const hasParts = Boolean(visuals && visuals.partBreakdown.length > 0);
  const hasStrata = Boolean(visuals && visuals.stratumBreakdown.length > 1);
  const hasScatter = Boolean(!snap.holdoutRedacted && visuals && visuals.scatterPoints.length > 0);
  const stability = visuals?.stabilityBreakdown ?? null;
  const primaryBinding = snap.byMethod?.[0];
  const dimensions = snap.dimensions ?? [];

  return (
    <div className="rep-tab-stack">
      {/* 1. Sample Denominator Funnel */}
      <section className="rep-card" aria-label="样本分母与健康度">
        <div className="rep-card-head">
          <div>
            <h3>样本执行与判分健康度</h3>
            <p className="rep-card-sub">
              计划 {snap.denominator.totalPlanned} 试次
              {snap.gradingCoverage != null
                ? ` · 判分覆盖率 ${(snap.gradingCoverage * 100).toFixed(1)}%`
                : ""}
              {snap.analysis ? ` · 实际尝试 ${snap.analysis.attemptCount} 次` : ""}
            </p>
          </div>
          {snap.denominator.cancelledCount > 0 && (
            <span className="eval-tag" data-tone="B">
              已取消 {snap.denominator.cancelledCount}
            </span>
          )}
        </div>

        <DenominatorFunnelChart denominator={snap.denominator} />

        <div className="exec-denom-list rep-denom-strip">
          <div>
            <span>应测</span>
            <strong>{snap.denominator.eligibleCount}</strong>
          </div>
          <div>
            <span>有效</span>
            <strong>{snap.denominator.validCount}</strong>
          </div>
          <div>
            <span>已判</span>
            <strong>{snap.denominator.judgedCount}</strong>
          </div>
          <div>
            <span>待复核</span>
            <strong>{snap.denominator.reviewPendingCount}</strong>
          </div>
          <div>
            <span>无效</span>
            <strong>{snap.denominator.invalidCount}</strong>
          </div>
          <div>
            <span>基础设施失败</span>
            <strong>{snap.denominator.infraFailedCount}</strong>
          </div>
        </div>
      </section>

      {/* 2. 5-Dimension Quality Scorecard (Radar + Structured Rows) */}
      <section className="rep-card" aria-label="能力画像与分析快照">
        <div className="rep-card-head">
          <div>
            <h3>能力画像与分析快照</h3>
            <p className="rep-card-sub">
              评测运行五维独立评估（任务质量、可靠性、稳定性、效率、安全合规），不折算综合总分
            </p>
          </div>
          {snap.analysis && (
            <span className="rep-card-meta">
              {snap.analysis.caseCount} 题 · {snap.analysis.trialCount} 试次
            </span>
          )}
        </div>

        <div className="rep-radar-layout">
          <div className="rep-radar-plot">
            <QualityRadarChart dimensions={dimensions} />
          </div>
          <div className="rep-dim-list">
            {dimensions.map((dim) => {
              const tone = dim.status === "pass" ? "A" : dim.status === "fail" ? "D" : "B";
              const statusText =
                dim.status === "pass"
                  ? "达标"
                  : dim.status === "fail"
                    ? "未达标"
                    : dim.status === "unknown"
                      ? "不可用"
                      : "待关注";
              const pct = dim.score !== null ? Math.max(0, Math.min(100, dim.score)) : 0;
              return (
                <div key={dim.id} className="exec-metric-col rep-dim-row">
                  <div className="rep-dim-row-top">
                    <span className="rep-dim-name">{dim.label}</span>
                    <span className="eval-tag" data-tone={tone}>
                      {statusText}
                    </span>
                    <strong className="rep-dim-score">
                      {dim.score !== null ? `${dim.score}` : "—"}
                    </strong>
                  </div>
                  <div className="rep-dim-gauge" aria-hidden="true">
                    <i data-status={dim.status} style={{ width: `${pct}%` }} />
                  </div>
                  <div className="exec-sub">{dim.summary}</div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. Standard Criteria / Sub-Metric Breakdown (Full-width Chart + Score Table) */}
      {(hasRubric || hasParts) && visuals ? (
        <section className="rep-card" aria-label={methodHeading.title}>
          <div className="rep-card-head">
            <div>
              <h3>{methodHeading.title}</h3>
              <p className="rep-card-sub">{methodHeading.subtitle}</p>
            </div>
            {primaryBinding && (
              <span className="rep-card-meta">
                {primaryBinding.standardName} v{primaryBinding.standardVersion}
              </span>
            )}
          </div>
          <div className="rep-split-layout">
            <div style={{ minWidth: 0 }}>
              {hasRubric ? (
                <RubricBreakdownChart rows={visuals.rubricBreakdown} />
              ) : (
                <PartBreakdownChart rows={visuals.partBreakdown} scoringKind={scoringKind} />
              )}
            </div>
            {hasRubric ? (
              <RubricDimensionTable rows={visuals.rubricBreakdown} />
            ) : (
              <PartDimensionTable rows={visuals.partBreakdown} scoringKind={scoringKind} />
            )}
          </div>
        </section>
      ) : null}

      {/* 4. Score Distribution (+ Stratum Slice or Fallback Summary) */}
      {hasRubric || hasParts ? (
        <div className={hasStrata ? "rep-grid-2" : undefined}>
          <section className="rep-card" aria-label="得分分布直方图">
            <div className="rep-card-head">
              <div>
                <h3>得分分布与通过线</h3>
                <p className="rep-card-sub">
                  有效均分 {snap.avgScore ?? "—"}
                  {visuals?.passScore != null ? ` · 通过线 ${visuals.passScore} 分` : ""}
                  {" · "}高分标红代表被硬门槛拦截
                </p>
              </div>
            </div>
            {visuals ? (
              <ScoreHistogramChart buckets={visuals.scoreHistogram} passScore={visuals.passScore} />
            ) : (
              <p className="exec-sub">当前修订缺少逐题得分分布快照</p>
            )}
          </section>

          {hasStrata && visuals && (
            <section className="rep-card" aria-label="分层表现切片">
              <div className="rep-card-head">
                <div>
                  <h3>分层通过率切片</h3>
                  <p className="rep-card-sub">
                    按评测集分层（stratum）由低到高排序，快速识别薄弱分组
                  </p>
                </div>
              </div>
              <StratumBreakdownChart
                rows={visuals.stratumBreakdown}
                overallPassRate={snap.passRate}
              />
            </section>
          )}
        </div>
      ) : (
        <>
          <div className="rep-grid-2">
            <section className="rep-card" aria-label="得分分布直方图">
              <div className="rep-card-head">
                <div>
                  <h3>得分分布与通过线</h3>
                  <p className="rep-card-sub">
                    有效均分 {snap.avgScore ?? "—"}
                    {visuals?.passScore != null ? ` · 通过线 ${visuals.passScore} 分` : ""}
                    {" · "}高分标红代表被硬门槛拦截
                  </p>
                </div>
              </div>
              {visuals ? (
                <ScoreHistogramChart
                  buckets={visuals.scoreHistogram}
                  passScore={visuals.passScore}
                />
              ) : (
                <p className="exec-sub">当前修订缺少逐题得分分布快照</p>
              )}
            </section>

            <section className="rep-card" aria-label={methodHeading.title}>
              <div className="rep-card-head">
                <div>
                  <h3>{methodHeading.title}</h3>
                  <p className="rep-card-sub">{methodHeading.subtitle}</p>
                </div>
              </div>
              {primaryBinding ? (
                <dl className="exec-kv-list">
                  <div className="exec-kv-row">
                    <dt>评测集</dt>
                    <dd>
                      {primaryBinding.setName} v{primaryBinding.setVersion}（
                      {primaryBinding.partition === "test" ? "测试集" : "验证集"}）
                    </dd>
                  </div>
                  <div className="exec-kv-row">
                    <dt>通过 / 已判</dt>
                    <dd>
                      {primaryBinding.passed} / {primaryBinding.judged}（
                      {formatPct(primaryBinding.passRate)}）
                    </dd>
                  </div>
                  <div className="exec-kv-row">
                    <dt>有效均分</dt>
                    <dd>{primaryBinding.avgScore ?? "—"}</dd>
                  </div>
                  <div className="exec-kv-row">
                    <dt>时延 P50 / P95</dt>
                    <dd>
                      {formatLatency(primaryBinding.p50LatencyMs)} /{" "}
                      {formatLatency(primaryBinding.p95LatencyMs)}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="exec-sub">当前判分规则未产生分项明细</p>
              )}
            </section>
          </div>

          {hasStrata && visuals && (
            <section className="rep-card" aria-label="分层表现切片">
              <div className="rep-card-head">
                <div>
                  <h3>分层通过率切片</h3>
                  <p className="rep-card-sub">
                    按评测集分层（stratum）由低到高排序，快速识别薄弱分组
                  </p>
                </div>
              </div>
              <StratumBreakdownChart
                rows={visuals.stratumBreakdown}
                overallPassRate={snap.passRate}
              />
            </section>
          )}
        </>
      )}

      {/* 5. Repeated-Sampling Stability (when repeatCount > 1) */}
      {stability && (
        <section className="rep-card" aria-label="重复采样稳定性分布">
          <div className="rep-card-head">
            <div>
              <h3>重复采样稳定性（每题执行 {stability.repeatCount} 次）</h3>
              <p className="rep-card-sub">
                Pass@{stability.repeatCount} {formatPct(snap.passAtK)} · Pass^
                {stability.repeatCount} {formatPct(snap.passPowK)} · 波动题 {stability.flaky} /{" "}
                {stability.totalCases} 题
              </p>
            </div>
          </div>
          <StabilityBreakdownChart stability={stability} />
        </section>
      )}

      {/* 6. Efficiency vs Quality Quadrant Scatter (non-Holdout only) */}
      {hasScatter && visuals && (
        <section className="rep-card" aria-label="时延与得分分布象限">
          <div className="rep-card-head">
            <div>
              <h3>时延与得分象限</h3>
              <p className="rep-card-sub">
                气泡大小反映 Token
                消耗；定位“高耗时低分”或“高分被硬门槛拦截”的异常试次，点击圆点查看证据
              </p>
            </div>
            <span className="rep-card-meta">
              P50 {formatLatency(snap.p50LatencyMs)} · P95 {formatLatency(snap.p95LatencyMs)}
            </span>
          </div>
          <EfficiencyScatterChart
            points={visuals.scatterPoints}
            passScore={visuals.passScore}
            p50LatencyMs={snap.p50LatencyMs}
            onSelectTrial={onInspectTrial}
          />
        </section>
      )}
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import { UiButton } from "@/components/ui/button";
import type { EvalReportSnapshot, EvalReportSummary } from "@/contracts/evalops-execution";
import { MethodChip, verdictMeta } from "../exec-format";
import { gateLabel } from "../trial-materials";
import { FailureCategoryChart, GateParetoChart } from "./report-charts";

export function ReportFailuresTab({
  report,
  snap,
  onInspectTrial,
}: {
  report: EvalReportSummary;
  snap: EvalReportSnapshot;
  onInspectTrial?: (itemId: string) => void;
}) {
  const [selectedGate, setSelectedGate] = useState<string | null>(null);
  const failureSummary = snap.analysis?.failureSummary ?? [];
  const gateFailures = useMemo(() => snap.gateFailures ?? [], [snap.gateFailures]);
  const topFailures = useMemo(() => snap.topFailures ?? [], [snap.topFailures]);

  const matchedExternalIds = useMemo(() => {
    if (!selectedGate) return null;
    const entry = gateFailures.find((g) => g.gate === selectedGate);
    return entry ? new Set(entry.samples) : null;
  }, [selectedGate, gateFailures]);

  const visibleFailures = useMemo(() => {
    if (!selectedGate) return topFailures;
    const label = gateLabel(selectedGate);
    return topFailures.filter(
      (f) =>
        matchedExternalIds?.has(f.externalId) ||
        f.reasons.some((r) => r.includes(label) || r.includes(selectedGate)),
    );
  }, [selectedGate, matchedExternalIds, topFailures]);

  return (
    <div className="rep-tab-stack">
      <div className="rep-grid-2">
        <section className="rep-card" aria-label="硬门槛拦截帕累托">
          <div className="rep-card-head">
            <div>
              <h3>硬门槛拦截帕累托</h3>
              <p className="rep-card-sub">
                {gateFailures.length > 0
                  ? snap.holdoutRedacted
                    ? "按拦截次数降序统计，Holdout 报告仅展示聚合计数"
                    : "按拦截次数降序排列，点击柱条或下方标签可联动筛选样本"
                  : "所有已检查的权限、安全与过程硬门槛均未触发拦截"}
              </p>
            </div>
            {selectedGate && (
              <UiButton variant="quiet" onClick={() => setSelectedGate(null)}>
                清除筛选
              </UiButton>
            )}
          </div>
          <GateParetoChart
            gateFailures={gateFailures}
            selectedGate={selectedGate}
            onSelectGate={
              snap.holdoutRedacted
                ? undefined
                : (gate) => setSelectedGate((prev) => (prev === gate ? null : gate))
            }
          />
          {gateFailures.length > 0 && !snap.holdoutRedacted && (
            <div className="rep-filter-pills" role="group" aria-label="按硬门槛筛选失败样本">
              <button
                type="button"
                className="exec-capsule rep-pill"
                aria-pressed={selectedGate === null}
                onClick={() => setSelectedGate(null)}
              >
                全部 ({topFailures.length})
              </button>
              {gateFailures.map((g) => (
                <button
                  key={g.gate}
                  type="button"
                  className="exec-capsule rep-pill"
                  aria-pressed={selectedGate === g.gate}
                  onClick={() => setSelectedGate((prev) => (prev === g.gate ? null : g.gate))}
                >
                  {gateLabel(g.gate)}
                  <span className="exec-pill-count">{g.count}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="rep-card" aria-label="异常与未决分类">
          <div className="rep-card-head">
            <div>
              <h3>失败与待复核分类</h3>
              <p className="rep-card-sub">
                严格区分模型质量未达标、基础设施故障、材料无效与待人工复核
              </p>
            </div>
          </div>
          <FailureCategoryChart
            failureSummary={failureSummary}
            reviewPendingCount={snap.denominator?.reviewPendingCount ?? 0}
          />
        </section>
      </div>

      <section className="rep-card" aria-label="典型未通过与异常样本">
        <div className="rep-card-head">
          <div>
            <h3>
              典型未通过与异常样本
              {selectedGate ? ` · ${gateLabel(selectedGate)}` : ""}
            </h3>
            <p className="rep-card-sub">
              {snap.holdoutRedacted
                ? "Holdout 终检报告严格屏蔽逐题样本与轨迹引用"
                : `展示最多 12 条典型异常样本，点击可直接展开试次证据抽屉`}
            </p>
          </div>
          {!snap.holdoutRedacted && topFailures.length > 0 && (
            <a className="exec-link-btn" href={`#jobs/${report.jobId}`}>
              前往运行页查看全部试次
            </a>
          )}
        </div>

        {snap.holdoutRedacted ? (
          <div className="exec-banner info" role="status" style={{ marginBottom: 0 }}>
            本报告来自受控进化
            Holdout（test）防过拟合验收，已脱敏隐藏逐题样本明细与失败样例编号。请结合上方聚合门禁统计与五维画像决策。
          </div>
        ) : visibleFailures.length === 0 ? (
          <p className="exec-sub" style={{ margin: 0 }}>
            {selectedGate
              ? `当前典型失败样本中未命中「${gateLabel(selectedGate)}」，可点击「清除筛选」或前往关联运行查看全部试次。`
              : "当前修订无未通过或执行失败样本。"}
          </p>
        ) : (
          <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
            <table className="exec-table compact">
              <thead>
                <tr>
                  <th>样本</th>
                  <th>方法</th>
                  <th>判定 / 得分</th>
                  <th>原因摘录</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleFailures.map((f) => (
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
                          <a className="exec-link-btn" href={`#jobs/${report.jobId}/${f.itemId}`}>
                            {f.externalId}
                          </a>
                        )}
                        <span className="exec-sub exec-clip">{f.question}</span>
                      </div>
                    </td>
                    <td>
                      <MethodChip method={f.method} />
                    </td>
                    <td>
                      <span className="eval-tag" data-tone={verdictMeta(f.verdict).tone}>
                        {verdictMeta(f.verdict).label}
                        {f.score !== null ? ` · ${f.score}` : ""}
                      </span>
                    </td>
                    <td className="exec-sub">
                      <div>{f.reasons.join("；")}</div>
                      {f.evidenceRefs && f.evidenceRefs.length > 0 && (
                        <div className="exec-meta-row" style={{ marginTop: 4 }}>
                          {f.evidenceRefs.slice(0, 3).map((ref) => (
                            <span className="eval-tag" key={ref} title={ref}>
                              {ref.length > 16 ? `${ref.slice(0, 16)}…` : ref}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        {onInspectTrial && (
                          <UiButton variant="secondary" onClick={() => onInspectTrial(f.itemId)}>
                            证据
                          </UiButton>
                        )}
                        <a className="ui-link-button" href={`#jobs/${report.jobId}/${f.itemId}`}>
                          运行页
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

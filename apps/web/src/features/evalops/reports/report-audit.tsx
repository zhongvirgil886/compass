"use client";

import { ChevronDown } from "lucide-react";
import { UiButton } from "@/components/ui/button";
import { UiCodeBlock } from "@/components/ui/code-block";
import type { EvalReportRevisionView, EvalReportSnapshot } from "@/contracts/evalops-execution";
import { formatCost, formatLatency, recMeta, triggerReasonLabel } from "../exec-format";
import { formatTime } from "../fields";

export function ReportAuditTab({
  snap,
  revisions,
  selectedRevisionNo,
  onSelectRevision,
}: {
  snap: EvalReportSnapshot;
  revisions: EvalReportRevisionView[];
  selectedRevisionNo: number;
  onSelectRevision: (revNo: number) => void;
}) {
  const [binding] = snap.manifest.bindings;

  return (
    <div className="rep-tab-stack">
      <div className="rep-grid-2">
        <section className="rep-card" aria-label="成本与执行遥测">
          <div className="rep-card-head">
            <div>
              <h3>成本与执行遥测</h3>
              <p className="rep-card-sub">按本次运行所有试次汇总 Token、分项费用与时延</p>
            </div>
          </div>
          <dl className="exec-kv-list">
            <div className="exec-kv-row">
              <dt>总 Token 消耗</dt>
              <dd>{snap.totalTokens.toLocaleString()} Tokens</dd>
            </div>
            <div className="exec-kv-row">
              <dt>总费用</dt>
              <dd>{formatCost(snap.totalCostMicrousd, snap.costUnknown)}</dd>
            </div>
            <div className="exec-kv-row">
              <dt>费用拆分</dt>
              <dd>
                {snap.costUnknown
                  ? "部分模型未配置单价，保留未知"
                  : `执行 ${formatCost(snap.execCostMicrousd, false)} · 重试 ${formatCost(snap.retryCostMicrousd, false)} · 裁判 ${formatCost(snap.judgeCostMicrousd, false)}`}
              </dd>
            </div>
            <div className="exec-kv-row">
              <dt>执行时延</dt>
              <dd>
                P50 {formatLatency(snap.p50LatencyMs)} / P95 {formatLatency(snap.p95LatencyMs)}
              </dd>
            </div>
            <div className="exec-kv-row">
              <dt>裁判模型</dt>
              <dd>{snap.manifest.judgeModel ?? "确定性规则 / 人工"}</dd>
            </div>
          </dl>
        </section>

        <section className="rep-card" aria-label="快照指纹与版本追溯">
          <div className="rep-card-head">
            <div>
              <h3>快照指纹与审计追溯</h3>
              <p className="rep-card-sub">用于核对冻结资产摘要、门禁策略版本与复现条件</p>
            </div>
          </div>
          <dl className="exec-kv-list">
            <div className="exec-kv-row">
              <dt>分析协议</dt>
              <dd>{snap.analysis?.analysisVersion ?? "—"}</dd>
            </div>
            <div className="exec-kv-row">
              <dt>执行规模</dt>
              <dd>
                {snap.analysis
                  ? `${snap.analysis.caseCount} 题 · ${snap.analysis.trialCount} 试次 · ${snap.analysis.attemptCount} 次尝试`
                  : "—"}
              </dd>
            </div>
            <div className="exec-kv-row">
              <dt>ReleaseSnapshot</dt>
              <dd>
                <code>{snap.analysis?.releaseSnapshotDigest?.slice(0, 16) ?? "—"}</code>
              </dd>
            </div>
            <div className="exec-kv-row">
              <dt>Policy 摘要</dt>
              <dd>
                <code>{snap.analysis?.policyDigest?.slice(0, 16) ?? "—"}</code>
              </dd>
            </div>
            {binding && (
              <div className="exec-kv-row">
                <dt>标准摘要</dt>
                <dd>
                  <code>{binding.standardDigest.slice(0, 16)}</code>
                </dd>
              </div>
            )}
          </dl>
        </section>
      </div>

      {/* Immutable revision timeline */}
      <section className="rep-card" aria-label="报告修订历史">
        <div className="rep-card-head">
          <div>
            <h3>不可变修订历史</h3>
            <p className="rep-card-sub">每次自动固化、人工复核、重评或手动修订均追加独立版本</p>
          </div>
        </div>
        <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>版本</th>
                <th>触发来源</th>
                <th>发布建议</th>
                <th>固化时间 / 创建人</th>
                <th>修订说明</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {revisions.map((rev) => {
                const rm = recMeta(rev.recommendation);
                const isCurrent = rev.revisionNo === selectedRevisionNo;
                return (
                  <tr key={rev.revisionNo}>
                    <td>
                      <strong>rev.{rev.revisionNo}</strong>
                    </td>
                    <td>{triggerReasonLabel(rev.triggerReason)}</td>
                    <td>
                      <span className="eval-tag" data-tone={rm.tone}>
                        {rm.label}
                      </span>
                    </td>
                    <td className="exec-sub">
                      {formatTime(rev.createdAt, "Asia/Shanghai")} · {rev.createdBy}
                    </td>
                    <td className="exec-sub">{rev.note || "—"}</td>
                    <td>
                      {isCurrent ? (
                        <span className="eval-tag" data-tone="A">
                          当前审阅
                        </span>
                      ) : (
                        <UiButton
                          variant="secondary"
                          onClick={() => onSelectRevision(rev.revisionNo)}
                        >
                          查看此版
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

      {/* Collapsible raw manifest JSON (collapsed by default per UI style guide) */}
      <details className="ui-disclosure">
        <summary>
          <span>查看原始运行配置快照（JSON）</span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="ui-disclosure-body">
          <UiCodeBlock
            title="运行配置快照"
            language="json"
            defaultWrap
            highlightJson
            code={JSON.stringify(snap.manifest, null, 2)}
          />
        </div>
      </details>
    </div>
  );
}

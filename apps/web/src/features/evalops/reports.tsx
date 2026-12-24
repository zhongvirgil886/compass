"use client";
import { useMemo, useState } from "react";
import { Button, Input, Select } from "antd";
import {
  ArrowLeft,
  Copy,
  Cpu,
  Database,
  Download,
  FileText,
  Grid2x2,
  History,
  Layers,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { UiButton } from "@/components/ui/button";
import { Modal } from "./evalops-modal";
import type {
  EvalReportDetail,
  EvalReportSnapshot,
  EvalReportSummary,
} from "@/contracts/evalops-execution";
import { messageFor, useRead, type ExecClient } from "./client";
import {
  formatCost,
  formatLatency,
  formatPct,
  METHOD_LABELS,
  recMeta,
  triggerReasonLabel,
} from "./exec-format";
import { metricLabels, samplingNames, targetSummary } from "./experiment-format";
import { formatTime } from "./fields";
import { TrialDrawer } from "./trial-drawer";
import { Reading, SearchBox } from "./widgets";
import { ReportAuditTab } from "./reports/report-audit";
import { ReportFailuresTab } from "./reports/report-failures";
import { ReportOverviewTab } from "./reports/report-overview";
import { ReportPivotTab } from "./reports/report-pivot";

type ReportListItem = EvalReportSummary & { snapshotIncomplete: boolean };
type ReportTabKey = "overview" | "pivot" | "failures" | "audit";

const incompleteTag = { label: "无效 · 快照不完整", tone: "D" as const };

function hasSingleSetConfig(snapshot: EvalReportSnapshot) {
  const target = snapshot.manifest?.targetA;
  if (!target || typeof target !== "object" || Array.isArray(target)) return false;
  const bindings = snapshot.manifest?.bindings;
  if (!Array.isArray(bindings) || bindings.length !== 1) return false;
  const metrics = bindings[0]?.metrics;
  return (
    Array.isArray(metrics) &&
    metrics.length > 0 &&
    metrics.every((metric) => typeof metric === "string" && Object.hasOwn(metricLabels, metric))
  );
}

export function Reports({ client, reportId }: { client: ExecClient; reportId?: string }) {
  if (reportId) {
    return <ReportDetailView key={reportId} client={client} reportId={reportId} />;
  }
  return <ReportListView client={client} />;
}

function ReportListView({ client }: { client: ExecClient }) {
  const [q, setQ] = useState("");
  const [rec, setRec] = useState("");
  const [rangeDays, setRangeDays] = useState("");

  const path = useMemo(() => {
    const sp = new URLSearchParams();
    if (q.trim()) sp.set("q", q.trim());
    if (rec) sp.set("recommendation", rec);
    if (rangeDays) sp.set("rangeDays", rangeDays);
    const qs = sp.toString();
    return qs ? `reports?${qs}` : "reports";
  }, [q, rec, rangeDays]);

  const { value, error, retry } = useRead<{ items: ReportListItem[] }>(client, path, 150);

  return (
    <div>
      <div className="exec-toolbar">
        <SearchBox value={q} change={setQ} label="搜索报告名称或编号" />
        <Select
          className="eval-select"
          aria-label="筛选发布结论"
          value={rec || undefined}
          placeholder="全部结论"
          allowClear
          onChange={(value) => setRec(value ?? "")}
          options={[
            { value: "PASS", label: "PASS · 建议发布" },
            { value: "REVIEW", label: "REVIEW · 人工审阅" },
            { value: "BLOCK", label: "BLOCK · 阻断发布" },
            { value: "INVALID", label: "INVALID · 结果无效" },
          ]}
        />
        <Select
          className="eval-select"
          aria-label="筛选时间范围"
          value={rangeDays || undefined}
          placeholder="全部时间"
          allowClear
          onChange={(value) => setRangeDays(value ?? "")}
          options={[
            { value: "7", label: "近 7 天" },
            { value: "30", label: "近 30 天" },
          ]}
        />
        <div className="exec-toolbar-right">
          <UiButton variant="secondary" onClick={retry}>
            <RefreshCw size={15} aria-hidden="true" />
            刷新
          </UiButton>
        </div>
      </div>

      {error && <div className="exec-banner danger">{error}</div>}
      {!value && !error ? (
        <Reading error={error} retry={retry} label="正在加载持久化评测报告…" />
      ) : value && value.items.length === 0 ? (
        <div className="exec-empty">
          <FileText size={28} aria-hidden="true" />
          <h3>暂无评测报告</h3>
          <p>实验完成首轮判分后自动生成首版报告。可回看各次修订并导出。</p>
          <UiButton
            variant="primary"
            onClick={() => {
              window.location.hash = "#jobs";
            }}
          >
            前往评测实验
          </UiButton>
        </div>
      ) : value ? (
        <div className="exec-table-wrap">
          <table className="exec-table">
            <thead>
              <tr>
                <th>报告名称</th>
                <th>发布建议</th>
                <th>有效通过率</th>
                <th>有效 / 应测</th>
                <th>版本</th>
                <th>费用</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {value.items.map((rep) => {
                const rm = rep.snapshotIncomplete ? incompleteTag : recMeta(rep.recommendation);
                return (
                  <tr key={rep.reportId} className="clickable">
                    <td>
                      <div className="exec-stack">
                        <button
                          type="button"
                          className="exec-link-btn"
                          onClick={() => {
                            window.location.hash = `#reports/${rep.reportId}`;
                          }}
                        >
                          {rep.jobName}
                        </button>
                        <div className="exec-meta-row">
                          {rep.methods.map((m) => (
                            <span key={m} className="eval-tag">
                              {METHOD_LABELS[m]}
                            </span>
                          ))}
                          <span>{formatTime(rep.updatedAt, "Asia/Shanghai")}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="eval-tag" data-tone={rm.tone}>
                        {rm.label}
                      </span>
                    </td>
                    <td>
                      {rep.snapshotIncomplete ? (
                        "—"
                      ) : (
                        <div className="exec-stack">
                          <strong>{formatPct(rep.passRate)}</strong>
                          <span className="exec-sub">均分 {rep.avgScore ?? "—"}</span>
                        </div>
                      )}
                    </td>
                    <td>
                      {rep.snapshotIncomplete ? "—" : `${rep.validCount} / ${rep.eligibleCount}`}
                    </td>
                    <td>
                      <span className="eval-tag">rev.{rep.latestRevisionNo}</span>
                    </td>
                    <td>{formatCost(rep.totalCostMicrousd, rep.costUnknown)}</td>
                    <td>
                      <UiButton
                        variant="secondary"
                        onClick={() => {
                          window.location.hash = `#reports/${rep.reportId}`;
                        }}
                      >
                        查看报告
                      </UiButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function ReportDetailView({ client, reportId }: { client: ExecClient; reportId: string }) {
  const [selectedRev, setSelectedRev] = useState<number | undefined>(undefined);
  const [overrideData, setOverrideData] = useState<EvalReportDetail | null>(null);
  const [activeTab, setActiveTab] = useState<ReportTabKey>("overview");
  const [inspectTrialId, setInspectTrialId] = useState<string | null>(null);
  const [revModalOpen, setRevModalOpen] = useState(false);
  const [revNote, setRevNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: "info" | "danger"; text: string } | null>(null);

  const queryPath = useMemo(() => {
    const base = `reports/${encodeURIComponent(reportId)}`;
    return selectedRev ? `${base}?revision=${selectedRev}` : base;
  }, [reportId, selectedRev]);

  const { value, error, retry } = useRead<EvalReportDetail>(client, queryPath);
  const detail = overrideData && !selectedRev ? overrideData : value;

  async function handleExport(format: "md" | "json") {
    if (!detail) return;
    setBusy(true);
    setBanner(null);
    const ctrl = new AbortController();
    try {
      const revNo = detail.selectedRevision.revisionNo;
      const res = await client.get<{ filename: string; mimeType: string; content: string }>(
        `reports/${encodeURIComponent(reportId)}/export?format=${format}&revision=${revNo}`,
        ctrl.signal,
      );
      client.downloadText(res.filename, res.mimeType, res.content);
      setBanner({ kind: "info", text: `已导出 ${res.filename}` });
    } catch (err) {
      setBanner({ kind: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRevision() {
    if (!revNote.trim()) return;
    setBusy(true);
    setBanner(null);
    const ctrl = new AbortController();
    try {
      const updated = await client.writeReport<EvalReportDetail>(
        { action: "create_revision", reportId, note: revNote.trim() },
        ctrl.signal,
      );
      setOverrideData(updated);
      setSelectedRev(undefined);
      setRevNote("");
      setRevModalOpen(false);
      setBanner({
        kind: "info",
        text: `已追加不可变报告修订版 rev.${updated.report.latestRevisionNo}。`,
      });
    } catch (err) {
      setBanner({ kind: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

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
  if (!detail) return <Reading error={error} retry={retry} label="正在加载评测报告…" />;

  const { report, revisions, selectedRevision } = detail;
  const snap = selectedRevision.snapshot;
  const complete = hasSingleSetConfig(snap);
  const rm = complete ? recMeta(selectedRevision.recommendation) : incompleteTag;
  const validityShort =
    snap.analysisValidity === "invalid"
      ? "数据无效"
      : snap.analysisValidity === "review_required"
        ? "数据待审"
        : snap.analysisValidity === "unavailable"
          ? "数据暂不可用"
          : snap.analysisValidity === "valid"
            ? "数据可用"
            : null;

  const issueCount =
    (snap.denominator?.failedCount ?? 0) +
    (snap.denominator?.infraFailedCount ?? 0) +
    (snap.denominator?.invalidCount ?? 0) +
    (snap.denominator?.reviewPendingCount ?? 0);

  const canInspectTrial = !snap.holdoutRedacted;
  const handleInspectTrial = canInspectTrial
    ? (itemId: string) => setInspectTrialId(itemId)
    : undefined;

  return (
    <div className="rep-page">
      {banner && <div className={`exec-banner ${banner.kind}`}>{banner.text}</div>}

      {/* Slim top navigation & actions bar */}
      <div className="exec-detail-bar rep-header-bar">
        <div className="exec-detail-left">
          <button
            type="button"
            className="exec-back-btn"
            onClick={() => {
              window.location.hash = "#reports";
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            返回报告
          </button>
          <h2>{report.jobName}</h2>
          {!complete && (
            <span className="eval-tag" data-tone={rm.tone}>
              {rm.label}
            </span>
          )}
          {snap.holdoutRedacted && (
            <span className="eval-tag" data-tone="B">
              Holdout 脱敏聚合报告
            </span>
          )}
        </div>

        <div className="rep-header-actions">
          <Select
            className="eval-select"
            aria-label="切换报告修订版本"
            value={selectedRevision.revisionNo}
            onChange={(value) => {
              setOverrideData(null);
              setSelectedRev(Number(value));
            }}
            options={revisions.map((r) => ({
              value: r.revisionNo,
              label: `rev.${r.revisionNo} · ${triggerReasonLabel(r.triggerReason)}`,
            }))}
          />
          {complete && (
            <>
              <UiButton variant="secondary" onClick={() => setRevModalOpen(true)} disabled={busy}>
                <History size={14} aria-hidden="true" />
                新增修订
              </UiButton>
              <div className="rep-btn-group" role="group" aria-label="导出报告">
                <UiButton
                  variant="secondary"
                  onClick={() => void handleExport("md")}
                  disabled={busy}
                >
                  <Download size={14} aria-hidden="true" />
                  导出 MD
                </UiButton>
                <UiButton
                  variant="secondary"
                  onClick={() => void handleExport("json")}
                  disabled={busy}
                >
                  <Download size={14} aria-hidden="true" />
                  导出 JSON
                </UiButton>
              </div>
            </>
          )}
          <UiButton
            variant="secondary"
            onClick={() => {
              window.location.hash = `#jobs/${report.jobId}`;
            }}
          >
            关联运行
          </UiButton>
          {complete && !snap.holdoutRedacted && !snap.manifest.targetA?.evolution && (
            <UiButton
              variant="primary"
              onClick={() => {
                window.location.hash = `#jobs/clone/${report.jobId}`;
              }}
            >
              <Copy size={14} aria-hidden="true" />
              复制为新实验
            </UiButton>
          )}
        </div>
      </div>

      {snap.holdoutRedacted && (
        <div className="exec-banner info" role="status">
          本报告为受控进化
          Holdout（test）防过拟合验收报告，已严格脱敏屏蔽逐题样本、失败明细与对比样本对，仅展示聚合通过率、均分、切片统计与安全门禁结论。
        </div>
      )}

      {complete ? (
        <>
          <ReportDecisionMasthead
            report={report}
            snap={snap}
            revisionNo={selectedRevision.revisionNo}
            note={selectedRevision.note}
            verdictLabel={rm.label}
            validityShort={validityShort}
            tone={rm.tone}
          />

          {/* 4 focused analysis tabs */}
          <div className="exec-subtabs rep-tabs" role="tablist" aria-label="报告分析视图">
            <button
              type="button"
              role="tab"
              id="rep-tab-overview"
              aria-selected={activeTab === "overview"}
              aria-controls="rep-panel-overview"
              className="exec-subtab"
              onClick={() => setActiveTab("overview")}
            >
              总览画像
            </button>
            <button
              type="button"
              role="tab"
              id="rep-tab-pivot"
              aria-selected={activeTab === "pivot"}
              aria-controls="rep-panel-pivot"
              className="exec-subtab"
              onClick={() => setActiveTab("pivot")}
            >
              <Grid2x2 size={14} aria-hidden="true" />
              交叉透视
            </button>
            <button
              type="button"
              role="tab"
              id="rep-tab-failures"
              aria-selected={activeTab === "failures"}
              aria-controls="rep-panel-failures"
              className="exec-subtab"
              onClick={() => setActiveTab("failures")}
            >
              失败与门禁
              <span className={`exec-pill-count ${issueCount > 0 ? "alert" : ""}`}>
                {issueCount}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              id="rep-tab-audit"
              aria-selected={activeTab === "audit"}
              aria-controls="rep-panel-audit"
              className="exec-subtab"
              onClick={() => setActiveTab("audit")}
            >
              配置与审计
              <span className="exec-pill-count">{revisions.length} 版</span>
            </button>
          </div>

          {activeTab === "overview" && (
            <div id="rep-panel-overview" role="tabpanel" aria-labelledby="rep-tab-overview">
              <ReportOverviewTab snap={snap} onInspectTrial={handleInspectTrial} />
            </div>
          )}

          {activeTab === "pivot" && (
            <div id="rep-panel-pivot" role="tabpanel" aria-labelledby="rep-tab-pivot">
              <ReportPivotTab
                client={client}
                reportId={report.reportId}
                revisionNo={selectedRevision.revisionNo}
                onInspectTrial={handleInspectTrial}
              />
            </div>
          )}

          {activeTab === "failures" && (
            <div id="rep-panel-failures" role="tabpanel" aria-labelledby="rep-tab-failures">
              <ReportFailuresTab report={report} snap={snap} onInspectTrial={handleInspectTrial} />
            </div>
          )}

          {activeTab === "audit" && (
            <div id="rep-panel-audit" role="tabpanel" aria-labelledby="rep-tab-audit">
              <ReportAuditTab
                snap={snap}
                revisions={revisions}
                selectedRevisionNo={selectedRevision.revisionNo}
                onSelectRevision={(revNo) => {
                  setOverrideData(null);
                  setSelectedRev(revNo);
                }}
              />
            </div>
          )}
        </>
      ) : (
        <>
          <div className="exec-subline">
            <span>
              当前审阅：<strong>rev.{selectedRevision.revisionNo}</strong>（
              {triggerReasonLabel(selectedRevision.triggerReason)}）
            </span>
            <span>固化时间：{formatTime(selectedRevision.createdAt, "Asia/Shanghai")}</span>
            <span>创建人：{selectedRevision.createdBy}</span>
            {selectedRevision.note && <span>说明：{selectedRevision.note}</span>}
          </div>
          <div className="exec-banner danger" role="alert">
            此修订缺少完整的单评测集配置，评分与发布建议不可用。请通过“关联运行”核对试次记录。
          </div>
        </>
      )}

      {/* Inline trial evidence inspection drawer */}
      {canInspectTrial && (
        <TrialDrawer
          key={`report-trial-${inspectTrialId ?? "closed"}`}
          open={inspectTrialId !== null}
          jobId={report.jobId}
          itemId={inspectTrialId}
          client={client}
          onClose={() => setInspectTrialId(null)}
        />
      )}

      <Modal
        key={revModalOpen ? "rev-open" : "rev-closed"}
        open={revModalOpen}
        onClose={() => setRevModalOpen(false)}
        title="新增不可变报告修订版"
        description="基于任务最新判分快照生成下一版 rev.N，历史版本永久只读留存。"
        busy={busy}
        footer={
          <>
            <Button type="text" onClick={() => setRevModalOpen(false)} disabled={busy}>
              取消
            </Button>
            <Button
              type="primary"
              onClick={() => void handleCreateRevision()}
              disabled={busy || !revNote.trim()}
              loading={busy}
            >
              {busy ? "保存中…" : "确认固化新修订版"}
            </Button>
          </>
        }
      >
        <div className="exec-field">
          <label htmlFor="rev-note-input">修订结论与评审说明</label>
          <Input.TextArea
            id="rev-note-input"
            value={revNote}
            onChange={(event) => setRevNote(event.target.value)}
            placeholder="例如：已完成全部待复核样本定档，结论更新为 PASS，批准灰度发布。"
          />
        </div>
      </Modal>
    </div>
  );
}

function MastheadRing({ ratio, label }: { ratio: number | null; label: string }) {
  const r = 32;
  const c = 2 * Math.PI * r;
  const clamped = ratio === null ? 0 : Math.max(0, Math.min(1, ratio));
  const dash = clamped * c;
  return (
    <svg className="rep-masthead-ring" viewBox="0 0 80 80" role="img" aria-label={label}>
      <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="7" />
      {ratio !== null && (
        <circle
          cx="40"
          cy="40"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c - dash}`}
          transform="rotate(-90 40 40)"
        />
      )}
    </svg>
  );
}

function ReportDecisionMasthead({
  report,
  snap,
  revisionNo,
  note,
  verdictLabel,
  validityShort,
  tone,
}: {
  report: EvalReportSummary;
  snap: EvalReportSnapshot;
  revisionNo: number;
  note: string | null;
  verdictLabel: string;
  validityShort: string | null;
  tone?: "A" | "B" | "D";
}) {
  const [binding] = snap.manifest.bindings;
  const passPctText = snap.passRate == null ? "—" : `${Number((snap.passRate * 100).toFixed(2))}%`;
  const validRatio =
    snap.denominator.eligibleCount > 0
      ? snap.denominator.validCount / snap.denominator.eligibleCount
      : null;
  const partitionLabel = binding.partition === "test" ? "测试集" : "验证集";
  const sampleModeShort = samplingNames[binding.sampleStrategy ?? "full"];
  const targetLabel = targetSummary(report.methods[0], snap.manifest.targetA);
  const hasK = binding.repeatCount > 1;
  const k = binding.repeatCount;
  const passScore = snap.analysis?.visuals?.passScore;
  const primaryReason = snap.recommendationReasons[0] ?? "—";
  const extraReasonCount = Math.max(0, snap.recommendationReasons.length - 1);

  return (
    <section className="rep-masthead" data-tone={tone ?? "B"} aria-label="核心实验指标与发布结论">
      <div className="rep-masthead-main">
        {/* Left: Luminous ring + Verdict badge + Hero pass rate + 1-line reason */}
        <div className="rep-masthead-hero">
          <div className="rep-masthead-ring-wrap">
            <MastheadRing ratio={snap.passRate} label={`有效通过率 ${passPctText}`} />
            <span className="rep-masthead-ring-count" aria-hidden="true">
              {snap.denominator.passedCount}/{snap.denominator.judgedCount}
            </span>
          </div>

          <div className="rep-masthead-lead">
            <div className="rep-masthead-badges">
              <span className="rep-verdict-pill">{verdictLabel}</span>
              {validityShort && <span className="rep-glass-pill">{validityShort}</span>}
              <span className="rep-glass-pill">
                <strong>rev.{revisionNo}</strong>
              </span>
            </div>

            <div className="rep-masthead-score-row">
              <strong className="rep-masthead-big">{passPctText}</strong>
              <span className="rep-masthead-big-label">有效通过率</span>
            </div>

            <p className="rep-masthead-reason" title={snap.recommendationReasons.join(" · ")}>
              {primaryReason}
              {extraReasonCount > 0 && (
                <span className="rep-reason-more">（另 {extraReasonCount} 条）</span>
              )}
            </p>
          </div>
        </div>

        {/* Right: 3–4 crisp frosted glass stat pods */}
        <dl className="rep-masthead-pods">
          <div className="rep-pod">
            <dt>有效均分</dt>
            <dd>{snap.avgScore ?? "—"}</dd>
            <small>{passScore != null ? `通过线 ${passScore} 分` : "有效试次均值"}</small>
          </div>

          {hasK ? (
            <div className="rep-pod">
              <dt>
                Pass@{k} / Pass^{k}
              </dt>
              <dd>
                {formatPct(snap.passAtK)} / {formatPct(snap.passPowK)}
              </dd>
              <small>每题重复 {k} 次稳定性</small>
            </div>
          ) : (
            <div className="rep-pod">
              <dt>有效样本率</dt>
              <dd>{formatPct(validRatio)}</dd>
              <small>
                有效 {snap.denominator.validCount} / 应测 {snap.denominator.eligibleCount}
                {snap.denominator.reviewPendingCount > 0
                  ? ` · 待复核 ${snap.denominator.reviewPendingCount}`
                  : ""}
              </small>
            </div>
          )}

          <div className="rep-pod">
            <dt>执行效率（P95）</dt>
            <dd>{formatLatency(snap.p95LatencyMs)}</dd>
            <small>
              P50 {formatLatency(snap.p50LatencyMs)} · {snap.totalTokens.toLocaleString()} tok ·{" "}
              {formatCost(snap.totalCostMicrousd, snap.costUnknown)}
            </small>
          </div>
        </dl>
      </div>

      {/* Bottom compact pill tag ribbon (replaces noisy metadata wall) */}
      <div className="rep-masthead-tags" aria-label="实验关键配置标签">
        <span className="rep-chip">
          <Database size={13} aria-hidden="true" />
          {binding.setName} v{binding.setVersion}
        </span>
        <span className="rep-chip">
          <ShieldCheck size={13} aria-hidden="true" />
          {binding.standardName} v{binding.standardVersion}
        </span>
        <span className="rep-chip">
          <Layers size={13} aria-hidden="true" />
          {partitionLabel} · {sampleModeShort} · {binding.plannedCases} 题{hasK ? ` × ${k}` : ""}
        </span>
        {targetLabel && (
          <span className="rep-chip">
            <Cpu size={13} aria-hidden="true" />
            {targetLabel}
          </span>
        )}
        {note && <span className="rep-chip rep-chip-note">修订：{note}</span>}
      </div>
    </section>
  );
}

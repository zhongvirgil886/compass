"use client";
import { useEffect, useMemo, useState, useRef } from "react";
import {
  ArrowLeft,
  Copy,
  FileText,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  UserCheck,
} from "lucide-react";
import { UiButton } from "@/components/ui/button";
import { Modal } from "./evalops-modal";
import type {
  EvalClonePrepared,
  EvalJobDetail,
  EvalJobSummary,
  EvalTrialDetailView,
} from "@/contracts/evalops-execution";
import { messageFor, useRead, type ExecClient } from "./client";
import {
  DonutRing,
  formatCost,
  formatLatency,
  formatPct,
  jobStatusMeta,
  METHOD_LABELS,
  MethodChip,
  recMeta,
  SegBar,
  trialStatusMeta,
  verdictMeta,
} from "./exec-format";
import { formatTime } from "./fields";
import { JobCreateDrawer, type EditorInit } from "./job-create-drawer";
import { ExperimentList } from "./experiment-list";
import { metricLabels, sampleSummary, targetSummary } from "./experiment-format";
import { ReviewDrawer } from "./review-drawer";
import { TrialDrawer } from "./trial-drawer";
import { Reading, SearchBox } from "./widgets";

export function Jobs({
  client,
  view,
  param,
  version,
}: {
  client: ExecClient;
  view?: string;
  param?: string;
  version?: string;
}) {
  const [editor, show] = useState<EditorInit | null>(() =>
    view === "new" ? { setKey: param + ":" + version } : null,
  );
  const [notice, message] = useState<{ kind: "info" | "danger"; text: string } | null>(null);
  const [reload, refresh] = useState(0);
  const runs = view === "runs";
  const listing = !view || runs || view === "clone" || view === "new";
  const opener = useRef<HTMLElement | null>(null);
  function open(init: EditorInit) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    show(init);
  }
  function openClone(jobId: string) {
    window.location.hash = "#jobs/clone/" + jobId;
  }
  useEffect(() => {
    if (view !== "clone" || !param) return;
    const controller = new AbortController();
    void client
      .writeJob<EvalClonePrepared>(
        { action: "prepare_clone", sourceJobId: param },
        controller.signal,
      )
      .then((clone) => {
        if (!controller.signal.aborted) show({ clone });
      })
      .catch((err) => {
        if (!controller.signal.aborted) message({ kind: "danger", text: messageFor(err) });
      });
    return () => controller.abort();
  }, [view, param, client]);
  function close() {
    show(null);
    if (view === "clone" || view === "new") window.location.hash = "#jobs";
    else requestAnimationFrame(() => opener.current?.focus());
  }
  return (
    <div>
      {notice && (
        <div
          className={`exec-banner ${notice.kind}`}
          role={notice.kind === "danger" ? "alert" : "status"}
        >
          {notice.text}
        </div>
      )}
      {listing ? (
        <>
          <div className="exec-subtabs" role="navigation" aria-label="评测运行视图">
            <a className="exec-subtab" aria-current={!runs ? "page" : undefined} href="#jobs">
              评测实验
            </a>
            <a className="exec-subtab" aria-current={runs ? "page" : undefined} href="#jobs/runs">
              运行记录
            </a>
          </div>
          {runs ? (
            <JobListView
              client={client}
              experimentId={param}
              onNew={() => open({})}
              onClone={(id) => void openClone(id)}
            />
          ) : (
            <ExperimentList client={client} key={reload} open={open} />
          )}
        </>
      ) : (
        <JobDetailView
          initialTrial={param}
          client={client}
          jobId={view}
          onClone={(id) => void openClone(id)}
          onMessage={message}
        />
      )}
      {editor && (
        <JobCreateDrawer
          initial={editor}
          client={client}
          onClose={close}
          onSaved={(e) => {
            show(null);
            message({ kind: "info", text: "已保存实验「" + e.name + "」· 修订 " + e.revision });
            refresh((v) => v + 1);
            window.location.hash = "#jobs";
          }}
          onCreated={(job) => {
            show(null);
            window.location.hash = "#jobs/" + job.job.jobId;
          }}
        />
      )}
    </div>
  );
}

function JobListView({
  client,
  experimentId,
  onNew,
  onClone,
}: {
  client: ExecClient;
  experimentId?: string;
  onNew: () => void;
  onClone: (jobId: string) => void;
}) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");

  const queryPath = useMemo(() => {
    const sp = new URLSearchParams();
    if (experimentId) sp.set("experimentId", experimentId);
    if (q.trim()) sp.set("q", q.trim());
    if (status) sp.set("status", status);
    const qs = sp.toString();
    return qs ? `jobs?${qs}` : "jobs";
  }, [q, status, experimentId]);

  const { value, error, retry } = useRead<{ items: EvalJobSummary[] }>(client, queryPath, 150);

  return (
    <div>
      <div className="exec-toolbar">
        {experimentId && (
          <a href="#jobs/runs" className="exec-link-btn">
            显示全部运行
          </a>
        )}
        <SearchBox value={q} change={setQ} label="搜索运行名称或编号" />
        <select
          className="eval-select"
          aria-label="筛选任务状态"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">全部状态</option>
          <option value="queued">排队中</option>
          <option value="running">执行中</option>
          <option value="review_required">待人工复核</option>
          <option value="completed">已完成</option>
          <option value="partial_failed">部分失败</option>
          <option value="cancelled">已取消</option>
        </select>
        <div className="exec-toolbar-right">
          <UiButton variant="secondary" onClick={retry}>
            <RefreshCw size={15} aria-hidden="true" />
            刷新
          </UiButton>
          <UiButton variant="primary" onClick={onNew}>
            <Plus size={15} aria-hidden="true" />
            新建实验
          </UiButton>
        </div>
      </div>

      {error && (
        <div className="exec-banner danger">
          {error}{" "}
          <button type="button" className="exec-link-btn" onClick={retry}>
            重试
          </button>
        </div>
      )}

      {!value && !error ? (
        <Reading error={error} retry={retry} label="正在加载评测任务列表…" />
      ) : value && value.items.length === 0 ? (
        <div className="exec-empty">
          <Play size={28} aria-hidden="true" />
          <h3>暂无运行记录</h3>
          <p>保存实验后，可在实验列表中打开配置，预检并启动评测。</p>
          <a className="exec-link-btn" href="#jobs">
            查看评测实验
          </a>
        </div>
      ) : value ? (
        <div className="exec-table-wrap">
          <table className="exec-table">
            <thead>
              <tr>
                <th>运行名称</th>
                <th>状态</th>
                <th>执行进度</th>
                <th>有效通过率</th>
                <th>发布建议</th>
                <th>消耗与费用</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {value.items.map((job) => {
                const st = jobStatusMeta(job.status);
                const rec = recMeta(job.recommendation);
                return (
                  <tr key={job.jobId} className="clickable">
                    <td>
                      <div className="exec-stack">
                        <button
                          type="button"
                          className="exec-link-btn"
                          onClick={() => {
                            window.location.hash = `#jobs/${job.jobId}`;
                          }}
                        >
                          {job.name}
                        </button>
                        <div className="exec-meta-row">
                          <span className="eval-tag">
                            {job.evolutionMeta
                              ? `${job.setNames[0] ?? "评测集"} · 受控进化 ${job.evolutionMeta.taskCode}`
                              : `${job.setNames[0]} · 实验修订 ${job.experimentRevision ?? "—"}`}
                          </span>
                          {job.holdoutDetailMasked && (
                            <span className="eval-tag">Holdout 脱敏聚合</span>
                          )}
                          {job.methods.map((m) => (
                            <span key={m} className="eval-tag">
                              {METHOD_LABELS[m]}
                            </span>
                          ))}
                          <span>{formatTime(job.createdAt, "Asia/Shanghai")}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className={`exec-dot ${st.toneClass}`}>{st.label}</span>
                      {job.reviewPendingCount > 0 && (
                        <div className="exec-sub">待复核 {job.reviewPendingCount}</div>
                      )}
                    </td>
                    <td>
                      <div className="exec-dual-prog">
                        <div className="exec-prog-row">
                          <span>执行</span>
                          <SegBar
                            label={`已完成 ${job.completedTrials} / ${job.totalPlanned}`}
                            segments={[
                              {
                                count: Math.max(0, job.completedTrials - job.infraFailedCount),
                                cls: "exec-seg-pass",
                              },
                              { count: job.infraFailedCount, cls: "exec-seg-fail" },
                              {
                                count: Math.max(0, job.totalPlanned - job.completedTrials),
                                cls: "exec-seg-muted",
                              },
                            ]}
                          />
                          <span>
                            {job.completedTrials}/{job.totalPlanned}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="exec-stack">
                        <strong>{formatPct(job.passRate)}</strong>
                        <span className="exec-sub">均分 {job.avgScore ?? "—"}</span>
                      </div>
                    </td>
                    <td>
                      <span className="eval-tag" data-tone={rec.tone}>
                        {rec.label}
                      </span>
                    </td>
                    <td>
                      <div className="exec-stack">
                        <span>{formatCost(job.usedCostMicrousd, job.costUnknown)}</span>
                        <span className="exec-sub">{job.usedTokens.toLocaleString()} tok</span>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        {job.reportId && (
                          <UiButton
                            variant="secondary"
                            onClick={() => {
                              window.location.hash = `#reports/${job.reportId}`;
                            }}
                          >
                            <FileText size={14} aria-hidden="true" />
                            报告
                          </UiButton>
                        )}
                        {!job.holdoutDetailMasked && !job.evolutionMeta && (
                          <UiButton variant="secondary" onClick={() => onClone(job.jobId)}>
                            <Copy size={14} aria-hidden="true" />
                            复制
                          </UiButton>
                        )}
                      </div>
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

function JobDetailView({
  initialTrial,
  client,
  jobId,
  onClone,
  onMessage,
}: {
  client: ExecClient;
  initialTrial?: string;
  jobId: string;
  onClone: (jobId: string) => void;
  onMessage: (msg: { kind: "info" | "danger"; text: string } | null) => void;
}) {
  const {
    value: fetched,
    error,
    retry,
  } = useRead<EvalJobDetail>(client, `jobs/${encodeURIComponent(jobId)}`);
  const [live, setLive] = useState<EvalJobDetail | null>(null);
  const [subTab, setSubTab] = useState<"all" | "review" | "failed">("all");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [trialDrawerItemId, setTrialDrawerItemId] = useState<string | null>(initialTrial ?? null);
  const [reviewTarget, setReviewTarget] = useState<EvalTrialDetailView | null>(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);

  const detail = live ?? fetched ?? null;
  const isActive = Boolean(detail && ["queued", "running", "judging"].includes(detail.job.status));

  // Subscribe to SSE live progress with automatic 3s polling fallback while active
  useEffect(() => {
    if (!isActive) return;
    const ctrl = new AbortController();
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;

    const startPollingFallback = () => {
      if (fallbackTimer || ctrl.signal.aborted) return;
      fallbackTimer = setInterval(() => {
        if (ctrl.signal.aborted) return;
        void client
          .get<EvalJobDetail>(`jobs/${encodeURIComponent(jobId)}`, ctrl.signal)
          .then((snap) => {
            if (!ctrl.signal.aborted) setLive(snap);
          })
          .catch(() => {
            // Keep retrying while active
          });
      }, 3000);
    };

    void client
      .streamJob<EvalJobDetail>(
        jobId,
        (snapshot) => {
          setLive(snapshot);
        },
        ctrl.signal,
      )
      .catch(() => {
        startPollingFallback();
      });

    return () => {
      ctrl.abort();
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [client, jobId, isActive]);

  async function runJobAction(kind: string, payload: Record<string, unknown>, successMsg: string) {
    setBusyAction(kind);
    onMessage(null);
    const ctrl = new AbortController();
    try {
      const updated = await client.writeJob<EvalJobDetail>(payload, ctrl.signal);
      setLive(updated);
      onMessage({ kind: "info", text: successMsg });
    } catch (err) {
      onMessage({ kind: "danger", text: messageFor(err) });
    } finally {
      setBusyAction(null);
    }
  }

  async function openReviewForItem(itemId: string) {
    const ctrl = new AbortController();
    try {
      const td = await client.get<EvalTrialDetailView>(
        `jobs/${encodeURIComponent(jobId)}/trials/${encodeURIComponent(itemId)}`,
        ctrl.signal,
      );
      setReviewTarget(td);
    } catch (err) {
      onMessage({ kind: "danger", text: messageFor(err) });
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
  if (!detail) return <Reading error={error} retry={retry} label="正在加载任务详情…" />;

  const {
    job,
    denominator,
    bindings: [binding],
    items,
  } = detail;
  if (!binding?.metrics?.length || detail.bindings.length !== 1)
    return (
      <div className="exec-banner danger" role="alert">
        运行记录缺少单集实验配置，请重新创建实验。 <a href="#jobs">返回实验</a>
      </div>
    );
  const st = jobStatusMeta(job.status);
  const rec = recMeta(job.recommendation);

  const filteredItems = items.filter((it) => {
    if (subTab === "review") return Boolean(it.latestJudgment?.needsHumanReview);
    if (subTab === "failed")
      return (
        ["failed", "timed_out"].includes(it.status) ||
        it.latestJudgment?.verdict === "failed" ||
        it.latestJudgment?.validity === "invalid"
      );
    return true;
  });

  const tokenPct = job.budget.max_tokens
    ? Math.min(100, Math.round((job.usedTokens / job.budget.max_tokens) * 100))
    : 0;

  return (
    <div>
      <div className="exec-detail-bar">
        <div className="exec-detail-left">
          <button
            type="button"
            className="exec-back-btn"
            onClick={() => {
              window.location.hash = "#jobs/runs";
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            返回列表
          </button>
          <h2>{job.name}</h2>
          <span className={`exec-dot ${st.toneClass}`}>{st.label}</span>
          <span className="eval-tag" data-tone={rec.tone}>
            {rec.label}
          </span>
        </div>

        <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 8 }}>
          {isActive && (
            <UiButton
              variant="secondary"
              disabled={busyAction !== null}
              onClick={() => setCancelConfirmOpen(true)}
            >
              <Square size={14} aria-hidden="true" />
              {busyAction === "cancel" ? "取消中…" : "取消任务"}
            </UiButton>
          )}
          {!isActive &&
            !job.holdoutDetailMasked &&
            (denominator.infraFailedCount > 0 ||
              job.cancelReason?.startsWith("budget_exceeded:")) && (
              <UiButton
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() =>
                  void runJobAction(
                    "retry",
                    {
                      action: "retry_failed",
                      jobId,
                      ...(job.cancelReason?.startsWith("budget_exceeded:")
                        ? {
                            maxTokens: Math.round(job.budget.max_tokens * 2),
                            maxCostMicrousd: Math.round(job.budget.max_cost_microusd * 2),
                          }
                        : {}),
                    },
                    "已将失败试次重新入队执行。",
                  )
                }
              >
                <RotateCcw size={14} aria-hidden="true" />
                {busyAction === "retry" ? "重试中…" : "重试失败试次"}
              </UiButton>
            )}
          {!isActive &&
            !job.holdoutDetailMasked &&
            !job.evolutionMeta &&
            denominator.validCount > 0 && (
              <UiButton
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() =>
                  void runJobAction(
                    "regrade",
                    { action: "regrade", jobId, note: "按既有执行产出重新判分" },
                    "已完成重评并追加生成报告新修订版。",
                  )
                }
              >
                <RefreshCw size={14} aria-hidden="true" />
                {busyAction === "regrade" ? "重评中…" : "重新判分"}
              </UiButton>
            )}
          {job.reportId && (
            <UiButton
              variant="primary"
              onClick={() => {
                window.location.hash = `#reports/${job.reportId}`;
              }}
            >
              <FileText size={14} aria-hidden="true" />
              查看报告 rev.{job.reportRevision ?? 1}
            </UiButton>
          )}
          {!job.holdoutDetailMasked && !job.evolutionMeta && (
            <UiButton variant="secondary" onClick={() => onClone(jobId)}>
              <Copy size={14} aria-hidden="true" />
              复制为新实验
            </UiButton>
          )}
        </div>
      </div>

      <div className="exec-subline">
        <span>
          {binding.setName} v{binding.setVersion} · {binding.standardName} v
          {binding.standardVersion}
        </span>
        <span>{targetSummary(binding.method, job.targetA)}</span>
        <span>{sampleSummary(binding)}</span>
        <span>
          {binding.plannedCases} 题 · {binding.plannedTrials} 试次
        </span>
        <span>{binding.metrics.map((metric) => metricLabels[metric]).join(" · ")}</span>
        {job.experimentId && (
          <a href={"#jobs/runs/" + job.experimentId}>
            实验修订 {job.experimentRevision} · 全部运行
          </a>
        )}
        {job.description && <span>{job.description}</span>}
        {job.judgeModelLabel && <span>裁判模型：{job.judgeModelLabel}</span>}
        <span>
          发起人：{job.createdBy} · {formatTime(job.createdAt, "Asia/Shanghai")}
        </span>
      </div>

      {job.cancelReason && (
        <div className="exec-banner warn">
          任务曾触发中止原因：<strong>{job.cancelReason}</strong>
        </div>
      )}

      {/* Unified 3-column Overview */}
      <div className="exec-overview">
        <div className="exec-overview-col">
          <div className="exec-col-title">
            <span>有效通过率</span>
            <span>均分 {job.avgScore ?? "—"}</span>
          </div>
          <DonutRing
            centerTop={formatPct(job.passRate)}
            centerSub={`${denominator.passedCount}/${denominator.judgedCount} 通过`}
            ariaLabel={`有效通过率 ${formatPct(job.passRate)}`}
            slices={[
              { label: "通过", count: denominator.passedCount, color: "var(--focus-ring)" },
              { label: "未通过", count: denominator.failedCount, color: "var(--danger)" },
              { label: "待复核", count: denominator.reviewPendingCount, color: "var(--slice-2)" },
              {
                label: "无效/失败",
                count: denominator.invalidCount + denominator.infraFailedCount,
                color: "var(--border-strong)",
              },
            ]}
          />
        </div>

        <div className="exec-overview-col">
          <div className="exec-col-title">
            <span>试次与进度</span>
            <span>
              {job.completedTrials} / {job.totalPlanned}
            </span>
          </div>
          <SegBar
            label="任务进度分布"
            segments={[
              { count: denominator.passedCount, cls: "exec-seg-pass" },
              { count: denominator.reviewPendingCount, cls: "exec-seg-warn" },
              {
                count: denominator.failedCount + denominator.infraFailedCount,
                cls: "exec-seg-fail",
              },
              {
                count: Math.max(
                  0,
                  denominator.totalPlanned -
                    (denominator.passedCount +
                      denominator.failedCount +
                      denominator.reviewPendingCount +
                      denominator.infraFailedCount),
                ),
                cls: "exec-seg-muted",
              },
            ]}
          />
          <div className="exec-metric-kv">
            <span>应测 / 有效 / 已判</span>
            <strong>
              {denominator.eligibleCount} / {denominator.validCount} / {denominator.judgedCount}
            </strong>
          </div>
          <div className="exec-metric-kv">
            <span>待人工复核</span>
            <strong>{denominator.reviewPendingCount}</strong>
          </div>
          <div className="exec-metric-kv">
            <span>无效试次 / 基础设施失败</span>
            <strong>
              {denominator.invalidCount} / {denominator.infraFailedCount}
            </strong>
          </div>
        </div>

        <div className="exec-overview-col">
          <div className="exec-col-title">
            <span>预算与费用拆分</span>
            <span>Token {tokenPct}%</span>
          </div>
          <div className="exec-metric-kv">
            <span>Token 消耗 / 上限</span>
            <strong>
              {job.usedTokens.toLocaleString()} / {job.budget.max_tokens.toLocaleString()}
            </strong>
          </div>
          <div className="exec-metric-kv">
            <span>总费用</span>
            <strong>{formatCost(job.usedCostMicrousd, job.costUnknown)}</strong>
          </div>
          <div className="exec-metric-kv">
            <span>执行 / 重试 / 裁判</span>
            <strong>
              {job.costUnknown
                ? "费用未知"
                : `${formatCost(job.execCostMicrousd, false)} / ${formatCost(job.retryCostMicrousd, false)} / ${formatCost(job.judgeCostMicrousd, false)}`}
            </strong>
          </div>
        </div>
      </div>

      {job.holdoutDetailMasked ? (
        <div className="exec-banner info" role="status">
          当前任务为进化流水线 Holdout
          防过拟合验收任务。为防止测试集泄漏与过拟合，界面与导出接口仅开放聚合指标与安全门槛结论，屏蔽逐题明细、模型回答、人工复核与单题导出。
        </div>
      ) : (
        <>
          {/* Sub-tabs */}
          <div className="exec-subtabs" role="tablist" aria-label="试次视图切换">
            <button
              type="button"
              role="tab"
              className="exec-subtab"
              aria-selected={subTab === "all"}
              onClick={() => setSubTab("all")}
            >
              全部试次 <span className="exec-pill-count">{items.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              className="exec-subtab"
              aria-selected={subTab === "review"}
              onClick={() => setSubTab("review")}
            >
              待人工复核
              <span
                className={`exec-pill-count ${denominator.reviewPendingCount > 0 ? "alert" : ""}`}
              >
                {denominator.reviewPendingCount}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              className="exec-subtab"
              aria-selected={subTab === "failed"}
              onClick={() => setSubTab("failed")}
            >
              未通过与异常
              <span className="exec-pill-count">
                {denominator.failedCount + denominator.infraFailedCount + denominator.invalidCount}
              </span>
            </button>
          </div>
          <div className="exec-table-wrap">
            <table className="exec-table">
              <thead>
                <tr>
                  <th>样本</th>
                  <th>试次 / 尝试</th>
                  <th>执行状态</th>
                  <th>判分结果</th>
                  <th>时延 / 消耗</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((it) => {
                  const jg = it.latestJudgment;
                  return (
                    <tr key={it.itemId} className="clickable">
                      <td>
                        <div className="exec-stack">
                          <button
                            type="button"
                            className="exec-link-btn"
                            onClick={() => setTrialDrawerItemId(it.itemId)}
                          >
                            {it.externalId}
                          </button>
                          <span className="exec-sub exec-clip">{it.question}</span>
                        </div>
                      </td>
                      <td>
                        <div className="exec-stack">
                          <MethodChip method={it.method} />
                          <span className="exec-sub">
                            试次 {it.repeatIndex}/{binding.repeatCount} · 尝试 {it.latestAttemptNo}{" "}
                            次
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="eval-tag" data-tone={trialStatusMeta(it.status).tone}>
                          {trialStatusMeta(it.status).label}
                        </span>
                        {it.failureCode && <div className="exec-sub">{it.failureCode}</div>}
                      </td>
                      <td>
                        {jg ? (
                          <div className="exec-stack">
                            <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                              <span className="eval-tag" data-tone={verdictMeta(jg.verdict).tone}>
                                {verdictMeta(jg.verdict).label}
                                {jg.score !== null ? ` · ${jg.score}` : ""}
                              </span>
                              {jg.needsHumanReview && (
                                <span className="eval-tag" data-tone="B">
                                  待复核
                                </span>
                              )}
                            </div>
                            <span className="exec-sub exec-clip">{jg.rationale}</span>
                          </div>
                        ) : (
                          <span className="exec-sub">
                            {it.gradingStatus === "pending" || it.gradingStatus === "running"
                              ? "判分中…"
                              : "—"}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="exec-stack">
                          <span>{formatLatency(it.latencyMs)}</span>
                          <span className="exec-sub">
                            {it.totalTokens.toLocaleString()} tok ·{" "}
                            {formatCost(
                              it.execCostMicrousd + it.retryCostMicrousd + it.judgeCostMicrousd,
                              it.costUnknown,
                            )}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <UiButton
                            variant="secondary"
                            onClick={() => setTrialDrawerItemId(it.itemId)}
                          >
                            证据
                          </UiButton>
                          {jg?.needsHumanReview && (
                            <UiButton
                              variant="primary"
                              onClick={() => void openReviewForItem(it.itemId)}
                            >
                              <UserCheck size={14} aria-hidden="true" />
                              去复核
                            </UiButton>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <TrialDrawer
        key={`trial-${trialDrawerItemId ?? "closed"}`}
        open={trialDrawerItemId !== null && !job.holdoutDetailMasked}
        jobId={jobId}
        itemId={trialDrawerItemId}
        client={client}
        onClose={() => setTrialDrawerItemId(null)}
        onOpenReview={(td) => {
          setTrialDrawerItemId(null);
          setReviewTarget(td);
        }}
        onRetry={(id) => {
          setTrialDrawerItemId(null);
          void runJobAction(
            "retry-single",
            { action: "retry_trial", jobId, itemId: id },
            "已重新入队该试次。",
          );
        }}
      />

      <ReviewDrawer
        key={`review-${reviewTarget?.item.itemId ?? "closed"}`}
        open={reviewTarget !== null}
        jobId={jobId}
        trial={reviewTarget}
        client={client}
        onClose={() => setReviewTarget(null)}
        onSubmitted={(updated) => {
          setLive(updated);
          onMessage({ kind: "info", text: "人工复核结论已写入，报告已自动生成新修订版。" });
        }}
      />

      <Modal
        key={cancelConfirmOpen ? "cancel-open" : "cancel-closed"}
        open={cancelConfirmOpen}
        onClose={() => setCancelConfirmOpen(false)}
        title="确认取消正在执行的评测任务？"
        description="排队中的试次将立即取消，运行中的试次将收到取消信号并停止计费，已完成试次与报告证据保留。"
        busy={busyAction === "cancel"}
        footer={
          <>
            <UiButton
              variant="secondary"
              onClick={() => setCancelConfirmOpen(false)}
              disabled={busyAction === "cancel"}
            >
              继续运行
            </UiButton>
            <UiButton
              variant="primary"
              disabled={busyAction === "cancel"}
              onClick={() => {
                setCancelConfirmOpen(false);
                void runJobAction("cancel", { action: "cancel", jobId }, "已发送任务取消信号。");
              }}
            >
              确认取消任务
            </UiButton>
          </>
        }
      >
        <p className="exec-sub">任务：{job.name}</p>
      </Modal>
    </div>
  );
}

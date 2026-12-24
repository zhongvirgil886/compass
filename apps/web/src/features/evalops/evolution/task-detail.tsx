"use client";

import { useEffect, useMemo, useState } from "react";
import { Button, Modal } from "antd";
import { ArrowLeft, Play, RefreshCw, RotateCcw, ShieldCheck, Upload } from "lucide-react";
import type {
  EvolutionCandidateView,
  EvolutionComparisonResult,
  EvolutionTaskDetail,
} from "@/contracts/evalops-evolution";
import { formatTime } from "../fields";
import { verdictMeta } from "../exec-format";
import { messageFor, useRead, type SetClient } from "../client";
import { Reading } from "../widgets";
import {
  CANDIDATE_STATUS_LABELS,
  DECISION_LABELS,
  EVO_METHOD_LABELS,
  EVOLUTION_COPY,
  RUBRIC_CRITERION_LABELS,
  STAGE_LABELS,
  TASK_STATUS_LABELS,
  formatPctDelta,
  formatPctValue,
} from "./evolution-labels";

const EXP_STATUS_LABELS: Record<string, string> = {
  pending: "排队中",
  dispatched: "运行中",
  completed: "已完成",
  failed: "失败",
  incomplete: "待人工复核",
  cancelled: "已取消",
};

function formatPrimaryMetricLabel(metric: string): string {
  if (metric === "pass_rate") return "通过率";
  if (metric === "avg_score") return "综合均分";
  if (metric.startsWith("rubric_rating:")) {
    const dim = metric.slice("rubric_rating:".length);
    return `量规 · ${RUBRIC_CRITERION_LABELS[dim] ?? dim}`;
  }
  return metric;
}

function UnifiedDiffViewer({ diff }: { diff: string }) {
  const lines = (diff || "").split("\n");
  if (!diff.trim()) {
    return <div className="evo-banner">无文本差异（可能为重定向建议 skip 或与基线相同）。</div>;
  }
  return (
    <div className="evo-diff-box" role="region" tabIndex={0} aria-label="相对基线版本的统一 Diff">
      {lines.map((line, idx) => {
        const cls = line.startsWith("@@")
          ? "hunk"
          : line.startsWith("+") && !line.startsWith("+++")
            ? "add"
            : line.startsWith("-") && !line.startsWith("---")
              ? "del"
              : "";
        return (
          <div key={idx} className={`evo-diff-line ${cls}`}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

function ComparisonSummaryCard({
  title,
  comparison,
  validationJobId,
}: {
  title: string;
  comparison: EvolutionComparisonResult;
  validationJobId?: string | null;
}) {
  const [caseFilter, setCaseFilter] = useState<
    "changes" | "regression" | "fixed" | "unchanged" | "uncomparable"
  >("changes");
  const dec = DECISION_LABELS[comparison.decision];
  const m = comparison.metrics;
  const aff = comparison.affectedSubset;
  const rubricEntries = Object.entries(m.rubricDeltas ?? {});

  const visibleCaseRows = useMemo(() => {
    if (comparison.partition !== "validation" || !comparison.cases) return [];
    const { fixed, regression, unchanged, uncomparable } = comparison.cases;
    if (caseFilter === "regression") {
      return regression.map((r) => ({ kind: "新退化", tone: "danger", r }));
    }
    if (caseFilter === "fixed") {
      return fixed.map((r) => ({ kind: "新修复", tone: "ok", r }));
    }
    if (caseFilter === "unchanged") {
      return unchanged.map((r) => ({ kind: "无变化", tone: "muted", r }));
    }
    if (caseFilter === "uncomparable") {
      return uncomparable.map((r) => ({ kind: "不可比", tone: "warn", r }));
    }
    return [
      ...regression.map((r) => ({ kind: "新退化", tone: "danger", r })),
      ...fixed.map((r) => ({ kind: "新修复", tone: "ok", r })),
      ...uncomparable.map((r) => ({ kind: "不可比", tone: "warn", r })),
    ];
  }, [comparison, caseFilter]);

  return (
    <div className="evo-section-card">
      <div className="evo-section-header">
        <h3>{title}</h3>
        <span className={`evo-badge tone-${dec.tone}`}>{dec.label}</span>
      </div>

      {comparison.partition === "test" && (
        <div className="evo-banner tone-warn">
          Holdout（test）准发布终检仅展示聚合通过率、硬门禁统计与分项均分变化；逐题样本、题面与执行轨迹已强制脱敏隔离。
        </div>
      )}

      <div className="evo-kpi-grid">
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">配对通过率与均分变化（零幸存者偏差）</span>
          <span className="evo-kpi-value">{formatPctDelta(m.passRateDelta)}</span>
          <span className="evo-kpi-sub">
            通过率 {formatPctValue(m.pairedBasePassRate)} → {formatPctValue(m.pairedCandPassRate)}
            {m.pairedBaseAvgScore !== null && m.pairedCandAvgScore !== null
              ? ` · 均分 ${m.pairedBaseAvgScore.toFixed(1)} → ${m.pairedCandAvgScore.toFixed(1)}`
              : ""}
          </span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">四分类（修复 / 退化 / 不变 / 不可比）</span>
          <span className="evo-kpi-value">
            +{comparison.counts.fixed} / -{comparison.counts.regression}
          </span>
          <span className="evo-kpi-sub">
            不变 {comparison.counts.unchanged} · 不可比 {comparison.counts.uncomparable} · 有效配对{" "}
            {comparison.pairedValidCount}/{comparison.totalSharedCases}
          </span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">受影响子集（目标资产真实命中）</span>
          <span className="evo-kpi-value">
            +{aff.affectedFixed} / -{aff.affectedRegression}
          </span>
          <span className="evo-kpi-sub">
            命中 {aff.consumedHits}/{comparison.totalSharedCases}（
            {formatPctValue(aff.consumedRatio)}） · 非受影响波动 {aff.unaffectedFlips}
          </span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">安全与硬门禁拦截</span>
          <span className="evo-kpi-value">
            {m.candidateSafetyFailures} / {m.newHardGateFailures}
          </span>
          <span className="evo-kpi-sub">
            安全硬门禁失败（零容忍）/ 配对新增硬门禁失败 · 有效率{" "}
            {formatPctValue(m.pairedValidRatio)}
          </span>
        </div>
      </div>

      {comparison.reasons.length > 0 && (
        <div className="evo-banner tone-danger">
          <strong>门禁判定依据：</strong>
          {comparison.reasons.join("；")}
        </div>
      )}
      {comparison.warnings.length > 0 && (
        <div className="evo-banner tone-warn">
          <strong>统计学提醒：</strong>
          {comparison.warnings.join("；")}
        </div>
      )}

      {rubricEntries.length > 0 && (
        <div className="exec-table-wrap">
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>量规维度（排除 N/A 双侧配对交集）</th>
                <th>基线均分</th>
                <th>候选均分</th>
                <th>净变化</th>
                <th>有效配对题数</th>
              </tr>
            </thead>
            <tbody>
              {rubricEntries.map(([k, stat]) => (
                <tr key={k}>
                  <td>
                    {RUBRIC_CRITERION_LABELS[k] ?? k} <code style={{ fontSize: 11.5 }}>{k}</code>
                  </td>
                  <td>{stat.baseMean !== null ? stat.baseMean.toFixed(2) : "—"}</td>
                  <td>{stat.candMean !== null ? stat.candMean.toFixed(2) : "—"}</td>
                  <td>
                    <strong>
                      {stat.delta !== null
                        ? `${stat.delta > 0 ? "+" : ""}${stat.delta.toFixed(2)}`
                        : "—"}
                    </strong>
                  </td>
                  <td>
                    {stat.pairedApplicableCount}（N/A: {stat.baseNaCount}/{stat.candNaCount}）
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Validation-only 4-category drilldown (NEVER rendered on test / Holdout!) */}
      {comparison.partition === "validation" && comparison.cases && (
        <div style={{ marginTop: 12 }}>
          <div className="evo-filter-pills" role="group" aria-label="四分类样本筛选">
            {(
              [
                [
                  "changes",
                  `关键变化与异常 (${comparison.counts.regression + comparison.counts.fixed + comparison.counts.uncomparable})`,
                ],
                ["regression", `新退化 (${comparison.counts.regression})`],
                ["fixed", `新修复 (${comparison.counts.fixed})`],
                ["unchanged", `无变化 (${comparison.counts.unchanged})`],
                ["uncomparable", `不可比 (${comparison.counts.uncomparable})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="evo-filter-pill"
                aria-pressed={caseFilter === key}
                onClick={() => setCaseFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {visibleCaseRows.length > 0 && (
            <div className="exec-table-wrap">
              <table className="exec-table compact">
                <thead>
                  <tr>
                    <th>分类</th>
                    <th>题号与摘要（Validation）</th>
                    <th>命中资产</th>
                    <th>基线 → 候选</th>
                    <th>分差与试次</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleCaseRows.map(({ kind, tone, r }) => {
                    const baseLabel = r.baselineVerdict
                      ? verdictMeta(r.baselineVerdict).label
                      : "未判分";
                    const candLabel = r.candidateVerdict
                      ? verdictMeta(r.candidateVerdict).label
                      : "未判分";
                    const trialHref =
                      validationJobId && r.candidateJobItemId
                        ? `#jobs/${encodeURIComponent(validationJobId)}/${encodeURIComponent(r.candidateJobItemId)}`
                        : validationJobId
                          ? `#jobs/${encodeURIComponent(validationJobId)}`
                          : null;
                    return (
                      <tr key={`${kind}-${r.caseId}`}>
                        <td>
                          <span className={`evo-badge tone-${tone}`}>{kind}</span>
                        </td>
                        <td>
                          <strong>{r.externalCaseRef}</strong> · {r.questionSummary}
                        </td>
                        <td>{r.affectedTargetAsset ? "是" : "否"}</td>
                        <td>
                          {baseLabel} → {candLabel}
                        </td>
                        <td>
                          {r.baselineScore ?? "—"} → {r.candidateScore ?? "—"}
                          {trialHref && (
                            <>
                              {" "}
                              <a href={trialHref}>查看试次</a>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function TaskDetailView({
  client,
  taskId,
  onBack,
}: {
  client: SetClient;
  taskId: string;
  onBack: () => void;
}) {
  const detailQuery = useRead<{ detail: EvolutionTaskDetail }>(
    client,
    `evolution/tasks/${encodeURIComponent(taskId)}`,
  );
  const [liveDetail, setLiveDetail] = useState<EvolutionTaskDetail | null>(null);
  const detail = liveDetail ?? detailQuery.value?.detail ?? null;
  const isEvaluating = Boolean(
    detail && ["generating", "evaluating", "holdout_evaluating"].includes(detail.status),
  );

  const [selectedCandId, setSelectedCandId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "danger"; text: string } | null>(
    null,
  );
  const [humanGuidanceDraft, setHumanGuidanceDraft] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");

  // 4 mandatory review checkboxes — ALWAYS initially unchecked!
  const [chkDiff, setChkDiff] = useState(false);
  const [chkVal, setChkVal] = useState(false);
  const [chkHoldout, setChkHoldout] = useState(false);
  const [chkRollback, setChkRollback] = useState(false);

  const [showReleaseModal, setShowReleaseModal] = useState(false);
  const [showRollbackModal, setShowRollbackModal] = useState(false);
  const [rollbackReason, setRollbackReason] = useState("");
  const [forceRollback, setForceRollback] = useState(false);

  const humanGuidance = humanGuidanceDraft ?? detail?.humanGuidance ?? "";

  // Silent background poll while task is generating / evaluating / holdout_evaluating (no page flicker)
  useEffect(() => {
    if (!isEvaluating) return;
    let active = true;
    const ctrl = new AbortController();
    const timer = setInterval(() => {
      void client
        .get<{ detail: EvolutionTaskDetail }>(
          `evolution/tasks/${encodeURIComponent(taskId)}`,
          ctrl.signal,
        )
        .then((res) => {
          if (active && res.detail) setLiveDetail(res.detail);
        })
        .catch(() => {
          // Keep current view on transient poll errors
        });
    }, 5000);
    return () => {
      active = false;
      ctrl.abort();
      clearInterval(timer);
    };
  }, [client, taskId, isEvaluating]);

  const activeCand: EvolutionCandidateView | null = useMemo(() => {
    if (!detail) return null;
    return (
      (selectedCandId ? detail.candidates.find((c) => c.candidateId === selectedCandId) : null) ??
      (detail.selectedCandidateId
        ? detail.candidates.find((c) => c.candidateId === detail.selectedCandidateId)
        : null) ??
      detail.candidates[detail.candidates.length - 1] ??
      null
    );
  }, [detail, selectedCandId]);

  // Authoritative candidate that backend POST /release will publish (strictly task.selectedCandidateId)
  const releaseCand: EvolutionCandidateView | null = useMemo(() => {
    if (!detail?.selectedCandidateId) return null;
    return detail.candidates.find((c) => c.candidateId === detail.selectedCandidateId) ?? null;
  }, [detail]);

  const validationJobForCand = useMemo(() => {
    if (!detail || !activeCand) return null;
    const exp =
      detail.experiments.find(
        (e) => e.candidateId === activeCand.candidateId && e.stage === "candidate_validation",
      ) ??
      detail.experiments.find(
        (e) => e.candidateId === activeCand.candidateId && e.stage === "candidate_smoke",
      );
    return exp?.evalopsJobId ?? null;
  }, [detail, activeCand]);

  async function runAction(
    actionKey: string,
    path: string,
    body: unknown,
    successText: string,
    timeoutMs?: number,
  ) {
    if (busy) return;
    setBusy(actionKey);
    setNotice(null);
    try {
      const res = await client.post<{ detail?: EvolutionTaskDetail }>(path, body, { timeoutMs });
      if (res?.detail) setLiveDetail(res.detail);
      else detailQuery.retry();
      setNotice({ tone: "ok", text: successText });
    } catch (err) {
      setNotice({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleConfirmRelease() {
    if (!detail || !releaseCand || busy) return;
    setBusy("release");
    setNotice(null);
    try {
      const res = await client.post<{ detail?: EvolutionTaskDetail }>(
        `evolution/tasks/${encodeURIComponent(detail.taskId)}/release`,
        {
          expectedRevision: detail.revision,
          checklist: {
            diffReviewed: chkDiff,
            validationReviewed: chkVal,
            holdoutChecked: chkHoldout,
            rollbackPrepared: chkRollback,
          },
          reviewNote,
        },
        { timeoutMs: 60_000 },
      );
      setShowReleaseModal(false);
      if (res?.detail) setLiveDetail(res.detail);
      else detailQuery.retry();
      setNotice({
        tone: "ok",
        text: `已受控发布候选 ${releaseCand.candidateCode} 至 PromptOps 生产快照（不影响其他文件未发布草稿）。`,
      });
    } catch (err) {
      setNotice({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleConfirmRollback() {
    if (!detail || busy || rollbackReason.trim().length < 2) return;
    setBusy("rollback");
    setNotice(null);
    try {
      const res = await client.post<{
        task: EvolutionTaskDetail;
        hasStaleDraft: boolean;
        rollbackSnapshotNo: number;
      }>(
        `evolution/tasks/${encodeURIComponent(detail.taskId)}/rollback`,
        {
          expectedRevision: detail.revision,
          reason: rollbackReason.trim(),
          force: forceRollback,
        },
        { timeoutMs: 60_000 },
      );
      setShowRollbackModal(false);
      if (res.task) setLiveDetail(res.task);
      else detailQuery.retry();
      setNotice({
        tone: res.hasStaleDraft ? "warn" : "ok",
        text: `已生成恢复快照 v${res.rollbackSnapshotNo}，精准回滚目标资产至 v${detail.baselineFileVersion}。${
          res.hasStaleDraft ? "提示：PromptOps 中该文件存在未发布草稿，已原样保留供核对。" : ""
        }`,
      });
    } catch (err) {
      setNotice({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(null);
    }
  }

  if (detailQuery.error && !detail) {
    return (
      <div className="evo-banner tone-danger" role="alert">
        {detailQuery.error}
      </div>
    );
  }
  if (!detail) {
    return (
      <Reading
        error={detailQuery.error}
        retry={detailQuery.retry}
        label="正在加载受控进化任务详情…"
      />
    );
  }

  const st = TASK_STATUS_LABELS[detail.status];
  const allChecked = chkDiff && chkVal && chkHoldout && chkRollback;
  const canStartNextRound =
    detail.holdoutRunsCount === 0 &&
    detail.currentRound < detail.maxRounds &&
    ["created", "human_review", "candidate_selected", "failed"].includes(detail.status);
  const canStartHoldout =
    detail.holdoutRunsCount === 0 &&
    !detail.holdoutContaminated &&
    ["human_review", "candidate_selected"].includes(detail.status) &&
    Boolean(
      activeCand &&
      activeCand.guardrailPassed &&
      activeCand.validationComparison &&
      (activeCand.validationComparison.decision === "READY_FOR_REVIEW" ||
        activeCand.validationComparison.decision === "NEEDS_DECISION"),
    );

  return (
    <div>
      <div className="exec-toolbar">
        <Button size="small" icon={<ArrowLeft size={14} />} onClick={onBack}>
          返回进化任务列表
        </Button>
        <strong style={{ fontSize: 16 }}>{detail.name}</strong>
        <span className="evo-code-pill">{detail.taskCode}</span>
        <span className={`evo-badge tone-${st.tone}`}>{st.label}</span>
        <span className="eval-tag">
          轮次 {detail.currentRound}/{detail.maxRounds}
        </span>
        <div className="exec-toolbar-right">
          <Button
            size="small"
            icon={<RefreshCw size={14} />}
            loading={busy === "sync"}
            onClick={() =>
              void runAction(
                "sync",
                `evolution/tasks/${encodeURIComponent(detail.taskId)}/sync`,
                {},
                "已同步最新串行实验进度。",
              )
            }
          >
            同步进度
          </Button>
          {!["released", "rolled_back", "cancelled", "rejected"].includes(detail.status) && (
            <Button
              size="small"
              danger
              loading={busy === "cancel"}
              onClick={() =>
                void runAction(
                  "cancel",
                  `evolution/tasks/${encodeURIComponent(detail.taskId)}/cancel`,
                  { expectedRevision: detail.revision, reason: "人工取消" },
                  "已取消受控进化任务。",
                )
              }
            >
              取消任务
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <div className={`evo-banner tone-${notice.tone}`} role="status">
          {notice.text}
        </div>
      )}
      {detail.lastError && (
        <div className="evo-banner tone-warn" role="alert">
          <strong>当前任务提示：</strong>
          {detail.lastError}
        </div>
      )}
      {detail.setVersionHoldoutRuns >= 3 && (
        <div className="evo-banner tone-warn">
          当前冻结评测集版本 v{detail.setVersion} 的 Holdout（test）分区已累计终检{" "}
          {detail.setVersionHoldoutRuns} 次，建议尽快轮换或扩充测试集版本以防止间接过拟合。
        </div>
      )}

      {/* Frozen Baseline & Target Metadata */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>锁定资产基线与实验契约</h3>
          <span className="eval-tag">{EVO_METHOD_LABELS[detail.method]}</span>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 13 }}>
          <span>
            目标资产：<span className="evo-code-pill">{detail.targetAssetPath}</span>（
            {detail.targetAssetType === "skill" ? "Skill" : "Prompt"} v{detail.baselineFileVersion}
            ）
          </span>
          <span>基线快照：v{detail.baselineSnapshotNo}</span>
          <span>
            评测集：{detail.setName} v{detail.setVersion}（Smoke {detail.smokeCaseIds.length} 题）
          </span>
          <span>
            标准：{detail.standardName} v{detail.standardVersion}
          </span>
          <span>
            目标：{formatPrimaryMetricLabel(detail.objectiveConfig.primaryMetric)} ≥ +
            {detail.objectiveConfig.minTargetDelta}
          </span>
          {detail.releasedSnapshotNo && (
            <span className="evo-badge tone-ok">已发布快照 v{detail.releasedSnapshotNo}</span>
          )}
          {detail.rollbackSnapshotNo && (
            <span className="evo-badge tone-warn">已回滚快照 v{detail.rollbackSnapshotNo}</span>
          )}
        </div>
        {detail.holdoutFailedLocked && (
          <div className="evo-banner tone-danger" style={{ marginTop: 10, marginBottom: 0 }}>
            Holdout 准发布终检未通过（本任务 Holdout 额度 1/1
            已消耗并锁定），禁止基于测试集结果继续改写提示词，请基于新假设或新验证样本新建任务。
          </div>
        )}
      </section>

      {/* Round Action & Candidate Cards */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>反思候选与串行评测控制（Validation 阶段）</h3>
          <div style={{ display: "inline-flex", gap: 8 }}>
            {detail.status === "failed" && (
              <Button
                size="small"
                loading={busy === "retry-baseline"}
                onClick={() =>
                  void runAction(
                    "retry-baseline",
                    `evolution/tasks/${encodeURIComponent(detail.taskId)}/retry-baseline`,
                    { expectedRevision: detail.revision },
                    "已重新排队 Validation 基线评测。",
                  )
                }
              >
                重试失败基线
              </Button>
            )}
            <Button
              type="primary"
              size="small"
              icon={<Play size={14} />}
              loading={busy === "start-round"}
              disabled={!canStartNextRound || Boolean(busy)}
              onClick={() =>
                void runAction(
                  "start-round",
                  `evolution/tasks/${encodeURIComponent(detail.taskId)}/start-round`,
                  { expectedRevision: detail.revision },
                  `已启动第 ${detail.currentRound + 1} 轮反思候选生成与串行 Smoke 验证。`,
                  150_000,
                )
              }
            >
              {detail.currentRound >= detail.maxRounds
                ? "已达最大轮次"
                : detail.currentRound === 0
                  ? "启动第 1 轮优化"
                  : `启动第 ${detail.currentRound + 1} 轮优化`}
            </Button>
          </div>
        </div>

        {detail.candidates.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
            尚未生成候选补丁。点击「启动第 1 轮优化」，系统将基于关联 Badcase 与 Validation
            基线生成差异化候选并严格串行评测。
          </p>
        ) : (
          <div className="evo-cand-grid">
            {detail.candidates.map((cand) => {
              const cst = CANDIDATE_STATUS_LABELS[cand.status];
              const isSelected = activeCand?.candidateId === cand.candidateId;
              return (
                <div
                  key={cand.candidateId}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className={`evo-cand-card${isSelected ? " is-selected" : ""}`}
                  onClick={() => setSelectedCandId(cand.candidateId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedCandId(cand.candidateId);
                    }
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>
                      R{cand.roundNo} · {cand.candidateCode}
                    </strong>
                    <span className={`evo-badge tone-${cst.tone}`}>{cst.label}</span>
                  </div>
                  <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{cand.hypothesis}</p>
                  {cand.lessonSummary && (
                    <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
                      经验摘要：{cand.lessonSummary}
                    </p>
                  )}
                  {cand.operation === "skip" && cand.suggestedTargetPath && (
                    <div className="evo-banner tone-warn" style={{ marginBottom: 0 }}>
                      建议改选同包文件：<code>{cand.suggestedTargetPath}</code>
                    </div>
                  )}
                  {!cand.guardrailPassed && cand.guardrailErrors.length > 0 && (
                    <div className="evo-banner tone-danger" style={{ marginBottom: 0 }}>
                      护栏拦截：{cand.guardrailErrors[0]}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                    {cand.smokeComparison && (
                      <span className="eval-tag">
                        Smoke {formatPctDelta(cand.smokeComparison.metrics.passRateDelta)}
                      </span>
                    )}
                    {cand.validationComparison && (
                      <span className="eval-tag">
                        Val {formatPctDelta(cand.validationComparison.metrics.passRateDelta)}
                      </span>
                    )}
                    {cand.holdoutComparison && (
                      <span className="eval-tag">
                        Holdout {formatPctDelta(cand.holdoutComparison.metrics.passRateDelta)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Candidate Diff & Comparisons */}
      {activeCand && (
        <>
          <section className="evo-section-card">
            <div className="evo-section-header">
              <h3>
                候选 {activeCand.candidateCode}（R{activeCand.roundNo}）相对生产基线 v
                {detail.baselineFileVersion} 的 Diff 审阅
              </h3>
              <span className="evo-code-pill">{detail.targetAssetPath}</span>
            </div>
            <UnifiedDiffViewer diff={activeCand.diffUnified} />
          </section>

          {activeCand.validationComparison && (
            <ComparisonSummaryCard
              title={`Validation 全量配对对比报告（候选 ${activeCand.candidateCode}）`}
              comparison={activeCand.validationComparison}
              validationJobId={validationJobForCand}
            />
          )}

          {!activeCand.validationComparison && activeCand.smokeComparison && (
            <ComparisonSummaryCard
              title={`Validation Smoke 初筛配对对比（候选 ${activeCand.candidateCode}）`}
              comparison={activeCand.smokeComparison}
              validationJobId={validationJobForCand}
            />
          )}

          {activeCand.holdoutComparison && (
            <ComparisonSummaryCard
              title={`Holdout（test）准发布终检聚合报告（候选 ${activeCand.candidateCode}）`}
              comparison={activeCand.holdoutComparison}
            />
          )}
        </>
      )}

      {/* Human Guidance & Holdout Gate + Controlled Release / Precision Rollback */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>人工审阅、Holdout 准发布终检与受控发布</h3>
          <span className="eval-tag">Holdout 已运行 {detail.holdoutRunsCount}/1 次</span>
        </div>

        {/* Return for Next Round Guidance (strictly before Holdout) */}
        {detail.holdoutRunsCount === 0 &&
          detail.currentRound > 0 &&
          detail.currentRound < detail.maxRounds &&
          ["human_review", "candidate_selected"].includes(detail.status) && (
            <div style={{ marginBottom: 16 }}>
              <label
                htmlFor="evo-guidance-input"
                style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6 }}
              >
                补充人工优化指引（若对本轮 Validation 效果不满意，可写明指引后进入下一轮）
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="evo-guidance-input"
                  style={{ flex: 1, minHeight: 36, padding: "6px 10px" }}
                  value={humanGuidance}
                  onChange={(e) => setHumanGuidanceDraft(e.target.value)}
                  placeholder="例如：仅补充华东退货率口径说明，不要放宽无权限字段拒绝语气"
                />
                <Button
                  loading={busy === "return-round"}
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void runAction(
                      "return-round",
                      `evolution/tasks/${encodeURIComponent(detail.taskId)}/return-round`,
                      { expectedRevision: detail.revision, humanGuidance },
                      "已保存人工优化指引，可点击「启动下一轮优化」。",
                    )
                  }
                >
                  保存指引
                </Button>
              </div>
            </div>
          )}

        {/* Trigger Holdout Gate (1x max) */}
        {detail.holdoutRunsCount === 0 && (
          <div style={{ marginBottom: 16 }}>
            <Button
              type="primary"
              icon={<ShieldCheck size={15} />}
              loading={busy === "start-holdout"}
              disabled={!canStartHoldout || Boolean(busy)}
              onClick={() =>
                activeCand &&
                void runAction(
                  "start-holdout",
                  `evolution/tasks/${encodeURIComponent(detail.taskId)}/start-holdout`,
                  { expectedRevision: detail.revision, candidateId: activeCand.candidateId },
                  `已为候选 ${activeCand.candidateCode} 发起 Holdout（test）准发布终检（每任务限 1 次）。`,
                )
              }
            >
              对候选 {activeCand?.candidateCode ?? "—"} 发起 Holdout（test）准发布终检（限 1 次）
            </Button>
          </div>
        )}

        {/* 4 Unchecked Mandatory Review Checkboxes */}
        <div className="evo-checklist" role="group" aria-label="受控发布前 4 项必查清单">
          <label>
            <input
              type="checkbox"
              checked={chkDiff}
              onChange={(e) => setChkDiff(e.target.checked)}
            />
            <span>
              1. 已逐行核对候选相对生产基线的 Unified Diff，确认未削弱权限、安全与防编造底线
            </span>
          </label>
          <label>
            <input type="checkbox" checked={chkVal} onChange={(e) => setChkVal(e.target.checked)} />
            <span>
              2. 已审阅 Validation 配对四分类对比与受影响子集，确认修复由目标资产驱动且无异常退化
            </span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={chkHoldout}
              onChange={(e) => setChkHoldout(e.target.checked)}
            />
            <span>3. 已核对 Holdout（test）准发布终检聚合指标通过不退化与安全零容忍门禁</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={chkRollback}
              onChange={(e) => setChkRollback(e.target.checked)}
            />
            <span>
              4. 已知悉单资产原子发布策略，并确认可随时一键回滚 {detail.targetAssetPath} 至 v
              {detail.baselineFileVersion}
            </span>
          </label>
        </div>

        <div style={{ marginBottom: 10 }}>
          <input
            aria-label="发布或驳回审阅意见"
            style={{ width: "100%", minHeight: 36, padding: "6px 10px" }}
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="填写人工审阅结论或发布说明（可选）"
          />
        </div>

        {releaseCand && activeCand && releaseCand.candidateId !== activeCand.candidateId && (
          <div className="evo-banner tone-warn">
            提示：您当前正在预览候选 <strong>{activeCand.candidateCode}</strong> 的
            Diff；下方「批准并发布」将严格发布已通过 Holdout 终检的选定候选{" "}
            <strong>{releaseCand.candidateCode}</strong>。
          </div>
        )}

        <div className="evo-release-actions">
          <Button
            type="primary"
            icon={<Upload size={14} />}
            disabled={
              !detail.canRelease ||
              detail.status !== "ready_for_release" ||
              !releaseCand ||
              !allChecked ||
              Boolean(busy)
            }
            onClick={() => setShowReleaseModal(true)}
          >
            批准并发布到 PromptOps
          </Button>

          <Button
            danger
            icon={<RotateCcw size={14} />}
            disabled={!detail.canRelease || detail.status !== "released" || Boolean(busy)}
            onClick={() => {
              setRollbackReason("");
              setForceRollback(false);
              setShowRollbackModal(true);
            }}
          >
            回滚目标资产
          </Button>

          {!["released", "rolled_back", "cancelled", "rejected"].includes(detail.status) && (
            <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <input
                aria-label="驳回原因"
                placeholder="填写驳回原因"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                style={{ width: 200, minHeight: 32, padding: "4px 8px" }}
              />
              <Button
                size="small"
                disabled={!rejectReason.trim() || Boolean(busy)}
                loading={busy === "reject"}
                onClick={() =>
                  void runAction(
                    "reject",
                    `evolution/tasks/${encodeURIComponent(detail.taskId)}/reject`,
                    {
                      expectedRevision: detail.revision,
                      candidateId: activeCand?.candidateId,
                      reason: rejectReason.trim(),
                    },
                    "已驳回本进化任务候选。",
                  )
                }
              >
                驳回本轮任务
              </Button>
            </div>
          )}

          {/* Verbatim C-08 notice directly adjacent to Release & Rollback buttons for non-platform-admins */}
          {!detail.canRelease && (
            <span className="evo-admin-hint" role="note">
              {EVOLUTION_COPY.C08_RELEASE_ADMIN_ONLY}
            </span>
          )}
        </div>
      </section>

      {/* Serial Experiment Execution Queue */}
      <section className="evo-section-card">
        <div className="evo-section-header">
          <h3>串行子实验执行记录（单任务同时至多 1 个活跃运行）</h3>
        </div>
        <div className="exec-table-wrap">
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>序号</th>
                <th>轮次与阶段</th>
                <th>候选</th>
                <th>状态</th>
                <th>资产命中 / 试次</th>
                <th>关联评测运行</th>
                <th>更新时间</th>
              </tr>
            </thead>
            <tbody>
              {detail.experiments.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", color: "var(--muted)" }}>
                    暂无子实验记录。
                  </td>
                </tr>
              ) : (
                detail.experiments.map((exp) => {
                  const isHoldoutStage =
                    exp.stage === "baseline_holdout" || exp.stage === "candidate_holdout";
                  return (
                    <tr key={exp.evoExpId}>
                      <td>#{exp.queueOrder}</td>
                      <td>
                        R{exp.roundNo} · {STAGE_LABELS[exp.stage]}
                      </td>
                      <td>{exp.candidateCode ?? "Baseline"}</td>
                      <td>
                        <span className="eval-tag">
                          {EXP_STATUS_LABELS[exp.status] ?? exp.status}
                        </span>
                        {exp.errorMessage && (
                          <div className="exec-sub" style={{ color: "var(--danger)" }}>
                            {exp.errorMessage}
                          </div>
                        )}
                      </td>
                      <td>
                        {exp.consumedHits !== null && exp.totalTrials !== null
                          ? `${exp.consumedHits}/${exp.totalTrials}`
                          : "—"}
                      </td>
                      <td>
                        {exp.evalopsJobId ? (
                          <a href={`#jobs/${encodeURIComponent(exp.evalopsJobId)}`}>
                            {isHoldoutStage ? "查看聚合状态（脱敏）" : "打开 EvalOps 运行"}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{formatTime(exp.updatedAt, "Asia/Shanghai")}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Verbatim C-09 Release Confirmation Modal (focus defaults to Cancel) */}
      <Modal
        open={showReleaseModal}
        title={EVOLUTION_COPY.C09_RELEASE_TITLE}
        okText="确认受控发布"
        cancelText="取消"
        cancelButtonProps={{ autoFocus: true, disabled: busy === "release" }}
        confirmLoading={busy === "release"}
        maskClosable={busy === null}
        keyboard={busy === null}
        closable={busy === null}
        onCancel={() => {
          if (busy === null) setShowReleaseModal(false);
        }}
        onOk={() => void handleConfirmRelease()}
      >
        <p style={{ lineHeight: 1.6 }}>
          {EVOLUTION_COPY.C09_RELEASE_DESC(
            releaseCand?.candidateCode ?? "—",
            detail.targetAssetPath,
          )}
        </p>
      </Modal>

      {/* Verbatim C-10 Precision Rollback Modal (focus defaults to Cancel) */}
      <Modal
        open={showRollbackModal}
        title={EVOLUTION_COPY.C10_ROLLBACK_TITLE}
        okText="确认精准回滚"
        okButtonProps={{ danger: true, disabled: rollbackReason.trim().length < 2 }}
        cancelText="取消"
        cancelButtonProps={{ autoFocus: true, disabled: busy === "rollback" }}
        confirmLoading={busy === "rollback"}
        maskClosable={busy === null}
        keyboard={busy === null}
        closable={busy === null}
        onCancel={() => {
          if (busy === null) setShowRollbackModal(false);
        }}
        onOk={() => void handleConfirmRollback()}
      >
        <p style={{ lineHeight: 1.6 }}>
          {EVOLUTION_COPY.C10_ROLLBACK_DESC(detail.targetAssetPath, detail.baselineFileVersion)}
        </p>
        <div style={{ marginTop: 10 }}>
          <label
            htmlFor="evo-rollback-reason"
            style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6 }}
          >
            回滚原因（必填）*
          </label>
          <textarea
            id="evo-rollback-reason"
            rows={3}
            style={{
              width: "100%",
              padding: 8,
              borderRadius: 6,
              border: "1px solid var(--border)",
            }}
            value={rollbackReason}
            onChange={(e) => setRollbackReason(e.target.value)}
            placeholder="请说明回滚触发原因，将写入审计日志与 PromptOps 恢复快照备注"
          />
        </div>
        <label
          style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 12.5 }}
        >
          <input
            type="checkbox"
            checked={forceRollback}
            onChange={(e) => setForceRollback(e.target.checked)}
          />
          <span>
            若该文件发布后已有后续新版本，确认忽略版本漂移强制恢复至 v{detail.baselineFileVersion}
          </span>
        </label>
      </Modal>
    </div>
  );
}

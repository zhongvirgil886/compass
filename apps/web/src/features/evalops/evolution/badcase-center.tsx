"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Drawer } from "antd";
import { Layers, Plus, RefreshCw, Sparkles } from "lucide-react";
import type {
  BadcaseClusterSummary,
  BadcaseDetail,
  BadcaseFailureType,
  BadcaseRootCauseCategory,
  BadcaseSeverity,
  BadcaseSourceKind,
  BadcaseStatus,
  BadcaseSummary,
  EvolutionPromptAssetCatalog,
} from "@/contracts/evalops-evolution";
import type { EvalExecutionOptions } from "@/contracts/evalops-execution";
import type { SetResponse } from "@/contracts/evalops-sets";
import { formatTime } from "../fields";
import { messageFor, useRead, type SetClient } from "../client";
import { Reading, SearchBox } from "../widgets";
import {
  BADCASE_STATUS_LABELS,
  EVALUABILITY_LABELS,
  EVOLUTION_COPY,
  FAILURE_TYPE_LABELS,
  ROOT_CAUSE_LABELS,
  SEVERITY_LABELS,
  SOURCE_KIND_LABELS,
} from "./evolution-labels";

type BadcaseListResponse = {
  items: BadcaseSummary[];
  clusters: BadcaseClusterSummary[];
};

export function BadcaseCenter({
  client,
  initialBadcaseId,
  onStartEvolution,
}: {
  client: SetClient;
  initialBadcaseId?: string;
  onStartEvolution: (prefill: { assetPath?: string | null; badcaseIds: string[] }) => void;
}) {
  const [viewMode, setViewMode] = useState<"list" | "clusters">("list");
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [rootCauseFilter, setRootCauseFilter] = useState<string>("");
  const [syncing, setSyncing] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batchDiagnosing, setBatchDiagnosing] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn" | "danger"; text: string } | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(initialBadcaseId ?? null);
  const [showManualDrawer, setShowManualDrawer] = useState(false);

  const queryPath = useMemo(() => {
    const qs = new URLSearchParams();
    if (search.trim()) qs.set("q", search.trim());
    if (sourceFilter) qs.set("sourceKind", sourceFilter);
    if (statusFilter) qs.set("status", statusFilter);
    if (rootCauseFilter) qs.set("rootCauseCategory", rootCauseFilter);
    const s = qs.toString();
    return s ? `badcases?${s}` : "badcases";
  }, [search, sourceFilter, statusFilter, rootCauseFilter]);

  const listQuery = useRead<BadcaseListResponse>(client, queryPath);
  const optionsQuery = useRead<EvalExecutionOptions>(client, "jobs/options");
  const assetsQuery = useRead<EvolutionPromptAssetCatalog>(client, "evolution/assets");
  const setsQuery = useRead<SetResponse>(client, "sets");

  const items = useMemo(() => listQuery.value?.items ?? [], [listQuery.value]);
  const clusters = useMemo(() => listQuery.value?.clusters ?? [], [listQuery.value]);

  const llmModels = useMemo(
    () => (optionsQuery.value?.models ?? []).filter((m) => m.kind === "llm"),
    [optionsQuery.value],
  );
  const editableAssets = useMemo(
    () => (assetsQuery.value?.items ?? []).filter((a) => a.editable),
    [assetsQuery.value],
  );
  const editablePathSet = useMemo(
    () => new Set(editableAssets.map((a) => a.path)),
    [editableAssets],
  );
  const draftSets = useMemo(
    () => (setsQuery.value?.sets ?? []).filter((s) => s.status === "draft"),
    [setsQuery.value],
  );

  const kpis = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let evolvable = 0;
    let promoted = 0;
    for (const item of items) {
      if (item.status === "new" || item.status === "pending_review" || item.status === "analyzing")
        pending++;
      if (item.status === "confirmed") {
        confirmed++;
        if (item.rootCauseCategory === "prompt" || item.rootCauseCategory === "skill") evolvable++;
      }
      if (item.evaluability === "evaluable") promoted++;
    }
    return { pending, confirmed, evolvable, promoted };
  }, [items]);

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await client.post<{
        importedAnomalies: number;
        importedEvalFailures: number;
      }>("badcases/sync", {}, { timeoutMs: 60_000 });
      setNotice({
        tone: "ok",
        text: `同步完成：新增生产异常 ${res.importedAnomalies} 条、Validation 评测失败 ${res.importedEvalFailures} 条（已自动去重并严格排除 Holdout 测试集）。`,
      });
      listQuery.retry();
    } catch (err) {
      setNotice({ tone: "danger", text: messageFor(err) });
    } finally {
      setSyncing(false);
    }
  }

  async function handleBatchDiagnose() {
    if (batchDiagnosing || checkedIds.length === 0) return;
    const providerId = llmModels[0]?.providerId;
    if (!providerId) {
      setNotice({ tone: "danger", text: "当前工作区暂无可用的通用 LLM 模型，无法执行批量诊断。" });
      return;
    }
    setBatchDiagnosing(true);
    setNotice(null);
    let ok = 0;
    let fail = 0;
    for (const id of checkedIds) {
      try {
        await client.post(
          `badcases/${encodeURIComponent(id)}/diagnose`,
          { providerId },
          { timeoutMs: 90_000 },
        );
        ok++;
      } catch {
        fail++;
      }
    }
    setBatchDiagnosing(false);
    setCheckedIds([]);
    setNotice({
      tone: fail > 0 ? "warn" : "ok",
      text: `批量 AI 诊断完成：成功 ${ok} 条${fail > 0 ? `，失败 ${fail} 条` : ""}，请逐条核对并人工确认。`,
    });
    listQuery.retry();
  }

  return (
    <div>
      <div className="evo-kpi-grid">
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">待治理 / 待复核</span>
          <span className="evo-kpi-value">{kpis.pending}</span>
          <span className="evo-kpi-sub">含生产异常、Chat 反馈与验证集失败</span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">已确认问题</span>
          <span className="evo-kpi-value">{kpis.confirmed}</span>
          <span className="evo-kpi-sub">已通过人工定性与归因核实</span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">可发起受控进化</span>
          <span className="evo-kpi-value">{kpis.evolvable}</span>
          <span className="evo-kpi-sub">根因归属 Prompt 指令或 Skill 方法</span>
        </div>
        <div className="evo-kpi-card">
          <span className="evo-kpi-label">已晋升验证集</span>
          <span className="evo-kpi-value">{kpis.promoted}</span>
          <span className="evo-kpi-sub">仅入 Validation 草稿，零污染 Holdout</span>
        </div>
      </div>

      {notice && (
        <div className={`evo-banner tone-${notice.tone}`} role="status">
          {notice.text}
        </div>
      )}

      <div className="exec-toolbar">
        <SearchBox value={search} change={setSearch} label="搜索问题编号、标题或提问" />
        <select
          aria-label="按来源筛选"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
        >
          <option value="">全部来源</option>
          {(Object.keys(SOURCE_KIND_LABELS) as BadcaseSourceKind[]).map((k) => (
            <option key={k} value={k}>
              {SOURCE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <select
          aria-label="按状态筛选"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">全部状态</option>
          {(Object.keys(BADCASE_STATUS_LABELS) as BadcaseStatus[]).map((k) => (
            <option key={k} value={k}>
              {BADCASE_STATUS_LABELS[k].label}
            </option>
          ))}
        </select>
        <select
          aria-label="按根因筛选"
          value={rootCauseFilter}
          onChange={(e) => setRootCauseFilter(e.target.value)}
        >
          <option value="">全部根因</option>
          {(Object.keys(ROOT_CAUSE_LABELS) as BadcaseRootCauseCategory[]).map((k) => (
            <option key={k} value={k}>
              {ROOT_CAUSE_LABELS[k]}
            </option>
          ))}
        </select>

        <div className="exec-toolbar-right">
          {viewMode === "list" && checkedIds.length > 0 && (
            <Button
              size="small"
              loading={batchDiagnosing}
              onClick={() => void handleBatchDiagnose()}
            >
              批量 AI 诊断 ({checkedIds.length})
            </Button>
          )}
          <Button
            size="small"
            aria-pressed={viewMode === "clusters"}
            icon={<Layers size={14} />}
            onClick={() => setViewMode((v) => (v === "list" ? "clusters" : "list"))}
          >
            {viewMode === "clusters" ? "返回列表视图" : `实时归因分组 (${clusters.length})`}
          </Button>
          <Button
            size="small"
            icon={<RefreshCw size={14} />}
            loading={syncing}
            onClick={() => void handleSync()}
          >
            {syncing ? EVOLUTION_COPY.C04_SYNC_BUSY : EVOLUTION_COPY.C04_SYNC_IDLE}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<Plus size={14} />}
            onClick={() => setShowManualDrawer(true)}
          >
            手工录入问题
          </Button>
        </div>
      </div>

      {listQuery.error && (
        <div className="evo-banner tone-danger" role="alert">
          {listQuery.error}
        </div>
      )}

      {viewMode === "clusters" ? (
        <div className="exec-table-wrap">
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>关联 PromptOps 资产</th>
                <th>失败分类</th>
                <th>根因归属</th>
                <th>问题总数</th>
                <th>已确认 / 待复核</th>
                <th>最高严重度</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {clusters.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", color: "var(--muted)" }}>
                    暂无有效分组数据，请先同步异常问题或完成 AI 诊断。
                  </td>
                </tr>
              ) : (
                clusters.map((c, idx) => {
                  const sev = SEVERITY_LABELS[c.highestSeverity];
                  const canEvo =
                    c.confirmedCount > 0 &&
                    (c.rootCauseCategory === "prompt" || c.rootCauseCategory === "skill") &&
                    (!c.affectedAssetPath || editablePathSet.has(c.affectedAssetPath));
                  return (
                    <tr key={`${c.affectedAssetPath ?? "none"}-${c.failureType ?? "none"}-${idx}`}>
                      <td>
                        {c.affectedAssetPath ? (
                          <span className="evo-code-pill">{c.affectedAssetPath}</span>
                        ) : (
                          <span style={{ color: "var(--muted)" }}>未归属具体资产</span>
                        )}
                      </td>
                      <td>{c.failureType ? FAILURE_TYPE_LABELS[c.failureType] : "待分类"}</td>
                      <td>
                        {c.rootCauseCategory ? ROOT_CAUSE_LABELS[c.rootCauseCategory] : "待归因"}
                      </td>
                      <td>
                        <strong>{c.totalCount}</strong>
                      </td>
                      <td>
                        {c.confirmedCount} / {c.pendingReviewCount}
                      </td>
                      <td>
                        <span className={`evo-badge tone-${sev.tone}`}>{sev.label}</span>
                      </td>
                      <td>
                        <Button
                          size="small"
                          type="primary"
                          disabled={!canEvo}
                          title={
                            canEvo
                              ? "基于该组已确认问题创建受控进化任务"
                              : "仅已确认且根因属 Prompt 或 Skill 的分组支持发起进化"
                          }
                          onClick={() =>
                            onStartEvolution({
                              assetPath: c.affectedAssetPath,
                              badcaseIds: c.sampleBadcaseIds,
                            })
                          }
                        >
                          基于此组发起进化
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : !listQuery.value && !listQuery.error ? (
        <Reading error={listQuery.error} retry={listQuery.retry} label="正在加载问题中心记录…" />
      ) : (
        <div className="exec-table-wrap">
          <table className="exec-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input
                    type="checkbox"
                    aria-label="全选当前页问题"
                    checked={items.length > 0 && checkedIds.length === items.length}
                    onChange={(e) =>
                      setCheckedIds(e.target.checked ? items.map((i) => i.badcaseId) : [])
                    }
                  />
                </th>
                <th>问题编号与摘要</th>
                <th>来源</th>
                <th>失败分类 / 根因</th>
                <th>关联资产</th>
                <th>状态与可评测性</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: "center", color: "var(--muted)" }}>
                    暂无 Badcase 记录。可点击右上角「{EVOLUTION_COPY.C04_SYNC_IDLE}
                    」回捞异常或手工录入。
                  </td>
                </tr>
              ) : (
                items.map((bc) => {
                  const st = BADCASE_STATUS_LABELS[bc.status];
                  const sev = SEVERITY_LABELS[bc.severity];
                  const canEvo =
                    bc.status === "confirmed" &&
                    (bc.rootCauseCategory === "prompt" || bc.rootCauseCategory === "skill") &&
                    (!bc.affectedAssetPath || editablePathSet.has(bc.affectedAssetPath));
                  return (
                    <tr key={bc.badcaseId} className="clickable">
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`选择 ${bc.badcaseCode}`}
                          checked={checkedIds.includes(bc.badcaseId)}
                          onChange={(e) =>
                            setCheckedIds((prev) =>
                              e.target.checked
                                ? [...prev, bc.badcaseId]
                                : prev.filter((id) => id !== bc.badcaseId),
                            )
                          }
                        />
                      </td>
                      <td>
                        <div className="exec-stack">
                          <button
                            type="button"
                            className="exec-link-btn"
                            onClick={() => setSelectedId(bc.badcaseId)}
                          >
                            {bc.title}
                          </button>
                          <div className="exec-meta-row">
                            <span className="evo-code-pill">{bc.badcaseCode}</span>
                            <span className={`evo-badge tone-${sev.tone}`}>{sev.label}</span>
                            {bc.latestAnalysisLowConfidence && (
                              <span className="evo-badge tone-warn">AI 低置信待人工核实</span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="eval-tag">{SOURCE_KIND_LABELS[bc.sourceKind]}</span>
                      </td>
                      <td>
                        <div className="exec-stack">
                          <span>
                            {bc.failureType ? FAILURE_TYPE_LABELS[bc.failureType] : "待分类"}
                          </span>
                          <span className="exec-sub">
                            {bc.rootCauseCategory
                              ? ROOT_CAUSE_LABELS[bc.rootCauseCategory]
                              : "待归因"}
                          </span>
                        </div>
                      </td>
                      <td>
                        {bc.affectedAssetPath ? (
                          <span className="evo-code-pill">{bc.affectedAssetPath}</span>
                        ) : (
                          <span style={{ color: "var(--muted)" }}>—</span>
                        )}
                      </td>
                      <td>
                        <div className="exec-stack">
                          <span className={`evo-badge tone-${st.tone}`}>{st.label}</span>
                          <span className="exec-sub">{EVALUABILITY_LABELS[bc.evaluability]}</span>
                        </div>
                      </td>
                      <td>{formatTime(bc.updatedAt, "Asia/Shanghai")}</td>
                      <td>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <Button size="small" onClick={() => setSelectedId(bc.badcaseId)}>
                            治理详情
                          </Button>
                          {canEvo && (
                            <Button
                              size="small"
                              type="primary"
                              icon={<Sparkles size={13} />}
                              onClick={() =>
                                onStartEvolution({
                                  assetPath: bc.affectedAssetPath,
                                  badcaseIds: [bc.badcaseId],
                                })
                              }
                            >
                              发起进化
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      <BadcaseDetailDrawer
        key={selectedId ?? "closed"}
        client={client}
        badcaseId={selectedId}
        llmModels={llmModels}
        editableAssets={editableAssets}
        draftSets={draftSets}
        onClose={() => setSelectedId(null)}
        onUpdated={() => listQuery.retry()}
        onStartEvolution={(assetPath, badcaseId) => {
          setSelectedId(null);
          onStartEvolution({ assetPath, badcaseIds: [badcaseId] });
        }}
      />

      <ManualBadcaseDrawer
        client={client}
        open={showManualDrawer}
        editableAssets={editableAssets}
        onClose={() => setShowManualDrawer(false)}
        onCreated={(detail) => {
          setShowManualDrawer(false);
          listQuery.retry();
          setSelectedId(detail.badcaseId);
        }}
      />
    </div>
  );
}

function BadcaseDetailDrawer({
  client,
  badcaseId,
  llmModels,
  editableAssets,
  draftSets,
  onClose,
  onUpdated,
  onStartEvolution,
}: {
  client: SetClient;
  badcaseId: string | null;
  llmModels: EvalExecutionOptions["models"];
  editableAssets: EvolutionPromptAssetCatalog["items"];
  draftSets: NonNullable<SetResponse["sets"]>;
  onClose: () => void;
  onUpdated: () => void;
  onStartEvolution: (assetPath: string | null, badcaseId: string) => void;
}) {
  const [detail, setDetail] = useState<BadcaseDetail | null>(null);
  const [loading, setLoading] = useState(Boolean(badcaseId));
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [diagProviderId, setDiagProviderId] = useState<string>("");
  const [failureType, setFailureType] = useState<string>("");
  const [rootCause, setRootCause] = useState<string>("");
  const [affectedPath, setAffectedPath] = useState<string>("");
  const [severity, setSeverity] = useState<BadcaseSeverity>("medium");
  const [reviewNote, setReviewNote] = useState<string>("");

  const [promoteMode, setPromoteMode] = useState<"evaluable" | "diagnostic_only">("evaluable");
  const [targetSetId, setTargetSetId] = useState<string>("");
  const [promoteNote, setPromoteNote] = useState<string>("");
  const abortRef = useRef<AbortController | null>(null);

  const effectiveDiagProviderId = diagProviderId || llmModels[0]?.providerId || "";
  const effectiveTargetSetId = targetSetId || draftSets[0]?.setId || "";

  useEffect(() => {
    if (!badcaseId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    client
      .get<{ detail: BadcaseDetail }>(`badcases/${encodeURIComponent(badcaseId)}`, ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const d = res.detail;
        setDetail(d);
        setFailureType(d.failureType ?? "");
        setRootCause(d.rootCauseCategory ?? "");
        setAffectedPath(d.affectedAssetPath ?? "");
        setSeverity(d.severity);
        setReviewNote(d.reviewNote ?? "");
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setError(messageFor(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [badcaseId, client]);

  async function runDiagnosis() {
    if (!detail || !effectiveDiagProviderId || busyAction) return;
    setBusyAction("diagnose");
    setError(null);
    setActionNotice(null);
    try {
      const res = await client.post<{ detail: BadcaseDetail }>(
        `badcases/${encodeURIComponent(detail.badcaseId)}/diagnose`,
        { providerId: effectiveDiagProviderId },
        { timeoutMs: 90_000 },
      );
      setDetail(res.detail);
      setFailureType(res.detail.failureType ?? "");
      setRootCause(res.detail.rootCauseCategory ?? "");
      setAffectedPath(res.detail.affectedAssetPath ?? "");
      setSeverity(res.detail.severity);
      setActionNotice("AI 问题诊断器（Badcase Analyzer）已完成结构化分析，请人工核对并确认。");
      onUpdated();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function submitReview(decision: "confirmed" | "rejected") {
    if (!detail || busyAction) return;
    setBusyAction(decision);
    setError(null);
    setActionNotice(null);
    try {
      const res = await client.post<{ detail: BadcaseDetail }>(
        `badcases/${encodeURIComponent(detail.badcaseId)}/review`,
        {
          decision,
          failureType: (failureType || null) as BadcaseFailureType | null,
          rootCauseCategory: (rootCause || null) as BadcaseRootCauseCategory | null,
          affectedAssetPath: affectedPath || null,
          severity,
          reviewNote,
        },
      );
      setDetail(res.detail);
      setActionNotice(
        decision === "confirmed"
          ? "已确认该 Badcase，原始 AI 诊断记录已完整保留。"
          : "已标记为拒绝/误报。",
      );
      onUpdated();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function submitPromote() {
    if (!detail || busyAction) return;
    setBusyAction("promote");
    setError(null);
    setActionNotice(null);
    try {
      const res = await client.post<{
        badcase: BadcaseDetail;
        targetSetId: string | null;
        needsGoldReview: boolean;
      }>(`badcases/${encodeURIComponent(detail.badcaseId)}/promote`, {
        evaluability: promoteMode,
        ...(promoteMode === "evaluable" ? { targetSetId: effectiveTargetSetId } : {}),
        note: promoteNote,
      });
      setDetail(res.badcase);
      setActionNotice(
        promoteMode === "evaluable"
          ? "已锁定写入目标评测集 Validation 草稿（exposure=exposed），请前往该评测集完成金标准 v4 复核并发布新版本。"
          : "已标记为「仅用于诊断」，未写入评测集。",
      );
      onUpdated();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusyAction(null);
    }
  }

  const editablePaths = useMemo(() => new Set(editableAssets.map((a) => a.path)), [editableAssets]);
  const canLaunchEvolution =
    detail?.status === "confirmed" &&
    (detail.rootCauseCategory === "prompt" || detail.rootCauseCategory === "skill") &&
    (!detail.affectedAssetPath || editablePaths.has(detail.affectedAssetPath));
  const nonEvolvableConfirmed = detail?.status === "confirmed" && !canLaunchEvolution;

  return (
    <Drawer
      open={Boolean(badcaseId)}
      onClose={() => {
        if (!busyAction) onClose();
      }}
      closable={!busyAction}
      keyboard={!busyAction}
      maskClosable={!busyAction}
      size={640}
      rootClassName="evalops-drawer"
      title={detail ? `${detail.badcaseCode} · ${detail.title}` : "Badcase 详情与治理"}
      extra={
        detail && (canLaunchEvolution || nonEvolvableConfirmed) ? (
          <Button
            type="primary"
            icon={<Sparkles size={14} />}
            disabled={!canLaunchEvolution}
            title={
              canLaunchEvolution
                ? "基于此已确认问题发起受控进化"
                : "仅根因归属 Prompt/Skill 且位于白名单内的资产可发起受控进化，其余根因请转交语义/工具/模型治理模块"
            }
            onClick={() => onStartEvolution(detail.affectedAssetPath, detail.badcaseId)}
          >
            基于此问题发起进化
          </Button>
        ) : null
      }
    >
      {loading && <p>正在加载 Badcase 详情…</p>}
      {error && (
        <div className="evo-banner tone-danger" role="alert">
          {error}
        </div>
      )}
      {actionNotice && (
        <div className="evo-banner tone-ok" role="status">
          {actionNotice}
        </div>
      )}
      {detail && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <section className="evo-section-card">
            <div className="evo-section-header">
              <h3>原始样本与上下文</h3>
              <span className="eval-tag">{SOURCE_KIND_LABELS[detail.sourceKind]}</span>
            </div>
            <div className="evo-field">
              <label>用户提问 / 题面</label>
              <pre className="evo-preview-pre">{detail.question}</pre>
            </div>
            {detail.actualAnswer && (
              <div className="evo-field">
                <label>实际回答 / 失败裁判摘要</label>
                <pre className="evo-preview-pre">{detail.actualAnswer}</pre>
              </div>
            )}
            {detail.expectedBehavior && (
              <div className="evo-field">
                <label>期望行为说明</label>
                <pre className="evo-preview-pre">{detail.expectedBehavior}</pre>
              </div>
            )}
          </section>

          <section className="evo-section-card">
            <div className="evo-section-header">
              <h3>AI 问题诊断器（Badcase Analyzer · 通用 LLM）</h3>
              <div style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                <select
                  aria-label="选择诊断模型"
                  value={effectiveDiagProviderId}
                  onChange={(e) => setDiagProviderId(e.target.value)}
                  style={{ minHeight: 32, padding: "4px 8px" }}
                >
                  {llmModels.length === 0 && <option value="">暂无可用 LLM 模型</option>}
                  {llmModels.map((m) => (
                    <option key={m.providerId} value={m.providerId}>
                      {m.apiModel}（{m.vendor}）
                    </option>
                  ))}
                </select>
                <Button
                  type="primary"
                  size="small"
                  loading={busyAction === "diagnose"}
                  disabled={!effectiveDiagProviderId || Boolean(busyAction)}
                  onClick={() => void runDiagnosis()}
                >
                  运行 AI 诊断
                </Button>
              </div>
            </div>
            {detail.analyses.length === 0 ? (
              <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
                尚未执行 AI 诊断。系统严格使用通用 LLM（非 JEV 路由决策模型）并要求输出
                Trace/判分证据。
              </p>
            ) : (
              detail.analyses.map((a) => (
                <div
                  key={a.analysisId}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    padding: 12,
                    marginBottom: 8,
                    background: "var(--surface-subtle)",
                  }}
                >
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                    <strong>{a.modelLabel}</strong>
                    <span className="eval-tag">{FAILURE_TYPE_LABELS[a.failureType]}</span>
                    <span className="eval-tag">{ROOT_CAUSE_LABELS[a.rootCauseCategory]}</span>
                    <span className="eval-tag">置信度 {(a.confidence * 100).toFixed(0)}%</span>
                    {a.lowConfidence && (
                      <span className="evo-badge tone-warn">低置信 / 证据不足，须人工复核</span>
                    )}
                    {a.affectedAssetPath && (
                      <span className="evo-code-pill">{a.affectedAssetPath}</span>
                    )}
                  </div>
                  <p style={{ margin: "4px 0 8px", fontSize: 13.5 }}>{a.rootCauseDescription}</p>
                  {a.evidence.length > 0 && (
                    <ul
                      style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--muted)" }}
                    >
                      {a.evidence.map((ev, idx) => (
                        <li key={idx}>
                          <code>{ev.stepRef}</code>：{ev.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </section>

          <section className="evo-section-card">
            <div className="evo-section-header">
              <h3>人工复核与归因确认</h3>
              <span className={`evo-badge tone-${BADCASE_STATUS_LABELS[detail.status].tone}`}>
                当前状态：{BADCASE_STATUS_LABELS[detail.status].label}
              </span>
            </div>
            <div className="evo-form-grid">
              <div className="evo-field">
                <label htmlFor="bc-detail-failure-type">失败分类</label>
                <select
                  id="bc-detail-failure-type"
                  value={failureType}
                  onChange={(e) => setFailureType(e.target.value)}
                >
                  <option value="">请选择</option>
                  {(Object.keys(FAILURE_TYPE_LABELS) as BadcaseFailureType[]).map((k) => (
                    <option key={k} value={k}>
                      {FAILURE_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="evo-field">
                <label htmlFor="bc-detail-root-cause">
                  根因归属（仅 Prompt / Skill 允许自动优化）
                </label>
                <select
                  id="bc-detail-root-cause"
                  value={rootCause}
                  onChange={(e) => setRootCause(e.target.value)}
                >
                  <option value="">请选择</option>
                  {(Object.keys(ROOT_CAUSE_LABELS) as BadcaseRootCauseCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {ROOT_CAUSE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="evo-field">
                <label htmlFor="bc-detail-asset">建议关联 PromptOps 白名单资产</label>
                <select
                  id="bc-detail-asset"
                  value={affectedPath}
                  onChange={(e) => setAffectedPath(e.target.value)}
                >
                  <option value="">无 / 非白名单资产</option>
                  {editableAssets.map((a) => (
                    <option key={a.path} value={a.path}>
                      {a.path}（{a.assetType === "skill" ? "Skill" : "Prompt"} v{a.version}）
                    </option>
                  ))}
                </select>
              </div>
              <div className="evo-field">
                <label htmlFor="bc-detail-severity">严重程度</label>
                <select
                  id="bc-detail-severity"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as BadcaseSeverity)}
                >
                  {(Object.keys(SEVERITY_LABELS) as BadcaseSeverity[]).map((k) => (
                    <option key={k} value={k}>
                      {SEVERITY_LABELS[k].label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="evo-field">
              <label htmlFor="bc-detail-review-note">人工复核意见</label>
              <textarea
                id="bc-detail-review-note"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder="记录核实结论或改进方向；不会覆盖 AI 历史诊断快照"
              />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                type="primary"
                loading={busyAction === "confirmed"}
                disabled={Boolean(busyAction)}
                onClick={() => void submitReview("confirmed")}
              >
                确认问题
              </Button>
              <Button
                danger
                loading={busyAction === "rejected"}
                disabled={Boolean(busyAction)}
                onClick={() => void submitReview("rejected")}
              >
                驳回误报
              </Button>
            </div>
          </section>

          <section className="evo-section-card">
            <div className="evo-section-header">
              <h3>晋升至评测集（Validation 防泄露闭环）</h3>
              <span className="eval-tag">{EVALUABILITY_LABELS[detail.evaluability]}</span>
            </div>
            <div className="evo-banner tone-warn">{EVOLUTION_COPY.C05_PROMOTE_NOTICE}</div>
            {detail.status !== "confirmed" ? (
              <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                请先在上方完成「确认问题」，随后可执行评测集晋升或标记仅用于诊断。
              </p>
            ) : (
              <>
                <div className="evo-form-grid">
                  <div className="evo-field">
                    <label htmlFor="bc-promote-mode">处理方式</label>
                    <select
                      id="bc-promote-mode"
                      value={promoteMode}
                      onChange={(e) =>
                        setPromoteMode(e.target.value as "evaluable" | "diagnostic_only")
                      }
                    >
                      <option value="evaluable">晋升为 Validation 草稿样本（evaluable）</option>
                      <option value="diagnostic_only">标记仅用于诊断（不入评测集）</option>
                    </select>
                  </div>
                  {promoteMode === "evaluable" && (
                    <div className="evo-field">
                      <label htmlFor="bc-promote-set">目标草稿评测集</label>
                      <select
                        id="bc-promote-set"
                        value={effectiveTargetSetId}
                        onChange={(e) => setTargetSetId(e.target.value)}
                      >
                        {draftSets.length === 0 && (
                          <option value="">暂无草稿态评测集（请先在评测集页新建草稿版）</option>
                        )}
                        {draftSets.map((s) => (
                          <option key={s.setId} value={s.setId}>
                            {s.name}（v{s.version} 草稿）
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <div className="evo-field">
                  <label htmlFor="bc-promote-note">晋升备注（可选）</label>
                  <input
                    id="bc-promote-note"
                    value={promoteNote}
                    onChange={(e) => setPromoteNote(e.target.value)}
                    placeholder="说明新增回归样本的验证要点"
                  />
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <Button
                    type="primary"
                    loading={busyAction === "promote"}
                    disabled={
                      Boolean(busyAction) || (promoteMode === "evaluable" && !effectiveTargetSetId)
                    }
                    onClick={() => void submitPromote()}
                  >
                    {promoteMode === "evaluable"
                      ? "确认晋升入 Validation 草稿"
                      : "保存为仅用于诊断"}
                  </Button>
                  {detail.promotedSetId && (
                    <a href={`#sets/${encodeURIComponent(detail.promotedSetId)}`} onClick={onClose}>
                      前往目标评测集补全金标准 v4 并发布 →
                    </a>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}

function ManualBadcaseDrawer({
  client,
  open,
  editableAssets,
  onClose,
  onCreated,
}: {
  client: SetClient;
  open: boolean;
  editableAssets: EvolutionPromptAssetCatalog["items"];
  onClose: () => void;
  onCreated: (detail: BadcaseDetail) => void;
}) {
  const [title, setTitle] = useState("");
  const [question, setQuestion] = useState("");
  const [actualAnswer, setActualAnswer] = useState("");
  const [expectedBehavior, setExpectedBehavior] = useState("");
  const [severity, setSeverity] = useState<BadcaseSeverity>("high");
  const [affectedAssetPath, setAffectedAssetPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!title.trim() || !question.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.post<{ detail: BadcaseDetail }>("badcases", {
        title: title.trim(),
        question: question.trim(),
        actualAnswer: actualAnswer.trim(),
        expectedBehavior: expectedBehavior.trim(),
        severity,
        affectedAssetPath: affectedAssetPath || null,
      });
      setTitle("");
      setQuestion("");
      setActualAnswer("");
      setExpectedBehavior("");
      setAffectedAssetPath("");
      onCreated(res.detail);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      keyboard={!busy}
      maskClosable={!busy}
      size={640}
      rootClassName="evalops-drawer"
      title="手工录入 Badcase"
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            type="primary"
            loading={busy}
            disabled={!title.trim() || !question.trim()}
            onClick={() => void submit()}
          >
            保存录入
          </Button>
        </div>
      }
    >
      {error && (
        <div className="evo-banner tone-danger" role="alert">
          {error}
        </div>
      )}
      <div className="evo-field">
        <label htmlFor="bc-manual-title">问题标题 *</label>
        <input
          id="bc-manual-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例如：华东大促 GMV 异常下跌归因遗漏退货口径"
        />
      </div>
      <div className="evo-field">
        <label htmlFor="bc-manual-question">用户提问 / 复现输入 *</label>
        <textarea
          id="bc-manual-question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="填写完整提问文本"
        />
      </div>
      <div className="evo-field">
        <label htmlFor="bc-manual-actual">实际回答（可选）</label>
        <textarea
          id="bc-manual-actual"
          value={actualAnswer}
          onChange={(e) => setActualAnswer(e.target.value)}
          placeholder="粘贴系统当时的异常输出"
        />
      </div>
      <div className="evo-field">
        <label htmlFor="bc-manual-expected">期望行为（可选）</label>
        <textarea
          id="bc-manual-expected"
          value={expectedBehavior}
          onChange={(e) => setExpectedBehavior(e.target.value)}
          placeholder="描述理想回答应包含的口径、证据或拆解步骤"
        />
      </div>
      <div className="evo-form-grid">
        <div className="evo-field">
          <label htmlFor="bc-manual-severity">严重程度</label>
          <select
            id="bc-manual-severity"
            value={severity}
            onChange={(e) => setSeverity(e.target.value as BadcaseSeverity)}
          >
            {(Object.keys(SEVERITY_LABELS) as BadcaseSeverity[]).map((k) => (
              <option key={k} value={k}>
                {SEVERITY_LABELS[k].label}
              </option>
            ))}
          </select>
        </div>
        <div className="evo-field">
          <label htmlFor="bc-manual-asset">初步关联资产（可选）</label>
          <select
            id="bc-manual-asset"
            value={affectedAssetPath}
            onChange={(e) => setAffectedAssetPath(e.target.value)}
          >
            <option value="">待诊断确定</option>
            {editableAssets.map((a) => (
              <option key={a.path} value={a.path}>
                {a.path}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Drawer>
  );
}

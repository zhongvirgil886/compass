"use client";
import { useEffect, useState } from "react";
import { Button } from "antd";
import { RefreshCw, UserCheck } from "lucide-react";
import { UiCodeBlock } from "@/components/ui/code-block";
import { Modal } from "./evalops-modal";
import type { EvalJudgmentView, EvalTrialDetailView } from "@/contracts/evalops-execution";
import type { Definition } from "@/contracts/evalops-policy";
import { TrialMaterials, gateLabel } from "./trial-materials";
import { messageFor, type ExecClient } from "./client";
import {
  formatCost,
  formatLatency,
  judgmentSourceLabel,
  MethodChip,
  trialStatusMeta,
  verdictMeta,
} from "./exec-format";

const FALLBACK_RUBRIC_LABELS: Record<string, string> = {
  accuracy: "检索准确性",
  sufficiency: "检索充分性",
  reliability: "执行可靠性",
  ranking: "混合排序质量",
  strategy: "搜索策略与效率",
  completion: "任务完成度",
  correctness: "内容正确性",
  completeness: "内容完整性",
  reasoning: "证据与推理质量",
  delivery: "表达与交付质量",
};

const FALLBACK_PART_LABELS: Record<string, string> = {
  recall: "召回得分",
  precision: "精确率得分",
  order: "排序得分",
  initial: "初判 (JEV)",
  final: "终判 (Final)",
};

function ratingTagMeta(val: unknown): { label: string; tone?: "A" | "B" | "D" } {
  if (val === "N/A") return { label: "N/A" };
  if (typeof val === "number" && Number.isFinite(val)) {
    const r = Math.round(val);
    if (r >= 2) return { label: "2 档 · 优秀", tone: "A" };
    if (r === 1) return { label: "1 档 · 部分", tone: "B" };
    return { label: "0 档 · 未达标", tone: "D" };
  }
  return { label: "未定档" };
}

export function JudgmentDimensionBreakdown({
  judgment,
  standard,
}: {
  judgment: EvalJudgmentView;
  standard: Definition;
}) {
  const scoring = standard.scoring;
  const ratingKeys = Object.keys(judgment.ratings ?? {});
  const partKeys = Object.keys(judgment.parts ?? {});

  if (scoring.kind === "rubric") {
    if (!ratingKeys.length && !partKeys.length) return null;
    const known = new Map<string, { label: string; weight: number | null }>();
    for (const c of scoring.criteria) known.set(c.id, { label: c.name, weight: c.weight });
    for (const k of [...ratingKeys, ...partKeys]) {
      if (!known.has(k)) known.set(k, { label: FALLBACK_RUBRIC_LABELS[k] ?? k, weight: null });
    }
    const rows = [...known.entries()];
    return (
      <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
        <table className="exec-table rep-compact-table" aria-label="单题量规分维度得分">
          <thead>
            <tr>
              <th>评分维度</th>
              <th className="num">权重</th>
              <th>定档</th>
              <th className="num">折算得分</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([id, meta]) => {
              const rating = judgment.ratings?.[id];
              const part = judgment.parts?.[id];
              const tag = ratingTagMeta(rating);
              const scoreText =
                rating === "N/A"
                  ? "N/A"
                  : typeof part === "number" && Number.isFinite(part)
                    ? `${part} 分`
                    : "—";
              return (
                <tr key={id}>
                  <td>
                    <strong>{meta.label}</strong>
                  </td>
                  <td className="num">{meta.weight != null ? `${meta.weight}%` : "—"}</td>
                  <td>
                    <span className="eval-tag" data-tone={tag.tone}>
                      {tag.label}
                    </span>
                  </td>
                  <td className="num">
                    <strong>{scoreText}</strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  if (scoring.kind === "checklist") {
    if (!ratingKeys.length) return null;
    const known = new Map<string, string>();
    for (const item of scoring.items) known.set(item.id, item.name);
    for (const k of ratingKeys) {
      if (!known.has(k)) known.set(k, k);
    }
    return (
      <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
        <table className="exec-table rep-compact-table" aria-label="单题检查项得分">
          <thead>
            <tr>
              <th>检查项</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            {[...known.entries()].map(([id, label]) => {
              const val = judgment.ratings?.[id];
              const ok = typeof val === "number" && val > 0;
              return (
                <tr key={id}>
                  <td>
                    <strong>{label}</strong>
                  </td>
                  <td>
                    <span
                      className="eval-tag"
                      data-tone={typeof val === "number" ? (ok ? "A" : "D") : undefined}
                    >
                      {typeof val === "number" ? (ok ? "满足" : "未满足") : "—"}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  if (!partKeys.length) return null;
  const partMeta = new Map<string, { label: string; weight: number | null }>();
  if (scoring.kind === "weighted_metrics" || scoring.kind === "weighted") {
    for (const m of scoring.metrics) {
      partMeta.set(m.id, { label: m.name || FALLBACK_PART_LABELS[m.id] || m.id, weight: m.weight });
    }
  } else if (scoring.kind === "retrieval") {
    for (const [id, weight] of Object.entries(scoring.weights)) {
      partMeta.set(id, { label: FALLBACK_PART_LABELS[id] ?? id, weight });
    }
  } else if (scoring.kind === "binary_match" || scoring.kind === "match") {
    partMeta.set("initial", { label: FALLBACK_PART_LABELS.initial, weight: null });
    partMeta.set("final", { label: FALLBACK_PART_LABELS.final, weight: null });
  }
  for (const k of partKeys) {
    if (!partMeta.has(k)) partMeta.set(k, { label: FALLBACK_PART_LABELS[k] ?? k, weight: null });
  }
  const showWeight = [...partMeta.values()].some((m) => m.weight != null);
  const isBinary = scoring.kind === "binary_match" || scoring.kind === "match";
  return (
    <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
      <table className="exec-table rep-compact-table" aria-label="单题分项指标得分">
        <thead>
          <tr>
            <th>分项指标</th>
            {showWeight && <th className="num">权重</th>}
            <th className="num">{isBinary ? "匹配得分" : "得分"}</th>
          </tr>
        </thead>
        <tbody>
          {[...partMeta.entries()].map(([id, meta]) => {
            const val = judgment.parts?.[id];
            return (
              <tr key={id}>
                <td>
                  <strong>{meta.label}</strong>
                </td>
                {showWeight && <td className="num">{meta.weight != null ? meta.weight : "—"}</td>}
                <td className="num">
                  <strong>{typeof val === "number" ? `${val} 分` : "—"}</strong>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ObservationPanel({ detail }: { detail: EvalTrialDetailView }) {
  const obs = detail.observation;
  const method = detail.item.method;
  if (!obs) {
    return <p className="exec-sub">当前尚无已落库的执行观察产出。</p>;
  }

  if (method === "route_intent") {
    const initial = (obs.initial as Record<string, unknown> | undefined) ?? {};
    const final = (obs.final as Record<string, unknown> | undefined) ?? {};
    return (
      <div className="exec-obs-card">
        <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>阶段</th>
                <th>一级分类</th>
                <th>场景编号</th>
                <th>拒识</th>
                <th>兜底说明</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>初判 (JEV)</td>
                <td>{String(initial.category_id ?? "—")}</td>
                <td>{String(initial.scene_id ?? "—")}</td>
                <td>{initial.abstained ? "是" : "否"}</td>
                <td>—</td>
              </tr>
              <tr>
                <td>终判 (Final)</td>
                <td>{String(final.category_id ?? "—")}</td>
                <td>{String(final.scene_id ?? "—")}</td>
                <td>{final.abstained ? "是" : "否"}</td>
                <td>{String(final.fallback_reason || "—")}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (method === "search_memory") {
    const items = Array.isArray(obs.items) ? (obs.items as Array<Record<string, unknown>>) : [];
    const mapping = Array.isArray(obs.mapping)
      ? (obs.mapping as Array<{ id: string; item_id: string; version: number }>)
      : [];
    const mapById = new Map(mapping.map((m) => [m.id, m.item_id]));
    return (
      <div className="exec-obs-card">
        <div className="exec-meta-row">
          <span>召回条数：{items.length}</span>
          <span>环境有效：{obs.environment_valid ? "是" : "否"}</span>
        </div>
        {items.length > 0 ? (
          <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
            <table className="exec-table compact">
              <thead>
                <tr>
                  <th>#</th>
                  <th>逻辑 ID</th>
                  <th>版本</th>
                  <th>片段</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => (
                  <tr key={idx}>
                    <td>{idx + 1}</td>
                    <td>
                      {mapById.get(String(it.id ?? "")) ?? String(it.item_id ?? it.id ?? "—")}
                    </td>
                    <td>v{String(it.version ?? 1)}</td>
                    <td>{String(it.content ?? it.summary ?? "—").slice(0, 120)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="exec-sub">未召回任何记忆条目。</p>
        )}
      </div>
    );
  }

  // run_search & run_answer
  const dispatches = Array.isArray(obs.dispatches)
    ? (obs.dispatches as Array<Record<string, unknown>>)
    : [];
  const sources = Array.isArray(obs.sources) ? (obs.sources as string[]) : [];
  const citations = Array.isArray(obs.citations) ? (obs.citations as string[]) : [];
  const answerText = String(obs.answer_text ?? "");

  return (
    <div className="exec-obs-card">
      <div className="exec-meta-row">
        <span className="eval-tag">首步动作：{String(obs.first_business_action ?? "—")}</span>
        <span className="eval-tag">终态：{String(obs.terminal ?? "—")}</span>
        <span className="eval-tag">
          工具调用：{Number(obs.tool_dispatches ?? dispatches.length)} 次
        </span>
        {citations.length > 0 && <span className="eval-tag">引用：{citations.join(" ")}</span>}
      </div>
      {sources.length > 0 && <div className="exec-sub">访问来源：{sources.join("、")}</div>}
      {!Array.isArray(obs.tool_calls) && dispatches.length > 0 && (
        <div className="exec-table-wrap" style={{ marginBottom: 0 }}>
          <table className="exec-table compact">
            <thead>
              <tr>
                <th>#</th>
                <th>工具</th>
                <th>来源</th>
                <th>状态</th>
                <th>入参摘要</th>
              </tr>
            </thead>
            <tbody>
              {dispatches.map((d, i) => (
                <tr key={i}>
                  <td>{String(d.seq ?? i + 1)}</td>
                  <td>{String(d.tool ?? "—")}</td>
                  <td>{String(d.source ?? "—")}</td>
                  <td>{String(d.status ?? "未采集")}</td>
                  <td>{String(d.args ?? "").slice(0, 120) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {answerText && (
        <div>
          <strong style={{ fontSize: 12.5, display: "block", marginBottom: 6 }}>
            最终回答正文
          </strong>
          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-control)",
              padding: "10px 12px",
              fontSize: 13.5,
              lineHeight: 1.6,
              whiteSpace: "pre-wrap",
            }}
          >
            {answerText}
          </div>
        </div>
      )}
    </div>
  );
}

export function TrialDrawer({
  open,
  jobId,
  itemId,
  client,
  onClose,
  onOpenReview,
  onRetry,
}: {
  open: boolean;
  jobId: string;
  itemId: string | null;
  client: ExecClient;
  onClose: () => void;
  onOpenReview?: (detail: EvalTrialDetailView) => void;
  onRetry?: (itemId: string) => void;
}) {
  const [attempt, setAttempt] = useState<number | undefined>(undefined);
  const reqKey = open && itemId ? `${jobId}:${itemId}:${attempt ?? "latest"}` : "";
  const [state, setState] = useState<{
    key: string;
    detail?: EvalTrialDetailView;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!reqKey || !itemId) return;
    const ctrl = new AbortController();
    const qs = attempt !== undefined ? `?attempt=${attempt}` : "";
    client
      .get<EvalTrialDetailView>(
        `jobs/${encodeURIComponent(jobId)}/trials/${encodeURIComponent(itemId)}${qs}`,
        ctrl.signal,
      )
      .then(
        (res) => {
          if (!ctrl.signal.aborted) setState({ key: reqKey, detail: res });
        },
        (err) => {
          if (!ctrl.signal.aborted) setState({ key: reqKey, error: messageFor(err) });
        },
      );
    return () => ctrl.abort();
  }, [reqKey, jobId, itemId, attempt, client]);

  const current = state?.key === reqKey ? state : null;
  const detail = current?.detail ?? null;
  const error = current?.error ?? null;
  const loading = Boolean(reqKey && !current);

  const latestJ = detail?.judgments[0] ?? null;
  const canRetry = detail && ["failed", "timed_out"].includes(detail.item.status);
  const canReview =
    detail &&
    detail.item.status === "succeeded" &&
    detail.selectedAttemptNo === detail.item.latestAttemptNo &&
    !!detail.observation;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={detail ? `试次证据 · ${detail.item.externalId}` : "试次证据"}
      description={detail ? detail.item.question.slice(0, 120) : undefined}
      placement="right"
      wide
      footer={
        <>
          <Button type="text" onClick={onClose}>
            关闭
          </Button>
          {!onOpenReview && !onRetry && detail && (
            <Button
              onClick={() => {
                onClose();
                window.location.hash = `#jobs/${encodeURIComponent(jobId)}/${encodeURIComponent(detail.item.itemId)}`;
              }}
            >
              在关联运行中处理
            </Button>
          )}
          {onRetry && canRetry && detail && (
            <Button onClick={() => onRetry(detail.item.itemId)}>
              <RefreshCw size={15} aria-hidden="true" />
              重试该试次
            </Button>
          )}
          {onOpenReview && canReview && detail && (
            <Button type="primary" onClick={() => onOpenReview(detail)}>
              <UserCheck size={15} aria-hidden="true" />
              {latestJ?.needsHumanReview ? "去人工复核" : "人工复核"}
            </Button>
          )}
        </>
      }
    >
      {error && <div className="exec-banner danger">{error}</div>}
      {loading && !detail ? (
        <p className="exec-sub">正在加载试次执行证据…</p>
      ) : detail ? (
        <>
          {detail.attempts.length > 1 && (
            <div
              className="exec-banner info"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <span>共执行 {detail.attempts.length} 次尝试，可切换核对历史重试记录。</span>
              <div style={{ display: "inline-flex", gap: 6 }}>
                {detail.attempts.map((a) => (
                  <button
                    key={a.attemptNo}
                    type="button"
                    className="eval-tag"
                    data-tone={detail.selectedAttemptNo === a.attemptNo ? "A" : undefined}
                    onClick={() => setAttempt(a.attemptNo)}
                  >
                    Attempt #{a.attemptNo} ({trialStatusMeta(a.status).label})
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="exec-section">
            <h3>
              执行摘要
              <MethodChip method={detail.item.method} />
            </h3>
            <div className="exec-meta-row">
              <span className="eval-tag" data-tone={trialStatusMeta(detail.item.status).tone}>
                执行状态：{trialStatusMeta(detail.item.status).label}
              </span>
              <span className="eval-tag">耗时：{formatLatency(detail.item.latencyMs)}</span>
              <span className="eval-tag">Tokens：{detail.item.totalTokens.toLocaleString()}</span>
              <span className="eval-tag">
                费用：
                {formatCost(
                  detail.item.execCostMicrousd +
                    detail.item.retryCostMicrousd +
                    detail.item.judgeCostMicrousd,
                  detail.item.costUnknown,
                )}
              </span>
              {latestJ && (
                <span className="eval-tag" data-tone={verdictMeta(latestJ.verdict).tone}>
                  判定：{verdictMeta(latestJ.verdict).label}
                  {latestJ.score !== null ? ` (${latestJ.score}分)` : ""}
                </span>
              )}
            </div>
          </div>

          <TrialMaterials trial={detail} />
          <div className="exec-section">
            <h3>观察产出</h3>
            <ObservationPanel detail={detail} />
          </div>

          {detail.timeline.length > 0 && (
            <div className="exec-section">
              <h3>执行轨迹（{detail.timeline.length} 步）</h3>
              <ul className="exec-timeline">
                {detail.timeline.map((step, i) => (
                  <li key={i}>
                    <details>
                      <summary>
                        <span className="exec-timeline-step">{String(step.step ?? i + 1)}</span>
                        <strong>{String(step.type ?? "步骤")}</strong>
                        <span>{String(step.summary ?? "")}</span>
                      </summary>
                      {Boolean(step.detail) && (
                        <div className="exec-timeline-detail">{String(step.detail)}</div>
                      )}
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {detail.judgments.length > 0 && (
            <div className="exec-section">
              <h3>判分结论与修订历史（{detail.judgments.length} 条）</h3>
              {detail.judgments.map((jg) => (
                <div key={jg.judgmentId} className="exec-obs-card" style={{ marginBottom: 10 }}>
                  <div className="exec-meta-row">
                    <strong>#{jg.judgmentNo}</strong>
                    <span className="eval-tag">{judgmentSourceLabel(jg.source)}</span>
                    {jg.judgeModel && <span className="eval-tag">{jg.judgeModel}</span>}
                    <span className="eval-tag" data-tone={verdictMeta(jg.verdict).tone}>
                      {verdictMeta(jg.verdict).label}
                      {jg.score !== null ? ` · ${jg.score}` : ""}
                    </span>
                    {jg.confidence !== null && (
                      <span className="eval-tag">置信度 {(jg.confidence * 100).toFixed(0)}%</span>
                    )}
                    {jg.needsHumanReview && (
                      <span className="eval-tag" data-tone="B">
                        待人工复核 ({jg.reviewReason})
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13.5, lineHeight: 1.55 }}>{jg.rationale || "—"}</div>
                  <JudgmentDimensionBreakdown judgment={jg} standard={detail.standardDefinition} />
                  {Object.keys(jg.gates).length + Object.keys(jg.checks).length > 0 && (
                    <div className="exec-meta-row">
                      {Object.entries({ ...jg.checks, ...jg.gates }).map(([k, v]) => (
                        <span
                          key={k}
                          className="eval-tag"
                          data-tone={v === "pass" ? "A" : v === "fail" ? "D" : "B"}
                        >
                          {gateLabel(k)} ·{" "}
                          {{ pass: "通过", fail: "未通过", unknown: "待核验", skip: "不适用" }[v]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="exec-section">
            <h3>结构化 JSON 原始证据</h3>
            <UiCodeBlock
              title="Observation & Gold Snapshot"
              language="json"
              defaultWrap
              highlightJson
              code={JSON.stringify(
                {
                  environment_manifest: detail.environmentManifest,
                  observation: detail.observation,
                  gold_expected: detail.goldExpected,
                  ...(latestJ &&
                  (Object.keys(latestJ.ratings ?? {}).length > 0 ||
                    Object.keys(latestJ.parts ?? {}).length > 0)
                    ? {
                        latest_judgment_breakdown: {
                          ratings: latestJ.ratings,
                          parts: latestJ.parts,
                        },
                      }
                    : {}),
                },
                null,
                2,
              )}
            />
          </div>
        </>
      ) : null}
    </Modal>
  );
}

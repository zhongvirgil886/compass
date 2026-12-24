"use client";
import { useEffect, useState } from "react";
import { Button } from "antd";
import { Modal } from "./evalops-modal";
import type { EvalComparePairDetailView } from "@/contracts/evalops-execution";
import { messageFor, type ExecClient } from "./client";
import { formatLatency, formatSignedLatency, gsbMeta, MethodChip } from "./exec-format";

export function PairDrawer({
  open,
  jobId,
  pairKey,
  client,
  onClose,
  onInspectTrial,
}: {
  open: boolean;
  jobId: string;
  pairKey: string | null;
  client: ExecClient;
  onClose: () => void;
  onInspectTrial: (itemId: string) => void;
}) {
  const reqKey = open && pairKey ? `${jobId}:${pairKey}` : "";
  const [state, setState] = useState<{
    key: string;
    data?: EvalComparePairDetailView;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!reqKey || !pairKey) return;
    const ctrl = new AbortController();
    client
      .get<EvalComparePairDetailView>(
        `jobs/${encodeURIComponent(jobId)}/pairs/${encodeURIComponent(pairKey)}`,
        ctrl.signal,
      )
      .then(
        (res) => {
          if (!ctrl.signal.aborted) setState({ key: reqKey, data: res });
        },
        (err) => {
          if (!ctrl.signal.aborted) setState({ key: reqKey, error: messageFor(err) });
        },
      );
    return () => ctrl.abort();
  }, [reqKey, jobId, pairKey, client]);

  const current = state?.key === reqKey ? state : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;
  const loading = Boolean(reqKey && !current);

  const gsb = data ? gsbMeta(data.pair.gsb) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={data ? `A / B 样本对照 · ${data.pair.externalId}` : "A / B 样本对照"}
      description={data ? data.pair.question.slice(0, 120) : undefined}
      placement="right"
      wide
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      {error && <div className="exec-banner danger">{error}</div>}
      {loading && !data ? (
        <p className="exec-sub">正在加载 A / B 双侧执行轨迹…</p>
      ) : data && gsb ? (
        <>
          <div className="exec-meta-row" style={{ marginBottom: 12 }}>
            <MethodChip method={data.pair.method} />
            <span className="eval-tag" data-tone={gsb.tone}>
              {gsb.label}
            </span>
            {data.pair.scoreDiff !== null && (
              <span className="eval-tag">
                分差：{data.pair.scoreDiff > 0 ? `+${data.pair.scoreDiff}` : data.pair.scoreDiff}
              </span>
            )}
            <span className="eval-tag">时延差：{formatSignedLatency(data.pair.latencyDiffMs)}</span>
          </div>

          <div className="exec-banner info">
            <strong>首个分歧点 · {data.divergenceSummary.stage}：</strong>
            {data.divergenceSummary.detail}
          </div>

          <div className="exec-ab-grid">
            {(
              [
                ["基线 A", data.detailA],
                ["候选 B", data.detailB],
              ] as const
            ).map(([label, det]) => {
              const jg = det.judgments[0];
              const obs = det.observation ?? {};
              return (
                <div key={label} className="exec-ab-col">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <strong>{label}</strong>
                    <button
                      type="button"
                      className="exec-link-btn"
                      onClick={() => onInspectTrial(det.item.itemId)}
                    >
                      完整证据
                    </button>
                  </div>
                  <div className="exec-meta-row">
                    <span
                      className="eval-tag"
                      data-tone={
                        jg?.verdict === "passed" ? "A" : jg?.verdict === "failed" ? "D" : "B"
                      }
                    >
                      {jg?.verdict ?? det.item.status}
                      {jg?.score !== null && jg?.score !== undefined ? ` · ${jg.score}` : ""}
                    </span>
                    <span className="eval-tag">{formatLatency(det.item.latencyMs)}</span>
                    <span className="eval-tag">{det.item.totalTokens} tok</span>
                  </div>
                  {jg?.rationale && <div className="exec-sub">{jg.rationale}</div>}
                  <div
                    style={{
                      background: "var(--surface-subtle)",
                      borderRadius: "var(--radius-control)",
                      padding: 10,
                      fontSize: 13,
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {String(
                      obs.answer_text ?? JSON.stringify(obs.final ?? obs.items ?? obs, null, 2),
                    ).slice(0, 700)}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : null}
    </Modal>
  );
}

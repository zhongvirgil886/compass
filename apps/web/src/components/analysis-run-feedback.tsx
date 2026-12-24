"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Flag, ThumbsUp } from "lucide-react";
import { useDocumentSession } from "@/components/shell/session-boundary";
import { AppLink } from "@/components/shell/app-link";
import type { AnalysisRunFeedbackView, FeedbackReasonCode } from "@/contracts/evalops-evolution";
import "./analysis-run-feedback.css";

const REASON_OPTIONS: Array<{ value: FeedbackReasonCode; label: string }> = [
  { value: "inaccurate_number", label: "数据或数值不准" },
  { value: "metric_mismatch", label: "指标口径偏差" },
  { value: "overclaim_reasoning", label: "归因或推理越界" },
  { value: "delivery_gap", label: "回答不完整或未达预期" },
  { value: "other", label: "其他问题" },
];

export function AnalysisRunFeedback({
  runId,
  scope,
  evalOpsHref,
}: {
  runId: string;
  scope: { tenantId: string; workspaceId: string };
  evalOpsHref: string;
}) {
  const session = useDocumentSession();
  const [feedback, setFeedback] = useState<AnalysisRunFeedbackView | null>(null);
  const [showIssueForm, setShowIssueForm] = useState(false);
  const [reasonCode, setReasonCode] = useState<FeedbackReasonCode>("inaccurate_number");
  const [expectedBehavior, setExpectedBehavior] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);
  const helpfulBtnRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const reasonSelectId = useId();
  const expectedId = useId();
  const resolvedEvalOpsHref =
    session.payload.session.navigation.find((p) => p.id === "evalops")?.href ?? evalOpsHref;

  const endpoint = `analysis/runs/${encodeURIComponent(runId)}/feedback?${new URLSearchParams({
    tenantId: scope.tenantId,
    workspaceId: scope.workspaceId,
  })}`;

  useEffect(() => {
    const controller = new AbortController();
    session
      .request<{ feedback: AnalysisRunFeedbackView | null }>(endpoint, "GET", undefined, {
        signal: controller.signal,
        retainOnNotFound: true,
        retainOnForbidden: true,
      })
      .then((res) => {
        if (!controller.signal.aborted && res.feedback) {
          setFeedback(res.feedback);
          if (res.feedback.reasonCode) setReasonCode(res.feedback.reasonCode);
          if (res.feedback.expectedBehavior) setExpectedBehavior(res.feedback.expectedBehavior);
        }
      })
      .catch(() => {
        // Non-blocking feedback lookup
      });
    return () => controller.abort();
  }, [endpoint, session]);

  async function submit(attitude: "helpful" | "issue") {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await session.request<{ feedback: AnalysisRunFeedbackView }>(
        endpoint,
        "POST",
        {
          attitude,
          reasonCode: attitude === "issue" ? reasonCode : null,
          expectedBehavior: attitude === "issue" ? expectedBehavior.trim() : "",
        },
        { retainOnNotFound: true, retainOnForbidden: true },
      );
      setFeedback(res.feedback);
      setShowIssueForm(false);
      setJustSubmitted(true);
      if (attitude === "helpful") helpfulBtnRef.current?.focus();
      else triggerRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交反馈失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="analysis-run-feedback" role="region" aria-label="回答结果反馈">
      <div className="analysis-run-feedback-actions">
        <button
          ref={helpfulBtnRef}
          type="button"
          className={`secondary analysis-feedback-btn${feedback?.attitude === "helpful" ? " is-active" : ""}`}
          disabled={busy}
          aria-pressed={feedback?.attitude === "helpful"}
          onClick={() => void submit("helpful")}
        >
          <ThumbsUp size={14} aria-hidden="true" />
          {feedback?.attitude === "helpful" ? "已反馈" : "有帮助"}
        </button>
        <button
          ref={triggerRef}
          type="button"
          className={`secondary analysis-feedback-btn${feedback?.attitude === "issue" ? " is-active" : ""}`}
          disabled={busy}
          aria-expanded={showIssueForm}
          onClick={() => {
            setError(null);
            setShowIssueForm((v) => !v);
          }}
        >
          <Flag size={14} aria-hidden="true" />
          {feedback?.attitude === "issue" ? "已反馈" : "反馈问题"}
        </button>
        {(justSubmitted || feedback) && (
          <span className="analysis-feedback-status" role="status">
            已收到反馈，感谢帮助改进。
            {feedback?.canViewBadcases && feedback.badcaseId && (
              <>
                {" "}
                <AppLink
                  href={`${resolvedEvalOpsHref}#evolution/badcases/${encodeURIComponent(feedback.badcaseId)}`}
                >
                  前往问题中心查看
                </AppLink>
              </>
            )}
          </span>
        )}
      </div>
      {error && !showIssueForm && (
        <p className="analysis-feedback-error" role="alert">
          {error}
        </p>
      )}

      {showIssueForm && (
        <form
          className="analysis-feedback-popover"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setShowIssueForm(false);
              triggerRef.current?.focus();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void submit("issue");
          }}
        >
          <div className="analysis-feedback-field">
            <label htmlFor={reasonSelectId}>问题类型</label>
            <select
              id={reasonSelectId}
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as FeedbackReasonCode)}
              disabled={busy}
            >
              {REASON_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="analysis-feedback-field">
            <label htmlFor={expectedId}>期望回答或补充说明（可选）</label>
            <textarea
              id={expectedId}
              rows={2}
              maxLength={4000}
              placeholder="例如：应区分华东与华南渠道拆解 GMV 环比，并引用订单事实表口径"
              value={expectedBehavior}
              onChange={(e) => setExpectedBehavior(e.target.value)}
              disabled={busy}
            />
          </div>
          {error && (
            <p className="analysis-feedback-error" role="alert">
              {error}
            </p>
          )}
          <div className="analysis-feedback-form-actions">
            <button type="submit" disabled={busy}>
              {busy ? "提交中…" : "提交问题反馈"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setShowIssueForm(false);
                triggerRef.current?.focus();
              }}
            >
              取消
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

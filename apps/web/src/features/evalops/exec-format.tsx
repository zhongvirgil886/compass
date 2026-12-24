"use client";
import { Compass, Database, MessageSquareText, Search } from "lucide-react";
import type {
  EvalCompareSide,
  EvalJobStatus,
  EvalRecommendation,
} from "@/contracts/evalops-execution";
import type { StandardMethod, Verdict } from "@/contracts/evalops-scoring";

export const METHOD_LABELS: Record<StandardMethod, string> = {
  route_intent: "意图路由",
  search_memory: "记忆召回",
  run_search: "检索分析",
  run_answer: "综合回答",
};

export function MethodChip({ method }: { method: StandardMethod }) {
  const Icon =
    method === "route_intent"
      ? Compass
      : method === "search_memory"
        ? Database
        : method === "run_search"
          ? Search
          : MessageSquareText;
  const color =
    method === "route_intent"
      ? "var(--slice-1)"
      : method === "search_memory"
        ? "var(--slice-0)"
        : method === "run_search"
          ? "var(--slice-2)"
          : "var(--slice-3)";
  return (
    <span className="exec-method-chip">
      <Icon size={14} style={{ color }} aria-hidden="true" />
      {METHOD_LABELS[method] ?? method}
    </span>
  );
}

export function jobStatusMeta(status: EvalJobStatus): { label: string; toneClass: string } {
  switch (status) {
    case "queued":
      return { label: "排队中", toneClass: "exec-tone-muted" };
    case "running":
    case "judging":
      return { label: "执行中", toneClass: "exec-tone-running" };
    case "review_required":
      return { label: "待人工复核", toneClass: "exec-tone-warning" };
    case "completed":
      return { label: "已完成", toneClass: "exec-tone-success" };
    case "partial_failed":
      return { label: "部分失败", toneClass: "exec-tone-danger" };
    case "cancelled":
      return { label: "已取消", toneClass: "exec-tone-muted" };
    case "failed":
      return { label: "已失败", toneClass: "exec-tone-danger" };
  }
}

export function recMeta(rec: EvalRecommendation | null): {
  label: string;
  tone?: "A" | "B" | "D";
} {
  if (rec === "PASS" || rec === "go") return { label: "PASS · 建议发布", tone: "A" };
  if (rec === "REVIEW" || rec === "hold") return { label: "REVIEW · 人工审阅", tone: "B" };
  if (rec === "BLOCK" || rec === "no_go") return { label: "BLOCK · 阻断发布", tone: "D" };
  if (rec === "INVALID") return { label: "INVALID · 结果无效", tone: "D" };
  return { label: "待判定" };
}

export function gsbMeta(gsb: EvalCompareSide): { label: string; tone?: "A" | "B" | "D" } {
  if (gsb === "better") return { label: "B 更优", tone: "A" };
  if (gsb === "worse") return { label: "B 退化", tone: "D" };
  if (gsb === "same") return { label: "持平" };
  return { label: "不可比", tone: "B" };
}

export function trialStatusMeta(status: string): {
  label: string;
  tone?: "A" | "B" | "D";
} {
  switch (status) {
    case "succeeded":
      return { label: "已完成", tone: "A" };
    case "failed":
      return { label: "执行失败", tone: "D" };
    case "timed_out":
      return { label: "已超时", tone: "D" };
    case "running":
      return { label: "运行中", tone: "B" };
    case "queued":
      return { label: "排队中" };
    case "pending":
      return { label: "待派发" };
    case "cancelled":
      return { label: "已取消" };
    default:
      return { label: status };
  }
}

export function verdictMeta(verdict: Verdict | string): { label: string; tone?: "A" | "B" | "D" } {
  if (verdict === "passed") return { label: "通过", tone: "A" };
  if (verdict === "failed") return { label: "未通过", tone: "D" };
  return { label: "未判定", tone: "B" };
}

export function triggerReasonLabel(reason: string): string {
  switch (reason) {
    case "auto_freeze":
      return "运行完成";
    case "human_review":
      return "人工复核修订";
    case "regrade":
      return "重评修订";
    case "manual_revision":
      return "人工手动修订";
    default:
      return reason;
  }
}

export function judgmentSourceLabel(source: string): string {
  switch (source) {
    case "rule":
      return "确定性规则";
    case "llm_judge":
      return "LLM Judge";
    case "human_review":
      return "人工复核";
    case "regrade":
      return "规则重评";
    default:
      return source;
  }
}

export function formatPct(val: number | null): string {
  if (val === null || Number.isNaN(val)) return "—";
  return `${(val * 100).toFixed(1)}%`;
}

export function formatCost(microusd: number, unknown: boolean): string {
  if (unknown) return "费用未知";
  const usd = microusd / 1_000_000;
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export function formatLatency(ms: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatSignedLatency(diffMs: number | null): string {
  if (diffMs === null) return "—";
  const sign = diffMs > 0 ? "+" : diffMs < 0 ? "-" : "";
  const abs = Math.abs(diffMs);
  return abs < 1000 ? `${sign}${abs} ms` : `${sign}${(abs / 1000).toFixed(1)} s`;
}

export function SegBar({
  segments,
  label,
}: {
  segments: Array<{ count: number; cls: string }>;
  label: string;
}) {
  const total = segments.reduce((a, s) => a + s.count, 0);
  if (!total) {
    return <div className="exec-seg-bar" role="img" aria-label={label} />;
  }
  return (
    <div className="exec-seg-bar" role="img" aria-label={label}>
      {segments
        .filter((s) => s.count > 0)
        .map((s, i) => (
          <i key={i} className={s.cls} style={{ width: `${(s.count / total) * 100}%` }} />
        ))}
    </div>
  );
}

export function DonutRing({
  centerTop,
  centerSub,
  slices,
  ariaLabel,
}: {
  centerTop: string;
  centerSub: string;
  slices: Array<{ label: string; count: number; color: string }>;
  ariaLabel: string;
}) {
  const total = slices.reduce((sum, s) => sum + s.count, 0);
  const r = 36;
  const c = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="exec-ring-wrap">
      <svg viewBox="0 0 92 92" role="img" aria-label={ariaLabel}>
        <circle cx="46" cy="46" r={r} fill="none" stroke="var(--border)" strokeWidth="9" />
        {total > 0 &&
          slices.map((s, i) => {
            if (s.count <= 0) return null;
            const len = (s.count / total) * c;
            const dashOffset = -offset;
            offset += len;
            return (
              <circle
                key={i}
                cx="46"
                cy="46"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth="9"
                strokeDasharray={`${len} ${c - len}`}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 46 46)"
              />
            );
          })}
        <text x="46" y="45" textAnchor="middle">
          {centerTop}
        </text>
        <text x="46" y="60" textAnchor="middle" className="ring-sub">
          {centerSub}
        </text>
      </svg>
      <div className="exec-ring-legend">
        {slices.map((s, i) => (
          <div className="exec-ring-row" key={i}>
            <i style={{ background: s.color }} />
            <span>{s.label}</span>
            <strong>{s.count}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

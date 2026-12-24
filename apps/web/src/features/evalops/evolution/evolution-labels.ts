import type {
  BadcaseEvaluability,
  BadcaseFailureType,
  BadcaseRootCauseCategory,
  BadcaseSeverity,
  BadcaseSourceKind,
  BadcaseStatus,
  EvolutionCandidateStatus,
  EvolutionDecision,
  EvolutionExperimentStage,
  EvolutionMethod,
  EvolutionTaskStatus,
} from "@/contracts/evalops-evolution";

export const EVOLUTION_COPY = {
  C01_TAB: "受控进化",
  C02_SUBTABS: {
    badcases: "问题中心",
    tasks: "进化任务",
  },
  C04_SYNC_IDLE: "同步异常问题",
  C04_SYNC_BUSY: "正在同步…",
  C05_PROMOTE_NOTICE:
    "新样本仅锁定写入目标评测集的 Validation 草稿分区，须在既有金标准抽屉完成复核并发布新版本后生效，绝不自动变更 Holdout 测试集。",
  C06_ASSET_LABEL: "目标优化资产（来自 PromptOps）",
  C06_READONLY_SUFFIX: "（只读不可优化）",
  C07_INCOMPATIBLE: (assetPath: string, methodLabel: string) =>
    `所选资产 ${assetPath} 不会被当前评测集方法 ${methodLabel} 消费，请更换兼容的评测集或调整目标资产。`,
  C08_RELEASE_ADMIN_ONLY:
    "仅平台管理员可执行 PromptOps 生产发布与回滚；当前可完成实验验证与审阅意见记录。",
  C09_RELEASE_TITLE: "确认发布到 PromptOps",
  C09_RELEASE_DESC: (candidateCode: string, assetPath: string) =>
    `将以候选 ${candidateCode} 仅覆盖 ${assetPath} 并生成新的 PromptOps 生产快照（不影响其他文件草稿，原版本保留并支持精准回滚），新发起的运行立即生效。`,
  C10_ROLLBACK_TITLE: "确认回滚目标资产",
  C10_ROLLBACK_DESC: (assetPath: string, prevFileVersion: number) =>
    `将 ${assetPath} 恢复至发布前版本 v${prevFileVersion} 并生成新的 PromptOps 恢复快照（不影响其他文件已发布的改动），新发起的运行立即生效。`,
} as const;

export const SOURCE_KIND_LABELS: Record<BadcaseSourceKind, string> = {
  prod_anomaly: "生产异常",
  user_feedback: "用户反馈",
  eval_failure: "评测失败",
  manual: "手工录入",
};

export const BADCASE_STATUS_LABELS: Record<BadcaseStatus, { label: string; tone: string }> = {
  new: { label: "新建", tone: "muted" },
  analyzing: { label: "诊断中", tone: "info" },
  pending_review: { label: "待复核", tone: "warn" },
  confirmed: { label: "已确认", tone: "ok" },
  rejected: { label: "已拒绝", tone: "muted" },
};

export const FAILURE_TYPE_LABELS: Record<BadcaseFailureType, string> = {
  intent: "意图理解",
  semantic: "指标语义",
  retrieval: "检索召回",
  sql: "SQL 执行",
  reasoning: "归因推理",
  tool: "工具调用",
  output: "交付输出",
};

export const ROOT_CAUSE_LABELS: Record<BadcaseRootCauseCategory, string> = {
  prompt: "Prompt 指令",
  skill: "Skill 方法",
  tool: "工具定义",
  semantic_data: "语义与数据",
  model: "模型能力",
  runtime: "运行时",
};

export const SEVERITY_LABELS: Record<BadcaseSeverity, { label: string; tone: string }> = {
  low: { label: "低", tone: "muted" },
  medium: { label: "中", tone: "info" },
  high: { label: "高", tone: "warn" },
  critical: { label: "严重", tone: "danger" },
};

export const EVALUABILITY_LABELS: Record<BadcaseEvaluability, string> = {
  unassessed: "待评估",
  evaluable: "已入验证集",
  diagnostic_only: "仅用于诊断",
};

export const TASK_STATUS_LABELS: Record<EvolutionTaskStatus, { label: string; tone: string }> = {
  created: { label: "已创建", tone: "muted" },
  generating: { label: "生成候选中", tone: "info" },
  evaluating: { label: "评测中", tone: "info" },
  candidate_selected: { label: "已选候选", tone: "ok" },
  human_review: { label: "待人工审阅", tone: "warn" },
  holdout_evaluating: { label: "终检中", tone: "info" },
  ready_for_release: { label: "待发布", tone: "ok" },
  released: { label: "已发布", tone: "ok" },
  failed: { label: "失败", tone: "danger" },
  rejected: { label: "已拒绝", tone: "muted" },
  cancelled: { label: "已取消", tone: "muted" },
  rolled_back: { label: "已回滚", tone: "warn" },
};

export const CANDIDATE_STATUS_LABELS: Record<
  EvolutionCandidateStatus,
  { label: string; tone: string }
> = {
  generated: { label: "已生成", tone: "info" },
  rejected_guardrail: { label: "护栏拦截", tone: "danger" },
  smoke_failed: { label: "初筛淘汰", tone: "muted" },
  incomplete_eval: { label: "评测未完", tone: "warn" },
  evaluated: { label: "已评测", tone: "info" },
  selected: { label: "已入选", tone: "ok" },
  released: { label: "已发布", tone: "ok" },
  rejected: { label: "已拒绝", tone: "muted" },
};

export const DECISION_LABELS: Record<EvolutionDecision, { label: string; tone: string }> = {
  READY_FOR_REVIEW: { label: "建议人工审阅", tone: "ok" },
  NEEDS_DECISION: { label: "待人工权衡", tone: "warn" },
  GATE_FAILED: { label: "门禁未通过", tone: "danger" },
  INVALID: { label: "结果无效", tone: "muted" },
};

export const STAGE_LABELS: Record<EvolutionExperimentStage, string> = {
  baseline_smoke: "基线 Smoke（Validation）",
  candidate_smoke: "候选 Smoke（Validation）",
  baseline_validation: "基线全量 Validation",
  candidate_validation: "候选全量 Validation",
  baseline_holdout: "基线 Holdout 终检（Test）",
  candidate_holdout: "候选 Holdout 终检（Test）",
};

export const EVO_METHOD_LABELS: Record<EvolutionMethod, string> = {
  run_answer: "综合回答",
  run_search: "检索分析",
};

export const RUBRIC_CRITERION_LABELS: Record<string, string> = {
  completion: "任务完成度",
  correctness: "内容正确性",
  completeness: "内容完整性",
  reasoning: "证据与推理质量",
  delivery: "表达与交付质量",
  accuracy: "检索准确性",
  sufficiency: "检索充分性",
  reliability: "执行可靠性",
  ranking: "混合排序质量",
  strategy: "搜索策略与效率",
};

export function formatPctDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined) return "—";
  const pct = (delta * 100).toFixed(1);
  return delta > 0 ? `+${pct}%` : `${pct}%`;
}

export function formatPctValue(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return `${(val * 100).toFixed(1)}%`;
}

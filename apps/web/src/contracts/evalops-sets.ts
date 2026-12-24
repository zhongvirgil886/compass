import type { SetInvocation } from "./evalops-output-schema";
export type { OutputSchema, SetInvocation } from "./evalops-output-schema";
export type Fields = Record<string, unknown>;
export type SetPlan = {
  min_cases: number;
  validation_ratio: number;
  test_ratio: number;
};

export const defaultSetPlan: SetPlan = {
  min_cases: 10,
  validation_ratio: 20,
  test_ratio: 80,
};

export function normalizeSetPlan(value: unknown): SetPlan {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const plan = value as Record<string, unknown>;
    const validation = Number(plan.validation_ratio);
    const test = Number(plan.test_ratio);
    const minimum = Number(plan.min_cases);
    if (
      Number.isInteger(validation) &&
      Number.isInteger(test) &&
      validation > 0 &&
      test > 0 &&
      validation + test === 100 &&
      Number.isInteger(minimum) &&
      minimum > 0
    ) {
      return { min_cases: minimum, validation_ratio: validation, test_ratio: test };
    }
    const oldValidation = Number(plan.validation);
    const oldTest = Number(plan.test);
    if (oldValidation > 0 && oldTest > 0) {
      return {
        min_cases: Math.max(1, Number(plan.target) || oldValidation + oldTest),
        validation_ratio: Math.round((oldValidation / (oldValidation + oldTest)) * 100),
        test_ratio: Math.round((oldTest / (oldValidation + oldTest)) * 100),
      };
    }
  }
  return defaultSetPlan;
}

export type SetMeta = {
  name: string;
  description: string;
  purposes: string[];
  split?: SetPlan;
  /** 旧版导入和历史命令字段，当前创建链路不再填写。 */
  sampling_goal?: string;
  tags?: string[];
};
export type SetSummary = Omit<SetMeta, "split"> & {
  setId: string;
  version: number;
  revision: number;
  status: "draft" | "frozen";
  createdAt: string;
  updatedAt: string;
  author: string;
  authorAvatarUrl?: string;
  count: number;
  confirmed: number;
  annotated: number;
  validation: number;
  test: number;
  difficulty: Record<string, number>;
  split: SetPlan;
  method: string;
  profile?: string;
  unavailable: number;
};
export type SetCandidate = {
  caseId: string;
  caseVersion: number;
  sourceKind: string;
  externalId: string;
  question: string;
  history: { role: string; text: string; turn_id?: string }[];
  familyId: string;
  features: Fields;
};
export type SetMember = SetCandidate & {
  // 单题详情省略其他样本的特征。
  features: Fields & { history_turns?: number | null };
  readiness?: import("./evalops-targets").Readiness;
  environment?: Fields;
  script?: Fields[];
  usage?: string[];
  memberId: string;
  stratum: string;
  partition: "validation" | "test" | "unassigned";
  exposure: string;
  answerType?: string;
  annotated: boolean;
  status: "pending" | "submitted" | "returned" | "confirmed";
  goldRevision: number;
  goldAnswer?: string;
  goldSource?: "proposal" | "revision";
  note: string;
};
export function historyTurns({
  sourceKind,
  history,
}: Pick<SetCandidate, "sourceKind" | "history">) {
  // 运行快照 v2 没有前文，兼容投影中的空数组表示未采集。
  if (sourceKind === "run" && !history.length) return null;
  return history.reduce((n, turn) => n + Number(turn.role === "user"), 0);
}
export function turnLabel(turns: number | null | undefined) {
  return turns == null ? "未采集" : turns + " 轮";
}
export function turnDistribution(rows: Pick<SetMember, "features">[]): [string, number][] {
  const counts = new Map<number | null, number>();
  for (const row of rows) {
    const turns = row.features.history_turns ?? null;
    counts.set(turns, (counts.get(turns) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
    .map(([n, count]) => [turnLabel(n), count]);
}
export const testDimensions = [
  "scenes",
  "difficulty",
  "risk",
  "domain",
  "memory_dependency",
  "environment",
  "history_turns",
] as const;
export type TestDistribution = {
  confirmed: number;
  pending: number;
  buckets: Record<(typeof testDimensions)[number], [string, number][]>;
};
export type SetDetail = SetSummary & {
  standard?: { standardId: string; version: number; name: string };
  testDistribution?: TestDistribution;
  members: SetMember[];
  versions: number[];
  plan: SetPlan;
  invocation: SetInvocation & Fields;
  gaps: string[];
};
export type GoldDraft = { payload: Fields; evidenceRefs: string[]; reason?: string };
export type MemberReview = {
  memberId: string;
  submitted: boolean;
  independent: string;
  canConfirm: boolean;
  readOnly: boolean;
  environment: Fields;
  script: Fields[];
  materials: { ref: string; text: string }[];
  proposal?: { proposalId: string; payload: Fields; evidenceRefs: string[]; checks: Fields[] };
  current?: GoldDraft;
  history: {
    action: string;
    actor: string;
    time: string;
    revision: number;
    note: string;
    payload?: Fields;
  }[];
  reason?: string;
  template: Fields;
};
export type SetResponse = {
  sets: SetSummary[];
  detail?: SetDetail;
  review?: MemberReview;
  candidates?: SetCandidate[];
};
export type SetCommand = {
  standardId?: string;
  standardVersion?: number;
  requestId: string;
  setId?: string;
  expectedRevision?: number;
  memberId?: string;
  version?: number;
  action:
    | "create"
    | "config"
    | "add"
    | "remove"
    | "annotate"
    | "replay"
    | "partition"
    | "save"
    | "submit"
    | "return"
    | "revise"
    | "confirm"
    | "preflight"
    | "publish"
    | "copy"
    | "next";
  meta?: SetMeta;
  method?: string;
  answerType?: "plain" | "evidence";
  stratum?: string;
  profile?: string;
  outputSchema?: Fields;
  history?: SetCandidate["history"];
  environment?: Fields;
  script?: Fields[];
  caseIds?: string[];
  labels?: Fields;
  note?: string;
  memberIds?: string[];
  partition?: SetMember["partition"];
  independent?: string;
  // confirm 可随请求提交填写或修改的内容，省略时确认当前金标准。
  draft?: GoldDraft;
  digest?: string;
  goldRevision?: number;
  proposalId?: string;
};
export type SetResult = {
  setId: string;
  revision: number;
  version: number;
  blockers?: string[];
  digest?: string;
};

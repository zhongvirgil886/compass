import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  query: vi.fn(),
  detail: vi.fn(),
  poll: vi.fn(),
  judge: vi.fn(),
  matches: vi.fn(),
  grade: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("../../src/server/platform/db", () => ({
  withTransaction: (_mode: string, work: (db: unknown) => unknown) => work({ query: h.query }),
}));
vi.mock("../../src/server/modules/evalops/standards/dependencies", () => ({
  matchesSnapshot: h.matches,
}));
vi.mock("../../src/contracts/evalops-policy", () => ({ requirements: () => ({ mode: "rule" }) }));
vi.mock("../../src/server/modules/evalops/execution/preflight", () => ({
  gradingEnvironment: () => ({}),
}));
vi.mock("../../src/server/modules/evalops/execution/queries", () => ({
  boundGoldVersionSql: "4 AS expected_schema_version",
}));
vi.mock("../../src/server/modules/evalops/execution/grading", () => ({
  gradeTrialObservation: h.grade,
}));
vi.mock("../../src/server/modules/evalops/execution/agent-client", () => ({
  createEvalAgentClient: () => ({ trialDetail: h.detail, pollTrials: h.poll, judge: h.judge }),
}));
import {
  reconcileJobOnce,
  runCoordinatorTick,
} from "../../src/server/modules/evalops/execution/coordinator";

const token = "2026-01-01 00:00:00.123456+00";
const job = {
  status: "running",
  created_by: "u",
  workspace_id: "w",
  tenant_id: "t",
  target_config: { judgeProviderId: "judge" },
};
const control = {
  cancel_requested: false,
  used_tokens: 1,
  max_tokens: 100,
  used_cost_microusd: 1,
  max_cost_microusd: 100,
};
const rows = (...records: unknown[]) => ({ rows: records, rowCount: records.length });
const sqls = (pattern: RegExp) => h.query.mock.calls.filter(([sql]) => pattern.test(sql));
const insert = /INSERT INTO web.evalops_judgment/;
const release = /grading_status = CASE WHEN \$4/;
const leaseChecks = (args: unknown[]) => {
  expect(args[0]).toMatch(/updated_at = \$3::timestamptz/);
  expect(args[0]).toMatch(/latest_attempt_no = \$2/);
  expect(args[0]).toMatch(/updated_at >= statement_timestamp\(\) - interval '150 seconds'/);
  expect(args[1]).toEqual(expect.arrayContaining([1, token]));
};

function prepare({
  count = 1,
  model = false,
  stale = false,
  inflight = false,
  cancelled = false,
} = {}) {
  let pending = count;
  h.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("ORDER BY created_at ASC")) return rows({ job_id: "A" }, { job_id: "B" });
    if (sql.includes("comparison_mode, target_config, budget_config")) return rows();
    if (sql.includes("created_by, status, target_config")) return rows(job);
    if (sql.includes("AS cnt")) return rows({ cnt: inflight ? "1" : "0" });
    if (sql.includes("SELECT cancel_reason FROM"))
      return rows({ cancel_reason: cancelled ? "budget_exceeded:token" : null });
    if (sql.includes("WITH picked AS"))
      return pending-- > 0
        ? rows({
            job_item_id: params[0] + "-" + pending,
            case_id: "c",
            claim_token: token,
            latest_attempt_no: 1,
            binding_snapshot: { standardDefinition: { scoring: {} } },
            judge_mode: model ? "llm_judge" : "rule",
            gold_expected: {},
            method: "run_answer",
          })
        : rows();
    if (sql.includes("SELECT job_item_id FROM web.evalops_job_item"))
      return stale && sql.includes("FOR UPDATE") ? rows() : rows({ job_item_id: params[0] });
    if (sql.includes("AS next_no")) return rows({ next_no: 1 });
    if (sql.includes("AS has_report")) return rows();
    return rows({});
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  h.matches.mockReturnValue(true);
  h.detail.mockResolvedValue({ latest_attempt_no: 1, observation: {} });
  h.poll.mockResolvedValue({ control, trials: [] });
  h.judge.mockResolvedValue({ total_tokens: 10 });
  h.grade.mockReturnValue({
    source: "rule",
    gates: {},
    ratings: {},
    gradingStatus: "completed",
    costMicrousd: 5,
    costUnknown: false,
  });
});
describe("grading claims", () => {
  it("claims one item immediately before grading, up to four per pass, without a model budget call for rules", async () => {
    prepare({ count: 7 });
    await reconcileJobOnce("A");
    const picks = sqls(/WITH picked AS/);
    expect(picks).toHaveLength(4);
    expect(sqls(/SELECT cancel_reason FROM/)).toHaveLength(4);
    for (const [sql] of sqls(/SELECT cancel_reason FROM/)) expect(sql).toContain("FOR UPDATE");
    for (const [sql] of picks) {
      expect(sql).toContain("LIMIT 1");
      expect(sql).toContain("AND NOT EXISTS");
      expect(sql).toContain("active.job_id = $1");
      expect(sql).toContain("updated_at::text AS claim_token");
    }
    expect(h.detail).toHaveBeenCalledTimes(4);
    expect(h.poll).not.toHaveBeenCalled();
    expect(h.judge).not.toHaveBeenCalled();
    expect(sqls(insert)).toHaveLength(4);
    for (const args of sqls(/SELECT job_item_id FROM web.evalops_job_item/)) leaseChecks(args);
    const calls = h.query.mock.calls;
    for (let i = 1; i < 4; i++)
      expect(calls.indexOf(picks[i])).toBeGreaterThan(calls.indexOf(sqls(insert)[i - 1]));
  });
  it("rejects a late response before writing a judgment or incrementing costs", async () => {
    prepare({ stale: true, model: true });
    await reconcileJobOnce("A");
    expect(h.judge).toHaveBeenCalledOnce();
    expect(sqls(insert)).toHaveLength(0);
    expect(sqls(/SET active_judgment_id/)).toHaveLength(0);
    for (const args of sqls(/SELECT job_item_id FROM web.evalops_job_item/)) leaseChecks(args);
  });
  it("fences both a detail retry and a snapshot mismatch with the original microsecond token", async () => {
    prepare();
    h.detail.mockRejectedValueOnce(new Error("timeout"));
    await reconcileJobOnce("A");
    prepare();
    h.matches.mockReturnValue(false);
    await reconcileJobOnce("A");
    const attempts = sqls(release);
    expect(attempts).toHaveLength(2);
    for (const args of attempts) leaseChecks(args);
    expect(attempts.map(([, params]) => params[3])).toEqual([null, "grading_snapshot_mismatch"]);
    expect(sqls(insert)).toHaveLength(0);
  });
  it("never overwrites a successful execution or a newer attempt on a stale poll", async () => {
    prepare({ inflight: true, count: 0 });
    h.poll.mockResolvedValue({
      control,
      trials: [{ status: "succeeded", trial_id: "x", latest_attempt_no: 1 }],
    });
    await reconcileJobOnce("A");
    const [[sql]] = sqls(/SET execution_status = \$1/);
    expect(sql).toContain("AND execution_status IN ('queued','running')");
    expect(sql).toContain("AND latest_attempt_no <= $2");
  });
  it("settles the billed judgment once and stops on a budget trip", async () => {
    prepare({ model: true, count: 5 });
    h.judge.mockResolvedValueOnce({
      total_tokens: 19,
      budget_tripped_reason: "budget_exceeded:cost",
    });
    await reconcileJobOnce("A");
    expect(h.judge).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ check_execution_budget: true }),
    );
    expect(sqls(insert)).toHaveLength(1);
    expect(sqls(/SET active_judgment_id/)[0][1].slice(2, 5)).toEqual([19, 5, false]);
    expect(sqls(/SET grading_status = 'failed'/)).toHaveLength(1);
    expect(sqls(/WITH picked AS/)).toHaveLength(1);
  });
  it("rechecks the agent budget between judges even when the previous call failed", async () => {
    prepare({ model: true, count: 4 });
    h.judge.mockRejectedValueOnce(new Error("failed after usage"));
    h.poll
      .mockResolvedValueOnce({ control })
      .mockResolvedValueOnce({ control: { ...control, used_tokens: 100 } });
    await reconcileJobOnce("A");
    expect(h.poll).toHaveBeenCalledTimes(2);
    expect(sqls(/SET active_judgment_id/)[0][1][4]).toBe(true);
    expect(h.judge).toHaveBeenCalledOnce();
    expect(sqls(release)[0][1][3]).toBe("budget_exceeded:token");
    expect(sqls(/SET grading_status = 'failed'/)).toHaveLength(1);
  });
  it("does not claim after cancellation and only settles waiting or expired grades", async () => {
    prepare({ cancelled: true });
    await reconcileJobOnce("A");
    expect(sqls(/WITH picked AS/)).toHaveLength(0);
    const [[sql]] = sqls(/SET grading_status = 'failed'/);
    expect(sql).toContain("grading_status = 'pending'");
    expect(sql).toContain("updated_at < statement_timestamp()");
    expect(h.judge).not.toHaveBeenCalled();
  });
  it("lets another job progress while a slow detail call is outstanding", async () => {
    prepare({ count: 2 });
    const gate = Promise.withResolvers<void>();
    h.detail.mockImplementationOnce(async () => {
      await gate.promise;
      return { latest_attempt_no: 1 };
    });
    const tick = runCoordinatorTick();
    try {
      await vi.waitFor(() => expect(h.detail).toHaveBeenCalledTimes(2));
    } finally {
      gate.resolve();
      await tick;
    }
    expect(sqls(insert)).toHaveLength(2);
  });
});

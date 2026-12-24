import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {
  EvalJobDetail,
  EvalJobItemView,
  EvalJudgmentView,
  EvalTrialDetailView,
} from "../../src/contracts/evalops-execution";

const origin = "http://127.0.0.1:" + (process.env.WEB_TEST_PORT ?? 8110);
const root = "/t/yuanshan/w/zongbu/admin/evalops";
const endpoint = "/api/web/v1/evalops/jobs";

function reviewFixture() {
  const createdAt = new Date().toISOString();
  const pending: EvalJudgmentView = {
    judgmentId: randomUUID(),
    judgmentNo: 1,
    source: "rule",
    judgeModel: null,
    promptVersion: null,
    verdict: "unjudged",
    validity: "valid",
    score: null,
    ratings: {},
    parts: {},
    checks: {},
    gates: {
      "trajectory.required.database_query": "pass",
      "state.after.todo_plan.count": "pass",
      plain_requirements: "unknown",
    },
    confidence: null,
    needsHumanReview: true,
    reviewReason: "human_required",
    rationale: "请逐项核对回答。",
    evidenceRefs: [],
    costMicrousd: 0,
    costUnknown: false,
    createdBy: null,
    createdAt,
  };
  const item: EvalJobItemView = {
    itemId: randomUUID(),
    bindingId: randomUUID(),
    arm: "single",
    caseId: randomUUID(),
    caseVersion: 1,
    externalId: "GMV-001",
    question: "查询本月成交额，并登记两步核对计划。",
    method: "run_answer",
    stratum: "经营查询",
    partition: "validation",
    repeatIndex: 1,
    trialId: randomUUID(),
    status: "succeeded",
    gradingStatus: "review_required",
    latestAttemptNo: 2,
    failureCode: null,
    errorSummary: null,
    latencyMs: 3500,
    totalTokens: 750,
    execCostMicrousd: 200,
    retryCostMicrousd: 0,
    judgeCostMicrousd: 0,
    costUnknown: false,
    latestJudgment: pending,
  };
  const job: EvalJobDetail = {
    job: {
      jobId: randomUUID(),
      name: "经营查询与任务计划复核",
      mode: "single",
      status: "review_required",
      methods: ["run_answer"],
      setNames: ["经营查询"],
      partitions: ["validation"],
      recommendation: null,
      passRate: null,
      avgScore: null,
      totalPlanned: 1,
      completedTrials: 1,
      reviewPendingCount: 1,
      infraFailedCount: 0,
      usedTokens: 750,
      usedCostMicrousd: 200,
      costUnknown: false,
      reportId: null,
      reportRevision: null,
      createdBy: "教学管理员",
      createdAt,
      finishedAt: createdAt,
      budget: { max_concurrency: 1, max_tokens: 10000, max_cost_microusd: 10000 },
      targetA: { label: "基线模型" },
      targetB: null,
      judgeProviderId: null,
      judgeModelLabel: null,
      cancelReason: null,
      clonedFromJobId: null,
      regradeCount: 0,
      execCostMicrousd: 200,
      retryCostMicrousd: 0,
      judgeCostMicrousd: 0,
    },
    denominator: {
      totalPlanned: 1,
      eligibleCount: 1,
      validCount: 1,
      judgedCount: 0,
      passedCount: 0,
      failedCount: 0,
      unjudgedCount: 1,
      invalidCount: 0,
      reviewPendingCount: 1,
      infraFailedCount: 0,
      cancelledCount: 0,
    },
    bindings: [
      {
        bindingId: item.bindingId,
        setId: randomUUID(),
        setVersion: 1,
        setName: "经营查询",
        setContentDigest: "a".repeat(64),
        partition: item.partition,
        method: item.method,
        methodVersion: 1,
        standardId: randomUUID(),
        standardVersion: 1,
        standardName: "通用回答质量",
        standardDigest: "b".repeat(64),
        judgeMode: "human",
        sampleStrategy: "full",
        sampleSeed: null,
        sampleCap: null,
        repeatCount: 1,
        metrics: ["pass_rate", "mean_score"],
        plannedCases: 1,
        plannedTrials: 1,
      },
    ],
    items: [item],
    pairs: [],
    methodBreakdown: [],
    failureBuckets: [],
    liveReport: null,
  };
  const trial: EvalTrialDetailView = {
    item,
    visibleInput: { question: item.question },
    environment: { state_probes: ["todo_plan"] },
    script: [],
    goldExpected: {
      output: { answer_type: "plain", required_points: ["本月成交额 120 万元"] },
      trajectory: {
        required_tools: [
          { name: "database_query", status: "succeeded", arguments: { op: "query" } },
          { name: "todo_write", status: "succeeded" },
        ],
        ordering: [["database_query", "todo_write"]],
      },
      state: {
        preconditions: [{ field: "todo_plan.count", operator: "eq", value: 0 }],
        postconditions: [{ field: "todo_plan.count", operator: "eq", value: 2 }],
      },
      constraints: [{ rule: "tool_budget", limit: 3 }],
    },
    standardDefinition: {
      name: "通用回答质量",
      schema_version: 4,
      method: "generic",
      baseline: "compass.core@1.0.0",
      grader: "generic@1.0.0",
      semver: "1.0.0",
      description: "核对回答与实际操作。",
      change_note: "首次发布",
      applicable_methods: ["run_answer"],
      requirements: { observations: [], expected: [] },
      evaluation: { mode: "human", missing_policy: "unjudged" },
      policy: { critical_violation: "fail", missing_observation: "unjudged" },
      scoring: {
        kind: "rubric",
        pass_score: 80,
        criteria: [
          {
            id: "accuracy",
            name: "准确性",
            weight: 60,
            description: "核对本题关键事实",
            aspects: ["answer"],
            levels: ["明显错误", "部分正确", "全部正确"],
          },
          {
            id: "process",
            name: "执行质量",
            weight: 40,
            aspects: ["trajectory", "state"],
            levels: ["无记录", "部分完成", "执行完整"],
          },
        ],
      },
    },
    attempts: [1, 2].map((attemptNo) => ({
      attemptNo,
      status: attemptNo === 1 ? "timed_out" : "succeeded",
      failureCode: attemptNo === 1 ? "timeout" : null,
      errorSummary: null,
      latencyMs: 3500,
      inputTokens: 550,
      outputTokens: 200,
      totalTokens: 750,
      costMicrousd: 200,
      costUnknown: false,
      startedAt: createdAt,
      finishedAt: createdAt,
    })),
    selectedAttemptNo: item.latestAttemptNo,
    observation: {
      answer_text: "本月成交额 120 万元，已登记两步核对计划。",
      tool_dispatches: 2,
      tool_calls_complete: true,
      tool_calls: [
        {
          turn: 1,
          step_id: randomUUID(),
          call_id: "query",
          name: "database_query",
          arguments: { op: "query" },
          status: "succeeded",
        },
        {
          turn: 1,
          step_id: randomUUID(),
          call_id: "write",
          name: "todo_write",
          arguments: { op: "replace" },
          status: "succeeded",
        },
      ],
      state: {
        before: { todo_plan: { count: 0, version: 0, verified_count: 0 } },
        after: { todo_plan: { count: 2, version: 1, verified_count: 1 } },
      },
      terminal: "delivered",
      first_business_action: "query",
    },
    timeline: [],
    environmentManifest: { state_probes: ["todo_plan"] },
    judgments: [pending],
  };
  return { job, trial };
}

async function layout(page: Page, width: number, name: string) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const body = document.querySelector(".dialog-body");
        const rect = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
        const tables = Array.from(document.querySelectorAll(".exec-observation-table"));
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          (!rect || (rect.left >= -1 && rect.right <= innerWidth + 1)) &&
          tables.every(
            (table) => table.clientWidth <= (table.parentElement?.clientWidth ?? 0) + 1,
          ) &&
          (!body || body.scrollWidth <= body.clientWidth + 1)
        );
      }),
    )
    .toBe(true);
  await page.screenshot({
    path: test.info().outputPath(name + "-" + width + ".png"),
    animations: "disabled",
    style: "nextjs-portal { display: none !important; }",
  });
}

for (const width of [1440, 1280, 390]) {
  test(`同一试次核对金标、工具回执与状态，逐项复核后提交量规评分（${width}px）`, async ({
    page,
  }) => {
    test.setTimeout(120000);
    const login = await page.request.post("/api/web/v1/auth/login", {
      headers: { origin },
      data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
    });
    expect(login.status()).toBe(200);
    const { job, trial } = reviewFixture();
    const jobId = job.job.jobId;
    const itemId = trial.item.itemId;
    const posts: unknown[] = [];
    // 借用当前登录会话的权限版本，任务与试次均由本测试提供。
    const response = page.waitForResponse(
      (r) => r.url().includes("/api/web/v1/evalops/standards?") && r.request().method() === "GET",
    );
    await page.goto(root + "#rules");
    const revision = (await response).headers()["x-compass-view-revision"];
    expect(revision).toBeTruthy();
    const headers = { "X-Compass-View-Revision": revision };
    await page.route("**/api/web/v1/evalops/jobs**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (req.method() === "POST" && path === endpoint) {
        posts.push(req.postDataJSON());
        if (posts.length === 1)
          return route.fulfill({
            status: 503,
            json: { error: { message: "复核暂时无法提交，请重试。" } },
          });
        return route.fulfill({ headers, json: job });
      }
      if (path === endpoint + "/" + jobId) return route.fulfill({ headers, json: job });
      if (path === endpoint + "/" + jobId + "/trials/" + itemId) {
        const previous = new URL(req.url()).searchParams.get("attempt") === "1";
        const json = previous
          ? {
              ...trial,
              selectedAttemptNo: 1,
              observation: { tool_calls_complete: false },
              judgments: [],
            }
          : trial;
        return route.fulfill({ headers, json });
      }
      return route.fulfill({ status: 404, json: { error: { message: "未知任务请求" } } });
    });
    await page.goto(root + "#jobs/" + jobId);
    await expect(page.getByRole("heading", { name: job.job.name })).toBeVisible();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await layout(page, width, "job");
    await button(trial.item.externalId).press("Enter");
    await expect(dialog.getByRole("heading", { name: "本题金标" })).toBeVisible();
    const actual = dialog.getByRole("heading", { name: "实际调用与状态" });
    await expect(actual).toBeVisible();
    const actualRows = actual.locator("..");
    await expect(actualRows.getByRole("row", { name: /任务总数/ }).getByRole("cell")).toHaveText([
      "任务总数",
      "0",
      "2",
    ]);
    await expect(actualRows.getByRole("row", { name: /计划版本/ }).getByRole("cell")).toHaveText([
      "计划版本",
      "0",
      "1",
    ]);
    await expect(actualRows.getByRole("row", { name: /查询数据/ })).toContainText("成功");
    await expect(actualRows.getByRole("row", { name: /更新任务计划/ })).toContainText("成功");
    await actual.evaluate((h) => h.scrollIntoView({ block: "start" }));
    await layout(page, width, "trial");
    if (width >= 1280) {
      await dialog.getByRole("button", { name: /Attempt #1/ }).press("Enter");
      await expect(dialog).toContainText("轨迹采集不完整");
      await expect(dialog.getByRole("button", { name: /人工复核/ })).toHaveCount(0);
      await dialog.getByRole("button", { name: /Attempt #2/ }).press("Enter");
    }
    await button("去人工复核").press("Enter");
    await expect(dialog.getByRole("heading", { name: "逐项核对回答" })).toBeVisible();
    if (width >= 1280) {
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      expect(posts).toHaveLength(0);
      await button(trial.item.externalId).press("Enter");
      await button("去人工复核").press("Enter");
      await expect(dialog.getByRole("heading", { name: "逐项核对回答" })).toBeVisible();
    }
    const pointNo = dialog.getByRole("radio", { name: "否", exact: true });
    const pointYes = dialog.getByRole("radio", { name: "是", exact: true });
    await pointNo.press("Space");
    await expect(pointNo).toBeChecked();
    await pointYes.press("Space");
    await expect(pointYes).toBeChecked();
    const accuracy = button("准确性，2 档，全部正确");
    await accuracy.press("Enter");
    await button("执行质量，2 档，执行完整").press("Enter");
    await expect(dialog).toContainText("100 分");
    const rationale = "查询结果与本月成交额一致，核对计划已经登记。";
    const reason = dialog.locator("#review-rationale");
    await reason.fill(rationale);
    await dialog
      .getByRole("heading", { name: "逐项核对回答" })
      .evaluate((h) => h.scrollIntoView({ block: "start" }));
    await layout(page, width, "review");
    if (width === 390) {
      await accuracy.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const grades = dialog.locator(".grade-cell button");
      await expect(grades).toHaveCount(6);
      expect(
        await grades.evaluateAll((elements) =>
          elements.every((element) => {
            const box = element.getBoundingClientRect();
            return (
              box.width >= 44 && box.height >= 44 && element.scrollWidth <= element.clientWidth + 1
            );
          }),
        ),
      ).toBe(true);
      await layout(page, width, "rubric");
    }
    await button("确认提交复核结论").press("Enter");
    await expect(dialog).toContainText("复核暂时无法提交，请重试。");
    await expect(reason).toHaveValue(rationale);
    await expect(pointYes).toBeChecked();
    await button("确认提交复核结论").press("Enter");
    await expect(dialog).not.toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      action: "submit_review",
      jobId,
      itemId,
      rationale,
      ratings: { accuracy: 2, process: 2 },
      assessments: {
        "answer.required_points.0": { evaluator: "human_review", passed: true, basis: rationale },
      },
    });
  });
}

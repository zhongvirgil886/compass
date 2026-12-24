import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type {
  EvalExecutionOptions,
  EvalJobDetail,
  EvalReportDetail,
} from "../../src/contracts/evalops-execution";
// Use an isolated local copy after the course rebuild. Each test starts a real run.
const experiments = [
  ["JEV 意图分流", "route_intent", "C001", 1],
  ["Memory Search", "search_memory", "C021", 3],
  ["Agentic Search", "run_search", "C037", 1],
  ["端到端回答", "run_answer", "C046", 1],
] as const;
for (const [setName, method, caseCode, k] of experiments) {
  test("单集实验 · " + setName + " · 真实运行与报告修订（1440px）", async ({ page, baseURL }) => {
    test.skip(process.env.WEB_TEST_EVALOPS_LIVE !== "true", "需要显式启用真实评测");
    test.setTimeout(300000);
    page.setDefaultTimeout(25000);
    expect(process.env.WEB_TEST_EXTERNAL_SERVER).not.toBe("true");
    expect(new URL(process.env.AGENT_API_URL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
    const origin = baseURL!;
    const api = "/api/web/v1/evalops";
    const login = await page.request.post("/api/web/v1/auth/login", {
      headers: { origin },
      data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
    });
    expect(login.status()).toBe(200);

    const database = new URL(process.env.WEB_TEST_DATABASE_URL!);
    expect(database.hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(database.pathname).toMatch(/^\/compass_web_test_[a-z0-9_]+$/);
    const { tenantId, workspaceId } = JSON.parse(
      readFileSync(process.env.COMPASS_EVALOPS_MATERIALS!, "utf8"),
    );
    const params = { tenantId, workspaceId };
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const capture = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: test.info().outputPath(name + ".png"),
        animations: "disabled",
        style: "nextjs-portal{display:none!important}",
      });
    };
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/t/yuanshan/w/zongbu/admin/evalops#jobs");

    const optionsResponse = page.waitForResponse(
      (r) => new URL(r.url()).pathname === api + "/jobs/options",
    );
    await button("新建实验").click();
    const response = await optionsResponse;
    expect(response.status()).toBe(200);
    const opts: EvalExecutionOptions = await response.json();
    expect(opts.sets).toHaveLength(4);
    expect(opts.standards).toHaveLength(4);
    const asset = opts.sets.find((o) => o.method === method)!;
    expect(asset.unavailableReason).toBeFalsy();
    expect(asset.cases).toHaveLength(asset.validation);
    expect(asset.cases?.every((c) => c.partition === "validation")).toBe(true);
    const dialog = page.getByRole("dialog");
    const radio = (name: RegExp) => dialog.getByRole("radio", { name }).press("Space");
    await radio(new RegExp(setName + " v"));
    const name = "课程验收 · " + setName + " · " + randomUUID().slice(0, 8);
    await dialog.getByLabel("实验名称").fill(name);
    await dialog.getByLabel("实验说明").fill("同一冻结版本的验证题与独立试次");
    await expect(button("启动评测")).toBeDisabled();
    await radio(/^测试集/);
    await expect(dialog.getByText("测试集仅允许全量执行")).toBeVisible();
    await radio(/^验证集/);
    if (method === "search_memory") {
      await radio(/指定 Top K/);
      await dialog.getByLabel("检索 Top K").fill("1");
      await radio(/重复执行/);
      await radio(/3 次/);
      await expect(dialog.getByRole("checkbox", { name: /Pass@K/ })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: /Pass\^K/ })).toBeChecked();
    }
    if (method === "run_search" || method === "run_answer") {
      for (const id of ["exec-model", "exec-judge"]) {
        const select = dialog.locator("#" + id);
        await select.press("Enter");
        await page
          .locator(".ant-select-dropdown:visible .ant-select-item-option")
          .filter({ hasText: process.env.WEB_TEST_EVAL_MODEL ?? "gpt-6.1-sol" })
          .first()
          .click({ timeout: 10000 });
        await expect(
          dialog.locator(".ant-select").filter({ has: page.locator("#" + id) }),
        ).toContainText(process.env.WEB_TEST_EVAL_MODEL ?? "gpt-6.1-sol");
        await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
      }
    }
    await radio(/指定题号/);
    await dialog.getByRole("checkbox", { name: caseCode, exact: true }).press("Space");
    await capture("create");
    let csrf = "";
    const command = async (action: string, label: string) => {
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === api + "/jobs" &&
          r.request().postDataJSON().action === action,
      );
      await button(label).press("Enter");
      const res = await response;
      csrf = res.request().headers()["x-csrf-token"];
      const data = await res.json();
      expect(res.status(), data.error?.message).toBe(200);
      return data;
    };

    const saved = await command("save_experiment", "保存实验");
    expect(saved.input.bindings).toHaveLength(1);
    expect(saved.input.bindings[0].repeatCount).toBe(k);
    for (const partition of ["validation", "test"] as const) {
      const { setId, setVersion, standardId, standardVersion } = saved.input.bindings[0];
      const check = await page.request.post(api + "/jobs", {
        params,
        headers: { origin, "X-CSRF-Token": csrf },
        data: {
          ...saved.input,
          action: "preflight",
          bindings: [
            {
              setId,
              setVersion,
              standardId,
              standardVersion,
              partition,
              sampleStrategy: "full",
              repeatCount: 1,
              metrics: ["pass_rate"],
            },
          ],
        },
      });
      expect(check.status()).toBe(200);
      const result = await check.json();
      expect(result.blockers).toEqual([]);
      expect(result.totalCases).toBe(asset[partition]);
      expect(result.totalTrials).toBe(asset[partition]);
    }
    await button(name).click();
    await expect(dialog.getByRole("checkbox", { name: caseCode, exact: true })).toBeChecked();
    const preflight = await command("preflight", "执行预检");
    expect(preflight.blockers).toEqual([]);
    expect(preflight.totalCases).toBe(1);
    expect(preflight.totalTrials).toBe(k);
    const created: EvalJobDetail = await command("create", "启动评测");
    expect(created.job.experimentId).toBe(saved.experimentId);
    expect(created.job.experimentRevision).toBe(saved.revision);
    expect(created.items).toHaveLength(k);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await capture("running");
    const reportButton = button("查看报告 rev.1");
    await expect(reportButton).toBeVisible({ timeout: 225000 });
    await capture("settled");
    const jobUrl = api + "/jobs/" + created.job.jobId;
    const detail: EvalJobDetail = await (await page.request.get(jobUrl, { params })).json();
    expect(detail.items.every((i) => i.method === method)).toBe(true);
    expect(detail.items.map((i) => [i.method, i.failureCode]).filter(([, code]) => code)).toEqual(
      [],
    );
    for (const item of detail.items) {
      expect(item.status).toBe("succeeded");
      expect(item.latestJudgment).not.toBeNull();
      if (item.method === "run_answer" || item.method === "run_search") {
        expect(item.latestJudgment?.source).toBe("llm_judge");
        expect(item.latestJudgment?.judgeModel).toBeTruthy();
        expect(Object.keys(item.latestJudgment!.ratings).length).toBeGreaterThan(0);
        expect(Object.keys(item.latestJudgment!.gates).length).toBeGreaterThan(0);
        expect(item.latestJudgment?.reviewReason).not.toBe("judge_failed");
        if (item.latestJudgment?.verdict === "unjudged") {
          expect(item.latestJudgment.needsHumanReview).toBe(true);
          expect(item.latestJudgment.reviewReason).toBeTruthy();
        }
      } else {
        expect(item.latestJudgment?.source).toBe("rule");
        expect(item.latestJudgment?.score, item.method).not.toBeNull();
        expect(item.latestJudgment?.verdict, item.method).not.toBe("unjudged");
      }
      await button(item.externalId)
        .nth(item.repeatIndex - 1)
        .press("Enter");
      await expect(dialog.getByRole("heading", { name: "本题金标" })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: /判分结论与修订历史/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
    }
    await reportButton.click();
    await expect(page.getByRole("heading", { name: "能力画像与分析快照" })).toBeVisible();
    await expect(page.locator(".exec-metric-col")).toHaveCount(5);
    await expect(page.locator(".exec-denom-list strong")).toHaveCount(6);
    await capture("report");
    await page.setViewportSize({ width: 1280, height: 960 });
    await capture("report-1280");
    for (const format of ["MD", "JSON"]) {
      const pending = page.waitForEvent("download");
      await button("导出 " + format).click();
      const download = await pending;
      expect(download.suggestedFilename()).toMatch(new RegExp("\\." + format + "$", "i"));
      expect(await download.failure()).toBeNull();
    }
    expect(detail.job.reportId).toBeTruthy();
    const read = async (revision: number): Promise<EvalReportDetail> => {
      const response = await page.request.get(api + "/reports/" + detail.job.reportId, {
        params: { ...params, revision },
      });
      expect(response.status()).toBe(200);
      return response.json();
    };
    const original = (await read(1)).selectedRevision;
    expect(original.snapshot.analysis).toMatchObject({ trialCount: k, caseCount: 1 });
    expect(original.snapshot.manifest.bindings).toHaveLength(1);
    expect(original.snapshot.manifest.bindings[0]).toMatchObject({ setName, repeatCount: k });
    expect(original.snapshot.denominator.infraFailedCount).toBe(0);
    if (k === 1) {
      expect(original.snapshot.passAtK).toBeNull();
      expect(original.snapshot.passPowK).toBeNull();
    } else {
      const passed = detail.items.filter((i) => i.latestJudgment?.verdict === "passed").length;
      expect(original.snapshot.passAtK).toBe(Number(passed > 0));
      expect(original.snapshot.passPowK).toBe(Number(passed === k));
    }
    await button("新增修订").click();
    await dialog.getByLabel("修订结论与评审说明").fill("桌面 E2E 核对修订留存");
    await button("确认固化新修订版").click();
    await expect(page.getByText("rev.2", { exact: true })).toBeVisible();
    expect((await read(1)).selectedRevision).toEqual(original);
    expect((await read(2)).selectedRevision.revisionNo).toBe(2);
    expect(errors).toEqual([]);
  });
}

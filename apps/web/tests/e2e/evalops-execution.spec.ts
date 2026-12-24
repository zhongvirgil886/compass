import { readFileSync } from "node:fs";
import type { StandardV4 } from "../../src/contracts/evalops-policy";
import { expect, test, type Page } from "@playwright/test";

async function checkList(
  page: Page,
  resource: "jobs" | "reports" | "jobs/experiments",
  open: () => Promise<unknown>,
  decision: string | null = null,
) {
  const pending = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      url.pathname === `/api/web/v1/evalops/${resource}` &&
      url.searchParams.get("recommendation") === decision
    );
  });
  await open();
  const response = await pending;
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const { items } = await response.json();
  expect(Array.isArray(items)).toBe(true);
  if (decision) {
    for (const item of items) expect(item.recommendation).toBe(decision);
  }
  await expect(page.locator(".exec-toolbar")).toHaveCSS("display", "flex");
  if (items.length) {
    await expect(page.locator(".exec-table tbody tr")).toHaveCount(items.length);
  } else {
    await expect(page.locator(".exec-empty")).toBeVisible();
  }
}

test("评测运行和分析报告列表加载，四态筛选后恢复全部结论（1440px）", async ({ page, baseURL }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin: baseURL ?? "http://127.0.0.1:8110" },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);

  await checkList(page, "jobs/experiments", () =>
    page.goto("/t/yuanshan/w/zongbu/admin/evalops#jobs"),
  );
  await checkList(page, "jobs", () =>
    page
      .getByRole("navigation", { name: "评测运行视图" })
      .getByRole("link", { name: "运行记录" })
      .click(),
  );
  await checkList(page, "reports", () => page.getByRole("link", { name: "分析报告" }).click());
  const filter = page.locator(".ant-select").filter({
    has: page.getByRole("combobox", { name: "筛选发布结论" }),
  });
  for (const decision of ["PASS", "REVIEW", "BLOCK", "INVALID"]) {
    await filter.click();
    const option = page.locator(".ant-select-item-option").filter({ hasText: decision });
    await checkList(page, "reports", () => option.click(), decision);
    await expect(filter).toContainText(decision);
  }
  await filter.hover();
  await checkList(page, "reports", () => filter.locator(".ant-select-clear").click());
  await expect(filter).toContainText("全部结论");
});

test("单集实验切换目标，修改预检参数和提交失败后保留输入（1280px）", async ({ page, baseURL }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1280, height: 960 });
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin: baseURL! },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const root = "/t/yuanshan/w/zongbu/admin/evalops#jobs";
  const opening = page.waitForResponse((r) =>
    new URL(r.url()).pathname.endsWith("/jobs/experiments"),
  );
  await page.goto(root);
  const rev = (await opening).headers()["x-compass-view-revision"];
  expect(rev).toBeTruthy();
  const headers = { "X-Compass-View-Revision": rev };
  const names = ["JEV 意图分流", "Memory Search", "Agentic Search", "端到端回答", "未冻结资产"];
  const methods = ["route_intent", "search_memory", "run_search", "run_answer", "run_answer"];
  const standards = methods.map((method, i) => ({
    method,
    standardId: "standard" + i,
    version: 2,
    name: names[i],
    judgeMode: i < 2 ? "rule" : "llm_judge",
  }));
  const sets = methods.map((method, i) => ({
    method,
    methodVersion: 1,
    setId: "set" + i,
    name: names[i],
    version: 1,
    validation: [93, 33, 21, 33, 0][i],
    test: [60, 20, 12, 20, 0][i],
    defaultStandard: { standardId: standards[i].standardId, version: 2 },
    unavailableReason: i === 4 ? "编辑中，请完成金标准确认并发布。" : undefined,
    cases: [1, 2, 3].map((n) => ({
      caseId: "id" + i + "-" + n,
      externalId: "样本 " + n,
      partition: "validation",
    })),
  }));
  // 真实登录、权限版本和实验列表。隔离模型调用，模拟并发冲突和运行接口故障。
  const optionsReady = Promise.withResolvers<void>();
  let optionsUnavailable = false;
  await page.route("**/evalops/jobs/options?*", async (route) => {
    await optionsReady.promise;
    if (optionsUnavailable)
      return route.fulfill({ headers, status: 503, json: { error: { message: "读取失败" } } });
    await route.fulfill({
      headers,
      json: {
        sets,
        standards,
        models: [
          {
            providerId: "test",
            kind: "llm",
            vendor: "教学",
            apiModel: "模型",
            chatVisible: true,
            hasPricing: true,
          },
        ],
        promptSnapshots: [],
      },
    });
  });
  const posts: Record<string, unknown>[] = [];
  await page.route("**/evalops/jobs?*", async (route) => {
    const data = route.request().postDataJSON();
    posts.push(data);
    if (data.action === "preflight")
      return route.fulfill({
        headers,
        json: {
          ok: true,
          totalCases: 1,
          totalTrials: 3,
          estimatedTokens: 4500,
          estimatedCostMicrousd: null,
          costUnknown: true,
          warnings: [],
          blockers: [],
        },
      });
    return route.fulfill({
      headers,
      status: data.action === "create" ? 503 : 409,
      json: { error: { message: "配置冲突，请核对。" } },
    });
  });
  const capture = async (file: string) => {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const body = document.querySelector(".ant-drawer-body");
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            body != null &&
            body.scrollWidth <= body.clientWidth + 1
          );
        }),
      )
      .toBe(true);
    await page.screenshot({
      path: test.info().outputPath(file + ".png"),
      style: "nextjs-portal{display:none!important}",
      animations: "disabled",
    });
  };
  const launch = page.getByRole("button", { name: "新建实验", exact: true });
  await launch.press("Enter");
  const modal = page.getByRole("dialog");
  await expect(modal.getByRole("status")).toContainText("正在读取评测集");
  const drawer = await modal.elementHandle();
  optionsReady.resolve();
  const button = (name: string) => modal.getByRole("button", { name, exact: true });
  const radio = (name: RegExp) => modal.getByRole("radio", { name });
  const name = modal.getByLabel("实验名称");
  await expect(name).toBeFocused();
  expect(await drawer.evaluate((node) => node.isConnected)).toBe(true);
  await name.fill("检索上限与重复执行");
  await expect(radio(/未冻结资产/)).toBeDisabled();
  await expect(modal.getByText("仅 JEV", { exact: true })).toBeVisible();
  await expect(modal.getByRole("checkbox", { name: /Pass@K/ })).toBeDisabled();
  await capture("single");
  await radio(/Agentic Search/).press("Space");
  await expect(modal.getByText("主执行模型", { exact: true })).toBeVisible();
  await expect(modal.getByText("裁判模型", { exact: true })).toBeVisible();
  await expect(radio(/仅 JEV/)).toHaveCount(0);
  await radio(/Memory Search/).press("Space");
  await expect(modal.locator(".exec-datasets input:checked")).toHaveCount(1);
  await expect(modal.getByLabel("主执行模型")).toHaveCount(0);
  await expect(modal.locator(".exec-protocol")).toContainText("Memory Search v2");
  await radio(/指定 Top K/).press("Space");
  await modal.getByLabel("检索 Top K", { exact: true }).fill("5");
  await radio(/分层限量/).press("Space");
  await modal.getByLabel("抽样上限").fill("2");
  await modal.getByLabel("抽样种子").fill("fixed");
  await radio(/重复执行/).press("Space");
  await radio(/3 次/).press("Space");
  await expect(modal.locator(".exec-plan")).toContainText("2 题 × 3 次 = 6 试次");
  await expect(modal.getByRole("checkbox", { name: /Pass\^K/ })).toBeChecked();
  await capture("repeat");
  await radio(/测试集/).press("Space");
  await expect(modal).toContainText("测试集仅允许全量执行");
  await expect(radio(/分层限量/)).toHaveCount(0);
  await radio(/验证集/).press("Space");
  await radio(/指定题号/).press("Space");
  await modal.getByRole("checkbox", { name: "样本 2" }).press("Space");
  await button("执行预检").click();
  await expect(modal).toContainText("预检通过");
  await expect(button("启动评测")).toBeEnabled();
  expect(posts[0]).toMatchObject({
    action: "preflight",
    mode: "single",
    bindings: [
      {
        setId: "set1",
        standardId: "standard1",
        standardVersion: 2,
        partition: "validation",
        sampleStrategy: "explicit_ids",
        explicitCaseIds: ["id1-2"],
        repeatCount: 3,
        metrics: ["pass_rate", "mean_score", "pass_at_k", "pass_pow_k"],
      },
    ],
    targetA: { memory_top_k: 5 },
    judgeProviderId: null,
  });
  expect(posts[0].targetA).not.toHaveProperty("provider_id");
  await radio(/2 次/).press("Space");
  await expect(button("启动评测")).toBeDisabled();
  await radio(/3 次/).press("Space");
  await expect(button("启动评测")).toBeDisabled();
  await expect(button("执行预检")).toBeEnabled();
  await button("执行预检").click();
  await expect(button("启动评测")).toBeEnabled();
  await button("启动评测").press("Enter");
  await expect(modal.getByRole("alert")).toBeVisible();
  await expect(name).toHaveValue("检索上限与重复执行");
  await button("启动评测").press("Enter");
  await expect.poll(() => posts.length).toBe(4);
  expect(posts[2].idempotencyKey).toBeTruthy();
  expect(posts[2].idempotencyKey).toBe(posts[3].idempotencyKey);
  await button("保存实验").click();
  await expect(modal.getByRole("alert")).toContainText("配置冲突");
  await expect(modal.getByRole("checkbox", { name: "样本 2" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(modal).not.toBeVisible();
  await expect(launch).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  optionsUnavailable = true;
  await launch.click();
  await expect(button("重试")).toBeVisible();
  const retryDrawer = await modal.elementHandle();
  optionsUnavailable = false;
  await button("重试").press("Enter");
  await expect(name).toBeFocused();
  expect(await retryDrawer.evaluate((node) => node.isConnected)).toBe(true);
  await expect(name).toHaveValue("");
  await capture("narrow");
  await button("取消").press("Enter");
  await expect(modal).not.toBeVisible();
});

test("发布预检按场景和裁判过滤标准，变更版本需重新预检（1440px）", async ({ page, baseURL }) => {
  test.setTimeout(120000);
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin: baseURL! },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const root = "/t/yuanshan/w/zongbu/admin/evalops";
  const opening = page.waitForResponse((r) =>
    new URL(r.url()).pathname.endsWith("/jobs/experiments"),
  );
  await page.goto(root + "#jobs");
  const headers = {
    "X-Compass-View-Revision": (await opening).headers()["x-compass-view-revision"],
  };
  const { templates } = JSON.parse(
    readFileSync(new URL("../fixtures/evalops-current.json", import.meta.url), "utf8"),
  ) as { templates: StandardV4[] };
  const method = "run_search";
  const template = templates.find((d) => d.applicable_methods.includes(method))!;
  const standardId = "search";
  const setId = "search-set";
  const name = "搜索过程量规";
  const versioned = (version: number) => ({
    standardId,
    version,
    definition: { ...template, name, evaluation: { ...template.evaluation, mode: "llm_judge" } },
  });
  let versions = 0;
  let frozen = false;
  const posts: Record<string, unknown>[] = [];
  // 在同一份集合草稿上模拟缺标准、唯一匹配和多版本选择，不修改工作区的正式冻结资产。
  await page.route("**/evalops/standards/options?*", (route) =>
    route.fulfill({
      headers,
      json: {
        standards: [
          {
            standardId: "manual",
            version: 1,
            definition: { ...template, evaluation: { ...template.evaluation, mode: "human" } },
          },
          {
            standardId: "other",
            version: 1,
            definition: templates.find((d) => d.applicable_methods.includes("route_intent")),
          },
          ...[1, 2].slice(0, versions).map(versioned),
        ],
      },
    }),
  );
  await page.route("**/evalops/sets?*", (route) => {
    if (route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      posts.push(data);
      if (data.action === "publish") frozen = true;
      return route.fulfill({
        headers,
        json: { setId, version: 1, blockers: [], digest: "locked-" + data.standardVersion },
      });
    }
    const detail = {
      setId,
      name: "Agentic Search",
      method,
      version: 1,
      revision: 1,
      status: frozen ? "frozen" : "draft",
      createdAt: new Date().toISOString(),
      count: 2,
      confirmed: 2,
      validation: 1,
      test: 1,
      purposes: [],
      versions: [],
      members: [],
      gaps: [],
      invocation: { method, version: 1 },
      split: { min_cases: 2, validation_ratio: 50, test_ratio: 50 },
      standard: frozen ? { standardId, name, version: 2 } : undefined,
    };
    return route.fulfill({ headers, json: { sets: [detail], detail } });
  });
  await page.goto(root + "#sets/" + setId + "/samples");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).press("Enter");
  const dialog = page.getByRole("dialog");
  await click("发布预检");
  await expect(dialog).toContainText("搜索与回答需选择模型裁判标准");
  await expect(dialog).toContainText("本次只能冻结题库");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  versions = 1;
  await click("发布预检");
  await expect(dialog).toContainText(name + " v1 · 已自动匹配");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  versions = 2;
  await click("发布预检");
  const choose = (v: number) => dialog.getByRole("radio", { name: name + " v" + v }).press("Space");
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("button", { name: "开始预检" })).toBeDisabled();
  await choose(1);
  await click("开始预检");
  await expect(dialog).toContainText("当前版本已通过预检");
  await choose(2);
  await expect(dialog).not.toContainText("当前版本已通过预检");
  await click("开始预检");
  await click("确认发布");
  await expect(page.getByRole("link", { name: name + " v2" })).toHaveAttribute(
    "href",
    "#rules/" + standardId + "/2",
  );
  await expect(page.getByRole("link", { name: "用此版本新建实验" })).toHaveAttribute(
    "href",
    "#jobs/new/" + setId + "/1",
  );
  expect(posts).toMatchObject([
    { action: "preflight", standardId, standardVersion: 1 },
    { action: "preflight", standardId, standardVersion: 2 },
    { action: "publish", standardId, standardVersion: 2, digest: "locked-2" },
  ]);
});

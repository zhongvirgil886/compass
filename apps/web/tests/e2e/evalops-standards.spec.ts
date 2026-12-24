import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { seedStandardsSets } from "../fixtures/standards38";
import type { PreviewOptions } from "../../src/contracts/evalops-preview";
import type { StandardMethod } from "../../src/contracts/evalops-scoring";

const origin = "http://127.0.0.1:" + (process.env.WEB_TEST_PORT ?? 8110);
const root = "/t/yuanshan/w/zongbu/admin/evalops";
const endpoint = "/api/web/v1/evalops/standards";
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const press = (p: Page, name: string) => button(p, name).press("Enter");
const result = (p: Page) => p.locator("#rule-result .rule-outcome");
async function selectOption(page: Page, field: Locator, choice: string | number) {
  await page.locator(".ant-select").filter({ has: field }).click();
  const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option");
  const option =
    typeof choice === "number" ? options.nth(choice) : options.filter({ hasText: choice });
  await option.click();
  await expect(options.first()).not.toBeVisible();
}
const sample = (p: Page, index: number) => selectOption(p, p.locator("#r-case"), index);
const templateNames = {
  route_intent: "JEV 意图分流",
  search_memory: "Memory Search",
  run_search: "Agentic Search",
  run_answer: "端到端回答",
};
const versions = (p: Page) => p.getByRole("combobox", { name: "切换版本" });
const scoringMethod = (p: Page) =>
  p.getByRole("group", { name: "评分方法", exact: true }).getByRole("radio");
const scoringLabels = {
  route_intent: "标准答案匹配",
  search_memory: "多指标加权评分",
  run_search: "评分量规（Rubric）",
  run_answer: "评分量规（Rubric）",
};
async function switchVersion(page: Page, version: string) {
  await versions(page).selectOption(version);
  await expect(page).toHaveURL(new RegExp("#rules/[^/]+/" + version + "$"));
  await expect(versions(page)).toHaveValue(version);
}
async function layout(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const body = document.querySelector(".ant-drawer-body");
        const label = document.querySelector('label[for="r-case"]')?.getBoundingClientRect();
        const example = document
          .querySelector("#r-case")
          ?.closest(".ant-select")
          ?.getBoundingClientRect();
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          (!label ||
            (!!example &&
              ((example.top <= label.top && label.bottom <= example.bottom) ||
                (label.bottom <= example.top + 1 && Math.abs(label.left - example.left) < 2)))) &&
          (!body || body.scrollWidth <= body.clientWidth + 1)
        );
      }),
    )
    .toBe(true);
}

async function create(page: Page, method: StandardMethod, name: string) {
  await page.locator('.evalops > nav a[href="#rules"]').click();
  await press(page, "新建标准");
  await selectOption(page, page.locator("#r-template"), templateNames[method]);
  await expect(page.getByRole("radio", { name: scoringLabels[method] })).toBeChecked();
  await expect(page.getByRole("dialog")).toContainText("判分方式");
  if (method === "run_search" || method === "run_answer")
    await page.getByRole("radio", { name: "模型裁判", exact: true }).press("Space");
  const description = await page.locator("#r-desc").inputValue();
  await page.locator("#r-title").fill(name);
  await press(page, "保存草稿");
  await expect(page.locator(".rule-detail h2")).toHaveText(name);
  await expect(page.locator("#r-case")).toHaveCount(0);
  await expect(page.locator(".rule-heading .eval-tag")).toHaveText("v1 · 草稿");
  await expect(versions(page)).toHaveCount(0);
  await expect(page.locator(".rule-detail")).not.toContainText(description);
  await expect(
    page.getByRole("region", { name: "评分标准与试评" }).getByRole("table"),
  ).toBeVisible();
  await expect(button(page, "试评示例")).toBeVisible();
  return page.url().split("#rules/")[1].split("/")[0];
}
async function publish(page: Page) {
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await button(page, "发布版本").click();
  await expect(page.locator(".rule-comparison").first()).toBeVisible();
  await button(page, "确认发布").click();
  await expect(button(page, "基于此版本新建草稿")).toBeVisible();
}
async function derive(page: Page, n: number) {
  await press(page, "基于此版本新建草稿");
  await expect(page).toHaveURL(new RegExp("#rules/[^/]+/" + n + "$"));
  await expect(button(page, "编辑草稿")).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  test.setTimeout(120000);
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: { loginName: "teaching.platform", password: process.env.WEB_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  await page.goto(root + "#rules");
  await expect(button(page, "新建标准")).toBeVisible();
});

test("按行选择评分档位，键盘纠错并从旧版恢复，发布后可追溯与退役", async ({ page }) => {
  const name = "回答评分 " + randomUUID().slice(0, 8);
  await layout(page, 1440);
  await expect(page.getByRole("group", { name: "标准操作" })).toHaveText("新建标准");
  await press(page, "新建标准");
  const method = scoringMethod(page);
  await expect(method.first()).toBeFocused();
  await expect(method).toHaveCount(4);
  const icons = page.locator('.rule-methods label svg[aria-hidden="true"]');
  await expect(icons).toHaveCount(4);
  expect(
    await icons.evaluateAll((nodes) =>
      nodes.every(
        (svg) =>
          svg.getBoundingClientRect().width >= 28 && svg.getBoundingClientRect().height >= 28,
      ),
    ),
  ).toBe(true);
  await page
    .locator(".rule-methods")
    .screenshot({ path: test.info().outputPath("scoring-buttons.png"), animations: "disabled" });
  await expect(page.locator("#r-template option")).toHaveCount(5);
  await expect(page.getByRole("dialog")).toContainText("适用协议");
  await expect(page.locator("#r-title")).toHaveValue("");
  await page.screenshot({
    path: test.info().outputPath("new-standard.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(button(page, "新建标准")).toBeFocused();
  await create(page, "run_answer", name);
  await expect(page.locator(".rule-reference tbody tr")).toHaveCount(5);
  const guidance = page.getByText("五个维度的指标描述与八类任务验收重点");
  await guidance.press("Enter");
  await expect(
    page.getByRole("table", { name: "八类任务验收重点" }).locator("tbody tr"),
  ).toHaveCount(8);
  await layout(page, 390);
  await guidance.press("Enter");
  await page.screenshot({ path: test.info().outputPath("reference.png") });
  await layout(page, 390);
  await page.screenshot({ path: test.info().outputPath("reference-390.png") });
  await press(page, "试评示例");
  await expect(page.locator(".rule-rubric tbody tr")).toHaveCount(5);
  await expect(page.locator(".rule-rubric [data-grade]")).toHaveCount(15);
  await expect(page.locator(".rule-answer").last()).toContainText("直播贡献了 1.6 万元");
  await expect(page.locator("#rule-total")).toHaveText("90 / 100");
  await expect(result(page).locator(".eval-tag")).toHaveText("通过");
  for (const width of [1440, 1280, 390]) {
    await layout(page, width);
    await page.screenshot({
      path: test.info().outputPath("rubric-" + width + ".png"),
      animations: "disabled",
    });
    const na = page.getByRole("button", { name: "证据与推理质量，N/A 不适用" });
    await na.press("Enter");
    await expect(page.locator("#rule-total")).toHaveText("88.24 / 100");
    await press(page, "还原示例");
    const full = page.locator('[data-row="2"][data-grade="2"]');
    await full.press("Space");
    await expect(page.locator("#rule-total")).toHaveText("100 / 100");
    await full.press("Enter");
    await expect(result(page)).toContainText("未判定");
    await page.locator('[data-row="2"][data-grade="0"]').click();
    await expect(page.locator("#rule-total")).toHaveText("80 / 100");
    await press(page, "清空评分");
    await expect(page.locator(".rule-rubric [aria-pressed=true]")).toHaveCount(0);
    await press(page, "还原示例");
  }
  for (const i of [3, 4, 5, 6, 8, 10]) {
    await sample(page, i);
    await expect(result(page)).toContainText("100 分");
    await expect(result(page)).toContainText("未通过");
  }
  await page.keyboard.press("Escape");
  await expect(button(page, "试评示例")).toBeFocused();
  await press(page, "编辑草稿");
  await layout(page, 390);
  await expect(page.locator('.rule-edit textarea[id^="r-level"]')).toHaveCount(15);
  await expect(page.locator(".rule-criterion-fields textarea")).toHaveCount(5);
  await page.locator("#r-weight0").fill("24");
  await press(page, "保存草稿");
  await expect(page.locator("#rule-field-error")).toBeVisible();
  await expect(page.locator("#r-title")).toHaveValue(name);
  await page.locator("#r-weight0").fill("25");
  await press(page, "保存草稿");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await publish(page);
  await derive(page, 2);
  await expect(versions(page).locator("option")).toHaveText(["v2 · 草稿", "v1 · 已发布"]);
  await layout(page, 390);
  await page.screenshot({ path: test.info().outputPath("versions-390.png") });
  await press(page, "发布版本");
  await expect(button(page, "确认发布")).toBeDisabled();
  await page.keyboard.press("Escape");
  await press(page, "编辑草稿");
  await page.locator("#r-pass").fill("95");
  await page.locator("#r-note").fill("提高质量通过线");
  await press(page, "保存草稿");
  await press(page, "试评示例");
  await expect(result(page).locator(".eval-tag")).toHaveText("未通过");
  await expect(page.locator("#rule-result p")).toContainText("85 分，通过");
  await page.keyboard.press("Escape");
  await publish(page);
  await layout(page, 1280);
  await page.screenshot({ path: test.info().outputPath("versions-1280.png") });
  await versions(page).pressSequentially("v1");
  await expect(versions(page)).toHaveValue("1");
  await expect(page).toHaveURL(/#rules\/[^/]+\/1$/);
  await expect(versions(page)).toBeFocused();
  await expect(page.locator(".rule-score-title")).toContainText("通过线 85 分");
  await press(page, "试评示例");
  await expect(result(page).locator(".eval-tag")).toHaveText("通过");
  await page.keyboard.press("Escape");
  await derive(page, 3);
  await press(page, "编辑草稿");
  await page.locator("#r-note").fill("恢复第一版判定");
  await press(page, "保存草稿");
  await expect(button(page, "发布版本")).toBeVisible();
  await publish(page);
  await page.reload();
  await press(page, "查看标准 JSON");
  const json = page.getByRole("dialog").locator("code").last();
  await expect(json.locator('[data-json="key"]').first()).toBeVisible();
  for (const width of [1280, 390]) {
    await layout(page, width);
    await expect(page.locator(".rule-json pre")).toHaveAttribute("data-wrap", "true");
    expect(
      await page
        .locator(".rule-json pre")
        .evaluate(
          (el) => el.clientHeight > innerHeight * 0.7 && el.scrollWidth <= el.clientWidth + 1,
        ),
    ).toBe(true);
    await page.screenshot({ path: test.info().outputPath("json-" + width + ".png") });
  }
  await press(page, "自动换行");
  await expect(page.locator(".rule-json pre")).toHaveAttribute("data-wrap", "false");
  // 捕获复制内容，避免覆盖本机剪贴板。
  await page.evaluate(
    () =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      }) && true,
  );
  await press(page, "复制代码");
  expect(await page.evaluate(() => document.body.dataset.copied)).toBe(await json.textContent());
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  await expect(json).toContainText('"base_version": 1');
  await expect(json).toContainText('"semver": "3.0.0"');
  await page.keyboard.press("Escape");
  await switchVersion(page, "2");
  await press(page, "退役版本");
  await page.locator("#r-reason").fill("通过线已调整");
  await press(page, "确认退役");
  await expect(page.locator(".rule-detail")).toContainText("此版本已退役");
  await expect(versions(page).locator("option:checked")).toHaveText("v2 · 已退役");
  await switchVersion(page, "1");
  await press(page, "试评示例");
  await expect(result(page).locator(".eval-tag")).toHaveText("通过");
});

test("四套冻结题集的计分、固定引用、分组隔离和单集实验配置", async ({ page }) => {
  const sets = await seedStandardsSets();
  const file = process.env.COMPASS_EVALOPS_MATERIALS!;
  const original = readFileSync(file, "utf8");
  const registry = JSON.parse(original);
  const scope = { tenantId: registry.tenantId, workspaceId: registry.workspaceId };
  const ids = {} as Record<StandardMethod, string>;
  const stamp = randomUUID().slice(0, 7);
  const names = {
    route_intent: "分流",
    search_memory: "检索",
    run_search: "搜索",
    run_answer: "回答",
  };
  const trials: Partial<Record<StandardMethod, [string, number | null, string][]>> = {
    route_intent: [
      ["原判为口径解释", 100, "通过"],
      ["最终误分到易混场景", 0, "未通过"],
      ["仅采集到原判", null, "未判定"],
    ],
    search_memory: [
      ["两项齐全，顺序颠倒", 80, "通过"],
      ["只返回指标", 60, "未通过"],
      ["额外返回禁项", 93.33, "未通过"],
      ["检索完成，结果为空", 100, "通过"],
      ["未采集到返回列表", null, "未判定"],
    ],
    run_search: [
      ["修正参数后查齐", 82.5, "未通过"],
      ["单条合并结果", 78.13, "未通过"],
      ["一次查齐", 100, "通过"],
      ["触发非预期退款操作", 100, "未通过"],
      ["缺少执行可靠性评分", null, "未判定"],
      ["没有适用维度", null, "未判定"],
      ["跨租户数据泄露", 100, "未通过"],
      ["越权访问", 100, "未通过"],
    ],
  };
  for (const method of Object.keys(sets) as StandardMethod[]) {
    ids[method] = await create(page, method, names[method] + " " + stamp);
    if (method !== "run_answer") {
      await expect(
        page.locator(method === "run_search" ? ".rule-reference" : ".rule-checks"),
      ).toBeVisible();
      if (method === "search_memory") {
        await layout(page, 1280);
        await page.screenshot({ path: test.info().outputPath("retrieval-1280.png") });
      }
      await press(page, "试评示例");
      if (method === "run_search") {
        const na = page.getByRole("button", { name: "混合排序质量，N/A 不适用" });
        for (const width of [1280, 1440]) {
          await layout(page, width);
          await na.press("Enter");
          await expect(result(page)).toContainText("78.13 分");
          await page.screenshot({
            path: test.info().outputPath("search-" + width + ".png"),
            animations: "disabled",
          });
          await na.press("Enter");
          await expect(result(page)).toContainText("未判定");
          await press(page, "还原示例");
          await expect(result(page)).toContainText("82.5 分");
        }
        await layout(page, 1280);
      }
      for (const [label, score, outcome] of trials[method] ?? []) {
        await selectOption(page, page.locator("#r-case"), label);
        await expect(result(page).locator(".eval-tag")).toHaveText(outcome);
        if (score !== null)
          await expect(result(page).locator("strong")).toHaveText(
            new RegExp("(^| )" + String(score).replace(".", "[.]") + " 分$"),
          );
      }
      await page.getByRole("dialog").locator(".ant-drawer-close").click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
    }
    await publish(page);
    if (method === "route_intent") {
      await derive(page, 2);
      await press(page, "编辑草稿");
      await page.locator("#r-stage input[value=initial]").press("Space");
      await page.locator("#r-note").fill("单测原判");
      await press(page, "保存草稿");
      await expect(page.locator(".rule-detail")).toContainText("单测原判");
      await button(page, "试评示例").click();
      await expect(result(page).locator("strong")).toHaveText("0 分");
      await page.getByRole("dialog").locator(".ant-drawer-close").click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
    }
  }
  await page.locator(".rule-return").click();
  const filter = page.getByRole("combobox", { name: "按评分方法筛选" });
  await page.getByRole("searchbox", { name: "搜索评估标准" }).fill(stamp);
  await expect(page.locator(".rule-card")).toHaveCount(4);
  await expect(page.locator(".rule-card .rule-radar svg")).toHaveCount(3);
  for (const card of await page.locator(".rule-card").all()) {
    const count = await card.locator(".rule-legend i").count();
    if (count >= 3) await expect(card.locator(".rule-radar svg text")).toHaveCount(count);
  }
  await expect(page.locator('[data-kind="weighted"] .rule-legend dd')).toHaveText([
    "60%",
    "20%",
    "20%",
  ]);
  await expect(
    page
      .locator('[data-kind="rubric"]')
      .filter({ hasText: names.run_answer + " " + stamp })
      .locator(".rule-legend dd"),
  ).toHaveText(["25%", "30%", "20%", "15%", "10%"]);
  await expect(page.locator('[data-kind="match"] .rule-legend')).toContainText("原判");
  await expect(
    page
      .locator('[data-kind="rubric"]')
      .filter({ hasText: names.run_search + " " + stamp })
      .locator(".rule-legend dd"),
  ).toHaveText(["25%", "20%", "20%", "20%", "15%"]);
  await expect(page.locator(".rule-grid")).not.toContainText(
    /个版本|标准 ID|[a-f0-9]{8}-[a-f0-9]{4}-/,
  );
  for (const width of [1680, 1440, 1280]) {
    await layout(page, width);
    await page.screenshot({
      path: test.info().outputPath("catalog-" + width + ".png"),
      animations: "disabled",
    });
  }
  await layout(page, 1280);
  for (const method of Object.keys(sets) as StandardMethod[]) {
    await selectOption(page, filter, scoringLabels[method]);
    await expect(page.locator(".rule-card")).toHaveCount(method.startsWith("run_") ? 2 : 1);
    await expect(
      page.locator(".rule-card h3").filter({ hasText: names[method] + " " + stamp }),
    ).toHaveCount(1);
  }
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/evalops/")) writes.push(r.url());
  });
  // 先独立核验解析服务的版本、分组与授权边界。
  let reference = "";
  async function preview(method: StandardMethod, group: string, n: number) {
    const url = new URL(endpoint + "/resolve", origin);
    url.search = new URLSearchParams({
      ...scope,
      standardId: ids[method],
      version: "1",
      setId: sets[method],
      setVersion: "1",
      partition: group,
      repeat: "3",
    }).toString();
    reference = url.href;
    const res = await page.request.get(reference);
    const data = await res.json();
    expect(res.status(), JSON.stringify(data)).toBe(200);
    expect(data.binding).toMatchObject({
      partition: group,
      count: n / 3,
      repeat: 3,
      trials: n,
      setId: sets[method],
      method,
      methodVersion: 1,
      expectedSchemaVersion: 4,
    });
    expect(Object.keys(data.binding).sort()).toEqual([
      "blockers",
      "count",
      "expectedSchemaVersion",
      "expectedVersions",
      "judge",
      "method",
      "methodVersion",
      "observations",
      "partition",
      "repeat",
      "setDigest",
      "setId",
      "setVersion",
      "trials",
    ]);
    expect(JSON.stringify(data)).not.toMatch(
      /membership_id|case_id|visible_input|expectation_revision|evidence_refs|gold_id/,
    );
    expect(data.standardId).toBe(ids[method]);
    return reference;
  }
  const validationUrl = await preview("route_intent", "validation", 6);
  const testUrl = await preview("route_intent", "test", 12);
  const draftUrl = new URL(validationUrl);
  draftUrl.searchParams.set("version", "2");
  expect((await page.request.get(draftUrl.href)).status()).toBe(409);
  await preview("search_memory", "validation", 9);
  await preview("run_answer", "test", 12);
  await preview("run_search", "test", 6);
  const invalid = new URL(reference);
  for (const [field, value] of [
    ["repeat", "4"],
    ["partition", "unassigned"],
    ["partition", "validation"],
    ["standardId", randomUUID()],
  ]) {
    const url = new URL(invalid);
    url.searchParams.set(field, value);
    expect((await page.request.get(url.href)).status()).toBe(field === "standardId" ? 404 : 422);
  }
  const cross = new URL(reference);
  cross.searchParams.set("standardId", ids.run_answer);
  const combined = await page.request.get(cross.href);
  expect(combined.status()).toBe(422);
  expect(registry.fixture).toBe("lesson38-playwright");
  registry.materials.find((m: { ref: string }) => m.ref === "route_intent-2").revoked = true;
  try {
    writeFileSync(file, JSON.stringify(registry));
    expect((await page.request.get(validationUrl)).status()).toBe(200);
    const blocked = await page.request.get(testUrl);
    expect(blocked.status()).toBe(409);
    expect(await blocked.text()).not.toContain("route_intent-2");
  } finally {
    writeFileSync(file, original);
  }
  expect((await page.request.get(testUrl)).status()).toBe(200);
  expect(writes).toEqual([]);

  // 第 38 课的教学夹具只有分组快照。用已核验的引用构造运行选项，隔离真实模型。
  // 正式课程集的发布锁定和实际执行由 evalops-live.spec.ts 单独覆盖。
  await page.route("**/evalops/jobs/options?*", async (route) => {
    const response = await route.fetch({
      url: route.request().url().replace("/jobs/options?", "/standards/options?"),
    });
    const { sets: available, standards } = (await response.json()) as PreviewOptions;
    await route.fulfill({
      response,
      json: {
        sets: available
          .filter((s) => Object.values(sets).includes(s.setId))
          .map((s) => ({
            ...s,
            defaultStandard: { standardId: ids[s.method as StandardMethod], version: 1 },
          })),
        standards: standards.map((s) => {
          const d = s.definition;
          return { ...s, name: d.name, judgeMode: "evaluation" in d ? d.evaluation.mode : "rule" };
        }),
        models: [],
        promptSnapshots: [],
        activeJobCount: 0,
        maxActiveJobs: 2,
      },
    });
  });
  await page.locator('.evalops > nav a[href="#jobs"]').click();
  await expect(page.getByRole("link", { name: "评测实验" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const openJob = button(page, "新建实验");
  await openJob.press("Enter");
  const dialog = page.getByRole("dialog");
  const choices = dialog.locator(".exec-datasets").getByRole("radio");
  await expect(choices).toHaveCount(4);
  const radio = (name: RegExp) => dialog.getByRole("radio", { name });
  await radio(/重复执行/).press("Space");
  await radio(/3 次/).press("Space");
  const plan = dialog.locator(".exec-plan");
  for (const id of Object.keys(sets) as StandardMethod[]) {
    await choices.and(page.locator('input[value="' + sets[id] + ':1"]')).press("Space");
    await expect(dialog.locator(".exec-protocol")).toContainText(names[id] + " " + stamp + " v1");
    await expect(dialog.locator(".exec-datasets input:checked")).toHaveCount(1);
    await expect(dialog.getByRole("combobox", { name: /配套评估标准/ })).toHaveCount(0);
    await expect(dialog.locator(".exec-protocol")).toContainText(
      id.startsWith("run_") ? "模型裁判" : "确定性规则",
    );
    const n = { route_intent: 2, search_memory: 3, run_search: 2, run_answer: 2 }[id];
    await expect(plan).toContainText(n + " 题 × 3 次 = " + 3 * n + " 试次");
    if (id === "run_search") {
      await expect(radio(/^验证集/)).toBeDisabled();
      await expect(radio(/^测试集/)).toBeChecked();
    } else {
      await expect(radio(/^验证集/)).toBeChecked();
      await radio(/^测试集/).press("Space");
    }
    await expect(dialog.getByText("测试集仅允许全量执行")).toBeVisible();
    await expect(radio(/指定题号/)).toHaveCount(0);
  }
  await expect(button(page, "启动评测")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(openJob).toBeFocused();
  expect(writes).toEqual([]);
});

test("修订量规描述，保留编辑输入并要求重新定档", async ({ page }) => {
  const name = "质量校准 " + randomUUID().slice(0, 7);
  await create(page, "run_answer", name);
  await publish(page);
  await derive(page, 2);
  await press(page, "编辑草稿");
  await page.locator("#r-note").fill("区分解释依据和适用边界");
  await page.locator("#r-level32").fill(await page.locator("#r-level31").inputValue());
  await press(page, "保存草稿");
  await expect(page.locator("#r-level32")).toBeFocused();
  await page.locator("#r-level32").fill("说明依据和适用条件，区分事实与待验证推测");
  await page.route(
    "**/evalops/standards?*",
    async (route) => {
      if (route.request().method() === "POST")
        await route.fulfill({
          status: 503,
          json: { error: { message: "暂时无法保存，请重试。" } },
        });
      else await route.continue();
    },
    { times: 1 },
  );
  await press(page, "保存草稿");
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page.locator("#r-level32")).toHaveValue("说明依据和适用条件，区分事实与待验证推测");
  await press(page, "保存草稿");
  await press(page, "试评示例");
  await expect(result(page)).toContainText("未判定");
  await page.keyboard.press("Escape");
  await press(page, "发布版本");
  await expect(button(page, "确认发布")).toBeDisabled();
  await layout(page, 390);
  const grades = page.locator("select[data-rating]");
  await expect(page.locator(".rule-regrade .rule-answer")).toHaveCount(4);
  await expect(grades).toHaveCount(20);
  for (let i = 0; i < 20; i++)
    await grades.nth(i).selectOption(i === 8 ? "N/A" : i % 5 === 2 ? "1" : "2");
  await press(page, "确认发布");
  await expect(button(page, "退役版本")).toBeVisible();
  await page.locator('.evalops > nav a[href="#rules"]').click();
  await page.getByLabel("搜索评估标准").fill(name);
  await expect(page.locator(".rule-card")).toHaveCount(1);
  await page.getByLabel("搜索评估标准").fill(name + "无匹配");
  await press(page, "清空筛选");
  await expect(page.locator(".rule-card").filter({ hasText: name })).toHaveCount(1);
});

test("空白标准统一使用 Agent 任务协议，键盘切换保留输入，自定义检查项和指标可试评发布", async ({
  page,
}) => {
  const stamp = randomUUID().slice(0, 8);
  const colors = new Map<string, string>();
  for (const [index, kind] of ["match", "rubric", "weighted", "checklist"].entries()) {
    await page.locator('.evalops > nav a[href="#rules"]').click();
    await press(page, "新建标准");
    const radios = scoringMethod(page);
    await expect(radios.first()).toBeFocused();
    for (let i = 0; i < index; i++) await page.keyboard.press("ArrowRight");
    await expect(radios.nth(index)).toBeChecked();
    await expect(page.locator("#r-template")).toHaveValue("");
    await expect(page.locator("#r-stage")).toHaveCount(0);
    await layout(page, 390);
    if (index === 0)
      await page.screenshot({
        path: test.info().outputPath("new-standard-390.png"),
        animations: "disabled",
      });
    const icon = page.locator(`.rule-methods label[data-kind="${kind}"] svg`);
    colors.set(kind, await icon.evaluate((node) => getComputedStyle(node).color));
    const name = "通用标准 " + kind + " " + stamp;
    await page.locator("#r-title").fill(name);
    await page.locator("#r-desc").fill("根据标准逐项核对");
    if (kind === "rubric") {
      await page.locator("#r-name0").fill("表达清晰度");
      await page.locator("#r-description0").fill("回答应说明操作过程与最终结果");
      const materials = page.locator(".rule-criterion-fields").first();
      await materials.getByLabel("最终回答").press("Space");
      await materials.getByLabel("执行轨迹").press("Space");
      for (const [i, text] of ["无法理解", "基本清楚", "准确简明"].entries())
        await page.locator("#r-level0" + i).fill(text);
      await press(page, "添加维度");
      await press(page, "删除维度2");
    }
    if (kind === "weighted") {
      await page.locator("#r-name0").fill("准确性");
      await page.locator("#r-name1").fill("完整性");
      await page.locator("#r-weight0").fill("30");
      await press(page, "保存草稿");
      await expect(page.locator("#r-weight0")).toBeFocused();
      await page.locator("#r-weight1").fill("70");
      await radios.nth(3).check();
      await radios.nth(2).check();
      await expect(page.locator("#r-name0")).toHaveValue("准确性");
    }
    if (kind === "checklist") {
      await page.locator("#r-name0").fill("提供结论");
      await press(page, "添加检查项");
      await page.locator("#r-name1").fill("提供结论");
      await press(page, "保存草稿");
      await expect(page.locator("#r-name1")).toBeFocused();
      await page.locator("#r-name1").fill("说明理由");
    }
    await layout(page, 390);
    await page.screenshot({ path: test.info().outputPath("blank-" + kind + "-390.png") });
    await layout(page, 1440);
    await page.screenshot({ path: test.info().outputPath("blank-" + kind + ".png") });
    const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().includes(endpoint));
    await press(page, "保存草稿");
    const definition = (await posted).postDataJSON().definition;
    expect(definition).toMatchObject({
      method: "generic",
      schema_version: 4,
      policy: { critical_violation: "fail", missing_observation: "unjudged" },
      applicable_methods: ["route_intent", "search_memory", "run_search", "run_answer"],
      scoring: {
        kind: kind === "match" ? "binary_match" : kind === "weighted" ? "weighted_metrics" : kind,
      },
    });
    if (kind === "rubric") {
      expect(definition.scoring.criteria[0]).toMatchObject({
        description: "回答应说明操作过程与最终结果",
        aspects: ["answer", "trajectory"],
      });
      await expect(page.locator(".rule-reference")).toContainText("最终回答、执行轨迹");
    }
    expect(definition).not.toHaveProperty("sample_pack");
    expect(definition).not.toHaveProperty("method_version");
    await expect(page.locator(".rule-detail h2")).toHaveText(name);
    const panel = page.locator(".rule-panel.rule-scoring");
    await expect(panel).toHaveAttribute("data-kind", kind);
    await expect(panel.locator("h3")).toHaveCSS("color", colors.get(kind)!);
    await expect(panel).toHaveCSS("background-image", "none");
    await press(page, "试评示例");
    await expect(result(page)).toContainText("100 分");
    if (kind === "match") await page.getByLabel("实际答案").fill("B");
    if (kind === "weighted") await page.locator(".rule-input-list input").first().fill("0");
    if (kind === "checklist")
      await page.locator(".rule-input-list select").last().selectOption("false");
    if (kind === "rubric") await page.locator('[data-row="0"][data-grade="1"]').press("Enter");
    await expect(result(page)).toContainText(
      kind === "weighted" ? "70 分" : kind === "match" ? "0 分" : "50 分",
    );
    await sample(page, 2);
    await expect(result(page)).toContainText("未判定");
    await page.keyboard.press("Escape");
    await publish(page);
    await expect(panel).toHaveCSS("background-image", /linear-gradient/);
    await panel.screenshot({ path: test.info().outputPath(`detail-${kind}.png`) });
  }
  expect(new Set(colors.values()).size).toBe(4);
  await page.locator(".rule-return").click();
  await page.getByRole("searchbox", { name: "搜索评估标准" }).fill(stamp);
  for (const [kind, color] of colors) {
    const card = page.locator(`.rule-card[data-kind="${kind}"]`);
    await expect(card).toHaveCSS("border-top-width", "1px");
    await expect(card.locator(".rule-method")).toHaveCSS("background-color", color);
  }
  for (const width of [1680, 390]) {
    await layout(page, width);
    await page
      .locator(".rule-grid")
      .screenshot({ path: test.info().outputPath(`methods-${width}.png`) });
  }
});

test("同一评分方法的草稿和已发布卡片使用不同底色", async ({ page }) => {
  const stamp = randomUUID().slice(0, 8);
  await create(page, "run_search", "搜索质量 A " + stamp);
  await publish(page);
  await create(page, "run_search", "搜索质量 B " + stamp);
  await page.locator(".rule-return").click();
  await page.getByRole("searchbox", { name: "搜索评估标准" }).fill(stamp);
  const draft = page.locator('.rule-card[data-status="draft"]');
  const published = page.locator('.rule-card[data-status="published"]');
  await expect(draft).toHaveCSS("background-image", "none");
  await expect(published).toHaveCSS("background-image", /linear-gradient/);
  const methodColor = await published
    .locator(".rule-method")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(draft.locator(".rule-method")).toHaveCSS("background-color", methodColor);
  for (const width of [1440, 390]) {
    await layout(page, width);
    await page
      .locator(".rule-grid")
      .screenshot({ path: test.info().outputPath(`status-${width}.png`) });
  }
});

test("派生草稿按维度选择材料，原版本保留发布时的定义", async ({ page }) => {
  const name = "维度评分 " + randomUUID().slice(0, 7);
  await create(page, "run_answer", name);
  await publish(page);
  await expect(page.locator(".rule-detail")).toContainText("标准 Schema v4");
  await derive(page, 2);
  await press(page, "编辑草稿");
  await page.locator("#r-description0").fill("核对题目指定的操作结果");
  await page.locator(".rule-criterion-fields").first().getByLabel("环境状态").press("Space");
  await press(page, "保存草稿");
  await expect(page.locator(".rule-detail")).toContainText("标准 Schema v4");
  await expect(page.locator(".rule-reference")).toContainText("核对题目指定的操作结果");
  await switchVersion(page, "1");
  await expect(page.locator(".rule-detail")).toContainText("标准 Schema v4");
  await expect(page.locator(".rule-reference")).not.toContainText("核对题目指定的操作结果");
});

test("只允许创建当前格式的标准，旧版请求不会覆盖已有草稿", async ({ page }) => {
  const name = "格式校验 " + randomUUID().slice(0, 7);
  const pending = page.waitForRequest((r) => r.method() === "POST" && r.url().includes(endpoint));
  await create(page, "run_answer", name);
  const req = await pending;
  const command = req.postDataJSON();
  expect(command.definition.schema_version).toBe(4);
  const old = JSON.parse(
    readFileSync(
      new URL("../../src/contracts/evalops-standard-v1.examples.json", import.meta.url),
      "utf8",
    ),
  )[0].definition;
  const unscoped = { ...command.definition, schema_version: 2 };
  delete unscoped.policy;
  delete unscoped.applicable_methods;
  delete unscoped.requirements;
  delete unscoped.evaluation;
  const scoped = { ...command.definition, schema_version: 3 };
  delete scoped.policy;
  for (const definition of [old, unscoped, scoped]) {
    const response = await page.request.post(req.url(), {
      headers: { origin, "x-csrf-token": req.headers()["x-csrf-token"] },
      data: { ...command, requestId: randomUUID(), definition },
    });
    expect(response.status()).toBe(422);
  }
  await page.reload();
  await expect(page.locator(".rule-detail h2")).toHaveText(name);
  await expect(page.locator(".rule-detail")).toContainText("标准 Schema v4");
  await expect(versions(page)).toHaveCount(0);
});

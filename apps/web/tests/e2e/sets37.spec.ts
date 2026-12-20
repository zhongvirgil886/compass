import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import type { SetResponse } from "../../src/contracts/evalops-sets";

const origin = "http://127.0.0.1:" + (process.env.WEB_TEST_PORT ?? 8110);
const root = process.env.WEB_TEST_EVALOPS_PATH ?? "/t/yuanshan/w/zongbu/admin/evalops";
const prepareFixture = process.env.WEB_TEST_SETS37_FIXTURE === "true";
async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const body = page.locator(".ant-drawer-body");
  if (await body.isVisible())
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

async function loginForSets(page: Pick<Page, "request">) {
  const login = await page.request.post("/api/web/v1/auth/login", {
    headers: { origin },
    data: {
      loginName: process.env.WEB_TEST_EVALOPS_USER ?? "teaching.platform",
      password: process.env.WEB_TEST_PASSWORD,
    },
  });
  expect(login.status()).toBe(200);
}

test.beforeAll(async ({ request }) => {
  if (!prepareFixture) return;
  if (process.env.WEB_TEST_EXTERNAL_SERVER === "true")
    throw new Error("自动准备样本仅适用于 Playwright 启动的本地测试服务器。");
  await loginForSets({ request });
  const { cookies } = await request.storageState();
  const session = cookies.find((item) => item.name === "compass-dev-session");
  if (!session) throw new Error("缺少测试登录会话。");
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../fixtures/sets37.mjs", import.meta.url))],
    {
      env: { ...process.env, COMPASS_EVALOPS_SESSION: session.value, WEB_PUBLIC_ORIGIN: origin },
      stdio: "inherit",
    },
  );
});

// 隔离测试库预先导入一条可见的候选样本。只操作本次新建的通用集合。
test("通用评测集从候选选题、直接填写和修改金标准、冻结到按版重开", async ({ page }) => {
  await loginForSets(page);
  const name = "样本核对 " + randomUUID().slice(0, 10);
  const button = (title: string) => page.getByRole("button", { name: title, exact: true });
  const modal = page.getByRole("dialog");
  await page.goto(root + "#sets");
  await expect(page.getByRole("button", { name: "新建评测集", exact: true })).toBeVisible();
  await checkLayout(page);
  await button("新建评测集").press("Enter");
  await modal.getByLabel("评测集名称").fill(name);
  await modal.getByLabel("描述", { exact: true }).fill("核对答复和业务范围");
  await modal.getByLabel("回归评测").check();
  await modal.getByLabel("最小发布样本数").fill("1");
  await modal.getByLabel("候选来源").selectOption("offline");
  await modal.locator(".eval-options").waitFor();
  const candidates = await modal.locator(".eval-options input").count();
  if (!prepareFixture) test.skip(candidates === 0, "专用库需先导入离线候选样本。");
  await modal.locator(".eval-options input").first().check();
  await button("创建评测集").press("Enter");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await checkLayout(page);
  await page.locator(".sets-actions").first().getByRole("button", { name: /标注/ }).press("Enter");
  const field = (name: string) => modal.getByLabel(name, { exact: true });
  await field("主场景").selectOption("board_create");
  await modal
    .getByRole("group", { name: /次场景/ })
    .getByLabel("报告生成")
    .check();
  await modal.getByText(/指标与口径 ·/).click();
  await field("涉及指标").selectOption("true");
  await field("指标 1 · 名称").fill("支付额");
  await field("指标 1 · 指标歧义").selectOption("true");
  await button("保存标注").press("Enter");
  await expect(modal.getByRole("alert")).toContainText("名称与来源");
  await expect(field("指标 1 · 来源")).toBeFocused();
  await field("指标 1 · 来源").selectOption("question");
  await button("添加指标").click();
  await field("指标 2 · 名称").fill("退款金额");
  await field("指标 2 · 来源").selectOption("context");
  await field("指标 2 · 口径冲突").selectOption("true");
  await field("指标 2 · 冲突来源").fill("到账日、受理日");
  await modal.getByLabel("标注备注", { exact: false }).fill("已复核本题业务范围。");
  await button("保存标注").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".sets-overview-charts > section")).toHaveCount(3);
  await expect(page.getByRole("columnheader", { name: "操作" })).toBeVisible();
  const extra = page.getByText("更多特征与交叉分析", { exact: true });
  await expect(page.getByLabel("分布维度")).toBeHidden();
  await extra.press("Enter");
  await page.getByLabel("分布维度").selectOption("history_turns");
  await expect(page.locator(".sets-analysis .sets-turn-chart svg")).toBeVisible();
  await page.getByLabel("分布维度").selectOption("matrix");
  await expect(page.getByRole("columnheader", { name: "主场景" })).toBeVisible();
  await extra.press("Enter");
  await expect(page.locator(".sets-table .sets-scenes .eval-tag")).toHaveText([
    "看板创建",
    "报告生成",
  ]);
  await expect(page.locator(".sets-table")).toContainText("已标注");
  await expect(page.getByRole("columnheader", { name: "金标准" })).toBeAttached();
  await button("发布预检").press("Enter");
  await button("开始预检").press("Enter");
  await expect(modal.getByRole("alert")).toContainText("未确认");
  await page.keyboard.press("Escape");
  // 先模拟详情加载失败，重试成功时仍应使用同一个抽屉。
  const detailRoute = "**/evalops/sets?*memberId=*";
  await page.route(detailRoute, (route) => route.abort());
  await button("金标准").press("Enter");
  await expect(modal.getByRole("button", { name: "重试" })).toBeVisible();
  await page.unroute(detailRoute);
  const drawer = await modal.elementHandle();
  const detail = page.waitForResponse(
    (r) => r.request().method() === "GET" && new URL(r.url()).searchParams.has("memberId"),
  );
  await modal.getByRole("button", { name: "重试" }).press("Enter");
  const input = modal.getByLabel(/必备要点/);
  await expect(input).toBeVisible();
  expect(await drawer.evaluate((node) => node.isConnected)).toBe(true);
  const data: SetResponse = await (await detail).json();
  expect(data.review?.canConfirm).toBe(true);
  expect(data.review?.proposal).toBeUndefined();
  expect(data.review?.current).toBeUndefined();
  expect(data.review?.history).toHaveLength(0);
  await button("确定").press("Enter");
  await expect(modal.getByRole("alert")).toContainText("填写标准答案");
  const answer = "先明确业务口径，再说明受理范围。";
  await input.fill(answer);
  await modal.getByLabel(/引用编号/).fill("browser-only-test-material");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/evalops/sets"))
      writes.push(request.postDataJSON().action);
  });
  await button("确定").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".sets-table")).toContainText("已确认");
  await expect(page.locator(".sets-table")).toContainText(answer);
  expect(writes).toEqual(["confirm"]);
  await expect(button("金标准")).toBeFocused();
  await button("金标准").press("Enter");
  await button("修改").press("Enter");
  await expect(input).toHaveValue(answer);
  await input.fill("未保存的修改");
  page.once("dialog", (d) => d.accept());
  await button("取消").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".sets-table")).toContainText(answer);
  await button("金标准").press("Enter");
  await button("修改").press("Enter");
  const revised = "补充说明业务范围和时间口径。";
  await input.fill(revised);
  await button("确定").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".sets-table")).toContainText(revised);
  await expect(page.locator(".sets-table")).toContainText("已确认");
  expect(writes).toEqual(["confirm", "confirm"]);
  await button("发布预检").press("Enter");
  await button("开始预检").press("Enter");
  await button("确认发布").press("Enter");
  await button("新建下一版").press("Enter");
  await button("创建下一版").press("Enter");
  await expect(modal).toHaveCount(0);
  if (candidates > 1) {
    await expect(button("添加样本")).toBeVisible();
    await button("添加样本").press("Enter");
    await field("候选来源").selectOption("offline");
    await modal.locator(".eval-options input").nth(1).check();
    await button("添加所选").press("Enter");
    await expect(page.locator(".sets-table tbody tr")).toHaveCount(2);
    const next = await page.locator(".sets-table td:first-child small").last().innerText();
    await page
      .locator(".sets-actions")
      .first()
      .getByRole("button", { name: /标注/ })
      .press("Enter");
    await button("保存并下一条").press("Enter");
    await expect(modal.locator(".sets-question small").first()).toContainText(next.split(" · ")[0]);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "金标准" })).toBeAttached();
  }
  await expect(button("发布预检")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("查看版本").selectOption("1");
  await expect(page.locator(".ui-page-heading .eval-tag")).toHaveText("已冻结 · v1");
  await checkLayout(page);
  await button("金标准").press("Enter");
  await expect(modal).toContainText(revised);
  await expect(button("修改")).toHaveCount(0);
  await expect(button("确定")).toHaveCount(0);
  await checkLayout(page);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
});

// 使用第 37 课的验证题包。检查真实数据的展示，取消复核后进度应保持不变。
test("已有金标准可直接确定，取消修改并保留待确认状态", async ({ page }) => {
  await loginForSets(page);
  await page.goto(root + "#sets");
  await expect(page.getByRole("button", { name: "新建评测集", exact: true })).toBeVisible();
  const jev = page.getByRole("link", { name: /JEV 意图分流.*(?:90|93|150|153) 条样本/ });
  if (!prepareFixture) test.skip(!(await jev.count()), "专用库需先导入第 37 课验证题包。");
  const count = /(?:93|153) 条样本/.test(await jev.innerText()) ? 93 : 90;
  await jev.press("Enter");
  const table = page.locator(".sets-table");
  const row = table.getByRole("row").filter({ hasText: "C001" });
  const answer = row.locator(".sets-answer");
  const review = row.getByRole("button", { name: "金标准", exact: true });
  await expect(row.locator("td:not(:last-child) button")).toHaveCount(0);
  await expect(row.locator("td:last-child button")).toHaveText(["标注", "金标准"]);
  await expect(answer).toContainText("经营指标快查");
  await expect(row.locator(".sets-prompt")).toHaveCSS("font-size", "15px");
  const modal = page.getByRole("dialog");
  await expect(answer).toBeVisible();
  await expect(row).toContainText("待确认");
  await expect(row).not.toContainText(/Gold|Silver|第 \d+ 稿/);
  const progress = page.locator(".sets-progress");
  const before = await progress.innerText();
  const charts = page.locator(".sets-overview-charts");
  await expect(charts.getByRole("heading")).toHaveText(["业务场景", "任务难度", "风险标签"]);
  const turns = page.getByRole("region", { name: "历史对话轮数" });
  await expect(turns.getByRole("img", { name: /^历史对话轮数分布/ })).toHaveAccessibleName(
    /历史对话轮数分布，0 轮，\d+ 条，占 \d+%/,
  );
  const axis = turns.locator("svg text").filter({ hasText: /^\d+ 轮$/ });
  if (count === 93) {
    await expect(axis).toHaveText(["0 轮", "1 轮", "5 轮", "10 轮", "20 轮"]);
    await expect(axis).toContainText("20 轮");
  }
  await expect(table.locator("tbody tr")).toHaveCount(count);
  await page.locator(".sets-overview > summary").press("Enter");
  await expect(charts).toBeHidden();
  await page.locator(".sets-overview > summary").press("Enter");
  await expect(charts).toBeVisible();
  for (const width of [1112, 1280, 1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await checkLayout(page);
    expect(
      await row
        .locator(".sets-actions")
        .evaluate(
          (actions) =>
            actions.scrollWidth <= actions.clientWidth &&
            [...actions.querySelectorAll("button")].every(
              (button) => button.scrollWidth <= button.clientWidth,
            ),
        ),
    ).toBe(true);
    await expect(row.locator(".sets-prompt")).toHaveCSS(
      "font-size",
      width === 390 ? "16px" : "15px",
    );
    const overflow = await charts
      .or(turns)
      .locator(".sets-bars, .eval-bucket, .eval-bucket > span:first-child, .sets-turn-chart")
      .evaluateAll((nodes) =>
        nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
      );
    expect(overflow).toEqual([]);
    await expect(turns.getByRole("button")).toHaveCount(0);
    await review.press("Enter");
    await expect(modal.getByText("判定理由", { exact: true })).toBeVisible();
    await expect(modal).toContainText("经营指标快查（SC-01）");
    await expect(modal.getByLabel("我的独立判断")).toHaveCount(0);
    await checkLayout(page);
    await expect(modal.getByRole("button", { name: "确定", exact: true })).toBeEnabled();
    await expect(modal).not.toContainText(/成稿说明|复核说明|修订预期|退回补充|Silver|Gold/);
    await modal.getByRole("button", { name: "修改", exact: true }).press("Enter");
    await expect(modal.getByRole("combobox", { name: "二级场景", exact: true })).toHaveValue(
      "SC-01",
    );
    await checkLayout(page);
    if (prepareFixture) {
      await modal.getByText("需要的前文（选填）").press("Enter");
      await expect(modal.getByRole("checkbox", { name: /查看第 1 周/ })).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(review).toBeFocused();
    await expect(progress).toHaveText(before);
  }
  await page.getByLabel("标注或金标准状态").selectOption({ label: "待确认" });
  await expect(answer).toBeVisible();
  await expect(table.getByText("独立作答", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(progress).toHaveText(before);
  await expect(row).toContainText("待确认");
  if (!prepareFixture) return;
  const status = page.getByLabel("标注或金标准状态");
  await status.selectOption({ label: "待确认" });
  const pending = table.locator("tbody tr");
  const total = await pending.count();
  const position = 6;
  const target = pending.nth(position).getByRole("button", { name: "金标准", exact: true });
  await target.press("Enter");
  await modal.getByRole("button", { name: "确定", exact: true }).press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(pending).toHaveCount(total - 1);
  await expect(target).toBeFocused();
  await status.selectOption("");
  const second = table.getByRole("row").filter({ hasText: "C002" });
  await second.getByRole("button", { name: "金标准", exact: true }).press("Enter");
  await modal.getByRole("button", { name: "修改", exact: true }).press("Enter");
  await expect(modal.getByText("需要的前文（选填）")).toHaveCount(0);
  await modal.getByRole("combobox", { name: "二级场景", exact: true }).selectOption("SC-02");
  await modal.getByRole("textbox", { name: "判定理由", exact: true }).fill("修改后直接确认");
  await modal.getByRole("button", { name: "确定", exact: true }).press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(second).toContainText("已确认");
  await expect(second).toContainText("趋势与达成对比");
  await expect(second.getByRole("button", { name: "金标准", exact: true })).toBeFocused();
  await second.getByRole("button", { name: "金标准", exact: true }).press("Enter");
  await expect(modal.getByText("修改后直接确认", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Escape");
});

test("测试集和验证集均展示分布、题目、标注和金标准操作", async ({ page }) => {
  await loginForSets(page);
  await page.goto(root + "#sets");
  await expect(page.getByRole("button", { name: "新建评测集", exact: true })).toBeVisible();
  const jev = page.getByRole("link", { name: /JEV 意图分流.*(?:150|153) 条样本/ });
  if (!prepareFixture) test.skip(!(await jev.count()), "需在专用库补充 60 条隔离占位样本。");
  const count = /(?:93|153) 条样本/.test(await jev.innerText()) ? 93 : 90;
  await jev.press("Enter");
  const table = page.locator(".sets-table");
  await expect(table.locator("tbody tr")).toHaveCount(count);
  const row = table.locator("tbody tr").first();
  const modal = page.getByRole("dialog");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await checkLayout(page);
    await expect(page.locator(".sets-overview-charts")).toBeVisible();
    for (const name of ["标注", "金标准"]) {
      await row.getByRole("button", { name, exact: true }).press("Enter");
      await expect(modal).toBeVisible();
      if (name === "金标准") await expect(modal).toContainText("判定理由");
      await checkLayout(page);
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
    }
  }
  await expect(table.locator("tbody tr")).toHaveCount(count);
  await expect(table).not.toContainText("隔离测试专用占位题");
  await expect(table.locator(".sets-actions").first()).toBeVisible();
});

test("手工建集使用统一 Agent 任务入口，在测试组补录输入并保存标注", async ({ page }) => {
  test.skip(!prepareFixture, "使用独立验收材料。");
  await loginForSets(page);
  const name = "另一个场景 " + randomUUID().slice(0, 8);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  await page.goto(root + "#sets");
  await button("新建评测集").press("Enter");
  await modal.getByLabel("评测集名称").fill(name);
  await modal.getByLabel("描述", { exact: true }).fill("逐条标注与前文补录");
  await modal.getByLabel("回归评测").check();
  await modal.getByLabel("最小发布样本数").fill("1");
  await expect(modal.getByRole("region", { name: "评测协议" })).toContainText("Agent 任务");
  await expect(modal.getByLabel("评测对象")).toHaveCount(0);
  await modal.getByLabel("候选来源").selectOption("offline");
  await modal.locator(".eval-options input").first().check();
  await button("创建评测集").press("Enter");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  const row = page.locator(".sets-table tbody tr").first();
  await page.setViewportSize({ width: 390, height: 844 });
  await row.getByRole("button", { name: "标注", exact: true }).press("Enter");
  await modal.getByLabel(/标注备注/).fill("已在测试集核对");
  await button("保存标注").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(row).toContainText("已标注");
  await checkLayout(page);
});

test("Agent 任务金标准按题设置工具、预算和状态，修正冲突后确认并回看", async ({ page }) => {
  test.skip(!prepareFixture, "使用独立验收材料。");
  await loginForSets(page);
  const name = "金标执行预期 " + randomUUID().slice(0, 8);
  const press = (name: string) => page.getByRole("button", { name, exact: true }).press("Enter");
  const modal = page.getByRole("dialog");
  await page.goto(root + "#sets");
  await press("新建评测集");
  await modal.getByLabel("评测集名称").fill(name);
  await modal.getByLabel("描述", { exact: true }).fill("按题声明预期动作与任务计划");
  await modal.getByLabel("回归评测").check();
  await modal.getByLabel("最小发布样本数").fill("1");
  await expect(modal.getByRole("region", { name: "评测协议" })).toContainText("Agent 任务");
  await expect(modal.getByLabel("评测对象")).toHaveCount(0);
  await modal.getByLabel("候选来源").selectOption("offline");
  await modal.locator(".eval-options input").first().check();
  await press("创建评测集");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await press("金标准");
  await modal.getByLabel(/必备要点/).fill("应查询数据并创建任务计划。");
  await modal.getByText("工具调用与预算（选填）").press("Enter");
  await modal.getByLabel(/查询数据 · database_query/).selectOption("succeeded");
  await modal.getByLabel("查询数据操作").selectOption("query");
  await modal.getByLabel(/更新任务计划 · todo_write/).selectOption("called");
  await modal.getByLabel("两项必调工具的先后关系").selectOption("database_query");
  await modal.getByLabel("本题工具调用总上限").fill("1");
  await modal.getByText("执行前后状态（选填）").press("Enter");
  await modal.getByLabel("执行前 · 任务总数").fill("0");
  await modal.getByLabel("执行后 · 任务总数").selectOption("eq");
  await modal.getByLabel("任务总数预期值").fill("1");
  await modal.getByLabel("执行后 · 已核验任务数").selectOption("unchanged");
  await checkLayout(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await checkLayout(page);
  await press("确定");
  await expect(modal.getByRole("alert")).toContainText("必调次数之和");
  await expect(modal.getByLabel("任务总数预期值")).toHaveValue("1");
  await modal.getByLabel("本题工具调用总上限").fill("3");
  const save = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().includes("/evalops/sets"),
  );
  await press("确定");
  const payload = (await save).postDataJSON().draft.payload;
  expect(payload.expected_schema_version).toBe(3);
  expect(payload.expected).not.toHaveProperty("checks");
  expect(payload.expected.trajectory).toMatchObject({
    required_tools: [
      { name: "database_query", status: "succeeded", arguments: { op: "query" } },
      { name: "todo_write", status: "called" },
    ],
    ordering: [["database_query", "todo_write"]],
  });
  await expect(modal).toHaveCount(0);
  await press("金标准");
  await expect(modal).toContainText("保持不变");
  await press("修改");
  await expect(modal.getByLabel("查询数据操作")).toHaveValue("query");
  await expect(modal.getByLabel("执行前 · 任务总数")).toHaveValue("0");
  await expect(modal.getByLabel("任务总数预期值")).toHaveValue("1");
  await checkLayout(page);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
});

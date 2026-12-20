// 用演示数据核对已发布标准的固定版本与试验量。
let config = { target: "Agent B", repeat: "1" };
function jobs() {
  const versions = RulesUI.versions();
  const rows = versions
    .map(
      (v) => `<tr>
    <td><a href="#rules/${v.id}/${v.version}">${esc(v.name)}</a></td>
    <td>${esc(v.id)}</td><td>v${v.version}</td><td>${v.methodName}</td>
    <td>${v.schemaVersion}</td>
    <td>${v.semver}</td>
  </tr>`,
    )
    .join("");
  $("#eval-actions").innerHTML = btn("预览新建任务", "launch", "add", "primary");
  $("#page").innerHTML = `<section class="future">
    <h2>可选的已发布标准 <span class="count">演示数据</span></h2>
    <div tabindex="0" aria-label="可选的已发布标准" class="table-wrap"><table>
    <thead><tr><th>评估标准</th><th>标准 ID</th><th>内容版本</th><th>评分方法</th>
    <th>Schema 版本</th><th>语义版本</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`;
}
function launch() {
  const setOptions = [
    { id: "intent", name: "JEV 意图分流", method: "route_intent", version: 1, groups: [2, 4] },
    { id: "memory", name: "Memory Search", method: "search_memory", version: 1, groups: [3, 2] },
    { id: "search", name: "Agentic Search", method: "run_search", version: 1, groups: [0, 2] },
    { id: "answer", name: "端到端回答", method: "run_answer", version: 1, groups: [2, 4] },
  ];
  const ruleOptions = RulesUI.versions();
  const makeOption = ({ id, version, name }) =>
    `<option value="${esc(id)}@${version}">${esc(name)} · v${version}</option>`;
  show(
    "新建评测任务 · 预览",
    notice("评测集与样本数为演示数据。仅可选择方法和预期格式匹配的已发布标准。") +
      `<div class="field"><label for="set">评测集版本</label><select class="select" id="set">${setOptions.map(makeOption).join("")}</select></div>
 <div class="field"><label for="job-partition">样本分组</label><select class="select" id="job-partition"></select></div>
 <div class="field"><label for="criterion">评估标准</label><select class="select" id="criterion"></select></div>
 <div class="field"><label for="target">被测版本</label><select class="select" id="target"><option>Agent B</option><option>Agent A</option></select></div>
 <div class="field"><label for="repeat">每条试次</label><select class="select" id="repeat"><option>1</option><option>2</option><option>3</option></select></div><div class="summary" role="status" id="estimate">2 条样本 · 共 2 次试验</div>`,
    btn("取消", "close") + btn("预览任务", "plan", "arrow", "primary"),
    false,
    "#set",
  );
  $("#target").value = config.target;
  $("#repeat").value = config.repeat;
  $("#set").value = config.set || "intent@1";
  const criterion = $("#criterion");
  const group = $("#job-partition");
  const update = () => {
    const s = setOptions[$("#set").selectedIndex],
      r = ruleOptions.find((v) => v.id + "@" + v.version === criterion.value);
    const n = s.groups[Number(group.value)] || 0;
    $("#estimate").textContent =
      s.method + " · " + n + " 条样本 · 共 " + n * Number($("#repeat").value) + " 次试验";
    $('[data-do="plan"]').disabled = !n || !r;
  };
  const showGroups = (preferred) => {
    const { groups, method } = setOptions[$("#set").selectedIndex];
    const matched = ruleOptions.filter(
      (r) => r.method === method && r.methodVersion === 1 && r.expectedVersion === 1,
    );
    criterion.innerHTML = matched.map(makeOption).join("");
    if (matched.some((r) => r.id + "@" + r.version === config.rule)) criterion.value = config.rule;
    group.innerHTML = ["验证集", "测试集"]
      .map(
        (label, i) =>
          `<option value="${i}" ${groups[i] ? "" : "disabled"}>${label} · ${groups[i]} 条</option>`,
      )
      .join("");
    group.value = String(groups[preferred] ? preferred : groups[0] ? 0 : 1);
    update();
  };
  $("#set").onchange = () => showGroups();
  $("#repeat").onchange = group.onchange = $("#criterion").onchange = update;
  showGroups($("#set").value === config.set ? config.group : undefined);
}

document.addEventListener("click", (event) => {
  if (!access()) return;
  const b = event.target.closest("[data-do]");
  if (!b) return;
  switch (b.dataset.do) {
    case "launch":
      launch();
      break;
    case "plan": {
      const rule = RulesUI.versions().find((v) => v.id + "@" + v.version === $("#criterion").value);
      if (!rule) return;
      config = {
        target: $("#target").value,
        repeat: $("#repeat").value,
        set: $("#set").value,
        group: $("#job-partition").value,
        rule: $("#criterion").value,
      };
      const rows = [
        ["评测集", esc($("#set").selectedOptions[0].textContent)],
        ["样本分组", esc($("#job-partition").selectedOptions[0].textContent)],
        ["评估标准", esc($("#criterion").selectedOptions[0].textContent)],
        ["标准 ID", esc(rule.id)],
        ["内容版本", "v" + rule.version],
        ["Schema 版本", rule.schemaVersion],
        ["语义版本", rule.semver],
        ["评分方法", rule.methodName],
        ["调用方式", rule.method + " · v" + rule.methodVersion],
        ["预期格式", "v" + rule.expectedVersion],
        ["评分器", rule.grader],
        ["基线", rule.baseline],
        ["通过线", rule.pass + " 分"],
        ["被测版本", esc($("#target").value)],
        ["试验数", $("#estimate").textContent],
      ];
      show(
        "任务预览",
        notice("仅预览版本引用和试验量，不创建任务。") + pairs(rows),
        btn("返回配置", "launch", "back", "quiet") + btn("关闭", "close", "", "primary"),
      );
      break;
    }
  }
});

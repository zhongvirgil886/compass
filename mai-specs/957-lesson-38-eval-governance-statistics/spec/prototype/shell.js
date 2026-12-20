// 本课仅依赖公共原型样式，状态与标准保存在当前页面。
const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const icon = (key) => {
  const paths = {
    add: "M5 12H19M12 5V19",
    arrow: "M4 12H20M14 6L20 12 14 18",
    back: "M20 12H4M10 6L4 12 10 18",
    clipboard:
      "M9 4H6Q4 4 4 6V20Q4 22 6 22H18Q20 22 20 20V6Q20 4 18 4H15M9 2H15V6H9ZM9 14L11 16L16 11",
    score: "M3 6L5 8L9 4M12 6H21M3 13L5 15L9 11M12 13H21M3 20H21",
    check: "M4 12L9 17 20 6",
    terminal: "M3 5H21V19H3ZM7 9L10 12 7 15M13 15H17",
    book: "M12 6L3 4V18L12 20 21 18V4L12 6V20",
    search: "M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L21 21",
    panel: "M3 4H21V20H3ZM10 4V20",
    building: "M5 21V3H15V21M15 8H20V21H3M9 7H11M9 11H11M9 15H11",
    rules: "M4 3H20V21H4ZM8 8H16M8 12H12M11 16L13 18 17 14",
    split: "M4 12H9L15 6H21M9 12L15 18H21",
    graph: "M9 3H15V9H9ZM12 9V12M6 15V12H18V15M3 15H9V21H3ZM15 15H21V21H15Z",
  };
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
};
const tag = (text, kind = "muted") => `<span class="tag tag-${kind}">${text}</span>`;
const notice = (text, kind = "") =>
  `<div class="notice notice-${kind}" role="status">${text}</div>`;
const btn = (text, action, symbol = "", kind = "secondary") =>
  `<button type="button" class="btn btn-${kind}" data-do="${action}">${symbol ? icon(symbol) : ""}${text}</button>`;
const pairs = (rows) => `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
const sheet = $("#sheet");
function show(title, body, actions = "", wide = false, focus) {
  sheet.classList.toggle("wide", wide);
  sheet.innerHTML = `<div class="sheet-head between"><h2 id="sheet-title">${esc(title)}</h2>
    <button type="button" class="btn btn-quiet" aria-label="关闭抽屉" data-do="close">×</button></div>
    <div class="sheet-body">${body}</div>
    ${actions ? `<div class="sheet-foot actions">${actions}</div>` : ""}`;
  if (!sheet.open) sheet.showModal();
  (focus ? $(focus) : sheet.querySelector("button")).focus();
}
function closeSheet() {
  if (sheet.open) sheet.close();
  sheet.replaceChildren();
}
sheet.addEventListener("cancel", (e) => {
  e.preventDefault();
  closeSheet();
});
sheet.addEventListener("click", (e) => {
  if (e.target.closest('[data-do="close"]')) closeSheet();
});

const role = $("#role");
const state = $("#state");
let granted = true;
function access() {
  return (
    state.value !== "denied" &&
    (role.value === "平台管理员" || (role.value === "产品人员" && granted))
  );
}
function renderPage() {
  closeSheet();
  const [page, id, version] = location.hash.slice(1).split("/");
  const preview = page === "jobs";
  $("#avatar").textContent = role.value[0];
  $("#member").textContent = role.value;
  $("#eval-actions").replaceChildren();
  $("#tabs").hidden = !access() || state.value === "grant";
  for (const link of document.querySelectorAll("#tabs a")) {
    if (link.hash === (preview ? "#jobs" : "#rules")) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (state.value === "grant" && role.value === "平台管理员") {
    $("#page").innerHTML = `<div class="panel"><h2>产品授权</h2>
      <label class="line"><input type="checkbox" id="grant" ${granted ? "checked" : ""}>允许产品人员管理华东区域工作区的 EvalOps</label></div>`;
    $("#grant").onchange = (e) => {
      granted = e.target.checked;
    };
  } else if (!access()) {
    $("#page").innerHTML = notice("当前账号无权访问此工作区的 EvalOps。", "warning");
  } else if (preview) jobs();
  else RulesUI.render(id, version);
}
for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = icon(el.dataset.icon);
state.onchange = () => {
  if (state.value === "grant") {
    history.replaceState(null, "", "#grant");
    role.value = "平台管理员";
  }
  if (state.value === "default") history.replaceState(null, "", "#rules");
  renderPage();
};
role.onchange = () => {
  if (state.value === "grant") history.replaceState(null, "", "#rules");
  state.value = "default";
  renderPage();
};
$("#reset").onclick = () => {
  RulesUI.reset();
  config = { target: "Agent B", repeat: "1" };
  granted = true;
  role.value = "产品人员";
  state.value = "default";
  state.onchange();
};
window.addEventListener("hashchange", () => {
  if (state.value === "grant") state.value = "default";
  renderPage();
  window.scrollTo(0, 0);
});
renderPage();

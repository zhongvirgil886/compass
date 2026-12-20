(() => {
  const bank = document.querySelector(".question-bank");
  const tabs = [...bank.querySelectorAll('[role="tab"]')];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
  const filter = bank.querySelector("input");
  const status = bank.querySelector('[role="status"]');
  const empty = bank.querySelector(".question-empty");
  let active = 0;

  const normalize = (text) => text.toLowerCase().replace(/\s+/gu, "");
  function matchRows() {
    const panel = panels[active];
    const query = normalize(filter.value);
    let count = 0;
    let drafts = 0;
    for (const row of panel.querySelectorAll("tbody tr")) {
      const draft = row.querySelector(".draft");
      const title = draft ? "公开题稿" : "验证题";
      row.hidden = !normalize(title + row.textContent).includes(query);
      if (row.hidden) continue;
      count++;
      if (draft) drafts++;
    }
    status.textContent = "验证题 " + (count - drafts) + " · 公开题稿 " + drafts;
    empty.hidden = count > 0;
    panel.scrollTop = 0;
  }

  function activate(index) {
    active = index;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    filter.value = "";
    matchRows();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activate(index));
    tab.addEventListener("keydown", (event) => {
      const next = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      activate(next);
      tabs[next].focus();
    });
  });
  filter.addEventListener("input", matchRows);
  activate(0);

  // 先显示目标题所在的表，再由离线阅读器滚动到匹配行。
  function revealQuestion(hash) {
    if (!hash.startsWith("#question-")) return;
    const panel = document.getElementById(hash.slice(1))?.closest('[role="tabpanel"]');
    if (panel) activate(panels.indexOf(panel));
  }
  document.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest('a[href^="#question-"]');
      if (link) revealQuestion(link.hash);
    },
    true,
  );
  window.addEventListener("hashchange", () => revealQuestion(location.hash), true);
  revealQuestion(location.hash);
})();

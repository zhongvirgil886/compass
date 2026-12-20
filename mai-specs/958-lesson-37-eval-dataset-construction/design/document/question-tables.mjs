import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { valueSets } from "../../../../apps/web/src/contracts/evalops-values.ts";
import { assemble, inputs } from "../production/pack.mjs";
import { validation } from "../production/validation.mjs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const { topics } = JSON.parse(read("../../spec/cases/topics.json"));
const { corrections, memory, longQuestions } = JSON.parse(read("question-notes.json"));

const sets = [
  ["E01", "JEV 意图分流", "金标准 · 目标意图", 93, 60],
  ["E02", "Memory Search", "应召回的记忆", 33, 20],
  ["E03", "Agentic Search", "检索要点", 21, 12],
  ["E04", "端到端回答", "回答要点", 33, 20],
];

function label(group, code) {
  const option = valueSets[group].find((v) => v.value === code);
  assert.ok(option, group + " 未登记的特征值 " + code);
  return option.label;
}

function row(input, features, stratum, answer, draft = false) {
  const { question, context = [] } = input;
  const { domain, difficulty, risk } = features;
  const tags = [stratum, label("domain", domain), difficulty, ...risk.map((v) => label("risk", v))];
  assert.ok(question && answer && tags.every(Boolean));
  return { question, context, tags, answer, draft };
}

// 验证题使用制题脚本的可见输入。其余题位只取公开选题稿，生成器无需访问测试库。
export function questionSets() {
  const cases = new Map();
  const members = new Map();
  for (const pack of [assemble(inputs("A01")), validation().pkg]) {
    for (const item of pack.cases) cases.set(item.external_id, item);
    for (const m of pack.members) {
      assert.equal(m.partition, "validation");
      members.set(m.set_key + "-" + m.external_id, m);
    }
  }
  const intents = new Map();
  return sets.map(([code, name, heading, count, publicCount]) => {
    const questions = [];
    const drafts = [];
    for (const topic of topics) {
      const m = topic.memberships.find((member) => member.set_code === code);
      if (!m) continue;
      const id = topic.topic_id;
      const key = code + "-" + id;
      let answer = m.expected;
      if (code === "E01") {
        assert.ok(answer.includes(m.scene_id));
        answer = answer.replace(m.scene_id + " ", "");
        intents.set(m.scene_id, answer);
      }
      if (code === "E02") answer = memory[id];
      if (topic.proposed_partition === "test") {
        const context = topic.context === "无" ? [] : [topic.context];
        drafts.push(
          row({ question: topic.question, context }, topic.features, m.stratum, answer, true),
        );
        continue;
      }
      assert.equal(topic.proposed_partition, "validation");
      const { visible_input, features } = cases.get(id);
      const { stratum, proposal } = members.get(key);
      if (code === "E01") assert.equal(proposal.payload.expected.scene_id, m.scene_id);
      const context = visible_input.history.map((h) => h.text);
      questions.push(
        row(
          { question: visible_input.question, context },
          { ...features, ...corrections[key] },
          stratum,
          answer,
        ),
      );
    }
    for (const extra of longQuestions.filter((x) => x.set === code)) {
      const context = extra.turns.flatMap(([user, ai]) => ["用户　" + user, "助手　" + ai]);
      const answer =
        code === "E01"
          ? intents.get(extra.answer)
          : code === "E02"
            ? memory[extra.answer]
            : extra.answer;
      const item = row({ question: extra.question, context }, extra, extra.stratum, answer);
      item.tags.push(extra.turns.length + " 轮历史");
      questions.push(item);
    }
    assert.equal(questions.length, count, name + " 验证题缺失");
    assert.equal(drafts.length, publicCount, name + " 公开题稿缺失");
    const rows = questions.concat(drafts);
    assert.equal(new Set(rows.map((r) => r.question)).size, rows.length, name + " 题面重复");
    return { code, name, heading, rows, count, publicCount };
  });
}

const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "&#124;");
function prompt(r) {
  const history = r.context.length
    ? "<details><summary>查看前文</summary>" + r.context.map(escape).join("<br>") + "</details>"
    : "";
  return escape(r.question) + history;
}

export function tablesMarkdown(groups) {
  return groups
    .map(({ name, heading, rows }) =>
      [
        "### " + name + " · " + rows.length + " 题",
        "",
        "| 用户问题 | 核心特征 | " + heading + " |",
        "| --- | --- | --- |",
        ...rows.map(
          (r) =>
            "| " +
            (r.draft ? "〔公开题稿〕" : "") +
            prompt(r) +
            " | " +
            r.tags.map(escape).join(" · ") +
            " | " +
            escape(r.answer) +
            " |",
        ),
      ].join("\n"),
    )
    .join("\n\n");
}

function table({ code, name, heading, rows }, index) {
  const body = rows
    .map((r, i) => {
      const tags = r.tags.map((tag) => "<span>" + escape(tag) + "</span>").join("");
      const draft = r.draft ? '<small class="draft">公开题稿</small>' : "";
      const [category, intent] = r.answer.split(" / ");
      const answer =
        code === "E01"
          ? `<small>${escape(category)}</small><strong>${escape(intent)}</strong>`
          : escape(r.answer);
      return `<tr id="question-${code}-${i}"><td>${draft}${prompt(r)}</td><td><div class="question-tags">${tags}</div></td><td data-label="${heading}">${answer}</td></tr>`;
    })
    .join("\n");
  return `<div role="tabpanel" id="panel-${code}" aria-labelledby="tab-${code}" tabindex="0"${index ? " hidden" : ""}>
    <table aria-label="${name}">
      <caption>${name} · ${rows.length} 题</caption>
      <thead><tr><th scope="col">用户问题</th><th scope="col">核心特征</th><th scope="col">${heading}</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

export function addTables(html, groups) {
  const tabs = groups
    .map(
      ({ code, name, rows }, i) =>
        `<button type="button" role="tab" id="tab-${code}" aria-controls="panel-${code}" aria-selected="${!i}" tabindex="${i ? -1 : 0}">${name} <span>${rows.length}</span></button>`,
    )
    .join("");
  const content = `<div class="question-bank">
    <div role="tablist" aria-label="选择评测集">${tabs}</div>
    <div class="question-tools">
      <input type="search" aria-label="筛选当前评测集" placeholder="搜索问题、标签或答案" />
      <span role="status"></span>
    </div>
    ${groups.map(table).join("\n")}
    <p class="question-empty" hidden>没有匹配的题目，换个关键词试试。</p>
  </div>`;
  const entries = groups.flatMap(({ code, name, rows }) =>
    rows.map((r, i) => ({
      id: `question-${code}-${i}`,
      title: name + (r.draft ? " · 公开题稿" : " · 验证题"),
      text: [r.question, ...r.tags, r.answer].join(" "),
    })),
  );
  const data = /(<script type="application\/json" id="document-data">)([\s\S]*?)(<\/script>)/u;
  assert.ok(html.includes("<p>QUESTION_TABLES</p>") && data.test(html));
  return html
    .replace(data, (_, start, json, end) => {
      const index = JSON.parse(json);
      index.search.push(...entries);
      return start + JSON.stringify(index).replaceAll("<", "\\u003c") + end;
    })
    .replace("<p>QUESTION_TABLES</p>", () => "<!-- prettier-ignore -->" + content)
    .replace(
      "</head>",
      () => "<!-- prettier-ignore --><style>" + read("question-tables.css") + "</style></head>",
    )
    .replace(
      "</body>",
      () => "<!-- prettier-ignore --><script>" + read("question-tabs.js") + "</script></body>",
    );
}

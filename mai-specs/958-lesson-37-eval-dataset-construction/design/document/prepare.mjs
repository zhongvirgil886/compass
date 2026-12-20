import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderCourseEdition } from "../../../../scripts/course-design/reader.mjs";
import { assemble, inputs } from "../production/pack.mjs";
import "./check-storage.mjs";
import { drawings } from "./figures.mjs";

const at = (name) => new URL(name, import.meta.url);
const read = (name) => readFileSync(at(name), "utf8");
const edition = JSON.parse(read("edition.json"));
const fence = String.fromCharCode(96).repeat(3);
const code = (lang, label, content) =>
  [fence + lang + " " + label, content.trimEnd(), fence].join("\n");

// 同一道公开验证题贯穿建集、回放、复核和发布。数据库分配的标识与时间用演示值。
const pack = assemble(inputs("A01"));
const sample = pack.cases.find((item) => item.external_id === "C008");
const member = pack.members.find(
  (m) => m.external_id === sample.external_id && m.set_key === "E01",
);
const set = pack.sets.find((s) => s.set_key === member.set_key);
const { plan, invocation, name, description, purposes, sampling_goal, tags } = set;
const { environment, script, proposal, partition } = member;
const { visible_input } = sample;
const uuid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const scope = { tenant_id: uuid(1), workspace_id: uuid(2), set_id: uuid(3) };
const source = { case_id: uuid(4), case_version: 1 };
const actor = uuid(5);
const replay = { visible_input, labels: {}, environment, script };
const examples = {
  plan: ["集合的三列 JSONB", { plan, invocation, review_policy: { graded: true } }],
  input: ["成员的四列 JSONB", replay],
  proposal: [
    "候选建议的三列 JSONB",
    {
      payload: proposal.payload,
      evidence_refs: proposal.evidence_refs,
      checks: proposal.checks,
    },
  ],
  snapshot: ["判定稿的 material_snapshot", { ...source, ...replay }],
  manifest: [
    "冻结清单 manifest · 单成员演示",
    {
      schema_version: 1,
      ...scope,
      version: 1,
      revision: 4,
      status: "frozen",
      name,
      description,
      purposes,
      sampling_goal,
      tags,
      created_by: actor,
      created_at: "2026-12-17T02:00:00.000Z",
      members: [{ ...source, partition, added_by: actor, added_at: "2026-12-17T02:05:00.000Z" }],
    },
  ],
};

const blocks = new Map();
for (const [, name, title, body] of read("storage.ts").matchAll(
  /^\/\/ @(\w+) (.+)\n([\s\S]*?)(?=^\/\/ @|$(?![\s\S]))/gm,
)) {
  assert.ok(!blocks.has(name), "重复的结构名 " + name);
  blocks.set(name, code("typescript", title, body));
}
const guide = read("reading.md").replace(
  /^\{\{(figure|storage|example):([\w.-]+)\}\}$/gm,
  (_, kind, name) => {
    if (kind === "storage") {
      const snippet = blocks.get(name);
      assert.ok(snippet, "未找到存储结构 " + name);
      blocks.delete(name);
      return snippet;
    }
    if (kind === "example") {
      const [title, data] = examples[name];
      return code("json", title, JSON.stringify(data, null, 2));
    }
    const { title, svg } = drawings[name];
    return code("diagram-svg", title, svg);
  },
);
assert.equal(blocks.size, 0, "存储字段未全部装入阅读稿");
if (guide.includes("{{")) throw new Error("检查阅读稿中尚未解析的图表或存储结构。");
writeFileSync(at(edition.guide), guide);

// 四级标题是补充资料。保留标题锚点，读者检索字段后可直接展开对应资料。
const file = await renderCourseEdition(fileURLToPath(at("edition.json")));
const html = read(edition.output).replace(
  /<h4 id="(section-\d+)">(.+?)<\/h4>\s*([\s\S]*?)(?=<h[234] |<\/article>)/g,
  (_, id, title, body) =>
    '<details class="storage-detail"><summary id="' +
    id +
    '">' +
    title +
    "</summary>" +
    body +
    "</details>\n",
);
const style = `<style>
  .storage-detail { border: 1px solid var(--line); border-radius: 9px; background: var(--surface); margin: 12px 0 22px; }
  .storage-detail summary { padding: 13px 16px; color: var(--green); font-weight: 600; scroll-margin-top: 16px; }
  .storage-detail > p { margin: 4px 16px 14px; color: var(--muted); }
  .storage-detail .code-block { margin: 0 0 10px; border-radius: 0; }
  .storage-detail .code-block:last-child { margin-bottom: 0; border-radius: 0 0 8px 8px; }
  .document .code-bar > span { font-size: 13px; }
  .document .hljs-comment { color: #b4c5af; }
  .document h3 { scroll-margin-top: 12px; }
  @media screen and (max-width: 840px) {
    .document .code-block pre > code { min-width: 0; }
    .document .code-line {
      display: grid;
      grid-template-columns: 3ch minmax(0, 1fr);
      gap: 12px;
      padding-inline: 6px 12px;
      min-height: 1.85em;
    }
    .document .line-num { width: auto; margin: 0; }
    .document .line-content { white-space: pre-wrap; overflow-wrap: anywhere; }
    .document .code-block pre { font-size: 13px; }
    .document .hljs-comment { font-style: normal; }
  }
  @media print {
    .storage-detail::details-content { display: block; content-visibility: visible; }
    .document .hljs-comment { color: #385349; }
  }
</style>`;
writeFileSync(file, html.replace("</head>", style + "</head>"));
execFileSync(
  "pnpm",
  [
    "exec",
    "prettier",
    "--write",
    "--ignore-path",
    "/dev/null",
    fileURLToPath(at(edition.guide)),
    file,
  ],
  { stdio: "inherit" },
);

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderCourseEdition } from "../../../../scripts/course-design/reader.mjs";
import { addTables, questionSets, tablesMarkdown } from "./question-tables.mjs";

// 提示词按自然语言排版，图表源码继续使用课程阅读器的等宽样式。
function formatPrompts(html, label) {
  const styles = `<style>
    .document .prompt { background: var(--surface); color: var(--ink); border-color: var(--line); }
    .prompt .code-bar { background: var(--soft); border-color: var(--line); flex-wrap: nowrap; }
    .prompt .code-bar > span { color: var(--green); font: 600 15px/1.55 var(--sans); }
    .prompt .code-tools button { background: var(--surface); color: var(--green); border-color: var(--line); }
    .prompt pre { padding: 16px; max-height: none; }
    .prompt pre > code { min-width: 0; font: 15px/1.9 var(--sans); }
    .prompt .line-num { display: none; }
    .prompt .code-line { padding-right: 0; min-height: 1em; }
    .prompt .line-content { white-space: pre-wrap; overflow-wrap: anywhere; }
    .document blockquote { margin: 14px 0; border-left: 3px solid var(--green); padding: 4px 18px; }
    .document blockquote p { margin: 0; line-height: 1.85; }
    .document .reply { padding: 10px 16px; font-size: 14px; color: var(--muted); background: var(--soft); border-radius: 8px; }
    .document .prompt .code-bar > span { white-space: normal; }
    .prompt .code-tools { flex: none; }
  </style>`;
  return html
    .replace("第 37 课 · 技术方案", "第 37 课 · " + label)
    .replace("检索设计与代码", "检索对话与评测题")
    .replace("搜索章节、类型或设计内容", "搜索章节、问题或标签")
    .replace("输入章节、类型或关键词…", "输入章节、问题或标签…")
    .replace("代码已复制", "已复制到剪贴板")
    .replace("请选中代码后复制", "请选中内容后复制")
    .replace("</head>", styles + "</head>")
    .replaceAll("<p><strong>AI 回复摘要</strong>", '<p class="reply"><strong>AI 回复摘要</strong>')
    .replace(/<div class="code-block" id="code-\d+">.*?<\/div><\/div><pre/gu, (bar) => {
      if (!/<span>[^<]+ · text \/ \d+ LINES<\/span>/u.test(bar) || bar.includes("图表源"))
        return bar;
      return bar
        .replace('class="code-block"', 'class="code-block prompt"')
        .replace(/ · text \/ \d+ LINES/u, "")
        .replace("复制代码", "复制提示词");
    });
}

// 让课程阅读器接管标题和导语。仓库内的资料链接只在 Markdown 页头展示。
const source = fileURLToPath(new URL("../AI_DATASET_GUIDE.md", import.meta.url));
const markdown = await readFile(source, "utf8");
const groups = questionSets();
const body = markdown.replace(
  /<!-- lesson37-question-tables -->\s*<!-- prettier-ignore-start -->[\s\S]*?<!-- prettier-ignore-end -->\s*$/u,
  "QUESTION_TABLES\n",
);
if (body === markdown) throw new Error("缺少文末题表生成区域。");
const fullGuide = body.replace("QUESTION_TABLES", () =>
  [
    "<!-- lesson37-question-tables -->\n<!-- prettier-ignore-start -->",
    tablesMarkdown(groups),
    "<!-- prettier-ignore-end -->",
  ].join("\n\n"),
);
const header = /^# 第 37 课｜(.+)\n\n(.+)\n\n\[.+\n\n(?=## )/u.exec(markdown);
if (!header) throw new Error("请核对指南的标题、导语与资料导航。");
const directory = await mkdtemp(join(tmpdir(), "compass-lesson37-guide-"));
try {
  const guide = join(directory, "guide.md");
  const edition = join(directory, "edition.json");
  const config = {
    lesson: 37,
    title: header[1],
    subtitle: header[2],
    brand: "Compass",
    label: "评测集构建指南",
    source,
    guide,
    output: source.replace(/\.md$/u, ".html"),
  };
  await writeFile(guide, body.slice(header[0].length));
  await writeFile(edition, JSON.stringify(config));
  const file = await renderCourseEdition(edition);
  const html = formatPrompts(await readFile(file, "utf8"), config.label);
  await writeFile(file, addTables(html, groups));
  if (fullGuide !== markdown) await writeFile(source, fullGuide);
  execFileSync("pnpm", ["exec", "prettier", "--write", "--ignore-path", "/dev/null", file], {
    stdio: "inherit",
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}

// 只读取 Web 迁移和契约。阅读版类型保持独立，避免文档依赖运行中的应用或数据库。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import caseSchema from "../../../../apps/web/src/contracts/case-v2.schema.ts";

const web = new URL("../../../../apps/web/", import.meta.url);
const load = createRequire(new URL("package.json", web));
const ts = load("typescript");
const sql = readFileSync(new URL("db/main/migrations/0014_evalops_sets.sql", web), "utf8");
const contracts = (name) =>
  load("./src/server/modules/evalops/sets/" + name + ".schema.json").$defs;

const file = fileURLToPath(new URL("storage.ts", import.meta.url));
const program = ts.createProgram([file], {
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
  target: ts.ScriptTarget.ESNext,
});
const errors = ts.getPreEmitDiagnostics(program);
assert.equal(
  errors.length,
  0,
  errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, "\n")).join("\n"),
);
const checker = program.getTypeChecker();
const types = new Map(
  program
    .getSourceFile(file)
    .statements.filter(ts.isTypeAliasDeclaration)
    .map((node) => [node.name.text, checker.getTypeAtLocation(node)]),
);

const tables = {
  SetRow: "set",
  MemberRow: "set_member",
  ProposalRow: "gold_proposal",
  GoldRow: "gold_standard",
  GoldRevision: "gold_revision",
  GoldReview: "gold_review",
  ReleaseRow: "set_release",
  ReleaseMember: "set_release_member",
};
for (const [type, table] of Object.entries(tables)) {
  const body = sql.split("CREATE TABLE web.evalops_" + table + " (\n")[1].split("\n);")[0];
  const cols = [...body.matchAll(/^  ([a-z_]+) (.+)$/gm)];
  const fields = checker.getPropertiesOfType(types.get(type));
  assert.deepEqual(fields.map((f) => f.name).sort(), cols.map(([, key]) => key).sort(), table);
  for (const [, key, definition] of cols) {
    const prop = fields.find((f) => f.name === key);
    const value = checker.getTypeOfSymbolAtLocation(prop, prop.valueDeclaration);
    const nullable = checker.isTypeAssignableTo(checker.getNullType(), value);
    assert.equal(nullable, !/NOT NULL|PRIMARY KEY/.test(definition), table + "." + key);
  }
}

const variants = (t) => (t.isUnion() ? t.types : [t]);
function keys(type, schema, extra = [], candidates = variants(types.get(type))) {
  const props = new Set(
    candidates.flatMap((t) => checker.getPropertiesOfType(t).map((f) => f.name)),
  );
  assert.deepEqual([...props].sort(), [...Object.keys(schema.properties), ...extra].sort(), type);
}
const p = contracts("offline-package-v1");
keys("Plan", p.set.properties.plan);
keys("Invocation", p.set.properties.invocation);
keys("VisibleInput", p.case.properties.visible_input);
keys("ReplayEnvironment", p.environment, ["history_status"]);
keys("ScriptEvent", p.event);
keys("OfflineFeatures", p.features);
keys("RunFeatures", caseSchema.$defs.features);
keys("MetricCheck", caseSchema.$defs.metricCheck);
const manifest = JSON.parse(
  readFileSync(new URL("../../spec/schema/set-v1.schema.json", import.meta.url), "utf8"),
);
keys("Manifest", manifest);

const v1 = contracts("gold-expected-v1");
keys("ManualExpected", v1.manual);
keys("NumericFact", v1.fact);
keys("Checkpoint", v1.checkpoint);
keys("MemoryItem", v1.item);
// 第 37 课检查点提供 v1。整合版的 Web 工程另有 v2，存在时一并核对。
const versions = [[v1, "Expected"]];
if (existsSync(new URL("src/server/modules/evalops/sets/gold-expected-v2.schema.json", web))) {
  const v2 = contracts("gold-expected-v2");
  keys("ExpectedCheck", v2.checks.items);
  keys("ExpectedAction", v2.expected_action);
  versions.push([v2, "V2"]);
} else {
  console.log("当前 Web 工程仅提供 v1 契约，未校验整合版的 v2 扩展。");
}
for (const [schema, suffix] of versions) {
  keys("Intent" + suffix, schema.route_intent);
  keys("Memory" + suffix, schema.search_memory);
  keys("Search" + suffix, schema.run_search);
  const name = "Answer" + suffix;
  const answers = variants(types.get(name));
  for (const body of schema.run_answer.oneOf) {
    const group = answers.filter((type) => {
      const terminal = checker.getPropertyOfType(type, "terminal");
      if (!terminal) return !body.properties.terminal;
      const kind = checker.getTypeOfSymbolAtLocation(terminal, terminal.valueDeclaration);
      return kind.value === "delivered" ? !!body.properties.facts : !!body.properties.trigger;
    });
    keys(name, body, [], group);
  }
}
const checked = versions.length === 2 ? "v1、v2" : "v1";
console.log(
  `已核对 8 张表的列名、可空性，以及建集、回放、特征、清单和 ${checked} 预期正文的字段。`,
);

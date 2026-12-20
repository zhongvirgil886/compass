import Ajv2020 from "ajv/dist/2020.js";
import schema from "./evalops-standard-v2.schema.json";
import * as legacy from "./evalops-scoring";
import type { Criterion, Definition as Legacy, StandardMethod } from "./evalops-scoring";

export type Item = { id: string; name: string };
export type Metric = Item & { weight: number };
export type Scoring =
  | Extract<Legacy["scoring"], { kind: "match" | "rubric" }>
  | { kind: "weighted"; metrics: Metric[]; pass_score: number }
  | { kind: "checklist"; items: Item[]; pass_score: number };
export type Kind = Scoring["kind"];
export type GenericDefinition = Pick<Legacy, "name" | "semver" | "description" | "change_note"> & {
  schema_version: 2;
  sample_pack?: string;
  // 固定的通用协议标识，供存储层校验版本血缘。调用方法由任务读取冻结集后确定。
  method: "generic";
  baseline: "compass.core@1.0.0";
  grader: "generic@1.0.0";
  scoring: Scoring;
};
export type Definition = Legacy | GenericDefinition;

export function scoringKey(d: Definition): Kind {
  const kind = d.scoring.kind;
  return kind === "retrieval" ? "weighted" : kind === "coverage" ? "checklist" : kind;
}
export const metricNames = { recall: "召回率", precision: "精确率", order: "排序正确率" };
const metricKeys = Object.keys(metricNames) as (keyof typeof metricNames)[];
export function blankStandard(kind: Kind): GenericDefinition {
  const scores: Record<Kind, Scoring> = {
    match: { kind: "match", stage: "final", pass_score: 100 },
    rubric: {
      kind: "rubric",
      pass_score: 80,
      criteria: [{ id: "criterion_1", name: "", weight: 100, levels: ["", "", ""] }],
    },
    weighted: {
      kind: "weighted",
      pass_score: 80,
      metrics: [
        { id: "metric_1", name: "", weight: 50 },
        { id: "metric_2", name: "", weight: 50 },
      ],
    },
    checklist: { kind: "checklist", pass_score: 100, items: [{ id: "item_1", name: "" }] },
  };
  return {
    schema_version: 2,
    method: "generic",
    baseline: "compass.core@1.0.0",
    grader: "generic@1.0.0",
    semver: "1.0.0",
    name: "",
    description: "",
    change_note: "首次发布",
    scoring: scores[kind],
  };
}

export function fromTemplate(key: StandardMethod): GenericDefinition {
  const { name, description, scoring: s } = structuredClone(legacy.standardTemplates[key]);
  if (s.kind === "coverage") throw Error("历史版本仅供回看");
  const scoring: Scoring =
    s.kind === "retrieval"
      ? {
          kind: "weighted",
          pass_score: s.pass_score,
          metrics: metricKeys.map((id) => ({ id, name: metricNames[id], weight: s.weights[id] })),
        }
      : s;
  // 通用表单只保存计分参数，验收说明随锁定的示例版本读取。
  if (scoring.kind === "rubric") delete scoring.guidance;
  const sample_pack = legacy.standardExamples.find(
    (x) => x.definition === legacy.standardTemplates[key],
  )!.standard_id;
  return { ...blankStandard(scoring.kind), name, description, scoring, sample_pack };
}

export function entriesOf(s: Scoring): Item[] {
  switch (s.kind) {
    case "match":
      return [];
    case "rubric":
      return s.criteria;
    case "weighted":
      return s.metrics;
    case "checklist":
      return s.items;
  }
}

const validate = new Ajv2020({ strict: true, ownProperties: true }).compile<GenericDefinition>(
  schema,
);
const unique = (a: string[]) => new Set(a.map((s) => s.trim())).size === a.length;
export function definitionError(input: unknown): string | null {
  if (
    !input ||
    typeof input !== "object" ||
    !("schema_version" in input) ||
    input.schema_version !== 2
  )
    return legacy.definitionError(input);
  if (!validate(input)) return "请核对评分方法、必填内容和分值范围。";
  const s = input.scoring;
  if (
    input.sample_pack &&
    !legacy.standardExamples.some(
      (x) => x.standard_id === input.sample_pack && scoringKey(x.definition) === s.kind,
    )
  )
    return "试评样例与评分方法不一致。";
  const rows = entriesOf(s);
  if (
    !unique(rows.map((x) => x.id)) ||
    !unique(rows.map((x) => x.name)) ||
    rows.some((x) => Object.hasOwn(Object.prototype, x.id))
  )
    return "请使用不同的评分项名称和有效的唯一标识。";
  if (s.kind === "rubric" && s.criteria.some((x) => !unique(x.levels)))
    return "同一维度的三档描述须各不相同。";
  if (s.kind === "weighted" || s.kind === "rubric") {
    const parts = s.kind === "weighted" ? s.metrics : s.criteria;
    if (parts.reduce((sum, x) => sum + x.weight, 0) !== 100) return "权重之和须为 100%。";
  }
  return null;
}
export function validDefinition(input: unknown): input is Definition {
  return definitionError(input) === null;
}

export function isRetrieval(s: Definition["scoring"]): s is Extract<Scoring, { kind: "weighted" }> {
  return (
    s.kind === "weighted" &&
    s.metrics.length === metricKeys.length &&
    metricKeys.every((id) => s.metrics.some((m) => m.id === id && m.name === metricNames[id]))
  );
}
export function retrievalDefinition(s: Extract<Scoring, { kind: "weighted" }>): Legacy {
  const weights = Object.fromEntries(s.metrics.map((m) => [m.id, m.weight])) as Record<
    keyof typeof metricNames,
    number
  >;
  return {
    ...legacy.standardTemplates.search_memory,
    scoring: { kind: "retrieval", weights, pass_score: s.pass_score },
  };
}
function sameItems(a: Item[], b: Item[]) {
  return a.length === b.length && a.every((x, i) => x.id === b[i].id && x.name === b[i].name);
}
function sameLevels(a: Criterion[], b: Criterion[]) {
  return sameItems(a, b) && a.every((x, i) => x.levels.every((text, j) => text === b[i].levels[j]));
}

// 仅用于复用既有合成试评、校准和重评数据，任务绑定不读取样例来源。
export function exampleDefinition(d: Definition): Legacy | null {
  if (d.schema_version === 1) return d;
  const s = d.scoring;
  const t = legacy.standardTemplates;
  const meta = {
    name: d.name,
    description: d.description,
    change_note: d.change_note,
    semver: d.semver,
  };
  if (s.kind === "match" && d.sample_pack === "jev")
    return { ...t.route_intent, ...meta, scoring: s };
  if (isRetrieval(s)) return { ...retrievalDefinition(s), ...meta };
  if (s.kind === "rubric") {
    for (const { definition: base } of legacy.standardExamples.filter((x) => x.version === 1)) {
      const b = base.scoring;
      if (
        b.kind === "rubric" &&
        b.not_applicable === s.not_applicable &&
        sameItems(b.criteria, s.criteria)
      )
        return { ...base, ...meta, scoring: { ...b, ...s } };
    }
  }
  return null;
}

export function definitionDiff(latest: Definition | null, next: Definition): legacy.DefinitionDiff {
  if (!latest)
    return { semver: "1.0.0", level: "initial", changes: ["首次发布"], anchorsChanged: false };
  if (latest.schema_version === 1 && next.schema_version === 1)
    return legacy.definitionDiff(latest, next);
  if (latest.schema_version !== 2 || next.schema_version !== 2) throw Error("标准版本协议不一致");
  const a = latest.scoring,
    b = next.scoring;
  const changes: string[] = [];
  if (latest.name !== next.name) changes.push("标准名称");
  if (latest.description !== next.description) changes.push("检查目标");
  if (latest.sample_pack !== next.sample_pack) changes.push("试评样例");
  const texts = changes.length;
  if (a.kind !== b.kind) changes.push("评分方法");
  if (a.pass_score !== b.pass_score) changes.push(`通过线 ${a.pass_score} → ${b.pass_score}`);
  if (a.kind === "match" && b.kind === "match" && a.stage !== b.stage) changes.push("计分阶段");
  if (!sameItems(entriesOf(a), entriesOf(b))) changes.push("评分项或名称");
  const anchorsChanged =
    a.kind === "rubric" && b.kind === "rubric" && !sameLevels(a.criteria, b.criteria);
  if (anchorsChanged) changes.push("量规档位");
  if (a.kind === "rubric" && b.kind === "rubric" && a.not_applicable !== b.not_applicable)
    changes.push("不适用项处理");
  const weights = (s: Scoring): Metric[] =>
    s.kind === "rubric" ? s.criteria : s.kind === "weighted" ? s.metrics : [];
  for (const row of weights(b)) {
    const old = weights(a).find((x) => x.id === row.id);
    if (old && old.weight !== row.weight)
      changes.push(`${row.name}权重 ${old.weight} → ${row.weight}`);
  }
  const level = changes.length > texts ? "major" : texts ? "patch" : "none";
  const [major, minor, patch] = latest.semver.split(".").map(BigInt);
  const semver =
    level === "major"
      ? `${major + 1n}.0.0`
      : level === "patch"
        ? `${major}.${minor}.${patch + 1n}`
        : latest.semver;
  return { level, changes, anchorsChanged, semver };
}

// 冻结集的调用协议与标准模板分别登记。
export const supportedInvocations: Record<StandardMethod, number> = {
  route_intent: 1,
  search_memory: 1,
  run_search: 1,
  run_answer: 1,
};
export function canBind(d: Definition, method: string, version: number): method is StandardMethod {
  if (
    !Object.hasOwn(supportedInvocations, method) ||
    supportedInvocations[method as StandardMethod] !== version
  )
    return false;
  if (d.schema_version === 1)
    return d.method === method && d.method_version === version && d.expected_schema_version === 1;
  return d.scoring.kind !== "match" || d.scoring.stage !== "initial" || method === "route_intent";
}

type Invocation = { method: string; version: number };
export function compatible(
  i: Invocation,
  g: { method: string; method_version: number; expected_schema_version: number },
  d: Definition,
) {
  return (
    canBind(d, i.method, i.version) &&
    g.method === i.method &&
    g.method_version === i.version &&
    g.expected_schema_version === 1
  );
}

export function scoreInput(d: Definition, method: string) {
  if (d.schema_version === 1) return d.scoring.kind === "rubric" ? "逐维定档" : "自动核对金标";
  const s = d.scoring;
  if (s.kind === "match") return "自动核对金标";
  if (s.kind === "rubric") return "按量规逐维定档";
  if (s.kind === "checklist") return "逐项确认是否满足";
  return method === "search_memory" && isRetrieval(s)
    ? "自动计算检索指标"
    : "逐项提供 0–100 分的指标值";
}

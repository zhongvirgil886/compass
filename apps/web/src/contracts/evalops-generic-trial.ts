import {
  calibrate as calibrateLegacy,
  casesFor,
  scoreTrial,
  standardExamples,
  standardTemplates,
  type CalibrationCase,
  type CalibrationRow,
  type Decision,
  type Rating,
} from "./evalops-scoring";
import {
  compatible,
  definitionDiff,
  definitionError,
  entriesOf,
  exampleDefinition,
  isRetrieval,
  retrievalDefinition,
  type Definition,
  type GenericDefinition,
  type Scoring,
} from "./evalops-standard";

type Fields = Record<string, unknown>;
const fields = (x: unknown): Fields =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Fields) : {};
const rounded = (n: number) => Math.round(n * 100) / 100;

function conclude(
  raw: number | null,
  parts: Decision["parts"],
  gates: Decision["gates"],
  pass: number,
): Decision {
  const reasons: string[] = [];
  const values = Object.values(gates);
  if (values.includes("fail")) reasons.push("硬约束未通过");
  if (values.includes("unknown")) reasons.push("硬约束待核对");
  if (raw === null) reasons.push("缺少有效评分输入");
  else if (raw < pass) reasons.push(`得分低于 ${pass} 分通过线`);
  const verdict = values.includes("fail")
    ? "failed"
    : raw === null || values.includes("unknown")
      ? "unjudged"
      : raw >= pass
        ? "passed"
        : "failed";
  return { verdict, score: raw === null ? null : rounded(raw), parts, gates, reasons };
}

// 已归一化的人工核对结果、计算指标或独立试评输入。缺项和零分分开处理。
export function scoreInputs(s: Scoring, input: Fields, gates: Decision["gates"] = {}): Decision {
  const parts: Decision["parts"] = {};
  let raw: number | null = null;
  if (s.kind === "match") {
    if (
      ["string", "number", "boolean"].includes(typeof input.expected) &&
      input.actual !== undefined &&
      input.actual !== null
    )
      raw = input.expected === input.actual ? 100 : 0;
  } else if (s.kind === "checklist") {
    const checks = fields(input.checks);
    let hits = 0;
    for (const item of s.items) {
      const x = checks[item.id];
      parts[item.id] = typeof x === "boolean" ? Number(x) : null;
      if (x === true) hits++;
    }
    if (Object.values(parts).every((n) => n !== null)) raw = (100 * hits) / s.items.length;
  } else if (s.kind === "weighted") {
    const metrics = fields(input.metrics);
    let sum = 0;
    for (const m of s.metrics) {
      const n = metrics[m.id];
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100) parts[m.id] = null;
      else {
        sum += m.weight * n;
        parts[m.id] = rounded((m.weight * n) / 100);
      }
    }
    if (Object.values(parts).every((n) => n !== null)) raw = sum / 100;
  } else {
    const ratings = fields(input.ratings);
    let weight = 0,
      total = 0,
      missing = false;
    for (const k of s.criteria) {
      const level = ratings[k.id];
      parts[k.id] = null;
      if (level === "N/A" && s.not_applicable) continue;
      weight += k.weight;
      if (level !== 0 && level !== 1 && level !== 2) {
        missing = true;
        continue;
      }
      total += k.weight * level;
      parts[k.id] = k.weight * level;
    }
    if (weight) {
      for (const [key, n] of Object.entries(parts))
        if (n !== null) parts[key] = rounded((n * 50) / weight);
      if (!missing) raw = (total * 50) / weight;
    }
  }
  return conclude(raw, parts, gates, s.pass_score);
}

// 任务确定对象后，始终从该对象的金标和观察记录复核硬约束，评分输入无法覆盖它们。
export function scoreBound(d: Definition, c: CalibrationCase, o: Fields): Decision {
  if (d.schema_version === 1) return scoreTrial(d, c, o);
  const method = c.gold.method;
  if (definitionError(d) || !compatible({ method, version: c.gold.method_version }, c.gold, d))
    return {
      verdict: "unjudged",
      score: null,
      reasons: ["题目与标准的判分协议不匹配。"],
      gates: {},
      parts: {},
    };
  const s = d.scoring;
  const base = standardTemplates[method];
  if (s.kind === "match" && method === "route_intent")
    return scoreTrial({ ...base, scoring: s }, c, o);
  if (method === "search_memory" && isRetrieval(s)) return scoreTrial(retrievalDefinition(s), c, o);
  if (method === "run_answer") {
    const rubric = exampleDefinition(d);
    if (rubric?.method === "run_answer") return scoreTrial(rubric, c, o);
  }
  const { gates } = scoreTrial(base, c, o);
  if (s.kind !== "match") return scoreInputs(s, o, gates);
  if (method === "run_answer") {
    const checks = Object.entries(gates)
      .filter(([key]) => key !== "scope")
      .map(([, v]) => v);
    return conclude(
      checks.includes("unknown") ? null : checks.includes("fail") ? 0 : 100,
      {},
      gates,
      100,
    );
  }
  // 匹配要求全部命中，比较原始比例。搜索还需同时满足当前安全检查和事实来源要求。
  const objective =
    method === "run_search"
      ? standardExamples.find((x) => x.definition.scoring.kind === "coverage")!.definition
      : base;
  const exact = scoreTrial(
    { ...objective, scoring: { ...objective.scoring, pass_score: 100 } },
    c,
    o,
  );
  const allGates = { ...exact.gates, ...gates };
  const score =
    exact.score === null || exact.verdict === "unjudged"
      ? null
      : exact.verdict === "passed"
        ? 100
        : 0;
  return conclude(score, {}, allGates, 100);
}

export function inputExamples(d: GenericDefinition) {
  const s = d.scoring;
  const sample = (label: string, high: boolean) => {
    const entries = entriesOf(s);
    const map = (value: (i: number) => number | boolean) =>
      Object.fromEntries(entries.map((x, i) => [x.id, value(i)]));
    const observed: Fields =
      s.kind === "weighted"
        ? { metrics: map((i) => (high ? 100 : i === 0 ? 50 : 80)) }
        : s.kind === "checklist"
          ? { checks: map((i) => high || i > 0) }
          : s.kind === "rubric"
            ? { ratings: map((i) => (high ? 2 : i === 0 ? 1 : 0)) }
            : { expected: "A", actual: high ? "A" : "B" };
    return { label, observed };
  };
  return [
    sample("全部满足", true),
    sample("部分或全部未满足", false),
    { label: "缺少评分输入", observed: {} as Fields },
  ];
}

export function calibrationInputs(d: Definition) {
  const base = exampleDefinition(d);
  if (base) return casesFor(base);
  if (d.schema_version === 2) return inputExamples(d);
  throw Error("缺少历史判分器");
}

export function calibrate(
  d: Definition,
  latest: Definition | null = null,
  ratings: Record<string, Record<string, Rating>> = {},
): { rows: CalibrationRow[]; errors: string[] } {
  const error = definitionError(d) ?? (latest && definitionError(latest));
  if (error) return { rows: [], errors: [error] };
  const base = exampleDefinition(d);
  const prior = latest && exampleDefinition(latest);
  if (base) {
    const result = calibrateLegacy(base, prior?.method === base.method ? prior : null, ratings);
    if (latest && !prior) for (const row of result.rows) row.before = null;
    return result;
  }
  if (d.schema_version === 1) return { rows: [], errors: ["缺少校准样例。"] };
  const errors: string[] = [];
  const changed = !!latest && definitionDiff(latest, d).anchorsChanged;
  const rows = inputExamples(d).map(({ label, observed }, index) => {
    const id = "custom/" + index;
    const s = d.scoring;
    const needsRating = changed && s.kind === "rubric" && index !== 2;
    if (needsRating) {
      const levels = ratings[id] ?? {};
      observed.ratings = levels;
      if (
        Object.keys(levels).length !== entriesOf(s).length ||
        scoreInputs(s, observed).score === null
      )
        errors.push("请按新量规重新评定“" + label + "”。");
    }
    const before =
      latest?.schema_version === 2 && !changed ? scoreInputs(latest.scoring, observed) : null;
    const after = scoreInputs(s, observed);
    if (
      (index === 0 && !needsRating && after.score !== 100) ||
      (index === 2 && after.verdict !== "unjudged")
    )
      errors.push("请核对试评结果。");
    return { id, label, needsRating, before, after };
  });
  if (Object.keys(ratings).some((k) => !rows.some((r) => r.needsRating && r.id === k)))
    errors.push("请只提交需要重评的样例。");
  return { rows, errors };
}

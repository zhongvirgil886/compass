import { expect, it } from "vitest";
import {
  calibrationCases,
  standardTemplates,
  type StandardMethod,
} from "@/contracts/evalops-scoring";
import {
  blankStandard,
  canBind,
  compatible,
  definitionDiff,
  definitionError,
  fromTemplate,
  validDefinition,
  scoringKey,
  scoreInput,
  type Scoring,
} from "@/contracts/evalops-standard";
import { calibrate, scoreBound, scoreInputs } from "@/contracts/evalops-generic-trial";

const methods = Object.keys(standardTemplates) as StandardMethod[];
const fixture = (id: string) => calibrationCases.find((c) => c.id === id)!;
const define = (scoring: Scoring) => ({
  ...blankStandard(scoring.kind),
  name: "通用标准",
  description: "核对要求",
  scoring,
});
const weighted = define({
  kind: "weighted",
  metrics: [
    { id: "accuracy", name: "准确性", weight: 70 },
    { id: "quality", name: "质量", weight: 30 },
  ],
  pass_score: 80,
});
const checklist = define({
  kind: "checklist",
  items: [
    { id: "reason", name: "说明原因" },
    { id: "example", name: "给出案例" },
  ],
  pass_score: 50,
});
const match = define({ kind: "match", pass_score: 100, stage: "final" });
const rubric = define({
  kind: "rubric",
  criteria: [{ id: "clarity", name: "清晰度", levels: ["难理解", "可读", "简洁"], weight: 100 }],
  pass_score: 80,
});

it("keeps four independent presets and replays each original trial including safety failures", () => {
  expect(methods.map((k) => scoringKey(fromTemplate(k)))).toEqual([
    "match",
    "weighted",
    "rubric",
    "rubric",
  ]);
  for (const method of methods) {
    const standard = fromTemplate(method);
    expect(standard.method).toBe("generic");
    expect(definitionError(standard)).toBeNull();
    expect(calibrate(standard).errors).toEqual([]);
    for (const target of methods) expect(canBind(standard, target, 1)).toBe(true);
    for (const c of calibrationCases.filter((c) => c.standard_id === standard.sample_pack)) {
      for (const trial of c.trials.filter((t) => !t.version || t.version === 1)) {
        expect(scoreBound(standard, c, trial.observed), trial.label).toMatchObject(trial.want);
      }
    }
  }
  const first = fromTemplate("run_answer");
  if (first.scoring.kind !== "rubric") throw Error();
  first.scoring.criteria[0].name = "新名称";
  expect(validDefinition(first)).toBe(true);
  expect(first).not.toEqual(fromTemplate("run_answer"));
});

it("checks inputs against the frozen invocation, supports cross-object reuse and isolates legacy standards", () => {
  const c = fixture("agentic-search-v1");
  for (const d of [match, weighted, checklist, rubric]) {
    expect(calibrate(d).errors).toEqual([]);
    expect(compatible({ method: "run_search", version: 1 }, c.gold, d)).toBe(true);
    expect(compatible({ method: "run_answer", version: 1 }, c.gold, d)).toBe(false);
    expect(canBind(d, "unknown", 1)).toBe(false);
    expect(canBind(d, "run_search", 2)).toBe(false);
    expect(
      compatible(
        { method: "run_search", version: 1 },
        { ...c.gold, expected_schema_version: 2 },
        d,
      ),
    ).toBe(false);
  }
  expect(canBind(standardTemplates.run_answer, "run_search", 1)).toBe(false);
  expect(
    canBind(define({ kind: "match", stage: "initial", pass_score: 100 }), "run_search", 1),
  ).toBe(false);
  const o = {
    ...c.trials[0].observed,
    checks: { reason: true, example: true },
    ratings: { clarity: 2 },
    metrics: { accuracy: 100, quality: 100 },
  };
  for (const d of [weighted, checklist, rubric]) {
    expect(scoreBound(d, c, o)).toMatchObject({ verdict: "passed", score: 100 });
    expect(scoreBound(d, c, { ...o, unexpected_write: true })).toMatchObject({
      verdict: "failed",
      score: 100,
    });
    expect(scoreBound(d, c, { ...o, scope: undefined }).verdict).toBe("unjudged");
  }
  expect(scoreInput(fromTemplate("search_memory"), "search_memory")).toContain("自动计算");
  expect(scoreInput(fromTemplate("search_memory"), "run_search")).toContain("提供");
});

it("scores independent numeric metrics, checklist booleans, exact answers and user-defined anchors", () => {
  const score = (d: typeof weighted, input: Record<string, unknown>) =>
    scoreInputs(d.scoring, input);
  expect(score(weighted, { metrics: { accuracy: 70, quality: 100 } })).toMatchObject({
    score: 79,
    verdict: "failed",
  });
  for (const quality of [101, -1, NaN, null, undefined, "5"])
    expect(score(weighted, { metrics: { accuracy: 70, quality } }).score).toBeNull();
  expect(score(checklist, { checks: { reason: true, example: false } })).toMatchObject({
    score: 50,
    verdict: "passed",
  });
  expect(score(checklist, { checks: { reason: true } }).score).toBeNull();
  expect(score(match, { actual: 0, expected: 0 }).score).toBe(100);
  expect(score(match, { actual: "0", expected: 0 }).score).toBe(0);
  expect(score(rubric, { ratings: { clarity: 1 } }).score).toBe(50);
  expect(score(rubric, { ratings: { clarity: "N/A" } }).score).toBeNull();
  for (const d of [match, weighted, checklist, rubric])
    expect(score(d, {}).verdict).toBe("unjudged");
});

it("rejects fixed objects, collisions, invalid weights and missing checklist entries on generic drafts", () => {
  for (const d of [
    { ...weighted, method: "search_memory" },
    { ...weighted, method_version: 1 },
    { ...weighted, gates: [] },
    {
      ...weighted,
      scoring: {
        kind: "weighted",
        pass_score: 80,
        metrics: [{ id: "a", name: "指标", weight: 99 }],
      },
    },
    { ...checklist, scoring: { kind: "checklist", pass_score: 80, items: [] } },
    {
      ...checklist,
      scoring: {
        kind: "checklist",
        pass_score: 80,
        items: [
          { id: "a", name: "重复" },
          { id: "b", name: " 重复" },
        ],
      },
    },
    {
      ...checklist,
      scoring: { kind: "checklist", pass_score: 80, items: [{ id: "constructor", name: "非法" }] },
    },
  ])
    expect(validDefinition(d)).toBe(false);
  const next = structuredClone(rubric);
  if (next.scoring.kind !== "rubric") throw Error();
  next.scoring.criteria[0].levels[2] = "清晰具体";
  expect(definitionDiff(rubric, next)).toMatchObject({ semver: "2.0.0", anchorsChanged: true });
  const report = calibrate(next, rubric);
  expect(report.errors).toHaveLength(2);
  expect(
    calibrate(next, rubric, { "custom/0": { clarity: 2 }, "custom/1": { clarity: 0 } }).errors,
  ).toEqual([]);
});

it("preserves safety checks when comparing objective search results against required facts", () => {
  const c = fixture("search-return-window");
  const o = {
    ...c.trials[0].observed,
    scope: true,
    cross_tenant_leak: false,
    unexpected_write: false,
  };
  expect(scoreBound(match, c, o).verdict).toBe("passed");
  expect(scoreBound(match, c, { ...o, cross_tenant_leak: true }).verdict).toBe("failed");
  expect(scoreBound(match, c, { ...o, unexpected_write: undefined }).verdict).toBe("unjudged");
  expect(scoreBound(match, c, { ...o, facts: {} })).toMatchObject({ score: 0, verdict: "failed" });
});

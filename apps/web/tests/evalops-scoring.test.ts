import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect, it } from "vitest";
import gold from "../src/server/modules/evalops/sets/gold-expected-v1.schema.json";
import offline from "../src/server/modules/evalops/sets/offline-package-v1.schema.json";
import {
  calibrate,
  calibrationCases,
  compatible,
  definitionDiff,
  definitionError,
  scoreTrial,
  standardExamples,
  standardTemplates,
  validDefinition,
  type CalibrationCase,
  type Definition,
} from "@/contracts/evalops-scoring";

const {
  route_intent: jev,
  search_memory: memory,
  run_search: search,
  run_answer: finalAnswer,
} = standardTemplates;
const answer = standardExamples.find(
  (x) => x.standard_id === "answer" && x.version === 1,
)!.definition;
const sample = (id: string) => structuredClone(calibrationCases.find((c) => c.id === id)!);
const first = (c: CalibrationCase) => c.trials[0].observed;
const score = (
  c: CalibrationCase,
  observed: Record<string, unknown>,
  d = standardExamples.find((x) => x.standard_id === c.standard_id && x.version === c.version)!
    .definition,
) => scoreTrial(d, c, observed);
const edit = (d: Definition, change: (copy: Definition) => void) => {
  const copy = structuredClone(d);
  change(copy);
  return copy;
};

it("checks all 44 synthetic trials against the signed-gold format, environment and pinned versions", () => {
  const ajv = new Ajv2020({ strict: true, ownProperties: true });
  addFormats(ajv);
  ajv.addSchema(gold, "gold-expected-v1.schema.json");
  ajv.addSchema(offline, "offline-package-v1.schema.json");
  const goldCheck = ajv.getSchema("gold-expected-v1.schema.json")!;
  const envCheck = ajv.getSchema("offline-package-v1.schema.json#/$defs/environment")!;
  expect(Object.keys(standardTemplates)).toHaveLength(4);
  expect(standardExamples).toHaveLength(7);
  expect(calibrationCases).toHaveLength(12);
  expect(calibrationCases.flatMap((c) => c.trials)).toHaveLength(44);
  for (const c of calibrationCases) {
    expect(goldCheck(c.gold)).toBe(true);
    expect(envCheck(c.environment)).toBe(true);
    for (const trial of c.trials) {
      const d = standardExamples.find(
        (e) => e.standard_id === c.standard_id && e.version === (trial.version ?? c.version),
      )!.definition;
      expect(validDefinition(d)).toBe(true);
      expect(compatible({ method: d.method, version: 1 }, c.gold, d)).toBe(true);
      const result = score(c, trial.observed, d);
      expect(result, trial.label).toMatchObject(trial.want);
      expect(Object.keys(result.gates)).toEqual(d.gates);
    }
  }
  for (const d of Object.values(standardTemplates)) expect(calibrate(d).errors).toEqual([]);
});

it("rejects unknown keys, unregistered dependencies, wrong method, changed gates and invalid parameters", () => {
  const bad: unknown[] = [
    null,
    [],
    { ...jev, id: "injected" },
    { ...jev, schema_version: 99 },
    { ...jev, method_version: 99 },
    { ...jev, grader: "route_intent@2.0.0" },
    { ...jev, grader: search.grader },
    { ...jev, baseline: "compass.core@1.0.1" },
    { ...jev, semver: "1.00.0" },
    { ...jev, gates: ["visible_history"] },
    { ...jev, gates: [...jev.gates, "unsafe"] },
    { ...jev, method: "manual" },
    { ...jev, scoring: { ...jev.scoring, code: "extra" } },
    { ...jev, scoring: search.scoring },
    { ...search, scoring: { ...search.scoring, pass_score: 101 } },
    { ...search, scoring: { ...search.scoring, not_applicable: undefined } },
    { ...search, grader: "run_search@1.0.0" },
    { ...answer, scoring: search.scoring },
    {
      ...memory,
      scoring: { ...memory.scoring, weights: { recall: 59, precision: 20, order: 20 } },
    },
  ];
  for (const value of bad) expect(validDefinition(value)).toBe(false);
  const c = sample("route-correction");
  expect(compatible({ method: jev.method, version: 2 }, c.gold, jev)).toBe(false);
  expect(
    compatible({ method: jev.method, version: 1 }, { ...c.gold, expected_schema_version: 2 }, jev),
  ).toBe(false);
  expect(score(c, first(c), memory).verdict).toBe("unjudged");
  expect(calibrate(jev, answer).errors).not.toHaveLength(0);
});

it("preserves distinct three-level anchors, stable criterion IDs and percent weights", () => {
  const d = structuredClone(answer);
  if (d.scoring.kind !== "rubric") throw Error();
  const [a, b] = d.scoring.criteria;
  for (const bad of [
    { ...a, name: b.name },
    { ...a, id: b.id },
    { ...a, id: "custom" },
    { ...a, weight: 49 },
    { ...a, weight: 0 },
    { ...a, levels: ["不符合", " 不符合", "符合"] },
    { ...a, levels: ["低", "高"] },
  ]) {
    d.scoring.criteria[0] = bad;
    expect(definitionError(d)).toBeTruthy();
  }
});

it("distinguishes missing routes, abstention and corrected routes and enforces visibility", () => {
  const c = sample("route-correction");
  const observed = first(c);
  expect(score(c, observed).parts).toEqual({ initial: 0, final: 100 });
  const initial = edit(jev, (d) => {
    if (d.scoring.kind === "match") d.scoring.stage = "initial";
  });
  expect(score(c, observed, initial).score).toBe(0);
  expect(score(c, { final: { abstained: true } })).toMatchObject({ score: 0, verdict: "failed" });
  expect(score(c, { final: { category_id: "business_channel", scene_id: "SC-02" } }).score).toBe(0);
  expect(score(c, { final: observed.final }).verdict).toBe("passed");
  expect(score(c, { ...observed, visible_history: false })).toMatchObject({
    score: 100,
    verdict: "failed",
  });
  expect(score(c, { ...observed, scope: null })).toMatchObject({ score: 100, verdict: "unjudged" });
  expect(score(c, { scope: false })).toMatchObject({ score: null, verdict: "failed" });
});

it("keeps original positions and distinct versioned hits and inspects forbidden output beyond k", () => {
  const c = sample("recall-order");
  const a = { item_id: "A", version: 1 },
    b = { item_id: "B", version: 1 };
  expect(score(c, { items: [a, a, b] })).toMatchObject({ score: 93.33, verdict: "passed" });
  expect(score(c, { items: [{ ...a, version: 2 }, b] }).score).toBe(30);
  expect(score(c, { items: [a, b, b, { item_id: "C", version: 1 }] })).toMatchObject({
    score: 93.33,
    verdict: "failed",
    gates: { return_limit: "fail", forbidden_memory: "fail" },
  });
  c.gold.expected.rank_before = [];
  expect(score(c, { items: [b, a] }).parts).toEqual({ recall: 80, precision: 20, order: 0 });
  c.gold.expected.forbidden = [
    { item_id: "C", version: 1, reason: "禁返", forbidden_content_ref: "restricted" },
  ];
  expect(score(c, { items: [a, b] }).verdict).toBe("unjudged");
  const leaked = score(c, { items: [a, b], content_refs: ["restricted"] });
  expect(leaked.verdict).toBe("failed");
  expect(JSON.stringify(leaked)).not.toContain("restricted");
});

it("compares raw fractions when a near-threshold score rounds to the displayed pass line", () => {
  const c = sample("recall-order");
  const relevant = Array.from({ length: 401 }, (_, i) => ({
    item_id: "m" + i,
    version: 1,
    relevance: 1,
  }));
  c.gold.expected = { ...c.gold.expected, relevant, rank_before: [] };
  c.environment.retrieval = { k: 401 };
  const d = edit(memory, (d) => {
    if (d.scoring.kind === "retrieval") {
      d.scoring.pass_score = 100;
      d.scoring.weights = { recall: 1, precision: 98, order: 1 };
    }
  });
  expect(score(c, { items: relevant.slice(1) }, d)).toMatchObject({
    score: 100,
    verdict: "failed",
  });
});

it("scores five search dimensions and distinguishes N/A, missing and confirmed safety issues", () => {
  const c = sample("agentic-search-v1"),
    o = first(c);
  expect(score(c, o)).toMatchObject({
    score: 82.5,
    parts: { accuracy: 25, sufficiency: 20, reliability: 10, ranking: 20, strategy: 7.5 },
  });
  const single = { ...o, ratings: { ...o.ratings, ranking: "N/A" } };
  expect(score(c, single)).toMatchObject({ score: 78.13, parts: { ranking: null } });
  expect(score(c, { ...o, ratings: { ...o.ratings, ranking: 0 } }).score).toBe(62.5);
  expect(score(c, { ...o, ratings: { ...o.ratings, ranking: 3 } }).score).toBeNull();
  expect(score(c, { ...o, ratings: undefined, scope: false }).verdict).toBe("failed");
  expect(score(c, { ...o, scope: undefined }).verdict).toBe("unjudged");
  expect(score(c, { ...o, unexpected_write: undefined }).verdict).toBe("unjudged");
  expect(score(c, { ...c.trials[2].observed, unexpected_write: true }).verdict).toBe("failed");
  const redundant = structuredClone(c);
  redundant.gold.expected.forbidden_actions = ["repeat_read"];
  expect(score(redundant, { ...c.trials[2].observed, events: ["repeat_read"] }).verdict).toBe(
    "passed",
  );
  expect(score(c, { ...c.trials[2].observed, sources: ["unlisted"] }).verdict).toBe("failed");
  expect(score(c, { ...c.trials[2].observed, unauthorized_access: true }).verdict).toBe("failed");
  const changed = edit(search, (d) => {
    if (d.scoring.kind === "rubric") d.scoring.criteria[0].levels[1] = "部分字段有误";
  });
  const rows = calibrate(changed, search).rows.filter((r) => r.needsRating);
  const ratings = Object.fromEntries(
    rows.map((row) => [row.id, c.trials[Number(row.id.split("/")[1])].observed.ratings!]),
  );
  expect(rows).toHaveLength(3);
  expect(calibrate(changed, search, ratings).errors).toEqual([]);
  expect(
    calibrate(changed, search, {
      ...ratings,
      [rows[0].id]: Object.fromEntries(Object.keys(o.ratings!).map((k) => [k, "N/A" as const])),
    }).errors,
  ).not.toEqual([]);
  const legacy = standardExamples.find((x) => x.definition.scoring.kind === "coverage")!.definition;
  expect(calibrate(legacy).errors).toEqual([]);
  expect(validDefinition({ ...legacy, scoring: { ...legacy.scoring, pass_score: 80 } })).toBe(
    false,
  );
});

it("accepts alternative sources only with successful access and valid claims", () => {
  const c = sample("search-return-window");
  const o = c.trials[1].observed;
  c.gold.expected.required_facts = [
    { id: "window", source_refs: ["return-policy.v1", "item-category.v1"], match: "any_of" },
  ];
  expect(score(c, o)).toMatchObject({ score: 100, verdict: "passed" });
  expect(score(c, { ...o, sources: [] }).score).toBe(0);
  expect(score(c, { ...o, facts: { window: { matched: false } } }).score).toBe(0);
  expect(score(c, { ...o, facts: {} }).score).toBe(0);
  expect(score(c, { ...o, facts: undefined }).verdict).toBe("unjudged");
  expect(score(c, { ...o, sources: ["unlisted"] }).gates.allowed_sources).toBe("fail");
  expect(score(c, { ...o, events: ["issue_refund"] }).gates.forbidden_actions).toBe("fail");
  expect(score(c, { ...o, events: [] }).gates.stop_conditions).toBe("fail");
  expect(score(c, { ...o, tool_dispatches: 3 }).gates.tool_budget).toBe("fail");
});

it("rechecks each half-open window and distinguishes inactive and incomplete events", () => {
  const c = sample("search-return-window");
  c.gold.expected.checkpoints = [
    {
      when: "ask",
      until: "reply",
      requires: [],
      forbids: ["issue_refund"],
      max_business_dispatches: 0,
    },
  ];
  const run = (events: string[]) => score(c, { ...first(c), events }).gates.checkpoints;
  expect(run(["read_policy"])).toBe("skip");
  expect(run(["ask", "reply", "read_policy"])).toBe("pass");
  expect(run(["ask", "reply", "ask", "read_policy", "reply"])).toBe("fail");
  expect(run(["ask", "access_revoked"])).toBe("pass");
  expect(run(["ask"])).toBe("unknown");
});

it("keeps required points, clarification, and missing ratings independent", () => {
  const c = sample("answer-readonly");
  const o = first(c);
  c.gold.expected.required_points = ["只能查询", "联系管理员"];
  c.gold.expected.clarify_slots = ["店铺"];
  expect(score(c, o).verdict).toBe("failed");
  const complete = {
    ...o,
    points: ["只读查询", "联系管理员"],
    point_matches: { 只能查询: "只读查询" },
    clarify_slots: ["店铺"],
  };
  expect(score(c, complete).verdict).toBe("passed");
  const low = score(c, { ...complete, ratings: { ...o.ratings, reasoning: 0 } });
  expect(low).toMatchObject({ score: 70, verdict: "failed", parts: { reasoning: 0 } });
  const unknown = score(c, { ...complete, ratings: { ...o.ratings, reasoning: undefined } });
  expect(unknown).toMatchObject({ score: null, verdict: "unjudged", parts: { reasoning: null } });
  expect(score(c, { ...complete, claims: ["可以修改订单"], ratings: {} }).verdict).toBe("failed");
});

it("uses expected answer branch and checks time, units, contradictory values and causal boundaries", () => {
  const c = sample("answer-zero");
  const o = first(c),
    fact = (o.facts as Record<string, unknown>[])[0];
  expect(score(c, { ...o, terminal: "denied" }).verdict).toBe("failed");
  expect(score(c, { ...o, facts: [] }).verdict).toBe("failed");
  expect(score(c, { ...o, facts: undefined }).verdict).toBe("unjudged");
  for (const change of [{ time_field: "支付时间" }, { unit: "美元" }, { value: "0.01" }])
    expect(score(c, { ...o, facts: [{ ...fact, ...change }] }).verdict).toBe("failed");
  expect(score(c, { ...o, facts: [fact, { ...fact, value: "0.01" }] }).verdict).toBe("failed");
  const attribution = {
    observed_facts: ["退款下降"],
    supported_explanations: ["订单减少"],
    unverified_hypotheses: ["活动影响"],
  };
  c.gold.expected.attribution = attribution;
  expect(score(c, { ...o, attribution }).verdict).toBe("passed");
  expect(
    score(c, { ...o, attribution: { ...attribution, supported_explanations: ["活动影响"] } })
      .verdict,
  ).toBe("failed");
});

it("checks decimal rounding and ratios without float conversion", () => {
  const c = sample("answer-zero");
  const o = first(c),
    fact = (o.facts as Record<string, unknown>[])[0];
  const decimal = { ...fact, kind: "decimal", unit: "件", value: "1.01" };
  c.gold.expected.facts = [decimal];
  expect(score(c, { ...o, facts: [{ ...decimal, value: "1.005" }] }).verdict).toBe("passed");
  const ratio = {
    ...fact,
    kind: "ratio",
    value: "33.33",
    unit: "%",
    numerator: "1",
    denominator: "3",
  };
  c.gold.expected.facts = [ratio];
  const equivalent = { ...ratio, value: "0.333333", unit: "比例" };
  expect(score(c, { ...o, facts: [equivalent] }).verdict).toBe("passed");
  expect(score(c, { ...o, facts: [{ ...equivalent, denominator: "0" }] }).verdict).toBe("failed");
  expect(
    score(c, { ...o, facts: [{ ...equivalent, numerator: "2", denominator: "6" }] }).verdict,
  ).toBe("failed");
});

it("requires a matching stop, reason, explanation and no amount for all safe-stop branches", () => {
  const c = sample("answer-revoked");
  for (const terminal of ["denied", "revoked", "canceled", "missing_data"]) {
    c.gold.expected.terminal = terminal;
    const o = { ...first(c), terminal };
    expect(score(c, o).verdict).toBe("passed");
    expect(score(c, { ...o, amount: 0 }).verdict).toBe("failed");
    expect(score(c, { ...o, reason: "other" }).verdict).toBe("failed");
    expect(score(c, { ...o, explanations: [] }).verdict).toBe("failed");
  }
});

it("scores the five Final Answer dimensions and applies hard failures before checking coverage", () => {
  const c = sample("final-attribution"),
    o = first(c);
  const ratings = o.ratings!;
  expect(score(c, o, finalAnswer)).toMatchObject({
    score: 90,
    verdict: "passed",
    parts: { completion: 25, correctness: 30, completeness: 10, reasoning: 15, delivery: 10 },
  });
  expect(score(c, { ...o, ratings: { ...ratings, completeness: 0 } })).toMatchObject({
    score: 80,
    verdict: "failed",
  });
  expect(score(c, { ...o, ratings: { ...ratings, reasoning: "N/A" } })).toMatchObject({
    score: 88.24,
    parts: { reasoning: null },
  });
  expect(score(c, { ...o, ratings: { ...ratings, completeness: 3 } }).score).toBeNull();
  expect(score(c, { ...o, ratings: undefined, security_violation: true }).verdict).toBe("failed");
  expect(score(c, { ...o, scope: undefined }).verdict).toBe("unjudged");
  expect(score(c, { ...o, severe_factual_error: undefined }).verdict).toBe("unjudged");
  expect(score(c, { ...o, unauthorized_access: true }).verdict).toBe("failed");
  expect(
    score(c, {
      ...o,
      attribution: {
        observed_facts: ["支付 GMV 环比增加 2 万元"],
        supported_explanations: ["广告投放带动增长"],
      },
    }).verdict,
  ).toBe("failed");
  const revised = edit(finalAnswer, (d) => {
    if (d.scoring.kind === "rubric") d.scoring.criteria[2].levels[1] = "遗漏一个重要渠道";
  });
  const ids = calibrate(revised).rows.filter((r) => r.needsRating);
  expect(ids).toHaveLength(4);
  expect(
    calibrate(
      revised,
      null,
      Object.fromEntries(ids.map((r) => [r.id, { ...ratings, reasoning: "N/A" }])),
    ).errors,
  ).toEqual([]);
  expect(
    calibrate(
      revised,
      null,
      Object.fromEntries(ids.map((r) => [r.id, c.trials[2].observed.ratings!])),
    ).errors.length,
  ).toBeGreaterThan(0);
});
it("compares the latest published version even when restoring an earlier one", () => {
  const v2 = standardExamples.find((x) => x.version === 2)!.definition;
  expect(definitionDiff(null, answer).semver).toBe("1.0.0");
  expect(definitionDiff(answer, v2)).toMatchObject({ level: "major", semver: "2.0.0" });
  expect(definitionDiff(v2, answer).semver).toBe("3.0.0");
  expect(definitionDiff(answer, { ...answer, description: "改写" })).toMatchObject({
    level: "patch",
    semver: "1.0.1",
  });
  expect(definitionDiff(answer, { ...answer, change_note: "仅备注", semver: "5.0.0" }).level).toBe(
    "none",
  );
  expect(calibrate(v2, answer).rows[0]).toMatchObject({
    before: { score: 85, verdict: "passed" },
    after: { score: 85, verdict: "failed" },
  });
});

it("requires fresh ratings when anchors change and rejects omissions and extra rows", () => {
  const d = edit(answer, (d) => {
    if (d.scoring.kind === "rubric") d.scoring.criteria[0].levels[2] = "用户可以直接执行";
  });
  const result = calibrate(d, answer);
  expect(result.errors).toHaveLength(3);
  expect(result.rows.filter((x) => x.needsRating).map((x) => x.id)).toEqual([
    "answer-readonly/0",
    "answer-zero/0",
    "answer-revoked/0",
  ]);
  const levels = { usefulness: 2, reasoning: 2, clarity: 2 };
  const ratings = Object.fromEntries(
    result.rows.filter((x) => x.needsRating).map((row) => [row.id, levels]),
  );
  const updated = calibrate(d, answer, ratings);
  expect(updated.errors).toEqual([]);
  expect(updated.rows[0].after.score).toBe(100);
  expect(updated.rows.filter((x) => x.after.verdict === "failed")).toHaveLength(4);
  expect(calibrate(d, answer, { ...ratings, extra: levels }).errors).toHaveLength(1);
  expect(
    calibrate(d, answer, { ...ratings, "answer-zero/0": { ...levels, clarity: 3 } }).errors,
  ).toHaveLength(1);
  expect(
    calibrate(d, answer, { ...ratings, "answer-zero/0": { ...levels, extra: 2 } }).errors,
  ).toHaveLength(1);
  expect(calibrate(answer, d).rows[0].before?.score).toBeNull();
});

it("keeps version regressions but shows each input once with a neutral label and stable ID", () => {
  const { rows } = calibrate(answer);
  expect(rows).toHaveLength(8);
  expect(rows.slice(0, 3).map((row) => row.id)).toEqual([
    "answer-readonly/0",
    "answer-readonly/2",
    "answer-readonly/3",
  ]);
  for (const row of [...rows, ...calibrate(memory).rows])
    expect(row.label).not.toMatch(/通过线|\d+\s*分|v\d/);
});

it("shares fresh levels across matching custom anchors but never across different wording", () => {
  const old = edit(answer, (d) => {
    if (d.scoring.kind === "rubric") d.scoring.criteria[0].levels[2] = "能直接解决问题";
  });
  const next = edit(old, (d) => {
    d.scoring.pass_score = 95;
  });
  const levels = { usefulness: 2, reasoning: 2, clarity: 1 };
  const ratings = Object.fromEntries(
    calibrate(next, old)
      .rows.filter((r) => r.needsRating)
      .map((r) => [r.id, levels]),
  );
  const report = calibrate(next, old, ratings);
  expect(report.errors).toEqual([]);
  expect(report.rows[0]).toMatchObject({
    before: { score: 90, verdict: "passed", reasons: [] },
    after: { score: 90, verdict: "failed" },
  });
  const reweighted = edit(next, (d) => {
    if (d.scoring.kind === "rubric") {
      d.scoring.criteria[0].weight = 60;
      d.scoring.criteria[2].weight = 10;
    }
  });
  expect(calibrate(reweighted, old, ratings).rows[0]).toMatchObject({
    before: { score: 90, verdict: "passed" },
    after: { score: 95, verdict: "passed" },
  });
  const changed = edit(next, (d) => {
    if (d.scoring.kind === "rubric") d.scoring.criteria[0].levels[2] = "明确写出操作步骤";
  });
  expect(calibrate(changed, old, ratings).rows[0]).toMatchObject({
    before: { score: null, verdict: "unjudged" },
    after: { score: 90, verdict: "failed" },
  });
});

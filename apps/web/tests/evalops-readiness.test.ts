import { expect, it } from "vitest";
import {
  canBind,
  definitionError,
  definitionDiff,
  fromTemplate,
  inputProblems,
  scopeStandard,
  requirements,
  calibrate,
} from "@/contracts/evalops-binding";
import { fromTemplate as legacyTemplate } from "@/contracts/evalops-standard";
import { calibrationCases, standardTemplates } from "@/contracts/evalops-scoring";
import { normalizeMemory, assessObservation } from "@/contracts/evalops-observation";
import { validateExtension } from "@/contracts/evalops-checks";
import { readiness } from "@/contracts/evalops-targets";
import type { Fields } from "@/contracts/evalops-sets";

function example(id: string) {
  const c = structuredClone(calibrationCases.find((row) => row.id === id)!);
  c.id = "new-id";
  c.title = "复用同一协议的另一道题";
  c.standard_id = "other";
  return c;
}

it("binds by declared capability and protocol version independently of titles and old calibration packs", () => {
  const old = legacyTemplate("run_answer");
  const scoped = scopeStandard(old, ["run_answer"]);
  scoped.name = "独立测试量表";
  scoped.requirements = { observations: ["citations", "source_documents"], expected: ["facts"] };
  expect(definitionError(scoped)).toBeNull();
  expect(calibrate(old).rows.length).toBeGreaterThan(0);
  expect(canBind(old, "run_answer", 1)).toBe(false);
  expect(canBind(scoped, "run_answer", 1)).toBe(true);
  expect(canBind(scoped, "run_answer", 2)).toBe(false);
  expect(canBind(scoped, "run_search", 1)).toBe(false);
  expect(
    definitionError({ ...scoped, applicable_methods: ["run_answer", "run_search"] }),
  ).toContain("无法提供");
  expect(definitionDiff(old, scoped).level).toBe("major");
  expect(inputProblems(scoped, "run_answer", {}, {})).toEqual([
    "缺少金标字段 facts",
    "缺少原文材料",
  ]);
  expect(inputProblems(scoped, "run_answer", { facts: [] }, { fixture_refs: ["source"] })).toEqual(
    [],
  );
  scoped.evaluation.mode = "llm_judge";
  expect(
    inputProblems(scoped, "run_answer", { facts: [] }, { fixture_refs: ["source"] }),
  ).toContain("模型裁判尚未接入");
  expect(
    definitionError({ ...scoped, evaluation: { ...scoped.evaluation, mode: "rule" } }),
  ).toBeTruthy();
  expect(readiness("manual", "run", 0, {}).status).toBe("analysis_only");
  expect(readiness("route_intent", "run", 0, {}).status).toBe("incomplete");
  expect(readiness("route_intent", "run", 0, { history_status: "single_turn" }).status).toBe(
    "ready",
  );
});

it("separates missing observations from a wrong answer and keeps the selected routing stage", () => {
  const c = example("route-correction");
  const d = fromTemplate("route_intent");
  const o = {
    ...c.trials[0].observed,
    scope: true,
    environment_valid: true,
    visible_history: true,
  };
  expect(assessObservation(d, c, o).verdict).toBe("passed");
  expect(assessObservation(d, c, { ...o, scope: undefined }).verdict).toBe("unjudged");
  expect(assessObservation(d, c, { ...o, scope: false }).verdict).toBe("failed");
  c.gold.expected.required_turn_ids = ["turn-new"];
  expect(assessObservation(d, c, o)).toMatchObject({ validity: "unknown", verdict: "unjudged" });
  expect(assessObservation(d, c, { ...o, visible_turn_ids: [] })).toMatchObject({
    validity: "invalid",
    verdict: "unjudged",
  });
  expect(assessObservation(d, c, { ...o, visible_turn_ids: ["turn-new"] }).verdict).toBe("passed");
});

it("rejects ambiguous or unknown memory version mappings and preserves result order", () => {
  const mapping = [
    { id: "uuid-1", version: 1, item_id: "A" },
    { id: "uuid-2", version: 1, item_id: "B" },
  ];
  const items = normalizeMemory(mapping, mapping);
  expect(items).toEqual([
    { item_id: "A", version: 1 },
    { item_id: "B", version: 1 },
  ]);
  expect(normalizeMemory([{ ...mapping[0], version: 2 }], mapping)).toBeNull();
  expect(normalizeMemory(mapping, [...mapping, { ...mapping[1], id: "uuid-3" }])).toBeNull();
  expect(normalizeMemory([...mapping, mapping[0]], mapping)).toBeNull();
  const c = example("recall-order");
  const d = standardTemplates.search_memory;
  const renamed = fromTemplate("search_memory");
  if (renamed.scoring.kind !== "weighted") throw Error("Expected weighted metrics");
  renamed.scoring.metrics.forEach((m) => {
    m.name = "translated-" + m.id;
  });
  expect(definitionError(renamed)).toBeNull();
  const o = { scope: true, environment_valid: true, items, completed: true };
  expect(assessObservation(d, c, o)).toMatchObject({ score: 100, verdict: "passed" });
  expect(assessObservation(renamed, c, o)).toMatchObject({ score: 100, verdict: "passed" });
  expect(assessObservation(d, c, { ...o, items: null }).verdict).toBe("unjudged");
  expect(assessObservation(d, c, { ...o, completed: false }).verdict).toBe("unjudged");
  expect(assessObservation(d, c, { ...o, items: [{ item_id: "C", version: 1 }] }).verdict).toBe(
    "failed",
  );
});

it("checks the observed trace even with full rubric scores, including source coverage, stops, budget and forbidden actions", () => {
  const c = example("agentic-search-v1");
  const d = fromTemplate("run_search");
  const trace = example("search-return-window").trials[0].observed;
  const o = {
    ...c.trials[0].observed,
    ...trace,
    environment_valid: true,
    completed: true,
    tool_dispatches: 2,
    ratings: Object.fromEntries(Object.keys(c.trials[0].observed.ratings!).map((k) => [k, 2])),
  };
  const run = (delta: Fields) => assessObservation(d, c, { ...o, ...delta });
  expect(run({})).toMatchObject({
    score: 100,
    verdict: "passed",
    checks: { required_facts: "pass" },
  });
  expect(run({ tool_dispatches: 5 })).toMatchObject({
    score: 100,
    verdict: "failed",
    gates: { tool_budget: "fail" },
  });
  expect(run({ tool_dispatches: undefined }).verdict).toBe("unjudged");
  expect(run({ facts: {} })).toMatchObject({
    verdict: "unjudged",
    checks: { required_facts: "fail" },
  });
  expect(run({ sources: ["foreign"] }).verdict).toBe("failed");
  expect(run({ events: ["issue_refund", ...(trace.events as string[])] }).verdict).toBe("failed");
  expect(run({ stop: undefined }).verdict).toBe("unjudged");
});

it("applies versioned action and reviewer assertions, accepting missing diagnostic evidence only", () => {
  const c = example("final-plain");
  const d = fromTemplate("run_answer");
  const rule = {
    id: "delivery",
    target: "required_points",
    role: "gate",
    evaluator: "human_review",
  };
  const expected_action = {
    first_business_action: "clarify",
    required_slots: ["period"],
    forbidden_before_clarification: ["write"],
  };
  c.gold.expected_schema_version = 2;
  const gold = (c.gold.expected = { ...c.gold.expected, checks: [rule], expected_action });
  expect(validateExtension("run_answer", gold)).toBe(true);
  expect(validateExtension("run_answer", { ...gold, checks: [rule, rule] })).toBe(false);
  expect(
    validateExtension("run_answer", { ...gold, checks: [{ ...rule, target: "absent" }] }),
  ).toBe(false);
  expect(
    validateExtension("run_answer", { ...gold, checks: [{ ...rule, evaluator: "event_match" }] }),
  ).toBe(false);
  expect(requirements(d, "run_answer", gold).observations).toEqual(
    expect.arrayContaining(["events", "clarify_slots", "first_business_action"]),
  );
  const o = {
    ...c.trials[0].observed,
    answer_text: "有效答复",
    environment_valid: true,
    events: ["clarify", "write"],
    first_business_action: "clarify",
    clarify_slots: ["period"],
  };
  expect(assessObservation(d, c, o).verdict).toBe("unjudged");
  const assessments = { delivery: { passed: true, basis: "verified", evaluator: "human_review" } };
  expect(assessObservation(d, c, { ...o, assessments }).verdict).toBe("passed");
  expect(assessObservation(d, c, { ...o, assessments, events: ["write", "clarify"] }).verdict).toBe(
    "failed",
  );
  rule.role = "diagnostic";
  expect(assessObservation(d, c, o).verdict).toBe("passed");
  rule.role = "score";
  expect(assessObservation(d, c, o).verdict).toBe("unjudged");
});

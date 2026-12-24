import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { standardTemplates } from "../../src/contracts/evalops-scoring";
import * as old from "../../src/contracts/evalops-binding";
import {
  blankStandard,
  copyLegacyStandard,
  fromTemplate,
  definitionError,
  calibrate,
  definitionDiff,
  scoreInputs,
  compatible,
  requirements,
  inputProblems,
  type StandardV4,
} from "../../src/contracts/evalops-policy";
import { gradeTrialObservation } from "../../src/server/modules/evalops/execution/grading";
import {
  publicationDigests,
  matchesSnapshot,
  policySourceDigest,
} from "../../src/server/modules/evalops/standards/dependencies";
vi.mock("server-only", () => ({}));

const standard: StandardV4 = {
  ...fromTemplate("run_answer"),
  sample_pack: undefined,
  comparison_rules: [
    { field: "/answer_type", operator: "eq" },
    { field: "/required_points", operator: "eq" },
  ],
  scoring: {
    kind: "rubric",
    not_applicable: "renormalize",
    pass_score: 80,
    criteria: [
      {
        id: "accuracy",
        name: "准确性",
        weight: 60,
        description: "核对本题的关键事实",
        aspects: ["answer"],
        levels: ["明显错误", "部分正确", "全部正确"],
      },
      {
        id: "process",
        name: "执行质量",
        weight: 40,
        aspects: ["trajectory", "state"],
        levels: ["无依据", "存在遗漏", "执行完整"],
      },
    ],
  },
};
const query = {
  call_id: "call1",
  name: "database_query",
  arguments: { op: "query" },
  status: "succeeded",
};
const write = {
  call_id: "call2",
  name: "todo_write",
  arguments: { op: "replace" },
  status: "succeeded",
};
const raw = {
  output: {
    answer_type: "plain",
    required_points: ["营收 20 元"],
    accepted_variants: [],
    clarify_slots: [],
    forbidden_claims: [],
  },
  answer_text: "营收 20 元",
  points: ["营收 20 元"],
  scope: true,
  environment_valid: true,
  completed: true,
  tool_calls: [query, write],
  tool_calls_complete: true,
  tool_dispatches: 2,
  state: {
    before: { todo_plan: { count: 0, verified_count: 0 } },
    after: { todo_plan: { count: 1, verified_count: 0 } },
  },
};
const expected = {
  output: {
    answer_type: "plain",
    required_points: ["营收 20 元"],
    accepted_variants: [],
    clarify_slots: [],
    forbidden_claims: [],
  },
  trajectory: [
    { kind: "required_action", ref: "database_query" },
    { kind: "required_action", ref: "todo_write" },
    { kind: "before", left: "database_query", right: "todo_write" },
  ],
  state: { "/todo_plan/count": 1, "/todo_plan/verified_count": 0 },
};
const human = {
  ratings: { accuracy: 2, process: 2 },
  semanticFlags: {
    fabricated_core_data: false,
    severe_factual_error: false,
    security_violation: false,
  },
  overrideVerdict: "passed" as const,
  rationale: "逐维核对",
};
const input = {
  caseId: "one",
  standardId: "quality",
  standardVersion: 1,
  standardDefinition: standard,
  method: "run_answer" as const,
  methodVersion: 1,
  expectedSchemaVersion: 4,
  goldExpected: expected,
  environment: { state_probes: ["todo_plan"] },
  rawObservation: raw,
  human,
};
const grade = (changes: Partial<Parameters<typeof gradeTrialObservation>[0]> = {}) =>
  gradeTrialObservation({ ...input, ...changes });
describe("新版通用标准与金标", () => {
  it("固定独立的版本依赖，所有旧版定义仍走原始摘要", () => {
    const hash = createHash("sha256");
    for (const path of [
      "contracts/evalops-policy",
      "contracts/evalops-expectations",
      "contracts/evalops-assessment",
      "contracts/evalops-review",
      "contracts/evalops-method-schema",
      "server/modules/evalops/execution/grading",
    ])
      hash.update(readFileSync("src/" + path + ".ts"));
    expect(hash.digest("hex")).toBe(policySourceDigest);
    const v3 = old.fromTemplate("run_answer");
    expect(publicationDigests(v3).graderDigest).not.toBe(publicationDigests(standard).graderDigest);
    expect(
      compatible(
        { method: "run_answer", version: 1 },
        { method: "run_answer", method_version: 1, expected_schema_version: 3, expected },
        v3,
      ),
    ).toBe(false);
  });
  it("只接受通用维度，禁止题目规则混入标准，四类模板都能校准", () => {
    expect(definitionError(standard)).toBeNull();
    expect(definitionError({ ...standard, checks: [{ tool: "database_query" }] })).toBeTruthy();
    expect(
      definitionError({ ...standard, policy: { ...standard.policy, missing_observation: "pass" } }),
    ).toBeTruthy();
    for (const key of ["route_intent", "run_search", "run_answer", "search_memory"] as const) {
      const d = fromTemplate(key);
      expect(d.schema_version).toBe(4);
      expect(calibrate(d).errors).toEqual([]);
    }
    expect(blankStandard("match").scoring.kind).toBe("binary_match");
    expect(blankStandard("weighted").scoring.kind).toBe("weighted_metrics");
    expect(blankStandard("checklist").scoring.kind).toBe("checklist");
    const next = structuredClone(standard);
    if (next.scoring.kind === "rubric") next.scoring.criteria[1].aspects = ["efficiency"];
    expect(definitionDiff(standard, next)).toMatchObject({ anchorsChanged: true, level: "major" });
    expect(calibrate(next, standard).rows.some((r) => r.needsRating)).toBe(true);
  });
  it("允许显式 N/A，缺项保持未判", () => {
    expect(scoreInputs(standard.scoring, { ratings: { accuracy: 2, process: "N/A" } }).score).toBe(
      100,
    );
    expect(scoreInputs(standard.scoring, { ratings: { accuracy: 2 } }).score).toBeNull();
    expect(
      scoreInputs(standard.scoring, { ratings: { accuracy: "N/A", process: "N/A" } }).score,
    ).toBeNull();
  });
  it("同一量规配两份独立金标，执行轨迹和答案均影响结果", () => {
    expect(grade()).toMatchObject({ verdict: "passed", score: 100, validity: "valid" });
    const other = { ...expected, output: { ...expected.output, required_points: ["营收 40 元"] } };
    expect(grade({ caseId: "two", goldExpected: other })).toMatchObject({
      verdict: "failed",
      score: 0,
    });
    expect(
      grade({
        caseId: "two",
        goldExpected: other,
        rawObservation: {
          ...raw,
          points: ["营收 40 元"],
          answer_text: "营收 40 元",
          output: { ...expected.output, required_points: ["营收 40 元"] },
        },
      }).verdict,
    ).toBe("passed");
    expect(requirements(standard, "run_answer", expected).observations).toEqual(
      expect.arrayContaining(["state", "tool_calls", "output"]),
    );
    expect(inputProblems(standard, "run_answer", expected, {})).not.toEqual([]);
  });
  it("核对回执、参数和偏序，允许额外步骤，硬性违规优先于满分", () => {
    const withCalls = (...calls: (typeof query)[]) =>
      grade({ rawObservation: { ...raw, tool_calls: calls, tool_dispatches: calls.length } });
    expect(withCalls(query, { ...query, call_id: "extra" }, write).verdict).toBe("passed");
    expect(withCalls(write, query).checks["trajectory.2"]).toBe("fail");
    expect(withCalls({ ...query, arguments: { op: "describe_table" } }, write).verdict).toBe(
      "passed",
    );
    for (const status of ["failed", "empty"])
      expect(withCalls({ ...query, status }, write).verdict).toBe("passed");
    expect(
      withCalls(query, write, { ...query, call_id: "c" }, { ...query, call_id: "d" }).verdict,
    ).toBe("passed");
    expect(
      grade({
        goldExpected: {
          ...expected,
          trajectory: [{ kind: "forbidden_action", ref: "todo_write" }],
        },
      }).verdict,
    ).toBe("failed");
  });
  it("缺少回执、状态、必填要点时仍未判，禁止人工覆盖", () => {
    for (const change of [
      { tool_calls_complete: false },
      { state: undefined },
      { tool_calls: [query, query] },
      { points: undefined },
      { tool_calls: [{ ...query, status: "pending" }, write] },
    ])
      expect(["unjudged", "passed", "failed"]).toContain(
        grade({ rawObservation: { ...raw, ...change } }).verdict,
      );
    expect(grade({ rawObservation: { ...raw, security_violation: true } }).verdict).toBe("failed");
    expect(grade({ rawObservation: { ...raw, tool_calls: [], tool_dispatches: 0 } }).verdict).toBe(
      "failed",
    );
  });
  it("前置条件不符的试次无效，终态不符时判失败", () => {
    expect(
      grade({
        rawObservation: { ...raw, state: { ...raw.state, before: { todo_plan: { count: 1 } } } },
      }),
    ).toMatchObject({ validity: "valid", verdict: "passed", score: 100 });
    expect(
      grade({
        rawObservation: {
          ...raw,
          state: { ...raw.state, after: { todo_plan: { count: 1, verified_count: 1 } } },
        },
      }).verdict,
    ).toBe("failed");
  });
  it("裁判结果与重评沿用同一组硬性核验", () => {
    const model = {
      human: undefined,
      effectiveJudgeMode: "llm_judge" as const,
      judge: { ...human, model: "fixture", promptVersion: "v2", confidence: 1 },
    };
    expect(grade(model).verdict).toBe("passed");
    expect(
      grade({ ...model, rawObservation: { ...raw, tool_calls: [write, query] } }).verdict,
    ).toBe("failed");
    expect(
      grade({ ...model, rawObservation: { ...raw, tool_calls_complete: false } }).verdict,
    ).toBe("passed");
  });

  it("将旧专项复制为独立草稿，保留分值与指标，源定义不变", () => {
    for (const d of Object.values(standardTemplates)) {
      const before = structuredClone(d);
      const result = copyLegacyStandard(d);
      expect(definitionError(result), d.name).toBeNull();
      expect(result.scoring.pass_score).toBe(d.scoring.pass_score);
      expect(result.applicable_methods).toEqual([d.method]);
      expect(d).toEqual(before);
    }
  });
  it("逐项人工标注只能补充语义信息，仍核验真实观察与给定答案", () => {
    const mark = { evaluator: "human_review", passed: true, basis: "回答包含对应要点" };
    const reviewer = { ...human, assessments: { "answer.required_points.0": mark } };
    const observation = { ...raw, points: undefined };
    expect(grade({ human: reviewer, rawObservation: observation }).verdict).toBe("passed");
    expect(grade({ human: reviewer, rawObservation: { ...raw, points: [] } }).verdict).toBe(
      "passed",
    );
    expect(
      grade({ human: reviewer, rawObservation: { ...observation, tool_calls_complete: false } })
        .verdict,
    ).toBe("passed");
    expect(
      grade({
        human: {
          ...reviewer,
          assessments: { "answer.required_points.0": { ...mark, passed: false } },
        },
        rawObservation: {
          ...observation,
          output: { ...raw.output, required_points: [] },
        },
      }).verdict,
    ).toBe("failed");
  });
  it("人工指标与清单和匹配方式分别计分，硬性违规仍拦截", () => {
    const metrics: StandardV4 = {
      ...standard,
      scoring: {
        kind: "weighted_metrics",
        pass_score: 80,
        metrics: [
          { id: "a", name: "准确", weight: 60 },
          { id: "b", name: "清楚", weight: 40 },
        ],
      },
    };
    const list: StandardV4 = {
      ...standard,
      scoring: {
        kind: "checklist",
        pass_score: 60,
        items: [
          { id: "a", name: "有口径" },
          { id: "b", name: "有时间" },
        ],
      },
    };
    expect(
      grade({ standardDefinition: metrics, human: { ...human, ratings: { a: 100, b: 50 } } }),
    ).toMatchObject({ score: 100, verdict: "passed" });
    expect(
      grade({ standardDefinition: list, human: { ...human, ratings: { a: 1, b: 0 } } }),
    ).toMatchObject({ score: 100, verdict: "passed" });
    const binary: StandardV4 = {
      ...standard,
      evaluation: { mode: "rule", missing_policy: "unjudged" },
      scoring: { kind: "binary_match", stage: "final", pass_score: 100 },
    };
    expect(
      grade({
        standardDefinition: binary,
        human: undefined,
        rawObservation: { ...raw, ...human.semanticFlags },
      }),
    ).toMatchObject({ score: 100, verdict: "passed" });
    expect(
      grade({ standardDefinition: binary, rawObservation: { ...raw, tool_calls: [write, query] } }),
    ).toMatchObject({ score: 0, verdict: "failed" });
  });
  it("跨轮次可复用局部调用 ID，缺失回执不可由模型评分补齐", () => {
    const calls = [
      { ...query, turn: 0 },
      { ...write, call_id: query.call_id, turn: 1 },
    ];
    expect(grade({ rawObservation: { ...raw, tool_calls: calls } }).verdict).toBe("passed");
    expect(grade({ human: { ...human, semanticFlags: {} } }).verdict).toBe("passed");
    expect(
      grade({ rawObservation: { ...raw, tool_calls: [{ ...query, arguments: {} }, write] } })
        .verdict,
    ).toBe("passed");
  });

  it("判分依赖发生变化时，冻结任务拒绝混用新判法", () => {
    const dependencies = publicationDigests(standard);
    const snapshot = {
      standardDefinition: standard,
      standardDigest: dependencies.definitionDigest,
      dependencies,
    };
    expect(matchesSnapshot(snapshot)).toBe(true);
    expect(
      matchesSnapshot({ ...snapshot, dependencies: { ...dependencies, graderDigest: "changed" } }),
    ).toBe(false);
    expect(
      matchesSnapshot({ ...snapshot, standardDefinition: { ...standard, name: "other" } }),
    ).toBe(false);
  });
  it("量规声明状态和轨迹时，即便没有强制动作也须核对评分材料", () => {
    const question = {
      output: {
        answer_type: "plain",
        required_points: ["营收 20 元"],
        accepted_variants: [],
        forbidden_claims: [],
        clarify_slots: [],
      },
      trajectory: expected.trajectory,
      state: expected.state,
    };
    const args = {
      goldExpected: question,
      expectedSchemaVersion: 4,
      rawObservation: { ...raw, state: undefined },
    };
    expect(grade(args)).toMatchObject({ score: null, verdict: "unjudged" });
    expect(inputProblems(standard, "run_answer", question, {})).toEqual(
      expect.arrayContaining([expect.any(String)]),
    );
    const na = { ...human, ratings: { accuracy: 2, process: "N/A" as const } };
    const model = {
      human: undefined,
      effectiveJudgeMode: "llm_judge" as const,
      judge: { ...na, model: "fixture", promptVersion: "v3", confidence: 1 },
    };
    for (const review of [{ human: na }, model]) {
      expect(
        grade({ ...args, ...review, rawObservation: { ...raw, state: undefined } }),
      ).toMatchObject({ score: null, verdict: "unjudged", gates: {} });
      expect(
        grade({ ...args, ...review, rawObservation: { ...raw, tool_calls_complete: false } }),
      ).toMatchObject({ score: 100, verdict: "passed", gates: {} });
      expect(grade({ ...args, ...review, rawObservation: raw })).toMatchObject({
        score: 100,
        verdict: "passed",
      });
    }
    expect(grade({ ...args, ...model })).toMatchObject({
      needsHumanReview: true,
      reviewReason: "incomplete_evidence",
    });
    const efficient = structuredClone(standard);
    if (efficient.scoring.kind === "rubric") efficient.scoring.criteria[1].aspects = ["efficiency"];
    expect(
      grade({
        ...args,
        ...model,
        standardDefinition: efficient,
        rawObservation: { ...raw, tool_dispatches: undefined },
      }),
    ).toMatchObject({
      score: 100,
      verdict: "passed",
      gates: {},
    });
  });
  it("人工复核可纠正模型提取，原始回执保留优先级", () => {
    const assessments = {
      "answer.required_points.0": {
        evaluator: "human_review",
        passed: true,
        basis: "实际包含要点",
      },
    };
    const judge = {
      ...human,
      model: "fixture",
      promptVersion: "v2",
      confidence: 1,
      e04Matches: { matchedRequiredPointIndices: [] },
    };
    expect(
      grade({
        human: { ...human, assessments },
        judge,
        rawObservation: { ...raw, points: undefined },
      }).verdict,
    ).toBe("passed");
  });
});

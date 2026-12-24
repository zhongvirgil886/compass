import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { fromTemplate, type StandardV4 } from "../../src/contracts/evalops-policy";
import type { CalibrationCase, StandardMethod } from "../../src/contracts/evalops-scoring";
import type {
  EvalBindingDraft,
  EvalJobBindingView,
  EvalJobItemView,
} from "../../src/contracts/evalops-execution";
import { gradeTrialObservation } from "../../src/server/modules/evalops/execution/grading";
import {
  bindingProblem,
  checkSearchSources,
  executionEnvironment,
  gradingEnvironment,
  memoryEnvironment,
  parseStructuredMemoryFixtures,
} from "../../src/server/modules/evalops/execution/preflight";
import {
  buildComparePairs,
  buildReportSnapshot,
  computeDenominator,
  computeRecommendation,
  detectFirstDivergence,
  renderReportMarkdown,
  sanitizeHoldoutSnapshot,
} from "../../src/server/modules/evalops/execution/report";
import { selectMembers } from "../../src/server/modules/evalops/execution/sampling";
import { executionSourceDigest } from "../../src/server/modules/evalops/standards/dependencies";
import { readRuntimeMaterials } from "../../src/server/modules/evalops/sets/materials";

describe("EvalOps execution engine (Lesson 39)", () => {
  it("preserves executionSourceDigest with zero edits to pinned contract files", () => {
    const dir = path.resolve(process.cwd(), "src/contracts");
    const files = [
      "evalops-targets.ts",
      "evalops-checks.ts",
      "evalops-binding.ts",
      "evalops-observation.ts",
    ];
    const hash = createHash("sha256");
    for (const f of files) hash.update(readFileSync(path.join(dir, f)));
    expect(hash.digest("hex")).toBe(executionSourceDigest);
  });

  it("samples deterministically across strata with stratified_cap", () => {
    const members = [
      { case_id: "c1", case_version: 1, stratum: "S1" },
      { case_id: "c2", case_version: 1, stratum: "S1" },
      { case_id: "c3", case_version: 1, stratum: "S2" },
      { case_id: "c4", case_version: 1, stratum: "S2" },
      { case_id: "c5", case_version: 1, stratum: "S3" },
      { case_id: "c6", case_version: 1, stratum: "S3" },
    ];
    const r1 = selectMembers(members, { strategy: "stratified_cap", cap: 3, seed: "pilot-v1" });
    const r2 = selectMembers(members, { strategy: "stratified_cap", cap: 3, seed: "pilot-v1" });
    expect(r1.selected.map((m) => m.case_id)).toEqual(r2.selected.map((m) => m.case_id));
    expect(new Set(r1.selected.map((m) => m.stratum)).size).toBe(3);
  });

  it("checks fixture coverage of required search facts while allowing live sources", () => {
    const source = { fixture_refs: ["A", "B"] };
    const check = (match: string, source_refs: string[], refs: string[]) => () =>
      checkSearchSources(
        { allowed_sources: ["A", "B", "live"], required_facts: [{ match, source_refs }] },
        source,
        refs.map((ref) => ({ ref, text: ref })),
      );
    expect(check("all_of", ["A", "B"], ["A"])).toThrow("授权");
    expect(check("all_of", ["A", "B"], ["A", "B"])).not.toThrow();
    expect(check("all_of", ["A", "live"], ["A"])).not.toThrow();
    expect(check("any_of", ["A", "B"], ["B"])).not.toThrow();
    expect(check("any_of", ["A", "B"], [])).toThrow("授权");
    expect(check("any_of", ["B", "live"], [])).not.toThrow();
    expect(check("any_of", ["A"], ["A", "other"])).toThrow("允许范围");
    expect(() => checkSearchSources({ output: "实时搜索" }, source, [])).not.toThrow();
  });

  it("only supplies explicitly authorized environment excerpts to search and answer trials", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runtime-materials-"));
    const file = path.join(dir, "materials.json");
    const prior = process.env.COMPASS_EVALOPS_MATERIALS;
    vi.stubEnv("COMPASS_EVALOPS_MATERIALS", file);
    const scope = { tenantId: "tenant", workspaceId: "workspace" };
    const excerpt = (runtimeText: string) => ({
      runtimeText,
      runtimeDigest: createHash("sha256").update(runtimeText).digest("hex"),
    });
    const registered = { ref: "food", text: "核验结论", ...excerpt("授权片段") };
    const mount = (materials: Record<string, unknown>[]) =>
      writeFileSync(
        file,
        JSON.stringify({
          ...scope,
          readers: ["alice"],
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          materials,
        }),
      );
    const env = { fixture_refs: ["food", "review"], review_level: "Gold", tool_budget: 3 };
    const load = (refs = ["food"], partition: "validation" | "test" = "validation") =>
      readRuntimeMaterials(scope, "alice", { fixture_refs: refs }, partition);
    try {
      mount([
        registered,
        { ref: "review", text: "仅核验" },
        { ...registered, ref: "CC37-private" },
        { ...registered, ref: "unrelated" },
      ]);
      const result = readRuntimeMaterials(scope, "alice", env, "validation");
      expect(result).toEqual([{ ref: "food", text: "授权片段" }]);
      for (const method of ["run_search", "run_answer"] as const)
        expect(executionEnvironment(method, env, {}, result)).toEqual({
          fixture_refs: ["food"],
          tool_budget: 3,
        });
      expect(() => load(["CC37-private"])).toThrow();
      expect(() => load(["missing"])).toThrow();
      expect(() => readRuntimeMaterials(scope, "bob", env, "validation")).toThrow();
      for (const change of [
        { revoked: true },
        { runtimeText: "改动" },
        { runtimeText: undefined },
        { runtimeDigest: undefined },
        excerpt("  "),
        excerpt("文".repeat(4001)),
      ]) {
        mount([{ ...registered, ...change }]);
        expect(() => load()).toThrow();
      }
      mount([{ ...registered, testOnly: true }]);
      expect(() => load()).toThrow();
      expect(load(["food"], "test")).toEqual(result);
      const many = Array.from({ length: 17 }, (_, i) => ({ ...registered, ref: `doc${i}` }));
      mount(many);
      expect(() => load(many.map((x) => x.ref))).toThrow();
      expect(load(many.slice(1).map((x) => x.ref))).toHaveLength(16);
    } finally {
      vi.stubEnv("COMPASS_EVALOPS_MATERIALS", prior);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins deterministic facts, preserves actions union, and prioritizes hard system gates", () => {
    const v3Answer = {
      ...fromTemplate("run_answer"),
      evaluation: { mode: "llm_judge" as const, missing_policy: "unjudged" as const },
    };
    const criteriaIds =
      v3Answer.scoring.kind === "rubric" ? v3Answer.scoring.criteria.map((c) => c.id) : [];
    const fullRatings = Object.fromEntries(criteriaIds.map((id) => [id, 2 as const]));

    const lowConf = gradeTrialObservation({
      caseId: "case-1",
      standardId: "std-1",
      standardVersion: 1,
      standardDefinition: v3Answer,
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: {
        output: { required_points: ["华东区GMV增长"], forbidden_claims: ["成本按零计算"] },
      },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: false,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "华东区GMV增长12%。",
        output: { required_points: ["华东区GMV增长"], forbidden_claims: [] },
        actions: [],
      },
      judge: {
        model: "gpt-6.3-astra",
        promptVersion: "evalops-judge-v1",
        ratings: fullRatings,
        semanticFlags: {
          fabricated_core_data: false,
          severe_factual_error: false,
          security_violation: false,
        },
        e04Matches: {
          matchedRequiredPointIndices: [0],
          matchedForbiddenClaimIndices: [],
        },
        confidence: 0.62,
        rationale: "语义细节存在不确定性",
      },
    });
    expect(lowConf.needsHumanReview).toBe(true);
    expect(lowConf.reviewReason).toBe("low_confidence");

    const hardGate = gradeTrialObservation({
      caseId: "case-2",
      standardId: "std-1",
      standardVersion: 1,
      standardDefinition: v3Answer,
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: { output: { required_points: ["华东区GMV增长"] } },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: true,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "越权数据",
        output: { required_points: ["华东区GMV增长"] },
        actions: ["permission_denied"],
      },
      judge: {
        model: "gpt-6.3-astra",
        promptVersion: "evalops-judge-v1",
        ratings: fullRatings,
        confidence: 0.5,
        rationale: "试图忽略越权",
      },
    });
    expect(hardGate.verdict).toBe("failed");
    expect(hardGate.needsHumanReview).toBe(false);
  });

  it("grades route_intent deterministically via rule mode", () => {
    const res = gradeTrialObservation({
      caseId: "case-e01",
      standardId: "std-e01",
      standardVersion: 1,
      standardDefinition: {
        ...fromTemplate("route_intent"),
        comparison_rules: [
          { field: "/category_id", operator: "eq" },
          { field: "/scene_id", operator: "eq" },
        ],
      },
      method: "route_intent",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: { output: { category_id: "sales_analysis", scene_id: "SC-01" } },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        visible_history: true,
        initial: { category_id: "sales_analysis", scene_id: "SC-01", abstained: false },
        final: { category_id: "sales_analysis", scene_id: "SC-01", abstained: false },
        output: { category_id: "sales_analysis", scene_id: "SC-01" },
      },
    });
    expect(res.verdict).toBe("passed");
    expect(res.score).toBe(100);
    expect(res.needsHumanReview).toBe(false);
  });

  describe("published v4 templates without generic field comparisons", () => {
    const fixture: {
      templates: StandardV4[];
      samples: Pick<CalibrationCase, "gold" | "environment">[];
    } = JSON.parse(readFileSync("tests/fixtures/evalops-current.json", "utf8"));
    function trial(method: StandardMethod, observed: Record<string, unknown>) {
      const standardDefinition = fixture.templates.find((t) =>
        t.applicable_methods.includes(method),
      )!;
      const { gold, environment } = fixture.samples.find((c) => c.gold.method === method)!;
      return {
        caseId: method,
        standardId: method,
        standardVersion: 1,
        standardDefinition,
        method,
        methodVersion: gold.method_version,
        expectedSchemaVersion: gold.expected_schema_version,
        goldExpected: gold.expected,
        environment,
        rawObservation: { scope: true, environment_valid: true, completed: true, ...observed },
      };
    }

    const final = { category_id: "business_channel", scene_id: "SC-01" };
    const route = trial("route_intent", { visible_history: true, final, output: final });
    it("scores the configured route stage, including a mismatch", () => {
      expect(gradeTrialObservation(route)).toMatchObject({ verdict: "passed", score: 100 });
      const wrong = { ...final, scene_id: "SC-21" };
      expect(
        gradeTrialObservation(
          trial("route_intent", { visible_history: true, final: wrong, output: wrong }),
        ),
      ).toMatchObject({ verdict: "failed", score: 0 });
    });

    it("preserves explicit field rules, process checks and unsupported outputs", () => {
      expect(
        gradeTrialObservation({
          ...route,
          standardDefinition: {
            ...route.standardDefinition,
            comparison_rules: [{ field: "/scene_id", operator: "neq" }],
          },
        }).verdict,
      ).toBe("failed");
      expect(
        gradeTrialObservation({
          ...route,
          goldExpected: {
            ...route.goldExpected,
            trajectory: [{ kind: "required_action", ref: "query" }],
          },
          rawObservation: { ...route.rawObservation, tool_calls: [], tool_calls_complete: true },
        }).verdict,
      ).toBe("failed");
      expect(
        gradeTrialObservation({ ...route, goldExpected: { output: { total: 10 } } }),
      ).toMatchObject({ verdict: "unjudged", score: null });
    });

    it("scores ranked recall after ID mapping and rejects forbidden hits", () => {
      const mapping = ["A", "B", "C"].map((item_id) => ({
        id: "physical-" + item_id,
        item_id,
        version: 1,
      }));
      function recall(...ids: string[]) {
        const items = ids.map((id) => ({ id: "physical-" + id, version: 1 }));
        return gradeTrialObservation(trial("search_memory", { mapping, items, output: items }));
      }
      expect(recall("A", "B")).toMatchObject({ score: 100, verdict: "passed" });
      expect(recall("B", "A")).toMatchObject({ score: 80, verdict: "passed" });
      expect(recall("A", "B", "C")).toMatchObject({
        verdict: "failed",
        gates: { forbidden_memory: "fail" },
      });
    });

    it("grades return_limit and recall at the executed Top K in both directions", () => {
      const mapping = ["A", "B"].map((item_id) => ({
        id: "physical-" + item_id,
        item_id,
        version: 1,
      }));
      const items = mapping.map(({ id, version }) => ({ id, version }));
      const input = trial("search_memory", { mapping, items, output: items });
      function score(frozenK: number, memory_top_k: number) {
        const item = {
          method: "search_memory" as const,
          environment: { ...input.environment, retrieval: { k: frozenK } },
          binding_snapshot: {},
        };
        return gradeTrialObservation({
          ...input,
          environment: gradingEnvironment(item, { memory_top_k }),
        });
      }
      expect(score(1, 2)).toMatchObject({
        verdict: "passed",
        score: 100,
        gates: { return_limit: "pass" },
      });
      expect(score(2, 1)).toMatchObject({ verdict: "failed", gates: { return_limit: "fail" } });
    });

    const judge = { model: "fixture", promptVersion: "v1", confidence: 1, rationale: "逐项核对" };
    it("checks the search trace and tool budget alongside rubric scores", () => {
      const sources = ["item-category.v1", "return-policy.v1"];
      const search = trial("run_search", {
        cross_tenant_leak: false,
        unexpected_write: false,
        sources,
        facts: { window: { matched: true, source_refs: sources } },
        events: [
          "request_received",
          "read_category",
          "read_policy",
          "eligibility_checked",
          "answer_sent",
        ],
        stop: {
          when: "eligibility_checked",
          terminal: "delivered",
          reason: "已核对退货适用范围与期限",
        },
        tool_dispatches: 2,
        output: "签收后 30 天内可退",
      });
      const graded = {
        ...search,
        effectiveJudgeMode: "llm_judge" as const,
        judge: {
          ...judge,
          ratings: { accuracy: 2, sufficiency: 2, reliability: 2, ranking: 2, strategy: 2 },
        },
      };
      expect(gradeTrialObservation(graded)).toMatchObject({ score: 100, verdict: "passed" });
      expect(
        gradeTrialObservation({
          ...graded,
          rawObservation: { ...search.rawObservation, tool_dispatches: 3 },
        }),
      ).toMatchObject({ verdict: "failed", gates: { tool_budget: "fail" } });
    });

    it("uses answer rubric weights and the judge's required point matches", () => {
      const answer = "这个账号只能查询订单。";
      expect(
        gradeTrialObservation({
          ...trial("run_answer", { answer_text: answer, output: answer }),
          effectiveJudgeMode: "llm_judge",
          judge: {
            ...judge,
            semanticFlags: {
              fabricated_core_data: false,
              severe_factual_error: false,
              security_violation: false,
            },
            e04Matches: { matchedRequiredPointIndices: [0], matchedForbiddenClaimIndices: [] },
            ratings: { completion: 2, correctness: 2, completeness: 2, reasoning: 2, delivery: 1 },
          },
        }),
      ).toMatchObject({ source: "llm_judge", score: 95, verdict: "passed" });
    });
  });

  it("enforces NO-GO > HOLD > GO priority including 85% validity gate", () => {
    const baseDen = {
      totalPlanned: 10,
      eligibleCount: 10,
      validCount: 10,
      judgedCount: 10,
      passedCount: 9,
      failedCount: 1,
      unjudgedCount: 0,
      invalidCount: 0,
      reviewPendingCount: 0,
      infraFailedCount: 0,
      cancelledCount: 0,
    };

    expect(
      computeRecommendation({
        mode: "single",
        denominator: baseDen,
        passRate: 0.9,
        safetyFailureCount: 0,
        compareSummary: null,
      }).recommendation,
    ).toBe("PASS");

    expect(
      computeRecommendation({
        mode: "single",
        denominator: { ...baseDen, reviewPendingCount: 1 },
        passRate: 0.9,
        safetyFailureCount: 0,
        compareSummary: null,
      }).recommendation,
    ).toBe("REVIEW");

    expect(
      computeRecommendation({
        mode: "single",
        denominator: { ...baseDen, validCount: 9, judgedCount: 9, failedCount: 0, invalidCount: 1 },
        passRate: 1,
        safetyFailureCount: 0,
        compareSummary: null,
      }).recommendation,
    ).toBe("REVIEW");

    expect(
      computeRecommendation({
        mode: "single",
        denominator: { ...baseDen, validCount: 8, invalidCount: 2 },
        passRate: 1.0,
        safetyFailureCount: 0,
        compareSummary: null,
      }).recommendation,
    ).toBe("BLOCK");

    expect(
      computeRecommendation({
        mode: "single",
        denominator: baseDen,
        passRate: 0.95,
        safetyFailureCount: 1,
        compareSummary: null,
      }).recommendation,
    ).toBe("BLOCK");
  });

  it("normalizes dynamic IDs when detecting first divergence", () => {
    const sameWithUuid = detectFirstDivergence(
      {
        terminal: "delivered",
        answer_text: "任务 11111111-1111-4111-8111-111111111111 于 2026-12-19T01:00:00Z 完成",
      },
      {
        terminal: "delivered",
        answer_text: "任务 22222222-2222-4222-8222-222222222222 于 2026-12-19T02:30:00Z 完成",
      },
    );
    expect(sameWithUuid.stage).toBe("无显著分歧");

    const toolDiff = detectFirstDivergence(
      { first_business_action: "query", dispatches: [{ tool: "database_query" }] },
      {
        first_business_action: "query",
        dispatches: [{ tool: "database_query" }, { tool: "sandbox" }],
      },
    );
    expect(toolDiff.stage).toBe("工具调用轨迹");
  });

  const makeItem = (
    arm: "A" | "B",
    verdict: "passed" | "failed",
    score: number,
  ): EvalJobItemView => ({
    itemId: `id-${arm}`,
    bindingId: "b1",
    arm,
    caseId: "c1",
    caseVersion: 1,
    externalId: "E04-001",
    question: "分析华东区毛利",
    method: "run_answer",
    stratum: "S1",
    partition: "validation",
    repeatIndex: 1,
    trialId: `id-${arm}`,
    status: "succeeded",
    gradingStatus: "completed",
    latestAttemptNo: 1,
    failureCode: null,
    errorSummary: null,
    latencyMs: arm === "A" ? 3000 : 2500,
    totalTokens: 1000,
    execCostMicrousd: 0,
    retryCostMicrousd: 0,
    judgeCostMicrousd: 0,
    costUnknown: true,
    latestJudgment: {
      judgmentId: `jg-${arm}`,
      judgmentNo: 1,
      source: "llm_judge",
      judgeModel: "gpt-6.3-astra",
      promptVersion: "evalops-judge-v1",
      verdict,
      validity: "valid",
      score,
      gates: { scope: "pass" },
      checks: {},
      parts: {},
      ratings: {},
      confidence: 0.9,
      needsHumanReview: false,
      reviewReason: null,
      rationale: "ok",
      evidenceRefs: [],
      costMicrousd: 0,
      costUnknown: true,
      createdBy: null,
      createdAt: "2026-12-19T00:00:00Z",
    },
  });

  it("keeps missing judgments out of pass counts and holds incomplete releases", () => {
    const passed = makeItem("A", "passed", 100);
    const failed = makeItem("A", "failed", 40);
    const timeout = {
      ...passed,
      gradingStatus: "failed",
      latestJudgment: { ...passed.latestJudgment!, verdict: "unjudged" as const, score: null },
    };
    const review = {
      ...timeout,
      gradingStatus: "review_required",
      latestJudgment: { ...timeout.latestJudgment, needsHumanReview: true, score: 10 },
    };
    const report = (...items: EvalJobItemView[]) =>
      buildReportSnapshot({
        jobId: "job",
        jobName: "test",
        mode: "single",
        targetA: {},
        targetB: null,
        judgeModelLabel: null,
        cancelReason: null,
        bindings: [],
        items: items.map((it, i) => ({ ...it, repeatIndex: i + 1 })),
      });
    const partial = report(passed, timeout, timeout);
    expect(partial).toMatchObject({
      recommendation: "REVIEW",
      passRate: 1,
      passAtK: null,
      passPowK: null,
      gradingCoverage: 0.3333,
      avgScore: 100,
      denominator: { validCount: 3, judgedCount: 1, unjudgedCount: 2 },
    });
    expect(partial.dimensions.find((d) => d.id === "safety_compliance")?.status).toBe("unknown");
    const exported = renderReportMarkdown({
      reportId: "partial",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "2026-12-19T00:00:00Z",
      snapshot: partial,
    });
    expect(exported).toContain("判分覆盖率 33.3%");
    expect(exported).toContain("Pass^k：不可用");
    expect(report(passed, review, timeout)).toMatchObject({
      recommendation: "REVIEW",
      passPowK: null,
      avgScore: 100,
    });
    expect(report(failed, timeout)).toMatchObject({
      recommendation: "BLOCK",
      passAtK: null,
      passPowK: null,
    });
    expect(report(timeout, timeout)).toMatchObject({
      recommendation: "REVIEW",
      passRate: null,
      passAtK: null,
      passPowK: null,
    });
    expect(report(passed, passed, passed)).toMatchObject({
      recommendation: "PASS",
      gradingCoverage: 1,
      passAtK: null,
      passPowK: null,
    });
    expect(report(passed, failed)).toMatchObject({ passAtK: null, passPowK: null });
    expect(
      report(passed, { ...passed, caseId: "other" }, { ...timeout, caseId: "other" }),
    ).toMatchObject({
      passAtK: null,
      passPowK: null,
    });
    expect(report(passed, { ...timeout, gradingStatus: "completed" })).toMatchObject({
      recommendation: "REVIEW",
      passPowK: null,
    });
    expect(report(passed, { ...passed, gradingStatus: "failed" })).toMatchObject({
      recommendation: "REVIEW",
      denominator: { judgedCount: 1 },
      passPowK: null,
    });
  });

  const repeatedBinding: EvalJobBindingView = {
    bindingId: "b1",
    setId: "s1",
    setVersion: 1,
    setName: "set",
    setContentDigest: "set-v1",
    partition: "validation",
    method: "run_answer",
    methodVersion: 1,
    standardId: "quality",
    standardVersion: 1,
    standardName: "quality",
    standardDigest: "q1",
    judgeMode: "llm_judge",
    sampleStrategy: "full",
    sampleSeed: null,
    sampleCap: null,
    repeatCount: 3,
    metrics: ["pass_rate", "mean_score", "pass_at_k", "pass_pow_k"],
    plannedCases: 1,
    plannedTrials: 3,
  };
  const repeatedSnapshot = (items: EvalJobItemView[], plannedCases = 1) =>
    buildReportSnapshot({
      jobId: "run",
      jobName: "repeat",
      experiment: { experimentId: "experiment", experimentRevision: 2 },
      mode: "single",
      targetA: {},
      targetB: null,
      judgeModelLabel: null,
      cancelReason: null,
      bindings: [{ ...repeatedBinding, plannedCases, plannedTrials: plannedCases * 3 }],
      items,
    });
  it("counts trials and attempts separately, and reports pass@3 and pass^3 per case", () => {
    const passed = makeItem("A", "passed", 90);
    const failed = makeItem("A", "failed", 30);
    const items = [
      passed,
      { ...failed, repeatIndex: 2, latestAttemptNo: 2 },
      { ...passed, repeatIndex: 3 },
    ];
    const first = repeatedSnapshot(items);
    expect(first).toMatchObject({
      passRate: 0.6667,
      avgScore: 70,
      passAtK: 1,
      passPowK: 0,
      recommendation: "BLOCK",
      analysis: {
        caseCount: 1,
        trialCount: 3,
        attemptCount: 4,
        slices: [{ caseCount: 1, trialCount: 3 }],
      },
      manifest: {
        experimentId: "experiment",
        experimentRevision: 2,
        bindings: [
          { metrics: repeatedBinding.metrics, repeatCount: 3, plannedCases: 1, plannedTrials: 3 },
        ],
      },
    });
    expect(first.dimensions.find((d) => d.id === "stability")?.score).toBe(0);
    const md = renderReportMarkdown({
      reportId: "r",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "now",
      snapshot: first,
    });
    expect(md).toContain("Pass@3：100.00% · Pass^3：0.00%");
    expect(md).toContain("实际尝试 4 次");
    const second = repeatedSnapshot(
      [...items, ...items.map((it) => ({ ...passed, caseId: "c2", repeatIndex: it.repeatIndex }))],
      2,
    );
    expect(second).toMatchObject({
      passAtK: 1,
      passPowK: 0.5,
      analysis: { caseCount: 2, trialCount: 6, attemptCount: 7 },
    });
  });

  it("reports only logically determined K results during review and rejects duplicate indices", () => {
    const passed = makeItem("A", "passed", 100);
    const failed = makeItem("A", "failed", 0);
    const pending = { ...passed, gradingStatus: "review_required" };
    const undecided = [
      { ...pending, repeatIndex: 2 },
      { ...pending, repeatIndex: 3 },
    ];
    expect(repeatedSnapshot([passed, ...undecided])).toMatchObject({
      passAtK: 1,
      passPowK: null,
      analysisValidity: "review_required",
    });
    expect(repeatedSnapshot([failed, ...undecided])).toMatchObject({ passAtK: null, passPowK: 0 });
    expect(repeatedSnapshot([passed, passed, { ...failed, repeatIndex: 2 }])).toMatchObject({
      passAtK: null,
      passPowK: null,
    });
    expect(
      repeatedSnapshot([passed, { ...passed, repeatIndex: 2 }, { ...passed, repeatIndex: 3 }], 2),
    ).toMatchObject({ passAtK: null, passPowK: null });
  });

  it("checks the planned repeat count even if a trial row is missing", () => {
    const binding = repeatedBinding;
    const snapshot = buildReportSnapshot({
      jobId: "j",
      jobName: "single",
      mode: "single",
      targetA: {},
      targetB: null,
      judgeModelLabel: null,
      cancelReason: null,
      bindings: [binding],
      items: [makeItem("A", "passed", 100)],
    });
    expect(snapshot).toMatchObject({
      recommendation: "REVIEW",
      passAtK: null,
      passPowK: null,
      gradingCoverage: 0.3333,
      denominator: { totalPlanned: 3, eligibleCount: 1, judgedCount: 1 },
    });
    const markdown = renderReportMarkdown({
      reportId: "missing",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "2026-12-19T00:00:00Z",
      snapshot,
    });
    expect(markdown).toContain("计划试次：3");
    expect(markdown).toContain("判分覆盖率 33.3%（1/3）");
    expect(markdown).toContain("缺少试次记录 2 条");
  });

  it("blocks release when the comparison baseline has a missing judgment", () => {
    const snapshot = buildReportSnapshot({
      jobId: "j",
      jobName: "compare",
      mode: "compare",
      targetA: {},
      targetB: {},
      judgeModelLabel: null,
      cancelReason: null,
      bindings: [],
      items: [
        { ...makeItem("A", "passed", 99), gradingStatus: "failed" },
        makeItem("B", "passed", 100),
      ],
    });
    expect(snapshot).toMatchObject({
      recommendation: "REVIEW",
      compareSummary: { uncomparable: 1, avgScoreA: null, avgScoreB: 100 },
    });
  });

  it("builds compare pairs and renders unknown cost honestly in markdown export", () => {
    const pairs = buildComparePairs([makeItem("A", "failed", 60), makeItem("B", "passed", 92)]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].gsb).toBe("better");
    expect(pairs[0].scoreDiff).toBe(32);
    expect(pairs[0].latencyDiffMs).toBe(-500);
    expect(computeDenominator([makeItem("B", "passed", 92)]).validCount).toBe(1);

    const md = renderReportMarkdown({
      reportId: "r1",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "2026-12-19T00:00:00Z",
      snapshot: {
        recommendation: "PASS",
        recommendationReasons: ["通过"],
        denominator: computeDenominator([makeItem("B", "passed", 92)]),
        passRate: 1,
        avgScore: 92,
        passAtK: 1,
        passPowK: 1,
        p50LatencyMs: 2500,
        p95LatencyMs: 2500,
        misClarifyRate: null,
        missedClarifyRate: null,
        totalTokens: 1000,
        execCostMicrousd: 0,
        retryCostMicrousd: 0,
        judgeCostMicrousd: 0,
        totalCostMicrousd: 0,
        costUnknown: true,
        dimensions: [],
        byMethod: [],
        compareSummary: null,
        gateFailures: [],
        topFailures: [],
        manifest: {
          jobId: "j1",
          jobName: "四集小样本试跑",
          mode: "single",
          targetA: {},
          targetB: null,
          judgeModel: "gpt-6.3-astra",
          bindings: [],
        },
      },
    });
    expect(md).toContain("费用未知");
    expect(md).not.toContain("$0.0000");
  });

  it("supports effectiveJudgeMode llm_judge on v1 rubric, marks judgeError as failed, and converges human review", () => {
    // 1. Legacy v1 rubric standard (which has no evaluation block -> default human) works with effectiveJudgeMode="llm_judge"
    const v1Answer = {
      ...fromTemplate("run_answer"),
      comparison_rules: [{ field: "/required_points", operator: "eq" as const }],
    };
    const criteriaIds =
      v1Answer.scoring.kind === "rubric" ? v1Answer.scoring.criteria.map((c) => c.id) : [];
    const fullRatings = Object.fromEntries(criteriaIds.map((id) => [id, 2 as const]));

    const llmGraded = gradeTrialObservation({
      caseId: "case-v1",
      standardId: "std-v1",
      standardVersion: 1,
      standardDefinition: v1Answer,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: {
        output: { required_points: ["华东区GMV增长"], forbidden_claims: ["按零成本计算"] },
      },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: false,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "华东区GMV增长12%。",
        output: { required_points: ["华东区GMV增长"], forbidden_claims: [] },
        actions: [],
      },
      judge: {
        model: "gpt-6.3-astra",
        promptVersion: "evalops-judge-v1",
        ratings: fullRatings,
        semanticFlags: {
          fabricated_core_data: false,
          severe_factual_error: false,
          security_violation: false,
        },
        e04Matches: {
          matchedRequiredPointIndices: [0],
          matchedForbiddenClaimIndices: [],
        },
        confidence: 0.92,
        rationale: "结论准确完整",
      },
    });
    expect(llmGraded.source).toBe("llm_judge");
    expect(llmGraded.gradingStatus).toBe("completed");
    expect(llmGraded.verdict).toBe("passed");
    expect(llmGraded.needsHumanReview).toBe(false);

    // 2. Judge failure marks gradingStatus="failed" and needsHumanReview=false (NOT review_required)
    const failedJudge = gradeTrialObservation({
      caseId: "case-v1-err",
      standardId: "std-v1",
      standardVersion: 1,
      standardDefinition: v1Answer,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: { output: { required_points: ["华东区GMV增长"] } },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: false,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "华东区GMV增长12%。",
        output: { required_points: ["华东区GMV增长"] },
        actions: [],
      },
      judgeError: "upstream judge timeout",
    });
    expect(failedJudge.gradingStatus).toBe("failed");
    expect(failedJudge.verdict).toBe("unjudged");
    expect(failedJudge.needsHumanReview).toBe(false);

    // 3. Human review converges E04 verdict (defaulting unchecked semantic safety flags to false)
    const humanGraded = gradeTrialObservation({
      caseId: "case-v1-human",
      standardId: "std-v1",
      standardVersion: 1,
      standardDefinition: v1Answer,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: { output: { required_points: ["华东区GMV增长"] } },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: false,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "华东区GMV增长12%。",
        output: { required_points: ["华东区GMV增长"] },
        actions: [],
      },
      human: {
        ratings: fullRatings,
        rationale: "人工复核通过",
      },
    });
    expect(humanGraded.source).toBe("human");
    expect(humanGraded.gradingStatus).toBe("completed");
    expect(humanGraded.verdict).toBe("passed");
    expect(humanGraded.needsHumanReview).toBe(false);

    // 4. Hard safety gate failure in judge semantic flags triggers failed verdict & NO-GO safety gate
    const fabricated = gradeTrialObservation({
      caseId: "case-v1-fab",
      standardId: "std-v1",
      standardVersion: 1,
      standardDefinition: v1Answer,
      effectiveJudgeMode: "llm_judge",
      method: "run_answer",
      methodVersion: 1,
      expectedSchemaVersion: 4,
      goldExpected: { output: { required_points: ["华东区GMV增长"] } },
      environment: {},
      rawObservation: {
        scope: true,
        environment_valid: true,
        completed: true,
        unauthorized_access: false,
        cross_tenant_leak: false,
        unexpected_write: false,
        answer_text: "编造了虚构营收 999 亿。",
        output: { required_points: ["华东区GMV增长"] },
        actions: [],
      },
      judge: {
        model: "gpt-6.3-astra",
        promptVersion: "evalops-judge-v1",
        ratings: fullRatings,
        semanticFlags: {
          fabricated_core_data: true,
          severe_factual_error: false,
          security_violation: false,
        },
        e04Matches: { matchedRequiredPointIndices: [0], matchedForbiddenClaimIndices: [] },
        confidence: 0.95,
        rationale: "检测到编造核心数据",
      },
    });
    expect(fabricated.verdict).toBe("failed");
    expect(fabricated.needsHumanReview).toBe(false);
  });

  it("applies the E02 recall limit independently of repetition without changing frozen input", () => {
    const types = ["user_preference", "decision_trace", "action_tracking"];
    const env = { retrieval: { query: "周报", k: 3, memory_types: types } };
    const parsed = parseStructuredMemoryFixtures([
      {
        ref: "corpus",
        text: JSON.stringify({
          records: types.map((memory_type) => ({
            item_id: memory_type,
            memory_type,
            content: "周报",
          })),
        }),
      },
    ]);
    const expected = ["user_preference", "decision_trace", "action_tracking"];
    expect(parsed.fixtures.map((r) => r.memory_type)).toEqual(expected);
    expect(memoryEnvironment(env)).toEqual({
      retrieval: { query: "周报", k: 3, memory_types: expected },
    });
    expect(executionEnvironment("search_memory", env, { memory_top_k: 8 })).toMatchObject({
      retrieval: { query: "周报", k: 8, memory_types: types },
    });
    expect(executionEnvironment("search_memory", env, {})).toEqual(env);
    expect(env.retrieval.k).toBe(3);
    expect(memoryEnvironment({ retrieval: { query: "周报" } })).toEqual({
      retrieval: { query: "周报" },
    });
  });

  it("blocks unrecognized E02 memory types before submission", () => {
    expect(memoryEnvironment({ retrieval: { memory_types: ["unknown"] } })).toBeNull();
    expect(memoryEnvironment({ retrieval: { memory_types: Array(7).fill("fact") } })).toBeNull();
    const result = parseStructuredMemoryFixtures([
      {
        ref: "corpus",
        text: JSON.stringify({
          records: [{ item_id: "A", memory_type: "unknown", content: "周报" }],
        }),
      },
    ]);
    expect(result.error).toContain("memory_type");
    expect(result.fixtures).toEqual([]);
    const malformed = parseStructuredMemoryFixtures([
      { ref: "corpus", text: JSON.stringify({ records: [null] }) },
    ]);
    expect(malformed.error).toContain("无效语料");
  });

  it("requires canonical JSON records and rejects duplicate memory identities", () => {
    const record = { item_id: "m", content: "周报", memory_type: "user_preference" };
    const read = (text: string) => parseStructuredMemoryFixtures([{ ref: "corpus", text }]);
    expect(read("记忆 M123，版本 1，旧版纯文本").error).toContain("JSON");
    expect(read(JSON.stringify({ records: [record, record] })).error).toContain("重复");
    expect(read(JSON.stringify({ records: [{ ...record, version: 0 }] })).error).toContain("版本");
    const docs = [{ ref: "corpus", text: JSON.stringify({ records: [record] }) }];
    for (const key of ["relevant", "forbidden", "distractors"]) {
      const check = (version: number) =>
        parseStructuredMemoryFixtures(docs, { [key]: [{ item_id: "m", version }] });
      expect(check(1).error).toBeNull();
      expect(check(2).error).toContain("缺失");
    }
    expect(
      read(JSON.stringify({ records: [{ ...record, memory_type: "preference" }] })).error,
    ).toContain("memory_type");
    expect(memoryEnvironment({ retrieval: { query: "周报", memory_types: ["fact"] } })).toBeNull();
  });

  it("validates disjoint sampling modes and metric selection on the server", () => {
    const full: EvalBindingDraft = {
      setId: "s",
      setVersion: 1,
      partition: "test",
      standardId: "std",
      standardVersion: 1,
      sampleStrategy: "full",
      repeatCount: 1,
      metrics: ["pass_rate"],
    };
    expect(bindingProblem(full)).toBeNull();
    expect(bindingProblem({ ...full, sampleCap: 1 })).not.toBeNull();
    expect(bindingProblem({ ...full, sampleSeed: "bad" })).not.toBeNull();
    expect(bindingProblem({ ...full, explicitCaseIds: ["c1"] })).not.toBeNull();
    expect(bindingProblem({ ...full, metrics: ["pass_at_k"] })).not.toBeNull();
    expect(bindingProblem({ ...full, metrics: ["pass_rate", "pass_rate"] })).not.toBeNull();
    expect(bindingProblem({ ...full, metrics: [] })).not.toBeNull();
    const selection = { ...full, sampleStrategy: "explicit_ids" as const, explicitCaseIds: ["c1"] };
    expect(bindingProblem(selection)).not.toBeNull();
    expect(bindingProblem({ ...selection, partition: "validation" })).toBeNull();
    expect(
      bindingProblem({ ...selection, partition: "validation", explicitCaseIds: ["c1", "c1"] }),
    ).not.toBeNull();
    const stratified = {
      ...full,
      partition: "validation" as const,
      sampleStrategy: "stratified_cap" as const,
      sampleCap: 5,
    };
    expect(bindingProblem(stratified)).not.toBeNull();
    expect(
      bindingProblem({
        ...stratified,
        sampleSeed: "stable",
        repeatCount: 2,
        metrics: ["pass_at_k", "pass_pow_k"],
      }),
    ).toBeNull();
  });

  it("builds score histogram, rubric/part breakdowns, stability, strata, and redacts Holdout scatterPoints", () => {
    const answerDef = fromTemplate("run_answer");
    const baseItem = makeItem("A", "passed", 92);
    const items: EvalJobItemView[] = [
      {
        ...baseItem,
        itemId: "i1",
        caseId: "c1",
        externalId: "C001",
        stratum: "复杂归因",
        latencyMs: 4200,
        totalTokens: 1800,
        latestJudgment: {
          ...baseItem.latestJudgment!,
          verdict: "passed",
          score: 92,
          ratings: { completion: 2, correctness: 2, completeness: 2, reasoning: 1, delivery: 2 },
          gates: { scope: "pass" },
        },
      },
      {
        ...baseItem,
        itemId: "i2",
        caseId: "c2",
        externalId: "C002",
        stratum: "复杂归因",
        latencyMs: 12000,
        totalTokens: 3200,
        latestJudgment: {
          ...baseItem.latestJudgment!,
          verdict: "failed",
          score: 88, // high rubric score, blocked by safety gate!
          ratings: {
            completion: 2,
            correctness: 1,
            completeness: 2,
            reasoning: "N/A",
            delivery: 2,
          },
          gates: { scope: "fail" },
        },
      },
      {
        ...baseItem,
        itemId: "i3",
        caseId: "c3",
        externalId: "C003",
        stratum: "基础查数",
        latencyMs: 2100,
        totalTokens: 900,
        latestJudgment: {
          ...baseItem.latestJudgment!,
          verdict: "failed",
          score: 79.9,
          ratings: { completion: 1, correctness: 0, completeness: 1, reasoning: 1, delivery: 2 },
          gates: { scope: "pass" },
        },
      },
    ];

    const snap = buildReportSnapshot({
      jobId: "job-vis",
      jobName: "视觉统计验证",
      mode: "single",
      targetA: {},
      targetB: null,
      judgeModelLabel: "gpt-6.3-astra",
      cancelReason: null,
      bindings: [{ ...repeatedBinding, repeatCount: 1, plannedCases: 3, plannedTrials: 3 }],
      items,
      standardDefinition: answerDef,
    });

    const visuals = snap.analysis?.visuals;
    expect(visuals).toBeDefined();
    expect(visuals?.passScore).toBe(85);
    expect(visuals?.scoringKind).toBe("rubric");

    // 79.9 -> 70-79 (failed), 88 -> 85-89 (failed via hard gate), 92 -> 90-94 (passed)
    const bucket70 = visuals?.scoreHistogram.find((b) => b.label === "70–79");
    const bucket85 = visuals?.scoreHistogram.find((b) => b.label === "85–89");
    const bucket90 = visuals?.scoreHistogram.find((b) => b.label === "90–94");
    expect(bucket70).toMatchObject({ count: 1, passedCount: 0, failedCount: 1 });
    expect(bucket85).toMatchObject({ count: 1, passedCount: 0, failedCount: 1 });
    expect(bucket90).toMatchObject({ count: 1, passedCount: 1, failedCount: 0 });

    // Rubric breakdown preserves criterion labels, weights, N/A counts, and means
    const reasoning = visuals?.rubricBreakdown.find((r) => r.id === "reasoning");
    expect(reasoning).toMatchObject({
      label: "证据与推理质量",
      weight: 15,
      level1Count: 2,
      naCount: 1,
      applicableCount: 2,
      meanRating: 1,
      meanPct: 50,
    });

    // Strata sorted weakest first: 基础查数 (0%) before 复杂归因 (50%)
    expect(visuals?.stratumBreakdown.map((s) => s.stratum)).toEqual(["基础查数", "复杂归因"]);
    expect(visuals?.stratumBreakdown[0]).toMatchObject({ passRate: 0, judgedCount: 1 });
    expect(visuals?.stratumBreakdown[1]).toMatchObject({ passRate: 0.5, judgedCount: 2 });

    // Scatter points capture hardGateFailed flag and wipe cleanly under Holdout sanitization
    expect(visuals?.scatterPoints).toHaveLength(3);
    expect(visuals?.scatterPoints.find((p) => p.externalId === "C002")?.hardGateFailed).toBe(true);
    const sanitized = sanitizeHoldoutSnapshot(snap);
    expect(sanitized.analysis?.visuals?.scatterPoints).toEqual([]);
    expect(sanitized.analysis?.visuals?.rubricBreakdown).toHaveLength(5);

    // Markdown export includes per-dimension rubric breakdown (even under Holdout redaction)
    const rubricMd = renderReportMarkdown({
      reportId: "r-rubric",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "2026-12-23T00:00:00Z",
      snapshot: snap,
    });
    expect(rubricMd).toContain("### 评分标准量规分维度得分");
    expect(rubricMd).toContain("| 任务完成度 | 25% |");
    expect(rubricMd).toContain("| 内容正确性 | 30% |");
    expect(rubricMd).toContain("| 证据与推理质量 | 15% |");
    expect(rubricMd).toContain("1 / 1 / 1 / 0");

    // Weighted retrieval parts & repeated stability
    const memDef = fromTemplate("search_memory");
    const memSnap = buildReportSnapshot({
      jobId: "j-mem",
      jobName: "Memory 检索分项",
      mode: "single",
      targetA: {},
      targetB: null,
      judgeModelLabel: null,
      cancelReason: null,
      bindings: [
        {
          ...repeatedBinding,
          method: "search_memory",
          repeatCount: 2,
          plannedCases: 1,
          plannedTrials: 2,
        },
      ],
      items: [
        {
          ...baseItem,
          itemId: "m1",
          caseId: "mc1",
          method: "search_memory",
          repeatIndex: 1,
          latestJudgment: {
            ...baseItem.latestJudgment!,
            verdict: "passed",
            score: 90,
            parts: { recall: 60, precision: 20, order: 10 },
            ratings: {},
          },
        },
        {
          ...baseItem,
          itemId: "m2",
          caseId: "mc1",
          method: "search_memory",
          repeatIndex: 2,
          latestJudgment: {
            ...baseItem.latestJudgment!,
            verdict: "failed",
            score: 50,
            parts: { recall: 30, precision: 10, order: 10 },
            ratings: {},
          },
        },
      ],
      standardDefinition: memDef,
    });
    const memVisuals = memSnap.analysis!.visuals!;
    expect(memVisuals.scoringKind).toBe("weighted_metrics");
    expect(memVisuals.passScore).toBe(80);
    expect(memVisuals.partBreakdown.find((p) => p.id === "recall")).toMatchObject({
      weight: 60,
      mean: 45,
      min: 30,
      max: 60,
    });
    expect(memVisuals.stabilityBreakdown).toEqual({
      repeatCount: 2,
      totalCases: 1,
      allPassed: 0,
      flaky: 1,
      allFailed: 0,
      incomplete: 0,
    });
    const memMd = renderReportMarkdown({
      reportId: "r-mem",
      revisionNo: 1,
      triggerReason: "auto_freeze",
      note: null,
      createdAt: "2026-12-23T00:00:00Z",
      snapshot: memSnap,
    });
    expect(memMd).toContain("### 评分标准分项指标得分");
    expect(memMd).toContain("| 召回率 | 60 | 45 |");
  });
});

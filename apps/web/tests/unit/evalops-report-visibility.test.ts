import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { fromTemplate } from "../../src/contracts/evalops-policy";
import { useRead, type ExecClient } from "../../src/features/evalops/client";
import { Reports } from "../../src/features/evalops/reports";
import { JudgmentDimensionBreakdown } from "../../src/features/evalops/trial-drawer";

vi.mock("../../src/features/evalops/client", () => ({ useRead: vi.fn() }));

const report = {
  jobName: "实验记录",
  methods: ["run_search"],
  latestRevisionNo: 2,
  reportId: "report",
  jobId: "job",
  recommendation: "BLOCK",
  updatedAt: "2025-01-01T00:00:00Z",
  validCount: 17,
  eligibleCount: 19,
  passRate: 0.42,
  avgScore: 42,
  totalCostMicrousd: 0,
};

function render(value: unknown, reportId?: string) {
  vi.mocked(useRead).mockReturnValue({ value, error: undefined, retry: vi.fn() });
  return renderToStaticMarkup(createElement(Reports, { client: {} as ExecClient, reportId }));
}

function renderRevision(manifest: unknown) {
  const revision = {
    revisionNo: 1,
    recommendation: "BLOCK",
    note: "保留的修订说明",
    triggerReason: "manual_revision",
    createdAt: report.updatedAt,
    snapshot: {
      manifest,
      analysisValidity: "valid",
      passRate: report.passRate,
      denominator: { validCount: report.validCount, eligibleCount: report.eligibleCount },
      recommendationReasons: [],
      dimensions: [],
      topFailures: [],
      totalTokens: 0,
    },
  };
  return render({ report, revisions: [revision], selectedRevision: revision }, report.reportId);
}

describe("评测报告快照展示", () => {
  it("列表隐藏不完整快照的原建议、分数及有效样本数", () => {
    const html = render({ items: [{ ...report, snapshotIncomplete: true }] });
    expect(html).toContain("无效 · 快照不完整");
    expect(html).not.toMatch(/BLOCK · 阻断发布|42%|均分 42|17 \/ 19/);
    expect(html).toContain("查看报告");
  });

  it.each([
    undefined,
    {},
    { bindings: [{ metrics: ["pass_rate"] }] },
    { targetA: {}, bindings: [] },
    { targetA: {}, bindings: [{}] },
    { targetA: {}, bindings: [{ metrics: [] }] },
    { targetA: {}, bindings: [{ metrics: ["pass_rate"] }, { metrics: ["pass_rate"] }] },
    { targetA: {}, bindings: [{ metrics: ["unknown"] }] },
  ])("配置缺失或无法解析时保留导航和修订说明 %#", (manifest) => {
    const html = renderRevision(manifest);
    expect(html).toContain("无效 · 快照不完整");
    expect(html).toContain("保留的修订说明");
    expect(html).toContain("切换报告修订版本");
    expect(html).toContain("关联运行");
    expect(html).not.toMatch(
      /BLOCK · 阻断发布|VALID · 数据可用|新增修订|复制为新实验|导出 MD|导出 JSON/,
    );
  });

  it("完整单集修订保留真实的阻断结论和操作", () => {
    const html = renderRevision({
      targetA: {},
      bindings: [{ metrics: ["pass_rate"], repeatCount: 1, sampleStrategy: "full" }],
    });
    expect(html).toContain("BLOCK · 阻断发布");
    expect(html).toContain("42%");
    expect(html).toContain("新增修订");
    expect(html).toContain("导出 MD");
    expect(html).not.toContain("无效 · 快照不完整");
  });

  it("总览画像展示端到端五维量规分维度得分表与 N/A 说明", () => {
    const revision = {
      revisionNo: 1,
      recommendation: "PASS",
      note: null,
      triggerReason: "auto_freeze",
      createdAt: report.updatedAt,
      snapshot: {
        manifest: {
          targetA: {},
          bindings: [
            {
              setName: "端到端回答",
              setVersion: 6,
              partition: "validation",
              standardName: "端到端回答",
              standardVersion: 4,
              metrics: ["pass_rate", "mean_score"],
              repeatCount: 1,
              plannedCases: 33,
              plannedTrials: 33,
              sampleStrategy: "full",
            },
          ],
        },
        analysisValidity: "valid",
        passRate: 1,
        avgScore: 100,
        denominator: {
          totalPlanned: 33,
          eligibleCount: 33,
          validCount: 33,
          judgedCount: 33,
          passedCount: 33,
          failedCount: 0,
          unjudgedCount: 0,
          invalidCount: 0,
          reviewPendingCount: 0,
          infraFailedCount: 0,
          cancelledCount: 0,
        },
        recommendationReasons: ["有效通过率 100%"],
        dimensions: [],
        topFailures: [],
        totalTokens: 1000,
        totalCostMicrousd: 0,
        costUnknown: false,
        byMethod: [
          {
            method: "run_answer",
            setName: "端到端回答",
            setVersion: 6,
            partition: "validation",
            standardName: "端到端回答",
            standardVersion: 4,
            judgeMode: "llm_judge",
            eligible: 33,
            valid: 33,
            judged: 33,
            passed: 33,
            failed: 0,
            reviewPending: 0,
            invalid: 0,
            passRate: 1,
            avgScore: 100,
            p50LatencyMs: 12000,
            p95LatencyMs: 25000,
          },
        ],
        analysis: {
          runId: "job",
          releaseSnapshotDigest: null,
          gradingEpoch: 1,
          analysisVersion: "single-set-v4",
          policyDigest: null,
          validity: "valid",
          validityReasons: [],
          caseCount: 33,
          trialCount: 33,
          attemptCount: 33,
          metricAvailability: {},
          slices: [],
          failureSummary: [],
          evidenceRefs: [],
          generatedAt: report.updatedAt,
          visuals: {
            passScore: 85,
            scoringKind: "rubric",
            scoreHistogram: [],
            rubricBreakdown: [
              {
                id: "completion",
                label: "任务完成度",
                weight: 25,
                level2Count: 33,
                level1Count: 0,
                level0Count: 0,
                naCount: 0,
                applicableCount: 33,
                meanRating: 2,
                meanPct: 100,
              },
              {
                id: "reasoning",
                label: "证据与推理质量",
                weight: 15,
                level2Count: 27,
                level1Count: 0,
                level0Count: 0,
                naCount: 6,
                applicableCount: 27,
                meanRating: 2,
                meanPct: 100,
              },
            ],
            partBreakdown: [],
            stabilityBreakdown: null,
            stratumBreakdown: [],
            scatterPoints: [],
          },
        },
      },
    };
    const html = render(
      {
        report: { ...report, methods: ["run_answer"] },
        revisions: [revision],
        selectedRevision: revision,
      },
      report.reportId,
    );
    expect(html).toContain("量规维度打分与档位分布");
    expect(html).toContain("评分标准量规分维度得分明细");
    expect(html).toContain("任务完成度");
    expect(html).toContain("25.0 / 25");
    expect(html).toContain("证据与推理质量");
    expect(html).toContain("27 / 0 / 0 / 6");
    expect(html).toContain("按适用权重重归一");
  });

  it("试次证据抽屉展示单题量规五维定档与折算得分", () => {
    const def = fromTemplate("run_answer");
    const html = renderToStaticMarkup(
      createElement(JudgmentDimensionBreakdown, {
        standard: def,
        judgment: {
          judgmentId: "jg-1",
          judgmentNo: 1,
          source: "llm_judge",
          judgeModel: "gpt-6.1-sol",
          promptVersion: "evalops-judge-v4.3",
          verdict: "passed",
          validity: "valid",
          score: 100,
          gates: {},
          checks: {},
          parts: {
            completion: 29.41,
            correctness: 35.29,
            completeness: 23.53,
            reasoning: null,
            delivery: 11.76,
          },
          ratings: {
            completion: 2,
            correctness: 2,
            completeness: 2,
            reasoning: "N/A",
            delivery: 2,
          },
          confidence: 0.95,
          needsHumanReview: false,
          reviewReason: null,
          rationale: "核对通过",
          evidenceRefs: [],
          costMicrousd: 0,
          costUnknown: false,
          createdBy: null,
          createdAt: "2026-12-23T00:00:00Z",
        },
      }),
    );
    expect(html).toContain("单题量规分维度得分");
    expect(html).toContain("任务完成度");
    expect(html).toContain("29.41 分");
    expect(html).toContain("内容正确性");
    expect(html).toContain("35.29 分");
    expect(html).toContain("证据与推理质量");
    expect(html).toContain("N/A");
    expect(html).toContain("表达与交付质量");
    expect(html).toContain("11.76 分");
  });
});

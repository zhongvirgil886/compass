import { describe, expect, it, vi } from "vitest";
import { targetSummary } from "../../src/features/evalops/experiment-format";
import { targetProblem } from "../../src/server/modules/evalops/execution/preflight";

vi.mock("server-only", () => ({}));

describe("路由实验的独立生成模型", () => {
  const pin = { e01_mode: "flash_only", provider_id: "p", model_label: "模型 A" } as const;
  it("区分默认策略、自动选模及显式模型，运行和报告显示固定模型", () => {
    expect(targetProblem("route_intent", {})).toBeNull();
    expect(targetProblem("route_intent", { e01_mode: "flash_only" })).toBeNull();
    expect(targetProblem("route_intent", pin)).toBeNull();
    expect(targetSummary("route_intent", pin)).toContain("模型 A");
    expect(targetSummary("route_intent", { e01_mode: "flash_only" })).toContain("平台默认");
    expect(targetSummary("route_intent", {})).toBe("JEV + Flash 兜底");
  });
  it("禁止给联合策略、决策模型或记忆检索混入路由模型", () => {
    for (const e01_mode of ["jev_only", "jev_with_flash", undefined] as const)
      expect(targetProblem("route_intent", { ...pin, e01_mode })).not.toBeNull();
    expect(targetProblem("route_intent", pin, "judge")).not.toBeNull();
    expect(targetProblem("route_intent", { ...pin, prompt_snapshot_no: 2 })).not.toBeNull();
    expect(targetProblem("search_memory", { provider_id: "p" })).not.toBeNull();
    expect(targetProblem("search_memory", { memory_top_k: 2 })).toBeNull();
    expect(targetProblem("run_search", pin)).not.toBeNull();
    expect(targetProblem("run_answer", {})).not.toBeNull();
    expect(targetProblem("run_answer", { provider_id: "p" }, "judge")).toBeNull();
  });
});

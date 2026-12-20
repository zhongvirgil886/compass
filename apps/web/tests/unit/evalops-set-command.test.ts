import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { commandSchema } from "../../src/server/modules/evalops/sets/commands";

describe("evalops set command", () => {
  it("accepts the simplified collection split configuration", () => {
    const command = commandSchema.parse({
      requestId: "00000000-0000-4000-8000-000000000001",
      action: "create",
      method: "agent_task",
      meta: {
        name: "Agent 任务集",
        description: "验证 Agent 任务能力",
        purposes: ["regression"],
        split: { min_cases: 10, validation_ratio: 20, test_ratio: 80 },
      },
      caseIds: ["00000000-0000-4000-8000-000000000002"],
    });
    expect(command.meta?.split).toEqual({ min_cases: 10, validation_ratio: 20, test_ratio: 80 });
  });
});

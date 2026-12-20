import { describe, expect, it } from "vitest";
import { splitForPublish } from "../../src/server/modules/evalops/sets/split";
import type { Head, Member } from "../../src/server/modules/evalops/sets/state";

function member(caseId: string, familyId: string, difficulty: string): Member {
  return {
    case_id: caseId,
    case_version: 1,
    source_kind: "manual",
    external_id: caseId,
    payload: { features: { scene: "board", difficulty, risk: [] } },
    membership_id: caseId,
    set_id: "set-1",
    family_id: familyId,
    partition: "unassigned",
    exposure: "unknown",
    stratum: "",
    visible_input: { question: caseId, history: [] },
    environment: {},
    script: [],
    labels: {},
    note: "",
    material_digest: "digest",
    annotation_status: "annotated",
    answer_type: undefined,
    gold_id: "gold",
    current_revision: 1,
    review_round: 1,
    review_status: "confirmed",
    specialty: null,
    roster_revision: null,
    confirmed_review_id: "review",
    basis_digest: "basis",
    added_at: "2026-01-01T00:00:00.000Z",
    added_by: "actor",
  };
}

const head = {
  set_id: "set-1",
  plan: { min_cases: 10, validation_ratio: 20, test_ratio: 80 },
} as unknown as Head;

describe("evalops set publish split", () => {
  it("is deterministic and keeps a family together", () => {
    const rows = [
      member("a1", "family-a", "L1"),
      member("a2", "family-a", "L1"),
      ...Array.from({ length: 8 }, (_, i) => member("b" + i, "family-b" + i, "L2")),
    ];
    const first = splitForPublish(head, rows);
    const second = splitForPublish(head, rows);
    expect(first.map((row) => row.partition)).toEqual(second.map((row) => row.partition));
    expect(
      new Set(first.filter((row) => row.family_id === "family-a").map((row) => row.partition)).size,
    ).toBe(1);
    expect(first.filter((row) => row.partition === "validation").length).toBeGreaterThan(0);
    expect(first.filter((row) => row.partition === "test").length).toBeGreaterThan(0);
  });
});

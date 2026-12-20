import { createHash } from "node:crypto";
import { normalizeSetPlan, type SetMember } from "../../../../contracts/evalops-sets";
import type { Fields } from "../../../../contracts/evalops-sets";
import type { Head, Member } from "./state";

type Family = { key: string; rows: Member[] };

function stableNumber(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sortedStrings(value: unknown) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").toSorted() : [];
}

function bucketKey(row: Member) {
  const f = (row.effective_features ?? row.payload.features) as Fields;
  const values = {
    scene: f.scene ?? null,
    scenarios: sortedStrings(f.scenarios),
    difficulty: f.difficulty ?? null,
    domain: f.domain ?? null,
    risk: sortedStrings(f.risk),
    memory_dependency: f.memory_dependency ?? null,
    environment: sortedStrings(f.environment),
    history_turns: row.visible_input.history.filter((turn) => turn.role === "user").length,
  } satisfies Fields;
  return JSON.stringify(values);
}

function chooseFamilies(families: Family[], target: number, seed: string) {
  const ordered = families.toSorted((a, b) =>
    stableNumber(seed + ":" + a.key).localeCompare(stableNumber(seed + ":" + b.key)),
  );
  const selected = new Set<string>();
  let count = 0;
  for (const family of ordered) {
    const withFamily = count + family.rows.length;
    if (
      withFamily <= target ||
      (count === 0 && target > 0) ||
      Math.abs(withFamily - target) < Math.abs(count - target)
    ) {
      selected.add(family.key);
      count = withFamily;
    }
  }
  return selected;
}

/**
 * Assigns a draft to validation and test partitions at publish time. Families
 * stay together and each feature bucket keeps its approximate ratio.
 */
export function splitForPublish(h: Head, rows: Member[]): Member[] {
  const plan = normalizeSetPlan(h.plan);
  if (rows.length < 2) return rows.map((row) => ({ ...row, partition: "test" }));
  const validationTarget = Math.min(
    rows.length - 1,
    Math.max(1, Math.round((rows.length * plan.validation_ratio) / 100)),
  );
  const families = new Map<string, Family>();
  for (const row of rows) {
    const key = row.family_id || row.case_id;
    const family = families.get(key) ?? { key, rows: [] };
    family.rows.push(row);
    families.set(key, family);
  }
  const buckets = new Map<string, Family[]>();
  for (const family of families.values()) {
    const key = bucketKey(family.rows[0]);
    const bucket = buckets.get(key) ?? [];
    bucket.push(family);
    buckets.set(key, bucket);
  }
  const selected = new Set<string>();
  let assignedValidation = 0;
  for (const [bucket, bucketFamilies] of buckets) {
    const bucketRows = bucketFamilies.reduce((sum, family) => sum + family.rows.length, 0);
    const bucketTarget = Math.round((bucketRows * validationTarget) / rows.length);
    const chosen = chooseFamilies(bucketFamilies, bucketTarget, h.set_id + ":" + bucket);
    for (const family of bucketFamilies) {
      if (chosen.has(family.key)) {
        selected.add(family.key);
        assignedValidation += family.rows.length;
      }
    }
  }
  if (!assignedValidation) {
    const first = [...families.values()].toSorted((a, b) => a.key.localeCompare(b.key))[0];
    if (first) selected.add(first.key);
  }
  if (selected.size === families.size) {
    const last = [...families.values()].toSorted((a, b) => a.key.localeCompare(b.key)).at(-1);
    if (last) selected.delete(last.key);
  }
  return rows.map((row) => ({
    ...row,
    partition: selected.has(row.family_id || row.case_id) ? "validation" : "test",
  }));
}

export function splitCounts(rows: Pick<SetMember, "partition">[]) {
  return {
    validation: rows.filter((row) => row.partition === "validation").length,
    test: rows.filter((row) => row.partition === "test").length,
  };
}

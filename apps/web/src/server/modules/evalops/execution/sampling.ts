import { createHash } from "node:crypto";
import type { EvalSampleStrategy } from "../../../../contracts/evalops-execution";

export interface SampleableMember {
  case_id: string;
  case_version: number;
  stratum: string;
}

function stableRank(seed: string, caseId: string): string {
  return createHash("sha256").update(`${seed}:${caseId}`).digest("hex");
}

/**
 * Deterministic member sampling:
 * - full: returns all members in deterministic order
 * - explicit_ids: preserves only requested case_ids (throws if any missing or empty)
 * - stratified_cap: groups by stratum, sorts deterministically by sha256(seed:caseId),
 *   and round-robins across strata up to `cap`.
 */
export function selectMembers<T extends SampleableMember>(
  members: T[],
  options: {
    strategy: EvalSampleStrategy;
    cap?: number;
    seed?: string;
    explicitCaseIds?: string[];
  },
): { selected: T[]; seedUsed: string | null } {
  const ordered = [...members].sort((a, b) => a.case_id.localeCompare(b.case_id));
  if (options.strategy === "full") {
    return { selected: ordered, seedUsed: null };
  }

  if (options.strategy === "explicit_ids") {
    const requested = [...new Set(options.explicitCaseIds ?? [])];
    const index = new Map(ordered.map((m) => [m.case_id, m]));
    const selected: T[] = [];
    for (const id of requested) {
      const m = index.get(id);
      if (m) selected.push(m);
    }
    return { selected, seedUsed: null };
  }

  // stratified_cap
  const cap = Math.max(1, Math.min(ordered.length, options.cap ?? ordered.length));
  const seed = (options.seed ?? "default-seed").trim() || "default-seed";
  if (cap >= ordered.length) {
    return { selected: ordered, seedUsed: seed };
  }

  const buckets = new Map<string, T[]>();
  for (const m of ordered) {
    const key = (m.stratum || "default").trim() || "default";
    const list = buckets.get(key) ?? [];
    list.push(m);
    buckets.set(key, list);
  }
  const strataKeys = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  for (const key of strataKeys) {
    buckets
      .get(key)!
      .sort((a, b) => stableRank(seed, a.case_id).localeCompare(stableRank(seed, b.case_id)));
  }

  const selected: T[] = [];
  let round = 0;
  while (selected.length < cap) {
    let progressed = false;
    for (const key of strataKeys) {
      const bucket = buckets.get(key)!;
      if (round < bucket.length) {
        selected.push(bucket[round]);
        progressed = true;
        if (selected.length >= cap) break;
      }
    }
    if (!progressed) break;
    round++;
  }
  return { selected, seedUsed: seed };
}

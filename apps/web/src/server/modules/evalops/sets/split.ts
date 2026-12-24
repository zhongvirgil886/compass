import { reject } from "../../../platform/errors";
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

export interface SplitHistoryContext {
  /** 全部历史冻结版（version < h.version，含已软删成员历史）中曾落入 test 的母题家族 */
  historicalTestFamilies: ReadonlySet<string>;
  /** 全部历史冻结版中曾落入 validation 的母题家族 */
  historicalValidationFamilies: ReadonlySet<string>;
  /** 工作区 evalops_family_usage 中 purpose IN ('tuning', 'exposed') 的母题家族 */
  workspaceTunedOrExposedFamilies: ReadonlySet<string>;
}

/**
 * Assigns a draft to validation and test partitions at publish time.
 * Families stay together, historical test/validation/exposed partitions are preserved
 * without reshuffling, and each unlocked feature bucket keeps its approximate ratio.
 */
export function splitForPublish(h: Head, rows: Member[], history?: SplitHistoryContext): Member[] {
  const histTest = history?.historicalTestFamilies ?? new Set<string>();
  const histVal = history?.historicalValidationFamilies ?? new Set<string>();
  const tunedOrExposed = history?.workspaceTunedOrExposedFamilies ?? new Set<string>();

  if (h.plan?.fixed_partitions === true) {
    const assigned = new Map<string, string>();
    for (const row of rows) {
      if (row.partition !== "test" && row.partition !== "validation")
        reject("validation_failed", "固定分组中的每道题都需要分区。");
      if (row.partition === "test" && row.exposure !== "clear")
        reject("validation_failed", "测试集包含已曝光或待核实的题目。");
      const family = row.family_id?.trim() || row.case_id;
      if (row.partition === "test" && (tunedOrExposed.has(family) || histVal.has(family)))
        reject("validation_failed", `母题家族 ${family} 已用于调优/验证或曝光，禁止放入测试集。`);
      if (assigned.has(family) && assigned.get(family) !== row.partition)
        reject("validation_failed", "同一母题必须放在同一分区。");
      assigned.set(family, row.partition);
    }
    return rows;
  }

  const families = new Map<string, Family>();
  for (const row of rows) {
    const key = row.family_id?.trim() || row.case_id;
    const family = families.get(key) ?? { key, rows: [] };
    family.rows.push(row);
    families.set(key, family);
  }

  const lockedValidation = new Set<string>();
  const lockedTest = new Set<string>();
  for (const [key, family] of families) {
    const hasExposed = family.rows.some((r) => r.exposure === "exposed");
    const isTunedOrHistVal = histVal.has(key) || tunedOrExposed.has(key);
    if (histTest.has(key)) {
      if (hasExposed || isTunedOrHistVal) {
        reject(
          "validation_failed",
          `母题家族 ${key} 曾属历史测试集但已被曝光或用于调优，禁止自动发布，请人工核对处理。`,
        );
      }
      // Only keep historical test families in test when every member is exposure='clear'
      // (DB CHECK requires partition <> 'test' OR exposure = 'clear').
      if (family.rows.every((r) => r.exposure === "clear")) {
        lockedTest.add(key);
      } else {
        lockedValidation.add(key);
      }
    } else if (hasExposed || isTunedOrHistVal) {
      lockedValidation.add(key);
    }
  }

  const unlocked = [...families.values()].filter(
    (f) => !lockedValidation.has(f.key) && !lockedTest.has(f.key),
  );
  const selected = new Set<string>(lockedValidation);

  // 保留单题未曝光、无历史约束评测集既有行为（落 test）；若单题已曝光则已锁入 validation
  if (
    rows.length < 2 &&
    unlocked.length === 1 &&
    lockedValidation.size === 0 &&
    lockedTest.size === 0
  ) {
    return rows.map((row) => ({ ...row, partition: "test" }));
  }

  if (unlocked.length > 0) {
    const plan = normalizeSetPlan(h.plan);
    const totalRows = rows.length;
    const lockedValRows = [...lockedValidation].reduce(
      (sum, key) => sum + (families.get(key)?.rows.length ?? 0),
      0,
    );
    const unlockedRows = unlocked.reduce((sum, family) => sum + family.rows.length, 0);
    const globalValTarget = Math.min(
      totalRows - (lockedTest.size > 0 ? 0 : 1),
      Math.max(1, Math.round((totalRows * plan.validation_ratio) / 100)),
    );
    const remainingValTarget = Math.max(0, Math.min(unlockedRows, globalValTarget - lockedValRows));

    const buckets = new Map<string, Family[]>();
    for (const family of unlocked) {
      const key = bucketKey(family.rows[0]);
      const bucket = buckets.get(key) ?? [];
      bucket.push(family);
      buckets.set(key, bucket);
    }

    const selectedUnlocked = new Set<string>();
    let assignedUnlockedVal = 0;
    for (const [bucket, bucketFamilies] of buckets) {
      const bucketRows = bucketFamilies.reduce((sum, family) => sum + family.rows.length, 0);
      const bucketTarget =
        unlockedRows > 0 ? Math.round((bucketRows * remainingValTarget) / unlockedRows) : 0;
      const chosen = chooseFamilies(bucketFamilies, bucketTarget, h.set_id + ":" + bucket);
      for (const family of bucketFamilies) {
        if (chosen.has(family.key)) {
          selectedUnlocked.add(family.key);
          assignedUnlockedVal += family.rows.length;
        }
      }
    }
    if (lockedValidation.size === 0 && assignedUnlockedVal === 0 && unlocked.length > 1) {
      const first = unlocked.toSorted((a, b) => a.key.localeCompare(b.key))[0];
      if (first) selectedUnlocked.add(first.key);
    }
    if (lockedTest.size === 0 && selectedUnlocked.size === unlocked.length && unlocked.length > 1) {
      const last = unlocked.toSorted((a, b) => a.key.localeCompare(b.key)).at(-1);
      if (last) selectedUnlocked.delete(last.key);
    }
    for (const key of selectedUnlocked) selected.add(key);
  }

  return rows.map((row) => ({
    ...row,
    partition: selected.has(row.family_id?.trim() || row.case_id) ? "validation" : "test",
  }));
}

export function splitCounts(rows: Pick<SetMember, "partition">[]) {
  return {
    validation: rows.filter((row) => row.partition === "validation").length,
    test: rows.filter((row) => row.partition === "test").length,
  };
}

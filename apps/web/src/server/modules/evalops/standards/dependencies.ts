import {
  casesFor,
  standardExamples,
  standardTemplates,
} from "../../../../contracts/evalops-scoring";
import {
  calibrationInputs,
  validDefinition,
  type Definition,
} from "../../../../contracts/evalops-policy";
import { targets } from "../../../../contracts/evalops-targets";
import policySchema from "../../../../contracts/evalops-standard-v4.schema.json";
import expectations from "../../../../contracts/evalops-expectations.schema.json";
import goldV3 from "../sets/gold-expected-v3.schema.json";
import scopedSchema from "../../../../contracts/evalops-standard-v3.schema.json";
import goldSchema from "../sets/gold-expected-v1.schema.json";
import extendedGoldSchema from "../sets/gold-expected-v2.schema.json";
import genericSchema from "../../../../contracts/evalops-standard-v2.schema.json";
import schema from "../../../../contracts/evalops-standard-v1.schema.json";
import type { StandardVersion } from "../../../../contracts/evalops-standards";
import { reject } from "../../../platform/errors";
import { digest } from "../sets/import-validation";
import type { Context } from "../sets/state";

// 由测试核对源码，部署产物无需携带 TypeScript 文件。
export const graderSourceDigest =
  "021954902cfad2305079dea76af6a7ed159a2a0a75865acc1a63a3b1de78c1d7";
export const searchRubricSourceDigest =
  "6acb23b7056733534bede03453428590f0235e341f5cab952267181330f47a0f";
// 旧版依赖继续按原始 Schema、门槛和校准组计算，新增判分器单独登记。
const schemaDigest = digest(schema);
export const finalAnswerSourceDigest =
  "886c5434cb1f21e183ae3e7e9a9d3a764e1b69059f5088e137dd23da21763986";
const searchSchema = {
  ...schema,
  oneOf: schema.oneOf.filter((branch) => branch.properties.grader.const !== "run_answer@2.0.0"),
};
const searchSchemaDigest = digest(searchSchema);
const legacySchemaDigest = digest({
  ...schema,
  oneOf: searchSchema.oneOf.filter(
    (branch) => branch.properties.grader.const !== "run_search@2.0.0",
  ),
});
const coverage = standardExamples.find((x) => x.definition.scoring.kind === "coverage")!.definition;
const gates = Object.fromEntries(Object.values(standardTemplates).map((d) => [d.method, d.gates]));

const originalAnswer = standardExamples.find((x) => x.standard_id === "answer")!.definition;
const searchGates = { ...gates, run_answer: originalAnswer.gates };
export const executionSourceDigest =
  "51058d2c3437033e023751bf62267424a3af7fa0a5705ee939ff2aeaba0fa886";
export const genericSourceDigest =
  "f44a9085684abf5d739627645a499f4639c55b0d4c23fa8e9288aa0fdce93a5c";
export const policySourceDigest =
  "1b1d49dc9531c045450e98795fd224d1f8c928a9a3a9bdb6151d41c3a380fc90";
export function publicationDigests(d: Definition) {
  if (d.schema_version === 4)
    return {
      definitionDigest: digest(d),
      schemaDigest: digest({
        genericSchema,
        policySchema,
        goldSchema,
        extendedGoldSchema,
        goldV3,
        expectations,
        targets,
      }),
      baselineDigest: digest({
        baseline: d.baseline,
        gates,
        templates: standardExamples,
        policy: d.policy,
      }),
      graderDigest: digest({
        policySourceDigest,
        executionSourceDigest,
        genericSourceDigest,
        graderSourceDigest,
        searchRubricSourceDigest,
        finalAnswerSourceDigest,
      }),
      calibrationDigest: digest(calibrationInputs(d)),
    };
  if (d.schema_version === 3)
    return {
      definitionDigest: digest(d),
      schemaDigest: digest({
        genericSchema,
        scopedSchema,
        goldSchema,
        extendedGoldSchema,
        targets,
      }),
      baselineDigest: digest({ baseline: d.baseline, gates, templates: standardExamples }),
      graderDigest: digest({
        executionSourceDigest,
        genericSourceDigest,
        graderSourceDigest,
        searchRubricSourceDigest,
        finalAnswerSourceDigest,
      }),
      calibrationDigest: digest(calibrationInputs(d)),
    };
  if (d.schema_version === 2)
    return {
      definitionDigest: digest(d),
      schemaDigest: digest(genericSchema),
      baselineDigest: digest({ baseline: d.baseline, gates, templates: standardExamples }),
      graderDigest: digest({
        grader: d.grader,
        genericSourceDigest,
        graderSourceDigest,
        searchRubricSourceDigest,
        finalAnswerSourceDigest,
      }),
      calibrationDigest: digest(calibrationInputs(d)),
    };
  const finalAnswer = d.grader === "run_answer@2.0.0";
  const rubric = d.grader === "run_search@2.0.0";
  return {
    definitionDigest: digest(d),
    schemaDigest: finalAnswer ? schemaDigest : rubric ? searchSchemaDigest : legacySchemaDigest,
    baselineDigest: digest({
      baseline: d.baseline,
      gates: finalAnswer
        ? gates
        : rubric
          ? searchGates
          : { ...searchGates, run_search: coverage.gates },
    }),
    graderDigest: digest({
      grader: d.grader,
      method: d.method,
      method_version: d.method_version,
      expected_schema_version: d.expected_schema_version,
      graderSourceDigest: rubric ? searchRubricSourceDigest : graderSourceDigest,
      ...(finalAnswer ? { finalAnswerSourceDigest, searchRubricSourceDigest } : {}),
    }),
    calibrationDigest: digest(casesFor(d)),
  };
}

// 退役仅阻止新绑定。已创建的任务继续核对当时固定的完整判分依赖。
export function matchesSnapshot(snapshot: {
  standardDefinition: Definition;
  standardDigest: string;
  dependencies?: Record<string, string>;
}) {
  const d = snapshot.standardDefinition;
  if (d.schema_version !== 4) return false;
  if (!snapshot.dependencies || !validDefinition(d)) return false;
  const expected = publicationDigests(d);
  return (
    expected.definitionDigest === snapshot.standardDigest &&
    Object.entries(expected).every(([key, value]) => snapshot.dependencies?.[key] === value)
  );
}

export async function verifyPublication(
  { db, scope }: Context,
  v: StandardVersion,
  purpose: "bind" | "upgrade" = "bind",
): Promise<Record<string, string>> {
  if (purpose === "bind" && v.definition.schema_version !== 4)
    reject("validation_failed", "请先将历史标准升级为 v4。");
  if (v.status !== "published" || !validDefinition(v.definition)) {
    reject("validation_failed", "请选择已发布且判分规则有效的标准版本。");
  }
  const { rows } = await db.query<{ action: string; safe_summary: Record<string, unknown> }>(
    `SELECT action,safe_summary FROM web.audit_event
     WHERE tenant_id=$1 AND workspace_id=$2 AND target_id=$3 AND target_type='evalops'
       AND action IN ('evalops.standards.publish','evalops.standards.schema_upgrade') AND outcome='success' AND safe_summary->>'version'=$4`,
    [scope.tenantId, scope.workspaceId, v.standardId, String(v.version)],
  );
  // 迁移只追加转换证明。原始发布事件缺失、重复或被改写时仍须拒绝绑定。
  const releases = rows.filter((row) => row.action === "evalops.standards.publish");
  const upgrades = rows.filter((row) => row.action === "evalops.standards.schema_upgrade");
  const original = releases[0]?.safe_summary;
  const converted = upgrades[0]?.safe_summary;
  const active = converted ?? original;
  const expected = publicationDigests(v.definition);
  if (
    releases.length !== 1 ||
    upgrades.length > 1 ||
    (converted &&
      (v.definition.schema_version !== 4 ||
        converted.sourceDigest !== original.definitionDigest ||
        converted.sourcePublicationDigest !== digest(original))) ||
    Object.entries(expected).some(([key, value]) => active[key] !== value)
  ) {
    reject("validation_failed", "该版标准的发布记录缺失或依赖已变化，请核对后重新发布。");
  }
  return expected;
}

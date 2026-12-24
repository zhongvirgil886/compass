import {
  agentTaskAdapter,
  agentTaskMethod,
  targetFor,
} from "../../../../contracts/evalops-targets";
import { randomUUID } from "node:crypto";
import Ajv2020 from "ajv/dist/2020.js";
import { z } from "zod";
import caseSchema from "../../../../contracts/case-v2.schema";
import type { CaseFeatures } from "../../../../contracts/evalops";
import { valueSets } from "../../../../contracts/evalops-values";
import type { SetCommand, SetResult, Fields, SetMeta } from "../../../../contracts/evalops-sets";
import { reject } from "../../../platform/errors";
import { auditEvalOps } from "../store";
import { digest, materialDigest, plannedInput } from "./import-validation";
import {
  allMembers,
  basis,
  candidates,
  heads,
  refs,
  snapshots,
  toCandidate,
  visible,
  type Context,
  type Head,
  type Member,
} from "./state";
import { verifyMaterials } from "./materials";
import { publish } from "./publish";
import { resetGold, writeGold } from "./gold";
import {
  normalizeOutputSchema,
  type SetInvocation,
} from "../../../../contracts/evalops-output-schema";

const label = z.string().trim().min(1);
const unique = (xs: string[]) => new Set(xs).size === xs.length;
const positive = z.number().int().positive().max(2147483647);
const metadata = z.strictObject({
  name: label.max(48),
  description: label.max(120),
  purposes: z
    .array(
      z.enum([
        "smoke",
        "regression",
        "benchmark",
        "specialized",
        "comparison",
        "challenge",
        "safety",
        "online",
      ]),
    )
    .min(1)
    .refine(unique),
  split: z
    .strictObject({
      min_cases: positive,
      validation_ratio: z.number().int().min(1).max(99),
      test_ratio: z.number().int().min(1).max(99),
    })
    .refine((value) => value.validation_ratio + value.test_ratio === 100, {
      message: "验证集和测试集比例需合计 100%。",
    })
    .optional(),
  sampling_goal: z.enum(["business", "capability", "risk"]).optional(),
  tags: z.array(label.max(40)).max(3).refine(unique).optional(),
});
const fieldMap = z.record(z.string(), z.unknown());
const ids = z.array(z.uuid()).min(1).max(500).refine(unique);
export const commandSchema = z.strictObject({
  requestId: z.uuid(),
  standardId: z.uuid().optional(),
  standardVersion: positive.optional(),
  setId: z.uuid().optional(),
  expectedRevision: positive.optional(),
  memberId: z.uuid().optional(),
  version: positive.optional(),
  action: z.enum([
    "create",
    "config",
    "add",
    "remove",
    "annotate",
    "replay",
    "partition",
    "save",
    "submit",
    "return",
    "revise",
    "confirm",
    "preflight",
    "publish",
    "copy",
    "next",
  ]),
  meta: metadata.optional(),
  method: label.optional(),
  profile: label.max(80).optional(),
  outputSchema: fieldMap.optional(),
  // 旧版回放与导入仍会携带这些字段。新建集合不再接受它们。
  answerType: z.enum(["plain", "evidence"]).optional(),
  history: z
    .array(
      z.strictObject({
        turn_id: label.max(120),
        role: z.enum(["user", "assistant"]),
        text: label.max(32000),
      }),
    )
    .max(500)
    .refine((rows) => unique(rows.map((row) => row.turn_id)))
    .optional(),
  caseIds: ids.optional(),
  memberIds: ids.optional(),
  labels: fieldMap.optional(),
  stratum: label.optional(),
  environment: fieldMap.optional(),
  script: z.array(fieldMap).optional(),
  note: z.string().max(4000).optional(),
  partition: z.enum(["validation", "test", "unassigned"]).optional(),
  independent: label.max(8000).optional(),
  draft: z
    .strictObject({
      payload: fieldMap,
      evidenceRefs: z.array(label.max(300)).max(80).refine(unique),
      reason: label.max(4000).optional(),
    })
    .optional(),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  proposalId: z.uuid().optional(),
  goldRevision: z.number().int().nonnegative().optional(),
});
// Reuse v2 field definitions, including the per-metric count, executable and
// conflict constraints. A member may annotate just the relevant fields.
const metricKeys = [
  "involves_metric",
  "mentions_metric",
  "metric_terms",
  "specifies_definition",
  "metric_checks",
] as const;
const editableDetails = [...metricKeys, "period_given", "scope_given", "dimensions"] as const;
const { metricCheck, text, count, features } = caseSchema.$defs;
const matchesDetails = new Ajv2020({ strict: false, ownProperties: true }).compile<
  Partial<CaseFeatures>
>({
  type: "object",
  $defs: { metricCheck, text, count },
  properties: Object.fromEntries(editableDetails.map((k) => [k, features.properties[k]])),
});

function validateLabels(labels: Fields, previous: Fields) {
  const single = [
    "scene",
    "domain",
    "difficulty",
    "memory_dependency",
    "context_dependency",
    "tool_dependency",
    "skill_dependency",
  ];
  const multi = ["scenarios", "requested_outputs", "risk", "environment", "subsystems"];
  for (const [k, v] of Object.entries(labels)) {
    if (editableDetails.some((name) => name === k)) continue;
    if (![...single, ...multi].includes(k)) reject("validation_failed", "此特征仅供读取。");
    const field =
      k === "scene"
        ? "scenes"
        : k === "scenarios"
          ? "scenes"
          : k === "requested_outputs"
            ? "outputs"
            : k;
    const values = valueSets[field as keyof typeof valueSets];
    if (v === null) continue;
    const codes = multi.includes(k) ? z.array(z.string()).refine(unique).parse(v) : [v];
    if (
      codes.some((code) => !values.some((o) => o.value === code)) ||
      (k === "environment" && codes.includes("normal") && codes.length > 1)
    )
      reject("validation_failed", "特征超出字典范围。");
  }
  const merged = { ...previous, ...labels };
  if (
    Object.hasOwn(merged, "scene") &&
    Array.isArray(merged.scenarios) &&
    (merged.scenarios[0] ?? null) !== merged.scene
  )
    reject("validation_failed", "请将主场景放在场景列表首位。");
  if (!matchesDetails(merged))
    reject("validation_failed", "请检查指标名称、口径数量与存在性、可执行性、冲突来源和维度。");
  if (!metricKeys.some((k) => Object.hasOwn(labels, k))) return;
  const { involves_metric, mentions_metric, metric_terms, specifies_definition, metric_checks } =
    merged;
  if (involves_metric !== true) {
    if (mentions_metric || metric_terms?.length || specifies_definition || metric_checks?.length)
      reject("validation_failed", "请先确认题目涉及业务指标。");
    return;
  }
  if (!metric_checks?.length || metric_checks.some((c) => !c.origin))
    reject("validation_failed", "请逐项填写指标名称与来源。");
  if (mentions_metric === true && !metric_terms?.length)
    reject("validation_failed", "提到指标时请填写本轮原词。");
  if (mentions_metric === false && metric_terms?.length)
    reject("validation_failed", "本轮未提到指标时请清空原词。");
}
async function create(ctx: Context, meta: SetMeta, c: SetCommand, from?: Head, members?: Member[]) {
  const requestedMethod = c.method ?? from?.invocation.method ?? "manual";
  let method = requestedMethod === agentTaskMethod ? agentTaskAdapter : requestedMethod;
  if (method !== "manual" && !targetFor(method) && c.outputSchema) method = agentTaskAdapter;
  const target = targetFor(method);
  if (!target && method !== "manual") reject("validation_failed", "评测对象未注册。");
  let outputSchema;
  try {
    outputSchema = normalizeOutputSchema(c.outputSchema);
  } catch (error) {
    reject("validation_failed", error instanceof Error ? error.message : "输出字段定义无效。");
  }
  if (!outputSchema) reject("validation_failed", "评测集必须定义输出字段。");
  const retain = from && from.invocation.method === method;
  if (from && !retain && from.invocation.method !== "manual")
    reject("validation_failed", "更换评测对象时请重新选题。");
  const count = members?.length ?? c.caseIds?.length ?? 0;
  const legacyPlan = {
    target: count,
    validation: 0,
    test: 0,
    strata: c.stratum
      ? [{ label: label.max(100).parse(c.stratum), target: count, answer_type: c.answerType }]
      : [],
  };
  const plan = retain
    ? meta.split
      ? { ...from.plan, ...meta.split }
      : from.plan
    : target
      ? (meta.split ?? legacyPlan)
      : null;
  const { db, scope, actor } = ctx;
  const result = await db.query<{ set_id: string }>(
    `INSERT INTO web.evalops_set(tenant_id,workspace_id,name,description,purposes,sampling_goal,tags,created_by,updated_by,plan,invocation,review_policy)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11) RETURNING set_id`,
    [
      scope.tenantId,
      scope.workspaceId,
      meta.name,
      meta.description,
      meta.purposes,
      "business",
      [],
      actor,
      plan,
      retain
        ? {
            ...from.invocation,
            ...(outputSchema
              ? {
                  output_schema: outputSchema,
                  adapter: from.invocation.adapter ?? method,
                }
              : {}),
            ...(c.profile ? { profile: c.profile } : {}),
          }
        : ({
            method,
            version: target?.version ?? 1,
            ...(c.profile
              ? { profile: c.profile }
              : requestedMethod !== method
                ? { profile: requestedMethod }
                : {}),
            output_schema: outputSchema,
            adapter: method === agentTaskMethod ? agentTaskAdapter : method,
          } satisfies SetInvocation),
      { graded: !!target },
    ],
  );
  return (await heads(ctx, result.rows[0].set_id))[0];
}
async function add(ctx: Context, h: Head, c: SetCommand, copy?: Member[]) {
  const sources = copy ?? (await candidates(ctx, "all", ids.parse(c.caseIds)));
  if (!sources.length || (!copy && sources.length !== c.caseIds?.length))
    reject("conflict", "候选不可用，请刷新。");
  for (const source of sources) {
    const orig = copy?.find((m) => m.case_id === source.case_id);
    const item = toCandidate(source);
    const partition = h.plan?.fixed_partitions && orig ? orig.partition : "unassigned";
    const stratum = c.stratum ?? orig?.stratum;
    const id = randomUUID();
    const row = {
      membership_id: id,
      case_id: item.caseId,
      case_version: item.caseVersion,
      visible_input: orig?.visible_input ?? { question: item.question, history: item.history },
      environment: c.environment ?? orig?.environment ?? {},
      script: c.script ?? orig?.script ?? [],
      labels: orig?.labels ?? {},
    };
    let answerType = orig?.answer_type;
    if (Array.isArray(h.plan?.strata) && h.plan.strata.length) {
      const check = plannedInput(h, { ...row, stratum });
      if (check.reason) reject("validation_failed", check.reason);
      answerType = check.answerType;
    }
    if (row.environment.history_status === "single_turn" && row.visible_input.history.length)
      reject("validation_failed", "有前文的样本无需单轮确认。");
    const hash = materialDigest(
      row,
      h.invocation,
      verifyMaterials(ctx.scope, ctx.actor, refs(source, row.environment)),
    );
    await ctx.db.query(
      `INSERT INTO web.evalops_set_member(tenant_id,workspace_id,set_id,membership_id,case_id,case_version,added_by,updated_by,added_in_version,
 family_id,family_status,partition,exposure,visible_input,environment,script,labels,material_digest,stratum,answer_type,pair_id,topic_ref,origin)
 VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,'verified',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        ctx.scope.tenantId,
        ctx.scope.workspaceId,
        h.set_id,
        id,
        item.caseId,
        item.caseVersion,
        ctx.actor,
        h.version,
        orig?.family_id ?? item.familyId,
        partition,
        orig?.exposure ?? "unknown",
        row.visible_input,
        row.environment,
        JSON.stringify(row.script),
        row.labels,
        hash,
        stratum ?? null,
        answerType ?? null,
        orig?.pair_id ?? null,
        item.externalId,
        source.source_kind,
      ],
    );
  }
}
async function edit(ctx: Context, h: Head, members: Member[], c: SetCommand) {
  const { db, actor } = ctx;
  if (c.action === "config") {
    const meta = metadata.parse(c.meta);
    await db.query(
      "UPDATE web.evalops_set SET name=$1,description=$2,purposes=$3,plan=$4 WHERE set_id=$5",
      [
        meta.name,
        meta.description,
        meta.purposes,
        meta.split ? { ...h.plan, ...meta.split } : h.plan,
        h.set_id,
      ],
    );
    if (c.outputSchema || c.profile) {
      let outputSchema;
      try {
        outputSchema = normalizeOutputSchema(c.outputSchema);
      } catch (error) {
        reject("validation_failed", error instanceof Error ? error.message : "输出字段定义无效。");
      }
      const invocation = {
        ...h.invocation,
        ...(c.profile ? { profile: c.profile } : {}),
        ...(outputSchema
          ? { output_schema: outputSchema, adapter: h.invocation.adapter ?? h.invocation.method }
          : {}),
      } satisfies SetInvocation;
      await db.query("UPDATE web.evalops_set SET invocation=$1 WHERE set_id=$2", [
        invocation,
        h.set_id,
      ]);
      for (const member of members) await resetGold(ctx, member);
    }
    return;
  }
  if (c.action === "add") return add(ctx, h, c);
  const selected = ids.parse(c.memberIds ?? [c.memberId]);
  const rows = members.filter((m) => selected.includes(m.membership_id));
  if (!rows.length || rows.length !== selected.length) reject("not_found");
  if (c.action === "remove") {
    if (rows.length === members.length) reject("conflict", "请至少保留一条样本。");
    await db.query(
      `UPDATE web.evalops_set_member SET removed_at=now(),removed_in_version=$1,removed_by=$2,updated_by=$2,updated_at=now() WHERE set_id=$3 AND membership_id=ANY($4::uuid[])`,
      [h.version, actor, h.set_id, selected],
    );
    return;
  }
  if (c.action === "partition" && c.partition) {
    const families = new Set(rows.map((m) => m.family_id ?? m.case_id));
    const targets = members.filter((m) => families.has(m.family_id ?? m.case_id));

    await db.query(
      "UPDATE web.evalops_set_member SET partition=$1,updated_by=$2,updated_at=now() WHERE set_id=$3 AND membership_id=ANY($4::uuid[])",
      [c.partition, actor, h.set_id, targets.map((m) => m.membership_id)],
    );
    for (const m of targets) if (m.partition !== c.partition) await resetGold(ctx, m);
    return;
  }
  if (rows.length !== 1) reject("validation_failed");
  const m = rows[0];
  if (c.action === "replay") {
    if (!h.plan || !c.environment || !c.script || !c.history)
      reject("validation_failed", "请提供完整回放输入。");
    const next = {
      ...m,
      environment: c.environment,
      script: c.script,
      visible_input: { ...m.visible_input, history: c.history },
    };
    const check = plannedInput(h, next);
    if (check.reason) reject("validation_failed", check.reason);
    if (c.environment.history_status === "single_turn" && c.history.length)
      reject("validation_failed", "已补录前文，请取消单轮确认。");
    const hash = basis(ctx, next, h);
    if (hash === m.material_digest) return;
    await db.query(
      `UPDATE web.evalops_set_member SET environment=$1,script=$2,visible_input=$3,material_digest=$4,
    input_revision=input_revision+(visible_input IS DISTINCT FROM $3)::int,
    environment_revision=environment_revision+(environment IS DISTINCT FROM $1)::int,
    script_revision=script_revision+(script IS DISTINCT FROM $2)::int,
    updated_by=$5,updated_at=now() WHERE membership_id=$6`,
      [
        next.environment,
        JSON.stringify(next.script),
        next.visible_input,
        hash,
        actor,
        m.membership_id,
      ],
    );
    return resetGold(ctx, m);
  }
  if (c.action === "annotate") {
    const changes = fieldMap.parse(c.labels);
    validateLabels(changes, m.labels);
    const labels = { ...m.labels, ...changes };
    const hash = basis(ctx, { ...m, labels }, h);
    await db.query(
      `UPDATE web.evalops_set_member SET labels=$1,note=$2,annotation_status='annotated',annotation_revision=annotation_revision+1,annotated_by=$3,annotated_at=now(),material_digest=$4,updated_by=$3,updated_at=now() WHERE membership_id=$5`,
      [labels, c.note ?? "", actor, hash, m.membership_id],
    );
    if (hash !== m.material_digest) await resetGold(ctx, m);
    return;
  }
  return writeGold(ctx, h, m, c);
}
export async function executeCommand(ctx: Context, c: SetCommand): Promise<SetResult> {
  const { db, scope, actor } = ctx;
  const args = [scope.tenantId, scope.workspaceId, actor, c.requestId];
  const requestHash = digest(c);
  // 与脚本导入共用工作区锁，避免分组、曝光检查与新成员写入交错。
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    "evalops:import:" + scope.tenantId + ":" + scope.workspaceId,
  ]);
  const prior = (
    await db.query<{ receipt: SetResult; request_digest: string }>(
      "SELECT receipt,request_digest FROM web.evalops_set_change WHERE tenant_id=$1 AND workspace_id=$2 AND actor_id=$3 AND request_id=$4",
      args,
    )
  ).rows[0];
  if (prior) {
    if (prior.request_digest !== requestHash) reject("conflict");
    return prior.receipt;
  }
  let h: Head;
  let result: SetResult | undefined;
  if (c.action === "create") {
    h = await create(ctx, metadata.parse(c.meta), c);
    await add(ctx, h, c);
  } else {
    if (!c.setId) reject("validation_failed");
    h = (await heads(ctx, c.setId, true))[0];
    if (!h) reject("not_found");
    if (
      c.expectedRevision !== h.revision ||
      (c.version && c.version !== h.version && c.action !== "copy")
    )
      reject("conflict");
    const rows = await allMembers(ctx, h);
    if (rows.some((m) => !visible(ctx, m))) reject("conflict", "存在不可用的题源。");
    if (c.action === "publish" && h.status === "frozen") {
      const frozen = await snapshots(ctx, h, h.version);
      const saved = await db.query<{ content_digest: string; revision: number }>(
        "SELECT content_digest,revision FROM web.evalops_set_release WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4",
        [scope.tenantId, scope.workspaceId, h.set_id, h.version],
      );
      if (
        c.standardId !== frozen.standard?.standardId ||
        c.standardVersion !== frozen.standard?.version ||
        c.digest !== saved.rows[0]?.content_digest ||
        h.revision !== saved.rows[0]?.revision ||
        frozen.rows.some((m) => !visible(ctx, m))
      )
        reject("conflict", "当前版本已经冻结，请核对预检摘要。");
      return {
        setId: h.set_id,
        version: h.version,
        revision: h.revision,
        digest: c.digest,
        blockers: [],
      };
    }
    if (c.action === "copy") {
      const old =
        c.version && c.version !== h.version
          ? await snapshots(ctx, h, c.version)
          : { head: h, rows };
      if (old.rows.some((m) => !visible(ctx, m))) reject("forbidden");
      if (old.head.invocation.method !== "manual" && (c.stratum || c.environment || c.script))
        reject("validation_failed");
      h = await create(ctx, metadata.parse(c.meta), c, old.head, old.rows);
      await add(ctx, h, c, old.rows);
    } else if (c.action === "next") {
      if (h.status !== "frozen") reject("conflict", "当前版本仍在编辑中。");
      await db.query(
        "UPDATE web.evalops_set SET status='draft',version=version+1,revision=revision+1,updated_at=now(),updated_by=$1 WHERE set_id=$2",
        [actor, h.set_id],
      );
      h.version++;
      h.revision++;
    } else {
      if (h.status !== "draft") reject("conflict", "冻结版只读，请新建下一版。");
      if (c.action === "preflight" || c.action === "publish") {
        result = await publish(ctx, h, rows, c);
        if (c.action === "preflight") return result;
      } else {
        await edit(ctx, h, rows, c);
        await db.query(
          "UPDATE web.evalops_set SET revision=revision+1,updated_by=$1,updated_at=now() WHERE set_id=$2",
          [actor, h.set_id],
        );
        h.revision++;
      }
    }
  }
  result ??= { setId: h.set_id, version: h.version, revision: h.revision };
  await db.query(
    `INSERT INTO web.evalops_set_change(tenant_id,workspace_id,actor_id,request_id,request_digest,set_id,version,revision,action,affected_ids,receipt)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      ...args,
      requestHash,
      h.set_id,
      h.version,
      h.revision,
      c.action,
      c.caseIds ?? c.memberIds ?? (c.memberId ? [c.memberId] : []),
      result,
    ],
  );
  await auditEvalOps(db, scope, actor, "sets." + c.action, h.set_id, {
    version: h.version,
    revision: h.revision,
  });
  return result;
}

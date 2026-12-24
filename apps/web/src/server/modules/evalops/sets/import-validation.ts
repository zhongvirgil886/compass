import "server-only";
import { targetFor } from "../../../../contracts/evalops-targets";
import { validateExtension } from "../../../../contracts/evalops-checks";
import {
  supportsExpectations,
  validateExpectations,
} from "../../../../contracts/evalops-expectations";
import expectations from "../../../../contracts/evalops-expectations.schema.json";
import { createHash } from "node:crypto";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import goldSchema from "./gold-expected-v1.schema.json";
import extendedGoldSchema from "./gold-expected-v2.schema.json";
import extendedPackageSchema from "./offline-package-v2.schema.json";
import caseGoldSchema from "./gold-expected-v3.schema.json";
import genericGoldSchema from "./gold-expected-v4.schema.json";
import casePackageSchema from "./offline-package-v3.schema.json";
import packageSchema from "./offline-package-v1.schema.json";
import { reject } from "../../../platform/errors";
import { methodOutputSchema } from "../../../../contracts/evalops-method-schema";
import type { StandardMethod } from "../../../../contracts/evalops-scoring";
import type { SetInvocation } from "../../../../contracts/evalops-output-schema";
import type { Fields } from "../../../../contracts/evalops-sets";

export type ImportSet = {
  set_key: string;
  name: string;
  description: string;
  purposes: string[];
  sampling_goal: string;
  tags: string[];
  invocation: SetInvocation;
  plan: {
    target: number;
    validation: number;
    test: number;
    strata: Array<{ label: string; target: number; answer_type?: string }>;
  };
};
export type ImportCase = {
  external_id: string;
  source_revision: number;
  source_kind: "synthetic" | "manual" | "import";
  family_id: string;
  origin: string;
  visible_input: {
    question: string;
    history: Array<{ turn_id: string; role: string; text: string }>;
  };
  features: {
    scene: string;
    domain: string;
    difficulty: string;
    memory_dependency: string;
    environment: string[];
    risk: string[];
  };
  provenance: { material_refs: string[] } & (
    | { batch_id: string; model: string; prompt_version: string }
    | { authoring_ref: string }
    | { upstream_ref: string }
  );
};
type Item = { item_id: string; version: number };
type Expected = Fields & {
  output: Fields;
  trajectory?: Fields[];
  state?: Fields;
  constraints?: Fields[];
};
type NativeOutput = {
  answer_type?: string;
  pair_id?: string;
  required_turn_ids?: string[];
  allowed_sources?: string[];
  required_facts?: Array<{ id: string; source_refs: string[] }>;
  relevant?: Item[];
  distractors?: Item[];
  forbidden?: Item[];
  rank_before?: Array<{ higher: Item; lower: Item }>;
  facts?: Array<{ as_of_ref: string; verification_ref: string }>;
};
export type ImportMember = {
  set_key: string;
  external_id: string;
  source_revision: number;
  stratum: string;
  partition: "validation" | "test" | "unassigned";
  exposure: "unknown" | "clear" | "exposed";
  answer_type?: string;
  pair_id?: string;
  environment: {
    fixture_refs: string[];
    review_level?: "Gold" | "Silver";
    scope_ref?: string;
    as_of?: string;
    as_of_ref?: string;
    snapshots?: Array<{ ref: string }>;
    tool_budget?: number;
    state_probes?: string[];
    retrieval?: unknown;
    timezone?: string;
  };
  script: unknown[];
  proposal?: {
    payload: {
      method: string;
      method_version: number;
      expected_schema_version: number;
      expected: Expected;
    };
    evidence_refs: string[];
    checks: Array<{ kind: string; status: string; ref: string }>;
    proposer_ref?: string;
  };
};
export type OfflinePackage = {
  schema_version: 1 | 2 | 3;
  namespace: string;
  package_id: string;
  package_revision: number;
  sets: ImportSet[];
  cases: ImportCase[];
  members: ImportMember[];
};

const ajv = new Ajv2020({ strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(goldSchema, "gold-expected-v1.schema.json");
ajv.addSchema(extendedGoldSchema, "gold-expected-v2.schema.json");
ajv.addSchema(expectations, "evalops-expectations.schema.json");
ajv.addSchema(caseGoldSchema, "gold-expected-v3.schema.json");
ajv.addSchema(genericGoldSchema, "gold-expected-v4.schema.json");
ajv.addSchema(packageSchema, "offline-package-v1.schema.json");
const checkPackage = ajv.compile<OfflinePackage>(packageSchema);
const checkExtendedPackage = ajv.compile<OfflinePackage>(extendedPackageSchema);
const checkCasePackage = ajv.compile<OfflinePackage>(casePackageSchema);
const { environment, script } = packageSchema.$defs.member.properties;
const checkMaterials = ajv.compile<Pick<ImportMember, "environment" | "script">>({
  $defs: {
    ...packageSchema.$defs,
    environment: {
      ...packageSchema.$defs.environment,
      properties: {
        ...packageSchema.$defs.environment.properties,
        state_probes: expectations.$defs.probes,
        history_status: { const: "single_turn" },
      },
    },
  },
  type: "object",
  properties: { environment, script },
  required: ["environment", "script"],
});
// Native calculators share these field definitions. The submitted envelope is always v4.
const nativeMethods: StandardMethod[] = [
  "route_intent",
  "search_memory",
  "run_search",
  "run_answer",
];
const nativeSchemas = new Map(
  nativeMethods.map((method) => [method as string, digest(methodOutputSchema(method))]),
);
const nativeOutputs = new Map(
  [...nativeMethods, "manual"].map((method) => [
    method,
    ajv.compile<NativeOutput>({ $ref: "gold-expected-v1.schema.json#/$defs/" + method }),
  ]),
);
const checkGold = ajv.getSchema("gold-expected-v1.schema.json")!;
const checkExtendedGold = ajv.compile<{ method: string; expected: Record<string, unknown> }>(
  extendedGoldSchema,
);
const checkCaseGold = ajv.compile<{ method: string; expected: Record<string, unknown> }>(
  caseGoldSchema,
);
const checkGenericGold = ajv.compile<{
  method: string;
  expected_schema_version: 4;
  expected: Record<string, unknown>;
}>(genericGoldSchema);
export function validateGold(value: unknown): boolean {
  if (checkGold(value)) return true;
  if (checkExtendedGold(value)) return validateExtension(value.method, value.expected);
  if (checkCaseGold(value)) return validateExpectations(value.method, value.expected);
  return checkGenericGold(value);
}

export function isV4Gold(value: unknown): value is {
  method: string;
  method_version: number;
  expected_schema_version: 4;
  expected: Record<string, unknown>;
} {
  return checkGenericGold(value);
}

export function currentV4Gold<T extends Record<string, unknown>>(payload: T) {
  if (!isV4Gold(payload))
    reject("validation_failed", "金标准必须使用 v4 协议，并包含 expected.output。");
  return payload;
}

// 原包先按来源契约验收，入库时只保存当前模型。旧 checks 具有独立判分语义，须显式重标。
export function currentGold<T extends Record<string, unknown>>(payload: T) {
  const current =
    payload.expected_schema_version === 4 ? payload : { ...payload, expected_schema_version: 3 };
  if (!validateGold(payload) || !validateGold(current))
    reject(
      "validation_failed",
      "请核对单题预期。含 checks 的旧记录须先复核并拆分题目预期与评分规则。",
    );
  return current;
}

// Hash JSON values only. Preserve array order and sort keys recursively.
export function digest(value: unknown): string {
  const json = JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(json).digest("hex");
}

export function materialDigest(
  member: Record<string, unknown>,
  invocation: unknown,
  attachments: string,
) {
  const { membership_id, case_id, case_version, labels, visible_input, environment, script } =
    member;
  return digest({
    membership_id,
    case_id,
    case_version,
    invocation,
    labels,
    visible_input,
    environment,
    script,
    attachments,
  });
}

function invalid(path: string, description: string): never {
  reject("validation_failed", path + " " + description);
}

// JSON.parse handles syntax and escapes. Walk only key tokens in valid JSON to
// catch duplicate keys (including escaped spellings) before using the value.
function parse(text: string): unknown {
  if (Buffer.byteLength(text) > 16 * 1024 * 1024) reject("payload_too_large");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid("/", "JSON 格式错误。");
  }
  const stack: Set<string>[] = [];
  for (const match of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}[\]]/g)) {
    if (match[2]) {
      const key = JSON.parse(match[1]);
      const keys = stack.at(-1)!;
      if (keys.has(key)) invalid("/", "JSON 存在重复字段，字符位置 " + match.index);
      keys.add(key);
    } else if (match[0] === "{" || match[0] === "[") {
      if (stack.length >= 48) invalid("/", "JSON 嵌套过深。");
      stack.push(new Set());
    } else if (!match[1]) stack.pop();
  }
  return value;
}

function unique<T>(list: T[], key: (x: T) => string, path: string) {
  const result = new Map<string, T>();
  for (const [i, item] of list.entries()) {
    const k = key(item);
    if (result.has(k)) invalid(path + "/" + i, "与同批记录重复。");
    result.set(k, item);
  }
  return result;
}

// The Web form, importer and release preflight use the same plan and task constraints.
export function plannedInput(
  set: { invocation: ImportSet["invocation"]; plan: Fields | null },
  input: { stratum?: string; environment?: unknown; script?: unknown },
): { reason?: string; answerType?: string } {
  const method = set.invocation.method;
  const strata = set.plan && Array.isArray(set.plan.strata) ? set.plan.strata : [];
  const stratum = strata.find(
    (item): item is { label: string; target: number; answer_type?: string } =>
      !!item &&
      typeof item === "object" &&
      item.label === input.stratum &&
      typeof item.label === "string",
  );
  const target = targetFor(method);
  if (!target || target.version !== set.invocation.version) return { reason: "调用协议未注册。" };
  if (
    !stratum ||
    (target.answerTypes
      ? !target.answerTypes.includes(stratum.answer_type ?? "")
      : !!stratum.answer_type)
  )
    return { reason: "/stratum 请选择计划中的主分层并核对回答类型。" };
  if (!checkMaterials(input))
    return {
      reason:
        (checkMaterials.errors?.[0]?.instancePath || "/environment") +
        " 请核对环境引用和事件脚本。",
    };
  const env = input.environment;
  if (env.state_probes && !supportsExpectations(method))
    return { reason: "/environment/state_probes 该方法不支持状态采集。" };
  if (env.as_of_ref && !env.as_of) return { reason: "/environment/as_of 缺少受理时点。" };
  if (env.timezone) {
    try {
      new Intl.DateTimeFormat("zh-CN", { timeZone: env.timezone });
    } catch {
      return { reason: "/environment/timezone 时区不可用。" };
    }
  }
  if (method === "search_memory" && (!env.retrieval || !env.scope_ref || !env.as_of))
    return { reason: "/environment 缺少记忆检索条件。" };
  if (method === "run_search" && !env.tool_budget)
    return { reason: "/environment/tool_budget 缺少工具预算。" };
  if (env.snapshots && new Set(env.snapshots.map((s) => s.ref)).size !== env.snapshots.length)
    return { reason: "/environment/snapshots 快照引用重复。" };
  return { answerType: stratum.answer_type };
}

function checkMember(m: ImportMember, set: ImportSet, c: ImportCase, path: string) {
  const { proposal } = m;
  const { method, version } = set.invocation;
  const checked = plannedInput(set, m);
  if (checked.reason) invalid(path, checked.reason);
  if (checked.answerType !== m.answer_type)
    invalid(path + "/stratum", "分层或回答类型与计划不一致。");
  if (m.pair_id && method !== "route_intent") invalid(path + "/pair_id", "方法不支持意图对照。");
  if (!proposal) return;
  const { payload, evidence_refs: refs, checks } = proposal;
  if (payload.expected_schema_version !== 4)
    invalid(path + "/proposal/payload/expected_schema_version", "新导入的金标准必须使用 v4。");
  if (!isV4Gold(payload)) invalid(path + "/proposal/payload", "请核对金标协议、检查项与预期动作。");
  if (payload.method !== method || payload.method_version !== version)
    invalid(path + "/proposal/payload", "建议与成员的调用配置不一致。");
  if (checks.some((check) => !refs.includes(check.ref)))
    invalid(path + "/proposal/checks", "找不到核验依据。");
  checkReference(
    set.invocation,
    m,
    c.visible_input.history,
    payload.expected,
    refs,
    path + "/proposal/payload/expected",
  );
}

// Recheck editable references on confirmation and publication as well as import.
export function checkReference(
  invocation: SetInvocation,
  member: { environment: Fields; answer_type?: string | null; pair_id?: string | null },
  history: { turn_id?: string }[],
  expected: Fields,
  refs: string[],
  path = "/expected",
) {
  const { method, output_schema } = invocation;
  const env = member.environment as ImportMember["environment"];
  const state = expected.state;
  if (state && typeof state === "object") {
    for (const key of Object.keys(state)) {
      const probe = key.replace(/^\//, "").split(/[./]/)[0];
      if (!supportsExpectations(method) || !env.state_probes?.includes(probe))
        invalid(path + "/state", "请先在回放输入中开启对应的状态采集。");
    }
  }
  const body = path + "/output";
  const x = expected.output;
  if (
    x == null ||
    (typeof x === "string" && !x.trim()) ||
    (typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length)
  )
    invalid(body, "请填写预期输出。");
  if (output_schema && digest(output_schema) !== nativeSchemas.get(method)) return;
  const validate = nativeOutputs.get(method);
  if (!validate) return;
  if (env.fixture_refs?.length && !refs.length) invalid(path, "请引用本题的核验依据。");
  if (!validate(x)) invalid(body, "预期输出与该场景的字段定义不一致。");
  if (
    x.answer_type !== (member.answer_type ?? undefined) ||
    x.pair_id !== (member.pair_id ?? undefined)
  )
    invalid(body, "建议与成员的调用配置不一致。");
  if (x.required_turn_ids?.some((id) => !history.some((t) => t.turn_id === id)))
    invalid(body + "/required_turn_ids", "前文不存在。");
  if (method === "run_search") {
    if (x.allowed_sources?.some((id) => !env.fixture_refs?.includes(id)))
      invalid(body + "/allowed_sources", "引用超出题设范围。");
    unique(x.required_facts ?? [], (f) => f.id, body + "/required_facts");
    if (x.required_facts?.some((f) => f.source_refs.some((id) => !x.allowed_sources?.includes(id))))
      invalid(body + "/required_facts", "引用未获准的来源。");
  }
  if (method === "search_memory") {
    const key = (item: Item) => JSON.stringify([item.item_id, item.version]);
    const ranked = x.relevant ?? [];
    unique([...ranked, ...(x.distractors ?? []), ...(x.forbidden ?? [])], key, body);
    const edges = new Map(ranked.map((item) => [key(item), new Set<string>()]));
    const indegree = new Map(ranked.map((item) => [key(item), 0]));
    for (const { higher, lower } of x.rank_before ?? []) {
      const a = key(higher),
        b = key(lower);
      const neighbors = edges.get(a);
      if (!neighbors || !edges.has(b) || a === b)
        invalid(body + "/rank_before", "排序仅接受不同的相关记忆。");
      if (!neighbors.has(b)) indegree.set(b, indegree.get(b)! + 1);
      neighbors.add(b);
    }
    const queue = [...edges.keys()].filter((id) => indegree.get(id) === 0);
    for (const id of queue) {
      for (const next of edges.get(id)!) {
        const degree = indegree.get(next)! - 1;
        indegree.set(next, degree);
        if (degree === 0) queue.push(next);
      }
    }
    if (queue.length !== edges.size) invalid(body + "/rank_before", "记忆排序成环。");
  }
  const snapshots = unique(env.snapshots ?? [], (s) => s.ref, path + "/environment/snapshots");
  if (
    x.facts?.some(
      (f) =>
        !refs.includes(f.verification_ref) ||
        (f.as_of_ref !== env.as_of_ref && !snapshots.has(f.as_of_ref)),
    )
  )
    invalid(body + "/facts", "事实缺少对应核验依据或截止时点。");
}

type Condition = Pick<ImportMember["environment"], "scope_ref" | "as_of">;
export function questionDigest(c: Pick<ImportCase, "visible_input">, conditions: Condition[]) {
  const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/gu, " ");
  return digest([
    c.visible_input.history.map((t) => [t.role, normalize(t.text)]),
    normalize(c.visible_input.question),
    [...new Set(conditions.map((e) => JSON.stringify([e.scope_ref, e.as_of])))].sort(),
  ]);
}

export function parsePackage(text: string): OfflinePackage {
  const pkg = parse(text);
  const version = pkg && typeof pkg === "object" && "schema_version" in pkg && pkg.schema_version;
  const validate =
    version === 3 ? checkCasePackage : version === 2 ? checkExtendedPackage : checkPackage;
  if (!validate(pkg)) {
    const error = validate.errors?.[0];
    invalid(error?.instancePath || "/", "离线包结构错误。" + (error?.keyword ?? ""));
  }
  const sets = unique(pkg.sets, (s) => s.set_key, "/sets");
  unique(pkg.sets, (s) => s.name.trim(), "/sets");
  for (const [i, { plan }] of pkg.sets.entries()) {
    unique(plan.strata, (s) => s.label.trim(), "/sets/" + i + "/plan/strata");
    if (
      plan.target !== plan.validation + plan.test ||
      plan.target !== plan.strata.reduce((n, s) => n + s.target, 0)
    )
      invalid("/sets/" + i + "/plan", "分层或分组目标之和不等于总目标。");
  }
  const cases = unique(pkg.cases, (c) => c.external_id, "/cases");
  unique(
    pkg.cases,
    (c) =>
      questionDigest(
        c,
        pkg.members.filter((m) => m.external_id === c.external_id).map((m) => m.environment),
      ),
    "/cases",
  );
  for (const [i, c] of pkg.cases.entries()) {
    const path = "/cases/" + i;
    unique(c.visible_input.history, (t) => t.turn_id, path + "/visible_input/history");
    const flags = c.features.environment;
    if (flags.includes("normal") && flags.length > 1)
      invalid(path + "/features/environment", "正常环境与异常环境互斥。");
  }
  const families = new Map<string, string>();
  unique(pkg.members, (m) => JSON.stringify([m.set_key, m.external_id]), "/members");
  for (const [index, m] of pkg.members.entries()) {
    const path = "/members/" + index + " (" + m.set_key + "/" + m.external_id + ")";
    const set = sets.get(m.set_key),
      c = cases.get(m.external_id);
    if (!set || !c || m.source_revision !== c.source_revision)
      invalid(path, "集合或题源修订不存在。");
    if (m.partition !== "unassigned") {
      const family = JSON.stringify([m.set_key, c.family_id]);
      const partition = families.get(family);
      if (partition && partition !== m.partition)
        invalid(path + "/partition", "同一母题须在同组。");
      families.set(family, m.partition);
    }
    checkMember(m, set, c, path);
  }
  if (
    new Set(pkg.members.map((m) => m.set_key)).size !== sets.size ||
    new Set(pkg.members.map((m) => m.external_id)).size !== cases.size
  )
    invalid("/members", "存在没有成员引用的集合或题源。");
  return pkg;
}

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fromTemplate as oldTemplate } from "../../src/contracts/evalops-standard";
import { scopeStandard } from "../../src/contracts/evalops-binding";
import {
  fromTemplate,
  calibrate,
  type StandardV4 as Definition,
  type Definition as AnyDefinition,
} from "../../src/contracts/evalops-policy";
import type { EvalExperiment, EvalJobDetail } from "../../src/contracts/evalops-execution";
import {
  exportReportFile,
  readExecutionOptions,
  readJobDetail,
  readReportDetail,
  listJobs,
} from "../../src/server/modules/evalops/execution/queries";
import {
  dispatchPendingTrialsForJob,
  recomputeJobStatus,
} from "../../src/server/modules/evalops/execution/coordinator";
import * as evalAgent from "../../src/server/modules/evalops/execution/agent-client";
import { listExperiments } from "../../src/server/modules/evalops/execution/experiments";
import type { BindingPreview, PreviewOptions } from "../../src/contracts/evalops-preview";
import { standardTemplates as historicalTemplates } from "../../src/contracts/evalops-scoring";
import type {
  StandardCommand,
  StandardRef,
  StandardResponse,
} from "../../src/contracts/evalops-standards";
import { handleWebRequest } from "../../src/server/http/handler";
import { checkConditions } from "../../src/server/modules/evalops/standards/resolve";
import { csrfToken, sessionCookie } from "../../src/server/http/security";
import {
  finalAnswerSourceDigest,
  genericSourceDigest,
  executionSourceDigest,
  graderSourceDigest,
  searchRubricSourceDigest,
  publicationDigests,
} from "../../src/server/modules/evalops/standards/dependencies";
import { tokenHash } from "../../src/server/modules/identity/infrastructure/pg-identity";
import { closeDatabase, withTransaction } from "../../src/server/platform/db";
import type { SetResult, SetCommand } from "../../src/contracts/evalops-sets";
import { importPackage } from "../../src/server/modules/evalops/sets/import";
import { digest, parsePackage } from "../../src/server/modules/evalops/sets/import-validation";
import {
  executeJobCommand,
  handleRetryTrialFlow,
  handleSubmitReviewFlow,
  jobCommandSchema,
} from "../../src/server/modules/evalops/execution/commands";

const origin = "http://127.0.0.1:8100";
const tenantId = randomUUID(),
  workspaceId = randomUUID(),
  otherWorkspace = randomUUID();
const actor = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const admin = actor(),
  product = actor(),
  memberId = randomUUID();
const prefix = "std-" + tenantId.slice(0, 8);
let owner: pg.Client;

beforeAll(async () => {
  const runtime = process.env.WEB_TEST_DATABASE_URL,
    management = process.env.WEB_TEST_MIGRATION_DATABASE_URL;
  if (
    !runtime ||
    !management ||
    !/^\/compass_web_test_[a-z0-9_]+$/.test(new URL(runtime).pathname) ||
    new URL(runtime).pathname !== new URL(management).pathname
  )
    throw Error("Dedicated Web test database required");
  vi.stubEnv("WEB_DATABASE_URL", runtime);
  vi.stubEnv("WEB_PUBLIC_ORIGIN", origin);
  vi.stubEnv("WEB_AUTH_ALLOW_LOCAL_HTTP", "true");
  vi.stubEnv("WEB_SESSION_TTL_SECONDS", "43200");
  owner = new pg.Client({ connectionString: management });
  await owner.connect();
  await owner.query("SET ROLE compass_web_owner");
  await owner.query(
    "INSERT INTO web.tenant(id,name,slug,timezone) VALUES($1,$2,$2,'Asia/Shanghai')",
    [tenantId, prefix],
  );
  await owner.query(
    "INSERT INTO web.workspace(id,tenant_id,name,slug) VALUES($1,$3,'East','east'),($2,$3,'West','west')",
    [workspaceId, otherWorkspace, tenantId],
  );
  for (const [name, user] of Object.entries({ admin, product })) {
    await owner.query(
      "INSERT INTO web.app_user(id,login_name,password_hash,display_name,is_platform_admin) VALUES($1,$2,'fixture-only',$2,$3)",
      [user.id, prefix + "-" + name, user === admin],
    );
    await owner.query(
      "INSERT INTO web.web_session(id,user_id,token_hash,device_label,expires_at) VALUES($1,$2,$3,'fixture',now()+interval '30 minutes')",
      [randomUUID(), user.id, tokenHash(user.token)],
    );
  }
  await owner.query(
    "INSERT INTO web.tenant_member(id,tenant_id,user_id,role_key) VALUES($1,$2,$3,'member')",
    [memberId, tenantId, product.id],
  );
});
afterAll(async () => {
  await closeDatabase();
  await owner?.end();
  vi.unstubAllEnvs();
});

type Access = { user?: typeof admin; workspace?: string; headers?: Record<string, string> };
it("binds restricted memory references only to verified materials and rejects contradictory windows", () => {
  const expected = { forbidden: [{ forbidden_content_ref: "private.v1" }] };
  expect(() => checkConditions(expected, ["private.v1"])).not.toThrow();
  expect(() => checkConditions(expected, ["private.v2"])).toThrow();
  const condition = { when: "clarify", until: "resume" };
  expect(() =>
    checkConditions(
      {
        checkpoints: [
          { ...condition, requires: ["query"], forbids: [] },
          { ...condition, requires: [], forbids: ["query"] },
        ],
      },
      [],
    ),
  ).toThrow();
});
function api(
  path = "",
  body?: unknown,
  { user = admin, workspace = workspaceId, headers }: Access = {},
  resource: "standards" | "sets" | "jobs" = "standards",
) {
  const url = new URL("/api/web/v1/evalops/" + resource + path, origin);
  url.searchParams.set("tenantId", tenantId);
  url.searchParams.set("workspaceId", workspace);
  return handleWebRequest(
    new Request(url, {
      method: body ? "POST" : "GET",
      headers: {
        cookie: sessionCookie(user.token, new Date(Date.now() + 60000).toISOString()).split(";")[0],
        origin,
        "content-type": "application/json",
        "x-csrf-token": csrfToken(user.token),
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}
async function read<T>(pending: Promise<Response>, status = 200): Promise<T> {
  const response = await pending;
  expect(response.status, await response.clone().text()).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return response.json();
}
const post = (c: StandardCommand, access?: Access) => read<StandardRef>(api("", c, access));
const create = (definition: AnyDefinition): StandardCommand => ({
  action: "create",
  requestId: randomUUID(),
  definition,
});
const target = ({ standardId, version, revision }: StandardRef) => ({
  standardId,
  version,
  expectedRevision: revision,
  requestId: randomUUID(),
});
const publish = (ref: StandardRef) => post({ action: "publish", ...target(ref) });
const derive = ({ standardId, version }: StandardRef) =>
  post({ action: "derive", standardId, baseVersion: version, requestId: randomUUID() });
const query = (ref: StandardRef) => "?standardId=" + ref.standardId + "&version=" + ref.version;
const detail = async (ref: StandardRef) => {
  const { versions } = await read<StandardResponse>(api(query(ref)));
  expect(versions).toHaveLength(1);
  return versions[0];
};
const standardTemplates = {
  run_answer: fromTemplate("run_answer"),
  run_search: fromTemplate("run_search"),
  search_memory: fromTemplate("search_memory"),
};
const route = fromTemplate("route_intent");

it("matches the source digest attached to the published grader", () => {
  const genericHash = createHash("sha256");
  for (const name of ["evalops-standard", "evalops-generic-trial"])
    genericHash.update(
      readFileSync(new URL("../../src/contracts/" + name + ".ts", import.meta.url)),
    );
  expect(genericHash.digest("hex")).toBe(genericSourceDigest);
  const executionHash = createHash("sha256");
  for (const name of [
    "evalops-targets",
    "evalops-checks",
    "evalops-binding",
    "evalops-observation",
  ])
    executionHash.update(
      readFileSync(new URL("../../src/contracts/" + name + ".ts", import.meta.url)),
    );
  expect(executionHash.digest("hex")).toBe(executionSourceDigest);
  const source = readFileSync(new URL("../../src/contracts/evalops-trial.ts", import.meta.url));
  expect(createHash("sha256").update(source).digest("hex")).toBe(graderSourceDigest);
  const rubricSource = readFileSync(
    new URL("../../src/contracts/evalops-search-rubric.ts", import.meta.url),
  );
  expect(createHash("sha256").update(rubricSource).digest("hex")).toBe(searchRubricSourceDigest);
  const finalSource = readFileSync(
    new URL("../../src/contracts/evalops-final-answer.ts", import.meta.url),
  );
  expect(createHash("sha256").update(finalSource).digest("hex")).toBe(finalAnswerSourceDigest);
});

it("requires a current session, CSRF token and active grant even when replaying a successful request", async () => {
  const action = create(route);
  const access = { user: product };
  await read(api("", undefined, { headers: { cookie: "" } }), 401);
  await read(api("", action, { headers: { "x-csrf-token": "" } }), 403);
  await read(api("", action, { headers: { origin: "https://other.invalid" } }), 403);
  await read(api("", action, access), 403);
  await owner.query(
    `INSERT INTO web.workspace_member(id,tenant_id,workspace_id,tenant_member_id,role_key,permission_keys)
    VALUES($1,$2,$3,$4,'direct',ARRAY['evalops.manage'])`,
    [randomUUID(), tenantId, workspaceId, memberId],
  );
  const ref = await post(action, access);
  expect((await detail(ref)).createdBy).toBe(prefix + "-product");
  expect((await post(action)).standardId).not.toBe(ref.standardId);
  const other = { workspace: otherWorkspace };
  await read(api(query(ref), undefined, other), 404);
  await read(api("", { action: "publish", ...target(ref) }, other), 404);
  expect((await post(action, other)).standardId).not.toBe(ref.standardId);
  const first = await publish(ref);
  await read(api("/resolve" + query(first), undefined, other), 404);
  await post({ action: "retire", ...target(first), reason: "演示结束" }, access);
  expect(await detail(first)).toMatchObject({
    retiredBy: prefix + "-product",
    updatedBy: prefix + "-admin",
  });
  await owner.query("DELETE FROM web.workspace_member WHERE tenant_id=$1 AND tenant_member_id=$2", [
    tenantId,
    memberId,
  ]);
  await read(api("", action, access), 403);
  await read(api(query(ref), undefined, access), 403);
  await read(api("/options", undefined, access), 403);
  await read(api("/resolve" + query(first), undefined, access), 403);
});

it("rejects malformed definitions and commands before persisting any change", async () => {
  const memory = standardTemplates.search_memory;
  for (const invalid of [
    { ...route, gates: [] },
    { ...route, grader: "route_intent@latest" },
    { ...route, baseline: "compass.core@2.0.0" },
    { ...route, script: "return 1" },
    { ...route, method_version: 2 },
    { ...route, name: " " },
    {
      ...memory,
      scoring: { ...memory.scoring, weights: { recall: 10, precision: 10, order: 20 } },
    },
  ])
    await read(api("", { ...create(route), definition: invalid }), 422);
  const draft = await post(create(route));
  const save = { action: "save", ...target(draft), definition: memory };
  await read(api("", save), 422);
  await read(api("", { ...save, definition: route, status: "published" }), 422);
  await read(api("", { action: "publish", ...target(draft), definition: route }), 422);
  await read(api("", { action: "retire", ...target(draft), reason: "草稿" }), 409);
  await read(
    api("", {
      action: "derive",
      standardId: draft.standardId,
      baseVersion: 1,
      requestId: randomUUID(),
    }),
    409,
  );
  await read(api("/resolve" + query(draft)), 409);
  expect(await detail(draft)).toMatchObject({ ...draft, definition: route, status: "draft" });
});

it("serializes duplicate creates and conflicting saves, replaying the original receipt after publication", async () => {
  const action = create({ ...route, semver: "88.0.0" });
  const [a, b] = await Promise.all([post(action), post(action)]);
  expect(a).toEqual(b);
  expect(await detail(a)).toMatchObject({
    version: 1,
    revision: 1,
    baseVersion: null,
    definition: route,
  });
  await read(api("", { ...action, definition: standardTemplates.run_answer }), 409);
  const edits = ["甲", "乙"].map((name) => ({
    action: "save",
    ...target(a),
    definition: { ...route, name },
  }));
  const writes = await Promise.all(edits.map((c) => api("", c)));
  expect(writes.map((x) => x.status).sort()).toEqual([200, 409]);
  const i = writes.findIndex((x) => x.ok);
  const saved: StandardRef = await writes[i].json();
  expect(saved.revision).toBe(2);
  expect((await detail(saved)).definition.name).toBe(edits[i].definition.name);
  await read(api("", { action: "publish", ...target(a) }), 409);
  const first = await publish(saved);
  expect(first.revision).toBe(3);
  expect(await post(action)).toEqual(a);
  expect(await read(api("", edits[i]))).toEqual(saved);
  await read(api("", { action: "save", ...target(first), definition: route }), 409);
  const { rows } = await owner.query(
    "SELECT action FROM web.audit_event WHERE target_id=$1 AND outcome='success' AND action IN ('evalops.standards.create','evalops.standards.save','evalops.standards.publish')",
    [a.standardId],
  );
  expect(rows).toHaveLength(3);
});

it("keeps a single draft, computes semver against the latest release and preserves the actual source", async () => {
  const first = await publish(await post(create(standardTemplates.search_memory)));
  const [a, b] = await Promise.all([derive(first), derive(first)]);
  expect(a).toEqual(b);
  expect(a.version).toBe(2);
  await read(api("", { action: "publish", ...target(a) }), 409);
  const memory = standardTemplates.search_memory;
  const note = await post({
    action: "save",
    ...target(a),
    definition: { ...memory, change_note: "仅改备注" },
  });
  await read(api("", { action: "publish", ...target(note) }), 409);
  if (memory.scoring.kind !== "weighted_metrics") throw Error("Expected retrieval standard");
  const changed: Definition = {
    ...memory,
    scoring: { ...memory.scoring, pass_score: 90 },
    change_note: "提高通过线",
    semver: "10.3.1",
  };
  const second = await publish(
    await post({ action: "save", ...target(note), definition: changed }),
  );
  expect((await detail(second)).definition.semver).toBe("2.0.0");
  const restored = await derive(first);
  expect(await derive(second)).toEqual(restored);
  expect(await detail(restored)).toMatchObject({
    baseVersion: 1,
    version: 3,
    definition: { ...memory, semver: "3.0.0" },
  });
  const third = await publish(restored);
  const fourth = await post({
    action: "save",
    ...target(await derive(third)),
    definition: { ...memory, name: "记忆检索修订版" },
  });
  expect((await detail(fourth)).definition.semver).toBe("3.0.1");
  const { versions } = await read<StandardResponse>(
    api(
      "?q=记忆检索修订版&status=draft&method=search_memory&grader=generic@1.0.0&baseline=compass.core@1.0.0",
    ),
  );
  expect(versions.map((v) => v.version)).toEqual([4, 3, 2, 1]);
  expect(await read(api("?q=记忆检索修订版&status=published"))).toEqual({ versions: [] });
  await read(api(query(first).replace("version=1", "version=100")), 404);
  await read(api("?version=1"), 422);
  const fixed = await read<BindingPreview>(api("/resolve" + query(first)));
  expect(fixed).toEqual({
    standardId: first.standardId,
    version: 1,
    definition: memory,
    digests: publicationDigests(memory),
  });
  const options = await read<PreviewOptions>(api("/options"));
  expect(
    options.standards.filter((s) => s.standardId === first.standardId).map((s) => s.version),
  ).toEqual([3, 2, 1]);
});

it("requires rescoring applicable trials when rubric anchors change", async () => {
  const answer = structuredClone(standardTemplates.run_answer);
  const first = await publish(await post(create(answer)));
  if (answer.scoring.kind !== "rubric") throw Error("Expected rubric standard");
  answer.scoring.criteria[0].levels[1] = "给出了可操作的建议，仍需补充执行依据";
  const next = await post({ action: "save", ...target(await derive(first)), definition: answer });
  const release = { action: "publish", ...target(next) } as const;
  await read(api("", release), 422);
  const ratings = Object.fromEntries(answer.scoring.criteria.map((c) => [c.id, 2]));
  const ratingsByTrial = Object.fromEntries(
    calibrate(answer, standardTemplates.run_answer)
      .rows.filter((r) => r.needsRating)
      .map((r) => [r.id, ratings]),
  );
  expect(Object.keys(ratingsByTrial).length).toBeGreaterThan(0);
  await read(api("", { ...release, ratingsByTrial: { ...ratingsByTrial, extra: ratings } }), 422);
  const published = await post({ ...release, ratingsByTrial });
  expect(await detail(published)).toMatchObject({
    status: "published",
    definition: { semver: "2.0.0" },
  });
  const { rows } = await owner.query(
    "SELECT safe_summary FROM web.audit_event WHERE action='evalops.standards.publish' AND target_id=$1",
    [first.standardId],
  );
  expect(rows).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toContain("ratings");
  expect(JSON.stringify(rows)).not.toContain(answer.scoring.criteria[0].levels[1]);
});

it("retires once, retains the original definition and excludes the retired version from new bindings", async () => {
  const first = await publish(await post(create(standardTemplates.run_search)));
  const original = await detail(first);
  const c = { action: "retire", ...target(first), reason: "停止用于新任务" } as const;
  await read(api("", { ...c, reason: " " }), 422);
  await read(api("", { ...c, reason: "过".repeat(501) }), 422);
  const retired = await post(c);
  expect(await post(c)).toEqual(retired);
  await read(api("", { ...c, ...target(retired) }), 409);
  const historical = await detail(first);
  expect(historical).toEqual({
    ...original,
    revision: first.revision + 1,
    retiredAt: expect.any(String),
    retiredBy: prefix + "-admin",
    retirementReason: c.reason,
  });
  const { versions } = await read<StandardResponse>(api("?status=retired"));
  expect(versions).toContainEqual(historical);
  await read(api("/resolve" + query(first)), 409);
  const options = await read<PreviewOptions>(api("/options"));
  expect(options.standards.some((s) => s.standardId === first.standardId)).toBe(false);
  const { rows } = await owner.query(
    "SELECT safe_summary FROM web.audit_event WHERE target_id=$1 AND action='evalops.standards.retire'",
    [first.standardId],
  );
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(c.reason);
  await expect(
    owner.query(
      "UPDATE web.evalops_standard_version SET definition='{}' WHERE tenant_id=$1 AND standard_id=$2",
      [tenantId, first.standardId],
    ),
  ).rejects.toMatchObject({ code: "23514" });
});

it("blocks resolution and suppresses options when a published dependency is replaced or missing", async () => {
  const first = await publish(await post(create(route)));
  const initial = await read<PreviewOptions>(api("/options"));
  const {
    rows: [event],
  } = await owner.query(
    "SELECT id,safe_summary FROM web.audit_event WHERE target_id=$1 AND action='evalops.standards.publish'",
    [first.standardId],
  );
  try {
    for (const summary of [{ ...event.safe_summary, graderDigest: "replaced" }, {}]) {
      await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
        summary,
        event.id,
      ]);
      await read(api("/resolve" + query(first)), 422);
      const options = await read<PreviewOptions>(api("/options"));
      expect(options.unavailable).toBe(initial.unavailable + 1);
      expect(options.standards.some((s) => s.standardId === first.standardId)).toBe(false);
      expect((await detail(first)).definition).toEqual(route);
    }
  } finally {
    await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
      event.safe_summary,
      event.id,
    ]);
  }
  expect((await read<BindingPreview>(api("/resolve" + query(first)))).definition).toEqual(route);
});

it("requires the original publication and its exact link to the current definition after conversion", async () => {
  const first = await publish(await post(create(route)));
  const {
    rows: [event],
  } = await owner.query(
    "SELECT id, safe_summary FROM web.audit_event WHERE target_id=$1 AND action='evalops.standards.publish'",
    [first.standardId],
  );
  const original = {
    ...event.safe_summary,
    ...publicationDigests(historicalTemplates.route_intent),
  };
  const upgrade = {
    ...event.safe_summary,
    sourceSchema: 1,
    sourceDigest: original.definitionDigest,
    sourcePublicationDigest: digest(original),
  };
  const id = randomUUID();
  const resolve = () => api("/resolve" + query(first));
  try {
    await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
      original,
      event.id,
    ]);
    await read(resolve(), 422);
    await owner.query(
      `INSERT INTO web.audit_event(id,event_key,tenant_id,workspace_id,action,target_type,target_id,outcome,safe_summary)
        VALUES ($1,$2,$3,$4,'evalops.standards.schema_upgrade','evalops',$5,'success',$6)`,
      [id, "test:conversion:" + id, tenantId, workspaceId, first.standardId, upgrade],
    );
    expect((await read<BindingPreview>(resolve())).definition).toEqual(route);
    for (const key of ["sourceDigest", "sourcePublicationDigest", "graderDigest"]) {
      await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
        { ...upgrade, [key]: "changed" },
        id,
      ]);
      await read(resolve(), 422);
    }
    await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [upgrade, id]);
    await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
      { ...original, baselineDigest: "changed" },
      event.id,
    ]);
    await read(resolve(), 422);
  } finally {
    await owner.query("DELETE FROM web.audit_event WHERE id=$1", [id]);
    await owner.query("UPDATE web.audit_event SET safe_summary=$1 WHERE id=$2", [
      event.safe_summary,
      event.id,
    ]);
  }
});

it("stores reusable standards through publication and derivation with no target or inherited target checks", async () => {
  const rule = fromTemplate("search_memory");
  const draft = await post(create(rule));
  const invalid = {
    action: "save",
    ...target(draft),
    definition: { ...rule, method: "search_memory" },
  };
  await read(api("", invalid), 422);
  await read(api("", { ...invalid, definition: { ...rule, gates: [] } }), 422);
  await read(api("", { ...invalid, definition: fromTemplate("run_search") }), 422);
  const first = await publish(draft);
  const next = await derive(first);
  if (rule.scoring.kind !== "weighted_metrics") throw Error();
  rule.evaluation.mode = "human";
  rule.scoring.metrics = [
    { id: "value", name: "信息价值", weight: 65 },
    { id: "cost", name: "效率", weight: 35 },
  ];
  const changed = await post({ action: "save", ...target(next), definition: rule });
  const second = await publish(changed);
  const fixed = await read<BindingPreview>(api("/resolve" + query(second)));
  expect(fixed.binding).toBeUndefined();
  expect(fixed.definition).toEqual({ ...rule, semver: "2.0.0" });
  expect(fixed.digests).toEqual(publicationDigests(fixed.definition));
  expect((await detail(first)).definition).toEqual(fromTemplate("search_memory"));
});

it("accepts only v4 writes and preserves the prior publication on scope changes", async () => {
  const old = fromTemplate("run_answer");
  const unscoped = oldTemplate("run_answer");
  for (const legacy of [
    historicalTemplates.run_answer,
    unscoped,
    scopeStandard(unscoped, ["run_answer"]),
  ])
    await read(api("", create(legacy)), 422);
  old.name = "另一条通用标准";
  const initial = await publish(await post(create(old)));
  const draft = await derive(initial);
  const scoped = structuredClone(old);
  scoped.requirements.observations = ["source_documents", "citations"];
  await read(
    api("", {
      action: "save",
      ...target(draft),
      definition: { ...scoped, applicable_methods: ["route_intent"] },
    }),
    422,
  );
  const upgraded = await publish(
    await post({ action: "save", ...target(draft), definition: scoped }),
  );
  const next = await read<BindingPreview>(api("/resolve" + query(upgraded)));
  expect(next.definition).toEqual({ ...scoped, semver: "2.0.0" });
  const fixed = await read<BindingPreview>(api("/resolve" + query(initial)));
  expect(fixed.definition).toEqual(old);
  expect(fixed.digests).toEqual(publicationDigests(old));
  expect(
    (await read<PreviewOptions>(api("/options"))).standards.filter(
      (s) => s.standardId === initial.standardId,
    ),
  ).toHaveLength(2);
});

it("locks one published v4 standard, reuses the experiment and rejects drift on rerun", async () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../fixtures/offline-validation.json", import.meta.url), "utf8"),
  );
  const member = fixture.members[2];
  const set = fixture.sets[2];
  set.plan = { target: 2, validation: 1, test: 1, strata: [{ ...set.plan.strata[0], target: 2 }] };
  const second = {
    ...fixture.cases[0],
    external_id: "C081",
    family_id: "family-qa-2",
    visible_input: { question: "请按退款成功时间核对甲店上周确认收入", history: [] },
  };
  const sample = parsePackage(
    JSON.stringify({
      ...fixture,
      sets: [set],
      cases: [...fixture.cases, second],
      members: [member, { ...member, external_id: second.external_id, partition: "test" }],
    }),
  );
  const refs = new Set([
    ...sample.cases.flatMap((c) => c.provenance.material_refs),
    ...sample.members.flatMap((m) => [...m.environment.fixture_refs, ...m.proposal!.evidence_refs]),
  ]);
  const dir = mkdtempSync(join(tmpdir(), "evalops-job-"));
  const materials = join(dir, "refs.json");
  const prior = process.env.COMPASS_EVALOPS_MATERIALS;
  const scope = { tenantId, workspaceId };
  vi.stubEnv("COMPASS_EVALOPS_MATERIALS", materials);
  try {
    const fixtureRef = member.environment.fixture_refs[0];
    const writeSources = (runtimeText: string) =>
      writeFileSync(
        materials,
        JSON.stringify({
          ...scope,
          readers: [admin.id, product.id],
          roster: [{ actor: admin.id, methods: ["run_answer"], revision: "test-v1" }],
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          materials: [...refs].map((ref) => {
            const text = ref === fixtureRef ? runtimeText : "无关材料";
            return {
              ref,
              text: "教学引用 " + ref,
              runtimeText: text,
              runtimeDigest: createHash("sha256").update(text).digest("hex"),
            };
          }),
        }),
      );
    const sourceText = "本周退款流水节选";
    writeSources(sourceText);
    await owner.query("UPDATE web.app_user SET is_platform_admin=true WHERE id=$1", [product.id]);
    const input = { ...scope, token: product.token, read: async () => JSON.stringify(sample) };
    const receipt = await importPackage({ ...input, apply: await importPackage(input) });
    const setId = receipt.mapping!.sets[0].set_id;
    let expectedRevision = 1;
    const change = async (action: SetCommand["action"], fields: Partial<SetCommand> = {}) => {
      const result = await read<SetResult>(
        api(
          "",
          { action, requestId: randomUUID(), setId, expectedRevision, ...fields },
          {},
          "sets",
        ),
      );
      expectedRevision = result.revision;
      return result;
    };
    for (const row of receipt.mapping!.members)
      await change("confirm", {
        memberId: row.membership_id,
        goldRevision: 0,
        proposalId: row.proposal_id!,
        note: "已核验本题答案和执行预期",
      });
    const definition = fromTemplate("run_answer");
    definition.evaluation.mode = "llm_judge";
    const first = await publish(await post(create(definition)));
    const lock = { standardId: first.standardId, standardVersion: first.version };
    const checked = await change("preflight", lock);
    expect(checked.blockers).toEqual([]);
    await change("publish", { digest: checked.digest, ...lock });
    const validation = await owner.query(
      "SELECT membership_id, case_id FROM web.evalops_set_release_member WHERE set_id=$1 AND version=1 AND partition='validation'",
      [setId],
    );
    expect(validation.rows).toHaveLength(1);
    const memberId = validation.rows[0].membership_id;
    const model = {
      providerId: randomUUID(),
      catalogId: "model",
      apiModel: "test",
      vendor: "fixture",
      kind: "llm" as const,
      adapter: "test",
      chatVisible: true,
      hasPricing: false,
    };
    const agentAssets = { models: [model], promptSnapshots: [] };
    const opts = await withTransaction("query", (db) =>
      readExecutionOptions({ db, actor: admin.id, scope, available: new Map() }, agentAssets),
    );
    expect(opts.sets.find((s) => s.setId === setId)).toMatchObject({
      defaultStandard: { standardId: first.standardId, version: first.version },
      validation: 1,
      test: 1,
      cases: [{ caseId: validation.rows[0].case_id, partition: "validation" }],
    });
    const binding = {
      setId,
      setVersion: 1,
      partition: "validation",
      standardId: first.standardId,
      standardVersion: first.version,
      sampleStrategy: "explicit_ids",
      explicitCaseIds: [validation.rows[0].case_id],
      repeatCount: 3,
      metrics: ["pass_at_k", "pass_pow_k"],
    };
    const draft = {
      mode: "single",
      bindings: [binding],
      targetA: { provider_id: model.providerId },
      judgeProviderId: model.providerId,
      budget: { max_tokens: 50000, max_cost_microusd: 500000, max_concurrency: 1 },
    };
    // 仅调用事务命令，不执行提交后的 Agent 调度。
    const execute = (command: unknown) =>
      withTransaction("command", (db) =>
        executeJobCommand({
          ctx: { db, actor: admin.id, scope, available: new Map() },
          trusted: {
            actor_user_id: admin.id,
            scope: { kind: "tenant", tenant_id: tenantId, workspace_id: workspaceId },
            purpose: "evalops",
          },
          command: jobCommandSchema.parse(command),
          agentAssets,
        }),
      );
    const preview = await execute({ ...draft, action: "preflight" });
    expect(preview.result).toMatchObject({ ok: true, blockers: [], totalCases: 1, totalTrials: 3 });
    const fullTest = await execute({
      ...draft,
      action: "preflight",
      bindings: [
        { ...binding, partition: "test", sampleStrategy: "full", explicitCaseIds: undefined },
      ],
    });
    expect(fullTest.result).toMatchObject({ ok: true, totalCases: 1, totalTrials: 3 });
    for (const invalid of [
      { bindings: [{ ...binding, partition: "test" }] },
      { bindings: [{ ...binding, explicitCaseIds: [validation.rows[0].case_id, randomUUID()] }] },
      { bindings: [{ ...binding, judgeMode: "human" }] },
      { targetA: { provider_id: randomUUID() } },
      { targetA: { provider_id: model.providerId, prompt_snapshot_no: 1 } },
      { targetA: { provider_id: model.providerId, memory_top_k: 4 } },
      { judgeProviderId: null },
    ]) {
      expect((await execute({ ...draft, action: "preflight", ...invalid })).result).toMatchObject({
        ok: false,
      });
    }
    const save = {
      ...draft,
      action: "save_experiment",
      name: "执行绑定测试",
      description: "核对判分",
    };
    const experiment = (await execute(save)).result as EvalExperiment;
    expect(experiment).toMatchObject({ revision: 1, input: draft });
    expect(experiment.input.targetA.memory_policy).toBe("disabled");
    expect((await withTransaction("query", (db) => listJobs(db, scope))).items).toHaveLength(0);
    const launch = {
      ...save,
      action: "create",
      experimentId: experiment.experimentId,
      expectedRevision: 1,
      idempotencyKey: randomUUID(),
    };
    const created = await execute(launch);
    expect(created.postCommitJobId).toBeTruthy();
    expect((await execute(launch)).postCommitJobId).toBe(created.postCommitJobId);
    await expect(execute({ ...launch, name: "试图复用同一请求" })).rejects.toMatchObject({
      code: "conflict",
    });
    const detail = created.result as EvalJobDetail;
    expect(detail.job).toMatchObject({
      experimentId: experiment.experimentId,
      experimentRevision: 1,
      totalPlanned: 3,
    });
    expect(detail.items.map((i) => i.repeatIndex).sort()).toEqual([1, 2, 3]);
    expect(detail.liveReport?.manifest).toMatchObject({
      experimentRevision: 1,
      bindings: [
        { repeatCount: 3, metrics: binding.metrics, explicitCaseIds: binding.explicitCaseIds },
      ],
    });
    const cloned = await execute({ action: "prepare_clone", sourceJobId: created.postCommitJobId });
    expect(cloned.result).toMatchObject({ draft: { bindings: [binding] } });
    const updated = await execute({
      ...save,
      experimentId: experiment.experimentId,
      expectedRevision: 1,
      name: "改名",
    });
    expect(updated.result).toMatchObject({ revision: 2 });
    await expect(execute({ ...launch, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      code: "conflict",
    });
    const histories = await withTransaction("query", (db) =>
      listJobs(db, scope, { experimentId: experiment.experimentId }),
    );
    expect(histories.items).toMatchObject([
      { experimentId: experiment.experimentId, experimentRevision: 1, name: launch.name },
    ]);
    expect(
      (await withTransaction("query", (db) => listExperiments({ db, scope }))).items,
    ).toMatchObject([
      { name: "改名", revision: 2, standardName: definition.name, latestReportId: null },
    ]);
    expect(
      (
        await withTransaction("query", (db) =>
          listExperiments({ db, scope: { tenantId, workspaceId: otherWorkspace } }),
        )
      ).items,
    ).toEqual([]);
    const rerun = await execute({
      ...launch,
      name: "改名",
      expectedRevision: 2,
      idempotencyKey: randomUUID(),
    });
    expect(rerun.postCommitJobId).not.toBe(created.postCommitJobId);
    expect((rerun.result as EvalJobDetail).job.experimentRevision).toBe(2);
    const next = await publish(
      await post({
        action: "save",
        ...target(await derive(first)),
        definition: { ...definition, description: "调整经营问答评分说明" },
      }),
    );
    const swapped = { ...binding, standardVersion: next.version };
    const invalid = await execute({ ...draft, action: "preflight", bindings: [swapped] });
    expect(invalid.result).toMatchObject({
      ok: false,
      blockers: expect.arrayContaining([expect.stringContaining("锁定")]),
    });
    for (const command of [{ ...draft, action: "preflight" }, save, launch]) {
      expect(jobCommandSchema.safeParse(command).success).toBe(true);
      expect(
        jobCommandSchema.safeParse({ ...command, targetA: { memory_policy: "enabled" } }).success,
      ).toBe(false);
      expect(jobCommandSchema.safeParse({ ...command, bindings: [binding, swapped] }).success).toBe(
        false,
      );
      expect(jobCommandSchema.safeParse({ ...command, mode: "compare" }).success).toBe(false);
      for (const memory_top_k of [0, 11]) {
        expect(jobCommandSchema.safeParse({ ...command, targetA: { memory_top_k } }).success).toBe(
          false,
        );
      }
    }
    await post({ action: "retire", ...target(first), reason: "结束该版评分" });
    expect((await execute({ ...draft, action: "preflight" })).result).toMatchObject({ ok: false });
    await expect(execute(save)).rejects.toMatchObject({ code: "validation_failed" });
    await expect(
      execute({ ...launch, expectedRevision: 2, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect((await execute(launch)).postCommitJobId).toBe(created.postCommitJobId);
    const items = await owner.query(
      "SELECT membership_id,gold_id,expectation_revision,execution_status FROM web.evalops_job_item WHERE job_id=$1",
      [created.postCommitJobId],
    );
    expect(items.rows).toHaveLength(3);
    for (const item of items.rows)
      expect(item).toEqual({
        membership_id: memberId,
        gold_id: expect.any(String),
        expectation_revision: 1,
        execution_status: "pending",
      });
    const { rows } = await owner.query(
      "SELECT set_id,set_version,standard_id,standard_version,selected_member_ids,binding_snapshot FROM web.evalops_job_binding WHERE job_id=$1",
      [created.postCommitJobId],
    );
    expect(rows).toEqual([
      {
        set_id: setId,
        set_version: 1,
        standard_id: first.standardId,
        standard_version: first.version,
        selected_member_ids: [memberId],
        binding_snapshot: expect.objectContaining({
          standardDefinition: definition,
          standardDigest: publicationDigests(definition).definitionDigest,
        }),
      },
    ]);
    // Capture only the Agent submission boundary. Authorization and database reads are real.
    const jobId = detail.job.jobId;
    const trusted = {
      actor_user_id: admin.id,
      scope: { kind: "tenant" as const, tenant_id: tenantId, workspace_id: workspaceId },
      purpose: "evalops" as const,
    };
    const client = evalAgent.createEvalAgentClient(trusted);
    const submit = vi.spyOn(client, "submitTrialsChunked").mockImplementation(async (req) => ({
      job_id: req.job_id,
      accepted_ids: req.trials.map((t) => t.trial_id),
      existing_ids: [],
    }));
    const retry = vi.spyOn(client, "retryTrial").mockRejectedValue(new Error("不应提交"));
    const factory = vi.spyOn(evalAgent, "createEvalAgentClient").mockReturnValue(client);
    try {
      await dispatchPendingTrialsForJob(jobId);
      expect(submit).toHaveBeenCalledOnce();
      const trials = submit.mock.calls[0][0].trials;
      expect(trials).toHaveLength(3);
      for (const trial of trials) {
        expect(trial.input_payload).toMatchObject({
          source_materials: [{ ref: fixtureRef, text: sourceText }],
        });
        expect(JSON.stringify(trial.input_payload)).not.toMatch(/教学引用|无关材料|gold_expected/);
      }
      const itemId = detail.items[0].itemId;
      await owner.query(
        "UPDATE web.evalops_job_item SET execution_status='succeeded',latest_attempt_no=1,grading_status='review_required' WHERE job_item_id=$1",
        [itemId],
      );
      vi.spyOn(client, "trialDetail").mockResolvedValue({
        job_id: jobId,
        trial_id: itemId,
        method: "run_answer",
        method_version: 1,
        attempts: [],
        latest_attempt_no: 1,
        status: "succeeded",
        last_failure_code: null,
        last_error_summary: null,
        observation: {
          scope: true,
          environment_valid: true,
          completed: true,
          output: "退款",
          answer_text: "退款",
        },
      });
      await expect(
        handleSubmitReviewFlow({
          trusted,
          scope,
          actor: admin.id,
          jobId,
          itemId,
          rationale: "缺少评分项",
          commit: async (work) => ({ value: await withTransaction("command", work) }),
        }),
      ).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringContaining("评分依据"),
      });
      const untouched = await owner.query(
        "SELECT grading_status,active_judgment_id FROM web.evalops_job_item WHERE job_item_id=$1",
        [itemId],
      );
      expect(untouched.rows[0]).toEqual({
        grading_status: "review_required",
        active_judgment_id: null,
      });
      writeSources("已换版的退款流水");
      await dispatchPendingTrialsForJob(rerun.postCommitJobId!);
      expect(submit).toHaveBeenCalledOnce();
      expect(
        (await withTransaction("query", (db) => readJobDetail(db, scope, rerun.postCommitJobId!)))
          .items,
      ).toMatchObject(Array(3).fill({ failureCode: "runtime_material_changed", status: "failed" }));
      await expect(
        handleRetryTrialFlow({
          trusted,
          scope,
          actor: admin.id,
          jobId,
          itemId: detail.items[0].itemId,
          commit: async () => {
            throw new Error("不应写入");
          },
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(retry).not.toHaveBeenCalled();
    } finally {
      factory.mockRestore();
      writeSources(sourceText);
    }
    // Simulate an Agent poll completing a retry of one of the three trials.
    const settle = () =>
      withTransaction("command", async (db) => {
        await recomputeJobStatus(db, scope, jobId, admin.id);
        return (await readJobDetail(db, scope, jobId)).job;
      });
    await owner.query(
      "UPDATE web.evalops_job_item SET execution_status='timed_out', grading_status=NULL, latest_attempt_no=1 WHERE job_id=$1",
      [jobId],
    );
    const frozen = await settle();
    const reportId = frozen.reportId!;
    expect(frozen).toMatchObject({ status: "partial_failed", reportRevision: 1 });
    expect((await settle()).reportRevision).toBe(1);
    await owner.query(
      "UPDATE web.evalops_job SET status='running', finished_at=NULL WHERE job_id=$1",
      [jobId],
    );
    await owner.query(
      "UPDATE web.evalops_job_item SET latest_attempt_no=2 WHERE job_id=$1 AND repeat_index=2",
      [jobId],
    );
    expect((await settle()).reportRevision).toBe(2);
    expect((await settle()).reportRevision).toBe(2);
    const latestRun = await withTransaction("command", async (db) => {
      await recomputeJobStatus(db, scope, rerun.postCommitJobId!, admin.id);
      return (await readJobDetail(db, scope, rerun.postCommitJobId!)).job;
    });
    expect(latestRun.reportId).toBeTruthy();
    expect(latestRun.reportId).not.toBe(reportId);
    expect(
      (await withTransaction("query", (db) => listExperiments({ db, scope }))).items,
    ).toMatchObject([{ revision: 2, latestReportId: latestRun.reportId }]);
    const old = await withTransaction("query", (db) => readReportDetail(db, scope, reportId, 1));
    expect(old.selectedRevision.snapshot.analysis?.attemptCount).toBe(3);
    expect(old.revisions[0].snapshot.analysis?.attemptCount).toBe(4);
    const firstExport = await withTransaction("query", (db) =>
      exportReportFile(db, scope, reportId, "json", 1),
    );
    expect(JSON.parse(firstExport.content).snapshot).toEqual(old.selectedRevision.snapshot);
    const latestExport = await withTransaction("query", (db) =>
      exportReportFile(db, scope, reportId, "md", 2),
    );
    expect(latestExport.content).toContain("3 试次 · 实际尝试 4 次");
    await expect(
      withTransaction("query", (db) => exportReportFile(db, scope, reportId, "json", 3)),
    ).rejects.toMatchObject({ code: "not_found" });
  } finally {
    vi.stubEnv("COMPASS_EVALOPS_MATERIALS", prior);
    rmSync(dir, { recursive: true, force: true });
    await owner.query("UPDATE web.app_user SET is_platform_admin=false WHERE id=$1", [product.id]);
  }
});

it("rejects changing the standard from the execution API", async () => {
  const cmd = {
    action: "save_standard_default",
    setId: randomUUID(),
    setVersion: 1,
    standard: { standardId: randomUUID(), version: 1 },
    expectedDefault: null,
  };
  await read(api("", cmd, {}, "jobs"), 422);
  await read(api("", cmd, { user: product }, "jobs"), 403);
  await read(api("/experiments", undefined, { user: product }, "jobs"), 403);
  const result = await read<{ items: EvalExperiment[] }>(
    api("/experiments", undefined, {}, "jobs"),
  );
  expect(result.items).toBeInstanceOf(Array);
});

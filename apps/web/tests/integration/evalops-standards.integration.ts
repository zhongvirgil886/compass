import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fromTemplate as oldTemplate } from "../../src/contracts/evalops-standard";
import { scopeStandard } from "../../src/contracts/evalops-binding";
import {
  upgradeStandard,
  fromTemplate,
  calibrate,
  type StandardV4 as Definition,
  type Definition as AnyDefinition,
} from "../../src/contracts/evalops-policy";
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
  graderSourceDigest,
  searchRubricSourceDigest,
  publicationDigests,
} from "../../src/server/modules/evalops/standards/dependencies";
import { tokenHash } from "../../src/server/modules/identity/infrastructure/pg-identity";
import { closeDatabase, withTransaction } from "../../src/server/platform/db";
import type { SetResult, SetCommand } from "../../src/contracts/evalops-sets";
import { importPackage } from "../../src/server/modules/evalops/sets/import";
import { digest, parsePackage } from "../../src/server/modules/evalops/sets/import-validation";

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

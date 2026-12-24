import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fromTemplate } from "../../src/contracts/evalops-policy";
import { POST as internalAuthorizePost } from "../../src/app/api/internal/analysis/authorize/route";
import * as evalAgent from "../../src/server/modules/evalops/execution/agent-client";
import { handleWebRequest } from "../../src/server/http/handler";
import { csrfToken, sessionCookie } from "../../src/server/http/security";
import { tokenHash } from "../../src/server/modules/identity/infrastructure/pg-identity";
import { closeDatabase } from "../../src/server/platform/db";

const origin = "http://127.0.0.1:8100";
const serviceToken = "evo-integration-service-token";
const tenantId = randomUUID();
const workspaceId = randomUUID();
const actor = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const admin = actor();
const workspaceEvalMgr = actor();
const regularAnalyst = actor();
const prefix = "evo-" + tenantId.slice(0, 8);
let owner: pg.Client;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

beforeAll(async () => {
  const runtime = process.env.WEB_TEST_DATABASE_URL;
  const management = process.env.WEB_TEST_MIGRATION_DATABASE_URL;
  if (
    !runtime ||
    !management ||
    !/^\/compass_web_test_[a-z0-9_]+$/.test(new URL(runtime).pathname) ||
    new URL(runtime).pathname !== new URL(management).pathname
  ) {
    throw new Error("Dedicated Web test database required");
  }
  vi.stubEnv("WEB_DATABASE_URL", runtime);
  vi.stubEnv("WEB_PUBLIC_ORIGIN", origin);
  vi.stubEnv("WEB_AUTH_ALLOW_LOCAL_HTTP", "true");
  vi.stubEnv("WEB_SESSION_TTL_SECONDS", "43200");
  vi.stubEnv("COMPASS_AGENT_SERVICE_TOKEN", serviceToken);

  owner = new pg.Client({ connectionString: management });
  await owner.connect();
  await owner.query("SET ROLE compass_web_owner");
  await owner.query(
    "INSERT INTO web.tenant(id,name,slug,timezone) VALUES($1,$2,$2,'Asia/Shanghai')",
    [tenantId, prefix],
  );
  await owner.query(
    "INSERT INTO web.workspace(id,tenant_id,name,slug) VALUES($1,$2,'Main','main')",
    [workspaceId, tenantId],
  );
  for (const [name, user] of Object.entries({ admin, workspaceEvalMgr, regularAnalyst })) {
    await owner.query(
      "INSERT INTO web.app_user(id,login_name,password_hash,display_name,is_platform_admin) VALUES($1,$2,'fixture-only',$2,$3)",
      [user.id, `${prefix}-${name.toLowerCase()}`, user === admin],
    );
    await owner.query(
      "INSERT INTO web.web_session(id,user_id,token_hash,device_label,expires_at) VALUES($1,$2,$3,'fixture',now()+interval '30 minutes')",
      [randomUUID(), user.id, tokenHash(user.token)],
    );
  }
  // workspaceEvalMgr: tenant member + evalops.manage + module.analysis (NOT platform admin)
  const mgrTmId = randomUUID();
  await owner.query(
    "INSERT INTO web.tenant_member(id,tenant_id,user_id,role_key) VALUES($1,$2,$3,'member')",
    [mgrTmId, tenantId, workspaceEvalMgr.id],
  );
  await owner.query(
    "INSERT INTO web.workspace_member(id,tenant_id,workspace_id,tenant_member_id,role_key,permission_keys) VALUES($1,$2,$3,$4,'analyst',$5::text[])",
    [randomUUID(), tenantId, workspaceId, mgrTmId, ["module.analysis", "evalops.manage"]],
  );
  // regularAnalyst: tenant member + module.analysis ONLY (viewer role has no models.invoke, no evalops.manage!)
  const regTmId = randomUUID();
  await owner.query(
    "INSERT INTO web.tenant_member(id,tenant_id,user_id,role_key) VALUES($1,$2,$3,'member')",
    [regTmId, tenantId, regularAnalyst.id],
  );
  await owner.query(
    "INSERT INTO web.workspace_member(id,tenant_id,workspace_id,tenant_member_id,role_key,permission_keys) VALUES($1,$2,$3,$4,'viewer',$5::text[])",
    [randomUUID(), tenantId, workspaceId, regTmId, ["module.analysis"]],
  );
});

afterAll(async () => {
  vi.restoreAllMocks();
  await closeDatabase();
  await owner?.end();
  vi.unstubAllEnvs();
});

function req(
  path: string,
  opts: {
    user?: typeof admin;
    method?: "GET" | "POST";
    body?: unknown;
  } = {},
) {
  const user = opts.user ?? admin;
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  const url = new URL(`/api/web/v1/${path}`, origin);
  url.searchParams.set("tenantId", tenantId);
  url.searchParams.set("workspaceId", workspaceId);
  return handleWebRequest(
    new Request(url, {
      method,
      headers: {
        cookie: sessionCookie(user.token, new Date(Date.now() + 60_000).toISOString()).split(
          ";",
        )[0],
        origin,
        "content-type": "application/json",
        "x-csrf-token": csrfToken(user.token),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
}

async function json<T>(pending: Promise<Response>, expectedStatus = 200): Promise<T> {
  const res = await pending;
  const text = await res.clone().text();
  expect(res.status, text).toBe(expectedStatus);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  return JSON.parse(text) as T;
}

async function seedManualCase(question: string, extId: string, namespace = "evo.test") {
  const caseId = randomUUID();
  const digest = sha256(`${namespace}:${extId}:${question}`);
  const payload = {
    schema_version: 3,
    dictionary_version: 2,
    tenant_id: tenantId,
    workspace_id: workspaceId,
    case_id: caseId,
    case_version: 1,
    state: "candidate",
    gold: null,
    origin: "manual",
    source_ref: {
      kind: "manual",
      namespace,
      external_id: extId,
      source_revision: 1,
      digest,
    },
    visible_input: { question, history: [] },
    features: { difficulty: "L2" },
    missing: {},
    provenance: { material_refs: [] },
  };
  await owner.query(
    `INSERT INTO web.evalops_case
       (tenant_id,workspace_id,source_kind,task_id,namespace,external_id,source_revision,
        source_digest,case_id,case_version,created_at,payload)
     VALUES ($1,$2,'manual',NULL,$3,$4,1,$5,$6,1,now(),$7::jsonb)`,
    [tenantId, workspaceId, namespace, extId, digest, caseId, JSON.stringify(payload)],
  );
  return { caseId, digest };
}

async function seedFrozenSetWithMembers(params: {
  name: string;
  setStatus: "draft" | "frozen";
  version: number;
  members: Array<{
    question: string;
    extId: string;
    familyId: string;
    partition: "validation" | "test";
  }>;
}) {
  const setId = randomUUID();
  await owner.query(
    `INSERT INTO web.evalops_set
       (tenant_id,workspace_id,set_id,name,description,purposes,sampling_goal,
        version,revision,status,invocation,created_by,updated_by)
     VALUES ($1,$2,$3,$4,'受控进化集成测试集','{regression}','business',
             $5,1,$6,'{"method":"run_answer","version":1}'::jsonb,$7,$7)`,
    [tenantId, workspaceId, setId, params.name, params.version, params.setStatus, admin.id],
  );

  const releaseVersion = 1;
  await owner.query(
    `INSERT INTO web.evalops_set_release
       (tenant_id,workspace_id,set_id,version,revision,bundle_schema_version,
        manifest,companion,content_digest,published_by)
     VALUES ($1,$2,$3,$4,1,1,'{}'::jsonb,$5::jsonb,$6,$7)`,
    [
      tenantId,
      workspaceId,
      setId,
      releaseVersion,
      JSON.stringify({ head: { name: params.name, invocation: { method: "run_answer" } } }),
      sha256(`release:${setId}:v${releaseVersion}`),
      admin.id,
    ],
  );

  const created: Array<{
    caseId: string;
    membershipId: string;
    goldId: string;
    partition: "validation" | "test";
    familyId: string;
  }> = [];

  for (const m of params.members) {
    const { caseId } = await seedManualCase(m.question, m.extId);
    const membershipId = randomUUID();
    const goldId = randomUUID();
    const submitReviewId = randomUUID();
    const confirmReviewId = randomUUID();
    const matDigest = sha256(`mat:${membershipId}`);
    const basisDigest = sha256(`basis:${goldId}`);

    await owner.query(
      `INSERT INTO web.evalops_set_member
         (tenant_id,workspace_id,set_id,membership_id,case_id,case_version,
          added_by,added_in_version,family_id,family_status,partition,exposure,
          visible_input,environment,script,labels,material_digest,updated_by)
       VALUES ($1,$2,$3,$4,$5,1,$6,1,$7,'verified',$8,'clear',
               $9::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::jsonb,$10,$6)`,
      [
        tenantId,
        workspaceId,
        setId,
        membershipId,
        caseId,
        admin.id,
        m.familyId,
        m.partition,
        JSON.stringify({ question: m.question, history: [] }),
        matDigest,
      ],
    );

    await owner.query(
      `INSERT INTO web.evalops_gold_standard
         (tenant_id,workspace_id,set_id,gold_id,membership_id,created_in_version,
          created_by,updated_by,review_round,review_status)
       VALUES ($1,$2,$3,$4,$5,1,$6,$6,1,'pending')`,
      [tenantId, workspaceId, setId, goldId, membershipId, admin.id],
    );
    await owner.query(
      `INSERT INTO web.evalops_gold_revision
         (tenant_id,workspace_id,set_id,gold_id,expectation_revision,created_in_version,
          review_round,method,method_version,expected_schema_version,expected,
          material_snapshot,material_digest,evidence_refs,provenance,basis_digest,
          change_reason,created_by)
       VALUES ($1,$2,$3,$4,1,1,1,'run_answer',1,4,$5::jsonb,
               $6::jsonb,$7,'[]'::jsonb,'{}'::jsonb,$8,'seed',$9)`,
      [
        tenantId,
        workspaceId,
        setId,
        goldId,
        JSON.stringify({ output: { summary: m.question } }),
        JSON.stringify({ visible_input: { question: m.question, history: [] }, environment: {} }),
        matDigest,
        basisDigest,
        admin.id,
      ],
    );
    await owner.query(
      `INSERT INTO web.evalops_gold_review
         (tenant_id,workspace_id,set_id,review_id,version,gold_id,review_round,actor_id,
          action,material_digest,independent_answer)
       VALUES ($1,$2,$3,$4,1,$5,1,$6,'submit',$7,'{"ok":true}'::jsonb)`,
      [tenantId, workspaceId, setId, submitReviewId, goldId, admin.id, matDigest],
    );
    await owner.query(
      `INSERT INTO web.evalops_gold_review
         (tenant_id,workspace_id,set_id,review_id,version,gold_id,review_round,actor_id,
          action,material_digest,submission_id,expectation_revision,basis_digest,justification)
       VALUES ($1,$2,$3,$4,1,$5,1,$6,'confirm',$7,$8,1,$9,'confirmed')`,
      [
        tenantId,
        workspaceId,
        setId,
        confirmReviewId,
        goldId,
        admin.id,
        matDigest,
        submitReviewId,
        basisDigest,
      ],
    );
    await owner.query(
      `UPDATE web.evalops_gold_standard
       SET review_status='confirmed', current_revision=1, confirmed_review_id=$1
       WHERE gold_id=$2`,
      [confirmReviewId, goldId],
    );
    await owner.query(
      `INSERT INTO web.evalops_set_release_member
         (tenant_id,workspace_id,set_id,version,case_id,case_version,membership_id,
          partition,gold_id,expectation_revision,review_id,basis_digest)
       VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,1,$9,$10)`,
      [
        tenantId,
        workspaceId,
        setId,
        releaseVersion,
        caseId,
        membershipId,
        m.partition,
        goldId,
        confirmReviewId,
        basisDigest,
      ],
    );
    created.push({ caseId, membershipId, goldId, partition: m.partition, familyId: m.familyId });
  }

  return { setId, releaseVersion, created };
}

it("AC-40-01: authorizes analysis_feedback with module.analysis only (no models.invoke), auto-creates Badcase, and hides badcaseId for regular analysts", async () => {
  // 1. Verify internal Agent->Web /api/internal/analysis/authorize accepts purpose="analysis_feedback"
  // for regularAnalyst who ONLY has module.analysis (NO models.invoke!)
  const authRes = await internalAuthorizePost(
    new Request(`${origin}/api/internal/analysis/authorize`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        context: {
          actor_user_id: regularAnalyst.id,
          scope: { kind: "tenant", tenant_id: tenantId, workspace_id: workspaceId },
          purpose: "analysis_feedback",
        },
        approval: false,
      }),
    }),
  );
  expect(authRes.status).toBe(200);
  const authBody = (await authRes.json()) as { allowed: boolean };
  expect(authBody.allowed).toBe(true);

  const runId = randomUUID();
  const spy = vi.spyOn(evalAgent, "fetchRunFeedbackContext").mockResolvedValue({
    run_id: runId,
    session_id: randomUUID(),
    status: "completed",
    question_preview: "华东区近 7 天退货率为何环比飙升？",
    answer_preview: "华东区退货率约 5%，暂无异常。",
    reason_code: null,
  });

  try {
    // 2. Regular analyst submits "issue" feedback -> 200, auto-creates evalops_badcase, hides badcaseId
    const submitRes = await json<{
      feedback: {
        attitude: string;
        reasonCode: string | null;
        badcaseId: string | null;
        badcaseCode: string | null;
        canViewBadcases: boolean;
      };
    }>(
      req(`analysis/runs/${runId}/feedback`, {
        user: regularAnalyst,
        body: {
          attitude: "issue",
          reasonCode: "metric_mismatch",
          expectedBehavior: "应按净退货额/GMV口径输出并列出异常 SKU",
        },
      }),
    );
    expect(submitRes.feedback.attitude).toBe("issue");
    expect(submitRes.feedback.reasonCode).toBe("metric_mismatch");
    expect(submitRes.feedback.canViewBadcases).toBe(false);
    expect(submitRes.feedback.badcaseId).toBeNull();

    // 3. Verify evalops_badcase row exists and is visible to evalops.manage user
    const listRes = await json<{
      items: Array<{
        badcaseId: string;
        sourceKind: string;
        sourceRunId: string | null;
        actualAnswer: string;
      }>;
    }>(req("evalops/badcases?sourceKind=user_feedback", { user: workspaceEvalMgr }));
    const created = listRes.items.find((i) => i.sourceRunId === runId);
    expect(created).toBeTruthy();

    // 4. GET feedback returns top-level canViewBadcases + saved feedback
    const getRes = await json<{
      feedback: { attitude: string; reasonCode: string };
      canViewBadcases: boolean;
    }>(req(`analysis/runs/${runId}/feedback`, { user: regularAnalyst, method: "GET" }));
    expect(getRes.feedback.attitude).toBe("issue");
    expect(getRes.canViewBadcases).toBe(false);

    // 5. Regular analyst CANNOT access evalops/badcases (403)
    const denied = await req("evalops/badcases", { user: regularAnalyst, method: "GET" });
    expect(denied.status).toBe(403);
  } finally {
    spy.mockRestore();
  }
});

it("AC-40-02 & AC-40-04: rejects Holdout collision on promote (409) and preflight, promotes v3 manual case to Validation only with text[] set_change, and excludes unconfirmed badcases from cluster IDs", async () => {
  const holdoutQuestion = "华南区上月 GMV 同比下滑的核心品类是什么？";
  const valQuestion = "华北区近 30 天客单价走势如何？";
  const { setId } = await seedFrozenSetWithMembers({
    name: `零售问答集-${randomUUID().slice(0, 6)}`,
    setStatus: "draft",
    version: 2,
    members: [
      { question: holdoutQuestion, extId: "H-001", familyId: "fam-holdout-1", partition: "test" },
      { question: valQuestion, extId: "V-001", familyId: "fam-val-1", partition: "validation" },
    ],
  });

  // 1. Create an unconfirmed Badcase -> cluster sampleBadcaseIds MUST NOT include unconfirmed IDs
  const unconfirmed = await json<{ detail: { badcaseId: string } }>(
    req("evalops/badcases", {
      user: workspaceEvalMgr,
      body: {
        title: "待确认异常样本",
        question: "西南区近 7 天退货额是多少？",
        actualAnswer: "缺少数据",
        expectedBehavior: "输出退货额",
        severity: "medium",
      },
    }),
    201,
  );
  const listBefore = await json<{ clusters: Array<{ sampleBadcaseIds: string[] }> }>(
    req("evalops/badcases", { user: workspaceEvalMgr }),
  );
  for (const cl of listBefore.clusters) {
    expect(cl.sampleBadcaseIds).not.toContain(unconfirmed.detail.badcaseId);
  }

  // 2. Create a manual Badcase colliding with Holdout question -> confirm -> promote MUST return 409!
  const colliding = await json<{ detail: { badcaseId: string } }>(
    req("evalops/badcases", {
      user: workspaceEvalMgr,
      body: {
        title: "疑似命中 Holdout 题面",
        question: holdoutQuestion,
        actualAnswer: "答非所问",
        expectedBehavior: "应给出具体品类",
        severity: "high",
      },
    }),
    201,
  );
  await json(
    req(`evalops/badcases/${colliding.detail.badcaseId}/review`, {
      user: workspaceEvalMgr,
      body: {
        decision: "confirmed",
        failureType: "reasoning",
        rootCauseCategory: "prompt",
        affectedAssetPath: "tasks/analysis/system.md",
        severity: "high",
      },
    }),
  );
  const collisionRes = await req(`evalops/badcases/${colliding.detail.badcaseId}/promote`, {
    user: workspaceEvalMgr,
    body: { evaluability: "evaluable", targetSetId: setId, note: "测试防污染" },
  });
  expect(collisionRes.status).toBe(409);

  // 3. Create distinct manual Badcase -> confirm -> promote succeeds with real PG text[] set_change!
  const fresh = await json<{ detail: { badcaseId: string } }>(
    req("evalops/badcases", {
      user: workspaceEvalMgr,
      body: {
        title: "华东区退货口径漏算满减",
        question: "华东区昨日退货额占 GMV 比例是多少？",
        actualAnswer: "未扣除满减金额导致占比偏差",
        expectedBehavior: "使用实付口径计算净退货率并注明时间范围",
        severity: "high",
      },
    }),
    201,
  );
  await json(
    req(`evalops/badcases/${fresh.detail.badcaseId}/review`, {
      user: workspaceEvalMgr,
      body: {
        decision: "confirmed",
        failureType: "semantic",
        rootCauseCategory: "prompt",
        affectedAssetPath: "tasks/analysis/system.md",
        severity: "high",
      },
    }),
  );
  const promoted = await json<{
    badcase: { evaluability: string; promotedCaseId: string; promotedSetId: string };
    createdMembershipId: string;
    needsGoldReview: boolean;
  }>(
    req(`evalops/badcases/${fresh.detail.badcaseId}/promote`, {
      user: workspaceEvalMgr,
      body: { evaluability: "evaluable", targetSetId: setId, note: "纳入验证回归" },
    }),
  );
  expect(promoted.badcase.evaluability).toBe("evaluable");
  expect(promoted.badcase.promotedSetId).toBe(setId);
  expect(promoted.createdMembershipId).toBeTruthy();
  expect(promoted.needsGoldReview).toBe(true);

  // Verify DB rows directly: evalops_case v3 manual source_revision=1 & difficulty='L2',
  // evalops_set_member partition='validation' exposure='exposed', evalops_family_usage purpose='exposed',
  // evalops_dataset_proposal status='promoted'
  const caseRow = await owner.query(
    `SELECT source_kind, source_revision, payload->>'schema_version' AS sv,
            payload->>'origin' AS origin, payload->'features'->>'difficulty' AS diff
     FROM web.evalops_case WHERE case_id = $1`,
    [promoted.badcase.promotedCaseId],
  );
  expect(caseRow.rows[0]).toEqual({
    source_kind: "manual",
    source_revision: 1,
    sv: "3",
    origin: "manual",
    diff: "L2",
  });
  const memRow = await owner.query(
    `SELECT partition, exposure, family_id FROM web.evalops_set_member WHERE membership_id = $1`,
    [promoted.createdMembershipId],
  );
  expect(memRow.rows[0]?.partition).toBe("validation");
  expect(memRow.rows[0]?.exposure).toBe("exposed");

  const usageRow = await owner.query(
    `SELECT purpose FROM web.evalops_family_usage WHERE tenant_id=$1 AND workspace_id=$2 AND family_id=$3`,
    [tenantId, workspaceId, memRow.rows[0]?.family_id],
  );
  expect(usageRow.rows.some((r) => r.purpose === "exposed")).toBe(true);

  const proposalRow = await owner.query(
    `SELECT evaluability, status FROM web.evalops_dataset_proposal WHERE badcase_id = $1`,
    [fresh.detail.badcaseId],
  );
  expect(proposalRow.rows[0]).toEqual({ evaluability: "evaluable", status: "promoted" });

  // Duplicate promote to same set MUST cleanly return 409
  const dupRes = await req(`evalops/badcases/${fresh.detail.badcaseId}/promote`, {
    user: workspaceEvalMgr,
    body: { evaluability: "evaluable", targetSetId: setId, note: "重复晋升" },
  });
  expect(dupRes.status).toBe(409);
});

it("AC-40-03..08: enforces X-Compass-View-Revision on assets, uq_evolution_exp_single_active, 6-surface Holdout zero-leakage (HOLDOUT_SENTINEL_955), and platform-admin release/rollback 403", async () => {
  const sentinel = "HOLDOUT_SENTINEL_955";
  const { setId, created } = await seedFrozenSetWithMembers({
    name: `Holdout集-${randomUUID().slice(0, 6)}`,
    setStatus: "frozen",
    version: 1,
    members: [
      {
        question: `机密考题 ${sentinel}`,
        extId: `EXT-${sentinel}`,
        familyId: "fam-h-955",
        partition: "test",
      },
      {
        question: "验证集普通问题",
        extId: "V-955",
        familyId: "fam-v-955",
        partition: "validation",
      },
    ],
  });
  const holdoutMember = created.find((c) => c.partition === "test")!;

  // Seed published v4 standard (via draft INSERT -> published UPDATE per protect_standard_version trigger)
  const stdId = randomUUID();
  const stdDef = fromTemplate("run_answer");
  await owner.query(
    `INSERT INTO web.evalops_standard_version
       (tenant_id,workspace_id,standard_id,version,base_version,status,revision,definition,created_by,updated_by)
     VALUES ($1,$2,$3,1,NULL,'draft',1,$4::jsonb,$5,$5)`,
    [tenantId, workspaceId, stdId, JSON.stringify(stdDef), admin.id],
  );
  await owner.query(
    `UPDATE web.evalops_standard_version
     SET status='published', published_at=now(), revision=2
     WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=1`,
    [tenantId, workspaceId, stdId],
  );

  // Verify GET evalops/evolution/assets returns X-Compass-View-Revision (FE-P0-1 regression check!)
  const assetSpy = vi.spyOn(evalAgent, "createEvalAgentClient").mockReturnValue({
    promptAssets: vi.fn().mockResolvedValue({
      snapshot_no: 1,
      generation_id: 1,
      items: [
        {
          path: "tasks/analysis/system.md",
          asset_type: "prompt",
          version: 1,
          sha256: sha256("base"),
          editable: true,
          compatible_methods: ["run_answer"],
          requires_database: false,
          read_only_reason: null,
        },
      ],
    }),
    promptAssetContent: vi.fn().mockResolvedValue({
      snapshot_no: 1,
      generation_id: 1,
      path: "tasks/analysis/system.md",
      asset_type: "prompt",
      version: 1,
      sha256: sha256("base"),
      context_digest: sha256("ctx"),
      body: "Base prompt body",
      editable: true,
      compatible_methods: ["run_answer"],
      requires_database: false,
      read_only_reason: null,
    }),
    executionAssets: vi.fn().mockResolvedValue({
      models: [{ provider_id: randomUUID(), kind: "llm", api_model: "gpt-4o", vendor: "openai" }],
      promptops_snapshots: [],
    }),
  } as unknown as ReturnType<typeof evalAgent.createEvalAgentClient>);

  try {
    const assetsRes = await req("evalops/evolution/assets", {
      user: workspaceEvalMgr,
      method: "GET",
    });
    expect(assetsRes.status).toBe(200);
    expect(assetsRes.headers.get("x-compass-view-revision")).toBeTruthy();

    const contentRes = await req(
      "evalops/evolution/assets/content?snapshotNo=1&path=tasks%2Fanalysis%2Fsystem.md",
      { user: workspaceEvalMgr, method: "GET" },
    );
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get("x-compass-view-revision")).toBeTruthy();
  } finally {
    assetSpy.mockRestore();
  }

  // Insert Evolution task + candidate + 2 experiments -> verify uq_evolution_exp_single_active (23505)
  const taskId = randomUUID();
  const candId = randomUUID();
  const provId = randomUUID();
  const jobId = randomUUID();
  const bindingId = randomUUID();
  const itemId = randomUUID();
  const reportId = randomUUID();

  await owner.query(
    `INSERT INTO web.evalops_evolution_task
       (task_id,tenant_id,workspace_id,task_code,idempotency_key,name,target_asset_type,
        target_asset_path,baseline_snapshot_no,baseline_generation_id,baseline_file_version,
        baseline_file_sha256,baseline_context_digest,baseline_body,set_id,set_version,method,
        standard_id,standard_version,provider_id,judge_provider_id,objective_config,
        status,selected_candidate_id,created_by,updated_by)
     VALUES ($1,$2,$3,$4,$5,'测试进化任务','prompt','tasks/analysis/system.md',
             1,1,1,$6,$7,'Base body',$8,1,'run_answer',$9,1,$10,$10,
             '{"primaryMetric":"pass_rate","minTargetDelta":0.05,"maxRegressionCases":0,"holdoutMaxDrop":0,"protectedDimensions":[],"smokeCap":10,"smokeSeed":"s","candidatesPerRound":2}'::jsonb,
             'ready_for_release',NULL,$11,$11)`,
    [
      taskId,
      tenantId,
      workspaceId,
      `EVO-${taskId.slice(0, 8)}`,
      `idem:${taskId}`,
      sha256("base"),
      sha256("ctx"),
      setId,
      stdId,
      provId,
      admin.id,
    ],
  );
  await owner.query(
    `INSERT INTO web.evalops_evolution_candidate
       (candidate_id,tenant_id,workspace_id,task_id,round_no,candidate_code,operation,
        hypothesis,candidate_body,content_sha256,diff_unified,guardrail_passed,status)
     VALUES ($1,$2,$3,$4,1,'R1-C1','revise','修复口径','New body',$5,'+New body',true,'selected')`,
    [candId, tenantId, workspaceId, taskId, sha256("new")],
  );
  await owner.query(
    `UPDATE web.evalops_evolution_task SET selected_candidate_id=$1 WHERE task_id=$2`,
    [candId, taskId],
  );

  const exp1 = randomUUID();
  const exp2 = randomUUID();
  await owner.query(
    `INSERT INTO web.evalops_evolution_experiment
       (evo_exp_id,tenant_id,workspace_id,task_id,candidate_id,round_no,stage,queue_order,status)
     VALUES
       ($1,$2,$3,$4,NULL,1,'baseline_smoke',1,'dispatched'),
       ($5,$2,$3,$4,$6,1,'candidate_smoke',2,'pending')`,
    [exp1, tenantId, workspaceId, taskId, exp2, candId],
  );
  await expect(
    owner.query(
      `UPDATE web.evalops_evolution_experiment SET status='dispatched' WHERE evo_exp_id=$1`,
      [exp2],
    ),
  ).rejects.toMatchObject({ code: "23505" });

  // Non-platform-admin (workspaceEvalMgr with evalops.manage) MUST receive 403 on release & rollback!
  const relDenied = await req(`evalops/evolution/tasks/${taskId}/release`, {
    user: workspaceEvalMgr,
    body: {
      expectedRevision: 1,
      checklist: {
        diffReviewed: true,
        validationReviewed: true,
        holdoutChecked: true,
        rollbackPrepared: true,
      },
      reviewNote: "attempt without platform admin",
    },
  });
  expect(relDenied.status).toBe(403);

  const rbDenied = await req(`evalops/evolution/tasks/${taskId}/rollback`, {
    user: workspaceEvalMgr,
    body: { expectedRevision: 1, reason: "attempt rollback without platform admin" },
  });
  expect(rbDenied.status).toBe(403);

  // Seed Holdout EvalOps Job + Binding + Item + Judgment + Report + ReportRevision with HOLDOUT_SENTINEL_955
  const holdoutTargetConfig = {
    targetA: {
      label: "EVO-H · R1-C1",
      provider_id: provId,
      prompt_snapshot_no: 1,
      memory_policy: "disabled",
      evolution: {
        task_id: taskId,
        task_code: "EVO-H",
        stage: "candidate_holdout",
        candidate_id: candId,
        candidate_code: "R1-C1",
        target_asset_type: "prompt",
        target_asset_paths: ["tasks/analysis/system.md"],
      },
    },
  };
  await owner.query(
    `INSERT INTO web.evalops_job
       (job_id,tenant_id,workspace_id,job_code,name,idempotency_key,comparison_mode,
        sampling_config,repeat_count,target_config,budget_config,status,created_by)
     VALUES ($1,$2,$3,$4,'Holdout 验收',$5,'single','{}'::jsonb,1,$6::jsonb,
             '{"max_concurrency":2,"max_tokens":100000,"max_cost_microusd":1000000}'::jsonb,
             'completed',$7)`,
    [
      jobId,
      tenantId,
      workspaceId,
      `JOB-${jobId.slice(0, 8)}`,
      `idem-job:${jobId}`,
      JSON.stringify(holdoutTargetConfig),
      admin.id,
    ],
  );
  await owner.query(
    `INSERT INTO web.evalops_job_binding
       (binding_id,tenant_id,workspace_id,job_id,set_id,set_version,method,method_version,
        partition,standard_id,standard_version,judge_mode,pass_score,selected_member_ids,
        sample_count,binding_snapshot)
     VALUES ($1,$2,$3,$4,$5,1,'run_answer',1,'test',$6,1,'llm_judge',75,$7::jsonb,1,$8::jsonb)`,
    [
      bindingId,
      tenantId,
      workspaceId,
      jobId,
      setId,
      stdId,
      JSON.stringify([holdoutMember.membershipId]),
      JSON.stringify({
        setName: "Holdout 评测集",
        setDigest: sha256("set"),
        standardName: "Std",
        standardDigest: sha256("std"),
        sampleStrategy: "full",
        sampleCap: null,
        sampleSeed: null,
        explicitCaseIds: [holdoutMember.caseId],
        repeatCount: 1,
        metrics: ["pass_rate"],
        plannedCases: 1,
        plannedTrials: 1,
      }),
    ],
  );
  await owner.query(
    `INSERT INTO web.evalops_job_item
       (job_item_id,tenant_id,workspace_id,job_id,binding_id,trial_key,variant_id,
        membership_id,case_id,case_version,external_case_ref,repeat_index,input_env_digest,
        gold_id,expectation_revision,execution_status,grading_status)
     VALUES ($1,$2,$3,$4,$5,$6,'baseline',$7,$8,1,$9,1,$10,$11,1,'succeeded','completed')`,
    [
      itemId,
      tenantId,
      workspaceId,
      jobId,
      bindingId,
      `tk-${itemId.slice(0, 8)}`,
      holdoutMember.membershipId,
      holdoutMember.caseId,
      `EXT-${sentinel}`,
      sha256("env"),
      holdoutMember.goldId,
    ],
  );
  const judgmentId = randomUUID();
  await owner.query(
    `INSERT INTO web.evalops_judgment
       (judgment_id,tenant_id,workspace_id,job_id,job_item_id,judgment_no,attempt_no,
        standard_id,standard_version,standard_digest,source_kind,verdict,validity,
        score,pass_score,hard_gate_failed,rationale)
     VALUES ($1,$2,$3,$4,$5,1,1,$6,1,$7,'llm_judge','failed','valid',60,75,false,$8)`,
    [
      judgmentId,
      tenantId,
      workspaceId,
      jobId,
      itemId,
      stdId,
      sha256("std"),
      `判分理由泄露测试 ${sentinel}`,
    ],
  );
  await owner.query(`UPDATE web.evalops_job_item SET active_judgment_id=$1 WHERE job_item_id=$2`, [
    judgmentId,
    itemId,
  ]);
  await owner.query(
    `INSERT INTO web.evalops_report
       (report_id,tenant_id,workspace_id,report_code,job_id,title,comparison_mode,
        is_pilot,latest_revision,created_by)
     VALUES ($1,$2,$3,$4,$5,'Holdout 验收报告','single',false,1,$6)`,
    [reportId, tenantId, workspaceId, `RPT-${reportId.slice(0, 8)}`, jobId, admin.id],
  );
  await owner.query(
    `INSERT INTO web.evalops_report_revision
       (report_id,revision,tenant_id,workspace_id,judgment_epoch,recommendation,
        recommendation_reason,snapshot_json,created_by)
     VALUES ($1,1,$2,$3,1,'BLOCK','Holdout failed',$4::jsonb,$5)`,
    [
      reportId,
      tenantId,
      workspaceId,
      JSON.stringify({
        recommendation: "BLOCK",
        recommendationReasons: ["Holdout 未达标"],
        denominator: {
          totalPlanned: 1,
          eligibleCount: 1,
          cancelledCount: 0,
          validCount: 1,
          judgedCount: 1,
          unjudgedCount: 0,
          passedCount: 0,
          failedCount: 1,
          reviewPendingCount: 0,
          invalidCount: 0,
          infraFailedCount: 0,
        },
        gradingCoverage: 1,
        passRate: 0,
        avgScore: 60,
        passAtK: 0,
        passPowK: 0,
        p50LatencyMs: 200,
        p95LatencyMs: 200,
        misClarifyRate: null,
        missedClarifyRate: null,
        totalTokens: 100,
        execCostMicrousd: 5,
        retryCostMicrousd: 0,
        judgeCostMicrousd: 5,
        totalCostMicrousd: 10,
        costUnknown: false,
        dimensions: [
          { key: "accuracy", label: "准确性", score: 60, status: "fail", summary: "未达标" },
        ],
        byMethod: [],
        compareSummary: null,
        gateFailures: [{ gate: "G01", count: 1, sampleRefs: [sentinel] }],
        topFailures: [
          {
            itemId,
            caseId: holdoutMember.caseId,
            externalId: `EXT-${sentinel}`,
            method: "run_answer",
            question: `机密考题 ${sentinel}`,
            verdict: "failed",
            score: 60,
            rationale: `判分理由 ${sentinel}`,
            failedGates: ["G01"],
          },
        ],
        manifest: {
          jobId,
          jobName: "Holdout 验收",
          mode: "single",
          targetA: holdoutTargetConfig.targetA,
          targetB: null,
          judgeModel: "gpt-4o",
          bindings: [
            {
              setId,
              setVersion: 1,
              setName: "Holdout 评测集",
              setContentDigest: sha256("set"),
              partition: "test",
              standardId: stdId,
              standardVersion: 1,
              standardName: "Std",
              standardDigest: sha256("std"),
              sampleStrategy: "full",
              sampleCap: null,
              sampleSeed: null,
              explicitCaseIds: [holdoutMember.caseId, sentinel],
              repeatCount: 1,
              metrics: ["pass_rate"],
              plannedCases: 1,
              plannedTrials: 1,
            },
          ],
        },
      }),
      admin.id,
    ],
  );

  // Surface 1: HTTP Job Detail -> 200, holdoutDetailMasked=true, items=[], ZERO HOLDOUT_SENTINEL_955
  const jobDetail = await json<{ job: { holdoutDetailMasked?: boolean }; items: unknown[] }>(
    req(`evalops/jobs/${jobId}`, { method: "GET" }),
  );
  expect(jobDetail.job.holdoutDetailMasked).toBe(true);
  expect(jobDetail.items).toEqual([]);
  expect(JSON.stringify(jobDetail)).not.toContain(sentinel);

  // Surface 2 & 3: HTTP Trial Detail & Compare Pair Detail -> 403 BEFORE touching Agent
  const trialRes = await req(`evalops/jobs/${jobId}/trials/${itemId}`, { method: "GET" });
  expect(trialRes.status).toBe(403);
  const pairRes = await req(`evalops/jobs/${jobId}/pairs/p1`, { method: "GET" });
  expect(pairRes.status).toBe(403);

  // Surface 4: HTTP Report Detail -> 200, holdoutRedacted=true, ZERO HOLDOUT_SENTINEL_955
  const reportDetail = await json<{
    selectedRevision: { snapshot: { holdoutRedacted?: boolean } };
  }>(req(`evalops/reports/${reportId}`, { method: "GET" }));
  expect(reportDetail.selectedRevision.snapshot.holdoutRedacted).toBe(true);
  expect(JSON.stringify(reportDetail)).not.toContain(sentinel);

  // Surface 5: HTTP Report Export (json + md) -> ZERO HOLDOUT_SENTINEL_955
  const jsonExportRes = await req(`evalops/reports/${reportId}/export?format=json`, {
    method: "GET",
  });
  expect(jsonExportRes.status).toBe(200);
  expect(await jsonExportRes.text()).not.toContain(sentinel);
  const mdExportRes = await req(`evalops/reports/${reportId}/export?format=md`, {
    method: "GET",
  });
  expect(mdExportRes.status).toBe(200);
  expect(await mdExportRes.text()).not.toContain(sentinel);

  // Surface 6: ALL Job mutations on Holdout (with schema-valid payloads!) -> MUST return 403 (NOT 422)!
  for (const payload of [
    { action: "retry_failed", jobId },
    { action: "regrade", jobId },
    { action: "prepare_clone", sourceJobId: jobId },
    {
      action: "submit_review",
      jobId,
      itemId,
      overrideVerdict: "passed",
      rationale: "attempt bypass on holdout",
      ratings: {},
    },
  ]) {
    const res = await req("evalops/jobs", { body: payload });
    expect(res.status, `action=${payload.action}: ${await res.clone().text()}`).toBe(403);
  }
});

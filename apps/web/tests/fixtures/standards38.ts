import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import pg from "pg";
import type { CalibrationCase, StandardMethod } from "../../src/contracts/evalops-scoring";
import type { StandardV4 } from "../../src/contracts/evalops-policy";
import { verifyMaterials } from "../../src/server/modules/evalops/sets/materials";

type Sample = Pick<CalibrationCase, "title" | "gold" | "environment">;
const {
  samples: calibrationCases,
  templates: standards,
}: {
  samples: Sample[];
  templates: StandardV4[];
} = JSON.parse(readFileSync(new URL("./evalops-current.json", import.meta.url), "utf8"));
const namespace = "lesson38-playwright";
const groups: [StandardMethod, number, number][] = [
  ["route_intent", 2, 4],
  ["search_memory", 3, 2],
  ["run_search", 0, 2],
  ["run_answer", 2, 4],
];
type Identity = { tenantId: string; workspaceId: string; actor: string; author: string };

// Same canonical JSON digest as sets/import-validation, without importing server-only into Playwright.
function digest(value: unknown) {
  const serialized = JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(serialized).digest("hex");
}

function register(file: string, identity: Identity, corpus?: string) {
  if (existsSync(file)) {
    if (!lstatSync(file).isFile()) throw Error("A regular test material file is required");
    const current = readFileSync(file, "utf8").trim();
    if (current && JSON.parse(current)?.fixture !== namespace)
      throw Error("Use a separate empty materials file for lesson 38");
  }
  const refs = new Set<string>();
  for (const { environment: e } of calibrationCases) {
    for (const ref of e.fixture_refs as string[]) refs.add(ref);
    if (typeof e.scope_ref === "string") refs.add(e.scope_ref);
  }
  const materials = Array.from(refs, (ref) => ({
    ref,
    text: corpus && ref === "memory-corpus.v1" ? corpus : "教学合成材料 " + ref,
    testOnly: false,
  }));
  for (const [method, validation, test] of groups)
    for (let i = 0; i < validation + test; i++) {
      const ref = method + "-" + i;
      materials.push({ ref, text: "教学签认依据 " + ref, testOnly: i >= validation });
    }
  const { tenantId, workspaceId, actor } = identity;
  writeFileSync(
    file,
    JSON.stringify({
      fixture: namespace,
      tenantId,
      workspaceId,
      readers: [actor],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      materials,
      roster: [{ actor, methods: groups.map(([method]) => method), revision: namespace }],
    }),
    { mode: 0o600 },
  );
}

async function member(
  db: pg.Client,
  identity: Identity,
  setId: string,
  c: Sample,
  index: number,
  partition: "validation" | "test",
) {
  const { tenantId, workspaceId, actor } = identity;
  const { environment } = c;
  const gold = c.gold;
  const method = gold.method;
  const external_id = method + "-" + index;
  const case_id = randomUUID(),
    membership_id = randomUUID(),
    gold_id = randomUUID(),
    submission = randomUUID(),
    confirmed_review_id = randomUUID();
  const visible_input = { question: `门店 ${index + 1} · ${c.title}`, history: [] };
  const features = {
    scene: "lookup",
    domain: "order",
    difficulty: "L1",
    memory_dependency: "none",
    environment: ["normal"],
    risk: [],
  };
  const provenance = { material_refs: [external_id], authoring_ref: external_id };
  const origin = "第 38 课合成样例";
  const source = {
    external_id,
    source_revision: 1,
    source_kind: "manual",
    family_id: external_id,
    origin,
    visible_input,
    features,
    provenance,
  };
  const source_ref = {
    kind: source.source_kind,
    namespace,
    external_id,
    source_revision: 1,
    digest: digest(source),
  };
  const payload = {
    tenant_id: tenantId,
    workspace_id: workspaceId,
    dataset_id: "pool:" + tenantId + ":" + workspaceId,
    case_id,
    case_version: 1,
    schema_version: 3,
    dictionary_version: 2,
    state: "candidate",
    source_ref,
    visible_input,
    question: visible_input.question,
    features,
    family_id: external_id,
    origin,
    provenance,
    missing: {},
    gold: null,
    created_by: actor,
    created_at: new Date().toISOString(),
  };
  const evidenceRefs = [external_id, ...(environment.fixture_refs as string[])];
  if (typeof environment.scope_ref === "string") evidenceRefs.push(environment.scope_ref);
  const attachments = verifyMaterials(identity, actor, evidenceRefs);
  const snapshot = { case_id, case_version: 1, labels: {}, visible_input, environment, script: [] };
  const material = digest({
    ...snapshot,
    membership_id,
    invocation: { method, version: 1 },
    attachments,
  });
  const basis = digest({ payload: gold, evidenceRefs, attachments, material });
  const scope = [tenantId, workspaceId, setId];
  const answer_type =
    (gold.expected.output as Record<string, unknown> | undefined)?.answer_type ?? null;
  const stratum = answer_type ?? method;
  await db.query(
    `INSERT INTO web.evalops_case
    (tenant_id,workspace_id,case_id,case_version,source_kind,namespace,external_id,source_revision,source_digest,created_at,payload)
    VALUES($1,$2,$3,1,'manual',$4,$5,1,$6,$7,$8)`,
    [
      tenantId,
      workspaceId,
      case_id,
      namespace,
      external_id,
      source_ref.digest,
      payload.created_at,
      payload,
    ],
  );
  await db.query(
    `INSERT INTO web.evalops_set_member
    (tenant_id,workspace_id,set_id,membership_id,case_id,case_version,added_by,added_in_version,updated_by,
     family_id,family_status,partition,exposure,stratum,answer_type,visible_input,environment,material_digest)
    VALUES($1,$2,$3,$4,$5,1,$6,1,$6,$7,'verified',$8,'clear',$9,$10,$11,$12,$13)`,
    [
      ...scope,
      membership_id,
      case_id,
      actor,
      external_id,
      partition,
      stratum,
      answer_type,
      visible_input,
      environment,
      material,
    ],
  );
  await db.query(
    `INSERT INTO web.evalops_gold_standard
    (tenant_id,workspace_id,set_id,gold_id,membership_id,created_in_version,created_by,updated_by)
    VALUES($1,$2,$3,$4,$5,1,$6,$6)`,
    [...scope, gold_id, membership_id, actor],
  );
  const args = [...scope, gold_id, actor, material];
  const review = `INSERT INTO web.evalops_gold_review
    (tenant_id,workspace_id,set_id,gold_id,actor_id,material_digest,version,review_round,action,review_id,`;
  await db.query(review + `independent_answer) VALUES($1,$2,$3,$4,$5,$6,1,1,'submit',$7,$8)`, [
    ...args,
    submission,
    { answer: c.title },
  ]);
  await db.query(
    `INSERT INTO web.evalops_gold_revision
    (tenant_id,workspace_id,set_id,gold_id,created_by,material_digest,expectation_revision,created_in_version,review_round,method,
      method_version,expected_schema_version,expected,material_snapshot,evidence_refs,provenance,basis_digest,change_reason)
    VALUES($1,$2,$3,$4,$5,$6,1,1,1,$7,1,4,$8,$9,$10,$11,$12,'首次签认')`,
    [
      ...args,
      method,
      gold.expected,
      snapshot,
      JSON.stringify(evidenceRefs),
      { submission_id: submission, attachments },
      basis,
    ],
  );
  await db.query(
    review +
      `submission_id,expectation_revision,basis_digest,confidence,specialty,roster_revision,justification)
    VALUES($1,$2,$3,$4,$5,$6,1,1,'confirm',$7,$8,1,$9,'Gold',$10,$11,'已复核合成题')`,
    [...args, confirmed_review_id, submission, basis, method, namespace],
  );
  await db.query(
    `UPDATE web.evalops_gold_standard SET review_status='confirmed',current_revision=1,confirmed_review_id=$2 WHERE gold_id=$1`,
    [gold_id, confirmed_review_id],
  );
}

async function freeze(
  db: pg.Client,
  identity: Identity,
  method: StandardMethod,
  validation: number,
  test: number,
) {
  const { tenantId, workspaceId, actor, author } = identity;
  const args = [tenantId, workspaceId, namespace, method];
  const existing = await db.query(
    `SELECT set_id FROM web.evalops_set WHERE tenant_id=$1 AND workspace_id=$2
    AND import_namespace=$3 AND set_key=$4 AND status='frozen'`,
    args,
  );
  if (existing.rowCount) return existing.rows[0].set_id as string;
  const d = standards.find((x) => x.applicable_methods.includes(method))!,
    target = validation + test;
  const strata =
    method === "run_answer" && target === 1
      ? [{ label: "plain", answer_type: "plain", target }]
      : method === "run_answer"
        ? [
            { label: "plain", answer_type: "plain", target: 2 },
            { label: "evidence", answer_type: "evidence", target: 4 },
          ]
        : [{ label: method, target }];
  const {
    rows: [head],
  } = await db.query(
    `INSERT INTO web.evalops_set
    (tenant_id,workspace_id,import_namespace,set_key,name,description,purposes,sampling_goal,invocation,plan,created_by,updated_by,status)
    VALUES($1,$2,$3,$4,$5,$6,'{benchmark}','capability',$7,$8,$9,$9,'frozen') RETURNING *`,
    [
      ...args,
      "第 38 课 · " + d.name,
      d.description,
      { method, version: 1 },
      { target, validation, test, strata },
      actor,
    ],
  );
  const id: string = head.set_id;
  const samples = calibrationCases.filter((c) => c.gold.method === method);
  for (let i = 0; i < target; i++)
    await member(
      db,
      identity,
      id,
      samples[i % samples.length],
      i,
      i < validation ? "validation" : "test",
    );
  const { rows } = await db.query(
    `SELECT m.*, c.source_kind,c.payload,c.external_id,g.gold_id,g.current_revision,
    g.review_round,g.review_status,g.confirmed_review_id,r.confidence,r.basis_digest
    FROM web.evalops_set_member m
    JOIN web.evalops_case c USING(tenant_id,workspace_id,case_id,case_version)
    JOIN web.evalops_gold_standard g USING(tenant_id,workspace_id,set_id,membership_id)
    JOIN web.evalops_gold_review r ON r.review_id=g.confirmed_review_id
    WHERE m.set_id=$1 ORDER BY c.external_id`,
    [id],
  );
  const companion = { head: { ...head, author }, rows };
  const manifest = {
    schema_version: 1,
    tenant_id: tenantId,
    workspace_id: workspaceId,
    set_id: id,
    version: 1,
    revision: 1,
    status: "frozen",
    name: head.name,
    description: d.description,
    purposes: head.purposes,
    sampling_goal: head.sampling_goal,
    tags: head.tags,
    created_by: actor,
    created_at: head.created_at,
    members: rows.map(({ case_id, case_version, partition, added_by, added_at }) => ({
      case_id,
      case_version,
      partition,
      added_by,
      added_at,
    })),
  };
  await db.query(
    `INSERT INTO web.evalops_set_release
    (tenant_id,workspace_id,set_id,version,revision,manifest,companion,content_digest,published_by)
    VALUES($1,$2,$3,1,1,$4,$5,$6,$7)`,
    [tenantId, workspaceId, id, manifest, companion, digest({ manifest, companion }), actor],
  );
  await db.query(
    `INSERT INTO web.evalops_set_release_member
    (tenant_id,workspace_id,set_id,version,case_id,case_version,membership_id,partition,gold_id,expectation_revision,review_id,basis_digest)
    SELECT m.tenant_id,m.workspace_id,m.set_id,1,m.case_id,m.case_version,m.membership_id,m.partition,g.gold_id,g.current_revision,
      g.confirmed_review_id,r.basis_digest FROM web.evalops_set_member m
    JOIN web.evalops_gold_standard g USING(tenant_id,workspace_id,set_id,membership_id)
    JOIN web.evalops_gold_review r ON r.review_id=g.confirmed_review_id WHERE m.set_id=$1`,
    [id],
  );
  return id;
}

export async function seedStandardsSets(live?: {
  memoryCorpus: string;
}): Promise<Record<StandardMethod, string>> {
  const dsn = process.env.WEB_TEST_MIGRATION_DATABASE_URL,
    app = process.env.WEB_TEST_DATABASE_URL;
  const file = process.env.COMPASS_EVALOPS_MATERIALS;
  if (!file || !isAbsolute(file))
    throw Error("A dedicated absolute COMPASS_EVALOPS_MATERIALS test path is required");
  const dbUrl = new URL(dsn ?? "file:///");
  const runtime = new URL(app ?? "file:///");
  if (
    !/^postgres(ql)?:$/.test(dbUrl.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(dbUrl.hostname) ||
    dbUrl.host !== runtime.host ||
    dbUrl.pathname !== runtime.pathname ||
    !/^\/compass_web_test_[a-z0-9_]+$/.test(dbUrl.pathname) ||
    ["host", "hostaddr", "dbname", "database", "port"].some((k) => dbUrl.searchParams.has(k))
  )
    throw Error("A dedicated local Web test database is required");
  const db = new pg.Client({ connectionString: dsn });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL ROLE compass_web_owner");
    const {
      rows: [identity],
    } = await db.query<Identity>(
      `SELECT t.id AS "tenantId",w.id AS "workspaceId",u.id AS actor,u.display_name AS author
      FROM web.tenant t JOIN web.workspace w ON w.tenant_id=t.id CROSS JOIN web.app_user u
      WHERE t.slug='yuanshan' AND w.slug='zongbu' AND u.login_name='teaching.platform' AND current_database()=$1`,
      [dbUrl.pathname.slice(1)],
    );
    if (!identity) throw Error("Missing teaching test identity or mismatched test database");
    if (live && !dbUrl.pathname.endsWith("_evalops_live"))
      throw Error("Live fixtures require a separate _evalops_live database");
    register(file, identity, live?.memoryCorpus);
    const sets = {} as Record<StandardMethod, string>;
    for (const [method, validation, test] of groups)
      sets[method] = await freeze(db, identity, method, live ? 1 : validation, live ? 0 : test);
    await db.query("COMMIT");
    return sets;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    await db.end();
  }
}

// Owner-only replacement of the four local Compass curriculum datasets.
// Run a rollback rehearsal on the restored web/main first. Never invoked by migrations or app startup.
import "./evalops-loader.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cli, connectionUrl, inspectVersion, withMigrationLock, hash } from "./db-common.mjs";

const { methodOutputSchema } = await import("../src/contracts/evalops-method-schema.ts");
const { requirements, validDefinition } = await import("../src/contracts/evalops-policy.ts");
const { commandSchema: setSchema, executeCommand: changeSet } =
  await import("../src/server/modules/evalops/sets/commands.ts");
const { digest, validateGold } =
  await import("../src/server/modules/evalops/sets/import-validation.ts");
const { writeGold } = await import("../src/server/modules/evalops/sets/gold.ts");
const { heads, allMembers, basis, snapshots, requiresSpecialist } =
  await import("../src/server/modules/evalops/sets/state.ts");
const { readMaterials, readRuntimeMaterials } =
  await import("../src/server/modules/evalops/sets/materials.ts");
const { commandSchema: standardSchema, executeCommand: changeStandard } =
  await import("../src/server/modules/evalops/standards/commands.ts");
const { publicationDigests } =
  await import("../src/server/modules/evalops/standards/dependencies.ts");
const { resolve, options } = await import("../src/server/modules/evalops/standards/resolve.ts");
const { auditEvalOps } = await import("../src/server/modules/evalops/store.ts");

const curriculum = {
  E01: ["JEV 意图分流", "route_intent", 93, 60, "rule"],
  E02: ["Memory Search", "search_memory", 33, 20, "rule"],
  E03: ["Agentic Search", "run_search", 21, 12, "llm_judge"],
  E04: ["端到端回答", "run_answer", 33, 20, "llm_judge"],
};

// Explicit dependency order. Neither source cases nor the audit ledger may be deleted.
const tables = [
  "report_revision",
  "report",
  "judgment",
  "job_item",
  "job_binding",
  "job",
  "set_default",
  "set_release_member",
  "set_release",
  "set_change",
  "family_usage",
  "gold_review",
  "gold_revision",
  "gold_standard",
  "gold_proposal",
  "set_member",
  "set",
  "standard_version",
];
const where = "tenant_id=$1 AND workspace_id=$2";
const json = async (file) => JSON.parse(await readFile(file, "utf8"));

async function inspectSource(db, key, course) {
  // Block writers during the maintenance window. Readers continue to see the previous releases.
  const locked = [...tables, "case", "experiment", "import_batch"].map(
    (name) => "web.evalops_" + name,
  );
  await db.query("LOCK TABLE " + locked.join(",") + " IN SHARE ROW EXCLUSIVE MODE");
  const rows = async (sql) => (await db.query(sql, key)).rows;
  const old = await rows(
    `SELECT set_id,name,created_by,import_namespace,set_key FROM web.evalops_set WHERE ${where}`,
  );
  assert.equal(old.length, 9, "Expected the approved inventory of nine legacy sets");
  assert(
    course.sets.every((s) =>
      old.some(
        (r) =>
          r.set_key === s.key &&
          r.name === s.name &&
          r.import_namespace === course.sourceNamespace &&
          r.created_by === course.actor,
      ),
    ),
    "Source workspace or owner mismatch",
  );
  const actor = await db.query(
    `SELECT id FROM web.app_user WHERE id=$1 AND status='active' AND is_platform_admin FOR SHARE`,
    [course.actor],
  );
  assert.equal(actor.rowCount, 1, "The local course owner must still be an active administrator");
  const jobs = await rows(`SELECT status FROM web.evalops_job WHERE ${where}`);
  assert(
    jobs.every((j) => ["completed", "cancelled", "partial_failed"].includes(j.status)),
    "Resolve active jobs and pending reviews first",
  );
  assert.equal(
    (await rows(`SELECT 1 FROM web.evalops_experiment WHERE ${where}`)).length,
    0,
    "Existing experiments found",
  );
  const inventory = {};
  for (const name of [...tables, "case", "import_batch"]) {
    const entries = await rows(
      `SELECT to_jsonb(t)::text entry FROM web.evalops_${name} t WHERE ${where} ORDER BY to_jsonb(t)::text COLLATE "C"`,
    );
    inventory[name] = { count: entries.length, digest: digest(entries) };
  }
  assert.equal(inventory.standard_version.count, 8, "Unexpected pre-existing standards");
  const sourceDigest = digest(inventory);
  assert.equal(sourceDigest, course.sourceDigest, "Source inventory has changed since the backup");
  const sources = await db.query(
    `SELECT external_id,case_id,source_digest,source_revision,payload FROM web.evalops_case WHERE ${where}
    AND namespace=$3 AND source_kind='synthetic'`,
    [...key, course.sourceNamespace],
  );
  const byId = new Map(sources.rows.map((row) => [row.external_id, row]));
  const families = new Map();
  const covered = new Set();
  for (const set of course.sets) {
    for (const m of set.members) {
      const row = byId.get(m.id);
      assert(
        row &&
          row.source_digest === m.source_digest &&
          row.source_revision === m.source_revision &&
          row.payload.family_id === m.family_id &&
          digest(m.visible_input) === digest(row.payload.visible_input),
        "Candidate identifier, revision, family or question has changed",
      );
      assert(
        !families.has(m.family_id) || families.get(m.family_id) === m.partition,
        "Split family",
      );
      families.set(m.family_id, m.partition);
      covered.add(m.id);
    }
  }
  assert.equal(covered.size, 272, "Candidate coverage mismatch");
  const prior = await rows(
    `SELECT DISTINCT family_id,purpose FROM web.evalops_family_usage WHERE ${where} AND purpose IN ('exposed','tuning')`,
  );
  for (const { family_id } of prior)
    assert(families.get(family_id) !== "test", "Holdout family was previously exposed");
  return {
    byId,
    tuned: new Set(prior.filter((p) => p.purpose === "tuning").map((p) => p.family_id)),
    sourceDigest,
  };
}

async function clear(db, key) {
  // Break the three circular references before deleting children. All constraints stay enabled.
  await db.query(`UPDATE web.evalops_job SET cloned_from_report_id=NULL WHERE ${where}`, key);
  await db.query(`UPDATE web.evalops_job_item SET active_judgment_id=NULL WHERE ${where}`, key);
  await db.query(
    `UPDATE web.evalops_gold_standard SET confirmed_review_id=NULL, current_revision=NULL,review_status='pending' WHERE ${where}`,
    key,
  );
  for (const table of tables)
    await db.query(`DELETE FROM web.evalops_${table} WHERE ${where}`, key);
}

function validateCourse(course) {
  assert.equal(course.schema, 4);
  assert.equal(course.sourceNamespace, "compass-lesson37");
  assert.deepEqual(
    course.sets.map((s) => s.key),
    Object.keys(curriculum),
  );
  for (const s of course.sets) {
    const [name, method, validation, test, mode] = curriculum[s.key];
    assert.equal(s.name, name);
    assert.equal(s.method, method);
    assert(
      validDefinition(s.definition) &&
        s.definition.schema_version === 4 &&
        s.definition.name === name,
      "Invalid v4 standard",
    );
    assert.deepEqual(s.definition.applicable_methods, [method]);
    assert.equal(requirements(s.definition, method).mode, mode);
    assert.deepEqual(s.outputSchema, methodOutputSchema(method));
    assert.equal(s.members.length, validation + test);
    assert.equal(
      s.members.filter((m) => m.partition === "validation" && m.exposure === "exposed").length,
      validation,
    );
    assert.equal(
      s.members.filter((m) => m.partition === "test" && m.exposure === "clear").length,
      test,
    );
    for (const m of s.members) {
      const { payload, reason } = m.gold;
      assert(
        reason?.trim() &&
          reason.trim() !== "preview" &&
          payload.method === method &&
          payload.method_version === 1 &&
          payload.expected_schema_version === 4 &&
          validateGold(payload),
        "Missing or invalid v4 reference",
      );
      assert.deepEqual(Object.keys(payload.expected), ["output"]);
      const expected = payload.expected.output;
      // The same method-specific content check as the native calculator. Only a v4 envelope is persisted.
      assert(
        validateGold({ method, method_version: 1, expected_schema_version: 1, expected }),
        "Invalid built-in output for " + m.id,
      );
      assert.equal(expected.answer_type ?? null, m.answer_type);
      assert.equal(expected.pair_id ?? null, m.pair_id);
      if (method === "route_intent")
        assert(
          expected.required_turn_ids.every((id) =>
            m.visible_input.history.some((h) => h.turn_id === id),
          ),
        );
      const evidence = new Set(m.gold.evidenceRefs);
      for (const f of expected.facts ?? [])
        assert(
          evidence.has(f.verification_ref) && evidence.has(f.as_of_ref),
          "Missing fact evidence",
        );
      for (const f of expected.required_facts ?? [])
        assert(
          f.source_refs.every((ref) => evidence.has(ref) && expected.allowed_sources.includes(ref)),
          "Missing search evidence",
        );
    }
  }
}

function validateMemory(ctx, m, expected) {
  const records = readMaterials(ctx.scope, ctx.actor, m.environment.fixture_refs).flatMap(
    ({ text }) => JSON.parse(text).records,
  );
  assert(
    records.length &&
      records.every((r) => r.item_id && r.memory_type && r.content && Number.isInteger(r.version)),
    "Each memory fixture needs records with item_id, memory_type, content and a version",
  );
  const k = (x) => x.item_id + "@" + x.version;
  const byKey = new Map(records.map((r) => [k(r), r]));
  assert.equal(records.length, byKey.size);
  for (const r of records.filter((record) => record.status === "superseded")) {
    // Historical searches use validity windows even when the current status is superseded.
    const next = byKey.get(r.superseded_by_item_id + "@" + r.superseded_by_version);
    const cutoff = Date.parse(r.invalidated_at ?? r.valid_to);
    assert(
      next &&
        Date.parse(r.valid_from) < cutoff &&
        cutoff === Date.parse(next.valid_from) &&
        cutoff <= Date.parse(m.environment.as_of),
      "Replaced memory needs an explicit boundary matching its successor",
    );
  }
  const { relevant, forbidden, distractors, rank_before } = expected;
  const targets = [...relevant, ...forbidden, ...distractors].map(k);
  assert.equal(targets.length, records.length);
  assert.equal(new Set(targets).size, targets.length);
  assert(
    targets.every((x) => byKey.has(x)),
    "Missing memory fixture",
  );
  assert(
    forbidden.every(
      (r) => !r.forbidden_content_ref || r.forbidden_content_ref === byKey.get(k(r)).content_ref,
    ),
  );
  assert(
    rank_before.every(({ higher, lower }) =>
      [higher, lower].every((r) => relevant.some((x) => k(x) === k(r))),
    ),
  );
}

async function install(ctx, key, source, s) {
  const { db, actor } = ctx;
  const standard = (command) =>
    changeStandard(ctx, standardSchema.parse({ requestId: randomUUID(), ...command }));
  const set = (command) => changeSet(ctx, setSchema.parse({ requestId: randomUUID(), ...command }));
  const draft = await standard({ action: "create", definition: s.definition });
  const { standardId, version: standardVersion } = await standard({
    action: "publish",
    standardId: draft.standardId,
    version: draft.version,
    expectedRevision: draft.revision,
  });
  const created = await set({
    action: "create",
    method: s.method,
    profile: s.method,
    outputSchema: s.outputSchema,
    caseIds: s.members.map((m) => source.byId.get(m.id).case_id),
    meta: { name: s.name, description: s.description, purposes: ["regression", "benchmark"] },
  });
  const strata = Object.entries(Object.groupBy(s.members, (m) => m.stratum)).map(
    ([label, items]) => ({
      label,
      target: items.length,
      ...(items[0].answer_type ? { answer_type: items[0].answer_type } : {}),
    }),
  );
  const validation = curriculum[s.key][2];
  const ratio = Math.round((100 * validation) / s.members.length);
  const plan = {
    fixed_partitions: true,
    strata,
    min_cases: s.members.length,
    validation_ratio: ratio,
    test_ratio: 100 - ratio,
  };
  await db.query(
    `UPDATE web.evalops_set SET plan=$4,import_namespace='compass-course-v4',set_key=$5,sampling_goal='capability'
     WHERE ${where} AND set_id=$3`,
    [...key, created.setId, plan, s.key],
  );
  const [h] = await heads(ctx, created.setId);
  const byId = new Map(s.members.map((m) => [m.id, m]));
  const members = await allMembers(ctx, h);
  assert.equal(members.length, s.members.length);
  let specialist = 0;
  for (const m of members) {
    const input = byId.get(m.external_id);
    const {
      environment,
      script,
      labels,
      exposure,
      partition,
      stratum,
      answer_type,
      pair_id,
      gold,
    } = input;
    Object.assign(m, {
      environment,
      script,
      labels,
      exposure,
      partition,
      stratum,
      answer_type,
      pair_id,
    });
    if (s.method === "search_memory") validateMemory(ctx, m, gold.payload.expected.output);
    if (s.method === "run_search" || s.method === "run_answer") {
      const excerpts = readRuntimeMaterials(ctx.scope, ctx.actor, environment, partition);
      assert(excerpts.length > 0, "Missing authorized course materials for " + input.id);
      if (s.method === "run_search") {
        const expected = gold.payload.expected.output;
        const refs = new Set(excerpts.map((row) => row.ref));
        assert(excerpts.every((row) => expected.allowed_sources.includes(row.ref)));
        for (const fact of expected.required_facts) {
          const matches = (ref) => refs.has(ref);
          assert(
            fact.match === "any_of"
              ? fact.source_refs.some(matches)
              : fact.source_refs.every(matches),
            "Missing runtime source for " + input.id,
          );
        }
      }
    }
    m.material_digest = basis(ctx, m, h);
    await db.query(
      `UPDATE web.evalops_set_member SET
      environment=$4,script=$5,labels=$6,exposure=$7,partition=$8,stratum=$9,answer_type=$10,pair_id=$11,
      material_digest=$12,annotation_status='annotated',annotated_by=$13,annotated_at=now(),note='课程 AI 批量核验'
      WHERE ${where} AND membership_id=$3`,
      [
        ...key,
        m.membership_id,
        environment,
        JSON.stringify(script),
        labels,
        exposure,
        partition,
        stratum,
        answer_type,
        pair_id,
        m.material_digest,
        actor,
      ],
    );
    if (requiresSpecialist(h, m)) specialist++;
    const reason = "课程 AI 自动生成并校验 · " + gold.reason.trim();
    const command = setSchema.parse({
      action: "confirm",
      requestId: randomUUID(),
      memberId: m.membership_id,
      goldRevision: 0,
      draft: { ...gold, reason },
    });
    await writeGold(ctx, h, m, command);
    if (exposure === "exposed") {
      const purposes = source.tuned.has(m.family_id) ? ["exposed", "tuning"] : ["exposed"];
      for (const purpose of purposes)
        await db.query(
          `INSERT INTO web.evalops_family_usage(tenant_id,workspace_id,set_id,membership_id,family_id,purpose)
        VALUES($1,$2,$3,$4,$5,$6)`,
          [...key, h.set_id, m.membership_id, m.family_id, purpose],
        );
    }
  }
  await auditEvalOps(db, ctx.scope, actor, "course.ai_confirm", h.set_id, {
    automatic: true,
    count: members.length,
    specialist,
    referenceDigest: digest(s.members),
  });
  const release = {
    setId: h.set_id,
    version: h.version,
    expectedRevision: h.revision,
    standardId,
    standardVersion,
  };
  const preflight = await set({ action: "preflight", ...release });
  assert.deepEqual(preflight.blockers, []);
  await set({ action: "publish", ...release, digest: preflight.digest });
  const frozen = await snapshots(ctx, h, h.version);
  assert.equal(frozen.standard?.standardId, standardId);
  assert.equal(frozen.standard?.version, standardVersion);
  for (const partition of ["validation", "test"]) {
    const { binding } = await resolve(ctx, {
      standardId,
      version: standardVersion,
      setId: h.set_id,
      setVersion: h.version,
      partition,
    });
    assert.deepEqual(binding.blockers, []);
    assert.equal(binding.count, s.members.filter((m) => m.partition === partition).length);
  }
  return {
    name: s.name,
    method: s.method,
    validation,
    test: members.length - validation,
    specialist,
  };
}

// Load the existing course roster for this import process only. The material
// register mounted by the application is never edited or granted new rights.
async function run(db, args, dbName, course, materials, roster) {
  const { tenantId, workspaceId, actor } = course;
  const key = [tenantId, workspaceId];
  const ctx = { db, actor, scope: { tenantId, workspaceId }, available: new Map() };
  assert.equal(await inspectVersion(db), "0020_evalops_experiment", "Expected web/main 0020");
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      "evalops:import:" + key.join(":"),
    ]);
    const source = await inspectSource(db, key, course);
    const dependencies = course.sets.map((s) => publicationDigests(s.definition));
    const fingerprint = digest({ course, materials, roster, dependencies, dbName });
    if (args.apply) {
      assert.equal(args.apply, fingerprint, "Stale plan or wrong target");
      const backup = await readFile(args.backup);
      assert(
        backup.subarray(0, 5).toString() === "PGDMP" && hash(backup) === course.backupDigest,
        "Unexpected backup",
      );
    }
    await clear(db, key);
    const results = [];
    for (const s of course.sets) results.push(await install(ctx, key, source, s));
    const result = await options(ctx);
    assert.equal(result.sets.length, 4);
    assert.equal(result.standards.length, 4);
    assert.equal(result.unavailable, 0);
    await auditEvalOps(db, ctx.scope, actor, "course.replace", null, {
      fingerprint,
      sourceDigest: course.sourceDigest,
      backupDigest: course.backupDigest,
      automated: true,
      standards: 4,
      sets: 4,
      entries: 292,
    });
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await db.query(args.apply ? "COMMIT" : "ROLLBACK");
    console.log(
      JSON.stringify({ dbName, applied: Boolean(args.apply), fingerprint, results }, null, 2),
    );
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

cli(async () => {
  const file = { type: "string" };
  const { values: args } = parseArgs({
    options: {
      bundle: file,
      materials: file,
      roster: file,
      "dry-run": { type: "boolean" },
      apply: file,
      backup: file,
      "test-database": file,
    },
  });
  assert(
    (args["dry-run"] && !args.apply) || (!args["dry-run"] && args.apply && args.backup),
    "Use --dry-run or --apply DIGEST --backup FILE",
  );
  assert(
    args.bundle && args.materials && args.roster,
    "Provide --bundle, --materials and --roster",
  );
  const url = new URL(connectionUrl("WEB_MIGRATION_DATABASE_URL"));
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.search,
    "Only a local teaching database is allowed",
  );
  if (args["test-database"]) {
    assert(/^compass_web_test_[a-z0-9_]+$/.test(args["test-database"]));
    url.pathname = "/" + args["test-database"];
  }
  const [course, materials, authority] = await Promise.all(
    [args.bundle, args.materials, args.roster].map(json),
  );
  validateCourse(course);
  for (const register of [authority, materials]) {
    assert(
      register.tenantId === course.tenantId &&
        register.workspaceId === course.workspaceId &&
        register.readers.includes(course.actor),
    );
    assert(Date.parse(register.expiresAt) > Date.now(), "Expired material scope");
  }
  const roster = authority.roster.filter((entry) => entry.actor === course.actor);
  assert.equal(roster.length, 1, "Existing course roster entry required");
  const dir = await mkdtemp(join(tmpdir(), "evalops-course-"));
  try {
    const register = join(dir, "register.json");
    await writeFile(register, JSON.stringify({ ...materials, roster }), {
      mode: 0o600,
      flag: "wx",
    });
    process.env.COMPASS_EVALOPS_MATERIALS = register;
    await withMigrationLock(
      (db) => run(db, args, url.pathname.slice(1), course, materials, roster),
      url.toString(),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

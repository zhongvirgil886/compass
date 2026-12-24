// Offline, owner-only representation upgrade for an existing local web/main at 0018.
// Check the plan on a restored backup before applying the same digest to the source.
import "./evalops-loader.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { cli, connectionUrl, inspectVersion, withMigrationLock } from "./db-common.mjs";

const { currentGold, digest } =
  await import("../src/server/modules/evalops/sets/import-validation.ts");
const policy = await import("../src/contracts/evalops-policy.ts");
const { publicationDigests, verifyPublication } =
  await import("../src/server/modules/evalops/standards/dependencies.ts");

function convert(row, scopes) {
  const source = row.definition;
  assert(policy.validDefinition(source), "Invalid source definition");
  let target;
  switch (source.schema_version) {
    case 1:
      target = policy.copyLegacyStandard(source);
      break;
    case 2: {
      const methods = scopes[row.standard_id];
      assert(
        Array.isArray(methods) && methods.length,
        "Explicit methods required for an unscoped standard",
      );
      target = policy.scopeStandard(source, methods);
      break;
    }
    case 3:
      target = policy.upgradeStandard(source);
      break;
    case 4:
      return source;
    default:
      throw Error("Unknown source definition");
  }
  target.change_note = source.change_note;
  target.semver = source.semver;
  assert.equal(target.scoring.pass_score, source.scoring.pass_score);
  if (source.scoring.kind === "rubric") {
    const anchors = (s) =>
      s.criteria.map(({ id, name, levels, weight }) => ({ id, name, levels, weight }));
    assert.deepEqual(anchors(target.scoring), anchors(source.scoring));
  }
  assert.equal(policy.definitionError(target), null);
  assert.equal(policy.calibrate(target).errors.length, 0, "Calibration failed");
  return target;
}

async function plan(db, scopes) {
  const goals = [],
    proposals = [],
    standards = [],
    sets = [];
  const setRows = await db.query(
    "SELECT tenant_id,workspace_id,set_id,plan FROM web.evalops_set ORDER BY set_id",
  );
  for (const row of setRows.rows) {
    const source = row.plan && typeof row.plan === "object" ? row.plan : {};
    const validation = Number(source.validation_ratio);
    const test = Number(source.test_ratio);
    if (
      Number.isInteger(validation) &&
      Number.isInteger(test) &&
      validation > 0 &&
      test > 0 &&
      validation + test === 100 &&
      Number.isInteger(Number(source.min_cases)) &&
      Number(source.min_cases) > 0
    )
      continue;
    const oldValidation = Number(source.validation);
    const oldTest = Number(source.test);
    const next =
      oldValidation > 0 && oldTest > 0
        ? {
            min_cases: Math.max(1, Number(source.target) || oldValidation + oldTest),
            validation_ratio: Math.round((oldValidation / (oldValidation + oldTest)) * 100),
            test_ratio: Math.round((oldTest / (oldValidation + oldTest)) * 100),
          }
        : { min_cases: 10, validation_ratio: 20, test_ratio: 80 };
    sets.push({ tenantId: row.tenant_id, workspaceId: row.workspace_id, setId: row.set_id, next });
  }
  const gold = await db.query(
    "SELECT * FROM web.evalops_gold_revision ORDER BY gold_id,expectation_revision",
  );
  for (const r of gold.rows) {
    const { method, method_version, expected_schema_version, expected } = r;
    const source = { method, method_version, expected_schema_version, expected };
    const current = currentGold(source);
    const signed = {
      ...source,
      expected_schema_version: r.provenance.source_schema_version ?? expected_schema_version,
    };
    assert.equal(
      digest({
        payload: signed,
        evidenceRefs: r.evidence_refs,
        attachments: r.provenance.attachments,
        material: r.material_digest,
      }),
      r.basis_digest,
      "Gold signature mismatch",
    );
    if (expected_schema_version === 3) continue;
    assert(!Object.hasOwn(r.provenance, "source_schema_version"));
    assert.deepEqual(current.expected, expected);
    goals.push([r.gold_id, r.expectation_revision, r.basis_digest]);
  }
  for (const { proposal_id, payload } of (
    await db.query("SELECT proposal_id,payload FROM web.evalops_gold_proposal ORDER BY proposal_id")
  ).rows) {
    const current = currentGold(payload);
    if (payload.expected_schema_version !== 3)
      proposals.push([proposal_id, digest(payload), digest(current)]);
  }
  const { rows } = await db.query(
    "SELECT * FROM web.evalops_standard_version ORDER BY tenant_id,workspace_id,standard_id,version",
  );
  for (const r of rows) {
    const {
      tenant_id: tenantId,
      workspace_id: workspaceId,
      standard_id: standardId,
      version,
      status,
      definition,
    } = r;
    const target = convert(r, scopes);
    let sourcePublicationDigest = null;
    if (status === "published") {
      await verifyPublication(
        { db, scope: { tenantId, workspaceId } },
        { standardId, version, status, definition },
        "upgrade",
      );
      if (definition.schema_version !== 4) {
        const audit = await db.query(
          `SELECT safe_summary FROM web.audit_event WHERE tenant_id=$1 AND workspace_id=$2 AND target_id=$3 AND target_type='evalops'
          AND action='evalops.standards.publish' AND outcome='success' AND safe_summary->>'version'=$4`,
          [tenantId, workspaceId, standardId, String(version)],
        );
        assert.equal(audit.rowCount, 1);
        sourcePublicationDigest = digest(audit.rows[0].safe_summary);
      }
    }
    if (definition.schema_version === 4) continue;
    const audit = {
      version,
      revision: r.revision,
      sourceSchema: definition.schema_version,
      sourceDigest: digest(definition),
      sourcePublicationDigest,
      ...publicationDigests(target),
    };
    standards.push({ tenantId, workspaceId, standardId, version, status, audit, target });
  }
  return { goals, proposals, standards, sets };
}

async function apply(db, batch) {
  for (const item of batch.sets) {
    const updated = await db.query(
      `UPDATE web.evalops_set SET plan=$4
       WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 RETURNING set_id`,
      [item.tenantId, item.workspaceId, item.setId, item.next],
    );
    assert.equal(updated.rowCount, 1);
  }
  const gold = await db.query(`UPDATE web.evalops_gold_revision
    SET provenance=provenance || jsonb_build_object('source_schema_version',expected_schema_version),expected_schema_version=3
    WHERE expected_schema_version IN (1,2)`);
  assert.equal(gold.rowCount, batch.goals.length);
  const proposals =
    await db.query(`UPDATE web.evalops_gold_proposal SET payload=jsonb_set(payload,'{expected_schema_version}','3')
    WHERE payload->>'expected_schema_version' IN ('1','2')`);
  assert.equal(proposals.rowCount, batch.proposals.length);
  if (!batch.standards.length) return;

  // The 0015 guard prohibits even a lossless format change. The owner holds ACCESS
  // EXCLUSIVE from before validation to COMMIT. Only this trigger is suspended
  // within this transaction. No other session can observe the maintenance state.
  await db.query(
    "ALTER TABLE web.evalops_standard_version DISABLE TRIGGER evalops_standard_immutable",
  );
  for (const {
    tenantId,
    workspaceId,
    standardId,
    version,
    status,
    audit,
    target,
  } of batch.standards) {
    const key = [tenantId, workspaceId, standardId, version];
    const updated = await db.query(
      `UPDATE web.evalops_standard_version SET definition=$5
        WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4 RETURNING definition`,
      [...key, target],
    );
    assert.equal(updated.rowCount, 1);
    assert.deepEqual(updated.rows[0].definition, target);
    if (status === "published")
      await db.query(
        `INSERT INTO web.audit_event(id,event_key,tenant_id,workspace_id,action,target_type,target_id,outcome,safe_summary)
       VALUES ($1,$2,$3,$4,'evalops.standards.schema_upgrade','evalops',$5,'success',$6)`,
        [
          randomUUID(),
          "evalops:standard-v4:" + key.join(":"),
          tenantId,
          workspaceId,
          standardId,
          audit,
        ],
      );
  }
  await db.query(
    "ALTER TABLE web.evalops_standard_version ENABLE TRIGGER evalops_standard_immutable",
  );
}

cli(async () => {
  const { values } = parseArgs({
    options: { scopes: { type: "string" }, apply: { type: "string" } },
  });
  const scopes = values.scopes ? JSON.parse(await readFile(values.scopes, "utf8")) : {};
  const url = new URL(connectionUrl("WEB_MIGRATION_DATABASE_URL"));
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.search,
    "Only local Web databases are allowed",
  );
  const commit = values.apply !== undefined;
  await withMigrationLock(async (db) => {
    await db.query(commit ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      if (commit) {
        await db.query("LOCK TABLE web.evalops_standard_version IN ACCESS EXCLUSIVE MODE");
        await db.query(
          "LOCK TABLE web.evalops_set,web.evalops_gold_revision,web.evalops_gold_proposal,web.evalops_job,web.audit_event IN SHARE ROW EXCLUSIVE MODE",
        );
      }
      assert.equal(await inspectVersion(db), "0018_evalops_set_default");
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM web.evalops_job WHERE status IN ('queued','running') LIMIT 1",
          )
        ).rowCount,
        0,
        "Wait for executing jobs",
      );
      const batch = await plan(db, scopes);
      const fingerprint = digest(batch);
      if (commit) {
        assert.equal(values.apply, fingerprint, "Plan changed");
        await apply(db, batch);
        assert.equal(await inspectVersion(db), "0018_evalops_set_default");
        const after = await plan(db, scopes);
        assert.equal(
          after.goals.length + after.proposals.length + after.standards.length + after.sets.length,
          0,
        );
      }
      await db.query(commit ? "COMMIT" : "ROLLBACK");
      console.log(
        JSON.stringify({
          database: url.pathname.slice(1),
          applied: commit,
          gold: batch.goals.length,
          proposals: batch.proposals.length,
          standards: batch.standards.length,
          sets: batch.sets.length,
          fingerprint,
        }),
      );
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
  });
});

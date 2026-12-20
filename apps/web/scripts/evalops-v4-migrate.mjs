import "./evalops-loader.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cli, connectionUrl, inspectVersion, withMigrationLock } from "./db-common.mjs";

const { digest, materialDigest } =
  await import("../src/server/modules/evalops/sets/import-validation.ts");
const { verifyMaterials } = await import("../src/server/modules/evalops/sets/materials.ts");
const { outputSchemaError } = await import("../src/contracts/evalops-output-schema.ts");
const { migrationFingerprint, inferOutputSchema, toV4Gold, toV4Standard } =
  await import("../src/server/modules/evalops/sets/v4-migration.ts");
const { publicationDigests } =
  await import("../src/server/modules/evalops/standards/dependencies.ts");

const now = () => new Date().toISOString();
const asObject = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const key = (tenantId, workspaceId, id) => `${tenantId}:${workspaceId}:${id}`;
const fingerprintForPlan = (plan) => migrationFingerprint({ ...plan, generatedAt: undefined });

function optionValues() {
  return parseArgs({
    options: {
      apply: { type: "string" },
      rollback: { type: "string" },
      backup: { type: "string" },
      scopes: { type: "string" },
      "dry-run": { type: "boolean" },
      "refresh-materials": { type: "boolean" },
      "material-actor": { type: "string" },
      "set-ids": { type: "string" },
    },
    strict: true,
  }).values;
}

function issue(code, path, message) {
  return { code, path, message };
}

function materialRefs(row) {
  const provenance = asObject(row.case_payload?.provenance);
  const environment = asObject(row.environment);
  return [
    ...new Set([
      ...(Array.isArray(provenance.material_refs) ? provenance.material_refs : []),
      ...(Array.isArray(environment.fixture_refs) ? environment.fixture_refs : []),
      ...(typeof environment.scope_ref === "string" ? [environment.scope_ref] : []),
    ]),
  ].sort();
}

function currentAttachments(row, actor) {
  return verifyMaterials(
    { tenantId: row.tenant_id, workspaceId: row.workspace_id },
    actor,
    materialRefs(row),
  );
}

function normalizeInvocation(invocation, expected) {
  const current = asObject(invocation);
  const output = current.output_schema;
  const outputSchema = outputSchemaError(output) === null ? output : inferOutputSchema(expected);
  return {
    method: typeof current.method === "string" ? current.method : "manual",
    version: Number.isInteger(current.version) && current.version > 0 ? current.version : 1,
    profile:
      typeof current.profile === "string" && current.profile.trim()
        ? current.profile
        : (current.method ?? "manual"),
    adapter:
      typeof current.adapter === "string" && current.adapter.trim()
        ? current.adapter
        : (current.method ?? "manual"),
    output_schema: outputSchema,
  };
}

function outputForExpected(payload) {
  const expected = asObject(payload?.expected);
  if (Object.hasOwn(expected, "output")) return expected.output;
  return Object.fromEntries(
    Object.entries(expected).filter(
      ([name]) => !["trajectory", "state", "constraints"].includes(name),
    ),
  );
}

async function collect(db, scopes = {}, options = {}) {
  const problems = [];
  const warnings = [];
  const refreshMaterials = Boolean(options.refreshMaterials);
  const materialActor = options.materialActor;
  const setIds = options.setIds ? new Set(options.setIds.split(",").map((id) => id.trim())) : null;
  if (refreshMaterials && !process.env.COMPASS_EVALOPS_MATERIALS)
    problems.push(
      issue("materials_unavailable", "/materials", "刷新材料摘要需要 COMPASS_EVALOPS_MATERIALS。"),
    );
  const setRows = (await db.query("SELECT * FROM web.evalops_set ORDER BY set_id")).rows.filter(
    (row) => !setIds || setIds.has(row.set_id),
  );
  const memberRows = (
    await db.query(
      `SELECT m.*,c.payload AS case_payload,gs.gold_id,gs.current_revision,gs.review_round,gs.review_status,gs.confirmed_review_id,
              gr.method,gr.method_version,gr.expected_schema_version,gr.expected,gr.material_snapshot,
              gr.material_digest AS gold_material_digest,gr.evidence_refs,gr.provenance,gr.basis_digest,
              gr.expectation_revision
       FROM web.evalops_set_member m
       JOIN web.evalops_case c ON c.tenant_id=m.tenant_id AND c.workspace_id=m.workspace_id
        AND c.case_id=m.case_id AND c.case_version=m.case_version
       LEFT JOIN web.evalops_gold_standard gs ON gs.tenant_id=m.tenant_id AND gs.workspace_id=m.workspace_id
        AND gs.set_id=m.set_id AND gs.membership_id=m.membership_id
       LEFT JOIN web.evalops_gold_revision gr ON gr.gold_id=gs.gold_id AND gr.expectation_revision=gs.current_revision
       WHERE m.removed_at IS NULL ORDER BY m.set_id,m.membership_id`,
    )
  ).rows;
  const bySet = new Map();
  for (const row of memberRows) {
    if (!bySet.has(row.set_id)) bySet.set(row.set_id, []);
    bySet.get(row.set_id).push(row);
  }
  const standardRows = (
    await db.query(
      "SELECT * FROM web.evalops_standard_version ORDER BY tenant_id,workspace_id,standard_id,version",
    )
  ).rows;
  const methodsByScope = new Map();
  for (const row of setRows) {
    const scopeKey = key(row.tenant_id, row.workspace_id, "scope");
    const list = methodsByScope.get(scopeKey) ?? [];
    if (typeof row.invocation?.method === "string") list.push(row.invocation.method);
    methodsByScope.set(scopeKey, [...new Set(list)]);
  }

  const sets = [];
  const gold = [];
  const memberUpdates = [];
  const releases = [];
  for (const row of setRows) {
    const members = bySet.get(row.set_id) ?? [];
    const sample = members.find((member) => member.expected) ?? members[0];
    const expected = sample ? outputForExpected(sample) : {};
    let invocation;
    try {
      invocation = normalizeInvocation(row.invocation, expected);
    } catch (error) {
      problems.push(
        issue(
          "invalid_output_schema",
          `/sets/${row.set_id}/invocation/output_schema`,
          String(error.message),
        ),
      );
      continue;
    }
    const invocationChanged =
      migrationFingerprint(invocation) !== migrationFingerprint(row.invocation);
    const setPlan = {
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      setId: row.set_id,
      oldInvocation: row.invocation,
      newInvocation: invocation,
      oldVersion: row.version,
      oldRevision: row.revision,
      oldStatus: row.status,
      newVersion: row.status === "frozen" ? row.version + 1 : row.version,
      newRevision: row.revision + 1,
      updatedBy: row.updated_by,
      memberIds: [],
    };
    for (const member of members) {
      let materialAttachments = member.provenance?.attachments ?? "";
      let goldAttachments = member.provenance?.attachments ?? "";
      if (refreshMaterials) {
        const actor = materialActor ?? member.updated_by ?? row.updated_by;
        try {
          materialAttachments = currentAttachments(member, actor);
          goldAttachments = verifyMaterials(
            { tenantId: member.tenant_id, workspaceId: member.workspace_id },
            actor,
            member.evidence_refs ?? [],
          );
        } catch (error) {
          problems.push(
            issue(
              "materials_unavailable",
              `/sets/${row.set_id}/members/${member.membership_id}`,
              String(error.message),
            ),
          );
          continue;
        }
      }
      const nextMaterial = materialDigest(member, invocation, materialAttachments);
      const materialChanged =
        nextMaterial !== member.material_digest ||
        (member.gold_material_digest && member.gold_material_digest !== nextMaterial);
      const signedExpectedSchema =
        member.provenance?.source_schema_version ?? member.expected_schema_version ?? 4;
      const signedPayload = {
        method: member.method,
        method_version: member.method_version,
        expected_schema_version: signedExpectedSchema,
        expected: member.expected,
      };
      const signatureChanged =
        Boolean(member.basis_digest) &&
        member.basis_digest !==
          digest({
            payload: signedPayload,
            evidenceRefs: member.evidence_refs ?? [],
            attachments: goldAttachments,
            material: nextMaterial,
          });
      if (materialChanged)
        memberUpdates.push({
          tenantId: row.tenant_id,
          workspaceId: row.workspace_id,
          setId: row.set_id,
          membershipId: member.membership_id,
          oldMaterialDigest: member.material_digest,
          newMaterialDigest: nextMaterial,
        });
      if (!member.gold_id || !member.current_revision || !member.expected) {
        warnings.push(
          issue(
            "missing_gold",
            `/sets/${row.set_id}/members/${member.membership_id}`,
            "缺少当前金标准，无法生成 v4 revision。",
          ),
        );
        continue;
      }
      const conversion = toV4Gold(
        {
          method: member.method,
          method_version: member.method_version,
          expected_schema_version: member.expected_schema_version,
          expected: member.expected,
          evidenceRefs: member.evidence_refs,
        },
        invocation,
      );
      if (
        member.expected_schema_version === 4 &&
        !invocationChanged &&
        !materialChanged &&
        !signatureChanged
      )
        continue;
      for (const item of conversion.issues)
        problems.push(issue(item.code, `/gold/${member.gold_id}${item.path}`, item.message));
      if (!conversion.payload) continue;
      const nextBasis = digest({
        payload: {
          method: conversion.payload.method,
          method_version: conversion.payload.method_version,
          expected_schema_version:
            member.provenance?.source_schema_version ?? conversion.payload.expected_schema_version,
          expected: conversion.payload.expected,
        },
        evidenceRefs: member.evidence_refs ?? [],
        attachments: goldAttachments,
        material: nextMaterial,
      });
      const nextRevision = Number(member.expectation_revision) + 1;
      const item = {
        tenantId: row.tenant_id,
        workspaceId: row.workspace_id,
        setId: row.set_id,
        membershipId: member.membership_id,
        goldId: member.gold_id,
        oldRevision: Number(member.expectation_revision),
        newRevision: nextRevision,
        oldMaterialDigest: member.material_digest,
        newMaterialDigest: nextMaterial,
        oldGoldStandard: {
          current_revision: member.current_revision,
          review_status: member.review_status,
          confirmed_review_id: member.confirmed_review_id,
        },
        payload: conversion.payload,
        materialSnapshot: member.material_snapshot,
        evidenceRefs: member.evidence_refs ?? [],
        provenance: {
          ...(member.provenance ?? {}),
          attachments: goldAttachments,
          migration: "evalops-v4",
        },
        basisDigest: nextBasis,
        createdInVersion: setPlan.newVersion,
        reviewRound: Number(member.review_round ?? 1) + 1,
        createdBy: row.updated_by,
        oldReviewId: member.confirmed_review_id,
      };
      if (!member.confirmed_review_id)
        warnings.push(
          issue(
            "unconfirmed_gold",
            `/gold/${member.gold_id}`,
            "当前金标准没有已确认 review，无法自动切换到 v4。",
          ),
        );
      gold.push(item);
      setPlan.memberIds.push(member.membership_id);
    }
    if (!invocationChanged && setPlan.memberIds.length === 0) continue;
    sets.push(setPlan);
  }

  const proposals = [];
  for (const row of (
    await db.query("SELECT proposal_id,payload FROM web.evalops_gold_proposal ORDER BY proposal_id")
  ).rows) {
    const conversion = toV4Gold(row.payload);
    for (const item of conversion.issues)
      problems.push(issue(item.code, `/proposals/${row.proposal_id}${item.path}`, item.message));
    if (conversion.payload && row.payload.expected_schema_version !== 4)
      proposals.push({
        proposalId: row.proposal_id,
        oldPayload: row.payload,
        newPayload: conversion.payload,
      });
  }

  const standards = [];
  const standardVersionMap = new Map();
  const latestStandard = new Map();
  for (const row of standardRows) {
    const standardKey = key(row.tenant_id, row.workspace_id, row.standard_id);
    const current = latestStandard.get(standardKey);
    if (!current || Number(row.version) > Number(current.version))
      latestStandard.set(standardKey, row);
  }
  for (const row of standardRows) {
    if (latestStandard.get(key(row.tenant_id, row.workspace_id, row.standard_id)) !== row) continue;
    if (row.definition?.schema_version === 4) continue;
    try {
      const methods =
        scopes[row.standard_id] ??
        methodsByScope.get(key(row.tenant_id, row.workspace_id, "scope")) ??
        [];
      const target = toV4Standard(row.definition, methods);
      const maxVersion = standardRows
        .filter(
          (item) =>
            item.tenant_id === row.tenant_id &&
            item.workspace_id === row.workspace_id &&
            String(item.standard_id) === String(row.standard_id),
        )
        .reduce((max, item) => Math.max(max, Number(item.version)), 0);
      const targetVersion = row.status === "draft" ? Number(row.version) : maxVersion + 1;
      const entry = {
        tenantId: row.tenant_id,
        workspaceId: row.workspace_id,
        standardId: row.standard_id,
        oldVersion: Number(row.version),
        newVersion: targetVersion,
        baseVersion: Number(row.version),
        status: row.status,
        revision: row.revision,
        oldDefinition: row.definition,
        definition: target,
        createdBy: row.created_by,
        updatedBy: row.updated_by,
        publishedAt: row.status === "published" ? now() : null,
      };
      standards.push(entry);
      standardVersionMap.set(key(row.tenant_id, row.workspace_id, row.standard_id), entry);
    } catch (error) {
      problems.push(
        issue(
          "standard_conversion_failed",
          `/standards/${row.standard_id}/${row.version}`,
          String(error.message),
        ),
      );
    }
  }

  for (const setPlan of sets) {
    const release = (
      await db.query(
        "SELECT * FROM web.evalops_set_release WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 ORDER BY version DESC LIMIT 1",
        [setPlan.tenantId, setPlan.workspaceId, setPlan.setId],
      )
    ).rows[0];
    if (!release) continue;
    const members = (
      await db.query(
        "SELECT * FROM web.evalops_set_release_member WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND version=$4 ORDER BY case_id",
        [setPlan.tenantId, setPlan.workspaceId, setPlan.setId, release.version],
      )
    ).rows;
    const mapped = members.map((member) => gold.find((item) => item.goldId === member.gold_id));
    if (mapped.some((item) => !item)) {
      problems.push(
        issue(
          "release_gold_missing",
          `/releases/${release.set_id}/${release.version}`,
          "发布快照存在无法迁移的金标准。",
        ),
      );
      continue;
    }
    releases.push({
      tenantId: setPlan.tenantId,
      workspaceId: setPlan.workspaceId,
      setId: setPlan.setId,
      oldVersion: release.version,
      newVersion: setPlan.newVersion,
      oldRelease: release,
      oldMembers: members,
      newMembers: mapped,
    });
  }

  return {
    generatedAt: now(),
    sets,
    gold,
    memberUpdates,
    proposals,
    standards,
    releases,
    problems,
    warnings,
  };
}

async function invariants(db) {
  const result = {};
  result.oldCurrentGold = Number(
    (
      await db.query(
        `SELECT count(*)::int AS n FROM web.evalops_gold_standard gs
       JOIN web.evalops_gold_revision gr ON gr.gold_id=gs.gold_id AND gr.expectation_revision=gs.current_revision
       WHERE gr.expected_schema_version <> 4`,
      )
    ).rows[0].n,
  );
  result.oldStandards = Number(
    (
      await db.query(
        `SELECT count(*)::int AS n
         FROM web.evalops_standard_version s
         WHERE s.version=(SELECT max(x.version) FROM web.evalops_standard_version x
                          WHERE x.tenant_id=s.tenant_id AND x.workspace_id=s.workspace_id AND x.standard_id=s.standard_id)
           AND s.definition->>'schema_version' <> '4'`,
      )
    ).rows[0].n,
  );
  result.missingOutputSchema = Number(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM web.evalops_set WHERE invocation->'output_schema' IS NULL",
      )
    ).rows[0].n,
  );
  return result;
}

async function applyPlan(db, plan, backupPath) {
  const backup = {
    fingerprint: fingerprintForPlan(plan),
    createdAt: now(),
    sets: plan.sets.map((item) => ({
      tenantId: item.tenantId,
      workspaceId: item.workspaceId,
      setId: item.setId,
      invocation: item.oldInvocation,
      version: item.oldVersion,
      revision: item.oldRevision,
      status: item.oldStatus,
    })),
    members: plan.memberUpdates.map((item) => ({
      tenantId: item.tenantId,
      workspaceId: item.workspaceId,
      setId: item.setId,
      membershipId: item.membershipId,
      materialDigest: item.oldMaterialDigest,
    })),
    gold: plan.gold.map((item) => ({
      tenantId: item.tenantId,
      workspaceId: item.workspaceId,
      setId: item.setId,
      goldId: item.goldId,
      currentRevision: item.oldGoldStandard.current_revision,
      reviewStatus: item.oldGoldStandard.review_status,
      confirmedReviewId: item.oldGoldStandard.confirmed_review_id,
      newRevision: item.newRevision,
    })),
    proposals: plan.proposals.map((item) => ({
      proposalId: item.proposalId,
      payload: item.oldPayload,
    })),
    standards: plan.standards.map((item) => item),
    releases: plan.releases.map((item) => ({ setId: item.setId, newVersion: item.newVersion })),
  };
  await mkdir(dirname(resolve(backupPath)), { recursive: true });
  await writeFile(backupPath, JSON.stringify(backup, null, 2) + "\n", "utf8");

  for (const item of plan.memberUpdates)
    await db.query(
      "UPDATE web.evalops_set_member SET material_digest=$1,updated_at=now() WHERE tenant_id=$2 AND workspace_id=$3 AND set_id=$4 AND membership_id=$5",
      [item.newMaterialDigest, item.tenantId, item.workspaceId, item.setId, item.membershipId],
    );
  for (const item of plan.gold) {
    await db.query(
      `INSERT INTO web.evalops_gold_revision(tenant_id,workspace_id,set_id,gold_id,expectation_revision,created_in_version,review_round,method,method_version,expected_schema_version,expected,material_snapshot,material_digest,evidence_refs,provenance,basis_digest,change_reason,created_by)
       SELECT tenant_id,workspace_id,set_id,gold_id,$5,$6,$7,$8,$9,4,$10,$11,$12,$13,$14,$15,'迁移到金标准 v4',$16
       FROM web.evalops_gold_revision
       WHERE tenant_id=$1 AND workspace_id=$2 AND set_id=$3 AND gold_id=$4 AND expectation_revision=$17`,
      [
        item.tenantId,
        item.workspaceId,
        item.setId,
        item.goldId,
        item.newRevision,
        item.createdInVersion,
        item.reviewRound,
        item.payload.method,
        item.payload.method_version,
        item.payload.expected,
        item.materialSnapshot,
        item.newMaterialDigest,
        JSON.stringify(item.evidenceRefs),
        item.provenance,
        item.basisDigest,
        item.createdBy,
        item.oldRevision,
      ],
    );
    if (item.oldGoldStandard.review_status === "confirmed" && item.oldReviewId) {
      const reviewId = randomUUID();
      await db.query(
        `INSERT INTO web.evalops_gold_review(review_id,tenant_id,workspace_id,set_id,version,gold_id,review_round,actor_id,material_digest,action,submission_id,expectation_revision,basis_digest,justification)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'confirm',$10,$11,$12,$13)`,
        [
          reviewId,
          item.tenantId,
          item.workspaceId,
          item.setId,
          item.createdInVersion,
          item.goldId,
          item.reviewRound,
          item.createdBy,
          item.newMaterialDigest,
          item.oldReviewId,
          item.newRevision,
          item.basisDigest,
          "Compass v4 协议迁移自动确认",
        ],
      );
      item.newReviewId = reviewId;
      await db.query(
        "UPDATE web.evalops_gold_standard SET current_revision=$1,confirmed_review_id=$2,review_status='confirmed',review_round=$3,updated_by=$4,updated_at=now() WHERE gold_id=$5",
        [item.newRevision, reviewId, item.reviewRound, item.createdBy, item.goldId],
      );
    } else {
      await db.query(
        "UPDATE web.evalops_gold_standard SET current_revision=$1,confirmed_review_id=NULL,review_status=$2,review_round=$3,updated_by=$4,updated_at=now() WHERE gold_id=$5",
        [
          item.newRevision,
          item.oldGoldStandard.review_status,
          item.reviewRound,
          item.createdBy,
          item.goldId,
        ],
      );
    }
  }
  for (const item of plan.proposals)
    await db.query("UPDATE web.evalops_gold_proposal SET payload=$1 WHERE proposal_id=$2", [
      item.newPayload,
      item.proposalId,
    ]);

  await db.query(
    "ALTER TABLE web.evalops_standard_version DISABLE TRIGGER evalops_standard_immutable",
  );
  try {
    for (const item of plan.standards) {
      if (item.newVersion === item.oldVersion) {
        await db.query(
          "UPDATE web.evalops_standard_version SET definition=$1,revision=$2,updated_by=$3,updated_at=now() WHERE tenant_id=$4 AND workspace_id=$5 AND standard_id=$6 AND version=$7",
          [
            item.definition,
            Number(item.revision) + 1,
            item.updatedBy,
            item.tenantId,
            item.workspaceId,
            item.standardId,
            item.oldVersion,
          ],
        );
      } else
        await db.query(
          `INSERT INTO web.evalops_standard_version(tenant_id,workspace_id,standard_id,version,base_version,status,revision,definition,created_by,updated_by,published_at)
           VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10)`,
          [
            item.tenantId,
            item.workspaceId,
            item.standardId,
            item.newVersion,
            item.baseVersion,
            item.status,
            item.definition,
            item.createdBy,
            item.updatedBy,
            item.publishedAt,
          ],
        );
      if (item.status === "published") {
        const publication = publicationDigests(item.definition);
        await db.query(
          `INSERT INTO web.audit_event(id,event_key,tenant_id,workspace_id,action,target_type,target_id,outcome,safe_summary)
           VALUES($1,$2,$3,$4,'evalops.standards.publish','evalops',$5,'success',$6)`,
          [
            randomUUID(),
            `evalops:standard-v4-migration:${item.standardId}:${item.newVersion}`,
            item.tenantId,
            item.workspaceId,
            item.standardId,
            { version: item.newVersion, ...publication },
          ],
        );
      }
    }
  } finally {
    await db.query(
      "ALTER TABLE web.evalops_standard_version ENABLE TRIGGER evalops_standard_immutable",
    );
  }
  for (const release of plan.releases) {
    const manifest = structuredClone(release.oldRelease.manifest);
    const companion = structuredClone(release.oldRelease.companion);
    manifest.version = release.newVersion;
    manifest.revision = Number(manifest.revision ?? 0) + 1;
    companion.head = {
      ...companion.head,
      version: release.newVersion,
      revision: manifest.revision,
      status: "frozen",
    };
    for (const row of companion.rows ?? []) {
      const migrated = release.newMembers.find((item) => item?.membershipId === row.membership_id);
      if (!migrated) continue;
      row.current_revision = migrated.newRevision;
      row.confirmed_review_id = migrated.newReviewId;
      row.basis_digest = migrated.basisDigest;
      row.material_digest = migrated.newMaterialDigest;
    }
    const contentDigest = digest({ manifest, companion });
    await db.query(
      `INSERT INTO web.evalops_set_release(tenant_id,workspace_id,set_id,version,revision,bundle_schema_version,manifest,companion,content_digest,published_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        release.tenantId,
        release.workspaceId,
        release.setId,
        release.newVersion,
        manifest.revision,
        release.oldRelease.bundle_schema_version,
        manifest,
        companion,
        contentDigest,
        release.oldRelease.published_by,
      ],
    );
    for (const oldMember of release.oldMembers) {
      const migrated = release.newMembers.find((item) => item?.goldId === oldMember.gold_id);
      if (!migrated) continue;
      await db.query(
        `INSERT INTO web.evalops_set_release_member(tenant_id,workspace_id,set_id,version,case_id,case_version,membership_id,partition,gold_id,expectation_revision,review_id,basis_digest)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          release.tenantId,
          release.workspaceId,
          release.setId,
          release.newVersion,
          oldMember.case_id,
          oldMember.case_version,
          oldMember.membership_id,
          oldMember.partition,
          migrated.goldId,
          migrated.newRevision,
          migrated.newReviewId,
          migrated.basisDigest,
        ],
      );
    }
  }
  for (const item of plan.sets)
    await db.query(
      "UPDATE web.evalops_set SET invocation=$1,version=$2,revision=$3,status=$4,updated_at=now() WHERE tenant_id=$5 AND workspace_id=$6 AND set_id=$7",
      [
        item.newInvocation,
        item.newVersion,
        item.newRevision,
        plan.releases.some((release) => release.setId === item.setId) ? "frozen" : "draft",
        item.tenantId,
        item.workspaceId,
        item.setId,
      ],
    );
  return backup;
}

async function rollback(db, backup) {
  await db.query("BEGIN");
  try {
    for (const item of backup.releases) {
      await db.query("DELETE FROM web.evalops_set_release_member WHERE set_id=$1 AND version=$2", [
        item.setId,
        item.newVersion,
      ]);
      await db.query("DELETE FROM web.evalops_set_release WHERE set_id=$1 AND version=$2", [
        item.setId,
        item.newVersion,
      ]);
    }
    for (const item of backup.gold) {
      await db.query(
        "UPDATE web.evalops_gold_standard SET current_revision=$1,confirmed_review_id=$2,review_status=$3 WHERE gold_id=$4",
        [item.currentRevision, item.confirmedReviewId, item.reviewStatus, item.goldId],
      );
      await db.query(
        "DELETE FROM web.evalops_gold_review WHERE gold_id=$1 AND expectation_revision=$2 AND justification='Compass v4 协议迁移自动确认'",
        [item.goldId, item.newRevision],
      );
      await db.query(
        "DELETE FROM web.evalops_gold_revision WHERE gold_id=$1 AND expectation_revision=$2",
        [item.goldId, item.newRevision],
      );
    }
    for (const item of backup.members)
      await db.query(
        "UPDATE web.evalops_set_member SET material_digest=$1 WHERE set_id=$2 AND membership_id=$3",
        [item.materialDigest, item.setId, item.membershipId],
      );
    for (const item of backup.proposals)
      await db.query("UPDATE web.evalops_gold_proposal SET payload=$1 WHERE proposal_id=$2", [
        item.payload,
        item.proposalId,
      ]);
    await db.query(
      "ALTER TABLE web.evalops_standard_version DISABLE TRIGGER evalops_standard_immutable",
    );
    try {
      for (const item of backup.standards) {
        await db.query("DELETE FROM web.audit_event WHERE event_key=$1", [
          `evalops:standard-v4-migration:${item.standardId}:${item.newVersion}`,
        ]);
        if (item.newVersion === item.oldVersion)
          await db.query(
            "UPDATE web.evalops_standard_version SET definition=$1,revision=$2,updated_by=$3,updated_at=now() WHERE tenant_id=$4 AND workspace_id=$5 AND standard_id=$6 AND version=$7",
            [
              item.oldDefinition,
              item.revision,
              item.updatedBy,
              item.tenantId,
              item.workspaceId,
              item.standardId,
              item.oldVersion,
            ],
          );
        else
          await db.query(
            "DELETE FROM web.evalops_standard_version WHERE tenant_id=$1 AND workspace_id=$2 AND standard_id=$3 AND version=$4",
            [item.tenantId, item.workspaceId, item.standardId, item.newVersion],
          );
      }
    } finally {
      await db.query(
        "ALTER TABLE web.evalops_standard_version ENABLE TRIGGER evalops_standard_immutable",
      );
    }
    for (const item of backup.sets)
      await db.query(
        "UPDATE web.evalops_set SET invocation=$1,version=$2,revision=$3,status=$4 WHERE tenant_id=$5 AND workspace_id=$6 AND set_id=$7",
        [
          item.invocation,
          item.version,
          item.revision,
          item.status,
          item.tenantId,
          item.workspaceId,
          item.setId,
        ],
      );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

cli(async () => {
  const values = optionValues();
  const url = new URL(connectionUrl("WEB_MIGRATION_DATABASE_URL"));
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.search,
    "Only local Web databases are allowed",
  );
  await withMigrationLock(async (db) => {
    assert.equal(await inspectVersion(db), "0015_evalops_standards");
    if (values.rollback) {
      const backup = JSON.parse(await readFile(values.rollback, "utf8"));
      await rollback(db, backup);
      console.log(
        JSON.stringify({
          rolledBack: true,
          backup: values.rollback,
          fingerprint: backup.fingerprint,
        }),
      );
      return;
    }
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      const scopes = values.scopes ? JSON.parse(await readFile(values.scopes, "utf8")) : {};
      const plan = await collect(db, scopes, {
        refreshMaterials: values["refresh-materials"],
        materialActor: values["material-actor"],
        setIds: values["set-ids"],
      });
      const fingerprint = fingerprintForPlan(plan);
      if (values.apply === undefined) {
        await db.query("ROLLBACK");
        console.log(
          JSON.stringify(
            {
              dryRun: true,
              fingerprint,
              warnings: plan.warnings,
              plan,
              invariant: await invariants(db),
            },
            null,
            2,
          ),
        );
        return;
      }
      if (values.apply !== fingerprint)
        throw new Error("Plan fingerprint changed. Run dry-run again.");
      if (plan.problems.length)
        throw new Error(`Migration has ${plan.problems.length} unresolved issue(s).`);
      const backupPath = values.backup ?? resolve("work", `evalops-v4-${Date.now()}.json`);
      await applyPlan(db, plan, backupPath);
      await db.query("COMMIT");
      console.log(
        JSON.stringify(
          {
            applied: true,
            fingerprint,
            backup: backupPath,
            warnings: plan.warnings,
            invariant: await invariants(db),
          },
          null,
          2,
        ),
      );
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }, url.toString());
});

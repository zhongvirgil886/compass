import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  Fields,
  GoldDraft,
  MemberReview,
  SetCommand,
  SetMember,
} from "../../../../contracts/evalops-sets";
import { goldPreview } from "../../../../contracts/evalops-gold-display";
import { reject } from "../../../platform/errors";
import { basis, requiresSpecialist, type Member, type Context, type Head, refs } from "./state";
import { readMaterials, verifyMaterials, specialty } from "./materials";
import { currentV4Gold, digest, validateGold } from "./import-validation";

const text = z.string().trim().min(1).max(8000);
const invalid = (message: string) => reject("validation_failed", message);
type Revision = {
  expectation_revision: number;
  method: string;
  method_version: number;
  expected_schema_version: number;
  expected: Fields;
  material_digest: string;
  basis_digest: string;
  change_reason: string;
  evidence_refs: string[];
  provenance: { attachments: string; source_schema_version?: 1 | 2 | 3 | 4 };
};
export const draft = (r: Revision): GoldDraft => ({
  payload: {
    method: r.method,
    method_version: r.method_version,
    expected_schema_version: r.expected_schema_version,
    expected: r.expected,
  },
  evidenceRefs: r.evidence_refs,
  reason: r.change_reason,
});
async function submission(ctx: Context, h: Head, m: Member) {
  if (!m.gold_id) return;
  return (
    await ctx.db.query<{
      review_id: string;
      action: string;
      independent_answer: { answer?: string; kind?: "proposal_review" };
    }>(
      `SELECT review_id,action,independent_answer FROM web.evalops_gold_review WHERE gold_id=$1 AND actor_id=$2 AND version=$3 AND review_round=$4 AND material_digest=$5 AND action IN ('save','submit') ORDER BY occurred_at DESC LIMIT 1`,
      [m.gold_id, ctx.actor, h.version, m.review_round, m.material_digest],
    )
  ).rows[0];
}
export async function revision(ctx: Context, m: Member) {
  if (!m.gold_id || !m.current_revision) return;
  const r = (
    await ctx.db.query<Revision>(
      "SELECT * FROM web.evalops_gold_revision WHERE gold_id=$1 AND expectation_revision=$2",
      [m.gold_id, m.current_revision],
    )
  ).rows[0];
  return verifiedRevision(ctx, m, r);
}

function verifiedRevision(ctx: Context, m: Member, r?: Revision) {
  if (
    !r ||
    r.material_digest !== m.material_digest ||
    r.basis_digest !==
      digest({
        // 签认摘要固定原始协议号。迁移只改变外层协议，expected 逐字段保留。
        payload: {
          ...draft(r).payload,
          expected_schema_version: r.provenance.source_schema_version ?? r.expected_schema_version,
        },
        evidenceRefs: r.evidence_refs,
        attachments: r.provenance.attachments,
        material: m.material_digest,
      }) ||
    (m.basis_digest && r.basis_digest !== m.basis_digest) ||
    verifyMaterials(ctx.scope, ctx.actor, r.evidence_refs) !== r.provenance.attachments
  )
    reject("conflict", "金标准引用的材料已变化，请重新核对。");
  return r;
}
type Proposal = NonNullable<MemberReview["proposal"]>;

// 只取当前题设对应的最新建议。批量读取列表和打开单题共用相同的范围和排序。
async function proposals(ctx: Context, h: Head, rows: Member[]) {
  const result = new Map<string, Proposal>();
  if (!rows.length || h.status === "frozen") return result;
  const data = await ctx.db.query<Proposal & { membership_id: string }>(
    `SELECT DISTINCT ON (p.membership_id) p.membership_id, p.proposal_id AS "proposalId",
      p.payload, p.evidence_refs AS "evidenceRefs", p.checks
     FROM unnest($1::uuid[], $2::text[]) AS m(id,material)
     JOIN web.evalops_gold_proposal p ON p.membership_id=m.id AND p.material_digest=m.material
     WHERE p.tenant_id=$3 AND p.workspace_id=$4 AND p.set_id=$5
     ORDER BY p.membership_id, p.created_at DESC, p.proposal_id DESC`,
    [
      rows.map((m) => m.membership_id),
      rows.map((m) => m.material_digest),
      ctx.scope.tenantId,
      ctx.scope.workspaceId,
      h.set_id,
    ],
  );
  for (const { membership_id, ...proposal } of data.rows) result.set(membership_id, proposal);
  return result;
}

export async function attachAnswers(ctx: Context, h: Head, rows: Member[], members: SetMember[]) {
  const visible = new Map(members.map((m) => [m.memberId, m]));
  const eligible = rows.filter(
    (m) => visible.has(m.membership_id) && basis(ctx, m, h) === m.material_digest,
  );
  const suggestions = await proposals(ctx, h, eligible);
  const saved = eligible.filter((m) => m.gold_id && m.current_revision);
  const revisions = new Map<string, Revision>();
  if (saved.length) {
    const data = await ctx.db.query<Revision & { gold_id: string }>(
      `SELECT r.* FROM unnest($1::uuid[], $2::int[]) AS m(id,rev)
       JOIN web.evalops_gold_revision r ON r.gold_id=m.id AND r.expectation_revision=m.rev`,
      [saved.map((m) => m.gold_id), saved.map((m) => m.current_revision)],
    );
    for (const r of data.rows) revisions.set(r.gold_id, r);
  }
  for (const m of eligible) {
    const row = visible.get(m.membership_id)!;
    const r = m.gold_id && revisions.get(m.gold_id);
    const proposal = suggestions.get(m.membership_id);
    if (r) {
      row.goldAnswer = goldPreview(verifiedRevision(ctx, m, r).expected);
      row.goldSource = "revision";
    } else if (proposal && !m.current_revision) {
      verifyMaterials(ctx.scope, ctx.actor, proposal.evidenceRefs);
      row.goldAnswer = goldPreview(proposal.payload.expected as Fields);
      row.goldSource = "proposal";
    }
  }
}

function template(method: string) {
  return {
    method,
    method_version: 1,
    expected_schema_version: 4,
    expected: { output: {} },
  };
}
export async function review(ctx: Context, h: Head, m: Member): Promise<MemberReview> {
  if (basis(ctx, m, h) !== m.material_digest)
    reject("conflict", "当前题设材料与入库时不同，请先核验。");
  const mine = await submission(ctx, h, m);
  const readOnly = h.status === "frozen";
  const proposal = (await proposals(ctx, h, [m])).get(m.membership_id);
  const current = await revision(ctx, m);
  const canConfirm =
    !readOnly &&
    (!requiresSpecialist(h, m) || !!specialty(ctx.scope, ctx.actor, h.invocation.method));
  const result: MemberReview = {
    memberId: m.membership_id,
    submitted: mine?.action === "submit",
    independent: mine?.independent_answer.answer ?? "",
    canConfirm,
    proposal,
    current: current && draft(current),
    readOnly,
    environment: m.environment,
    script: m.script,
    materials: readMaterials(ctx.scope, ctx.actor, [
      ...refs(m, m.environment),
      ...(proposal?.evidenceRefs ?? []),
      ...(current?.evidence_refs ?? []),
    ]),
    history: [],
    template: template(h.invocation.method),
  };
  if (m.gold_id) {
    result.history = (
      await ctx.db.query<MemberReview["history"][number]>(
        `SELECT a.action, u.display_name actor,a.time,a.revision,a.note,a.payload FROM (
 SELECT action,actor_id,occurred_at AS time,coalesce(expectation_revision,0) revision,coalesce(justification,'') note,NULL::jsonb AS payload
 FROM web.evalops_gold_review WHERE gold_id=$1 AND action IN ('confirm','return') AND version<=$2 AND ($3::uuid IS NULL OR review_id=$3)
 UNION ALL SELECT 'revise',created_by,created_at,expectation_revision,change_reason,
 jsonb_build_object('method',method,'method_version',method_version,'expected_schema_version',expected_schema_version,'expected',expected)
 FROM web.evalops_gold_revision WHERE gold_id=$1 AND created_in_version<=$2 AND ($3::uuid IS NULL OR expectation_revision=$4) AND material_digest=$5
 ) a JOIN web.app_user u ON u.id=a.actor_id ORDER BY a.time DESC`,
        [
          m.gold_id,
          h.version,
          readOnly ? m.confirmed_review_id : null,
          m.current_revision,
          m.material_digest,
        ],
      )
    ).rows;
  }
  return result;
}

export function checkExpected(m: Member, h: Head, d: GoldDraft) {
  const p = d.payload;
  if (
    p.method !== h.invocation.method ||
    p.method_version !== h.invocation.version ||
    !validateGold(p)
  )
    invalid("金标准内容不完整或格式有误，请核对必填项。");
  const x = p.expected as Fields;
  if (p.expected_schema_version !== 4) invalid("金标准必须使用 v4 协议。");
  if (!Object.hasOwn(x, "output")) invalid("通用金标准必须填写预期输出。");
}
export async function resetGold(ctx: Context, m: Member, status = "pending") {
  if (m.gold_id)
    await ctx.db.query(
      `UPDATE web.evalops_gold_standard SET review_round=review_round+1,review_status=$1,current_revision=NULL,confirmed_review_id=NULL,updated_by=$2,updated_at=now() WHERE gold_id=$3`,
      [status, ctx.actor, m.gold_id],
    );
}
export async function writeGold(ctx: Context, h: Head, m: Member, c: SetCommand) {
  const { db, actor, scope } = ctx;
  if (basis(ctx, m, h) !== m.material_digest) reject("conflict", "题设版本已变化。");
  const { tenantId: t, workspaceId: w } = scope;
  if (!m.gold_id) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO web.evalops_gold_standard(tenant_id,workspace_id,set_id,membership_id,gold_id,created_in_version,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$7)`,
      [t, w, h.set_id, m.membership_id, id, h.version, actor],
    );
    m.gold_id = id;
  }
  const gold = m.gold_id;
  const mine = await submission(ctx, h, m);
  const params = [t, w, h.set_id, h.version, gold, m.review_round, actor, m.material_digest];
  const start = `INSERT INTO web.evalops_gold_review(tenant_id,workspace_id,set_id,version,gold_id,review_round,actor_id,material_digest,action,`;
  if (c.action === "submit" || c.action === "save") {
    if (mine?.action === "submit") reject("conflict", "本轮独立稿已经提交。");
    await db.query(start + "independent_answer) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)", [
      ...params,
      c.action,
      { answer: text.parse(c.independent) },
    ]);
    if (c.action === "submit")
      await db.query(
        "UPDATE web.evalops_gold_standard SET review_status='submitted',updated_by=$1,updated_at=now() WHERE gold_id=$2 AND confirmed_review_id IS NULL",
        [actor, gold],
      );
    return;
  }
  if (c.action === "return") {
    const note = text.parse(c.note);
    await db.query(
      start + `justification,missing_fields) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'return',$9,$10)`,
      [...params, note, [note]],
    );
    return resetGold(ctx, m, "returned");
  }
  if (c.goldRevision !== (m.current_revision ?? 0))
    reject("conflict", "金标准已更新，请重新加载。");
  if (c.action !== "confirm" && c.action !== "revise") reject("validation_failed");
  const proposal = c.proposalId ? (await proposals(ctx, h, [m])).get(m.membership_id) : undefined;
  if (c.proposalId && proposal?.proposalId !== c.proposalId)
    reject("conflict", "金标准已更新，请重新加载。");
  if (proposal) verifyMaterials(scope, actor, proposal.evidenceRefs);
  const existing = await revision(ctx, m);
  const accepting = !existing && !c.draft && c.action === "confirm" ? proposal : undefined;
  const next = c.draft ?? accepting;
  if (!next && c.action === "revise") reject("validation_failed", "请先填写金标准。");
  if (!next && m.confirmed_review_id) reject("conflict", "金标准已确认。");
  const restricted =
    (c.action === "confirm" || !!m.confirmed_review_id) && requiresSpecialist(h, m);
  const roster = restricted ? specialty(scope, actor, h.invocation.method) : null;
  if (restricted && !roster) reject("forbidden", "本题需要有专项权限的人员确认金标准。");
  const note =
    c.note?.trim() ||
    c.draft?.reason ||
    (c.draft ? (existing || proposal ? "修改金标准" : "填写金标准") : "确认金标准");
  const d = next ? { ...next, payload: currentV4Gold(next.payload) } : existing && draft(existing);
  if (!d) reject("validation_failed", "请先填写金标准。");
  checkExpected(m, h, d);

  // 兼容历史提交引用。一次确认在同一事务内记录实际操作、正文和确认人。
  let submissionId = mine?.action === "submit" ? mine.review_id : undefined;
  if (!submissionId) {
    submissionId = randomUUID();
    await db.query(
      start +
        `review_id,independent_answer) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'submit',$9,$10::jsonb)`,
      [
        ...params,
        submissionId,
        {
          kind: proposal ? "proposal_review" : "standard_review",
          proposal_id: proposal?.proposalId,
          decision: c.action,
          revision: c.goldRevision,
          note,
        },
      ],
    );
  }
  let revisionNumber = m.current_revision;
  let basisDigest = existing?.basis_digest;
  if (next) {
    const attachments = verifyMaterials(scope, actor, d.evidenceRefs);
    const r = await db.query<{ n: number }>(
      "SELECT coalesce(max(expectation_revision),0)+1 n FROM web.evalops_gold_revision WHERE gold_id=$1",
      [gold],
    );
    const n = r.rows[0].n;
    const snapshot = {
      case_id: m.case_id,
      case_version: m.case_version,
      environment: m.environment,
      script: m.script,
      visible_input: m.visible_input,
      labels: m.labels,
    };
    const hash = digest({
      payload: d.payload,
      evidenceRefs: d.evidenceRefs,
      attachments,
      material: m.material_digest,
    });
    await db.query(
      `INSERT INTO web.evalops_gold_revision(tenant_id,workspace_id,set_id,created_in_version,gold_id,review_round,created_by,material_digest,
 expectation_revision,method,method_version,expected_schema_version,expected,material_snapshot,evidence_refs,provenance,basis_digest,change_reason)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        ...params,
        n,
        d.payload.method,
        d.payload.method_version,
        d.payload.expected_schema_version,
        d.payload.expected,
        snapshot,
        JSON.stringify(d.evidenceRefs),
        { submission_id: submissionId, proposal_id: proposal?.proposalId, attachments },
        hash,
        c.draft?.reason ?? note,
      ],
    );
    revisionNumber = n;
    basisDigest = hash;
  }
  if (c.action === "revise") {
    await db.query(
      "UPDATE web.evalops_gold_standard SET current_revision=$1,confirmed_review_id=NULL,review_status='submitted',updated_at=now(),updated_by=$2 WHERE gold_id=$3",
      [revisionNumber, actor, gold],
    );
    return;
  }
  const id = randomUUID();
  await db.query(
    start +
      `review_id,submission_id,expectation_revision,basis_digest,specialty,roster_revision,justification)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,'confirm',$9,$10,$11,$12,$13,$14,$15)`,
    [
      ...params,
      id,
      submissionId,
      revisionNumber,
      basisDigest,
      roster ? h.invocation.method : null,
      roster,
      note,
    ],
  );
  await db.query(
    "UPDATE web.evalops_gold_standard SET current_revision=$4,confirmed_review_id=$1,review_status='confirmed',updated_at=now(),updated_by=$2 WHERE gold_id=$3",
    [id, actor, gold, revisionNumber],
  );
}

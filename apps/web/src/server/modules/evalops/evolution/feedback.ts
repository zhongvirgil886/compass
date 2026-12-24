import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type {
  AnalysisRunFeedbackView,
  FeedbackReasonCode,
} from "../../../../contracts/evalops-evolution";
import type { SqlClient } from "../../../platform/db";
import type { TrustedModelContext } from "../../models/public";
import { fetchRunFeedbackContext } from "../execution/agent-client";
import { auditEvalOps } from "../store";

export function normalizeQuestionHash(question: string): string {
  const norm = question.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(norm).digest("hex");
}

function makeBadcaseCode(id: string): string {
  return `BC-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${id.slice(0, 6).toUpperCase()}`;
}

export async function readRunFeedback(
  db: SqlClient,
  scope: { tenantId: string; workspaceId: string },
  userId: string,
  runId: string,
  canViewBadcases: boolean,
): Promise<{ feedback: AnalysisRunFeedbackView | null }> {
  const { rows } = await db.query<{
    feedback_id: string;
    run_id: string;
    attitude: "helpful" | "issue";
    reason_code: FeedbackReasonCode | null;
    expected_behavior: string;
    badcase_id: string | null;
    badcase_code: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT f.feedback_id, f.run_id, f.attitude, f.reason_code, f.expected_behavior,
            f.badcase_id, b.badcase_code,
            to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(f.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM web.analysis_run_feedback f
     LEFT JOIN web.evalops_badcase b
       ON b.tenant_id = f.tenant_id AND b.workspace_id = f.workspace_id AND b.badcase_id = f.badcase_id
     WHERE f.tenant_id = $1 AND f.workspace_id = $2 AND f.run_id = $3 AND f.user_id = $4`,
    [scope.tenantId, scope.workspaceId, runId, userId],
  );
  const r = rows[0];
  if (!r) return { feedback: null };
  return {
    feedback: {
      feedbackId: r.feedback_id,
      runId: r.run_id,
      attitude: r.attitude,
      reasonCode: r.reason_code,
      expectedBehavior: r.expected_behavior,
      badcaseId: canViewBadcases ? r.badcase_id : null,
      badcaseCode: canViewBadcases ? r.badcase_code : null,
      canViewBadcases,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    },
  };
}

/**
 * Fetches authoritative question/answer preview + owner/terminal verification from Agent
 * BEFORE entering the Web write transaction.
 */
export async function verifyAndFetchFeedbackContext(
  context: TrustedModelContext,
  runId: string,
  signal?: AbortSignal,
) {
  return fetchRunFeedbackContext(context, runId, signal);
}

export async function saveRunFeedbackInTx(params: {
  db: SqlClient;
  scope: { tenantId: string; workspaceId: string };
  userId: string;
  runId: string;
  attitude: "helpful" | "issue";
  reasonCode: FeedbackReasonCode | null;
  expectedBehavior: string;
  questionPreview: string;
  answerPreview: string;
  runStatus: string;
  runReasonCode: string | null;
  canViewBadcases: boolean;
}): Promise<AnalysisRunFeedbackView> {
  const {
    db,
    scope,
    userId,
    runId,
    attitude,
    reasonCode,
    expectedBehavior,
    questionPreview,
    answerPreview,
    runStatus,
    runReasonCode,
    canViewBadcases,
  } = params;

  const { rows: existingRows } = await db.query<{
    feedback_id: string;
    badcase_id: string | null;
  }>(
    `SELECT feedback_id, badcase_id
     FROM web.analysis_run_feedback
     WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND user_id=$4
     FOR UPDATE`,
    [scope.tenantId, scope.workspaceId, runId, userId],
  );

  let badcaseId: string | null = existingRows[0]?.badcase_id ?? null;
  let badcaseCode: string | null = null;
  const safeQuestion = (questionPreview || "（无问题文本）").trim().slice(0, 4000);
  const safeAnswer = (answerPreview || "").trim().slice(0, 12000);
  const safeExpected = (expectedBehavior || "").trim().slice(0, 4000);
  const qHash = normalizeQuestionHash(safeQuestion);

  if (attitude === "issue") {
    const sourceRef = `run:${runId}:user:${userId}`;
    const newBcId = badcaseId ?? randomUUID();
    const newCode = makeBadcaseCode(newBcId);
    const title = `用户反馈：${safeQuestion.slice(0, 80)}`;
    const ctxPayload = {
      feedback_reason_code: reasonCode,
      run_status: runStatus,
      run_reason_code: runReasonCode,
    };

    const { rows: bcRows } = await db.query<{ badcase_id: string; badcase_code: string }>(
      `INSERT INTO web.evalops_badcase (
         badcase_id, tenant_id, workspace_id, badcase_code,
         source_kind, source_ref, source_run_id,
         title, question, question_norm_hash, actual_answer, expected_behavior,
         context_json, severity, status, created_by
       ) VALUES (
         $1,$2,$3,$4,'user_feedback',$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'medium','new',$13
       )
       ON CONFLICT (tenant_id, workspace_id, source_kind, source_ref)
       DO UPDATE SET
         expected_behavior = CASE WHEN EXCLUDED.expected_behavior <> '' THEN EXCLUDED.expected_behavior ELSE web.evalops_badcase.expected_behavior END,
         actual_answer = CASE WHEN EXCLUDED.actual_answer <> '' THEN EXCLUDED.actual_answer ELSE web.evalops_badcase.actual_answer END,
         context_json = web.evalops_badcase.context_json || EXCLUDED.context_json,
         updated_at = now()
       RETURNING badcase_id, badcase_code`,
      [
        newBcId,
        scope.tenantId,
        scope.workspaceId,
        newCode,
        sourceRef,
        runId,
        title.slice(0, 200),
        safeQuestion,
        qHash,
        safeAnswer,
        safeExpected,
        JSON.stringify(ctxPayload),
        userId,
      ],
    );
    badcaseId = bcRows[0].badcase_id;
    badcaseCode = bcRows[0].badcase_code;
  } else if (badcaseId) {
    const { rows: bcRows } = await db.query<{ badcase_code: string }>(
      `SELECT badcase_code FROM web.evalops_badcase
       WHERE tenant_id=$1 AND workspace_id=$2 AND badcase_id=$3`,
      [scope.tenantId, scope.workspaceId, badcaseId],
    );
    badcaseCode = bcRows[0]?.badcase_code ?? null;
  }

  const feedbackId = existingRows[0]?.feedback_id ?? randomUUID();
  const { rows: savedRows } = await db.query<{
    feedback_id: string;
    created_at: string;
    updated_at: string;
  }>(
    `INSERT INTO web.analysis_run_feedback (
       feedback_id, tenant_id, workspace_id, run_id, user_id,
       attitude, reason_code, expected_behavior, question_excerpt, answer_excerpt, badcase_id
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
     )
     ON CONFLICT (tenant_id, workspace_id, run_id, user_id)
     DO UPDATE SET
       attitude = EXCLUDED.attitude,
       reason_code = EXCLUDED.reason_code,
       expected_behavior = EXCLUDED.expected_behavior,
       question_excerpt = EXCLUDED.question_excerpt,
       answer_excerpt = EXCLUDED.answer_excerpt,
       badcase_id = COALESCE(EXCLUDED.badcase_id, web.analysis_run_feedback.badcase_id),
       updated_at = now()
     RETURNING feedback_id,
               to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`,
    [
      feedbackId,
      scope.tenantId,
      scope.workspaceId,
      runId,
      userId,
      attitude,
      attitude === "issue" ? reasonCode : null,
      safeExpected,
      safeQuestion.slice(0, 2000),
      safeAnswer.slice(0, 4000),
      badcaseId,
    ],
  );

  await auditEvalOps(db, scope, userId, "feedback.submit", savedRows[0].feedback_id, {
    runId,
    attitude,
    ...(reasonCode ? { reasonCode } : {}),
    ...(badcaseId ? { badcaseId } : {}),
  });

  return {
    feedbackId: savedRows[0].feedback_id,
    runId,
    attitude,
    reasonCode: attitude === "issue" ? reasonCode : null,
    expectedBehavior: safeExpected,
    badcaseId: canViewBadcases ? badcaseId : null,
    badcaseCode: canViewBadcases ? badcaseCode : null,
    canViewBadcases,
    createdAt: savedRows[0].created_at,
    updatedAt: savedRows[0].updated_at,
  };
}

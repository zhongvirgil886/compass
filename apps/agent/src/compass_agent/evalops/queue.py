"""PostgreSQL durable trial queue with two-step locking, fencing tokens and dual budget breaker."""

from __future__ import annotations

import json
import random
from typing import Any, cast
from uuid import UUID

from sqlalchemy import CursorResult, text
from sqlalchemy.orm import Session

from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    EvalJobCancelResponse,
    EvalJobControlState,
    EvalJobRetryRequest,
    EvalJobRetryResponse,
    EvalTrialAttemptView,
    EvalTrialBatchRequest,
    EvalTrialBatchResponse,
    EvalTrialDetailResponse,
    EvalTrialPollItem,
    EvalTrialPollResponse,
    EvalTrialRetryResponse,
)

RECOVERABLE_FAILURE_CODES = frozenset(
    {
        "upstream_429",
        "upstream_5xx",
        "network_error",
        "timeout",
        "lease_expired",
        "judge_timeout",
        "judge_schema_invalid",
    }
)


def _rowcount(result: Any) -> int:
    return int(cast(CursorResult[Any], result).rowcount or 0)


def submit_trial_batch(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    actor_user_id: UUID,
    req: EvalTrialBatchRequest,
) -> EvalTrialBatchResponse:
    """Idempotently upsert job_control and enqueue trials without leaking gold."""
    jc_id = tx.execute(
        text(
            """
            INSERT INTO evalops_job_control (
              job_id, tenant_id, workspace_id, max_concurrency, max_tokens, max_cost_microusd,
              created_at, updated_at
            ) VALUES (
              :job_id, :tenant_id, :workspace_id, :max_concurrency, :max_tokens, :max_cost_microusd,
              clock_timestamp(), clock_timestamp()
            )
            ON CONFLICT (job_id) DO UPDATE
            SET max_concurrency = EXCLUDED.max_concurrency,
                max_tokens = GREATEST(evalops_job_control.max_tokens, EXCLUDED.max_tokens),
                max_cost_microusd = GREATEST(
                  evalops_job_control.max_cost_microusd, EXCLUDED.max_cost_microusd
                ),
                updated_at = clock_timestamp()
            WHERE evalops_job_control.tenant_id = EXCLUDED.tenant_id
              AND evalops_job_control.workspace_id = EXCLUDED.workspace_id
            RETURNING job_id
            """
        ),
        {
            "job_id": req.job_id,
            "tenant_id": tenant_id,
            "workspace_id": workspace_id,
            "max_concurrency": req.max_concurrency,
            "max_tokens": req.max_tokens,
            "max_cost_microusd": req.max_cost_microusd,
        },
    ).scalar_one_or_none()
    if jc_id is None:
        raise ModelError("forbidden", 403)

    accepted_ids: list[UUID] = []
    existing_ids: list[UUID] = []
    for item in req.trials:
        inserted = tx.execute(
            text(
                """
                INSERT INTO evalops_trial (
                  trial_id, job_id, tenant_id, workspace_id, actor_user_id,
                  trial_key, method, method_version, status, max_retries,
                  timeout_seconds, next_run_at, input_payload, target_config,
                  created_at, updated_at
                ) VALUES (
                  :trial_id, :job_id, :tenant_id, :workspace_id, :actor_user_id,
                  :trial_key, :method, :method_version, 'queued', :max_retries,
                  :timeout_seconds, clock_timestamp(),
                  CAST(:input_payload AS jsonb), CAST(:target_config AS jsonb),
                  clock_timestamp(), clock_timestamp()
                )
                ON CONFLICT (job_id, trial_key) DO NOTHING
                RETURNING trial_id
                """
            ),
            {
                "trial_id": item.trial_id,
                "job_id": req.job_id,
                "tenant_id": tenant_id,
                "workspace_id": workspace_id,
                "actor_user_id": actor_user_id,
                "trial_key": item.trial_key,
                "method": item.method,
                "method_version": item.method_version,
                "max_retries": item.max_retries,
                "timeout_seconds": item.timeout_seconds,
                "input_payload": json.dumps(item.input_payload, ensure_ascii=False),
                "target_config": json.dumps(item.target_config, ensure_ascii=False),
            },
        ).scalar_one_or_none()
        if inserted is not None:
            accepted_ids.append(inserted)
        else:
            existing_ids.append(item.trial_id)

    return EvalTrialBatchResponse(
        job_id=req.job_id,
        accepted_ids=accepted_ids,
        existing_ids=existing_ids,
    )


def poll_trials(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    job_id: UUID,
    trial_ids: list[UUID] | None = None,
) -> EvalTrialPollResponse:
    """Return lightweight status + cross-attempt aggregated cost without embedding observations."""
    jc_row = (
        tx.execute(
            text(
                """
                SELECT job_id, max_concurrency, max_tokens, max_cost_microusd,
                       used_tokens, used_cost_microusd, cancel_requested, cancel_reason
                FROM evalops_job_control
                WHERE job_id = :job_id AND tenant_id = :tenant_id AND workspace_id = :workspace_id
                """
            ),
            {"job_id": job_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    control = EvalJobControlState.model_validate(dict(jc_row)) if jc_row is not None else None

    filter_sql = "AND t.trial_id = ANY(:trial_ids)" if trial_ids else ""
    rows = (
        tx.execute(
            text(
                f"""
                SELECT t.trial_id,
                       t.status,
                       t.latest_attempt_no,
                       t.last_failure_code,
                       t.last_error_summary,
                       la.latency_ms,
                       COALESCE(agg.total_tokens, 0) AS total_tokens,
                       COALESCE(agg.exec_cost_microusd, 0) AS exec_cost_microusd,
                       COALESCE(agg.retry_cost_microusd, 0) AS retry_cost_microusd,
                       COALESCE(agg.cost_unknown, false) AS cost_unknown,
                       EXISTS (
                         SELECT 1 FROM evalops_observation o
                         WHERE o.trial_id = t.trial_id
                       ) AS has_observation
                FROM evalops_trial t
                LEFT JOIN evalops_trial_attempt la
                  ON la.trial_id = t.trial_id AND la.attempt_no = t.latest_attempt_no
                LEFT JOIN LATERAL (
                  SELECT SUM(a.total_tokens) AS total_tokens,
                         SUM(a.cost_microusd) FILTER (
                           WHERE a.attempt_no = 1
                         ) AS exec_cost_microusd,
                         SUM(a.cost_microusd) FILTER (
                           WHERE a.attempt_no > 1
                         ) AS retry_cost_microusd,
                         BOOL_OR(a.cost_unknown) AS cost_unknown
                  FROM evalops_trial_attempt a
                  WHERE a.trial_id = t.trial_id
                ) agg ON true
                WHERE t.job_id = :job_id
                  AND t.tenant_id = :tenant_id
                  AND t.workspace_id = :workspace_id
                  {filter_sql}
                ORDER BY t.created_at ASC, t.trial_id ASC
                """
            ),
            {
                "job_id": job_id,
                "tenant_id": tenant_id,
                "workspace_id": workspace_id,
                "trial_ids": trial_ids or [],
            },
        )
        .mappings()
        .all()
    )
    items = [EvalTrialPollItem.model_validate(dict(r)) for r in rows]
    return EvalTrialPollResponse(control=control, trials=items)


def get_trial_detail(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    trial_id: UUID,
    attempt_no: int | None = None,
) -> EvalTrialDetailResponse:
    row = (
        tx.execute(
            text(
                """
                SELECT trial_id, job_id, method, method_version, status,
                       latest_attempt_no, last_failure_code, last_error_summary
                FROM evalops_trial
                WHERE trial_id = :trial_id
                  AND tenant_id = :tenant_id
                  AND workspace_id = :workspace_id
                """
            ),
            {"trial_id": trial_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    if row is None:
        raise ModelError("not_found", 404)

    attempt_rows = (
        tx.execute(
            text(
                """
                SELECT attempt_no, fencing_token, worker_id, status, failure_code,
                       error_summary, latency_ms, input_tokens, output_tokens,
                       total_tokens, cost_microusd, cost_unknown, started_at, finished_at
                FROM evalops_trial_attempt
                WHERE trial_id = :trial_id
                ORDER BY attempt_no ASC
                """
            ),
            {"trial_id": trial_id},
        )
        .mappings()
        .all()
    )
    attempts = [EvalTrialAttemptView.model_validate(dict(a)) for a in attempt_rows]

    obs_query = (
        """
        SELECT observation_json, timeline_json, environment_manifest_json
        FROM evalops_observation
        WHERE trial_id = :trial_id AND attempt_no = :attempt_no
        """
        if attempt_no is not None
        else """
        SELECT observation_json, timeline_json, environment_manifest_json
        FROM evalops_observation
        WHERE trial_id = :trial_id
        ORDER BY attempt_no DESC
        LIMIT 1
        """
    )
    obs_row = (
        tx.execute(text(obs_query), {"trial_id": trial_id, "attempt_no": attempt_no})
        .mappings()
        .first()
    )

    return EvalTrialDetailResponse(
        trial_id=row["trial_id"],
        job_id=row["job_id"],
        method=row["method"],
        method_version=row["method_version"],
        status=row["status"],
        latest_attempt_no=row["latest_attempt_no"],
        last_failure_code=row["last_failure_code"],
        last_error_summary=row["last_error_summary"],
        attempts=attempts,
        observation=obs_row["observation_json"] if obs_row is not None else None,
        timeline=obs_row["timeline_json"] if obs_row is not None else [],
        environment_manifest=(obs_row["environment_manifest_json"] if obs_row is not None else {}),
    )


def reap_expired_trials(tx: Session) -> int:
    """Settle cancelled queued/expired trials and poison-pill expired trials before claiming."""
    r1 = _rowcount(
        tx.execute(
            text(
                """
                WITH todo AS (
                  SELECT trial_id
                  FROM evalops_trial
                  WHERE status = 'queued' AND cancel_requested = true
                  ORDER BY trial_id ASC
                  FOR UPDATE SKIP LOCKED
                )
                UPDATE evalops_trial t
                SET status = 'cancelled',
                    last_failure_code = COALESCE(t.cancel_reason, 'user_cancelled'),
                    updated_at = clock_timestamp()
                FROM todo
                WHERE t.trial_id = todo.trial_id
                """
            )
        )
    )

    r2 = _rowcount(
        tx.execute(
            text(
                """
                WITH expired_canceled AS (
                  SELECT trial_id, latest_attempt_no,
                         COALESCE(cancel_reason, 'user_cancelled') AS reason
                  FROM evalops_trial
                  WHERE status = 'running'
                    AND lease_expires_at < clock_timestamp()
                    AND cancel_requested = true
                  FOR UPDATE SKIP LOCKED
                ),
                closed_attempts AS (
                  UPDATE evalops_trial_attempt a
                  SET status = 'cancelled',
                      failure_code = e.reason,
                      error_summary = 'Cancelled while worker lease expired',
                      finished_at = clock_timestamp()
                  FROM expired_canceled e
                  WHERE a.trial_id = e.trial_id
                    AND a.attempt_no = e.latest_attempt_no
                    AND a.status = 'running'
                )
                UPDATE evalops_trial t
                SET status = 'cancelled',
                    fencing_token = t.fencing_token + 1,
                    lease_owner = NULL,
                    lease_expires_at = NULL,
                    last_failure_code = e.reason,
                    updated_at = clock_timestamp()
                FROM expired_canceled e
                WHERE t.trial_id = e.trial_id
                """
            )
        )
    )

    r3 = _rowcount(
        tx.execute(
            text(
                """
                WITH poison_expired AS (
                  SELECT trial_id, latest_attempt_no
                  FROM evalops_trial
                  WHERE status = 'running'
                    AND lease_expires_at < clock_timestamp()
                    AND cancel_requested = false
                    AND retry_budget_used >= max_retries
                  FOR UPDATE SKIP LOCKED
                ),
                closed_attempts AS (
                  UPDATE evalops_trial_attempt a
                  SET status = 'failed',
                      failure_code = 'lease_expired',
                      error_summary = 'Worker lease expired and retry budget exhausted',
                      finished_at = clock_timestamp()
                  FROM poison_expired p
                  WHERE a.trial_id = p.trial_id
                    AND a.attempt_no = p.latest_attempt_no
                    AND a.status = 'running'
                )
                UPDATE evalops_trial t
                SET status = 'failed',
                    fencing_token = t.fencing_token + 1,
                    lease_owner = NULL,
                    lease_expires_at = NULL,
                    last_failure_code = 'lease_expired',
                    last_error_summary = 'Worker lease expired and retry budget exhausted',
                    updated_at = clock_timestamp()
                FROM poison_expired p
                WHERE t.trial_id = p.trial_id
                """
            )
        )
    )
    return r1 + r2 + r3


def claim_next_trials(
    tx: Session,
    *,
    worker_id: str,
    limit: int,
    lease_seconds: int,
) -> list[dict]:
    """Two-step lock (job_control -> trial) avoiding EPQ double-claim, overshoot and 40P01."""
    reap_expired_trials(tx)
    claimed: list[dict] = []
    remaining = limit

    # Filter before LIMIT: completed, backed-off and saturated jobs retain their control rows.
    # Both trial readiness and capacity are rechecked below under the job lock.
    candidate_jobs = (
        tx.execute(
            text(
                """
                SELECT j.job_id
                FROM evalops_job_control j
                WHERE j.cancel_requested = false
                  AND j.used_tokens < j.max_tokens
                  AND j.used_cost_microusd < j.max_cost_microusd
                  AND EXISTS (
                    SELECT 1 FROM evalops_trial t
                    WHERE t.job_id = j.job_id AND t.cancel_requested = false
                      AND (
                        (t.status = 'queued' AND t.next_run_at <= statement_timestamp())
                        OR (t.status = 'running' AND t.lease_expires_at < statement_timestamp()
                            AND t.retry_budget_used < t.max_retries)
                      )
                  )
                  AND j.max_concurrency > (
                    SELECT count(*) FROM evalops_trial active
                    WHERE active.job_id = j.job_id AND active.status = 'running'
                      AND active.lease_expires_at >= statement_timestamp()
                  )
                ORDER BY j.last_claimed_at ASC NULLS FIRST, j.job_id ASC
                LIMIT 16
                """
            )
        )
        .scalars()
        .all()
    )

    for job_id in candidate_jobs:
        if remaining <= 0:
            break
        jc = (
            tx.execute(
                text(
                    """
                    SELECT job_id, max_concurrency, max_tokens, max_cost_microusd,
                           used_tokens, used_cost_microusd, cancel_requested
                    FROM evalops_job_control
                    WHERE job_id = :job_id
                    FOR UPDATE SKIP LOCKED
                    """
                ),
                {"job_id": job_id},
            )
            .mappings()
            .first()
        )
        if (
            jc is None
            or jc["cancel_requested"]
            or int(jc["used_tokens"]) >= int(jc["max_tokens"])
            or int(jc["used_cost_microusd"]) >= int(jc["max_cost_microusd"])
        ):
            continue

        running_cnt = tx.execute(
            text(
                """
                SELECT count(*)
                FROM evalops_trial
                WHERE job_id = :job_id
                  AND status = 'running'
                  AND lease_expires_at >= clock_timestamp()
                """
            ),
            {"job_id": job_id},
        ).scalar_one()

        slots = min(remaining, max(0, int(jc["max_concurrency"]) - int(running_cnt)))
        if slots <= 0:
            continue

        rows = (
            tx.execute(
                text(
                    """
                    WITH picked AS (
                      SELECT trial_id, status AS prev_status, latest_attempt_no AS prev_attempt_no
                      FROM evalops_trial
                      WHERE job_id = :job_id
                        AND cancel_requested = false
                        AND (
                          (status = 'queued' AND next_run_at <= clock_timestamp())
                          OR (
                            status = 'running'
                            AND lease_expires_at < clock_timestamp()
                            AND retry_budget_used < max_retries
                          )
                        )
                      ORDER BY created_at ASC, trial_id ASC
                      FOR UPDATE SKIP LOCKED
                      LIMIT :slots
                    ),
                    reclaimed_attempts AS (
                      UPDATE evalops_trial_attempt a
                      SET status = 'failed',
                          failure_code = 'lease_expired',
                          error_summary = 'Worker lease expired before completion; reclaimed',
                          finished_at = clock_timestamp()
                      FROM picked p
                      WHERE p.prev_status = 'running'
                        AND a.trial_id = p.trial_id
                        AND a.attempt_no = p.prev_attempt_no
                        AND a.status = 'running'
                    )
                    UPDATE evalops_trial t
                    SET status = 'running',
                        fencing_token = t.fencing_token + 1,
                        latest_attempt_no = t.latest_attempt_no + 1,
                        retry_budget_used = CASE
                          WHEN p.prev_status = 'running' THEN t.retry_budget_used + 1
                          ELSE t.retry_budget_used
                        END,
                        lease_owner = :worker_id,
                        lease_expires_at = (
                          clock_timestamp() + make_interval(secs => :lease_seconds)
                        ),
                        updated_at = clock_timestamp()
                    FROM picked p
                    WHERE t.trial_id = p.trial_id
                    RETURNING t.trial_id, t.tenant_id, t.workspace_id, t.actor_user_id,
                              t.job_id, t.method, t.method_version,
                              t.fencing_token, t.latest_attempt_no, t.max_retries,
                              t.retry_budget_used, t.timeout_seconds,
                              t.input_payload, t.target_config
                    """
                ),
                {
                    "job_id": job_id,
                    "slots": slots,
                    "worker_id": worker_id,
                    "lease_seconds": lease_seconds,
                },
            )
            .mappings()
            .all()
        )

        if rows:
            tx.execute(
                text(
                    "UPDATE evalops_job_control "
                    "SET last_claimed_at = clock_timestamp(), updated_at = clock_timestamp() "
                    "WHERE job_id = :job_id"
                ),
                {"job_id": job_id},
            )
            for row in rows:
                item = dict(row)
                tx.execute(
                    text(
                        """
                        INSERT INTO evalops_trial_attempt (
                          trial_id, attempt_no, fencing_token, worker_id, status, started_at
                        ) VALUES (
                          :trial_id, :attempt_no, :fencing_token, :worker_id,
                          'running', clock_timestamp()
                        )
                        """
                    ),
                    {
                        "trial_id": item["trial_id"],
                        "attempt_no": item["latest_attempt_no"],
                        "fencing_token": item["fencing_token"],
                        "worker_id": worker_id,
                    },
                )
                claimed.append(item)
            remaining -= len(rows)

    return claimed


def renew_lease(
    tx: Session, trial_id: UUID, fencing_token: int, lease_seconds: int
) -> tuple[bool, bool]:
    """Return (still_owner, cancel_requested)."""
    row = (
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET lease_expires_at = clock_timestamp() + make_interval(secs => :lease_seconds),
                    updated_at = clock_timestamp()
                WHERE trial_id = :trial_id
                  AND fencing_token = :fencing_token
                  AND status = 'running'
                RETURNING cancel_requested
                """
            ),
            {
                "trial_id": trial_id,
                "fencing_token": fencing_token,
                "lease_seconds": lease_seconds,
            },
        )
        .mappings()
        .first()
    )
    if row is None:
        return False, True
    return True, bool(row["cancel_requested"])


def complete_trial_fenced(
    tx: Session,
    *,
    trial_id: UUID,
    attempt_no: int,
    fencing_token: int,
    final_status: str,
    failure_code: str | None,
    error_summary: str | None,
    observation_payload: dict | None,
    timeline_payload: list[dict],
    env_manifest: dict,
    usage: dict,
) -> bool:
    """Commit trial outcome using global lock order (job_control -> trial) + fencing token."""
    job_id = tx.execute(
        text("SELECT job_id FROM evalops_trial WHERE trial_id = :trial_id"),
        {"trial_id": trial_id},
    ).scalar_one_or_none()
    if job_id is None:
        return False

    jc = (
        tx.execute(
            text(
                """
                SELECT max_tokens, max_cost_microusd, used_tokens, used_cost_microusd,
                       cancel_requested, cancel_reason
                FROM evalops_job_control
                WHERE job_id = :job_id
                FOR UPDATE
                """
            ),
            {"job_id": job_id},
        )
        .mappings()
        .one()
    )

    trial = (
        tx.execute(
            text(
                """
                SELECT job_id, method, max_retries, retry_budget_used,
                       cancel_requested, cancel_reason
                FROM evalops_trial
                WHERE trial_id = :trial_id
                  AND fencing_token = :fencing_token
                  AND status = 'running'
                FOR UPDATE
                """
            ),
            {"trial_id": trial_id, "fencing_token": fencing_token},
        )
        .mappings()
        .first()
    )
    if trial is None:
        return False

    total_tokens = int(usage.get("total_tokens", 0))
    cost_microusd = int(usage.get("cost_microusd", 0))
    new_used_tokens = int(jc["used_tokens"]) + total_tokens
    new_used_cost = int(jc["used_cost_microusd"]) + cost_microusd

    budget_tripped: str | None = None
    if new_used_tokens >= int(jc["max_tokens"]):
        budget_tripped = "budget_exceeded:token"
    elif new_used_cost >= int(jc["max_cost_microusd"]):
        budget_tripped = "budget_exceeded:cost"

    effective_canceled = bool(trial["cancel_requested"] or jc["cancel_requested"])
    effective_cancel_reason = (
        trial["cancel_reason"] or jc["cancel_reason"] or budget_tripped or "user_cancelled"
    )

    will_retry = (
        final_status in ("failed", "timed_out")
        and not effective_canceled
        and budget_tripped is None
        and failure_code in RECOVERABLE_FAILURE_CODES
        and int(trial["retry_budget_used"]) < int(trial["max_retries"])
    )
    next_retry_used = int(trial["retry_budget_used"]) + (1 if will_retry else 0)
    base_backoff = min(60, 2 ** min(next_retry_used, 5)) if will_retry else 0
    backoff_secs = (
        base_backoff * random.uniform(0.5, 1.5)
        if (will_retry and failure_code == "upstream_429")
        else float(base_backoff)
    )

    attempt_status = (
        "cancelled" if (effective_canceled and final_status != "succeeded") else final_status
    )
    next_trial_status = (
        "succeeded"
        if final_status == "succeeded"
        else ("cancelled" if effective_canceled else ("queued" if will_retry else final_status))
    )
    stored_failure_code = effective_cancel_reason if attempt_status == "cancelled" else failure_code

    tx.execute(
        text(
            """
            UPDATE evalops_trial_attempt
            SET status = :attempt_status,
                failure_code = :failure_code,
                error_summary = :error_summary,
                latency_ms = :latency_ms,
                input_tokens = :input_tokens,
                output_tokens = :output_tokens,
                total_tokens = :total_tokens,
                cost_microusd = :cost_microusd,
                cost_unknown = :cost_unknown,
                finished_at = clock_timestamp()
            WHERE trial_id = :trial_id
              AND attempt_no = :attempt_no
              AND fencing_token = :fencing_token
            """
        ),
        {
            "trial_id": trial_id,
            "attempt_no": attempt_no,
            "fencing_token": fencing_token,
            "attempt_status": attempt_status,
            "failure_code": stored_failure_code,
            "error_summary": error_summary,
            "latency_ms": usage.get("latency_ms"),
            "input_tokens": int(usage.get("input_tokens", 0)),
            "output_tokens": int(usage.get("output_tokens", 0)),
            "total_tokens": total_tokens,
            "cost_microusd": cost_microusd,
            "cost_unknown": bool(usage.get("cost_unknown", False)),
        },
    )

    if observation_payload is not None and attempt_status == "succeeded":
        tx.execute(
            text(
                """
                INSERT INTO evalops_observation (
                  trial_id, attempt_no, fencing_token, method,
                  environment_valid, observation_json, timeline_json, environment_manifest_json,
                  created_at
                ) VALUES (
                  :trial_id, :attempt_no, :fencing_token, :method,
                  :environment_valid, CAST(:obs AS jsonb),
                  CAST(:timeline AS jsonb), CAST(:manifest AS jsonb),
                  clock_timestamp()
                )
                ON CONFLICT (trial_id, attempt_no) DO NOTHING
                """
            ),
            {
                "trial_id": trial_id,
                "attempt_no": attempt_no,
                "fencing_token": fencing_token,
                "method": trial["method"],
                "environment_valid": bool(observation_payload.get("environment_valid", True)),
                "obs": json.dumps(observation_payload, ensure_ascii=False),
                "timeline": json.dumps(timeline_payload, ensure_ascii=False),
                "manifest": json.dumps(env_manifest, ensure_ascii=False),
            },
        )

    tx.execute(
        text(
            """
            UPDATE evalops_trial
            SET status = :next_status,
                retry_budget_used = :retry_budget_used,
                lease_owner = NULL,
                lease_expires_at = NULL,
                next_run_at = clock_timestamp() + make_interval(secs => :backoff_secs),
                last_failure_code = :failure_code,
                last_error_summary = :error_summary,
                updated_at = clock_timestamp()
            WHERE trial_id = :trial_id AND fencing_token = :fencing_token
            """
        ),
        {
            "trial_id": trial_id,
            "fencing_token": fencing_token,
            "next_status": next_trial_status,
            "retry_budget_used": next_retry_used,
            "backoff_secs": backoff_secs,
            "failure_code": stored_failure_code,
            "error_summary": error_summary,
        },
    )

    tx.execute(
        text(
            """
            UPDATE evalops_job_control
            SET used_tokens = :used_tokens,
                used_cost_microusd = :used_cost,
                cancel_requested = CASE
                  WHEN :tripped_flag THEN true ELSE cancel_requested
                END,
                cancel_reason = COALESCE(cancel_reason, CAST(:tripped AS text)),
                updated_at = clock_timestamp()
            WHERE job_id = :job_id
            """
        ),
        {
            "job_id": job_id,
            "used_tokens": new_used_tokens,
            "used_cost": new_used_cost,
            "tripped_flag": budget_tripped is not None,
            "tripped": budget_tripped,
        },
    )

    if budget_tripped is not None:
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
                    cancel_requested = true,
                    cancel_reason = COALESCE(cancel_reason, :tripped),
                    last_failure_code = CASE
                      WHEN status = 'queued' THEN :tripped ELSE last_failure_code
                    END,
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id AND status IN ('queued', 'running')
                """
            ),
            {"job_id": job_id, "tripped": budget_tripped},
        )
    return True


def record_judge_usage(
    tx: Session,
    *,
    job_id: UUID,
    tenant_id: UUID,
    workspace_id: UUID,
    tokens: int,
    cost_microusd: int,
    check_execution_budget: bool,
) -> str | None:
    """Accumulate judge tokens/cost into job_control; trip breaker only during live execution."""
    jc = (
        tx.execute(
            text(
                """
                SELECT max_tokens, max_cost_microusd, used_tokens, used_cost_microusd
                FROM evalops_job_control
                WHERE job_id = :job_id
                  AND tenant_id = :tenant_id
                  AND workspace_id = :workspace_id
                FOR UPDATE
                """
            ),
            {"job_id": job_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    if jc is None:
        return None
    new_tokens = int(jc["used_tokens"]) + tokens
    new_cost = int(jc["used_cost_microusd"]) + cost_microusd

    tripped: str | None = None
    if check_execution_budget:
        if new_tokens >= int(jc["max_tokens"]):
            tripped = "budget_exceeded:token"
        elif new_cost >= int(jc["max_cost_microusd"]):
            tripped = "budget_exceeded:cost"

    tx.execute(
        text(
            """
            UPDATE evalops_job_control
            SET used_tokens = :used_tokens,
                used_cost_microusd = :used_cost,
                cancel_requested = CASE
                  WHEN :tripped_flag THEN true ELSE cancel_requested
                END,
                cancel_reason = COALESCE(cancel_reason, CAST(:tripped AS text)),
                updated_at = clock_timestamp()
            WHERE job_id = :job_id
            """
        ),
        {
            "job_id": job_id,
            "used_tokens": new_tokens,
            "used_cost": new_cost,
            "tripped_flag": tripped is not None,
            "tripped": tripped,
        },
    )
    if tripped is not None:
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
                    cancel_requested = true,
                    cancel_reason = COALESCE(cancel_reason, :tripped),
                    last_failure_code = CASE
                      WHEN status = 'queued' THEN :tripped ELSE last_failure_code
                    END,
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id AND status IN ('queued', 'running')
                """
            ),
            {"job_id": job_id, "tripped": tripped},
        )
    return tripped


def cancel_job_trials(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    job_id: UUID,
    reason: str,
) -> EvalJobCancelResponse:
    """Follow global lock order: job_control -> trials."""
    jc = (
        tx.execute(
            text(
                """
                SELECT job_id FROM evalops_job_control
                WHERE job_id = :job_id AND tenant_id = :tenant_id AND workspace_id = :workspace_id
                FOR UPDATE
                """
            ),
            {"job_id": job_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    if jc is None:
        return EvalJobCancelResponse(
            job_id=job_id, cancelled_queued_count=0, signaled_running_count=0
        )

    tx.execute(
        text(
            """
            UPDATE evalops_job_control
            SET cancel_requested = true,
                cancel_reason = COALESCE(cancel_reason, :reason),
                updated_at = clock_timestamp()
            WHERE job_id = :job_id
            """
        ),
        {"job_id": job_id, "reason": reason},
    )
    queued_cnt = _rowcount(
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET status = 'cancelled',
                    cancel_requested = true,
                    cancel_reason = COALESCE(cancel_reason, :reason),
                    last_failure_code = :reason,
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id AND status = 'queued'
                """
            ),
            {"job_id": job_id, "reason": reason},
        )
    )
    running_cnt = _rowcount(
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET cancel_requested = true,
                    cancel_reason = COALESCE(cancel_reason, :reason),
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id AND status = 'running'
                """
            ),
            {"job_id": job_id, "reason": reason},
        )
    )
    return EvalJobCancelResponse(
        job_id=job_id,
        cancelled_queued_count=queued_cnt,
        signaled_running_count=running_cnt,
    )


def retry_single_trial(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    trial_id: UUID,
) -> EvalTrialRetryResponse:
    """Re-check existing succeeded receipt first; otherwise re-queue failed/timed_out only."""
    row = (
        tx.execute(
            text(
                """
                SELECT job_id FROM evalops_trial
                WHERE trial_id = :trial_id
                  AND tenant_id = :tenant_id
                  AND workspace_id = :workspace_id
                """
            ),
            {"trial_id": trial_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    if row is None:
        raise ModelError("not_found", 404)

    jc = (
        tx.execute(
            text(
                """
                SELECT cancel_requested, used_tokens, max_tokens,
                       used_cost_microusd, max_cost_microusd
                FROM evalops_job_control
                WHERE job_id = :job_id
                FOR UPDATE
                """
            ),
            {"job_id": row["job_id"]},
        )
        .mappings()
        .first()
    )
    if (
        jc is None
        or jc["cancel_requested"]
        or int(jc["used_tokens"]) >= int(jc["max_tokens"])
        or int(jc["used_cost_microusd"]) >= int(jc["max_cost_microusd"])
    ):
        raise ModelError("state_conflict", 409)
    trial = (
        tx.execute(
            text(
                """
                SELECT trial_id, status, latest_attempt_no,
                       EXISTS (
                         SELECT 1 FROM evalops_observation o
                         WHERE o.trial_id = evalops_trial.trial_id
                       ) AS has_obs
                FROM evalops_trial
                WHERE trial_id = :trial_id
                FOR UPDATE
                """
            ),
            {"trial_id": trial_id},
        )
        .mappings()
        .one()
    )

    if trial["status"] == "succeeded":
        raise ModelError("state_conflict", 409)

    if trial["has_obs"] and trial["status"] in ("failed", "timed_out"):
        tx.execute(
            text(
                """
                UPDATE evalops_trial
                SET status = 'succeeded', last_failure_code = NULL,
                    last_error_summary = NULL, updated_at = clock_timestamp()
                WHERE trial_id = :trial_id
                """
            ),
            {"trial_id": trial_id},
        )
        return EvalTrialRetryResponse(
            trial_id=trial_id,
            status="succeeded",
            reused=True,
            latest_attempt_no=trial["latest_attempt_no"],
        )

    if trial["status"] not in ("failed", "timed_out"):
        raise ModelError("state_conflict", 409)

    tx.execute(
        text(
            """
            UPDATE evalops_trial
            SET status = 'queued',
                retry_budget_used = 0,
                cancel_requested = false,
                cancel_reason = NULL,
                next_run_at = clock_timestamp(),
                last_failure_code = NULL,
                last_error_summary = NULL,
                updated_at = clock_timestamp()
            WHERE trial_id = :trial_id
            """
        ),
        {"trial_id": trial_id},
    )
    return EvalTrialRetryResponse(
        trial_id=trial_id,
        status="queued",
        reused=False,
        latest_attempt_no=trial["latest_attempt_no"],
    )


def retry_job_trials(
    tx: Session,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    job_id: UUID,
    req: EvalJobRetryRequest,
) -> EvalJobRetryResponse:
    """Retry failed/timed_out trials, plus budget-cancelled trials when budgets are raised."""
    jc = (
        tx.execute(
            text(
                """
                SELECT job_id, max_tokens, max_cost_microusd, used_tokens, used_cost_microusd,
                       cancel_requested, cancel_reason
                FROM evalops_job_control
                WHERE job_id = :job_id AND tenant_id = :tenant_id AND workspace_id = :workspace_id
                FOR UPDATE
                """
            ),
            {"job_id": job_id, "tenant_id": tenant_id, "workspace_id": workspace_id},
        )
        .mappings()
        .first()
    )
    if jc is None:
        raise ModelError("not_found", 404)

    new_max_tokens = req.max_tokens if req.max_tokens is not None else int(jc["max_tokens"])
    new_max_cost = (
        req.max_cost_microusd if req.max_cost_microusd is not None else int(jc["max_cost_microusd"])
    )
    budget_raised = new_max_tokens > int(jc["used_tokens"]) and new_max_cost > int(
        jc["used_cost_microusd"]
    )
    was_budget_tripped = bool(
        jc["cancel_reason"] and str(jc["cancel_reason"]).startswith("budget_exceeded:")
    )

    if was_budget_tripped and budget_raised:
        tx.execute(
            text(
                """
                UPDATE evalops_job_control
                SET max_tokens = :max_tokens,
                    max_cost_microusd = :max_cost,
                    cancel_requested = false,
                    cancel_reason = NULL,
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id
                """
            ),
            {"job_id": job_id, "max_tokens": new_max_tokens, "max_cost": new_max_cost},
        )
    elif req.max_tokens is not None or req.max_cost_microusd is not None:
        tx.execute(
            text(
                """
                UPDATE evalops_job_control
                SET max_tokens = GREATEST(max_tokens, :max_tokens),
                    max_cost_microusd = GREATEST(max_cost_microusd, :max_cost),
                    updated_at = clock_timestamp()
                WHERE job_id = :job_id
                """
            ),
            {"job_id": job_id, "max_tokens": new_max_tokens, "max_cost": new_max_cost},
        )

    include_budget_cancelled = was_budget_tripped and budget_raised
    candidates = (
        tx.execute(
            text(
                """
                SELECT trial_id, status, last_failure_code,
                       EXISTS (
                         SELECT 1 FROM evalops_observation o
                         WHERE o.trial_id = evalops_trial.trial_id
                       ) AS has_obs
                FROM evalops_trial
                WHERE job_id = :job_id
                  AND (
                    status IN ('failed', 'timed_out')
                    OR (
                      :include_budget
                      AND status = 'cancelled'
                      AND last_failure_code LIKE 'budget_exceeded:%'
                    )
                  )
                ORDER BY trial_id ASC
                FOR UPDATE
                """
            ),
            {"job_id": job_id, "include_budget": include_budget_cancelled},
        )
        .mappings()
        .all()
    )

    requeued: list[UUID] = []
    reused: list[UUID] = []
    for c in candidates:
        if c["has_obs"]:
            tx.execute(
                text(
                    """
                    UPDATE evalops_trial
                    SET status = 'succeeded', last_failure_code = NULL,
                        last_error_summary = NULL, updated_at = clock_timestamp()
                    WHERE trial_id = :trial_id
                    """
                ),
                {"trial_id": c["trial_id"]},
            )
            reused.append(c["trial_id"])
        else:
            tx.execute(
                text(
                    """
                    UPDATE evalops_trial
                    SET status = 'queued',
                        retry_budget_used = 0,
                        cancel_requested = false,
                        cancel_reason = NULL,
                        next_run_at = clock_timestamp(),
                        last_failure_code = NULL,
                        last_error_summary = NULL,
                        updated_at = clock_timestamp()
                    WHERE trial_id = :trial_id
                    """
                ),
                {"trial_id": c["trial_id"]},
            )
            requeued.append(c["trial_id"])

    return EvalJobRetryResponse(
        job_id=job_id,
        requeued_trial_ids=requeued,
        reused_trial_ids=reused,
    )


def release_worker_trials(tx: Session, worker_id: str) -> int:
    """Graceful shutdown: release this worker's running trials back to queued immediately."""
    return _rowcount(
        tx.execute(
            text(
                """
                WITH active AS (
                  SELECT trial_id, latest_attempt_no
                  FROM evalops_trial
                  WHERE status = 'running' AND lease_owner = :worker_id
                  FOR UPDATE SKIP LOCKED
                ),
                closed AS (
                  UPDATE evalops_trial_attempt a
                  SET status = 'failed',
                      failure_code = 'lease_expired',
                      error_summary = 'Worker shutting down gracefully',
                      finished_at = clock_timestamp()
                  FROM active act
                  WHERE a.trial_id = act.trial_id
                    AND a.attempt_no = act.latest_attempt_no
                    AND a.status = 'running'
                )
                UPDATE evalops_trial t
                SET status = CASE WHEN t.cancel_requested THEN 'cancelled' ELSE 'queued' END,
                    fencing_token = t.fencing_token + 1,
                    lease_owner = NULL,
                    lease_expires_at = NULL,
                    next_run_at = clock_timestamp(),
                    updated_at = clock_timestamp()
                FROM active act
                WHERE t.trial_id = act.trial_id
                """
            ),
            {"worker_id": worker_id},
        )
    )

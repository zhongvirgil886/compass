"""Durable Agent-side evaluation execution queue, attempts, observations and job budget controls."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from compass_agent.database import Base
from compass_agent.runtime.entities import DOCUMENT


def _now() -> datetime:
    return datetime.now(UTC)


class EvalopsJobControl(Base):
    __tablename__ = "evalops_job_control"
    __table_args__ = (
        CheckConstraint(
            "max_concurrency BETWEEN 1 AND 8",
            name="ck_evalops_job_control_concurrency",
        ),
        CheckConstraint(
            "max_tokens >= 1000 AND max_cost_microusd >= 10000 "
            "AND used_tokens >= 0 AND used_cost_microusd >= 0",
            name="ck_evalops_job_control_budgets",
        ),
        Index(
            "ix_evalops_job_control_active",
            "last_claimed_at",
            "job_id",
            postgresql_where=text("cancel_requested = false"),
        ),
    )

    job_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    workspace_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    max_concurrency: Mapped[int] = mapped_column(Integer, nullable=False)
    max_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False)
    max_cost_microusd: Mapped[int] = mapped_column(BigInteger, nullable=False)
    used_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0")
    )
    used_cost_microusd: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0")
    )
    cancel_requested: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    cancel_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )


class EvalopsTrial(Base):
    __tablename__ = "evalops_trial"
    __table_args__ = (
        UniqueConstraint("job_id", "trial_key", name="uq_evalops_trial_job_key"),
        CheckConstraint(
            "method IN ('route_intent','search_memory','run_search','run_answer')",
            name="ck_evalops_trial_method",
        ),
        CheckConstraint(
            "status IN ('queued','running','succeeded','failed','timed_out','cancelled')",
            name="ck_evalops_trial_status",
        ),
        CheckConstraint(
            "max_retries BETWEEN 0 AND 3 AND retry_budget_used >= 0 "
            "AND timeout_seconds BETWEEN 10 AND 600 "
            "AND latest_attempt_no >= 0 AND fencing_token >= 0 AND method_version >= 1",
            name="ck_evalops_trial_bounds",
        ),
        CheckConstraint(
            "(status = 'running' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL) "
            "OR (status <> 'running' AND lease_owner IS NULL AND lease_expires_at IS NULL)",
            name="ck_evalops_trial_lease",
        ),
        Index(
            "ix_evalops_trial_queued",
            "job_id",
            "next_run_at",
            "created_at",
            "trial_id",
            postgresql_where=text("status = 'queued' AND cancel_requested = false"),
        ),
        Index(
            "ix_evalops_trial_lease",
            "lease_expires_at",
            postgresql_where=text("status = 'running'"),
        ),
        Index("ix_evalops_trial_job_status", "job_id", "status"),
    )

    trial_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    job_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("evalops_job_control.job_id", name="fk_evalops_trial_job"), nullable=False
    )
    tenant_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    workspace_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    actor_user_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    trial_key: Mapped[str] = mapped_column(String(128), nullable=False)
    method: Mapped[str] = mapped_column(String(32), nullable=False)
    method_version: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    cancel_requested: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    cancel_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    max_retries: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    retry_budget_used: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    timeout_seconds: Mapped[int] = mapped_column(
        Integer, nullable=False, default=120, server_default=text("120")
    )
    latest_attempt_no: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    fencing_token: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0")
    )
    lease_owner: Mapped[str | None] = mapped_column(String(128), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    next_run_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    input_payload: Mapped[dict] = mapped_column(DOCUMENT, nullable=False)
    target_config: Mapped[dict] = mapped_column(DOCUMENT, nullable=False)
    last_failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_error_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )


class EvalopsTrialAttempt(Base):
    __tablename__ = "evalops_trial_attempt"
    __table_args__ = (
        CheckConstraint(
            "status IN ('running','succeeded','failed','timed_out','cancelled')",
            name="ck_evalops_attempt_status",
        ),
        CheckConstraint(
            "attempt_no >= 1 AND fencing_token >= 1 AND input_tokens >= 0 "
            "AND output_tokens >= 0 AND total_tokens >= 0 AND cost_microusd >= 0 "
            "AND (latency_ms IS NULL OR latency_ms >= 0)",
            name="ck_evalops_attempt_nonneg",
        ),
    )

    trial_id: Mapped[UUID] = mapped_column(
        Uuid,
        ForeignKey("evalops_trial.trial_id", name="fk_evalops_attempt_trial"),
        primary_key=True,
    )
    attempt_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    fencing_token: Mapped[int] = mapped_column(BigInteger, nullable=False)
    worker_id: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    failure_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    input_tokens: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    output_tokens: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    total_tokens: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    cost_microusd: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default=text("0")
    )
    cost_unknown: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class EvalopsObservation(Base):
    __tablename__ = "evalops_observation"
    __table_args__ = (
        ForeignKeyConstraint(
            ["trial_id", "attempt_no"],
            ["evalops_trial_attempt.trial_id", "evalops_trial_attempt.attempt_no"],
            name="fk_evalops_obs_attempt",
        ),
        CheckConstraint(
            "method IN ('route_intent','search_memory','run_search','run_answer')",
            name="ck_evalops_obs_method",
        ),
        CheckConstraint("attempt_no >= 1 AND fencing_token >= 1", name="ck_evalops_obs_bounds"),
    )

    trial_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    attempt_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    fencing_token: Mapped[int] = mapped_column(BigInteger, nullable=False)
    method: Mapped[str] = mapped_column(String(32), nullable=False)
    environment_valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    observation_json: Mapped[dict] = mapped_column(DOCUMENT, nullable=False)
    timeline_json: Mapped[list] = mapped_column(DOCUMENT, nullable=False, default=list)
    environment_manifest_json: Mapped[dict] = mapped_column(DOCUMENT, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now
    )


EVALOPS_EXECUTION_TABLES = {
    EvalopsJobControl.__tablename__,
    EvalopsTrial.__tablename__,
    EvalopsTrialAttempt.__tablename__,
    EvalopsObservation.__tablename__,
}

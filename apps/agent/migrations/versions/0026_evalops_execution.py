"""Add EvalOps durable execution queue tables and allow evalops purpose on model_call."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_model_call_purpose", "model_call", type_="check")
    op.drop_constraint("ck_model_call_scope", "model_call", type_="check")
    op.create_check_constraint(
        "ck_model_call_purpose",
        "model_call",
        "purpose IN ('test','chat','evalops')",
    )
    op.create_check_constraint(
        "ck_model_call_scope",
        "model_call",
        "(purpose = 'test' AND tenant_id IS NULL AND workspace_id IS NULL) "
        "OR (purpose IN ('chat','evalops') AND tenant_id IS NOT NULL AND workspace_id IS NOT NULL)",
    )

    op.create_table(
        "evalops_job_control",
        sa.Column("job_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("max_concurrency", sa.Integer(), nullable=False),
        sa.Column("max_tokens", sa.BigInteger(), nullable=False),
        sa.Column("max_cost_microusd", sa.BigInteger(), nullable=False),
        sa.Column("used_tokens", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column(
            "used_cost_microusd", sa.BigInteger(), nullable=False, server_default=sa.text("0")
        ),
        sa.Column(
            "cancel_requested", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
        sa.Column("cancel_reason", sa.String(length=64), nullable=True),
        sa.Column("last_claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "max_concurrency BETWEEN 1 AND 8",
            name="ck_evalops_job_control_concurrency",
        ),
        sa.CheckConstraint(
            "max_tokens >= 1000 AND max_cost_microusd >= 10000 "
            "AND used_tokens >= 0 AND used_cost_microusd >= 0",
            name="ck_evalops_job_control_budgets",
        ),
    )
    op.create_index(
        "ix_evalops_job_control_active",
        "evalops_job_control",
        ["last_claimed_at", "job_id"],
        postgresql_where=sa.text("cancel_requested = false"),
    )

    op.create_table(
        "evalops_trial",
        sa.Column("trial_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "job_id",
            sa.Uuid(),
            sa.ForeignKey("evalops_job_control.job_id", name="fk_evalops_trial_job"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=False),
        sa.Column("trial_key", sa.String(length=128), nullable=False),
        sa.Column("method", sa.String(length=32), nullable=False),
        sa.Column("method_version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column(
            "cancel_requested", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
        sa.Column("cancel_reason", sa.String(length=64), nullable=True),
        sa.Column("max_retries", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("retry_budget_used", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("timeout_seconds", sa.Integer(), nullable=False, server_default=sa.text("120")),
        sa.Column("latest_attempt_no", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("fencing_token", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("lease_owner", sa.String(length=128), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_run_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("input_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("target_config", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("last_failure_code", sa.String(length=64), nullable=True),
        sa.Column("last_error_summary", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("job_id", "trial_key", name="uq_evalops_trial_job_key"),
        sa.CheckConstraint(
            "method IN ('route_intent','search_memory','run_search','run_answer')",
            name="ck_evalops_trial_method",
        ),
        sa.CheckConstraint(
            "status IN ('queued','running','succeeded','failed','timed_out','cancelled')",
            name="ck_evalops_trial_status",
        ),
        sa.CheckConstraint(
            "max_retries BETWEEN 0 AND 3 AND retry_budget_used >= 0 "
            "AND timeout_seconds BETWEEN 10 AND 600 "
            "AND latest_attempt_no >= 0 AND fencing_token >= 0 AND method_version >= 1",
            name="ck_evalops_trial_bounds",
        ),
        sa.CheckConstraint(
            "(status = 'running' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL) "
            "OR (status <> 'running' AND lease_owner IS NULL AND lease_expires_at IS NULL)",
            name="ck_evalops_trial_lease",
        ),
    )
    op.create_index(
        "ix_evalops_trial_queued",
        "evalops_trial",
        ["job_id", "next_run_at", "created_at", "trial_id"],
        postgresql_where=sa.text("status = 'queued' AND cancel_requested = false"),
    )
    op.create_index(
        "ix_evalops_trial_lease",
        "evalops_trial",
        ["lease_expires_at"],
        postgresql_where=sa.text("status = 'running'"),
    )
    op.create_index("ix_evalops_trial_job_status", "evalops_trial", ["job_id", "status"])

    op.create_table(
        "evalops_trial_attempt",
        sa.Column(
            "trial_id",
            sa.Uuid(),
            sa.ForeignKey("evalops_trial.trial_id", name="fk_evalops_attempt_trial"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("attempt_no", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("fencing_token", sa.BigInteger(), nullable=False),
        sa.Column("worker_id", sa.String(length=128), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("failure_code", sa.String(length=64), nullable=True),
        sa.Column("error_summary", sa.Text(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("input_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("output_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("total_tokens", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.Column("cost_microusd", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("cost_unknown", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('running','succeeded','failed','timed_out','cancelled')",
            name="ck_evalops_attempt_status",
        ),
        sa.CheckConstraint(
            "attempt_no >= 1 AND fencing_token >= 1 AND input_tokens >= 0 "
            "AND output_tokens >= 0 AND total_tokens >= 0 AND cost_microusd >= 0 "
            "AND (latency_ms IS NULL OR latency_ms >= 0)",
            name="ck_evalops_attempt_nonneg",
        ),
    )

    op.create_table(
        "evalops_observation",
        sa.Column("trial_id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("attempt_no", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("fencing_token", sa.BigInteger(), nullable=False),
        sa.Column("method", sa.String(length=32), nullable=False),
        sa.Column("environment_valid", sa.Boolean(), nullable=False),
        sa.Column("observation_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("timeline_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "environment_manifest_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["trial_id", "attempt_no"],
            ["evalops_trial_attempt.trial_id", "evalops_trial_attempt.attempt_no"],
            name="fk_evalops_obs_attempt",
        ),
        sa.CheckConstraint(
            "method IN ('route_intent','search_memory','run_search','run_answer')",
            name="ck_evalops_obs_method",
        ),
        sa.CheckConstraint("attempt_no >= 1 AND fencing_token >= 1", name="ck_evalops_obs_bounds"),
    )


def downgrade():
    raise RuntimeError(
        "Restore a verified pre-upgrade backup to a new owned database; "
        "evaluation execution records are retained."
    )

"""Allow controlled_release and controlled_rollback snapshot actions on prompt_generation."""

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_prompt_snapshot", "prompt_generation", type_="check")
    op.create_check_constraint(
        "ck_prompt_snapshot",
        "prompt_generation",
        "(action = 'file' AND snapshot_no IS NULL) OR "
        "(action IN ('all','restore','controlled_release','controlled_rollback') "
        "AND snapshot_no > 0 AND snapshot_no IS NOT NULL)",
    )


def downgrade():
    op.drop_constraint("ck_prompt_snapshot", "prompt_generation", type_="check")
    op.create_check_constraint(
        "ck_prompt_snapshot",
        "prompt_generation",
        "(action = 'file' AND snapshot_no IS NULL) OR "
        "(action IN ('all','restore') AND snapshot_no > 0 AND snapshot_no IS NOT NULL)",
    )

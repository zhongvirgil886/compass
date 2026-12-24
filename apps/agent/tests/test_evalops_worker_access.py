"""Live authorization must finish successfully before an evaluation can start."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from compass_agent.evalops import worker
from compass_agent.evalops.queue import RECOVERABLE_FAILURE_CODES
from compass_agent.models.errors import ModelError


def _attempt(error: Exception | None, *, owns_trial: bool = True):
    trial = {
        "trial_id": uuid4(),
        "job_id": uuid4(),
        "tenant_id": uuid4(),
        "workspace_id": uuid4(),
        "actor_user_id": uuid4(),
        "timeout_seconds": 30,
        "latest_attempt_no": 2,
        "fencing_token": 7,
    }
    check = AsyncMock(side_effect=error) if error is not None else None
    factory = MagicMock()
    with (
        patch.object(worker, "Session") as session,
        patch.object(worker, "execute_trial_adapter") as adapter,
        patch.object(worker, "complete_trial_fenced", return_value=owns_trial) as finish,
        patch.object(worker, "cancel_job_trials") as cancel,
    ):
        asyncio.run(
            worker._run_one_trial(
                trial,
                engine=object(),
                closing=asyncio.Event(),
                access_check=check,
                model_service_factory=factory,
                settings=None,
                app_state=None,
            )
        )
    if check is not None:
        check.assert_awaited_once()
        assert check.await_args is not None
        context = check.await_args.args[0]
        assert context.purpose == "evalops"
        assert context.actor_user_id == trial["actor_user_id"]
        assert context.scope.tenant_id == trial["tenant_id"]
        assert context.scope.workspace_id == trial["workspace_id"]
    factory.assert_not_called()
    adapter.assert_not_called()
    tx = session.return_value.__enter__.return_value
    finish.assert_called_once()
    assert finish.call_args.args == (tx,)
    outcome = finish.call_args.kwargs
    assert outcome["trial_id"] == trial["trial_id"]
    assert outcome["attempt_no"] == trial["latest_attempt_no"]
    assert outcome["fencing_token"] == trial["fencing_token"]
    assert outcome["final_status"] == "failed"
    assert outcome["observation_payload"] is None
    assert outcome["usage"] == {}
    return trial, tx, outcome, cancel


@pytest.mark.parametrize(
    "error",
    [
        ModelError("authorization_unavailable", 503),
        TimeoutError("private upstream response"),
        ValueError("private upstream response"),
        None,
    ],
)
def test_unavailable_authorization_stops_dispatch_and_allows_retry(error):
    _, _, outcome, cancel = _attempt(error)
    assert outcome["failure_code"] in RECOVERABLE_FAILURE_CODES
    assert "private" not in outcome["error_summary"]
    cancel.assert_not_called()


@pytest.mark.parametrize("status", [401, 403])
def test_revoked_access_stops_siblings_in_same_transaction(status):
    trial, tx, outcome, cancel = _attempt(ModelError("forbidden", status))
    assert outcome["failure_code"] == "auth_revoked"
    assert outcome["failure_code"] not in RECOVERABLE_FAILURE_CODES
    cancel.assert_called_once_with(
        tx,
        tenant_id=trial["tenant_id"],
        workspace_id=trial["workspace_id"],
        job_id=trial["job_id"],
        reason="auth_revoked",
    )


def test_stale_authorization_result_cannot_cancel_active_job():
    _, _, _, cancel = _attempt(ModelError("forbidden", 403), owns_trial=False)
    cancel.assert_not_called()

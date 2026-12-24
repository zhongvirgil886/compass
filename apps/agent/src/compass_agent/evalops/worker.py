"""Async PostgreSQL EvalOps trial consumer with lease heartbeat and graceful shutdown."""

from __future__ import annotations

import asyncio
import logging
import socket
import time
from uuid import UUID, uuid4

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from compass_agent.evalops.adapters import execute_trial_adapter
from compass_agent.evalops.queue import (
    cancel_job_trials,
    claim_next_trials,
    complete_trial_fenced,
    release_worker_trials,
    renew_lease,
)
from compass_agent.models.errors import ModelError
from compass_agent.schemas import TenantScope, TrustedContext

logger = logging.getLogger(__name__)

LEASE_SECONDS = 60
HEARTBEAT_SECONDS = 15
POLL_INTERVAL_SECONDS = 1.0


def _classify_exception(exc: BaseException) -> tuple[str, str, str]:
    """Return (final_status, failure_code, summary)."""
    if isinstance(exc, TimeoutError):
        return "timed_out", "timeout", "试次执行超过单次超时上限"
    if isinstance(exc, ModelError):
        code = exc.code
        if code in ("forbidden", "unauthorized"):
            return "failed", "auth_revoked", "执行前权限复核未通过"
        if code == "model_rate_limited":
            return "failed", "upstream_429", "上游模型限流 (429)"
        if code in ("model_timeout",):
            return "timed_out", "timeout", "上游模型调用超时"
        if code in ("env_invalid", "contract_incompatible"):
            return "failed", code, f"环境或契约不可用 ({code})"
        return "failed", "upstream_5xx", f"上游服务异常 ({code})"
    if isinstance(exc, OSError):
        return "failed", "network_error", f"网络异常: {str(exc)[:180]}"
    return "failed", "upstream_5xx", f"执行异常: {str(exc)[:180]}"


async def _run_one_trial(
    trial: dict,
    *,
    engine,
    closing: asyncio.Event,
    access_check,
    model_service_factory,
    settings,
    app_state,
) -> None:
    trial_id: UUID = trial["trial_id"]
    attempt_no: int = int(trial["latest_attempt_no"])
    fencing_token: int = int(trial["fencing_token"])
    timeout_sec: int = int(trial["timeout_seconds"])

    context = TrustedContext(
        actor_user_id=trial["actor_user_id"],
        scope=TenantScope(
            kind="tenant",
            tenant_id=trial["tenant_id"],
            workspace_id=trial["workspace_id"],
        ),
        purpose="evalops",
    )

    # Validate live access before exposing any trial input to an adapter or model.
    try:
        await access_check(context)
    except Exception as exc:
        revoked = isinstance(exc, ModelError) and exc.status in (401, 403)
        with Session(engine) as tx, tx.begin():
            accepted = complete_trial_fenced(
                tx,
                trial_id=trial_id,
                attempt_no=attempt_no,
                fencing_token=fencing_token,
                final_status="failed",
                failure_code="auth_revoked" if revoked else "upstream_5xx",
                error_summary="工作区 EvalOps 权限已撤销"
                if revoked
                else "工作区权限复核服务暂不可用",
                observation_payload=None,
                timeline_payload=[],
                env_manifest={},
                usage={},
            )
            # A stale worker must not stop the job after another worker takes over.
            if accepted and revoked:
                cancel_job_trials(
                    tx,
                    tenant_id=trial["tenant_id"],
                    workspace_id=trial["workspace_id"],
                    job_id=trial["job_id"],
                    reason="auth_revoked",
                )
        return

    stop_hb = asyncio.Event()
    cancel_reason_box: dict[str, str | None] = {"kind": None}
    lease_deadline_mono = time.monotonic() + LEASE_SECONDS
    adapter_task = asyncio.create_task(
        asyncio.wait_for(
            execute_trial_adapter(
                trial=trial,
                context=context,
                model_service=model_service_factory(),
                settings=settings,
                app_state=app_state,
            ),
            timeout=timeout_sec,
        )
    )

    async def heartbeat() -> None:
        nonlocal lease_deadline_mono
        while not stop_hb.is_set() and not adapter_task.done():
            try:
                await asyncio.wait_for(stop_hb.wait(), timeout=HEARTBEAT_SECONDS)
                break
            except TimeoutError:
                pass
            if adapter_task.done():
                break
            try:
                still_owner, cancel_req = await asyncio.to_thread(
                    _renew_lease_sync, engine, trial_id, fencing_token
                )
                if cancel_req:
                    cancel_reason_box["kind"] = "user_cancel"
                    adapter_task.cancel()
                    return
                if not still_owner:
                    cancel_reason_box["kind"] = "lease_lost"
                    adapter_task.cancel()
                    return
                lease_deadline_mono = time.monotonic() + LEASE_SECONDS
            except SQLAlchemyError:
                # Tolerate transient DB errors until approaching lease expiry (-2s margin).
                if time.monotonic() >= lease_deadline_mono - 2.0:
                    logger.warning("evalops.heartbeat_lost trial_id=%s", trial_id)
                    cancel_reason_box["kind"] = "lease_lost"
                    adapter_task.cancel()
                    return

    hb_task = asyncio.create_task(heartbeat())
    try:
        outcome = await adapter_task
        with Session(engine) as tx, tx.begin():
            complete_trial_fenced(
                tx,
                trial_id=trial_id,
                attempt_no=attempt_no,
                fencing_token=fencing_token,
                final_status="succeeded",
                failure_code=None,
                error_summary=None,
                observation_payload=outcome.observation,
                timeline_payload=outcome.timeline,
                env_manifest=outcome.environment_manifest,
                usage={
                    "latency_ms": outcome.latency_ms,
                    "input_tokens": outcome.input_tokens,
                    "output_tokens": outcome.output_tokens,
                    "total_tokens": outcome.total_tokens,
                    "cost_microusd": outcome.cost_microusd,
                    "cost_unknown": outcome.cost_unknown,
                },
            )
    except asyncio.CancelledError:
        # On graceful shutdown or lease loss, never mark user_cancelled;
        # release_worker_trials (shutdown) or another worker (lease_lost) handles recovery.
        if not closing.is_set() and cancel_reason_box["kind"] == "user_cancel":
            with Session(engine) as tx, tx.begin():
                complete_trial_fenced(
                    tx,
                    trial_id=trial_id,
                    attempt_no=attempt_no,
                    fencing_token=fencing_token,
                    final_status="cancelled",
                    failure_code="user_cancelled",
                    error_summary="任务已收到取消信号",
                    observation_payload=None,
                    timeline_payload=[],
                    env_manifest={},
                    usage={},
                )
    except BaseException as exc:
        final_status, failure_code, summary = _classify_exception(exc)
        logger.warning(
            "evalops.trial_failed trial_id=%s code=%s err=%s", trial_id, failure_code, exc
        )
        with Session(engine) as tx, tx.begin():
            complete_trial_fenced(
                tx,
                trial_id=trial_id,
                attempt_no=attempt_no,
                fencing_token=fencing_token,
                final_status=final_status,
                failure_code=failure_code,
                error_summary=summary,
                observation_payload=None,
                timeline_payload=[],
                env_manifest={},
                usage={},
            )
    finally:
        stop_hb.set()
        hb_task.cancel()
        await asyncio.gather(hb_task, return_exceptions=True)


def _renew_lease_sync(engine, trial_id: UUID, fencing_token: int) -> tuple[bool, bool]:
    with Session(engine) as tx, tx.begin():
        return renew_lease(tx, trial_id, fencing_token, LEASE_SECONDS)


def _claim_sync(engine, worker_id: str, limit: int) -> list[dict]:
    with Session(engine) as tx, tx.begin():
        return claim_next_trials(tx, worker_id=worker_id, limit=limit, lease_seconds=LEASE_SECONDS)


async def consume_evalops_trials(
    *,
    engine,
    closing: asyncio.Event,
    access_check,
    model_service_factory,
    settings,
    app_state,
) -> None:
    """Background worker loop claiming and executing EvalOps trials up to configured concurrency."""
    worker_id = f"{socket.gethostname()[:48]}-{uuid4().hex[:8]}"
    max_conc = max(1, min(8, int(settings.compass_evalops_worker_concurrency)))
    inflight: set[asyncio.Task] = set()

    try:
        while not closing.is_set():
            done = {t for t in inflight if t.done()}
            for t in done:
                inflight.discard(t)
                try:
                    t.result()
                except Exception:
                    logger.exception("evalops.worker_task_unhandled")

            slots = max_conc - len(inflight)
            claimed: list[dict] = []
            if slots > 0:
                try:
                    claimed = await asyncio.to_thread(_claim_sync, engine, worker_id, slots)
                except SQLAlchemyError:
                    # DB may not be migrated yet (startup/test); retry next tick cleanly.
                    claimed = []
                except Exception:
                    logger.exception("evalops.claim_failed")
                    claimed = []

            for trial in claimed:
                task = asyncio.create_task(
                    _run_one_trial(
                        trial,
                        engine=engine,
                        closing=closing,
                        access_check=access_check,
                        model_service_factory=model_service_factory,
                        settings=settings,
                        app_state=app_state,
                    )
                )
                inflight.add(task)

            wait_sec = 0.2 if claimed else POLL_INTERVAL_SECONDS
            try:
                await asyncio.wait_for(closing.wait(), timeout=wait_sec)
            except TimeoutError:
                pass
    finally:
        for t in list(inflight):
            t.cancel()
        if inflight:
            await asyncio.gather(*inflight, return_exceptions=True)
        try:
            with Session(engine) as tx, tx.begin():
                release_worker_trials(tx, worker_id)
        except Exception:
            logger.warning("evalops.shutdown_release_skipped")

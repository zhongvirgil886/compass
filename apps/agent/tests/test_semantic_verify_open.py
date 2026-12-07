"""verify_open must re-check successful open results without hashing them."""

import asyncio
from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest
from compass_agent.models.errors import ModelError
from compass_agent.schemas import TenantScope, TrustedContext
from compass_agent.semantic import service as semantic_service
from compass_agent.semantic.service import open_digest
from compass_agent.tools.builtin import database_query as db_query_mod
from compass_agent.tools.builtin.database_query import DatabaseResult


def _verify_open_with(monkeypatch, live_result, *, fingerprint=None):
    run_id, session_id, offer_id, actor_id, conn_id = (uuid4() for _ in range(5))
    ctx = TrustedContext(
        actor_user_id=actor_id,
        scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
        purpose="chat",
    )
    offer_row = SimpleNamespace(
        kind="open",
        run_id=run_id,
        session_id=session_id,
        owner_id=actor_id,
        private_payload="enc",
    )

    @contextmanager
    def fake_tx():
        yield SimpleNamespace(get=lambda _cls, _oid: offer_row)

    store = SimpleNamespace(
        engine=object(),
        source_settings=object(),
        read_run=lambda _rid, _ctx: SimpleNamespace(id=run_id, session_id=session_id),
        transaction=fake_tx,
        private=SimpleNamespace(
            open=lambda _rid, _kind, _payload: {
                "connection": str(conn_id),
                "revision": 1,
                "query": {"sql": "SELECT 1"},
                "fingerprint": fingerprint,
                "fingerprint_format": "inline",
            }
        ),
    )
    monkeypatch.setattr(
        semantic_service,
        "DataConnections",
        lambda _eng, _cfg: SimpleNamespace(
            bindings_for_run=lambda _scope: [
                SimpleNamespace(connection_id=conn_id, workspace_id=None, revision=1)
            ]
        ),
    )

    async def fake_live(*_args, **_kwargs):
        return live_result

    monkeypatch.setattr(db_query_mod, "query_database_live", fake_live)
    ref = {"run": str(run_id), "offer": str(offer_id)}
    return asyncio.run(semantic_service.verify_open(store, ctx, ref))


def test_verify_open_accepts_successful_database_result(monkeypatch):
    # A plain (non-retail) connection marks results transient, so every successful
    # open SQL result reaches verify_open. DatabaseResult holds dict fields.
    result = DatabaseResult(
        id="live",
        columns=("failed_payments",),
        rows=((7,),),
        truncated=False,
        source_ref={"kind": "transient"},
    )
    assert _verify_open_with(monkeypatch, result, fingerprint=open_digest(result)) is True
    assert _verify_open_with(monkeypatch, result, fingerprint="stale") is False


def test_verify_open_maps_database_unavailable_to_503(monkeypatch):
    with pytest.raises(ModelError) as exc_info:
        _verify_open_with(monkeypatch, "database_unavailable")
    assert (exc_info.value.status, exc_info.value.code) == (
        503,
        "source_authorization_unavailable",
    )

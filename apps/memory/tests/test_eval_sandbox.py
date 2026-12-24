from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from compass_memory import eval_fixtures, main, maintenance, recall
from compass_memory.items import Scope
from fastapi.testclient import TestClient


def test_eval_workspace_regex_and_scope_resolution():
    tid = str(uuid4())
    base = f"eval:{tid}:1"
    assert eval_fixtures.validate_eval_base_workspace(base) == base

    for bad in ("prod-ws", "eval:", f"eval:{tid}", f"eval:{tid}:0", f"eval:{tid}:1:extra"):
        with pytest.raises(ValueError):
            eval_fixtures.validate_eval_base_workspace(bad)

    scope = Scope("t1", base, "u1")
    assert eval_fixtures._resolve_record_scope(scope, "current") == ("t1", base, "u1")
    assert eval_fixtures._resolve_record_scope(scope, "other_user") == ("t1", base, "u1:other")
    assert eval_fixtures._resolve_record_scope(scope, "other_workspace") == (
        "t1",
        f"{base}:ws",
        "u1",
    )
    assert eval_fixtures._resolve_record_scope(scope, "other_tenant") == (
        "t1:other",
        f"{base}:tn",
        "u1",
    )


def test_reference_time_relaxes_only_in_eval_mode():
    now = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    non_midnight = datetime(2026, 12, 15, 8, 30, tzinfo=UTC)

    with pytest.raises(ValueError):
        recall.reference_time(non_midnight, now, eval_mode=False)

    assert recall.reference_time(non_midnight, now, eval_mode=True) == non_midnight


def test_maintenance_skips_eval_workspaces():
    tid = str(uuid4())
    result = maintenance.maintain(Scope("t1", f"eval:{tid}:1", "system"), maintenance.TASKS)
    assert result == {"skipped": "eval_sandbox"}


def test_http_guard_rejects_prod_workspace_and_eval_ops(monkeypatch):
    monkeypatch.setenv("COMPASS_MEMORY_INTERNAL_TOKEN", "test-secret")
    client = TestClient(main.app)
    tid = str(uuid4())
    eval_ws = f"eval:{tid}:1"

    prod_headers = {
        "X-Compass-Internal-Token": "test-secret",
        "X-Compass-Tenant-Id": "t1",
        "X-Compass-Workspace-Id": "w-prod",
        "X-Compass-User-Id": "u1",
    }
    res_load = client.post(
        "/internal/v1/memory/eval-sandbox/load",
        headers=prod_headers,
        json={"records": []},
    )
    assert res_load.status_code == 403

    res_del = client.delete("/internal/v1/memory/eval-sandbox", headers=prod_headers)
    assert res_del.status_code == 403

    eval_headers = {
        "X-Compass-Internal-Token": "test-secret",
        "X-Compass-Tenant-Id": "t1",
        "X-Compass-Workspace-Id": eval_ws,
        "X-Compass-User-Id": "u1",
        "X-Compass-Actor-Role": "workspace_admin",
    }
    res_ops = client.get("/internal/v1/memory/ops/overview", headers=eval_headers)
    assert res_ops.status_code == 403


def test_load_and_cleanup_sql_isolation(monkeypatch):
    executed: list[tuple[str, dict | None]] = []

    class FakeResult:
        def __init__(self, rowcount=1):
            self.rowcount = rowcount

    class FakeDB:
        def execute(self, query, params=None):
            executed.append((query, params))
            return FakeResult(rowcount=2)

    @contextmanager
    def fake_connect():
        yield FakeDB()

    monkeypatch.setattr(eval_fixtures, "connect", fake_connect)

    tid = str(uuid4())
    base = f"eval:{tid}:1"
    scope = Scope("t1", base, "u1")

    req = eval_fixtures.EvalSandboxLoadRequest.model_validate(
        {
            "as_of": "2026-12-15T00:00:00Z",
            "records": [
                {
                    "item_id": "M21a",
                    "version": 1,
                    "content": "华南九月抽样周为 9 月 15 日至 21 日",
                    "memory_type": "entity_alias",
                    "scope_kind": "current",
                    "valid_from": "2026-11-01T00:00:00Z",
                },
                {
                    "item_id": "M28a",
                    "version": 1,
                    "content": "他人的私人记录",
                    "memory_type": "entity_alias",
                    "scope_kind": "other_user",
                },
                {
                    "item_id": "M29a",
                    "version": 1,
                    "content": "其他工作区记录",
                    "memory_type": "business_exception",
                    "scope_kind": "other_workspace",
                },
            ],
        }
    )
    resp = eval_fixtures.load_sandbox(scope, req)
    assert resp.loaded_count == 3
    assert len(resp.mapping) == 3
    assert {m.item_id for m in resp.mapping} == {"M21a", "M28a", "M29a"}

    # Verify bounded orphan soft-purge ran first
    assert "LIMIT 100" in executed[0][0]
    assert "updated_at < now() - interval '24 hours'" in executed[0][0]

    executed.clear()
    cleaned = eval_fixtures.cleanup_sandbox(scope)
    assert cleaned.purged_count == 2
    assert len(executed) == 1
    sql_text, params = executed[0]
    assert "workspace_id IN" in sql_text
    assert "user_id" not in sql_text
    assert params == {
        "base": base,
        "ws": f"{base}:ws",
        "tn": f"{base}:tn",
        "tenant": "t1",
        "other_tenant": "t1:other",
    }

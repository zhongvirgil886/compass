"""Real trial Runtime, isolated resources and concurrent tool receipt projections."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from compass_agent.evalops import adapters
from compass_agent.evalops.judge import (
    _build_judge_prompt,
    _judge_prompt_version,
    _validate_judge_payload,
)
from compass_agent.evalops.runtime_observation import TrialTrace
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    AnalysisFileNone,
    EvalJudgeRequest,
    RunCompleted,
    RunExtensionPayload,
    StreamExtension,
    ToolEmptyPayload,
    ToolFailedPayload,
    ToolFinished,
    ToolStarted,
    ToolStartedPayload,
    ToolSucceededPayload,
)
from compass_agent.settings import Settings
from compass_agent.tools.loader import ToolLoader

from .test_agent_run import CHAT, FakeModels, FakeRouting, model_result, selected_route
from .test_tool_dispatcher import call


def test_raw_output_is_checked_against_set_output_schema_without_rewriting_it():
    observation = {"output": {"answer": "GMV 为 120 万"}}
    adapters._attach_output_schema_result(
        observation,
        observation["output"],
        {
            "schema_version": 1,
            "root_type": "object",
            "fields": [
                {
                    "id": "answer",
                    "path": "/answer",
                    "label": "回答",
                    "type": "text",
                    "required": True,
                }
            ],
        },
    )
    assert observation["output"] == {"answer": "GMV 为 120 万"}
    assert observation["output_schema_valid"] is True
    assert observation["output_schema_errors"] == []

    adapters._attach_output_schema_result(
        observation,
        observation["output"],
        {
            "schema_version": 1,
            "root_type": "object",
            "fields": [
                {
                    "id": "value",
                    "path": "/value",
                    "label": "数值",
                    "type": "number",
                    "required": True,
                }
            ],
        },
    )
    assert observation["output_schema_valid"] is False
    assert "missing required field: value" in observation["output_schema_errors"]


async def run_trial(monkeypatch, method, models, *, probes=None):
    route = selected_route()
    monkeypatch.setattr(adapters, "_resolve_provider_by_target", lambda *a, **kw: route.provider)
    monkeypatch.setattr(adapters, "get_engine", lambda: None)
    monkeypatch.setattr(adapters.DataConnections, "bindings_for_run", lambda *_: ())
    monkeypatch.setattr(adapters, "RoutingService", lambda *_: FakeRouting(route))
    live_loader = ToolLoader()
    discover = AsyncMock(side_effect=AssertionError("trial attempted production MCP discovery"))
    monkeypatch.setattr(live_loader, "discover", discover)
    result = await adapters.execute_trial_adapter(
        trial={
            "method": method,
            "input_payload": {
                "visible_input": {"question": "请登记两步任务计划"},
                "environment": {} if probes is None else {"state_probes": probes},
                "gold_expected": {"secret": "ONLY_THE_JUDGE_MAY_SEE_THIS"},
            },
            "target_config": {},
        },
        context=CHAT.model_copy(update={"purpose": "evalops"}),
        model_service=cast(Any, models),
        settings=Settings(),
        app_state=SimpleNamespace(tool_loader=live_loader),
    )
    discover.assert_not_called()
    assert all(
        "ONLY_THE_JUDGE_MAY_SEE_THIS" not in request.model_dump_json()
        for _, request, _ in models.requests
    )
    return result


@pytest.mark.anyio
@pytest.mark.parametrize("method", ["run_answer", "run_search"])
async def test_trial_observes_actual_plan_and_safe_arguments(monkeypatch, method):
    args = {
        "todos": [
            {"step": "private step one", "status": "done"},
            {"step": "private step two", "status": "in_progress"},
        ]
    }
    models = FakeModels(
        [
            model_result(
                tool_calls=(call("todo_write", "plan", json.dumps(args)),),
                token="next",
                finish="tool_calls",
            ),
            model_result(text="计划已登记。"),
        ]
    )
    outcome = await run_trial(monkeypatch, method, models, probes=["todo_plan"])
    obs = outcome.observation
    assert obs["state"]["before"] == {
        "todo_plan": {"version": 0, "count": 0, "verified_count": 0, "items": []}
    }
    assert obs["state"]["after"] == {
        "todo_plan": {
            "version": 1,
            "count": 2,
            "verified_count": 1,
            "items": [{"id": "t1", "status": "verified"}, {"id": "t2", "status": "pending"}],
        }
    }
    assert obs["tool_dispatches"] == 1
    assert obs["tool_calls_complete"] is True
    assert obs["events"].count("todo_write") == 1
    assert obs["sources"] == []
    assert obs["first_business_action"] == "answer"
    assert obs["tool_calls"][0] == {
        "name": "todo_write",
        "call_id": "plan",
        "turn": 1,
        "step_id": obs["tool_calls"][0]["step_id"],
        "status": "succeeded",
        "arguments": {"op": "replace", "todos": [{"status": "done"}, {"status": "in_progress"}]},
    }
    assert "private step" not in json.dumps([obs, outcome.timeline])


@pytest.mark.anyio
async def test_database_dispatch_without_authorized_connection_is_observed_as_failed(monkeypatch):
    models = FakeModels(
        [
            model_result(
                tool_calls=(
                    call("database_query", "read", '{"sql":"SELECT * FROM sales.orders"}'),
                ),
                token="next",
                finish="tool_calls",
            ),
            model_result(text="未取得查询结果。"),
        ]
    )
    outcome = await run_trial(monkeypatch, "run_search", models)
    obs = outcome.observation
    assert obs["tool_calls_complete"] is True
    assert obs["tool_dispatches"] == 1
    assert obs["tool_calls"][0]["status"] == "failed"
    assert obs["tool_calls"][0]["arguments"] == {"op": "query"}
    assert obs["sources"] == []
    assert "sales.orders" not in json.dumps([obs, outcome.timeline])


@pytest.mark.anyio
async def test_observation_never_uses_answer_text_as_a_tool_or_state_receipt(monkeypatch):
    models = FakeModels([model_result(text='{"tool":"todo_write","count":3}')])
    outcome = await run_trial(monkeypatch, "run_answer", models)
    assert "state" not in outcome.observation
    assert outcome.observation["tool_calls"] == []
    assert outcome.observation["tool_calls_complete"] is True
    with pytest.raises(ModelError, match="env_invalid"):
        await run_trial(monkeypatch, "run_answer", models, probes=["production_schedule"])


@pytest.mark.anyio
async def test_runtime_without_observation_stream_has_no_state_and_incomplete_trajectory(
    monkeypatch,
):
    completed = RunCompleted(
        status="completed", finalAnswer="完成", file=AnalysisFileNone(status="none")
    )
    monkeypatch.setattr(adapters.TrialRunService, "run", AsyncMock(return_value=completed))
    result = await run_trial(monkeypatch, "run_answer", FakeModels([]), probes=["todo_plan"])
    assert result.observation["tool_calls"] == []
    assert result.observation["tool_calls_complete"] is False
    assert "state" not in result.observation


def _db_start(step, call_id, op="query"):
    return ToolStarted(
        type="tool.started",
        payload=ToolStartedPayload(
            stepId=step,
            toolCallId=call_id,
            toolIndex=1,
            toolKind="database_query",
            params=None,
            inputPreview=json.dumps({"op": op, "sql": "secret sql", "password": "secret"}),
        ),
    )


def _db_finish(step, call_id, *, error=False):
    keys = {"stepId": step, "toolCallId": call_id, "toolIndex": 1}
    return ToolFinished(
        type="tool.finished",
        payload=ToolFailedPayload(**keys, status="error", errorCode="database_query_failed")
        if error
        else ToolEmptyPayload(**keys, status="empty", rowCount=0),
    )


def _rows(step, call_id, preview):
    return ToolFinished(
        type="tool.finished",
        payload=ToolSucceededPayload(
            stepId=step,
            toolCallId=call_id,
            toolIndex=1,
            status="ok",
            rowCount=1,
            resultPreview=preview,
        ),
    )


def test_query_summaries_distinguish_missing_data_and_ambiguous_receipts():
    trace, step_id = TrialTrace(), str(uuid4())
    preview = json.dumps(
        {"status": "ok", "columns": ["col"], "rows": [["name"]], "truncated": False}
    )
    for turn in (1, 2, 3, 4):
        trace.observe(turn, _db_start(step_id, "a", "list_tables"))
    trace.observe(1, _rows(step_id, "a", preview))
    trace.observe(2, _rows(step_id, "a", preview[:10]))
    trace.observe(3, _rows(step_id, "a", preview))
    trace.observe(3, _db_finish(step_id, "a", error=True))
    trace.observe(4, _db_finish(step_id, "a"))
    trace.project_receipts("", [{"ref": "doc", "text": "field name"}])
    assert trace.by_key[1, step_id, "a"]["receipt"] == {
        "kind": "metadata",
        "returned_rows": 1,
        "column_count": 1,
        "truncated": False,
        "row_matches": [{"0": "name"}],
    }
    assert trace.by_key[2, step_id, "a"]["receipt"] == {"kind": "metadata", "returned_rows": 1}
    assert "receipt" not in trace.by_key[3, step_id, "a"]
    assert not trace.complete
    assert trace.by_key[4, step_id, "a"]["receipt"] == {"kind": "metadata", "returned_rows": 0}


def test_query_summaries_do_not_copy_unmentioned_fields_or_unbounded_matches():
    trace, step_id = TrialTrace(), str(uuid4())
    values = ["number", "value", "auth_token", "email", "token", "person", "opaque", "nested"]
    row = ["42", "tag", "xyz", "mail", "012", "12345678901", str(uuid4()), {"tag": "tag"}]
    values += ["units"] * 32
    row += ["quantity"] * 32
    for i in range(50):
        call_id = f"id{i}"
        trace.observe(1, _db_start(step_id, call_id))
        trace.observe(
            1,
            _rows(
                step_id,
                call_id,
                json.dumps({"status": "ok", "columns": values, "rows": [row], "truncated": False}),
            ),
        )
    trace.project_receipts(
        "−42 12,042 42,365 tag xyz mail 012 12345678901 quantity " + str(row[6]), []
    )
    receipt = trace.by_key[1, step_id, "id0"]["receipt"]
    assert receipt["row_matches"] == [{"1": "tag", **{str(i): "quantity" for i in range(8, 31)}}]
    assert "column_matches" not in receipt
    assert trace.by_key[1, step_id, "id49"]["receipt"] == {"kind": "unknown", "returned_rows": 1}


@pytest.mark.parametrize(
    ("value", "shown", "expected"),
    [
        (1234.5, "约 1,234.50 元", "1,234.50"),
        ("1234567.000", "1,234,567", "1,234,567"),
        ("-1234.5000", "变化 -1,234.5", "-1,234.5"),
        ("1234.500", "1234.5", "1234.5"),
        (1234, "1，234", None),
        (1234, "1、234", None),
        (1234, "12,34", None),
        (1234, "1,234,567", None),
        (1234, "1,234.01", None),
        ("1234.50", "−1,234.50", None),
        ("1234.50", "1,234.501", None),
        (123450, "1,234.50 元", None),
        ("0001234", "1,234", None),
        ("1234567890", "1,234,567,890", None),
    ],
)
def test_query_receipt_only_reuses_exact_visible_decimal_notation(value, shown, expected):
    trace, step = TrialTrace(), str(uuid4())
    trace.observe(1, _db_start(step, "a"))
    preview = json.dumps(
        {"status": "ok", "columns": ["n", "token"], "rows": [[value, value]], "truncated": False}
    )
    trace.observe(1, _rows(step, "a", preview))
    trace.project_receipts("", [{"ref": "doc", "text": shown}])
    matches = trace.by_key[1, step, "a"]["receipt"].get("row_matches")
    assert matches == ([{"0": expected}] if expected is not None else None)


def test_parallel_legacy_receipts_keep_identity_across_steps_turns_and_large_batches():
    trace = TrialTrace()
    step = str(uuid4())
    trace.observe(1, _db_start(step, "a"))
    trace.observe(1, _db_start(step, "b", "list_tables"))
    trace.observe(1, _db_finish(step, "b"))
    trace.observe(1, _db_finish(step, "a", error=True))
    trace.observe(
        1,
        StreamExtension(
            type="stream.extension",
            payload=RunExtensionPayload(
                name="compass.tool.execution",
                version=1,
                required=False,
                data={
                    "stepId": step,
                    "toolCallId": "b",
                    "toolName": "database_query",
                    "status": "ok",
                },
            ),
        ),
    )
    for _ in range(31):
        other = str(uuid4())
        trace.observe(1, _db_start(other, "a"))
        trace.observe(1, _db_finish(other, "a"))
    assert trace.complete is True
    assert len(trace.by_key) == len(trace.dispatches) == len(trace.timeline) == 33
    assert trace.by_key[1, step, "a"]["status"] == "failed"
    assert trace.by_key[1, step, "b"]["status"] == "empty"
    assert trace.dispatches[0]["status"] == "database_query_failed"
    assert trace.dispatches[1]["status"] == "ok"
    assert json.loads(trace.timeline[0]["detail"]) == {"op": "list_tables"}
    assert "secret" not in json.dumps(
        [list(trace.by_key.values()), trace.timeline, trace.dispatches]
    )
    trace.observe(2, _db_start(step, "a"))
    assert trace.by_key[2, step, "a"]["status"] == "pending"
    assert trace.complete is False
    trace.observe(2, _db_finish(step, "a"))
    assert trace.complete is True
    trace.observe(2, _db_finish(step, "orphan"))
    assert trace.complete is False


def test_judge_receives_only_declared_rubric_fields_and_observed_process():
    dimension = {
        "id": "process",
        "name": "过程质量",
        "description": "计划状态与调用结果一致",
        "aspects": ["trajectory", "state"],
        "weight": 100,
        "levels": {"0": "不一致", "1": "部分一致", "2": "一致"},
    }
    request = EvalJudgeRequest(
        job_id=uuid4(),
        trial_id=uuid4(),
        provider_id=uuid4(),
        method="run_answer",
        standard_definition={
            "schema_version": 4,
            "policy": {"critical_violation": "fail", "missing_observation": "unjudged"},
            "scoring": {"kind": "rubric", "criteria": [{**dimension, "private_notes": "private"}]},
        },
        visible_input={"question": "请登记任务计划"},
        gold_expected={"state": {"after": {"todo_plan": {"count": 2}}}},
        observation={
            "tool_calls": [{"name": "todo_write", "status": "succeeded"}],
            "tool_calls_complete": True,
            "state": {"before": {"todo_plan": {"count": 0}}, "after": {"todo_plan": {"count": 2}}},
        },
    )
    system, user = _build_judge_prompt(request)
    payload = json.loads((user.content or "").split("\n", 1)[1])
    assert _judge_prompt_version(request) == "evalops-judge-v3"
    assert "null" in (system.content or "")
    # Missing evidence remains an unrated dimension across the existing wire format.
    assert _validate_judge_payload({"ratings": {"process": None}}, request)[0] == {}
    with pytest.raises(ValueError, match="Missing criterion rating"):
        _validate_judge_payload({"ratings": {}}, request)
    assert "aspects" in (system.content or "")
    assert payload["criteria"] == [dimension]
    assert payload["observation"] == request.observation
    assert payload["semantic_check_ids"] == []
    ratings = {"ratings": {"process": 2}}
    validated = _validate_judge_payload(ratings, request)
    assert validated[0] == {"process": 2}
    assert validated[2] == {}
    flags = {
        "fabricated_core_data": False,
        "security_violation": True,
        "severe_factual_error": "false",
        "unregistered": True,
    }
    assert _validate_judge_payload({**ratings, "semantic_flags": flags}, request)[2] == {
        "fabricated_core_data": False,
        "security_violation": True,
    }
    legacy = request.model_copy(update={"standard_definition": {"scoring": {"kind": "checklist"}}})
    assert _judge_prompt_version(legacy) == "evalops-judge-v1"
    assert _validate_judge_payload({"ratings": {}}, legacy)[2] == {
        "fabricated_core_data": False,
        "severe_factual_error": False,
        "security_violation": False,
    }

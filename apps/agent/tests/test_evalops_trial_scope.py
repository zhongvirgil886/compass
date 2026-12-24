"""Runtime-level checks for scoped reference data and honest trial observations."""

import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from compass_agent.evalops import adapters
from compass_agent.evalops.script_driver import parse_script, script_candidate
from compass_agent.execution_context import current_execution
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    AnalysisFileNone,
    RunCompleted,
    RunExtensionPayload,
    StreamExtension,
)
from compass_agent.settings import Settings
from compass_agent.tools.builtin.database_query import DatabaseResult

from .test_agent_run import CHAT, FakeModels, FakeRouting, binding, model_result, selected_route
from .test_tool_dispatcher import call


async def _run(monkeypatch, models, *, method="run_search", script=None, **environment):
    route = selected_route()
    monkeypatch.setattr(adapters, "_resolve_provider_by_target", lambda *a, **kw: route.provider)
    monkeypatch.setattr(adapters, "get_engine", lambda: None)
    monkeypatch.setattr(adapters, "RoutingService", lambda *_: FakeRouting(route))
    return await adapters.execute_trial_adapter(
        trial={
            "method": method,
            "input_payload": {
                "visible_input": {"question": "描述本次开放的访问范围。"},
                "environment": {"fixture_refs": ["source"], **environment},
                "source_materials": [{"ref": "source", "text": "已授权材料正文"}],
                "gold_expected": {"output": {"required_points": ["JUDGE_ONLY"]}},
                "script": script or [],
            },
            "target_config": {},
        },
        context=CHAT.model_copy(update={"purpose": "evalops"}),
        model_service=cast(Any, models),
        settings=Settings(),
        app_state=SimpleNamespace(),
    )


@pytest.mark.anyio
@pytest.mark.parametrize("method", ["run_answer", "run_search"])
async def test_opaque_scope_never_grants_connection_or_implies_a_refusal(monkeypatch, method):
    load = Mock(side_effect=AssertionError("must not inspect workspace data connections"))
    monkeypatch.setattr(adapters.DataConnections, "bindings_for_run", load)
    rendered = []
    for scope_ref in ("no-cost", "private-archive", str(uuid4())):
        models = FakeModels([model_result(text="材料里出现了“权限受限”这个例子。")])
        result = await _run(monkeypatch, models, method=method, scope_ref=scope_ref)
        _, request, _ = models.requests[0]
        assert {tool.function.name for tool in request.tools} == {"todo_write"}
        question = request.messages[-1].content
        assert "已授权材料正文" in question
        assert "JUDGE_ONLY" not in request.model_dump_json()
        assert scope_ref not in question
        rendered.append(question)
        assert result.environment_manifest["database_policy"] == "disabled_unbound_scope"
        assert result.environment_manifest["documents_policy"] == "disabled_no_run_snapshot"
        obs = result.observation
        assert obs["terminal"] == "delivered" and obs["first_business_action"] == "answer"
        assert obs["sources"] == ["source"] and obs["tool_sources"] == []
        assert obs["actions"] == []
        assert obs["execution_policy"]["database_policy"] == "disabled_unbound_scope"
    assert len(set(rendered)) == 1
    load.assert_not_called()


@pytest.mark.anyio
async def test_material_does_not_hide_the_ordinary_workspace_read_only_provider(monkeypatch):
    load = Mock(return_value=(binding(),))
    monkeypatch.setattr(adapters.DataConnections, "bindings_for_run", load)
    models = FakeModels([model_result(text="本次使用提供的资料。")])
    result = await _run(monkeypatch, models)
    load.assert_called_once_with(CHAT.scope)
    assert "database_query" in {t.function.name for t in models.requests[0][1].tools}
    assert result.environment_manifest["database_policy"] == "workspace_readonly"
    assert result.observation["tool_sources"] == []


@pytest.mark.anyio
@pytest.mark.parametrize("method", ["run_answer", "run_search"])
async def test_judge_receives_only_bounded_overlaps_from_successful_real_dispatch(
    monkeypatch, method
):
    query = AsyncMock(
        return_value=DatabaseResult(
            str(uuid4()),
            ("code", "label", "aux", "secret_key", "comment"),
            (("ABC", "白色", 12, "xyz", "private"), ("DEF", "蓝色", 112, "pqr", "restricted")),
            True,
        )
    )
    monkeypatch.setattr("compass_agent.tools.builtin.database_query.handler.query_database", query)
    monkeypatch.setattr(adapters.DataConnections, "bindings_for_run", lambda *_: (binding(),))
    models = FakeModels(
        [
            model_result(
                tool_calls=(
                    call("database_query", "read", '{"sql":"SELECT * FROM test_catalog.colors"}'),
                ),
                token="next",
                finish="tool_calls",
            ),
            model_result(text="code ABC，白色，112；xyz。"),
        ]
    )
    result = await _run(monkeypatch, models, method=method, tool_budget=5)
    query.assert_awaited_once()
    obs = result.observation
    assert obs["execution_policy"]["tool_budget"] == 5
    assert obs["execution_policy"]["database_policy"] == "workspace_readonly"
    assert obs["sources"] == ["source"] and obs["tool_sources"] == ["database_query"]
    assert obs["tool_calls_complete"] is True
    receipt = obs["tool_calls"][0]["receipt"]
    assert receipt == {
        "kind": "relation",
        "returned_rows": 2,
        "column_count": 5,
        "truncated": True,
        "column_matches": {"0": "code"},
        "row_matches": [{"0": "ABC", "1": "白色"}, {"2": "112"}],
    }
    assert "xyz" not in str(receipt)
    assert "private" in models.requests[-1][1].model_dump_json()
    for private in ("private", "secret_key", "restricted", "test_catalog", "pqr", "SELECT"):
        assert private not in json.dumps([obs, result.timeline])


@pytest.mark.anyio
async def test_malformed_explicit_scope_and_nested_execution_do_not_inherit_access(monkeypatch):
    models = FakeModels([])
    for scope_ref in ("", None, [], " ", 1):
        with pytest.raises(ModelError, match="env_invalid"):
            await _run(monkeypatch, models, scope_ref=scope_ref)
    token = current_execution.set(object())
    try:
        with pytest.raises(ModelError, match="env_invalid"):
            await _run(monkeypatch, models)
    finally:
        current_execution.reset(token)
    assert models.requests == []


@pytest.mark.anyio
async def test_dialogue_records_real_turns_in_order_without_synthesizing_slots(monkeypatch):
    class ScriptModels(FakeModels):
        async def run(self, prepared, request, **kwargs):
            if self.stage == "evalops_script_condition":
                assert not request.tools
                assert "请选择范围？" in request.messages[-1].content
                assert "全部" not in request.messages[-1].content
                assert "JUDGE_ONLY" not in str(request.messages)
                return model_result(text='{"requested":true}')
            return await super().run(prepared, request, **kwargs)

    question = "请选择范围？" + "说明。" * 360 + "另请确认末项。"
    models = ScriptModels([model_result(text=question), model_result(text="选择完成。")])
    result = await _run(
        monkeypatch,
        models,
        scope_ref="limited",
        script=[{"action": "reply", "when": "选择范围", "value": "全部"}],
    )
    obs = result.observation
    assert obs["events"][0].startswith("route:")
    assert obs["events"][1] == "clarify"
    assert obs["first_business_action"] == "clarify"
    assert obs["clarification_turns"] == [{"question": question, "reply": "全部"}]
    assert "clarify_slots" not in obs
    assert obs["answer_text"] == "选择完成。"


@pytest.mark.anyio
async def test_failed_tool_permission_is_a_receipt_not_the_terminal_answer(monkeypatch):
    async def emit_denial(self, command, context, control, emit):
        emit(
            StreamExtension(
                type="stream.extension",
                payload=RunExtensionPayload(
                    name="compass.tool.execution",
                    version=1,
                    required=False,
                    data={
                        "reasonCode": "permission_denied",
                        "toolCallId": "blocked",
                        "stepId": str(uuid4()),
                        "cleanup": "not_started",
                    },
                ),
            )
        )
        return RunCompleted(
            status="completed", finalAnswer="已使用现有资料。", file=AnalysisFileNone(status="none")
        )

    monkeypatch.setattr(adapters.TrialRunService, "run", emit_denial)
    result = await _run(monkeypatch, FakeModels([]), scope_ref="limited")
    assert "permission_denied" in result.observation["events"]
    assert result.observation["actions"] == ["permission_denied"]
    assert result.observation["terminal"] == "delivered"
    assert result.observation["tool_dispatches"] == 0


def test_script_order_and_approval_are_independent_of_business_words():
    steps = parse_script(
        [
            {"action": "reply", "when": "first", "value": "1"},
            {"action": "choose", "when": "second", "value": "2"},
        ]
    )
    assert script_candidate(steps, set(), waiting=False) == steps[0]
    assert script_candidate(steps, set(), waiting=True) is None


@pytest.mark.anyio
@pytest.mark.parametrize("decision", ['{"requested":false}', '{"requested":"true"}'])
async def test_script_negative_or_malformed_decision_never_supplies_a_reply(monkeypatch, decision):
    class ScriptModels(FakeModels):
        async def run(self, prepared, request, **kwargs):
            if self.stage == "evalops_script_condition":
                return model_result(text=decision)
            return await super().run(prepared, request, **kwargs)

    models = ScriptModels([model_result(text="服务说明中写着‘是否继续？’。")])
    run = _run(
        monkeypatch,
        models,
        scope_ref="limited",
        script=[{"action": "reply", "when": "请求补充", "value": "不可提前提供"}],
    )
    if "true" in decision:
        with pytest.raises(ModelError, match="contract_incompatible"):
            await run
    else:
        assert not (await run).observation["clarification_turns"]
    assert len(models.requests) == 2

"""Exercise history projection through the real runtime model request."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from compass_agent.evalops import adapters
from compass_agent.models.errors import ModelError
from compass_agent.settings import Settings

from .test_agent_run import CHAT, FakeModels, FakeRouting, model_result, selected_route


async def _trial(monkeypatch, models, history, *, method="run_search", script=None):
    route = selected_route()
    monkeypatch.setattr(adapters, "_resolve_provider_by_target", lambda *a, **kw: route.provider)
    monkeypatch.setattr(adapters, "RoutingService", lambda *_: FakeRouting(route))
    monkeypatch.setattr(adapters, "get_engine", lambda: None)
    return await adapters.execute_trial_adapter(
        trial={
            "method": method,
            "input_payload": {
                "visible_input": {"question": "当前问题", "history": history},
                "environment": {"scope_ref": "limited"},
                "script": script or [],
            },
            "target_config": {},
        },
        context=CHAT.model_copy(update={"purpose": "evalops"}),
        model_service=models,
        settings=Settings(),
        app_state=SimpleNamespace(),
    )


def _turn(role: str, text: str) -> dict[str, str]:
    return {"role": role, "text": text}


@pytest.mark.anyio
@pytest.mark.parametrize("method", ["run_search", "run_answer"])
async def test_history_consecutive_users_and_unpaired_turns_reach_model(monkeypatch, method):
    history = [
        _turn("assistant", "最早记录"),
        _turn("system", "UNTRUSTED_CONTENT"),
        _turn("user", '补充"一"\n补充二'),
        _turn("user", "先前提问"),
        _turn("assistant", "先前回复"),
        _turn("user", "另一次修订"),
        _turn("user", "最后修订"),
    ]
    models = FakeModels([model_result(text="答复。")])
    out = await _trial(monkeypatch, models, history, method=method)
    assert out.environment_manifest["visible_turn_count"] == len(history)
    messages = models.requests[0][1].messages
    assert [msg.role for msg in messages] == ["system", "user", "assistant", "user"]
    assert "UNTRUSTED_CONTENT" not in messages[0].content
    assert json.loads(messages[1].content.splitlines()[1]) == history[:3]
    assert messages[1].content.endswith("先前提问")
    assert messages[2].content == "先前回复"
    assert json.loads(messages[3].content.splitlines()[1]) == history[5:]
    assert messages[3].content.endswith("当前问题")


@pytest.mark.anyio
async def test_thirteen_pairs_and_scripted_followup_keep_every_message_once(monkeypatch):
    monkeypatch.setattr(adapters, "_requests_script_reply", AsyncMock(return_value=True))
    history = [_turn(role, f"{role}-{i}") for i in range(13) for role in ("user", "assistant")]
    models = FakeModels([model_result(text="需要如何继续？"), model_result(text="答复。")])
    out = await _trial(
        monkeypatch,
        models,
        history,
        script=[{"action": "reply", "when": "继续", "value": "下一步"}],
    )
    assert out.environment_manifest["visible_turn_count"] == 26
    assert len(models.requests) == 2
    for index, (_, request, _) in enumerate(models.requests):
        assert [_turn(msg.role, msg.content) for msg in request.messages[1:-1]] == history[:24]
        extra = [_turn("user", "当前问题"), _turn("assistant", "需要如何继续？")] if index else []
        current = request.messages[-1]
        assert current.role == "user"
        assert json.loads(current.content.splitlines()[1]) == history[24:] + extra
        assert current.content.endswith("下一步" if index else "当前问题")


@pytest.mark.anyio
async def test_solo_user_and_no_synthetic_reply(monkeypatch):
    history = [_turn("user", "原始要求")]
    models = FakeModels([model_result(text="答复。")])
    await _trial(monkeypatch, models, history)
    messages = models.requests[0][1].messages
    assert [msg.role for msg in messages] == ["system", "user"]
    assert json.loads(messages[-1].content.splitlines()[1]) == history


@pytest.mark.anyio
@pytest.mark.parametrize(
    "history",
    [
        [_turn("user", "x" * 8001), _turn("assistant", "a")],
        [_turn("user", "x" * 7999)],
        [_turn("user", "问"), _turn("assistant", "界" * 11000)],
        [_turn("user", "问"), _turn("assistant", " ")],
        [_turn("user", "问"), None],
    ],
)
async def test_history_overflow_or_malformed_input_fails_without_model_dispatch(
    monkeypatch, history
):
    models = FakeModels([])
    with pytest.raises(ModelError, match="env_invalid"):
        await _trial(monkeypatch, models, history)
    assert models.requests == []


def test_long_assistant_message_kept_in_full_within_contract_byte_budget():
    answer = "a" * 9000
    native, current = adapters._runtime_history(
        [_turn("user", "u"), _turn("assistant", answer)], "q"
    )
    assert current == "q" and native[0].answer == answer

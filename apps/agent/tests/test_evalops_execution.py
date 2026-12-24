"""Unit tests for Lesson 39 EvalOps execution engine, cost accounting, script driver and judge."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from compass_agent.evalops.cost import compute_cost_microusd, provider_has_pricing
from compass_agent.evalops.judge import (
    _parse_json_object,
    _validate_judge_payload,
    run_llm_judge,
    validate_v4_judge_contract,
)
from compass_agent.evalops.script_driver import parse_script, script_candidate
from compass_agent.evalops.worker import _classify_exception
from compass_agent.models.entities import Provider
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    CallResponse,
    EvalJudgeRequest,
    EvalTrialBatchRequest,
    EvalTrialSubmissionItem,
    ModelUsage,
    TenantScope,
    TrustedContext,
)
from compass_agent.settings import Settings
from pydantic import SecretStr


def _make_provider(*, api_model: str = "gpt-6.3-astra", generation_profile=None) -> Provider:
    now = datetime.now(UTC)
    return Provider(
        id=uuid4(),
        catalog_id=f"openai/{api_model}",
        vendor="openai",
        api_model=api_model,
        sdk_model=f"openai/{api_model}",
        alias=api_model,
        kind="llm",
        adapter="litellm_chat",
        base_url="https://example.invalid/v1",
        api_key_ciphertext="enc",
        generation_profile=generation_profile,
        enabled=True,
        chat_visible=False,
        version=1,
        binding_version=1,
        created_at=now,
        updated_at=now,
        updated_by=uuid4(),
    )


def test_judge_http_contract_requires_v4_standard_and_raw_output_gold():
    base = EvalJudgeRequest(
        job_id=uuid4(),
        trial_id=uuid4(),
        provider_id=uuid4(),
        method="run_answer",
        standard_definition={"schema_version": 4},
        visible_input={"question": "测试"},
        observation={"output": "答案"},
        gold_expected={"output": "答案"},
    )
    validate_v4_judge_contract(base)

    with pytest.raises(ModelError, match="validation_failed"):
        validate_v4_judge_contract(base.model_copy(update={"standard_definition": {}}))
    with pytest.raises(ModelError, match="validation_failed"):
        validate_v4_judge_contract(base.model_copy(update={"gold_expected": {}}))


def test_cost_calculation_prefers_autonomy_profile_and_flags_unknown():
    settings = Settings()
    priced_provider = _make_provider(
        api_model="custom-priced",
        generation_profile={
            "analysis_budget": {
                "input_tokens": 128000,
                "output_tokens": 4096,
                "input_microusd": 3,
                "output_microusd": 12,
            }
        },
    )
    assert provider_has_pricing(priced_provider, settings) is True
    cost, unknown = compute_cost_microusd(
        priced_provider, input_tokens=1000, output_tokens=500, settings=settings
    )
    assert cost == 1000 * 3 + 500 * 12
    assert unknown is False

    unpriced = _make_provider(api_model="nonexistent-unpriced-model-xyz", generation_profile=None)
    assert provider_has_pricing(unpriced, settings) is False
    cost2, unknown2 = compute_cost_microusd(
        unpriced, input_tokens=1000, output_tokens=500, settings=settings
    )
    assert cost2 == 0
    assert unknown2 is True


def test_script_driver_matches_conditional_steps_in_order():
    raw_script = [
        {"when": "若追问口径", "action": "reply", "text": "按净GMV口径计算"},
        {"when": "若继续确认", "action": "choose", "text": "选华东区"},
        {"when": "等待确认", "action": "cancel", "text": "取消任务"},
    ]
    steps = parse_script(raw_script)
    assert len(steps) == 3

    consumed: set[int] = set()
    s0 = script_candidate(steps, consumed, waiting=False)
    assert s0 is not None and s0.index == 0 and s0.action == "reply"
    consumed.add(s0.index)
    assert script_candidate(steps, consumed, waiting=False) == steps[1]
    s2 = script_candidate(steps, consumed, waiting=True)
    assert s2 is not None and s2.index == 2 and s2.action == "cancel"


def test_judge_payload_validation_strict_dimensions_and_semantic_checks():
    req = EvalJudgeRequest(
        job_id=uuid4(),
        trial_id=uuid4(),
        provider_id=uuid4(),
        method="run_answer",
        standard_definition={
            "scoring": {
                "kind": "rubric",
                "criteria": [
                    {"id": "accuracy", "name": "准确性", "weight": 50},
                    {"id": "clarity", "name": "清晰度", "weight": 50},
                ],
            }
        },
        visible_input={"question": "华东区GMV是多少？"},
        observation={"answer_text": "华东区净GMV为100万[1]。"},
        gold_expected={
            "checks": [
                {"id": "chk_sem_1", "evaluator": "semantic_judge", "title": "口径说明完整"},
            ]
        },
    )

    fenced = """```json
    {
      "ratings": {"accuracy": 2, "clarity": "N/A"},
      "assessments": {
        "chk_sem_1": {"evaluator": "semantic_judge", "passed": true, "basis": "已说明净GMV口径"}
      },
      "semantic_flags": {
        "fabricated_core_data": false,
        "severe_factual_error": false,
        "security_violation": false
      },
      "e04_matches": {
        "matchedRequiredPointIndices": [0, 1],
        "matchedForbiddenClaimIndices": []
      },
      "confidence": 0.92,
      "rationale": "数据与口径准确",
      "evidence_refs": ["obs:answer_text"]
    }
    ```"""
    parsed = _parse_json_object(fenced)
    ratings, assessments, flags, _e03, e04, conf, rationale, refs = _validate_judge_payload(
        parsed, req
    )
    assert ratings == {"accuracy": 2, "clarity": "N/A"}
    assert assessments["chk_sem_1"]["passed"] is True
    assert flags["fabricated_core_data"] is False
    assert e04["matchedRequiredPointIndices"] == [0, 1]
    assert conf == pytest.approx(0.92)
    assert rationale == "数据与口径准确"
    assert refs == ["obs:answer_text"]

    # Missing criterion must fail validation.
    with pytest.raises(ValueError, match="Missing criterion rating"):
        _validate_judge_payload({"ratings": {"accuracy": 2}}, req)

    # Missing semantic_judge check must fail validation.
    with pytest.raises(ValueError, match="semantic_judge assessment"):
        _validate_judge_payload({"ratings": {"accuracy": 2, "clarity": 1}, "assessments": {}}, req)


def _judge_scenario():
    provider = _make_provider(
        api_model="gpt-6.3-astra",
        generation_profile={
            "analysis_budget": {
                "input_tokens": 128000,
                "output_tokens": 4096,
                "input_microusd": 2,
                "output_microusd": 8,
            }
        },
    )
    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    ctx = TrustedContext(
        actor_user_id=uuid4(),
        scope=scope,
        purpose="evalops",
    )
    req = EvalJudgeRequest(
        job_id=uuid4(),
        trial_id=uuid4(),
        provider_id=provider.id,
        method="run_answer",
        standard_definition={
            "scoring": {"kind": "rubric", "criteria": [{"id": "accuracy", "weight": 100}]}
        },
        visible_input={"question": "测试"},
        observation={"answer_text": "答案"},
        gold_expected={},
    )

    bad_resp = CallResponse(
        kind="generate",
        call_id=uuid4(),
        provider_id=provider.id,
        config_version=1,
        status="completed",
        duration_ms=100,
        requested_model="gpt-6.3-astra",
        response_model="gpt-6.3-astra",
        text="not-valid-json",
        usage=ModelUsage(input_tokens=100, output_tokens=20),
    )
    good_resp = CallResponse(
        kind="generate",
        call_id=uuid4(),
        provider_id=provider.id,
        config_version=1,
        status="completed",
        duration_ms=120,
        requested_model="gpt-6.3-astra",
        response_model="gpt-6.3-astra",
        text='{"ratings": {"accuracy": 2}, "confidence": 0.91, "rationale": "通过"}',
        usage=ModelUsage(input_tokens=110, output_tokens=30),
    )
    return provider, ctx, req, bad_resp, good_resp


def test_run_llm_judge_retries_schema_error_and_accumulates_full_cost():
    provider, ctx, req, bad_resp, good_resp = _judge_scenario()
    scope = ctx.scope
    assert isinstance(scope, TenantScope)

    mock_service = MagicMock()
    mock_service.prepare = AsyncMock(return_value=SimpleNamespace())
    mock_service.run = AsyncMock(side_effect=[bad_resp, good_resp])

    recorded: list[tuple[int, int]] = []

    def fake_record(
        _tx, *, job_id, tenant_id, workspace_id, tokens, cost_microusd, check_execution_budget
    ):
        assert tenant_id == scope.tenant_id
        assert workspace_id == scope.workspace_id
        recorded.append((tokens, cost_microusd))
        return None

    fake_session = MagicMock()
    fake_session.__enter__.return_value = fake_session
    fake_session.__exit__.return_value = None
    fake_session.get.return_value = provider
    fake_session.begin.return_value.__enter__.return_value = None
    fake_session.begin.return_value.__exit__.return_value = None

    with (
        patch("compass_agent.evalops.judge.Session", return_value=fake_session),
        patch("compass_agent.evalops.judge.get_engine", return_value=MagicMock()),
        patch("compass_agent.evalops.judge.record_judge_usage", side_effect=fake_record),
        patch("compass_agent.evalops.judge.supported_parameters", return_value=None),
    ):
        res = asyncio.run(
            run_llm_judge(req, context=ctx, model_service=mock_service, settings=Settings())
        )

    assert res.ratings == {"accuracy": 2}
    # Both attempt 1 (failed schema) and attempt 2 (succeeded) tokens & cost are accumulated!
    assert res.input_tokens == 210
    assert res.output_tokens == 50
    assert res.total_tokens == 260
    assert res.cost_microusd == 210 * 2 + 50 * 8
    assert res.cost_unknown is False
    assert recorded == [(260, 210 * 2 + 50 * 8)]


@pytest.mark.parametrize(
    ("failure", "elapsed", "second_deadline", "code"),
    [
        ("receipt", 60, None, "model_timeout"),
        ("exception", 55, None, "model_timeout"),
        ("timeout", 60, None, "judge_timeout"),
        ("invalid", 59, None, "judge_schema_invalid"),
        ("receipt", 5, 66, None),
        ("exception", 32, 75, None),
        ("timeout", 1, 61.5, None),
    ],
)
def test_judge_retries_within_total_deadline_and_tracks_uncertain_cost(
    failure, elapsed, second_deadline, code
):
    provider, ctx, req, invalid, success = _judge_scenario()
    failed = invalid.model_copy(
        update={
            "status": "failed",
            "error_code": "model_timeout",
            "upstream_outcome_unknown": True,
            "text": "",
            "usage": ModelUsage(input_tokens=100),
        }
    )
    service = MagicMock()
    service.prepare = AsyncMock(return_value=SimpleNamespace())
    now = 0.0

    async def advance(delay):
        nonlocal now
        now += delay

    async def invoke(*args, **kwargs):
        if now:
            return success
        await advance(elapsed)
        if failure == "exception":
            raise ModelError("model_timeout", 503)
        if failure == "timeout":
            raise TimeoutError()
        return invalid if failure == "invalid" else failed

    service.run = AsyncMock(side_effect=invoke)
    clock = SimpleNamespace(time=lambda: now)
    timer = SimpleNamespace(get_running_loop=lambda: clock, sleep=AsyncMock(side_effect=advance))
    with (
        patch("compass_agent.evalops.judge.asyncio", timer),
        patch("compass_agent.evalops.judge.random.uniform", return_value=1.0),
        patch("compass_agent.evalops.judge.Session") as session,
        patch("compass_agent.evalops.judge.get_engine", return_value=MagicMock()),
        patch("compass_agent.evalops.judge.record_judge_usage", return_value=None) as record,
        patch("compass_agent.evalops.judge.supported_parameters", return_value=None),
    ):
        session.return_value.__enter__.return_value.get.return_value = provider
        call = run_llm_judge(req, context=ctx, model_service=service, settings=Settings())
        if code:
            with pytest.raises(ModelError) as exc:
                asyncio.run(call)
            assert exc.value.code == code
            timer.sleep.assert_not_awaited()
        else:
            outcome = asyncio.run(call)
            assert outcome.cost_unknown is True
            assert outcome.ratings == {"accuracy": 2}
    expected = [60.0] if second_deadline is None else [60.0, second_deadline]
    assert [c.kwargs["deadline"] for c in service.prepare.await_args_list] == expected
    assert service.run.await_count == len(expected)
    # Settle each reported token once, even if the final result is unusable.
    inputs = (100 if failure in ("receipt", "invalid") else 0) + (110 if not code else 0)
    outputs = (20 if failure == "invalid" else 0) + (30 if not code else 0)
    if inputs or outputs:
        record.assert_called_once()
        assert record.call_args.kwargs["tokens"] == inputs + outputs
        assert record.call_args.kwargs["cost_microusd"] == inputs * 2 + outputs * 8
    else:
        record.assert_not_called()


def test_worker_exception_classification_and_batch_schema():
    assert _classify_exception(TimeoutError())[0:2] == ("timed_out", "timeout")
    assert _classify_exception(ModelError("model_rate_limited", 429))[0:2] == (
        "failed",
        "upstream_429",
    )
    assert _classify_exception(ModelError("forbidden", 403))[0:2] == ("failed", "auth_revoked")
    assert _classify_exception(ModelError("env_invalid", 422))[0:2] == ("failed", "env_invalid")

    batch = EvalTrialBatchRequest(
        job_id=uuid4(),
        max_concurrency=4,
        max_tokens=100_000,
        max_cost_microusd=1_000_000,
        trials=[
            EvalTrialSubmissionItem(
                trial_id=uuid4(),
                trial_key="item:1:repeat:1",
                method="route_intent",
                method_version=1,
                input_payload={"visible_input": {"question": "hi"}},
                target_config={"e01_mode": "jev_with_flash"},
            )
        ],
    )
    assert len(batch.trials) == 1


def test_jev_only_routing_does_not_fallback_to_flash():
    from compass_agent.routing.service import RoutingService

    calls: list[str] = []

    class FakeRepo:
        def routing_provider(self, role: str, _configured=None):
            calls.append(role)
            if role == "jev":
                raise ModelError("model_unavailable", 503)
            raise AssertionError("flash provider must not be called under jev_only")

    models = SimpleNamespace(repository=FakeRepo())
    svc = RoutingService(models, settings=Settings())
    cmd = SimpleNamespace(call_id=uuid4(), input=SimpleNamespace(messages=[]))
    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    ctx = TrustedContext(actor_user_id=uuid4(), scope=scope, purpose="evalops")
    with pytest.raises(ModelError, match="intent_unavailable"):
        asyncio.run(svc.select_route(cmd, ctx, routing_mode_override="jev_only"))
    assert calls == ["jev"]


def test_worker_graceful_shutdown_does_not_mark_user_cancelled():
    from compass_agent.evalops.worker import _run_one_trial

    started = asyncio.Event()
    closing = asyncio.Event()

    async def slow_adapter(**_kwargs):
        started.set()
        await asyncio.sleep(30)

    trial = {
        "trial_id": uuid4(),
        "job_id": uuid4(),
        "tenant_id": uuid4(),
        "workspace_id": uuid4(),
        "actor_user_id": uuid4(),
        "method": "route_intent",
        "method_version": 1,
        "input_payload": {"visible_input": {"question": "hi"}},
        "target_config": {},
        "timeout_seconds": 30,
        "latest_attempt_no": 1,
        "fencing_token": 1,
    }

    fake_session = MagicMock()
    fake_session.__enter__.return_value = fake_session
    fake_session.__exit__.return_value = None
    fake_session.begin.return_value.__enter__.return_value = None
    fake_session.begin.return_value.__exit__.return_value = None

    complete_mock = MagicMock()

    async def run_shutdown():
        with (
            patch("compass_agent.evalops.worker.execute_trial_adapter", side_effect=slow_adapter),
            patch("compass_agent.evalops.worker.Session", return_value=fake_session),
            patch("compass_agent.evalops.worker.renew_lease", return_value=(True, False)),
            patch("compass_agent.evalops.worker.complete_trial_fenced", complete_mock),
        ):
            task = asyncio.create_task(
                _run_one_trial(
                    trial,
                    engine=MagicMock(),
                    closing=closing,
                    access_check=AsyncMock(return_value=None),
                    model_service_factory=MagicMock(),
                    settings=Settings(),
                    app_state=SimpleNamespace(),
                )
            )
            await started.wait()
            closing.set()
            task.cancel()
            await task

    asyncio.run(run_shutdown())
    # During graceful shutdown, worker must NOT write user_cancelled;
    # release_worker_trials handles requeuing it cleanly on shutdown.
    complete_mock.assert_not_called()


def test_resolve_provider_by_target_reads_provider_id_key():
    from compass_agent.evalops.adapters import _resolve_provider_by_target

    chosen = _make_provider(api_model="gpt-6.3-astra")
    chosen.chat_visible = True
    fake_session = MagicMock()
    fake_session.__enter__.return_value = fake_session
    fake_session.__exit__.return_value = None
    fake_session.get.return_value = chosen

    with (
        patch("compass_agent.evalops.adapters.Session", return_value=fake_session),
        patch("compass_agent.evalops.adapters.get_engine", return_value=MagicMock()),
    ):
        found = _resolve_provider_by_target({"provider_id": str(chosen.id)})

    assert found is chosen
    fake_session.get.assert_called_once_with(Provider, chosen.id)


def test_e01_flash_only_skips_jev_and_calls_flash_only():
    from compass_agent.evalops.adapters import run_route_intent_adapter

    flash = _make_provider(api_model="gpt-6.1-flash")
    roles_looked_up: list[str] = []

    def fake_find(role: str, _settings):
        roles_looked_up.append(role)
        if role == "flash":
            return flash
        raise AssertionError("JEV must not be looked up under flash_only")

    flash_resp = CallResponse(
        kind="generate",
        call_id=uuid4(),
        provider_id=flash.id,
        config_version=1,
        status="completed",
        duration_ms=80,
        requested_model="gpt-6.1-flash",
        response_model="gpt-6.1-flash",
        text='{"scene_id":"SC-01"}',
        usage=ModelUsage(input_tokens=60, output_tokens=20),
    )
    mock_service = MagicMock()
    mock_service.prepare = AsyncMock(return_value=SimpleNamespace())
    mock_service.run = AsyncMock(return_value=flash_resp)

    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    ctx = TrustedContext(actor_user_id=uuid4(), scope=scope, purpose="evalops")
    trial = {
        "trial_id": uuid4(),
        "input_payload": {"visible_input": {"question": "看下华东区本周GMV"}},
        "target_config": {"e01_mode": "flash_only"},
    }
    with patch("compass_agent.evalops.adapters._find_routing_provider", side_effect=fake_find):
        outcome = asyncio.run(
            run_route_intent_adapter(
                trial=trial,
                context=ctx,
                model_service=mock_service,
                settings=Settings(),
            )
        )
    assert roles_looked_up == ["flash"]
    assert outcome.observation["final"]["scene_id"] == "SC-01"
    assert outcome.observation["final"]["fallback_reason"] == "flash_only"


@pytest.mark.parametrize("cleanup_status,vector_used", [(200, True), (503, True), (200, False)])
def test_e02_keeps_content_refs_local_and_maps_only_recalled_versions(cleanup_status, vector_used):
    from compass_agent.evalops.adapters import run_search_memory_adapter

    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    ctx = TrustedContext(actor_user_id=uuid4(), scope=scope, purpose="evalops")
    record = {"item_id": "A", "memory_type": "user_preference", "content": "单位用万元"}
    records = [{**record, "version": 2}, {**record, "version": 1, "status": "superseded"}]
    fixtures = [{**r, "content_ref": f"ref-{r['version']}"} for r in records]
    trial_id = uuid4()
    trial = {
        "trial_id": trial_id,
        "tenant_id": scope.tenant_id,
        "input_payload": {
            "environment": {
                "retrieval": {"query": "金额单位", "memory_types": ["user_preference"]}
            },
            "memory_fixtures": fixtures,
        },
    }
    physical_id = str(uuid4())
    mapping = [{"id": physical_id, "item_id": "A", "version": 2}]
    requests: list[httpx.Request] = []

    def reply(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/load"):
            return httpx.Response(200, json={"mapping": mapping, "loaded_count": 2})
        if request.url.path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "items": [{"id": physical_id, "version": 2}],
                    "trace": {
                        "vector_used": vector_used,
                        "channel_hits": {"vector": 1},
                        "candidates": [{"channels": {"vector": 1}}],
                    },
                    "match_stage": "hybrid" if vector_used else "lexical",
                },
            )
        return httpx.Response(cleanup_status, json={"purged_count": 2})

    client = httpx.AsyncClient(transport=httpx.MockTransport(reply))
    settings = Settings(
        memory_api_url="https://memory.invalid", compass_memory_internal_token=SecretStr("test")
    )
    vectors = [[float(index)] * 1024 for index in (1, 2, 3)]
    with (
        patch("compass_agent.evalops.adapters.httpx.AsyncClient", return_value=client),
        patch("compass_agent.evalops.adapters.get_engine"),
        patch("compass_agent.evalops.adapters.embeddings.embed", return_value=vectors) as embed,
    ):
        if cleanup_status != 200 or not vector_used:
            with pytest.raises(
                ModelError, match="upstream_5xx" if vector_used else "embedding_unavailable"
            ):
                asyncio.run(run_search_memory_adapter(trial=trial, context=ctx, settings=settings))
            assert requests[-1].method == "DELETE"
            return
        result = asyncio.run(run_search_memory_adapter(trial=trial, context=ctx, settings=settings))

    load, search, cleanup = requests
    embed.assert_awaited_once()
    assert embed.await_args is not None
    assert embed.await_args.args[2] == ["金额单位", "单位用万元", "单位用万元"]
    assert json.loads(load.content)["records"] == [
        dict(record, embedding=vector) for record, vector in zip(records, vectors[1:], strict=True)
    ]
    assert json.loads(search.content)["embedding"] == vectors[0]
    assert json.loads(search.content)["memory_types"] == ["user_preference"]
    assert "embedding" not in fixtures[0]
    assert result.observation["vector_used"] is True
    assert result.observation["vector_candidates"] == 1
    assert result.environment_manifest["embedded_records"] == 2
    assert result.cost_unknown
    assert all(r.headers["X-Compass-Workspace-Id"] == f"eval:{trial_id}:1" for r in requests)
    assert cleanup.method == "DELETE"
    assert cleanup.url.path == "/internal/v1/memory/eval-sandbox"
    assert fixtures[0]["content_ref"] == "ref-2"
    assert result.observation["items"][0]["item_id"] == "A"
    assert result.observation["content_refs"] == ["ref-2"]


def test_prompt_snapshot_context_pins_published_prompts():
    from compass_agent.evalops.adapters import _prompt_snapshot_context
    from compass_agent.prompt_assets import prompt_text
    from compass_agent.promptops.reader import VersionedPrompt

    fake_session = MagicMock()
    fake_session.__enter__.return_value = fake_session
    fake_session.__exit__.return_value = None

    with (
        patch("compass_agent.evalops.adapters.Session", return_value=fake_session),
        patch("compass_agent.evalops.adapters.get_engine", return_value=MagicMock()),
        patch(
            "compass_agent.evalops.adapters.PromptReader.published_paths",
            return_value=frozenset({"custom/test.md"}),
        ),
        patch(
            "compass_agent.evalops.adapters.PromptReader.load_exact",
            return_value=(VersionedPrompt("custom/test.md", 2, "abc", "PINNED PROMPT BODY\n"),),
        ),
    ):
        with _prompt_snapshot_context(42):
            assert prompt_text("custom/test.md") == "PINNED PROMPT BODY"


def test_unavailable_experiment_target_never_falls_back():
    from compass_agent.evalops.adapters import (
        _resolve_prompt_snapshot_text,
        _resolve_provider_by_target,
    )

    with (
        patch("compass_agent.evalops.adapters.Session") as session,
        patch("compass_agent.evalops.adapters.get_engine"),
        patch("compass_agent.evalops.adapters.PromptReader.pin_snapshot", side_effect=LookupError),
    ):
        tx = session.return_value.__enter__.return_value
        requested = _make_provider()
        for enabled, visible in [(False, True), (True, False)]:
            requested.enabled, requested.chat_visible = enabled, visible
            tx.get.return_value = requested
            assert _resolve_provider_by_target({"provider_id": str(requested.id)}) is None
        tx.scalar.assert_not_called()
        with pytest.raises(ModelError, match="env_invalid"):
            _resolve_prompt_snapshot_text(25)


def test_evaluation_isolates_personal_memory_and_selects_only_visible_references():
    from compass_agent.evalops.adapters import _isolated_settings, _trial_materials

    settings = Settings(compass_memory_enabled=True)
    assert not _isolated_settings(settings, {}).compass_memory_enabled
    assert settings.compass_memory_enabled
    with pytest.raises(ModelError, match="env_invalid"):
        _isolated_settings(settings, {"memory_policy": "enabled"})
    item = {"ref": "doc", "text": "public"}
    env = {"fixture_refs": ["doc"]}
    assert _trial_materials({"source_materials": [item]}, env) == [item]
    assert _trial_materials({"gold": {"ref": "doc"}}, env) == []
    for invalid in [
        [item, item],
        [{**item, "ref": "unapproved"}],
        [{**item, "gold": "private"}],
        [{**item, "text": "x" * 4001}],
    ]:
        with pytest.raises(ModelError, match="env_invalid"):
            _trial_materials({"source_materials": invalid}, env)

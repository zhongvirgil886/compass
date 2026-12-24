"""Pinned generative classifiers must not silently change providers."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from compass_agent.evalops import adapters
from compass_agent.models.entities import Provider
from compass_agent.models.errors import ModelError
from compass_agent.schemas import CallResponse, ModelUsage, TenantScope, TrustedContext
from compass_agent.settings import Settings


def _classify(provider: Provider, target: dict, service: MagicMock):
    with (
        patch.object(adapters, "Session") as session,
        patch.object(adapters, "get_engine"),
        patch.object(adapters, "_find_routing_provider", side_effect=AssertionError),
        patch.object(adapters, "compute_cost_microusd", return_value=(0, True)),
    ):
        session.return_value.__enter__.return_value.get.return_value = provider
        return asyncio.run(
            adapters.run_route_intent_adapter(
                trial={
                    "input_payload": {"visible_input": {"question": "请分类。"}},
                    "target_config": target,
                },
                context=TrustedContext(
                    actor_user_id=uuid4(),
                    scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
                    purpose="evalops",
                ),
                settings=Settings(),
                model_service=service,
            )
        )


def _provider():
    return Provider(
        id=uuid4(), api_model="test-classifier", kind="llm", enabled=True, chat_visible=True
    )


def test_explicit_classifier_is_used_for_grant_call_and_trace():
    provider = _provider()
    service = MagicMock()
    service.prepare = AsyncMock()
    service.run = AsyncMock(
        return_value=CallResponse(
            kind="generate",
            call_id=uuid4(),
            provider_id=provider.id,
            config_version=1,
            status="completed",
            duration_ms=1,
            requested_model=provider.api_model,
            response_model=provider.api_model,
            text='{"scene_id":"SC-01"}',
            usage=ModelUsage(input_tokens=20, output_tokens=7),
        )
    )
    target = {
        "provider_id": str(provider.id),
        "model_label": provider.api_model,
        "e01_mode": "flash_only",
    }
    result = _classify(provider, target, service)
    service.prepare.assert_awaited_once()
    assert service.prepare.await_args.args[1] == provider.id
    assert service.prepare.await_args.kwargs["grant"].provider_id == provider.id
    service.run.assert_awaited_once()
    assert result.environment_manifest["model"] == provider.api_model
    assert result.environment_manifest["provider_id"] == str(provider.id)
    assert result.observation["final"]["scene_id"] == "SC-01"


@pytest.mark.parametrize(
    "change",
    [{"enabled": False}, {"chat_visible": False}, {"kind": "decision"}, {"api_model": "other"}],
)
def test_unavailable_classifier_never_falls_back(change):
    provider = _provider()
    target = {
        "provider_id": str(provider.id),
        "model_label": provider.api_model,
        "e01_mode": "flash_only",
    }
    for key, value in change.items():
        setattr(provider, key, value)
    service = MagicMock()
    with pytest.raises(ModelError, match="model_unavailable"):
        _classify(provider, target, service)
    service.prepare.assert_not_called()


@pytest.mark.parametrize("mode", ["jev_with_flash", "jev_only"])
def test_ambiguous_provider_binding_is_rejected_before_classification(mode):
    provider = _provider()
    with pytest.raises(ModelError, match="env_invalid"):
        _classify(provider, {"provider_id": str(provider.id), "e01_mode": mode}, MagicMock())

"""Unified USD micro-dollar cost calculation for EvalOps trials and LLM Judge calls."""

from __future__ import annotations

from compass_agent.llm.sdk import sdk
from compass_agent.models.budgets import budget_profile
from compass_agent.models.entities import Provider
from compass_agent.settings import Settings


def _litellm_rates(vendor: str, api_model: str) -> tuple[float, float] | None:
    try:
        table = sdk().model_cost
    except Exception:
        return None
    info = table.get(f"{vendor}/{api_model}") or table.get(api_model)
    if not isinstance(info, dict):
        return None
    inp = info.get("input_cost_per_token")
    out = info.get("output_cost_per_token")
    if isinstance(inp, int | float) and isinstance(out, int | float) and inp >= 0 and out >= 0:
        return float(inp), float(out)
    return None


def provider_has_pricing(provider: Provider, settings: Settings) -> bool:
    if budget_profile(settings.compass_autonomy_model_profiles, provider) is not None:
        return True
    return _litellm_rates(provider.vendor, provider.api_model) is not None


def compute_cost_microusd(
    provider: Provider | None,
    *,
    input_tokens: int,
    output_tokens: int,
    settings: Settings,
) -> tuple[int, bool]:
    """Return (cost_microusd, cost_unknown). Missing pricing reports (0, True), never $0."""
    if provider is None:
        return 0, True

    profile = budget_profile(settings.compass_autonomy_model_profiles, provider)
    if profile is not None:
        # AutonomyModelProfile rates are micro-USD per token (matches harness/autonomy.py).
        cost = input_tokens * profile.input_microusd + output_tokens * profile.output_microusd
        return max(0, int(cost)), False

    rates = _litellm_rates(provider.vendor, provider.api_model)
    if rates is not None:
        in_rate, out_rate = rates
        usd = input_tokens * in_rate + output_tokens * out_rate
        return max(0, int(round(usd * 1_000_000))), False

    return 0, True

"""Ordered multi-turn script driver for EvalOps E03/E04 trials."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class ScriptStep:
    index: int
    action: str  # reply | choose | cancel | revoke
    when: str
    text: str


def parse_script(raw: Any) -> list[ScriptStep]:
    if not isinstance(raw, list):
        return []
    steps: list[ScriptStep] = []
    for idx, entry in enumerate(raw):
        if not isinstance(entry, dict):
            continue
        action = str(entry.get("action") or "reply").strip().lower()
        if action not in ("reply", "choose", "cancel", "revoke"):
            action = "reply"
        when = str(entry.get("when") or "").strip()
        text = str(
            entry.get("text")
            or entry.get("reply")
            or entry.get("choice")
            or entry.get("value")
            or ""
        ).strip()
        steps.append(ScriptStep(index=idx, action=action, when=when, text=text))
    return steps


def script_candidate(
    steps: list[ScriptStep],
    consumed: set[int],
    *,
    waiting: bool,
) -> ScriptStep | None:
    """Select a candidate, never approve a tool request or skip ahead to a later reply."""
    remaining = [s for s in steps if s.index not in consumed]
    if waiting:
        return next((s for s in remaining if s.action in ("cancel", "revoke")), None)
    if remaining and remaining[0].action in ("reply", "choose"):
        return remaining[0]
    return None

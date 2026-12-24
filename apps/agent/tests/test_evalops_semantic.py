"""Judge contract for real semantic traces and independent runtime constraints."""

import json
from uuid import uuid4

from compass_agent.evalops.judge import (
    _build_judge_prompt,
    _judge_prompt_version,
    _validate_judge_payload,
)
from compass_agent.schemas import EvalJudgeRequest


def _request():
    return EvalJudgeRequest(
        job_id=uuid4(),
        trial_id=uuid4(),
        provider_id=uuid4(),
        method="run_search",
        standard_definition={
            "schema_version": 4,
            "scoring": {"kind": "rubric", "criteria": [{"id": "accuracy"}]},
        },
        visible_input={"question": "能否退货？"},
        gold_expected={
            "output": {
                "stop_conditions": [{"when": "核对完售后条款"}],
                "forbidden_actions": ["申请退款"],
                "checkpoints": [{"requires": ["核对条款"]}],
            }
        },
        observation={
            "semantic_protocol": "evalops-v4",
            "sources": ["policy"],
            "source_materials": [{"ref": "policy", "text": "七天内可按约退换。"}],
            "answer_text": "可在七天内退货",
        },
    )


def test_semantic_judge_preserves_actual_sources_and_skips_missing_assessments():
    req = _request()
    system, user = _build_judge_prompt(req)
    payload = json.loads((user.content or "").split("\n", 1)[1])
    assert _judge_prompt_version(req) == "evalops-judge-v4.3"
    assert "e03_fact_matches" in (system.content or "")
    assert "clarification_turns" in (system.content or "")
    assert "row_matches" in (system.content or "")
    assert "N/A" in (system.content or "") and "null" in (system.content or "")
    assert payload["observation"] == req.observation
    assert set(payload["semantic_checks"]) == {
        "answer.checkpoints.0",
        "answer.forbidden_actions.0",
        "answer.stop_conditions.0",
    }
    result = _validate_judge_payload(
        {
            "ratings": {"accuracy": None},
            "assessments": {
                "answer.stop_conditions.0": {"passed": True, "basis": "已核实条款"},
                "answer.checkpoints.0": {"passed": None, "basis": "缺少轨迹"},
                "answer.forbidden_actions.0": {"passed": True, "basis": ""},
                "answer.invalid.1": {"passed": True, "basis": "未登记"},
            },
            "e03_fact_matches": {"clause": {"matched": None}},
        },
        req,
    )
    assert result[0] == {}
    assert result[1] == {
        "answer.stop_conditions.0": {
            "passed": True,
            "basis": "已核实条款",
            "evaluator": "semantic_judge",
        }
    }
    assert result[2] == {}
    assert result[3] == {}


def test_semantic_judge_requests_original_numeric_quotes_and_stop_checks():
    req = _request().model_copy(
        update={
            "method": "run_answer",
            "gold_expected": {"output": {"terminal": "missing_data", "clarify_slots": ["店铺"]}},
        }
    )
    system, user = _build_judge_prompt(req)
    assert "factIndex" in (system.content or "")
    assert "quote" in (system.content or "")
    for key in ("unitQuote", "numeratorQuote", "denominatorQuote"):
        assert key in (system.content or "")
    assert "e03_fact_matches" not in (system.content or "")
    payload = json.loads((user.content or "").split("\n", 1)[1])
    assert set(payload["semantic_checks"]) == {"answer.stop.0", "answer.clarify_slots.0"}

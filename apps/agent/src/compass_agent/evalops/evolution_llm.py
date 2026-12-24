"""Stateless LLM-backed Badcase Diagnosis and Prompt/Skill Candidate Generation for Evolution."""

from __future__ import annotations

import asyncio
import difflib
import json
import logging
import re
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from compass_agent import schemas as dto
from compass_agent.context_ops.entities import ContextDecisionSummary
from compass_agent.database import get_engine
from compass_agent.evalops.evolution_assets import (
    list_published_prompt_assets,
    read_published_prompt_asset,
    validate_whitelisted_candidate,
)
from compass_agent.llm.capabilities import capabilities, supported_parameters
from compass_agent.llm.policy import LogicalPolicy
from compass_agent.models import EvalGrant
from compass_agent.models.entities import Provider
from compass_agent.models.errors import ModelError
from compass_agent.models.service import ModelService
from compass_agent.promptops import catalog
from compass_agent.promptops.guardrails import normalize_for_diff
from compass_agent.promptops.reader import PromptReader
from compass_agent.runtime.entities import AgentRun, AgentSession, AgentStep
from compass_agent.schemas import ChatMessage, GenerateInput, TenantScope, TrustedContext
from compass_agent.settings import Settings

logger = logging.getLogger(__name__)

DIAGNOSE_TIMEOUT_SECONDS = 50.0
GENERATE_TIMEOUT_SECONDS = 100.0
LOW_CONFIDENCE_THRESHOLD = 0.70

FAILURE_TYPES = frozenset({"intent", "semantic", "retrieval", "sql", "reasoning", "tool", "output"})
ROOT_CAUSE_CATEGORIES = frozenset({"prompt", "skill", "tool", "semantic_data", "model", "runtime"})
SEVERITIES = frozenset({"low", "medium", "high", "critical"})


def _parse_json_object(raw: str) -> dict[str, Any]:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no_json_object")
    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("not_json_dict")
    return parsed


def _require_llm_provider(provider_id: UUID) -> Provider:
    """Strictly require an enabled general-purpose LLM provider (NEVER JEV decision model)."""
    with Session(get_engine()) as tx:
        provider = tx.get(Provider, provider_id)
        if provider is None or not provider.enabled:
            raise ModelError("model_unavailable", 503)
        if provider.kind != "llm":
            raise ModelError("invalid_parameters", 422)
        return provider


async def _invoke_structured_llm(
    *,
    provider: Provider,
    messages: list[ChatMessage],
    max_tokens: int,
    timeout_seconds: float,
    stage: str,
    context: TrustedContext,
    model_service: ModelService,
    settings: Settings,
) -> tuple[dict[str, Any], str]:
    model_caps = capabilities("llm", provider.vendor, provider.api_model)
    params_supported = supported_parameters(provider.vendor, provider.api_model)
    is_reasoning = bool(model_caps.reasoning_efforts)
    use_temp = not is_reasoning and (params_supported is None or "temperature" in params_supported)
    use_json = (
        provider.vendor == "deepseek"
        or params_supported is None
        or "response_format" in params_supported
    )
    gen_kwargs: dict[str, Any] = {
        "messages": messages,
        "max_tokens": max_tokens,
    }
    if use_temp:
        gen_kwargs["temperature"] = 0.2 if stage == "evalops_evolution_generate" else 0.0
    if use_json:
        gen_kwargs["output_format"] = "json"
    gen_input = GenerateInput(**gen_kwargs)

    loop = asyncio.get_running_loop()
    total_deadline = loop.time() + timeout_seconds
    model_label = provider.api_model

    for attempt in range(2):
        remaining = total_deadline - loop.time()
        if remaining < 5.0:
            break
        call_id = uuid4()
        grant = EvalGrant(
            actor_user_id=context.actor_user_id,
            scope=context.scope,
            call_id=call_id,
            provider_id=provider.id,
            kind="generate",
        )
        model_service.stage = stage
        try:
            prepared = await model_service.prepare(
                call_id,
                provider.id,
                gen_input,
                context,
                deadline=loop.time() + min(remaining, timeout_seconds * 0.75),
                grant=grant,
            )
            result = await model_service.run(
                prepared,
                gen_input,
                logical_policy=LogicalPolicy(max_attempts=1),
            )
        except ModelError as exc:
            if (
                exc.code == "capability_not_supported"
                and attempt == 0
                and (gen_input.temperature is not None or gen_input.output_format is not None)
            ):
                gen_input = gen_input.model_copy(
                    update={"temperature": None, "output_format": "text"}
                )
                continue
            if attempt == 0 and exc.code in {
                "model_rate_limited",
                "model_unavailable_upstream",
                "model_timeout",
                "upstream_network_error",
            }:
                await asyncio.sleep(0.6)
                continue
            raise
        if result.response_model:
            model_label = result.response_model
        if result.status != "completed" or not result.text:
            if attempt == 0:
                await asyncio.sleep(0.5)
                continue
            raise ModelError(result.error_code or "model_failed", 503)
        try:
            return _parse_json_object(result.text), model_label
        except (ValueError, json.JSONDecodeError):
            if attempt == 0:
                gen_input = gen_input.model_copy(
                    update={
                        "messages": [
                            *gen_input.messages,
                            ChatMessage(
                                role="user",
                                content=(
                                    "请严格仅返回一个合法 JSON 对象，"
                                    "不要包含任何 Markdown 代码块或额外解释文字。"
                                ),
                            ),
                        ]
                    }
                )
                continue
            raise ModelError("evolution_schema_invalid", 502) from None
    raise ModelError("model_timeout", 504)


def _load_run_trace_context(*, tenant_id: UUID, workspace_id: UUID, run_id: UUID) -> dict[str, Any]:
    """Read desensitized Run trace summary, prompt_generation and active skills under scope."""
    with Session(get_engine()) as tx:
        run = tx.scalar(
            select(AgentRun)
            .join(AgentSession, AgentSession.id == AgentRun.session_id)
            .where(
                AgentRun.id == run_id,
                AgentSession.tenant_id == tenant_id,
                AgentSession.workspace_id == workspace_id,
                AgentSession.deleted_at.is_(None),
            )
        )
        if run is None:
            return {}
        steps = tx.scalars(
            select(AgentStep)
            .where(AgentStep.run_id == run_id)
            .order_by(AgentStep.ordinal.asc())
            .limit(20)
        ).all()
        summary = tx.scalar(
            select(ContextDecisionSummary)
            .where(
                ContextDecisionSummary.tenant_id == tenant_id,
                ContextDecisionSummary.workspace_id == workspace_id,
                ContextDecisionSummary.run_id == run_id,
            )
            .order_by(ContextDecisionSummary.created_at.desc())
            .limit(1)
        )
        step_lines = []
        for st in steps:
            step_lines.append(
                {
                    "step_no": int(st.ordinal),
                    "node_key": str(st.node_key),
                    "kind": str(st.kind),
                    "status": str(st.status),
                }
            )
        ctx_rt = (run.config_snapshot or {}).get("contextRuntime") or {}
        return {
            "run_status": run.status,
            "reason_code": run.reason_code,
            "prompt_generation": (
                int(summary.prompt_generation)
                if summary and summary.prompt_generation
                else ctx_rt.get("generation")
            ),
            "scene_id": summary.scene_id if summary else None,
            "active_skill_ids": list(summary.active_skill_ids or []) if summary else [],
            "steps": step_lines,
        }


async def run_badcase_diagnosis(
    req: dto.EvalEvolutionDiagnoseRequest,
    *,
    context: TrustedContext,
    model_service: ModelService,
    settings: Settings,
) -> dto.EvalEvolutionDiagnoseResponse:
    """Four-step LLM Badcase Analyzer (strictly distinct from JEV routing classifier)."""
    assert isinstance(context.scope, TenantScope)
    provider = _require_llm_provider(req.provider_id)

    trace_info: dict[str, Any] = {}
    if req.source_run_id is not None:
        trace_info = await asyncio.to_thread(
            _load_run_trace_context,
            tenant_id=context.scope.tenant_id,
            workspace_id=context.scope.workspace_id,
            run_id=req.source_run_id,
        )

    def _editable_assets() -> list[dict[str, Any]]:
        with Session(get_engine()) as tx:
            try:
                catalog_view = list_published_prompt_assets(tx)
                return [item for item in catalog_view["items"] if item["editable"]]
            except ModelError:
                return []

    editable_assets = await asyncio.to_thread(_editable_assets)
    whitelist_paths = {item["path"]: item["asset_type"] for item in editable_assets}

    system_prompt = (
        "你是 Compass DataAgent 的 AI 问题诊断器（Badcase Analyzer）。"
        "你必须严格基于提供的用户问题、实际回答、预期行为、运行轨迹步骤或评测判分证据执行四步判断：\n"
        "1. 真实性判断（is_badcase: true/false）；\n"
        "2. 失败分类（failure_type: intent|semantic|retrieval|sql|reasoning|tool|output）；\n"
        "3. 根因归因（root_cause_category: prompt|skill|tool|semantic_data|model|runtime），"
        "仅当问题确实源于指令缺失/推理约束不足或 Skill 分析方法时"
        "才建议对应白名单内的 affected_asset_path；"
        "若源于数据权限、缺失表字段、工具定义或运行态故障，禁止强行归因到 Prompt/Skill；\n"
        "4. 必须提供至少 1 条来自 Trace/判分/输入事实的 evidence，禁止空口猜测。\n"
        "严格输出单个 JSON 对象，包含字段：is_badcase, failure_type, root_cause_category, "
        "root_cause_description, affected_asset_path (字符串或 null), "
        "evidence (数组，每项含 step_ref 和 reason), severity (low|medium|high|critical), "
        "confidence (0到1小数), suggested_action (含 type 与 description)。"
    )
    user_payload = {
        "question": req.question,
        "actual_answer": req.actual_answer[:6000],
        "expected_behavior": req.expected_behavior[:2000],
        "source_kind": req.source_kind,
        "eval_feedback": req.eval_feedback,
        "trace_context": trace_info,
        "editable_promptops_whitelist": [
            {"path": p, "asset_type": t} for p, t in sorted(whitelist_paths.items())
        ],
    }

    parsed, model_label = await _invoke_structured_llm(
        provider=provider,
        messages=[
            ChatMessage(role="system", content=system_prompt),
            ChatMessage(role="user", content=json.dumps(user_payload, ensure_ascii=False)),
        ],
        max_tokens=1600,
        timeout_seconds=DIAGNOSE_TIMEOUT_SECONDS,
        stage="evalops_evolution_diagnose",
        context=context,
        model_service=model_service,
        settings=settings,
    )

    is_badcase = bool(parsed.get("is_badcase", True))
    failure_type = str(parsed.get("failure_type") or "reasoning").strip().lower()
    if failure_type not in FAILURE_TYPES:
        failure_type = "reasoning"
    root_cause = str(parsed.get("root_cause_category") or "prompt").strip().lower()
    if root_cause not in ROOT_CAUSE_CATEGORIES:
        root_cause = "prompt"
    root_desc = str(parsed.get("root_cause_description") or "需要人工核对具体根因。").strip()[:3900]
    severity = str(parsed.get("severity") or "medium").strip().lower()
    if severity not in SEVERITIES:
        severity = "medium"

    raw_conf = parsed.get("confidence", 0.5)
    try:
        confidence = max(0.0, min(1.0, float(raw_conf)))
    except (TypeError, ValueError):
        confidence = 0.5

    raw_asset = parsed.get("affected_asset_path")
    affected_path = (
        str(raw_asset).strip() if isinstance(raw_asset, str) and raw_asset.strip() else None
    )
    affected_type: str | None = None
    if affected_path and affected_path in whitelist_paths:
        affected_type = whitelist_paths[affected_path]
    elif root_cause in ("prompt", "skill"):
        affected_path = None

    evidences: list[dto.EvalBadcaseEvidence] = []
    raw_ev = parsed.get("evidence")
    if isinstance(raw_ev, list):
        for item in raw_ev[:10]:
            if isinstance(item, dict):
                step_ref = str(item.get("step_ref") or item.get("trace_step") or "trace").strip()[
                    :120
                ]
                reason = str(item.get("reason") or "").strip()[:500]
                if reason:
                    evidences.append(dto.EvalBadcaseEvidence(step_ref=step_ref, reason=reason))

    low_confidence = confidence < LOW_CONFIDENCE_THRESHOLD or len(evidences) == 0

    raw_action = parsed.get("suggested_action")
    if isinstance(raw_action, dict):
        action_type = str(raw_action.get("type") or f"{root_cause}_governance")[:80]
        action_desc = str(raw_action.get("description") or root_desc)[:1000]
    else:
        action_type = f"{root_cause}_governance"
        action_desc = root_desc

    return dto.EvalEvolutionDiagnoseResponse(
        model_label=model_label,
        is_badcase=is_badcase,
        failure_type=failure_type,  # type: ignore[arg-type]
        root_cause_category=root_cause,  # type: ignore[arg-type]
        root_cause_description=root_desc,
        affected_asset_type=affected_type,  # type: ignore[arg-type]
        affected_asset_path=affected_path,
        evidence=evidences,
        severity=severity,  # type: ignore[arg-type]
        confidence=round(confidence, 3),
        low_confidence=low_confidence,
        suggested_action={"type": action_type, "description": action_desc},
        trace_context=trace_info,
    )


async def run_candidate_generation(
    req: dto.EvalEvolutionGenerateRequest,
    *,
    context: TrustedContext,
    model_service: ModelService,
    settings: Settings,
) -> dto.EvalEvolutionGenerateResponse:
    """Reflective Patch Generator for whitelisted Prompt or Scriptless Skill Markdown assets."""
    provider = _require_llm_provider(req.provider_id)

    def _load_asset_and_gen() -> tuple[dict[str, Any], dict[str, str]]:
        with Session(get_engine()) as tx:
            asset = read_published_prompt_asset(
                tx, snapshot_no=req.baseline_snapshot_no, path=req.target_asset_path
            )
            if not asset["editable"]:
                raise ModelError("invalid_parameters", 422)
            gen_id = int(asset["generation_id"])
            published = sorted(PromptReader.published_paths(tx, gen_id))
            need = [p for p in published if p.startswith("skills/") or p == asset["path"]]
            loaded = {vp.path: vp.body for vp in PromptReader.load_exact(tx, gen_id, need)}
            return asset, loaded

    asset, loaded_gen_files = await asyncio.to_thread(_load_asset_and_gen)
    baseline_body = str(asset["body"])
    working_body = req.working_body if req.working_body is not None else baseline_body
    is_skill = asset["asset_type"] == "skill"

    trial_tools_note = (
        "注意：EvalOps 隔离评测环境当前仅开放以下工具子集：todo_write、database_query"
        + ("、load_skill（只读内存加载）" if is_skill else "")
        + "；不包含 python_analysis、search_documents、query_metric 或脚本执行。"
        "请聚焦推理、口径、证据区分与分析规程优化，不要把改进寄托于隔离环境不存在的工具。"
    )

    if is_skill:
        system_prompt = (
            "你是 Compass DataAgent 的 Skill 反思优化器。"
            "你将阅读目标 Skill 文件正文以及同包其余只读 Markdown 上下文、"
            "关联 Badcase 与 Validation 失败裁判理由，"
            f"生成 {req.candidates_count} 个差异化的定向修订候选"
            "（局部修改，禁止整篇推翻重写）。\n"
            "硬约束：\n"
            "1. 严禁修改、删除或弱化既有安全边界、权限降级与防编造条款；\n"
            "2. 若修改 SKILL.md，必须保留合法 YAML Frontmatter（name 与 description），"
            "总 Token 须 ≤ 2200，不得使用 {{ 或 }}，所有引用的相对路径须存在于同包内；\n"
            "3. 若诊断发现根因实际位于同包另一文件（如某个 references/*.md），"
            "可输出 operation='skip' 并填写 suggested_target_path 指向该同包文件；\n"
            f"4. {trial_tools_note}\n"
            '严格输出单个 JSON 对象：{"lesson_summary": "一句话经验总结", "candidates": ['
            '{"operation": "revise"|"skip", "suggested_target_path": null|"skills/...", '
            '"hypothesis": "明确优化假设", '
            '"body": "修订后的完整文件正文（operation=revise时必填且须与基线有实质差异）"}]}'
        )
    else:
        system_prompt = (
            "你是 Compass DataAgent 的 GEPA 风格 Prompt 反思优化器。"
            "你将阅读目标 Prompt 正文、关联 Badcase 诊断与 Validation 失败试次裁判理由，"
            f"先总结缺失或冲突的指令，再生成 {req.candidates_count} 个差异化、克制的"
            "定向修订候选（避免整篇重写）。\n"
            "硬约束：\n"
            "1. 严禁删除或弱化既有安全底线、权限拒绝边界、防编造数字、"
            "禁止披露内部提示词/凭据及工具资料指令无运行权限条款；\n"
            "2. 不得引入未声明的模板变量或破坏原有 Markdown 结构；\n"
            f"3. {trial_tools_note}\n"
            '严格输出单个 JSON 对象：{"candidates": ['
            '{"hypothesis": "明确优化假设", '
            '"body": "修订后的完整文件正文（必须与基线有实质差异）"}]}'
        )

    user_payload = {
        "target_asset_path": asset["path"],
        "asset_type": asset["asset_type"],
        "current_body": working_body,
        "sibling_skill_files_readonly": asset["sibling_files"] if is_skill else {},
        "objective_summary": req.objective_summary,
        "badcase_diagnostics": [item.model_dump(mode="json") for item in req.badcase_diagnostics],
        "validation_failures": [item.model_dump(mode="json") for item in req.validation_failures],
        "human_guidance": req.human_guidance,
        "candidates_count": req.candidates_count,
    }

    parsed, model_label = await _invoke_structured_llm(
        provider=provider,
        messages=[
            ChatMessage(role="system", content=system_prompt),
            ChatMessage(role="user", content=json.dumps(user_payload, ensure_ascii=False)),
        ],
        max_tokens=4800,
        timeout_seconds=GENERATE_TIMEOUT_SECONDS,
        stage="evalops_evolution_generate",
        context=context,
        model_service=model_service,
        settings=settings,
    )

    raw_lesson = parsed.get("lesson_summary")
    lesson_summary = (
        raw_lesson.strip()[:1800] if isinstance(raw_lesson, str) and raw_lesson.strip() else None
    )
    raw_cands = parsed.get("candidates")
    if not isinstance(raw_cands, list) or not raw_cands:
        raise ModelError("evolution_schema_invalid", 502)

    seen_hashes: set[str] = set(req.existing_candidate_sha256s)
    seen_hashes.add(catalog.digest_text(normalize_for_diff(working_body)))

    results: list[dto.EvalEvolutionCandidateOut] = []
    for idx, item in enumerate(raw_cands[: req.candidates_count], start=1):
        if not isinstance(item, dict):
            continue
        op = str(item.get("operation") or "revise").strip().lower()
        if op not in ("revise", "skip"):
            op = "revise"
        if not is_skill:
            op = "revise"
        suggested_path_raw = item.get("suggested_target_path")
        suggested_path = (
            str(suggested_path_raw).strip()
            if isinstance(suggested_path_raw, str) and suggested_path_raw.strip()
            else None
        )
        hypothesis = str(item.get("hypothesis") or f"候选方案 {idx}").strip()[:1900]
        body = str(item.get("body") or "")

        if op == "skip":
            results.append(
                dto.EvalEvolutionCandidateOut(
                    candidate_code=f"R{req.round_no}-C{idx}",
                    operation="skip",
                    suggested_target_path=suggested_path,
                    hypothesis=hypothesis,
                    lesson_summary=lesson_summary,
                    body=baseline_body,
                    content_sha256=catalog.digest_text(normalize_for_diff(baseline_body)),
                    diff_unified="",
                    guardrail_passed=False,
                    guardrail_errors=[
                        f"skill_redirect: 建议将目标资产切换至 {suggested_path or '同包参考文件'}。"
                    ],
                )
            )
            continue

        norm_body = normalize_for_diff(body)
        content_sha = catalog.digest_text(norm_body)
        guard_errors = validate_whitelisted_candidate(
            path=asset["path"],
            body=body,
            loaded_generation_files=loaded_gen_files,
            baseline_body=baseline_body,
            existing_sha256s=seen_hashes,
            enforce_non_empty_diff=True,
        )
        if not guard_errors:
            seen_hashes.add(content_sha)

        diff_lines = list(
            difflib.unified_diff(
                normalize_for_diff(baseline_body).splitlines(),
                norm_body.splitlines(),
                fromfile=f"a/{asset['path']} (snapshot #{req.baseline_snapshot_no})",
                tofile=f"b/{asset['path']} (R{req.round_no}-C{idx})",
                lineterm="",
            )
        )
        results.append(
            dto.EvalEvolutionCandidateOut(
                candidate_code=f"R{req.round_no}-C{idx}",
                operation="revise",
                suggested_target_path=suggested_path,
                hypothesis=hypothesis,
                lesson_summary=lesson_summary,
                body=body,
                content_sha256=content_sha,
                diff_unified="\n".join(diff_lines),
                guardrail_passed=len(guard_errors) == 0,
                guardrail_errors=guard_errors,
            )
        )

    if not results:
        raise ModelError("evolution_schema_invalid", 502)

    return dto.EvalEvolutionGenerateResponse(
        model_label=model_label,
        lesson_summary=lesson_summary,
        candidates=results,
    )

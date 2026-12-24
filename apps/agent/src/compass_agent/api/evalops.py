"""Only the authorized Web BFF can request EvalOps snapshots and execution operations."""

import asyncio
from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from compass_agent import schemas as dto
from compass_agent.api.models import Context, create_model_service, require
from compass_agent.api.sessions import Runtime
from compass_agent.database import get_engine
from compass_agent.evalops.cost import provider_has_pricing
from compass_agent.evalops.evolution_assets import (
    list_published_prompt_assets,
    read_published_prompt_asset,
)
from compass_agent.evalops.evolution_llm import (
    run_badcase_diagnosis,
    run_candidate_generation,
)
from compass_agent.evalops.judge import run_llm_judge, validate_v4_judge_contract
from compass_agent.evalops.queue import (
    cancel_job_trials,
    get_trial_detail,
    poll_trials,
    retry_job_trials,
    retry_single_trial,
    submit_trial_batch,
)
from compass_agent.evalops.reader import Sources, read
from compass_agent.models.entities import Provider
from compass_agent.models.errors import ModelError
from compass_agent.promptops.catalog import canonical_hash
from compass_agent.promptops.entities import PromptGeneration
from compass_agent.settings import get_settings

router = APIRouter(
    prefix="/v1/evalops",
    tags=["evalops"],
    responses={s: {"model": dto.ModelErrorResponse} for s in (401, 403, 404, 409, 422, 503)},
)


async def authorize(context: Context, runtime: Runtime, response: Response):
    response.headers["Cache-Control"] = "no-store"
    require(context, {"evalops"}, "tenant")
    await runtime.access.check(context)
    return Sources(runtime, context)


Access = Annotated[Sources, Depends(authorize)]


def _require_tenant_scope(service: Sources) -> tuple[UUID, UUID, UUID]:
    scope = service.context.scope
    if not isinstance(scope, dto.TenantScope):
        raise ModelError("forbidden", 403)
    return scope.tenant_id, scope.workspace_id, service.context.actor_user_id


def _load_execution_assets() -> dto.EvalExecutionAssets:
    settings = get_settings()
    with Session(get_engine()) as tx:
        gens = tx.scalars(
            select(PromptGeneration)
            .where(PromptGeneration.snapshot_no.is_not(None))
            .order_by(PromptGeneration.snapshot_no.desc())
            .limit(50)
        ).all()
        snapshots: list[dto.EvalPromptSnapshotRef] = []
        for g in gens:
            if g.snapshot_no is None:
                continue
            compatible = (
                isinstance(g.manifest, dict)
                and all(
                    isinstance(k, str) and type(v) is int and v > 0 for k, v in g.manifest.items()
                )
                and g.manifest_digest == canonical_hash(g.manifest)
            )
            note_suffix = f" · {g.note.strip()}" if g.note and g.note.strip() else ""
            label = f"快照 #{g.snapshot_no}{note_suffix}"
            snapshots.append(
                dto.EvalPromptSnapshotRef(
                    snapshot_no=int(g.snapshot_no),
                    generation_id=int(g.id),
                    label=label[:200],
                    created_at=g.created_at,
                    compatible=compatible,
                )
            )

        providers = tx.scalars(
            select(Provider)
            .where(Provider.enabled.is_(True))
            .order_by(Provider.vendor.asc(), Provider.api_model.asc())
        ).all()
        models = [
            dto.EvalModelOption(
                provider_id=p.id,
                catalog_id=p.catalog_id,
                api_model=p.api_model,
                vendor=p.vendor,
                kind=cast(Literal["llm", "decision"], p.kind),
                adapter=p.adapter,
                chat_visible=bool(p.chat_visible),
                has_pricing=provider_has_pricing(p, settings),
            )
            for p in providers
        ]
    return dto.EvalExecutionAssets(promptops_snapshots=snapshots, models=models)


@router.get("/runs", response_model=dto.EvalRuns)
async def runs(
    service: Access,
    q: str = Query(default="", max_length=256),
    limit: int = Query(default=20, ge=1, le=100),
    cursor: str | None = Query(default=None, max_length=500),
    anomalies_only: bool = Query(default=False),
):
    return await read(
        lambda q_, l_, c_, a_: service.runs(q_, l_, c_, anomalies_only=a_),
        q.strip(),
        limit,
        cursor,
        anomalies_only,
    )


@router.get("/runs/{run_id}", response_model=dto.EvalPreview)
async def preview(run_id: UUID, service: Access, review: bool = True):
    from compass_agent.evalops.review import read_review

    task, result = await read(service.preview, run_id)
    if review and result.source:
        result.review = await read_review(service.runtime, service.context, task, result.source)
        await read(service.revalidate, task)
    return result


@router.post("/availability", response_model=dto.EvalAvailability)
async def availability(data: dto.EvalRunIds, service: Access):
    return await read(service.availability, data.run_ids)


@router.get("/execution-assets", response_model=dto.EvalExecutionAssets)
async def execution_assets(service: Access):
    _require_tenant_scope(service)
    return await asyncio.to_thread(_load_execution_assets)


@router.post("/trials/batch", response_model=dto.EvalTrialBatchResponse)
async def trials_batch(data: dto.EvalTrialBatchRequest, service: Access):
    tenant_id, workspace_id, actor_user_id = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx, tx.begin():
            return submit_trial_batch(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                actor_user_id=actor_user_id,
                req=data,
            )

    return await asyncio.to_thread(_run)


@router.post("/trials/poll", response_model=dto.EvalTrialPollResponse)
async def trials_poll(data: dto.EvalTrialPollRequest, service: Access):
    tenant_id, workspace_id, _ = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx:
            return poll_trials(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                job_id=data.job_id,
                trial_ids=data.trial_ids,
            )

    return await asyncio.to_thread(_run)


@router.get("/trials/{trial_id}", response_model=dto.EvalTrialDetailResponse)
async def trial_detail(
    trial_id: UUID,
    service: Access,
    attempt: int | None = Query(default=None, ge=1),
):
    tenant_id, workspace_id, _ = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx:
            return get_trial_detail(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                trial_id=trial_id,
                attempt_no=attempt,
            )

    return await asyncio.to_thread(_run)


@router.post("/trials/{trial_id}/retry", response_model=dto.EvalTrialRetryResponse)
async def trial_retry(trial_id: UUID, service: Access):
    tenant_id, workspace_id, _ = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx, tx.begin():
            return retry_single_trial(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                trial_id=trial_id,
            )

    return await asyncio.to_thread(_run)


@router.post("/jobs/{job_id}/retry", response_model=dto.EvalJobRetryResponse)
async def job_retry(job_id: UUID, data: dto.EvalJobRetryRequest, service: Access):
    tenant_id, workspace_id, _ = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx, tx.begin():
            return retry_job_trials(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                job_id=job_id,
                req=data,
            )

    return await asyncio.to_thread(_run)


@router.post("/jobs/{job_id}/cancel", response_model=dto.EvalJobCancelResponse)
async def job_cancel(job_id: UUID, data: dto.EvalJobCancelRequest, service: Access):
    tenant_id, workspace_id, _ = _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx, tx.begin():
            return cancel_job_trials(
                tx,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                job_id=job_id,
                reason=data.reason,
            )

    return await asyncio.to_thread(_run)


@router.post("/judge", response_model=dto.EvalJudgeResponse)
async def judge(data: dto.EvalJudgeRequest, request: Request, service: Access):
    _require_tenant_scope(service)
    validate_v4_judge_contract(data)
    model_service = create_model_service(request.app.state.execution_gate)
    return await run_llm_judge(
        data,
        context=service.context,
        model_service=model_service,
        settings=get_settings(),
    )


@router.get("/prompt-assets", response_model=dto.EvalPromptAssetsResponse)
async def prompt_assets(
    service: Access,
    snapshot_no: int | None = Query(default=None, ge=1),
):
    _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx:
            return list_published_prompt_assets(tx, snapshot_no=snapshot_no)

    return await asyncio.to_thread(_run)


@router.get("/prompt-assets/content", response_model=dto.EvalPromptAssetContentResponse)
async def prompt_asset_content(
    service: Access,
    snapshot_no: int = Query(ge=1),
    path: str = Query(min_length=1, max_length=512),
):
    _require_tenant_scope(service)

    def _run():
        with Session(get_engine()) as tx:
            return read_published_prompt_asset(tx, snapshot_no=snapshot_no, path=path)

    return await asyncio.to_thread(_run)


@router.post("/evolution/diagnose", response_model=dto.EvalEvolutionDiagnoseResponse)
async def evolution_diagnose(
    data: dto.EvalEvolutionDiagnoseRequest,
    request: Request,
    service: Access,
):
    _require_tenant_scope(service)
    model_service = create_model_service(request.app.state.execution_gate)
    return await run_badcase_diagnosis(
        data,
        context=service.context,
        model_service=model_service,
        settings=get_settings(),
    )


@router.post("/evolution/generate", response_model=dto.EvalEvolutionGenerateResponse)
async def evolution_generate(
    data: dto.EvalEvolutionGenerateRequest,
    request: Request,
    service: Access,
):
    _require_tenant_scope(service)
    model_service = create_model_service(request.app.state.execution_gate)
    return await run_candidate_generation(
        data,
        context=service.context,
        model_service=model_service,
        settings=get_settings(),
    )

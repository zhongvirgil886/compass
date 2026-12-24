"""Isolated zero-migration evaluation memory sandbox for EvalOps E02 & E03/E04 trials."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from .database import connect
from .items import MID_TERM, Embedding, Level, MemoryType, Scope, Source
from .pipeline import normalize_tags

EVAL_WORKSPACE_RE = re.compile(r"^eval:[0-9a-f-]{36}:[1-9][0-9]*$")


def is_eval_workspace(workspace_id: str) -> bool:
    return workspace_id.startswith("eval:")


def validate_eval_base_workspace(workspace_id: str) -> str:
    if not EVAL_WORKSPACE_RE.fullmatch(workspace_id):
        raise ValueError("Invalid eval sandbox workspace scope")
    return workspace_id


class EvalFixtureRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    item_id: str = Field(min_length=1, max_length=64)
    version: int = Field(default=1, ge=1, le=1000)
    content: str = Field(min_length=1, max_length=500)
    memory_type: MemoryType
    scope_level: Level = "user"
    scope_kind: Literal["current", "other_user", "other_workspace", "other_tenant"] = "current"
    status: Literal["active", "expired", "superseded", "deleted"] = "active"
    entity_tags: list[str] = Field(default_factory=list, max_length=8)
    source_type: Source = "explicit"
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    valid_from: Annotated[AwareDatetime, Field(strict=False)] | None = None
    valid_to: Annotated[AwareDatetime, Field(strict=False)] | None = None
    created_at: Annotated[AwareDatetime, Field(strict=False)] | None = None
    invalidated_at: Annotated[AwareDatetime, Field(strict=False)] | None = None
    superseded_by_item_id: str | None = Field(default=None, max_length=64)
    superseded_by_version: int | None = Field(default=None, ge=1, le=1000)
    evidence_snippet: str | None = Field(default=None, max_length=300)
    embedding: Embedding | None = None

    @field_validator("entity_tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        return normalize_tags(value)


class EvalSandboxLoadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    as_of: Annotated[AwareDatetime, Field(strict=False)] | None = None
    records: list[EvalFixtureRecord] = Field(default_factory=list, max_length=100)


class EvalSandboxMappingItem(BaseModel):
    id: UUID
    item_id: str
    version: int


class EvalSandboxLoadResponse(BaseModel):
    workspace_id: str
    loaded_count: int
    purged_orphans: int
    mapping: list[EvalSandboxMappingItem]


class EvalSandboxCleanupResponse(BaseModel):
    workspace_id: str
    purged_count: int


def _resolve_record_scope(base: Scope, kind: str) -> tuple[str, str, str]:
    if kind == "other_user":
        return base.tenant_id, base.workspace_id, f"{base.user_id}:other"
    if kind == "other_workspace":
        return base.tenant_id, f"{base.workspace_id}:ws", base.user_id
    if kind == "other_tenant":
        return f"{base.tenant_id}:other", f"{base.workspace_id}:tn", base.user_id
    return base.tenant_id, base.workspace_id, base.user_id


def _normalize_tier_and_window(
    rec: EvalFixtureRecord, default_ref: datetime
) -> tuple[str, str, datetime, datetime | None, datetime]:
    valid_from = (rec.valid_from or rec.created_at or default_ref).astimezone(UTC)
    created_at = (rec.created_at or valid_from).astimezone(UTC)
    valid_to = rec.valid_to.astimezone(UTC) if rec.valid_to else None
    scope_level = rec.scope_level

    if rec.memory_type == "personal_profile":
        memory_tier = "long_term"
        scope_level = "user"
        valid_to = None
    elif rec.memory_type in MID_TERM:
        memory_tier = "mid_term"
        if valid_to is None or valid_to <= valid_from:
            valid_to = valid_from + timedelta(days=90)
    else:
        memory_tier = "long_term"
        if valid_to is not None and valid_to <= valid_from:
            valid_to = valid_from + timedelta(days=1)

    return memory_tier, scope_level, valid_from, valid_to, created_at


def _purge_stale_orphans(db) -> int:
    # Bounded orphan cleanup using runtime-granted columns; updated_at tracks sandbox write time.
    return db.execute(
        """
        WITH stale AS (
            SELECT id
            FROM memory_items
            WHERE workspace_id LIKE 'eval:%'
              AND status <> 'deleted'
              AND updated_at < now() - interval '24 hours'
            ORDER BY updated_at ASC
            LIMIT 100
            FOR UPDATE SKIP LOCKED
        )
        UPDATE memory_items m
        SET status = 'deleted',
            invalidated_at = COALESCE(m.invalidated_at, now()),
            content = '[PURGED]',
            embedding = NULL,
            evidence_snippet = NULL,
            entity_tags = '[]'::jsonb,
            updated_at = now()
        FROM stale s
        WHERE m.id = s.id
        """
    ).rowcount


def load_sandbox(scope: Scope, body: EvalSandboxLoadRequest) -> EvalSandboxLoadResponse:
    base_ws = validate_eval_base_workspace(scope.workspace_id)
    default_ref = (body.as_of or datetime.now(UTC)).astimezone(UTC) - timedelta(days=1)

    seen_logical: set[tuple[str, int]] = set()
    assigned: list[tuple[UUID, EvalFixtureRecord]] = []
    id_by_logical: dict[tuple[str, int], UUID] = {}

    for rec in body.records:
        key = (rec.item_id, rec.version)
        if key in seen_logical:
            raise ValueError(f"Duplicate fixture logical key {rec.item_id}@{rec.version}")
        seen_logical.add(key)
        uid = uuid4()
        assigned.append((uid, rec))
        id_by_logical[key] = uid

    with connect() as db:
        purged_orphans = _purge_stale_orphans(db)

        # Phase 1: Insert all rows with superseded_by = NULL so self-FK cannot fail on order.
        for uid, rec in assigned:
            tenant_id, workspace_id, user_id = _resolve_record_scope(scope, rec.scope_kind)
            memory_tier, scope_level, valid_from, valid_to, created_at = _normalize_tier_and_window(
                rec, default_ref
            )
            content = rec.content.strip() or "[PURGED]"
            invalidated_at = rec.invalidated_at.astimezone(UTC) if rec.invalidated_at else None
            if rec.status == "deleted" and invalidated_at is None:
                invalidated_at = created_at

            db.execute(
                """
                INSERT INTO memory_items (
                    id, tenant_id, workspace_id, user_id, scope_level, memory_tier,
                    memory_type, status, content, entity_tags, source_run_id,
                    valid_from, valid_to, created_at, updated_at, embedding,
                    version, superseded_by, source_type, confidence,
                    evidence_snippet, idempotency_key, invalidated_at
                ) VALUES (
                    %(id)s, %(tenant)s, %(workspace)s, %(user)s, %(scope_level)s, %(tier)s,
                    %(memory_type)s, %(status)s, %(content)s, %(tags)s, %(source_run_id)s,
                    %(valid_from)s, %(valid_to)s, %(created_at)s, now(), %(vec)s::vector,
                    %(version)s, NULL, %(source_type)s, %(confidence)s,
                    %(evidence_snippet)s, NULL, %(invalidated_at)s
                )
                """,
                {
                    "id": uid,
                    "tenant": tenant_id,
                    "workspace": workspace_id,
                    "user": user_id,
                    "scope_level": scope_level,
                    "tier": memory_tier,
                    "memory_type": rec.memory_type,
                    "status": rec.status,
                    "content": content,
                    "tags": Jsonb(rec.entity_tags),
                    "source_run_id": base_ws,
                    "valid_from": valid_from,
                    "valid_to": valid_to,
                    "created_at": created_at,
                    "vec": str(rec.embedding) if rec.embedding is not None else None,
                    "version": rec.version,
                    "source_type": rec.source_type,
                    "confidence": rec.confidence,
                    "evidence_snippet": rec.evidence_snippet,
                    "invalidated_at": invalidated_at,
                },
            )

        # Phase 2: Wire superseded_by edges now that all rows exist.
        for uid, rec in assigned:
            if rec.superseded_by_item_id:
                target_ver = rec.superseded_by_version or (rec.version + 1)
                target_uid = id_by_logical.get((rec.superseded_by_item_id, target_ver))
                if target_uid is None:
                    raise ValueError(
                        f"Missing superseded_by target {rec.superseded_by_item_id}@{target_ver}"
                    )
                db.execute(
                    "UPDATE memory_items SET superseded_by = %(target)s, updated_at = now() "
                    "WHERE id = %(id)s",
                    {"id": uid, "target": target_uid},
                )

    return EvalSandboxLoadResponse(
        workspace_id=base_ws,
        loaded_count=len(assigned),
        purged_orphans=purged_orphans,
        mapping=[
            EvalSandboxMappingItem(id=uid, item_id=rec.item_id, version=rec.version)
            for uid, rec in assigned
        ],
    )


def cleanup_sandbox(scope: Scope) -> EvalSandboxCleanupResponse:
    base_ws = validate_eval_base_workspace(scope.workspace_id)
    # Exact 3-tuple match avoids LIKE collisions (:1 vs :10) and cleans all users/tenants.
    with connect() as db:
        purged = db.execute(
            """
            UPDATE memory_items
            SET status = 'deleted',
                invalidated_at = COALESCE(invalidated_at, now()),
                content = '[PURGED]',
                embedding = NULL,
                evidence_snippet = NULL,
                entity_tags = '[]'::jsonb,
                updated_at = now()
            WHERE workspace_id IN (%(base)s, %(ws)s, %(tn)s)
              AND tenant_id IN (%(tenant)s, %(other_tenant)s)
              AND status <> 'deleted'
            """,
            {
                "base": base_ws,
                "ws": f"{base_ws}:ws",
                "tn": f"{base_ws}:tn",
                "tenant": scope.tenant_id,
                "other_tenant": f"{scope.tenant_id}:other",
            },
        ).rowcount
    return EvalSandboxCleanupResponse(workspace_id=base_ws, purged_count=purged)

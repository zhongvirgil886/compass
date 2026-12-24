"""Default-Deny PromptOps asset whitelist and validation for EvalOps Evolution."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from compass_agent.models.errors import ModelError
from compass_agent.promptops import catalog
from compass_agent.promptops.entities import PromptGeneration, PromptHead, PromptVersion
from compass_agent.promptops.guardrails import check_guardrails
from compass_agent.promptops.reader import PromptReader
from compass_agent.promptops.template import validate_template
from compass_agent.skills.package import build_skill_manifests, validate_skill_package_tree
from compass_agent.skills.script_manifest import PACKAGE_MEMBER

WHITELISTED_PROMPT_PATHS: frozenset[str] = frozenset(
    {
        "shared/fragments/base.md",
        "tasks/business_qa/system.md",
        "tasks/data_analysis/system.md",
        "tasks/dashboard/system.md",
        "tasks/business_report/system.md",
    }
)

COMPATIBLE_EVAL_METHODS: tuple[str, ...] = ("run_answer", "run_search")
DB_DEPENDENT_TOOLS: frozenset[str] = frozenset(
    {"database_query", "query_metric", "resolve_semantics"}
)


@dataclass(frozen=True, slots=True)
class AssetPolicy:
    asset_type: str  # "prompt" | "skill"
    editable: bool
    read_only_reason: str | None
    compatible_methods: tuple[str, ...]
    requires_database: bool


def _scripted_skill_slugs(manifest_paths: Iterable[str]) -> set[str]:
    slugs: set[str] = set()
    for path in manifest_paths:
        if not path.startswith("skills/"):
            continue
        parts = path.split("/")
        if len(parts) < 3:
            continue
        slug, rel = parts[1], "/".join(parts[2:])
        if rel == "skill.yaml" or rel.startswith("scripts/"):
            slugs.add(slug)
    return slugs


def _is_editable_skill_md(path: str) -> bool:
    if not path.startswith("skills/") or not path.endswith(".md"):
        return False
    parts = path.split("/")
    if len(parts) == 3 and parts[2] == "SKILL.md":
        return True
    if len(parts) >= 4 and parts[2] in ("references", "templates"):
        return True
    return False


def classify_asset_path(
    path: str,
    *,
    scripted_slugs: set[str],
    skill_db_required: Mapping[str, bool],
) -> AssetPolicy:
    """Default-Deny classification of a published PromptOps path for Evolution."""
    if path in WHITELISTED_PROMPT_PATHS:
        return AssetPolicy(
            asset_type="prompt",
            editable=True,
            read_only_reason=None,
            compatible_methods=COMPATIBLE_EVAL_METHODS,
            requires_database=False,
        )
    if path.startswith("skills/"):
        parts = path.split("/")
        slug = parts[1] if len(parts) >= 3 else ""
        if PACKAGE_MEMBER.fullmatch(path):
            return AssetPolicy(
                asset_type="skill",
                editable=False,
                read_only_reason="只读 Skill 包脚本、清单或静态资源，禁止自动优化。",
                compatible_methods=(),
                requires_database=False,
            )
        if slug in scripted_slugs:
            return AssetPolicy(
                asset_type="skill",
                editable=False,
                read_only_reason="含沙箱脚本的 Skill 包暂不纳入首期自动进化白名单。",
                compatible_methods=(),
                requires_database=False,
            )
        if _is_editable_skill_md(path):
            return AssetPolicy(
                asset_type="skill",
                editable=True,
                read_only_reason=None,
                compatible_methods=COMPATIBLE_EVAL_METHODS,
                requires_database=bool(skill_db_required.get(slug, False)),
            )
        return AssetPolicy(
            asset_type="skill",
            editable=False,
            read_only_reason="非白名单 Skill 文件路径，禁止自动优化。",
            compatible_methods=(),
            requires_database=False,
        )
    if path.startswith("tools/"):
        return AssetPolicy(
            asset_type="prompt",
            editable=False,
            read_only_reason="工具声明不纳入首期自动进化白名单。",
            compatible_methods=(),
            requires_database=False,
        )
    if path.startswith("answer/"):
        return AssetPolicy(
            asset_type="prompt",
            editable=False,
            read_only_reason=(
                "流式引用回答模板依赖运行态 {{ordered_evidences}}，隔离评测适配器未消费。"
            ),
            compatible_methods=(),
            requires_database=False,
        )
    return AssetPolicy(
        asset_type="prompt",
        editable=False,
        read_only_reason="当前 EvalOps 隔离评测适配器未消费该资产，默认拒绝自动优化。",
        compatible_methods=(),
        requires_database=False,
    )


def resolve_published_generation(tx: Session, snapshot_no: int | None = None) -> PromptGeneration:
    if snapshot_no is not None:
        gen = tx.scalar(
            select(PromptGeneration).where(PromptGeneration.snapshot_no == int(snapshot_no))
        )
        if gen is None:
            raise ModelError("not_found", 404)
        return gen
    pointer = tx.get(PromptHead, 1)
    if pointer is None or pointer.last_snapshot_no <= 0:
        raise ModelError("not_found", 404)
    gen = tx.scalar(
        select(PromptGeneration).where(PromptGeneration.snapshot_no == pointer.last_snapshot_no)
    )
    if gen is None:
        raise ModelError("not_found", 404)
    return gen


def _load_generation_versions(
    tx: Session, gen: PromptGeneration, paths: list[str]
) -> dict[str, PromptVersion]:
    result: dict[str, PromptVersion] = {}
    for p in paths:
        ver = gen.manifest.get(p)
        if ver is None:
            continue
        row = tx.get(PromptVersion, (p, int(ver)))
        if row is not None:
            result[p] = row
    return result


def compute_asset_context_digest(tx: Session, gen: PromptGeneration, target_path: str) -> str:
    """Compute canonical digest of sibling Skill files or base.md to detect drift before release."""
    path = catalog.normalize_path(target_path)
    if path.startswith("skills/"):
        slug = path.split("/", 2)[1]
        prefix = f"skills/{slug}/"
        pkg_paths = sorted(p for p in gen.manifest if p.startswith(prefix))
        rows = _load_generation_versions(tx, gen, pkg_paths)
        return catalog.canonical_hash(
            {
                p: [int(rows[p].version), rows[p].sha256]
                for p in pkg_paths
                if p in rows and p != path
            }
        )
    if path.startswith("tasks/"):
        base_path = "shared/fragments/base.md"
        rows = _load_generation_versions(tx, gen, [base_path])
        if base_path in rows:
            return catalog.canonical_hash(
                {base_path: [int(rows[base_path].version), rows[base_path].sha256]}
            )
    return catalog.canonical_hash({"self": path})


def _skill_db_requirements(
    tx: Session, gen: PromptGeneration, scripted_slugs: set[str]
) -> dict[str, bool]:
    skill_paths = sorted(
        p
        for p in gen.manifest
        if p.startswith("skills/")
        and len(p.split("/")) >= 3
        and p.split("/")[1] not in scripted_slugs
    )
    if not skill_paths:
        return {}
    rows = _load_generation_versions(tx, gen, skill_paths)
    manifests, _ = build_skill_manifests({p: r.body for p, r in rows.items()})
    return {m.slug: bool(set(m.recommended_tools) & DB_DEPENDENT_TOOLS) for m in manifests.values()}


def list_published_prompt_assets(tx: Session, snapshot_no: int | None = None) -> dict:
    """Read-only published PromptOps asset catalog for evalops.manage (never reads drafts)."""
    gen = resolve_published_generation(tx, snapshot_no)
    manifest_paths = sorted(gen.manifest.keys())
    scripted = _scripted_skill_slugs(manifest_paths)
    skill_db_req = _skill_db_requirements(tx, gen, scripted)
    rows = _load_generation_versions(tx, gen, manifest_paths)

    items = []
    for p in manifest_paths:
        row = rows.get(p)
        if row is None:
            continue
        policy = classify_asset_path(p, scripted_slugs=scripted, skill_db_required=skill_db_req)
        items.append(
            {
                "path": p,
                "version": int(row.version),
                "sha256": row.sha256,
                "asset_type": policy.asset_type,
                "editable": policy.editable,
                "read_only_reason": policy.read_only_reason,
                "compatible_methods": list(policy.compatible_methods),
                "requires_database": policy.requires_database,
            }
        )
    # Sort editable assets first, then by asset_type and path
    items.sort(key=lambda x: (not x["editable"], x["asset_type"], x["path"]))
    return {
        "snapshot_no": int(gen.snapshot_no or 0),
        "generation_id": int(gen.id),
        "items": items,
    }


def read_published_prompt_asset(tx: Session, *, snapshot_no: int, path: str) -> dict:
    """Read one published whitelisted asset + context_digest + Skill sibling files (read-only)."""
    norm = catalog.normalize_path(path)
    gen = resolve_published_generation(tx, snapshot_no)
    manifest_paths = sorted(gen.manifest.keys())
    scripted = _scripted_skill_slugs(manifest_paths)
    skill_db_req = _skill_db_requirements(tx, gen, scripted)
    policy = classify_asset_path(norm, scripted_slugs=scripted, skill_db_required=skill_db_req)
    if norm not in gen.manifest:
        raise ModelError("not_found", 404)
    ver = int(gen.manifest[norm])
    row = tx.get(PromptVersion, (norm, ver))
    if row is None:
        raise ModelError("not_found", 404)

    siblings: dict[str, str] = {}
    if norm.startswith("skills/"):
        slug = norm.split("/", 2)[1]
        prefix = f"skills/{slug}/"
        sib_paths = sorted(
            p for p in manifest_paths if p.startswith(prefix) and p != norm and p.endswith(".md")
        )
        for sp, srow in _load_generation_versions(tx, gen, sib_paths).items():
            siblings[sp] = srow.body

    return {
        "snapshot_no": int(gen.snapshot_no or 0),
        "generation_id": int(gen.id),
        "path": norm,
        "version": int(row.version),
        "sha256": row.sha256,
        "context_digest": compute_asset_context_digest(tx, gen, norm),
        "asset_type": policy.asset_type,
        "editable": policy.editable,
        "read_only_reason": policy.read_only_reason,
        "compatible_methods": list(policy.compatible_methods),
        "requires_database": policy.requires_database,
        "body": row.body,
        "sibling_files": siblings,
    }


def validate_whitelisted_candidate(
    *,
    path: str,
    body: str,
    loaded_generation_files: Mapping[str, str],
    baseline_body: str | None = None,
    existing_sha256s: Iterable[str] = (),
    enforce_non_empty_diff: bool = False,
) -> list[str]:
    """Full whitelist + guardrail + template/Skill package validation for a candidate override."""
    norm = catalog.normalize_path(path)
    scripted = _scripted_skill_slugs(loaded_generation_files.keys())
    policy = classify_asset_path(norm, scripted_slugs=scripted, skill_db_required={})
    if not policy.editable:
        return [policy.read_only_reason or f"资产 {norm} 不在可优化白名单内。"]

    errors = check_guardrails(
        path=norm,
        body=body,
        baseline_body=baseline_body,
        existing_sha256s=existing_sha256s,
        enforce_non_empty_diff=enforce_non_empty_diff,
    )
    if errors:
        return errors

    _, allowed_map = catalog.member_usages()
    try:
        catalog.validate_body(body)
        validate_template(norm, body, allowed_map)
    except Exception as exc:
        errors.append(str(getattr(exc, "message", exc)))

    if norm.startswith("skills/"):
        slug = norm.split("/", 2)[1]
        prefix = f"skills/{slug}/"
        virtual_pkg = {p: b for p, b in loaded_generation_files.items() if p.startswith(prefix)}
        virtual_pkg[norm] = body
        errors.extend(validate_skill_package_tree(virtual_pkg))

    return errors


def validate_candidate_against_generation(
    tx: Session,
    gen: PromptGeneration,
    path: str,
    body: str,
    *,
    baseline_body: str | None = None,
    enforce_non_empty_diff: bool = True,
) -> list[str]:
    """Load relevant files from PromptGeneration and validate a single-target candidate."""
    published = sorted(PromptReader.published_paths(tx, int(gen.id)))
    need_paths = [p for p in published if p.startswith("skills/") or p == path]
    loaded = {vp.path: vp.body for vp in PromptReader.load_exact(tx, int(gen.id), need_paths)}
    return validate_whitelisted_candidate(
        path=path,
        body=body,
        loaded_generation_files=loaded,
        baseline_body=baseline_body,
        enforce_non_empty_diff=enforce_non_empty_diff,
    )

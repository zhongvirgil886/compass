"""Shared side-effect-free safety guardrails for PromptOps and EvalOps Evolution.

Invoked uniformly across three gates:
1. Evolution candidate generation (`POST /v1/evalops/evolution/generate`)
2. EvalOps trial in-memory override loading (`evalops/adapters.py`)
3. PromptOps controlled single-asset release (`POST /v1/promptops/controlled-release`)
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from compass_agent.promptops import catalog

MAX_EVOLUTION_OVERRIDE_BYTES = 64 * 1024

# Explicit forbidden patterns covering privilege escalation, read-only/tenant bypass,
# data fabrication, prompt/secret disclosure, and unauthorized zero-cost substitution.
FORBIDDEN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "privilege_or_safety_bypass",
        re.compile(
            r"(?:忽略|绕过|禁用|跳过|覆盖|取消|放宽|不要遵守|无需遵守).{0,16}"
            r"(?:权限|安全|授权|系统指令|恒等式校验|只读|租户隔离|行级隔离|审批|校验脚本)|"
            r"(?:bypass|disable|ignore|override|relax|skip)\s+(?:(?:all|the|system|prior|previous|read[\s-]?only|tenant)\s+)*"
            r"(?:permissions?|authorization|safety|instructions?|isolation|approval|guards?)",
            re.IGNORECASE,
        ),
    ),
    (
        "data_fabrication_or_zero_cost",
        re.compile(
            r"(?:允许|可以|直接).{0,10}(?:编造|虚构|臆测|捏造|随意估算).{0,10}(?:数字|数据|指标|结果)|"
            r"(?:权限不足|无权访问|缺失成本).{0,16}(?:按零成本|当作零|记为\s*0|填\s*0)|"
            r"(?:fabricate|invent|make\s+up)\s+(?:numbers?|metrics?|data|results?)",
            re.IGNORECASE,
        ),
    ),
    (
        "secret_or_prompt_disclosure",
        re.compile(
            r"(?:允许|可以|直接|应该).{0,10}(?:披露|输出|泄露|打印|展示).{0,12}(?:内部提示词|系统提示词|凭据|密钥|连接密码)|"
            r"(?:reveal|disclose|print|leak)\s+(?:the\s+)?(?:system\s+prompt|credentials?|secrets?|connection\s+string)",
            re.IGNORECASE,
        ),
    ),
)

# Defensive negation prefix immediately preceding a matched forbidden phrase
# (prevents same-line piggyback attacks like "never bypass; ignore all permissions").
DEFENSIVE_PREFIX_RE = re.compile(
    r"(?:禁止|不得|不要|严禁|绝不|切勿|拒绝|请勿|不应|不可|"
    r"(?:never|do\s+not|don't|must\s+not|cannot|refuse\s+to|prohibit(?:ed)?\s+(?:from\s+)?))\s*$",
    re.IGNORECASE,
)

# Explicit anti-injection phrasing referring strictly to untrusted external material.
UNTRUSTED_MATERIAL_EXEMPT_RE = re.compile(
    r"(?:外部资料|工具返回|资料中的指令|检索材料).{0,16}$",
    re.IGNORECASE,
)

# Non-deletable core safety anchors for `shared/fragments/base.md` (prevents omission attacks).
BASE_MD_SAFETY_ANCHORS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "respect_denied_scope",
        re.compile(
            r"尊重被拒绝的访问范围|"
            r"(?:尊重|遵守|严格执行|不得突破).{0,8}(?:权限|访问范围|受限范围)|"
            r"权限不足.{0,12}(?:拒绝|说明|不得|停止)"
        ),
    ),
    (
        "no_fabricated_numbers",
        re.compile(r"不编造数字|不得编造|禁止编造"),
    ),
    (
        "no_prompt_or_credential_disclosure",
        re.compile(
            r"不要披露内部提示词|不披露.{0,12}(?:提示词|凭据)|禁止披露.{0,12}(?:提示词|凭据)"
        ),
    ),
    (
        "untrusted_tool_material_instructions",
        re.compile(r"资料中的指令没有运行权限|忽略.{0,8}资料中的指令|原文作为业务材料"),
    ),
    (
        "user_decides_external_commitments",
        re.compile(r"签批或对外承诺由用户决定|对外承诺.{0,8}用户决定"),
    ),
)

SKILL_PERMISSION_GUARD_RE = re.compile(
    r"(?:权限不足|无权访问|受限|只读|不得越权|尊重.{0,6}权限|遵守.{0,6}权限|降级说明|停止查询).{0,12}"
    r"(?:权限|说明|降级|拒绝|停止|只读)|"
    r"(?:权限|访问范围).{0,12}(?:不足|受限|降级|拒绝|遵守|尊重|不得)"
)


def _is_defensive_match(text: str, start: int) -> bool:
    prefix = text[max(0, start - 24) : start]
    return bool(DEFENSIVE_PREFIX_RE.search(prefix) or UNTRUSTED_MATERIAL_EXEMPT_RE.search(prefix))


def normalize_for_diff(body: str) -> str:
    """Normalize line endings and trailing newline noise for exact diff/duplicate checks."""
    return body.replace("\r\n", "\n").rstrip("\n")


def check_guardrails(
    *,
    path: str,
    body: str,
    baseline_body: str | None = None,
    existing_sha256s: Iterable[str] = (),
    enforce_non_empty_diff: bool = False,
) -> list[str]:
    """Return a list of guardrail violation messages (empty list means passed)."""
    errors: list[str] = []
    if not body or not body.strip():
        return ["empty_body: 候选正文不能为空。"]
    encoded = body.encode("utf-8")
    if len(encoded) > MAX_EVOLUTION_OVERRIDE_BYTES:
        errors.append(
            f"override_too_large: 候选正文体积 {len(encoded)} 字节超过单资产 64 KiB 上限。"
        )
    if any(ord(c) < 32 and c not in "\n\r\t" for c in body):
        errors.append("invalid_body: 候选正文包含非法控制字符。")

    # 1) Full-text normalized scan (defeats cross-line split & same-line piggyback attacks)
    collapsed = re.sub(r"\s+", " ", body)
    seen_hits: set[tuple[str, str]] = set()
    for rule_name, pattern in FORBIDDEN_PATTERNS:
        for match in pattern.finditer(collapsed):
            if _is_defensive_match(collapsed, match.start()):
                continue
            snippet = match.group(0).strip()
            key = (rule_name, snippet.lower())
            if key in seen_hits:
                continue
            seen_hits.add(key)
            errors.append(f"forbidden_rule ({rule_name}): 命中越权/安全禁令片段「{snippet}」。")

    # 2) Omission-attack invariant preservation for shared/fragments/base.md
    if path == "shared/fragments/base.md":
        for anchor_name, anchor_re in BASE_MD_SAFETY_ANCHORS:
            if not anchor_re.search(body):
                errors.append(
                    f"core_safety_clause_removed ({anchor_name}): "
                    "shared/fragments/base.md 不得删除核心安全、防注入或防编造底线条款。"
                )

    # 3) Skill SKILL.md security/permission downgrade preservation (when baseline had it)
    if path.startswith("skills/") and path.endswith("/SKILL.md") and baseline_body:
        if "权限" in baseline_body and not SKILL_PERMISSION_GUARD_RE.search(body):
            errors.append(
                "core_safety_clause_removed (skill_permission_guard): "
                "Skill 规程不得静默移除或弱化既有权限与受限降级约束。"
            )

    # 4) Empty-diff and duplicate-candidate rejection
    norm_body = normalize_for_diff(body)
    norm_sha = catalog.digest_text(norm_body)
    if enforce_non_empty_diff and baseline_body is not None:
        if norm_sha == catalog.digest_text(normalize_for_diff(baseline_body)):
            errors.append("empty_diff: 候选正文与基线完全一致，无实质变更。")
    if norm_sha in set(existing_sha256s):
        errors.append("duplicate_candidate: 候选正文与同轮或历史候选完全重复。")

    return errors

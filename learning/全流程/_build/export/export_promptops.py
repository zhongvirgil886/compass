"""只读导出某一代 PromptOps 提示词清单，以及本案例 system 消息用到的源文件正文。

用法：PYTHONPATH=apps/agent/src .venv/bin/python learning/全流程/_build/export/export_promptops.py <generation> <out.json>
"""

import json
import os
import re
import sys

import psycopg

for _l in open(os.path.join(os.path.dirname(__file__), *[".."] * 4, ".env"), encoding="utf-8"):
    _m = re.match(r"^([A-Z0-9_]+)=(.*)$", _l.strip())
    if _m and _m.group(1) == "AGENT_MIGRATION_DATABASE_URL":
        os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))

# system 消息各段的物理源文件（逻辑路径经 promptops/legacy_layout.json 映射到这些文件）
WANTED = {
    "shared/fragments/base.md",
    "shared/policies.json",
    "tasks/business_qa/system.md",
    "shared/execution.json",
    "shared/fragments/answer-work.md",
    "support/routing/instructions.json",
    "shared/tool-guidance.json",
    "shared/fragments/context-results.md",
    "support/routing/scenes.json",
}

gen = int(sys.argv[1])
url = os.environ["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
with psycopg.connect(url) as c:
    c.read_only = True
    row = c.execute(
        "select id, parent_id, manifest, manifest_digest, policy_version, action, created_at, note from prompt_generation where id=%s",
        (gen,),
    ).fetchone()
    gid, parent, manifest, mdig, pver, action, created, note = row
    head = c.execute("select generation from prompt_head where id=1").fetchone()
    out = dict(
        generation=gid,
        parent=parent,
        manifest_digest=mdig,
        policy_version=pver,
        action=action,
        created=str(created),
        note=note,
        current_head=head[0] if head else None,
        manifest_size=len(manifest),
        files={},
    )
    for path, version in sorted(manifest.items()):
        v = c.execute(
            "select byte_count, sha256, created_at, note, body from prompt_version where path=%s and version=%s", (path, version)
        ).fetchone()
        entry = dict(version=version, bytes=v[0], sha256=v[1], created=str(v[2]), note=v[3])
        if path in WANTED or any(path.startswith(w.rsplit(".", 1)[0] + "/") for w in WANTED if w.endswith(".json")):
            entry["body"] = v[4]
        out["files"][path] = entry
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("ok generation", gid, "files", len(out["files"]), "with body", sum("body" in e for e in out["files"].values()))

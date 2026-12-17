"""只读导出一个 Run 的工具绑定与确认卡（agent_tool_binding、agent_wait），补充 export_run.py 不含的部分。

用法：PYTHONPATH=apps/agent/src .venv/bin/python learning/全流程/_build/export/export_meta.py <run_id> <out.json>
"""

import json
import os
import re
import sys
from uuid import UUID

import psycopg

for _l in open(os.path.join(os.path.dirname(__file__), *[".."] * 4, ".env"), encoding="utf-8"):
    _m = re.match(r"^([A-Z0-9_]+)=(.*)$", _l.strip())
    if _m and _m.group(1) in ("AGENT_MIGRATION_DATABASE_URL", "COMPASS_RUNTIME_STATE_KEY"):
        os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))

run = UUID(sys.argv[1])
url = os.environ["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
out = {"run": str(run)}
with psycopg.connect(url) as c:
    c.read_only = True
    r = c.execute("select session_id, status, reason_code, created_at, finished_at from agent_run where id=%s", (run,)).fetchone()
    out.update(session=str(r[0]), status=r[1], reason=r[2], created=str(r[3]), finished=str(r[4]))
    out["tool_bindings"] = [
        dict(alias=a, original_name=o, source=s, declaration=d)
        for a, o, s, d in c.execute(
            "select alias, original_name, source, declaration from agent_tool_binding where run_id=%s order by alias", (run,)
        )
    ]
    out["waits"] = [
        dict(kind=k, status=st, public_proposal=pp, created=str(cr), decided=str(de) if de else None, expires=str(ex) if ex else None)
        for k, st, pp, cr, de, ex in c.execute(
            "select kind, status, public_proposal, created_at, decided_at, expires_at from agent_wait where run_id=%s order by created_at",
            (run,),
        )
    ]
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("ok", len(out["tool_bindings"]), len(out["waits"]))

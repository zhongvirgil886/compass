"""Read-only dump of one Run's decrypted context messages and tool attempts."""
import json
import re as _re
for _l in open('/Users/virgil/02_code/02_jk/01_data_eng/02_project/02_compass/.env', encoding='utf-8'):
    _m=_re.match(r'^([A-Z0-9_]+)=(.*)$', _l.strip())
    if _m and _m.group(1) in ('AGENT_MIGRATION_DATABASE_URL','COMPASS_RUNTIME_STATE_KEY'):
        import os as _os; _os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))
import os
import sys
from uuid import UUID

import psycopg

from compass_agent.runtime.private_state import PrivateState

run_id = UUID(sys.argv[1])
out = sys.argv[2]
url = os.environ["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
ps = PrivateState(os.environ["COMPASS_RUNTIME_STATE_KEY"])
result = {"run": str(run_id), "messages": [], "steps": []}
with psycopg.connect(url) as conn:
    cur = conn.cursor()
    cur.execute("select config_snapshot, status, reason_code, created_at, started_at, finished_at, active_ms from agent_run where id=%s", (run_id,))
    snap, status, reason, created, started, finished, active = cur.fetchone()
    result.update(status=status, reason=reason, created=str(created), started=str(started),
                  finished=str(finished), active_ms=active, context=snap.get("contextRuntime"))
    cur.execute("select ordinal, channel, role, status, tool_call_id, public_content, private_content, step_id from agent_message where run_id=%s order by ordinal", (run_id,))
    for ordinal, channel, role, st, tcid, pub, priv, step in cur.fetchall():
        body = pub
        if priv is not None:
            try:
                body = ps.open(run_id, "context-message", bytes(priv))
            except Exception as exc:  # noqa: BLE001
                body = f"<undecryptable {exc}>"
        result["messages"].append(dict(ordinal=ordinal, channel=channel, role=role, status=st,
                                       tool_call_id=tcid, step=str(step) if step else None, body=body))
    cur.execute("""select s.ordinal, s.node_key, s.kind, s.status, a.number, a.status, a.error_code,
                          a.input_content, a.output_content, a.created_at, a.finished_at, a.receipt
                   from agent_step s left join agent_attempt a on a.step_id=s.id
                   where s.run_id=%s order by s.ordinal, a.number""", (run_id,))
    for row in cur.fetchall():
        o, node, kind, sst, num, ast, err, inp, outp, c, f, receipt = row
        def opened(blob, purpose):
            if blob is None:
                return None
            try:
                return ps.open(run_id, purpose, bytes(blob))
            except Exception as exc:  # noqa: BLE001
                return f"<undecryptable {exc}>"
        result["steps"].append(dict(ordinal=o, node=node, kind=kind, step_status=sst, attempt=num,
                                    attempt_status=ast, error=err, created=str(c), finished=str(f),
                                    receipt=receipt,
                                    input=opened(inp, "attempt-input") if kind != "model" else "<model input omitted>",
                                    output=opened(outp, "attempt-output")))
with open(out, "w", encoding="utf-8") as fh:
    json.dump(result, fh, ensure_ascii=False, indent=1, default=str)
print("ok", len(result["messages"]), len(result["steps"]))

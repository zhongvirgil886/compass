"""只读导出一个 Run 每次模型调用的请求帧（agent_step.prepared_context，kind=model-frame）。

请求帧里是这一步真正发给模型的消息与工具声明，以及上下文装配回执。
用法：PYTHONPATH=apps/agent/src .venv/bin/python learning/全流程/_build/export/export_frames.py <run_id> <out.json>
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

from compass_agent.runtime.private_state import SecretStore  # noqa: E402

run = UUID(sys.argv[1])
ss = SecretStore(os.environ["COMPASS_RUNTIME_STATE_KEY"])
url = os.environ["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
out = []
with psycopg.connect(url) as c:
    c.read_only = True
    for sid, o, kind, key, frame in c.execute(
        "select id, ordinal, kind, node_key, prepared_context from agent_step where run_id=%s and prepared_context is not null order by ordinal",
        (run,),
    ):
        v = ss.open(bytes(frame).decode(), "runtime-state")
        assert v["runId"] == str(run) and v["kind"] == "model-frame", v.get("kind")
        out.append(dict(step=str(sid), ordinal=o, kind=kind, node_key=key, frame=v["data"]))
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("ok frames", len(out), [x["ordinal"] for x in out])

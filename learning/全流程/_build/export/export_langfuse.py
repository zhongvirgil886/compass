"""只读导出一个 Run 在本机 Langfuse 里的 trace（Langfuse 公开 API 原始响应，不改结构）。

trace_id 取自 Agent 库 context_decision_summary；Langfuse 项目 Key 从 work/observability/stack.env 读取，不输出。
用法：.venv/bin/python learning/全流程/_build/export/export_langfuse.py <run_id> <out.json>
"""

import json
import os
import re
import sys

import httpx
import psycopg

ROOT = os.path.join(os.path.dirname(__file__), *[".."] * 4)
LF = "http://127.0.0.1:8104"


def env_file(path, keys):
    out = {}
    for line in open(os.path.join(ROOT, path), encoding="utf-8"):
        m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
        if m and m.group(1) in keys:
            out[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return out


db = env_file(".env", {"AGENT_MIGRATION_DATABASE_URL"})["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
keys = env_file("work/observability/stack.env", {"COMPASS_LANGFUSE_PUBLIC_KEY", "COMPASS_LANGFUSE_SECRET_KEY"})
run = sys.argv[1]
with psycopg.connect(db) as c:
    c.read_only = True
    trace_ids = sorted({r[0] for r in c.execute("select trace_id from context_decision_summary where run_id=%s and trace_id is not null", (run,))})
if not trace_ids:
    sys.exit("no trace_id recorded for this run")

auth = (keys["COMPASS_LANGFUSE_PUBLIC_KEY"], keys["COMPASS_LANGFUSE_SECRET_KEY"])
out = dict(run_id=run, langfuse=LF, trace_ids=trace_ids, traces={}, observations={})
with httpx.Client(base_url=LF, auth=auth, timeout=60) as h:
    for tid in trace_ids:
        r = h.get(f"/api/public/traces/{tid}")
        out["traces"][tid] = dict(status=r.status_code, body=r.json() if r.status_code == 200 else r.text[:500])
        obs, cursor = [], None
        while True:
            params = {
                "traceId": tid,
                "fields": "core,basic,usage,io,metadata,model",
                "expandMetadata": "prompts_used,skills_selected,tools_selected,capabilities_excluded",
                "limit": 100,
            }
            if cursor:
                params["cursor"] = cursor
            r = h.get("/api/public/v2/observations", params=params)
            if r.status_code != 200:
                obs.append(dict(error=r.status_code, body=r.text[:500]))
                break
            body = r.json()
            obs.extend(body.get("data", []))
            cursor = (body.get("meta") or {}).get("cursor")
            if not cursor:
                break
        out["observations"][tid] = obs
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("ok traces", len(trace_ids), "observations", {t: len(v) for t, v in out["observations"].items()})

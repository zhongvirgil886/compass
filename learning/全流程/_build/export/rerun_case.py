"""以 teaching.analyst 身份经 Web BFF（与 Chat 前端同一接口 analysis/sessions/submit）重跑案例原题，等 Run 结束。

只打印 Run / 会话 / trace 标识与状态；密码从 work/local-config/web-accounts.md 读取，不输出。
用法：.venv/bin/python learning/全流程/_build/export/rerun_case.py <out.json>
"""

import json
import os
import re
import sys
import time
import uuid

import httpx
import psycopg

ROOT = os.path.join(os.path.dirname(__file__), *[".."] * 4)
WEB = "http://127.0.0.1:8100"
API = WEB + "/api/web/v1/"
TENANT = "99500000-0000-4000-8000-000000000010"
WORKSPACE = "99500000-0000-4000-8000-000000000020"
PROVIDER = "7679014b-bfa0-41cf-8bff-35c9e4350233"  # 原 Run 5036e40e 选用的 deepseek-v4-pro
QUESTION = "帮我翻一下 2025 年 11 月 17 号那周的支付记录，找出失败最多的那天，再看看当天成功支付的销售额比上周同一天多了还是少了，差多少钱？"

for _l in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    _m = re.match(r"^([A-Z0-9_]+)=(.*)$", _l.strip())
    if _m and _m.group(1) == "AGENT_MIGRATION_DATABASE_URL":
        os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))
accounts = open(os.path.join(ROOT, "work/local-config/web-accounts.md"), encoding="utf-8").read()
password = re.search(r"^- 密码：`([^`]+)`", accounts, re.M).group(1)

h = {"Origin": WEB, "Content-Type": "application/json"}
with httpx.Client(timeout=60) as c:
    r = c.post(API + "auth/login", headers=h, json={"loginName": "teaching.analyst", "password": password})
    if r.status_code != 200:
        sys.exit(f"login failed: HTTP {r.status_code} {r.text[:200]}")
    s = c.get(API + "session", params={"tenantId": TENANT, "workspaceId": WORKSPACE})
    s.raise_for_status()
    csrf = s.json()["csrfToken"]
    request_id = str(uuid.uuid4())
    body = {
        "tenantId": TENANT,
        "workspaceId": WORKSPACE,
        "question": QUESTION,
        "requestId": request_id,
        "selection": {"mode": "fixed", "provider_id": PROVIDER},
        "sessionId": None,
    }
    sub = c.post(API + "analysis/sessions/submit", headers={**h, "x-csrf-token": csrf}, json=body)
    accepted = dict(status=sub.status_code, headers={k: v for k, v in sub.headers.items() if k.lower().startswith(("x-compass", "traceparent", "x-trace"))}, body=sub.json() if sub.headers.get("content-type", "").startswith("application/json") else sub.text[:500])
    print("submit", json.dumps(accepted, ensure_ascii=False)[:600])
    if sub.status_code >= 300:
        sys.exit(1)

url = os.environ["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
run = None
deadline = time.time() + 900
with psycopg.connect(url, autocommit=True) as db:
    while time.time() < deadline:
        row = db.execute(
            "select id, status, reason_code, created_at, finished_at from agent_run where config_snapshot->'command'->>'requestId'=%s",
            (request_id,),
        ).fetchone()
        if row:
            run = row
            if row[4] is not None or row[1] in ("completed", "failed", "cancelled", "waiting"):
                break
        time.sleep(5)
out = dict(request_id=request_id, accepted=accepted, run_id=str(run[0]) if run else None, status=run[1] if run else None, reason=run[2] if run else None, created_at=str(run[3]) if run else None, finished_at=str(run[4]) if run else None)
with open(sys.argv[1], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("run", json.dumps(out, ensure_ascii=False, default=str)[:400])

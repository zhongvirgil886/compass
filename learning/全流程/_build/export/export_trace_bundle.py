"""导出一个 Run 的完整 trace 包，并做交叉核对。

三个来源（都是老师方案自带的记录，不做加工，原样保存）：
1. ContextOps 官方接口（Web BFF /api/web/v1/contextops/*，以 teaching.analyst 身份，与页面同一通道）：
   runs/{run}/flow 全链路节点；snapshots/{ref} 每一步入窗上下文的解密快照（每次读取写一条 snapshot_viewed 审计）。
2. Agent 库只读：agent_step.prepared_context 请求帧（真正发给模型的 request）、model_call 用量、agent_run 状态。
3. Langfuse 公开 API（由 export_langfuse.py 另行导出）。

快照 14 天后会被 Scheduler 清理（compass_context_snapshot_ttl_days=14），所以要在到期前导出。
用法：PYTHONPATH=apps/agent/src .venv/bin/python learning/全流程/_build/export/export_trace_bundle.py <run_id> <out_dir>
"""

import datetime
import hashlib
import json
import os
import re
import sys
from uuid import UUID

import httpx
import psycopg

ROOT = os.path.join(os.path.dirname(__file__), *[".."] * 4)
WEB = "http://127.0.0.1:8100"
API = WEB + "/api/web/v1/"
SCOPE = {"tenantId": "99500000-0000-4000-8000-000000000010", "workspaceId": "99500000-0000-4000-8000-000000000020"}

env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m and m.group(1) in ("AGENT_MIGRATION_DATABASE_URL", "COMPASS_RUNTIME_STATE_KEY"):
        env[m.group(1)] = m.group(2).strip().strip('"').strip("'")
password = re.search(r"^- 密码：`([^`]+)`", open(os.path.join(ROOT, "work/local-config/web-accounts.md"), encoding="utf-8").read(), re.M).group(1)

from compass_agent.runtime.private_state import SecretStore  # noqa: E402

run = sys.argv[1]
out_dir = sys.argv[2]
os.makedirs(os.path.join(out_dir, "snapshots"), exist_ok=True)
files = {}


def save(name, data):
    path = os.path.join(out_dir, name)
    text = json.dumps(data, ensure_ascii=False, indent=1, default=str)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    files[name] = dict(bytes=len(text.encode()), sha256=hashlib.sha256(text.encode()).hexdigest())


# ---------------------------------------------------------------- 1. ContextOps 官方接口
with httpx.Client(timeout=60) as c:
    r = c.post(API + "auth/login", headers={"Origin": WEB, "Content-Type": "application/json"}, json={"loginName": "teaching.analyst", "password": password})
    r.raise_for_status()
    flow = c.get(API + f"contextops/runs/{run}/flow", params=SCOPE)
    flow.raise_for_status()
    flow = flow.json()
    save("contextops-flow.json", flow)
    refs = sorted(set(re.findall(r"csnp_[0-9a-f]{32}", json.dumps(flow))))
    snaps, denied = {}, {}
    for ref in refs:
        s = c.get(API + f"contextops/snapshots/{ref}", params=SCOPE)
        if s.status_code != 200:
            denied[ref] = dict(status=s.status_code, body=s.json() if s.headers.get("content-type", "").startswith("application/json") else s.text[:300])
            continue
        snaps[ref] = s.json()
        save(f"snapshots/{ref}.json", snaps[ref])
    save("snapshots-denied.json", denied)

# ---------------------------------------------------------------- 2. Agent 库
ss = SecretStore(env["COMPASS_RUNTIME_STATE_KEY"])
db = env["AGENT_MIGRATION_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
with psycopg.connect(db) as c:
    c.read_only = True
    st = c.execute("select status, reason_code, created_at, finished_at, config_snapshot from agent_run where id=%s", (UUID(run),)).fetchone()
    frames = []
    for sid, o, kind, key, frame in c.execute(
        "select id, ordinal, kind, node_key, prepared_context from agent_step where run_id=%s and prepared_context is not null order by ordinal",
        (UUID(run),),
    ):
        v = ss.open(bytes(frame).decode(), "runtime-state")
        assert v["runId"] == run and v["kind"] == "model-frame"
        frames.append(dict(step=str(sid), ordinal=o, kind=kind, node_key=key, frame=v["data"]))
    calls = [
        dict(call_id=str(r[0]), purpose=r[1], status=r[2], started_at=str(r[3]), duration_ms=r[4], usage=r[5], model=r[6])
        for r in c.execute(
            "select call_id, purpose, status, started_at, duration_ms, usage, response_model from model_call where run_id=%s order by started_at",
            (UUID(run),),
        )
    ]
    messages = []
    for o, ch, role, status, tc, pub, priv, created in c.execute(
        "select ordinal, channel, role, status, tool_call_id, public_content, private_content, created_at from agent_message where run_id=%s order by ordinal",
        (UUID(run),),
    ):
        item = dict(ordinal=o, channel=ch, role=role, status=status, tool_call_id=tc, created_at=str(created), public=pub)
        if priv is not None:
            v = ss.open(bytes(priv).decode(), "runtime-state")
            assert v["runId"] == run
            item.update(private_kind=v["kind"], private=v["data"])
        messages.append(item)
    snap_rows = {r[0]: dict(step_id=str(r[1]), sha256=r[2], expires_at=str(r[3])) for r in c.execute("select snapshot_ref, step_id, content_sha256, expires_at from context_snapshot where run_id=%s", (UUID(run),))}
save("agent-run.json", dict(run_id=run, status=st[0], reason=st[1], created_at=str(st[2]), finished_at=str(st[3]), command=st[4].get("command"), observability=st[4].get("observability")))
save("request-frames.json", frames)
save("model-calls.json", calls)
save("messages.json", messages)

# ---------------------------------------------------------------- 3. 交叉核对
checks = []
lf_path = os.path.join(os.path.dirname(out_dir.rstrip("/")), f"langfuse-{run[:8]}.json")
if os.path.exists(lf_path):
    lf = json.load(open(lf_path, encoding="utf-8"))
    obs = lf["observations"][lf["trace_ids"][0]]
    gens = sorted([o for o in obs if o["type"] == "GENERATION"], key=lambda o: o["startTime"])
    lf_usage = [(g["usageDetails"] or {}).get("input") for g in gens]
    db_usage = [(x["usage"] or {}).get("input_tokens", (x["usage"] or {}).get("prompt_tokens")) for x in calls]
    checks.append(dict(check="Langfuse generation 个数 = model_call 行数", langfuse=len(gens), db=len(calls), ok=len(gens) == len(calls)))
    checks.append(dict(check="每次调用输入 tokens 一致", langfuse=lf_usage, db=db_usage, ok=lf_usage == db_usage))
checks.append(dict(check="ContextOps 引用的快照都在库里", refs=len(refs), db=len(snap_rows), ok=set(refs) <= set(snap_rows)))
checks.append(dict(check="官方接口能读出的快照", readable=len(snaps), denied={k: v["status"] for k, v in denied.items()}, ok=not denied))
checks.append(dict(check="快照 sha256 与库一致", ok=all(snaps[r].get("content_sha256") == snap_rows[r]["sha256"] for r in snaps)))
# 快照入窗消息 vs 请求帧消息（同一步）
by_frame = [[m.get("content") for m in f["frame"]["input"]["request"]["messages"]] for f in frames]
matched = 0
for r in snaps:
    content = snaps[r].get("content") or snaps[r].get("payload") or {}
    assembled = [m.get("content") for m in content.get("assembled", [])] if isinstance(content, dict) else []
    if assembled and assembled in by_frame:
        matched += 1
business = [r for r in snaps if snaps[r]["payload"].get("toolAssembly") is not None or len(snaps[r]["payload"].get("assembled", [])) > 1]
checks.append(dict(check="业务步骤快照 assembled 与同一步请求帧 messages 逐字相同（识别步骤快照只存分类输入，结构不同）", snapshots=len(snaps), business=len(business), matched=matched, ok=matched == len(business)))
manifest = dict(
    run_id=run,
    exported_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    snapshot_expires=sorted({v["expires_at"] for v in snap_rows.values()}),
    sources={
        "contextops-flow.json": "Web BFF GET /api/web/v1/contextops/runs/{run}/flow（ContextOps 页面同一接口）",
        "snapshots/*.json": "Web BFF GET /api/web/v1/contextops/snapshots/{ref}（解密快照，读取写审计 snapshot_viewed）",
        "request-frames.json": "Agent 库 agent_step.prepared_context 解密（真正发给模型的 request + 装配回执）",
        "model-calls.json": "Agent 库 model_call（用量、耗时）",
        "messages.json": "Agent 库 agent_message 全部消息（公开内容 + 解密私有内容：模型输出、工具调用与结果、最终回答）",
        "agent-run.json": "Agent 库 agent_run（状态、受理命令、观测关联）",
        f"../langfuse-{run[:8]}.json": "Langfuse 公开 API v2 observations（OTel span，持久 Run 不含正文）",
    },
    files=files,
    checks=checks,
)
save("manifest.json", manifest)
print(json.dumps(dict(files=len(files), checks=[(x["check"], x["ok"]) for x in checks]), ensure_ascii=False, indent=1))

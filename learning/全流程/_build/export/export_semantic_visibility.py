"""只读导出：案例 Run 首包里术语“销售额”的 denotes 关系、3 个目标指标的使用范围，以及提问人的部门成员关系与授权。

用来解释 3.2 里“术语指向 3 个指标，为什么只剩支付 GMV”。查询的是当前库状态，导出时间写进文件。
用法：.venv/bin/python learning/全流程/_build/export/export_semantic_visibility.py <frames.json> <out.json>
"""

import datetime
import json
import os
import re
import sys

import psycopg

for _l in open(os.path.join(os.path.dirname(__file__), *[".."] * 4, ".env"), encoding="utf-8"):
    _m = re.match(r"^([A-Z0-9_]+)=(.*)$", _l.strip())
    if _m and _m.group(1) == "WEB_DATABASE_URL":
        os.environ.setdefault(_m.group(1), _m.group(2).strip().strip('"').strip("'"))

frames = json.load(open(sys.argv[1], encoding="utf-8"))
first = next(x for x in frames if x["frame"]["input"]["request"].get("tools"))
pack = json.loads(first["frame"]["input"]["request"]["messages"][2]["content"])
term = next(i for i in pack["items"] if i["code"] == "term.sales_amount")
TENANT = "99500000-0000-4000-8000-000000000010"
USER = "99500000-0000-4000-8000-000000000003"

url = os.environ["WEB_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
out = dict(
    captured_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    source="只读查询 WEB_DATABASE_URL 的 web.semantic_* 与 web.tenant_member（当前库状态）",
    term=dict(code=term["code"], version_id=term["version_id"]),
)
with psycopg.connect(url) as c:
    c.read_only = True
    us = c.execute(
        "select s.kind, s.department_key from web.semantic_versions v join web.semantic_scopes s on s.scope_id=v.usage_scope_id where v.version_id=%s",
        (term["version_id"],),
    ).fetchone()
    out["term"]["usage_scope"] = dict(kind=us[0], department=us[1])
    pins = json.load(open(os.path.join(os.path.dirname(sys.argv[1]), "web-semantic-release-pins.json"), encoding="utf-8"))["releases"]
    out["pin_partitions"] = {
        r["partition_id"]: c.execute("select kind from web.semantic_scopes where scope_id=%s", (r["partition_id"],)).fetchone()[0]
        for r in pins
    }
    out["denotes"] = [
        dict(target=r[0], relation_scope=dict(kind=r[1], department=r[2]))
        for r in c.execute(
            """select a.code, s.kind, s.department_key from web.semantic_relations r
               join web.semantic_assets a on a.asset_id=r.to_asset_id join web.semantic_scopes s on s.scope_id=r.scope_id
               where r.kind='denotes' and r.from_version_id=%s order by a.code""",
            (term["version_id"],),
        )
    ]
    member = c.execute(
        "select id, role_key, status from web.tenant_member where tenant_id=%s and user_id=%s", (TENANT, USER)
    ).fetchone()
    out["actor"] = dict(
        role=member[1],
        status=member[2],
        departments=[
            dict(department=r[0], valid_from=str(r[1]), revoked_at=r[2])
            for r in c.execute(
                """select s.department_key, m.valid_from, m.revoked_at from web.semantic_scope_memberships m
                   join web.semantic_scopes s on s.scope_id=m.scope_id where m.tenant_member_id=%s and s.kind='department'""",
                (member[0],),
            )
        ],
    )
    out["targets"] = {}
    for d in out["denotes"]:
        code = d["target"]
        rows = c.execute(
            """select distinct s.kind, s.department_key from web.semantic_assets a join web.semantic_versions v on v.asset_id=a.asset_id
               join web.semantic_scopes s on s.scope_id=v.usage_scope_id where a.code=%s and s.tenant_id=%s""",
            (code, TENANT),
        ).fetchall()
        grants = c.execute(
            """select (g.member_id=%s) as to_actor, ds.department_key, g.active from web.semantic_asset_grants g
               join web.semantic_assets a on a.asset_id=g.asset_id left join web.semantic_scopes ds on ds.scope_id=g.department_id
               where a.code=%s and g.tenant_id=%s""",
            (member[0], code, TENANT),
        ).fetchall()
        out["targets"][code] = dict(
            usage_scopes=[dict(kind=r[0], department=r[1]) for r in rows],
            grants=[dict(to_actor=r[0], department=r[1], active=r[2]) for r in grants],
        )
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, indent=1, default=str)
print("ok", json.dumps(out, ensure_ascii=False, default=str))

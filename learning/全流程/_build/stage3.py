"""阶段 3 页面（3.1 system、3.2 语义首包、3.3 工具声明、3.4 首次业务调用）的内容，全部从证据读取。

证据：
- evidence/run-<ID8>-frames.json：第一次业务调用的请求帧（真正发给模型的消息、工具声明、装配回执）
- evidence/promptops-gen3.json：PromptOps 第 3 代原件（sha256 与装配回执逐个比对）
- evidence/run-<ID8>-dump.json：模型返回与用量；run-<ID8>-private-all.json：技能目录回执
规则：摘录按关键词从原文里取整行，找不到就让生成失败；源码行号按 CODE 提交用锚点文字现场计算（_ln）。
"""

import hashlib
import json
import subprocess
from html import escape
from pathlib import Path

from helpers import C, P, PRE, SRC, TABLE, UL

HERE = Path(__file__).resolve().parent
EVID = HERE.parent / "evidence"
ROOT = HERE.parents[2]
ID8 = "c6fb3db9"
CODE = "d6b45ee"


def _rd(name):
    return json.loads((EVID / name).read_text(encoding="utf-8"))


def _e(s):
    return escape(str(s), quote=False)


def _sha(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def _ev(name):
    return f'<a href="{{EV}}{name}">{name}</a>'


_F = {}
_SRC = {}


def _ln(path, needle, span=0, nth=1):
    """按 CODE 提交的源码现场找行号：返回 “文件名:行” 或 “文件名:起-止”（span 为多出的行数）。找不到就让生成失败。"""
    if path not in _SRC:
        _SRC[path] = subprocess.run(["git", "show", f"{CODE}:{path}"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split("\n")
    hits = [i + 1 for i, ln in enumerate(_SRC[path]) if needle in ln]
    if len(hits) < nth:
        raise SystemExit(f"{path}@{CODE} 找不到：{needle}")
    n = hits[nth - 1]
    name = path.rsplit("/", 1)[1]
    return f"{name}:{n}" + (f"-{n + span}" if span else "")


def _span(path, start, end):
    """从含 start 的行到其后第一处含 end 的行。"""
    a = int(_ln(path, start).split(":")[1])
    lines = _SRC[path]
    b = next(i + 1 for i in range(a - 1, len(lines)) if end in lines[i])
    return f"{path.rsplit('/', 1)[1]}:{a}-{b}"


PIPE = "apps/agent/src/compass_agent/context_runtime/pipeline.py"
STEP = "apps/agent/src/compass_agent/context_runtime/model_step.py"


def _load():
    if _F:
        return _F
    frames = _rd(f"run-{ID8}-frames.json")
    dump = _rd(f"run-{ID8}-dump.json")
    priv = _rd(f"run-{ID8}-private-all.json")
    gen = _rd("promptops-gen3.json")
    layout = json.loads(
        subprocess.run(
            ["git", "show", f"{CODE}:apps/agent/src/compass_agent/promptops/legacy_layout.json"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )["members"]
    first = next(x for x in frames if x["kind"] == "model" and x["frame"]["input"]["request"].get("tools"))
    f3 = first["frame"]
    msgs = sorted((x["ordinal"], x["data"]) for x in priv if x["kind"] == "context-message")
    req = f3["input"]["request"]
    # 请求帧里的消息就是解密出的连续几条 context 消息（用于页面上的“消息 N”编号）
    want = [m["content"] for m in req["messages"]]
    mord = next(
        [o for o, _ in msgs[i : i + len(want)]]
        for i in range(len(msgs))
        if [d.get("content") for _, d in msgs[i : i + len(want)]] == want
    )
    _F.update(
        frames=frames,
        dump=dump,
        priv=priv,
        gen=gen,
        layout=layout,
        req=req,
        rc=f3["receipt"],
        step=first["ordinal"],
        mord=mord,
        steps={s["ordinal"]: s for s in dump["steps"]},
        skill=next(x["data"] for x in priv if x["kind"] == "skills/v1/work-entry/root"),
    )
    return _F


# ------------------------------------------------------------------ 3.1 system：13 段

# 逻辑路径 → (标题, 为什么装入, 源码位置, 核心规则关键词)
META = {
    "shared/fragments/base.md": (
        "基础角色：Role / Goals / Workflow / Rules",
        "每次业务调用都第一个装入",
        "profiles.py:232",
        ["你是 Compass Agent", "根据用户目标选择当前已注册的工具", "如实说明，不编造数字", "正式指标使用已批准的查询回执", "若某项的多个合理定义会改变结果"],
    ),
    "shared/fragments/semantics.md": (
        "指标口径与资产维护规则",
        "Run 绑定了已发布语义清单，且不在识别阶段",
        "profiles.py:238-239",
        ["从已发布目录发现和解释业务定义", "只要还有会改变答案的候选符合原话", "没有绑定时，可见的公式、归期", "在获准的明细上能按明确口径计算时继续计算"],
    ),
    "tasks/business_qa/system.md": (
        "经营问答",
        "阶段 2 路由出的任务类型是 business_qa",
        "profiles.py:240-241",
        ["围绕用户此刻要判断的一件事作答", "先看本次 Run 授权的语义摘要", "需要数字时核对公式、时间字段", "答复先给直接答案与期间"],
    ),
    "shared/stages/query.md": (
        "查询（阶段说明）",
        "当前阶段 phase = query",
        "profiles.py:245",
        ["确认字段、单位和统计边界", "记录实际期间、筛选范围"],
    ),
    "shared/skills/metric-check.md": (
        "指标口径核对（内置技能）",
        "内置技能 metric-check 适用于 query 阶段，依赖的 database_query 已授权",
        "profiles.py:127-133、246-260",
        ["核实期间、分母、单位与数据来源", "沿用当前身份的数据读取权限"],
    ),
    "shared/fragments/answer-work.md": (
        "工作与交付协议（无标题）",
        "Run 快照 answerProtocol = 3",
        "profiles.py:261-266",
        ["按用户目标自主选择当前可用工具", "已发布指标优先 query_metric", "单独调用 final_answer"],
    ),
    "support/routing/business.md": (
        "业务请求处理（回答提示词）",
        "主 Agent 的每次业务调用固定追加（子 Agent 换成 subagent/analysis.md）",
        _ln(STEP, '["support/routing/business.md"]'),
        ["你是 Compass 电商经营数据分析助手", "先了解表、字段和指标口径，再查询和分析", "依据实际工具结果回答"],
    ),
    "shared/tools/database-query.md": (
        "数据库查询规则",
        "声明的工具里有 database_query",
        _ln(PIPE, 'if "database_query" in names:', 1),
        ["表结构不确定时先通过标准 information_schema", "业务表查询与 information_schema 元数据查询必须分开调用", "使用 read_tool_result 按 ref 分页读取原件"],
    ),
    "shared/tools/schedule-guidance.md": (
        "定时任务规则",
        "声明的工具里有 schedule_read",
        _ln(PIPE, 'if "schedule_read" in names:', 1),
        ["定时任务使用 schedule_read", "等待确认与变更成功分开说明"],
    ),
    "shared/fragments/context-results.md": (
        "工具结果与历史的读法（无标题）",
        "Run 快照 optimizationVersion = 1",
        _ln(PIPE, 'if binding.get("optimizationVersion") == 1:', 1),
        ["先根据当前任务判断已有内容是否足够", "历史交接摘要包含先前目标"],
    ),
}


def _value(file):
    """按装配回执里的一项取 PromptOps 第 3 代原件，并核对 sha256。"""
    F = _load()
    asset = file["assetPath"]
    body = F["gen"]["files"][asset]["body"]
    assert _sha(body) == file["assetSha256"], asset
    keys = None
    if file["path"] == asset:
        val = body
    else:
        keys = F["layout"][file["path"]]["keys"]
        val = json.loads(body)
        for k in keys:
            val = val[k]
    assert _sha(val) == file["sha256"], file["path"]
    return val, keys


def _core(text, keywords):
    lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
    out = []
    for k in keywords:
        hit = next((ln for ln in lines if k in ln), None)
        if hit is None:
            raise SystemExit(f"阶段 3 摘录没有找到：{k}")
        hit = hit[2:] if hit.startswith("- ") else hit
        if hit not in out:
            out.append(hit)
    return out


def segments():
    """system 消息按来源切段；每段都断言逐字出现在消息里，段间只隔空白，合起来覆盖整条消息。"""
    F = _load()
    sysmsg = F["req"]["messages"][0]["content"]
    rc = F["rc"]
    segs = []
    for file in rc["files"]:
        if file["path"] not in META:
            continue
        val, keys = _value(file)
        title, why, src, kw = META[file["path"]]
        segs.append(dict(path=file["path"], asset=file["assetPath"], version=file["version"], keys=keys, text=val.strip(), title=title, why=why, src=src, kw=kw))
    scenes_file = next(f for f in rc["files"] if f["path"] == "support/routing/scenes.json")
    scenes_body, _ = _value(scenes_file)
    scene = json.loads(scenes_body)["scenes"][rc["scene"]]
    sop = scene["sop"]
    segs.append(
        dict(
            path=f"scenes.json · {rc['scene']}.sop",
            asset="support/routing/scenes.json",
            version=scenes_file["version"],
            keys=["scenes", rc["scene"], "sop"],
            text=sop.strip(),
            title=f"场景要求：{scene.get('name', rc['scene'])}（{rc['scene']} SOP）",
            why=f"不在识别阶段时，按阶段 2 选中的场景 {rc['scene']} 从场景目录取 sop",
            src=_ln(PIPE, 'if sop := scene.get("sop"):', 2),
            kw=["明确基准是上一等长期间、同比、预算还是目标", "列出两期原值、有符号差额和变化率"],
        )
    )
    hint_at = sysmsg.find("当前会话挂载了以下延迟加载扩展服务")
    if hint_at >= 0:
        hint_end = sysmsg.find(F["skill"]["l1_catalog_markdown"].strip(), hint_at)
        assert hint_end > hint_at
        segs.append(
            dict(
                path="延迟加载扩展服务提示（运行时生成）",
                asset=None,
                version=None,
                keys=None,
                text=sysmsg[hint_at:hint_end].strip(),
                title="延迟加载扩展服务提示",
                why=f"本步有 {F['rc']['toolAssembly']['deferred_count']} 个延迟加载的外部工具，按 MCP 服务汇总成提示，告诉模型先用 tool_search 激活；不来自 PromptOps",
                src=_ln("apps/agent/src/compass_agent/tools/tool_search_engine.py", "当前会话挂载了以下延迟加载扩展服务") + "、" + _ln(PIPE, "sections.append(deferred_catalog_hint)"),
                kw=["当前会话挂载了以下延迟加载扩展服务", "请先调用 `tool_search`"],
            )
        )
    cat = F["skill"]["l1_catalog_markdown"]
    segs.append(
        dict(
            path="技能目录提示（l1_catalog_markdown）",
            asset=None,
            version=F["skill"]["generation"],
            keys=None,
            text=cat.strip(),
            title="可用内置场景技能（available_skills）",
            why=f"技能第 {F['skill']['generation']} 代里本 Run 可用 {len(F['skill']['eligible_ids'])} 个，目录提示追加在 SOP 之后",
            src=_ln(PIPE, "sections.append(skill_catalog_hint)"),
            kw=["anomaly_attribution", "executive_dashboard_and_report"],
        )
    )
    pos = 0
    for s in segs:
        i = sysmsg.find(s["text"], pos)
        assert i >= 0 and not sysmsg[pos:i].strip(), s["title"]
        s["start"], s["end"] = i, i + len(s["text"])
        pos = s["end"]
    tail = sysmsg[pos:]
    assert tail.strip().startswith("本轮运行环境")
    i = pos + len(tail) - len(tail.lstrip())
    segs.append(
        dict(
            path="运行时生成（run_facts.py）",
            asset=None,
            version=None,
            keys=None,
            text=sysmsg[i:].strip(),
            title="本轮运行环境",
            why="受理时按当前身份生成，追加在 system 末尾，不来自 PromptOps",
            src="run_facts.py:20-26、55-",
            kw=["本轮当前时间（提问时）", "相对日期默认按该当地日期解释", "当前租户 ID"],
            start=i,
            end=len(sysmsg),
        )
    )
    assert segs[-1]["end"] == len(sysmsg)
    return segs


def _keys_of(asset):
    body = _load()["gen"]["files"][asset]["body"]
    if not asset.endswith(".json"):
        return None
    doc = json.loads(body)
    if asset == "support/routing/scenes.json":
        sc = doc["scenes"]
        return f"scenes 下 {len(sc)} 个场景（{min(sc)}…{max(sc)}），每个含 name、sop 等字段"
    return "、".join(f"{a}.{b}" for a, v in doc.items() for b in v)


def s3_1_cells():
    F = _load()
    segs = segments()
    gen = F["gen"]
    # 输入：按物理来源分组
    rows, seen = [], {}
    for s in segs:
        if s["asset"] is None:
            continue
        seen.setdefault(s["asset"], []).append(s)
    for asset, ss in seen.items():
        info = gen["files"][asset]
        keys = _keys_of(asset)
        used = "全文" if ss[0]["keys"] is None else "、".join(C(".".join(x["keys"])) for x in ss)
        first = []
        for x in ss:
            ln = [s.strip() for s in x["text"].split("\n") if s.strip() and not s.strip().lstrip("- ").startswith(("**", "#"))]
            first.append(_e(ln[0][2:] if ln[0].startswith("- ") else ln[0]))
        rows.append(
            [
                f"{C(asset)}<br><small>v{info['version']} · {info['bytes']:,} 字节</small>",
                _e(keys) if keys else "Markdown 单文件",
                used,
                "<br>".join(f"“{x}”" for x in first),
            ]
        )
    sk = F["skill"]
    rows.append(
        [
            f"技能目录<br><small>技能第 {sk['generation']} 代</small>",
            f"可用技能 {len(sk['eligible_ids'])} 个：" + "、".join(C(x.split(":")[1]) for x in sk["eligible_ids"]),
            "目录提示（每个技能一行说明）",
            f"约 {sk['l1_tokens']} tokens",
        ]
    )
    rows.append(["运行事实<br><small>不来自 PromptOps</small>", "受理时间、时区、租户、工作区", "全部", f"“{_e(_core(segs[-1]['text'], ['本轮当前时间'])[0])}”"])
    inp = (
        P(
            f"PromptOps 第 {gen['generation']} 代（{_e(gen['created'][:19])} UTC 发布，共 {gen['manifest_size']} 个文件；清单摘要 {C(gen['manifest_digest'][:12])}… 与本 Run 快照一致）"
            f"里有 {len(seen)} 个文件被用到，另加技能目录和运行事实。JSON 文件里有多个键，只取需要的那一个："
        )
        + TABLE(["来源文件", "里面有哪些键", "本 Run 取用", "取用部分的开头"], rows)
    )
    logic = UL(
        "按 Run 快照和阶段 2 的结果选文件：基础角色总是第一个；有语义清单加指标口径规则；任务 business_qa 加经营问答；阶段 query 加查询说明和内置技能 metric-check；answerProtocol 3 加交付协议；再按声明的工具加数据库查询规则、定时任务规则（profiles.py:232-266、"
        + _ln(PIPE, 'if "database_query" in names:', 12)
        + "）",
        "从第 3 代清单逐个取原件，JSON 资产按键抽取（promptops/legacy_layout.json 定义逻辑路径对应哪个键）；装配回执记下每个文件的版本和 sha256",
        "各段用空行拼接；不在识别阶段时，再追加场景 SOP、延迟加载扩展服务提示和技能目录（"
        + _ln(PIPE, "sections = [render(f.path, f.body, variables) for f in files]", 11)
        + "）；最后追加本轮运行环境（run_facts.py:20-26）",
        "识别阶段（阶段 2 的分类调用）用的是另一份 system：开头同样是基础角色（Role / Goals / Workflow / Rules），后接“识别交付目标”、意图分类器提示和“交付形式判定”，见阶段 2",
    )
    out_rows = []
    for n, s in enumerate(segs, 1):
        src = C(s["asset"]) + (f" · {C('.'.join(s['keys']))}" if s["keys"] else "") if s["asset"] else _e(s["path"])
        out_rows.append(
            [
                f"<b>{n}</b>",
                f"{_e(s['title'])}<br><small>{len(s['text']):,} 字</small>",
                f"{src}<br><small>{_e(s['why'])}（{C(s['src'])}）</small>",
                UL(*(_e(x) for x in _core(s["text"], s["kw"]))),
                f'<a href="#sys-{n}">全文 ↓</a>',
            ]
        )
    out = P(f"消息 {F['mord'][0]}，共 {len(F['req']['messages'][0]['content']):,} 字，按来源切成 {len(segs)} 段。每段列出几条核心规则原文，点“全文”跳到页面最下方的附录 A。") + TABLE(
        ["段", "标题", "来源 · 为什么装入", "核心规则（原文摘录）", ""], out_rows, cls="excerpt"
    )
    foot = SRC(
        ("实测", f"system 原文取自步骤 {F['step']} 的请求帧（{_ev(f'run-{ID8}-frames.json')}），与消息 {F['mord'][0]} 逐字一致；各段原件取自 {_ev('promptops-gen3.json')}，sha256 与装配回执逐个相符"),
        ("源码", f"段落顺序与装入条件见 {C('context_runtime/profiles.py')}、{C('context_runtime/pipeline.py')}、{C('context_runtime/model_step.py')}、{C('context_runtime/run_facts.py')} @{CODE}"),
    )
    return [["输入", inp], ["核心逻辑", logic], [f"输出（第一次业务调用的 system，消息 {F['mord'][0]}）", out]], foot


def appendix_system():
    segs = segments()
    parts = [P(f"步骤 {_load()['step']} 请求帧里 system 消息的全文，按来源分段，原样照录。<a href=\"#s3-1\">↑ 回到 3.1</a>")]
    for n, s in enumerate(segs, 1):
        src = (C(s["asset"]) + (f" · {C('.'.join(s['keys']))}" if s["keys"] else "") + f" · v{s['version']}") if s["asset"] else _e(s["path"])
        parts.append(
            f'<h3 id="sys-{n}">第 {n} 段 · {_e(s["title"])}</h3>'
            + P(f"<small>{src} · 第 {s['start']:,}–{s['end']:,} 字 · {_e(s['why'])}</small> <a href=\"#s3-1\">↑ 回到 3.1</a>")
            + PRE(s["text"])
        )
    return "".join(parts)


# ------------------------------------------------------------------ 3.2 语义首包

PIN_FILE = "web-semantic-release-pins.json"
VIS_FILE = f"semantic-visibility-{ID8}.json"
REPLAY_FILE = "search-2026-12-06-q1.json"
DEPT = {"sales": "销售部", "finance": "财务部"}

SCOPE = {"tenant": "本租户", "platform": "平台公共"}
# authorized_resolution.metric 的字段，顺序与含义按 runtime.ts:35-57 safe()
METRIC_FIELDS = {
    "code": "指标编码",
    "name": "名称",
    "version": "版本号",
    "domain": "业务域",
    "kind": "资产类型",
    "summary": "定义摘要",
    "formula": "计算公式（截 280 字）",
    "grain": "统计粒度",
    "event_time": "归期用的时间字段",
    "known_at": "数据可见截止条件",
    "timezone": "分天时区",
    "unit": "单位",
    "additivity": "可加性",
    "aggregation": "汇总方式",
    "dimensions": "允许的维度",
    "filters": "固定过滤条件",
    "exceptions": "例外与限制（截 280 字）",
    "executable": "有没有执行绑定（!!binding_id）；没有绑定时第 5 步状态是 unavailable_binding",
    "asset_id": "资产 ID",
    "version_id": "版本 ID",
    "owner_scope_id": "所属范围 ID",
}


def pack():
    return json.loads(_load()["req"]["messages"][2]["content"])


def _norm(v):
    """与 Web 端 normalize 一致：NFKC、去首尾空白、合并空白、小写，再去掉汉字与字母数字之间的排版空格（drafts.ts:286、runtime.ts:10-15）。"""
    import re
    import unicodedata

    v = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", v).strip()).lower()
    return re.sub(r"(?<=[一-鿿]) (?=[^\W_])|(?<=[^\W_]) (?=[一-鿿])", "", v)


def _in_question(item, q):
    """runtime.ts:58-62 matchingNames：code / 名称 / 别名里被原话包含的（长度 > 1）。"""
    nq = _norm(q)
    names = [item["code"], item["name"], *item.get("aliases", [])]
    out = []
    for n in names:
        k = _norm(n)
        if k and (nq == k or (len(k) > 1 and k in nq)) and n not in out:
            out.append(n)
    return out


def _pack_facts():
    F = _load()
    pk = pack()
    q = F["req"]["messages"][3]["content"]
    res = pk["authorized_resolution"]
    items = pk["items"]
    hit = [x for x in items if x["context_reason"] == "问题命中"]
    terms = [x for x in items if x["context_reason"] == "默认术语"]
    assert len(hit) + len(terms) == len(items) and all(x["kind"] == "term" for x in terms)
    named = {x["code"]: _in_question(x, q) for x in items}
    hit_codes = [c for c, v in named.items() if v]
    # 原话里出现名称的只有术语“销售额”，它就是解析结论里的 mention
    assert hit_codes == ["term.sales_amount"] and res["mention"] in named["term.sales_amount"], named
    assert len(hit) == 1 and hit[0]["code"] == res["metric"]["code"] and hit[0]["matched_terms"] == []
    vis = _rd(VIS_FILE)
    actor_depts = {d["department"] for d in vis["actor"]["departments"] if not d["revoked_at"]}
    rel = []
    for d in vis["denotes"]:
        rs = d["relation_scope"]
        # runtime.ts:115-119：关系范围等于术语的使用范围，或属于本人可用范围（平台/租户/工作区 + 所在部门，access.ts:51、100-104）
        link_ok = rs["kind"] == vis["term"]["usage_scope"]["kind"] or rs["kind"] in ("platform", "tenant", "workspace") or rs["department"] in actor_depts
        t = vis["targets"][d["target"]]
        us = t["usage_scopes"][0]
        granted = any(g["active"] and (g["to_actor"] or g["department"] in actor_depts) for g in t["grants"])
        # catalog.ts:150-156：指标要满足所在部门成员 / 岗位 / 管理权 / 生效授权之一；租户级使用范围不在其中
        visible = granted or (us["kind"] == "department" and us["department"] in actor_depts)
        rel.append(dict(target=d["target"], rel_scope=rs, use_scope=us, granted=granted, link_ok=link_ok, visible=visible))
    kept = [r["target"] for r in rel if r["link_ok"] and r["visible"]]
    assert kept == [res["metric"]["code"]] and len(res["family"]) == 1, (kept, res["family"])
    replay = _rd(REPLAY_FILE)
    # 重放用的 pins 必须与本 Run 冻结的 pins 相同，重放结果才能代表本 Run
    assert replay["context_first_pack"]["request"]["body"]["pins"] == F["dump"]["context"]["registry"]["pins"]
    assert replay["context_first_pack"]["response"]["items"] == items
    whole = next(x for x in replay["search"] if x["request"]["body"]["args"].get("query") == q)["response"]["items"]
    by_name = [x["code"] for x in whole if x["match_reason"] in ("提问包含名称或别名", "名称、代码或别名完全匹配")]
    assert by_name == ["term.sales_amount"], by_name
    zero = {x["request"]["body"]["args"]["query"]: len(x["response"]["items"]) for x in replay["search"] if "kinds" not in x["request"]["body"]["args"]}
    assert all(zero[k] == 0 for k in ("支付记录", "失败最多", "失败")), zero
    return dict(pk=pk, q=q, res=res, items=items, hit=hit, terms=terms, named=named, vis=vis, rel=rel, actor_depts=actor_depts, replay=replay)


def _scope_label(s):
    return DEPT.get(s.get("department"), s.get("department")) if s["kind"] == "department" else SCOPE.get(s["kind"], s["kind"])


def s3_2_cells():
    ref_q = _span(STEP, 'question = journal.context_questions.get(path, "")', "semantic_context_args(question, route.scene_id)")
    ref_pack = _span(PIPE, 'if registry_context and ctx.phase != "identify":', 'messages.insert(1, ChatMessage(role="user", content=canonical(content)')
    X = _pack_facts()
    F = _load()
    pk, q, res, items, terms, vis = X["pk"], X["q"], X["res"], X["items"], X["terms"], X["vis"]
    m = res["metric"]
    pins = _rd(PIN_FILE)["releases"]
    req_msgs = F["req"]["messages"]
    dept = "、".join(DEPT.get(d, d) for d in sorted(X["actor_depts"]))

    inp = TABLE(
        ["输入", "本 Run 的值", "怎么来的"],
        [
            ["原话 question", f"“{_e(q)}”<br><small>{len(q)} 字，整句原样传入</small>", f"Agent 取本轮原话，截到 2400 字后作为 {C('question')} 发给 Web（{C(ref_q)}、{C('routing/dictionary.py:53-57')}）"],
            ["场景提示 scene_hint", "SC-02 的类别名 + 场景名", f"Agent 一并发送；Web 的 context 分支解析了这个字段，但后面没有用它（{C('runtime.ts:239-244')}）"],
            ["提问人", f"销售部分析师：租户成员 role = {C(vis['actor']['role'])}，所在部门 = {dept}", f"Web 按服务令牌里的用户身份算出可用范围（{C('access.ts:34-84')}）；部门成员关系为库实测"],
            ["语义发布版本 pins", "；".join(f"{SCOPE[vis['pin_partitions'][r['partition_id']]]}第 {r['generation']} 代 {r['asset_count']} 个资产" for r in pins) + "<br><small>受理 Run 时冻结，同一 Run 内不变</small>", _ev(PIN_FILE)],
            ["接口", C("POST /api/internal/semantic/context"), f"Agent 经内部 HTTP 调 Web（{C('semantic/service.py:56-76')}）；Web 拥有语义数据，Agent 不直连 Web 库"],
        ],
    )

    rel_txt = []
    for r in X["rel"]:
        name = {"sales.paid_gmv": "支付 GMV", "sales.net_gmv": "现金流净 GMV", "finance.recognized_revenue": "确认收入"}.get(r["target"], r["target"])
        if not r["link_ok"]:
            why = f"丢弃：关系挂在{_scope_label(r['rel_scope'])}，提问人不在{_scope_label(r['rel_scope'])}"
        elif not r["visible"]:
            why = f"关系保留；但指标的使用范围是“{_scope_label(r['use_scope'])}”，普通成员看租户级指标要单独授权，库里没有 → 不在可见集合里，丢弃"
        else:
            why = f"保留：关系挂在{_scope_label(r['rel_scope'])}（提问人所在部门），指标对本人可见" + ("，另有一条对本人生效的授权" if r["granted"] else "")
        rel_txt.append(f"{_e(name)} {C(r['target'])}：{why}")

    term_rule = C("a.kind='term' OR …")
    steps = [
        ["1", "取本人可见的已发布资产", f"在 pins 内取资产，按身份过滤：属于平台或本租户的术语都可见（别人的个人范围除外）；指标和实体还要满足所在部门、岗位、管理权、单独授权之一（{C('catalog.ts:137-169')}，第 150 行 {term_rule}）", f"可见术语 {len(terms)} 个（全部进了首包）；指标总数这次没有导出"],
        ["2", "整句当作一个词去比名称", f"原话归一化后，包含某个资产的编码、名称或别名（长度 &gt; 1）就算命中，rank = 3（{C('runtime.ts:63-70')}、{C(':98')}）。不分词、不调模型", f"只有术语“销售额”命中：原话里有“{_e(res['mention'])}”。用同一身份和同一组 pins 复算检索接口（12-06 为旧 Run 做的重放），全部可见资产里名称被原话包含的也只有它（接口实测）"],
        ["3", "术语 → 它指向的指标", f"查术语的 {C('denotes')} 关系，只留关系范围等于术语使用范围（本租户）或属于本人可用范围的（{C('runtime.ts:115-120')}）", UL(*rel_txt)],
        ["4", "只留本人可见的指标", f"目标指标与第 1 步的可见集合取交集（{C('runtime.ts:121')}）", f"只剩 <b>支付 GMV</b>（{C(m['code'])}）"],
        ["5", "定状态", f"0 个 → {C('no_match')}；多于 1 个 → {C('needs_clarification')}，让提问人选；1 个但没有执行绑定 → {C('unavailable_binding')}；否则 {C('resolved')}（{C('runtime.ts:124-149')}）", f"1 个且有执行绑定 → {C(res['status'])}，mention = “{_e(res['mention'])}”"],
        ["6", "备用检索", f"第 2 步没得到 mention 时，才按句切词找相关候选（{C('runtime.ts:249-250')}、{C('retrieval.ts:60-73')}）", "已有 mention，没有执行"],
        ["7", "点名多个指标", f"原话里出现 2 个以上不同的指标或术语名称时，逐个解析放进 {C('requested_metrics')}（{C('runtime.ts:251-266')}）", "只出现 1 个名称 → 0 条"],
        ["8", "拼 items", f"先放命中的<b>指标和实体</b>（第 168 行跳过术语，最多 8 个），标“问题命中”；再把第 1 步的<b>全部</b>可见术语按编码排序附上，标“默认术语”，不看原话（{C('runtime.ts:152-194')}、{C(':280-291')}）", f"1 + {len(terms)} = {len(items)} 条。命中的术语“销售额”本身也在这 {len(terms)} 个默认术语里，标的是“默认术语”"],
        ["9", "Agent 封装成消息", f"取 Web 返回里的 items、resolution、requested_metrics，加上本会话之前的查询结果和来源标记 {C('source')}，按键名排序序列化成一条 user 消息（{C(ref_pack)}）", f"请求里的第 3 条消息，{len(req_msgs[2]['content']):,} 字；前面是 system 和组织信息，后面是原话"],
    ]
    logic = (
        P("全部在服务端按确定规则完成，不调用模型。第 1–8 步在 Web，第 9 步在 Agent：")
        + TABLE(["#", "做什么", "规则（源码 @" + CODE + "）", "本 Run 的结果"], steps, cls="steps")
    )

    named = X["named"]
    rows = []
    for i, it in enumerate(items, 1):
        is_metric = it["kind"] != "term"
        names = named[it["code"]]
        mark = "<b>原话命中</b>：“" + "”“".join(_e(n) for n in names[:1]) + "”" if names else ("否；由“销售额”推出" if is_metric else "否")
        rows.append(
            [
                str(i),
                "指标" if is_metric else "术语",
                f"<b>{_e(it['name'])}</b><br>{C(it['code'])}",
                _e("、".join(it.get("aliases") or [])) or "—",
                C(it["context_reason"]),
                mark,
                _e(it["summary"]) + ("<br><small>完整定义见下方 authorized_resolution.metric</small>" if is_metric else ""),
            ]
        )
    items_table = TABLE(["#", "类型", "名称 · 编码", "别名", "首包标注", "原话里出现了吗", "释义原文"], rows, cls="pack-items")

    mrows = [[C(k), _e(v), _e(json.dumps(m[k], ensure_ascii=False) if isinstance(m[k], (list, bool)) or m[k] is None else m[k])] for k, v in METRIC_FIELDS.items()]
    assert set(METRIC_FIELDS) == set(m), set(m) ^ set(METRIC_FIELDS)
    keys = TABLE(
        ["键", "本 Run 的值"],
        [
            [C("source"), f"{C(pk['source'])}：来源标记，表示内容来自已发布语义清单"],
            [C("authorized_resolution"), f"Web 对整句的解析结论，{len(res)} 个键：{C('status')} = {C(res['status'])}，{C('mention')} = “{_e(res['mention'])}”，{C('family')} = 1 个资产（支付 GMV），{C('metric')} = 支付 GMV 的 {len(m)} 个定义字段（下表）"],
            [C("items"), f"{len(items)} 条，见上表"],
            [C("requested_metrics"), f"{len(pk['requested_metrics'])} 条（第 7 步）"],
            [C("previous_results"), f"{len(pk['previous_results'])} 条：本会话之前没有查询结果（会话第一问）"],
        ],
    )
    out = (
        P(
            f"<b>原话命中的语义只有一个：术语“销售额”</b>。由它解析出唯一的指标<b>支付 GMV</b>（{C(m['code'])} v{m['version']}），在首包里标“问题命中”。"
            f"另外 {len(terms)} 个术语是本人可见的全部术语，每次都整批附上，和原话无关，标“默认术语”；“销售额”本身也在其中。"
            "首包里没有失败笔数一类的指标；按“支付记录”“失败最多”“失败”单独检索也都是 0 条（接口实测）。"
        )
        + f'<h4 id="pack-items">首包 items：全部 {len(items)} 条</h4>'
        + items_table
        + f"<h4>首包的 {len(pk)} 个键</h4>"
        + keys
        + '<h4 id="pack-metric">authorized_resolution.metric：支付 GMV 的定义字段</h4>'
        + P("模型调第一个工具之前就拿到了这些字段。")
        + TABLE(["字段", "含义（按字段名，源码 runtime.ts:35-57）", "本 Run 的值"], mrows)
        + P('<a href="#appx-pack">首包 JSON 全文（附录 B）↓</a>')
    )
    foot = SRC(
        ("实测", f"首包取自步骤 {F['step']} 的请求帧（{_ev(f'run-{ID8}-frames.json')}），与消息 {F['mord'][2]} 逐字一致；“原话里出现了吗”一列由构建脚本按 Web 端同一归一化规则逐条比对"),
        ("实测", f"术语的 3 条 denotes 关系、3 个指标的使用范围、提问人的部门和授权：只读查询 Web 库（{_ev(VIS_FILE)}，{_e(vis['captured_at'][:10])} 导出的当前库状态）"),
        ("接口实测", f"2026-12-06 为旧 Run 5036e40e 做的重放（请求体 run_id 是旧 Run，代码 baa5fbf），身份和 pins 与本 Run 相同，context 返回的 items 与本 Run 首包逐字段相同（{_ev(REPLAY_FILE)}）"),
        ("源码", f"{C('web/…/semantic/runtime.ts')}、{C('catalog.ts')}、{C('access.ts')}、{C('agent/…/context_runtime/pipeline.py')} @{CODE}"),
    )
    return [["输入", inp], ["核心逻辑（9 步）", logic], [f"输出（消息 {F['mord'][2]}，即请求的第 3 条消息）", out]], foot


def appendix_pack():
    pk = pack()
    return (
        P(f'消息 {_load()["mord"][2]} 的内容，原样取自步骤 {_load()["step"]} 的请求帧，只做了缩进排版。<a href="#s3-2">↑ 回到 3.2</a>')
        + PRE(json.dumps(pk, ensure_ascii=False, indent=2))
        + P('<a href="#s3-2">↑ 回到 3.2</a>')
    )


# ------------------------------------------------------------------ 3.3 工具声明


def tool_assembly():
    rc = _load()["rc"]
    ta = rc["toolAssembly"]
    exposed = [x["name"] for x in ta["exposed"]]
    assert exposed == [t["function"]["name"] for t in _load()["req"]["tools"]]
    return ta


ASM = "apps/agent/src/compass_agent/tools/assembler.py"


def s3_3_output():
    F = _load()
    ta = tool_assembly()
    meta = _rd(f"run-{ID8}-meta.json")
    bound = [b["alias"] for b in meta["tool_bindings"]]
    assert len(bound) == ta["authorized_count"]
    by = {}
    for x in ta["exposed"]:
        by.setdefault(x["channel"], []).append(x["name"])
    exposed = {x["name"] for x in ta["exposed"]}
    # 延迟加载清单的 “服务/工具名” 对回绑定别名 mcp_<服务>__<工具名>
    deferred = {}
    for d in ta["deferred"]:
        svc, name = d.split("/", 1)
        alias = next(a for a in bound if a.startswith("mcp_") and a.endswith("__" + name))
        deferred[alias] = (svc, name)
    excl = {x["name"]: x["reason"] for x in ta["excluded"]}
    silent = [a for a in bound if a not in exposed and a not in deferred and a not in excl]
    pack_rule = {
        "create_workflow": "workflow_pack：用户没选这个包，SC-02 也不在自动化场景（SC-29、SC-30）里",
        "discover_semantic_candidates": "semantic_govern：用户没选这个包，SC-02 不在管理场景（SC-36、SC-38）里，会话里也没有语义草稿",
        "review_semantic_change": "同上（semantic_govern）",
    }
    assert set(silent) == set(pack_rule), silent
    svcs = {}
    for alias, (svc, name) in deferred.items():
        svcs.setdefault(svc, []).append(name)
    ref_user = _ln(ASM, "def _matches_user_selected")
    ref_scene = _ln(ASM, "def _matches_scene_routed")
    ref_search = _ln(ASM, "searchable_deferred = (", 4)
    rows = [
        [f"声明 · always_on<br><small>{len(by['always_on'])} 个</small>", "、".join(C(x) for x in by["always_on"]), f"常驻通道，授权内都给。其中 {C('tool_search')} 只在有延迟加载工具时保留（{_ln(ASM, 'if not deferred_universe:')}），本步有 {ta['deferred_count']} 个，所以保留"],
        [f"声明 · scene_routed<br><small>{len(by['scene_routed'])} 个</small>", "、".join(C(x) for x in by["scene_routed"]), f"SC-02 不在轻量场景里，给 todo_write；python_analysis 的默认场景包含 SC-02（{ref_scene}，按源码判断）"],
        [
            f"延迟加载<br><small>{len(deferred)} 个</small>",
            "<br>".join(f"{_e(svc)}：" + "、".join(C(n) for n in names) for svc, names in svcs.items()),
            "外部 MCP 工具，只在 system 里给一段服务摘要（3.1 的“延迟加载扩展服务提示”），Schema 不展开；模型要先调 tool_search 激活，下一轮才能调用。本 Run 没有激活任何一个（activated_deferred_count = "
            + str(ta["activated_deferred_count"])
            + "）",
        ],
        *[["排除", C(n), f"{_e(r)}：scene_routed，默认场景列表里没有 SC-02"] for n, r in excl.items()],
        *[
            ["没有挂载", C(n), _e(pack_rule[n]) + f"（{ref_user}，按源码判断）。有延迟加载工具时，回执里的 deferred 只列外部工具（{ref_search}），这 3 个既不出现在回执里，也不能被 tool_search 搜到"]
            for n in silent
        ],
    ]
    frames = [x for x in F["frames"] if x["kind"] == "model" and x["frame"]["input"]["request"].get("tools")]
    digests = {x["frame"]["receipt"]["toolAssembly"]["prefix_digest"] for x in frames}
    no_tools = [x["ordinal"] for x in F["frames"] if x["kind"] == "model" and not x["frame"]["input"]["request"].get("tools")]
    chars = len(json.dumps(F["req"]["tools"], ensure_ascii=False))
    return (
        TABLE(["结果", "工具", "说明"], rows)
        + P(
            f"本 Run 绑定 {ta['authorized_count']} 个 = 声明 {ta['exposed_count']} + 延迟加载 {len(deferred)} + 排除 {len(excl)} + 没有挂载 {len(silent)}。"
            f"第一次业务调用的声明共 {chars:,} 字符，装配回执估算 {ta['declaration_tokens']:,} tokens；如果把延迟加载的 {len(deferred)} 个也展开，估算 {ta['full_declaration_tokens']:,} tokens，"
            f"延迟加载省下 {ta['saved_declaration_tokens']:,} tokens（{ta['token_saving_ratio']:.1%}）。"
            f"带工具的 {len(frames)} 次调用前缀摘要{'都是 ' + C(sorted(digests)[0]) if len(digests) == 1 else '有 ' + str(len(digests)) + ' 种'}；"
            f"回答阶段（模型步骤 {'、'.join(map(str, no_tools))}）不带工具。"
            f"{C('submit_semantic_change')} 不在绑定里：它要求语义 {C('govern')} 权限（{_ln('apps/agent/src/compass_agent/tools/business/submit_semantic_change/__init__.py', 'SPEC = tool(')}），分析师只有 read / query / draft，送审工具不进授权池。上表的 semantic_govern 是工具包名，和权限名不是一回事。"
        )
    )


def s3_3_inputs_logic():
    """3.3 的输入与核心逻辑：输入取自证据，逻辑按 assembler.py 的执行顺序，每步附本 Run 结果。"""
    F = _load()
    ta = tool_assembly()
    meta = _rd(f"run-{ID8}-meta.json")
    bound = [b["alias"] for b in meta["tool_bindings"]]
    mcp = [a for a in bound if a.startswith("mcp_")]
    caps = _rd(REPLAY_FILE)["manifest"]["response"]["capabilities"]
    rc = F["rc"]
    cmd = _rd(f"trace-{ID8}/agent-run.json")["command"]
    assert not any(k in cmd for k in ("packs", "selectedPacks", "selected_packs", "workflowAssetRef") if cmd.get(k))
    inp = TABLE(
        ["输入", "本 Run 的值", "来源"],
        [
            ["工具绑定（授权池）", f"{len(bound)} 个：静态工具 {len(bound) - len(mcp)} 个、MCP 工具 {len(mcp)} 个", f"{C('agent_tool_binding')}，受理时冻结（{_ev(f'run-{ID8}-meta.json')}）"],
            ["语义权限", "、".join(f"{k} = {str(v).lower()}" for k, v in caps.items()), f"12-06 为旧 Run 做的 manifest 重放（身份与本 Run 相同，{_ev(REPLAY_FILE)}）"],
            ["阶段 2 的结果", f"场景 {C(rc['scene'])}、任务 {C(rc['task'])}、阶段 {C(rc['phase'])}", f"请求帧装配回执（{_ev(f'run-{ID8}-frames.json')}）"],
            ["用户勾选", "没有勾选任何工具包或扩展（新会话直接提问）", f"受理命令只有 {'、'.join(C(k) for k in cmd)}（{_ev(f'trace-{ID8}/agent-run.json')} 的 command）"],
        ],
    )
    steps = [
        ["1", "常驻通道", f"channel = always_on 的工具全部放入（{_ln(ASM, 'always_on_list.append(entry)')}）", f"{len([x for x in ta['exposed'] if x['channel'] == 'always_on'])} 个"],
        ["2", "用户勾选通道", f"channel = user_selected 的工具只在命中所属包的条件时放入（{_ln(ASM, 'elif _matches_user_selected(entry, ctx):')}）", "0 个：create_workflow、discover_semantic_candidates、review_semantic_change 都没命中"],
        ["3", "场景通道", f"channel = scene_routed 的工具按场景、任务匹配（{_ln(ASM, '_matches_scene_routed(entry, ctx)')}）", f"{len([x for x in ta['exposed'] if x['channel'] == 'scene_routed'])} 个放入；sub_agent 没匹配，记为排除（scene）"],
        ["4", "其余进候选", f"没进前三步的工具放进延迟候选（{_ln(ASM, 'deferred_candidates[name] = entry')}）", "上面没命中的 3 个静态工具和 sub_agent"],
        ["5", "MCP 工具分组", f"按加载模式把 MCP 工具分成直接声明和延迟加载（{_ln(ASM, 'eager_mcp_list, deferred_universe = partition_mcp_tools(')}）", f"{ta['deferred_count']} 个全部延迟加载"],
        ["6", "tool_search 去留", f"没有延迟加载的工具时去掉 tool_search（{_ln(ASM, 'if not deferred_universe:')}）", "有 8 个，保留"],
        ["7", "写装配回执", f"回执的 deferred 在有 MCP 延迟工具时只列它们（{_ln(ASM, 'searchable_deferred = (', 4)}）", "回执里没有第 4 步的 3 个静态工具"],
    ]
    logic = P("按执行顺序（源码 @" + CODE + "，规则为源码，结果为实测）：") + TABLE(["#", "做什么", "规则", "本 Run 的结果"], steps, cls="steps")
    return inp, logic


# ------------------------------------------------------------------ 3.4 首次业务调用


def first_call():
    F = _load()
    s = F["steps"][F["step"]]
    r = s["output"]["result"]
    att = r["execution"]["attempts"]
    assert len(att) == 1 and r["finish_reason"] == "tool_calls"
    calls = []
    for t in r["tool_calls"]:
        args = json.loads(t["function"]["arguments"])
        run = next((x for x in F["steps"].values() if x["kind"] == "tool" and x["input"]["call"]["id"] == t["id"]), None)
        rows = (run or {}).get("output", {}).get("result", {}).get("rows") if run else None
        calls.append(dict(name=t["function"]["name"], args=args, step=run["ordinal"] if run else None, rows=rows))
    return dict(
        step=s,
        r=r,
        att=att[0],
        calls=calls,
        think=_core(
            r["analysis_thinking"],
            ["They want to:", "2025-11-17 is a Monday. So the week", "only counts successful payments", "The metric \"支付 GMV\" formula", "Let me first explore the database schema", "business table query and information_schema query must be separate"],
        ),
    )


def request_digest():
    """请求帧回执里的 requestDigest = input.request 排序紧凑 JSON 的 sha256；现场重算并断言。"""
    F = _load()
    fr = next(x for x in F["frames"] if x["ordinal"] == F["step"])["frame"]
    d = hashlib.sha256(json.dumps(fr["input"]["request"], sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    assert d == fr["receipt"]["requestDigest"]
    return d


def _todo_plan(F):
    """两次 todo_write 的参数原样对照（实测）；每项后来由哪些调用完成按 SQL 内容判断（推断）。"""
    todo = [(o, a) for o, n, a in _all_calls(F) if n == "todo_write"]
    assert len(todo) == 2
    (o1, a1), (o2, a2) = todo
    later = {
        0: "步骤 4、7（列表名）、10（payment 字段）、13（status 取值）、14（时间范围）",
        1: "没有工具调用：模型在步骤 3 的思考里推算 11-17 是周一、周日是 11-23，步骤 17 的 SQL 用 11-17 至 11-24 作边界",
        2: "步骤 17：按天统计 FAILED 笔数",
        3: "步骤 20（11-12）、21（11-19）：分别求 SUCCEEDED 金额",
        4: "final_answer（模型步骤 25、28），最终回答（模型步骤 30）",
    }
    rows = []
    for i, (x, y) in enumerate(zip(a1["todos"], a2["todos"])):
        assert x["step"] == y["step"]
        rows.append([str(i + 1), _e(x["step"]), C(x["status"]), C(y["status"]), later[i]])
    return o2, TABLE(["#", "step", f"模型步骤 {o1} 的 status", f"模型步骤 {o2} 的 status", "后来由哪些调用完成（推断）"], rows, cls="kv")


def _all_calls(F):
    out = []
    for o in sorted(F["steps"]):
        s = F["steps"][o]
        if s["kind"] != "model":
            continue
        for t in (s["output"]["result"].get("tool_calls") or []):
            out.append((o, t["function"]["name"], json.loads(t["function"]["arguments"])))
    return out


# 第一次调用 analysis_thinking 的大意（概括自原文，原文见 dump 步骤 3；first_call() 会断言这些要点的原句都在）
THINK_SUMMARY = (
    "先确定“2025-11-17 那周”：11-17 是周一，所以这周是 11-17 到 11-23",
    "注意到首包解析出的支付 GMV 只算成功支付、失败尝试除外，而题目还要统计失败笔数，所以不能只靠这个指标",
    "决定先探查数据库结构，找有状态（成功 / 失败）、金额和时间字段的支付表",
    "提醒自己业务表查询和 information_schema 查询要分开调用，元数据查询可以并行发",
)


def s3_4_cells():
    F = _load()
    req = F["req"]
    fc = first_call()
    r, u = fc["r"], fc["r"]["usage"]
    m = req["messages"]
    dg = request_digest()
    inp = (
        P("就是页首卡片“输出”里那份请求体，同一个对象：请求帧 " + C("input.request") + f"（步骤 {F['step']}）。"
          "重算它的 sha256（键排序、紧凑 JSON）与装配回执里的 " + C("requestDigest") + " 相同：")
        + PRE(dg)
        + TABLE(
            ["key", "值"],
            [
                [C("kind") + " / " + C("max_tokens") + " / " + C("thinking") + " / " + C("stream"), f"{C(req['kind'])} / {req['max_tokens']} / {C(json.dumps(req['thinking']))} / {C(json.dumps(req['stream']))}"],
                [C("messages"), f"{len(m)} 条：" + "、".join(f"{C(x['role'])} {len(x['content']):,} 字" for x in m)],
                [C("tools"), f"{len(req['tools'])} 个函数声明"],
            ],
            cls="kv",
        )
    )
    logic = P(
        f"Agent 把这份请求发给 {C(r['response_model'])}：{_e(fc['att']['started_at'][11:23])} UTC 发出，1 次尝试，{fc['att']['duration_ms'] / 1000:.1f} 秒返回。"
        "模型可以直接写回答，也可以调用声明里的工具。这一次它没有回答，返回了 2 个工具调用，"
        f"{C('finish_reason')} = {C(r['finish_reason'])}。从这里起进入阶段 4 的模型–工具循环。"
    )
    rows = []
    for t, c in zip(r["tool_calls"], fc["calls"]):
        args = t["function"]["arguments"]
        if c["name"] == "todo_write":
            purpose = f"登记计划：把原题拆成 {len(c['args']['todos'])} 项待办，第 1 项标 in_progress，其余 pending（下表）"
            msgs = json.load(open(EVID / f"trace-{ID8}" / "messages.json", encoding="utf-8"))
            tm = [x for x in msgs if x["role"] == "tool" and (x.get("private") or {}).get("tool_call_id") == t["id"]]
            assert len(tm) == 1
            body = tm[0]["private"]["content"]
            snap = json.loads(body[body.index("{"): body.rindex("}") + 1])
            assert snap["status"] == "ok" and [i["goal"] for i in snap["items"]] == [x["step"] for x in c["args"]["todos"]]
            short = dict(snap, items=snap["items"][:1] + [f"… 共 {len(snap['items'])} 项"])
            result = (
                f"不查数据。Agent 校验清单后写入本 Run 的计划状态，回给模型一条 tool 消息（agent_message 第 {tm[0]['ordinal']} 条）：" + PRE(json.dumps(short, ensure_ascii=False, indent=1))
                + "和参数对比：" + C("step") + " 存成 " + C("goal") + f"，加了编号 {C(snap['items'][0]['id'])}–{C(snap['items'][-1]['id'])} 与 " + C("dependsOn") + "、" + C("optional")
                + "；模型标的 in_progress 体现为 " + C(f'selectedTodoId = "{snap["selectedTodoId"]}"') + "，各项 " + C("status") + " 都是 " + C(snap["items"][0]["status"])
            )
            assert all(i["status"] == snap["items"][0]["status"] for i in snap["items"])
        else:
            purpose = "执行计划第 1 项“探查支付相关表与字段”：先查 information_schema 列出有哪些表（system 里“数据库查询规则”要求表结构不确定时先查元数据）"
            result = f"步骤 {c['step']} 执行，返回 {len(c['rows'])} 行，前 3 行 {C(json.dumps(c['rows'][:3], ensure_ascii=False))}，全是 pg_catalog 系统表；下一轮（模型步骤 6）改为排除 pg_catalog 重查"
        rows.append([C(c["name"]) + f'<br><small>id {_e(t["id"])}</small>', PRE(json.dumps(json.loads(args), ensure_ascii=False, indent=1)), purpose, result])
    calls = TABLE(["function.name", "function.arguments（原样）", "要完成什么", "执行结果"], rows, cls="kv kv-calls")
    o2, plan = _todo_plan(F)
    ret = TABLE(
        ["返回字段", "值"],
        [
            [C("finish_reason"), C(r["finish_reason"]) + "：以工具调用结束，这一步不是给用户的回答"],
            [C("text"), f"“{_e(r['text'])}”（随工具调用一起返回的一句过程说明）"],
            [C("analysis_thinking"), f"{u['reasoning_tokens']} tokens 的推理，大意：" + UL(*THINK_SUMMARY)],
        ],
        cls="kv",
    )
    use = TABLE(
        ["用量（tokens）", "数值", "含义"],
        [
            ["输入", f"{u['input_tokens']:,}", f"上面 {len(m)} 条消息和 {len(req['tools'])} 个工具声明合计"],
            ["其中缓存命中", f"{u['cached_tokens']:,}", f"请求开头有 {u['cached_tokens']:,} tokens 与供应商之前处理过的请求完全相同，直接复用；其余 {u['input_tokens'] - u['cached_tokens']:,} tokens 重新计算"],
            ["输出", f"{u['output_tokens']:,}", f"其中推理 {u['reasoning_tokens']}，其余 {u['output_tokens'] - u['reasoning_tokens']} 是文字和两个工具调用"],
        ],
        cls="kv",
    )
    out = (
        "<p><b>① tool_calls：模型决定做什么</b></p>"
        + calls
        + f"<p><b>② todo_write 登记的计划，和它后来怎样被完成</b>（第 2 次 todo_write 在模型步骤 {o2}，一次把前 4 项标 done）</p>"
        + plan
        + "<p><b>③ 其他返回字段</b></p>"
        + ret
        + "<p><b>④ 用量</b></p>"
        + use
        + P(f"这 {u['cached_tokens']:,} tokens 是之前哪次请求留下的，记录里没有，未查明。之后每轮在末尾追加上一轮的调用和结果，各轮输入与缓存见附录 C。" '<a href="#calls">各轮输入与缓存 ↓</a>')
    )
    nxt = [str(c["step"]) for c in fc["calls"] if c["step"]]
    foot = SRC(
        ("实测", f"请求取自步骤 {F['step']} 的请求帧（{_ev(f'run-{ID8}-frames.json')}），requestDigest 现场重算一致；返回、用量、耗时与两次 todo_write 参数取自 {_ev(f'run-{ID8}-dump.json')}，todo_write 的执行结果取自 {_ev(f'trace-{ID8}/messages.json')} 步骤 {F['step']}" + (f"、{'、'.join(nxt)}" if nxt else "") + f"、{o2}"),
        ("推断", "待办各项由哪些调用完成：模型没有逐项回写，按 SQL 内容对应"),
        ("未核实", f"缓存命中 {u['cached_tokens']:,} 的来源"),
    )
    return [[f"输入（= 阶段 3 的输出）", inp], ["核心逻辑", logic], ["输出（模型的第一次返回）", out]], foot


def appendix_calls():
    F = _load()
    rows, prev = [], None
    for x in F["frames"]:
        if x["kind"] != "model":
            continue
        req = x["frame"]["input"]["request"]
        u = F["steps"][x["ordinal"]]["output"]["result"]["usage"]
        roles = [mm["role"] for mm in req["messages"]]
        sys0 = req["messages"][0]["content"]
        if prev is None:
            delta = "首次：system + 3 条 user"
        elif sys0 != prev[1]:
            from collections import Counter

            cur = Counter((mm["role"], mm.get("content") or json.dumps(mm.get("tool_calls"), ensure_ascii=False)) for mm in req["messages"][1:])
            old = Counter((mm["role"], mm.get("content") or json.dumps(mm.get("tool_calls"), ensure_ascii=False)) for mm in prev[4][1:])
            new = cur - old
            names = {"assistant": "模型调用", "tool": "工具结果", "user": "user 消息"}
            extra = "、".join(f"{names[k]} {sum(v for (r, _), v in new.items() if r == k)} 条" for k in ("assistant", "tool", "user") if any(r == k for (r, _) in new))
            delta = f"换成回答阶段的 system（{len(sys0):,} 字），不带工具" + (f"；另外新增 {extra}（含重复放入的组织信息和语义首包）" if extra else "")
        else:
            add = roles[len(prev[0]):]
            names = {"assistant": "模型调用", "tool": "工具结果", "user": "user 消息"}
            delta = "追加 " + "、".join(f"{names[k]} {add.count(k)} 条" for k in ("assistant", "tool", "user") if add.count(k))
        notes = []
        if prev is not None and req["thinking"] != prev[2]:
            notes.append(f"thinking 由{'开' if prev[2] else '关'}变{'开' if req['thinking'] else '关'}")
        if prev is not None and sys0 == prev[1]:
            for mm in req["messages"][len(prev[0]):]:
                if mm["role"] == "user":
                    notes.append(f"追加的 user 开头：“{(mm.get('content') or '')[:40]}…”")
        if prev is not None and u["cached_tokens"] <= prev[3]:
            notes.append("缓存命中没有比上一轮增长")
        note = "；".join(notes)
        rows.append(
            [
                f"#{x['ordinal']}",
                f"{len(roles)} 条",
                _e(delta),
                str(len(req["tools"])),
                "开" if req["thinking"] else "关",
                f"{u['input_tokens']:,}",
                f"{u['cached_tokens']:,}",
                f"{u['cached_tokens'] / u['input_tokens']:.0%}",
                _e(note),
            ]
        )
        prev = (roles, sys0, req["thinking"], u["cached_tokens"], req["messages"])
    return (
        P(f'每次模型调用的请求帧对比，取自 run-{ID8}-frames.json；用量取自步骤记录。<a href="#s3-4">↑ 回到 3.4</a>')
        + TABLE(["模型步骤", "消息数", "比上一轮多了什么", "工具声明", "thinking", "输入", "缓存命中", "命中率", "备注"], rows)
        + P(
            "读法：每轮把上一轮的模型调用和工具结果追加在末尾，system、首包和工具声明不变，供应商能复用的开头一般越来越长；"
            "备注列只记录请求帧里能看到的变化（thinking 开关、system 更换、追加的 user 消息）和命中没有增长的轮次，不推断原因。"
        )
    )

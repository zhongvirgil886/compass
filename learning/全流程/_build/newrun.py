"""案例 01 换成 Run c6fb3db9（2026-12-07 带 Langfuse 重跑）后的全局层与阶段 3。

全部事实从 evidence/ 里的新 Run 证据读取并断言，不手写数字：
- run-c6fb3db9-dump.json / -private-all.json / -meta.json / -frames.json / -tables.json
- trace-c6fb3db9/（ContextOps 官方接口 + 库 + 交叉核对）、langfuse-c6fb3db9.json、rerun-langfuse-submit.json
源码行号按 d6b45ee，用锚点文字现场计算（stage3._ln）。
"""

import json
from html import escape

import bridge
import stage3
from c01_audit import ev_link
from helpers import C, P, PRE, SRC, TABLE, UL

RUN = "c6fb3db9-ab5b-4ec1-b889-ef509e2b598b"
ID8 = "c6fb3db9"
CODE = "d6b45ee"
OLD = "5036e40e"


def _rd(name):
    return json.loads((stage3.EVID / name).read_text(encoding="utf-8"))


def _e(s):
    return escape(str(s), quote=False)


def facts():
    d = _rd(f"run-{ID8}-dump.json")
    S = {s["ordinal"]: s for s in d["steps"]}
    sub = _rd("rerun-langfuse-submit.json")
    tables = _rd(f"run-{ID8}-tables.json")["counts"]
    lf = _rd(f"langfuse-{ID8}.json")
    manifest = _rd(f"trace-{ID8}/manifest.json")
    meta = _rd(f"run-{ID8}-meta.json")
    assert sub["run_id"] == RUN and d["status"] == "completed"
    route = S[1]["output"]["result"]
    cls = S[2]["output"]["result"]
    model_steps = [s for s in d["steps"] if s["kind"] == "model"]
    tool_steps = [s for s in d["steps"] if s["kind"] == "tool"]
    calls = []
    for s in model_steps:
        for t in s["output"]["result"].get("tool_calls") or []:
            calls.append((s["ordinal"], t["function"]["name"], json.loads(t["function"]["arguments"])))
    by_tool = {}
    for _, name, _ in calls:
        by_tool[name] = by_tool.get(name, 0) + 1
    db = [s for s in tool_steps if s["input"]["call"]["function"]["name"] == "database_query"]
    assert len(db) == by_tool["database_query"] == len(tool_steps)
    final = model_steps[-1]["output"]["result"]
    return dict(
        d=d,
        S=S,
        sub=sub,
        tables=tables,
        lf=lf,
        manifest=manifest,
        meta=meta,
        route=route,
        cls=cls,
        model_steps=model_steps,
        tool_steps=tool_steps,
        calls=calls,
        by_tool=by_tool,
        db=db,
        final=final,
        waits=meta.get("waits") or [],
    )


def _t(ts):
    return ts[11:23]


def _sql(step):
    return json.loads(step["input"]["call"]["function"]["arguments"])["sql"]


def _rows(step):
    return step["output"]["result"].get("rows") or []


DUMP = ev_link(f"run-{ID8}-dump.json")
FRAMES = ev_link(f"run-{ID8}-frames.json")
META = ev_link(f"run-{ID8}-meta.json")
SUBMIT = ev_link("rerun-langfuse-submit.json")
TABLES = ev_link(f"run-{ID8}-tables.json")
LANGFUSE = ev_link(f"langfuse-{ID8}.json")
BUNDLE = f'<a href="{{EV}}trace-{ID8}/README.md">trace-{ID8}/</a>'


def overview(F):
    S, route, cls = F["S"], F["route"], F["cls"]
    att = cls["execution"]["attempts"][0]
    u2 = cls["usage"]
    d = F["d"]
    body = F["sub"]["accepted"]["body"]
    ta = stage3.tool_assembly()
    segs = stage3.segments()
    X = stage3._pack_facts()
    fc = stage3.first_call()
    u3 = fc["r"]["usage"]
    fail = next(s for s in F["db"] if "status='FAILED'" in _sql(s) and "GROUP BY d" in _sql(s))
    succ = [s for s in F["db"] if "status='SUCCEEDED'" in _sql(s)]
    fr = _rows(fail)
    top = max(fr, key=lambda r: r[1])
    assert sorted(r[1] for r in fr)[-1] == top[1] and [r[1] for r in fr].count(top[1]) == 1
    amt = {r[0]: r[1] for s in succ for r in _rows(s)}
    finals = [(o, a) for o, n, a in F["calls"] if n == "final_answer"]
    last = F["model_steps"][-1]
    n_model = len(F["model_steps"])
    q_model = [s for s in F["model_steps"] if s["ordinal"] != last["ordinal"]]
    nodes = {}
    nodes["s1"] = dict(
        box=["Chat 同一接口提交，202 受理", f"Worker {(_ms(d['started']) - _ms(d['created'])):.0f} ms 后领取"],
        input=UL(
            f"POST {C('/api/web/v1/analysis/sessions/submit')}：原题、requestId、{C('selection')} = fixed（deepseek-v4-pro）、sessionId 为空（新会话）",
            "可信身份：销售部分析师 teaching.analyst，租户远山零售、工作区经营总部",
        ),
        logic=UL(
            f"Web BFF 校验同源、CSRF 和会话，在 Web 自己的权限模块里按租户与 chat 用途鉴权（{C(stage3._ln('apps/web/src/server/http/durable-analysis-handler.ts', 'models.authorize('))}），再带服务令牌和可信上下文（X-Compass-Context）转发给 Agent",
            "Agent 受理：建会话和 Run，写入消息、队列、发件箱与命令记录，冻结 PromptOps 代次、语义 pins 和工具绑定",
            "后台 Worker 从队列领取后开始执行",
        ),
        output=PRE(
            json.dumps({k: body[k] for k in ("sessionId", "runId", "streamUrl")}, ensure_ascii=False, indent=2)
        )
        + P(
            f"HTTP {F['sub']['accepted']['status']}，响应头带 {C('x-compass-trace-id')} = {C(F['sub']['accepted']['headers']['x-compass-trace-id'])}（Langfuse 用这个 trace 关联）。"
            f"Run 受理 {_t(d['created'])}、开始 {_t(d['started'])}（UTC）。库里本 Run 的记录："
            + "、".join(f"{C(k)} {v}" for k, v in F["tables"].items())
        ),
        foot=SRC(("实测", f"接口响应 {SUBMIT}；时间与各表行数 {DUMP}、{TABLES}"), ("源码", f"BFF 鉴权与转发 @{stage3.CODE}")),
    )
    nodes["s2"] = dict(
        box=[f"一次结构化分类调用 {att['duration_ms'] / 1000:.1f} s", f"{route['intent']['scene_id']}（{route['intent']['category_id']}）", f"{route['deliverable']} · {route['routing']['model']}"],
        input=UL("原话（新会话，没有历史）", f"第 {d['context']['generation']} 代提示词里的场景目录"),
        logic=UL(
            f"JEV 决策分类不可用，回退到 Flash 结构化分类（{C('fallback_reason')} = {C(route['metrics']['fallback_reason'])}）",
            "Flash 分类：一次模型调用，输出限定为 scene_id / deliverable / required_tools",
            "按场景查表给出类别、难度、回答模式；用户指定了模型，路由沿用",
        ),
        output=PRE(cls["text"])
        + P(
            f"路由结论：类别 {C(route['intent']['category_id'])}、场景 {C(route['intent']['scene_id'])}、任务类型 {_e(route['features']['task_type'])}、难度 {route['features']['difficulty']}、"
            f"模型 {C(route['routing']['model'])}（{C(route['routing']['reason'])}）。分类调用 {_t(att['started_at'])} 发出，输入 {u2['input_tokens']:,} tokens（缓存命中 {u2['cached_tokens']:,}），输出 {u2['output_tokens']} tokens。"
        ),
        foot=SRC(("实测", f"步骤 1 routing_host、步骤 2 classifier，{DUMP}")),
    )
    nodes["s3"] = _s3_node(F, ta, segs, X, fc, u3)
    nodes["s4"] = dict(
        box=[f"{len(q_model)} 次带工具的模型调用", f"database_query {F['by_tool']['database_query']} 次，语义工具 0 次"],
        input=UL("阶段 3 的输出原样作为第 1 次调用的输入", "之后每轮追加上一轮的调用和工具结果"),
        logic=UL(
            "模型每轮自己决定调用哪个工具；查询走 database_query（只读 SELECT）",
            f"工具调用次数：" + "、".join(f"{C(k)} {v}" for k, v in F["by_tool"].items()),
            f"按天统计失败笔数（步骤 {fail['ordinal']}），再分别求两天成功金额（步骤 {'、'.join(str(s['ordinal']) for s in succ)}）",
        ),
        output=UL(
            f"失败最多：{top[0]}，{top[1]} 笔（同周其他天 " + "、".join(f"{r[0][5:]} {r[1]}" for r in fr if r != top) + "）",
            "成功金额（分）：" + "、".join(f"{k} {v:,}" for k, v in sorted(amt.items())),
            "没有调用 search_semantics、resolve_semantics、query_metric 等语义工具，也没有激活延迟加载的外部工具",
        ),
        foot=SRC(("实测", f"{DUMP} 的模型与工具步骤；逐步见全链路实录")),
    )
    nodes["s5"] = dict(
        box=["未触发", f"agent_wait {len(F['waits'])} 条"],
        input=P("需要人工确认的工具调用"),
        logic=P("本 Run 没有调用需要确认的工具，没有生成确认卡"),
        output=P(f"agent_wait {len(F['waits'])} 条"),
        foot=SRC(("实测", f"{META} 的 waits")),
    )
    nodes["s6"] = dict(
        box=[f"final_answer {len(finals)} 次", f"最终回答 {_t(last['finished'])} · 总 {_wall(d):.1f} s"],
        input=P("查询结果与待办状态"),
        logic=UL(*_delivery(F)),
        output=P(f"Run 状态 {C(d['status'])}；最终回答开头：“{_e(F['final']['text'][:80])}…”"),
        foot=SRC(("实测", f"{DUMP}；全文见全链路实录"), ("源码", f"追加消息的原因 @{stage3.CODE}")),
    )
    nodes["s7"] = dict(
        box=["未触发", "没有存草稿、没有送审"],
        input=P("本轮查询结果"),
        logic=P(f"本 Run 没有调用 discover_semantic_candidates：这个工具属于工具包 semantic_govern，只在用户选了这个包、命中管理场景（SC-36、SC-38）或会话里已有语义草稿时挂载，本 Run 都不满足，所以模型看不到它（见阶段 3 的 3.3）。查询结果登记为 {F['tables'].get('semantic_metric_offer', 0)} 条可复用的开放结果，后续追问可引用"),
        output=P("没有草稿、没有审批"),
        foot=SRC(("实测", f"{TABLES} 的 semantic_metric_offer；{META}"), ("源码", f"工具包挂载条件 @{stage3.CODE}，见阶段 3 的 3.3")),
    )
    return nodes


def _clip(s, n):
    """按 JSON 转义后截断，和请求帧里的写法一致。"""
    return json.dumps(s if len(s) <= n else s[:n] + "…", ensure_ascii=False)


def _s3_node(F, ta, segs, X, fc, u3):
    """阶段 3 的卡片：输入、处理、输出都用本 Run 请求帧里的真实 key 与值。"""
    import re

    L = stage3._load()
    req = L["req"]
    frame = next(x for x in L["frames"] if x["ordinal"] == L["step"])["frame"]
    rc = frame["receipt"]
    msgs = req["messages"]
    mord = L["mord"]
    assert [m["role"] for m in msgs] == ["system", "user", "user", "user"] and len(mord) == 4
    sysmsg, orgmsg, packmsg, qmsg = (m["content"] for m in msgs)
    pack = json.loads(packmsg)
    now = re.search(r"本轮当前时间（提问时）：(\S+?)（", sysmsg).group(1)
    org = json.loads(re.search(r"\{.*\}", orgmsg).group(0))
    files = [f["path"] for f in rc["files"]]
    n_tool_files = sum(f.startswith("tools/") for f in files)
    n_prompt = len(files) - n_tool_files - 1
    assert files[-1] == "support/routing/scenes.json"
    fz = rc["contextOps"]["frozen"]
    cand = {c["item_id"]: c for c in fz["candidates"]}
    sel = rc["selections"]
    silent = ta["authorized_count"] - ta["exposed_count"] - ta["deferred_count"] - len(ta["excluded"])
    chan = {}
    for x in ta["exposed"]:
        chan[x["channel"]] = chan.get(x["channel"], 0) + 1
    res = pack["authorized_resolution"]
    allm = {m["ordinal"]: m for m in json.load(open(stage3.EVID / f"trace-{ID8}" / "messages.json", encoding="utf-8"))}
    q_in = allm[1]
    assert q_in["channel"] == "conversation" and q_in["role"] == "user" and (q_in.get("private") or q_in["public"])["text"] == qmsg
    assert all(allm[o]["channel"] == "context" and allm[o]["private_kind"] == "context-message" for o in mord)
    entry = {k: allm[o] for o in (7, 8, 9) for k in [allm[o]["private_kind"].split("/")[0]]}
    assert set(entry) == {"answer", "skills", "tools"}
    kinds = {}
    for it in pack["items"]:
        kinds[it.get("context_reason")] = kinds.get(it.get("context_reason"), 0) + 1

    inp = TABLE(
        ["key", "本 Run 的值", "从哪来"],
        [
            [C("question"), "“" + _e(qmsg) + "”", "用户提交的消息（agent_message 第 " + str(q_in["ordinal"]) + " 条，channel = " + C(q_in["channel"]) + "）"],
            ["历史消息", "无", "新会话，第一次提问"],
            [C("task") + " / " + C("scene"), C(rc["task"]) + " / " + C(rc["scene"]) + "（趋势与达成对比）", "阶段 2 的路由结果"],
            [C("phase"), C(rc["phase"]), "运行时阶段，决定装入哪段阶段说明"],
            [C("generation"), f"{rc['generation']}：本步按这一代读了 {len(files)} 个文件（提示词片段 {n_prompt} 个、工具声明 {n_tool_files} 个、场景目录 scenes.json）", "Run 受理时冻结的 PromptOps 代次"],
            [C("tenantName") + " / " + C("workspaceName"), _e(org["tenantName"]) + " / " + _e(org["workspaceName"]), "Run 的组织信息（" + C(org["source"]) + "）"],
            ["受理时间", _e(now), "Run 受理时记录，写进 system 末段“本轮运行环境”"],
            ["语义解析结果", f"整句原题命中“{_e(res['mention'])}”→ {C(res['metric']['code'])}（{_e(res['metric']['name'])}），{C('status')} = {C(res['status'])}；另有默认术语 {kinds.get('默认术语', 0)} 个", "Web 语义目录（" + C("/api/internal/semantic/context") + "）；这次往返没有逐次记录，内容以输出里的消息 " + str(mord[2]) + " 为准"],
            [C("agent_tool_binding"), f"{ta['authorized_count']} 行", "Run 受理时冻结的工具绑定"],
            [C("skillAssembly.eligible"), "、".join(C(s.split(":", 1)[1]) for s in rc["skillAssembly"]["eligible"]), "技能第 " + str(rc["skillAssembly"]["generation"]) + " 代里本 Run 可用的技能"],
            [C("budget.limit"), f"{rc['budget']['limit']:,}（{C(rc['budget']['method'])}）", "本步上下文的字节上限"],
        ],
        cls="kv kv-io",
    )
    rows = []
    for s in sel:
        c = cand[s["item"]]
        rows.append([
            C(s["item"]),
            C(s["role"]),
            C(s["kind"]),
            C(s["trust"]),
            "是" if c["required"] else "否",
            f"{s['byte_bound']:,}",
            C(s["decision"]) + "（" + C(s["reason"]) + "）",
        ])
    logic = (
        P(f"① 拼 system：按顺序拼 {len(segs)} 段，" + " → ".join(_e(x["title"].split("：")[0].split("（")[0]) for x in segs) + "（每段的来源文件和装入条件见 3.1）")
        + P("② 把 4 份材料做成候选条目，按预算挑选（装配回执 " + C("contextOps.frozen.candidates") + " 与 " + C("selections") + "）：")
        + TABLE(["item", "role", "kind", "trust", "required", "byte_bound", "decision（reason）"], rows, cls="kv kv-cand")
        + P(f"合计 {C('budget.before')} = {rc['budget']['before']:,}，没有超过 {C('limit')} = {rc['budget']['limit']:,}，所以 4 条全部选中，{C('after')} = {rc['budget']['after']:,}，没有裁剪。")
        + P(f"③ 挑工具：绑定 {ta['authorized_count']} 个 → 声明 {ta['exposed_count']} 个（always_on {chan.get('always_on', 0)}、scene_routed {chan.get('scene_routed', 0)}）+ 延迟加载 {ta['deferred_count']} 个外部工具 + 排除 {len(ta['excluded'])} 个（" + "、".join(C(x['name']) + " reason=" + C(x['reason']) for x in ta['excluded']) + f"）+ 没有挂载 {silent} 个（见 3.3）")
    )
    tools = [t["function"]["name"] for t in req["tools"]]
    body = "\n".join([
        "{",
        f'  "kind": {json.dumps(req["kind"])},',
        f'  "max_tokens": {req["max_tokens"]},',
        f'  "thinking": {json.dumps(req["thinking"])},',
        f'  "stream": {json.dumps(req["stream"])},',
        '  "messages": [',
        f'    {{"role": "system", "content": {_clip(sysmsg, 40)}}},   ← {len(sysmsg):,} 字，{len(segs)} 段',
        f'    {{"role": "user", "content": {_clip(orgmsg, 400)}}},',
        f'    {{"role": "user", "content": {_clip(packmsg, 60)}}},   ← {len(packmsg):,} 字的 JSON 字符串',
        f'    {{"role": "user", "content": {_clip(qmsg, 400)}}}',
        "  ],",
        f'  "tools": [{{"type": "function", "function": {{"name": "{tools[0]}", …}}}}, …]   ← 共 {len(tools)} 个',
        "}",
    ])
    pk = "、".join(C(k) + ("（" + f"{len(v)} 条" + "）" if isinstance(v, list) else "") for k, v in pack.items())
    out = (
        P("阶段 3 的产物是第一次业务调用的请求体，原样存在请求帧的 " + C("input.request") + f"（步骤 {L['step']}）。"
          + C('"role": "system"') + " 是模型接口里消息的角色，表示“系统提示词”这一条消息，不是指 Compass 系统；它的内容是上面第 ① 步现拼出来的，所以算阶段 3 的输出。")
        + PRE(body)
        + P(f"4 条消息依次存为 agent_message 第 {mord[0]}–{mord[3]} 条。消息 {mord[2]} 是一段 JSON，顶层 key：{pk}；其中 " + C("authorized_resolution") + " = {" + C("mention") + f": “{_e(res['mention'])}”, " + C("status") + f": {C(res['status'])}, " + C("metric.code") + f": {C(res['metric']['code'])}}}，" + C("items") + f" = 1 个命中指标 + {kinds.get('默认术语', 0)} 个默认术语。")
        + P("同时写一份装配回执 " + C("receipt") + "，关键值：" + "、".join(f"{C(k)} = {C(v)}" for k, v in [("scene", rc["scene"]), ("task", rc["task"]), ("generation", rc["generation"]), ("phase", rc["phase"]), ("semantic.status", rc["semantic"]["status"]), ("toolAssembly.exposed_count", ta["exposed_count"]), ("toolAssembly.declaration_tokens", ta["declaration_tokens"])]) + "。")
        + P(f"装配过程中还先落了 3 条上下文记录：消息 {entry['answer']['ordinal']} " + C(json.dumps(entry['answer']['private'], ensure_ascii=False))
            + f"（{_t(entry['answer']['created_at'])}）；消息 {entry['skills']['ordinal']} 技能入口 " + C("eligible_ids") + " = " + "、".join(C(s) for s in entry['skills']['private']['eligible_ids']) + "、" + C("l1_tokens") + f" = {entry['skills']['private']['l1_tokens']}"
            + f"；消息 {entry['tools']['ordinal']} 工具入口 " + "、".join(f"{C(k)} = {C(json.dumps(entry['tools']['private'][k]))}" for k in ("has_semantic_draft", "required_tools", "requires_plan")) + "，以及 " + C("deferred_catalog_hint") + "（就是 system 里的延迟加载扩展服务提示）。")
        + P("这份请求体的 sha256（键排序、紧凑 JSON）= 装配回执 " + C("requestDigest") + " = " + C(stage3.request_digest()) + "，3.4 发给模型的就是它。")
        + P(f"这份请求在 {_t(fc['att']['started_at'])} 发出，模型侧计 {u3['input_tokens']:,} 个输入 tokens（缓存命中 {u3['cached_tokens']:,}）。")
    )
    return dict(
        wide=True,
        box=["产出第一次业务调用的请求", f"4 条消息（system 提示词 + 3 条 user）+ {ta['exposed_count']} 个工具"],
        input=inp,
        logic=logic,
        output=out,
        foot=SRC(("实测", f"步骤 {L['step']} 的请求帧 {FRAMES}：{C('input.request')} 与 {C('receipt')}；逐段原文见阶段 3 页")),
    )


SAT = "apps/agent/src/compass_agent/runtime/stream_answer_turn.py"


def _delivery(F):
    """交付过程逐条取自请求帧与模型步骤：哪一步调了 final_answer、系统追加了哪条 user、模型怎么回应。"""
    frames = [x for x in stage3._load()["frames"] if x["kind"] == "model"]
    ref_review = C(stage3._ln(SAT, 'if call.function.name == "final_answer" and result.status == "ok":', 8))
    ref_retry = C(stage3._ln(SAT, 'state.messages.append(ChatMessage(role="assistant", content=response.text))', 5))
    first_fa = min(o for o, n, _ in F["calls"] if n == "final_answer")
    out, prev = [], None
    for x in frames:
        msgs = x["frame"]["input"]["request"]["messages"]
        r = F["S"][x["ordinal"]]["output"]["result"]
        if prev is not None and x["ordinal"] > first_fa and msgs[0]["content"] == prev[0]["content"]:
            for m in msgs[len(prev):]:
                if m["role"] == "user":
                    body = m.get("content") or ""
                    why = ""
                    if body.startswith("交付前做一次完成度复核"):
                        why = f"。原因（源码）：本 Run 的上下文绑定 completionReview = 1，第一次 final_answer 成功时代码不进入回答，改为追加一次 answer/review.md 复核提示，只追加这一次（{ref_review}）"
                    elif body.startswith("请继续完成所需工具调用"):
                        why = f"。原因（源码）：模型只回文字、没有调工具时，代码把这段文字记为 assistant，追加这句后重跑这一步（{ref_retry}）"
                    out.append(f"系统在模型步骤 {x['ordinal']} 前追加 user 消息：“{_e(body[:60])}…”" + why)
        if x["ordinal"] >= first_fa:
            names = [t["function"]["name"] for t in r.get("tool_calls") or []]
            if not x["frame"]["input"]["request"].get("tools"):
                out.append(f"模型步骤 {x['ordinal']}：换成回答阶段的 system（{len(msgs[0]['content']):,} 字）、不带工具，生成最终回答（finish_reason = {r['finish_reason']}）")
            elif names:
                out.append(f"模型步骤 {x['ordinal']}：调用 " + "、".join(C(n) for n in names) + f"（finish_reason = {r['finish_reason']}）")
            else:
                out.append(f"模型步骤 {x['ordinal']}：没有调工具，直接写了 {len(r.get('text') or ''):,} 字的回答（finish_reason = {r['finish_reason']}）")
        prev = msgs
    return out


def _ms(ts):
    from datetime import datetime

    return datetime.fromisoformat(ts).timestamp() * 1000


def _wall(d):
    return (_ms(d["finished"]) - _ms(d["created"])) / 1000


def bridge_html(F):
    """“从上下文到 SQL”：阶段 3 交给模型什么 → 每轮怎么用 → 最终 SQL 每部分从哪来。"""
    L = stage3._load()
    req = L["req"]
    sysm = req["messages"][0]["content"]
    X = stage3._pack_facts()
    m = X["res"]["metric"]
    decl = next(t for t in req["tools"] if t["function"]["name"] == "database_query")["function"]
    S = F["S"]
    db_rules = bridge._block(sysm, "**数据库查询规则**", 3)
    prefer = bridge._line(sysm, "已发布指标优先 query_metric")
    now = bridge._line(sysm, "本轮当前时间")
    mo = L["mord"]
    part_a = TABLE(
        ["通道 · 消息", "原文摘录", "对写 SQL 的作用"],
        [
            [f"system · 消息 {mo[0]}<br><small>数据库查询规则</small>", "<br>".join(f"“{_e(x)}”" for x in db_rules), "决定模型先查 information_schema 探表，元数据查询和业务查询分开调用"],
            [f"system · 消息 {mo[0]}<br><small>本轮运行环境</small>", f"“{_e(now)}”", "相对日期的基准；本题给的是绝对日期，星期由模型自己推算"],
            [f"system · 消息 {mo[0]}<br><small>工作与交付协议</small>", f"“{_e(prefer[:60])}…”", "有这条规则，模型仍选了 database_query（见第 3 部分最后一行）"],
            [
                f"user · 消息 {mo[2]}<br><small>语义首包</small>",
                f"支付 GMV（{C(m['code'])}）：formula “{_e(m['formula'])}”、event_time “{_e(m['event_time'])}”、timezone “{_e(m['timezone'])}”、known_at “{_e(m['known_at'])}”、exceptions “{_e(m['exceptions'][:6])}…”",
                "告诉模型成功金额怎么算、按哪个时间归期、用哪个时区；也说明失败尝试不在这个指标里，要另查明细",
            ],
            [f"user · 消息 {mo[3]}", "用户原题", "要两件事：那周失败最多的一天；当天与上周同日的成功金额"],
            ["tools · 工具声明<br><small>database_query</small>", f"参数：{'、'.join(C(k) for k in decl['parameters']['properties'])}；sql 的说明“{_e(decl['parameters']['properties']['sql']['description'])}”", "模型能做的就是发一条只读 SELECT；表名、字段、条件都要它自己写"],
        ],
    )
    by_call = {s["input"]["call"]["id"]: s for s in F["tool_steps"]}
    trs = []
    for s in F["model_steps"]:
        r = s["output"]["result"]
        dbc = [t for t in (r.get("tool_calls") or []) if t["function"]["name"] == "database_query"]
        if not dbc:
            continue
        basis = r.get("text") or ""
        if r.get("analysis_thinking"):
            basis = "（思考摘录）" + " ".join(stage3.first_call()["think"])
        basis = basis.replace('<untrusted_context source="tool" trust="observation">', "").replace("</untrusted_context>", "").strip() or "（这一轮没有文字，也没有思考）"
        sqls = "".join(PRE(json.loads(t["function"]["arguments"])["sql"]) for t in dbc)
        res = "<br>".join(f"步骤 {by_call[t['id']]['ordinal']}：{len(_rows(by_call[t['id']]))} 行，前几行 {_e(json.dumps(_rows(by_call[t['id']])[:3], ensure_ascii=False)[:140])}" for t in dbc)
        trs.append([f"模型步骤 {s['ordinal']}", _e(basis), sqls, res])
    part_b = TABLE(["轮次", "模型这一轮的依据（原文）", "发出的 SQL", "返回"], trs, cls="rounds")
    # 第 3 部分：每一项都从证据里取并断言
    first_tables = next(s for s in F["db"] if "information_schema.tables" in _sql(s))
    biz_tables = [s for s in F["db"] if "information_schema.tables" in _sql(s)][1]
    cols = next(s for s in F["db"] if "information_schema.columns" in _sql(s))
    status = next(s for s in F["db"] if "GROUP BY status" in _sql(s))
    fail = next(s for s in F["db"] if "status='FAILED'" in _sql(s) and "GROUP BY d" in _sql(s))
    succ = [s for s in F["db"] if "status='SUCCEEDED'" in _sql(s)]
    assert ["retail_course", "payment"] in _rows(biz_tables)
    assert "pg_catalog" == _rows(first_tables)[0][0]
    colnames = [r[0] for r in _rows(cols)]
    assert "amount_cent" in colnames and "available_at" in colnames
    stv = [r[0] for r in _rows(status)]
    assert stv == ["SUCCEEDED", "FAILED"]
    all_sql = " ".join(_sql(s) for s in F["db"])
    assert "available_at" not in all_sql and "AT TIME ZONE 'Asia/Shanghai'" in all_sql
    m19 = next(s for s in F["model_steps"] if "上周同一天" in (s["output"]["result"].get("text") or ""))
    week_line = next(x for x in stage3.first_call()["think"] if "2025-11-17 is a Monday" in x)
    part_c = TABLE(
        ["最终 SQL 里的要素", "从哪里来", "依据"],
        [
            [C("retail_course.payment"), f"第 1 次列表名没有排除 pg_catalog，返回的 50 行都是系统表（步骤 {first_tables['ordinal']}）；模型说“这是 PostgreSQL，我过滤掉系统 schema 查业务表”后重查（步骤 {biz_tables['ordinal']}），再看 payment 的 {len(colnames)} 个字段（步骤 {cols['ordinal']}）", f"实测：步骤 {first_tables['ordinal']}、{biz_tables['ordinal']}、{cols['ordinal']}"],
            [C("status='FAILED'") + " / " + C("'SUCCEEDED'"), f"查状态分布只有这两个值：{_e(json.dumps(_rows(status), ensure_ascii=False))}", f"实测：步骤 {status['ordinal']}"],
            [C("sum(amount_cent)"), "字段里有 amount_cent（bigint）；首包公式“SUM(成功支付金额分)”", "字段实测；与首包公式对应属推断"],
            [C("(attempted_at AT TIME ZONE 'Asia/Shanghai')::date") + "，边界写 " + C("+08"), "首包 event_time 与 timezone", "第 1 轮思考引用了首包的公式、粒度与例外（实测）；“照着写”属推断"],
            ["日期 11-17 至 11-24、11-19、11-12", f"思考里推算 “{_e(week_line)}”；步骤 {m19['ordinal']} 的文字说“上周同一天是 2025-11-12（周三）”", f"实测：步骤 {stage3._load()['step']} 的思考、步骤 {m19['ordinal']} 的文字"],
            ["没有 " + C("available_at <= as_of"), "首包 known_at 写了这个截止条件，表里也有 available_at，但所有 SQL 都没用", "实测：SQL 原文"],
            ["没用 query_metric", "system 里有“已发布指标优先 query_metric”，首包里支付 GMV 可执行；题目另要失败笔数，只能查明细，模型把两件事都放进明细 SQL", "选择本身实测；原因属推断"],
        ],
    )
    return (
        P(
            f"阶段 3 的输出就是阶段 4 第一次模型调用的全部输入：消息 {mo[0]}–{mo[-1]} 共 {len(mo)} 条，加上 {len(req['tools'])} 个工具声明（本 Run 绑定 {stage3.tool_assembly()['authorized_count']} 个，见阶段 3 的 3.3）。"
            f"下面三部分对应“交给了什么 → 每轮怎么用 → 最终 SQL 的每一部分从哪来”。原文都从证据读取：{FRAMES}（请求帧）、{DUMP}（步骤与结果）。"
        )
        + "<h3>1. 阶段 3 交给模型的、和写 SQL 有关的内容</h3>"
        + part_a
        + "<h3>2. 阶段 4 每一轮 database_query：依据、SQL 与返回</h3>"
        + part_b
        + "<h3>3. 最终 SQL 的每一部分从哪来</h3>"
        + part_c
    )


def facts_html(F):
    ta = stage3.tool_assembly()
    lf = F["lf"]
    obs = lf["observations"][lf["trace_ids"][0]]
    gens = [o for o in obs if o["type"] == "GENERATION"]
    checks = F["manifest"]["checks"]
    denied = next(c for c in checks if c["check"] == "官方接口能读出的快照")
    return P(
        f"本案例用 2026-12-07 带 Langfuse 重跑的 Run {C(ID8)}（代码 {CODE}，会话 {F['sub']['accepted']['body']['sessionId'][:8]}）。"
        f"原来的 Run {OLD}（2026-12-05，代码 5e6c490）没有 Langfuse trace，换掉后作为历史保留；它的两次追问（1734fae1、e5070881）属于旧会话，实录页保留并标注。"
    ) + TABLE(
        ["来源", "本 Run 的内容", "用途"],
        [
            ["Agent 库：请求帧与消息", f"{len(stage3._load()['frames'])} 次模型调用（1 次分类 + {len(F['model_steps'])} 次业务）的完整请求、{F['tables']['agent_message']} 条消息（含模型输出与工具结果）", "正文以这里为准，随 Run 永久保存"],
            ["ContextOps 官方接口（第 26 课）", f"全链路节点；快照 {denied['readable'] + len(denied['denied'])} 份，官方接口读出 {denied['readable']} 份，{len(denied['denied'])} 份被拒（含 semantic_open 引用，复核没通过，原因未查）", "结构、入窗与装配明细，用来核对；快照 14 天后清理"],
            ["Langfuse（第 14 课）", f"trace {C(lf['trace_ids'][0][:12])}…，{len(obs)} 个观测，其中 {len(gens)} 个 generation", "标准时间线与用量；持久 Run 不记正文"],
        ],
    ) + P(f"三方核对结果见 {BUNDLE} 的 manifest.json；Langfuse 原始导出 {LANGFUSE}。")


def apply(PAGES):
    F = facts()
    nodes = overview(F)
    for n in PAGES["index"]["nodes"]:
        if n["id"] in nodes:
            n.update(nodes[n["id"]])
            n["status"] = "real"
            n["ev"] = ["real"]
    for k, v in nodes.items():
        sm = PAGES[k].get("summary")
        if sm:
            for f in ("input", "logic", "output", "foot", "box"):
                if f in v:
                    sm[f] = v[f]
    secs = PAGES["index"]["sections"]
    for s in secs:
        if s["id"] == "bridge":
            s["html"] = bridge_html(F)
        if s["id"] == "facts":
            s["title"] = "本案例用哪个 Run、证据在哪"
            s["html"] = facts_html(F)
    PAGES["index"]["sections"] = [s for s in secs if s["id"] != "runs"]
    # 导语：追问属于旧会话
    old = "追问“存成指标并送审”已有真实运行："
    assert old in PAGES["index"]["lead"]
    PAGES["index"]["lead"] = PAGES["index"]["lead"].replace(old, f"旧会话里的追问“存成指标并送审”另有真实运行（追问的是旧 Run {OLD}，不属于本案例 Run）：")
    # 总图阶段 4 的弧线标签：带工具的模型调用次数
    n_tool_calls = len([x for x in stage3._load()["frames"] if x["kind"] == "model" and x["frame"]["input"]["request"].get("tools")])
    hit = []

    def walk(o):
        if isinstance(o, dict):
            if o.get("label") == "5 轮":
                o["label"] = f"{n_tool_calls} 次带工具的调用"
                hit.append(1)
            for v in o.values():
                walk(v)
        elif isinstance(o, (list, tuple)):
            for v in o:
                walk(v)

    walk(PAGES["index"]["figure"])
    assert hit, "总图里没有找到阶段 4 的弧线标签"
    # 阶段 3 页（stage3 已指向新 Run）
    for nid in ("s3-1", "s3-2", "s3-3", "s3-4"):
        n = next(x for x in PAGES["s3"]["nodes"] if x["id"] == nid)
        if nid == "s3-1":
            n["cells"], n["foot"] = stage3.s3_1_cells()
            n["box"] = [f"{len(stage3.segments())} 段，共 {len(stage3._load()['req']['messages'][0]['content']):,} 字", "PromptOps 片段 + SOP + 扩展服务提示 + 技能目录 + 运行环境"]
        elif nid == "s3-2":
            n["cells"], n["foot"] = stage3.s3_2_cells()
        elif nid == "s3-3":
            ta = stage3.tool_assembly()
            inp, logic = stage3.s3_3_inputs_logic()
            n["cells"] = [["输入", inp], ["核心逻辑（7 步）", logic], [f"输出（第一次业务调用：声明 {ta['exposed_count']} 个）", stage3.s3_3_output()]]
            n["foot"] = SRC(
                ("实测", f"绑定取自 {C('agent_tool_binding')}（{META}）；声明、延迟加载与排除取自请求帧的装配回执 toolAssembly（{FRAMES}）"),
                ("源码", C("tools/assembler.py") + f" assemble_step、_matches_user_selected、_matches_scene_routed @{CODE}"),
            )
            n["box"] = [f"绑定 {ta['authorized_count']} 个，声明 {ta['exposed_count']} 个", f"延迟加载 {ta['deferred_count']} 个外部工具"]
        else:
            n["cells"], n["foot"] = stage3.s3_4_cells()
            fc = stage3.first_call()
            n["box"] = [f"{_t(fc['att']['started_at'])} · deepseek-v4-pro · {fc['att']['duration_ms'] / 1000:.1f} 秒", "返回 todo_write + database_query"]
    # 其余阶段页及以下：内容仍来自旧 Run，等逐页审核时切换
    for k, p in PAGES.items():
        if k in ("index", "s3") or k.startswith("trace"):
            continue
        p.setdefault("callouts", []).insert(
            0,
            f'<div class="banner-note"><b>本页内容仍来自旧 Run {OLD}（2026-12-05，代码 5e6c490），还没有切换到案例 Run {ID8}。</b>'
            "两次运行走法相近，但次数、时间、消息编号和源码行号都可能不同；以总图和全链路实录（新 Run）为准，本页按审核顺序再逐项切换。</div>",
        )
    return F

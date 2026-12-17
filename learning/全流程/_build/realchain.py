"""从数据库导出的证据机械生成某个 Run 的逐步实录，不手写任何事实。

每个 Run 读三份证据（都在 evidence/，都可随时从数据库重新导出比对）：
- run-<id8>-dump.json：步骤与模型上下文消息（export/export_run.py）
- run-<id8>-private-all.json：全部私有消息按各自用途解密，含前端执行视图（export/export_private.py）
- run-<id8>-meta.json：工具绑定与确认卡（export/export_meta.py）

本模块只做读取、对齐和排版；页面上的数字和原文都来自这三份文件。
"""

import json
from collections import Counter
from datetime import datetime
from html import escape
from pathlib import Path

EVID = Path(__file__).resolve().parent.parent / "evidence"

STAGE_FILES = {
    1: ("1 受理与调度", "1-受理与调度.html"),
    2: ("2 意图识别与路由", "2-意图识别与路由.html"),
    3: ("3 上下文装配", "3-上下文装配.html"),
    4: ("4 模型–工具循环", "4-模型工具循环.html"),
    5: ("5 人工确认与持久等待", "5-人工确认与持久等待.html"),
    6: ("6 交付与校验", "6-交付与校验.html"),
    7: ("7 治理与沉淀", "7-治理与沉淀.html"),
}
SEMANTIC_TOOLS = {
    "search_semantics",
    "get_metric_definition",
    "resolve_semantics",
    "query_metric",
    "discover_semantic_candidates",
    "review_semantic_change",
    "submit_semantic_change",
}
FINAL_TOOLS = {"final_answer"}


def e(s) -> str:
    return escape(str(s), quote=True)


def ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def strip_ctx(text: str) -> str:
    t = (text or "").strip()
    if t.startswith("<untrusted_context"):
        t = t[t.find(">") + 1 :]
        if "</untrusted_context>" in t:
            t = t[: t.rfind("</untrusted_context>")]
    return t.strip()


def one(s: str, n=90) -> str:
    line = " ".join((s or "").split())
    return line if len(line) <= n else line[: n - 1] + "…"


def ranges(nums) -> str:
    seen = sorted(set(nums))
    out, start, prev = [], None, None
    for n in seen:
        if start is None:
            start = prev = n
        elif n == prev + 1:
            prev = n
        else:
            out.append(f"{start}" if start == prev else f"{start}–{prev}")
            start = prev = n
    if start is not None:
        out.append(f"{start}" if start == prev else f"{start}–{prev}")
    return "、".join(out) if out else "无"


def _first_exposed(id8: str) -> str:
    """有请求帧证据时，补一句第一次业务调用实际声明了几个工具。"""
    p = EVID / f"run-{id8}-frames.json"
    if not p.exists():
        return ""
    frames = json.loads(p.read_text(encoding="utf-8"))
    first = next(x for x in frames if x["kind"] == "model")
    ta = first["frame"]["receipt"]["toolAssembly"]
    bound = [b["alias"] for b in json.loads((EVID / f"run-{id8}-meta.json").read_text(encoding="utf-8"))["tool_bindings"]]
    exposed = {x["name"] for x in ta["exposed"]}
    excluded = [e["name"] for e in ta["excluded"]]
    deferred_names = [d.split("/", 1)[-1] for d in ta["deferred"]]
    deferred = [a for a in bound if a not in exposed and a not in excluded and (a in ta["deferred"] or any(a.endswith("__" + n) for n in deferred_names))]
    silent = [a for a in bound if a not in exposed and a not in deferred and a not in excluded]
    parts = [f"延迟加载 {len(deferred)} 个"] if deferred else []
    parts += [f"排除 {len(excluded)} 个（{'、'.join(excluded)}）"] if excluded else []
    parts += [f"没有挂载 {len(silent)} 个（{'、'.join(silent)}）"] if silent else []
    assert len(exposed) + len(deferred) + len(excluded) + len(silent) == len(bound)
    return (
        f"。第一次业务调用（步骤 {first['ordinal']}）实际声明 {ta['exposed_count']} 个，"
        f"另外 {len(bound) - len(exposed)} 个没有声明：{'，'.join(parts)}（请求帧 run-{id8}-frames.json，见阶段 3 的 3.3）"
    )


def load(id8: str):
    rd = lambda n: json.loads((EVID / n).read_text(encoding="utf-8"))  # noqa: E731
    return rd(f"run-{id8}-dump.json"), rd(f"run-{id8}-private-all.json"), rd(f"run-{id8}-meta.json")


def classify(msg: dict, question: str) -> str:
    c = msg.get("content") or ""
    role = msg.get("role")
    if role == "system":
        return "system"
    if "runOrganization" in c[:200]:
        return "org"
    if c.startswith('{"authorized_resolution"'):
        return "semantic"
    if c.startswith('<untrusted_context source="conversation"'):
        return "history"
    if role == "tool":
        return "tool"
    if role == "assistant":
        return "assistant"
    if role == "user":
        return "question" if c.strip() == question.strip() else "user"
    return role or "?"


def semantic_summary(content: str) -> str:
    pack = json.loads(content)
    res = pack.get("authorized_resolution") or {}
    met = res.get("metric") or {}
    kinds = Counter(it.get("kind") for it in pack.get("items", []))
    reasons = Counter(it.get("context_reason") for it in pack.get("items", []))
    head = f"authorized_resolution：status={res.get('status')}"
    if res.get("mention"):
        head += f"，mention “{res['mention']}”"
    if met:
        head += f" → {met.get('code')}（{met.get('name')}，{met.get('formula')}）"
    return (
        head
        + f"；items {len(pack.get('items', []))} 项（"
        + "，".join(f"{k} {v}" for k, v in kinds.items())
        + "；"
        + "，".join(f"{k} {v}" for k, v in reasons.items())
        + "）"
    )


def build(id8: str, question_override=None):
    dump, priv, meta = load(id8)
    by_id = {x["id"]: x for x in priv}
    by_ord = {x["ordinal"]: x for x in priv}
    question = question_override or next(
        (m["body"]["text"] for m in dump["messages"] if m["channel"] == "conversation" and m["role"] == "user"), ""
    )
    timeline = [x for x in priv if x["kind"].startswith("view/timeline")]
    exec_by_call, rows_by_call = {}, {}
    for x in timeline:
        ev = x["data"]["payload"]["value"]["event"]
        p = ev.get("payload", {})
        if p.get("name") == "compass.tool.execution":
            exec_by_call[p["data"].get("toolCallId")] = (p["data"], x["ordinal"])
        if ev.get("type") == "tool.finished":
            rows_by_call[p["toolCallId"]] = (p.get("rowCount"), x["ordinal"])
    tool_result = {}
    for x in priv:
        if x["kind"] == "context-message" and x["data"].get("role") == "tool":
            tool_result.setdefault(x["data"].get("tool_call_id"), x)
    steps = dump["steps"]
    tool_steps = {s["input"]["call"]["id"]: s for s in steps if s["kind"] == "tool"}
    t0 = ts(dump["created"])

    def rel(s):
        return f"+{(ts(s) - t0).total_seconds():.1f}s"

    def hm(s):
        t = ts(s)
        return t.strftime("%H:%M:%S.") + f"{t.microsecond // 100000}"

    def ok(v):
        return v not in (None, "None", "")

    def span(s):
        if not ok(s.get("created")):
            return ("", "")
        if not ok(s.get("finished")):
            return (hm(s["created"]), rel(s["created"]))
        return (f"{hm(s['created'])}→{hm(s['finished'])[3:]}", rel(s["created"]))

    rows = []

    def add(when, stage, event, inp, out, ev, kind=""):
        rows.append(dict(when=when, stage=stage, event=event, inp=inp, out=out, ev=ev, kind=kind))

    # ---------- 1 受理
    add(
        (hm(dump["created"]), "+0.0s"),
        1,
        "Web BFF 提交问题，Agent 建 Run",
        f"会话 {meta['session'][:8]}；问题“{e(one(question, 60))}”",
        "agent_run 一行；会话消息：用户问题、助手占位",
        "agent_run.created_at；conversation messages 1、2",
    )
    ctx = dump.get("context") or {}
    if ctx:
        reg = ctx.get("registry") or {}
        add(
            (hm(dump["created"]), "+0.0s"),
            1,
            "Run 快照固定运行配置",
            "受理时写入 agent_run.config_snapshot.contextRuntime",
            f"语义发布清单 pins {len(reg.get('pins', []))} 个（manifest {str(reg.get('manifest'))[:8]}…）；PromptOps 第 {ctx.get('generation')} 代；"
            f"answerProtocol {ctx.get('answerProtocol')}；completionReview={ctx.get('completionReview')}",
            "dump context",
        )
    later_sched = []
    claims = 0
    for x in timeline:
        ev = x["data"]["payload"]["value"]["event"]
        p = ev.get("payload", {})
        if p.get("name") == "compass.runtime.scheduling":
            dd = p["data"]
            item = dict(
                when=(hm(dd["occurredAt"]), rel(dd["occurredAt"])),
                stage=1 if claims == 0 else 5,
                event=f"调度：{dd['reasonCode']}" + ("（确认后恢复）" if claims else ""),
                inp=f"phase={dd['phase']}",
                out=f"status={dd['status']}，claimCount={dd['claimCount']}，“{e(dd['summary'])}”",
                ev=f"private-all ordinal {x['ordinal']}",
                kind="sched",
                t=ts(dd["occurredAt"]),
            )
            if claims == 0:
                rows.append(item)
            else:
                later_sched.append(item)
            if dd["reasonCode"] == "claimed":
                claims += 1

    # ---------- 2 路由
    for s in steps:
        if s["kind"] == "routing_host":
            r = s["output"]["result"]
            add(
                span(s),
                2,
                f"步骤 {s['ordinal']} · routing_host 路由宿主",
                f"问题原文；selection mode={s['input']['selection']['mode']}",
                f"intent {r['intent']['category_id']} / {r['intent']['scene_id']}；task_type {r['features']['task_type']}；"
                f"deliverable {r['deliverable']}；选模 {r['routing']['model']}（{r['routing']['reason']}）",
                f"dump steps ordinal {s['ordinal']}",
            )
        if s["kind"] == "classifier":
            r = s["output"]["result"]
            add(
                span(s),
                2,
                f"步骤 {s['ordinal']} · classifier 意图分类（模型调用，受 Schema 约束）",
                f"分类提示词 + 问题；输入 {r['usage']['input_tokens']} tokens（缓存 {r['usage']['cached_tokens']}）",
                f"返回 {e(one(r['text'], 140))}；输出 {r['usage']['output_tokens']} tokens；{r['duration_ms']} ms",
                f"dump steps ordinal {s['ordinal']}",
            )
    for x in timeline:
        ev = x["data"]["payload"]["value"]["event"]
        p = ev.get("payload", {})
        if ev.get("type") == "run.routed":
            add(("", ""), 2, "路由结果推给前端", "—", f"scene {p['sceneId']}，模型 {p['modelLabel']}，toolsEnabled={p['toolsEnabled']}", f"private-all ordinal {x['ordinal']}")
        if p.get("name") == "compass.tool.catalog":
            dd = p["data"]
            add(
                ("", ""),
                3,
                "装载工具目录",
                "—",
                f"本 Run 绑定工具 {len(meta['tool_bindings'])} 个，其中语义工具 "
                f"{sum(1 for b in meta['tool_bindings'] if b['alias'] in SEMANTIC_TOOLS)} 个"
                f"（{'、'.join(b['alias'] for b in meta['tool_bindings'] if b['alias'] in SEMANTIC_TOOLS)}）；MCP 工具 {dd['loadedMcpTools']} 个"
                + _first_exposed(id8),
                f"private-all ordinal {x['ordinal']}；meta tool_bindings",
            )

    # ---------- 3 装配
    for x in priv:
        if x["kind"].startswith("skills/v1/work-entry"):
            add(("", ""), 3, "技能目录入口", "—", f"可用技能 {len(x['data']['eligible_ids'])} 个：{'、'.join(i.split(':')[1] for i in x['data']['eligible_ids'])}", f"private-all ordinal {x['ordinal']}")
    models = [s for s in steps if s["kind"] == "model"]
    first_refs = [by_id[r]["ordinal"] for r in models[0]["receipt"]["inputMessageRefs"]]
    q_pos = max((i for i, o in enumerate(first_refs) if classify(by_ord[o]["data"], question) == "question"), default=None)
    q_ord = first_refs[q_pos] if q_pos is not None else None
    groups = []
    for i, o in enumerate(first_refs):
        k = classify(by_ord[o]["data"], question)
        if q_pos is not None and i < q_pos and k in ("question", "user", "history", "assistant", "tool"):
            k = "history"
        if groups and groups[-1][0] == k and k == "history":
            groups[-1][1].append(o)
        else:
            groups.append([k, [o]])
    for k, ords in groups:
        m = by_ord[ords[0]]["data"]
        c = m.get("content") or ""
        if k == "system":
            add(("", ""), 3, f"system 通道：规则与场景 SOP（消息 {ords[0]}）", "PromptOps 固定代次的提示词 + 场景 SOP", f"{len(c)} 字符，{c.count(chr(10) + '## ')} 个二级标题", f"private-all ordinal {ords[0]}")
        elif k == "org":
            add(("", ""), 3, f"user 通道：组织信息（消息 {ords[0]}）", "—", e(one(strip_ctx(c), 100)), f"private-all ordinal {ords[0]}")
        elif k == "semantic":
            add(
                ("", ""),
                3,
                f"user 通道：语义上下文（消息 {ords[0]}）。服务端调用 Web 语义接口生成，不是模型的工具调用，没有步骤记录",
                "Agent 用问题请求 Web /api/internal/semantic/context（context_runtime/model_step.py）",
                e(semantic_summary(c)),
                f"private-all ordinal {ords[0]}",
                kind="semantic",
            )
        elif k == "history":
            note = "；其中消息 " + str(q_ord) + " 与本问同文、是同一条消息，在历史位置也被引用" if q_ord in ords else ""
            add(("", ""), 3, f"会话历史（消息 {ranges(ords)}，引用 {len(ords)} 条）", "同会话之前各轮 Run 的提问、工具观察、执行状态与回答" + note, e(one(strip_ctx(c), 120)), f"private-all ordinal {ranges(ords)}")
        elif k == "question":
            add(("", ""), 3, f"user 通道：本 Run 的问题（消息 {ords[0]}）", "—", e(one(c, 100)), f"private-all ordinal {ords[0]}")
        else:
            add(("", ""), 3, f"{k} 消息（消息 {ranges(ords)}）", "—", e(one(strip_ctx(c), 100)), f"private-all ordinal {ranges(ords)}")

    # ---------- 4/5/6 循环
    run_call_ids = {t["id"] for x in models for t in (x["output"]["result"].get("tool_calls") or [])}
    wait_tcids = {(w.get("public_proposal") or {}).get("toolCallId") for w in meta.get("waits", [])}

    def is_final_gen(x):
        r_ = x["output"]["result"]
        refs_ = [by_id[i]["ordinal"] for i in x["receipt"]["inputMessageRefs"]]
        return (not r_.get("tool_calls")) and classify(by_ord[refs_[0]]["data"], question) == "system" and refs_[0] != first_refs[0]

    final_gen_steps = [x["ordinal"] for x in models if is_final_gen(x)]

    def origin(o):
        m_ = by_ord[o]["data"]
        ids = [t["id"] for t in (m_.get("tool_calls") or [])] + ([m_["tool_call_id"]] if m_.get("tool_call_id") else [])
        return "hist" if ids and not any(i in run_call_ids for i in ids) else "own"

    waits = list(meta.get("waits", []))
    dec_path = EVID / f"decisions-{id8}.json"
    decisions = [d for d in json.loads(dec_path.read_text(encoding="utf-8"))["decisions"] if d["accepted"]] if dec_path.exists() else []
    prev = []
    model_no = 0
    call_origin = {}
    for s in steps:
        k = s["kind"]
        if k == "model":
            model_no += 1
            r = s["output"]["result"]
            refs = [by_id[x]["ordinal"] for x in s["receipt"]["inputMessageRefs"]]
            added = [o for o in refs if o not in prev]
            dropped = [o for o in prev if o not in refs]
            if model_no > 1:
                for o in added:
                    m = by_ord[o]["data"]
                    kk = classify(m, question)
                    if kk == "system":
                        add(("", ""), 6, f"换用新的 system 提示（消息 {o}）", "—", e(one(m["content"], 120)), f"private-all ordinal {o}")
                    elif kk == "semantic":
                        add(("", ""), 3, f"语义上下文刷新（消息 {o}），为模型调用 {model_no} 重新装配", "—", e(semantic_summary(m["content"])), f"private-all ordinal {o}")
                    elif kk == "user":
                        add(("", ""), 6, f"运行时追加 user 消息（消息 {o}）", "—", e(one(m["content"], 160)), f"private-all ordinal {o}")
            u = r["usage"]
            names = [t["function"]["name"] for t in (r.get("tool_calls") or [])]
            final_gen = s["ordinal"] in final_gen_steps
            stage = 6 if (final_gen or not names or set(names) <= FINAL_TOOLS) else 4
            title = f"步骤 {s['ordinal']} · 模型调用 {model_no}" + (
                "：生成最终回答" if final_gen else ("：只输出文字，没有调用工具" if not names else "")
            )
            inp = f"消息 {ranges(refs)}，共 {len(refs)} 条引用"
            if model_no > 1:
                hist_add = [o for o in added if origin(o) == "hist"]
                own_add = [o for o in added if origin(o) == "own"]
                if hist_add:
                    inp += f"；新增 {ranges(hist_add)}（之前各轮 Run 的工具调用改写成原生 assistant/tool 消息）" + (f"、{ranges(own_add)}（本 Run 新增）" if own_add else "")
                else:
                    inp += f"；新增 {ranges(added)}"
                inp += f"；移除 {ranges(dropped)}" + ("（被上面的原生消息替换）" if hist_add else "") if dropped else ""
            if len(refs) != len(set(refs)):
                dup = [o for o, c in Counter(refs).items() if c > 1]
                inp += f"；{ranges(dup)} 被引用两次"
            parts = []
            for t in r.get("tool_calls") or []:
                call_origin[t["id"]] = (s["ordinal"], model_no)
                fn = t["function"]
                if fn["name"] == "database_query":
                    parts.append(f"database_query：{e(one(json.loads(fn['arguments']).get('sql', ''), 70))}")
                else:
                    parts.append(f"<code>{e(fn['name'])}</code> {e(one(fn['arguments'], 160))}")
            if parts:
                out = "；".join(parts)
            elif final_gen:
                out = f"回答正文 {len(r.get('text') or '')} 字符"
            else:
                later = [o for o in final_gen_steps if o > s["ordinal"]]
                out = f"输出文字 {len(r.get('text') or '')} 字符，没有调用工具" + (f"；不是最终回答（最终回答在步骤 {later[0]}）" if later else "")
            if r.get("text") and parts:
                out += f"<br><small>附带说明：{e(one(r['text'], 120))}</small>"
            out += (
                f"<br><small>输入 {u['input_tokens']} tokens（缓存命中 {u['cached_tokens']}）· 输出 {u['output_tokens']}"
                + (f"（推理 {u['reasoning_tokens']}）" if u.get("reasoning_tokens") else "")
                + f" · 上游调用 {r['execution']['attempts'][0]['started_at'][11:22]} 开始，{r['duration_ms']} ms · finish={r['finish_reason']}</small>"
            )
            add(span(s), stage, title, inp, out, f"dump steps ordinal {s['ordinal']}；receipt.inputMessageRefs")
            prev = refs
            # 没有独立工具步骤的工具调用：直接给出它的工具结果消息
            for t in r.get("tool_calls") or []:
                if t["id"] in tool_steps:
                    continue
                res = tool_result.get(t["id"])
                if not res:
                    continue
                name = t["function"]["name"]
                body = strip_ctx(res["data"]["content"])
                deferred = t["id"] in wait_tcids
                st_ = 6 if name in FINAL_TOOLS else (5 if deferred else 4)
                add(
                    ("", ""),
                    st_,
                    f"工具结果：<code>{e(name)}</code>（模型调用 {model_no} 发起，无独立工具步骤"
                    + ("；用户确认后才执行" if deferred else "")
                    + "）",
                    "—",
                    e(one(body, 220)),
                    f"private-all ordinal {res['ordinal']}（tool 消息）",
                    kind="deferred" if deferred else name,
                )
                rows[-1]["tcid"] = t["id"]
        elif k == "tool":
            call = s["input"]["call"]
            cid = call["id"]
            res_ = s["output"]["result"]
            ex, exo = exec_by_call.get(cid, ({}, None))
            rc, rco = rows_by_call.get(cid, (None, None))
            sql = json.loads(call["function"]["arguments"]).get("sql", "")
            preview = res_.get("rows", [])[:3]
            add(
                span(s),
                4,
                f"步骤 {s['ordinal']} · 工具 {call['function']['name']}（模型调用 {call_origin.get(cid, ('?', '?'))[1]} 发起）",
                f"<details><summary>{e(one(sql, 60))}</summary><pre>{e(sql)}</pre></details>",
                f"返回 {rc} 行（columns {e(res_.get('columns'))}）；前 {len(preview)} 行 {e(json.dumps(preview, ensure_ascii=False)[:160])}"
                f"<br><small>耗时 {ex.get('elapsedMs')} ms · effect={ex.get('effect')} · approval={ex.get('approval')}</small>",
                f"dump steps ordinal {s['ordinal']}；timeline ordinal {rco}、{exo}",
                kind=call["function"]["name"],
            )
        elif k == "control":
            w = waits.pop(0) if waits else {}
            pp = w.get("public_proposal") or {}
            if ok(w.get("created")):
                start = hm(w["created"])
                when = (f"{start}→{hm(w['decided'])[3:]}" if ok(w.get("decided")) else start, rel(w["created"]))
            else:
                when = span(s)
            add(
                when,
                5,
                f"步骤 {s['ordinal']} · 确认卡（{e(s['node'].split(':')[0])}）",
                f"工具 <code>{e(pp.get('toolName'))}</code> 的调用需要用户确认；卡片创建 {hm(w['created']) if w.get('created') else ''}",
                f"卡片文案“{e(pp.get('summary'))}”；状态 {w.get('status')}；决定提交于 {hm(w['decided']) if w.get('decided') else '—'}"
                + (_decision_text(decisions, pp.get("proposalId")) if decisions else ""),
                f"dump steps ordinal {s['ordinal']}；meta waits" + (f"；decisions-{id8}.json" if decisions else ""),
                kind="wait",
            )
            rows[-1]["t_dec"] = ts(w["decided"]) if ok(w.get("decided")) else None
            rows[-1]["tcid"] = pp.get("toolCallId")
        elif k == "ctx_history":
            msgs = s["output"]["result"]["messages"]
            tcs = s["input"].get("toolCalls") or []
            names = "、".join(t["function"]["name"] for t in tcs)
            add(
                span(s),
                6 if names and set(names.split("、")) <= FINAL_TOOLS else 4,
                f"步骤 {s['ordinal']} · ctx_history 写入历史",
                f"上一轮的调用（{e(names) or '无'}）",
                f"写入 {len(msgs)} 条消息，下一次模型调用会引用",
                f"dump steps ordinal {s['ordinal']}",
            )

    for item in later_sched:
        idx = None
        for i, r in enumerate(rows):
            if r.get("kind") == "wait" and r.get("t_dec") and r["t_dec"] <= item["t"]:
                idx = i
        if idx is None:
            rows.append(item)
        else:
            j = idx + 1
            while j < len(rows) and rows[j].get("kind") == "sched":
                j += 1
            rows.insert(j, item)

    # 需要确认的调用：结果行放到确认卡与其后的调度行之后
    for r_ in [x for x in rows if x.get("kind") == "deferred"]:
        rows.remove(r_)
        idx = next((i for i, x in enumerate(rows) if x.get("kind") == "wait" and x.get("tcid") == r_["tcid"]), None)
        if idx is None:
            rows.append(r_)
            continue
        j = idx + 1
        while j < len(rows) and rows[j].get("kind") == "sched":
            j += 1
        rows.insert(j, r_)

    # ---------- 收尾
    acc = next((x for x in priv if x["kind"].startswith("answer/v3/accepted")), None)
    fin = next((x for x in priv if x["kind"] == "final-answer"), None)
    if acc:
        add(("", ""), 6, "回答被接受", "—", f"completion={acc['data'].get('completion')}，mode={acc['data'].get('mode')}", f"private-all ordinal {acc['ordinal']}")
    add(
        (hm(dump["finished"]), rel(dump["finished"])),
        6,
        "Run 结束",
        "—",
        f"status={dump['status']}；active_ms={dump['active_ms']}" + (f"；最终回答 {len(fin['data']['text'])} 字符" if fin else ""),
        "agent_run.finished_at" + (f"；private-all ordinal {fin['ordinal']}" if fin else ""),
    )

    gaps = []
    timed = [x for x in steps if ok(x.get("created")) and ok(x.get("finished"))]
    wins = [(ts(w["created"]), ts(w["decided"]), i + 1) for i, w in enumerate(meta.get("waits", [])) if ok(w.get("created")) and ok(w.get("decided"))]
    for a_, b_ in zip(timed, timed[1:]):
        g0, g1 = ts(a_["finished"]), ts(b_["created"])
        g = (g1 - g0).total_seconds()
        if g > 5:
            waited = [(round((min(g1, w1) - max(g0, w0)).total_seconds(), 1), n) for w0, w1, n in wins if min(g1, w1) > max(g0, w0)]
            gaps.append((a_["ordinal"], b_["ordinal"], round(g, 1), waited))
    calls = Counter(t["function"]["name"] for s in models for t in (s["output"]["result"].get("tool_calls") or []))
    stats = dict(
        id8=id8,
        steps=len(steps),
        kinds=dict(Counter(s["kind"] for s in steps)),
        model_calls=len(models),
        calls=dict(sorted(calls.items())),
        semantic_calls={n: c for n, c in calls.items() if n in SEMANTIC_TOOLS},
        waits=meta.get("waits", []),
        bindings=meta["tool_bindings"],
        final_text=fin["data"]["text"] if fin else "",
        private=len(priv),
        wall=round((ts(dump["finished"]) - t0).total_seconds(), 1),
        busy=round(sum((ts(x["finished"]) - ts(x["created"])).total_seconds() for x in timed if x["kind"] not in ("classifier", "control")), 1),
        gaps=gaps,
        status=dump["status"],
        question=question,
    )
    return rows, stats


def _decision_text(decisions, proposal_id):
    d = next((x for x in decisions if x["body"].get("proposalId") == proposal_id), None)
    if not d:
        return ""
    b = d["body"]
    extra = []
    if b.get("choiceId"):
        extra.append(f"choiceId={b['choiceId'][:8]}…")
    if b.get("draftEdits"):
        extra.append("draftEdits " + json.dumps(b["draftEdits"], ensure_ascii=False))
    return (
        f"<br><small>决定 {e(b.get('decision'))}" + ("，" + e("，".join(extra)) if extra else "")
        + "；由修复会话用脚本经 Web BFF 决策接口提交（与 Chat 前端同一接口，不是界面点击）</small>"
    )


def table(rows) -> str:
    trs = []
    for i, r in enumerate(rows, 1):
        label, href = STAGE_FILES[r["stage"]]
        when = f"{r['when'][0]}<br><small>{r['when'][1]}</small>" if r["when"][0] else ""
        trs.append(
            f'<tr id="r{i}"><td>{i}</td><td>{when}</td><td><a href="{href}">{e(label)}</a></td><td>{r["event"]}</td>'
            f"<td>{r['inp']}</td><td>{r['out']}</td><td><small>{e(r['ev'])}</small></td></tr>"
        )
    return (
        '<div class="table-wrap"><table class="realchain"><thead><tr><th>#</th><th>时间 UTC</th><th>阶段</th>'
        "<th>发生了什么</th><th>输入</th><th>输出</th><th>证据</th></tr></thead>"
        f'<tbody>{"".join(trs)}</tbody></table></div>'
        "<p>时间列：上行是步骤的创建→完成时刻，下行是距 Run 创建的秒数；空白表示该记录没有单独的时间戳，按出现顺序排列。"
        "“消息 N”是 Run 内的消息序号，模型输入来自每个模型步骤的 <code>receipt.inputMessageRefs</code>，按消息 id 对回序号。</p>"
    )


def summary(st) -> str:
    kinds = "、".join(f"{k} {v}" for k, v in st["kinds"].items())
    calls = "、".join(f"<code>{n}</code> {c}" for n, c in st["calls"].items())
    sem = st["semantic_calls"]
    sem_txt = (
        "语义工具调用：" + "、".join(f"<code>{n}</code> {c}" for n, c in sem.items()) + "。"
        if sem
        else "<b>没有任何语义工具调用</b>（search_semantics、resolve_semantics、query_metric 等都是 0 次）。"
    )
    wt = (
        f"确认卡 {len(st['waits'])} 张：" + "；".join(f"“{e((w.get('public_proposal') or {}).get('summary'))}”（{w['status']}）" for w in st["waits"]) + "。"
        if st["waits"]
        else "没有确认卡（agent_wait 为 0）。"
    )
    parts, residual = [], 0.0
    for a, b, g, waited in st["gaps"]:
        w_s = sum(x for x, _ in waited)
        txt = f"步骤 {a}→{b} {g} 秒"
        if waited:
            txt += "（其中 " + "、".join(f"{x} 秒在等确认卡 {n}" for x, n in waited) + f"，其余约 {round(g - w_s, 1)} 秒不在等待区间内）"
        residual += g - w_s
        parts.append(txt)
    gaps = "、".join(parts) or "无"
    if not st["gaps"]:
        tail = ""
    elif st["waits"]:
        tail = f'等待确认卡之外的空档合计约 {round(residual, 1)} 秒，证据里没有记录在做什么，原因<span class="ev ev-infer">未查明</span>。'
    else:
        tail = '证据里没有记录这些空档在做什么，原因<span class="ev ev-infer">未查明</span>，不据此推断模型或数据库慢。'
    busy_note = "（确认卡步骤没有自身耗时，不计入）" if st["waits"] else ""
    return (
        f"<p>Run 状态 <code>{st['status']}</code>。共 {st['steps']} 个步骤：{kinds}。主循环模型调用 {st['model_calls']} 次，"
        f"另有意图分类 1 次。模型发起的工具调用：{calls}。{sem_txt}{wt}</p>"
        f"<p>Run 从创建到结束 {st['wall']} 秒，各步骤自身耗时合计约 {st['busy']} 秒{busy_note}。"
        f"相邻步骤之间超过 5 秒的空档：{gaps}。{tail}</p>"
    )


def sections(id8: str, extra_source: str = "", absent: str = "", notes: str = ""):
    rows, st = build(id8)
    src = (
        f'<div class="callout"><p><span class="ev ev-real">实测</span> 本页由 <code>_build/realchain.py</code> 从数据库导出的证据逐条生成，不含手写的事实。'
        f'证据：<a href="{{EV}}run-{id8}-dump.json">run-{id8}-dump.json</a>（步骤与模型上下文）、'
        f'<a href="{{EV}}run-{id8}-private-all.json">run-{id8}-private-all.json</a>（全部 {st["private"]} 条私有消息按各自用途解密）、'
        f'<a href="{{EV}}run-{id8}-meta.json">run-{id8}-meta.json</a>（工具绑定 {len(st["bindings"])} 个、确认卡 {len(st["waits"])} 张）。'
        f"{extra_source}</p></div>"
    )
    out = [
        dict(id="source", title="数据来源与概况", toc="概况", html=src + summary(st) + notes),
        dict(id="chain", title="逐步实录", toc="逐步实录", html=table(rows)),
        dict(id="answer", title="最终回答原文", toc="最终回答", html=f'<div class="final-text"><pre>{e(st["final_text"])}</pre></div>'),
    ]
    if absent:
        out.append(dict(id="absent", title="本 Run 没有发生的环节", toc="没发生的", html=absent))
    return out, st


if __name__ == "__main__":
    import sys

    for id8 in sys.argv[1:] or ["5036e40e"]:
        rows, st = build(id8)
        for i, r in enumerate(rows, 1):
            print(i, r["stage"], r["when"][0], r["event"][:70])
        print(st["kinds"], st["calls"], st["semantic_calls"], len(st["waits"]))

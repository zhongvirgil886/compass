"""总图“从上下文到 SQL”一节：阶段 3 交给模型什么、阶段 4 每一轮怎么用上，全部从证据读取。

证据：evidence/run-5036e40e-frames.json（步骤 3 请求帧）、run-5036e40e-dump.json（步骤）、run-5036e40e-private-all.json（消息 13–16 原文）、run-5036e40e-meta.json（工具声明）。
"""

import json
from html import escape
from pathlib import Path

from helpers import C, P, TABLE

EVID = Path(__file__).resolve().parent.parent / "evidence"
ID8 = "5036e40e"


def _load():
    rd = lambda n: json.loads((EVID / n).read_text(encoding="utf-8"))  # noqa: E731
    return rd(f"run-{ID8}-dump.json"), rd(f"run-{ID8}-private-all.json"), rd(f"run-{ID8}-meta.json")


def _exposed():
    frames = json.loads((EVID / f"run-{ID8}-frames.json").read_text(encoding="utf-8"))
    req = next(x for x in frames if x["ordinal"] == 3)["frame"]["input"]["request"]
    return len(req["tools"])


def _e(s):
    return escape(str(s), quote=False)


def _block(text, head, n):
    """取 system 里某个加粗标题后面的前 n 条要点。"""
    i = text.find(head)
    lines = [ln.strip() for ln in text[i:].split("\n")[1:] if ln.strip().startswith("- ")]
    return [ln[2:] for ln in lines[:n]]


def _line(text, key):
    return next(ln.strip().lstrip("- ") for ln in text.split("\n") if key in ln)


def facts():
    dump, priv, meta = _load()
    msg = {x["ordinal"]: x["data"] for x in priv if x["kind"] == "context-message"}
    sys13 = msg[13]["content"]
    pack = json.loads(msg[15]["content"])
    metric = pack["authorized_resolution"]["metric"]
    decl = next(b for b in meta["tool_bindings"] if b["alias"] == "database_query")["declaration"]["function"]
    steps = {s["ordinal"]: s for s in dump["steps"]}
    rounds = []
    tool_steps = [s for s in dump["steps"] if s["kind"] == "tool"]
    by_call = {s["input"]["call"]["id"]: s for s in tool_steps}
    for s in dump["steps"]:
        if s["kind"] != "model":
            continue
        r = s["output"]["result"]
        calls = [t for t in (r.get("tool_calls") or []) if t["function"]["name"] == "database_query"]
        if not calls:
            continue
        basis = r.get("text") or ""
        if r.get("analysis_thinking"):
            keep = [
                ln.strip()
                for ln in r["analysis_thinking"].split("\n")
                if any(k in ln for k in ("metric", "失败尝试", "explore", "information_schema", "Monday", "week is"))
            ]
            basis = "（思考摘录）" + " ".join(keep)
        outs = []
        for t in calls:
            ts = by_call[t["id"]]
            rows = ts["output"]["result"].get("rows") or []
            outs.append((json.loads(t["function"]["arguments"])["sql"], len(rows), rows[:3], ts["ordinal"]))
        rounds.append(dict(step=s["ordinal"], basis=basis, calls=outs))
    return dict(
        db_rules=_block(sys13, "**数据库查询规则**", 3),
        prefer_metric=_line(sys13, "已发布指标优先 query_metric"),
        now=_line(sys13, "本轮当前时间"),
        metric=metric,
        decl=decl,
        rounds=rounds,
        steps=steps,
    )


def section_html():
    f = facts()
    m = f["metric"]
    ev = lambda n: f'<a href="{{EV}}{n}">{n}</a>'  # noqa: E731
    part_a = TABLE(
        ["通道 · 消息", "原文摘录", "对写 SQL 的作用"],
        [
            [
                "system · 消息 13<br><small>数据库查询规则</small>",
                "<br>".join(f"“{_e(x)}”" for x in f["db_rules"]),
                "决定模型先查 information_schema 探表，元数据查询和业务查询分开调用",
            ],
            ["system · 消息 13<br><small>本轮运行环境</small>", f"“{_e(f['now'])}”", "相对日期的基准；本题给的是绝对日期，星期由模型自己推算"],
            [
                "system · 消息 13<br><small>工具使用</small>",
                f"“{_e(f['prefer_metric'][:60])}…”",
                "有这条规则，模型仍选了 database_query（见第 3 部分最后一行）",
            ],
            [
                "user · 消息 15<br><small>语义首包</small>",
                f"支付 GMV（{C(m['code'])}）：formula “{_e(m['formula'])}”、event_time “{_e(m['event_time'])}”、"
                f"timezone “{_e(m['timezone'])}”、known_at “{_e(m['known_at'])}”、exceptions “{_e(m['exceptions'][:6])}…”",
                "告诉模型成功金额怎么算、按哪个时间归期、用哪个时区；也说明失败尝试不在这个指标里，要另查明细",
            ],
            ["user · 消息 16", "用户原题", "要两件事：那周失败最多的一天；当天与上周同日的成功金额"],
            [
                "tools · 工具声明<br><small>database_query</small>",
                f"参数只有 {C('sql')}：“{_e(f['decl']['parameters']['properties']['sql']['description'])}”",
                "模型能做的就是发一条只读 SELECT；表名、字段、条件都要它自己写",
            ],
        ],
    )
    trs = []
    for i, r in enumerate(f["rounds"], 1):
        sqls = "".join(f"<pre>{_e(sql)}</pre>" for sql, _, _, _ in r["calls"])
        res = "<br>".join(f"步骤 {o}：{n} 行，前几行 {_e(json.dumps(rows, ensure_ascii=False)[:120])}" for _, n, rows, o in r["calls"])
        trs.append([f"第 {i} 轮<br><small>步骤 {r['step']}</small>", _e(r["basis"]), sqls, res])
    part_b = TABLE(["轮次", "模型这一轮的依据（原文）", "发出的 SQL", "返回"], trs, cls="realchain")
    part_c = TABLE(
        ["最终 SQL 里的要素", "从哪里来", "依据"],
        [
            [C("retail_course.payment"), "第 1 轮列出 50 张表，第 2 轮看了字段", "实测：步骤 4、7"],
            [C("status='FAILED'") + " / " + C("'SUCCEEDED'"), "第 3 轮查状态分布，只有这两个值", "实测：步骤 11"],
            [C("sum(amount_cent)"), "第 2 轮字段里有 amount_cent；首包公式“SUM(成功支付金额分)”", "字段实测；与首包公式对应属推断"],
            [C("date_trunc('day', attempted_at AT TIME ZONE 'Asia/Shanghai')") + "，边界写 " + C("+08"), "首包 event_time 与 timezone", "第 1 轮思考里引用了首包定义（实测）；“照着写”属推断"],
            ["日期 11-17 至 11-24、11-19、11-12", "模型自己推算：第 4 轮附带说明先说上周同一天是 11-10（周一），第 5 轮改成 11-12（周三）", "实测：步骤 14、17 的附带说明"],
            ["没有 " + C("available_at <= as_of"), "首包 known_at 写了这个截止条件，表里也有 available_at，但 SQL 没用", "实测：SQL 原文"],
            ["没用 query_metric", "system 里有“已发布指标优先 query_metric”，首包里支付 GMV 可执行；题目另要失败笔数，只能查明细，模型把两件事都放进明细 SQL", "选择本身实测；原因属推断"],
        ],
    )
    return (
        P(
            f"阶段 3 的输出就是阶段 4 第一次模型调用的全部输入：消息 13–16 四条，加上 {_exposed()} 个工具声明（本 Run 绑定 {len(_load()[2]['tool_bindings'])} 个，装配时 5 个没有放出，见阶段 3 的 3.3）。"
            "下面三部分对应“交给了什么 → 每轮怎么用 → 最终 SQL 的每一部分从哪来”。原文都从证据读取，"
            f"见 {ev('run-5036e40e-frames.json')}（步骤 3 实际发给模型的请求）、{ev('run-5036e40e-private-all.json')}（消息）、{ev('run-5036e40e-meta.json')}（工具声明）、{ev('run-5036e40e-dump.json')}（步骤）。"
        )
        + "<h3>1. 阶段 3 交给模型的、和写 SQL 有关的内容</h3>"
        + part_a
        + "<h3>2. 阶段 4 前 5 轮：每一轮的依据、SQL 与返回</h3>"
        + part_b
        + "<h3>3. 最终 SQL 的每一部分从哪来</h3>"
        + part_c
    )

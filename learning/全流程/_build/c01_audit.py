"""案例 01 的审计修正（2026-12-06）。

两份只读审计（运行事实、源码引用）指出的问题在这里集中修正，并用三次真实运行的记录替换“示意”：
- 案例 Run 5036e40e（第一问，代码 5e6c490）
- 追问 Run 1734fae1（会话 12925aaf，上一轮是重跑同一题的 Run 1a8851ca；两张确认卡，存成草稿）
- 追问 Run e5070881（原会话 30c89c06；正式取数 resolve → query_metric 的唯一真实记录）

规则：真实值一律从 evidence/ 读取，不手抄；每条文字修正都断言命中，没命中就让生成失败。
"""

import json
import re
from html import escape
from pathlib import Path

from helpers import C, OL, P, PRE, SRC, TABLE, UL

EVID = Path(__file__).resolve().parent.parent / "evidence"


# ------------------------------------------------------------------ 读证据


def _msgs(id8):
    p = EVID / f"run-{id8}-private-all.json"
    if p.exists():
        return {x["ordinal"]: x["data"] for x in json.loads(p.read_text(encoding="utf-8")) if x["kind"] == "context-message"}
    d = json.loads((EVID / f"run-{id8}-dump.json").read_text(encoding="utf-8"))
    return {m["ordinal"]: m["body"] for m in d["messages"] if isinstance(m["body"], dict)}


_CACHE = {}


def msg(id8, o):
    if id8 not in _CACHE:
        _CACHE[id8] = _msgs(id8)
    return _CACHE[id8][o]


def body(id8, o):
    c = msg(id8, o).get("content") or ""
    if c.startswith("<untrusted_context"):
        c = c[c.find(">") + 1 :]
        c = c[: c.rfind("</untrusted_context>")] if "</untrusted_context>" in c else c
    return c.strip()


def call(id8, o, i=0):
    t = msg(id8, o)["tool_calls"][i]["function"]
    return t["name"], t["arguments"]


def pj(s, limit=None):
    """把 JSON 字符串排版成多行；limit 截断长数组时注明。"""
    try:
        v = json.loads(s)
    except Exception:
        return s
    out = json.dumps(v, ensure_ascii=False, indent=2)
    if limit and len(out) > limit:
        out = out[:limit] + "\n…（截断，全文见证据文件）"
    return out


def meta(id8):
    return json.loads((EVID / f"run-{id8}-meta.json").read_text(encoding="utf-8"))


def ev_link(name):
    return f'<a href="{{EV}}{name}">{name}</a>'


# ------------------------------------------------------------------ 改字工具


def _walk(o, f):
    if isinstance(o, str):
        return f(o)
    if isinstance(o, list):
        return [_walk(x, f) for x in o]
    if isinstance(o, tuple):
        return tuple(_walk(x, f) for x in o)
    if isinstance(o, dict):
        return {k: _walk(v, f) for k, v in o.items()}
    return o


def fx(pages, old, new, keys=None, regex=False):
    hit = [0]

    def f(s):
        if regex:
            s2, n = re.subn(old, new, s)
        else:
            n = s.count(old)
            s2 = s.replace(old, new)
        hit[0] += n
        return s2

    for k in keys or list(pages):
        pages[k] = _walk(pages[k], f)
    if not hit[0]:
        raise SystemExit(f"审计修正没有命中：{old[:60]}")


def node(pages, key, nid):
    for n in pages[key].get("nodes", []):
        if n["id"] == nid:
            return n
    raise SystemExit(f"{key} 没有节点 {nid}")


def cells_node(n, cells, foot, ev=None, status=None, box=None, **kw):
    n.pop("compact", None)
    n.pop("extra", None)
    n.pop("card_title", None)
    n["cells"] = cells
    n["foot"] = foot
    if ev:
        n["ev"] = ev
    if status:
        n["status"] = status
    if box:
        n["box"] = box
    n.update(kw)


# ------------------------------------------------------------------ 常用证据片段

R1734 = "1734fae1"
R5070 = "e5070881"
DUMP1734 = ev_link("run-1734fae1-dump.json")
PRIV1734 = ev_link("run-1734fae1-private-all.json")
META1734 = ev_link("run-1734fae1-meta.json")
DUMP5070 = ev_link("run-e5070881-dump.json")
AFTER = ev_link("runs-2026-12-06-after-fix.json")


def waits1734():
    return meta(R1734)["waits"]


def apply(PAGES, CASE_BANNER_FIX=True):
    W = waits1734()
    w1, w2 = W[0], W[1]

    # ============================================================ 1. 全局：追问已有真实运行
    fx(
        PAGES,
        "同一会话里的追问“存成指标并送审”会经过第 5、7 阶段，这一段没有真实运行过，按代码路径示意。",
        "追问“存成指标并送审”已有真实运行：Run 1734fae1 弹出两张确认卡，用户批准后保存了指标草稿；"
        "校验报缺负责人和时区，分析师账号也没有送审工具，所以停在草稿（见追问实录）。",
    )
    fx(
        PAGES,
        "前三个阶段全是确定性代码，模型从第 4 阶段才开始自主选工具。",
        "阶段 1、3 是确定性代码；阶段 2 有一次受 Schema 约束的意图分类调用；模型从阶段 4 开始自主选工具。",
    )
    fx(PAGES, "系统准备 · 模型尚未出场", "系统准备 · 模型不选工具", keys=["index"])

    # ============================================================ 2. 总图“四次实测运行”一节（旧 03 页实测 trace）
    fx(
        PAGES,
        "四次中模型都只调用了 <code>database_query</code>，答案都正确。",
        "四次中模型都只调用了 <code>database_query</code>；Run 2、Run 4 交付了正确答案，"
        "Run 1、Run 3 在交付前停在“终止待核对”（cancelling），没有给出答案。",
    )
    fx(PAGES, "列连接 → 列表 ×2 → 看 payment 结构 → 4 次查询", "列连接 → 列表 ×2 → 看 payment 结构 → 2 次查询 + 2 次看表结构")
    fx(
        PAGES,
        "算出正确答案后去查 <code>source_watermark</code>，随后进入“终止待核对”（<code>cleanup_unconfirmed</code>）",
        "倒数第二次调用查 <code>source_watermark</code> 的表结构，最后一次查 <code>asset_period_status</code> 的表结构，"
        "随后停在“终止待核对”（<code>cleanup_unconfirmed</code>），没有交付答案",
    )
    fx(
        PAGES,
        "同 Run 1，正确结论之后查水位表，进入“终止待核对”",
        "最后一次调用是查 11-12 的成功金额，之后没有模型步骤，停在“终止待核对”，没有交付答案",
    )
    fx(
        PAGES,
        "结果：11-19 失败 10 笔、成功 4,233,945 分。接着单独查 11-12，得到 3,140,235 分，差额 1,093,710 分。",
        "这次 Run 接着单独查 11-12，但在拿到结果前就停在“终止待核对”，模型没有算出差额（trace 里只有 SQL，没有结果）。",
    )
    fx(
        PAGES,
        "Run 1、Run 3 最后都查了 <code>source_watermark</code>，返回的行很宽。",
        "Run 1 倒数第二次调用看了 <code>source_watermark</code> 的表结构，返回的行很宽（Run 3 没有查它，停住的原因未单独核实）。",
    )
    fx(PAGES, "和 PromptOps 第 2 代；", "和 PromptOps 代次（Run 1–3 为第 2 代，本案例 Run 4 为第 3 代）；")
    fx(PAGES, "⑥ 同步 PromptOps 资产到第 2 代；", "⑥ 同步 PromptOps 资产（Run 1–3 用第 2 代，之后升到第 3 代）；")
    fx(PAGES, "5. 本地要跑出这条真实 trace，环境需要做哪些准备？", "5. 本地跑这几次第一题之前，环境做了哪些准备？")
    fx(PAGES, "四次里模型都只调用了 database_query，答案都正确。", "四次里模型都只调用了 database_query；Run 2、Run 4 交付了正确答案，Run 1、Run 3 停在“终止待核对”，没有给出答案。")
    fx(PAGES, "第 4 轮加载历史时失败", "第 4 轮调用模型前复核来源时失败（堆栈 source_access.py:169 → service.py:703）")
    fx(PAGES, "路由前加载历史时失败", "路由前复核历史来源时失败")
    fx(PAGES, "调用模型前加载历史，复核第 3 轮结果时 TypeError", "调用模型前复核第 3 轮结果的来源时 TypeError")

    # ============================================================ 3. 数量与范围
    fx(PAGES, "步骤 3–19（模型 5 次、工具 8 次、上下文历史 5 次）", "步骤 3–20（模型 5 次、工具 8 次、上下文历史 5 次）")
    fx(PAGES, "agent_step 3–19", "agent_step 3–20")
    fx(PAGES, "之后 7 个语义工具调用 Web 时都带上这份 <code>pins</code>", "语义工具调用 Web 时都要带上这份 <code>pins</code>（本 Run 绑定了 6 个语义工具，实际调用 0 次）")
    fx(PAGES, "7 个语义工具", "6 个语义工具（目录里 7 个，缺 submit_semantic_change）")
    fx(
        PAGES,
        "Agent 库里全部 40 个工具步骤中，39 个是 <code>database_query</code>，1 个是 <code>read_tool_result</code>",
        "第一题四次 Run 共 30 个工具步骤，全部是 <code>database_query</code>",
    )

    # system 通道：按真实消息的标题列出，不再写“10 段”
    sys_heads = "Role / Goals / Workflow / Rules / 指标口径与资产维护规则 / 经营问答 / 查询 / 指标口径核对 / 业务请求处理（含数据库查询规则）/ 定时任务规则 / 场景要求：趋势与达成对比 / 可用内置场景技能 / 本轮运行环境"
    fx(PAGES, "基础角色、指标口径规则、业务处理、SC-02 场景要求、本轮运行环境等 10 段，共 4,624 字", f"4,624 字，按标题依次为 {sys_heads}")
    for k in ("s3",):
        for n in PAGES[k]["nodes"]:
            if n["id"] == "s3-1":
                n["box"] = ["13 个标题，共 4,624 字", "含“数据库查询规则”：先查 information_schema"]

    # 3.4 缓存命中
    fx(
        PAGES,
        "三个通道合成第一次业务请求，交给 deepseek-v4-pro。之后每轮只在末尾追加 assistant / tool 消息，前缀不变，所以缓存命中逐轮上升。",
        "三个通道合成第一次业务请求，交给 deepseek-v4-pro。查询阶段每轮在末尾追加上一轮的调用和结果，前缀基本不变；"
        "实测 #6 缓存命中为 0，#23 前追加了复核 user 消息，#25 换成回答阶段的 system，缓存归零。逐轮明细见全链路实录。",
    )

    # ============================================================ 4. 标签：推断 / 源码
    fx(
        PAGES,
        "模型读到首包里支付 GMV 的公式和归期，照着写进明细 SQL，没有调用语义工具",
        "模型思考中引用了首包里支付 GMV 的定义（推断：SQL 用了成功状态、attempted_at 和上海时区，与定义一致，但没有加 available_at 截止）；没有调用语义工具",
    )
    fx(
        PAGES,
        "实测中它正是照着这些写出了明细 SQL（见阶段 4）。",
        "模型第 1 轮的思考里引用了这份定义；阶段 4 的 SQL 用了成功状态、attempted_at 和上海时区，没有加 available_at 截止。“照着写”属于推断。",
    )
    fx(PAGES, "（提问包含名称，rank=3）", "（提问包含名称，rank=3，按源码与 12-06 接口复算，Run 记录里只有 mention 和 status）")
    fx(
        PAGES,
        "第一题之所以没弹卡，实测给出了原因：",
        "第一题没弹卡：实测只证明首包候选只剩 1 个（authorized_resolution.family 只有 1 项）；原因属于推断：",
    )
    fx(PAGES, "这个日期决定了 4.2.3、4.2.4 的取数期间。", "如果走正式取数，这个日期会作为 4.2.3、4.2.4 的取数期间（本案例没有走）。")

    # ============================================================ 5. 源码说法（代码审计）
    fx(
        PAGES,
        "，写入答题协议 3、完成复核 1、工具需求判定 1",
        "；answerProtocol=3、completionReview=1、toolRequirements=1 由受理代码对所有开启 Context Runtime 的 Run 固定写入（runtime/store.py:501-504），exact 只确认文件存在，缺文件返回 503",
    )
    fx(PAGES, "；记忆相关文件不全，所以没有 <code>memoryVersion</code>", "；5e6c490 还没有记忆分支，快照里没有 <code>memoryVersion</code>")
    fx(PAGES, "<code>submit_semantic_change</code>、记忆类等工具本 Run 没有声明", "<code>submit_semantic_change</code> 本 Run 没有声明（5e6c490 也还没有记忆类工具）")
    fx(
        PAGES,
        "PromptOps 第 3 代开了完成复核（completionReview=1）",
        "本 Run 快照 completionReview=1（受理代码固定写入，runtime/store.py:501-504，不取决于 PromptOps 代次）",
    )
    fx(PAGES, "PromptOps 第 3 代：答题协议 3、完成复核 1", "Run 快照：answerProtocol=3、completionReview=1（受理代码固定写入）")
    fx(
        PAGES,
        r"分词只出现在 [^（<]*的 Web 检索里（相邻两字切词），那是另一个环节。",
        "相邻两字切词出现在 Web 检索里；首包整句没解析出 mention 时，context 分支也会走同一套切词（runtime.ts:249-250），本 Run 因命中“销售额”没有走。",
        regex=True,
    )
    fx(
        PAGES,
        "按“，？”分句、逐句二字切词找相关指标（本 Run 没有走）",
        "按 。！？；，、,;!? 和换行分句、逐句二字切词，同句至少 2 个词命中且至少 1 个在名称里，每句取前 3 个（retrieval.ts:60-73，本 Run 没有走）",
    )
    fx(PAGES, "最多 12 条，先按当前权限过滤", "取本会话最近 12 条 open 结果，再按当前权限过滤，并排除已保存的")

    # ============================================================ 6. 页眉与总图节点
    for n in PAGES["index"]["nodes"]:
        if n["id"] == "s5":
            n.update(box=["第一问未触发", "追问 Run 1734fae1：两张确认卡，均批准"], ev=["skip", "real", "code"], status="real")
        if n["id"] == "s7":
            n.update(box=["Run 之外，由 Web 负责", "追问存成草稿，校验未过", "分析师没有送审工具"], ev=["real", "code"], status="real")
        if n["id"] == "s4":
            n["box"] = ["5 轮查询 + 2 轮交付声明", "database_query 8 次，语义工具 0 次", "11-19 失败 10 笔"]
        if n["id"] == "s2":
            n["box"] = ["一次受 Schema 约束的分类调用 3.2 s", "SC-02 趋势与达成对比", "business_qa · deepseek-v4-pro"]

    # ============================================================ 7. 阶段 5：换成追问 Run 1734fae1 的真实记录
    _, a84 = call(R1734, 84)
    _, a101 = call(R1734, 101)
    s5 = PAGES["s5"]
    s5["subtitle"] = "第一问没有触发；追问 Run 1734fae1 弹出两张确认卡，用户都批准了"
    s5["summary"].update(
        ev=["skip", "real", "code"],
        input=UL(
            "第一问（Run 5036e40e）：没有需要确认的工具调用，agent_wait 0 条",
            "追问（Run 1734fae1，会话 12925aaf）：模型两次调用 " + C("discover_semantic_candidates") + "（mode=save_draft）",
        ),
        logic=OL(
            "工具执行前调用 prepare_approval，判定要不要用户确认",
            "需要时写入 agent_wait，Run 进入等待，前端出现卡片",
            "用户在卡片上提交决定",
            "Run 重新入队、被领取，从同一步继续执行",
        ),
        output=UL(
            f"卡片 1“{escape(w1['public_proposal']['summary'])}”：{w1['created'][11:19]} 创建，{w1['decided'][11:19]} 批准",
            f"卡片 2“{escape(w2['public_proposal']['summary'])}”：{w2['created'][11:19]} 创建，{w2['decided'][11:19]} 批准",
            "批准后工具保存了指标草稿（见阶段 7）",
        ),
        foot=SRC(
            ("实测", f"追问 Run 1734fae1 的 agent_wait 2 条、control 步骤 6 与 9，{META1734}、{DUMP1734}"),
            ("实测", "第一问 Run 5036e40e 的 agent_wait 0 条"),
            ("源码", C("semantic/tool.py:142") + " prepare · " + C(":148") + " proposal_for · " + C("runtime/hitl.py:52") + " HumanDecisions"),
        ),
    )
    s5["figure"]["title"] = "阶段 5：追问 Run 1734fae1 里两次确认的真实过程"
    cells_node(
        node(PAGES, "s5", "s5-1"),
        [
            ["输入（模型调用 2，消息 84）", PRE(pj(a84))],
            [
                "核心逻辑",
                UL(
                    "discover_semantic_candidates 注册时带 prepare_approval，执行前先判定",
                    "代码条件：会话里可用结果多于 1 份、且没在选择卡上选过时，先出结果选择卡（semantic/tool.py:224）",
                    "定义要素齐全时出草稿预览卡；缺 name/summary/formula 时不出卡，执行时返回 needs_metric_definition（tool.py:239-241）",
                ),
            ],
            ["输出", P(f"生成第一份提案，卡片文案“{escape(w1['public_proposal']['summary'])}”，工具 {w1['public_proposal']['toolName']}")],
        ],
        SRC(("实测", f"消息 84 与 agent_wait 第 1 条，{PRIV1734}、{META1734}"), ("源码", C("semantic/tool.py:142-272") + " @5e6c490")),
        ev=["real", "code"],
        status="real",
        box=["模型调用 discover(save_draft)", "先出结果选择卡"],
    )
    cells_node(
        node(PAGES, "s5", "s5-2"),
        [
            ["输入", P("5.1 的提案与当前步骤")],
            ["核心逻辑", UL("写入 agent_wait（kind=approval），生成 control 步骤 tool_approval", "前端收到等待事件，渲染卡片", "等待有效期 15 分钟（runtime/hitl.py:112），过期后等待失效")],
            [
                "输出（实测）",
                TABLE(
                    ["卡片", "创建", "过期时刻", "状态"],
                    [[escape(w["public_proposal"]["summary"]), w["created"][11:23], (w.get("expires") or "")[11:23], w["status"]] for w in W],
                ),
            ],
        ],
        SRC(("实测", f"{META1734} 的 waits"), ("源码", C("runtime/hitl.py:52") + " · " + C(":112"))),
        ev=["real", "code"],
        status="real",
        box=["agent_wait 2 条", "control 步骤 6、9"],
    )
    cells_node(
        node(PAGES, "s5", "s5-3"),
        [
            ["输入", P("用户在卡片上的选择")],
            ["核心逻辑", P("前端提交 POST /v1/analysis/runs/{run_id}/decisions，带 waitId、proposalId、proposalDigest、expectedVersion，防止对过期卡片做决定。")],
            [
                "输出（实测）",
                UL(
                    f"卡片 1：{w1['decided'][11:19]} 批准。之后的工具结果（消息 85）和模型调用 3 用的都是 resultRef 87d71ce1…，即按天统计失败笔数的那次查询（source_calculation：failed_cnt，按 biz_day）；决定内容本身没有导出",
                    f"卡片 2：{w2['decided'][11:19]} 批准，确认保存为指标草稿",
                ),
            ],
        ],
        SRC(("实测", f"{META1734} 的 decided_at；消息 85、101 的 result_ref"), ("源码", "DecisionCommand 契约（schemas.py:1786-1802 @5e6c490）")),
        ev=["real", "code"],
        status="real",
        box=["两次都批准", "卡片 1 选定按天失败笔数"],
    )
    cells_node(
        node(PAGES, "s5", "s5-4"),
        [
            ["输入", P("5.3 的决定")],
            ["核心逻辑", UL("Run 重新入队（queued）并被领取（claimed）", "工具通过 approved(execution) 取回决定再执行", "写入带请求键，重复提交只生效一次")],
            [
                "输出（实测）",
                UL(
                    "卡片 1 批准后：工具返回 preview_required，列出缺 unit、domain、responsible，模型随后带 resultRef 再调一次（消息 85、101）",
                    "卡片 2 批准后：工具返回 state=draft 与 asset_id、version_id、draft_id（消息 102，原文见阶段 7）",
                ),
            ],
        ],
        SRC(("实测", f"调度事件与消息 85、101、102，{PRIV1734}"), ("源码", C("semantic/tool.py") + " · " + C("semantic/service.py"))),
        ev=["real", "code"],
        status="real",
        box=["重新入队后继续", "第二次批准后草稿落库"],
    )
    s5["sections"] = [
        dict(
            id="q4",
            title="对照：口径选择卡（课堂第四题，示意）",
            toc="第四题对照",
            html='<p><span class="ev ev-demo">示意</span> 下面的第四题没有本地运行证据，按源码与课程材料整理，用来对照另一种卡片：口径选择卡。</p>'
            + s5["sections"][0]["html"],
        ),
        dict(
            id="reruns",
            title="追问的三次真实运行",
            toc="三次运行",
            html=TABLE(
                ["Run", "会话", "代码", "结果"],
                [
                    ["f22689c1", "30c89c06（原会话）", "baa5fbf", "路由前复核历史来源时 TypeError，464 ms 失败（上游缺陷）"],
                    ["e5070881", "30c89c06（原会话）", "baa5fbf + 修复", "口径核清；5 次存草稿都返回 semantic_reference_expired（上一轮结果过了 1 天保留期），没出确认卡，部分完成"],
                    ["1734fae1", "12925aaf（上一轮是重跑第一题的 Run 1a8851ca）", "baa5fbf + 修复", "两张确认卡都批准，草稿已建；校验缺负责人、时区；没有送审工具，部分完成"],
                ],
            )
            + P(f"证据：{ev_link('runs-2026-12-06-current-code.json')}、{AFTER}、{DUMP1734}。三次都不是案例 Run 5036e40e 所在的代码版本，引用时注意区分。"),
        ),
    ]

    # ============================================================ 8. 阶段 7：草稿与校验换成真实记录，送审写明做不到
    _, a113 = call(R1734, 113)
    s7 = PAGES["s7"]
    s7["subtitle"] = "Run 之外的口径生命周期；追问 Run 1734fae1 走到了草稿与校验"
    s7["summary"].update(
        ev=["real", "code"],
        input=UL(
            "追问 Run 1734fae1：“" + escape(body(R1734, 37)) + "”",
            "前提：支付 GMV 已有可执行的发布绑定（e5070881 的 query_metric 回执带 binding_id，calculation_mode=trusted_sql）",
        ),
        logic=UL(
            "Chat 里能做到的：discover 存草稿（要用户确认）、review 只读校验",
            "送审需要 semantic_govern 能力，分析师账号的 Run 不绑定 submit_semantic_change",
            "之后的业务评审、数据审批、发布都在 Web 完成，审批避开创建者和提交者",
        ),
        output=UL(
            "实测：草稿“失败支付笔数”已保存（state=draft）",
            "实测：校验返回 2 个 error：未填写负责人、未填写时区",
            '<span class="ev ev-code">源码</span> 模型可见的 spec 只有 name/summary/formula/unit/grain 五个字段；批准草稿卡时 code、name、domain 必须非空（semantic/decisions.py:194-199 @baa5fbf），模型给的字段里没有 domain：02:05 UTC 不带编辑的提交没有被接受，02:10 带 draftEdits {"domain": "sales"} 的提交被接受（decisions-1734fae1.json）。卡片还允许补 timezone、responsible（decisions.py:167-186），这次没补，Web 库里这两项为空（followup-db-facts.json），所以校验报这两项',
            "实测：没有送审；最终回答为部分完成，请用户补负责人后到指标管理端发起",
        ),
        foot=SRC(
            ("实测", f"消息 102、114 与最终回答，{PRIV1734}；工具绑定 {META1734}"),
            ("源码", C("web/…/semantic/governance.ts:163") + " review · " + C(":212") + " lockHead · " + C(":296") + " release"),
            ("未核实", "12-05 支付 GMV 绑定的发布过程（试算 → 评审 → 发布）没有导出证据"),
        ),
    )
    s7["figure"]["title"] = "阶段 7：Chat 里走到草稿与校验，送审之后在 Web"
    s7["figure"]["caption"] = "7.1–7.2 是追问 Run 1734fae1 的真实记录；7.3 起本账号走不到（虚线），7.4–7.6 为源码说明。"
    s7["figure"]["flow"]["edges"] = [
        ("s7-1", "s7-2"),
        ("s7-2", "s7-3", dict(style="dash")),
        ("s7-3", "s7-4", dict(style="dash")),
        ("s7-4", "s7-5", dict(style="dash")),
        ("s7-5", "s7-6", dict(style="dash")),
    ]
    cells_node(
        node(PAGES, "s7", "s7-1"),
        [
            ["输入（模型调用 3，消息 101）", PRE(pj(a101))],
            ["核心逻辑", UL("两张确认卡都批准后执行（见阶段 5）", "Web 保存为个人草稿，返回资产、版本与草稿 ID", "模型提交的字段只有 mode、spec（name/summary/formula/unit/grain）、resultRef、targetMetric（model_schema.py）；只有 suggest 模式由适配层补 domain，save_draft 不补（__init__.py:55-77）")],
            ["输出（消息 102）", PRE(pj(body(R1734, 102)))],
        ],
        SRC(("实测", f"消息 101、102，{PRIV1734}"), ("源码", C("discover_semantic_candidates/model_schema.py") + " · " + C("__init__.py:55-77") + " @5e6c490")),
        ev=["real", "code"],
        status="real",
        box=["discover(save_draft) · 两次确认后", "草稿“失败支付笔数”state=draft"],
        title="从临时结果建草稿",
    )
    cells_node(
        node(PAGES, "s7", "s7-2"),
        [
            ["输入（模型调用 4，消息 113）", PRE(pj(a113))],
            ["核心逻辑", UL("只读校验，返回摘要、检查发现和影响范围", "digest 是送审时要带的 expected_digest", "需 draft 能力，且为维护者或当前步骤审批人（governance.ts:100-102）")],
            ["输出（消息 114）", PRE(pj(body(R1734, 114)))],
        ],
        SRC(("实测", f"消息 113、114，{PRIV1734}"), ("源码", C("governance.ts:100-102") + " inspect")),
        ev=["real", "code"],
        status="real",
        box=["review_semantic_change", "2 个 error：负责人、时区"],
    )
    cells_node(
        node(PAGES, "s7", "s7-3"),
        [
            ["输入", P("模型可见字段只有 version_id、expected_digest、note；request_key 由适配层按步骤生成，binding_id 是内部字段（submit_semantic_change/model_schema.py、__init__.py:34-40）")],
            ["核心逻辑", UL("再校验摘要与阻断项，用户确认后进入业务评审", "需要 semantic_govern 能力")],
            [
                "本案例（实测）",
                P(f"追问 Run 1734fae1 绑定的 {len(meta(R1734)['tool_bindings'])} 个工具里没有 submit_semantic_change；校验也有 2 个 error。模型在最终回答里说明没有送审工具，请用户补齐后到指标管理端发起。"),
            ],
        ],
        SRC(("实测", f"{META1734} 的 tool_bindings；最终回答"), ("源码", C("submit_semantic_change/__init__.py:23") + " 需要 govern")),
        ev=["skip", "code"],
        status="skip",
        box=["submit_semantic_change", "分析师没有此工具，未发生"],
    )
    for nid in ("s7-4",):
        n = node(PAGES, "s7", nid)
        n["status"] = "skip"
        n["ev"] = ["code", "skip"]
    n = node(PAGES, "s7", "s7-5")
    n.update(status="skip", ev=["code", "skip"], box=["绑定要求试算时需 matched", "本地支付 GMV 绑定的发布过程未导出证据"])
    n["compact"] = P("两级审批的第二级。执行绑定只有在 validation_receipt 要求试算时才检查试算结果 matched（governance.ts:185-191）。本地支付 GMV 绑定可执行有旁证（e5070881 的 query_metric 回执带 binding_id），发布过程没有导出证据。")
    n = node(PAGES, "s7", "s7-6")
    n.update(status="skip", ev=["code", "skip"], box=["分区指针锁内追加新一代清单", "本案例未发生"])
    n["compact"] = P("发布后新 Run 在阶段 1 钉住新清单，正在跑的 Run 不受影响（governance.ts:212 lockHead、:296 release）。“远山零售分区第 3 代”没有导出证据，未核实。")

    # ============================================================ 9. 4.2 语义层工具链：只用真实调用
    _, a67 = call(R1734, 67)
    _, a5070_176 = call(R5070, 176)
    _, a5070_190 = call(R5070, 190)
    s42 = PAGES["s4-2"]
    s42["subtitle"] = "案例 Run 一次都没调用；下面每个工具的输入输出取自两次追问 Run 的真实调用"
    s42["callouts"] = [
        '<div class="banner-note"><b>本页不是案例 Run 5036e40e 的步骤。</b>那次 Run 里模型调用语义工具 0 次（见全链路实录）。'
        "下面每个工具的输入和输出原样取自两次追问 Run：e5070881（原会话）和 1734fae1（会话 12925aaf），代码均为 baa5fbf + verify_open 修复（现已提交为 d6b45ee）。"
        "没有任何真实调用的工具（get_metric_definition、submit_semantic_change）只写源码说明，流程图里用虚线。</div>"
    ]
    s42["figure"]["title"] = "语义工具：两次追问 Run 里的真实调用"
    s42["figure"]["caption"] = (
        "实线框是有真实调用的工具，虚线框是没有调用过的工具。"
        "代码没有规定调用顺序：每一轮由模型在 ReAct 循环里看上一轮的工具结果，自己决定下一步调用哪个工具（<code>runtime/turn.py</code>）。引导来自 system 里的通用规则：“指标口径与资产维护规则”（<code>prompts/shared/policies.json</code> 的 semantics，写了何时以歧义原词调用 resolve_semantics、用户明确要求保存时才 save_draft），“已发布指标优先 query_metric，其他只读分析使用 database_query”（<code>prompts/shared/fragments/answer-work.md</code>），以及每个工具自己的说明。两次追问命中的场景要求“指标定义与口径解释”只写了“从已发布术语查到具体指标或实体”，没有点名工具。代码只强制一项数据依赖：query_metric 的 query_ref 必须是本 Run 内 resolve_semantics 签发的，否则返回 semantic_reference_expired（<code>semantic/service.py:117-127</code>）。"
    )
    s42["figure"]["flow"]["edges"] = [
        ("t1", "t2", dict(style="dash")),
        ("t2", "t3", dict(style="dash")),
        ("t3", "t4"),
        ("t4", "t5", dict(style="dash")),
        ("t5", "t6", dict(style="dash")),
    ]
    n = node(PAGES, "s4-2", "t1")
    n.update(
        box=["追问 Run 各调用 1 次", "目录里没有失败类指标"],
        ev=["real", "code"],
        status="real",
        compact=P("在本人可见、Run 固定清单内的资产里按词检索。两次追问 Run 各调用 1 次，都只返回了支付 GMV（命中理由“相关名称和定义”），说明目录里没有失败类指标。")
        + P("真实调用（1734fae1 消息 67）：") + PRE(pj(a67)),
    )
    cells_node(
        node(PAGES, "s4-2", "t2"),
        [
            ["输入（模型可见字段）", P("只有 " + C("asset_id") + "（必填）；版本由 Web 按 Run 固定清单确定（get_metric_definition/model_schema.py:3-13、runtime.ts:355-357）")],
            ["核心逻辑", P("读取候选指标的完整定义，不碰业务数据。")],
            ["本案例", P("三次 Run（5036e40e、e5070881、1734fae1）都没有调用。")],
        ],
        SRC(("源码", C("get_metric_definition/model_schema.py:3-13") + " @5e6c490")),
        ev=["code"],
        status="skip",
        box=["三次 Run 都没调用", "只读定义，不碰业务数据"],
        title="get_metric_definition · 读候选定义",
    )
    _, a5070_153 = call(R5070, 153)
    cells_node(
        node(PAGES, "s4-2", "t3"),
        [
            [
                "输入（e5070881 消息 153、176，模型实际提交）",
                PRE(pj(a5070_153)) + PRE(pj(a5070_176)) + P("模型可见字段只有 mention、metric_id、start、end（含当日）、group_by、filters；适配层把顶层 start/end 收进 parameters 并把 end 加 1 天（resolve_semantics/model_schema.py:3-33、__init__.py:35-44）。"),
            ],
            ["核心逻辑", UL("在 Run 固定清单与本人权限内解析称谓", "唯一可执行候选 → resolved，签发 query_ref；没有候选 → no_match；多个候选 → 选择卡", "七种返回见下方")],
            ["输出（消息 154、177，节选）", PRE(pj(body(R5070, 154))) + PRE(pj(body(R5070, 177), 900))],
        ],
        SRC(("实测", f"{DUMP5070} 消息 153–154、176–177"), ("源码", C("resolve_semantics/model_schema.py:3-33") + " · " + C("__init__.py:35-44") + " @5e6c490")),
        ev=["real", "code"],
        status="real",
        box=["失败支付笔数 → no_match", "支付 GMV 11-19 → resolved + query_ref"],
    )
    cells_node(
        node(PAGES, "s4-2", "t4"),
        [
            ["输入（e5070881 消息 190，模型实际提交）", PRE(pj(a5070_190)) + P("模型可见字段只有 query_ref、compare_to、drilldown_from；operation、comparison、parent_group 是适配层生成的内部字段（query_metric/model_schema.py:3-28、__init__.py:46-74）。")],
            [
                "核心逻辑",
                UL(
                    "只认服务端签发的 query_ref，按固定的执行绑定生成 SQL；回执带 binding_id、binding_hash、data_release 与水位",
                    "这次调用没有传 compare_to，回执只有 11-19 一天的合计；resolve 返回的 previous_equal_window 是前一天 11-18，不是上周同日",
                    "模型调用它的目的写在消息 190：拿一个 resultId 给存草稿用；之后的存草稿仍被拒（semantic_reference_expired）",
                    '<span class="ev ev-code">源码</span> 传 compare_to 时回执列名为 current_value、comparison_value、current_minus_comparison（execution.py:127-129），本次没有走到',
                ),
            ],
            ["输出（消息 191，节选）", PRE(pj(body(R5070, 191), 1100))],
        ],
        SRC(("实测", f"{DUMP5070} 消息 190–191；11-19 支付 GMV 4,233,945 分，与案例 Run 开放 SQL 的结果一致"), ("源码", C("query_metric/model_schema.py:3-28") + " · " + C("semantic/execution.py:127-129"))),
        ev=["real", "code"],
        status="real",
        box=["只传 query_ref，没做 compare", "trusted_sql · 11-19 合计 4,233,945 分"],
        title="query_metric · 按 query_ref 取 11-19 支付 GMV（未做 compare）",
    )
    _, a1734_84 = call(R1734, 84)
    cells_node(
        node(PAGES, "s4-2", "t5"),
        [
            ["输入（1734fae1 消息 84）", PRE(pj(a1734_84))],
            ["核心逻辑", UL("mode=save_draft 要用户确认（见阶段 5）；mode=suggest 只在回答下方给保存建议，不建草稿", "只有 suggest 模式由适配层补 domain=通用经营 和 reuse_reason（__init__.py:55-70）；save_draft 不补，所以消息 85 的 missing 里有 domain")],
            ["输出", P("见阶段 5 的两张确认卡与阶段 7 的草稿。e5070881 的 5 次 save_draft 都返回 semantic_reference_expired（上一轮结果过了 1 天保留期）。")],
        ],
        SRC(("实测", f"{PRIV1734} 消息 84–85、101–102；{DUMP5070}"), ("源码", C("discover_semantic_candidates/__init__.py:55-70"))),
        ev=["real", "code"],
        status="real",
        box=["save_draft：1734fae1 调 2 次、e5070881 调 5 次", "1734fae1 两张确认卡后存成草稿"],
        title="discover_semantic_candidates（save_draft）· 存草稿",
    )
    s42["sections"] = [
        dict(
            id="six",
            title="三次 Run 里各语义工具的调用次数",
            toc="调用次数",
            html=_call_table() + P("次数由各 Run 的模型步骤 tool_calls 统计，见各自的全链路实录。"),
        ),
    ] + [s for s in s42["sections"] if s["id"] in ("resolve", "refs5", "visibility", "selfcheck")]
    for s in s42["sections"]:
        if s["id"] in ("resolve", "refs5", "visibility"):
            s["html"] = '<p><span class="ev ev-code">源码</span> 本节按源码整理，不是某次 Run 的记录。</p>' + s["html"]
    fx(PAGES, "2. 为什么失败笔数走 database_query，金额走 query_metric？", "2. 案例 Run 两项都走了 database_query；如果金额改走 query_metric，会有什么不同？", keys=["s4-2"])

    # ============================================================ 10. 4.2.1：主卡片换成模型真实发起的检索
    s421 = PAGES["s4-2-1"]
    s421["subtitle"] = "两次追问 Run 里模型真实发起的检索；人工直调接口的结果单独放在后面"
    _, a5070_73 = call(R5070, 73, 1)
    s421["callouts"] = [
        '<div class="banner-note"><b>案例 Run 5036e40e 没有调用 search_semantics。</b>第一题四次 Run 共 30 个工具步骤，全部是 database_query。'
        "下面第一张卡是两次追问 Run 里模型真实发起的检索；页面下半部分的“人工直调接口”是 2026-12-06 用服务令牌直接调用 Web 接口的结果，"
        "请求体借用了案例 Run 的 run_id 来固定 pins，不是任何 Run 的步骤。</div>"
    ]
    real_card = dict(
        id="t1-real",
        num="4.2.1",
        title="模型真实发起的检索（两次追问 Run）",
        fam="search",
        ev=["real"],
        cells=[
            ["输入（模型提交）", P("e5070881 消息 73：") + PRE(pj(a5070_73)) + P("1734fae1 消息 67：") + PRE(pj(a67))],
            ["核心逻辑", P("工具层把 kind 改写成 kinds 并补默认 limit=12（search_semantics/__init__.py:33-37），Agent 发给 Web 的 args 还带 cursor=0（service.py:214-222）。")],
            ["输出（两次相同，节选自 1734fae1 消息 68）", PRE(pj(body(R1734, 68), 900))],
        ],
        foot=SRC(("实测", f"{DUMP5070} 消息 73–75；{PRIV1734} 消息 67–68")),
    )
    old = s421["nodes"][0]
    old["title"] = "人工直调接口：检索机制演示（不是 Run 步骤）"
    old["ev"] = ["api", "code"]
    s421["nodes"] = [real_card, old]
    fx(
        PAGES,
        "Agent 发给 Web 的真实请求体如下，<code>actor_user_id</code> 是销售部分析师：",
        "下面是 2026-12-06 人工用服务令牌直接调用 Web 接口的请求体（格式与 Agent 工具相同，但 Agent 实际还会带 limit=12、cursor=0；run_id 借用 5036e40e 只为固定 pins）：",
        keys=["s4-2-1"],
    )
    fx(PAGES, "得 3 分", "得 3 分（按源码复算，接口响应不含分数）", keys=["s4-2-1"])
    fx(PAGES, "检索只和它共用两个函数：rank()", "检索与 resolveMetric 共用 rank()；relatedMetrics() 是检索与首包 context 分支共用，resolveMetric 不调用它。原表述：rank()", keys=["s4-2-1"])

    # ============================================================ 11. 4.2.6 行号改回 5e6c490
    for old_, new_ in (
        ("journal.py:95", "journal.py:99"),
        ("journal.py:172", "journal.py:128-129"),
        ("composition.ts:194", "composition.ts:184"),
        ("intent.py:60</a> 与 <code>:98</code>", "intent.py:56</a> 与 <code>:94</code>"),
        ("model_step.py:456", "model_step.py:428"),
    ):
        fx(PAGES, old_, new_, keys=["s4-2-6"])
    PAGES["s4-2-6"]["callouts"].append(
        '<div class="callout"><p>本页行号按 5e6c490；源码链接打开的是工作区当前文件，行号可能偏移。</p></div>'
    )

    # ============================================================ 12. 总图：同步阶段 5、7 卡片；重写“实测路径”一节
    for n in PAGES["index"]["nodes"]:
        if n["id"] in ("s5", "s7"):
            sm = PAGES[n["id"]]["summary"]
            for k in ("input", "logic", "output", "foot"):
                n[k] = sm[k]
    facts = next(x for x in PAGES["index"]["sections"] if x["id"] == "facts")
    facts["html"] = (
        P(
            "本地对第一题一共跑了四次，本案例用的是第四次（main 代码，Run 5036e40e）。四次里模型都只调用了 database_query；"
            "Run 2、Run 4 交付了正确答案，Run 1、Run 3 停在“终止待核对”。题目要的“失败最多的那天”在目录里没有指标，只能查明细，"
            "模型在同一批明细 SQL 里一并算出了成功金额。“成功支付的销售额 → 支付 GMV”发生在阶段 3：服务端用整句原题解析出唯一可见的支付 GMV，"
            "写进首包（消息 15）；模型没有调用任何语义工具。"
        )
        + TABLE(
            ["阶段", "第一问 Run 5036e40e", "追问 Run 1734fae1 / e5070881"],
            [
                ["1–3", "实测；阶段 2 有一次分类调用", "实测；分类为 data_semantics / SC-21（指标解释）"],
                ["4", "database_query 8 次，语义工具 0 次", "search 1 次、discover 2 次、review 1 次（1734fae1）；resolve 2 次、query_metric 1 次、discover 5 次（e5070881）"],
                ["5", "未触发", "1734fae1：两张确认卡，均批准；e5070881：存草稿被拒，没出卡"],
                ["6", "final_answer 两次 + 最终回答", "两次都以部分完成交付"],
                ["7", "未触发", "1734fae1：草稿已建，校验缺负责人、时区；没有送审工具"],
            ],
        )
        + P(
            "补跑经过：2026-12-06 先在当前代码（baa5fbf）上补跑，两次都被上游缺陷挡住（Run f22689c1、6fdc7865，"
            f"verify_open 里对含 dict 字段的 DatabaseResult 做集合判断抛 TypeError，6c079e2 引入，证据 {ev_link('runs-2026-12-06-current-code.json')}）。"
            "本地修复（未提交）后补出了三次真实运行：e5070881、1a8851ca（重跑第一题，答案与 5036e40e 一致）、1734fae1，"
            f"证据 {AFTER} 与各 Run 的导出文件。逐步过程见页首的三个实录页。"
        )
    )

    # ============================================================ 13. 阶段 2：2.8 换成真实路由；记忆相关行按 5e6c490 改写
    n = node(PAGES, "s2", "s2-8")
    r1734 = _route("1734fae1")
    r5070 = _route("e5070881")
    n.update(
        ev=["real", "code"],
        status="real",
        box=["追问新建 Run，重新识别", "两次都判为 SC-21 指标解释"],
        compact=P(
            "追问会在同一会话新建一个 Run，从阶段 1 重新开始，并重新识别。真实结果："
            f"e5070881 判为 {r5070}；1734fae1 判为 {r1734}。"
            "两次分类都要求开启 discover_semantic_candidates 与 review_semantic_change。多轮里意图怎么变化，见下方专题 05。"
        )
        + P(f"来源：{DUMP5070}、{DUMP1734} 的 routing_host 与 classifier 步骤；f22689c1 在修复前失败，见阶段 5“追问的三次真实运行”。"),
    )
    fx(
        PAGES,
        "<tr><td>data_analysis 时主动检索记忆（开启记忆时）</td><td>context_runtime/model_step.py</td><td>本 Run 未开启记忆</td></tr>",
        "<tr><td>data_analysis 时主动检索记忆（开启记忆时）</td><td>context_runtime/model_step.py</td><td>5e6c490 没有这段代码（当前代码 baa5fbf 才有）</td></tr>",
        keys=["s2"],
    )
    fx(PAGES, "记入 RunRoute，影响工具与记忆检索", "记入 RunRoute，影响工具开启（记忆检索是 5e6c490 之后才加的）", keys=["s2"])
    fx(PAGES, "⑦ 支付 GMV 绑定走试算 → 提交 → 业务评审 → 数据评审 → 发布；", "⑦ 支付 GMV 绑定走试算 → 提交 → 业务评审 → 数据评审 → 发布（过程未导出证据）；", keys=["s4-2"])

    # ============================================================ 14. 第二轮审计（2026-12-06 晚）
    # M5：2.8 已是实测
    fx(PAGES, "2.8 是追问那一轮的识别，属于示意。", "2.8 是两次追问 Run（e5070881、1734fae1）的真实识别结果。", keys=["s2"])
    # M6：决定是怎样提交的
    dec = ev_link("decisions-1734fae1.json")
    how = f"经 Web BFF 决策接口以 teaching.analyst 身份提交（与 Chat 前端同一接口，由修复会话用脚本提交，不是界面点击；请求体见 {dec}）"
    fx(PAGES, "第一问没有触发；追问 Run 1734fae1 弹出两张确认卡，用户都批准了", "第一问没有触发；追问 Run 1734fae1 弹出两张确认卡，两次都批准", keys=["s5"])
    fx(PAGES, "用户批准后保存了指标草稿", "两次决定" + how + "，批准后保存了指标草稿")
    node(PAGES, "s5", "s5-3")["cells"][1] = [
        "核心逻辑",
        P("决定经 POST /v1/analysis/runs/{run_id}/decisions 提交，带 waitId、proposalId、proposalDigest、expectedVersion，防止对过期卡片做决定。")
        + P("本案例的两次决定" + how + "。"),
    ]
    # L12：卡片 1 选的是哪份结果
    fx(
        PAGES,
        "之后的工具结果（消息 85）和模型调用 3 用的都是 resultRef 87d71ce1…，即按天统计失败笔数的那次查询（source_calculation：failed_cnt，按 biz_day）；决定内容本身没有导出",
        "approve，choiceId=87d71ce1…，即按天统计失败笔数的那次查询（模型在调用 2 里已经预选它；semantic_metric_offer 在 02:03:51.73 新增 selection 记录）",
        keys=["s5"],
    )
    fx(
        PAGES,
        f"卡片 2：{w2['decided'][11:19]} 批准，确认保存为指标草稿",
        f"卡片 2：{w2['decided'][11:19]} 批准，带 draftEdits {{\"domain\": \"sales\"}}，确认保存为指标草稿（02:05 UTC 还有一次不带编辑的提交，库里没有对应的决定记录，未被接受）",
        keys=["s5"],
    )
    # M9：总图次数与 query_metric 说法
    fx(
        PAGES,
        "本地对第一题一共跑了四次，本案例用的是第四次（main 代码，Run 5036e40e）。四次里模型都只调用了 database_query；",
        "2026-12-05（UTC）对第一题跑了四次，本案例用的是第四次（main 代码，Run 5036e40e）；之后又重跑两次（6fdc7865 因上游缺陷失败，1a8851ca 完成、答案一致、同样全程 database_query）。12-05 的四次里模型都只调用了 database_query；",
        keys=["index"],
    )
    fx(
        PAGES,
        "本地这次没能复现 <code>query_metric</code> 那一支。",
        "第一题的各次运行都没有走 <code>query_metric</code>；唯一一次 <code>query_metric</code> 出现在追问 Run e5070881 里，用途是给存草稿找结果引用。",
        keys=["index"],
    )
    # L8：汇总表阶段 4 写全 e5070881
    fx(
        PAGES,
        "resolve 2 次、query_metric 1 次、discover 5 次（e5070881）",
        "search 1 次、resolve 2 次、query_metric 1 次、discover 5 次、database_query 3 次（e5070881）",
        keys=["index"],
    )
    # L2：为什么本 Run 刚查的结果也被拒
    fx(
        PAGES,
        "5 次存草稿都返回 semantic_reference_expired（上一轮结果过了 1 天保留期），没出确认卡，部分完成",
        "5 次存草稿都返回 semantic_reference_expired，没出确认卡，部分完成。依据源码：存草稿只认会话里此前已完成 Run 的未过期 open 结果（service.py:159、708-724），上一轮结果已过 1 天保留期，本 Run 刚查的结果按设计也不算",
        keys=["s5"],
    )
    # L3：识别结果被谁用表
    fx(PAGES, "<td>runtime/service.py</td><td>未以明文落库</td>", "<td>runtime/service.py</td><td><code>[]</code>（分类步骤输出，见全链路实录）</td>", keys=["s2"])
    fx(PAGES, "<td>经营与渠道 趋势与达成对比</td>", "<td>经营与渠道 趋势与达成对比（Web context 分支目前只取 question，不使用 scene_hint，runtime.ts:238-244）</td>", keys=["s2"])
    # L4：发布代次已用 Web 库证实
    rel = ev_link("web-semantic-release-pins.json")
    n = node(PAGES, "s7", "s7-6")
    n["compact"] = P(
        "发布后新 Run 在阶段 1 钉住新清单，正在跑的 Run 不受影响（governance.ts:212 lockHead、:296 release）。"
        f"实测：案例 Run 钉住的两个清单在 Web 库里分别是平台第 1 代（2 个资产）和远山零售第 3 代（63 个资产），第 3 代发布于 2026-12-05 02:16:04 UTC（{rel}）；发布前的评审过程没有导出证据。"
    )
    n["ev"] = ["real", "code"]
    PAGES["s7"]["summary"]["foot"] = PAGES["s7"]["summary"]["foot"].replace(
        "12-05 支付 GMV 绑定的发布过程（试算 → 评审 → 发布）没有导出证据",
        f"12-05 支付 GMV 绑定的评审过程（试算 → 评审）没有导出证据；发布结果见 {rel}",
    )
    # L5：4.2.1 人工直调部分的未导出数字
    for q in ("Web 库全部 121 个语义资产里有 18 个指标", "分析师可见的 21 项里同样没有", "不限类型时共返回 7 项"):
        fx(PAGES, q, q + "（未导出证据，未核实）", keys=["s4-2-1"])
    # L6、L7：修复已提交；日期口径
    fx(PAGES, "baa5fbf + 修复", "baa5fbf + 修复（现为 d6b45ee）", keys=["s5"])
    fx(PAGES, "本地修复（未提交）后补出了三次真实运行", "本地修复（运行时未提交，现已提交为 d6b45ee）后补出了三次真实运行（库里时间为 2026-12-07 UTC，本地为 12-06）", keys=["index"])
    # L9、L10、L14
    fx(
        PAGES,
        "首包状态取自 Run 5036e40e（<a href=\"{EV}trace-2026-12-05-q1.json\">trace-2026-12-05-q1.json</a>），首包条目与 Run 74fab024 相同",
        "首包原件见 run-5036e40e-private-all.json 的消息 15",
    )
    fx(PAGES, "Run 记录里只有 mention 和 status", "Run 记录里没有 rank 分数")
    fx(
        PAGES,
        "当前账号授权（分析师：semantics.read / query / draft，没有 semantic_govern）",
        "当前账号授权（分析师：semantics.read / query / draft，没有 semantic_govern；能力集合取自 12-06 人工直调 manifest 的 capabilities，见 search-2026-12-06-q1.json，本 Run 的工具绑定里也没有 submit_semantic_change）",
    )
    # L11：自查第 6 题
    fx(
        PAGES,
        "想让它走正式取数，可以在场景 SOP 里写明“有可执行正式指标时，金额类结论使用 query_metric”，或者在问题里点名口径。",
        "想让它走正式取数，可以在场景 SOP 里写明“有可执行正式指标时，金额类结论使用 query_metric”，或者在问题里点名口径。"
        "注意：案例 Run 5036e40e 的 system（消息 13）里已经有“已发布指标优先 query_metric”一类规则，模型仍然写了 SQL，只加提示词不一定能改变选择；"
        "第 2 代提示词里有没有这句话没有证据。",
        keys=["s4-2"],
    )

    # ============================================================ 16. 阶段 3 → 阶段 4 的衔接（用户审总图时指出两段割裂）
    import bridge
    import stage3

    bf = bridge.facts()
    m = bf["metric"]
    s3 = PAGES["s3"]["summary"]
    s3["output"] = UL(
        f"消息 13 · system（{len(msg('5036e40e', 13)['content']):,} 字），其中“数据库查询规则”：" + escape(bf["db_rules"][1]),
        f"消息 15 · 语义首包：支付 GMV 已解析且可执行，带公式 {escape(m['formula'])}、归期 {escape(m['event_time'])}、时区 {escape(m['timezone'])}；另附 16 个可见术语",
        "消息 14 · 组织信息；消息 16 · 原题",
        f"工具声明 {stage3.tool_assembly()['exposed_count']} 个（本 Run 绑定 {len(meta('5036e40e')['tool_bindings'])} 个，装配时 5 个没有放出，见 3.3）；database_query 只收一个参数 sql（单条只读 SELECT）",
        "以上原样成为阶段 4 第 1 次模型调用的输入，见下方“从上下文到 SQL”",
    ) + P("首次业务调用 03:08:13，输入 8,268 tokens（缓存命中 896）")
    s4 = PAGES["s4"]["summary"]
    s4["input"] = UL(
        "阶段 3 的输出原样作为第 1 次调用的输入：消息 13–16 与工具声明",
        "直接影响 SQL 的三样：数据库查询规则（先查 information_schema）、首包里支付 GMV 的公式 / 归期 / 时区、database_query 只收 sql",
        "原话要两件事：失败最多的那天（目录里没有失败类指标），当天与上周同日的成功金额",
    )
    s4["logic"] = UL(
        "每轮：模型返回工具调用 → Dispatcher 校验并执行 → 结果回填为 tool 消息，记一条上下文历史 → 再调模型",
        "第 1 轮按数据库查询规则先列出表；第 2 轮看 payment 与 order_unit_event 的字段；第 3 轮看状态分布，确认只有 SUCCEEDED / FAILED",
        "第 4 轮按天统计失败笔数；第 5 轮查两天的成功金额（附带说明里上周同日先说 11-10，后改为 11-12）",
        "金额写成 sum(amount_cent)、按 attempted_at 上海时区分天，与首包定义一致（模型第 1 轮思考引用了定义；“照着写”属推断）；没有调用语义工具",
    )
    PAGES["index"]["sections"].insert(
        0, dict(id="bridge", title="从上下文到 SQL：阶段 3 交给模型什么，阶段 4 怎么用上", toc="上下文→SQL", html=bridge.section_html())
    )

    # ============================================================ 17. 阶段 3 页：3.1 / 3.2 / 3.4 展开原文（用户审阶段 3 时提出），3.3 改成实际声明
    ta = stage3.tool_assembly()
    nb = len(meta("5036e40e")["tool_bindings"])
    fx(PAGES, "tools：工具池 20 个", f"tools：声明 {ta['exposed_count']} 个（绑定 {nb} 个）", keys=["index"])
    fx(PAGES, "阶段 2 的场景 SC-02 与回答提示词", "阶段 2 的结果：任务 business_qa、场景 SC-02")
    frames = ev_link("run-5036e40e-frames.json")
    c, f = stage3.s3_1_cells()
    cells_node(node(PAGES, "s3", "s3-1"), c, f, box=[f"13 段，共 {len(msg('5036e40e', 13)['content']):,} 字", "PromptOps 第 3 代 10 个片段 + SOP + 技能目录 + 运行环境"])
    c, f = stage3.s3_2_cells()
    cells_node(node(PAGES, "s3", "s3-2"), c, f, box=["Web 按整句匹配名称 + 附全部可见术语", "原话只命中“销售额”→支付 GMV；另附 16 个默认术语"])
    n = node(PAGES, "s3", "s3-3")
    n["cells"][2] = [f"输出（第一次业务调用：声明 {ta['exposed_count']} 个，未放出 5 个）", stage3.s3_3_output()]
    n["foot"] = SRC(
        ("实测", f"绑定取自 {C('agent_tool_binding')}（{ev_link('run-5036e40e-meta.json')}）；声明与未放出原因取自步骤 3 请求帧的装配回执 toolAssembly（{frames}）"),
        ("源码", C("tools/assembler.py") + " assemble_step、_matches_user_selected、_matches_scene_routed · " + C("context_runtime/tool_assembly.py:135") + f" assemble @{stage3.CODE}"),
    )
    n["box"] = [f"绑定 {nb} 个，声明 {ta['exposed_count']} 个", "常驻 13 + 场景 2；5 个未放出"]
    c, f = stage3.s3_4_cells()
    cells_node(node(PAGES, "s3", "s3-4"), c, f, box=["03:08:13 · deepseek-v4-pro · 4.3 秒", "返回 1 个 database_query：先列出所有表"])
    for nid in ("s3-1", "s3-2", "s3-3", "s3-4"):
        node(PAGES, "s3", nid)["wide"] = True
    PAGES["s3"]["sections"] = [
        dict(id="appx-system", title="附录 A · 3.1 system 消息全文（按来源分段）", toc="附录 A system", html=stage3.appendix_system()),
        dict(id="appx-pack", title="附录 B · 3.2 语义首包全文", toc="附录 B 首包", html=stage3.appendix_pack()),
        dict(id="calls", title="附录 C · 3.4 之后每次模型调用的输入与缓存", toc="附录 C 各轮", html=stage3.appendix_calls()),
    ]

    # ============================================================ 15. 第三轮复核（全局层）
    rel = ev_link("web-semantic-release-pins.json")
    fx(PAGES, "65 个资产版本", f"65 个资产版本（Web 库查实：平台第 1 代 2 个 + 远山零售第 3 代 63 个，{rel}）", keys=["index"])
    for n in PAGES["index"]["nodes"]:
        if n["id"] in ("s3", "s4", "s5", "s7"):
            sm = PAGES[n["id"]]["summary"]
            for k in ("input", "logic", "output", "foot"):
                n[k] = sm[k]

    return PAGES


def _route(id8):
    d = json.loads((EVID / f"run-{id8}-dump.json").read_text(encoding="utf-8"))
    r = next(x for x in d["steps"] if x["kind"] == "routing_host")["output"]["result"]
    return f"{r['intent']['category_id']} / {r['intent']['scene_id']}（{r['features']['task_type']}），deliverable {r['deliverable']}"


def _call_table():
    import realchain

    runs = [("5036e40e", "案例 Run（第一问）"), ("e5070881", "追问 · 原会话"), ("1734fae1", "追问 · 会话 12925aaf")]
    stats = {r: realchain.build(r)[1] for r, _ in runs}
    tools = ["search_semantics", "get_metric_definition", "resolve_semantics", "query_metric", "discover_semantic_candidates", "review_semantic_change", "submit_semantic_change", "database_query"]
    rows = []
    for t in tools:
        row = [C(t)]
        for r, _ in runs:
            bound = any(b["alias"] == t for b in stats[r]["bindings"])
            n = stats[r]["calls"].get(t, 0)
            row.append(f"{n}" if bound else "未绑定")
        rows.append(row)
    return TABLE(["工具"] + [f"{lab}<br><small>{r}</small>" for r, lab in runs], rows)

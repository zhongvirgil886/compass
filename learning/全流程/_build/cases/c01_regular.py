"""案例 01 · 常规案例 · 支付失败峰值日对比（题目出处：课程课堂演示题，只作来源记录）。

真实 Run：5036e40e-f694-4d43-a63e-60695e9edab2（2026-12-05 03:08 UTC，main 合入老师上游到第 30 课，PromptOps 第 3 代）。
证据：evidence/run-5036e40e-dump.json（解密转储）、evidence/trace-2026-12-05-q1.json（四次运行摘要）、
evidence/search-2026-12-06-q1.json（人工直调检索接口）。追问的真实运行见 Run 1734fae1、e5070881（2026-12-07 UTC 导出），
审计修正与实录页在文件末尾接入（_build/c01_audit.py、_build/realchain.py）。

第 1 步搭好各阶段的全局卡片与子环节清单；第 2 步（文件末尾）把第 22 课旧笔记的节点内容迁入，并补上 4.2 及其下层页面。
"""

from helpers import C, OL, P, PRE, SRC, TABLE, UL

RUN = "5036e40e"
DUMP = '<a href="{EV}run-5036e40e-dump.json">run-5036e40e-dump.json</a>'
TRACE = '<a href="{EV}trace-2026-12-05-q1.json">trace-2026-12-05-q1.json</a>'
SEARCH = '<a href="{EV}search-2026-12-06-q1.json">search-2026-12-06-q1.json</a>'
OLD03 = '<a href="{NOTE22}03-语义工具串联案例.html">03 语义工具串联案例</a>'
OLD06I = '<a href="{NOTE22}06-意图识别与分流全流程.html">06 意图识别与分流全流程</a>'
QUESTION = "帮我翻一下 2025 年 11 月 17 号那周的支付记录，找出失败最多的那天，再看看当天成功支付的销售额比上周同一天多了还是少了，差多少钱？"
LATER = "详细内容第 2 步迁入"
NEWRUNS = '<a href="{EV}runs-2026-12-06-current-code.json">runs-2026-12-06-current-code.json</a>'


def R(lesson, doc, anchor, title, why, status="按标题定位"):
    """原文出处：课次、文档文件名（不含 .html）、锚点、章节标题、为什么读。"""
    return dict(lesson=lesson, doc=doc, anchor=anchor, title=title, why=why, status=status)


# ------------------------------------------------------------------ 各阶段在本案例里的全局卡片（L0 与 L1 共用）

STAGE = {}

STAGE["s1"] = dict(
    refs=[
        R("15", "technical-design", "section-3", "从 Run 入口到通用执行循环", "Run 受理后怎样进入执行循环"),
        R("19", "technical-design", "section-2", "当前持久化对象", "为什么受理要一次写齐会话、Run、消息与发件箱"),
        R("20", "technical-design", "section-14", "Agent 内消费循环", "worker 怎样领取任务、怎样按并发上限排队"),
        R("21", "promptops-design", "prompt-reader-contract", "按代次精确读取", "固定提示词代次的读取约定"),
    ],

    input=P("POST " + C("/v1/analysis/runs"))
    + PRE(
        '{\n  "question": "帮我翻一下 2025 年 11 月 17 号那周…",\n  "requestId": "abe9ac58-8162-…",\n'
        '  "selection": {"mode": "fixed",\n    "provider_id": "7679014b-…"},   // deepseek-v4-pro\n'
        '  "sessionId": null\n}'
    )
    + P("可信身份：销售部分析师 …003，租户 …010（远山零售），工作区 …020（经营总部）"),
    logic=OL(
        "准入：按 requestId 查幂等记录，检查队列积压上限",
        "没有 sessionId，新建会话",
        "运行快照：身份、时区、预算（1000 万 tokens）、时限（默认 600 秒）",
        "钉住 PromptOps 提示词第 3 代",
        "钉住语义发布清单：平台第 1 代 + 远山零售第 3 代，共 65 个资产版本",
        "一个事务写会话、Run、2 条消息、队列任务、发件箱、命令记录",
        "worker 按并发上限领取，Run 变为 running",
    ),
    output=PRE(
        '{\n  "runId": "5036e40e-f694-…",\n  "sessionId": "30c89c06-9d0a-…",\n'
        '  "streamUrl": "/v1/analysis/runs/5036e40e-…/events"\n}'
    )
    + UL(
        "config_snapshot 8 个顶层键，其中 " + C("registry.pins") + " 有 2 个发布 ID",
        "03:08:09.062 建会话 → 09.088 事务提交（26 ms）→ 09.423 running（提交后 335 ms 被领取）",
    ),
    foot=SRC(
        ("实测", f"Run {RUN} 的库中记录，见 {OLD03} 节点 00"),
        ("源码", C("runtime/store.py:359") + " submit · " + C("runtime/run_scheduler.py:122") + " require_capacity / " + C(":245") + " claim · " + C("context_runtime/pipeline.py:47") + " pin · " + C("semantic/client.py:38") + " pin_manifest"),
    ),
)

STAGE["s2"] = dict(
    refs=[
        R("12", "intent-taxonomy", "section-9", "4.2 Flash 分类 Prompt", "分类器实际读到的提示词"),
        R("12", "technical-design", "section-5", "2.1 两级分类与一次兜底", "JEV 与 Flash 的分工和回退"),
        R("12", "technical-design", "section-7", "2.3 选模顺序", "fixed / 难度 / 闲聊的选模规则"),
    ],

    input=UL(
        "原话（首轮，没有历史对话）",
        "受理时刻 2026-12-05T11:08:09+08:00（星期六）",
        "第 3 代提示词里的 40 个场景目录",
        "6 个待判定的可选工具",
    ),
    logic=OL(
        "生成本轮运行环境：当地时间与星期",
        "列出需要判定的可选工具",
        "JEV 决策分类：本地没有 decision 模型，回退",
        "Flash 结构化分类：一次模型调用，输出被 enum 限定",
        "场景查表：类别、难度、回答模式由代码给出",
        "交付形式后处理与选模（用户指定了模型）",
        "把 SC-02 的 SOP 交给装配阶段",
    ),
    output=PRE(
        '{\n  "scene_id": "SC-02",          // 趋势与达成对比\n  "deliverable": "business_qa",\n'
        '  "difficulty": "L1", "response_mode": "answer",\n  "model": "deepseek-v4-pro",\n'
        '  "reason": "user_fixed_main_model",\n  "classifier_source": "flash",\n'
        '  "fallback_reason": "jev_unavailable"\n}'
    )
    + P("09.587 开始，12.830 结束，约 3.2 秒；分类调用输入 2,896 tokens，输出 30 tokens"),
    foot=SRC(
        ("实测", f"步骤 {C('root/routing')}、{C('root/routing/intent_flash')}，{DUMP}"),
        ("源码", C("routing/service.py:166") + " select_route · " + C("routing/intent.py:94") + " flash_input · " + C("context_runtime/classifier.py:19") + " call_classifier"),
    ),
)

STAGE["s3"] = dict(
    refs=[
        R("22", "technical-design", "section-3", "上下文装配与动态检索", "语义首包里放什么、整句解析怎么做"),
        R("27", "technical-design", "section-1", "总体方案：三通道确定性工具组装架构", "tools 通道的三通道装配"),
        R("21", "technical-design", "", "Context Runtime 技术方案（无章节锚点）", "system 通道各段从哪里来"),
    ],

    input=UL(
        "快照：PromptOps 第 3 代、语义清单 pins",
        "阶段 2 的场景 SC-02 与回答提示词",
        "当前身份与权限",
    ),
    logic=UL(
        "<b>system</b>：基础角色、指标口径规则、业务处理、SC-02 场景要求、本轮运行环境等 10 段，共 4,624 字",
        "<b>user</b>：Web 把整句原题当作 mention 调 resolveMetric：只命中术语“销售额”，它指向确认收入、净 GMV、支付 GMV 3 个指标，按本人可见范围裁剪后只剩支付 GMV；再带上相关实体 / 指标（≤8 项）和全部可见术语",
        "<b>tools</b>：当前授权 ∩ 任务阶段 ∩ 已注册可用",
    ),
    output=PRE(
        '"authorized_resolution": {\n  "status": "resolved",\n  "metric": {"code": "sales.paid_gmv",\n'
        '             "name": "支付 GMV",\n             "executable": true}}\n'
        "+ 16 个可见术语"
    )
    + UL(
        "本 Run 注册工具池 20 个（含 database_query 与 7 个语义工具，不含 submit_semantic_change）",
        "首次业务调用 03:08:13，输入 8,268 tokens（缓存命中 896）",
    ),
    foot=SRC(
        ("实测", f"首包状态取自 Run {RUN}（{TRACE}），首包条目与 Run 74fab024 相同；工具池取自 {C('agent_tool_binding')}；用量取自 {DUMP} 步骤 3"),
        ("源码", C("context_runtime/pipeline.py") + " · " + C("context_runtime/tool_assembly.py:135") + " assemble · " + C("web/…/semantic/runtime.ts:237-250") + " context 分支（整句 resolveMetric，未解析出 mention 时才走 relatedMetrics）· " + C("web/db/main/seeds/retail-v1/terms.json") + " term.sales_amount.targets"),
    ),
)

STAGE["s4"] = dict(
    refs=[
        R("15", "technical-design", "section-1", "2. Agent Runtime 类型设计", "模型–工具循环的骨架"),
        R("18", "technical-design", "section-3", "调用与失败", "Dispatcher 怎样执行与分类失败"),
        R("22", "technical-design", "section-5", "工具体系与查询模式", "开放查询与正式取数两条分支"),
    ],

    input=UL(
        "首次请求：system + 语义首包 + 工具声明",
        "原话里的两件事：失败最多的那天（目录里没有失败类指标）、当天成功支付的销售额（有已发布的支付 GMV）",
    ),
    logic=UL(
        "每轮：模型返回工具调用 → Dispatcher 校验并执行 → 结果回填为 tool 消息，记一条上下文历史 → 再调模型",
        "本次 5 轮查询：看有哪些表 → 看两张表字段 → 看状态分布 → 按天数失败 → 查两天成功金额",
        "模型读到首包里支付 GMV 的公式和归期，照着写进明细 SQL，没有调用语义工具",
    ),
    output=PRE(
        "失败笔数  11-19: 10  11-18: 8  11-17: 7 …\n成功金额  11-19: 4,233,945 分\n          11-12: 3,140,235 分"
    )
    + UL(
        "database_query 8 次，全部为开放 SQL（open_sql）",
        "语义工具调用 0 次；完整走法见 4.2",
    ),
    foot=SRC(
        ("实测", f"步骤 3–19（模型 5 次、工具 8 次、上下文历史 5 次），{DUMP}"),
        ("源码", C("runtime/turn.py:39") + " RuntimeTurn · " + C("harness/executor.py:49") + " AgentLoop · " + C("tools/dispatcher.py:147") + " ToolDispatcher"),
    ),
)

STAGE["s5"] = dict(
    refs=[
        R("19", "hitl-design", "", "HITL 设计（无章节锚点）", "持久等待与恢复的设计"),
        R("22", "technical-design", "section-7", "消歧与原任务恢复", "选择卡如何暂停并恢复原 Run"),
    ],

    input=UL(
        "第一轮：没有需要确认的工具调用",
        "追问（示意）：discover_semantic_candidates(requested) 建草稿、submit_semantic_change 送审",
    ),
    logic=OL(
        "工具执行前调用 prepare_approval，判定要不要用户确认",
        "需要时写入持久等待，Run 进入 waiting，前端出现卡片",
        "用户在卡片上提交决定",
        "Run 从同一步恢复，取回决定继续执行",
    ),
    output=UL(
        "第一轮：agent_wait 0 条，未触发",
        "12-06 实测：在当前代码上续接原会话追问，Run f22689c1 在路由前加载历史时失败（464 ms），没有走到确认卡",
        "追问（示意）：草稿预览卡 semantic_draft、送审确认卡 semantic_submit 各一次",
    ),
    foot=SRC(
        ("实测", f"Run {RUN} 的 {C('agent_wait')} 为 0 条"),
        ("源码", C("semantic/tool.py:142") + " prepare · " + C(":148") + " proposal_for · " + C("runtime/hitl.py:52") + " HumanDecisions"),
        ("示意", f"追问路径，见 {OLD03} 节点 09–11"),
    ),
)

STAGE["s6"] = dict(
    refs=[
        R("16", "technical-design", "section-3", "工具、计划与最终回答", "final_answer 的作用"),
        R("16", "technical-design", "section-4", "请求、预算与停止", "交付前的预算与停止条件"),
    ],

    input=UL("5 轮查询的结果", "PromptOps 第 3 代：答题协议 3、完成复核 1"),
    logic=OL(
        "模型调用 final_answer（mode=evidence，completion=complete）",
        "首次通过时追加 answer/review.md，模型逐项对照原问题核对",
        "再次调用 final_answer，进入流式回答",
        "生成最终回答，结论绑定查询证据",
    ),
    output=PRE(
        "1. 失败最多的一天是 11-19（周三），10 笔 ^[3]\n2. 当天成功支付销售额 42,339.45 元 ^[5]\n"
        "3. 上周同日 11-12 为 31,402.35 元 ^[8]\n4. 多了 10,937.10 元，约 +34.8%"
    )
    + P("03:10:58.435 completed，有效执行 167.7 秒"),
    foot=SRC(
        ("实测", f"步骤 21–25，{DUMP}"),
        ("源码", C("runtime/stream_answer_turn.py:281-295") + " final_answer 与完成复核（" + C(":57") + " 读 completionReview）"),
    ),
)

STAGE["s7"] = dict(
    refs=[
        R("22", "technical-design", "section-8", "自然语言创建与修订指标", "Chat 沉淀草稿与修订"),
        R("22", "technical-design", "section-21", "发现、校验与送审", "三个治理工具的契约"),
    ],

    input=UL(
        "前提（实测）：支付 GMV 的执行绑定已发布",
        "追问（示意）：“以后周会还要看失败支付笔数，帮我存成指标，然后送审。”",
    ),
    logic=UL(
        "定义保存后在所选范围内生效；执行绑定另走 试算 → 业务评审 → 数据审批 → 发布",
        "发布在分区指针锁内追加新一代清单；正在跑的 Run 不受影响",
        "Chat 里的草稿、校验、送审最终也汇入这条流程，审批避开创建者和提交者",
    ),
    output=UL(
        "实测：支付 GMV 绑定发布到远山零售分区第 3 代，于是阶段 3 首包显示“可执行”",
        "示意：每日失败支付笔数 进入业务评审",
        "新一代清单在下一个 Run 的阶段 1 被钉住",
    ),
    foot=SRC(
        ("实测", "2026-12-05 本地环境准备：绑定试算 matched → 提交 → 业务评审 → 数据评审 → 发布"),
        ("源码", C("web/…/semantic/governance.ts:163") + " review · " + C(":212") + " lockHead · " + C(":296") + " release"),
        ("示意", "追问里的草稿与送审"),
    ),
)


def sub(id_, num, title, box, ev, summary, fam, pos, status=None, src=None):
    """子环节节点：流程图里一格 + 下方一张精简卡片。"""
    return dict(
        id=id_,
        num=num,
        title=title,
        box=box,
        ev=ev,
        fam=fam,
        pos=pos,
        status=status or ("skip" if "skip" in ev else "demo" if "demo" in ev else "code" if ev == ["code"] else "real"),
        compact=P(summary) + (P(src) if src else ""),
        later=LATER,
    )


def stage_node(key, num, title, fam, pos, box, ev, status, tag=None):
    return dict(
        id=key,
        num=num,
        title=title,
        fam=fam,
        tag=tag,
        pos=pos,
        box=box,
        ev=ev,
        status=status,
        child=key,
        enter=f"进入阶段 {num}",
        **STAGE[key],
    )


def summary_node(key, num, title, fam, ev, tag=None):
    return dict(id="summary-" + key, num=num, title=f"本案例的{title}：全局输入、核心逻辑、输出", fam=fam, ev=ev, tag=tag, **STAGE[key])


# ------------------------------------------------------------------ L0 总图

L0_NODES = [
    stage_node("s1", "1", "受理与调度", "prep", (0, 0), ["一个事务写 6 张表", "钉住提示词第 3 代与 2 个语义发布", "提交 335 ms 后 worker 领取"], ["real", "code"], "real", "系统准备"),
    stage_node("s2", "2", "意图识别与路由", "prep", (0, 1), ["Flash 一次分类 3.2 s", "SC-02 趋势与达成对比", "business_qa · deepseek-v4-pro"], ["real", "code"], "real", "系统准备"),
    stage_node("s3", "3", "上下文装配", "prep", (0, 2), ["system：规则与 SOP 4,624 字", "user：首包已解析到支付 GMV", "tools：工具池 20 个"], ["real", "code"], "real", "系统准备"),
    stage_node("s4", "4", "模型–工具循环", "loop", (0, 3), ["5 轮查询，database_query 8 次", "语义工具 0 次，完整走法见 4.2", "11-19 失败 10 笔"], ["real", "code"], "real", "模型参与"),
    stage_node("s6", "6", "交付与校验", "deliver", (0, 4), ["final_answer 两次，中间逐项复核", "多了 10,937.10 元", "03:10:58 completed"], ["real", "code"], "real", "模型参与"),
    stage_node("s5", "5", "人工确认与持久等待", "wait", (1, 3), ["第一轮未触发", "追问：草稿卡、送审卡（示意）"], ["skip", "code", "demo"], "skip", "等待用户"),
    stage_node("s7", "7", "治理与沉淀", "gov", (1, 4), ["Run 之外，由 Web 负责", "支付 GMV 绑定已发布", "追问：建草稿并送审（示意）"], ["real", "code", "demo"], "demo", "Run 之外"),
]

PAGES = {}

PAGES["index"] = dict(
    file="index.html",
    parent=None,
    crumb="总图",
    level="L0 总图",
    eyebrow="CASE 01 · 常规案例 · 支付失败峰值日对比",
    title="一句话问到一个对比结论，中间经过 7 个阶段",
    subtitle="受理 → 识别 → 装配 → 工具循环 → 交付，外加 Run 之外的口径治理",
    lead=(
        "销售部分析师问：“" + QUESTION + "”"
        "系统用一个 Run 回答了它：前三个阶段全是确定性代码，模型从第 4 阶段才开始自主选工具。"
        "同一会话里的追问“存成指标并送审”会经过第 5、7 阶段，这一段没有真实运行过，按代码路径示意。"
    ),
    figure=dict(
        h2="全流程总图",
        toc="总图",
        no="FIG. 00",
        title="常规案例 · 一个 Run 的 7 个阶段",
        hint="点击阶段进入阶段页",
        caption=(
            "实线是本次真实走过的路径；金色虚线是追问或需要用户确认时才走的路径；褐色点线表示治理发布的新清单会在下一个 Run 受理时被固定。"
            "阶段 4 上方的弧线表示模型与工具来回多轮。"
        ),
        flow=dict(
            cols=5,
            box_w=206,
            gap_x=30,
            gap_y=96,
            banner=dict(title="前端 · 普通 Chat（租户 101 远山零售 · 销售部教学账号 · 模型 deepseek-v4-pro）", text="“" + QUESTION + "”"),
            banner_to="s1",
            groups=[
                dict(label="系统准备 · 模型尚未出场", cells=[(0, 0), (0, 2)], tone="prep"),
                dict(label="模型参与 · Run 内", cells=[(0, 3), (0, 4)], tone="model"),
                dict(label="等待用户 · Run 暂停", cells=[(1, 3), (1, 3)], tone="plain"),
                dict(label="Run 之外 · Web", cells=[(1, 4), (1, 4)], tone="outside"),
            ],
            edges=[
                ("s1", "s2"),
                ("s2", "s3"),
                ("s3", "s4"),
                ("s4", "s4", dict(route="loop", label="5 轮")),
                ("s4", "s6"),
                ("s4", "s5", dict(style="dash", bi=True, label="需确认时暂停", label2="决定后恢复")),
                ("s6", "s7", dict(style="dash", label="追问沉淀")),
                ("s7", "s1", dict(style="back", route="below", label="发布新一代清单 → 下一个 Run 在阶段 1 钉住")),
            ],
        ),
    ),
    nodes_title="各阶段：输入、核心逻辑、输出",
    nodes_toc="各阶段",
    nodes_intro="编号与总图一致。每张卡片是这个阶段在本案例里的全局视图；点“进入阶段”看它的子环节。",
    nodes=L0_NODES,
    sections=[
        dict(
            id="facts",
            title="实测路径与完整走法",
            toc="实测与还原",
            html=(
                P(
                    "本地对第一题一共跑了四次，本案例用的是第四次（main 代码，Run 5036e40e）。四次里模型都只调用了 database_query，"
                    "答案都正确。原因是题目要的“失败最多的那天”在目录里没有指标，只能查明细，模型就在同一批明细 SQL 里顺手算出了成功金额。"
                    "“成功支付的销售额 → 支付 GMV”这一步发生在阶段 3：服务端用整句原题解析出唯一可见的支付 GMV，写进首包；模型没有检索，也没有拆关键词。所以 4.2 语义层工具链在本案例里属于“完整走法”，按源码还原。"
                )
                + TABLE(
                    ["阶段", "本次真实发生", "按代码还原 / 示意"],
                    [
                        ["1–3", "全部实测", "—"],
                        ["4", "database_query 8 次", "4.2 语义工具链：search → definition → resolve → query_metric → discover(suggest)；search 另有人工调用接口的演示，不是 Q1 的真实步骤"],
                        ["5", "未触发", "追问时的草稿卡、送审卡"],
                        ["6", "final_answer 两次 + 最终回答", "—"],
                        ["7", "支付 GMV 绑定的治理发布（环境准备）", "追问里的草稿、校验、送审"],
                    ],
                )
                + P(
                    "2026-12-06 在合入第 32 课后的当前代码（baa5fbf）上做了两次补跑，经 Web BFF 以同一分析师身份提交："
                    "① 在原会话里追问“存成指标并送审”（Run f22689c1），路由前加载历史时失败；"
                    "② 新会话重跑同一题（Run 6fdc7865），模型前 3 轮仍只用 database_query，第 4 轮加载历史时失败。"
                    "两次都卡在同一处：来源复核 verify_open 新增的一行 " + C('result in {"database_query_timeout", …}') + "，"
                    "查询成功时 result 是含 dict 字段的冻结 dataclass，放进集合判断会抛 TypeError（老师上游提交 6c079e2 引入）。"
                    f"修复前，当前代码上补不出追问与正式取数的真实记录。证据：{NEWRUNS}。"
                )
                + P(f"四次运行的对比与“终止待核对”的排查记录，暂时仍在 {OLD03} 的“实测 trace”一节，第 2 步迁入。证据：{TRACE}。")
            ),
        ),
    ],
)

# ------------------------------------------------------------------ L1 阶段页

PAGES["s1"] = dict(
    file="1-受理与调度.html",
    parent="index",
    crumb="阶段 1 · 受理与调度",
    level="L1 阶段页",
    stage="s1",
    eyebrow="CASE 01 · 常规案例 · 阶段 1",
    title="受理与调度",
    subtitle="26 毫秒的事务里写下 6 张表，并钉住这次要用的版本",
    summary=summary_node("s1", "1", "受理与调度", "prep", ["real", "code"], "系统准备"),
    figure=dict(
        no="FIG. 1",
        title="阶段 1 的 6 个子环节",
        hint="点击子环节看说明",
        flow=dict(cols=3, box_w=350, gap_x=34, gap_y=56),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s1-1", "1.1", "准入检查", ["新 requestId，未命中幂等记录", "队列积压未超限"], ["code"], "按 requestId 查命令记录，重发请求不会建第二个 Run；集群和本租户排队中的任务超过积压上限时返回 429。同时运行多少个由 worker 领取时控制。", "prep", (0, 0), src="来源：03 页 00.1"),
        sub("s1-2", "1.2", "建会话", ["sessionId 为空，新建 chat 会话", "session 30c89c06"], ["real"], "没带 sessionId 就新建会话，标题先取原话前 40 字，之后由模型重新生成。", "prep", (0, 1), src="来源：03 页 00.2"),
        sub("s1-3", "1.3", "运行快照基础项", ["时限 600 s · 预算 1000 万 tokens", "时区 Asia/Shanghai"], ["real"], "身份、范围、时区、预算和时限写进 config_snapshot；后续恢复与重试都从这里读。", "prep", (0, 2), src="来源：03 页 00.3"),
        sub("s1-4", "1.4", "钉住提示词代次", ["PromptOps 第 3 代", "答题协议 3 · 完成复核 1"], ["real"], "固定代次后，管理员中途发布新提示词，本 Run 仍用第 3 代；识别、装配、答题读到同一版文本。", "prep", (1, 0), src="来源：03 页 00.4"),
        sub("s1-5", "1.5", "钉住语义清单", ["平台第 1 代 + 远山零售第 3 代", "2 个发布 · 65 个资产版本"], ["real"], "只固定用哪一版，不做权限裁剪；分析师实际能看到其中 21 项，由检索和解析时实时过滤。", "prep", (1, 1), src="来源：03 页 00.5"),
        sub("s1-6", "1.6", "落库 · 入队 · 领取", ["09.088 事务提交", "09.423 worker 领取，running"], ["real"], "会话、Run、2 条消息、队列任务、发件箱和命令记录在一个事务里写入；前端经 streamUrl 订阅发件箱事件。", "prep", (1, 2), src="来源：03 页 00.6"),
    ],
    from_notes=[OLD03 + " 节点 00"],
)

PAGES["s2"] = dict(
    file="2-意图识别与路由.html",
    parent="index",
    crumb="阶段 2 · 意图识别与路由",
    level="L1 阶段页",
    stage="s2",
    eyebrow="CASE 01 · 常规案例 · 阶段 2",
    title="意图识别与路由",
    subtitle="一次 3.2 秒的结构化分类，选中 SC-02 趋势与达成对比",
    summary=summary_node("s2", "2", "意图识别与路由", "prep", ["real", "code"], "系统准备"),
    figure=dict(
        no="FIG. 2",
        title="阶段 2 的子环节：首轮 2.1–2.7，追问时 2.8",
        hint="点击子环节看说明",
        caption="虚线框 2.3 是本次没有执行的分支（本地没有 decision 模型）；2.8 是追问那一轮的识别，属于示意。",
        flow=dict(cols=4, box_w=258, gap_x=30, gap_y=56),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s2-1", "2.1", "本轮运行环境", ["11:08:09 星期六", "“上周”按提问时刻解释"], ["real"], "用受理时刻换算当地时间和星期，恢复、重试都沿用这个时刻；同时按第 3 代取出识别要用的 7 个提示词文件。", "prep", (0, 0), src="来源：03 页 01.1"),
        sub("s2-2", "2.2", "可选工具清单", ["6 个待判定", "常驻工具不在这里判定"], ["real"], "只挑按场景开启或用户选用通道的工具；database_query 和 4 个语义查询工具是常驻通道。", "prep", (0, 1), src="来源：03 页 01.2"),
        sub("s2-3", "2.3", "JEV 决策分类", ["无 decision 模型 → 回退", "fallback: jev_unavailable"], ["skip", "real"], "JEV 对每个选项给概率，未达门槛就回退 Flash。本地只有一个 llm 类型的 Provider，所以直接回退。", "prep", (0, 2), src="来源：03 页 01.3"),
        sub("s2-4", "2.4", "Flash 结构化分类", ["SC-02 · business_qa", "3,161 ms · 输入 2,896 tokens"], ["real"], "唯一一次模型调用。输出 Schema 用 enum 限死：scene_id 只能是 SC-01…SC-40，required_tools 只能从 2.2 的 6 个里选。", "prep", (0, 3), src="来源：03 页 01.4"),
        sub("s2-5", "2.5", "场景查表", ["L1 · answer · 对比拆解", "字典版本 2c16fee1"], ["real"], "难度、回答模式、任务类型写在代码自带的 scenes.json 里，模型不预测。", "prep", (1, 0), src="来源：03 页 01.5"),
        sub("s2-6", "2.6", "交付后处理 + 选模", ["business_qa 保持不变", "fixed → deepseek-v4-pro"], ["real"], "交付形式修正规则一条都没触发；用户指定了模型，理由记 user_fixed_main_model；回答提示词取 business.md。", "prep", (1, 1), src="来源：03 页 01.6"),
        sub("s2-7", "2.7", "SOP 交给下一阶段", ["只追加 SC-02 的 SOP", "其余 39 个场景不出现"], ["real"], "identify 阶段只有场景目录；进入业务阶段后装配器只追加命中场景的 SOP。最终回答的“两期原值、差额、变化率”正对应这份 SOP。", "prep", (1, 2), src="来源：03 页 01.7"),
        sub("s2-8", "2.8", "追问时再识别", ["同会话第二个 Run", "12-06 实测：加载历史时失败"], ["demo", "real"], "追问“存成指标并送审”会新建一个 Run，在同一会话里重新识别。2026-12-06 在当前代码（baa5fbf）上实测：Run f22689c1 在路由前加载历史、复核上一轮开放查询结果时抛 TypeError，464 ms 后失败，没有进入分类。多轮里意图怎么变化，见下方专题 05。", "prep", (1, 3), src=f"来源：05 多轮意图变化案例（对照 Compass 现状部分）；实测证据 {NEWRUNS}"),
    ],
    topics=[
        dict(title="05 多轮意图变化案例", href="{NOTE22}05-多轮意图变化案例.html", kind="专题 · 含改进方案", ev="demo", desc="同一会话里意图变了九次；relation 字段与任务卡属于改进设想。"),
        dict(title="04 意图分流提示词治理方案", href="{NOTE22}04-意图分流提示词治理方案.html", kind="改进方案", ev="demo", desc="场景增多时提示词膨胀的治理思路：状态事实、分类、决策表、场景 SOP 四层分工。"),
    ],
    from_notes=[OLD03 + " 节点 01", OLD06I + "（第 2 步收窄成本阶段）"],
)

PAGES["s3"] = dict(
    file="3-上下文装配.html",
    parent="index",
    crumb="阶段 3 · 上下文装配",
    level="L1 阶段页",
    stage="s3",
    eyebrow="CASE 01 · 常规案例 · 阶段 3",
    title="上下文装配",
    subtitle="三个通道拼成第一次业务调用；语义首包已经把“销售额”解析到支付 GMV",
    summary=summary_node("s3", "3", "上下文装配", "prep", ["real", "code"], "系统准备"),
    figure=dict(
        no="FIG. 3",
        title="阶段 3：三个通道汇成首次业务模型调用",
        hint="点击子环节看说明",
        flow=dict(cols=2, box_w=440, gap_x=170, gap_y=40),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s3-1", "3.1", "system 通道 · 规则与场景 SOP", ["10 段，共 4,624 字", "基础角色 → 口径规则 → … → 场景要求 → 本轮运行环境"], ["real"], "顺序为基础角色 → 指标口径与资产维护规则 → 经营问答 → 查询 → 指标口径核对 → 业务请求处理 → 定时任务规则 → 场景要求：趋势与达成对比 → 可用场景技能 → 本轮运行环境。", "prep", (0, 0), src="来源：03 页 01.7（本 Run 第一次业务调用的 system 消息）"),
        sub("s3-2", "3.2", "user 通道 · 语义首包", ["resolveMetric 初步解析：resolved", "支付 GMV + 16 个可见术语"], ["real", "code"], "受理后由服务端整句解析，模型和关键词拆分都不参与：原话只命中术语“销售额”（提问包含名称，rank=3），它指向 finance.recognized_revenue、sales.net_gmv、sales.paid_gmv；销售部分析师只看得到 sales.paid_gmv，所以 authorized_resolution = resolved、executable = true。四次运行的首包：Run 1 为 unavailable_binding（绑定当时未发布），Run 2 为 no_match（依赖实体当时未授权），Run 3、Run 4 为 resolved。模型在调第一个工具之前就拿到了公式、归期、时区和“可执行”标记。", "prep", (1, 0), src="来源：03 页节点 02"),
        sub("s3-3", "3.3", "tools 通道 · 工具声明", ["工具池 20 个", "授权 ∩ 阶段 ∩ 已注册"], ["real", "code"], "本 Run 注册的工具池：create_workflow、database_query、discover_semantic_candidates、final_answer、get_metric_definition、load_skill、python_analysis、query_metric、read_document、read_tool_result、resolve_semantics、review_semantic_change、run_skill_script、schedule_read、schedule_write、search_documents、search_semantics、sub_agent、todo_write、tool_search。每一步模型可见的是按通道装配后的子集。", "prep", (2, 0), src="来源：agent_tool_binding（实测）· context_runtime/tool_assembly.py:135"),
        sub("s3-4", "3.4", "首次业务模型调用", ["03:08:13 · deepseek-v4-pro", "输入 8,268 tokens（缓存 896）"], ["real"], "三个通道合成第一次请求（步骤 3）。之后每轮输入逐步增长、缓存命中率随之上升，第 5 轮命中 10,624 / 11,407 tokens，说明工具声明和前缀保持不变。", "prep", (1, 1), src=f"来源：{DUMP} 各模型步骤的 usage"),
    ],
    from_notes=[OLD03 + " 节点 02、01.7"],
)

PAGES["s3"]["figure"]["flow"]["edges"] = [("s3-1", "s3-4"), ("s3-2", "s3-4"), ("s3-3", "s3-4")]

ROUNDS = TABLE(
    ["轮", "模型步骤（UTC 03:0x）", "调用", "这一轮做了什么", "结果"],
    [
        ["1", "#3 08:13–08:17", "database_query ×1", "列出非系统 schema 下的表", "找到 retail_course 下的表"],
        ["2", "#6 08:18–08:21", "database_query ×2", "看 payment、order_unit_event 两张表的字段", "字段与类型"],
        ["3", "#10 08:22–08:24", "database_query ×2", "看 payment.status、event_type 的分布", "SUCCEEDED 92,133 / FAILED 6,035；事件 7 类"],
        ["4", "#14 08:29–08:33", "database_query ×1", "11-17 至 11-23 按天统计失败", "11-19 最多，10 笔"],
        ["5", "#17 09:01–09:06", "database_query ×2", "分别查 11-12、11-19 的成功金额", "3,140,235 分 / 4,233,945 分"],
        ["6–8", "#21 #23 #25", "final_answer ×2 → 最终回答", "交付、逐项复核、流式生成", "见阶段 6"],
    ],
)

PAGES["s4"] = dict(
    file="4-模型工具循环.html",
    parent="index",
    crumb="阶段 4 · 模型–工具循环",
    level="L1 阶段页",
    stage="s4",
    eyebrow="CASE 01 · 常规案例 · 阶段 4",
    title="模型–工具循环",
    subtitle="5 轮查询、8 次 database_query；语义工具链在本案例里是完整走法",
    summary=summary_node("s4", "4", "模型–工具循环", "loop", ["real", "code"], "模型参与"),
    figure=dict(
        no="FIG. 4",
        title="阶段 4：循环骨架与两条取数分支",
        hint="点击子环节看说明",
        caption="4.1 是本次真实走的分支；4.2 本次没有调用，按源码还原，点进去看完整走法。",
        flow=dict(cols=2, box_w=440, gap_x=170, gap_y=44),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s4-0", "4.0", "循环骨架", ["模型 → Dispatcher → 工具 → 回填", "本次 5 轮查询 + 3 轮交付"], ["real", "code"], "每轮模型返回工具调用，Dispatcher 校验权限、参数与策略后执行，结果作为 tool 消息回填并记一条上下文历史（ctx_history），再调模型。同一轮可以并行多个调用，本次第 2、3、5 轮各并行 2 个。", "loop", (0, 0), src="来源：agent_step 3–19（实测）· runtime/turn.py · tools/dispatcher.py"),
        sub("s4-1", "4.1", "开放查询 · database_query", ["8 次，全部 open_sql", "按支付 GMV 的定义写明细 SQL"], ["real"], "在本人获准的受管连接上执行只读 SQL，数据库按会话身份限制租户、地区与列。成功的结果加密存为 open 记录，供之后沉淀成指标。", "open", (0, 1), src="来源：03 页节点 04"),
        sub("s4-2", "4.2", "语义层工具链", ["search → definition → resolve → query_metric", "本次 0 次调用 · 源码还原"], ["code", "api"], "目录里有已发布口径时，模型可以检索、读定义、解析成私有计划拿到 query_ref，再用审核过的 SQL 模板正式取数；值得复用的结果可提名沉淀。本题四次真实运行都没有走这条链：首包已经解析出支付 GMV，模型没有检索，也没有把题目拆成关键词。search_semantics 的接口实测是人工调用，用来演示检索机制，不是 Q1 的真实步骤。", "exec", (1, 1), status="code", src="来源：03 页节点 03、05–08、FIG. 02、五种引用"),
    ],
    sections=[
        dict(id="rounds", title="本次实际的 8 轮模型调用", toc="8 轮调用", html=ROUNDS + P(f"来源：{DUMP} 与 {C('agent_step')}（实测）。")),
        dict(
            id="rerun",
            title="当前代码上的重跑（2026-12-06）",
            toc="重跑",
            html=TABLE(
                ["轮", "模型步骤", "调用", "结果"],
                [
                    ["1", "#3", "database_query ×1 · 列出表", "完成"],
                    ["2", "#6", "database_query ×2 · 两次查 payment 字段（同一条 SQL）", "完成"],
                    ["3", "#10", "database_query ×1 · status 分布", "完成，结果作为开放查询结果登记"],
                    ["4", "#13", "—", "调用模型前加载历史，复核第 3 轮结果时 TypeError，Run failed"],
                ],
            )
            + P(f"Run 6fdc7865，PromptOps 第 3 代，代码 baa5fbf。模型的选择和 5036e40e 一样，先探表再查明细，没有调用语义工具。证据：{NEWRUNS}。"),
        ),
    ],
    topics=[
        dict(title="06 相对时间解析", href="{NOTE22}06-相对时间解析.html", kind="专题 · 含改进建议", ev="demo", desc="“上周、那周、上周同一天”怎么变成 SQL 日期；第 2 步迁入 4.2 下的“时间参数”，改进建议留在专题里。"),
    ],
    from_notes=[OLD03 + " 节点 03–08、实测 trace"],
)

PAGES["s4"]["figure"]["flow"]["edges"] = [("s4-0", "s4-1", dict(label="本次")), ("s4-0", "s4-2", dict(style="dash", label="完整走法"))]

PAGES["s5"] = dict(
    file="5-人工确认与持久等待.html",
    parent="index",
    crumb="阶段 5 · 人工确认与持久等待",
    level="L1 阶段页",
    stage="s5",
    eyebrow="CASE 01 · 常规案例 · 阶段 5",
    title="人工确认与持久等待",
    subtitle="第一轮没有触发；追问时建草稿和送审各要用户确认一次",
    summary=summary_node("s5", "5", "人工确认与持久等待", "wait", ["skip", "code", "demo"], "等待用户"),
    figure=dict(
        no="FIG. 5",
        title="阶段 5 的通用机制（本案例在追问时触发）",
        hint="点击子环节看说明",
        flow=dict(cols=4, box_w=258, gap_x=30, gap_y=56),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s5-1", "5.1", "判定要不要确认", ["prepare_approval", "草稿、修订、送审、口径歧义"], ["code"], "工具执行前先调用 prepare_approval：resolve 有多个可见候选时出选择卡，discover(requested) 出草稿预览卡，submit 出送审确认卡；suggest 不弹卡。", "wait", (0, 0), src="来源：semantic/tool.py:142-272 @5e6c490"),
        sub("s5-2", "5.2", "写入持久等待", ["agent_wait · Run waiting", "进程重启不影响"], ["code", "demo"], "Runtime 记下等待和工具调用，Run 进入 waiting，前端出现卡片。", "wait", (0, 1), src="来源：03 页节点 09、11"),
        sub("s5-3", "5.3", "用户在卡片上决定", ["approve / reject", "选择卡还可填自定义口径"], ["code", "demo"], "前端提交 POST /v1/analysis/runs/{run_id}/decisions。", "wait", (0, 2), src="来源：03 页“对照案例：课堂第四题”"),
        sub("s5-4", "5.4", "恢复原 Run", ["取回决定再执行", "写入幂等"], ["code", "demo"], "Run 从同一步恢复，工具取回这次决定执行；草稿保存与送审都带请求键，重复提交只生效一次。", "wait", (0, 3), src="来源：03 页节点 09、11"),
    ],
    from_notes=[OLD03 + " 节点 09、11 与第四题对照"],
)

PAGES["s6"] = dict(
    file="6-交付与校验.html",
    parent="index",
    crumb="阶段 6 · 交付与校验",
    level="L1 阶段页",
    stage="s6",
    eyebrow="CASE 01 · 常规案例 · 阶段 6",
    title="交付与校验",
    subtitle="两次 final_answer，中间插一轮逐项复核，最后流式生成带引用的回答",
    summary=summary_node("s6", "6", "交付与校验", "deliver", ["real", "code"], "模型参与"),
    figure=dict(
        no="FIG. 6",
        title="阶段 6 的 5 个子环节",
        hint="点击子环节看说明",
        flow=dict(cols=5, box_w=206, gap_x=26, gap_y=56),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s6-1", "6.1", "第一次 final_answer", ["#21 · 09:54–09:59", "evidence · complete"], ["real"], "模型声明以证据模式交付、内容完整，工具返回 ready。", "deliver", (0, 0), src=f"来源：{DUMP} 步骤 21–22"),
        sub("s6-2", "6.2", "完成复核", ["追加 answer/review.md", "模型逐项核对 5 项"], ["real", "code"], "完成复核开着（completionReview=1），第一次 final_answer 通过后系统追加复核提示，模型按原问题逐项核对：那周记录、失败最多、当天金额、上周同日、差额。", "deliver", (0, 1), src="来源：runtime/stream_answer_turn.py:281-290 @5e6c490"),
        sub("s6-3", "6.3", "第二次 final_answer", ["#23 · 10:19–10:24", "进入流式回答"], ["real"], "复核后再次声明交付，这次不再追加复核，Runtime 切换到流式回答。", "deliver", (0, 2), src=f"来源：{DUMP} 步骤 23–24"),
        sub("s6-4", "6.4", "生成最终回答", ["#25 · 输入 12,687 tokens", "4 条结论 · ^[3] ^[5] ^[8]"], ["real"], "结论绑定查询证据，角标指向第 4、5 轮的查询结果。", "deliver", (0, 3), src=f"来源：{DUMP} 步骤 25"),
        sub("s6-5", "6.5", "Run 终态", ["03:10:58.435 completed", "有效执行 167.7 s"], ["real"], "Run 写终态并推送事件，前端收到完整回答。", "deliver", (0, 4), src="来源：agent_run（实测）"),
    ],
    from_notes=[OLD03 + " 实测 trace（Run 2 的回答与校验）"],
)

PAGES["s7"] = dict(
    file="7-治理与沉淀.html",
    parent="index",
    crumb="阶段 7 · 治理与沉淀",
    level="L1 阶段页",
    stage="s7",
    eyebrow="CASE 01 · 常规案例 · 阶段 7",
    title="治理与沉淀",
    subtitle="Run 之外的口径生命周期：它决定了阶段 3 首包里有什么",
    summary=summary_node("s7", "7", "治理与沉淀", "gov", ["real", "code", "demo"], "Run 之外"),
    figure=dict(
        no="FIG. 7",
        title="阶段 7：从 Chat 沉淀到发布新一代清单",
        hint="点击子环节看说明",
        caption="7.1–7.3 由 Agent 发起，需要用户确认（阶段 5）；7.4–7.6 完全在 Web 里完成。",
        flow=dict(cols=3, box_w=350, gap_x=34, gap_y=56),
    ),
    nodes_title="子环节",
    nodes=[
        sub("s7-1", "7.1", "从临时结果建草稿", ["discover(requested)", "每日失败支付笔数"], ["demo", "code"], "在同会话已完成 Run 的 open 结果里找到失败笔数那次查询，生成可编辑预览，用户确认后由 Web 保存为个人草稿。", "gov", (0, 0), src="来源：03 页节点 09"),
        sub("s7-2", "7.2", "校验草稿", ["review_semantic_change", "返回 digest + findings"], ["demo", "code"], "只读校验，返回版本摘要、检查发现和影响范围；digest 就是送审时要带的 expected_digest。", "gov", (0, 1), src="来源：03 页节点 10"),
        sub("s7-3", "7.3", "送审", ["submit_semantic_change", "需要 semantic_govern 能力"], ["demo", "code"], "再校验一次摘要与阻断项，用户确认后进入业务评审。普通分析账号拿不到这个工具，本 Run 的工具池里也没有它。", "gov", (0, 2), src="来源：03 页节点 11"),
        sub("s7-4", "7.4", "业务专家评审", ["避开创建者与提交者"], ["code"], "两级独立审批的第一级。", "gov", (1, 0), src="来源：web/…/semantic/governance.ts:163 review"),
        sub("s7-5", "7.5", "数据负责人审批", ["执行绑定另需试算 matched"], ["code", "real"], "执行绑定先在 Agent 试算，结果匹配后才能进入数据审批。本地支付 GMV 绑定走过这一步。", "gov", (1, 1), src="来源：governance.ts · 2026-12-05 环境准备（实测）"),
        sub("s7-6", "7.6", "发布新一代清单", ["分区指针锁内追加", "远山零售分区 → 第 3 代"], ["code", "real"], "发布后新 Run 在阶段 1 钉住新清单，正在跑的 Run 不受影响。", "gov", (1, 2), src="来源：governance.ts:212 lockHead、:296 release"),
    ],
    topics=[
        dict(title="02 主脉络 · 治理线与权限线", href="{NOTE22}02-主脉络.html", kind="课次笔记", ev="code", desc="口径怎么生效、谁看得见；第 2 步分别迁入本阶段与 4.2 的可见范围部分。"),
    ],
    from_notes=[OLD03 + " 节点 09–11", '<a href="{NOTE22}02-主脉络.html">02 主脉络</a> 治理线'],
)

# ================================================================== 第 2 步：迁移旧笔记内容
# 节点卡片的输入 / 核心逻辑 / 输出原样取自第 22 课旧笔记（_build/legacy/*.json），编号已换成新结构；
# 与案例 Run 5036e40e 不一致的地方改用该 Run 的真实记录，并在卡片里注明。

from helpers import legacy, leg_node, leg_section, plain  # noqa: E402

FINAL_REVIEW_PROMPT = (
    "交付前做一次完成度复核：逐项核对用户原问题中的要求与已经取得的实际结果。仍有可执行的缺口时，继续使用现有工具补齐；"
    "遇到权限、资源或预算限制时，保留成功结果并说明未完成事项。复核完成后单独调用 final_answer，全部完成使用 completion=complete，"
    "部分完成使用 completion=partial。无需重复检查已经完成的工作。"
)


def migrate(page, mapping):
    """把页面里的子环节换成旧笔记的完整卡片。mapping: 新节点 id -> (旧节点 id, 额外来源说明)。"""
    for n in PAGES[page]["nodes"]:
        if n["id"] in mapping:
            old, note = mapping[n["id"]]
            n.update(leg_node(old))
            n["foot"] = n["foot"] + (f"<span><b>迁自</b> {OLD03} 节点 {old.replace('n', '')}{('，' + note) if note else ''}</span>")
            n.pop("compact", None)
            n.pop("later", None)


def author(page, nid, cells, foot, ev=None, extra=""):
    for n in PAGES[page]["nodes"]:
        if n["id"] == nid:
            n["cells"] = cells
            n["foot"] = foot
            n["extra"] = extra
            if ev:
                n["ev"] = ev
            n.pop("compact", None)
            n.pop("later", None)
            return
    raise KeyError(nid)


for k in ("s1", "s2", "s3", "s4", "s5", "s6", "s7"):
    PAGES[k].pop("from_notes", None)

# ---------------- 阶段 1、2：子环节原样迁移
migrate("s1", {f"s1-{i}": (f"n00-{i}", "") for i in range(1, 7)})
migrate("s2", {f"s2-{i}": (f"n01-{i}", "") for i in range(1, 8)})
PAGES["s2"]["callouts"] = [
    '<div class="callout"><p>' + leg_node("n01")["cells"][1][1].split('<div class="why">', 1)[1].rsplit("</div>", 1)[0] + "</p></div>"
]
PAGES["s2"]["sections"] = [
    dict(
        id="consumers",
        title="识别结果被谁用",
        toc="识别结果去向",
        html=leg_section("06-intent", "识别结果被谁用") + P(f"迁自 {OLD06I}“识别结果被谁用”一节。"),
    )
]

# ---------------- 阶段 3：三个通道 + 首次调用
author(
    "s3",
    "s3-1",
    [
        ["输入", UL("PromptOps 第 3 代的基础角色、规则、回答提示词（business.md）", "阶段 2 命中的 SC-02 场景要求", "本轮运行环境（2.1）")],
        ["核心逻辑", P("identify 阶段只有场景目录；进入业务阶段后，装配器按固定顺序拼 system，只追加命中场景的 SOP，其余 39 个不出现。")],
        [
            "输出（本 Run 第一次业务模型调用的 system，共 4,624 字）",
            OL("基础角色", "指标口径与资产维护规则", "经营问答", "查询", "指标口径核对", "业务请求处理", "定时任务规则", "场景要求：趋势与达成对比", "可用场景技能", "本轮运行环境"),
        ],
    ],
    SRC(("实测", f"本 Run 第 13 号 context 消息，{OLD03} 节点 01.7"), ("源码", C("context_runtime/pipeline.py") + "（ctx.phase != \"identify\" 时追加 sop）@5e6c490")),
)
FIRST_PACK = (
    '{\n  "source": "publishedSemanticRegistry",\n  "authorized_resolution": {\n    "status": "resolved",\n    "mention": "销售额",\n'
    '    "family": ["27ffe62c-…"],\n    "metric": {\n      "code": "sales.paid_gmv", "name": "支付 GMV",\n      "grain": "一笔成功支付",\n'
    '      "formula": "SUM(成功支付金额分)",\n      "event_time": "成功行 attempted_at",\n      "known_at": "available_at <= as_of",\n'
    '      "exceptions": "失败尝试除外；…",\n      "timezone": "Asia/Shanghai", "unit": "CNY_fen",\n      "dimensions": ["day","channel","region","site"],\n'
    '      "executable": true, "version": 2}},\n  "items": [\n    {"kind": "metric", "name": "支付 GMV",\n     "context_reason": "问题命中", "executable": true},\n'
    '    …16 个默认术语：广告回报、销售渠道、渠道首报、期末可用库存、\n      净 GMV、下单数、支付 GMV、平台新客、销售地区、渠道商品实付、\n'
    '      确认收入、销售额、销售门店、商品规格、商品款、持货地点],\n  "requested_metrics": [],\n  "previous_results": []\n}'
)
n02 = leg_node("n02")
author(
    "s3",
    "s3-2",
    [
        n02["cells"][0],
        [
            "核心逻辑",
            OL(
                "受理后由服务端执行，模型和关键词拆分都不参与：Web context 操作把整句原题当作 mention 调 resolveMetric",
                "整句只命中术语“销售额”（提问包含名称，rank=3）；它的 targets 是 sales.paid_gmv、sales.net_gmv（现金流净 GMV）、finance.recognized_revenue",
                "按可见范围裁剪：确认收入归 101.finance；现金流净 GMV 属于租户范围，需要单独的资产授权。销售部分析师只看得到本部门发布的支付 GMV，候选只剩 1 个，状态直接是 resolved",
                "整句没解析出 mention 时才走备用路径 relatedMetrics：按“，？”分句、逐句二字切词找相关指标（本 Run 没有走）",
                "initialItems 取问题命中、相关的实体和指标，合计 ≤8 项，再附全部可见术语；原话点名多个指标时逐个解析放进 requested_metrics",
            )
            + '<div class="why">模型在调第一个工具之前就拿到了支付 GMV 的公式、归期、时区和“可执行”标记。实测中它正是照着这些写出了明细 SQL（见阶段 4）。</div>',
        ],
        ["输出（Run 5036e40e 实测，第 15 号 context 消息，节选）", PRE(FIRST_PACK)],
    ],
    SRC(
        ("实测", f"Run 5036e40e 首包，{DUMP}；四次运行的首包：Run 1 unavailable_binding、Run 2 no_match、Run 3/4 resolved（{TRACE}）"),
        ("源码", C("web/…/semantic/runtime.ts:237-250") + " context 分支 · " + C("web/db/main/seeds/retail-v1/terms.json") + " term.sales_amount"),
        ("接口实测", "整句命中与切词复算由节点 03 会话核实（2026-12-06）"),
    )
    + f"<span><b>迁自</b> {OLD03} 节点 02（输出换成本案例 Run 的首包）</span>",
    ev=["real", "code"],
)
author(
    "s3",
    "s3-3",
    [
        ["输入", UL("Run 冻结的工具目录", "当前账号授权（分析师：semantics.read / query / draft，没有 semantic_govern）", "任务阶段与场景（SC-02）")],
        ["核心逻辑", UL("授权池先于一切通道：没有权限的工具不进池", "always_on、user_selected、scene_routed 三通道合流", "工作循环内 tools[] 字节序列保持不变，保护前缀缓存")],
        [
            "输出（agent_tool_binding，20 个）",
            PRE(
                "create_workflow  database_query  discover_semantic_candidates\nfinal_answer  get_metric_definition  load_skill\npython_analysis  query_metric  read_document  read_tool_result\n"
                "resolve_semantics  review_semantic_change  run_skill_script\nschedule_read  schedule_write  search_documents  search_semantics\nsub_agent  todo_write  tool_search"
            )
            + P("没有 submit_semantic_change：分析师没有 semantic_govern 能力，送审工具不会出现。"),
        ],
    ],
    SRC(("实测", "agent_tool_binding（Run 5036e40e）"), ("源码", C("context_runtime/tool_assembly.py:135") + " assemble @5e6c490")),
    extra="",
)
author(
    "s3",
    "s3-4",
    [
        ["输入", UL("system（3.1）", "user：运行组织信息、语义首包（3.2）、原话", "tools（3.3）")],
        ["核心逻辑", P("三个通道合成第一次业务请求，交给 deepseek-v4-pro。之后每轮只在末尾追加 assistant / tool 消息，前缀不变，所以缓存命中逐轮上升。")],
        [
            "输出（各轮输入与缓存命中，tokens）",
            TABLE(
                ["模型步骤", "输入", "缓存命中"],
                [["#3（首次）", "8,268", "896"], ["#6", "9,050", "0"], ["#10", "9,987", "8,960"], ["#14", "10,749", "9,984"], ["#17", "11,407", "10,624"], ["#21", "12,268", "11,392"], ["#23", "12,645", "12,160"]],
            ),
        ],
    ],
    SRC(("实测", f"各模型步骤的 usage，{DUMP}")),
)

# ---------------- 阶段 4
author(
    "s4",
    "s4-0",
    [
        ["输入", UL("首次请求（阶段 3）", "上一轮的 tool 结果")],
        ["核心逻辑", OL("调用模型，模型返回一个或多个工具调用", "Dispatcher 校验权限、参数与策略，执行工具；同一轮可并行", "结果作为 tool 消息回填，记一条上下文历史（ctx_history）", "加载历史时复核历史结果的来源权限", "再次调用模型，直到模型调用 final_answer（转入阶段 6）")],
        ["输出（本 Run）", UL("模型步骤 5 次用于查询，每轮 1–2 个 database_query", "ctx_history 5 次", "没有调用任何语义工具")],
    ],
    SRC(("实测", "agent_step 3–19"), ("源码", C("runtime/turn.py:39") + " · " + C("harness/executor.py:49") + " · " + C("tools/dispatcher.py:147") + " · " + C("context_runtime/history.py") + " load_history @5e6c490")),
)
n04 = leg_node("n04")
author(
    "s4",
    "s4-1",
    [
        [
            "输入（Run 5036e40e 实测，第 4、5 轮的 SQL）",
            PRE(
                "-- 第 4 轮：按天统计失败\nSELECT date_trunc('day', attempted_at AT TIME ZONE 'Asia/Shanghai') AS d,\n       count(*) AS fail_cnt\nFROM retail_course.payment\n"
                "WHERE status='FAILED'\n  AND attempted_at >= '2025-11-17 00:00:00+08'\n  AND attempted_at <  '2025-11-24 00:00:00+08'\nGROUP BY 1 ORDER BY fail_cnt DESC\n\n"
                "-- 第 5 轮：两天的成功金额（另一条把日期换成 11-12）\nSELECT date_trunc('day', attempted_at AT TIME ZONE 'Asia/Shanghai') AS d,\n       sum(amount_cent) AS gmv_cent\nFROM retail_course.payment\n"
                "WHERE status='SUCCEEDED'\n  AND attempted_at >= '2025-11-19 00:00:00+08'\n  AND attempted_at <  '2025-11-20 00:00:00+08'\nGROUP BY 1"
            )
            + P("之前还有 5 次结构探查：列表、两张表的字段、状态与事件类型分布。"),
        ],
        n04["cells"][1],
        [
            "输出",
            PRE("d            fail_cnt\n2025-11-19   10   ← 峰值\n2025-11-18    8\n2025-11-17    7\n2025-11-20    4\n2025-11-22    4\n2025-11-23    3\n2025-11-21    3\n\n"
                "d            gmv_cent\n2025-11-12   3140235\n2025-11-19   4233945\n\n\"calculation_mode\": \"open_sql\"")
            + P("与课堂核对值一致：11 月 19 日失败 10 笔，支付 GMV 31,402.35 → 42,339.45 元。遇到并列峰值时，SOP 要求先说明并列，再请用户选一天。这个日期决定了 4.2.3、4.2.4 的取数期间。"),
        ],
    ],
    n04["foot"] + f"<span><b>迁自</b> {OLD03} 节点 04（SQL 与结果换成本案例 Run 的记录）</span>",
)
for n in PAGES["s4"]["nodes"]:
    if n["id"] == "s4-2":
        n.update(child="s4-2", enter="进入 4.2 语义层工具链")
        n.pop("later", None)

# ---------------- 4.2 语义层工具链（L2）
SIX = leg_section("03", "先看结论：六层能力各管什么")
RESOLVE = leg_section("03", "解析分支：resolve_semantics 的七种返回")
RESOLVE_MAIN, RESOLVE_Q4 = RESOLVE.split("<h3>对照案例", 1)
RESOLVE_Q4 = "<h3>对照案例" + RESOLVE_Q4
REFS5 = leg_section("03", "把工具串成链的五种引用")
SELF = leg_section("03", "自查")


def tool(nid, num, title, legacy_id, box, ev, fam, pos, status="code", **kw):
    d = dict(id=nid, num=num, title=title, box=box, ev=ev, fam=fam, pos=pos, status=status, **leg_node(legacy_id))
    d["foot"] += f"<span><b>迁自</b> {OLD03} 节点 {legacy_id[1:]}</span>"
    d.update(kw)
    return d


PAGES["s4-2"] = dict(
    file="4.2-语义层工具链.html",
    parent="s4",
    crumb="4.2 语义层工具链",
    level="L2 分支页",
    eyebrow="CASE 01 · 常规案例 · 阶段 4 › 4.2",
    title="语义层工具链",
    subtitle="目录里有已发布口径时的完整走法；本案例按源码还原，模型实际没有走",
    callouts=[
        '<div class="banner-note"><b>本页是完整走法，不是本案例的真实步骤。</b>Run 5036e40e 里模型只用了 database_query：'
        "“成功支付的销售额 → 支付 GMV”在阶段 3 已由服务端整句解析进首包，模型没有检索，也没有拆关键词。"
        "下面各工具按源码还原；4.2.1 的检索结果是人工调用接口取得的演示。2026-12-06 在当前代码上重跑同一题，模型的选择不变。</div>",
        '<div class="callout"><p>' + plain(leg_section("03", "先看结论：六层能力各管什么").split("</p>", 1)[0]) + "</p></div>",
    ],
    figure=dict(
        no="FIG. 4.2",
        title="语义工具的完整走法：查口径 → 解析 → 正式取数 → 提名沉淀",
        hint="点击节点看说明，4.2.1、4.2.6 可继续下钻",
        caption="代码没有规定调用顺序：每一轮由模型在 ReAct 循环里看上一轮的工具结果，自己决定下一步调用哪个工具（<code>runtime/turn.py</code>）。引导来自 system 里的通用规则：“指标口径与资产维护规则”（<code>prompts/shared/policies.json</code> 的 semantics，写了何时以歧义原词调用 resolve_semantics、用户明确要求保存时才 save_draft），“已发布指标优先 query_metric，其他只读分析使用 database_query”（<code>prompts/shared/fragments/answer-work.md</code>），以及每个工具自己的说明。两次追问命中的场景要求“指标定义与口径解释”只写了“从已发布术语查到具体指标或实体”，没有点名工具。代码只强制一项数据依赖：query_metric 的 query_ref 必须是本 Run 内 resolve_semantics 签发的，否则返回 semantic_reference_expired（<code>semantic/service.py:117-127</code>）。工具之间不传 SQL，只传服务端签发的引用，见下方“五种引用”。",
        flow=dict(cols=3, box_w=350, gap_x=34, gap_y=56),
    ),
    nodes_title="各工具：输入、核心逻辑、输出",
    nodes=[
        dict(
            id="t1", num="4.2.1", title="search_semantics · 按词检索可见目录", box=["本题未发生：首包已解析", "检索机制见下层（接口实测演示）"],
            ev=["api", "code"], fam="search", pos=(0, 0), status="code", child="s4-2-1", enter="进入 4.2.1",
            compact=P("在本人可见、Run 固定清单内的资产里按词检索，回答“目录里哪些资产和这些词沾边”。不判断能不能用，也不定口径。")
            + P("本题四次真实运行都没有调用；下层页面保留人工调用接口的结果、二字切词复算、9 步调用链和与 resolve 的边界。"),
        ),
        tool("t2", "4.2.2", "get_metric_definition · 核对候选公式", "n05", ["读支付 GMV 的公式与归期", "不碰业务数据"], ["code"], "search", (0, 1)),
        tool("t3", "4.2.3", "resolve_semantics · 固定版本并签发 query_ref", "n06", ["mention + metric_id + 日期", "→ resolved + query_ref"], ["code"], "exec", (0, 2)),
        tool("t4", "4.2.4", "query_metric · compare 本期与上周同日", "n07", ["只认 query_ref", "trusted_sql，回执带绑定摘要"], ["code"], "exec", (1, 0)),
        tool("t5", "4.2.5", "discover(suggest) · 提名可复用指标", "n08", ["回答下方的保存建议卡", "不写 Web，不建草稿"], ["code", "demo"], "gov", (1, 1), status="demo"),
        dict(
            id="t6", num="4.2.6", title="时间参数 · 相对时间怎样落到 SQL", box=["时间参照由代码固定", "日期推算目前交给模型"],
            ev=["real", "code"], fam="exec", pos=(1, 2), status="real", child="s4-2-6", enter="进入 4.2.6",
            compact=P("“那周”“上周同一天”怎么变成 start / end：正式指标路径的区间格式与截止由代码掌握，开放 SQL 路径的日期全靠模型推算。"),
        ),
    ],
    sections=[
        dict(id="six", title="六层能力各管什么", toc="六层能力", html=SIX + P(f"迁自 {OLD03}“先看结论”。")),
        dict(id="resolve", title="resolve_semantics 的七种返回", toc="七种返回", html=RESOLVE_MAIN + P("口径选择卡怎样暂停与恢复 Run，见阶段 5 的对照案例。")),
        dict(id="refs5", title="把工具串成链的五种引用", toc="五种引用", html=REFS5),
        dict(id="visibility", title="可见范围：谁看得见哪个口径", toc="可见范围", html=leg_section("02", "权限线：谁看得见", renum=False) + P('迁自 <a href="{NOTE22}02-主脉络.html">02 主脉络</a>“权限线”。')),
        dict(id="selfcheck", title="自查", toc="自查", html=SELF),
    ],
    topics=[
        dict(title="06 相对时间解析 · 改进建议", href="{NOTE22}06-相对时间解析.html", kind="改进方案", ev="demo", desc="确定性时间解析模块、期间键、对比期两种类型等改进设想。现状部分已迁入 4.2.6。"),
    ],
)
PAGES["s4-2"]["figure"]["flow"]["edges"] = [("t1", "t2"), ("t2", "t3"), ("t3", "t4"), ("t4", "t5"), ("t5", "t6", dict(style="dash"))]
for n in PAGES["s4-2"]["nodes"]:
    n["title"] = plain(n["title"])

N03 = leg_node("n03")
PAGES["s4-2-1"] = dict(
    file="4.2.1-search_semantics.html",
    parent="s4-2",
    crumb="4.2.1 search_semantics",
    level="L3 工具页",
    eyebrow="CASE 01 · 常规案例 · 4.2 › 4.2.1",
    title="search_semantics",
    subtitle="在本人可见目录里按词检索；本题未发生，以下为人工调用接口的演示",
    callouts=[
        '<div class="banner-note"><b>人工调用接口，演示检索机制，不是本案例的真实步骤。</b>'
        "Q1 的四次真实 Run（4bb95a63、17999e6c、74fab024、5036e40e）都没有调用 search_semantics，Agent 库 40 个工具步骤里 39 个是 database_query、1 个是 read_tool_result。"
        "下面的请求和响应是 2026-12-06 以分析师身份直接调用 Web 检索接口取得，检索词按题面人工拆出。</div>"
    ],
    nodes_title="输入、核心逻辑、输出",
    nodes=[
        dict(
            id="t1-detail", num="4.2.1", title="search_semantics · 按词检索可见目录", fam="search", ev=["api", "code"],
            cells=N03["cells"], extra=N03["extra"],
            foot=N03["foot"] + f"<span><b>证据</b> {SEARCH}</span><span><b>迁自</b> {OLD03} 节点 03</span>",
        )
    ],
)


# ---------------- 4.2.6 时间参数（L3），现状部分迁自 06 相对时间解析


def time_sec(title):
    h = leg_section("06-time", title, renum=False)
    return (
        h.replace('href="../../../apps/', 'href="{ROOT}../../apps/')
        .replace('href="06-相对时间解析.md"', 'href="{NOTE22}06-相对时间解析.md"')
        .replace('href="03-语义工具串联案例.html"', 'href="{NOTE22}03-语义工具串联案例.html"')
    )


OLD06T = '<a href="{NOTE22}06-相对时间解析.html">06 相对时间解析</a>'
PAGES["s4-2-6"] = dict(
    file="4.2.6-时间参数.html",
    parent="s4-2",
    crumb="4.2.6 时间参数",
    level="L3 专题页",
    eyebrow="CASE 01 · 常规案例 · 4.2 › 4.2.6",
    title="时间参数：“那周”“上周同一天”怎样变成 SQL 日期",
    subtitle="时间参照由代码固定，日期推算目前交给模型",
    callouts=[f'<div class="callout"><p>本页只放现状：代码怎么做、真实 Run 里模型怎么算。改进建议留在专题页 {OLD06T} 里。</p></div>'],
    sections=[
        dict(id="conv", title="先对齐四个时间约定", toc="四个约定", html=time_sec("先对齐四个时间约定")),
        dict(id="paths", title="同一个时间参照，两条取数路径", toc="两条路径", html=time_sec("链路图：同一个时间参照，两条取数路径")),
        dict(id="evidence", title="逐段证据", toc="逐段证据", html=time_sec("逐段证据")),
        dict(id="realrun", title="真实 Run：模型怎么换算“那周”和“上周同一天”", toc="真实 Run", html=time_sec("真实 Run：模型怎么换算“那周”和“上周同一天” 实测")),
        dict(id="now", title="现状：哪些是代码算的，哪些是模型推的", toc="现状", html=time_sec("现状：哪些是代码算的，哪些是模型推的")),
        dict(id="weak", title="已知薄弱点", toc="薄弱点", html=time_sec("已知薄弱点")),
        dict(id="unverified", title="本次没有验证的部分", toc="未验证", html=time_sec("本次没有验证的部分") + P(f"本页各节迁自 {OLD06T}。")),
    ],
    topics=[dict(title="06 相对时间解析 · 改进建议", href="{NOTE22}06-相对时间解析.html", kind="改进方案", ev="demo", desc="代码负责算、模型负责选：确定性时间解析模块、期间键、对比期两种类型、收紧开放 SQL、评测用例。")],
)

# ---------------- 阶段 5
author(
    "s5",
    "s5-1",
    [
        ["输入", UL("模型发出的工具调用（resolve / discover / submit 等）", "这些工具注册时带 prepare_approval")],
        [
            "核心逻辑",
            UL(
                "resolve：去掉参数先问一次 Web；只有多个可见候选且省略 metric_id 时才是 needs_clarification，出 semantic_choice 选择卡",
                "discover(requested)：在同会话找临时结果，生成可编辑预览，出 semantic_draft 卡；多份候选时先出 semantic_result_choice",
                "discover(revise_metric)：Web 给出字段差异，出 semantic_revision 卡",
                "submit：先 validate，摘要不符或有 error 级发现直接拒绝；通过后出 semantic_submit 卡",
                "discover(suggest)、definition、query 等不弹卡",
            ),
        ],
        ["输出", UL("需要确认：一份 ToolApprovalProposal（proposalId、argumentsDigest、摘要文案）", "不需要确认：直接执行")],
    ],
    SRC(("源码", C("semantic/tool.py:142-272") + " prepare / proposal_for @5e6c490"), ("实测", "本案例第一轮没有触发")),
)
author(
    "s5",
    "s5-2",
    [
        ["输入", UL("5.1 的提案", "当前步骤与工具调用")],
        ["核心逻辑", UL("Runtime 写入 agent_wait，Run 进入 waiting", "前端收到等待事件，渲染对应卡片", "等待期间进程重启或换实例，都从持久记录恢复")],
        ["输出", UL("第一轮：agent_wait 0 条", "追问（示意）：草稿预览卡、送审确认卡各一次")],
    ],
    SRC(("实测", "Run 5036e40e 的 agent_wait 为 0 条"), ("源码", C("runtime/hitl.py:52") + " HumanDecisions @5e6c490"), ("示意", f"{OLD03} 节点 09、11")),
    ev=["code", "demo"],
)
author(
    "s5",
    "s5-3",
    [
        ["输入", P("卡片上的选择")],
        ["核心逻辑", P("前端提交 POST /v1/analysis/runs/{run_id}/decisions：approve + choiceId；也可以 approve + customDefinition 填写本轮算法，或 reject 结束。请求带 waitId、proposalId、proposalDigest、expectedVersion，防止对过期提案做决定。")],
        ["输出", P("一条决定记录，Run 准备恢复")],
    ],
    SRC(("源码", "DecisionCommand 契约（contracts）"), ("示意", f"{OLD03}“对照案例：课堂第四题”")),
    ev=["code", "demo"],
)
author(
    "s5",
    "s5-4",
    [
        ["输入", P("5.3 的决定")],
        ["核心逻辑", UL("工具通过 approved(execution) 取回这次决定再执行", "选择卡：Web choice 带所选 ID 重新解析 → resolved → 签发 query_ref", "同一 Run 再提到同一称谓，按 uuid5(run, \"choice:\" + 称谓) 复用选择，不重复弹卡", "草稿保存、送审都带请求键，重复提交只生效一次")],
        ["输出", P("原 Run 从同一步继续")],
    ],
    SRC(("源码", C("semantic/tool.py") + " · " + C("semantic/service.py")), ("示意", f"{OLD03} 节点 06、09、11")),
    ev=["code", "demo"],
)
PAGES["s5"]["sections"] = [
    dict(id="q4", title="对照：口径选择卡怎样暂停与恢复（课堂第四题）", toc="第四题对照", html=RESOLVE_Q4 + P(f"迁自 {OLD03}“解析分支”。")),
    dict(
        id="rerun",
        title="2026-12-06 补跑追问的真实结果",
        toc="补跑",
        html=P(
            "在合入第 32 课后的当前代码（baa5fbf）上，以分析师身份在原会话追问“以后周会还要看失败支付笔数，帮我存成指标，然后送审。”"
            "Run f22689c1 在路由前加载历史、复核上一轮开放查询结果时抛 TypeError，464 ms 后失败，没有走到确认卡。"
            f"根因是上游提交 6c079e2 在 verify_open 里加的集合判断，修复后再补跑。证据：{NEWRUNS}。"
        ),
    ),
]

# ---------------- 阶段 6（全部取自案例 Run 的真实记录）
author(
    "s6",
    "s6-1",
    [
        ["输入（模型步骤 #21 的输出）", PRE("我已经找到答案。让我整理结果。\n\n**结论：** …（4 条，见 6.4）\n\ntool_calls: final_answer\n  {\"mode\": \"evidence\", \"completion\": \"complete\"}")],
        ["核心逻辑", UL("final_answer 声明交付方式（evidence：结论绑定证据）与完成度", "工具只回执“可以交付”，正文在 6.4 另行生成")],
        ["输出（tool 消息）", PRE('{"status":"ready","mode":"evidence","completion":"complete"}')],
    ],
    SRC(("实测", f"第 142、143 号 context 消息，{DUMP}")),
)
author(
    "s6",
    "s6-2",
    [
        ["输入（系统追加的 user 消息，原文）", P(FINAL_REVIEW_PROMPT)],
        ["核心逻辑", UL("PromptOps 第 3 代开了完成复核（completionReview=1）", "第一次 final_answer 成功且尚未复核时，Runtime 追加 answer/review.md，把回合交回模型", "只复核一次")],
        ["输出（模型步骤 #23，节选）", PRE("我已按用户原问题逐项核对，结果如下：\n1. “翻一下那周的支付记录” — 已查 11-17 至 11-23 … ✔\n2. “找出失败最多的那天” — 11-19（周三），10 笔 ✔\n3. “当天成功支付的销售额” — 42,339.45 元 ✔\n4. “比上周同一天多了还是少了” — 11-12 为 31,402.35 元 ✔\n5. “差多少钱” — 多了 10,937.10 元（+34.8%）✔\n所有子项均已落实，无待补缺口。")],
    ],
    SRC(("实测", f"第 144、156 号 context 消息，{DUMP}"), ("源码", C("runtime/stream_answer_turn.py:281-290") + " · " + C(":57") + " @5e6c490")),
)
author(
    "s6",
    "s6-3",
    [
        ["输入", P("模型步骤 #23 再次调用 final_answer（completion=complete，mode=evidence）")],
        ["核心逻辑", P("复核已做过，不再追加；Runtime 记下交付方式，切换到流式回答（streaming = True）")],
        ["输出", PRE('{"status":"ready","completion":"complete","mode":"evidence"}')],
    ],
    SRC(("实测", f"第 157 号 context 消息，{DUMP}"), ("源码", C("runtime/stream_answer_turn.py:291-295") + " @5e6c490")),
)
author(
    "s6",
    "s6-4",
    [
        ["输入（第 155 号 system 消息，节选）", P("“你是 Compass。请根据用户原问题和下面按序编号的已授权材料，直接写出最终回答。事实结论后使用对应的引用标记 ^[1]^、^[2]^……本阶段不调用工具，不输出回答 JSON。”") + P("材料按序编号：1 为用户原话，其后是各次查询结果。")],
        ["核心逻辑", UL("单独一次生成调用（#25），不带工具", "引用编号对应材料序号，只能引用材料实际支持的内容", "输入 12,687 tokens，输出 202 tokens，用时 4.35 秒")],
        ["输出（最终回答原文）", PRE("1. 2025 年 11 月 17 号那周（11/17–11/23）失败最多的一天是 2025-11-19（周三），当天支付失败 10 笔；其次为 11-18（周二）8 笔、11-17（周一）7 笔 ^[3]。\n2. 当天（2025-11-19）成功支付销售额：4,233,945 分 = 42,339.45 元 ^[5]。\n3. 上周同一天即 2025-11-12（周三）成功支付销售额：3,140,235 分 = 31,402.35 元 ^[8]。\n4. 对比：42,339.45 − 31,402.35 = 多了 10,937.10 元，环比增长约 +34.8%。")],
    ],
    SRC(("实测", f"第 155 号消息与步骤 25，{DUMP}")),
)
author(
    "s6",
    "s6-5",
    [
        ["输入", P("最终回答写完")],
        ["核心逻辑", P("Run 写终态，推送 run.upsert 与消息事件；前端经 streamUrl 收到完整回答")],
        ["输出", PRE("status       completed\nstarted_at   03:08:09.423\nfinished_at  03:10:58.435\nactive_ms    167733")],
    ],
    SRC(("实测", "agent_run（Run 5036e40e）")),
)

# ---------------- 阶段 7
migrate("s7", {"s7-1": ("n09", "追问为示意"), "s7-2": ("n10", ""), "s7-3": ("n11", "")})
for n in PAGES["s7"]["nodes"]:
    if n["id"] == "s7-1":
        n["foot"] += f"<span><span class=\"ev ev-real\">实测</span> 2026-12-06 在当前代码上补跑这句追问，Run f22689c1 在路由前失败，没有走到这里（{NEWRUNS}）</span>"
PAGES["s7"]["sections"] = [
    dict(id="governance", title="治理线：口径怎么生效", toc="治理线", html=leg_section("02", "治理线：口径怎么生效", renum=False) + P('迁自 <a href="{NOTE22}02-主脉络.html">02 主脉络</a>“治理线”。')),
]
PAGES["s7"]["topics"] = []

# ---------------- 收尾：精简卡片不再挂“待迁入”
for _p in PAGES.values():
    for _n in _p.get("nodes", []):
        _n.pop("later", None)
for t in PAGES["s4"].get("topics", []):
    if t["title"] == "06 相对时间解析":
        t.update(title="06 相对时间解析 · 改进建议", kind="改进方案", desc="现状部分已迁入 4.2.6 时间参数；这里只留改进设想。")
for n in PAGES["s7"]["nodes"]:
    if n["id"] in ("s7-4", "s7-5", "s7-6"):
        n["compact"] += P("流程细节见本页“治理线：口径怎么生效”。")

# ---------------- 总图：四次实测运行
facts = PAGES["index"]["sections"][0]
facts["html"] = facts["html"].replace(
    P(f"四次运行的对比与“终止待核对”的排查记录，暂时仍在 {OLD03} 的“实测 trace”一节，第 2 步迁入。证据：{TRACE}。"), ""
)
PAGES["index"]["sections"].append(
    dict(id="runs", title="四次实测运行（2026-12-05）", toc="四次运行", html=leg_section("03", "实测 trace：模型实际怎么走的") + P(f"迁自 {OLD03}“实测 trace”。证据：{TRACE}。"))
)


# ---------------- 审计修正（2026-12-06，见 _build/c01_audit.py）与全链路实录（_build/realchain.py）
import c01_audit  # noqa: E402
import realchain  # noqa: E402

c01_audit.apply(PAGES)
import newrun  # noqa: E402

newrun.apply(PAGES)

_TRACES = [
    (
        "trace",
        "c6fb3db9",
        "0-全链路实录.html",
        "实录 · 案例 Run",
        "Run c6fb3db9 逐步实录（案例 Run，2026-12-07 带 Langfuse 重跑）",
        "代码 d6b45ee，会话 f2ed3691；每次模型调用的完整请求帧见 "
        '<a href="{EV}run-c6fb3db9-frames.json">run-c6fb3db9-frames.json</a>，三方核对见 '
        '<a href="{EV}trace-c6fb3db9/README.md">trace-c6fb3db9/</a>。',
        '<ul><li><b>阶段 5 人工确认</b>：没有确认卡，agent_wait 为 0。</li>'
        "<li><b>阶段 7 治理与沉淀</b>：本 Run 没有触发。</li></ul>",
    ),
    (
        "trace-1734",
        "1734fae1",
        "0b-追问实录-1734fae1.html",
        "实录 · 追问",
        "Run 1734fae1 逐步实录（追问：存成指标并送审）",
        "代码 baa5fbf + verify_open 修复（运行时为未提交改动，现已提交为 d6b45ee），会话 12925aaf；该会话上一轮是重跑同一题的 Run 1a8851ca，"
        '证据 <a href="{EV}run-1a8851ca-dump.json">run-1a8851ca-dump.json</a>。注意它和案例 Run 不在同一会话、同一代码版本。',
        "",
        '<p><span class="ev ev-real">实测</span> 本 Run 没有调用 database_query；卡片 1 选中的结果 87d71ce1 是同会话上一轮 Run 1a8851ca 的查询结果（按天统计失败笔数），'
        '见 <a href="{EV}followup-db-facts.json">followup-db-facts.json</a>。草稿卡批准时 code、name、domain 必须非空（decisions.py:194-199 @baa5fbf），'
        "模型给的字段里没有 domain：02:05 UTC 一次不带编辑的提交在库里没有决定记录，02:10 带 draftEdits {\"domain\": \"sales\"} 的提交被接受。"
        "Web 库里草稿的时区和负责人为空，所以校验报这两项。</p>",
    ),
    (
        "trace-5070",
        "e5070881",
        "0c-追问实录-e5070881.html",
        "实录 · 原会话追问",
        "Run e5070881 逐步实录（原会话追问，部分完成）",
        "代码 baa5fbf + verify_open 修复（运行时为未提交改动，现已提交为 d6b45ee），会话 30c89c06（与案例 Run 同一会话）。"
        '结果引用的归属见 <a href="{EV}followup-db-facts.json">followup-db-facts.json</a>。',
        "",
        '<p><span class="ev ev-real">实测</span> 会话历史（消息 16–36）来自两次 Run：16–34 是案例 Run 5036e40e 的提问、工具观察与回答；'
        "35–36 是 2026-12-06 16:03 UTC 失败的 Run f22689c1（提问与本问同文，36 为其“执行状态：failed”）。"
        "5 次存草稿都返回 semantic_reference_expired：前 4 次带的引用都是本 Run 自己的结果（3 个 database_query 的 open 结果、1 个 query_metric 的 result），第 5 次没带引用。"
        "这次 Run 留下了唯一一条 resolve → query_metric 的真实记录。</p>"
        '<p><span class="ev ev-infer">推断</span> 按源码 session_results（service.py:708-724 @5e6c490），存草稿只认本会话里已完成 Run 的未过期 open 结果：'
        "本 Run 当时还没完成，它自己的结果不算；上一轮 5036e40e 的结果已过 1 天保留期。所以没有可用结果。</p>",
    ),
]
for _key, _id8, _file, _crumb, _title, _src, _absent, *_notes in _TRACES:
    _secs, _st = realchain.sections(_id8, extra_source=_src, absent=_absent, notes=(_notes[0] if _notes else ""))
    PAGES[_key] = dict(
        file=_file,
        parent="index",
        crumb=_crumb,
        level="L1 实录",
        eyebrow="CASE 01 · 常规案例 · 全链路实录",
        title=_title,
        subtitle="每一行都从数据库导出的记录生成，按发生顺序排列",
        lead="这一页回答“这个 Run 实际上调用了什么”：谁调用了谁、模型每一轮看到了哪些消息、调了哪个工具、拿回了什么。各阶段页里的讲解如果和本页不一致，以本页为准。",
        sections=_secs,
    )
    if _id8 != newrun.ID8:
        PAGES[_key]["banner"] = [
            ("账号", "销售部教学账号（租户 101 远山零售）"),
            ("Run", f"{_id8} · {_st['question'][:16]}…"),
            ("模型", "deepseek-v4-pro"),
            ("代码", "baa5fbf + verify_open 修复（运行时为未提交改动，现已提交为 d6b45ee）"),
            ("注意", "旧会话的追问，不是案例 Run c6fb3db9；它追问的是旧 Run 5036e40e 那一轮"),
        ]
# 审核状态：全局层（总图与实录）先审；阶段页及以下标“待审核”，按需逐页处理，避免反复多轮修改
GLOBAL_PAGES = {"index", "trace", "trace-1734", "trace-5070"}
for _k, _p in PAGES.items():
    if _k not in GLOBAL_PAGES:
        _p["review"] = "pending"
PAGES["index"].setdefault("callouts", []).insert(
    0,
    '<div class="callout"><p><b>先看真实调用（由数据库导出的记录逐条生成）：</b>'
    '<a href="0-全链路实录.html">案例 Run c6fb3db9</a>（2026-12-07，带 Langfuse 重跑）。'
    '旧会话的两次追问另有实录：<a href="0b-追问实录-1734fae1.html">Run 1734fae1</a>（两张确认卡、存成草稿）、'
    '<a href="0c-追问实录-e5070881.html">Run e5070881</a>（部分完成），它们追问的是旧 Run 5036e40e，不属于本案例 Run。'
    "下面的阶段卡片是对这些记录的讲解。阶段页和更下层的页面目前标为“待审核”，全局层确认后再逐页审。</p></div>",
)


CASE = dict(
    no="01",
    type="常规案例",
    dir="01-常规案例-支付失败峰值日对比",
    label="常规案例 · 支付失败峰值日对比",
    name="支付失败最多的那天，成功支付销售额比上周同日差多少",
    summary="一句经营分析提问，一个 Run 给出对比结论；追问把临时结果存成指标草稿，送审需要另有权限的人完成。",
    facts=[
        "真实 Run c6fb3db9 · 2026-12-07 · deepseek-v4-pro（带 Langfuse 重跑）",
        "阶段 1、3 是确定性代码，阶段 2 有一次分类调用，模型从阶段 4 开始自主选工具",
        "案例 Run 只用了 database_query；语义工具的真实调用来自旧会话的两次追问 Run",
        "追问 Run 1734fae1：两张确认卡都批准，草稿已建，校验未过，没有送审工具",
        "题目出处：课程课堂演示题，只作来源记录",
    ],
    banner=[
        ("账号", "销售部教学账号（租户 101 远山零售）"),
        ("Run", "c6fb3db9 · 2026-12-07 06:52 UTC · main"),
        ("模型", "deepseek-v4-pro"),
        ("追问", "旧会话：存成指标并送审，Run 1734fae1 实测（两张确认卡，停在草稿）"),
        ("代码", "d6b45ee（总图与阶段 3）；其余阶段页仍按旧 Run 的 5e6c490"),
    ],
    pages=PAGES,
)

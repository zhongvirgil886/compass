"""7 个阶段的通用说明：这个阶段一般做什么。各案例共用，案例专属的值写在 cases/ 里。

lessons 一栏按课程标题与代码模块对应，属于推断，页面上会标注。
code 一栏的路径相对 apps/agent/src/compass_agent/（Web 代码另注 web/ 前缀）。
"""

STAGES = {
    "s1": {
        "num": "1",
        "name": "受理与调度",
        "one_line": "接住一次提问，固定本次要用的版本，排队等 worker 领取。",
        "does": (
            "<p>用户发出一句话后，Agent 先做准入（幂等、积压上限），再在<b>一个数据库事务</b>里写下会话、Run、消息、队列任务、"
            "发件箱和命令记录。同时把这次 Run 要用的东西<b>钉住</b>：身份与时区、预算与时限、PromptOps 提示词代次、语义发布清单。"
            "之后无论恢复、重试还是换实例接管，都从这份快照读，不再读请求。事务提交后，worker 按并发上限领取任务，Run 进入 running。</p>"
            "<p>这个阶段模型还没有出场，全部是确定性代码。</p>"
        ),
        "lessons": "第 19 课持久运行、第 20 课异步调度与多副本接管、第 21 课 PromptOps 固定代次、第 22 课固定语义清单",
        "code": "<code>runtime/store.py</code> · <code>runtime/run_scheduler.py</code> · <code>context_runtime/pipeline.py</code> · <code>semantic/client.py</code>",
    },
    "s2": {
        "num": "2",
        "name": "意图识别与路由",
        "one_line": "判断这句话属于哪个场景、要交付成什么、用哪个模型。",
        "does": (
            "<p>分类器读原话和场景目录，从固定的场景清单里挑一个 <code>scene_id</code>，同时判断交付形式和这一轮可能要用的可选工具。"
            "输出被 JSON Schema 的 enum 限死，写不出目录外的值。拿到场景之后，难度、回答模式等属性由代码查表得到，"
            "选模和回答提示词也由代码决定。命中场景的 SOP 交给下一阶段装配。</p>"
            "<p>模型在这里只做一次结构化分类调用，不调用任何业务工具。</p>"
        ),
        "lessons": "第 17 课混合编排、第 21 课系统提示词（路由版本记为 lesson12-flow-1，源自更早的课次）",
        "code": "<code>routing/service.py</code> · <code>routing/intent.py</code> · <code>routing/dictionary.py</code> · <code>context_runtime/classifier.py</code>",
    },
    "s3": {
        "num": "3",
        "name": "上下文装配",
        "one_line": "在第一次业务模型调用前，拼好 system、user、tools 三个通道。",
        "does": (
            "<p>装配器按三个通道准备首次业务调用：<b>system</b> 放基础角色、规则、命中场景的 SOP 和本轮运行环境；"
            "<b>user</b> 放原话和预读的业务上下文，例如第 22 课的语义首包（可见术语、相关指标、初步解析结果）；"
            "<b>tools</b> 放这次能用的工具声明，取当前授权、任务阶段和已注册可用三者的交集。"
            "工具声明在工作循环内保持字节不变，以保护前缀缓存。</p>"
        ),
        "lessons": "第 21 课 ContextRuntime、第 22 课语义首包、第 24 课动态上下文选择、第 27 课工具动态组装、第 28 课 ToolSearch",
        "code": "<code>context_runtime/pipeline.py</code> · <code>context_runtime/tool_assembly.py</code> · <code>context_runtime/semantics.py</code> · <code>web/…/semantic/runtime.ts</code>",
    },
    "s4": {
        "num": "4",
        "name": "模型–工具循环",
        "one_line": "模型每轮决定调用哪些工具，Runtime 校验并执行，结果回填后再问模型。",
        "does": (
            "<p>这是 Agent 自主决策的部分。每一轮：模型返回工具调用 → Dispatcher 校验权限、参数和策略后执行 → "
            "结果作为 tool 消息回填，并记一条上下文历史 → 再次调用模型。调用顺序由模型决定，代码只保证它选了之后的权限、版本和计算正确。"
            "业务能力都挂在这里：开放 SQL、第 22 课的语义工具链、知识检索、Skill、MCP 工具等。</p>"
        ),
        "lessons": "第 15 课执行内核、第 16 课受控自主执行、第 18 课统一工具执行；业务分支：第 22 课语义层、第 23 课知识检索、第 29–30 课 Skill、第 31 课 MCP 网关",
        "code": "<code>runtime/turn.py</code> · <code>harness/executor.py</code> · <code>tools/dispatcher.py</code> · <code>context_runtime/history.py</code>",
    },
    "s5": {
        "num": "5",
        "name": "人工确认与持久等待",
        "one_line": "需要用户拍板时，Run 暂停并持久保存，用户决定后从原处恢复。",
        "does": (
            "<p>有些工具调用在执行前必须由用户确认，例如选择指标口径、保存指标草稿、送审。工具的 <code>prepare_approval</code> 判定需要确认后，"
            "Runtime 写入一条持久等待，Run 进入 waiting，前端出现卡片。用户提交决定后，Run 从同一步恢复，取回这次决定再执行。"
            "等待期间进程重启或换实例都从持久记录恢复；等待有效期 15 分钟，过期后失效。</p>"
        ),
        "lessons": "第 19 课 Checkpoint 与 HITL、第 22 课选择卡 / 草稿卡 / 送审卡",
        "code": "<code>semantic/tool.py</code> prepare_approval · <code>runtime/hitl.py</code> · <code>runtime/commands.py</code>",
    },
    "s6": {
        "num": "6",
        "name": "交付与校验",
        "one_line": "模型宣布可以交付，经复核后流式生成带引用的最终回答。",
        "does": (
            "<p>模型调用 <code>final_answer</code> 声明交付方式与完成度。按 PromptOps 配置，第一次声明后可能追加一轮完成复核，"
            "让模型逐项对照原问题检查；通过后进入流式回答，结论绑定查询证据并带引用角标。交付前还会复核来源权限。最后 Run 进入终态。</p>"
        ),
        "lessons": "第 16 课受控自主执行、第 21 课答题协议；证据与校验在第 22–26 课逐步加强（按课名推断）",
        "code": "<code>runtime/stream_answer_turn.py</code> · <code>context_runtime/answer_verification.py</code> · <code>runtime/answer_publication.py</code>",
    },
    "s7": {
        "num": "7",
        "name": "治理与沉淀",
        "one_line": "Run 之外：口径的建、改、审、发，决定下一个 Run 能用到什么。",
        "does": (
            "<p>这一阶段发生在 Run 之外，由 Web 负责。指标定义保存后在所选范围内生效；执行绑定（审核过的 SQL 模板）另走"
            "试算 → 业务评审 → 数据审批 → 发布。发布在分区指针锁内追加新一代清单，正在跑的 Run 不受影响，"
            "下一个 Run 在阶段 1 受理时固定新清单。Chat 里沉淀出的草稿、修订和送审，最终也汇入这条流程。</p>"
        ),
        "lessons": "第 22 课治理线与权限线；第 30 课自我演进（按课名推断）",
        "code": "<code>web/…/semantic/governance.ts</code> · <code>web/…/semantic/drafts.ts</code> · <code>web/…/semantic/asset-grants.ts</code>",
    },
}

ORDER = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]

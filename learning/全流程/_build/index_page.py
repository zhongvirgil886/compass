"""案例目录页（learning/全流程/index.html）的内容。"""

TOC = [("cases", "案例"), ("framework", "7 个阶段"), ("bylesson", "按课次查"), ("howto", "怎么读")]


def render(cases, stages, esc):
    from stages import ORDER

    cards = []
    for c in cases:
        facts = "".join(f"<li>{f}</li>" for f in c["facts"])
        cards.append(
            f'<a class="card" href="cases/{esc(c["dir"])}/index.html">'
            f'<span class="kicker">CASE {esc(c["no"])} · {esc(c["type"])}</span>'
            f'<h3>{esc(c["name"])}</h3><p>{c["summary"]}</p><ul>{facts}</ul>'
            '<span class="go">进入全流程总图 →</span></a>'
        )
    cards.append(
        '<div class="card todo"><span class="kicker">更多案例类型</span><h3>待讨论</h3>'
        "<p>其他案例类型以后再一起确定，每种类型复用同一套 7 阶段框架，"
        "只替换各阶段的真实值和需要展开的分支。</p></div>"
    )

    rows = []
    for k in ORDER:
        s = stages[k]
        rows.append(
            f'<tr><td>{s["num"]} {esc(s["name"])}</td><td>{esc(s["one_line"])}</td>'
            f'<td>{s["lessons"]}</td><td>{s["code"]}</td></tr>'
        )

    return f"""
<section class="hero">
  <div class="eyebrow">COMPASS · 一次 Run 的全流程<span class="level">目录</span></div>
  <h1>一个问题在 Compass 里怎么走完<span>按案例类型拆解，每个案例从总图逐层点进去</span></h1>
  <p class="lead">每一课都在给同一条链路加能力。这里把一次 Run 拆成 7 个阶段，用真实案例填值：
  先看总图上每个阶段的输入、输出和核心逻辑，再点进某个阶段看它的子环节，需要时继续往下展开。
  课次笔记（例如第 22 课）里的专题内容挂在对应阶段下面。</p>
</section>

<h2 id="cases">案例</h2>
<p>案例按类型组织。目前只有第一个案例，它是一次常规的经营分析提问：一句话、一个 Run，再加同一会话里的一次追问。</p>
<div class="cards">{"".join(cards)}</div>

<h2 id="framework">7 个阶段的通用框架</h2>
<p>阶段划分对照 Agent 源码确定，各案例共用。下表是每个阶段一般做什么；“相关课次”按课程标题与代码模块对应，
<span class="ev ev-infer">推断</span>，学到对应课次时再核对。代码路径相对 <code>apps/agent/src/compass_agent/</code>。</p>
<div class="table-wrap"><table>
<thead><tr><th>阶段</th><th>一般做什么</th><th>相关课次</th><th>主要代码</th></tr></thead>
<tbody>{"".join(rows)}</tbody></table></div>

<h2 id="bylesson">按课次查</h2>
<p>流程按运行时代码划分，课次是挂在各阶段上的能力，一课常常横跨几个阶段。想按课复习时，打开
<a href="lessons.html">课次 × 阶段对照表</a>：每格列出某一课在某个阶段对应的节点，由节点上的“原文出处”反向生成。
每个节点卡片底部也标了原文章节，阶段页末尾有汇总的“原文阅读清单”。</p>

<h2 id="howto">怎么读</h2>
<div class="two">
<div class="panel"><h3>三层下钻</h3><ul>
<li><b>L0 总图</b>：一个案例的 7 个阶段，每个阶段写全局的输入、核心逻辑、输出。</li>
<li><b>L1 阶段页</b>：某个阶段的子环节流程图和说明，例如“2 意图识别与路由”下的 2.1–2.8。</li>
<li><b>L2 及以下</b>：按需展开，例如 4.2 语义层工具链、各工具的内部调用链、时间参数怎么落到 SQL。</li>
<li><b>全链路实录</b>：每个案例总图顶部有实录页，由数据库导出的记录逐条生成，列出每次模型调用的输入消息、工具调用与返回。讲解和实录不一致时以实录为准。</li>
<li>流程图里的节点都能点；顶部路径可以逐层返回，页尾有上一个 / 下一个。</li>
</ul></div>
<div class="panel"><h3>来源标签</h3>
<p class="legend"><span class="ev ev-real">实测</span>本地真实 Run 或接口返回，写明 Run 编号或证据文件</p>
<p class="legend"><span class="ev ev-code">源码</span>按代码还原，写明文件和行号</p>
<p class="legend"><span class="ev ev-demo">示意</span>按代码路径演示，没有真实运行过</p>
<p class="legend"><span class="ev ev-infer">推断</span>根据现有材料推测，待核实</p>
<p class="legend"><span class="ev ev-infer">未核实</span>页面写到、但没有导出证据的说法</p>
<p class="legend"><span class="ev ev-skip">本次未触发</span>这个案例里没有走到的分支</p>
<p class="legend"><span class="ev ev-raw">原文</span>课程原文章节，点开直接跳到对应段落</p>
<p>现状和改进方案分开放：改进设想只出现在各页末尾的“专题与改进方案”里，不画进流程图。
证据文件在 <a href="evidence/">evidence/</a>。</p>
</div>
</div>
"""

"""写案例数据时用的小工具：把常见结构拼成 HTML 片段。"""

import html as _html
import re


def esc(s):
    return _html.escape(str(s), quote=False)


def P(*parts):
    return "".join(f"<p>{x}</p>" for x in parts)


def PRE(text):
    return f"<pre>{esc(text)}</pre>"


def UL(*items):
    return "<ul>" + "".join(f"<li>{x}</li>" for x in items) + "</ul>"


def OL(*items):
    return "<ol>" + "".join(f"<li>{x}</li>" for x in items) + "</ol>"


def C(s):
    return f"<code>{esc(s)}</code>"


def SRC(*items):
    """节点卡片底部的来源行：每项为 (标签, 内容HTML)。标签：实测、源码、示意、推断、接口实测、未核实。"""
    cls = {"实测": "ev-real", "接口实测": "ev-real", "源码": "ev-code", "示意": "ev-demo", "推断": "ev-infer", "未核实": "ev-infer"}
    return "".join(f'<span><span class="ev {cls[k]}">{k}</span> {v}</span>' for k, v in items)


def TABLE(head, rows, cls=""):
    th = "".join(f"<th>{h}</th>" for h in head)
    if "kv" in cls.split():
        # 窄屏时每行竖排，用 data-label 显示列名
        labels = [esc(re.sub(r"<[^>]+>", "", str(h))) for h in head]
        body = "".join("<tr>" + "".join(f'<td data-label="{labels[i]}">{c}</td>' for i, c in enumerate(r)) + "</tr>" for r in rows)
    else:
        body = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows)
    c = f' class="{cls}"' if cls else ""
    return f'<div class="table-wrap"><table{c}><thead><tr>{th}</tr></thead><tbody>{body}</tbody></table></div>'


# ---------------------------------------------------------------- 旧笔记片段（extract_legacy.py 拆出）

import json as _json
import re as _re
from pathlib import Path as _Path

_LEGACY = _Path(__file__).resolve().parent / "legacy"

# 旧 03 页节点编号 → 新结构编号
RENUMBER = [
    ("00.3–00.5", "1.3–1.5"),
    ("00.6", "1.6"),
    ("00.2", "1.2"),
    ("（见 03）", "（见 4.2.1）"),
    ("03 的 Web 检索", "4.2.1 的 Web 检索"),
    ("03 的搜索结果", "4.2.1 的搜索结果"),
    ("01.4", "2.4"),
    ("01.2", "2.2"),
    ("01.1", "2.1"),
    ("01.5", "2.5"),
    ("08/09", "4.2.5 与 7.1"),
    ("06、07", "4.2.3、4.2.4"),
    ("FIG. 02 的选择卡分支", "下方“resolve 的七种返回”里的选择卡分支"),
    ("04 的 open 引用", "4.1 的 open 引用"),
    ("首包装配（00–02）是确定执行的", "首包装配（阶段 1–3）是确定执行的"),
    ("03–07 由模型自主决定", "阶段 4 里调用哪些工具由模型自主决定"),
    ("07 的 query_ref", "4.2.4 的 query_ref"),
    ("（03 查过）", "（4.2.1 的接口实测确认过）"),
    ("08 提名之后", "4.2.5 提名之后"),
    ("像 09 那样", "像 7.1 那样"),
    ("06 走的是最顺的一支", "4.2.3 走的是最顺的一支"),
]


def renumber(html):
    for a, b in RENUMBER:
        html = html.replace(a, b)
    return html


def legacy(name):
    return _json.loads((_LEGACY / f"{name}.json").read_text(encoding="utf-8"))


def plain(html):
    return _re.sub(r"<[^>]+>", "", html).strip()


def leg_node(nid, **override):
    """取旧 03 页节点的 cells / foot / extra，编号换成新结构。"""
    n = legacy("03")["nodes"][nid]
    out = dict(
        cells=[[renumber(h), renumber(c)] for h, c in n["cells"]],
        foot=renumber(n["foot"]),
        extra=renumber(n["extra"]),
        card_title=n["title"],
    )
    out.update(override)
    return out


def leg_section(name, title, renum=True):
    html = legacy(name)["sections"][title]
    return renumber(html) if renum else html

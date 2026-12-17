#!/usr/bin/env python3
"""全流程笔记生成器。

用法（在任意目录执行）：
    python3 learning/全流程/_build/build.py

数据与生成逻辑分开：
- stages.py         7 个阶段的通用说明（各案例共用）
- index_page.py     案例目录页的内容
- cases/c*.py       每个案例一份数据：CASE = {...}，包含各层页面与节点
本文件只负责把数据渲染成离线 HTML：流程图（SVG，节点可点击）、节点卡片、
路径导航、上一个 / 下一个。页面之间全部使用相对路径，file:// 可直接打开。

数据里的 HTML 片段可以使用以下占位符，按页面所在层级替换成相对路径：
    {ROOT}    全流程根目录，例如 ../../
    {EV}      证据目录，例如 ../../evidence/
    {NOTE22}  第 22 课旧笔记目录
"""

from __future__ import annotations

import html
import importlib
import pkgutil
import re
import sys
from pathlib import Path

BUILD = Path(__file__).resolve().parent
ROOT = BUILD.parent
sys.path.insert(0, str(BUILD))

import index_page  # noqa: E402
import stages  # noqa: E402

FAM = {
    "prep": ("#5b6f65", "系统准备"),
    "loop": ("#1f4f3f", "模型–工具循环"),
    "search": ("#426e60", "语义检索"),
    "open": ("#8a6d2f", "开放查询"),
    "exec": ("#1f4f3f", "解析与正式执行"),
    "wait": ("#9a7a32", "人工确认"),
    "deliver": ("#2f6a5a", "交付"),
    "gov": ("#8b5e3c", "治理与沉淀"),
}
EV = {
    "real": ("ev-real", "实测"),
    "api": ("ev-real", "接口实测"),
    "code": ("ev-code", "源码"),
    "demo": ("ev-demo", "示意"),
    "infer": ("ev-infer", "推断"),
    "skip": ("ev-skip", "本次未触发"),
    "pend": ("ev-pend", "第 2 步迁入"),
}
DOCS = {
    "technical-design": "技术方案",
    "intent-taxonomy": "意图分类",
    "hitl-design": "HITL 设计",
    "promptops-design": "PromptOps 设计",
    "retail-semantic-assets": "零售语义资产",
    "vector-search": "向量检索",
    "prompt-design": "提示词设计",
    "tool-contracts": "工具契约",
}
ALL_LESSONS = [str(n) for n in range(11, 33)]
RAW_LESSONS = {str(n) for n in range(11, 30)}  # learning/raw 镜像（2026-12-04 同步）包含的课次


def ref_href(r):
    tail = f'#{r["anchor"]}' if r.get("anchor") else ""
    return f'{{RAW}}site/resources/lessons/{r["lesson"]}/{r["doc"]}.html{tail}'


def ref_label(r):
    return f'第 {r["lesson"]} 课 · {DOCS.get(r["doc"], r["doc"])} › {r["title"]}'


def render_refs(refs):
    if not refs:
        return ""
    items = "；".join(
        f'<a href="{esc(ref_href(r))}">{esc(ref_label(r))}</a>' + (f'（{r["why"]}）' if r.get("why") else "")
        for r in refs
    )
    return f'<span class="refs"><span class="ev ev-raw">原文</span> {items}</span>'


STATUS_STYLE = {
    # status: (fill, stroke, dashed)
    "real": ("#ffffff", "#9fbf94", False),
    "code": ("#ffffff", "#a9bccb", False),
    "demo": ("#fffdf6", "#c9b37a", True),
    "skip": ("#fbfbfa", "#b9c1bc", True),
}
GROUP_TONE = {
    "prep": ("#f4f7f2", "#d2ddd2", False),
    "model": ("#eef4f1", "#bdd1c4", False),
    "outside": ("#fbf7f1", "#d8c3a8", True),
    "plain": ("#f8faf7", "#dce4db", False),
}


def esc(s: str) -> str:
    return html.escape(str(s), quote=True)


# ---------------------------------------------------------------- text metrics


def text_width(s: str, size: float) -> float:
    w = 0.0
    for ch in s:
        if ord(ch) >= 0x2E80:
            w += size
        elif ch == " ":
            w += size * 0.32
        else:
            w += size * 0.58
    return w


def wrap(s: str, maxw: float, size: float) -> list[str]:
    tokens = re.findall(r"[A-Za-z0-9_.\-/:%+#@\[\]{}()=<>\"'*~]+|\s+|.", s)
    lines, cur = [], ""
    for t in tokens:
        if text_width(cur + t, size) <= maxw or not cur:
            cur += t
            continue
        lines.append(cur.rstrip())
        cur = t.lstrip()
    if cur.strip():
        lines.append(cur.rstrip())
    return lines or [""]


# ---------------------------------------------------------------- flow chart


def render_flow(page: dict, nodes: dict, fig_id: str) -> str:
    flow = page["figure"]["flow"]
    W = flow.get("box_w", 206)
    G = flow.get("gap_x", 30)
    GY = flow.get("gap_y", 80)
    cols = flow["cols"]
    ids = [n["id"] for n in page["nodes"] if "pos" in n]
    if "edges" not in flow:
        flow["edges"] = [(a, b) for a, b in zip(ids, ids[1:])]
    boxes = {}
    need_h = flow.get("box_h", 0)
    for i in ids:
        n = nodes[i]
        title_lines = wrap(n["title"], W - 62, 15)
        body = []
        for line in n.get("box", []):
            body += wrap(line, W - 26, 12.5)
        boxes[i] = (title_lines, body)
        need_h = max(need_h, 40 + 20 * len(title_lines) + 19 * len(body) + 26)
    H = need_h
    banner = flow.get("banner")
    has_groups = bool(flow.get("groups"))
    top = 18
    if banner:
        btext = wrap(banner["text"], cols * W + (cols - 1) * G - 40, 14)
        banner_h = 46 + 21 * len(btext)
        top += banner_h + 34
    top += 44 if has_groups else 12
    rows = max(nodes[i]["pos"][0] for i in ids) + 1
    width = 48 + cols * W + (cols - 1) * G
    col_x = [24 + c * (W + G) for c in range(cols)]
    row_y = [top + r * (H + GY) for r in range(rows)]
    below = any(len(e) > 2 and e[2].get("route") == "below" for e in flow.get("edges", []))
    height = row_y[-1] + H + (78 if below else 30)

    def geo(i):
        r, c = nodes[i]["pos"]
        x, y = col_x[c], row_y[r]
        return {"x": x, "y": y, "r": x + W, "b": y + H, "cx": x + W / 2, "cy": y + H / 2, "row": r, "col": c}

    out = []
    out.append(f'<rect width="{width}" height="{height}" fill="#fff"/>')
    if banner:
        bw = width - 48
        out.append(f'<rect x="24" y="16" width="{bw}" height="{banner_h}" rx="10" fill="#f6f8f3" stroke="#d2ddd2"/>')
        out.append(f'<text x="42" y="42" class="heading">{esc(banner["title"])}</text>')
        for k, t in enumerate(btext):
            out.append(f'<text x="42" y="{68 + 21 * k}">{esc(t)}</text>')
    for g in flow.get("groups", []):
        (r0, c0), (r1, c1) = g["cells"]
        fill, stroke, dashed = GROUP_TONE[g.get("tone", "plain")]
        x = col_x[c0] - 12
        y = row_y[r0] - 40
        w = col_x[c1] + W + 12 - x
        h = row_y[r1] + H + 12 - y
        dash = ' stroke-dasharray="6 4"' if dashed else ""
        out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill}" stroke="{stroke}"{dash}/>')
        out.append(f'<text x="{x + 14}" y="{y + 22}" class="glabel">{esc(g["label"])}</text>')

    labels = []

    def label(x, y, text, anchor="middle"):
        tw = text_width(text, 12) + 10
        lx = x - tw / 2 if anchor == "middle" else (x if anchor == "start" else x - tw)
        labels.append(
            f'<rect x="{lx:.1f}" y="{y - 13:.1f}" width="{tw:.1f}" height="18" rx="4" fill="#fff" opacity="0.92"/>'
            f'<text x="{lx + 5:.1f}" y="{y:.1f}" class="elabel">{esc(text)}</text>'
        )

    edges = []
    if banner and flow.get("banner_to"):
        g = geo(flow["banner_to"])
        edges.append(f'<path d="M{g["cx"]} {16 + banner_h} V{g["y"] - (42 if has_groups else 2)}" class="line"/>')
    for e in flow.get("edges", []):
        s, d = e[0], e[1]
        o = e[2] if len(e) > 2 else {}
        cls = o.get("style", "line")
        a, b = geo(s), geo(d)
        lab = o.get("label")
        if o.get("route") == "loop":
            x1, x2 = a["x"] + W * 0.86, a["x"] + W * 0.6
            edges.append(f'<path d="M{x1} {a["y"]} C{x1} {a["y"] - 30}, {x2} {a["y"] - 30}, {x2} {a["y"] - 2}" class="{cls}"/>')
            if lab:
                label(x1 + 8, a["y"] - 14, lab, "start")
        elif o.get("route") == "below":
            yb = max(row_y) + H + 40
            edges.append(f'<path d="M{a["cx"]} {a["b"]} V{yb} H{b["cx"]} V{b["b"] + 2}" class="{cls}"/>')
            if lab:
                label((a["cx"] + b["cx"]) / 2, yb + 5, lab)
        elif a["row"] == b["row"]:
            if b["col"] > a["col"]:
                x1, x2 = a["r"], b["x"] - 2
            else:
                x1, x2 = a["x"], b["r"] + 2
            if o.get("bi"):
                edges.append(f'<path d="M{x1} {a["cy"] - 9} H{x2}" class="{cls}"/>')
                edges.append(f'<path d="M{x2} {a["cy"] + 9} H{x1 + (2 if x2 > x1 else -2)}" class="{cls}"/>')
            else:
                edges.append(f'<path d="M{x1} {a["cy"]} H{x2}" class="{cls}"/>')
            if lab:
                label((x1 + x2) / 2, a["cy"] - 14, lab)
        elif a["col"] == b["col"]:
            down = b["row"] > a["row"]
            y1, y2 = (a["b"], b["y"] - 2) if down else (a["y"], b["b"] + 2)
            if o.get("bi"):
                xl, xr = a["cx"] - 20, a["cx"] + 20
                edges.append(f'<path d="M{xl} {y1} V{y2}" class="{cls}"/>')
                edges.append(f'<path d="M{xr} {y2 + (-2 if down else 2)} V{y1 + (-2 if down else 2)}" class="{cls}"/>')
                if lab:
                    label(xl - 8, (y1 + y2) / 2 + 4, lab, "end")
                if o.get("label2"):
                    label(xr + 8, (y1 + y2) / 2 + 4, o["label2"], "start")
            else:
                edges.append(f'<path d="M{a["cx"]} {y1} V{y2}" class="{cls}"/>')
                if lab:
                    label(a["cx"] + 10, (y1 + y2) / 2 + 4, lab, "start")
        elif b["row"] == a["row"] + 1 and b["col"] < a["col"]:
            ym = a["b"] + GY / 2
            edges.append(f'<path d="M{a["cx"]} {a["b"]} V{ym} H{b["cx"]} V{b["y"] - 2}" class="{cls}"/>')
            if lab:
                label((a["cx"] + b["cx"]) / 2, ym - 6, lab)
        elif b["col"] > a["col"]:
            xm = a["r"] + G / 2
            edges.append(f'<path d="M{a["r"]} {a["cy"]} H{xm} V{b["cy"]} H{b["x"] - 2}" class="{cls}"/>')
            if lab:
                label(xm + 6, (a["cy"] + b["cy"]) / 2, lab, "start")
        else:
            xm = a["x"] - G / 2
            edges.append(f'<path d="M{a["x"]} {a["cy"]} H{xm} V{b["cy"]} H{b["r"] + 2}" class="{cls}"/>')
            if lab:
                label(xm - 6, (a["cy"] + b["cy"]) / 2, lab, "end")

    out += edges
    for i in ids:
        n = nodes[i]
        g = geo(i)
        title_lines, body = boxes[i]
        color = FAM[n.get("fam", "prep")][0]
        fill, stroke, dashed = STATUS_STYLE[n.get("status", "real")]
        dash = ' stroke-dasharray="6 4"' if dashed else ""
        href = n["_href"]
        tip = n.get("tip") or (n["title"] + (" · 进入下一层" if n.get("child") else " · 看说明"))
        out.append(f'<a href="{esc(href)}" class="node-link" aria-label="{esc(n["num"] + " " + tip)}">')
        out.append(f'<title>{esc(tip)}</title>')
        out.append(f'<rect class="box" x="{g["x"]}" y="{g["y"]}" width="{W}" height="{H}" rx="9" fill="{fill}" stroke="{stroke}" stroke-width="1.4"{dash}/>')
        out.append(f'<rect x="{g["x"]}" y="{g["y"]}" width="6" height="{H}" rx="3" fill="{color}"/>')
        bw = max(28, text_width(n["num"], 11.5) + 16)
        out.append(f'<rect x="{g["x"] + 16}" y="{g["y"] + 12}" width="{bw:.0f}" height="20" rx="10" fill="{color}"/>')
        out.append(f'<text x="{g["x"] + 16 + bw / 2:.1f}" y="{g["y"] + 27}" class="badge" text-anchor="middle">{esc(n["num"])}</text>')
        ty = g["y"] + 28
        for k, t in enumerate(title_lines):
            out.append(f'<text x="{g["x"] + 24 + bw:.0f}" y="{ty + 20 * k}" class="node-title">{esc(t)}</text>')
        by = g["y"] + 36 + 20 * len(title_lines) + 6
        for k, t in enumerate(body):
            out.append(f'<text x="{g["x"] + 16}" y="{by + 19 * k}" class="small">{esc(t)}</text>')
        tag = " · ".join(EV[e][1] for e in n.get("ev", []) if e != "pend")
        if tag:
            out.append(f'<text x="{g["r"] - 10}" y="{g["b"] - 10}" class="status" text-anchor="end" fill="{color}">{esc(tag)}</text>')
        if n.get("child"):
            out.append(f'<text x="{g["x"] + 16}" y="{g["b"] - 10}" class="status" fill="#245847">进入 ›</text>')
        out.append("</a>")
    out += labels
    title = page["figure"]["title"]
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" class="flow" role="group" '
        f'aria-label="{esc(title)}" style="width:{width}px;max-width:100%;height:auto">\n'
        "<defs>"
        '<marker id="ar" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#426e60"/></marker>'
        '<marker id="ar2" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#7d8f99"/></marker>'
        '<marker id="ar3" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#8a7a52"/></marker>'
        '<marker id="ar4" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#8b5e3c"/></marker>'
        "</defs>\n" + "\n".join(out) + "\n</svg>"
    )


# ---------------------------------------------------------------- page parts


def ev_badges(evs):
    return "".join(f'<span class="ev {EV[e][0]}">{EV[e][1]}</span>' for e in evs)


def render_node(n: dict) -> str:
    color, famname = FAM[n.get("fam", "prep")]
    head = (
        f'<div class="node-head"><span class="node-num" style="background:{color}">{esc(n["num"])}</span>'
        f'<span class="node-title">{n.get("card_title", esc(n["title"]))}</span>'
        f'<span class="fam">{esc(n.get("tag", famname))}</span>{ev_badges(n.get("ev", []))}</div>'
    )
    if n.get("cells"):
        body = '<div class="node-body">' + "".join(
            f'<div class="cell"><h4>{h}</h4>{c}</div>' for h, c in n["cells"]
        ) + "</div>"
        cls = "node"
    elif n.get("compact") is not None:
        body = f'<div class="node-sum">{n["compact"]}</div>'
        cls = "node compact"
    else:
        body = (
            '<div class="node-body">'
            f'<div class="cell"><h4>输入</h4>{n.get("input", "")}</div>'
            f'<div class="cell"><h4>核心逻辑</h4>{n.get("logic", "")}</div>'
            f'<div class="cell"><h4>输出</h4>{n.get("output", "")}</div>'
            "</div>"
        )
        cls = "node"
    foot = n.get("foot", "") + render_refs(n.get("refs"))
    enter = ""
    if n.get("child"):
        enter = f'<a class="node-enter" href="{esc(n["_href"])}">{esc(n.get("enter", "进入下一层"))} →</a>'
    elif n.get("later"):
        enter = f'<span class="node-enter later">{esc(n["later"])}</span>'
    if n.get("extra"):
        body += f'<div class="node-extra">{n["extra"]}</div>'
    if foot or enter:
        body += f'<div class="node-foot">{foot}{enter}</div>'
    if n.get("wide"):
        cls += " wide"
    return f'<article class="{cls}" id="{esc(n["id"])}">{head}{body}</article>'


def page_shell(*, title, brand_sub, toc, crumbs, body, depth):
    """样式与脚本的唯一源在 assets/，生成时内联进每个页面，单个文件拷到别处也能正常显示。"""
    rel = "../" * depth
    CSS = (ROOT / "assets" / "flow.css").read_text(encoding="utf-8")
    JS = (ROOT / "assets" / "flow.js").read_text(encoding="utf-8")
    toc_html = "".join(f'<a href="#{esc(a)}">{esc(t)}</a>' for a, t in toc)
    crumb_html = '<span class="sep">›</span>'.join(
        f'<a href="{esc(h)}">{esc(t)}</a>' if h else f'<span aria-current="page">{esc(t)}</span>' for t, h in crumbs
    )
    return f"""<!DOCTYPE html>
<html lang="zh-CN" class="no-js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<style>
{CSS}
</style>
</head>
<body>
<header class="topbar"><div class="topbar-inner">
  <a class="brand" href="{rel}index.html">Compass 全流程<span>{esc(brand_sub)}</span></a>
  <nav class="toc" aria-label="本页目录">{toc_html}</nav>
</div></header>
<nav class="crumbs" aria-label="路径">{crumb_html}</nav>
<main id="top">
{body}
</main>
<script>
{JS}
</script>
</body>
</html>
"""


def fill(s: str, depth: int) -> str:
    rel = "../" * depth
    return (
        s.replace("{ROOT}", rel)
        .replace("{EV}", rel + "evidence/")
        .replace("{NOTE22}", rel + "../笔记/L22-企业经营语义治理/")
        .replace("{RAW}", rel + "../raw/")
    )


# ---------------------------------------------------------------- case pages


def build_case(case: dict) -> list[Path]:
    pages = case["pages"]
    depth = 2  # cases/<dir>/
    written = []
    # resolve links
    for key, p in pages.items():
        p["_key"] = key
        for n in p.get("nodes", []):
            child = n.get("child")
            if child and child not in pages:
                raise SystemExit(f"{key}: node {n['id']} -> unknown page {child}")
            n["_href"] = pages[child]["file"] if child else "#" + n["id"]

    def chain(key):
        out = []
        while key:
            out.append(key)
            key = pages[key].get("parent")
        return list(reversed(out))

    for key, p in pages.items():
        nodes = {n["id"]: n for n in p.get("nodes", [])}
        crumbs = [("全流程", "../../index.html")]
        for k in chain(key):
            label = case["label"] if k == "index" else pages[k]["crumb"]
            crumbs.append((label, None if k == key else pages[k]["file"]))
        parts = []
        hero_title = p["title"] + (f'<span>{p["subtitle"]}</span>' if p.get("subtitle") else "")
        parts.append(
            f'<section class="hero"><div class="eyebrow">{esc(p["eyebrow"])}<span class="level">{esc(p["level"])}</span></div>'
            f"<h1>{hero_title}</h1>"
            + (f'<p class="lead">{p["lead"]}</p>' if p.get("lead") else "")
            + "</section>"
        )
        parts.append(
            '<div class="case-banner">'
            + "".join(f"<span><b>{esc(k)}</b> {v}</span>" for k, v in p.get("banner", case["banner"]))
            + "</div>"
        )
        if p.get("review") == "pending":
            parts.append(
                '<div class="banner-note review-pending"><b>待审核</b> 本页还没有按全局定稿逐条审核，'
                "讲解可能与真实记录不一致；涉及“实际发生了什么”时以总图顶部的全链路实录为准。"
                "全局层确认后再按阶段逐页审核。</div>"
            )
        toc = []
        st = p.get("stage")
        if st:
            g = stages.STAGES[st]
            parts.append(
                f'<section class="generic" id="generic"><h3>通用说明 · 阶段 {g["num"]} {esc(g["name"])}一般做什么</h3>'
                f'{g["does"]}<div class="meta"><span><b>相关课次</b> {g["lessons"]}</span>'
                f'<span><b>主要代码</b> {g["code"]}</span></div></section>'
            )
            toc.append(("generic", "通用说明"))
        for c in p.get("callouts", []):
            parts.append(c)
        if p.get("summary"):
            sm = p["summary"]
            parts.append(f'<h2 id="summary">{esc(sm["title"])}</h2>')
            parts.append('<div class="nodes">' + render_node(sm) + "</div>")
            toc.append(("summary", "本案例"))
        fig = p.get("figure")
        if fig:
            parts.append(
                f'<h2 id="fig">{esc(fig.get("h2", "流程图"))}</h2>'
                + (f'<p>{fig["intro"]}</p>' if fig.get("intro") else "")
                + f'<figure><div class="figure-bar"><span><small>{esc(fig["no"])}</small>{esc(fig["title"])}</span>'
                f'<span class="hint">{esc(fig.get("hint", "点击节点进入下一层"))}</span></div>'
                f'<div class="stage" tabindex="0" role="region" aria-label="流程图，可横向滚动">{render_flow(p, nodes, key)}</div>'
                + (f'<figcaption>{fig["caption"]}</figcaption>' if fig.get("caption") else "")
                + "</figure>"
            )
            toc.append(("fig", fig.get("toc", "流程图")))
        if p.get("nodes"):
            parts.append(f'<h2 id="nodes">{esc(p.get("nodes_title", "节点说明：输入、核心逻辑、输出"))}</h2>')
            if p.get("nodes_intro"):
                parts.append(f'<p>{p["nodes_intro"]}</p>')
            parts.append('<div class="nodes">' + "".join(render_node(n) for n in p["nodes"]) + "</div>")
            toc.append(("nodes", p.get("nodes_toc", "节点说明")))
        for s in p.get("sections", []):
            parts.append(f'<h2 id="{esc(s["id"])}">{esc(s["title"])}</h2>{s["html"]}')
            toc.append((s["id"], s.get("toc", s["title"])))
        page_refs = []
        for n in ([p["summary"]] if p.get("summary") else []) + p.get("nodes", []):
            for r in n.get("refs", []):
                page_refs.append((r, n))
        if page_refs:
            rows = []
            for r, n in page_refs:
                target = n["_href"] if n.get("child") and key == "index" else "#" + n["id"]
                rows.append(
                    f'<tr><td>第 {esc(r["lesson"])} 课</td><td><a href="{esc(ref_href(r))}">{esc(DOCS.get(r["doc"], r["doc"]))} › {esc(r["title"])}</a></td>'
                    f'<td><a href="{esc(target)}">{esc(n["num"])} {esc(n["title"] if not n["id"].startswith("summary-") else "本阶段")}</a></td>'
                    f'<td>{r.get("why", "")}</td><td>{esc(r.get("status", "按标题定位"))}</td></tr>'
                )
            parts.append(
                '<h2 id="reading">原文阅读清单</h2><p>本页节点对应的课程原文。状态为“按标题定位”的条目只核对了章节标题，'
                "深入到这个节点时再精读原文、与代码和真实记录交叉核对，并把状态改成“已核对”。</p>"
                '<div class="table-wrap"><table><thead><tr><th>课次</th><th>原文章节</th><th>对应节点</th><th>为什么读</th><th>状态</th></tr></thead>'
                f'<tbody>{"".join(rows)}</tbody></table></div>'
            )
            toc.append(("reading", "原文"))
        if p.get("topics"):
            items = "".join(
                f'<div class="topic"><b><a href="{esc(t["href"])}">{esc(t["title"])}</a></b>'
                f'<span class="ev {EV[t.get("ev", "demo")][0]}">{esc(t.get("kind", "专题"))}</span>'
                f'<span>{t["desc"]}</span></div>'
                for t in p["topics"]
            )
            parts.append(
                '<h2 id="topics">专题与改进方案</h2><p>下面是延伸专题和改进设想。标为“改进方案”或“含改进”的部分，'
                "Compass 当前代码没有实现，所以不画进上面的流程图。</p>"
                f'<div class="topics">{items}</div>'
            )
            toc.append(("topics", "专题"))
        if p.get("from_notes"):
            parts.append(
                '<p class="from"><span class="ev ev-pend">迁移来源</span> '
                + " · ".join(p["from_notes"])
                + "。第 2 步把这些旧笔记里的详细内容迁到本页的子环节卡片。</p>"
            )
        parts.append(pager(pages, key, case))
        body = fill("\n".join(parts), depth)
        title = (p["crumb"] + " · " if key != "index" else "") + case["label"]
        brand_sub = f'CASE {case["no"]} · {case["type"]}'
        html_out = page_shell(title=title, brand_sub=brand_sub, toc=toc, crumbs=crumbs, body=body, depth=depth)
        path = ROOT / "cases" / case["dir"] / p["file"]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(html_out, encoding="utf-8")
        written.append(path)
    return written


def pager(pages, key, case):
    p = pages[key]
    parent = p.get("parent")
    if parent is None:
        up = ("返回案例目录", "../../index.html", "全流程")
        sibs = [key]
    else:
        pp = pages[parent]
        up = (f"返回上一层：{pp['crumb'] if parent != 'index' else '本案例总图'}", pp["file"], "上一层")
        sibs = [n["child"] for n in pp["nodes"] if n.get("child")]
        if key not in sibs:  # 不在父页流程图上的页面（例如全链路实录）不参与左右翻页
            sibs = [key]
    i = sibs.index(key)

    def cell(k, cls):
        word = "上一个" if cls == "prev" else "下一个"
        if k is None:
            return f'<span class="off {cls}"><small>{word}</small>没有了</span>'
        q = pages[k]
        name = esc(q["crumb"])
        text = f"← {name}" if cls == "prev" else f"{name} →"
        return f'<a class="{cls}" href="{esc(q["file"])}" rel="{cls}"><small>{word}</small>{text}</a>'

    prev = sibs[i - 1] if i > 0 else None
    nxt = sibs[i + 1] if i + 1 < len(sibs) else None
    if parent is None:
        first = next((n["child"] for n in p.get("nodes", []) if n.get("child")), None)
        nxt = first
    up_html = f'<a class="up" href="{esc(up[1])}"><small>{esc(up[2])}</small>↑ {esc(up[0])}</a>'
    return f'<nav class="pager" aria-label="翻页">{cell(prev, "prev")}{up_html}{cell(nxt, "next")}</nav>'


# ---------------------------------------------------------------- index


def build_index(cases: list[dict]) -> Path:
    body = fill(index_page.render(cases, stages.STAGES, esc), 0)
    out = page_shell(
        title="Compass 全流程笔记 · 案例目录",
        brand_sub="CASE INDEX",
        toc=index_page.TOC,
        crumbs=[("全流程", None)],
        body=body,
        depth=0,
    )
    path = ROOT / "index.html"
    path.write_text(out, encoding="utf-8")
    return path


def build_lessons(cases: list[dict]) -> Path:
    """课次 × 阶段对照表：从各案例节点的 refs 反向生成。"""
    from stages import ORDER

    cell = {}  # (lesson, stage) -> [links]
    for c in cases:
        for key, p in c["pages"].items():
            if key == "index":  # 总图节点与阶段页的“本阶段”卡片引用相同，只取阶段页
                continue
            stage = p.get("stage") or None
            for n in ([p["summary"]] if p.get("summary") else []) + p.get("nodes", []):
                st = stage or (n.get("child") if n.get("child") in stages.STAGES else None)
                if not st:
                    continue
                for r in n.get("refs", []):
                    href = f'cases/{c["dir"]}/{p["file"]}#{n["id"]}'
                    label = f'{n["num"]} {n["title"] if not n["id"].startswith("summary-") else "本阶段"}'
                    links = cell.setdefault((r["lesson"], st), [])
                    if all(h != href for h, _ in links):
                        links.append((href, label))
    head = "".join(f'<th>{stages.STAGES[s]["num"]} {esc(stages.STAGES[s]["name"])}</th>' for s in ORDER)
    rows = []
    for les in ALL_LESSONS:
        tds = []
        for s in ORDER:
            links = cell.get((les, s), [])
            tds.append("<td>" + "<br>".join(f'<a href="{esc(h)}">{esc(t)}</a>' for h, t in links) + "</td>")
        note = "" if les in RAW_LESSONS else '<span class="ev ev-pend">原文未同步</span>'
        rows.append(f"<tr><td>第 {les} 课 {note}</td>{''.join(tds)}</tr>")
    body = f"""
<section class="hero"><div class="eyebrow">COMPASS · 课次 × 阶段<span class="level">对照表</span></div>
<h1>按课学的时候，从这里跳到流程里的节点<span>流程按运行时代码划分，课次是挂在各阶段上的能力</span></h1>
<p class="lead">每个格子列出某一课的原文在某个阶段对应的节点，由各案例节点上的“原文出处”反向生成，所以和流程页始终一致。
空格表示目前还没有节点引用这一课，不代表这一课和该阶段无关；学到对应内容时再补引用。
原文镜像在 <code>learning/raw/</code>，2026-12-04 同步，只到第 29 课。</p></section>
<div class="table-wrap"><table class="matrix"><thead><tr><th>课次</th>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table></div>
"""
    out = page_shell(
        title="课次 × 阶段对照表 · Compass 全流程笔记",
        brand_sub="LESSON MATRIX",
        toc=[],
        crumbs=[("全流程", "index.html"), ("课次 × 阶段", None)],
        body=fill(body, 0),
        depth=0,
    )
    path = ROOT / "lessons.html"
    path.write_text(out, encoding="utf-8")
    return path


def load_cases() -> list[dict]:
    import cases as pkg

    found = []
    for m in sorted(pkgutil.iter_modules(pkg.__path__), key=lambda m: m.name):
        mod = importlib.import_module(f"cases.{m.name}")
        if hasattr(mod, "CASE"):
            found.append(mod.CASE)
    return found


def main():
    cases = load_cases()
    written = [build_index(cases)]
    for c in cases:
        written += build_case(c)
    written.append(build_lessons(cases))
    for p in written:
        print("wrote", p.relative_to(ROOT))


if __name__ == "__main__":
    main()

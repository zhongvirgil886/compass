#!/usr/bin/env python3
"""一次性迁移工具：把第 22 课旧笔记里的节点卡片和章节原样拆成片段，存到 _build/legacy/*.json。

迁移后这些片段就是新结构的编辑源；需要更正时直接改 legacy/*.json 或在案例数据里覆盖，
不要再重跑本脚本（会覆盖修改）。用法：python3 learning/全流程/_build/extract_legacy.py
"""

import json
import re
from pathlib import Path

BUILD = Path(__file__).resolve().parent
NOTES = BUILD.parent.parent / "笔记" / "L22-企业经营语义治理"
OUT = BUILD / "legacy"


def match_close(s, start, tag):
    """从 start 处的 <tag 开始，返回与之配对的 </tag> 结束位置。"""
    depth = 0
    for m in re.finditer(rf"<{tag}\b|</{tag}>", s[start:]):
        depth += 1 if m.group(0).startswith(f"<{tag}") else -1
        if depth == 0:
            return start + m.end()
    raise ValueError(f"unclosed {tag} at {start}")


def inner(s, start, tag):
    end = match_close(s, start, tag)
    open_end = s.index(">", start) + 1
    return s[open_end : end - len(f"</{tag}>")], end


def node_parts(block):
    """拆出一个卡片的 cells、foot 和其余内容。"""
    out = {"cells": [], "foot": "", "extra": ""}
    bi = block.find('<div class="node-body">')
    if bi >= 0:
        body, bend = inner(block, bi, "div")
        pos = 0
        while True:
            ci = body.find('<div class="cell">', pos)
            if ci < 0:
                break
            cell, pos = inner(body, ci, "div")
            m = re.match(r"\s*<h4>(.*?)</h4>", cell, re.S)
            out["cells"].append([m.group(1) if m else "", cell[m.end() :] if m else cell])
        rest = block[bend:]
    else:
        rest = block
    fi = rest.find('<div class="node-foot">')
    if fi >= 0:
        out["foot"], fend = inner(rest, fi, "div")
        out["extra"] = (rest[:fi] + rest[fend:]).strip()
    else:
        out["extra"] = rest.strip()
    return out


def extract_03():
    s = (NOTES / "03-语义工具串联案例.html").read_text(encoding="utf-8")
    nodes = {}
    for m in re.finditer(r'<(details|article) class="(?:sub|node)" id="(n\d\d(?:-\d)?)"', s):
        tag, nid = m.group(1), m.group(2)
        block, _ = inner(s, m.start(), tag)
        head = re.search(r"<summary>(.*?)</summary>", block, re.S) if tag == "details" else re.search(
            r'<div class="node-head">(.*?)</div>', block, re.S
        )
        title = ""
        if head:
            t = re.search(r'<span class="node-title">(.*?)</span><span class="fam">', head.group(1), re.S)
            title = t.group(1) if t else re.sub(r'<span class="(sf-num|ev[^"]*)">.*?</span>', "", head.group(1)).strip()
        if tag == "article":
            # 去掉嵌套的子流程（子环节单独迁移）
            sw = block.find('<div class="subflow-wrap">')
            if sw >= 0:
                block = block[:sw] + block[match_close(block, sw, "div") :]
        parts = node_parts(block)
        parts["title"] = title
        nodes[nid] = parts
    sections = {}
    heads = list(re.finditer(r"<h2[^>]*>(.*?)</h2>", s, re.S))
    for i, h in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else s.find("</main>")
        title = re.sub(r"<[^>]+>", "", h.group(1)).strip()
        sections[title] = s[h.end() : end].strip()
    return {"nodes": nodes, "sections": sections}


def extract_sections(name):
    s = (NOTES / name).read_text(encoding="utf-8")
    main = s[s.find("<main") : s.find("</main>")] if "<main" in s else s[s.find("<body") : s.find("</body>")]
    sections = {}
    heads = list(re.finditer(r"<h2[^>]*>(.*?)</h2>", main, re.S))
    for i, h in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(main)
        title = re.sub(r"<[^>]+>", "", h.group(1)).strip()
        sections[title] = main[h.end() : end].strip()
    return {"sections": sections}


def main():
    OUT.mkdir(exist_ok=True)
    data = {
        "03": extract_03(),
        "02": extract_sections("02-主脉络.html"),
        "06-intent": extract_sections("06-意图识别与分流全流程.html"),
        "06-time": extract_sections("06-相对时间解析.html"),
    }
    for k, v in data.items():
        (OUT / f"{k}.json").write_text(json.dumps(v, ensure_ascii=False, indent=1), encoding="utf-8")
        print(k, {kk: len(vv) for kk, vv in v.items()})


if __name__ == "__main__":
    main()

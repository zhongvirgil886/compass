#!/usr/bin/env python3
"""检查生成页面：相对链接指向的文件存在、#锚点存在。用法：python3 learning/全流程/_build/check.py"""
import re
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
bad = 0
pages = [ROOT / "index.html", ROOT / "lessons.html"] + sorted((ROOT / "cases").rglob("*.html"))
ids_cache = {}


def ids(path):
    if path not in ids_cache:
        ids_cache[path] = set(re.findall(r'\sid="([^"]+)"', path.read_text(encoding="utf-8")))
    return ids_cache[path]


for page in pages:
    text = page.read_text(encoding="utf-8")
    for href in re.findall(r'href="([^"]+)"', text):
        if href.startswith(("http:", "https:", "mailto:")):
            continue
        target, _, frag = href.partition("#")
        path = page if not target else (page.parent / unquote(target)).resolve()
        if not path.exists():
            print(f"MISSING {page.relative_to(ROOT)} -> {href}")
            bad += 1
            continue
        if frag and path.suffix == ".html" and frag not in ids(path):
            print(f"NO-ANCHOR {page.relative_to(ROOT)} -> {href}")
            bad += 1
print(f"checked {len(pages)} pages, {bad} problems")
sys.exit(1 if bad else 0)

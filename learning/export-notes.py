#!/usr/bin/env python3
"""把 learning/raw/ 镜像中老师当前发布的各课笔记导出到 learning/老师笔记/。

由 learning/raw/sync.sh 在同步结束后调用，也可单独运行：python3 -I learning/export-notes.py
每次整体重建 老师笔记/，不要在里面写自己的内容。不联网，不操作 Git。
"""

import json
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import quote, unquote

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"
SITE = RAW / "site"
LESSONS = SITE / "resources" / "lessons"
OUT = HERE / "老师笔记"
TMP = HERE / ".老师笔记.tmp"
ONLINE = "https://shanggqm.github.io/compass"
MAX_FILE, MAX_TOTAL = 50_000_000, 150_000_000  # GitHub 单文件超过 50 MB 告警，100 MB 拒收

# 目录层级变化后需要改写的站内相对链接；跟随开发手册的子页面不在仓库里，指向在线版。
REWRITES = (
    ("../../_design/", "../_design/"),
    ("../../../follow-along/", f"{ONLINE}/follow-along/"),
)


def folder(number: int) -> str:
    return f"第{number:02d}课"


def local(href: str) -> str:
    """/resources/lessons/40/a.html -> 第40课/a.html（已做 URL 编码）。"""
    number, name = href.removeprefix("/resources/lessons/").split("/", 1)
    return quote(f"{folder(int(number))}/{name}")


def cell(text: str) -> str:
    return text.replace("|", "\\|")


def main() -> int:
    manifest = (RAW / "README.md").read_text(encoding="utf-8")
    catalog = json.loads(
        (RAW / "repo/apps/home/src/lib/lesson-resources.json").read_text(encoding="utf-8")
    )
    commit = re.search(r"^- 提交：`([0-9a-f]{40})`", manifest, re.M)
    if not commit:
        sys.exit("raw/README.md 缺少提交号，镜像可能不完整；老师笔记/ 保持不变。")

    # 老师已下线、只在本地沿用旧副本的文件留在 raw/，不进入笔记。
    prefix = re.escape(f"{ONLINE}/resources/lessons/")
    offline = {unquote(m) for m in re.findall(rf"沿用上次镜像：{prefix}(\S+)", manifest)}

    listed = []
    for lesson in catalog:
        for a in lesson["artifacts"]:
            listed += [e["href"] for e in (a, a.get("markdown")) if e]
        listed += [a["href"] for a in lesson.get("assets", [])]
    missing = [h for h in listed if not (SITE / h.lstrip("/")).is_file()]
    if missing:
        sys.exit("镜像缺少清单内文件，老师笔记/ 保持不变：\n" + "\n".join(missing))
    keep = {h.removeprefix("/resources/lessons/") for h in listed}

    shutil.rmtree(TMP, ignore_errors=True)
    count = total = 0
    for src in sorted(p for p in LESSONS.rglob("*") if p.is_file()):
        rel = src.relative_to(LESSONS)
        if not rel.parts[0].isdigit() or src.name == ".DS_Store":
            continue
        name = rel.as_posix()
        # .txt 是 sync.sh 从 HTML 提取的正文，与 .html / .md 重复。
        if name not in keep and (
            name in offline or (src.suffix == ".txt" and src.with_suffix(".html").is_file())
        ):
            continue
        dest = TMP / folder(int(rel.parts[0])) / Path(*rel.parts[1:])
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = src.read_bytes()
        if src.suffix in {".html", ".md"}:
            for old, new in REWRITES:
                data = data.replace(old.encode(), new.encode())
        if len(data) > MAX_FILE:
            sys.exit(f"单个文件超过 50 MB，老师笔记/ 保持不变：{name}")
        dest.write_bytes(data)
        count, total = count + 1, total + len(data)
    if total > MAX_TOTAL:
        sys.exit(f"笔记共 {total / 1e6:.0f} MB，超过 150 MB 上限，老师笔记/ 保持不变。")
    shutil.copytree(SITE / "resources/_design", TMP / "_design")

    lines = [
        "# 老师笔记",
        "",
        "《企业级Agent工程架构实战营》各课笔记，由 `learning/export-notes.py` 自动生成。"
        "每次同步都会整体重建本目录，自己的内容请写在 `learning/笔记/`。",
        "",
        f"- 对应老师仓库提交：`{commit[1][:7]}`",
        f"- 共 {len(catalog)} 课、{count} 个文件，{total / 1e6:.0f} MB",
        "- 本地用浏览器打开 HTML；在 GitHub 上看“Markdown”或“在线”链接。",
        "",
        "| 课次 | 笔记 |",
        "| --- | --- |",
    ]
    for lesson in sorted(catalog, key=lambda x: x["number"]):
        items = []
        for a in lesson["artifacts"]:
            item = f"[{cell(a['title'])}]({local(a['href'])})"
            if a.get("markdown"):
                item += f" · [Markdown]({local(a['markdown']['href'])})"
            items.append(f"{item} · [在线]({ONLINE}{quote(a['href'])})")
        for a in lesson.get("assets", []):
            name = a["href"].split("/", 4)[4]
            items.append(f"附件：[{cell(name)}]({local(a['href'])})")
        if lesson.get("guide"):
            g = lesson["guide"]
            items.append(f"跟课说明：[{cell(g['title'])}](../../{quote(g['source'])})")
        lines.append(
            f"| 第 {lesson['number']} 课<br>{cell(lesson['title'])} | {'<br>'.join(items)} |"
        )
    (TMP / "README.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    shutil.rmtree(OUT, ignore_errors=True)
    TMP.rename(OUT)
    print(
        f"老师笔记：{len(catalog)} 课，{count} 个文件，{total / 1e6:.1f} MB，提交 {commit[1][:7]}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

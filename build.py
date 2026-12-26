#!/usr/bin/env python3
"""Inline CSS/JS and the Worker source into one offline HTML file."""
from pathlib import Path
import base64

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"


def read(name: str) -> str:
    return (SRC / name).read_text(encoding="utf-8")


def main() -> None:
    css = read("styles.css")
    core = read("core.js")
    ai = read("ai.js")
    ui = read("ui.js")
    worker_entry = read("worker-entry.js")
    worker_src = "\n;\n".join([core, ai, worker_entry])
    worker_b64 = base64.b64encode(worker_src.encode("utf-8")).decode("ascii")

    template = read("index.template.html")
    html = template.replace("/*__CSS__*/", css)
    html = html.replace("/*__MAIN_JS__*/", "\n;\n".join([core, ai, ui]))
    html = html.replace("__WORKER_B64__", worker_b64)

    out = ROOT / "2048-5x5.html"
    out.write_text(html, encoding="utf-8", newline="\n")
    embed = ROOT / "backend" / "web" / "index.html"
    embed.parent.mkdir(parents=True, exist_ok=True)
    embed.write_text(html, encoding="utf-8", newline="\n")
    print(f"built {out} ({out.stat().st_size} bytes)")
    print(f"synced {embed}")


if __name__ == "__main__":
    main()

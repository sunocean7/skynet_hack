"""Resolve the public website's offline demonstration pages."""

import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def _pages():
    manifest = Path(__file__).parent / "static" / "brandsite" / "pages.json"
    return json.loads(manifest.read_text(encoding="utf-8"))["pages"] if manifest.is_file() else {}


def snapshot_path(path):
    if path in ("/site", "/site/"):
        return "site.html"
    if not path.startswith("/site/"):
        return None
    return _pages().get("/" + path[len("/site/"):].strip("/") + "/")

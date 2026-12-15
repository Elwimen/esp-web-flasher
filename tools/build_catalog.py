#!/usr/bin/env python3
"""Rebuild firmware.json from the projects' own flasher.json manifests.

A project joins the catalog by
  1. carrying the GitHub topic named in sources.json ("esp-web-flasher"), and
  2. publishing flasher.json ({"firmware": [entries]}) at the root of its GitHub
     Pages site, next to its images.

Entries are validated. Image URLs must stay on the project's own Pages site. If a
project's manifest cannot be fetched, its previous entries are kept, so a
temporary outage does not empty the catalog. Standard library only.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "firmware.json"
SOURCES = ROOT / "sources.json"

CHIPS = {"ESP32", "ESP32-S2", "ESP32-S3", "ESP32-C2", "ESP32-C3", "ESP32-C5", "ESP32-C6", "ESP32-C61",
         "ESP32-H2", "ESP32-P4"}
BEFORE = {"default_reset", "no_reset"}
AFTER = {"hard_reset", "watchdog", "none"}
REQUIRED = ("id", "name", "board", "chip", "parts")
FIELDS = ("id", "name", "board", "chip", "description", "project", "parts", "rom", "before", "after", "notes")


def warn(msg):
    # GitHub Actions annotation; plain text elsewhere
    print(f"::warning::{msg}" if os.environ.get("GITHUB_ACTIONS") else f"warning: {msg}", file=sys.stderr)


def get(url, token=None, method="GET"):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": "esp-web-flasher-catalog"})
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", f"Bearer {token}")
        req.add_header("Accept", "application/vnd.github+json")
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def find_repos(cfg, token):
    repos = []
    for owner in cfg["owners"]:
        q = urllib.parse.quote(f"topic:{cfg['topic']} user:{owner} fork:true")
        data = json.loads(get(f"https://api.github.com/search/repositories?q={q}&per_page=100", token))
        for r in data["items"]:
            if not r.get("archived"):
                repos.append((r["owner"]["login"], r["name"]))
    return sorted(set(repos), key=lambda x: (x[0].lower(), x[1].lower()))


def pages_base(owner, repo):
    host = f"https://{owner.lower()}.github.io/"
    return host if repo.lower() == f"{owner.lower()}.github.io" else f"{host}{repo}/"


def validate(e, base, source):
    """Return a cleaned entry, or raise ValueError."""
    if not isinstance(e, dict):
        raise ValueError("entry is not an object")
    for k in REQUIRED:
        if not e.get(k):
            raise ValueError(f"missing {k}")
    if e["chip"] not in CHIPS:
        raise ValueError(f"unknown chip {e['chip']!r} (esptool-js names: {', '.join(sorted(CHIPS))})")
    if e.get("before", "default_reset") not in BEFORE:
        raise ValueError(f"before must be one of {sorted(BEFORE)}")
    if e.get("after", "hard_reset") not in AFTER:
        raise ValueError(f"after must be one of {sorted(AFTER)}")
    if "rom" in e and not isinstance(e["rom"], bool):
        raise ValueError("rom must be true or false")
    if not isinstance(e["parts"], list) or not e["parts"]:
        raise ValueError("parts must be a non-empty list")
    for p in e["parts"]:
        if not isinstance(p, dict) or not isinstance(p.get("offset"), int) or p["offset"] < 0:
            raise ValueError("each part needs an integer offset >= 0")
        if not isinstance(p.get("url"), str) or not p["url"].startswith(base):
            raise ValueError(f"part url must be on the project's own Pages site ({base})")
    out = {k: e[k] for k in FIELDS if k in e}
    out["source"] = source
    return out


def main():
    cfg = json.loads(SOURCES.read_text())
    token = os.environ.get("GITHUB_TOKEN")
    old = json.loads(CATALOG.read_text()).get("firmware", []) if CATALOG.exists() else []
    old_by_source = {}
    for e in old:
        old_by_source.setdefault(e.get("source"), []).append(e)

    try:
        repos = find_repos(cfg, token)
    except (urllib.error.URLError, KeyError, json.JSONDecodeError) as ex:
        warn(f"repository search failed ({ex}); catalog left unchanged")
        return 0

    entries, ids = [], set()
    for owner, repo in repos:
        source = f"{owner}/{repo}"
        base = pages_base(owner, repo)
        try:
            manifest = json.loads(get(base + "flasher.json"))
            items = manifest["firmware"]
        except (urllib.error.URLError, KeyError, TypeError, json.JSONDecodeError) as ex:
            kept = old_by_source.get(source, [])
            warn(f"{source}: no usable {base}flasher.json ({ex}); kept {len(kept)} previous entries")
            items, base = kept, None
        for e in items:
            if base is None:  # previous entries, already validated
                clean = e
            else:
                try:
                    clean = validate(e, base, source)
                except ValueError as ex:
                    warn(f"{source}: entry {e.get('id') if isinstance(e, dict) else e!r} skipped: {ex}")
                    continue
            if clean["id"] in ids:
                warn(f"{source}: duplicate id {clean['id']!r} skipped")
                continue
            ids.add(clean["id"])
            entries.append(clean)
        print(f"{source}: {sum(1 for e in entries if e['source'] == source)} entries")

    text = json.dumps({"firmware": entries}, indent=2, ensure_ascii=False) + "\n"
    if CATALOG.exists() and CATALOG.read_text() == text:
        print("firmware.json unchanged")
    else:
        CATALOG.write_text(text)
        print(f"firmware.json written: {len(entries)} entries")
    return 0


if __name__ == "__main__":
    sys.exit(main())

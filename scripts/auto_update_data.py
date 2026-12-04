#!/usr/bin/env python3
"""
HEXTECH ARSENAL — Automated Patch & Dual-Source (OP.GG × LOL.PS) Data Updater
Runs via GitHub Actions (.github/workflows/auto-update.yml) daily or on manual trigger.
Uses Python standard library only (zero external dependencies).
"""

import datetime
import json
import os
import re
import sys
import urllib.request

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX_PATH = os.path.join(ROOT_DIR, "index.html")

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; HextechArsenalUpdater/1.0; +https://github.com/edk29/LOL-ARAM)"
}


def fetch_text(url, timeout=20):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def fetch_latest_ddragon_version():
    try:
        raw = fetch_text("https://ddragon.leagueoflegends.com/api/versions.json")
        versions = json.loads(raw)
        if versions and isinstance(versions, list):
            dd = str(versions[0])  # e.g. "16.23.1"
            parts = dd.split(".")
            if len(parts) >= 2 and parts[0].isdigit():
                major = int(parts[0])
                # Riot Season 2026 uses 26.XX display for 16.XX Data Dragon
                display_major = major + 10 if 15 <= major <= 19 else major
                return dd, f"{display_major}.{parts[1]}"
            return dd, dd
    except Exception as e:
        print(f"[warn] Data Dragon version fetch failed: {e}")
    return None, None


def parse_lolps_aram_stats(html_text, valid_names):
    """Extract [rank, psScore, winRate] for champions from lol.ps/en/aram-statistics."""
    clean = re.sub(r"<[^>]+>", "\n", html_text)
    lines = [ln.strip() for ln in clean.splitlines() if ln.strip()]
    out = {}
    name_set = set(valid_names)
    for i, ln in enumerate(lines):
        if ln in name_set and i + 5 < len(lines) and lines[i + 1] == "Total":
            try:
                rank = int(lines[i - 3]) if i >= 3 and lines[i - 3].isdigit() else None
                ps_score = float(lines[i + 2])
                wr_str = lines[i + 4].replace("%", "")
                wr = float(wr_str)
                if rank and 30.0 <= ps_score <= 75.0 and 30.0 <= wr <= 75.0:
                    out[ln] = (rank, round(ps_score, 2), round(wr, 2))
            except Exception:
                continue
    return out


def parse_lolps_mayhem_tiers(html_text, valid_names):
    """Extract best Mayhem tier (S/A/B/C) per champion from lol.ps/en/aram-mayhem."""
    clean = re.sub(r"<[^>]+>", "\n", html_text)
    lines = [ln.strip() for ln in clean.splitlines() if ln.strip()]
    name_set = set(valid_names)
    tiers = {}
    cur_tier = None
    tier_markers = {"S Tier": "S", "A Tier": "A", "B Tier": "B", "C Tier": "C"}
    for ln in lines:
        if ln in tier_markers:
            cur_tier = tier_markers[ln]
        elif cur_tier and ln in name_set and ln not in tiers:
            tiers[ln] = cur_tier
    return tiers


def parse_lolps_sr_top(html_text, valid_names):
    """Extract [wr, psScore, pickRate, banRate] for Top lane from lol.ps/en/statistics."""
    clean = re.sub(r"<[^>]+>", "\n", html_text)
    lines = [ln.strip() for ln in clean.splitlines() if ln.strip()]
    name_set = set(valid_names)
    out = {}
    for i, ln in enumerate(lines):
        if ln in name_set and i + 6 < len(lines) and lines[i + 1] == "Top":
            try:
                ps_score = float(lines[i + 2])
                wr = float(lines[i + 4].replace("%", ""))
                pr = float(lines[i + 5].replace("%", ""))
                br = float(lines[i + 6].replace("%", ""))
                if 20.0 <= ps_score <= 80.0 and 30.0 <= wr <= 70.0:
                    out[ln] = [round(wr, 2), round(ps_score, 2), round(pr, 2), round(br, 2)]
            except Exception:
                continue
    return out


def main():
    with open(INDEX_PATH, "r", encoding="utf-8") as f:
        html = f.read()

    # Load existing LOLPS_ARAM_DATA to get canonical 173 champion names
    m_aram = re.search(r"const LOLPS_ARAM_DATA = (\{[^\n]+\});", html)
    if not m_aram:
        print("[error] LOLPS_ARAM_DATA not found in index.html")
        sys.exit(1)
    existing_aram = json.loads(m_aram.group(1))
    valid_names = list(existing_aram.keys())
    changed = False

    # 1) Check Riot Data Dragon live patch
    dd_ver, display_patch = fetch_latest_ddragon_version()
    if dd_ver and display_patch:
        print(f"[info] Riot Data Dragon live version: {dd_ver} (display: {display_patch})")
        m_meta = re.search(r"const APP_BUILD_META = (\{[^\n]+\});", html)
        if m_meta:
            meta = json.loads(m_meta.group(1))
            if meta.get("ddragon") != dd_ver or meta.get("patch") != display_patch:
                meta["ddragon"] = dd_ver
                meta["patch"] = display_patch
                changed = True

    # 2) Fetch fresh LOL.PS ARAM stats & Mayhem tiers
    try:
        aram_html = fetch_text("https://lol.ps/en/aram-statistics")
        mayhem_html = fetch_text("https://lol.ps/en/aram-mayhem")
        parsed_stats = parse_lolps_aram_stats(aram_html, valid_names)
        parsed_tiers = parse_lolps_mayhem_tiers(mayhem_html, valid_names)
        print(f"[info] Parsed LOL.PS ARAM stats: {len(parsed_stats)}/{len(valid_names)}, Mayhem tiers: {len(parsed_tiers)}/{len(valid_names)}")
        if len(parsed_stats) >= 140:
            merged_aram = {}
            for name in valid_names:
                old_tier, old_wr, old_ps, old_rank = existing_aram[name]
                new_tier = parsed_tiers.get(name, old_tier)
                if name in parsed_stats:
                    new_rank, new_ps, new_wr = parsed_stats[name]
                else:
                    new_rank, new_ps, new_wr = old_rank, old_ps, old_wr
                merged_aram[name] = [new_tier, new_wr, new_ps, new_rank]
            if merged_aram != existing_aram:
                new_aram_js = json.dumps(merged_aram, separators=(",", ":"))
                html = html[:m_aram.start(1)] + new_aram_js + html[m_aram.end(1):]
                changed = True
                print("[info] Updated LOLPS_ARAM_DATA with fresh LOL.PS stats.")
    except Exception as e:
        print(f"[warn] LOL.PS ARAM fetch skipped: {e}")

    # 3) Fetch fresh LOL.PS SR Top stats
    try:
        m_top = re.search(r"const LOLPS_SR_TOP = (\{[^\n]+\});", html)
        if m_top:
            existing_top = json.loads(m_top.group(1))
            top_html = fetch_text("https://lol.ps/en/statistics")
            parsed_top = parse_lolps_sr_top(top_html, valid_names)
            print(f"[info] Parsed LOL.PS SR Top stats: {len(parsed_top)} champions")
            if len(parsed_top) >= 40 and parsed_top != existing_top:
                new_top_js = json.dumps(parsed_top, separators=(",", ":"))
                html = html[:m_top.start(1)] + new_top_js + html[m_top.end(1):]
                changed = True
                print("[info] Updated LOLPS_SR_TOP with fresh LOL.PS stats.")
    except Exception as e:
        print(f"[warn] LOL.PS SR Top fetch skipped: {e}")

    # 4) Update APP_BUILD_META timestamp if anything changed
    if changed:
        now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        m_meta = re.search(r"const APP_BUILD_META = (\{[^\n]+\});", html)
        if m_meta:
            meta = json.loads(m_meta.group(1))
            if dd_ver:
                meta["ddragon"] = dd_ver
            if display_patch:
                meta["patch"] = display_patch
            meta["updatedAt"] = now_iso
            new_meta_js = json.dumps(meta, separators=(",", ":"))
            html = html[:m_meta.start(1)] + new_meta_js + html[m_meta.end(1):]

        tmp = INDEX_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(html)
        os.replace(tmp, INDEX_PATH)
        print(f"[done] index.html updated at {now_iso}")
    else:
        print("[done] All data is already up to date. No changes written.")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Build the site's data files. Standard library only.

1. Download the daily NSE scan archive published by xang1234/stock-screener.
2. Keep complete sessions only (some archived days have ratings but no prices).
3. Run the copied skills: breakout-planner (which uses position-sizing and trading-costs) and event-calendar.
4. Write site/data/latest.json, history.json, skills.json.

Usage: python3 pipeline/build_data.py [--cache DIR] [--offline]
"""
from __future__ import annotations

import argparse, gzip, importlib.util, json, re, subprocess, sys, time, urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / ".claude" / "skills"
OUT = ROOT / "site" / "data"
BASE = "https://github.com/xang1234/stock-screener/releases/download/market-history-in-v1/"
IST = timezone(timedelta(hours=5, minutes=30))
MAX_SESSIONS = 60
PLAN_CAPITAL = 500_000  # example account; the site recalculates with the reader's own number

FIELDS = {  # short name: (source field, decimals)
    "px": ("current_price", 2), "d1": ("price_change_1d", 2), "wk": ("perf_week", 1), "mo": ("perf_month", 1),
    "m3": ("perf_3m", 1), "m6": ("perf_6m", 1), "rs": ("rs_rating", 0), "rs1": ("rs_rating_1m", 0),
    "rs3": ("rs_rating_3m", 0), "rs12": ("rs_rating_12m", 0), "st": ("stage", 0), "ms": ("minervini_score", 1),
    "ma": ("ma_alignment", None), "tt": ("passes_template", None), "hi": ("week_52_high_distance", 1),
    "lo": ("week_52_low_distance", 1), "e10": ("ema_10_distance", 1), "e20": ("ema_20_distance", 1),
    "e50": ("ema_50_distance", 1), "atr": ("se_atr14_pct", 2), "adr": ("adr_percent", 2),
    "pv": ("se_pivot_price", 2), "pvd": ("se_pivot_date", None), "dp": ("se_distance_to_pivot_pct", 1),
    "pat": ("se_pattern_primary", None), "pc": ("se_pattern_confidence", 0), "bw": ("se_base_length_weeks", 0),
    "bd": ("se_base_depth_pct", 0), "vcp": ("vcp_detected", None), "vs": ("vcp_score", 1),
    "vv": ("volume_surge", 2), "ud": ("se_up_down_volume_ratio_10d", 2), "gap": ("gap_percent", 2),
    "to": ("volume", -4), "mc": ("market_cap", -7), "grp": ("ibd_industry_group", None),
    "gr": ("ibd_group_rank", 0), "sec": ("gics_sector", None), "act": ("action_state", None),
    "sg": ("sales_growth_yy", 0), "pp": ("pocket_pivot", None), "pt": ("power_trend", None),
}
SKIP_PRESETS = {"ipo"}  # "Recent IPOs" matches over 1,300 stocks in India, so it filters nothing


def get(name: str, cache: Path, offline: bool, fresh=False) -> bytes:
    path = cache / name
    if path.exists() and (offline or not fresh):
        return path.read_bytes()
    for attempt in range(4):
        try:
            req = urllib.request.Request(BASE + name, headers={"User-Agent": "nse-swing-desk"})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
            path.write_bytes(data)
            return data
        except OSError as e:
            print(f"retry {name}: {e}", file=sys.stderr)
            time.sleep(2 ** attempt * 2)
    raise SystemExit(f"Could not download {name}")


def load(raw: bytes) -> dict:
    d = json.loads(gzip.decompress(raw))
    if d.get("schema_version") != "market-history-v1" or d.get("market") != "IN":
        raise SystemExit(f"Unexpected data format: {d.get('schema_version')} {d.get('market')}")
    cols = d["columns"]
    d["rows"] = [dict(zip(cols, r)) for r in d["rows"]]
    return d


def complete(d: dict) -> bool:
    need = ("rs_rating", "minervini_score", "current_price", "week_52_high_distance")
    rated = sum(all(r.get(k) is not None for k in need) for r in d["rows"])
    return rated > 0.5 * len(d["rows"])


def price_date(d: dict) -> str:
    """The rows' last bar can be newer than the scan date; the archive records it per row."""
    c = Counter((r.get("opportunity_state") or {}).get("as_of_date") for r in d["rows"])
    c.pop(None, None)
    return c.most_common(1)[0][0] if c else d["as_of_date"]


def mid_session(d: dict, pdate: str) -> bool:
    t = datetime.fromisoformat(d["published_at"].replace("Z", "+00:00")).astimezone(IST)
    return t.date().isoformat() == pdate and (t.hour, t.minute) < (15, 30)


def num(v, dec):
    if v is None or dec is None or isinstance(v, (bool, str)):
        return v
    v = round(v, dec)
    return int(v) if dec <= 0 else v


def skill(name: str, script: str):
    path = SKILLS / name / "scripts" / f"{script}.py"
    spec = importlib.util.spec_from_file_location(f"skill_{script}", path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def near_pivot(r: dict, minervini: set) -> bool:
    ok = lambda k: r.get(k) is not None
    return (r["symbol"] in minervini and ok("week_52_high_distance") and r["week_52_high_distance"] <= 15
            and ok("se_distance_to_pivot_pct") and -8 <= r["se_distance_to_pivot_pct"] <= 3
            and ok("volume") and r["volume"] >= 1e8 and ok("ema_20_distance") and r["ema_20_distance"] <= 10
            and ok("se_atr14_pct") and ok("current_price"))


def make_plans(rows, minervini):
    breakout, plans = skill("breakout-planner", "breakout"), {}
    for r in rows:
        if not near_pivot(r, minervini):
            continue
        px = r["current_price"]
        p = breakout.build_plan(r["se_pivot_price"], PLAN_CAPITAL, 1.0, atr=px * r["se_atr14_pct"] / 100,
                                stop_method="atr", prev_close=px, last_close=px)
        plans[r["symbol"][:-3]] = {"trigger": p["trigger"], "limit": p["limit"], "stop": p["stop"],
                                   "t": [t["price"] for t in p["targets"]], "qty": p["qty"], "warn": p["warnings"]}
    return plans


def make_events(today: date):
    out = subprocess.run([sys.executable, str(SKILLS / "event-calendar/scripts/events.py"), "range", "--from",
                          today.isoformat(), "--to", (today + timedelta(days=35)).isoformat(), "--json"],
                         capture_output=True, text=True)
    if out.returncode:
        print("event-calendar failed:", out.stderr[-500:], file=sys.stderr)
        return []
    keep = ("date", "end", "category", "title", "impact", "kind", "status", "why", "source")
    return [{k: e.get(k) for k in keep} for e in json.loads(out.stdout)["events"]]


def make_skills():
    result = []
    for f in sorted(SKILLS.glob("*/SKILL.md")):
        head = f.read_text(encoding="utf-8").split("---")[1]
        m = re.search(r"^description:\s*(.*?)(?=^\w[\w-]*:|\Z)", head, re.S | re.M)
        desc = re.sub(r"^[>|][-+]?\s*", "", m.group(1).strip()) if m else ""
        desc = re.sub(r"\s+", " ", desc).strip("\"' ")
        result.append({"name": f.parent.name, "desc": desc, "calc": (f.parent / "scripts").is_dir()})
    return result


def dump(name, obj):
    OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    (OUT / name).write_text(text, encoding="utf-8")
    print(f"{name}: {len(text) / 1024:.0f} KB")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=ROOT / ".cache")
    ap.add_argument("--offline", action="store_true")
    a = ap.parse_args()
    a.cache.mkdir(parents=True, exist_ok=True)
    listed = json.loads(get("index.json", a.cache, a.offline, fresh=True))["sessions"]
    wanted, sessions = listed[-MAX_SESSIONS:], []
    for s in wanted:
        d = load(get(f"in-{s}.json.gz", a.cache, a.offline))
        if complete(d):
            sessions.append(d)
    if not sessions:
        raise SystemExit("No complete session found")
    last = sessions[-1]
    rows = [r for r in last["rows"] if r.get("minervini_score") is not None and r["symbol"].endswith(".NS")]
    rows.sort(key=lambda r: -(r.get("volume") or 0))
    names = [r["symbol"][:-3] for r in rows]
    pos = {s: i for i, s in enumerate(names)}
    minervini = set(last["presets"]["minervini"]["symbols"])

    short = {src: k for k, (src, _) in FIELDS.items()} | {"price": "px"}
    presets = []
    for pid, p in last["presets"].items():
        if pid in SKIP_PRESETS:
            continue
        conds = []
        for c in p["filter_expression"]["required"]["conditions"]:
            conds.append({k: v for k, v in {"f": short.get(c["field"]), "src": c["field"], "k": c["kind"],
                          "min": c.get("min"), "max": c.get("max"), "v": c.get("value"), "in": c.get("values")}.items()
                          if v is not None})
        presets.append({"id": pid, "name": p["name"], "rules": conds,
                        "hits": sorted(pos[s[:-3]] for s in p["symbols"] if s[:-3] in pos)})
    pdate = price_date(last)
    today = datetime.now(IST).date()
    dump("latest.json", {
        "scan_date": last["as_of_date"], "price_date": pdate, "mid_session": mid_session(last, pdate),
        "published_at": last["published_at"], "built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "skipped_newer": [s for s in wanted if s > last["as_of_date"]],
        "cols": ["s", "n", *FIELDS],
        "rows": [[r["symbol"][:-3], r["company_name"], *(num(r.get(f), d) for f, d in FIELDS.values())] for r in rows],
        "presets": presets, "plans": make_plans(rows, minervini), "events": make_events(today)})

    hist = {"sessions": [], "px": [], "rs": [], "hi": [], "st": [], "hits": []}
    for d in sessions:
        by = {r["symbol"][:-3]: r for r in d["rows"]}
        pick = lambda f, dec: [num(by[n].get(f), dec) if n in by else None for n in names]
        hist["sessions"].append({"scan": d["as_of_date"], "price": price_date(d)})
        hist["px"].append(pick("current_price", 1)); hist["rs"].append(pick("rs_rating", 0))
        hist["hi"].append(pick("week_52_high_distance", 0)); hist["st"].append(pick("stage", 0))
        # Before the upstream stage fix the screens matched far too few stocks, so those days are not compared.
        hist["hits"].append(None if d["origin"] == "artifact_pre_stage_fix" else {
            p["id"]: sorted(pos[s[:-3]] for s in d["presets"].get(p["id"], {}).get("symbols", []) if s[:-3] in pos)
            for p in presets})
    dump("history.json", hist)
    dump("skills.json", make_skills())
    print(f"scan {last['as_of_date']}, prices {pdate}, {len(rows)} stocks, {len(sessions)}/{len(wanted)} complete sessions")


if __name__ == "__main__":
    main()

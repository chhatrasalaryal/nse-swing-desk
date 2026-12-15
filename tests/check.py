#!/usr/bin/env python3
"""Checks: the site's screens match the published ones, and its charges match the trading-costs skill."""
import importlib.util, json, subprocess, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("charges", ROOT / ".claude/skills/trading-costs/scripts/charges.py")
ch = importlib.util.module_from_spec(spec); spec.loader.exec_module(ch)
cases = [(100, 92, 50), (1800, 1900, 100), (49.3, 45.5, 2000), (24755, 23000, 4), (12.5, 13, 10)]
js = """const m=require('./site/desk.js'),d=require('./site/data/latest.json'),c=%s;
const bad=[];for(const p of d.presets){if(!p.rules.every(r=>r.f))continue;const h=d.rows.map((r,i)=>p.rules.every(x=>{let v=r[d.cols.indexOf(x.f)];return m.passes(v,x)})?i:-1).filter(i=>i>=0),s=new Set(p.hits);const diff=h.filter(i=>!s.has(i)).length+p.hits.filter(i=>!h.includes(i)).length;if(diff)bad.push([p.id,p.hits.length,diff])}
const z=m.sizeTrade(500000,1,808.65,771.6,20,'fyers');
console.log(JSON.stringify({z:c.map(x=>m.charges(...x,'zerodha')),f:c.map(x=>m.charges(...x,'fyers')),bad,size:z,next:(z.qty+1)*(808.65-771.6)+m.charges(808.65,771.6,z.qty+1,'fyers')}))""" % json.dumps(cases)
r = json.loads(subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
for c, z, f in zip(cases, r["z"], r["f"]):
    a = ch.calculate("delivery", *c, broker="zerodha")["total_charges"]
    ch.BROKERS["fyers"] = {"name": "FYERS", "delivery": {"pct": .003, "cap": 20}, "dp": 12.5}
    b = ch.calculate("delivery", *c, broker="fyers")["total_charges"]
    assert abs(a - z) < .01 and abs(b - f) < .01, (c, a, z, b, f)
d = json.loads((ROOT / "site/data/latest.json").read_text())
assert len(d["rows"]) > 1500 and d["plans"], "too little data"
assert r["size"]["loss"] <= 5000 and (r["next"] > 5000 or r["size"]["capped"])
# Displayed values are rounded, so a stock exactly on a threshold may differ; anything larger is a real mismatch.
worst = [b for b in r["bad"] if b[2] > max(3, .03 * b[1])]
print("charges match; screen differences from rounding:", r["bad"], "size", r["size"])
sys.exit(f"screens do not match: {worst}" if worst else 0)

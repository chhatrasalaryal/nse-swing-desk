# NSE swing desk

This repo is for Indian stocks only.

- Use the skills in `.claude/skills/` with NSE symbols. When `stockscreen-mcp` asks for a market, always pass `IN`.
- `python3 pipeline/build_data.py` rebuilds the site data. `python3 tests/check.py` checks it.
- Do not edit the copied skills. Their sources and licences are in `third_party/NOTICE.md`.
- Scan results are research, not buy or sell calls. Never place orders.

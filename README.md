# NSE swing desk

An interactive site for finding and planning swing trades in Indian (NSE) stocks, plus the 36 Claude skills behind it.

**Site:** https://chhatrasalaryal.github.io/nse-swing-desk/

## What the site does

- **Radar:** every rated NSE stock on a map of relative strength against distance from its 52-week high, with 18 screens, filters and a replay of past sessions
- **What changed:** stocks that joined or left a screen between two sessions, and the biggest RS climbers
- **Groups:** which industries are strongest
- **Trade plan:** share count, loss at the stop, break-even and targets, with FYERS or Zerodha charges
- **Watchlist:** saved in your browser, with copy for FYERS and TradingView
- **Calendar:** expiries, holidays and economic releases

## How it updates

Press **Refresh data** at the top of the site to update it on demand. It runs the workflow below, shows progress and reloads with the new data in one to two minutes. The first time in each browser it asks for a fine-grained GitHub key limited to this repo, with Actions set to Read and write. The key stays in that browser; never commit one here.

`.github/workflows/site.yml` runs four times a day. It downloads the newest complete India scan, runs the skills, checks the result and publishes the site. If a step fails, the last good site stays up. GitHub pauses scheduled jobs after 60 days without a commit; press **Enable** on the Actions tab if that happens.

To run it yourself (Python 3.10+, no packages to install):

```
python3 pipeline/build_data.py
python3 tests/check.py          # also needs Node
python3 -m http.server 8000 -d site
```

## Using the skills

Open this repo in Claude Code. It finds the skills in `.claude/skills/` by itself. The `stockscreen-mcp` skill also needs its tool, once: `claude mcp add stockscreen -- uvx stockscreen-mcp`

## Limits

- Scans can be several days behind. The site shows the scan date and price date.
- Growth screens such as CANSLIM find nothing, because the source has no earnings growth for Indian stocks.
- Passing a screen does not prove an edge. This is research, not investment advice, and nothing here places orders.

Sources and licences: [third_party/NOTICE.md](third_party/NOTICE.md)

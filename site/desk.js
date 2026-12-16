"use strict";
// Pure maths first, so tests can run it in Node without a page.
const CH = { stt: .001, exch: .0000307, sebi: 1e-6, ipft: 1e-9, gst: .18, stamp: .00015 };
const BROKERS = { zerodha: { pct: 0, cap: 20, dp: 13 }, fyers: { pct: .003, cap: 20, dp: 12.5 } };
// Delivery round trip on NSE: same formula and statutory rates as .claude/skills/trading-costs/scripts/charges.py
function charges(buy, sell, qty, broker) {
  const b = BROKERS[broker], bv = buy * qty, sv = sell * qty, t = bv + sv;
  const br = v => v > 0 ? Math.min(v * b.pct, b.cap, v * .025) : 0;
  const brokerage = br(bv) + br(sv), ex = t * CH.exch, se = t * CH.sebi, ip = t * CH.ipft;
  return brokerage + t * CH.stt + ex + se + ip + bv * CH.stamp + CH.gst * (brokerage + ex + se + ip) + (sv > 0 ? b.dp * (1 + CH.gst) : 0);
}
// Largest whole quantity whose loss at the stop, charges included, fits the risk budget and the position cap.
function sizeTrade(cap, risk, entry, stop, maxPct, broker) {
  const budget = cap * risk / 100, lim = Math.floor(cap * maxPct / 100 / entry);
  const loss = q => q ? q * (entry - stop) + charges(entry, stop, q, broker) : 0;
  let lo = 0, hi = lim;
  while (lo < hi) { const m = Math.ceil((lo + hi) / 2); loss(m) <= budget ? lo = m : hi = m - 1; }
  return { qty: lo, loss: loss(lo), capped: lo === lim && lim > 0, budget };
}
function passes(v, r) {
  if (r.k === "boolean") return v === r.v;
  if (v == null) return false;
  if (r.k === "categorical") return r.in.includes(v);
  return !(r.min != null && v < r.min) && !(r.max != null && v > r.max);
}
const tick = p => p < 250 ? .01 : p <= 1000 ? .05 : p <= 5000 ? .1 : p <= 10000 ? .5 : p <= 20000 ? 1 : 5;
const toTick = (p, up) => { const t = tick(p); return +((up ? Math.ceil(p / t - 1e-9) : Math.floor(p / t + 1e-9)) * t).toFixed(2); };
if (typeof module !== "undefined") module.exports = { charges, sizeTrade, passes, toTick };

if (typeof document !== "undefined") (async () => {
  const $ = id => document.getElementById(id), esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const store = { get(k, d) { try { return JSON.parse(localStorage.getItem("nsd-" + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem("nsd-" + k, JSON.stringify(v)); } catch { } } };
  const nf = (v, d = 0) => v == null ? "–" : v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  const rs = (v, d = 0) => v == null ? "–" : (v < 0 ? "−₹" : "₹") + nf(Math.abs(v), d);
  const pc = (v, d = 1) => v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + nf(Math.abs(v), d) + "%";
  const cl = v => v > 0 ? "up" : v < 0 ? "down" : "", day = s => { const [y, m, d] = s.split("-"); return `${+d} ${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[m - 1]}`; };
  const med = a => { a = a.filter(x => x != null).sort((x, y) => x - y); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : null; };
  const css = n => { const e = document.createElement("i"); e.style.color = `var(--${n})`; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; };
  const toast = m => { $("toast").textContent = m; $("toast").hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").hidden = true, 2600); };
  let L, H, SK;
  // Refresh button: starts the "Update and publish site" job on GitHub, follows it, then reloads with the new data.
  // The key is typed in by the owner and kept in this browser; it must never be written into these public files.
  const GH = "https://api.github.com/repos/chhatrasalaryal/nse-swing-desk/actions/", JOB = GH + "workflows/site.yml/", wait = ms => new Promise(r => setTimeout(r, ms));
  const getData = async n => { const r = await fetch(`data/${n}.json?t=${Date.now()}`, { cache: "no-store" }); if (!r.ok) throw Error(n); return r.json(); };
  const say = (m, bad) => { $("rf-msg").hidden = !m; $("rf-msg").firstElementChild.textContent = m; $("rf-msg").classList.toggle("bad", !!bad); };
  async function gh(url, body) {
    const r = await fetch(url, { method: body ? "POST" : "GET", cache: "no-store", headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + store.get("key", "") }, body: body && JSON.stringify(body) });
    if (r.ok) return r.status === 204 ? null : r.json().catch(() => null);
    const why = (await r.json().catch(() => ({}))).message ?? "", limit = /rate limit/i.test(why), e = Error(limit ? "GitHub is limiting requests. Try again in a few minutes." : `GitHub answered ${r.status}. ${why}`);
    e.status = r.status; e.key = !limit && (r.status === 401 || r.status === 403 || r.status === 404); throw e;
  }
  const setup = m => { $("rf-err").textContent = m ?? ""; $("rf-key").value = ""; $("rf-forget").hidden = !store.get("key", ""); if (!$("rf-dlg").open) $("rf-dlg").showModal(); };
  async function follow() {
    const runs = async () => (await gh(JOB + "runs?branch=main&per_page=10")).workflow_runs;
    const before = await runs(), seen = new Set(before.map(r => r.id)), end = Date.now() + 12 * 60e3;
    let run = before.find(r => r.status !== "completed"), slips = 0; // join a job that is already going
    if (!run) await gh(JOB + "dispatches", { ref: "main" });
    while (run?.status !== "completed") {
      if (Date.now() > end) throw Error("This is taking longer than usual. The new data will appear here when it finishes, so reload in a few minutes.");
      await wait(4000);
      try {
        run = run ? await gh(GH + "runs/" + run.id) : (await runs()).find(r => !seen.has(r.id));
        const step = run && run.status !== "completed" && (await gh(`${GH}runs/${run.id}/jobs`)).jobs[0]?.steps?.find(s => s.status === "in_progress")?.name;
        say(!step ? "Starting the refresh…" : /build_data/.test(step) ? "Downloading the newest NSE scan and compiling it…" : /check\.py/.test(step) ? "Checking the new data…" : /deploy|upload|configure/i.test(step) ? "Publishing the new data…" : "Getting ready…"); slips = 0;
      } catch (e) { if (e.key || ++slips > 4) throw e; } // ride out a brief network drop
    }
    if (run.conclusion !== "success") throw Error("The refresh did not finish, so the site still shows the last good data. Try again in a few minutes.");
  }
  async function refresh() {
    if (!store.get("key", "")) return setup();
    $("rf").disabled = true; $("rf").textContent = "Refreshing…"; say("Starting the refresh. It usually takes one to two minutes.");
    try {
      const old = await getData("latest").catch(() => null); await follow(); say("Loading the new data…");
      let now = null; for (let i = 0; i < 20 && !(now && now.built_at !== old?.built_at); i++) { if (i) await wait(3000); now = await getData("latest").catch(() => null); }
      if (!now || now.built_at === old?.built_at) throw Error("The refresh finished, but the new data is not showing yet. Reload the page in a minute.");
      const same = L && now.published_at === L.published_at;
      try { sessionStorage.setItem("nsd-done", same ? `Checked just now. The source has nothing newer than the ${day(now.price_date)} prices you already had.` : `Refreshed. Prices are now from ${day(now.price_date)}${now.mid_session ? ", taken during the session" : ""}.`); } catch { }
      location.reload();
    } catch (e) {
      $("rf").disabled = false; $("rf").textContent = "Refresh data";
      if (e.key) { say(""); setup(e.status === 401 ? "GitHub did not accept this key. It may have expired or been copied incompletely. Create a new one." : `GitHub refused this key. Check that it covers nse-swing-desk and that Actions is set to Read and write. (${e.message})`); }
      else say(e instanceof TypeError ? "Could not reach GitHub. Check your connection and try again." : e.message, true);
    }
  }
  $("rf").onclick = refresh; $("rf-close").onclick = () => $("rf-dlg").close(); $("rf-hide").onclick = () => say("");
  $("rf-forget").onclick = () => { store.set("key", ""); $("rf-dlg").close(); toast("Key removed from this browser"); };
  $("rf-form").onsubmit = e => {
    e.preventDefault(); const k = $("rf-key").value.trim();
    if (!/^github_pat_\w+$/.test(k)) return $("rf-err").textContent = "That is not a fine-grained key. It should start with github_pat_.";
    store.set("key", k); if (store.get("key", "") !== k) return $("rf-err").textContent = "This browser is blocking storage, so the key cannot be saved. Try outside private browsing.";
    $("rf-dlg").close(); refresh();
  };
  try { const m = sessionStorage.getItem("nsd-done"); if (m) { say(m); sessionStorage.removeItem("nsd-done"); } } catch { }
  try {
    [L, H, SK] = await Promise.all(["latest", "history", "skills"].map(getData));
  } catch (e) { $("head").textContent = "The scan data did not load"; $("dates").textContent = "Check your connection and reload the page."; return; }
  const R = L.rows.map((a, i) => { const o = { i }; L.cols.forEach((c, j) => o[c] = a[j]); o.to = (o.to ?? 0) / 1e7; if (o.mc) o.mc = Math.round(o.mc / 1e7); return o; }); // rupees to ₹ crore
  const by = new Map(R.map(r => [r.s, r])), P = Object.fromEntries(L.presets.map(p => [p.id, p]));
  for (const p of L.presets) p.set = new Set(p.hits);
  const near = new Set(R.filter(r => L.plans[r.s]).map(r => r.i)), last = H.sessions.length - 1;
  let stars = new Set(store.get("stars", []));

  // Headline
  const st2 = R.filter(r => r.st === 2).length, prev = H.hits.findLastIndex((h, i) => h && i < last), mt = P.minervini.hits.length;
  $("head").textContent = `${near.size} strong NSE stocks are close to a breakout price`;
  $("dates").textContent = `Scan of ${day(L.scan_date)} with prices from ${day(L.price_date)}${L.mid_session ? ", taken during that session" : ""}. Covers ${nf(R.length)} rated NSE stocks. Site refreshed ${new Date(L.built_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} IST.`;
  const dm = prev < 0 ? 0 : mt - H.hits[prev].minervini.length, a50 = R.filter(r => r.e50 > 0).length, up = R.filter(r => r.d1 > 0).length, dn = R.filter(r => r.d1 < 0).length;
  $("figs").innerHTML = [[mt, `pass Minervini's template${prev < 0 ? "" : `, ${dm < 0 ? "−" : "+"}${Math.abs(dm)} since ${day(H.sessions[prev].scan)}`}`], [Math.round(a50 / R.length * 100) + "%", "are above their 50-day average"], [st2, "are in a Stage 2 uptrend"], [`${nf(up)} / ${nf(dn)}`, "rose / fell on the last price day"]].map(([a, b]) => `<div><div class="big">${a}</div><div>${esc(b)}</div></div>`).join("");

  // Filters
  const TO = [0, 1, 2, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000], base = { screen: "near", rs: 1, hi: 100, to: 0, e: 31, st: false, g: "", q: "" };
  const F = { ...base }, order = ["minervini", "vcp", "tight", "rs_power", "power_trend", "pocket_pivot", "accumulation", "se_high_tight_flag", "se_three_weeks_tight", "episodic_pivot", "new_highs", "momentum", "leaders_in_leading_groups", "se_cup_handle", "se_nr7_inside_day", "blue_dot_leaders", "vol_break", "gainers_4pct"];
  const chips = [["near", "Near pivot", near.size], ["all", "All stocks", R.length], ...order.filter(k => P[k]?.hits.length).map(k => [k, P[k].name, P[k].hits.length])];
  $("chips").innerHTML = chips.map(([k, n, c]) => `<button data-k="${esc(k)}">${esc(n)} <span>${nf(c)}</span></button>`).join("");
  const groups = {}; for (const r of R) if (r.grp) (groups[r.grp] ??= []).push(r);
  $("g").innerHTML = `<option value="">All groups</option>` + Object.keys(groups).sort().map(g => `<option>${esc(g)}</option>`).join("");
  const LAB = { rs: "RS rating", st: "Stage", ms: "Minervini score", ma: "50 > 150 > 200-day averages", vcp: "VCP detected", hi: "% below 52-week high", vv: "Volume vs 50-day", gap: "Gap %", pat: "Pattern", adr: "Average daily range %", vs: "VCP score", rs3: "3-month RS", gr: "Group rank", ud: "Up/down volume, 10 days", pp: "Pocket pivot", pt: "Power trend", d1: "Day %", m3: "3-month %", m6: "6-month %", wk: "Week %", to: "Daily turnover" };
  const val = (r, x) => x.f === "to" ? r.to * 1e7 : r[x.f];
  const need = x => x.k === "boolean" ? (x.v ? "yes" : "no") : x.k === "categorical" ? x.in.join(", ").replace(/_/g, " ") : x.f === "to" ? `${rs(x.min / 1e7)} cr or more` : x.min != null && x.max != null ? (x.min === x.max ? `${x.min}` : `${x.min} to ${x.max}`) : x.min != null ? `${x.min} or more` : `${x.max} or less`;
  const ruleText = k => k === "near" ? "Near pivot: passes Minervini's template, within 15% of the 52-week high, between 8% below and 3% above its pivot, no more than 10% above the 20-day EMA, and trades ₹10 crore or more a day." : k === "all" ? "" : `${P[k].name}: ${P[k].rules.map(x => `${LAB[x.f] ?? x.src.replace(/_/g, " ")} ${need(x)}`).join("; ")}.${k === "new_highs" ? " Despite the name, its rule does not check that the stock is at a high." : k === "se_cup_handle" ? " This one is loose, so check the chart." : ""}`;
  let M = [], MS = new Set(), sort = { k: "rs", d: -1 }, shown = 25;
  function apply() {
    const s = F.screen === "near" ? near : F.screen === "all" ? null : P[F.screen].set, q = F.q.trim().toLowerCase();
    M = R.filter(r => q ? (r.s + " " + r.n).toLowerCase().includes(q) : (!s || s.has(r.i)) && (F.rs <= 1 || r.rs >= F.rs) && (F.hi >= 100 || r.hi <= F.hi) && r.to >= TO[F.to] && (F.e >= 31 || r.e20 <= F.e) && (!F.st || r.st === 2) && (!F.g || r.grp === F.g));
    MS = new Set(M.map(r => r.i)); shown = 25;
    for (const b of $("chips").children) { b.classList.toggle("on", b.dataset.k === F.screen); b.setAttribute("aria-pressed", b.dataset.k === F.screen); }
    $("r-rs").value = F.rs; $("r-hi").value = F.hi; $("r-to").value = F.to; $("r-e").value = F.e; $("c-st").checked = F.st; $("g").value = F.g; if ($("q").value !== F.q) $("q").value = F.q;
    $("o-rs").textContent = F.rs <= 1 ? "any" : F.rs; $("o-hi").textContent = F.hi >= 100 ? "any" : F.hi + "%"; $("o-to").textContent = F.to ? `₹${TO[F.to]} cr` : "any"; $("o-e").textContent = F.e >= 31 ? "any" : F.e + "%";
    $("rule").textContent = q ? "Search looks through every stock and ignores the other filters." : ruleText(F.screen);
    $("count").textContent = `${nf(M.length)} ${M.length === 1 ? "stock matches" : "stocks match"}`; table(); draw();
  }
  const COLS = [["s", "Stock", "l"], ["px", "Price"], ["d1", "Day"], ["rs", "RS"], ["hi", "Below high", "x"], ["dp", "From pivot"], ["e20", "Above 20 EMA", "x"], ["to", "Turnover", "x"], ["pat", "Pattern", "x l"], ["gr", "Group rank", "x"]];
  const star = r => `<button class="star ${stars.has(r.s) ? "on" : ""}" data-star="${esc(r.s)}" aria-label="${stars.has(r.s) ? "Remove from" : "Add to"} watchlist: ${esc(r.s)}">${stars.has(r.s) ? "★" : "☆"}</button>`;
  const tr = r => `<tr data-s="${esc(r.s)}"><td class="l"><div style="display:flex;align-items:center">${star(r)}<a href="#radar" data-open="${esc(r.s)}" style="text-decoration:none"><b>${esc(r.s)}</b><small>${esc(r.n)}</small></a></div></td><td>${rs(r.px, 2)}</td><td class="${cl(r.d1)}">${pc(r.d1)}</td><td><b>${r.rs ?? "–"}</b></td><td class="x">${nf(r.hi, 1)}%</td><td>${pc(r.dp)}</td><td class="x">${pc(r.e20)}</td><td class="x">₹${nf(r.to, r.to < 10 ? 1 : 0)} cr</td><td class="x l">${esc((r.pat ?? "–").replace(/_/g, " "))}</td><td class="x">${r.gr ?? "–"}</td></tr>`;
  const thead = `<tr>${COLS.map(([k, n, c = ""]) => `<th class="${c}"><button data-sort="${k}">${n}</button></th>`).join("")}</tr>`;
  const sorted = a => [...a].sort((x, y) => { const p = x[sort.k], q = y[sort.k]; return p == null ? 1 : q == null ? -1 : (p < q ? -1 : p > q ? 1 : 0) * sort.d || y.to - x.to; });
  function table() {
    $("tbl").tHead.innerHTML = thead; $("tbl").querySelectorAll("[data-sort]").forEach(b => { if (b.dataset.sort === sort.k) { b.textContent += sort.d < 0 ? " ↓" : " ↑"; b.parentNode.ariaSort = sort.d < 0 ? "descending" : "ascending"; } });
    $("tbl").tBodies[0].innerHTML = sorted(M).slice(0, shown).map(tr).join("") || `<tr><td class="l" colspan="10">No stock fits all of these filters. Loosen one, or reset.</td></tr>`;
    $("more").hidden = M.length <= shown;
  }

  // Map with session replay
  const cv = $("map"), cx = cv.getContext("2d"); let T = last, hover = null, pts = [], raf = 0;
  const at = (k, i) => { const a = Math.floor(T), f = T - a, p = H[k][a][i], q = f ? H[k][a + 1][i] : p; return p == null || q == null ? null : p + (q - p) * f; };
  const X = 60;
  function draw() {
    const w = cv.clientWidth, h = cv.clientHeight, d = devicePixelRatio || 1; if (!w) return;
    cv.width = w * d; cv.height = h * d; cx.setTransform(d, 0, 0, d, 0, 0);
    const l = 34, b = 40, t = 12, rg = 14, ink = css("ink"), mut = css("mut"), dot = css("dot"), gr = css("green"), line = css("line");
    const x = v => l + (w - l - rg) * (1 - Math.min(v, X) / X), y = v => t + (h - t - b) * (1 - v / 100);
    cx.font = "13px Inter,sans-serif"; cx.lineWidth = 1; cx.strokeStyle = line; cx.fillStyle = mut;
    for (const v of [20, 40, 60, 80]) { cx.beginPath(); cx.moveTo(l, y(v)); cx.lineTo(w - rg, y(v)); cx.stroke(); cx.textAlign = "right"; cx.fillText(v, l - 8, y(v) + 4); }
    cx.textAlign = "center"; for (const v of [0, 15, 30, 45, 60]) cx.fillText(v === 0 ? "At high" : v === X ? "60%+" : v + "%", Math.min(Math.max(x(v), l + 14), w - 26), h - 22);
    cx.fillText("Below 52-week high", (l + w) / 2, h - 4); cx.save(); cx.textAlign = "left"; cx.fillText("RS rating", l + 4, t + 10); cx.restore();
    pts = []; for (const r of R) { const a = T === last ? r.hi : at("hi", r.i), c = T === last ? r.rs : at("rs", r.i); if (a != null && c != null) pts.push([x(a), y(c), Math.min(15, 2 + Math.sqrt(r.to) * .55), r, MS.has(r.i)]); }
    cx.fillStyle = dot; cx.globalAlpha = .55; for (const p of pts) if (!p[4]) { cx.beginPath(); cx.arc(p[0], p[1], Math.max(1.5, p[2] * .5), 0, 7); cx.fill(); }
    cx.fillStyle = gr; cx.strokeStyle = css("bg"); cx.globalAlpha = .85; const on = pts.filter(p => p[4]).sort((a, b) => b[2] - a[2]); for (const p of on) { cx.beginPath(); cx.arc(p[0], p[1], Math.max(4, p[2]), 0, 7); cx.fill(); cx.stroke(); }
    cx.globalAlpha = 1; cx.fillStyle = ink; cx.font = "600 13px Inter,sans-serif"; cx.textAlign = "left"; const boxes = [];
    for (const p of on.slice(0, 60)) { if (boxes.length > 16) break; const tw = cx.measureText(p[3].s).width, r = Math.max(4, p[2]) + 4; for (const bx of [[p[0] + r, p[1] - 7], [p[0] - r - tw, p[1] - 7]]) { const q = [bx[0], bx[1], bx[0] + tw, bx[1] + 15]; if (q[0] > l && q[2] < w - 2 && !boxes.some(o => q[0] < o[2] + 4 && q[2] > o[0] - 4 && q[1] < o[3] && q[3] > o[1])) { boxes.push(q); cx.fillText(p[3].s, q[0], q[1] + 12); break; } } }
    if (hover) { const p = pts.find(p => p[3] === hover); if (p) { cx.strokeStyle = ink; cx.lineWidth = 2.5; cx.beginPath(); cx.arc(p[0], p[1], Math.max(6, p[2] + 2), 0, 7); cx.stroke(); } }
    $("o-t").textContent = day(H.sessions[Math.round(T)].scan); $("t").value = T;
  }
  const hit = e => { const b = cv.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top; let best = null, bd = 22; for (const p of pts) { const q = Math.hypot(p[0] - mx, p[1] - my) - (p[4] ? 6 : 0); if (q < bd) bd = q, best = p; } return best; };
  cv.onpointermove = e => { const p = hit(e), r = p?.[3] ?? null; if (r !== hover) { hover = r; draw(); } const t = $("tip"); t.hidden = !p; if (p) { const v = (k, n) => T === last ? r[n] : H[k][Math.round(T)][r.i]; t.innerHTML = `<b>${esc(r.s)}</b><br>${esc(r.n)}<br>RS ${v("rs", "rs") ?? "–"} · ${rs(v("px", "px"), 2)}`; t.style.left = Math.max(0, Math.min(p[0] + 14, cv.clientWidth - t.offsetWidth)) + "px"; t.style.top = Math.max(0, p[1] - t.offsetHeight - 12) + "px"; } };
  cv.onpointerleave = () => { hover = null; $("tip").hidden = true; draw(); }; cv.onclick = e => { const p = hit(e); if (p) open(p[3].s); };
  $("t").max = last; $("t").step = "any"; const stop = () => { cancelAnimationFrame(raf); raf = 0; $("play").textContent = "Replay"; };
  $("t").oninput = e => { stop(); T = Math.round(+e.target.value); draw(); };
  $("play").onclick = () => { if (raf) { stop(); T = Math.round(T); return draw(); } if (T >= last) T = 0; $("play").textContent = "Pause"; if (matchMedia("(prefers-reduced-motion:reduce)").matches) { T = Math.min(last, Math.floor(T) + 1); stop(); return draw(); } let p0 = performance.now(); const go = n => { T = Math.min(last, T + (n - p0) / 480); p0 = n; if (T >= last) { T = last; stop(); } else raf = requestAnimationFrame(go); draw(); }; raf = requestAnimationFrame(go); };

  // Stock panel
  const ser = (k, i) => H[k].map((a, j) => j === last ? (k === "px" ? R[i].px : R[i].rs) : a[i]);
  function spark(v, lo, hi, label) {
    const ok = v.map((y, x) => [x, y]).filter(p => p[1] != null); if (ok.length < 2) return ""; const a = lo ?? Math.min(...ok.map(p => p[1])), b = hi ?? Math.max(...ok.map(p => p[1])), X = x => 4 + x / last * 392, Y = y => 96 - (y - a) / ((b - a) || 1) * 84;
    return `<h3 style="margin-top:18px">${label}</h3><svg viewBox="0 0 400 110" preserveAspectRatio="none" role="img" aria-label="${label} from ${ok[0][1]} to ${ok.at(-1)[1]}"><polyline points="${ok.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(" ")}" fill="none" stroke="var(--green)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg><div class="row sm mut" style="justify-content:space-between"><span>${day(H.sessions[ok[0][0]].price)}: ${nf(ok[0][1])}</span><span>${day(H.sessions[ok.at(-1)[0]].price)}: ${nf(ok.at(-1)[1])}</span></div>`;
  }
  function open(s) {
    const r = by.get(s); if (!r) return; const inn = L.presets.filter(p => p.set.has(r.i)), miss = L.presets.filter(p => !p.set.has(r.i) && p.rules.length > 1 && p.rules.every(x => x.f)).map(p => [p, p.rules.filter(x => !passes(val(r, x), x))]).filter(([, f]) => f.length === 1 && val(r, f[0]) != null);
    const show = x => { const v = val(r, x); return v == null ? "no data" : typeof v === "boolean" ? (v ? "yes" : "no") : x.f === "to" ? `₹${nf(r.to)} cr` : typeof v === "string" ? v.replace(/_/g, " ") : nf(v, v % 1 ? 1 : 0); };
    $("d").innerHTML = `<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><h2>${esc(r.s)}</h2><button id="d-x">Close</button></div><p>${esc(r.n)}<br><span class="mut sm">${esc(r.grp ?? "")}${r.gr ? `, group rank ${r.gr}` : ""}</span></p><div class="row"><span class="big" style="font-size:30px">${rs(r.px, 2)}</span><span class="${cl(r.d1)}">${pc(r.d1)} on the day</span></div>
<div class="row" style="margin-top:14px"><button class="go" data-plan="${esc(r.s)}">Plan this trade</button>${star(r)}<a href="https://in.tradingview.com/chart/?symbol=${encodeURIComponent(tv(r.s))}" target="_blank" rel="noopener">Open TradingView chart</a></div>
<dl>${[["RS rating", r.rs], ["Stage", r.st], ["Below 52-week high", nf(r.hi, 1) + "%"], ["Pivot", rs(r.pv, 2)], ["From pivot", pc(r.dp)], ["Pivot date", r.pvd ? day(r.pvd) : "–"], ["Base length", r.bw ? r.bw + " weeks" : "–"], ["Base depth", r.bd ? r.bd + "%" : "–"], ["ATR", nf(r.atr, 1) + "%"], ["1 month", pc(r.mo)], ["3 months", pc(r.m3)], ["6 months", pc(r.m6)], ["Turnover", `₹${nf(r.to, r.to < 10 ? 1 : 0)} cr`], ["Market cap", r.mc ? `₹${nf(r.mc)} cr` : "–"], ["Sales, year on year", pc(r.sg, 0)]].map(([a, b]) => `<div><dt>${a}</dt><dd>${esc(b ?? "–")}</dd></div>`).join("")}</dl>
${spark(ser("rs", r.i), 0, 100, "RS rating")}${spark(ser("px", r.i), null, null, "Price, not split-adjusted")}
<h3 style="margin:22px 0 6px">Minervini checks</h3>${P.minervini.rules.map(x => `<div class="ck"><span>${LAB[x.f]}<br><span class="mut sm">needs ${need(x)}</span></span><b class="${passes(val(r, x), x) ? "up" : "down"}">${esc(show(x))} ${passes(val(r, x), x) ? "✓" : "✗"}</b></div>`).join("")}
<h3 style="margin:22px 0 8px">On these screens</h3><div class="tags">${inn.map(p => `<span>${esc(p.name)}</span>`).join("") || "None today"}</div>
${miss.length ? `<h3 style="margin:22px 0 6px">One rule short</h3>${miss.map(([p, [x]]) => `<div class="ck"><span>${esc(p.name)}</span><span>${esc(LAB[x.f] ?? x.f)} is ${esc(show(x))}, needs ${esc(need(x))}</span></div>`).join("")}` : ""}`;
    if (!$("dlg").open) $("dlg").showModal(); $("dlg").scrollTop = 0; $("d-x").onclick = () => $("dlg").close();
  }
  $("dlg").onclick = e => { if (e.target === $("dlg")) $("dlg").close(); };

  // What changed
  const days = H.hits.map((h, i) => h ? i : -1).filter(i => i >= 0), opt = i => `<option value="${i}">${day(H.sessions[i].scan)}</option>`;
  $("ch-p").innerHTML = order.filter(k => P[k]).map(k => `<option value="${k}">${esc(P[k].name)}</option>`).join(""); $("ch-a").innerHTML = $("ch-b").innerHTML = days.map(opt).join(""); $("ch-b").value = days.at(-1); $("ch-a").value = days.at(-2) ?? days.at(-1);
  const li = (r, v) => `<button class="li" data-open="${esc(r.s)}"><span><b>${esc(r.s)}</b><br><span class="mut sm">${esc(r.n)}</span></span><span>${v}</span></button>`;
  function changes() {
    const a = +$("ch-a").value, b = +$("ch-b").value, k = $("ch-p").value, A = new Set(H.hits[a][k]), B = new Set(H.hits[b][k]), o = (x, y) => (R[y].rs ?? 0) - (R[x].rs ?? 0);
    const inn = [...B].filter(i => !A.has(i)).sort(o), out = [...A].filter(i => !B.has(i)).sort(o), g = R.filter(r => r.to >= 10 && H.rs[a][r.i] != null && H.rs[b][r.i] != null).map(r => [r, H.rs[b][r.i] - H.rs[a][r.i]]).sort((x, y) => y[1] - x[1]).slice(0, 15);
    const col = (t, l) => `<div><h3>${t}</h3>${l}</div>`, lst = x => x.slice(0, 40).map(i => li(R[i], `RS ${H.rs[b][i] ?? "–"}`)).join("") + (x.length > 40 ? `<p class="mut sm">and ${x.length - 40} more</p>` : "") || `<p class="mut">No stocks.</p>`;
    $("ch").innerHTML = a === b ? "<p>Pick two different sessions.</p>" : col(`${inn.length} joined the screen`, lst(inn)) + col(`${out.length} dropped off`, lst(out)) + col("Biggest RS climbers, ₹10 cr+ turnover", g.map(([r, d]) => li(r, `${H.rs[a][r.i]} → ${H.rs[b][r.i]}<br><span class="up">${d > 0 ? "+" : ""}${d}</span>`)).join(""));
  }
  for (const i of ["ch-p", "ch-a", "ch-b"]) $(i).onchange = changes;

  // Groups
  let gk = "rs"; const G = Object.entries(groups).filter(([, a]) => a.length >= 4).map(([n, a]) => ({ n, c: a.length, rs: med(a.map(r => r.rs)), mo: med(a.map(r => r.mo)), tt: a.filter(r => P.minervini.set.has(r.i)).length / a.length * 100 }));
  function tiles() {
    const a = [...G].sort((x, y) => (y[gk] ?? -99) - (x[gk] ?? -99)), n = a.length; document.querySelectorAll("[data-g]").forEach(b => b.classList.toggle("on", b.dataset.g === gk));
    $("tiles").innerHTML = a.map((g, i) => { const p = Math.round(Math.max(0, 1 - i / n * 1.15) * 88); return `<button data-grp="${esc(g.n)}" style="flex:${g.c} 1 ${Math.min(240, 120 + g.c * 4)}px;background:color-mix(in oklab,#00a862 ${p}%,var(--mist));color:${p > 48 ? "#04140c" : "var(--ink)"}"><span>${esc(g.n)} · ${g.c}</span><b>${gk === "rs" ? nf(g.rs) : gk === "tt" ? nf(g.tt) + "%" : pc(g.mo)}</b></button>`; }).join("");
  }

  // Trade plan
  const pv = store.get("plan", {}), pf = { s: "p-s", c: "p-c", r: "p-r", m: "p-m", b: "p-b" }; $("syms").innerHTML = R.map(r => `<option value="${esc(r.s)}">${esc(r.n)}</option>`).join("");
  $("p-c").value = pv.c ?? 500000; $("p-r").value = pv.r ?? 1; $("p-m").value = pv.m ?? 20; $("p-b").value = pv.b ?? "fyers";
  function suggest(s) {
    const r = by.get(s); if (!r) return; const p = L.plans[s], trig = p ? p.trigger : r.pv ? toTick(r.pv * 1.002, true) : r.px, e = r.px != null && r.px > trig ? toTick(r.px) : trig;
    $("p-e").value = e; $("p-x").value = toTick(Math.max(e * .92, e - 2 * (r.px ?? e) * (r.atr ?? 4) / 100)); plan();
  }
  function plan() {
    const s = $("p-s").value.trim().toUpperCase(), r = by.get(s), [c, k, e, x, m] = ["p-c", "p-r", "p-e", "p-x", "p-m"].map(i => +$(i).value), b = $("p-b").value, out = $("p-out"); store.set("plan", { s, c, r: k, m, b });
    if (!(c > 0 && k > 0 && e > 0 && x > 0 && m > 0)) return out.innerHTML = `<p class="note">Fill in capital, risk, entry and stop to see the size.</p>`;
    if (x >= e) return out.innerHTML = `<p class="note">The stop has to be below the entry for a buy.</p>`;
    const z = sizeTrade(c, k, e, x, Math.min(m, 100), b), q = z.qty; if (!q) return out.innerHTML = `<p class="note">Even one share would risk or cost more than your limits. Use a tighter stop or skip this trade.</p>`;
    const R1 = e - x, T2 = toTick(e + 2 * R1), T3 = toTick(e + 3 * R1), net = p => (p - e) * q - charges(e, p, q, b); let be = e; while (net(be) < 0) be += tick(e); const top = T3 + R1 * .25, bot = x - R1 * .25, y = p => (top - p) / (top - bot) * 290, w = [];
    if (r?.px != null && L.plans[s] && r.px > L.plans[s].limit) w.push(`The last price is past the ${rs(L.plans[s].limit, 2)} chase limit.`); if (R1 / e > .081) w.push("The stop is more than 8% away, which is wide for a swing trade."); if (k > 2) w.push("Risking more than 2% on one trade makes a losing run expensive."); if (r && r.st !== 2) w.push(`${s} is not in a Stage 2 uptrend.`); if (r && q * e > r.to * 1e7 * .01) w.push("This order is over 1% of the stock's daily turnover, so fills may slip.");
    const ln = (p, t) => `<div style="top:${y(p).toFixed(0)}px"><b>${rs(p, 2)}</b> ${t}</div>`;
    out.innerHTML = `<div class="big" style="font-size:clamp(30px,4.5vw,46px)">Buy ${nf(q)} shares</div><p>${r ? esc(r.n) + ". " : ""}Uses ${rs(q * e)}, ${nf(q * e / c * 100, 1)}% of your capital${z.capped ? ", held down by your one-stock limit" : ""}. If the stop fills at its price, you lose ${rs(z.loss)} including charges. You break even at ${rs(be, 2)}.</p><div class="lad"><i style="top:${y(T3)}px;height:${y(e) - y(T3)}px;background:var(--green)"></i><i style="top:${y(e)}px;height:${y(x) - y(e)}px;background:var(--down)"></i>${ln(T3, `3R target, <span class="up">${rs(net(T3))} after charges</span>`)}${ln(T2, `2R target, <span class="up">${rs(net(T2))} after charges</span>`)}${ln(e, "entry")}${ln(x, `stop, <span class="down">${rs(-z.loss)}</span>`)}</div>${w.length ? `<p class="note">${w.map(esc).join(" ")}</p>` : ""}<p class="mut sm">A gap below the stop can lose more. Taxes are not included. ${b === "fyers" ? "FYERS: 0.3% or ₹20 an order, whichever is lower, plus ₹12.50 and GST when you sell. " : ""}Charge rates were last checked in late 2026; confirm on a contract note.</p>`;
  }
  $("p-s").onchange = e => { e.target.value = e.target.value.trim().toUpperCase(); by.has(e.target.value) ? suggest(e.target.value) : toast("That symbol is not in the scan"); }; $("p-reset").onclick = () => suggest($("p-s").value);
  for (const i of ["p-c", "p-r", "p-e", "p-x", "p-m", "p-b"]) $(i).oninput = plan;
  const first = pv.s && by.has(pv.s) ? pv.s : sorted(R.filter(r => near.has(r.i)))[0]?.s ?? R[0].s;

  // Watchlist and copy
  const tv = s => "NSE:" + s.replace(/[&-]/g, "_"), fy = s => `NSE:${s}-EQ`, wl = () => [...stars].map(s => by.get(s)).filter(Boolean);
  const watch = () => { const a = wl(); $("wt").hidden = !a.length; $("w-empty").hidden = !!a.length; $("wt").tHead.innerHTML = `<tr>${COLS.map(([, n, c = ""]) => `<th class="${c}">${n}</th>`).join("")}</tr>`; $("wt").tBodies[0].innerHTML = a.map(tr).join(""); $("w-dl").hidden = !a.length || !/github\.io$|^localhost$/.test(location.hostname); };
  $("w-dl").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([wl().map(r => fy(r.s)).join("\n")], { type: "text/plain" })); a.download = "fyers_watchlist.txt"; a.click(); };
  async function copy(k) { const a = k.endsWith("-w") ? wl() : sorted(M), cap = k.startsWith("fy") ? 250 : 1000, b = a.slice(0, cap); if (!b.length) return toast("There is nothing to copy"); try { await navigator.clipboard.writeText(b.map(r => k.startsWith("fy") ? fy(r.s) : tv(r.s)).join(k.startsWith("fy") ? "\n" : ",")); toast(`Copied ${b.length} symbols${a.length > cap ? ` (first ${cap})` : ""}`); } catch { toast("Your browser blocked copying"); } }

  // Calendar, skills, notes
  const evs = () => { $("ev").innerHTML = L.events.filter(e => !$("ev-h").checked || e.impact !== "low").map(e => `<div class="ev"><b>${day(e.date)}</b><div>${esc(e.title)}<p class="mut">${esc(e.why)}</p></div><span class="sm ${e.impact === "high" ? "down" : "mut"}">${esc(e.impact)} impact${/verified|^computed$/.test(e.status) ? "" : "<br>confirm date"}</span></div>`).join("") || "<p>No dates loaded.</p>"; }; $("ev-h").onchange = evs;
  const sk = () => { const q = $("sk-q").value.toLowerCase(), a = SK.filter(s => (s.name + s.desc).toLowerCase().includes(q)); $("sk").innerHTML = a.map(s => `<div><h3>${esc(s.name)}</h3><p title="${esc(s.desc)}">${esc(s.desc)}</p>${s.calc ? `<span class="sm mut">Includes a calculator</span>` : ""}</div>`).join("") || "<p>No skill matches.</p>"; }; $("sk-h").textContent = `${SK.length} skills in this repo`; $("sk-q").oninput = sk;
  const zero = L.presets.filter(p => !p.hits.length).map(p => p.name);
  $("notes").innerHTML = [`Ratings are from the ${day(L.scan_date)} scan. Prices and pivots are from ${day(L.price_date)}${L.mid_session ? " and were captured before that day's close" : ""}. Check a live chart before acting.`, L.skipped_newer.length ? `Newer scans (${L.skipped_newer.map(day).join(", ")}) were skipped because their price data was incomplete.` : "", `The replay uses ${H.sessions.length} complete sessions since ${day(H.sessions[0].scan)}. Days with missing prices are left out, so the gaps are uneven.`, zero.length ? `These screens have no matches today: ${zero.join(", ")}. The growth ones can't work for India because the source has no earnings growth for these stocks.` : "", "Passing a screen is not proof of an edge. Screens can lose money, especially in a weak market.", "Results dates, ASM/GSM surveillance and circuit limits are not checked here."].filter(Boolean).map(t => `<li>${esc(t)}</li>`).join("");

  // Events
  $("chips").onclick = e => { const b = e.target.closest("[data-k]"); if (b) { F.screen = b.dataset.k; F.q = ""; apply(); } };
  const bind = (id, k, f = v => +v) => $(id).oninput = e => { F[k] = f(e.target.value); apply(); }; bind("r-rs", "rs"); bind("r-hi", "hi"); bind("r-to", "to"); bind("r-e", "e"); bind("q", "q", String); bind("g", "g", String); $("c-st").onchange = e => { F.st = e.target.checked; apply(); }; $("reset").onclick = () => { Object.assign(F, base); apply(); }; $("more").onclick = () => { shown += 50; table(); };
  document.addEventListener("click", e => {
    const q = s => e.target.closest(s); let b;
    if (b = q("[data-star]")) { const s = b.dataset.star; stars.has(s) ? stars.delete(s) : stars.add(s); store.set("stars", [...stars]); document.querySelectorAll("[data-star]").forEach(x => { if (x.dataset.star === s) { x.classList.toggle("on", stars.has(s)); x.textContent = stars.has(s) ? "★" : "☆"; } }); watch(); return; }
    if (b = q("[data-sort]")) { const k = b.dataset.sort; sort = { k, d: sort.k === k ? -sort.d : ["s", "pat", "hi", "gr"].includes(k) ? 1 : -1 }; return table(); }
    if (b = q("[data-plan]")) { $("dlg").close(); $("p-s").value = b.dataset.plan; suggest(b.dataset.plan); location.hash = "plan"; return; }
    if (b = q("[data-copy]")) return copy(b.dataset.copy); if (b = q("[data-g]")) { gk = b.dataset.g; return tiles(); }
    if (b = q("[data-grp]")) { Object.assign(F, base, { screen: "all", g: b.dataset.grp }); location.hash = "radar"; return apply(); }
    if (b = q("[data-open]")) { e.preventDefault(); return open(b.dataset.open); } if (b = q("tr[data-s]")) open(b.dataset.s);
  });
  const views = [...document.querySelectorAll("section.v")].map(s => s.id.slice(2));
  function route() { const v = views.includes(location.hash.slice(1)) ? location.hash.slice(1) : "radar"; for (const x of views) $("v-" + x).hidden = x !== v; $("band").hidden = v !== "radar"; for (const a of $("nav").children) { const on = a.hash === "#" + v; a.classList.toggle("on", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); } scrollTo(0, 0); if (v === "radar") draw(); }
  addEventListener("hashchange", route); const ro = new ResizeObserver(() => draw()); ro.observe(cv); const mo = new MutationObserver(() => draw()); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] }); matchMedia("(prefers-color-scheme:dark)").addEventListener("change", draw);
  apply(); changes(); tiles(); $("p-s").value = first; suggest(first); watch(); evs(); sk(); route();
})();

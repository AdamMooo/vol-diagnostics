# Vol Diagnostics — Vol & Dealer Microstructure Monitor for SPY/QQQ/IWM

[![Daily Vol Report](https://github.com/AdamMooo/vol-diagnostics/actions/workflows/daily-report.yml/badge.svg)](https://github.com/AdamMooo/vol-diagnostics/actions/workflows/daily-report.yml)

Implied-vol and dealer-gamma diagnostics for **SPY, QQQ, IWM** — built for an index income-sleeve PM (covered calls / cash-secured puts). It combines a self-collected archive of CBOE option chains with the free CBOE vol-index history, and surfaces how expensive protection is, where on the surface that expensiveness sits, how the surface is moving, and how dealer positioning is likely to behave.

**Descriptive only — no trade signals, no predictive claims.**

> **Data status (Dec 2026).** Cboe closed automated access to its free delayed option chains after the Nov 18, 2026 session. The chains collected up to then — daily SPY/QQQ/IWM snapshots from May 6, with full surfaces from May 28 (118 sessions, ~600k quotes) — are kept as a fixed historical archive. **Risk Lens** and the **VRP percentile** still update every trading day from Cboe's published vol-index history. `config.CHAIN_FEED_LIVE` is the switch if a licensed feed is ever added.

Current metrics: VRP percentile (vol-index − RV20 ranked over a 252-session window), IV30, 25Δ skew, an interactive 3D implied-vol surface (OTM convention, log-moneyness), surface evolution (ΔIV at 5/10/20-day horizons), net GEX (≤20 DTE), γ-flip, and OI walls — each shown as a raw, labeled number with percentile context where enough history exists.

## Vol Lab: the front page

`site/` holds two static pages served at `/`: results (`index.html`) and derivations (`math.html`). Charts are plain JavaScript and KaTeX is vendored. The Streamlit dashboard is at `/desk/`. It covers arbitrage-aware SVI, variance-swap replication against VIX, Heston, skew scaling, the skew-stickiness ratio and surface PCA, on the frozen archive.

```bash
python -m engine.vollab.build      # ~10 min: fits, statistics -> engine/vollab/results/
python -m engine.vollab.export     # seconds: site/vol.json
python -m http.server -d site      # preview at http://localhost:8000
```

Only fitted parameters and statistics are committed, never raw quotes.

## Setup

Runs on Linux, macOS, WSL, or native Windows — Python 3.11+, no platform-specific steps.

```bash
python3 -m venv .venv
source .venv/bin/activate       # Windows: .venv\Scripts\activate
pip install -r requirements.txt
streamlit run app.py            # http://localhost:8501
```

Data is entirely free — archived CBOE delayed-quote chains (through Nov 18, 2026), CBOE vol-index CSVs, yfinance closes, and the FRED `^IRX` risk-free rate. No API key, no vendor feed.

The dashboard runs against whatever history is in `out/`; it starts clean with none. Daily snapshots are what accrue the chain-derived metrics over time.

## Running

**Interactive dashboard** — `streamlit run app.py`, opens at `http://localhost:8501`.

**Daily email report.** Transport is chosen automatically: Outlook COM on Windows, SMTP everywhere else (`engine/report/emailer.py`). SMTP settings come from `.env`.

```bash
python -m engine.run_daily --send
python -m engine.run_daily --dry-run   # writes out/index-vol-report-YYYY-MM-DD.html, no email
```

**Single-ticker CLI:**
```bash
python -m engine.run_gex               # SPY
python -m engine.run_gex --ticker QQQ  # or IWM
```

**Deploy / data sync** (needs the Oracle SSH key at `~/.ssh/vol-diagnostics.key`, mode `600`):
```bash
ssh -i ~/.ssh/vol-diagnostics.key ubuntu@40.233.113.63 "cd ~/vol-diagnostics && git pull && docker compose up -d --build"
bash scripts/sync-from-oracle.sh       # Windows: .\scripts\sync-from-oracle.ps1
```

If SSH fails, check the key's permissions first — `stat -c '%a' ~/.ssh/vol-diagnostics.key` should read `600`.

> Home-PC reminder: the Oracle VM is the real bottleneck. The instance is still effectively limited to a 1 vCPU / low-resource shape, so data jobs are running late or partial and staling the freshness check even when some data exists. When you’re back on the main computer, do the Oracle VM capacity fix first (increase CPU/RAM and clear disk pressure), then push any workflow or deployment changes upstream from that machine and verify the next automated run.

## Dashboard

| Section | What it shows |
|---------|--------------|
| **Top bar + freshness banner** | Selected tickers · date · whether the stored snapshots are current through the latest NYSE session (green) or missing sessions (amber) |
| **Cards + read** | Spot, net GEX, γ-flip, 25Δ skew, IV30, VRP percentile. Accent bar = sign of net GEX (no categorical regime label). A plain-English read sits on top, **credibility-gated** — chips only appear when backed by enough history |
| **Vol surface** | Interactive 3D implied-vol surface (OTM convention, log-moneyness) with mouse-driven smile/term slices — **Today**, a two-date ΔIV **Compare**, and a day-by-day surface **Evolution** ("video", Level ↔ Change) |
| **Positioning** | OI-led — GEX is demoted (capped ≤20 DTE, labeled a model construct); call/put walls labeled **(model)** vs **(raw OI)** so the two are never confused |
| **Methodology & Assumptions** | Full caveat block: free CBOE feed (no OPRA), CBOE American option model, live `^IRX` rate, all filters explicit, model-construct tags on γ-flip + walls, dealer-positioning assumption |

Chain views read the stored parquet archive; `run_daily` refreshes the vol indices and Risk Lens each trading day.

## Severity monitor & alerts

`engine/monitor/` ranks each metric×ticker pair by ECDF percentile — a dual level rank (deep history + trailing 1yr) plus a two-sided k=5 change rank — and drives a hysteresis state machine (entry / escalate / exit at percentile bands 90 / 94 / 85, gap 5) so alerts latch cleanly instead of flickering. Bands are calibrated to a false-alarm budget of ~1 episode/week; re-run the calibration over stored history any time:

```bash
python -m engine.monitor.calibration
```

Two deliberate design points: metrics only rank once they clear a 252-session credibility floor (today only ~5 of 17 pairs qualify — VRP across the three underlyings plus two SPY term ratios; the chain-derived metrics cold-started ~2026-05 and mature toward ~2027), and **silence is information** — no alert firing is itself a read on the environment. The severity output is computed daily inside `run_daily`; the dedicated monitor UI is Phase 27 (in progress).

## Defensibility

**Peer-reviewed predictive backing:**
- **Skew (25Δ put − 50Δ call)** — Xing, Zhang & Zhao (2010, *JFQA*) — 10.9% annual alpha on skew-sorted portfolios.

**Mechanistic / derivable:**
- **Net GEX** — Gatheral / Bergomi dollar-gamma framework; dealer-net-short positioning empirically confirmed by Garleanu, Pedersen & Poteshman (2009, *RFS*).
- **IV surface** — OTM convention (Gatheral §2.1); log-moneyness axes per Cont & da Fonseca (2002).
- **VRP** — Carr & Wu (2009); implied minus realized variance as a descriptive premium measure.

**Model constructs (descriptive, not predictive):**
- **γ-flip** (the gamma-sign-flip level) — no peer-reviewed paper tests it as a price level. Read it as the model's threshold, not a target.
- **Call/Put wall strikes** — trader lore. Describes where OI gamma is concentrated, not support/resistance.

**Explicitly removed for rigor:** vanna/charm exposures, hand-tuned regime labels, vs-yesterday classifier, wall clusters, OI×vega weighting — each carried more assumption than benefit.

Full research: [`research/methodology-deep-review.md`](research/methodology-deep-review.md) — academic literature with SSRN/DOI citations, independently fact-checked against primary sources (2026-07-27 audit).

## Layout

The diagnostics engine lives in `engine/`, grouped by domain (orchestration + shared config at the root):

| Path | Purpose |
|------|---------|
| `app.py` | Streamlit dashboard — cards + read, interactive surface, positioning |
| `engine/config.py`, `engine/compute.py` | Shared constants + the `compute_ticker()` pipeline (single source for daily + dashboard) |
| `engine/run_daily.py`, `engine/run_gex.py` | Daily email orchestrator and single-ticker CLI |
| `engine/data/` | `data_loader` (CBOE chains), `vol_index` (CBOE vol-index CSVs), `validation` (parquet snapshots), `surface_history` |
| `engine/gex/` | `greeks_engine`, `exposure_engine`, `analytics` — the dealer-gamma subdomain |
| `engine/surface/` | `surface_interactive`, `surface_evolution`, `surface_sweep` |
| `engine/vol/` | `vol_metrics`, `vrp_history` (deep VRP percentile) |
| `engine/report/` | `card_model` (canonical card shared by email + dashboard), `report`, `png_export`, `emailer`, `observation` |

The data source is isolated to `engine/data/data_loader.py` — a Bloomberg swap is a one-class change.

## Scheduling

The daily report runs on **GitHub Actions** (`.github/workflows/daily-report.yml`), firing weekdays after the NYSE close (trading days gated internally by `is_trading_day()`). The former local Windows Task Scheduler job (`runners/gex_daily.ps1`) was retired 2026-07-14 and removed; to run the report locally, invoke `python -m engine.run_daily --send` directly.

## Tests

```bash
python -m pytest engine/tests/ -q
```

Covers data loading, GEX aggregation, gamma profile, analytics, the vol surface and its evolution, VRP history, the severity monitor (ranker, hysteresis, calibration), email rendering, the canonical card, the snapshot store, and dashboard boot.

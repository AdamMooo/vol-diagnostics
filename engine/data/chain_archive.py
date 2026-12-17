"""
Read a ticker from the frozen option-chain archive (config.CHAIN_FEED_LIVE = False).

Returns the same dict shape as compute.compute_ticker so the dashboard renders either
source. Two clocks, deliberately kept apart:

* chain-derived fields (spot, IV30, skew, GEX, surface, OI) are as of the LAST ARCHIVED
  session and never move — `summary["as_of"]` carries that date;
* VRP, VIX term ratios and VVIX ride Cboe's published vol-index history, which is still
  updated daily — `summary["vol_as_of"]` carries that one.

Fields the archive never stored (expected move, OI walls) are absent, not estimated.
"""
from __future__ import annotations

import datetime

import pandas as pd
from scipy.stats import percentileofscore

from engine import config
from engine.data.oi_history import load_oi_snapshot
from engine.data.surface_history import load_surface_snapshot
from engine.data.validation import load_history


def load_archived_ticker(ticker: str, vvix: float | None = None) -> dict:
    """Last archived session for `ticker`. Raises ValueError if the archive is missing."""
    from engine.vol.vol_metrics import compute_term_ratios
    from engine.vol.vrp_history import vrp_history_series

    hist = load_history(ticker, days=1)
    if hist.empty:
        raise ValueError(f"no archived chain snapshots for {ticker}")
    row = hist.iloc[0]
    as_of: datetime.date = row["date"]
    summary = {k: (None if pd.isna(v) else v) for k, v in row.items() if k != "date"}
    summary["as_of"] = as_of

    surface_df, spot = load_surface_snapshot(ticker, as_of)
    spot = spot if spot is not None else summary.get("spot")

    # The stored vrp/rv20 belong to the archived session; replace them with the live series.
    summary.update(rv20=None, vrp=None, vrp_pct=None, vrp_pct_n=0, vol_as_of=None)
    vrp = vrp_history_series(ticker)
    if vrp is not None and not vrp.empty:
        summary["vrp"] = float(vrp.iloc[-1])
        summary["vrp_pct"] = int(percentileofscore(vrp.to_numpy(), summary["vrp"], kind="rank"))
        summary["vrp_pct_n"] = len(vrp)
        summary["vol_as_of"] = vrp.index[-1]
    summary.update(compute_term_ratios(ticker))
    summary["vvix"] = vvix

    return {
        "summary": summary, "spot": spot, "surface_df": surface_df,
        "surface_diag": {k: summary.get(k) for k in ("coverage_pct", "fit_rmse", "max_resid")},
        "vrp": summary["vrp"],
        "vrp_trail": None if vrp is None else vrp.tail(config.HISTORY_DAYS).tolist(),
        "expiry_oi_df": load_oi_snapshot(ticker, as_of),
    }

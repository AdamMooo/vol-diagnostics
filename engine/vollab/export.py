"""
Turn the Vol Lab results into the one file the public page loads.

    python -m engine.vollab.export           # seconds; writes site/vol.json

Fitted values and statistics only, never raw quotes.
"""
from __future__ import annotations

import json
import pathlib

import numpy as np
import pandas as pd

from engine.vollab import heston, svi
from engine.vollab.build import OUT, TICKERS, at_tenor

SITE = pathlib.Path(__file__).resolve().parents[2] / "site"
Z = np.round(np.linspace(-2.0, 1.2, 17), 2)          # inside the quoted strikes on most slices
DTE = np.array([8, 10, 12, 15, 18, 22, 27, 33, 40, 50, 60, 75, 90, 105, 120])
PARAMS = ["a", "b", "rho", "m", "s"]


def surface(y: pd.DataFrame) -> np.ndarray:
    """Implied vol on (Z, DTE), interpolated between expiries in total variance."""
    y = y.sort_values("dte")
    w = np.array([svi.total_var(Z * r.atm / 100 * np.sqrt(r.T), (r.a, r.b, r.rho, r.m, r.s))
                  for r in y.itertuples()])
    T = DTE / 365
    return np.array([100 * np.sqrt(np.interp(T, y["T"], np.maximum(w[:, j], 1e-9)) / T) for j in range(len(Z))])


def ticker_block(s: pd.DataFrame) -> dict:
    groups = [(d, y) for d, y in s.groupby("date")]
    return dict(
        dates=[f"{d:%Y-%m-%d}" for d, _ in groups],
        spot=[round(float(y["spot"].iloc[0]), 2) for _, y in groups],
        atm30=at_tenor(s, "atm", 30).round(2).tolist(),
        skew30=at_tenor(s, "skew", 30).round(3).tolist(),
        # tenths of a vol point, flattened (Z, DTE): keeps the file small
        iv=[np.rint(10 * surface(y)).astype(int).ravel().tolist() for _, y in groups])


def presets(spy: pd.DataFrame) -> list[dict]:
    """Real 30-day SPY smiles for the calm and stressed ends of the archive."""
    atm = at_tenor(spy, "atm", 30)
    out = []
    for name, d in (("calmest", atm.idxmin()), ("most stressed", atm.idxmax())):
        y = spy[spy["date"] == d]
        r = y.loc[(y["dte"] - 30).abs().idxmin()]
        out.append(dict(name=name, date=f"{d:%Y-%m-%d}", dte=int(r["dte"]), T=round(float(r["T"]), 5),
                        p=[round(float(r[c]), 6) for c in PARAMS]))
    return out


def integrand(hes: pd.DataFrame) -> dict:
    """The raw Lewis integrand at the money against the gap to Black-Scholes, for the median
    SPY calibration (both times u, for a log axis), and what a 160-node rule on the raw one costs in vol points."""
    p = hes[hes["ticker"] == "SPY"][list(heston.NAMES)].median().to_numpy()
    u = np.geomspace(0.02, 3000, 240)
    out = dict(params=[round(float(x), 4) for x in p], u=[float(f"{x:.4g}") for x in u], cases=[])
    for dte in (7, 30, 120):
        T = dte / 365
        v0, kappa, theta = p[:3]
        var = (theta + (v0 - theta) * -np.expm1(-kappa * T) / (kappa * T)) * T
        umax = 45 / np.sqrt(var)
        raw = lambda x: np.real(heston.char_fn(x - 0.5j, T, p)) / (x * x + 0.25)
        bs = lambda x: np.exp(-0.5 * var * (x * x + 0.25)) / (x * x + 0.25)
        nodes, w = umax * (heston._X + 1) / 2, umax * heston._W / 2
        naive, good = 1 - raw(nodes) @ w / np.pi, heston.call(0.0, T, p)[0]
        vega = heston.norm.pdf(np.sqrt(var) / 2) * np.sqrt(T)
        out["cases"].append(dict(dte=dte, raw=[float(f"{x:.4g}") for x in u * raw(u)], gap=[float(f"{x:.4g}") for x in u * (raw(u) - bs(u))],
                                 nodes=[round(float(x), 3) for x in nodes if x < 3000],
                                 err=round(float(100 * (naive - good) / vega), 2)))
    return out


def main() -> None:
    s = pd.read_parquet(OUT / "slices.parquet")
    stats = json.loads((OUT / "stats.json").read_text())
    data = dict(z=Z.tolist(), dte=DTE.tolist(), stats=stats,
                surf={t: ticker_block(s[s["ticker"] == t]) for t in TICKERS},
                presets=presets(s[s["ticker"] == "SPY"]),
                integrand=integrand(pd.read_parquet(OUT / "heston.parquet")))
    SITE.mkdir(exist_ok=True)
    text = json.dumps(data, separators=(",", ":"))
    if "NaN" in text:
        raise ValueError("NaN in export: a series does not cover every session")
    (SITE / "vol.json").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()

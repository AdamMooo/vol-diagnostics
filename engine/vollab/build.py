"""
Build every number on the Vol Lab page from the frozen chain archive.

    python -m engine.vollab.build            # ~minutes; writes engine/vollab/results/

The archive no longer changes, so results are committed and the page does no fitting.
Only fitted parameters and statistics are written, never raw quotes.
"""
from __future__ import annotations

import json
import os
import pathlib
from concurrent.futures import ProcessPoolExecutor

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
import pandas as pd

from engine.data.surface_history import STORE_DIR
from engine.data.vol_index import load_vol_index
from engine.vollab import heston, svi

OUT = pathlib.Path(__file__).parent / "results"
TICKERS = ("SPY", "QQQ", "IWM")
MIN_DTE, MAX_DTE, MIN_QUOTES = 5, 200, 12
TENORS = (14, 30, 60, 90)
Z_GRID = np.array([-2.0, -1.5, -1.0, -0.5, 0.0, 0.5, 1.0])


# ── carry ────────────────────────────────────────────────────────────────────

def carry(ticker: str, dates) -> pd.DataFrame:
    """Daily r (13-week T-bill) and q (trailing-12-month dividends / price). The archive
    holds one OTM quote per strike, so the forward cannot be implied from parity."""
    import yfinance as yf
    idx = pd.DatetimeIndex(dates)
    irx = yf.Ticker("^IRX").history(start="2026-04-01", end="2026-12-01")["Close"]
    px = yf.Ticker(ticker).history(start="2025-04-01", end="2026-12-01", auto_adjust=False)
    for s in (irx, px):
        s.index = s.index.tz_localize(None).normalize()
    ttm = px["Dividends"].rolling("365D").sum() / px["Close"]
    return pd.DataFrame({"r": irx.reindex(idx, method="ffill") / 100,
                         "q": ttm.reindex(idx, method="ffill")})


# ── per-session fits ─────────────────────────────────────────────────────────

def fit_session(job):
    ticker, date, quotes, r, q, with_heston = job
    spot, rows, pts = float(quotes["spot"].iloc[0]), [], []
    for dte, y in quotes.groupby("dte"):
        if not MIN_DTE <= dte <= MAX_DTE:
            continue
        T = dte / 365
        F = spot * np.exp((r - q) * T)
        k, iv = np.log(y["strike"].to_numpy() / F), y["iv_pct"].to_numpy() / 100
        keep = np.abs(k) < 6 * iv[np.argmin(np.abs(k))] * np.sqrt(T)
        k, iv = k[keep], iv[keep]
        if len(k) < MIN_QUOTES or k.min() > -0.02 or k.max() < 0.01:
            continue
        grid = np.linspace(k.min(), k.max(), 200)
        raw = svi.fit(k, iv, T)
        g_raw, p = svi.durrleman(grid, raw).min(), raw
        if g_raw < 0:
            p = svi.fit(k, iv, T, arb_penalty=1.0)
        rmse = lambda x: 100 * np.sqrt(np.mean((np.sqrt(np.maximum(svi.total_var(k, x), 1e-9) / T) - iv) ** 2))
        vol, skew = svi.atm(p, T)
        rows.append(dict(ticker=ticker, date=date, dte=float(dte), T=T, spot=spot, fwd=F, n=len(k),
                         kmin=k.min(), kmax=k.max(), **dict(zip(("a", "b", "rho", "m", "s"), p)),
                         rmse_raw=rmse(raw), gmin_raw=g_raw, rmse=rmse(p),
                         gmin=svi.durrleman(grid, p).min(), atm=100 * vol, skew=skew,
                         varswap=100 * svi.variance_swap(p, T)))
        z = Z_GRID * vol * np.sqrt(T)
        z = z[(z >= k.min()) & (z <= k.max())]
        pts.append((T, z, np.sqrt(svi.total_var(z, p) / T)))
    hes = None
    if with_heston and len(pts) >= 5:
        pick = sorted({int(round(i)) for i in np.linspace(0, len(pts) - 1, 9)})
        x, err = heston.calibrate([pts[i] for i in pick])
        hes = dict(ticker=ticker, date=date, rmse=100 * err, **dict(zip(heston.NAMES, x)))
    return rows, hes


def fit_all(rate_shift: float = 0.0, with_heston: bool = True):
    jobs = []
    for t in TICKERS:
        h = pd.read_parquet(STORE_DIR / f"surface_{t}.parquet")
        h["date"] = pd.to_datetime(h["date"])
        c = carry(t, sorted(h["date"].unique()))
        jobs += [(t, d, x, c.loc[d, "r"] + rate_shift, c.loc[d, "q"], with_heston)
                 for d, x in h.groupby("date")]
    with ProcessPoolExecutor() as ex:
        res = list(ex.map(fit_session, jobs, chunksize=4))
    return (pd.DataFrame([r for rows, _ in res for r in rows]),
            pd.DataFrame([h for _, h in res if h]))


# ── statistics ───────────────────────────────────────────────────────────────

def at_tenor(slices: pd.DataFrame, col: str, dte: float) -> pd.Series:
    """Constant-maturity series. Vols interpolate linearly in total variance."""
    out = {}
    for d, y in slices.sort_values("dte").groupby("date"):
        x = y["dte"].to_numpy()
        if not x[0] <= dte <= x[-1]:
            continue
        if col in ("atm", "varswap"):
            out[d] = np.sqrt(np.interp(dte, x, y[col].to_numpy() ** 2 * x) / dte)
        else:
            out[d] = np.interp(dte, x, y[col].to_numpy())
    return pd.Series(out, dtype=float)


def hac_slope(y, x, lags: int = 5):
    """Through-origin OLS slope with a Newey-West standard error."""
    b = (x @ y) / (x @ x)
    u = x * (y - b * x)
    s = u @ u + 2 * sum((1 - l / (lags + 1)) * (u[l:] @ u[:-l]) for l in range(1, lags + 1))
    return float(b), float(np.sqrt(s) / (x @ x))


def consecutive(dates: pd.DatetimeIndex) -> pd.Series:
    """True where the previous stored session is the previous NYSE session."""
    import pandas_market_calendars as mcal
    cal = mcal.get_calendar("NYSE").schedule(dates.min(), dates.max()).index
    pos = cal.get_indexer(dates)
    return pd.Series(np.r_[False, np.diff(pos) == 1], index=dates)


def ssr(slices: pd.DataFrame, dte: float) -> dict:
    """Skew-stickiness ratio: d(sigma_ATM) = R * skew * dlnS. R=1 sticky strike, R=0 sticky delta."""
    spot = slices.groupby("date")["spot"].first()
    ok = consecutive(spot.index)
    z = pd.DataFrame({"dv": at_tenor(slices, "atm", dte).div(100).reindex(spot.index).diff(),
                      "x": np.log(spot).diff() * at_tenor(slices, "skew", dte).reindex(spot.index).shift()})
    z = z[ok].dropna()
    b, se = hac_slope(z["dv"].to_numpy(), z["x"].to_numpy())
    trim = z[z["x"].abs() < z["x"].abs().nlargest(5).min()]
    b_trim, se_trim = hac_slope(trim["dv"].to_numpy(), trim["x"].to_numpy())
    r2 = 1 - ((z["dv"] - b * z["x"]) ** 2).sum() / ((z["dv"] - z["dv"].mean()) ** 2).sum()
    return dict(dte=dte, ssr=b, se=se, r2=float(r2), n=len(z), ssr_trim=b_trim, se_trim=se_trim,
                points=[[round(100 * a, 4), round(100 * c, 4)] for a, c in z[["x", "dv"]].to_numpy()])


def skew_term(slices: pd.DataFrame, hes: pd.DataFrame) -> dict:
    """Median |ATM skew| by maturity, its power law, and what calibrated Heston produces."""
    expo = []
    for _, y in slices.groupby("date"):
        y = y[(y["dte"] >= 7) & (y["skew"] < 0)]
        if len(y) >= 5:
            expo.append(np.polyfit(np.log(y["T"]), np.log(-y["skew"]), 1)[0])
    grid = np.array([7, 10, 14, 21, 30, 45, 60, 90, 120, 150])
    mkt = [float(at_tenor(slices, "skew", g).abs().median()) for g in grid]
    H = [np.median([abs(heston.atm_skew(g / 365, h[list(heston.NAMES)].to_numpy(float)))
                    for _, h in hes.iterrows()]) for g in grid]
    slope, icpt = np.polyfit(np.log(grid / 365), np.log(mkt), 1)
    q = np.percentile(expo, [25, 50, 75])
    return dict(dte=grid.tolist(), market=mkt, heston=[float(x) for x in H],
                power=[float(np.exp(icpt) * (g / 365) ** slope) for g in grid],
                exponent=float(q[1]), exponent_iqr=[float(q[0]), float(q[2])], n=len(expo))


def surface_grid(y: pd.DataFrame, dtes, z=Z_GRID) -> np.ndarray | None:
    """ln(IV) on fixed standardised moneyness z = k / (sigma_ATM sqrt T) and maturity."""
    y = y.sort_values("dte")
    if y["dte"].iloc[0] > dtes[0] or y["dte"].iloc[-1] < dtes[-1]:
        return None
    iv = np.array([np.sqrt(np.maximum(svi.total_var(z * r.atm / 100 * np.sqrt(r.T), (r.a, r.b, r.rho, r.m, r.s)), 1e-9) / r.T)
                   for r in y.itertuples()])
    return np.array([np.interp(dtes, y["dte"], np.log(iv[:, j])) for j in range(len(z))])


def pca(slices: pd.DataFrame, dtes=(14, 21, 30, 45, 60, 90, 120)) -> dict:
    grids = {d: g for d, y in slices.groupby("date") if (g := surface_grid(y, dtes)) is not None}
    dates = pd.DatetimeIndex(sorted(grids))
    X = np.array([grids[d].ravel() for d in dates])
    dX = np.diff(X, axis=0)[consecutive(dates).to_numpy()[1:]]
    _, s, vt = np.linalg.svd(dX - dX.mean(0), full_matrices=False)
    share, comps = s ** 2 / (s ** 2).sum(), []
    for i in range(3):
        v = vt[i] * (np.sign(vt[i].sum()) or 1) * s[i] / np.sqrt(len(dX) - 1)
        comps.append((100 * v.reshape(len(Z_GRID), len(dtes))).round(3).tolist())
    return dict(share=share[:5].round(4).tolist(), loadings=comps, dte=list(dtes), z=Z_GRID.tolist(), n=len(dX))


def calendar_violations(slices: pd.DataFrame) -> dict:
    """Share of adjacent-expiry pairs where total variance falls somewhere on the shared range."""
    bad = total = 0
    for _, y in slices.groupby("date"):
        y = y.sort_values("dte")
        for p, n in zip(y.iloc[:-1].itertuples(), y.iloc[1:].itertuples()):
            k = np.linspace(max(p.kmin, n.kmin), min(p.kmax, n.kmax), 60)
            dw = (svi.total_var(k, (n.a, n.b, n.rho, n.m, n.s)) - svi.total_var(k, (p.a, p.b, p.rho, p.m, p.s)))
            total += 1
            bad += bool(dw.min() < 0)
    return dict(pairs=total, violated=bad)


def vix_check(spy: pd.DataFrame) -> dict:
    v = load_vol_index("VIX")
    vix = pd.Series(v["close"].to_numpy(), index=pd.to_datetime(v["date"]))
    j = pd.concat([at_tenor(spy, "varswap", 30), at_tenor(spy, "atm", 30), vix], axis=1,
                  keys=["mine", "atm", "vix"]).dropna()
    d = j.diff().dropna()
    return dict(dates=[f"{x:%Y-%m-%d}" for x in j.index], mine=j["mine"].round(2).tolist(),
                vix=j["vix"].round(2).tolist(), atm=j["atm"].round(2).tolist(), n=len(j),
                corr=float(j["mine"].corr(j["vix"])), corr_changes=float(d["mine"].corr(d["vix"])),
                bias=float((j["mine"] - j["vix"]).mean()), mae=float((j["mine"] - j["vix"]).abs().mean()))


def main() -> None:
    OUT.mkdir(exist_ok=True)
    slices, hes = fit_all()
    bumped, _ = fit_all(rate_shift=0.005, with_heston=False)
    stats = {}
    for t in TICKERS:
        s, h, b = (x[x["ticker"] == t] for x in (slices, hes, bumped))
        stats[t] = dict(
            sessions=int(s["date"].nunique()), slices=len(s), quotes=int(s["n"].sum()),
            rmse_med=float(s["rmse"].median()), rmse_p90=float(s["rmse"].quantile(0.9)),
            rmse_raw_med=float(s["rmse_raw"].median()),
            arb_free_raw=float((s["gmin_raw"] >= 0).mean()), arb_free=float((s["gmin"] >= -1e-6).mean()),
            calendar=calendar_violations(s), ssr=[ssr(s, d) for d in TENORS],
            ssr_bumped=ssr(b, 30)["ssr"], skew_term=skew_term(s, h), pca=pca(s),
            heston=dict(rmse_med=float(h["rmse"].median()), n=len(h),
                        feller=float((2 * h["kappa"] * h["theta"] > h["xi"] ** 2).mean()),
                        **{k: float(h[k].median()) for k in heston.NAMES}))
    stats["VIX"] = vix_check(slices[slices["ticker"] == "SPY"])
    stats["VIX"]["bias_bumped"] = vix_check(bumped[bumped["ticker"] == "SPY"])["bias"]
    slices.round(8).to_parquet(OUT / "slices.parquet", index=False)
    hes.round(8).to_parquet(OUT / "heston.parquet", index=False)
    (OUT / "stats.json").write_text(json.dumps(stats), encoding="utf-8")


if __name__ == "__main__":
    main()

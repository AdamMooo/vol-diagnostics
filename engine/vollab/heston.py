"""
Heston (1993) on the forward:  dS = S sqrt(v) dW,  dv = kappa (theta - v) dt + xi sqrt(v) dZ,
d<W,Z> = rho dt.  Prices by the Lewis (2001) single integral with the numerically stable
("little trap", Albrecher et al. 2007) characteristic function.
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import norm

NAMES = ("v0", "kappa", "theta", "xi", "rho")
LOWER = np.array([1e-4, 0.05, 1e-4, 0.05, -0.999])
UPPER = np.array([1.5, 25.0, 1.0, 8.0, 0.5])
_X, _W = np.polynomial.legendre.leggauss(160)


def char_fn(u, T, p):
    """E[exp(iu ln(S_T/F))]."""
    v0, kappa, theta, xi, rho = p
    iu = 1j * u
    b = kappa - rho * xi * iu
    d = np.sqrt(b * b + xi * xi * (iu + u * u))
    g = (b - d) / (b + d)
    e = np.exp(-d * T)
    C = kappa * theta / xi ** 2 * ((b - d) * T - 2 * np.log((1 - g * e) / (1 - g)))
    return np.exp(C + v0 * (b - d) / xi ** 2 * (1 - e) / (1 - g * e))


def call(k, T, p):
    """Undiscounted call / F at log-moneyness k = ln(K/F).

    Integrates only the gap to a Black-Scholes price with the same expected variance. The
    raw Lewis integrand has a spike of width ~1/2 at u = 0 while its tail runs to
    ~1/sqrt(vT), so at short maturities a fixed grid skips the spike and misprices by whole
    vol points. The gap has no spike."""
    v0, kappa, theta = p[:3]
    var = (theta + (v0 - theta) * -np.expm1(-kappa * T) / (kappa * T)) * T
    umax = 45.0 / np.sqrt(max(var, 1e-6))   # cover slow decay under large xi
    u, w = umax * (_X + 1) / 2, umax * _W / 2
    gap = (char_fn(u - 0.5j, T, p) - np.exp(-0.5 * var * (u * u + 0.25))) / (u * u + 0.25)
    k = np.atleast_1d(k)
    return bs_call(k, np.sqrt(var)) - np.exp(k / 2) / np.pi * (np.real(np.exp(-1j * np.outer(k, u)) * gap) @ w)


def bs_call(k, v):
    d1 = -k / v + v / 2
    return norm.cdf(d1) - np.exp(k) * norm.cdf(d1 - v)


def implied_vol(k, T, p):
    """Invert `call` by vectorised bisection on the OTM side."""
    k = np.atleast_1d(np.asarray(k, float))
    c = call(k, T, p)
    lo, hi = np.full(k.shape, 1e-4), np.full(k.shape, 4.0)
    for _ in range(50):
        mid = (lo + hi) / 2
        up = bs_call(k, mid * np.sqrt(T)) < c
        lo, hi = np.where(up, mid, lo), np.where(up, hi, mid)
    return (lo + hi) / 2


def atm_skew(T, p, h: float = 0.004):
    v = implied_vol([-h, h], T, p)
    return (v[1] - v[0]) / (2 * h)


def calibrate(points, x0=None):
    """points: list of (T, k[], iv[]). Minimises price error / Black vega, i.e. vol error
    to first order. Returns (params, rmse in vol)."""
    prep = []
    for T, k, iv in points:
        v = iv * np.sqrt(T)
        d1 = -k / v + v / 2
        prep.append((T, k, bs_call(k, v), np.maximum(norm.pdf(d1) * np.sqrt(T), 2e-3)))

    def resid(x):
        r = np.concatenate([(call(k, T, x) - c) / vega for T, k, c, vega in prep])
        return np.nan_to_num(r, nan=1.0, posinf=1.0, neginf=-1.0)

    atm = float(np.mean([iv[np.argmin(abs(k))] for _, k, iv in points])) ** 2
    starts = [np.array([atm, 3.0, atm, 1.0, -0.7]), np.array([atm, 8.0, atm * 1.3, 2.5, -0.7])]
    if x0 is not None:
        starts = [np.asarray(x0)] + starts[:1]
    best = None
    for s in starts:
        o = least_squares(resid, np.clip(s, LOWER * 1.001, UPPER * 0.999), bounds=(LOWER, UPPER),
                          x_scale=[0.03, 3, 0.03, 1, 0.3], max_nfev=120)
        if best is None or o.cost < best.cost:
            best = o
    return best.x, float(np.sqrt(np.mean(resid(best.x) ** 2)))

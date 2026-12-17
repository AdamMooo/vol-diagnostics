"""
Raw SVI (Gatheral 2004) per expiry, in total implied variance w = sigma^2 T against
log-forward-moneyness k = ln(K/F):

    w(k) = a + b ( rho (k - m) + sqrt((k - m)^2 + s^2) )

Everything downstream (no-arbitrage test, density, local vol, variance swap) is a closed
form of w and its first two k-derivatives, so nothing is ever differenced from quotes.
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import norm

LOWER = np.array([-0.5, 1e-6, -0.999, -0.5, 1e-3])
UPPER = np.array([1.0, 5.0, 0.999, 0.5, 2.0])


def total_var(k, p):
    a, b, r, m, s = p
    return a + b * (r * (k - m) + np.sqrt((k - m) ** 2 + s * s))


def derivs(k, p):
    """(w, w', w'')."""
    a, b, r, m, s = p
    d = np.sqrt((k - m) ** 2 + s * s)
    return a + b * (r * (k - m) + d), b * (r + (k - m) / d), b * s * s / d ** 3


def durrleman(k, p):
    """g(k); g >= 0 everywhere (with w > 0) is the absence of butterfly arbitrage."""
    w, w1, w2 = derivs(k, p)
    return (1 - k * w1 / (2 * w)) ** 2 - w1 ** 2 / 4 * (1 / w + 0.25) + w2 / 2


def density(k, p):
    """Risk-neutral density of ln(S_T/F) (Breeden-Litzenberger, written through g)."""
    w = total_var(k, p)
    d2 = -k / np.sqrt(w) - np.sqrt(w) / 2
    return durrleman(k, p) * np.exp(-d2 ** 2 / 2) / np.sqrt(2 * np.pi * w)


def prob_below(x, p):
    """Q(S_T < F e^x): the undiscounted digital put, including its skew term."""
    w, w1, _ = derivs(x, p)
    d2 = -x / np.sqrt(w) - np.sqrt(w) / 2
    return norm.cdf(-d2) + norm.pdf(d2) * w1 / (2 * np.sqrt(w))


def fit(k, iv, T, arb_penalty: float = 0.0):
    """Robust least squares in (approximate) vol units. With `arb_penalty`, negative g on
    the quoted range is added to the residuals, trading fit for admissibility."""
    w = iv * iv * T
    grid = np.linspace(k.min(), k.max(), 80)

    def resid(x):
        # total variance can dip below zero mid-search; keep the residual finite
        r = (total_var(k, x) - w) / (2 * iv * T)
        if not arb_penalty:
            return r
        wg = total_var(grid, x)
        g = np.where(wg > 1e-8, durrleman(grid, x), -1.0)
        return np.concatenate([r, arb_penalty * np.minimum(g - 0.002, 0)])

    best = None
    for m0 in (0.0, 0.03):
        x0 = np.clip([max(w.min() * 0.5, 1e-5), 0.1 * np.sqrt(T), -0.5, m0, 0.05], LOWER, UPPER)
        o = least_squares(resid, x0, bounds=(LOWER, UPPER), x_scale=[0.01, 0.1, 0.5, 0.05, 0.05],
                          loss="soft_l1", f_scale=0.01, max_nfev=300)
        if best is None or o.cost < best.cost:
            best = o
    return best.x


def atm(p, T):
    """ATM-forward vol and skew d(sigma)/dk."""
    w, w1, _ = derivs(0.0, p)
    return np.sqrt(w / T), w1 / (2 * np.sqrt(w * T))


def variance_swap(p, T, n_sd: float = 7.0):
    """Fair variance-swap vol: sqrt( (2/T) * integral of OTM(K)/K^2 dK ), in k-space with F=1."""
    sd = np.sqrt(total_var(0.0, p))
    k = np.linspace(-n_sd * sd, n_sd * sd, 1201)
    v = np.sqrt(np.maximum(total_var(k, p), 1e-10))
    d1, K = -k / v + v / 2, np.exp(k)
    call = norm.cdf(d1) - K * norm.cdf(d1 - v)
    otm = np.where(k < 0, call - 1 + K, call)
    return float(np.sqrt(2 / T * np.trapezoid(otm / K, k)))

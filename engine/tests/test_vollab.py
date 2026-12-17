"""Vol Lab maths against known answers, and the public page's data file."""
import json
import pathlib

import numpy as np
import pytest
from scipy.integrate import quad

from engine.vollab import heston, svi

SITE = pathlib.Path(__file__).resolve().parents[2] / "site"
VOGT = (-0.0410, 0.1331, 0.3060, 0.3586, 0.4153)
PARAMS = [(.017, 21.8, .045, 8, -.321), (.019, 5.5, .05, 1.56, -.69), (.04, 2, .04, .5, -.7)]


def test_vogt_counterexample_is_caught_and_a_flat_smile_is_not():
    k = np.linspace(-1.5, 1.5, 400)
    assert svi.durrleman(k, VOGT).min() < 0
    assert svi.durrleman(k, (0.04, 1e-6, 0, 0, .1)).min() > 0


def test_density_integrates_to_one_and_prices_the_forward():
    p = (-0.002927, 0.056568, -0.204061, 0.057804, 0.084821)     # SPY, 2026-11-05, 29 days
    k = np.linspace(-2.5, 1.5, 40001)
    q = svi.density(k, p)
    assert np.trapezoid(q, k) == pytest.approx(1, abs=2e-3)
    assert np.trapezoid(q * np.exp(k), k) == pytest.approx(1, abs=2e-3)


def test_variance_swap_of_a_flat_smile_is_that_vol():
    assert svi.variance_swap((0.04 * .25, 1e-9, 0, 0, .1), .25) == pytest.approx(.2, abs=1e-4)


@pytest.mark.parametrize("p", PARAMS)
@pytest.mark.parametrize("T", [5 / 365, 30 / 365, .5])
def test_heston_matches_adaptive_quadrature(p, T):
    """A fixed grid on the raw Lewis integrand missed its spike and was whole vol points out."""
    s = np.sqrt(p[0] * T)
    for k in (-2 * s, 0.0, s):
        f = lambda u: np.real(np.exp(-1j * k * u) * heston.char_fn(np.array([u - .5j]), T, p)[0]) / (u * u + .25)
        edges = [0, 1, 10, 50, 200, 1000, 4000, 20000, 100000]
        ref = 1 - np.exp(k / 2) / np.pi * sum(quad(f, a, b, limit=800, epsabs=1e-12)[0] for a, b in zip(edges, edges[1:]))
        vega = max(heston.norm.pdf(-k / s + s / 2) * np.sqrt(T), 1e-9)
        assert abs(heston.call(k, T, p)[0] - ref) / vega < 1e-5


@pytest.mark.parametrize("p", PARAMS[1:])
def test_heston_short_skew_reaches_its_closed_form_limit(p):
    v0, _, _, xi, rho = p
    assert heston.atm_skew(.25 / 365, p, h=5e-4) == pytest.approx(rho * xi / (4 * np.sqrt(v0)), rel=.03)


def test_page_data_is_complete_and_holds_no_quotes_or_holdings():
    d = json.loads((SITE / "vol.json").read_text())
    assert set(d) == {"z", "dte", "stats", "surf", "presets", "integrand"}
    for s in d["surf"].values():
        assert len(s["dates"]) == len(s["iv"]) == len(s["atm30"]) == len(s["skew30"])
        assert all(len(v) == len(d["z"]) * len(d["dte"]) for v in s["iv"])
        assert set(s) == {"dates", "spot", "atm30", "skew30", "iv"}


def test_claims_in_the_page_copy_still_hold():
    """Sentences on the page assert these; a rebuild that breaks one should fail here."""
    s = json.loads((SITE / "vol.json").read_text())["stats"]
    spy, k = s["SPY"], s["SPY"]["skew_term"]
    assert spy["heston"]["feller"] == 0
    assert k["heston"][0] > 1.2 * k["market"][0] and abs(k["heston"][-1] / k["market"][-1] - 1) < .1
    r = spy["ssr"][0]
    assert r["dte"] == 14 and r["ssr"] - 1.96 * r["se"] < 2 < r["ssr"] + 1.96 * r["se"]
    assert r["ssr_trim"] < r["ssr"]
    assert spy["rmse_med"] == pytest.approx(spy["rmse_raw_med"], abs=.005)
    assert s["VIX"]["bias"] < 0


def test_derivation_fixed_strike_vol_and_rough_ratio():
    """math.html: first-order skew and ATM response for kernel eta*tau^(H-1/2) give R = H + 3/2."""
    for H in (.1, .15, .5):
        T = 1.0
        skew = quad(lambda t: quad(lambda x: x ** (H - .5), 0, T - t)[0], 0, T)[0] / (2 * T * T)
        atm = quad(lambda x: x ** (H - .5), 0, T)[0] / (2 * T)
        assert atm / skew == pytest.approx(H + 1.5, rel=1e-5)


def test_derivation_density_identity():
    """math.html: K^2 C_KK = 2 C_w g, by finite differences on a real SVI smile."""
    p = (-0.002927, 0.056568, -0.204061, 0.057804, 0.084821)
    c = lambda k: heston.bs_call(k, np.sqrt(svi.total_var(k, p)))
    h = 1e-4
    for k in (-.1, 0., .05):
        K = lambda x: np.exp(x)
        C = lambda s: c(np.log(s))
        ckk = (C(K(k) + h) - 2 * C(K(k)) + C(K(k) - h)) / h ** 2
        assert K(k) * ckk == pytest.approx(svi.density(k, p), rel=1e-3)

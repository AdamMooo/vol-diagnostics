"""Archive mode (config.CHAIN_FEED_LIVE = False): the retired chain feed must never again
take Risk Lens, the backup or the dashboard down with it."""
from __future__ import annotations

import datetime as dt

import pandas as pd
import pytest

from engine import config, health_check, run_daily, watchdog

EXPECTED = dt.date(2026, 12, 16)
ARCHIVE_END = dt.date(2026, 11, 18)


@pytest.fixture(autouse=True)
def archive_mode(monkeypatch):
    monkeypatch.setattr(config, "CHAIN_FEED_LIVE", False)


def _health(monkeypatch, vol_latest, archived=(ARCHIVE_END,)):
    monkeypatch.setattr(health_check, "_last_expected_session", lambda: EXPECTED)
    monkeypatch.setattr(health_check, "list_available_dates", lambda t: list(archived))
    monkeypatch.setattr(health_check, "load_vol_index",
                        lambda s: pd.DataFrame({"date": [vol_latest]} if vol_latest else {}))
    return health_check.check_health(verbose=False)


@pytest.mark.parametrize("vol_latest, healthy", [
    (EXPECTED, True),
    (dt.date(2026, 12, 15), True),   # one session behind: VIX posts after the last run
    (dt.date(2026, 12, 14), False),
    (None, False),
])
def test_health_follows_vol_index_not_chain_age(monkeypatch, vol_latest, healthy):
    assert _health(monkeypatch, vol_latest)["healthy"] is healthy


def test_losing_the_archive_is_unhealthy(monkeypatch):
    out = _health(monkeypatch, EXPECTED, archived=())
    assert not out["healthy"]
    assert out["tickers"]["SPY"]["status"] == "ARCHIVE MISSING"


def _no_chain(*a, **k):
    raise AssertionError("archive mode must not request a chain")


def test_run_daily_refreshes_vols_without_touching_chains(monkeypatch):
    monkeypatch.setattr(run_daily, "is_trading_day", lambda d: True)
    monkeypatch.setattr(run_daily, "compute_ticker", _no_chain)
    monkeypatch.setattr(run_daily, "refresh_vol_indices", lambda: ["VIX", "VXN"])
    run_daily.run()  # returns normally → Risk Lens and the backup step run


def test_run_daily_fails_when_vix_does_not_refresh(monkeypatch):
    monkeypatch.setattr(run_daily, "is_trading_day", lambda d: True)
    monkeypatch.setattr(run_daily, "refresh_vol_indices", lambda: ["VXN"])
    with pytest.raises(SystemExit) as exc:
        run_daily.run()
    assert exc.value.code == 1


@pytest.mark.parametrize("vix_latest, alerts", [(dt.date(2026, 12, 15), 0), (dt.date(2026, 12, 10), 1)])
def test_watchdog_watches_vix_store(monkeypatch, tmp_path, vix_latest, alerts):
    (tmp_path / "vol_index").mkdir()
    pd.DataFrame({"date": [vix_latest]}).to_parquet(tmp_path / "vol_index" / "VIX.parquet")
    sent = []
    monkeypatch.setattr(watchdog, "notify", lambda *a: sent.append(a))
    monkeypatch.setattr(watchdog, "latest_session", lambda now: EXPECTED)
    monkeypatch.setattr("sys.argv", ["watchdog", "--skip-restore", "--dest", str(tmp_path)])
    if alerts:
        with pytest.raises(SystemExit):
            watchdog.main()
    else:
        watchdog.main()
    assert len(sent) == alerts


def test_archived_ticker_keeps_the_two_clocks_apart(monkeypatch):
    from engine.data import chain_archive as ca
    surface = pd.DataFrame({"dte": [30.0], "strike": [730.0], "moneyness": [1.0],
                            "log_moneyness": [0.0], "iv_pct": [24.0]})
    monkeypatch.setattr(ca, "load_history", lambda t, days: pd.DataFrame(
        [{"date": ARCHIVE_END, "ticker": t, "spot": 730.0, "net_gex": -1e9,
          "vrp": 99.0, "rv20": 0.5, "front_skew": float("nan")}]))
    monkeypatch.setattr(ca, "load_surface_snapshot", lambda t, d: (surface, 730.0))
    monkeypatch.setattr(ca, "load_oi_snapshot", lambda t, d: pd.DataFrame())
    monkeypatch.setattr("engine.vol.vrp_history.vrp_history_series",
                        lambda t: pd.Series([1.0, 5.0, -4.0], index=[ARCHIVE_END, EXPECTED, EXPECTED]))
    s = ca.load_archived_ticker("IWM")["summary"]
    assert s["as_of"] == ARCHIVE_END and s["vol_as_of"] == EXPECTED
    assert s["vrp"] == -4.0          # live series, not the stored 99.0
    assert s["front_skew"] is None   # NaN never reaches a formatter


def test_archive_headline_drops_the_present_tense_gamma_claim():
    pytest.importorskip("streamlit")
    from engine.tests.test_app import _import_app_module
    h = _import_app_module()._regime_headline(
        {"vrp_pct": 10, "vrp_pct_n": 2500, "net_gex": -1e9})
    assert h == "Premium cheap (10th %ile)."

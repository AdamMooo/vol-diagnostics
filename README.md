# Vol Diagnostics

Six months of SPY, QQQ and IWM option surfaces, and how well standard volatility models describe them.

**Site:** https://40.233.113.63.nip.io · **[Derivations](https://40.233.113.63.nip.io/math.html)**

[![SPY implied volatility surface, November 5, 2026](site/card.png)](https://40.233.113.63.nip.io)

## Results

- 6,164 SVI smiles, with a median error of 0.10 vol points on SPY, tested for butterfly arbitrage
- A 30-day variance swap rebuilt from the SPY fits has a 0.994 correlation with VIX
- SPY skew decays like T^-0.35. Heston, recalibrated daily, overshoots it at short maturities
- The 30-day skew-stickiness ratio on SPY is 1.54, or 1.24 without the five largest days

The sample is one six-month window. Cboe closed the free chain feed after November 18, 2026, so it is now a fixed archive.

## Code

| | |
|---|---|
| `engine/vollab/` | SVI, Heston, replication, skew and PCA |
| `site/` | the two static pages |
| `app.py`, `engine/` | daily risk dashboard, served at `/desk/` |
| `engine/tests/` | tests, including the pricer against adaptive quadrature |

```bash
pip install -r requirements.txt
python -m pytest
python -m http.server -d site          # the pages, from saved results
streamlit run app.py                   # the dashboard
```

`python -m engine.vollab.build` refits everything from the raw quotes, which are not in this repository.

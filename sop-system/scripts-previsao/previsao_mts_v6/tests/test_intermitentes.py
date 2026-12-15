import numpy as np

from previsao_mts_v6.modelos import forecast_croston_classico, forecast_sba, forecast_tsb


def test_croston_positivo_finito():
    s = np.array([0, 0, 5, 0, 0, 10, 0, 3], dtype=float)
    p = forecast_croston_classico(s, 6)
    assert np.all(np.isfinite(p))
    assert np.all(p >= 0)


def test_sba_tsb_escala():
    s = np.array([0, 2, 0, 0, 4, 0, 1, 0, 0, 3, 0, 0] * 3, dtype=float)
    for fn in (forecast_sba, forecast_tsb):
        p = fn(s, 12)
        assert float(np.sum(p)) < float(np.sum(s[-12:])) * 5 + 1
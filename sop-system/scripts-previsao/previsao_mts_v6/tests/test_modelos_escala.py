import numpy as np

from previsao_mts_v6.modelos import (
    escala_12m_vs_nivel,
    forecast_media_12m_corridos,
    forecast_naive_sazonal,
)


def test_media_12m_um_mes_nao_anualiza():
    serie = np.zeros(24)
    serie[-1] = 34500
    prev = forecast_media_12m_corridos(serie, 12)
    assert float(np.sum(prev)) / 12 == 34500 / 12
    ratio = escala_12m_vs_nivel(serie, prev)
    assert 0.5 <= ratio <= 2.0


def test_serie_constante():
    serie = np.full(36, 500.0)
    prev = forecast_naive_sazonal(serie, 12)
    assert np.allclose(prev, 500.0)


def test_sem_nan():
    serie = np.array([0, 0, 10, 20, 0, 30] * 5, dtype=float)
    prev = forecast_media_12m_corridos(serie, 12)
    assert np.all(np.isfinite(prev))
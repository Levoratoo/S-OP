import numpy as np

from previsao_mts_v6.modelos import forecast_naive_sazonal, forecast_media_12m_corridos
from previsao_mts_v6.nivel_forma import (
    NivelBacktestCache,
    escalar_curva_para_total,
    selecionar_nivel_e_forma,
)
from previsao_mts_v6.params import ParametrosPrevisaoV6


def test_escalar_curva_preserva_total():
    curva = np.array([1.0, 2.0, 3.0] + [0.0] * 9)
    out = escalar_curva_para_total(curva, 120.0)
    assert abs(float(np.sum(out)) - 120.0) < 1e-6


def _sazonal(s, h):
    return forecast_naive_sazonal(s, h)


def _media(s, h):
    return forecast_media_12m_corridos(s, h)


def test_selecionar_nivel_forma_usa_candidato():
    rng = np.random.default_rng(0)
    real = np.concatenate([rng.integers(80, 120, 36).astype(float), rng.integers(90, 110, 12).astype(float)])
    treino = real[:-12]
    forma = np.full(12, float(np.mean(treino[-12:])))

    def forma_fn(s, h):
        return np.full(h, float(np.mean(s[-12:])))

    params = ParametrosPrevisaoV6(meses_min_nivel_total=24)
    modelo, curva = selecionar_nivel_e_forma(
        treino,
        real,
        forma,
        "teste",
        forma_fn,
        [("naive_sazonal", _sazonal), ("media_12m", _media)],
        None,
        _media,
        _sazonal,
        0.2,
        params,
    )
    assert modelo.startswith("nivel:")
    assert len(curva) == 12
    assert float(np.sum(curva)) > 0


def test_nivel_padrao_sem_vantagem_consistente():
    """Série estável: desafiante ruim não substitui naive/média."""
    real = np.array([float(100 + (i % 12) * 5) for i in range(48)])
    treino = real[:-12]
    forma = _sazonal(treino, 12)

    def forma_fn(s, h):
        return _sazonal(s, h)

    def ses_ruim(s, h):
        return np.full(h, 9999.0)

    params = ParametrosPrevisaoV6(meses_min_nivel_total=24, margem_nivel=0.10)
    modelo, curva = selecionar_nivel_e_forma(
        treino,
        real,
        forma,
        "theta",
        forma_fn,
        [("ses", ses_ruim)],
        None,
        _media,
        _sazonal,
        0.3,
        params,
    )
    assert "nivel:naive_sazonal" in modelo or "nivel:media_12m" in modelo
    assert "nivel:ses" not in modelo
    assert float(np.sum(curva)) > 0


def test_holdout_sintetico_total12_nao_piora_naive_fixture():
    """Dois SKUs: v6 com nível baseline deve empatar ou vencer naive no portfolio total 12M."""
    from previsao_mts_v6.metricas import wmape_total12_portfolio

    params = ParametrosPrevisaoV6(meses_min_nivel_total=24)
    skus_real = []
    skus_v6 = []
    skus_na = []

    for base in (100.0, 200.0):
        real = np.array([base + 10 * np.sin(i / 3) for i in range(36)])
        fut = real[-12:]
        treino = real[:-12]
        cache = NivelBacktestCache(real, params, 24)
        _, curva = selecionar_nivel_e_forma(
            treino,
            real,
            _sazonal(treino, 12),
            "naive_sazonal",
            _sazonal,
            [],
            None,
            _media,
            _sazonal,
            0.2,
            params,
            cache=cache,
        )
        skus_real.append(float(np.sum(fut)))
        skus_v6.append(float(np.sum(curva)))
        skus_na.append(float(np.sum(_sazonal(treino, 12))))

    w_v6 = wmape_total12_portfolio(skus_real, skus_v6)
    w_na = wmape_total12_portfolio(skus_real, skus_na)
    assert w_v6 is not None and w_na is not None
    assert w_v6 <= w_na + 1e-9
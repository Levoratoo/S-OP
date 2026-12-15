import numpy as np

from previsao_mts_v6.modelos import forecast_naive_sazonal, forecast_media_12m_corridos
from previsao_mts_v6.nivel_forma import (
    NivelBacktestCache,
    escalar_curva_para_total,
    selecionar_nivel_e_forma,
)
from previsao_mts_v6.params import ParametrosPrevisaoV6


def test_cortes_passo_um_pelo_menos_seis():
    from previsao_mts_v6.nivel_forma import NivelBacktestCache

    real = np.arange(60, dtype=float) + 10
    params = ParametrosPrevisaoV6(meses_min_nivel_total=24, nivel_min_cortes_backtest=6, nivel_max_cortes_backtest=18)
    cache = NivelBacktestCache(real, params, 24)
    assert len(cache.cortes) >= 6
    assert all(b - a == 1 for a, b in zip(cache.cortes, cache.cortes[1:]))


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


def test_pipeline_total12_nao_pior_que_naive_fixture():
    """Séries sintéticas estáveis: total 12M do motor ≤ naive sazonal (portfolio)."""
    from previsao_mts_v6.metricas import wmape_total12_portfolio
    from previsao_mts_v6.modelos import lista_modelos
    from previsao_mts_v6.pipeline import construir_contexto_sazonalidade, processar_sku
    from previsao_mts_v6.preparo import preparar_series

    meses = []
    nomes = "jan fev mar abr mai jun jul ago set out nov dez".split()
    for y in range(22, 26):
        for m in range(1, 13):
            meses.append(f"{nomes[m - 1]}-{str(y)[-2:]}")
    vendas = {}
    for i in range(8):
        base = 80 + 15 * i
        vals = [base * (1 + 0.15 * np.sin(j / 2)) for j in range(len(meses))]
        vendas[f"SKU{i}-MARCA{i % 2}"] = {meses[j]: float(vals[j]) for j in range(len(meses))}
    params = ParametrosPrevisaoV6()
    series, _ = preparar_series(vendas, params)
    im, ic = construir_contexto_sazonalidade(series)
    modelos = lista_modelos(params)
    reais, v6, naive = [], [], []
    for s in series:
        fut = s.valores_originais[-12:]
        treino_vals = s.valores_originais[:-12]
        # reprocessa só o histórico sem os 12 finais via truncagem manual
        from previsao_mts_v6.preparo import SerieSkuPreparada

        trunc = SerieSkuPreparada(
            sku=s.sku,
            codificacao=s.codificacao,
            marca=s.marca,
            meses_rotulo=s.meses_rotulo[:-12],
            valores=s.valores[:-12],
            valores_originais=treino_vals,
            flags=list(s.flags),
            ciclo_vida=s.ciclo_vida,
            padrao_sb=s.padrao_sb,
            classe_abc=s.classe_abc,
            hist_12m=float(np.sum(treino_vals[-12:])),
            hist_12m_real=float(np.sum(treino_vals[-12:])),
            meses_com_venda=int(np.sum(treino_vals > 0)),
        )
        prev, _, _, linha, _, _ = processar_sku(trunc, modelos, params, im, ic, 1, {}, None)
        assert linha.modelo.startswith("nivel:naive_sazonal") or linha.modelo.startswith("nivel:media_12m") or linha.modelo in (
            "naive_sazonal",
            "media_12m",
        )
        reais.append(float(np.sum(fut)))
        v6.append(float(np.sum(prev)))
        naive.append(float(np.sum(forecast_naive_sazonal(treino_vals, 12))))
    w_v6 = wmape_total12_portfolio(reais, v6)
    w_na = wmape_total12_portfolio(reais, naive)
    assert w_v6 is not None and w_na is not None
    assert w_v6 <= w_na + 1e-6
import copy

import numpy as np

from previsao_mts_v6.holdout import avaliar_holdout_agregado, fatiar_agregado_no_corte
from previsao_mts_v6.modelos import lista_modelos
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.pipeline import construir_contexto_sazonalidade, mes_inicio_previsao, processar_sku
from previsao_mts_v6.preparo import (
    CicloVida,
    PadraoDemanda,
    SerieSkuPreparada,
    preparar_series,
    winsorizar_iqr,
)


def _rotulos(n: int, ano0: int = 20) -> list[str]:
    nomes = "jan fev mar abr mai jun jul ago set out nov dez".split()
    return [f"{nomes[i % 12]}-{ano0 + i // 12}" for i in range(n)]


def _forecasts(agreg, fim, params):
    treino, _ = fatiar_agregado_no_corte(agreg, fim)
    series, _ = preparar_series(treino, params, {})
    _, mes0, _ = mes_inicio_previsao(fim)
    modelos = lista_modelos(params)
    im, ic = construir_contexto_sazonalidade(series)
    out = {}
    for prep in series:
        if not prep.meses_rotulo or prep.meses_rotulo[-1] != fim:
            continue
        prev, _, _, _, _, _ = processar_sku(prep, modelos, params, im, ic, mes0, {}, None)
        out[prep.codificacao] = np.asarray(prev, dtype=float).copy()
    return out


def test_alterar_futuro_nao_muda_previsao():
    meses = _rotulos(48)
    fim = meses[35]
    base = {"SKU1-MX": {m: 30.0 + (i % 6) for i, m in enumerate(meses)}}
    params = ParametrosPrevisaoV6()
    prev_a = _forecasts(base, fim, params)
    futuro = copy.deepcopy(base)
    for m in meses[36:]:
        futuro["SKU1-MX"][m] = 250000.0
    prev_b = _forecasts(futuro, fim, params)
    assert prev_a and prev_a.keys() == prev_b.keys()
    for k in prev_a:
        assert np.allclose(prev_a[k], prev_b[k])

    treino = copy.deepcopy(base)
    treino["SKU1-MX"][meses[34]] = 9000.0
    prev_c = _forecasts(treino, fim, params)
    assert not np.allclose(prev_a["SKU1-MX"], prev_c["SKU1-MX"])


def test_holdout_agregado_total_nao_pior_que_naive():
    meses = _rotulos(48)
    fim = meses[35]
    agreg = {}
    for i, base in enumerate((40.0, 80.0)):
        agreg[f"S{i}-M{i}"] = {m: base * (1 + 0.1 * np.sin(j / 3)) for j, m in enumerate(meses)}
    r = avaliar_holdout_agregado(agreg, fim, ParametrosPrevisaoV6(), {}, {})
    assert r["skus_avaliados"] == 2
    assert r["wmape_total12_v6"] <= r["wmape_total12_naive_sazonal"] + 1e-9
    assert r["wmape_mensal_v6"] < r["wmape_mensal_naive_sazonal"]


def test_nivel_naive_total_igual_soma_crua():
    raw = np.array([90.0 + (i % 5) * 8 for i in range(48)], dtype=float)
    raw[-1] = 700.0
    win, _ = winsorizar_iqr(raw, 1.5)
    assert float(win[-1]) < float(raw[-1]) - 1.0
    rot = tuple(_rotulos(48))
    prep = SerieSkuPreparada(
        sku="SKU",
        codificacao="SKU-MX",
        marca="MX",
        meses_rotulo=rot,
        valores=win,
        valores_originais=raw.copy(),
        ciclo_vida=CicloVida.REGULAR,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=float(np.sum(raw[-12:])),
        hist_12m_real=float(np.sum(raw[-12:])),
        meses_com_venda=48,
    )
    params = ParametrosPrevisaoV6(margem_nivel=0.5)
    modelos = lista_modelos(params)
    prev, _, _, linha, _, _ = processar_sku(prep, modelos, params, {}, np.ones(12), 1, {}, None)
    assert linha.modelo.startswith("nivel:naive_sazonal")
    assert abs(float(np.sum(prev)) - float(np.sum(raw[-12:]))) < 1e-6
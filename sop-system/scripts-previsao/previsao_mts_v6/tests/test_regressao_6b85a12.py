"""Previsões bit-idênticas ao candidato 6b85a12 na fixture sintética."""

import warnings
from pathlib import Path

import numpy as np

from previsao_mts_v6.modelos import lista_modelos
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.pipeline import construir_contexto_sazonalidade, mes_inicio_previsao, processar_sku
from previsao_mts_v6.preparo import preparar_series

_GOLDEN = Path(__file__).with_name("golden_nivel_6b85a12.npz")


def _vendas():
    rotulos = []
    nomes = "jan fev mar abr mai jun jul ago set out nov dez".split()
    for y in range(20, 27):
        for m in range(1, 13):
            if y == 26 and m > 11:
                break
            rotulos.append(f"{nomes[m - 1]}-{str(y)[-2:]}")
    rotulos = rotulos[:83]
    vendas = {}
    for i in range(6):
        base = 50 + (i % 17)
        vendas[f"SKU{i}-M{i % 5}"] = {
            rotulos[j]: float(max(0, base + (j % 12) * 2 - 5)) for j in range(83)
        }
    pico = {rotulos[j]: float(90 + (j % 5) * 8) for j in range(83)}
    pico[rotulos[-1]] = 700.0
    vendas["PICO-MX"] = pico
    return vendas


def test_previsao_bit_identica_ao_6b85a12():
    warnings.filterwarnings("ignore")
    golden = np.load(_GOLDEN, allow_pickle=False)
    params = ParametrosPrevisaoV6()
    series, _ = preparar_series(_vendas(), params)
    im, ic = construir_contexto_sazonalidade(series)
    _, mes0, _ = mes_inicio_previsao(series[0].meses_rotulo[-1])
    modelos = lista_modelos(params)
    prev = np.zeros((len(series), 12))
    nomes = []
    for i, s in enumerate(series):
        p, _, _, linha, _, _ = processar_sku(s, modelos, params, im, ic, mes0, {}, None)
        prev[i] = p
        nomes.append(linha.modelo)
    assert list(nomes) == list(golden["modelos"])
    assert np.array_equal(prev, golden["prev"])
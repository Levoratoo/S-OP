"""Naive sazonal além de 12 passos (saída deslocada com passos internos)."""

import numpy as np

from previsao_mts_v6.modelos import forecast_naive_sazonal


def test_ate_12_passos_igual_ao_ultimo_ciclo():
    serie = np.arange(1, 25, dtype=float)
    assert forecast_naive_sazonal(serie, 12).tolist() == list(range(13, 25))


def test_alem_de_12_passos_repete_o_mesmo_mes_do_ciclo():
    serie = np.arange(1, 25, dtype=float)
    # Passos 13 e 14 repetem os passos 1 e 2, não a média dos últimos 12 meses.
    assert forecast_naive_sazonal(serie, 14).tolist() == list(range(13, 25)) + [13.0, 14.0]


def test_serie_curta_mantem_regra_anterior():
    # Série com menos de 12 meses: sem ciclo completo, mantém a regra anterior.
    serie = np.array([10.0, 20.0, 30.0])
    out = forecast_naive_sazonal(serie, 14)
    assert out.tolist() == [20.0] * 9 + [10.0, 20.0, 30.0, 20.0, 20.0]

import numpy as np

from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import (
    CicloVida,
    classificar_ciclo_vida,
    preparar_series,
    zero_fill_desde_primeira_venda,
)


def test_zero_fill_desde_primeira_venda():
    rotulos = ["jan-25", "fev-25", "mar-25", "abr-25"]
    vals = {"mar-25": 10.0, "abr-25": 20.0}
    arr = zero_fill_desde_primeira_venda(vals, rotulos)
    assert arr[0] == 0 and arr[1] == 0
    assert arr[2] == 10 and arr[3] == 20


def test_item_novo_menos_6_meses():
    params = ParametrosPrevisaoV6()
    serie = np.zeros(24)
    serie[-3:] = [100, 200, 150]
    assert classificar_ciclo_vida(serie, params) == CicloVida.NOVO


def test_inativo_sem_venda_6m():
    params = ParametrosPrevisaoV6()
    serie = np.zeros(24)
    serie[:10] = 100
    assert classificar_ciclo_vida(serie, params) == CicloVida.INATIVO


def test_preparo_abc():
    ag = {
        "SKU1-M": {"jan-25": 1000},
        "SKU2-M": {"jan-25": 100},
    }
    series, _ = preparar_series(ag, ParametrosPrevisaoV6())
    abc = {s.codificacao: s.classe_abc for s in series}
    assert abc["SKU1-M"] in ("A", "B")
    assert abc["SKU2-M"] in ("B", "C")
    assert abc["SKU1-M"] != abc["SKU2-M"] or abc["SKU1-M"] == "A"
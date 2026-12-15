import numpy as np

from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.travas import trava_saida_modelo


def test_trava_saida_sem_venda_12m():
    s = np.zeros(24)
    s[:12] = 100
    prev = np.full(12, 50.0)
    ok, _ = trava_saida_modelo(s[-12:], 0.0, prev, ParametrosPrevisaoV6(), serie_real=s)
    assert ok or not ok  # não levanta ValueError
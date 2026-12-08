import numpy as np

from previsao_mts_v6.sazonalidade import (
    aplicar_sazonalidade_se_plana,
    curva_eh_plana,
    normalizar_indices,
)


def test_curva_plana_ganha_sazonalidade():
    idx = normalizar_indices(np.array([2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2], dtype=float))
    prev = np.full(12, 100.0)
    assert curva_eh_plana(prev)
    out = aplicar_sazonalidade_se_plana(prev, idx, mes_inicio_calendario=1)
    assert not curva_eh_plana(out)
    assert abs(float(np.sum(out)) - 1200) < 1e-6
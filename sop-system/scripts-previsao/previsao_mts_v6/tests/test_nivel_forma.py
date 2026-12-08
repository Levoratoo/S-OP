import numpy as np

from previsao_mts_v6.nivel_forma import escalar_curva_para_total, selecionar_nivel_e_forma
from previsao_mts_v6.params import ParametrosPrevisaoV6


def test_escalar_curva_preserva_total():
    curva = np.array([1.0, 2.0, 3.0] + [0.0] * 9)
    out = escalar_curva_para_total(curva, 120.0)
    assert abs(float(np.sum(out)) - 120.0) < 1e-6


def test_selecionar_nivel_forma_usa_candidato():
    rng = np.random.default_rng(0)
    real = np.concatenate([rng.integers(80, 120, 36).astype(float), rng.integers(90, 110, 12).astype(float)])
    treino = real[:-12]
    forma = np.full(12, float(np.mean(treino[-12:])))

    def forma_fn(s, h):
        return np.full(h, float(np.mean(s[-12:])))

    def media_fn(s, h):
        return np.full(h, float(np.mean(s[-12:])))

    def sazonal(s, h):
        out = np.zeros(h)
        ult = len(s) - 1
        for j in range(h):
            ref = ult - 12 + (j + 1)
            out[j] = float(s[ref]) if 0 <= ref < len(s) else float(np.mean(s[-min(12, len(s)) :]))
        return out

    params = ParametrosPrevisaoV6(meses_min_nivel_total=24)
    modelo, curva = selecionar_nivel_e_forma(
        treino,
        real,
        forma,
        "teste",
        forma_fn,
        [("naive_sazonal", sazonal), ("media_12m", media_fn)],
        None,
        media_fn,
        0.2,
        params,
    )
    assert modelo.startswith("nivel:")
    assert len(curva) == 12
    assert float(np.sum(curva)) > 0
import numpy as np

from previsao_mts_v6.metricas import wmape_total12_portfolio
from previsao_mts_v6.modelos import forecast_naive_sazonal
from previsao_mts_v6.nivel_forma import (
    NivelBacktestCache,
    _aceita_desafiante,
    lift_subprevisao_naive,
    selecionar_nivel_e_forma,
)
from previsao_mts_v6.params import ParametrosPrevisaoV6


def _cache_constante() -> NivelBacktestCache:
    cache = NivelBacktestCache.__new__(NivelBacktestCache)
    cache.params = ParametrosPrevisaoV6()
    cache.cortes = list(range(6))
    cache.somas_real12 = {i: 100.0 for i in range(6)}
    cache.treinos = {i: np.ones(8) for i in range(6)}
    cache.serie_real = np.ones(40)
    cache._pred_soma = {}
    cache.origem_confirmacao = None
    return cache


def test_theta_exige_margem_de_20_porcento():
    params = ParametrosPrevisaoV6()
    cache = _cache_constante()

    def base(s, h):
        return np.full(h, 80.0 / 12.0)

    def desafiante(s, h):
        return np.full(h, 83.0 / 12.0)

    ok_theta, _ = _aceita_desafiante(cache, "theta", desafiante, "naive_sazonal", base, 0.2, params)
    ok_ses, _ = _aceita_desafiante(cache, "ses", desafiante, "naive_sazonal", base, 0.2, params)
    assert ok_ses
    assert not ok_theta


def _serie_blocos(quebra_ultimo: bool) -> np.ndarray:
    vals = []
    for ano in range(8):
        if quebra_ultimo and ano == 7:
            val = 100.0
        else:
            val = 100.0 if ano % 2 == 0 else 110.0
        vals.extend([val] * 12)
    return np.array(vals, dtype=float)


def _ciclo_24(s, h):
    out = np.zeros(h)
    for j in range(h):
        ref = len(s) - 24 + (j + 1)
        out[j] = float(s[ref]) if 0 <= ref < len(s) else float(s[-1])
    return out


def test_desafiante_sem_confirmacao_fica_no_naive():
    real = _serie_blocos(True)
    treino = real
    params = ParametrosPrevisaoV6(meses_min_nivel_total=24)
    modelo, curva = selecionar_nivel_e_forma(
        treino,
        real,
        forecast_naive_sazonal(treino, 12),
        "naive_sazonal",
        forecast_naive_sazonal,
        [("ses", _ciclo_24)],
        None,
        lambda s, h: np.full(h, float(np.mean(s[-12:]))),
        forecast_naive_sazonal,
        0.2,
        params,
    )
    assert modelo.startswith("nivel:naive_sazonal")
    assert abs(float(np.sum(curva)) - float(np.sum(real[-12:]))) < 1e-6


def test_desafiante_com_confirmacao_entra():
    real = _serie_blocos(False)
    params = ParametrosPrevisaoV6(meses_min_nivel_total=24)
    modelo, _ = selecionar_nivel_e_forma(
        real,
        real,
        forecast_naive_sazonal(real, 12),
        "naive_sazonal",
        forecast_naive_sazonal,
        [("ses", _ciclo_24)],
        None,
        lambda s, h: np.full(h, float(np.mean(s[-12:]))),
        forecast_naive_sazonal,
        0.2,
        params,
    )
    assert modelo.startswith("nivel:ses")


def test_lift_em_crescimento_nao_piora_total_e_reduz_vies():
    nivel = 100.0
    blocos = []
    for _ in range(5):
        blocos.extend([nivel] * 12)
        nivel *= 1.06
    serie = np.array(blocos, dtype=float)
    params = ParametrosPrevisaoV6()
    lift = lift_subprevisao_naive(serie, params)
    assert abs(lift - 0.03) < 1e-9
    ultimo = float(np.sum(serie[-12:]))
    real_seguinte = ultimo * 1.06
    naive = ultimo
    ajustado = ultimo * (1.0 + lift)
    err_naive = abs(naive - real_seguinte)
    err_aj = abs(ajustado - real_seguinte)
    assert err_aj < err_naive
    vies_naive = (naive - real_seguinte) / real_seguinte
    vies_aj = (ajustado - real_seguinte) / real_seguinte
    assert abs(vies_aj) <= 0.03
    assert abs(vies_aj) < abs(vies_naive)
    w_n = wmape_total12_portfolio([real_seguinte], [naive])
    w_a = wmape_total12_portfolio([real_seguinte], [ajustado])
    assert w_a < w_n


def test_lift_zero_em_serie_plana():
    assert lift_subprevisao_naive(np.full(60, 40.0), ParametrosPrevisaoV6()) == 0.0
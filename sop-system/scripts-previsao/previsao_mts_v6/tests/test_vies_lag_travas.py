import numpy as np

from previsao_mts_v6.ajustes import acuracia_oficial, correcao_vies_modelo_backtest
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import CicloVida, PadraoDemanda, SerieSkuPreparada
from previsao_mts_v6.travas import aplicar_travas_pos_selecao, garantir_travas_finais


def _prep(rotulos, vals, oficial):
    p = SerieSkuPreparada(
        sku="S1",
        codificacao="S1-M",
        marca="M",
        meses_rotulo=tuple(rotulos),
        valores=np.array(vals, dtype=float),
        valores_originais=np.array(vals, dtype=float),
        ciclo_vida=CicloVida.REGULAR,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=float(np.sum(vals)),
        hist_12m_real=float(np.sum(vals)),
    )
    return p, oficial


def test_lag_zero_mes_ausente():
    rot = [f"jan-{24 + i // 12}-{str(25 + i // 12)[-2:]}" for i in range(12)]
    rot = ["jan-25", "fev-25", "mar-25", "abr-25", "mai-25", "jun-25", "jul-25", "ago-25", "set-25", "out-25", "nov-25", "dez-25"]
    vals = [100.0] * 12
    oficial = {rot[i]: 90.0 for i in range(10)}
    prep, of = _prep(rot, vals, oficial)
    w, _, _, sem = acuracia_oficial(prep, of, ParametrosPrevisaoV6())
    assert not sem
    assert w is not None


def test_correcao_vies_por_magnitude():
    params = ParametrosPrevisaoV6()
    erros = [10.0, 5.0, 8.0, 6.0, 7.0, 9.0]
    c = correcao_vies_modelo_backtest(erros, 0.12, params)
    assert c < 0
    assert abs(c) <= params.limite_correcao_vies_pct / 100 + 1e-9


def test_travas_ultima_etapa_propriedade():
    hist = 1000.0
    prev = np.full(12, 500.0)
    out = garantir_travas_finais(prev, hist, ParametrosPrevisaoV6())
    assert float(np.sum(out)) >= 500 - 1e-6
    prev2 = np.full(12, 5000.0)
    r = aplicar_travas_pos_selecao(prev2, hist, ParametrosPrevisaoV6())
    assert "LIMITADO" in r.flags
    assert float(np.sum(r.previsao)) <= 2000 + 1e-6
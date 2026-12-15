import numpy as np

from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import CicloVida, PadraoDemanda, SerieSkuPreparada
from previsao_mts_v6.travas import aplicar_travas_pos_selecao


def test_trava_bruto_serie_curta_limita_2x():
    vals = np.array([0.0, 0.0, 10.0, 20.0, 30.0, 40.0])
    prep = SerieSkuPreparada(
        sku="S1",
        codificacao="S1-M",
        marca="M",
        meses_rotulo=tuple(f"m{i}" for i in range(6)),
        valores=vals,
        valores_originais=vals,
        ciclo_vida=CicloVida.NOVO,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=float(np.sum(vals)),
        hist_12m_real=float(np.sum(vals)),
    )
    bruto = 100.0
    hist_anualizado = 500.0
    prev = np.full(12, hist_anualizado / 12.0 * 3.3)
    params = ParametrosPrevisaoV6()
    r = aplicar_travas_pos_selecao(prev, hist_anualizado, params, prep=prep)
    total = float(np.sum(r.previsao))
    assert total <= bruto * params.ratio_total_max + 1e-6
    assert "LIMITADO" in r.flags
    assert "bruto" in r.motivo
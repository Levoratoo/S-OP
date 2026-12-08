import numpy as np

from previsao_mts_v6.ajustes import previsao_novos
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import CicloVida, PadraoDemanda, SerieSkuPreparada
from previsao_mts_v6.sazonalidade import indices_uniformes
from previsao_mts_v6.travas import aplicar_travas_pos_selecao, hist_base_trava


def test_novo_rampa_estavel_nao_bate_2x():
    vals = np.array([0, 0, 10, 20, 30, 40], dtype=float)
    prep = SerieSkuPreparada(
        sku="N1",
        codificacao="N1-M",
        marca="M",
        meses_rotulo=tuple(f"m{i}" for i in range(6)),
        valores=vals,
        valores_originais=vals,
        ciclo_vida=CicloVida.NOVO,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=float(np.sum(vals)),
        hist_12m_real=float(np.sum(vals)),
    )
    params = ParametrosPrevisaoV6(regra_item_novo="nivel_recente")
    base = hist_base_trava(prep, params)
    prev, _, _ = previsao_novos(prep, indices_uniformes(), 1, 12, params=params)
    tr = aplicar_travas_pos_selecao(prev, base, params)
    ratio = float(np.sum(tr.previsao)) / base if base > 0 else 0
    assert ratio < 1.99 + 1e-6 or "LIMITADO" not in tr.flags
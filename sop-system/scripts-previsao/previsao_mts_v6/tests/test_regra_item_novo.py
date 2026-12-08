import numpy as np

from previsao_mts_v6.ajustes import previsao_novos, total_12m_item_novo
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import CicloVida, PadraoDemanda, SerieSkuPreparada
from previsao_mts_v6.sazonalidade import indices_uniformes


def _prep_novo(vals: np.ndarray) -> SerieSkuPreparada:
    return SerieSkuPreparada(
        sku="N-COL",
        codificacao="N-COL-M",
        marca="COL",
        meses_rotulo=tuple(f"m{i}" for i in range(len(vals))),
        valores=vals,
        valores_originais=vals,
        ciclo_vida=CicloVida.NOVO,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=float(np.sum(vals)),
        hist_12m_real=float(np.sum(vals)),
        meses_com_venda=int(np.sum(vals > 0)),
    )


def test_repete_realizado_colcci_like():
    vals = np.array([0.0, 0.0, 34500.0])
    prep = _prep_novo(vals)
    p = ParametrosPrevisaoV6(regra_item_novo="repete_realizado", meses_min_nivel_novo=3)
    prev, flags, _motivo = previsao_novos(prep, indices_uniformes(), 1, 12, params=p)
    assert abs(float(np.sum(prev)) - 34500.0) < 1.0
    assert "REVISAR_CONSENSO" in flags


def test_fixture_totais_por_regra():
    """Fixture sintética: três SKUs novos com poucas vendas."""
    skus = [
        np.array([0, 0, 100, 200]),
        np.array([0, 50]),
        np.array([0, 0, 0, 300, 400]),
    ]
    regras = ("repete_realizado", "nivel_recente", "rampa")
    totais = {r: 0.0 for r in regras}
    for regra in regras:
        for vals in skus:
            prep = _prep_novo(vals)
            p = ParametrosPrevisaoV6(regra_item_novo=regra, meses_min_nivel_novo=3, meses_rampa_novo=6)
            prev, _, _ = previsao_novos(prep, indices_uniformes(), 1, 12, params=p)
            totais[regra] += float(np.sum(prev))
    assert totais["repete_realizado"] < totais["nivel_recente"]
    assert totais["rampa"] <= totais["nivel_recente"] + 1e-6


def test_teto_grava_flag_e_motivo():
    from previsao_mts_v6.ajustes import MOTIVO_TETO_ITEM_NOVO

    vals = np.array([0.0, 100.0, 100.0, 100.0, 100.0])
    prep = _prep_novo(vals)
    p = ParametrosPrevisaoV6(regra_item_novo="nivel_recente", meses_min_nivel_novo=3)
    prev, flags, motivo = previsao_novos(
        prep, indices_uniformes(), 1, 12, analogo_nivel_mensal=500.0, params=p
    )
    assert motivo == MOTIVO_TETO_ITEM_NOVO
    assert "TETO_ITEM_NOVO" in flags
    assert abs(float(np.sum(prev)) - 1.5 * float(np.sum(vals))) < 1e-6


def test_cap_1_5x_com_pouco_historico():
    vals = np.array([0.0, 0.0, 100.0, 100.0, 100.0, 100.0])
    prep = _prep_novo(vals)
    p = ParametrosPrevisaoV6(regra_item_novo="repete_realizado", meses_min_nivel_novo=3)
    total = total_12m_item_novo(prep, 200.0, 12, p)
    assert total <= 1.5 * float(np.sum(vals)) + 1e-6


def test_total_12m_muda_para_nivel_recente_apos_3_meses_venda():
    vals = np.array([10.0, 20.0, 30.0, 40.0, 50.0])
    prep = _prep_novo(vals)
    p = ParametrosPrevisaoV6(regra_item_novo="repete_realizado", meses_min_nivel_novo=3)
    nivel = 30.0
    bruto = float(np.sum(vals))
    total = total_12m_item_novo(prep, nivel, 12, p)
    assert total == min(12 * nivel, 1.5 * bruto)
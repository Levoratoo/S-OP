import numpy as np

from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.travas import aplicar_travas_pos_selecao, trava_saida_modelo

from previsao_mts_v6.tests.fixtures_job21_sintetico import (
    serie_colcci_uma_venda,
    serie_constance,
    serie_lez_a_lez,
    serie_sonho_pes,
)


def test_constance_limitado():
    serie, hist12 = serie_constance()
    explosao = np.full(12, 75_263_533 / 12)  # v5.2 order of magnitude
    ok, _ = trava_saida_modelo(serie, hist12, explosao, ParametrosPrevisaoV6())
    assert not ok
    trava = aplicar_travas_pos_selecao(explosao, hist12, ParametrosPrevisaoV6())
    assert "LIMITADO" in trava.flags
    assert float(np.sum(trava.previsao)) <= hist12 * 2.0 + 1


def test_sonho_explosao_descartada():
    serie, hist12 = serie_sonho_pes()
    bad = np.full(12, 1.31e38 / 12)
    ok, motivo = trava_saida_modelo(serie, hist12, bad, ParametrosPrevisaoV6())
    assert not ok
    assert motivo


def test_lez_hw_explosao():
    serie, hist12 = serie_lez_a_lez()
    bad = np.full(12, 205_569_994 / 12)
    ok, _ = trava_saida_modelo(serie, hist12, bad, ParametrosPrevisaoV6())
    assert not ok


def test_colcci_media_nao_12x():
    from previsao_mts_v6.modelos import forecast_media_12m_corridos

    serie, hist12 = serie_colcci_uma_venda()
    prev = forecast_media_12m_corridos(serie, 12)
    assert float(np.sum(prev)) < hist12 * 2
    assert float(np.sum(prev)) > hist12 * 0.1
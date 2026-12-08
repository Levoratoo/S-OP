from previsao_mts_v6.metricas import (
    vies,
    wmape,
    wmape_total12_media_simples,
    wmape_total12_portfolio,
)


def test_wmape_basico():
    # |10|+|10| / 300
    assert abs(wmape([100, 200], [110, 190]) - (20 / 300)) < 1e-9


def test_wmape_sem_base():
    assert wmape([0, 0], [10, 10]) is None


def test_vies_superestima():
    assert vies([120, 120], [100, 100]) == 0.2


def test_wmape_total12_portfolio():
    # SKU A: real 100 pred 90; SKU B: real 300 pred 330 -> |10|+|30| / 400 = 0.1
    assert abs(wmape_total12_portfolio([100, 300], [90, 330]) - 0.1) < 1e-9


def test_wmape_total12_media_simples():
    # média de 10% e 10%
    assert abs(wmape_total12_media_simples([100, 200], [110, 180]) - 0.1) < 1e-9
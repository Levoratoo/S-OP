from previsao_mts_v6.metricas import vies, wmape


def test_wmape_basico():
    # |10|+|10| / 300
    assert abs(wmape([100, 200], [110, 190]) - (20 / 300)) < 1e-9


def test_wmape_sem_base():
    assert wmape([0, 0], [10, 10]) is None


def test_vies_superestima():
    assert vies([120, 120], [100, 100]) == 0.2
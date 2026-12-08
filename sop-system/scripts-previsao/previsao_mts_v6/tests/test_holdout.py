from previsao_mts_v6.holdout import parse_holdout_mes


def test_parse_holdout_yyyy_mm():
    assert parse_holdout_mes("2025-11") == "nov-25"
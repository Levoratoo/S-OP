import pytest

from previsao_mts_v6.de_para import DeParaCicloError, construir_mapa, resolver_codigo_atual


def test_cadeia_a_b_c():
    m = construir_mapa([("A", "B"), ("B", "C")])
    assert resolver_codigo_atual("A", m)[0] == "C"


def test_n_para_um():
    m = construir_mapa([("OLD1", "NEW"), ("OLD2", "NEW")])
    assert resolver_codigo_atual("OLD1", m)[0] == "NEW"
    assert resolver_codigo_atual("OLD2", m)[0] == "NEW"


def test_ciclo_bloqueia():
    with pytest.raises(DeParaCicloError):
        construir_mapa([("A", "B"), ("B", "A")], permitir_drop_ciclo=False)
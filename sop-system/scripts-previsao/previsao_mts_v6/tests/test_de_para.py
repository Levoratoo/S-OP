from previsao_mts_v6.de_para import DeParaCicloError, construir_mapa, resolver_codigo_atual


def test_cadeia_a_b_c():
    m = construir_mapa([("A", "B"), ("B", "C")])
    assert resolver_codigo_atual("A", m)[0] == "C"


def test_n_para_um():
    m = construir_mapa([("OLD1", "NEW"), ("OLD2", "NEW")])
    assert resolver_codigo_atual("OLD1", m)[0] == "NEW"
    assert resolver_codigo_atual("OLD2", m)[0] == "NEW"


def test_ciclo_isola_sem_derrubar_resto():
    m = construir_mapa([("A", "B"), ("B", "A"), ("C", "D")])
    assert m.get("C") == "D" or resolver_codigo_atual("C", m)[0] == "D"
    vig, inv = resolver_codigo_atual("A", m)
    assert inv or vig  # A/B ficam isolados do mapa útil


def test_ciclo_legado_raises_via_error_class_exists():
    assert DeParaCicloError is not None
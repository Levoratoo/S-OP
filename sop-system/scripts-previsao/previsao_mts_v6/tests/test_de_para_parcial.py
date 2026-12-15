from previsao_mts_v6.de_para import construir_mapa_v6, resolver_codigo_atual


def test_ciclo_parcial_nao_derruba_mapa():
    m = construir_mapa_v6([("A", "B"), ("B", "A"), ("C", "D")])
    assert m.mapa.get("C") == "D"
    vigente, inv = resolver_codigo_atual("C", m.mapa, m.antigos_bloqueados)
    assert vigente == "D" and not inv
    _, inv_a = resolver_codigo_atual("A", m.mapa, m.antigos_bloqueados)
    assert inv_a
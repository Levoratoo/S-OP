"""Resolução de De-Para (cadeia, N:1, ciclo parcial)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterable, Mapping, Set, Tuple


class DeParaCicloError(ValueError):
    """Ciclo detectado no mapa De-Para — legado; preferir MapaDeParaV6."""


@dataclass(frozen=True)
class MapaDeParaV6:
    mapa: Dict[str, str]
    antigos_bloqueados: frozenset[str]


def construir_mapa_v6(pares: Iterable[Tuple[str, str]]) -> MapaDeParaV6:
    """
    Constrói mapa antigo→novo. Ciclos isolam só os SKUs afetados (arestas do ciclo removidas).
    Demais pares permanecem válidos.
    """
    mapa: Dict[str, str] = {}
    conflitos: list[str] = []

    for antigo_raw, novo_raw in pares:
        antigo = (antigo_raw or "").strip().upper()
        novo = (novo_raw or "").strip()
        if not antigo or not novo:
            continue
        if antigo == novo.upper():
            continue
        existente = mapa.get(antigo)
        if existente and existente.upper() != novo.upper():
            conflitos.append(f"{antigo}: {existente} vs {novo}")
            continue
        mapa[antigo] = novo

    if conflitos:
        raise ValueError("De-Para conflitante: " + "; ".join(conflitos))

    bloqueados: Set[str] = set()
    guard = 0
    while guard < 10_000:
        guard += 1
        ciclo = _detectar_um_ciclo(mapa)
        if not ciclo:
            break
        nos = {n.strip().upper() for n in ciclo.split(" -> ")}
        bloqueados.update(nos)
        partes = ciclo.split(" -> ")
        if len(partes) >= 2:
            de = partes[-2].strip().upper()
            mapa.pop(de, None)

    return MapaDeParaV6(mapa=mapa, antigos_bloqueados=frozenset(bloqueados))


def construir_mapa(
    pares: Iterable[Tuple[str, str]],
    *,
    permitir_drop_ciclo: bool = False,
) -> Dict[str, str]:
    """Retorna mapa antigo→novo; ciclos isolam apenas os SKUs envolvidos."""
    _ = permitir_drop_ciclo
    return construir_mapa_v6(pares).mapa


def _detectar_um_ciclo(mapa: Mapping[str, str]) -> str | None:
    for start in mapa:
        visto: set[str] = set()
        caminho: list[str] = []
        atual = start
        while atual in mapa:
            if atual in visto:
                idx = caminho.index(atual)
                return " -> ".join(caminho[idx:] + [atual])
            visto.add(atual)
            caminho.append(atual)
            atual = mapa[atual].strip().upper()
    return None


def resolver_codigo_atual(
    codigo: str,
    mapa: Mapping[str, str],
    bloqueados: Mapping[str, str] | Set[str] | None = None,
) -> Tuple[str, bool]:
    """
    Segue a cadeia até o código vigente.
    Retorna (código, inválido_por_ciclo).
    """
    lookup0 = (codigo or "").strip().upper()
    blk: Set[str] = set()
    if bloqueados:
        if isinstance(bloqueados, (set, frozenset)):
            blk = set(bloqueados)
        elif isinstance(bloqueados, Mapping):
            blk = set(bloqueados.keys())
        else:
            blk = set(bloqueados)
        if lookup0 in blk:
            return (codigo or "").strip(), True

    atual = (codigo or "").strip()
    if not atual:
        return atual, False
    visto: set[str] = set()
    lookup = atual.upper()
    while lookup in mapa and lookup not in visto:
        if bloqueados and lookup in blk:
            return atual, True
        visto.add(lookup)
        atual = mapa[lookup]
        lookup = atual.upper()
    if lookup in mapa and lookup in visto:
        return atual, True
    return atual, False
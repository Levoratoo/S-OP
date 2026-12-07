"""Resolução de De-Para (cadeia, N:1, detecção de ciclo)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterable, Mapping, Tuple


class DeParaCicloError(ValueError):
    """Ciclo detectado no mapa De-Para — bloqueia o SKU na v6."""


@dataclass(frozen=True)
class DeParaStats:
    ciclos: Tuple[str, ...]
    conflitos: Tuple[str, ...]


def construir_mapa(
    pares: Iterable[Tuple[str, str]],
    *,
    permitir_drop_ciclo: bool = False,
) -> Dict[str, str]:
    """
    Constrói mapa antigo→novo validando conflitos e ciclos.
    Na v6, ciclos podem ser removidos (drop) ou gerar erro conforme flag.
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

    ciclos: list[str] = []
    guard = 0
    while guard < 10_000:
        guard += 1
        achou = _detectar_um_ciclo(mapa)
        if not achou:
            break
        ciclos.append(achou)
        if not permitir_drop_ciclo:
            raise DeParaCicloError(f"Ciclo detectado no De-Para: {achou}")
        # Remove a última aresta do ciclo
        partes = achou.split(" -> ")
        if len(partes) >= 2:
            de = partes[-2].strip().upper()
            mapa.pop(de, None)

    return mapa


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


def resolver_codigo_atual(codigo: str, mapa: Mapping[str, str]) -> Tuple[str, bool]:
    """
    Segue a cadeia até o código vigente.
    Retorna (código, teve_ciclo_na_resolução).
    """
    atual = (codigo or "").strip()
    if not atual:
        return atual, False
    visto: set[str] = set()
    lookup = atual.upper()
    while lookup in mapa and lookup not in visto:
        visto.add(lookup)
        atual = mapa[lookup]
        lookup = atual.upper()
    if lookup in mapa and lookup in visto:
        return atual, True
    return atual, False
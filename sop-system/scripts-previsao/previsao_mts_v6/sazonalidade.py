"""Índices sazonais (SKU, marca, carteira) e distribuição mensal preservando o total."""

from __future__ import annotations

from typing import Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np

from .preparo import CicloVida, SerieSkuPreparada, parse_mes_rotulo


def normalizar_indices(indices: np.ndarray) -> np.ndarray:
    idx = np.asarray(indices, dtype=float)
    idx = np.maximum(idx, 1e-9)
    return idx / float(np.mean(idx))


def indices_uniformes() -> np.ndarray:
    return np.ones(12, dtype=float)


def mes_calendario_de_rotulo(rotulo: str) -> int:
    return parse_mes_rotulo(rotulo)[1]


def calcular_indices_de_serie(
    serie: np.ndarray, rotulos: Sequence[str], min_meses: int = 24
) -> Optional[np.ndarray]:
    if len(serie) < min_meses:
        return None
    buckets: List[List[float]] = [[] for _ in range(12)]
    for i, v in enumerate(serie):
        if i >= len(rotulos):
            break
        m = mes_calendario_de_rotulo(rotulos[i])
        if v > 0:
            buckets[m - 1].append(float(v))
    if sum(len(b) for b in buckets) < 12:
        return None
    medias = np.array([float(np.mean(b)) if b else 0.0 for b in buckets])
    if float(np.sum(medias)) <= 0:
        return None
    if float(np.std(medias) / (np.mean(medias) + 1e-9)) < 0.05:
        return None
    return normalizar_indices(medias)


def calcular_indices_por_marca(
    preparadas: Sequence[SerieSkuPreparada],
) -> Dict[str, np.ndarray]:
    """Índices por marca a partir de SKUs REGULARES (média dos índices por SKU)."""
    por_marca: Dict[str, List[np.ndarray]] = {}
    for prep in preparadas:
        if prep.ciclo_vida != CicloVida.REGULAR:
            continue
        idx = calcular_indices_de_serie(prep.valores_originais, prep.meses_rotulo)
        if idx is None:
            continue
        marca = prep.marca or "SEM-MARCA"
        por_marca.setdefault(marca, []).append(idx)
    saida: Dict[str, np.ndarray] = {}
    for marca, lista in por_marca.items():
        if not lista:
            continue
        saida[marca] = normalizar_indices(np.mean(np.vstack(lista), axis=0))
    return saida


def calcular_indices_carteira(preparadas: Sequence[SerieSkuPreparada]) -> np.ndarray:
    acum = np.zeros(12, dtype=float)
    n = 0
    for prep in preparadas:
        if prep.ciclo_vida != CicloVida.REGULAR:
            continue
        idx = calcular_indices_de_serie(prep.valores_originais, prep.meses_rotulo)
        if idx is None:
            continue
        acum += idx
        n += 1
    if n == 0:
        return indices_uniformes()
    return normalizar_indices(acum / n)


def indices_para_sku(
    prep: SerieSkuPreparada,
    indices_marca: Mapping[str, np.ndarray],
    indices_carteira: np.ndarray,
) -> np.ndarray:
    proprio = calcular_indices_de_serie(prep.valores_originais, prep.meses_rotulo)
    if proprio is not None:
        return proprio
    marca = prep.marca or "SEM-MARCA"
    if marca in indices_marca:
        return indices_marca[marca]
    return indices_carteira


def distribuir_total_com_indices(
    total: float, indices: np.ndarray, mes_inicio_calendario: int, horizonte: int = 12
) -> np.ndarray:
    """Distribui `total` em `horizonte` meses preservando soma ≈ total."""
    if total <= 0:
        return np.zeros(horizonte, dtype=float)
    pesos = np.array(
        [indices[(mes_inicio_calendario - 1 + h) % 12] for h in range(horizonte)],
        dtype=float,
    )
    soma_p = float(np.sum(pesos))
    if soma_p <= 0:
        return np.full(horizonte, total / horizonte)
    return total * (pesos / soma_p)


def curva_eh_plana(prev: np.ndarray, tol: float = 0.02) -> bool:
    if len(prev) < 2:
        return True
    media = float(np.mean(prev))
    if media <= 0:
        return True
    return float(np.std(prev) / media) < tol


def aplicar_sazonalidade_se_plana(
    prev: np.ndarray,
    indices: np.ndarray,
    mes_inicio_calendario: int,
) -> np.ndarray:
    """Para curvas de nível constante, redistribui pelo índice sazonal sem alterar o total."""
    if not curva_eh_plana(prev):
        return prev
    total = float(np.sum(prev))
    return distribuir_total_com_indices(total, indices, mes_inicio_calendario, len(prev))


def nivel_mensal_medio(serie_real: np.ndarray) -> float:
    """Média dos meses desde a 1ª venda (inclui zeros após o lançamento)."""
    if len(serie_real) == 0:
        return 0.0
    return float(np.mean(serie_real))
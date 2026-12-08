"""Métricas de assertividade (WMAPE e viés)."""

from __future__ import annotations

import math
from typing import Iterable, List, Sequence

import numpy as np


def wmape(real: Sequence[float], prev: Sequence[float]) -> float | None:
    """
    WMAPE = Σ|real − prev| / Σreal.
    Retorna None quando Σreal = 0 (sem base de teste).
    """
    r = np.asarray(real, dtype=float)
    p = np.asarray(prev, dtype=float)
    if r.shape != p.shape:
        raise ValueError("real e prev devem ter o mesmo tamanho")
    soma_real = float(np.nansum(r))
    if soma_real <= 0:
        return None
    return float(np.nansum(np.abs(r - p)) / soma_real)


def vies(prev: Sequence[float], real: Sequence[float]) -> float | None:
    """
    Viés = Σ(prev − real) / Σreal (positivo = superestima).
    Retorna None quando Σreal = 0.
    """
    r = np.asarray(real, dtype=float)
    p = np.asarray(prev, dtype=float)
    soma_real = float(np.nansum(r))
    if soma_real <= 0:
        return None
    return float(np.nansum(p - r) / soma_real)


def wmape_total12_portfolio(
    totais_real: Sequence[float], totais_prev: Sequence[float]
) -> float | None:
    """
    WMAPE do total 12M agregado (aceite holdout):
    Σ_sku |Σ12 prev − Σ12 real| / Σ_sku Σ12 real
    """
    if len(totais_real) != len(totais_prev) or not totais_real:
        return None
    denom = float(np.nansum(totais_real))
    if denom <= 0:
        return None
    num = float(sum(abs(float(p) - float(r)) for r, p in zip(totais_real, totais_prev)))
    return num / denom


def wmape_total12_media_simples(
    totais_real: Sequence[float], totais_prev: Sequence[float]
) -> float | None:
    """Média simples dos erros relativos por SKU (métrica legada)."""
    errs: List[float] = []
    for r, p in zip(totais_real, totais_prev):
        if r <= 0:
            continue
        errs.append(abs(float(p) - float(r)) / float(r))
    if not errs:
        return None
    return float(np.mean(errs))


def soma_valida(valores: Iterable[float]) -> float:
    total = 0.0
    for v in valores:
        if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
            continue
        total += float(v)
    return total
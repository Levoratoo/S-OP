"""Métricas de assertividade (WMAPE e viés)."""

from __future__ import annotations

import math
from typing import Iterable, Sequence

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


def soma_valida(valores: Iterable[float]) -> float:
    total = 0.0
    for v in valores:
        if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
            continue
        total += float(v)
    return total
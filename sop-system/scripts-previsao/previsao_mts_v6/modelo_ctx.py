"""Contexto de ajuste reutilizado por SKU (ordem SARIMA, deadline)."""

from __future__ import annotations

import contextvars
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional, Tuple

import numpy as np

Order = Tuple[int, int, int]
Seasonal = Tuple[int, int, int, int]


@dataclass
class ModelFitContext:
    sku: str = ""
    sarima_order: Optional[Order] = None
    sarima_seasonal: Optional[Seasonal] = None
    sarima_tentado: bool = False
    sarima_fitted: Any = None
    sarima_fit_bytes: Optional[bytes] = None
    deadline: float = field(default_factory=lambda: time.time() + 300.0)
    forecast_cache: Dict[Tuple[Any, ...], np.ndarray] = field(default_factory=dict)
    fit_cache: Dict[Tuple[Any, ...], Any] = field(default_factory=dict)

    def tempo_esgotado(self) -> bool:
        return time.time() > self.deadline


_ctx: contextvars.ContextVar[Optional[ModelFitContext]] = contextvars.ContextVar(
    "model_fit_ctx", default=None
)


def set_model_fit_context(ctx: ModelFitContext) -> contextvars.Token:
    return _ctx.set(ctx)


def reset_model_fit_context(token: contextvars.Token) -> None:
    _ctx.reset(token)


def get_model_fit_context() -> Optional[ModelFitContext]:
    return _ctx.get()


def cached_fit(nome: str, serie: np.ndarray, produzir: Callable[[], Any]) -> Any:
    """Reusa o ajuste já feito para a mesma série no SKU. O resultado numérico não muda."""
    ctx = get_model_fit_context()
    if ctx is None:
        return produzir()
    key = (nome, serie.tobytes())
    hit = ctx.fit_cache.get(key)
    if hit is not None:
        return hit
    fit = produzir()
    ctx.fit_cache[key] = fit
    return fit


def cached_forecast(nome: str, serie: np.ndarray, h: int, produzir: Callable[[], np.ndarray]) -> np.ndarray:
    """Reusa a previsão já calculada para a mesma série e horizonte."""
    ctx = get_model_fit_context()
    if ctx is None:
        return produzir()
    key = (nome, int(h), serie.tobytes())
    hit = ctx.forecast_cache.get(key)
    if hit is not None:
        return hit.copy()
    out = np.asarray(produzir(), dtype=float).copy()
    ctx.forecast_cache[key] = out.copy()
    return out.copy()
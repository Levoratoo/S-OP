"""Contexto de ajuste reutilizado por SKU (ordem SARIMA, deadline)."""

from __future__ import annotations

import contextvars
import time
from dataclasses import dataclass, field
from typing import Optional, Tuple

Order = Tuple[int, int, int]
Seasonal = Tuple[int, int, int, int]


@dataclass
class ModelFitContext:
    sku: str = ""
    sarima_order: Optional[Order] = None
    sarima_seasonal: Optional[Seasonal] = None
    sarima_tentado: bool = False
    deadline: float = field(default_factory=lambda: time.time() + 300.0)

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
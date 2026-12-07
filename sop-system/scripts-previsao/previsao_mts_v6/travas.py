"""Travas de sanidade — evita explosões como Constance e regressão linear."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Tuple

import numpy as np

from .params import ParametrosPrevisaoV6


@dataclass
class ResultadoTrava:
    previsao: np.ndarray
    flags: list[str]
    valor_original: np.ndarray | None
    motivo: str


def hist_12m(serie: np.ndarray) -> float:
    if len(serie) == 0:
        return 0.0
    return float(np.sum(serie[-12:]))


def trava_saida_modelo(
    serie: np.ndarray,
    hist12: float,
    prev: np.ndarray,
    params: ParametrosPrevisaoV6,
) -> Tuple[bool, str]:
    """Descarta output antes da seleção se estiver fora de [0,3×, 3×] o histórico 12M."""
    if hist12 <= 0:
        total_p = float(np.sum(prev[:12]))
        if total_p > 1e6:
            return False, "total_previsto_absurdo_sem_hist"
        return True, ""
    total_p = float(np.sum(prev[:12]))
    ratio = total_p / hist12
    if ratio > params.ratio_modelo_max:
        return False, f"ratio_modelo_alto_{ratio:.2f}"
    if ratio < params.ratio_modelo_min:
        return False, f"ratio_modelo_baixo_{ratio:.2f}"
    if not np.all(np.isfinite(prev)):
        return False, "nao_finito"
    return True, ""


def aplicar_travas_pos_selecao(
    prev: np.ndarray,
    hist12: float,
    params: ParametrosPrevisaoV6,
) -> ResultadoTrava:
    flags: list[str] = []
    out = np.array(prev[:12], dtype=float)
    out = np.where(np.isfinite(out), out, 0.0)
    out = np.maximum(out, 0.0)

    if hist12 <= 0:
        if float(np.sum(out)) > 0:
            flags.append("SEM_HIST_12M")
        return ResultadoTrava(previsao=out, flags=flags, valor_original=None, motivo="")

    total = float(np.sum(out))
    ratio = total / hist12
    if ratio < params.ratio_total_min or ratio > params.ratio_total_max:
        flags.append("LIMITADO")
        alvo = min(max(total, hist12 * params.ratio_total_min), hist12 * params.ratio_total_max)
        if total > 0:
            fator = alvo / total
            out = out * fator
        else:
            out = np.full(12, alvo / 12.0)
        return ResultadoTrava(
            previsao=out,
            flags=flags,
            valor_original=prev[:12].copy(),
            motivo=f"total_12m_ratio_{ratio:.3f}",
        )

    return ResultadoTrava(previsao=out, flags=flags, valor_original=None, motivo="")


def pode_aplicar_crescimento_pct(serie: np.ndarray, params: ParametrosPrevisaoV6) -> bool:
    positivos = int(np.sum(serie > 0))
    vol = float(np.sum(serie[-12:]))
    return positivos >= params.meses_min_base_crescimento and vol >= params.volume_min_base_crescimento
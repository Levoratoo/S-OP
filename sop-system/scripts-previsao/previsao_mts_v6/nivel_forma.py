"""Seleção separada de NÍVEL (total 12M) e FORMA (curva mensal)."""

from __future__ import annotations

from typing import Callable, List, Optional, Tuple

import numpy as np

ForecastFn = Callable[[np.ndarray, int], np.ndarray]
from .params import ParametrosPrevisaoV6
from .preparo import winsorizar_iqr


def escalar_curva_para_total(curva: np.ndarray, total: float) -> np.ndarray:
    s = float(np.sum(curva[:12]))
    if total <= 0:
        return np.zeros(12, dtype=float)
    if s <= 0:
        return np.full(12, total / 12.0)
    return np.asarray(curva[:12], dtype=float) * (total / s)


def backtest_erro_total12_rolling(
    serie_real: np.ndarray,
    fn: ForecastFn,
    params: ParametrosPrevisaoV6,
    *,
    min_meses_hist: int = 24,
) -> float | None:
    n = len(serie_real)
    if n < min_meses_hist + 12:
        return None
    max_corte = n - 12
    span = max_corte - min_meses_hist
    step = max(1, span // 3)
    erros: List[float] = []
    for corte in range(min_meses_hist, max_corte + 1, step):
        treino = winsorizar_iqr(serie_real[:corte], params.winsor_iqr_mult)[0]
        real12 = serie_real[corte : corte + 12]
        sr = float(np.sum(real12))
        if sr <= 0:
            continue
        pred12 = fn(treino, 12)
        pr = float(np.sum(pred12[:12]))
        erros.append(abs(pr - sr) / sr)
    if not erros:
        return None
    return float(np.mean(erros))


def alpha_shrinkage(wmape_bt: float | None) -> float:
    w = wmape_bt if wmape_bt is not None else 0.5
    return float(max(0.15, min(0.9, 1.0 - w)))


def selecionar_nivel_e_forma(
    treino_win: np.ndarray,
    serie_real: np.ndarray,
    forma_curva: np.ndarray,
    forma_nome: str,
    forma_fn: ForecastFn,
    candidatos_nivel: List[Tuple[str, ForecastFn]],
    ensemble_fn: Optional[ForecastFn],
    media_fn: ForecastFn,
    melhor_wmape: float | None,
    params: ParametrosPrevisaoV6,
) -> Tuple[str, np.ndarray]:
    ranking: List[Tuple[float, str, ForecastFn]] = []

    for nome, fn in candidatos_nivel:
        err = backtest_erro_total12_rolling(serie_real, fn, params, min_meses_hist=params.meses_min_nivel_total)
        if err is not None:
            ranking.append((err, nome, fn))

    if ensemble_fn is not None:
        err_e = backtest_erro_total12_rolling(
            serie_real, ensemble_fn, params, min_meses_hist=params.meses_min_nivel_total
        )
        if err_e is not None:
            ranking.append((err_e, "ensemble_top3", ensemble_fn))

    a = alpha_shrinkage(melhor_wmape)

    def shrink(s: np.ndarray, h: int) -> np.ndarray:
        p_f = forma_fn(s, h)
        p_m = media_fn(s, h)
        return a * p_f + (1.0 - a) * p_m

    err_s = backtest_erro_total12_rolling(
        serie_real, shrink, params, min_meses_hist=params.meses_min_nivel_total
    )
    if err_s is not None:
        ranking.append((err_s, "shrinkage_media", shrink))

    if not ranking:
        return forma_nome, forma_curva[:12]

    ranking.sort(key=lambda x: x[0])
    _, nivel_nome, nivel_fn = ranking[0]
    prev_nivel = nivel_fn(treino_win, 12)
    total = float(np.sum(prev_nivel[:12]))
    curva = escalar_curva_para_total(forma_curva, total)
    modelo = f"nivel:{nivel_nome}+forma:{forma_nome}"
    return modelo, curva


def nomes_candidatos_nivel() -> frozenset[str]:
    return frozenset({"naive_sazonal", "media_12m", "ses", "holt", "theta"})
"""Seleção separada de NÍVEL (total 12M) e FORMA (curva mensal)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from .params import ParametrosPrevisaoV6
from .preparo import winsorizar_iqr

ForecastFn = Callable[[np.ndarray, int], np.ndarray]


def escalar_curva_para_total(curva: np.ndarray, total: float) -> np.ndarray:
    s = float(np.sum(curva[:12]))
    if total <= 0:
        return np.zeros(12, dtype=float)
    if s <= 0:
        return np.full(12, total / 12.0)
    return np.asarray(curva[:12], dtype=float) * (total / s)


def _cortes_mensais(
    n: int,
    min_meses_hist: int,
    params: ParametrosPrevisaoV6,
) -> List[int]:
    max_corte = n - 12
    if max_corte < min_meses_hist:
        return []
    cortes = list(range(min_meses_hist, max_corte + 1))
    min_c = params.nivel_min_cortes_backtest
    max_c = params.nivel_max_cortes_backtest
    if len(cortes) > max_c >= min_c:
        idx = np.linspace(0, len(cortes) - 1, max_c, dtype=int)
        cortes = [cortes[i] for i in sorted(set(int(x) for x in idx))]
    return cortes


@dataclass
class NivelBacktestCache:
    serie_real: np.ndarray
    params: ParametrosPrevisaoV6
    min_meses_hist: int
    cortes: List[int] = field(init=False)
    treinos: Dict[int, np.ndarray] = field(init=False)
    somas_real12: Dict[int, float] = field(init=False)
    _pred_soma: Dict[Tuple[str, int], float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.cortes = _cortes_mensais(len(self.serie_real), self.min_meses_hist, self.params)
        self.treinos = {}
        self.somas_real12 = {}
        for c in self.cortes:
            self.treinos[c] = winsorizar_iqr(
                self.serie_real[:c], self.params.winsor_iqr_mult
            )[0]
            self.somas_real12[c] = float(np.sum(self.serie_real[c : c + 12]))

    def soma_predito(self, nome: str, fn: ForecastFn, corte: int) -> float | None:
        sr = self.somas_real12.get(corte, 0.0)
        if sr <= 0:
            return None
        key = (nome, corte)
        if key not in self._pred_soma:
            pred = fn(self.treinos[corte], 12)
            self._pred_soma[key] = float(np.sum(pred[:12]))
        return self._pred_soma[key]

    def erros_por_corte(self, nome: str, fn: ForecastFn) -> List[float]:
        out: List[float] = []
        for c in self.cortes:
            sr = self.somas_real12[c]
            if sr <= 0:
                continue
            pr = self.soma_predito(nome, fn, c)
            if pr is None:
                continue
            out.append(abs(pr - sr) / sr)
        return out

    def comparar(
        self, nome_ch: str, fn_ch: ForecastFn, nome_ba: str, fn_ba: ForecastFn
    ) -> Tuple[float | None, float | None, int, int]:
        errs_ch: List[float] = []
        errs_ba: List[float] = []
        wins = 0
        for c in self.cortes:
            sr = self.somas_real12[c]
            if sr <= 0:
                continue
            pr_ch = self.soma_predito(nome_ch, fn_ch, c)
            pr_ba = self.soma_predito(nome_ba, fn_ba, c)
            if pr_ch is None or pr_ba is None:
                continue
            e_ch = abs(pr_ch - sr) / sr
            e_ba = abs(pr_ba - sr) / sr
            errs_ch.append(e_ch)
            errs_ba.append(e_ba)
            if e_ch < e_ba - 1e-12:
                wins += 1
        if not errs_ch:
            return None, None, 0, 0
        return float(np.mean(errs_ch)), float(np.mean(errs_ba)), wins, len(errs_ch)


def alpha_shrinkage(wmape_bt: float | None) -> float:
    w = wmape_bt if wmape_bt is not None else 0.5
    return float(max(0.15, min(0.9, 1.0 - w)))


def _corte_minimo_vitorias(n_cortes: int, params: ParametrosPrevisaoV6) -> int:
    frac = float(params.nivel_frac_cortes_vencer)
    return max(1, int(np.ceil(frac * n_cortes)))


def _prescreen_desafiante(
    cache: NivelBacktestCache,
    nome_ch: str,
    fn_ch: ForecastFn,
    err_ba: float,
    params: ParametrosPrevisaoV6,
    *,
    n_cortes: int = 3,
) -> bool:
    """Evita ajustes caros quando o desafiante já perde nos últimos cortes."""
    if not cache.cortes:
        return False
    margem = 1.0 - float(params.margem_nivel)
    cortes = cache.cortes[-n_cortes:]
    errs: List[float] = []
    for c in cortes:
        sr = cache.somas_real12.get(c, 0.0)
        if sr <= 0:
            continue
        pr = cache.soma_predito(nome_ch, fn_ch, c)
        if pr is None:
            continue
        errs.append(abs(pr - sr) / sr)
    if not errs:
        return True
    return float(np.mean(errs)) <= err_ba * margem


def _aceita_desafiante(
    cache: NivelBacktestCache,
    nome_ch: str,
    fn_ch: ForecastFn,
    nome_ba: str,
    fn_ba: ForecastFn,
    err_ba: float,
    params: ParametrosPrevisaoV6,
) -> Tuple[bool, float | None]:
    err_ch, _, wins, n = cache.comparar(nome_ch, fn_ch, nome_ba, fn_ba)
    if err_ch is None or n < params.nivel_min_cortes_backtest:
        return False, err_ch
    margem = 1.0 - float(params.margem_nivel)
    if err_ch > err_ba * margem:
        return False, err_ch
    if wins < _corte_minimo_vitorias(n, params):
        return False, err_ch
    return True, err_ch


def selecionar_nivel_e_forma(
    treino_win: np.ndarray,
    serie_real: np.ndarray,
    forma_curva: np.ndarray,
    forma_nome: str,
    forma_fn: ForecastFn,
    candidatos_nivel: List[Tuple[str, ForecastFn]],
    ensemble_fn: Optional[ForecastFn],
    media_fn: ForecastFn,
    naive_fn: ForecastFn,
    melhor_wmape: float | None,
    params: ParametrosPrevisaoV6,
    cache: NivelBacktestCache | None = None,
) -> Tuple[str, np.ndarray]:
    bt = cache or NivelBacktestCache(serie_real, params, params.meses_min_nivel_total)
    if not bt.cortes:
        return forma_nome, forma_curva[:12]

    errs_na = bt.erros_por_corte("naive_sazonal", naive_fn)
    errs_me = bt.erros_por_corte("media_12m", media_fn)
    err_naive = float(np.mean(errs_na)) if errs_na else None
    err_media = float(np.mean(errs_me)) if errs_me else None
    if err_naive is None and err_media is None:
        return forma_nome, forma_curva[:12]

    if err_media is not None and err_naive is not None:
        if err_media < err_naive - 1e-12:
            baseline_nome, baseline_fn, err_ba = "media_12m", media_fn, err_media
        else:
            baseline_nome, baseline_fn, err_ba = "naive_sazonal", naive_fn, err_naive
    elif err_naive is not None:
        baseline_nome, baseline_fn, err_ba = "naive_sazonal", naive_fn, err_naive
    else:
        baseline_nome, baseline_fn, err_ba = "media_12m", media_fn, err_media  # type: ignore[assignment]

    nivel_nome = baseline_nome
    nivel_fn = baseline_fn
    melhor_err = err_ba

    desafiantes: List[Tuple[str, ForecastFn]] = []
    for nome, fn in candidatos_nivel:
        if nome in ("naive_sazonal", "media_12m"):
            continue
        desafiantes.append((nome, fn))
    if ensemble_fn is not None:
        desafiantes.append(("ensemble_top3", ensemble_fn))

    a = alpha_shrinkage(melhor_wmape)

    def shrink(s: np.ndarray, h: int) -> np.ndarray:
        return a * forma_fn(s, h) + (1.0 - a) * media_fn(s, h)

    desafiantes.append(("shrinkage_media", shrink))

    caros = frozenset({"ses", "holt", "theta", "ensemble_top3"})

    for nome_ch, fn_ch in desafiantes:
        if nome_ch in caros and not _prescreen_desafiante(bt, nome_ch, fn_ch, err_ba, params):
            continue
        ok, err_ch = _aceita_desafiante(bt, nome_ch, fn_ch, baseline_nome, baseline_fn, err_ba, params)
        if ok and err_ch is not None and (melhor_err is None or err_ch < melhor_err - 1e-12):
            melhor_err = err_ch
            nivel_nome = nome_ch
            nivel_fn = fn_ch

    prev_nivel = nivel_fn(treino_win, 12)
    total = float(np.sum(prev_nivel[:12]))
    curva = escalar_curva_para_total(forma_curva, total)
    modelo = f"nivel:{nivel_nome}+forma:{forma_nome}"
    return modelo, curva


def nomes_candidatos_nivel() -> frozenset[str]:
    """Modelos baratos para nível; SES/Holt/Theta ficam só na forma mensal."""
    return frozenset({"naive_sazonal", "media_12m"})
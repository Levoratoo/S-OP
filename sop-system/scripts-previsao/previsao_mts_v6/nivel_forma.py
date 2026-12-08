"""Seleção separada de NÍVEL (total 12M) e FORMA (curva mensal)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from .params import ParametrosPrevisaoV6
from .preparo import winsorizar_iqr

ForecastFn = Callable[[np.ndarray, int], np.ndarray]
NIVEIS_SERIE_CRUA = frozenset({"naive_sazonal", "media_12m"})


def escalar_curva_para_total(curva: np.ndarray, total: float) -> np.ndarray:
    s = float(np.sum(curva[:12]))
    if total <= 0:
        return np.zeros(12, dtype=float)
    if s <= 0:
        return np.full(12, total / 12.0)
    return np.asarray(curva[:12], dtype=float) * (total / s)


NIVEIS_TENDENCIA = frozenset({"theta", "holt"})


def _janela_cortes(max_corte: int, min_meses_hist: int, params: ParametrosPrevisaoV6) -> List[int]:
    if max_corte < min_meses_hist:
        return []
    n_max = max(params.nivel_min_cortes_backtest, params.nivel_max_cortes_backtest)
    inicio = max(min_meses_hist, max_corte - n_max + 1)
    return list(range(inicio, max_corte + 1))


def _cortes_mensais(
    n: int,
    min_meses_hist: int,
    params: ParametrosPrevisaoV6,
) -> tuple[List[int], int | None]:
    """Cortes de seleção em passo 1. Os últimos 12 meses ficam só para a confirmação."""
    origem_conf = n - 12 if n >= min_meses_hist + 24 else None
    if origem_conf is not None:
        cortes = _janela_cortes(n - 24, min_meses_hist, params)
        if len(cortes) >= params.nivel_min_cortes_backtest:
            return cortes, origem_conf
    max_corte = n - 12
    if max_corte < min_meses_hist:
        return [], None
    return _janela_cortes(max_corte, min_meses_hist, params), None


@dataclass
class NivelBacktestCache:
    serie_real: np.ndarray
    params: ParametrosPrevisaoV6
    min_meses_hist: int
    cortes: List[int] = field(init=False)
    origem_confirmacao: int | None = field(init=False)
    treinos: Dict[int, np.ndarray] = field(init=False)
    somas_real12: Dict[int, float] = field(init=False)
    _pred_soma: Dict[Tuple[str, int], float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.cortes, self.origem_confirmacao = _cortes_mensais(
            len(self.serie_real), self.min_meses_hist, self.params
        )
        self.treinos = {}
        self.somas_real12 = {}
        origens = list(self.cortes)
        if self.origem_confirmacao is not None and self.origem_confirmacao not in origens:
            origens.append(self.origem_confirmacao)
        for c in origens:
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
            serie = self.serie_real[:corte] if nome in NIVEIS_SERIE_CRUA else self.treinos[corte]
            # O ajuste do modelo, se já foi feito neste corte (seleção ou confirmação),
            # é reusado pelo cache do SKU dentro de fn.
            pred = fn(serie, 12)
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


def _margem_candidato(nome: str, params: ParametrosPrevisaoV6) -> float:
    if nome in NIVEIS_TENDENCIA:
        return float(params.margem_nivel_tendencia)
    return float(params.margem_nivel)


def confirma_holdout_interno(
    cache: NivelBacktestCache,
    nome_ch: str,
    fn_ch: ForecastFn,
    nome_ba: str,
    fn_ba: ForecastFn,
) -> bool:
    """O último ano do treino não entra nos cortes. O desafiante tem de vencê-lo."""
    c = cache.origem_confirmacao
    if c is None:
        return False
    sr = cache.somas_real12.get(c, 0.0)
    if sr <= 0:
        return False
    pr_ch = cache.soma_predito(nome_ch, fn_ch, c)
    pr_ba = cache.soma_predito(nome_ba, fn_ba, c)
    if pr_ch is None or pr_ba is None:
        return False
    return abs(pr_ch - sr) < abs(pr_ba - sr) - 1e-9


def lift_subprevisao_naive(serie: np.ndarray, params: ParametrosPrevisaoV6) -> float:
    """
    Alta limitada do total cru quando o naive subpreviu os dois últimos anos.
    Entra antes de fixar o total. Pico isolado (gap alto) não altera o nível.
    """
    n = len(serie)
    if n < 36:
        return 0.0
    gaps: List[float] = []
    for origin in (n - 12, n - 24):
        if origin < 12:
            return 0.0
        pred = float(np.sum(serie[origin - 12 : origin]))
        real = float(np.sum(serie[origin : origin + 12]))
        if real <= 0 or pred <= 0:
            return 0.0
        gaps.append((real - pred) / real)
    if any(g < params.vies_lift_min or g > params.vies_lift_max_gap for g in gaps):
        return 0.0
    return float(min(gaps[0], params.vies_lift_teto))


def _aceita_desafiante(
    cache: NivelBacktestCache,
    nome_ch: str,
    fn_ch: ForecastFn,
    nome_ba: str,
    fn_ba: ForecastFn,
    err_ba: float,
    params: ParametrosPrevisaoV6,
) -> Tuple[bool, float | None]:
    """Mesma decisão da média em todos os cortes, com parada quando já é impossível vencer."""
    margem = 1.0 - _margem_candidato(nome_ch, params)
    teto = err_ba * margem
    errs: List[float] = []
    wins = 0
    cortes_ok = [c for c in cache.cortes if cache.somas_real12.get(c, 0.0) > 0]
    n = len(cortes_ok)
    precisa = _corte_minimo_vitorias(n, params) if n else 1
    for i, c in enumerate(cortes_ok):
        sr = cache.somas_real12[c]
        pr_ch = cache.soma_predito(nome_ch, fn_ch, c)
        pr_ba = cache.soma_predito(nome_ba, fn_ba, c)
        if pr_ch is None or pr_ba is None:
            continue
        e_ch = abs(pr_ch - sr) / sr
        e_ba = abs(pr_ba - sr) / sr
        errs.append(e_ch)
        if e_ch < e_ba - 1e-12:
            wins += 1
        rest = n - (i + 1)
        if wins + rest < precisa:
            return False, float(np.mean(errs))
        if errs and (sum(errs) + 0.0 * rest) / n > teto + 1e-15:
            return False, float(np.mean(errs))
    if len(errs) < params.nivel_min_cortes_backtest:
        return False, float(np.mean(errs)) if errs else None
    err_ch = float(np.mean(errs))
    if err_ch > teto:
        return False, err_ch
    if wins < precisa:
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
    shrink_fn: Optional[ForecastFn] = None,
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

    base_shrink = shrink_fn or forma_fn

    def shrink(s: np.ndarray, h: int) -> np.ndarray:
        return a * base_shrink(s, h) + (1.0 - a) * media_fn(s, h)

    desafiantes.append(("shrinkage_media", shrink))

    for nome_ch, fn_ch in desafiantes:
        ok, err_ch = _aceita_desafiante(bt, nome_ch, fn_ch, baseline_nome, baseline_fn, err_ba, params)
        if not ok or err_ch is None:
            continue
        if not confirma_holdout_interno(bt, nome_ch, fn_ch, baseline_nome, baseline_fn):
            continue
        if melhor_err is None or err_ch < melhor_err - 1e-12:
            melhor_err = err_ch
            nivel_nome = nome_ch
            nivel_fn = fn_ch

    serie_nivel = bt.serie_real if nivel_nome in NIVEIS_SERIE_CRUA else treino_win
    prev_nivel = nivel_fn(serie_nivel, 12)
    total = float(np.sum(prev_nivel[:12]))
    if nivel_nome in NIVEIS_SERIE_CRUA:
        total *= 1.0 + lift_subprevisao_naive(bt.serie_real, params)
    curva = escalar_curva_para_total(forma_curva, total)
    modelo = f"nivel:{nivel_nome}+forma:{forma_nome}"
    return modelo, curva


def nomes_candidatos_nivel() -> frozenset[str]:
    return frozenset({"naive_sazonal", "media_12m", "ses", "holt", "theta"})
"""Modelos de previsão mensal (benchmarks + statsmodels + intermitentes)."""

from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from .modelo_ctx import ModelFitContext, cached_fit, cached_forecast, get_model_fit_context
from .params import ParametrosPrevisaoV6
from .preparo import PadraoDemanda

logger = logging.getLogger(__name__)

try:
    from statsmodels.tsa.holtwinters import ExponentialSmoothing
    from statsmodels.tsa.forecasting.theta import ThetaModel
    from statsmodels.tsa.statespace.sarimax import SARIMAX

    STATSMODELS_OK = True
except ImportError:
    STATSMODELS_OK = False

try:
    import lightgbm as lgb  # type: ignore

    LIGHTGBM_OK = True
except ImportError:
    LIGHTGBM_OK = False


ModeloFn = Callable[[np.ndarray, int], np.ndarray]


@dataclass
class ModeloInfo:
    nome: str
    fn: ModeloFn
    min_meses: int = 1
    nivel_plano: bool = True


def _garantir_finito(arr: np.ndarray, fill: float = 0.0) -> np.ndarray:
    out = np.array(arr, dtype=float)
    for i, v in enumerate(out):
        if not np.isfinite(v):
            out[i] = fill
        out[i] = max(0.0, float(out[i]))
    return out


def forecast_naive_sazonal(serie: np.ndarray, h: int) -> np.ndarray:
    if len(serie) == 0:
        return np.zeros(h)
    # Até 12 passos mantém a regra original. Além disso (saída deslocada com
    # passos internos), repete o mesmo mês do último ciclo de 12 meses, em vez
    # de cair na média dos últimos 12 meses.
    ultimo_idx = len(serie) - 1
    out = np.zeros(h, dtype=float)
    for j in range(h):
        ref = ultimo_idx - 12 + (j + 1)
        if j >= 12 and ref >= len(serie) and len(serie) >= 12:
            ref = len(serie) - 12 + (j % 12)
        if ref < 0 or ref >= len(serie):
            janela = serie[-min(12, len(serie)) :]
            out[j] = float(np.mean(janela)) if len(janela) else 0.0
        else:
            out[j] = float(serie[ref])
    return _garantir_finito(out)


def forecast_media_movel(serie: np.ndarray, h: int, janela: int) -> np.ndarray:
    if len(serie) == 0:
        return np.zeros(h)
    ult = float(np.mean(serie[-janela:])) if len(serie) >= 1 else 0.0
    return _garantir_finito(np.full(h, ult))


def forecast_media_12m_corridos(serie: np.ndarray, h: int) -> np.ndarray:
    janela = serie[-12:] if len(serie) >= 12 else serie
    nivel = float(np.mean(janela)) if len(janela) else 0.0
    return _garantir_finito(np.full(h, nivel))


def forecast_croston_classico(serie: np.ndarray, h: int, alpha: float = 0.1) -> np.ndarray:
    z_hat: float | None = None
    p_hat: float | None = None
    q = 0
    for v in serie:
        if v > 0:
            if z_hat is None:
                z_hat = float(v)
                p_hat = float(q + 1) if q > 0 else 1.0
            else:
                assert z_hat is not None and p_hat is not None
                z_hat = alpha * float(v) + (1 - alpha) * z_hat
                p_hat = alpha * float(q + 1) + (1 - alpha) * p_hat
            q = 0
        else:
            q += 1
    if z_hat is None or p_hat is None or p_hat <= 0:
        return np.zeros(h)
    nivel = z_hat / p_hat
    return _garantir_finito(np.full(h, nivel))


def forecast_sba(serie: np.ndarray, h: int, alpha: float = 0.1) -> np.ndarray:
    base = forecast_croston_classico(serie, 1, alpha)[0]
    return _garantir_finito(np.full(h, base * (1.0 - alpha / 2.0)))


def forecast_tsb(serie: np.ndarray, h: int, alpha: float = 0.1, beta: float = 0.1) -> np.ndarray:
    prob = 0.0
    demanda = 0.0
    for v in serie:
        ocorreu = 1.0 if v > 0 else 0.0
        prob = beta * ocorreu + (1 - beta) * prob
        if v > 0:
            demanda = alpha * float(v) + (1 - alpha) * demanda
        elif demanda == 0 and np.any(serie > 0):
            demanda = float(np.mean(serie[serie > 0]))
    nivel = prob * demanda
    return _garantir_finito(np.full(h, nivel))


def forecast_ses(serie: np.ndarray, h: int) -> np.ndarray:
    def produzir() -> np.ndarray:
        if not STATSMODELS_OK or len(serie) < 2:
            return forecast_media_12m_corridos(serie, h)
        try:
            model = ExponentialSmoothing(serie.astype(float), trend=None, seasonal=None)
            fit = cached_fit("ses", serie, model.fit)
            return _garantir_finito(fit.forecast(h))
        except Exception:
            return forecast_media_12m_corridos(serie, h)

    return cached_forecast("ses", serie, h, produzir)


def forecast_holt(serie: np.ndarray, h: int, damping: float = 0.98) -> np.ndarray:
    phi = min(max(float(damping), 0.8), 0.99)
    nome = f"holt|{phi:.8f}"

    def produzir() -> np.ndarray:
        if not STATSMODELS_OK or len(serie) < 3:
            return forecast_media_12m_corridos(serie, h)
        try:
            model = ExponentialSmoothing(
                serie.astype(float), trend="add", damped_trend=True, damping_trend=phi, seasonal=None
            )
            fit = cached_fit(nome, serie, lambda: model.fit(optimized=True))
            return _garantir_finito(fit.forecast(h))
        except Exception:
            return forecast_media_12m_corridos(serie, h)

    return cached_forecast(nome, serie, h, produzir)


def _hw_sazonal(serie: np.ndarray, h: int) -> np.ndarray:
    def produzir() -> np.ndarray:
        if not STATSMODELS_OK or len(serie) < 24:
            return forecast_media_12m_corridos(serie, h)
        try:
            model = ExponentialSmoothing(
                serie.astype(float), trend="add", seasonal="add", seasonal_periods=12
            )
            fit = cached_fit("holt_winters", serie, lambda: model.fit(optimized=True))
            return _garantir_finito(fit.forecast(h))
        except Exception:
            return forecast_holt(serie, h)

    return cached_forecast("holt_winters", serie, h, produzir)


def forecast_theta(serie: np.ndarray, h: int) -> np.ndarray:
    def produzir() -> np.ndarray:
        if not STATSMODELS_OK or len(serie) < 4:
            return forecast_media_12m_corridos(serie, h)
        try:
            mod = ThetaModel(serie.astype(float), period=12)
            res = cached_fit("theta", serie, mod.fit)
            return _garantir_finito(res.forecast(h))
        except Exception:
            return forecast_media_12m_corridos(serie, h)

    return cached_forecast("theta", serie, h, produzir)


Order3 = Tuple[int, int, int]
Seasonal4 = Tuple[int, int, int, int]

_SARIMA_GRID: List[Tuple[Order3, Seasonal4]] = [
    ((0, 1, 1), (0, 0, 0, 0)),
    ((0, 1, 1), (0, 1, 1, 12)),
]
_SARIMA_MAXITER = 12


def selecionar_ordem_sarima(
    serie: np.ndarray, params: ParametrosPrevisaoV6, ctx: Optional[ModelFitContext] = None
) -> Tuple[Optional[Order3], Optional[Seasonal4]]:
    if not STATSMODELS_OK or len(serie) < params.meses_min_sarima:
        return None, None
    c = ctx or get_model_fit_context()
    if c and c.sarima_tentado:
        return c.sarima_order, c.sarima_seasonal
    y = serie.astype(float)
    best_aic = float("inf")
    best: Tuple[Order3, Seasonal4] | None = None
    best_res = None
    t0 = time.time()
    for order, sorder in _SARIMA_GRID:
        if time.time() - t0 > params.timeout_fit_modelo_seg:
            break
        if c and c.tempo_esgotado():
            break
        try:
            mod = SARIMAX(
                y,
                order=order,
                seasonal_order=sorder,
                enforce_stationarity=False,
                enforce_invertibility=False,
            )
            res = mod.fit(disp=False, maxiter=_SARIMA_MAXITER)
            if res.aic < best_aic:
                best_aic = res.aic
                best = (order, sorder)
                best_res = res
        except Exception:
            continue
    if c:
        c.sarima_tentado = True
        if best:
            c.sarima_order, c.sarima_seasonal = best[0], best[1]
            c.sarima_fitted = best_res
            c.sarima_fit_bytes = y.tobytes()
    if best:
        return best[0], best[1]
    return None, None


def forecast_sarima_auto(
    serie: np.ndarray, h: int, params: Optional[ParametrosPrevisaoV6] = None
) -> np.ndarray:
    p = params or ParametrosPrevisaoV6()
    if not STATSMODELS_OK or len(serie) < p.meses_min_sarima:
        return forecast_media_12m_corridos(serie, h)
    ctx = get_model_fit_context()
    order, sorder = selecionar_ordem_sarima(serie, p, ctx)
    if order is None or sorder is None:
        return forecast_media_12m_corridos(serie, h)
    chave = serie.astype(float).tobytes()
    if (
        ctx is not None
        and ctx.sarima_fitted is not None
        and ctx.sarima_fit_bytes == chave
        and ctx.sarima_order == order
        and ctx.sarima_seasonal == sorder
    ):
        return _garantir_finito(np.asarray(ctx.sarima_fitted.forecast(h), dtype=float))
    try:
        mod = SARIMAX(
            serie.astype(float),
            order=order,
            seasonal_order=sorder,
            enforce_stationarity=False,
            enforce_invertibility=False,
        )
        res = mod.fit(disp=False, maxiter=_SARIMA_MAXITER)
        if ctx is not None:
            ctx.sarima_fitted = res
            ctx.sarima_fit_bytes = chave
        return _garantir_finito(res.forecast(h))
    except Exception:
        return forecast_media_12m_corridos(serie, h)


def lista_modelos(params: ParametrosPrevisaoV6) -> List[ModeloInfo]:
    damp = params.holt_damping

    def holt_d(s: np.ndarray, h: int) -> np.ndarray:
        return forecast_holt(s, h, damp)

    def sarima_p(s: np.ndarray, h: int) -> np.ndarray:
        return forecast_sarima_auto(s, h, params)

    return [
        ModeloInfo("naive_sazonal", forecast_naive_sazonal, 1, nivel_plano=False),
        ModeloInfo("mm3", lambda s, h: forecast_media_movel(s, h, 3), 3),
        ModeloInfo("mm6", lambda s, h: forecast_media_movel(s, h, 6), 6),
        ModeloInfo("media_12m", forecast_media_12m_corridos, 1),
        ModeloInfo("ses", forecast_ses, 2),
        ModeloInfo("holt", holt_d, 3),
        ModeloInfo("croston", forecast_croston_classico, 1),
        ModeloInfo("sba", forecast_sba, 1),
        ModeloInfo("tsb", forecast_tsb, 1),
        ModeloInfo("theta", forecast_theta, 4, nivel_plano=False),
        ModeloInfo("holt_winters", _hw_sazonal, params.meses_min_ets_sarima, nivel_plano=False),
        ModeloInfo("sarima", sarima_p, params.meses_min_sarima, nivel_plano=False),
    ]


def prever_por_modelo(serie: np.ndarray, modelo: ModeloInfo, h: int) -> np.ndarray:
    if len(serie) < modelo.min_meses:
        return forecast_naive_sazonal(serie, h)
    try:
        return _garantir_finito(modelo.fn(serie, h))
    except Exception as exc:
        logger.warning("Modelo %s falhou: %s", modelo.nome, exc)
        return forecast_media_12m_corridos(serie, h)


def escala_12m_vs_nivel(serie: np.ndarray, prev: np.ndarray) -> float:
    janela = serie[-12:] if len(serie) >= 12 else serie
    nivel = float(np.mean(janela)) if len(janela) else 0.0
    denom = nivel * 12.0
    if denom <= 0:
        return 0.0 if float(np.sum(prev[:12])) <= 0 else math.inf
    return float(np.sum(prev[:12])) / denom


def modelos_para_padrao(padrao: PadraoDemanda, todos: List[ModeloInfo]) -> List[ModeloInfo]:
    base = {"naive_sazonal", "mm3", "mm6", "media_12m", "ses", "holt", "theta", "holt_winters", "sarima"}
    inter = {"croston", "sba", "tsb"}
    if padrao == PadraoDemanda.INTERMITENTE:
        nomes = base | inter - {"holt_winters", "sarima", "holt"}
        return [m for m in todos if m.nome in nomes]
    if padrao == PadraoDemanda.IRREGULAR:
        nomes = base | inter
        return [m for m in todos if m.nome in nomes]
    if padrao == PadraoDemanda.ERRATICO:
        return [m for m in todos if m.nome in base | inter | {"sarima"}]
    return [m for m in todos if m.nome in base | {"theta", "holt_winters", "sarima"}]


MODELOS_TENDENCIA = frozenset({"holt", "holt_winters", "theta"})
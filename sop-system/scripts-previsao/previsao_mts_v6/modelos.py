"""Modelos de previsão mensal (benchmarks + statsmodels + intermitentes)."""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Sequence

import numpy as np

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


def _garantir_finito(arr: np.ndarray, fill: float = 0.0) -> np.ndarray:
    out = np.array(arr, dtype=float)
    for i, v in enumerate(out):
        if not np.isfinite(v):
            out[i] = fill
        out[i] = max(0.0, float(out[i]))
    return out


def forecast_naive_sazonal(serie: np.ndarray, h: int) -> np.ndarray:
    """Repete o mesmo mês civil do último ano completo disponível na série."""
    if len(serie) == 0:
        return np.zeros(h)
    ultimo_idx = len(serie) - 1
    out = np.zeros(h, dtype=float)
    for j in range(h):
        ref = ultimo_idx - 12 + (j + 1)
        if ref < 0 or ref >= len(serie):
            # Fallback: média 12M corridos incluindo zeros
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
    """Média dos últimos 12 meses corridos (inclui zeros), não só meses com venda."""
    janela = serie[-12:] if len(serie) >= 12 else serie
    nivel = float(np.mean(janela)) if len(janela) else 0.0
    return _garantir_finito(np.full(h, nivel))


def forecast_croston(serie: np.ndarray, h: int, alpha: float = 0.1) -> np.ndarray:
    positivos = serie[serie > 0]
    if len(positivos) == 0:
        return np.zeros(h)
    demanda = float(np.mean(positivos))
    intervalo = len(serie) / len(positivos)
    nivel = demanda / max(intervalo, 1.0)
    for v in serie:
        if v > 0:
            demanda = alpha * v + (1 - alpha) * demanda
            nivel = alpha * (v / max(intervalo, 1)) + (1 - alpha) * nivel
    return _garantir_finito(np.full(h, nivel))


def forecast_sba(serie: np.ndarray, h: int, alpha: float = 0.1) -> np.ndarray:
    base = forecast_croston(serie, 1, alpha)[0]
    fator = 1.0 - alpha / 2.0
    return _garantir_finito(np.full(h, base * fator))


def forecast_tsb(serie: np.ndarray, h: int, alpha: float = 0.1, beta: float = 0.1) -> np.ndarray:
    prob = 0.0
    demanda = 0.0
    for v in serie:
        ocorreu = 1.0 if v > 0 else 0.0
        prob = beta * ocorreu + (1 - beta) * prob
        if v > 0:
            demanda = alpha * v + (1 - alpha) * demanda
        elif demanda == 0 and np.any(serie > 0):
            demanda = float(np.mean(serie[serie > 0]))
    nivel = prob * demanda
    return _garantir_finito(np.full(h, nivel))


def _hw_mul(serie: np.ndarray, h: int, seasonal: bool) -> np.ndarray:
    if not STATSMODELS_OK or len(serie) < 6:
        return forecast_media_12m_corridos(serie, h)
    y = serie.astype(float)
    if seasonal and len(y) >= 24:
        try:
            model = ExponentialSmoothing(
                y, trend="add", seasonal="add", seasonal_periods=12, initialization_method="estimated"
            )
            fit = model.fit(optimized=True, use_brute=False)
            return _garantir_finito(fit.forecast(h))
        except Exception:
            pass
    try:
        model = ExponentialSmoothing(y, trend="add", seasonal=None, initialization_method="estimated")
        fit = model.fit(optimized=True)
        return _garantir_finito(fit.forecast(h))
    except Exception:
        return forecast_media_12m_corridos(serie, h)


def forecast_theta(serie: np.ndarray, h: int) -> np.ndarray:
    if not STATSMODELS_OK or len(serie) < 4:
        return forecast_media_12m_corridos(serie, h)
    try:
        mod = ThetaModel(serie.astype(float), period=12)
        res = mod.fit()
        return _garantir_finito(res.forecast(h))
    except Exception:
        return forecast_media_12m_corridos(serie, h)


def forecast_sarima_auto(serie: np.ndarray, h: int) -> np.ndarray:
    if not STATSMODELS_OK or len(serie) < 24:
        return forecast_media_12m_corridos(serie, h)
    try:
        mod = SARIMAX(
            serie.astype(float),
            order=(1, 1, 1),
            seasonal_order=(1, 0, 1, 12),
            enforce_stationarity=False,
            enforce_invertibility=False,
        )
        res = mod.fit(disp=False)
        return _garantir_finito(res.forecast(h))
    except Exception:
        return forecast_media_12m_corridos(serie, h)


def forecast_lightgbm_global(
    series_map: Dict[str, np.ndarray], sku: str, h: int, params: ParametrosPrevisaoV6
) -> np.ndarray:
    """Opcional — só chamado se params.usar_lightgbm e lib instalada."""
    if not params.usar_lightgbm or not LIGHTGBM_OK:
        return forecast_media_12m_corridos(series_map[sku], h)
    # Implementação mínima global: fallback para benchmark (extensível)
    return forecast_media_12m_corridos(series_map[sku], h)


def lista_modelos(params: ParametrosPrevisaoV6) -> List[ModeloInfo]:
    modelos: List[ModeloInfo] = [
        ModeloInfo("naive_sazonal", forecast_naive_sazonal, 1),
        ModeloInfo("mm3", lambda s, h: forecast_media_movel(s, h, 3), 3),
        ModeloInfo("mm6", lambda s, h: forecast_media_movel(s, h, 6), 6),
        ModeloInfo("media_12m", forecast_media_12m_corridos, 1),
        ModeloInfo("croston", forecast_croston, 1),
        ModeloInfo("sba", forecast_sba, 1),
        ModeloInfo("tsb", forecast_tsb, 1),
        ModeloInfo("theta", forecast_theta, 4),
        ModeloInfo("holt_winters", lambda s, h: _hw_mul(s, h, True), params.meses_min_ets_sarima),
        ModeloInfo("sarima", forecast_sarima_auto, params.meses_min_ets_sarima),
    ]
    return modelos


def prever_por_modelo(serie: np.ndarray, modelo: ModeloInfo, h: int) -> np.ndarray:
    if len(serie) < modelo.min_meses:
        return forecast_naive_sazonal(serie, h)
    try:
        return _garantir_finito(modelo.fn(serie, h))
    except Exception as exc:
        logger.warning("Modelo %s falhou: %s", modelo.nome, exc)
        return forecast_media_12m_corridos(serie, h)


def escala_12m_vs_nivel(serie: np.ndarray, prev: np.ndarray) -> float:
    """Razão total 12M previsto / (média mensal × 12) para teste de escala."""
    janela = serie[-12:] if len(serie) >= 12 else serie
    nivel = float(np.mean(janela)) if len(janela) else 0.0
    denom = nivel * 12.0
    if denom <= 0:
        return 0.0 if float(np.sum(prev[:12])) <= 0 else math.inf
    return float(np.sum(prev[:12])) / denom


def modelos_para_padrao(padrao: PadraoDemanda, todos: List[ModeloInfo]) -> List[ModeloInfo]:
    if padrao == PadraoDemanda.INTERMITENTE:
        nomes = {"naive_sazonal", "mm3", "mm6", "media_12m", "croston", "sba", "tsb"}
        return [m for m in todos if m.nome in nomes]
    return todos
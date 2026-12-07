"""Ajustes pós-modelo: previsão oficial, viés, itens novos, confiança."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np

from .metricas import vies, wmape
from .params import ParametrosPrevisaoV6
from .preparo import CicloVida, SerieSkuPreparada


@dataclass
class AjusteOficial:
    wmape_12m: float | None
    wmape_24m: float | None
    vies_12m: float | None
    fva: float | None
    correcao_pct_aplicada: float


def previsao_novos(
    prep: SerieSkuPreparada,
    fatores_marca: Mapping[int, float] | None,
    horizonte: int,
) -> Tuple[np.ndarray, List[str]]:
    """
    Itens novos: média dos meses ativos × sazonalidade da marca (sem % de crescimento).
    Ponto de extensão futuro: previsão contratual (coluna opcional, não implementada).
    """
    flags = ["REVISAR_CONSENSO", "ITEM_NOVO"]
    ativos = prep.valores[prep.valores > 0]
    nivel = float(np.mean(ativos)) if len(ativos) else 0.0
    out = np.zeros(horizonte, dtype=float)
    if fatores_marca:
        for h in range(horizonte):
            mes_idx = (len(prep.meses_rotulo) + h) % 12
            mes_cal = mes_idx + 1
            fator = fatores_marca.get(mes_cal, 1.0 / 12.0)
            out[h] = nivel * 12.0 * fator
    else:
        out[:] = nivel
    return out, flags


def acuracia_oficial(
    prep: SerieSkuPreparada,
    oficial_por_mes: Mapping[str, float],
    params: ParametrosPrevisaoV6,
) -> Tuple[float | None, float | None, float | None]:
    """Compara previsto oficial (lag configurável) vs realizado nos últimos 12/24 meses."""
    rotulos = prep.meses_rotulo
    if len(rotulos) < 12:
        return None, None, None

    def janela(n: int) -> Tuple[List[float], List[float]]:
        reals: List[float] = []
        preds: List[float] = []
        for i in range(len(rotulos) - n, len(rotulos)):
            rot = rotulos[i]
            lag_idx = i - params.lag_previsao_oficial
            if lag_idx < 0:
                continue
            rot_lag = rotulos[lag_idx]
            p = oficial_por_mes.get(rot_lag, oficial_por_mes.get(rot, 0.0))
            reals.append(float(prep.valores[i]))
            preds.append(float(p))
        return reals, preds

    r12, p12 = janela(12)
    r24, p24 = janela(min(24, len(rotulos)))
    w12 = wmape(r12, p12) if r12 else None
    w24 = wmape(r24, p24) if r24 else None
    v12 = vies(p12, r12) if r12 else None
    return w12, w24, v12


def correcao_vies_consistente(
    erros_mensais: Sequence[float],
    params: ParametrosPrevisaoV6,
) -> float:
    """Só corrige se ≥ N dos últimos 6 meses têm o mesmo sinal, limitado a ±limite%."""
    if len(erros_mensais) < params.janela_vies_meses:
        return 0.0
    ult = list(erros_mensais[-params.janela_vies_meses :])
    pos = sum(1 for e in ult if e > 0)
    neg = sum(1 for e in ult if e < 0)
    if pos >= params.meses_consistencia_vies:
        pct = min(params.limite_correcao_vies_pct, pos / len(ult) * params.limite_correcao_vies_pct)
        return -pct / 100.0
    if neg >= params.meses_consistencia_vies:
        pct = min(params.limite_correcao_vies_pct, neg / len(ult) * params.limite_correcao_vies_pct)
        return pct / 100.0
    return 0.0


def confianca_de_wmape(wmape_bt: float | None, params: ParametrosPrevisaoV6) -> str:
    if wmape_bt is None:
        return "BAIXA"
    if wmape_bt <= params.wmape_confianca_alta:
        return "ALTA"
    if wmape_bt <= params.wmape_confianca_media:
        return "MEDIA"
    return "BAIXA"


def faixas_p10_p90(previsao: np.ndarray, confianca: str) -> Tuple[np.ndarray, np.ndarray]:
    fatores = {"ALTA": 0.1, "MEDIA": 0.2, "BAIXA": 0.35}
    f = fatores.get(confianca, 0.35)
    p10 = np.maximum(0.0, previsao * (1.0 - f))
    p90 = previsao * (1.0 + f)
    return p10, p90


def tratar_inativo(horizonte: int) -> np.ndarray:
    return np.zeros(horizonte, dtype=float)


def aplicar_correcao_vies_vetor(prev: np.ndarray, pct: float) -> np.ndarray:
    if pct == 0:
        return prev
    return np.maximum(0.0, prev * (1.0 + pct))
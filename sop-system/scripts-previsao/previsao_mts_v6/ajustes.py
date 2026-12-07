"""Ajustes: previsão oficial, viés do modelo, itens novos, confiança."""

from __future__ import annotations

from typing import List, Mapping, Sequence, Tuple

import numpy as np

from .metricas import vies, wmape
from .params import ParametrosPrevisaoV6
from .preparo import SerieSkuPreparada
from .sazonalidade import distribuir_total_com_indices, nivel_mensal_medio


def previsao_novos(
    prep: SerieSkuPreparada,
    indices: np.ndarray,
    mes_inicio_calendario: int,
    horizonte: int,
    analogo_nivel_mensal: float | None = None,
) -> Tuple[np.ndarray, List[str]]:
    """
    Nível mensal = média desde a 1ª venda (com zeros), distribuído pela sazonalidade da marca.
    Sem anualização (%); total 12M ≈ nível × 12 se índices média=1.
    """
    flags = ["REVISAR_CONSENSO", "ITEM_NOVO"]
    nivel = analogo_nivel_mensal if analogo_nivel_mensal is not None else nivel_mensal_medio(prep.valores_originais)
    total = max(0.0, nivel * horizonte)
    out = distribuir_total_com_indices(total, indices, mes_inicio_calendario, horizonte)
    return out, flags


def acuracia_oficial(
    prep: SerieSkuPreparada,
    oficial_por_mes: Mapping[str, float],
    params: ParametrosPrevisaoV6,
) -> Tuple[float | None, float | None, float | None, bool]:
    """
    Previsto oficial (versão final do mês; lag parametrizável, padrão 0).
    Meses sem oficial são omitidos (não contam como zero). SKU sem par → sem_oficial=True.
    """
    rotulos = prep.meses_rotulo
    if len(rotulos) < 1:
        return None, None, None, True

    def janela(n: int) -> Tuple[List[float], List[float]]:
        reals: List[float] = []
        preds: List[float] = []
        for i in range(max(0, len(rotulos) - n), len(rotulos)):
            rot = rotulos[i]
            src_i = i - params.lag_previsao_oficial
            if src_i < 0:
                continue
            rot_p = rotulos[src_i]
            if rot_p not in oficial_por_mes and rot not in oficial_por_mes:
                continue
            p_raw = oficial_por_mes.get(rot_p)
            if p_raw is None:
                p_raw = oficial_por_mes.get(rot)
            if p_raw is None:
                continue
            reals.append(float(prep.valores_originais[i]))
            preds.append(float(p_raw))
        return reals, preds

    r12, p12 = janela(12)
    r24, p24 = janela(min(24, len(rotulos)))
    if not r12:
        return None, None, None, True
    w12 = wmape(r12, p12)
    w24 = wmape(r24, p24) if r24 else None
    v12 = vies(p12, r12)
    return w12, w24, v12, False


def correcao_vies_modelo_backtest(
    erros_mensais: Sequence[float],
    vies_medido: float | None,
    params: ParametrosPrevisaoV6,
) -> float:
    """
    Correção do viés do modelo escolhido (medido no backtest), não da previsão oficial.
    Aplica somente se o mesmo sinal aparece em ≥ N dos últimos 6 erros, limitada a ±limite%.
    """
    if vies_medido is None or vies_medido == 0:
        return 0.0
    ult = list(erros_mensais[-params.janela_vies_meses :])
    if len(ult) < params.meses_consistencia_vies:
        return 0.0
    pos = sum(1 for e in ult if e > 0)
    neg = sum(1 for e in ult if e < 0)
    lim = params.limite_correcao_vies_pct / 100.0
    if vies_medido > 0 and pos >= params.meses_consistencia_vies:
        return -min(lim, abs(vies_medido))
    if vies_medido < 0 and neg >= params.meses_consistencia_vies:
        return min(lim, abs(vies_medido))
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


def aplicar_correcao_vies_vetor(prev: np.ndarray, frac: float) -> np.ndarray:
    if frac == 0:
        return prev
    return np.maximum(0.0, prev * (1.0 + frac))
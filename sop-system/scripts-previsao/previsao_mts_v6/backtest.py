"""Backtest rolling origin e seleção de modelo."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np

from .metricas import vies, wmape
from .modelos import ModeloInfo, modelos_para_padrao, prever_por_modelo
from .params import ParametrosPrevisaoV6
from .preparo import PadraoDemanda, SerieSkuPreparada


@dataclass
class ResultadoModeloSku:
    nome: str
    wmape: float | None
    vies: float | None
    descartado: bool = False
    motivo_descarte: str = ""
    previsao_12m: np.ndarray = field(default_factory=lambda: np.zeros(12))


@dataclass
class SelecaoSku:
    modelo: str
    previsao: np.ndarray
    wmape: float | None
    vies: float | None
    sem_base_teste: bool
    diagnostico: List[ResultadoModeloSku]
    ensemble_pesos: Dict[str, float] = field(default_factory=dict)


def janela_backtest_meses(serie_len: int, params: ParametrosPrevisaoV6) -> int:
    if serie_len < 12:
        return max(3, min(params.backtest_meses_min, serie_len - 1))
    return min(params.backtest_meses_max, max(params.backtest_meses_min, serie_len // 4))


def rolling_backtest(
    serie: np.ndarray,
    modelo: ModeloInfo,
    params: ParametrosPrevisaoV6,
) -> Tuple[float | None, float | None]:
    n_test = janela_backtest_meses(len(serie), params)
    if n_test < 3:
        return None, None

    reals: List[float] = []
    preds: List[float] = []
    for h in params.horizontes_backtest:
        for t in range(n_test, 2, -max(1, n_test // 4)):
            corte = len(serie) - t
            if corte < modelo.min_meses:
                continue
            treino = serie[:corte]
            alvo_idx = corte + h - 1
            if alvo_idx >= len(serie):
                continue
            prev = prever_por_modelo(treino, modelo, h)
            reals.append(float(serie[alvo_idx]))
            preds.append(float(prev[h - 1]))

    if not reals:
        return None, None
    return wmape(reals, preds), vies(preds, reals)


def selecionar_modelo_sku(
    prep: SerieSkuPreparada,
    modelos: List[ModeloInfo],
    params: ParametrosPrevisaoV6,
    hist_12m: float,
    filtrar_trava_modelo,
) -> SelecaoSku:
    """filtrar_trava_modelo(serie, hist12, vetor_prev) -> (ok, motivo)."""
    candidatos = modelos_para_padrao(prep.padrao_sb, modelos)
    diag: List[ResultadoModeloSku] = []
    ranking: List[Tuple[str, float, np.ndarray]] = []

    naive_info = next((m for m in candidatos if m.nome == "naive_sazonal"), candidatos[0])
    wmape_naive, _ = rolling_backtest(prep.valores, naive_info, params)

    for m in candidatos:
        prev12 = prever_por_modelo(prep.valores, m, 12)
        ok, motivo = filtrar_trava_modelo(prep.valores, hist_12m, prev12)
        w_bt, v_bt = rolling_backtest(prep.valores, m, params)
        diag.append(
            ResultadoModeloSku(
                nome=m.nome,
                wmape=w_bt,
                vies=v_bt,
                descartado=not ok,
                motivo_descarte=motivo,
                previsao_12m=prev12,
            )
        )
        if not ok or w_bt is None:
            continue
        ranking.append((m.nome, w_bt, prev12))

    sem_base = wmape_naive is None and len(ranking) == 0

    if sem_base:
        prev = prever_por_modelo(prep.valores, naive_info, 12)
        return SelecaoSku(
            modelo="naive_sazonal",
            previsao=prev,
            wmape=None,
            vies=None,
            sem_base_teste=True,
            diagnostico=diag,
        )

    if not ranking:
        prev = prever_por_modelo(prep.valores, naive_info, 12)
        return SelecaoSku(
            modelo=naive_info.nome,
            previsao=prev,
            wmape=None,
            vies=None,
            sem_base_teste=True,
            diagnostico=diag,
        )

    ranking.sort(key=lambda x: x[1])
    melhor_nome, melhor_wmape, melhor_prev = ranking[0]
    bench = wmape_naive if wmape_naive is not None else float("inf")

    if melhor_wmape <= bench:
        escolhido = (melhor_nome, melhor_wmape, melhor_prev)
    else:
        prev_n = prever_por_modelo(prep.valores, naive_info, 12)
        escolhido = (naive_info.nome, bench, prev_n)

    # Ensemble top-3 por 1/WMAPE
    top3 = ranking[:3]
    if len(top3) >= 2:
        pesos_raw = [1.0 / max(x[1], 1e-6) for x in top3]
        soma_p = sum(pesos_raw)
        pesos = {top3[i][0]: pesos_raw[i] / soma_p for i in range(len(top3))}
        blend = np.zeros(12)
        for nome, _, vet in top3:
            blend += pesos[nome] * vet
        if escolhido[1] <= bench * 0.98:
            final_prev = blend
            final_nome = "ensemble_top3"
        else:
            final_prev = escolhido[2]
            final_nome = escolhido[0]
            pesos = {}
    else:
        final_prev = escolhido[2]
        final_nome = escolhido[0]
        pesos = {}

    v_sel = next((d.vies for d in diag if d.nome == final_nome), None)
    w_sel = next((d.wmape for d in diag if d.nome == final_nome), escolhido[1])

    return SelecaoSku(
        modelo=final_nome,
        previsao=final_prev,
        wmape=w_sel,
        vies=v_sel,
        sem_base_teste=False,
        diagnostico=diag,
        ensemble_pesos=pesos,
    )
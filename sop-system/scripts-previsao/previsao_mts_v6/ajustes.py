"""Ajustes: previsão oficial, viés do modelo, itens novos, confiança."""

from __future__ import annotations

from typing import List, Mapping, Sequence, Tuple

import numpy as np

from .metricas import vies, wmape
from .params import ParametrosPrevisaoV6
from .mes_calendario import parse_mes_alvo_to_iso
from .preparo import SerieSkuPreparada, idade_meses_desde_primeira_venda
from .sazonalidade import distribuir_total_com_indices


def nivel_mensal_novo_ponderado(serie: np.ndarray, params: ParametrosPrevisaoV6) -> float:
    """Média desde 1ª venda com peso maior nos meses com venda recentes."""
    if len(serie) == 0:
        return 0.0
    media_geral = float(np.mean(serie))
    recentes: list[float] = []
    for i in range(len(serie) - 1, -1, -1):
        if serie[i] > 0:
            recentes.append(float(serie[i]))
        if len(recentes) >= 3:
            break
    media_recente = float(np.mean(recentes)) if recentes else media_geral
    w = float(params.peso_nivel_recente_novo)
    w = min(max(w, 0.0), 1.0)
    return w * media_recente + (1.0 - w) * media_geral


MOTIVO_TETO_ITEM_NOVO = "teto item novo 1,5× realizado parcial"


def _cap_total_novo_curto(
    prep: SerieSkuPreparada,
    total: float,
    realizado: float,
    params: ParametrosPrevisaoV6,
) -> tuple[float, bool]:
    """Com pouco histórico, teto conservador vs realizado parcial (ex.: holdout)."""
    idade = idade_meses_desde_primeira_venda(prep.valores_originais)
    if idade >= params.meses_liberar_cap_novo or realizado <= 0:
        return total, False
    teto = realizado * float(params.ratio_max_total_novo_vs_realizado)
    if total > teto + 1e-9:
        return teto, True
    return total, False


def total_12m_item_novo(
    prep: SerieSkuPreparada,
    nivel_mensal: float,
    horizonte: int,
    params: ParametrosPrevisaoV6,
    motivo_out: List[str] | None = None,
) -> float:
    """
    Total 12M para SKU novo conforme `regra_item_novo`:
    - nivel_recente: nível × horizonte (sazonalidade depois);
    - repete_realizado: soma realizada desde 1ª venda até o último mês fechado;
    - rampa: nível × horizonte × min(1, idade/ meses_rampa_novo).
    Com repete_realizado, após `meses_min_nivel_novo` meses **com venda** usa nivel_recente.
    """
    regra = (params.regra_item_novo or "repete_realizado").strip().lower()
    orig = prep.valores_originais
    realizado = float(np.sum(orig))
    meses_cv = int(prep.meses_com_venda)

    if regra == "repete_realizado":
        if meses_cv < params.meses_min_nivel_novo:
            return max(0.0, realizado)
        total = max(0.0, nivel_mensal * horizonte)
        return _aplicar_cap_novo(prep, total, realizado, params, motivo_out)

    if regra == "rampa":
        idade = idade_meses_desde_primeira_venda(orig)
        fator = min(1.0, idade / max(1, params.meses_rampa_novo))
        total = max(0.0, nivel_mensal * horizonte * fator)
        return _aplicar_cap_novo(prep, total, realizado, params, motivo_out)

    total = max(0.0, nivel_mensal * horizonte)
    return _aplicar_cap_novo(prep, total, realizado, params, motivo_out)


def _aplicar_cap_novo(
    prep: SerieSkuPreparada,
    total: float,
    realizado: float,
    params: ParametrosPrevisaoV6,
    motivo_out: List[str] | None,
) -> float:
    valor, aplicou = _cap_total_novo_curto(prep, total, realizado, params)
    if aplicou and motivo_out is not None:
        motivo_out.append(MOTIVO_TETO_ITEM_NOVO)
    return valor


def previsao_novos(
    prep: SerieSkuPreparada,
    indices: np.ndarray,
    mes_inicio_calendario: int,
    horizonte: int,
    analogo_nivel_mensal: float | None = None,
    params: ParametrosPrevisaoV6 | None = None,
) -> Tuple[np.ndarray, List[str], str]:
    """Distribui o total 12M pela sazonalidade da marca (índices)."""
    flags = ["REVISAR_CONSENSO", "ITEM_NOVO"]
    p = params or ParametrosPrevisaoV6()
    nivel = analogo_nivel_mensal
    if nivel is None:
        nivel = nivel_mensal_novo_ponderado(prep.valores_originais, p)
    motivos: List[str] = []
    total = total_12m_item_novo(prep, nivel, horizonte, p, motivo_out=motivos)
    if motivos:
        flags.append("TETO_ITEM_NOVO")
    out = distribuir_total_com_indices(total, indices, mes_inicio_calendario, horizonte)
    return out, flags, (motivos[0] if motivos else "")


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
            candidatos_chave = [rot_p, rot]
            iso_p = parse_mes_alvo_to_iso(rot_p)
            iso_r = parse_mes_alvo_to_iso(rot)
            if iso_p:
                candidatos_chave.append(iso_p)
            if iso_r:
                candidatos_chave.append(iso_r)
            p_raw = None
            for ch in candidatos_chave:
                if ch in oficial_por_mes:
                    p_raw = oficial_por_mes[ch]
                    break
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


def aplicar_correcao_vies_vetor(prev: np.ndarray, frac: float) -> np.ndarray:
    if frac == 0:
        return prev
    return np.maximum(0.0, prev * (1.0 + frac))


def tratar_inativo(horizonte: int) -> np.ndarray:
    return np.zeros(horizonte, dtype=float)
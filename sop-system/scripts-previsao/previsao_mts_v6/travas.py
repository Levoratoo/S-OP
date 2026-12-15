"""Travas de sanidade — última etapa do pipeline."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .ajustes import nivel_mensal_novo_ponderado, total_12m_item_novo
from .params import ParametrosPrevisaoV6
from .preparo import CicloVida, SerieSkuPreparada, idade_meses_desde_primeira_venda


@dataclass
class ResultadoTrava:
    previsao: np.ndarray
    flags: list[str]
    valor_original: np.ndarray | None
    motivo: str


def hist_12m_real(serie_real: np.ndarray) -> float:
    if len(serie_real) == 0:
        return 0.0
    return float(np.sum(serie_real[-12:]))


def trava_saida_modelo(
    serie_treino: np.ndarray,
    hist12: float,
    prev: np.ndarray,
    params: ParametrosPrevisaoV6,
    *,
    serie_real: np.ndarray | None = None,
) -> tuple[bool, str]:
    ref_serie = serie_real if serie_real is not None else serie_treino
    referencia = hist12 if hist12 > 0 else hist_12m_real(ref_serie)
    if referencia <= 0:
        total_p = float(np.sum(prev[:12]))
        if total_p > 1e6:
            return False, "total_previsto_absurdo_sem_hist"
        return True, ""
    total_p = float(np.sum(prev[:12]))
    ratio = total_p / referencia
    if ratio > params.ratio_modelo_max:
        return False, f"ratio_modelo_alto_{ratio:.2f}"
    if ratio < params.ratio_modelo_min:
        return False, f"ratio_modelo_baixo_{ratio:.2f}"
    if not np.all(np.isfinite(prev)):
        return False, "nao_finito"
    return True, ""


def _limitar_trava_bruto(
    out: np.ndarray,
    flags: list[str],
    original: np.ndarray,
    total: float,
    bruto: float,
    params: ParametrosPrevisaoV6,
    motivo_prefix: str,
) -> tuple[np.ndarray, list[str], str]:
    if bruto <= 0 or total <= 0:
        return out, flags, ""
    ratio_b = total / bruto
    if ratio_b <= params.ratio_total_max + 1e-9:
        return out, flags, ""
    if params.trava_item_curto != "limitar":
        return out, flags, ""
    alvo = bruto * params.ratio_total_max
    fator = alvo / total
    flags = list(flags)
    if "LIMITADO" not in flags:
        flags.append("LIMITADO")
    out = out * fator
    return out, flags, f"{motivo_prefix}_bruto_{ratio_b:.3f}"


def aplicar_travas_pos_selecao(
    prev: np.ndarray,
    hist12_real: float,
    params: ParametrosPrevisaoV6,
    *,
    prep: SerieSkuPreparada | None = None,
) -> ResultadoTrava:
    flags: list[str] = []
    out = np.array(prev[:12], dtype=float)
    out = np.where(np.isfinite(out), out, 0.0)
    out = np.maximum(out, 0.0)
    original = out.copy()

    if hist12_real <= 0:
        if float(np.sum(out)) > 0:
            flags.append("SEM_HIST_12M")
        return ResultadoTrava(previsao=out, flags=flags, valor_original=None, motivo="")

    total = float(np.sum(out))
    ratio = total / hist12_real
    if ratio < params.ratio_total_min:
        flags.append("LIMITADO")
        alvo = hist12_real * params.ratio_total_min
        fator = alvo / total if total > 0 else 0.0
        out = out * fator if total > 0 else np.full(12, alvo / 12.0)
        return ResultadoTrava(
            previsao=out,
            flags=flags,
            valor_original=original,
            motivo=f"total_12m_ratio_{ratio:.3f}",
        )
    if ratio > params.ratio_total_max:
        flags.append("LIMITADO")
        alvo = hist12_real * params.ratio_total_max
        fator = alvo / total
        out = out * fator
        total = float(np.sum(out))
        motivo = f"total_12m_ratio_{ratio:.3f}"
        if prep is not None:
            orig = prep.valores_originais
            idade = idade_meses_desde_primeira_venda(orig)
            bruto = float(np.sum(orig))
            if idade < 12 and bruto > 0:
                out, flags, mot_b = _limitar_trava_bruto(
                    out, flags, original, total, bruto, params, "trava_item_curto"
                )
                if mot_b:
                    motivo = mot_b
        return ResultadoTrava(
            previsao=out,
            flags=flags,
            valor_original=original,
            motivo=motivo,
        )

    if prep is not None:
        orig = prep.valores_originais
        idade = idade_meses_desde_primeira_venda(orig)
        bruto = float(np.sum(orig))
        if idade < 12 and bruto > 0:
            out2, flags2, motivo_b = _limitar_trava_bruto(
                out, flags, original, total, bruto, params, "trava_item_curto"
            )
            if motivo_b:
                return ResultadoTrava(
                    previsao=out2,
                    flags=flags2,
                    valor_original=original,
                    motivo=motivo_b,
                )

    return ResultadoTrava(previsao=out, flags=flags, valor_original=None, motivo="")


def garantir_travas_finais(prev: np.ndarray, hist12_real: float, params: ParametrosPrevisaoV6) -> np.ndarray:
    """Propriedade: após travas, total dentro de [0,5×, 2×] ou flag LIMITADO."""
    r = aplicar_travas_pos_selecao(prev, hist12_real, params)
    total = float(np.sum(r.previsao))
    if hist12_real <= 0:
        return r.previsao
    ratio = total / hist12_real
    if "LIMITADO" in r.flags:
        assert params.ratio_total_min - 1e-6 <= ratio <= params.ratio_total_max + 1e-6
    else:
        assert params.ratio_total_min <= ratio <= params.ratio_total_max
    return r.previsao


def hist_base_trava(prep: SerieSkuPreparada, params: ParametrosPrevisaoV6) -> float:
    """Base das travas finais (12M real ou total novo conforme regra_item_novo)."""
    orig = prep.valores_originais
    idade = idade_meses_desde_primeira_venda(orig)
    if idade >= 12:
        return prep.hist_12m_real
    if prep.ciclo_vida == CicloVida.NOVO:
        nivel = nivel_mensal_novo_ponderado(orig, params)
        return max(0.0, total_12m_item_novo(prep, nivel, 12, params))
    nivel = nivel_mensal_novo_ponderado(orig, params)
    return max(0.0, nivel * 12.0)
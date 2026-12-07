"""Avaliação holdout: treina até um mês e testa os 12 seguintes."""

from __future__ import annotations

import re
from typing import Dict, List, Optional, Tuple

import numpy as np

from .de_para import construir_mapa_v6
from .metricas import vies, wmape
from .modelos import lista_modelos
from .params import ParametrosPrevisaoV6
from .pipeline import construir_contexto_sazonalidade, mes_inicio_previsao, processar_sku
from .preparo import (
    SerieSkuPreparada,
    agregar_por_codigo_vigente,
    carregar_vendas_xlsx,
    parse_mes_rotulo,
    preparar_series,
    rotulo_mes_pt,
)


def parse_holdout_mes(texto: str) -> str:
    t = (texto or "").strip().lower()
    m = re.fullmatch(r"(\d{4})-(\d{1,2})", t)
    if m:
        return rotulo_mes_pt(int(m.group(1)), int(m.group(2)))
    return texto.strip()


def _truncar_prep(prep: SerieSkuPreparada, ate_rotulo: str) -> Tuple[Optional[SerieSkuPreparada], np.ndarray, List[str]]:
    rotulos = list(prep.meses_rotulo)
    if ate_rotulo not in rotulos:
        return None, np.zeros(0), []
    idx = rotulos.index(ate_rotulo)
    if idx + 12 >= len(rotulos):
        return None, np.zeros(0), []
    actual = prep.valores_originais[idx + 1 : idx + 13].astype(float)
    fut_rot = rotulos[idx + 1 : idx + 13]
    rot_t = tuple(rotulos[: idx + 1])
    orig_t = prep.valores_originais[: idx + 1].copy()
    win_t = prep.valores[: idx + 1].copy()
    hist = float(np.sum(orig_t[-12:]))
    trunc = SerieSkuPreparada(
        sku=prep.sku,
        codificacao=prep.codificacao,
        marca=prep.marca,
        meses_rotulo=rot_t,
        valores=win_t,
        valores_originais=orig_t,
        flags=list(prep.flags),
        ciclo_vida=prep.ciclo_vida,
        padrao_sb=prep.padrao_sb,
        classe_abc=prep.classe_abc,
        adi=prep.adi,
        cv2=prep.cv2,
        hist_12m=hist,
        hist_12m_real=hist,
        meses_com_venda=prep.meses_com_venda,
        de_para_bloqueado=prep.de_para_bloqueado,
    )
    return trunc, actual, fut_rot


def _naive_prev(prep: SerieSkuPreparada, horizonte: int = 12) -> np.ndarray:
    s = prep.valores_originais
    nivel = float(np.mean(s[-min(12, len(s)) :])) if len(s) else 0.0
    return np.full(horizonte, nivel)


def _media_12m_prev(prep: SerieSkuPreparada, horizonte: int = 12) -> np.ndarray:
    total = float(np.sum(prep.valores_originais[-12:])) if len(prep.valores_originais) >= 12 else float(
        np.sum(prep.valores_originais)
    )
    return np.full(horizonte, total / horizonte)


def _wmape_total12(actual: np.ndarray, pred: np.ndarray) -> float | None:
    return wmape([float(np.sum(actual))], [float(np.sum(pred))])


def avaliar_holdout(
    arquivo_vendas: str,
    mes_treino_fim: str,
    params: ParametrosPrevisaoV6,
    *,
    de_para_pares: Optional[List[Tuple[str, str]]] = None,
    oficial_all: Optional[Dict[str, Dict[str, float]]] = None,
) -> Dict[str, object]:
    fim = parse_holdout_mes(mes_treino_fim)
    df = carregar_vendas_xlsx(arquivo_vendas)
    mapa_v6 = construir_mapa_v6(de_para_pares or [])
    erros: Dict[str, str] = {}
    agreg = agregar_por_codigo_vigente(df, mapa_v6, erros_de_para=erros)
    series, _ = preparar_series(agreg, params, erros)

    _, mes0, _ = mes_inicio_previsao(fim)
    modelos = lista_modelos(params)
    indices_marca, indices_carteira = construir_contexto_sazonalidade(series)
    oficial_all = oficial_all or {}

    reals_m: List[float] = []
    p_v6_m: List[float] = []
    p_na_m: List[float] = []
    p_me_m: List[float] = []
    p_of_m: List[float] = []
    r_of_m: List[float] = []
    t12: Dict[str, List[float]] = {"v6": [], "naive": [], "media12": [], "oficial": []}
    n_skus = 0

    for prep in series:
        trunc, actual, fut_rot = _truncar_prep(prep, fim)
        if trunc is None:
            continue
        n_skus += 1
        oficial_map = oficial_all.get(prep.codificacao, oficial_all.get(prep.sku, {}))
        prev_v6, _, _, _, _, _ = processar_sku(
            trunc, modelos, params, indices_marca, indices_carteira, mes0, oficial_map, None
        )
        prev_n = _naive_prev(trunc)
        prev_m = _media_12m_prev(trunc)

        for i in range(12):
            reals_m.append(float(actual[i]))
            p_v6_m.append(float(prev_v6[i]))
            p_na_m.append(float(prev_n[i]))
            p_me_m.append(float(prev_m[i]))
            o = oficial_map.get(fut_rot[i])
            if o is not None:
                r_of_m.append(float(actual[i]))
                p_of_m.append(float(o))

        for key, pv in (("v6", prev_v6), ("naive", prev_n), ("media12", prev_m)):
            wt = _wmape_total12(actual, pv)
            if wt is not None:
                t12[key].append(wt)

        of_vec = np.array([oficial_map.get(r) for r in fut_rot], dtype=float)
        mask = np.isfinite(of_vec)
        if mask.sum() >= 1:
            wt_o = _wmape_total12(actual[mask], of_vec[mask])
            if wt_o is not None:
                t12["oficial"].append(wt_o)

    def mean(xs: List[float]) -> float | None:
        return float(np.mean(xs)) if xs else None

    return {
        "mes_treino_fim": fim,
        "skus_avaliados": n_skus,
        "wmape_mensal_v6": wmape(reals_m, p_v6_m),
        "vies_mensal_v6": vies(p_v6_m, reals_m),
        "wmape_total12_v6": mean(t12["v6"]),
        "wmape_mensal_naive": wmape(reals_m, p_na_m),
        "wmape_total12_naive": mean(t12["naive"]),
        "wmape_mensal_media12": wmape(reals_m, p_me_m),
        "wmape_total12_media12": mean(t12["media12"]),
        "wmape_mensal_oficial": wmape(r_of_m, p_of_m) if r_of_m else None,
        "wmape_total12_oficial": mean(t12["oficial"]),
    }
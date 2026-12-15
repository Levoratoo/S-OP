"""Avaliação holdout: treina até um mês e testa os 12 seguintes."""

from __future__ import annotations

import re
from typing import Dict, List, Optional, Tuple

import numpy as np

from .de_para import construir_mapa_v6
from .metricas import vies, wmape, wmape_total12_media_simples, wmape_total12_portfolio
from .modelos import lista_modelos, prever_por_modelo
from .params import ParametrosPrevisaoV6
from .horizonte import meses_seguintes
from .pipeline import construir_contexto_sazonalidade, processar_sku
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


def fatiar_agregado_no_corte(
    agreg: Dict[str, Dict[str, float]],
    fim_rotulo: str,
) -> Tuple[Dict[str, Dict[str, float]], Dict[str, Dict[str, float]]]:
    """Separa meses até o corte (treino) dos meses posteriores (realizado do teste)."""
    limite = parse_mes_rotulo(fim_rotulo)
    treino: Dict[str, Dict[str, float]] = {}
    futuro: Dict[str, Dict[str, float]] = {}
    for cod, meses in agreg.items():
        tr: Dict[str, float] = {}
        fu: Dict[str, float] = {}
        for mes, val in meses.items():
            if parse_mes_rotulo(mes) <= limite:
                tr[mes] = val
            else:
                fu[mes] = val
        if tr:
            treino[cod] = tr
        futuro[cod] = fu
    return treino, futuro


def _naive_sazonal_prev(prep: SerieSkuPreparada, modelos, horizonte: int = 12) -> np.ndarray:
    naive = next((m for m in modelos if m.nome == "naive_sazonal"), modelos[0])
    return prever_por_modelo(prep.valores_originais, naive, horizonte)


def _media_12m_prev(prep: SerieSkuPreparada, horizonte: int = 12) -> np.ndarray:
    total = float(np.sum(prep.valores_originais[-12:])) if len(prep.valores_originais) >= 12 else float(
        np.sum(prep.valores_originais)
    )
    return np.full(horizonte, total / horizonte)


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
    return avaliar_holdout_agregado(agreg, fim, params, erros, oficial_all or {})


def avaliar_holdout_agregado(
    agreg: Dict[str, Dict[str, float]],
    fim: str,
    params: ParametrosPrevisaoV6,
    erros: Dict[str, str],
    oficial_all: Dict[str, Dict[str, float]],
    *,
    passos_internos: int = 0,
) -> Dict[str, object]:
    """Prepara e prevê só com dados até `fim`. O realizado dos 12 meses seguintes não entra no treino."""
    treino, futuro = fatiar_agregado_no_corte(agreg, fim)
    series, _ = preparar_series(treino, params, erros)
    passos = max(0, int(passos_internos))
    meses_modelo = meses_seguintes(fim, 12 + passos)
    futuros = meses_modelo[passos : passos + 12]
    mes0 = parse_mes_rotulo(futuros[0])[1]
    modelos = lista_modelos(params)
    indices_marca, indices_carteira = construir_contexto_sazonalidade(series)

    reals_m: List[float] = []
    p_v6_m: List[float] = []
    p_na_m: List[float] = []
    p_me_m: List[float] = []
    p_of_m: List[float] = []
    r_of_m: List[float] = []
    t_real: List[float] = []
    t_v6: List[float] = []
    t_na: List[float] = []
    t_me: List[float] = []
    t_of_r: List[float] = []
    t_of_p: List[float] = []
    n_skus = 0

    for prep in series:
        if not prep.meses_rotulo or prep.meses_rotulo[-1] != fim:
            continue
        n_skus += 1
        fut_map = futuro.get(prep.codificacao, {})
        actual = np.array([float(fut_map.get(r, 0.0)) for r in futuros], dtype=float)
        fut_rot = futuros
        oficial_map = oficial_all.get(prep.codificacao, oficial_all.get(prep.sku, {}))
        prev_v6, _, _, _, _, _ = processar_sku(
            prep,
            modelos,
            params,
            indices_marca,
            indices_carteira,
            mes0,
            oficial_map,
            None,
            passos_internos=passos,
        )
        prev_n = _naive_sazonal_prev(prep, modelos)
        prev_m = _media_12m_prev(prep)
        if passos:
            h = 12 + passos
            naive_info = next(m for m in modelos if m.nome == "naive_sazonal")
            longo_n = prever_por_modelo(prep.valores_originais, naive_info, h)
            prev_n = np.asarray(longo_n[passos : passos + 12], dtype=float)

        for i in range(12):
            reals_m.append(float(actual[i]))
            p_v6_m.append(float(prev_v6[i]))
            p_na_m.append(float(prev_n[i]))
            p_me_m.append(float(prev_m[i]))
            o = oficial_map.get(fut_rot[i])
            if o is not None:
                r_of_m.append(float(actual[i]))
                p_of_m.append(float(o))

        real12 = float(np.sum(actual))
        if real12 > 0:
            t_real.append(real12)
            t_v6.append(float(np.sum(prev_v6)))
            t_na.append(float(np.sum(prev_n)))
            t_me.append(float(np.sum(prev_m)))

        of_vec = np.array([oficial_map.get(r) for r in fut_rot], dtype=float)
        mask = np.isfinite(of_vec)
        if mask.sum() >= 1:
            tr = float(np.sum(actual[mask]))
            tp = float(np.sum(of_vec[mask]))
            if tr > 0:
                t_of_r.append(tr)
                t_of_p.append(tp)

    port_v6 = wmape_total12_portfolio(t_real, t_v6)
    port_na = wmape_total12_portfolio(t_real, t_na)
    port_me = wmape_total12_portfolio(t_real, t_me)
    leg_v6 = wmape_total12_media_simples(t_real, t_v6)
    leg_na = wmape_total12_media_simples(t_real, t_na)

    port_of = wmape_total12_portfolio(t_of_r, t_of_p)

    return {
        "mes_treino_fim": fim,
        "skus_avaliados": n_skus,
        "wmape_mensal_v6": wmape(reals_m, p_v6_m),
        "vies_mensal_v6": vies(p_v6_m, reals_m),
        "wmape_total12_v6": port_v6,
        "wmape_total12_v6_media_simples": leg_v6,
        "wmape_mensal_naive_sazonal": wmape(reals_m, p_na_m),
        "wmape_total12_naive_sazonal": port_na,
        "wmape_total12_naive_sazonal_media_simples": leg_na,
        "wmape_mensal_media12": wmape(reals_m, p_me_m),
        "wmape_total12_media12": port_me,
        "wmape_mensal_oficial": wmape(r_of_m, p_of_m) if r_of_m else None,
        "wmape_total12_oficial": port_of,
        # aliases legados (compare antigo)
        "wmape_mensal_naive": wmape(reals_m, p_na_m),
        "wmape_total12_naive": port_na,
    }
"""Orquestração da previsão por SKU (ordem: modelo → sazonalidade → viés → travas)."""

from __future__ import annotations

from typing import Callable, Dict, List, Mapping, Optional, Tuple

import numpy as np

from .ajustes import (
    acuracia_oficial,
    aplicar_correcao_vies_vetor,
    confianca_de_wmape,
    correcao_vies_modelo_backtest,
    faixas_p10_p90,
    previsao_novos,
    tratar_inativo,
)
from .backtest import SelecaoSku, selecionar_modelo_sku
from .nivel_forma import escalar_curva_para_total
from .modelos import ModeloInfo, prever_por_modelo
from .params import ParametrosPrevisaoV6
from .preparo import CicloVida, SerieSkuPreparada, parse_mes_rotulo, rotulo_mes_pt
from .saida import LinhaResumoSku
from .sazonalidade import (
    aplicar_sazonalidade_se_plana,
    calcular_indices_carteira,
    calcular_indices_por_marca,
    indices_para_sku,
    nivel_mensal_medio,
)
from .mes_calendario import indexar_oficial_por_rotulo
from .travas import aplicar_travas_pos_selecao, hist_base_trava, trava_saida_modelo


def merge_flags(*grupos: List[str]) -> str:
    visto: set[str] = set()
    out: List[str] = []
    for g in grupos:
        for f in g:
            f = f.strip()
            if not f or f in visto:
                continue
            visto.add(f)
            out.append(f)
    return ",".join(out)


def mes_inicio_previsao(ultimo_fechado: str) -> Tuple[int, int, List[str]]:
    ano, mes = parse_mes_rotulo(ultimo_fechado)
    mes += 1
    if mes > 12:
        mes = 1
        ano += 1
    futuros: List[str] = []
    a, m = ano, mes
    for _ in range(12):
        futuros.append(rotulo_mes_pt(a, m))
        m += 1
        if m > 12:
            m = 1
            a += 1
    return ano, mes, futuros


def _prever_rotulo(
    nome: str,
    serie: np.ndarray,
    horizonte: int,
    modelos: List[ModeloInfo],
    pesos: Dict[str, float],
) -> np.ndarray:
    if nome == "ensemble_top3" and pesos:
        acc = np.zeros(horizonte)
        for nome_m, peso in pesos.items():
            md = next(m for m in modelos if m.nome == nome_m)
            acc += peso * prever_por_modelo(serie, md, horizonte)
        return acc
    md = next((m for m in modelos if m.nome == nome), None)
    if md is None:
        return np.zeros(horizonte)
    return prever_por_modelo(serie, md, horizonte)


def _saida_com_lacuna(
    nome: str,
    prep: SerieSkuPreparada,
    modelos: List[ModeloInfo],
    passos: int,
    pesos: Dict[str, float],
    total_nivel: float | None = None,
) -> np.ndarray:
    """Projeta os meses intermediários e devolve só os 12 meses de saída.

    Nível+forma: a curva de 12+passos é escalada para que os 12 meses imediatos
    somem o total escolhido no backtest (mesmo nível da versão anterior); a saída
    é o recorte dos meses-alvo já nessa escala.
    """
    h = 12 + passos
    if nome.startswith("nivel:") and "+forma:" in nome:
        corpo = nome[len("nivel:") :]
        nivel_nome, forma_nome = corpo.split("+forma:", 1)
        forma = np.asarray(_prever_rotulo(forma_nome, prep.valores, h, modelos, pesos), dtype=float)
        if total_nivel is not None:
            base = float(np.sum(forma[:12]))
            if total_nivel <= 0:
                longo = np.zeros(h)
            elif base <= 0:
                longo = np.full(h, total_nivel / 12.0)
            else:
                longo = forma * (total_nivel / base)
            return np.asarray(longo[passos : passos + 12], dtype=float)
        serie_nivel = (
            prep.valores_originais
            if nivel_nome in ("naive_sazonal", "media_12m")
            else prep.valores
        )
        nivel = _prever_rotulo(nivel_nome, serie_nivel, h, modelos, pesos)
        recorte_forma = np.asarray(forma[passos : passos + 12], dtype=float)
        total_saida = float(np.sum(nivel[passos : passos + 12]))
        return escalar_curva_para_total(recorte_forma, total_saida)
    longo = _prever_rotulo(nome, prep.valores, h, modelos, pesos)
    return np.asarray(longo[passos : passos + 12], dtype=float)


def processar_sku(
    prep: SerieSkuPreparada,
    modelos: List[ModeloInfo],
    params: ParametrosPrevisaoV6,
    indices_marca: Mapping[str, np.ndarray],
    indices_carteira: np.ndarray,
    mes_inicio_cal: int,
    oficial_map: Mapping[str, float],
    analogo_nivel: Optional[float] = None,
    *,
    passos_internos: int = 0,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, LinhaResumoSku, List[dict], List[dict]]:
    flags_base = list(prep.flags)
    hist_real = prep.hist_12m_real
    hist_trava = hist_base_trava(prep, params)
    oficial_idx = indexar_oficial_por_rotulo(dict(oficial_map))
    diagnostico: List[dict] = []

    def filtrar(s, h12, prev):
        return trava_saida_modelo(
            s, hist_trava, prev, params, serie_real=prep.valores_originais
        )

    sem_base = False
    erros_backtest: List[float] = []
    motivo_extra = ""
    total_nivel: float | None = None
    pesos_ens: Dict[str, float] = {}

    if prep.de_para_bloqueado:
        linha = LinhaResumoSku(
            sku=prep.sku,
            marca=prep.marca,
            abc=prep.classe_abc,
            padrao_sb=prep.padrao_sb.value,
            ciclo_vida=prep.ciclo_vida.value,
            hist_12m=hist_real,
            prev_12m=0.0,
            var_pct=None,
            modelo="—",
            wmape_backtest=None,
            wmape_oficial_12m=None,
            vies=None,
            confianca="BAIXA",
            flags=merge_flags(flags_base, ["DEPARA_ERRO"]),
            motivo="De-Para inválido",
            fva=None,
        )
        z = np.zeros(12)
        return z, z, z, linha, [], diagnostico

    if prep.ciclo_vida == CicloVida.INATIVO:
        prev = tratar_inativo(12)
        modelo_nome = "zero_inativo"
        wmape_bt = None
        vies_bt = None
        flags_extra = list(flags_base)
    elif prep.ciclo_vida == CicloVida.NOVO:
        idx = indices_para_sku(prep, indices_marca, indices_carteira)
        prev, fnovo, motivo_extra = previsao_novos(
            prep, idx, mes_inicio_cal, 12, analogo_nivel, params=params
        )
        modelo_nome = "item_novo"
        wmape_bt = None
        vies_bt = None
        sem_base = True
        flags_extra = list(flags_base) + list(fnovo) + ["SEM_BASE_TESTE"]
    else:
        sel: SelecaoSku = selecionar_modelo_sku(
            prep, modelos, params, hist_trava, filtrar, prep.valores_originais
        )
        prev = sel.previsao
        modelo_nome = sel.modelo
        pesos_ens = dict(sel.ensemble_pesos)
        if modelo_nome.startswith("nivel:"):
            total_nivel = float(np.sum(prev[:12]))
        wmape_bt = sel.wmape
        vies_bt = sel.vies
        sem_base = sel.sem_base_teste
        erros_backtest = sel.erros_backtest
        flags_extra = list(flags_base)
        if sem_base:
            flags_extra.append("SEM_BASE_TESTE")
        for d in sel.diagnostico:
            diagnostico.append(
                {
                    "sku": prep.sku,
                    "marca": prep.marca,
                    "padrao_sb": prep.padrao_sb.value,
                    "modelo": d.nome,
                    "wmape": d.wmape,
                    "vies": d.vies,
                    "descartado": d.descartado,
                    "motivo": d.motivo_descarte,
                }
            )

    if (
        passos_internos > 0
        and modelo_nome not in ("zero_inativo", "item_novo", "—")
    ):
        prev = _saida_com_lacuna(
            modelo_nome, prep, modelos, passos_internos, pesos_ens, total_nivel=total_nivel
        )

    idx_sku = indices_para_sku(prep, indices_marca, indices_carteira)
    prev = aplicar_sazonalidade_se_plana(prev, idx_sku, mes_inicio_cal)

    if total_nivel is None:
        corr = correcao_vies_modelo_backtest(erros_backtest, vies_bt, params)
        prev = aplicar_correcao_vies_vetor(prev, corr)
    else:
        # Forma só redistribui; viés não altera o total já escolhido.
        prev = escalar_curva_para_total(prev, total_nivel)

    trava = aplicar_travas_pos_selecao(prev, hist_trava, params, prep=prep)
    prev_final = trava.previsao
    flags_trava = trava.flags

    w_of, _, v_of, sem_oficial = acuracia_oficial(prep, oficial_idx, params)
    flags_of = ["SEM_OFICIAL"] if sem_oficial else []

    conf = confianca_de_wmape(wmape_bt, params)
    p10, p90 = faixas_p10_p90(prev_final, conf)
    prev_12 = float(np.sum(prev_final))
    var_pct = None
    if hist_real > 0:
        var_pct = (prev_12 - hist_real) / hist_real * 100.0

    fva = None
    if w_of is not None and wmape_bt is not None and not sem_oficial:
        fva = w_of - wmape_bt

    linha = LinhaResumoSku(
        sku=prep.sku,
        marca=prep.marca,
        abc=prep.classe_abc,
        padrao_sb=prep.padrao_sb.value,
        ciclo_vida=prep.ciclo_vida.value,
        hist_12m=hist_real,
        prev_12m=prev_12,
        var_pct=var_pct,
        modelo=modelo_nome,
        wmape_backtest=wmape_bt,
        wmape_oficial_12m=w_of,
        vies=vies_bt,
        confianca=conf,
        flags=merge_flags(flags_extra, flags_trava, flags_of),
        motivo="; ".join(m for m in (motivo_extra, trava.motivo, "sem_base" if sem_base else "") if m),
        fva=fva,
    )
    return prev_final, p10, p90, linha, diagnostico, []


def construir_contexto_sazonalidade(preparadas: List[SerieSkuPreparada]):
    im = calcular_indices_por_marca(preparadas)
    ic = calcular_indices_carteira(preparadas)
    return im, ic
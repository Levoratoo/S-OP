#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CLI da previsão MTS v6."""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional

import numpy as np
import pandas as pd

# Permite executar a partir do workdir do job
_ROOT = Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from previsao_mts_v6.ajustes import (  # noqa: E402
    acuracia_oficial,
    aplicar_correcao_vies_vetor,
    confianca_de_wmape,
    correcao_vies_consistente,
    faixas_p10_p90,
    previsao_novos,
    tratar_inativo,
)
from previsao_mts_v6.backtest import selecionar_modelo_sku  # noqa: E402
from previsao_mts_v6.de_para import construir_mapa  # noqa: E402
from previsao_mts_v6.modelos import lista_modelos  # noqa: E402
from previsao_mts_v6.params import ParametrosPrevisaoV6  # noqa: E402
from previsao_mts_v6.preparo import (  # noqa: E402
    CicloVida,
    agregar_por_codigo_vigente,
    carregar_vendas_xlsx,
    preparar_series,
)
from previsao_mts_v6.saida import LinhaResumoSku, PacoteSaidaV6, exportar_excel, exportar_json  # noqa: E402
from previsao_mts_v6.travas import aplicar_travas_pos_selecao, trava_saida_modelo  # noqa: E402


def configurar_log() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def carregar_previsto_oficial(caminho: Optional[str]) -> Dict[str, Dict[str, float]]:
    if not caminho or not Path(caminho).exists():
        return {}
    df = pd.read_excel(caminho, sheet_name=0, engine="openpyxl")
    col0 = df.columns[0]
    df = df.rename(columns={col0: "codificacao"})
    out: Dict[str, Dict[str, float]] = {}
    for _, row in df.iterrows():
        cod = str(row["codificacao"] or "").strip()
        if not cod:
            continue
        meses: Dict[str, float] = {}
        for c in df.columns:
            if c == "codificacao":
                continue
            try:
                val = row[c]
                if pd.isna(val):
                    continue
                meses[str(c).strip()] = float(val)
            except Exception:
                continue
        out[cod] = meses
    return out


def proj_rotulos_proximos(ultimo_mes_rotulo: str, n: int = 12) -> List[str]:
    from previsao_mts_v6.preparo import parse_mes_rotulo, rotulo_mes_pt

    ano, mes = parse_mes_rotulo(ultimo_mes_rotulo)
    rotulos: List[str] = []
    for _ in range(n):
        mes += 1
        if mes > 12:
            mes = 1
            ano += 1
        rotulos.append(rotulo_mes_pt(ano, mes))
    return rotulos


def executar(
    arquivo_vendas: str,
    arquivo_saida: str,
    previsto_path: Optional[str],
    params: ParametrosPrevisaoV6,
    de_para_pares: Optional[List[tuple[str, str]]] = None,
) -> PacoteSaidaV6:
    t0 = time.perf_counter()
    df = carregar_vendas_xlsx(arquivo_vendas)
    mapa = construir_mapa(de_para_pares or [], permitir_drop_ciclo=False)
    erros: Dict[str, str] = {}
    agreg = agregar_por_codigo_vigente(df, mapa, erros_de_para=erros)
    series, ultimo_fechado = preparar_series(agreg, params, erros)
    oficial_all = carregar_previsto_oficial(previsto_path)

    meses_fut = proj_rotulos_proximos(ultimo_fechado, 12)
    modelos = lista_modelos(params)

    pacote = PacoteSaidaV6(
        job_meta={
            "versao": "v6-MTS",
            "ultimo_mes_fechado": ultimo_fechado,
            "params": params.to_dict(),
            "duracao_seg": None,
        }
    )

    def filtrar(s, h12, prev):
        return trava_saida_modelo(s, h12, prev, params)

    for prep in series:
        flags_extra: List[str] = list(prep.flags)
        if prep.de_para_bloqueado:
            pacote.resumo.append(
                LinhaResumoSku(
                    sku=prep.sku,
                    marca=prep.marca,
                    abc=prep.classe_abc,
                    padrao_sb=prep.padrao_sb.value,
                    ciclo_vida=prep.ciclo_vida.value,
                    hist_12m=prep.hist_12m,
                    prev_12m=0.0,
                    var_pct=None,
                    modelo="—",
                    wmape_backtest=None,
                    wmape_oficial_12m=None,
                    vies=None,
                    confianca="BAIXA",
                    flags=",".join(flags_extra),
                    motivo="De-Para inválido",
                )
            )
            continue

        sem_base = False
        if prep.ciclo_vida == CicloVida.INATIVO:
            prev = tratar_inativo(12)
            flags_extra.append("INATIVO")
            modelo_nome = "zero_inativo"
            wmape_bt = None
            vies_bt = None
        elif prep.ciclo_vida == CicloVida.NOVO:
            prev, fnovo = previsao_novos(prep, None, 12)
            flags_extra.extend(fnovo)
            modelo_nome = "item_novo"
            wmape_bt = None
            vies_bt = None
            sem_base = True
            flags_extra.append("SEM_BASE_TESTE")
        else:
            sel = selecionar_modelo_sku(prep, modelos, params, prep.hist_12m, filtrar)
            prev = sel.previsao
            modelo_nome = sel.modelo
            wmape_bt = sel.wmape
            vies_bt = sel.vies
            sem_base = sel.sem_base_teste
            if sem_base:
                flags_extra.append("SEM_BASE_TESTE")
            for d in sel.diagnostico:
                pacote.diagnostico.append(
                    {
                        "sku": prep.sku,
                        "marca": prep.marca,
                        "modelo": d.nome,
                        "wmape": d.wmape,
                        "vies": d.vies,
                        "descartado": d.descartado,
                        "motivo": d.motivo_descarte,
                    }
                )

        trava = aplicar_travas_pos_selecao(prev, prep.hist_12m, params)
        prev_final = trava.previsao
        flags_extra.extend(trava.flags)

        oficial_map = oficial_all.get(prep.codificacao, {})
        w_of, _, v_of = acuracia_oficial(prep, oficial_map, params)
        erros_m = []
        for i, rot in enumerate(prep.meses_rotulo[-6:]):
            p = oficial_map.get(rot, 0.0)
            erros_m.append(p - float(prep.valores[len(prep.valores) - 6 + i]))
        corr = correcao_vies_consistente(erros_m, params)
        prev_final = aplicar_correcao_vies_vetor(prev_final, corr)

        conf = confianca_de_wmape(wmape_bt, params)
        p10, p90 = faixas_p10_p90(prev_final, conf)
        prev_12 = float(np.sum(prev_final))
        var_pct = None
        if prep.hist_12m > 0:
            var_pct = (prev_12 - prep.hist_12m) / prep.hist_12m * 100.0

        fva = w_of - wmape_bt if (w_of is not None and wmape_bt is not None) else None

        pacote.resumo.append(
            LinhaResumoSku(
                sku=prep.sku,
                marca=prep.marca,
                abc=prep.classe_abc,
                padrao_sb=prep.padrao_sb.value,
                ciclo_vida=prep.ciclo_vida.value,
                hist_12m=prep.hist_12m,
                prev_12m=prev_12,
                var_pct=var_pct,
                modelo=modelo_nome,
                wmape_backtest=wmape_bt,
                wmape_oficial_12m=w_of,
                vies=vies_bt or v_of,
                confianca=conf,
                flags=",".join(flags_extra),
                motivo=trava.motivo or ("sem_base" if sem_base else ""),
                qtd_contratual=None,
            )
        )

        for i, rot in enumerate(meses_fut):
            pacote.mensal.append(
                {
                    "sku": prep.sku,
                    "marca": prep.marca,
                    "mes": rot,
                    "qtd_prevista": float(prev_final[i]),
                    "p10": float(p10[i]),
                    "p90": float(p90[i]),
                    "modelo": modelo_nome,
                }
            )

    pacote.job_meta["duracao_seg"] = round(time.perf_counter() - t0, 3)
    exportar_excel(pacote, arquivo_saida)
    json_path = str(Path(arquivo_saida).with_suffix(".json"))
    exportar_json(pacote, json_path)
    logging.info("Concluído em %.1f s — %s SKUs", pacote.job_meta["duracao_seg"], len(pacote.resumo))
    return pacote


def main() -> int:
    configurar_log()
    parser = argparse.ArgumentParser(description="Previsão de demanda MTS v6")
    parser.add_argument("--arquivo", required=True, help="Base de vendas xlsx")
    parser.add_argument("--saida", required=True, help="Arquivo Excel de saída")
    parser.add_argument("--previsto", default=None, help="Base previsto xlsx (opcional)")
    parser.add_argument("--params", default=None, help="JSON com parâmetros")
    args = parser.parse_args()

    params = ParametrosPrevisaoV6()
    if args.params and Path(args.params).exists():
        params = ParametrosPrevisaoV6.from_dict(json.loads(Path(args.params).read_text(encoding="utf-8")))

    executar(args.arquivo, args.saida, args.previsto, params)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
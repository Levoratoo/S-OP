#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CLI da previsão MTS v6."""

from __future__ import annotations

import argparse
import csv
import json
import logging
import sys
import time
from datetime import date
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

_ROOT = Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from previsao_mts_v6.blas_env import pin_blas_threads  # noqa: E402
from previsao_mts_v6.de_para import MapaDeParaV6, construir_mapa_v6  # noqa: E402
from previsao_mts_v6.modelos import lista_modelos  # noqa: E402
from previsao_mts_v6.horizonte import (  # noqa: E402
    mes_geracao_sao_paulo,
    montar_horizonte,
    parse_mes_referencia,
)
from previsao_mts_v6.params import ParametrosPrevisaoV6  # noqa: E402
from previsao_mts_v6.pipeline import construir_contexto_sazonalidade  # noqa: E402
from previsao_mts_v6.mes_calendario import indexar_oficial_por_rotulo  # noqa: E402
from previsao_mts_v6.parallel_run import processar_series_paralelo  # noqa: E402
from previsao_mts_v6.preparo import (  # noqa: E402
    agregar_por_codigo_vigente,
    carregar_vendas_xlsx,
    preparar_series,
    rotulo_mes_pt,
)
from previsao_mts_v6.saida import PacoteSaidaV6, exportar_excel, exportar_json  # noqa: E402


def configurar_log() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def carregar_de_para_csv(caminho: str) -> List[Tuple[str, str]]:
    pares: List[Tuple[str, str]] = []
    with open(caminho, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        cols = reader.fieldnames or []
        a = next((c for c in cols if "antigo" in c.lower()), cols[0] if cols else "antigo")
        n = next((c for c in cols if "novo" in c.lower()), cols[1] if len(cols) > 1 else "novo")
        for row in reader:
            pares.append((str(row.get(a, "")), str(row.get(n, ""))))
    return pares


def carregar_previsto_xlsx(caminho: str) -> Dict[str, Dict[str, float]]:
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
            val = row[c]
            if pd.isna(val):
                continue
            meses[str(c).strip()] = float(val)
        out[cod] = meses
    return out


def carregar_cadastro_csv(caminho: str) -> Dict[str, float]:
    """CSV cadastro: sku[,marca],nivel_mensal (análogo para itens novos)."""
    analogos: Dict[str, float] = {}
    with open(caminho, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            sku = str(row.get("sku", row.get("codigo", ""))).strip()
            if not sku:
                continue
            nivel = float(row.get("nivel_mensal", row.get("nivel", 0)) or 0)
            if nivel > 0:
                analogos[sku] = nivel
    return analogos


def carregar_oficial_json(caminho: str) -> Dict[str, Dict[str, float]]:
    data = json.loads(Path(caminho).read_text(encoding="utf-8"))
    out: Dict[str, Dict[str, float]] = {}
    for row in data if isinstance(data, list) else data.get("rows", []):
        sku = str(row.get("sku", "")).strip()
        marca = str(row.get("marca") or "").strip()
        mes = str(row.get("mesAlvo", row.get("mes", ""))).strip()
        qtd = float(row.get("qtd", row.get("qtdPrevista", 0)) or 0)
        key = f"{sku}-{marca}" if marca else sku
        meses = indexar_oficial_por_rotulo({mes: qtd})
        for mk, q in meses.items():
            out.setdefault(key, {})[mk] = q
            out.setdefault(sku, {})[mk] = q
    return out


def executar(
    arquivo_vendas: str,
    arquivo_saida: str,
    params: ParametrosPrevisaoV6,
    *,
    previsto_path: Optional[str] = None,
    oficial_json_path: Optional[str] = None,
    de_para_pares: Optional[List[Tuple[str, str]]] = None,
    data_referencia: Optional[date] = None,
    analogos: Optional[Dict[str, float]] = None,
    mes_referencia: Optional[date] = None,
) -> PacoteSaidaV6:
    pin_blas_threads(1)
    t0 = time.perf_counter()
    ano_g, mes_g = mes_geracao_sao_paulo(mes_referencia)
    if data_referencia is None:
        data_referencia = date(ano_g, mes_g, 1)
    df = carregar_vendas_xlsx(arquivo_vendas)
    mapa_v6 = construir_mapa_v6(de_para_pares or [])
    erros: Dict[str, str] = {}
    agreg = agregar_por_codigo_vigente(df, mapa_v6, erros_de_para=erros)
    series, ultimo_fechado = preparar_series(
        agreg, params, erros, data_referencia=data_referencia
    )

    oficial_all: Dict[str, Dict[str, float]] = {}
    if oficial_json_path and Path(oficial_json_path).exists():
        oficial_all = carregar_oficial_json(oficial_json_path)
    if previsto_path and Path(previsto_path).exists():
        for k, v in carregar_previsto_xlsx(previsto_path).items():
            oficial_all.setdefault(k, {}).update(v)

    horizonte = montar_horizonte(ultimo_fechado, (ano_g, mes_g))
    mes_inicio_cal = horizonte.mes_inicio_saida
    meses_fut = list(horizonte.meses_saida)
    modelos = lista_modelos(params)
    indices_marca, indices_carteira = construir_contexto_sazonalidade(series)

    pacote = PacoteSaidaV6(
        job_meta={
            "versao": "v6-MTS",
            "ultimo_mes_fechado": ultimo_fechado,
            "mes_geracao": rotulo_mes_pt(ano_g, mes_g),
            "horizonte_inicio": horizonte.meses_saida[0],
            "horizonte_fim": horizonte.meses_saida[-1],
            "horizonte_label": horizonte.rotulo,
            "passos_internos": horizonte.passos_internos,
            "params": params.to_dict(),
            "duracao_seg": None,
        }
    )

    analogos = analogos or {}
    _ = modelos  # lista recriada nos workers quando paralelo
    resultados = processar_series_paralelo(
        series,
        params,
        indices_marca,
        indices_carteira,
        mes_inicio_cal,
        oficial_all,
        analogos,
        passos_internos=horizonte.passos_internos,
    )
    for prep, (prev_final, p10, p90, linha, diag, _) in zip(series, resultados):
        pacote.resumo.append(linha)
        pacote.diagnostico.extend(diag)
        for i, rot in enumerate(meses_fut):
            pacote.mensal.append(
                {
                    "sku": prep.sku,
                    "marca": prep.marca,
                    "mes": rot,
                    "qtd_prevista": float(prev_final[i]),
                    "p10": float(p10[i]),
                    "p90": float(p90[i]),
                    "modelo": linha.modelo,
                }
            )

    pacote.job_meta["duracao_seg"] = round(time.perf_counter() - t0, 3)
    exportar_excel(pacote, arquivo_saida, meses_fut)
    exportar_json(pacote, str(Path(arquivo_saida).with_suffix(".json")))
    logging.info(
        "Concluído em %.1f s — %s SKUs", pacote.job_meta["duracao_seg"], len(pacote.resumo)
    )
    return pacote


def main() -> int:
    pin_blas_threads(1)
    configurar_log()
    parser = argparse.ArgumentParser(description="Previsão de demanda MTS v6")
    parser.add_argument("--arquivo", required=True, help="Base de vendas xlsx")
    parser.add_argument("--saida", required=True, help="Arquivo Excel de saída")
    parser.add_argument("--previsto", default=None, help="Base previsto xlsx (opcional)")
    parser.add_argument("--oficial-json", default=None, help="JSON exportado do banco")
    parser.add_argument("--de-para", default=None, help="CSV de-para antigo,novo")
    parser.add_argument("--cadastro", default=None, help="CSV cadastro (sku,nivel_mensal análogo)")
    parser.add_argument("--params", default=None, help="JSON com parâmetros")
    parser.add_argument(
        "--mes-referencia",
        default=None,
        help="Mês de geração YYYY-MM. Sem este argumento usa America/Sao_Paulo.",
    )
    args = parser.parse_args()

    params = ParametrosPrevisaoV6()
    if args.params and Path(args.params).exists():
        params = ParametrosPrevisaoV6.from_dict(
            json.loads(Path(args.params).read_text(encoding="utf-8"))
        )

    de_para = carregar_de_para_csv(args.de_para) if args.de_para else None
    analogos = carregar_cadastro_csv(args.cadastro) if args.cadastro else None
    mes_ref = None
    if args.mes_referencia:
        ano_r, mes_r = parse_mes_referencia(args.mes_referencia)
        mes_ref = date(ano_r, mes_r, 1)
    elif args.params and Path(args.params).exists():
        bruto = json.loads(Path(args.params).read_text(encoding="utf-8"))
        if isinstance(bruto, dict) and bruto.get("mes_referencia"):
            ano_r, mes_r = parse_mes_referencia(str(bruto["mes_referencia"]))
            mes_ref = date(ano_r, mes_r, 1)
    executar(
        args.arquivo,
        args.saida,
        params,
        previsto_path=args.previsto,
        oficial_json_path=args.oficial_json,
        de_para_pares=de_para,
        analogos=analogos,
        mes_referencia=mes_ref,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
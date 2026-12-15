#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Comparativo v5.2 (xlsx do job) vs v6 (JSON gerado pelo motor).

Uso (no servidor com dados reais):
  python -m previsao_mts_v6.compare \\
    --vendas-csv export_vendas.csv \\
    --depara-csv depara.csv \\
    --cadastro-csv cadastro.csv \\
    --oficial-xlsx previsto_realizado.xlsx \\
    --v52-xlsx job_21_report.xlsx \\
    --v6-json relatorio_previsao_demanda_job_N.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, List

import pandas as pd


CASOS_MONITORADOS = [
    "82.02.000428",
    "80.04.000157",
    "82.02.000443",
    "80.01.001047",
]


def carregar_v6(path: str) -> Dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def totais_v6(data: Dict[str, Any]) -> float:
    return sum(float(r.get("prev_12m") or 0) for r in data.get("resumo", []))


def extrair_v52_visao(path: str) -> pd.DataFrame:
    xl = pd.ExcelFile(path, engine="openpyxl")
    aba = "Visao_Executiva" if "Visao_Executiva" in xl.sheet_names else xl.sheet_names[0]
    return pd.read_excel(path, sheet_name=aba, engine="openpyxl")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--v6-json", default=None)
    parser.add_argument("--v52-xlsx", default=None)
    parser.add_argument("--vendas-csv", default=None)
    parser.add_argument("--depara-csv", default=None)
    parser.add_argument("--cadastro-csv", default=None)
    parser.add_argument("--oficial-xlsx", default=None)
    parser.add_argument(
        "--holdout",
        default=None,
        help="Último mês de treino (YYYY-MM ou jan-25); avalia os 12 meses seguintes",
    )
    parser.add_argument("--params", default=None, help="JSON de parâmetros v6")
    parser.add_argument("--vendas-xlsx", default=None, help="Base vendas xlsx (holdout)")
    parser.add_argument("--de-para", default=None, help="CSV de-para (holdout)")
    args = parser.parse_args()

    if not args.holdout:
        if not args.v6_json or not args.v52_xlsx:
            parser.error("Fora do modo --holdout, informe --v6-json e --v52-xlsx.")

    if args.holdout:
        from previsao_mts_v6.holdout import avaliar_holdout
        from previsao_mts_v6.main import carregar_de_para_csv, carregar_previsto_xlsx
        from previsao_mts_v6.params import ParametrosPrevisaoV6
        import json as _json

        params = ParametrosPrevisaoV6()
        if args.params and Path(args.params).exists():
            params = ParametrosPrevisaoV6.from_dict(
                _json.loads(Path(args.params).read_text(encoding="utf-8"))
            )
        vendas = args.vendas_xlsx or args.vendas_csv
        if not vendas:
            print("Holdout requer --vendas-xlsx (ou --vendas-csv se for xlsx).")
            return 2
        de_para = carregar_de_para_csv(args.de_para) if args.de_para else None
        oficial: Dict[str, Dict[str, float]] = {}
        if args.oficial_xlsx:
            oficial = carregar_previsto_xlsx(args.oficial_xlsx)
        r = avaliar_holdout(vendas, args.holdout, params, de_para_pares=de_para, oficial_all=oficial)
        for k, v in r.items():
            print(f"{k}: {v}")
        return 0

    v6 = carregar_v6(args.v6_json)
    resumo_v6 = {str(r["sku"]): r for r in v6.get("resumo", [])}
    total_v6 = totais_v6(v6)

    df52 = extrair_v52_visao(args.v52_xlsx)
    cod_col = next((c for c in df52.columns if str(c).lower().startswith("cod")), df52.columns[0])
    val_col = next(
        (c for c in df52.columns if "melhor" in str(c).lower() or "final" in str(c).lower()),
        df52.columns[-1],
    )
    total_v52 = float(pd.to_numeric(df52[val_col], errors="coerce").fillna(0).sum())

    linhas: List[str] = []
    linhas.append(f"Total previsto 12M v5.2 (aprox. col {val_col}): {total_v52:,.0f}")
    linhas.append(f"Total previsto 12M v6: {total_v6:,.0f}")

    flags: Dict[str, int] = {}
    for r in v6.get("resumo", []):
        for f in str(r.get("flags") or "").split(","):
            f = f.strip()
            if f:
                flags[f] = flags.get(f, 0) + 1
    linhas.append("Flags v6: " + ", ".join(f"{k}={v}" for k, v in sorted(flags.items())))

    for sku in CASOS_MONITORADOS:
        r = resumo_v6.get(sku)
        if not r:
            linhas.append(f"{sku}: ausente na v6")
            continue
        linhas.append(
            f"{sku}: v6 prev_12m={r.get('prev_12m')} hist={r.get('hist_12m')} "
            f"flags={r.get('flags')} modelo={r.get('modelo')}"
        )

    out = "\n".join(linhas)
    print(out)
    Path("compare_v52_v6.txt").write_text(out, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
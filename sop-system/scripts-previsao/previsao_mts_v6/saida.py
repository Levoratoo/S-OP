"""Exportação Excel (3 abas) e JSON."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
import pandas as pd
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import PatternFill


@dataclass
class LinhaResumoSku:
    sku: str
    marca: str
    abc: str
    padrao_sb: str
    ciclo_vida: str
    hist_12m: float
    prev_12m: float
    var_pct: float | None
    modelo: str
    wmape_backtest: float | None
    wmape_oficial_12m: float | None
    vies: float | None
    confianca: str
    flags: str
    motivo: str
    fva: float | None = None
    qtd_contratual: Optional[float] = None


@dataclass
class PacoteSaidaV6:
    job_meta: Dict[str, Any]
    resumo: List[LinhaResumoSku] = field(default_factory=list)
    mensal: List[Dict[str, Any]] = field(default_factory=list)
    diagnostico: List[Dict[str, Any]] = field(default_factory=list)


def _normalizar_flags(flags: str) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for f in (flags or "").split(","):
        f = f.strip()
        if f:
            out[f] = out.get(f, 0) + 1
    return out


def exportar_excel(
    pacote: PacoteSaidaV6, caminho: str, meses_futuros: Sequence[str]
) -> None:
    resumo_rows = sorted([asdict(r) for r in pacote.resumo], key=lambda x: -float(x["hist_12m"] or 0))
    cols = [
        "sku",
        "abc",
        "ciclo_vida",
        "hist_12m",
        "prev_12m",
        "modelo",
        "wmape_backtest",
        "wmape_oficial_12m",
        "fva",
        "confianca",
        "motivo",
        "flags",
    ]
    resumo_df = pd.DataFrame(resumo_rows)
    resumo_df = resumo_df[[c for c in cols if c in resumo_df.columns]]

    flag_counts: Dict[str, int] = {}
    for r in pacote.resumo:
        for f, n in _normalizar_flags(r.flags).items():
            flag_counts[f] = flag_counts.get(f, 0) + n

    hist_t = sum(r.hist_12m for r in pacote.resumo)
    prev_t = sum(r.prev_12m for r in pacote.resumo)
    w_pond = (
        sum(r.wmape_backtest * r.hist_12m for r in pacote.resumo if r.wmape_backtest is not None)
        / max(sum(r.hist_12m for r in pacote.resumo if r.wmape_backtest is not None), 1)
    )
    topo = pd.DataFrame(
        [
            {"metrica": "competencia_dados", "valor": pacote.job_meta.get("ultimo_mes_fechado")},
            {"metrica": "mes_geracao", "valor": pacote.job_meta.get("mes_geracao")},
            {
                "metrica": "horizonte",
                "valor": pacote.job_meta.get("horizonte_label"),
            },
            {"metrica": "hist_12m_total", "valor": hist_t},
            {"metrica": "prev_12m_total", "valor": prev_t},
            {"metrica": "wmape_backtest_ponderado", "valor": w_pond},
            {"metrica": "skus", "valor": len(pacote.resumo)},
        ]
        + [{"metrica": f"flag_{k}", "valor": v} for k, v in sorted(flag_counts.items())]
    )
    resumo_out = pd.concat([topo, pd.DataFrame([{}]), resumo_df], ignore_index=True)

    # Formato largo SKU × 12 meses
    wide: Dict[str, Dict[str, Any]] = {}
    for row in pacote.mensal:
        key = f"{row['sku']}|{row.get('marca','')}"
        if key not in wide:
            wide[key] = {"sku": row["sku"], "marca": row.get("marca"), "modelo": row.get("modelo")}
        wide[key][str(row["mes"])] = row["qtd_prevista"]
    mes_cols = list(meses_futuros)
    mensal_rows = []
    for w in wide.values():
        tot = sum(float(w.get(m, 0) or 0) for m in mes_cols)
        w["total_12m"] = tot
        mensal_rows.append(w)
    mensal_df = pd.DataFrame(mensal_rows)
    col_order = ["sku", "marca", "modelo"] + mes_cols + ["total_12m"]
    mensal_df = mensal_df[[c for c in col_order if c in mensal_df.columns]]

    diag_df = pd.DataFrame(pacote.diagnostico) if pacote.diagnostico else pd.DataFrame()

    with pd.ExcelWriter(caminho, engine="openpyxl") as writer:
        resumo_out.to_excel(writer, sheet_name="Resumo", index=False)
        mensal_df.to_excel(writer, sheet_name="Previsao_mensal", index=False)
        if not diag_df.empty:
            diag_df.to_excel(writer, sheet_name="Diagnostico", index=False)
        ws = writer.sheets.get("Resumo")
        if ws is not None:
            amarelo = PatternFill(start_color="FFF3CD", end_color="FFF3CD", fill_type="solid")
            flag_col = None
            for cell in ws[1]:
                if cell.value == "flags":
                    flag_col = cell.column_letter
                    break
            if flag_col:
                lim = ws.max_row
                ws.conditional_formatting.add(
                    f"{flag_col}4:{flag_col}{lim}",
                    FormulaRule(formula=[f'ISNUMBER(SEARCH("LIMITADO",{flag_col}4))'], fill=amarelo),
                )


def exportar_json(pacote: PacoteSaidaV6, caminho: str) -> None:
    def default(o: Any) -> Any:
        if isinstance(o, np.ndarray):
            return o.tolist()
        if isinstance(o, (np.floating, np.integer)):
            return float(o)
        raise TypeError

    Path(caminho).write_text(
        json.dumps(
            {
                "job_meta": pacote.job_meta,
                "resumo": [asdict(r) for r in pacote.resumo],
                "mensal": pacote.mensal,
                "diagnostico": pacote.diagnostico,
            },
            ensure_ascii=False,
            indent=2,
            default=default,
        ),
        encoding="utf-8",
    )
"""Exportação Excel (3 abas) e JSON para persistência no banco."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd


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
    qtd_contratual: Optional[float] = None  # extensão futura — blend não implementado


@dataclass
class PacoteSaidaV6:
    job_meta: Dict[str, Any]
    resumo: List[LinhaResumoSku] = field(default_factory=list)
    mensal: List[Dict[str, Any]] = field(default_factory=list)
    diagnostico: List[Dict[str, Any]] = field(default_factory=list)


def exportar_excel(pacote: PacoteSaidaV6, caminho: str) -> None:
    resumo_df = pd.DataFrame([asdict(r) for r in pacote.resumo])
    cols_resumo = [
        "sku",
        "marca",
        "abc",
        "padrao_sb",
        "ciclo_vida",
        "hist_12m",
        "prev_12m",
        "var_pct",
        "modelo",
        "wmape_backtest",
        "confianca",
        "flags",
        "motivo",
    ]
    resumo_df = resumo_df[[c for c in cols_resumo if c in resumo_df.columns]]

    if pacote.resumo:
        hist_t = sum(r.hist_12m for r in pacote.resumo)
        prev_t = sum(r.prev_12m for r in pacote.resumo)
        wapes = [r.wmape_backtest for r in pacote.resumo if r.wmape_backtest is not None]
        w_pond = (
            sum(r.wmape_backtest * r.hist_12m for r in pacote.resumo if r.wmape_backtest is not None)
            / max(sum(r.hist_12m for r in pacote.resumo if r.wmape_backtest is not None), 1)
        )
        flags_count: Dict[str, int] = {}
        for r in pacote.resumo:
            for f in (r.flags or "").split(","):
                f = f.strip()
                if f:
                    flags_count[f] = flags_count.get(f, 0) + 1
        topo = pd.DataFrame(
            [
                {"metrica": "hist_12m_total", "valor": hist_t},
                {"metrica": "prev_12m_total", "valor": prev_t},
                {"metrica": "wmape_ponderado", "valor": w_pond if wapes else None},
                {"metrica": "skus", "valor": len(pacote.resumo)},
            ]
            + [{"metrica": f"flag_{k}", "valor": v} for k, v in sorted(flags_count.items())]
        )
        resumo_df = pd.concat([topo, pd.DataFrame([{}]), resumo_df], ignore_index=True)

    mensal_df = pd.DataFrame(pacote.mensal)
    diag_df = pd.DataFrame(pacote.diagnostico) if pacote.diagnostico else pd.DataFrame()

    with pd.ExcelWriter(caminho, engine="openpyxl") as writer:
        resumo_df.to_excel(writer, sheet_name="Resumo", index=False)
        mensal_df.to_excel(writer, sheet_name="Previsao_mensal", index=False)
        if not diag_df.empty:
            diag_df.to_excel(writer, sheet_name="Diagnostico", index=False)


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
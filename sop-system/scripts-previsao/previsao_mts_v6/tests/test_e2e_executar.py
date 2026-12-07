import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

from previsao_mts_v6.main import executar
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.sazonalidade import curva_eh_plana


def _xlsx_vendas(path: Path):
    mes_cols = (
        [f"{m}-22" for m in ["jul", "ago", "set", "out", "nov", "dez"]]
        + [f"{m}-23" for m in ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]]
        + [f"{m}-24" for m in ["jan", "fev", "mar", "abr", "mai", "jun"]]
    )
    cols = ["codificacao"] + mes_cols
    n = len(mes_cols)
    s1 = ["SKU1-MarcaA"] + [max(0, 50 + (i % 12) * 5 - 20) for i in range(n)]
    s2 = ["SKU2-MarcaA"] + [0] * (n - 3) + [5, 10, 8]
    s3 = ["SKU3-MarcaA"] + [100] * 20 + [0] * (n - 20)
    df = pd.DataFrame([s1, s2, s3], columns=cols)
    df.to_excel(path, index=False)


def test_executar_fixture_sintetica():
    with tempfile.TemporaryDirectory() as tmp:
        vendas = Path(tmp) / "v.xlsx"
        saida = Path(tmp) / "out.xlsx"
        _xlsx_vendas(vendas)
        pacote = executar(str(vendas), str(saida), ParametrosPrevisaoV6())
        assert len(pacote.resumo) >= 3
        sku1 = next(r for r in pacote.resumo if r.sku == "SKU1")
        meses = [m for m in pacote.mensal if m["sku"] == "SKU1"]
        vals = np.array([m["qtd_prevista"] for m in meses[:12]])
        assert not curva_eh_plana(vals) or float(np.sum(vals)) == 0
        novo = next(r for r in pacote.resumo if r.sku == "SKU2")
        assert "ITEM_NOVO" in novo.flags
        assert novo.prev_12m <= max(novo.hist_12m * 2, 1) + 1e-6
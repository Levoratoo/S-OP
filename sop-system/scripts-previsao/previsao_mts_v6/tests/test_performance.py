import time

import numpy as np
import pandas as pd
import pytest

from previsao_mts_v6.main import executar
from previsao_mts_v6.params import ParametrosPrevisaoV6


@pytest.mark.slow
def test_benchmark_344_skus_83_meses():
    mes_cols = []
    for y in range(20, 27):
        for m in range(1, 13):
            if y == 26 and m > 11:
                break
            mes_cols.append(f"{'jan fev mar abr mai jun jul ago set out nov dez'.split()[m-1]}-{str(y)[-2:]}")
    mes_cols = mes_cols[:83]
    rows = []
    for i in range(344):
        base = 50 + (i % 17)
        vals = [max(0, base + (j % 12) * 2 - 5) for j in range(len(mes_cols))]
        rows.append([f"SKU{i}-M{i%5}"] + vals)
    df = pd.DataFrame(rows, columns=["codificacao"] + mes_cols)
    import tempfile
    from pathlib import Path

    with tempfile.TemporaryDirectory() as tmp:
        xlsx = Path(tmp) / "v.xlsx"
        out = Path(tmp) / "out.xlsx"
        df.to_excel(xlsx, index=False)
        params = ParametrosPrevisaoV6()
        params.n_jobs = 1
        t0 = time.perf_counter()
        executar(str(xlsx), str(out), params)
        elapsed = time.perf_counter() - t0
    assert elapsed < 540.0, f"benchmark excedeu 9 min (aceite 10 min / meta 5 min / 1 CPU): {elapsed:.1f}s"
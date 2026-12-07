import time

import pytest

from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import preparar_series

from previsao_mts_v6.tests.fixtures_job21_sintetico import gerar_carteira_344


@pytest.mark.slow
def test_tempo_344_skus():
    ag = gerar_carteira_344(344, 83)
    t0 = time.perf_counter()
    series, _ = preparar_series(ag, ParametrosPrevisaoV6())
    elapsed = time.perf_counter() - t0
    assert len(series) == 344
    assert elapsed < 120, f"preparo levou {elapsed:.1f}s"
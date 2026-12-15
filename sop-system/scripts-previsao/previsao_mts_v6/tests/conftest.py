import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from previsao_mts_v6.blas_env import pin_blas_threads


@pytest.fixture(autouse=True)
def _pin_blas_one_thread():
    pin_blas_threads(1)
    yield
"""Limita threads BLAS por processo/worker (evita oversubscription com n_jobs=1)."""

from __future__ import annotations

import os

_VARS = ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS")


def pin_blas_threads(n: int = 1) -> None:
    s = str(max(1, int(n)))
    for k in _VARS:
        os.environ[k] = s
    try:
        from threadpoolctl import threadpool_limits  # type: ignore

        threadpool_limits(n)
    except ImportError:
        pass
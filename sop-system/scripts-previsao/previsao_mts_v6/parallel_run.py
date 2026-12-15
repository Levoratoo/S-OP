"""Processamento paralelo por SKU."""

from __future__ import annotations

import os
from concurrent.futures import ProcessPoolExecutor
from typing import Any, Dict, List, Mapping, Optional, Tuple

import numpy as np

from .blas_env import pin_blas_threads
from .modelos import lista_modelos
from .params import ParametrosPrevisaoV6
from .pipeline import processar_sku
from .preparo import SerieSkuPreparada
from .saida import LinhaResumoSku


def _numpy_dict_to_plain(d: Mapping[str, np.ndarray]) -> Dict[str, List[float]]:
    return {k: np.asarray(v, dtype=float).tolist() for k, v in d.items()}


def _worker_sku(
    payload: Tuple[Any, ...],
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, LinhaResumoSku, List[dict], List[dict]]:
    (
        prep,
        params_dict,
        im_plain,
        ic_plain,
        mes_inicio_cal,
        oficial_map,
        analogo,
        passos_internos,
    ) = payload
    pin_blas_threads(1)
    params = ParametrosPrevisaoV6.from_dict(params_dict)
    modelos = lista_modelos(params)
    indices_marca = {k: np.asarray(v, dtype=float) for k, v in im_plain.items()}
    indices_carteira = np.asarray(ic_plain, dtype=float)
    return processar_sku(
        prep,
        modelos,
        params,
        indices_marca,
        indices_carteira,
        mes_inicio_cal,
        oficial_map,
        analogo,
        passos_internos=passos_internos,
    )


def processar_series_paralelo(
    series: List[SerieSkuPreparada],
    params: ParametrosPrevisaoV6,
    indices_marca: Mapping[str, np.ndarray],
    indices_carteira: np.ndarray,
    mes_inicio_cal: int,
    oficial_all: Dict[str, Dict[str, float]],
    analogos: Dict[str, float],
    *,
    passos_internos: int = 0,
) -> List[Tuple[np.ndarray, np.ndarray, np.ndarray, LinhaResumoSku, List[dict], List[dict]]]:
    n_jobs = params.n_jobs if params.n_jobs > 0 else (os.cpu_count() or 1)
    if n_jobs <= 1 or len(series) <= 1:
        n_jobs = 1
    params_dict = params.to_dict()
    im_plain = _numpy_dict_to_plain(indices_marca)
    ic_plain = np.asarray(indices_carteira, dtype=float).tolist()
    payloads = []
    for prep in series:
        oficial_map = oficial_all.get(prep.codificacao, oficial_all.get(prep.sku, {}))
        payloads.append(
            (
                prep,
                params_dict,
                im_plain,
                ic_plain,
                mes_inicio_cal,
                oficial_map,
                analogos.get(prep.sku),
                passos_internos,
            )
        )
    if n_jobs == 1:
        return [_worker_sku(p) for p in payloads]
    with ProcessPoolExecutor(max_workers=n_jobs) as pool:
        return list(
            pool.map(_worker_sku, payloads, chunksize=max(1, len(payloads) // (n_jobs * 4)))
        )
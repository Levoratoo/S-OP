"""Fixtures sintéticas inspiradas nos casos do job 21 (sem dados reais de clientes)."""

from __future__ import annotations

from typing import Dict, List, Tuple

import numpy as np


def serie_constance() -> Tuple[np.ndarray, float]:
    """Crescimento absurdo v5.2: hist 12M ~927.500 mas sugerido 75M+."""
    serie = np.zeros(83)
    # Últimos meses com vendas fortes (padrão Constance sintético)
    vendas = [7500, 50000, 20000, 165000, 158000, 143500, 120000, 115000, 90000, 88000, 50000, 70000]
    serie[-len(vendas) :] = vendas
    hist12 = float(np.sum(vendas))
    return serie, hist12


def serie_sonho_pes() -> Tuple[np.ndarray, float]:
    """Duas vendas recentes — regressão linear explodiria."""
    serie = np.zeros(83)
    serie[-2] = 50
    serie[-1] = 31650
    return serie, float(np.sum(serie[-12:]))


def serie_lez_a_lez() -> Tuple[np.ndarray, float]:
    serie = np.zeros(83)
    serie[-7:] = [43000, 12000, 5000, 6000, 8000, 20000, 11000]
    return serie, float(np.sum(serie[-12:]))


def serie_colcci_uma_venda() -> Tuple[np.ndarray, float]:
    serie = np.zeros(83)
    serie[-1] = 34500
    return serie, 34500.0


def gerar_carteira_344(n_skus: int = 344, n_meses: int = 83) -> Dict[str, Dict[str, float]]:
    """Carteira sintética para benchmark de tempo."""
    from previsao_mts_v6.preparo import rotulo_mes_pt

    ano, mes = 2020, 1
    rotulos: List[str] = []
    for _ in range(n_meses):
        rotulos.append(rotulo_mes_pt(ano, mes))
        mes += 1
        if mes > 12:
            mes = 1
            ano += 1

    rng = np.random.default_rng(42)
    ag: Dict[str, Dict[str, float]] = {}
    for i in range(n_skus):
        cod = f"80.01.{i:06d}-MARCA{i % 10}"
        meses_map: Dict[str, float] = {}
        nivel = rng.integers(0, 5000)
        for j, rot in enumerate(rotulos):
            if j < 12:
                continue
            if rng.random() < 0.65:
                meses_map[rot] = float(max(0, nivel + rng.normal(0, 200)))
        ag[cod] = meses_map
    return ag
"""Parâmetros padrão da previsão v6 (sobrescritos pela tabela admin / JSON do job).

Espelho validado: sop-system/shared/previsao-v6-defaults.json — os testes exigem igualdade chave a chave.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict


@dataclass
class ParametrosPrevisaoV6:
    # Travas de total 12M vs histórico 12M
    ratio_total_min: float = 0.5
    ratio_total_max: float = 2.0
    # Descarte de saída de modelo antes da seleção
    ratio_modelo_min: float = 0.3
    ratio_modelo_max: float = 3.0
    # Previsão oficial histórica (versão final do mês; lag parametrizável)
    lag_previsao_oficial: int = 0
    peso_vies_selecao: float = 0.15
    peso_wmape_mensal: float = 0.5
    peso_wmape_total12: float = 0.5
    # Backtest rolling
    backtest_meses_min: int = 6
    backtest_meses_max: int = 12
    horizontes_backtest: tuple[int, ...] = (1, 3)
    # Correção de viés da previsão oficial
    limite_correcao_vies_pct: float = 15.0
    meses_consistencia_vies: int = 4
    janela_vies_meses: int = 6
    # Ciclo de vida
    meses_item_novo: int = 6
    meses_inativo_sem_venda: int = 6
    regra_item_novo: str = "repete_realizado"
    meses_min_nivel_novo: int = 3
    meses_rampa_novo: int = 6
    meses_min_nivel_total: int = 24
    margem_nivel: float = 0.10
    margem_nivel_tendencia: float = 0.20
    vies_lift_min: float = 0.02
    vies_lift_teto: float = 0.03
    vies_lift_max_gap: float = 0.08
    nivel_min_cortes_backtest: int = 6
    nivel_frac_cortes_vencer: float = 2.0 / 3.0
    nivel_max_cortes_backtest: int = 18
    meses_liberar_cap_novo: int = 6
    ratio_max_total_novo_vs_realizado: float = 1.5
    trava_item_curto: str = "limitar"
    # Modelos avançados
    meses_min_ets_sarima: int = 24
    meses_min_sarima: int = 36
    timeout_fit_modelo_seg: float = 5.0
    n_jobs: int = 0
    ratio_tendencia_max: float = 1.5
    holt_damping: float = 0.98
    peso_nivel_recente_novo: float = 0.55
    # Crescimento percentual
    meses_min_base_crescimento: int = 3
    volume_min_base_crescimento: float = 1.0
    # Outliers (IQR sobre positivos)
    winsor_iqr_mult: float = 1.5
    # Confiança (WMAPE do modelo escolhido no backtest)
    wmape_confianca_alta: float = 0.25
    wmape_confianca_media: float = 0.45
    # ML opcional (desligado por padrão)
    usar_lightgbm: bool = False
    # Extensão futura: blend com previsão contratual (não implementado na v1)
    blend_contratual_peso: float | None = field(default=None)

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["horizontes_backtest"] = list(self.horizontes_backtest)
        return d

    @classmethod
    def from_dict(cls, data: Dict[str, Any] | None) -> "ParametrosPrevisaoV6":
        if not data:
            return cls()
        base = cls()
        for key, val in data.items():
            if not hasattr(base, key):
                continue
            if key == "horizontes_backtest" and val is not None:
                setattr(base, key, tuple(int(x) for x in val))
            else:
                setattr(base, key, val)
        return base


DEFAULT_PARAMS = ParametrosPrevisaoV6()
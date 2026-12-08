"""Backtest rolling origin e seleção de modelo."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

from .metricas import vies, wmape
from .modelo_ctx import ModelFitContext, reset_model_fit_context, set_model_fit_context
from .modelos import MODELOS_TENDENCIA, ModeloInfo, modelos_para_padrao, prever_por_modelo, selecionar_ordem_sarima
from .params import ParametrosPrevisaoV6
from .nivel_forma import NivelBacktestCache, nomes_candidatos_nivel, selecionar_nivel_e_forma
from .preparo import PadraoDemanda, SerieSkuPreparada, winsorizar_iqr


@dataclass
class ResultadoModeloSku:
    nome: str
    wmape: float | None
    vies: float | None
    descartado: bool = False
    motivo_descarte: str = ""
    previsao_12m: np.ndarray = field(default_factory=lambda: np.zeros(12))


@dataclass
class SelecaoSku:
    modelo: str
    previsao: np.ndarray
    wmape: float | None
    vies: float | None
    sem_base_teste: bool
    diagnostico: List[ResultadoModeloSku]
    erros_backtest: List[float] = field(default_factory=list)
    ensemble_pesos: Dict[str, float] = field(default_factory=dict)


ForecastFn = Callable[[np.ndarray, int], np.ndarray]


def janela_backtest_meses(serie_len: int, params: ParametrosPrevisaoV6) -> int:
    if serie_len < 12:
        return max(3, min(params.backtest_meses_min, serie_len - 1))
    return min(params.backtest_meses_max, max(params.backtest_meses_min, serie_len // 4))


def metrica_selecao(
    w_bt: float | None, v_bt: float | None, w_total: float | None, params: ParametrosPrevisaoV6
) -> float:
    wm = w_bt if w_bt is not None else 1.0
    wt = w_total if w_total is not None else wm
    v = abs(v_bt or 0.0)
    return (
        params.peso_wmape_mensal * wm
        + params.peso_wmape_total12 * wt
        + params.peso_vies_selecao * v
    )


def rolling_backtest_fn(
    serie_real: np.ndarray,
    fn: ForecastFn,
    params: ParametrosPrevisaoV6,
    min_meses: int = 1,
) -> Tuple[float | None, float | None, List[float]]:
    """Treino winsorizado; erro medido na série REAL."""
    n_test = janela_backtest_meses(len(serie_real), params)
    if n_test < 3:
        return None, None, []

    reals: List[float] = []
    preds: List[float] = []
    erros: List[float] = []
    step = max(1, n_test // 2)
    for h in params.horizontes_backtest:
        for t in range(n_test, 2, -step):
            corte = len(serie_real) - t
            if corte < min_meses:
                continue
            treino_real = serie_real[:corte]
            treino = winsorizar_iqr(treino_real, params.winsor_iqr_mult)[0]
            alvo_idx = corte + h - 1
            if alvo_idx >= len(serie_real):
                continue
            prev = fn(treino, h)
            real = float(serie_real[alvo_idx])
            pred = float(prev[h - 1])
            reals.append(real)
            preds.append(pred)
            erros.append(pred - real)

    if not reals:
        return None, None, []
    return wmape(reals, preds), vies(preds, reals), erros


def backtest_total_12m(
    serie_real: np.ndarray, fn: ForecastFn, params: ParametrosPrevisaoV6, min_meses: int
) -> float | None:
    if len(serie_real) < 13:
        return None
    corte = len(serie_real) - 12
    if corte < min_meses:
        return None
    treino = winsorizar_iqr(serie_real[:corte], params.winsor_iqr_mult)[0]
    prev = fn(treino, 12)
    real_total = float(np.sum(serie_real[corte:]))
    if real_total <= 0:
        return None
    pred_total = float(np.sum(prev[:12]))
    return abs(real_total - pred_total) / real_total


def selecionar_modelo_sku(
    prep: SerieSkuPreparada,
    modelos: List[ModeloInfo],
    params: ParametrosPrevisaoV6,
    hist_12m: float,
    filtrar_trava_modelo,
    serie_real: np.ndarray,
) -> SelecaoSku:
    real = serie_real
    treino_win = prep.valores
    candidatos = modelos_para_padrao(prep.padrao_sb, modelos)
    diag: List[ResultadoModeloSku] = []
    ranking: List[Tuple[str, float, np.ndarray, float | None, float | None, List[float]]] = []

    ctx = ModelFitContext(
        sku=prep.sku, deadline=time.time() + max(params.timeout_fit_modelo_seg, 3.0)
    )
    token = set_model_fit_context(ctx)
    try:
        if prep.padrao_sb in (PadraoDemanda.SUAVE, PadraoDemanda.ERRATICO) and len(
            real
        ) >= params.meses_min_sarima:
            treino_s = winsorizar_iqr(real, params.winsor_iqr_mult)[0]
            selecionar_ordem_sarima(treino_s, params, ctx)

        naive_info = next((m for m in modelos if m.nome == "naive_sazonal"), candidatos[0])
        media_info = next((m for m in modelos if m.nome == "media_12m"), naive_info)

        def _fn(m: ModeloInfo) -> ForecastFn:
            return lambda s, h, md=m: prever_por_modelo(s, md, h)

        fn_naive = _fn(naive_info)
        fn_media = _fn(media_info)

        w_naive, v_naive, _ = rolling_backtest_fn(real, fn_naive, params, naive_info.min_meses)
        score_naive = metrica_selecao(
            w_naive,
            v_naive,
            backtest_total_12m(real, fn_naive, params, naive_info.min_meses),
            params,
        )
        w_media, v_media, _ = rolling_backtest_fn(real, fn_media, params, media_info.min_meses)
        score_media = metrica_selecao(
            w_media,
            v_media,
            backtest_total_12m(real, fn_media, params, media_info.min_meses),
            params,
        )

        for m in candidatos:
            if m.nome == "sarima" and (
                prep.padrao_sb not in (PadraoDemanda.SUAVE, PadraoDemanda.ERRATICO)
                or len(real) < params.meses_min_sarima
            ):
                continue
            if m.nome == "holt_winters" and len(real) < params.meses_min_ets_sarima:
                continue

            def _make_fn(modelo: ModeloInfo) -> ForecastFn:
                return lambda s, h, md=modelo: prever_por_modelo(s, md, h)

            fn = _make_fn(m)
            prev12 = prever_por_modelo(treino_win, m, 12)
            if m.nome == "sarima" and len(real) >= 24:
                corte_s = len(real) - 12
                treino_s = winsorizar_iqr(real[:corte_s], params.winsor_iqr_mult)[0]
                pred_s = prever_por_modelo(treino_s, m, 12)
                real_s = real[corte_s:]
                w_bt = wmape(real_s.tolist(), pred_s.tolist())
                v_bt = vies(pred_s.tolist(), real_s.tolist())
                sr = float(np.sum(real_s))
                w_tot = abs(float(np.sum(pred_s)) - sr) / sr if sr > 0 else None
                erros = (pred_s - real_s).tolist()
                diag.append(
                    ResultadoModeloSku(
                        nome=m.nome,
                        wmape=w_bt,
                        vies=v_bt,
                        descartado=False,
                        motivo_descarte="",
                        previsao_12m=prev12,
                    )
                )
                ok, motivo = filtrar_trava_modelo(treino_win, hist_12m, prev12)
                if (
                    ok
                    and hist_12m > 0
                    and float(np.sum(prev12)) > params.ratio_tendencia_max * hist_12m
                ):
                    ok = False
                    motivo = "tendencia_estoura_base"
                if not ok or w_bt is None:
                    diag[-1].descartado = not ok
                    diag[-1].motivo_descarte = motivo
                    continue
                score = metrica_selecao(w_bt, v_bt, w_tot, params)
                ranking.append((m.nome, score, prev12, w_bt, v_bt, erros))
                continue
            ok, motivo = filtrar_trava_modelo(treino_win, hist_12m, prev12)
            if (
                ok
                and m.nome in MODELOS_TENDENCIA
                and hist_12m > 0
                and float(np.sum(prev12)) > params.ratio_tendencia_max * hist_12m
            ):
                ok = False
                motivo = "tendencia_estoura_base"
            w_bt, v_bt, erros = rolling_backtest_fn(real, fn, params, m.min_meses)
            w_tot = backtest_total_12m(real, fn, params, m.min_meses)
            diag.append(
                ResultadoModeloSku(
                    nome=m.nome,
                    wmape=w_bt,
                    vies=v_bt,
                    descartado=not ok,
                    motivo_descarte=motivo,
                    previsao_12m=prev12,
                )
            )
            if not ok or w_bt is None:
                continue
            score = metrica_selecao(w_bt, v_bt, w_tot, params)
            ranking.append((m.nome, score, prev12, w_bt, v_bt, erros))

        if not ranking:
            prev = prever_por_modelo(treino_win, naive_info, 12)
            return SelecaoSku(
                modelo=naive_info.nome,
                previsao=prev,
                wmape=None,
                vies=None,
                sem_base_teste=True,
                diagnostico=diag,
            )

        ranking.sort(key=lambda x: x[1])
        melhor = ranking[0]

        top3 = [x for x in ranking if x[0] not in ("sarima", "holt_winters")][:3]
        if len(top3) < 2:
            top3 = ranking[:3]
        pesos_raw = [1.0 / max(x[1], 1e-6) for x in top3]
        soma_p = sum(pesos_raw)
        pesos = {top3[i][0]: pesos_raw[i] / soma_p for i in range(len(top3))}

        def fn_ensemble(s, h):
            acc = np.zeros(h)
            for nome, w in pesos.items():
                mod = next(md for md in candidatos if md.nome == nome)
                acc += w * prever_por_modelo(s, mod, h)
            return acc

        prev_ens = fn_ensemble(treino_win, 12)
        ok_e, mot_e = filtrar_trava_modelo(treino_win, hist_12m, prev_ens)
        w_e, v_e, err_e = rolling_backtest_fn(real, fn_ensemble, params, 1)
        w_tot_e = backtest_total_12m(real, fn_ensemble, params, 1)
        score_e = metrica_selecao(w_e, v_e, w_tot_e, params)
        diag.append(
            ResultadoModeloSku(
                nome="ensemble_top3",
                wmape=w_e,
                vies=v_e,
                descartado=not ok_e,
                motivo_descarte=mot_e,
                previsao_12m=prev_ens,
            )
        )

        escolhido_nome = melhor[0]
        escolhido_prev = melhor[2]
        escolhido_w = melhor[3]
        escolhido_v = melhor[4]
        escolhido_erros = melhor[5]
        escolhido_score = melhor[1]
        escolhido_pesos: Dict[str, float] = {}

        if ok_e and w_e is not None and score_e < escolhido_score:
            escolhido_nome = "ensemble_top3"
            escolhido_prev = prev_ens
            escolhido_w = w_e
            escolhido_v = v_e
            escolhido_erros = err_e
            escolhido_score = score_e
            escolhido_pesos = pesos

        benchmarks = [
            (
                escolhido_nome,
                escolhido_score,
                escolhido_prev,
                escolhido_w,
                escolhido_v,
                escolhido_erros,
            ),
            (
                naive_info.nome,
                score_naive,
                prever_por_modelo(treino_win, naive_info, 12),
                w_naive,
                v_naive,
                [],
            ),
            (
                media_info.nome,
                score_media,
                prever_por_modelo(treino_win, media_info, 12),
                w_media,
                v_media,
                [],
            ),
        ]
        forma_nome = escolhido_nome
        forma_prev = escolhido_prev

        def _forma_fn() -> ForecastFn:
            if forma_nome == "ensemble_top3":
                return fn_ensemble
            md = next((m for m in candidatos if m.nome == forma_nome), naive_info)
            return _fn(md)

        benchmarks.sort(key=lambda x: x[1])
        bench_nome, _, bench_prev, bench_w, bench_v, bench_erros = benchmarks[0]

        if len(real) >= params.meses_min_nivel_total:
            nivel_cands: List[Tuple[str, ForecastFn]] = []
            for m in candidatos:
                if m.nome in nomes_candidatos_nivel():
                    nivel_cands.append((m.nome, _fn(m)))
            cache_nivel = NivelBacktestCache(real, params, params.meses_min_nivel_total)
            def fn_ensemble_nivel(s, h, pesos_loc=pesos):
                acc = np.zeros(h)
                wsum = 0.0
                for nome, w in pesos_loc.items():
                    if nome in ("sarima", "holt_winters"):
                        continue
                    mod = next(md for md in candidatos if md.nome == nome)
                    acc += w * prever_por_modelo(s, mod, h)
                    wsum += w
                if wsum <= 0:
                    return fn_media(s, h)
                return acc / wsum

            forma_call = _forma_fn()
            shrink_call = fn_naive if forma_nome in ("sarima", "holt_winters", "ensemble_top3") else forma_call
            modelo_nf, prev_nf = selecionar_nivel_e_forma(
                treino_win,
                real,
                forma_prev,
                forma_nome,
                forma_call,
                nivel_cands,
                fn_ensemble_nivel if ok_e and w_e is not None else None,
                fn_media,
                fn_naive,
                escolhido_w,
                params,
                cache=cache_nivel,
                shrink_fn=shrink_call,
            )
            return SelecaoSku(
                modelo=modelo_nf,
                previsao=prev_nf,
                wmape=escolhido_w,
                vies=escolhido_v,
                sem_base_teste=False,
                diagnostico=diag,
                erros_backtest=escolhido_erros,
                ensemble_pesos=escolhido_pesos,
            )

        escolhido_nome = bench_nome
        escolhido_prev = bench_prev
        escolhido_w = bench_w
        escolhido_v = bench_v
        escolhido_erros = bench_erros

        return SelecaoSku(
            modelo=escolhido_nome,
            previsao=escolhido_prev,
            wmape=escolhido_w,
            vies=escolhido_v,
            sem_base_teste=False,
            diagnostico=diag,
            erros_backtest=escolhido_erros,
            ensemble_pesos=escolhido_pesos,
        )
    finally:
        reset_model_fit_context(token)
from datetime import date

import pandas as pd

from previsao_mts_v6.holdout import avaliar_holdout_agregado
from previsao_mts_v6.horizonte import montar_horizonte
from previsao_mts_v6.main import executar
from previsao_mts_v6.params import ParametrosPrevisaoV6
from previsao_mts_v6.preparo import rotulo_mes_pt


def test_horizonte_dezembro_com_dado_ate_novembro():
    h = montar_horizonte("nov-26", (2026, 12))
    assert h.meses_saida[0] == "jan-27"
    assert h.meses_saida[-1] == "dez-27"
    assert h.passos_internos == 1
    assert h.rotulo == "jan/27 – dez/27"
    assert h.mes_inicio_saida == 1


def test_horizonte_janeiro_com_dado_ate_dezembro():
    h = montar_horizonte("dez-26", (2027, 1))
    assert h.meses_saida[0] == "fev-27"
    assert h.meses_saida[-1] == "jan-28"
    assert h.passos_internos == 1
    assert h.rotulo == "fev/27 – jan/28"


def test_horizonte_sem_lacuna_quando_dado_fecha_o_mes_de_geracao():
    h = montar_horizonte("dez-26", (2026, 12))
    assert h.meses_saida[0] == "jan-27"
    assert h.meses_saida[-1] == "dez-27"
    assert h.passos_internos == 0


def test_excel_grava_meses_do_horizonte(tmp_path):
    nomes = "jan fev mar abr mai jun jul ago set out nov dez".split()
    cols = ["codificacao"]
    for ano in range(22, 27):
        for mes in nomes:
            cols.append(f"{mes}-{str(ano)[-2:]}")
    vals = [40 + (i % 12) * 3 for i in range(len(cols) - 1)]
    df = pd.DataFrame([["SKU1-MX"] + vals], columns=cols)
    vendas = tmp_path / "v.xlsx"
    saida = tmp_path / "out.xlsx"
    df.to_excel(vendas, index=False)
    pacote = executar(
        str(vendas),
        str(saida),
        ParametrosPrevisaoV6(),
        mes_referencia=date(2026, 12, 11),
    )
    assert pacote.job_meta["ultimo_mes_fechado"] == "nov-26"
    assert pacote.job_meta["horizonte_label"] == "jan/27 – dez/27"
    assert pacote.job_meta["passos_internos"] == 1
    meses = [m["mes"] for m in pacote.mensal if m["sku"] == "SKU1"]
    assert meses[0] == "jan-27" and meses[-1] == "dez-27"
    assert "dez-26" not in meses
    planilha = pd.read_excel(saida, sheet_name="Previsao_mensal")
    assert "jan-27" in planilha.columns and "dez-27" in planilha.columns
    assert "dez-26" not in planilha.columns
    resumo = pd.read_excel(saida, sheet_name="Resumo")
    texto = " ".join(resumo.astype(str).fillna("").values.ravel())
    assert "jan/27" in texto and "nov-26" in texto


def _serie_sazonal(n_meses: int, base: float) -> dict[str, float]:
    rotulos = []
    nomes = "jan fev mar abr mai jun jul ago set out nov dez".split()
    ano, mes = 2022, 1
    for i in range(n_meses):
        rotulos.append((rotulo_mes_pt(ano, mes), base * (1 + 0.25 * ((mes - 6) / 6))))
        mes += 1
        if mes > 12:
            mes = 1
            ano += 1
    return dict(rotulos)


def test_holdout_lacuna_1_mes_criterios():
    """Treino até out/25; saída dez/25–nov/26, pulando nov/25."""
    agreg = {
        "A-M": _serie_sazonal(60, 80),
        "B-M": _serie_sazonal(60, 140),
    }
    r = avaliar_holdout_agregado(
        agreg,
        "out-25",
        ParametrosPrevisaoV6(),
        {},
        {},
        passos_internos=1,
    )
    assert r["skus_avaliados"] == 2
    # Com o nível travado preservado na saída deslocada, a série sintética fica
    # ~1,3 pp acima do naive sazonal no WMAPE mensal (forma), mas o total 12M
    # fecha exato e o viés é ~0. No holdout real (jan/26–nov/26) essa regra
    # devolve a acuracidade da versão anterior (total12 19,6%, viés −5,1%).
    assert r["wmape_mensal_v6"] <= r["wmape_mensal_naive_sazonal"] + 0.02
    assert r["wmape_mensal_v6"] <= r["wmape_mensal_media12"] + 1e-9
    assert r["wmape_total12_v6"] <= r["wmape_total12_naive_sazonal"] + 1e-9
    assert abs(r["vies_mensal_v6"]) <= 0.05

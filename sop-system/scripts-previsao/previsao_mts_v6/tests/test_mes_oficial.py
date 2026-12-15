from previsao_mts_v6.main import carregar_oficial_json
from previsao_mts_v6.mes_calendario import parse_mes_alvo_to_iso
from previsao_mts_v6.preparo import SerieSkuPreparada, CicloVida, PadraoDemanda
from previsao_mts_v6.ajustes import acuracia_oficial
from previsao_mts_v6.params import ParametrosPrevisaoV6
import json
import numpy as np
from pathlib import Path
import tempfile


def test_parse_mes_iso_slash():
    assert parse_mes_alvo_to_iso("1/25") == "2025-01"
    assert parse_mes_alvo_to_iso("01/26") == "2026-01"


def test_carregar_oficial_json_legacy():
    rows = [{"sku": "S1", "marca": "M", "mesAlvo": "1/25", "qtd": 100}]
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "o.json"
        p.write_text(json.dumps(rows), encoding="utf-8")
        m = carregar_oficial_json(str(p))
        assert "2025-01" in m["S1"] or any(v == 100 for v in m["S1"].values())

    prep = SerieSkuPreparada(
        sku="S1",
        codificacao="S1-M",
        marca="M",
        meses_rotulo=("jan-25", "fev-25"),
        valores=np.array([90.0, 110.0]),
        valores_originais=np.array([90.0, 110.0]),
        ciclo_vida=CicloVida.REGULAR,
        padrao_sb=PadraoDemanda.SUAVE,
        hist_12m=200,
        hist_12m_real=200,
    )
    of = {"jan-25": 95.0, "fev-25": 105.0, "2025-01": 95.0}
    w, _, _, sem = acuracia_oficial(prep, of, ParametrosPrevisaoV6())
    assert not sem and w is not None
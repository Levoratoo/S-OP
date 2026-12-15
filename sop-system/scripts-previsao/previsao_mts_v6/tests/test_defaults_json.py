import json
from pathlib import Path

from previsao_mts_v6.params import ParametrosPrevisaoV6

_JSON = Path(__file__).resolve().parents[3] / "shared" / "previsao-v6-defaults.json"


def test_json_compartilhado_igual_ao_params_py():
    gravado = json.loads(_JSON.read_text(encoding="utf-8"))
    assert gravado == ParametrosPrevisaoV6().to_dict()
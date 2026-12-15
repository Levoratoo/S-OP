"""Horizonte de saída: sempre os 12 meses seguintes ao mês de geração."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from .preparo import parse_mes_rotulo, rotulo_mes_pt

_FUSO = ZoneInfo("America/Sao_Paulo")


@dataclass(frozen=True)
class HorizontePrevisao:
    mes_geracao_ano: int
    mes_geracao_mes: int
    ultimo_fechado: str
    meses_saida: tuple[str, ...]
    passos_internos: int
    mes_inicio_saida: int
    rotulo: str


def mes_geracao_sao_paulo(quando: date | None = None) -> tuple[int, int]:
    if quando is None:
        agora = datetime.now(_FUSO)
        return agora.year, agora.month
    return quando.year, quando.month


def parse_mes_referencia(texto: str) -> tuple[int, int]:
    t = (texto or "").strip()
    if len(t) >= 7 and t[4] == "-" and t[:4].isdigit():
        return int(t[:4]), int(t[5:7])
    return parse_mes_rotulo(t)


def _abs_mes(ano: int, mes: int) -> int:
    return ano * 12 + mes


def _de_abs(valor: int) -> tuple[int, int]:
    ano, resto = divmod(valor - 1, 12)
    return ano, resto + 1


def _barra(rotulo: str) -> str:
    nome, ano = rotulo.split("-", 1)
    return f"{nome}/{ano[-2:]}"


def meses_seguintes(rotulo: str, quantidade: int) -> list[str]:
    ano, mes = parse_mes_rotulo(rotulo)
    saida: list[str] = []
    for _ in range(quantidade):
        ano, mes = _de_abs(_abs_mes(ano, mes) + 1)
        saida.append(rotulo_mes_pt(ano, mes))
    return saida


def montar_horizonte(ultimo_fechado: str, mes_geracao: tuple[int, int]) -> HorizontePrevisao:
    """Saída = mês de geração + 1 até mês de geração + 12.

    Meses entre o último dado fechado e o início da saída são passos internos.
    """
    ano_f, mes_f = parse_mes_rotulo(ultimo_fechado)
    ano_g, mes_g = mes_geracao
    inicio = _de_abs(_abs_mes(ano_g, mes_g) + 1)
    cursor = inicio
    saida: list[str] = []
    for _ in range(12):
        saida.append(rotulo_mes_pt(cursor[0], cursor[1]))
        cursor = _de_abs(_abs_mes(cursor[0], cursor[1]) + 1)
    passos = max(0, _abs_mes(inicio[0], inicio[1]) - _abs_mes(ano_f, mes_f) - 1)
    rotulo = f"{_barra(saida[0])} – {_barra(saida[-1])}"
    return HorizontePrevisao(
        mes_geracao_ano=ano_g,
        mes_geracao_mes=mes_g,
        ultimo_fechado=ultimo_fechado,
        meses_saida=tuple(saida),
        passos_internos=passos,
        mes_inicio_saida=inicio[1],
        rotulo=rotulo,
    )

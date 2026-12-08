"""Normalização de rótulos de mês (ISO, PT, mm/aa)."""

from __future__ import annotations

import re
from typing import Tuple

MESES_PT = (
    "jan",
    "fev",
    "mar",
    "abr",
    "mai",
    "jun",
    "jul",
    "ago",
    "set",
    "out",
    "nov",
    "dez",
)


def rotulo_mes_pt(ano: int, mes: int) -> str:
    return f"{MESES_PT[int(mes) - 1]}-{str(int(ano))[-2:]}"


def parse_mes_alvo_to_iso(texto: str) -> str | None:
    t = (texto or "").strip()
    if not t:
        return None
    m_iso = re.fullmatch(r"(\d{4})-(\d{1,2})", t)
    if m_iso:
        y, mo = int(m_iso.group(1)), int(m_iso.group(2))
        if 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}"
    m_slash = re.fullmatch(r"(\d{1,2})\s*/\s*(\d{2,4})", t)
    if m_slash:
        mo, yr = int(m_slash.group(1)), int(m_slash.group(2))
        y = yr if yr >= 100 else 2000 + yr
        if 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}"
    parts = t.lower().replace(" ", "").split("-")
    if len(parts) >= 2:
        mi = next((i for i, n in enumerate(MESES_PT) if n == parts[0][:3]), -1)
        if mi >= 0:
            yr = int(parts[1])
            y = yr if yr >= 100 else 2000 + yr
            return f"{y:04d}-{mi + 1:02d}"
    parts2 = t.lower().split("/")
    if len(parts2) >= 2 and parts2[0][:3] in MESES_PT:
        mi = MESES_PT.index(parts2[0][:3])
        yr = int(parts2[1])
        y = yr if yr >= 100 else 2000 + yr
        return f"{y:04d}-{mi + 1:02d}"
    return None


def iso_to_rotulo_pt(iso: str) -> str | None:
    m = re.fullmatch(r"(\d{4})-(\d{2})", iso.strip())
    if not m:
        return None
    return rotulo_mes_pt(int(m.group(1)), int(m.group(2)))


def mes_alvo_abs(iso: str) -> int:
    m = re.fullmatch(r"(\d{4})-(\d{2})", iso)
    if not m:
        return 0
    return int(m.group(1)) * 12 + int(m.group(2)) - 1


def indexar_oficial_por_rotulo(oficial: dict[str, float]) -> dict[str, float]:
    out: dict[str, float] = {}
    for k, v in oficial.items():
        iso = parse_mes_alvo_to_iso(k)
        if iso:
            out[iso] = v
            rot = iso_to_rotulo_pt(iso)
            if rot:
                out[rot] = v
        out[k] = v
    return out
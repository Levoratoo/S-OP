"""Preparação de séries temporais por SKU (De-Para, zeros, outliers, ciclo de vida, SB, ABC)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from enum import Enum
from typing import Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

import numpy as np
import pandas as pd

from .de_para import MapaDeParaV6, resolver_codigo_atual
from .params import ParametrosPrevisaoV6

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


class CicloVida(str, Enum):
    NOVO = "NOVO"
    REGULAR = "REGULAR"
    INATIVO = "INATIVO"


class PadraoDemanda(str, Enum):
    SUAVE = "SUAVE"
    ERRATICO = "ERRATICO"
    INTERMITENTE = "INTERMITENTE"
    IRREGULAR = "IRREGULAR"


@dataclass
class SerieSkuPreparada:
    sku: str
    codificacao: str
    marca: str
    meses_rotulo: Tuple[str, ...]
    valores: np.ndarray  # winsorizado — só para treino de modelos
    valores_originais: np.ndarray  # real desde a 1ª venda
    flags: List[str] = field(default_factory=list)
    ciclo_vida: CicloVida = CicloVida.REGULAR
    padrao_sb: PadraoDemanda = PadraoDemanda.SUAVE
    classe_abc: str = "C"
    adi: float = 0.0
    cv2: float = 0.0
    hist_12m: float = 0.0  # compat — igual a hist_12m_real
    hist_12m_real: float = 0.0
    meses_com_venda: int = 0
    de_para_bloqueado: bool = False


def extrair_marca_codificacao(codificacao: str) -> Tuple[str, str]:
    texto = (codificacao or "").strip()
    if "-" in texto:
        sku, marca = texto.split("-", 1)
        return sku.strip(), marca.strip()
    return texto, "SEM-MARCA"


def parse_mes_rotulo(rotulo: str) -> Tuple[int, int]:
    return _parse_mes_rotulo_local(rotulo)


def _parse_mes_rotulo_local(rotulo: str) -> Tuple[int, int]:
    partes = rotulo.strip().lower().split("-")
    if len(partes) != 2:
        raise ValueError(f"Mês inválido: {rotulo}")
    meses = {n: i + 1 for i, n in enumerate(MESES_PT)}
    m = meses.get(partes[0][:3])
    if not m:
        raise ValueError(f"Mês inválido: {rotulo}")
    ano = int(partes[1])
    if ano < 100:
        ano = 2000 + ano
    return ano, m


def ordenar_rotulos_mes(rotulos: Iterable[str]) -> List[str]:
    return sorted(set(rotulos), key=lambda r: _parse_mes_rotulo_local(r))


def carregar_vendas_xlsx(caminho: str) -> pd.DataFrame:
    df = pd.read_excel(caminho, sheet_name=0, engine="openpyxl")
    col0 = df.columns[0]
    df = df.rename(columns={col0: "codificacao"})
    return df


def agregar_por_codigo_vigente(
    df: pd.DataFrame,
    mapa_v6: MapaDeParaV6,
    *,
    erros_de_para: Dict[str, str],
) -> Dict[str, Dict[str, float]]:
    mes_cols = [c for c in df.columns if c != "codificacao"]
    saida: Dict[str, Dict[str, float]] = {}
    mapa = mapa_v6.mapa
    blk = mapa_v6.antigos_bloqueados

    for _, row in df.iterrows():
        cod = str(row["codificacao"] or "").strip()
        if not cod:
            continue
        sku_part, _ = extrair_marca_codificacao(cod)
        vigente, invalido = resolver_codigo_atual(sku_part, mapa, blk)
        if invalido or sku_part.upper() in blk:
            erros_de_para[cod] = "Ciclo ou aresta inválida no De-Para"
            continue
        marca = extrair_marca_codificacao(cod)[1]
        chave = f"{vigente}-{marca}" if marca else vigente
        bucket = saida.setdefault(chave, {})
        for col in mes_cols:
            rotulo = str(col).strip()
            try:
                _parse_mes_rotulo_local(rotulo)
            except ValueError:
                continue
            val = row[col]
            if pd.isna(val):
                val = 0.0
            bucket[rotulo] = bucket.get(rotulo, 0.0) + float(val)
    return saida


def ultimo_mes_completo(
    rotulos: Sequence[str],
    *,
    mes_corrente_incompleto: str | None = None,
    data_referencia: date | None = None,
) -> str:
    if data_referencia is not None:
        mes_corrente_incompleto = rotulo_mes_pt(data_referencia.year, data_referencia.month)
    ordenados = ordenar_rotulos_mes(rotulos)
    if not ordenados:
        raise ValueError("Sem meses")
    if mes_corrente_incompleto and ordenados[-1] == mes_corrente_incompleto:
        return ordenados[-2] if len(ordenados) >= 2 else ordenados[-1]
    return ordenados[-1]


def zero_fill_desde_primeira_venda(
    valores_por_mes: Mapping[str, float], rotulos_ordenados: Sequence[str]
) -> np.ndarray:
    arr = np.zeros(len(rotulos_ordenados), dtype=float)
    idx_map = {r: i for i, r in enumerate(rotulos_ordenados)}
    for rotulo, val in valores_por_mes.items():
        if rotulo in idx_map:
            arr[idx_map[rotulo]] = float(val or 0.0)
    return arr


def recortar_desde_primeira_venda(
    rotulos: Sequence[str], serie: np.ndarray
) -> Tuple[Tuple[str, ...], np.ndarray]:
    positivos = np.where(serie > 0)[0]
    if len(positivos) == 0:
        return tuple(rotulos), serie
    primeiro = int(positivos[0])
    return tuple(rotulos[primeiro:]), serie[primeiro:].copy()


def winsorizar_iqr(valores: np.ndarray, mult: float = 1.5) -> Tuple[np.ndarray, bool]:
    positivos = valores[valores > 0]
    if len(positivos) < 4:
        return valores.copy(), False
    q1, q3 = np.percentile(positivos, [25, 75])
    iqr = q3 - q1
    if iqr <= 0:
        return valores.copy(), False
    lim_inf = max(0.0, q1 - mult * iqr)
    lim_sup = q3 + mult * iqr
    saida = valores.copy()
    alterou = False
    for i, v in enumerate(saida):
        if v <= 0:
            continue
        if v < lim_inf:
            saida[i] = lim_inf
            alterou = True
        elif v > lim_sup:
            saida[i] = lim_sup
            alterou = True
    return saida, alterou


def idade_meses_desde_primeira_venda(serie: np.ndarray) -> int:
    idx = np.where(serie > 0)[0]
    if len(idx) == 0:
        return 0
    return len(serie) - int(idx[0])


def classificar_ciclo_vida(serie_real: np.ndarray, params: ParametrosPrevisaoV6) -> CicloVida:
    """INATIVO antes de NOVO; NOVO = idade desde a primeira venda < N meses."""
    if len(serie_real) == 0 or np.all(serie_real <= 0):
        return CicloVida.INATIVO
    ultimos = serie_real[-params.meses_inativo_sem_venda :]
    if len(ultimos) >= params.meses_inativo_sem_venda and np.all(ultimos <= 0):
        return CicloVida.INATIVO
    idade = idade_meses_desde_primeira_venda(serie_real)
    if idade < params.meses_item_novo:
        return CicloVida.NOVO
    return CicloVida.REGULAR


def sintetos_boylan(serie: np.ndarray) -> Tuple[PadraoDemanda, float, float]:
    positivos = serie[serie > 0]
    n = len(serie)
    if len(positivos) == 0:
        return PadraoDemanda.IRREGULAR, float(n), 0.0
    adi = n / len(positivos)
    media = float(np.mean(positivos))
    cv2 = float(np.var(positivos, ddof=0) / (media**2)) if media > 0 else 0.0
    if adi < 1.32 and cv2 < 0.49:
        padrao = PadraoDemanda.SUAVE
    elif adi >= 1.32 and cv2 < 0.49:
        padrao = PadraoDemanda.INTERMITENTE
    elif adi < 1.32 and cv2 >= 0.49:
        padrao = PadraoDemanda.ERRATICO
    else:
        padrao = PadraoDemanda.IRREGULAR
    return padrao, adi, cv2


def classificar_abc(volumes: Mapping[str, float]) -> Dict[str, str]:
    ordenado = sorted(volumes.items(), key=lambda x: x[1], reverse=True)
    total = sum(v for _, v in ordenado)
    if total <= 0:
        return {k: "C" for k, _ in ordenado}
    acum = 0.0
    classes: Dict[str, str] = {}
    for sku, vol in ordenado:
        acum += vol
        pct = acum / total
        if pct <= 0.80:
            classes[sku] = "A"
        elif pct <= 0.95:
            classes[sku] = "B"
        else:
            classes[sku] = "C"
    return classes


def preparar_series(
    vendas_agregadas: Mapping[str, Mapping[str, float]],
    params: ParametrosPrevisaoV6,
    erros_de_para: Mapping[str, str] | None = None,
    *,
    data_referencia: date | None = None,
) -> Tuple[List[SerieSkuPreparada], str]:
    todos_meses: set[str] = set()
    for meses in vendas_agregadas.values():
        todos_meses.update(meses.keys())
    rotulos_full = ordenar_rotulos_mes(todos_meses)
    if not rotulos_full:
        raise ValueError("Nenhum mês de histórico encontrado na base de vendas")
    ultimo_fechado = ultimo_mes_completo(rotulos_full, data_referencia=data_referencia)
    # Exclui meses após o último fechado no eixo
    rotulos_full = [r for r in rotulos_full if _parse_mes_rotulo_local(r) <= _parse_mes_rotulo_local(ultimo_fechado)]

    volumes_12m: Dict[str, float] = {}
    preparadas: List[SerieSkuPreparada] = []

    for cod, meses in vendas_agregadas.items():
        sku, marca = extrair_marca_codificacao(cod)
        flags: List[str] = []
        if erros_de_para and cod in erros_de_para:
            flags.append("DEPARA_ERRO")

        orig_full = zero_fill_desde_primeira_venda(meses, rotulos_full)
        rotulos, orig = recortar_desde_primeira_venda(rotulos_full, orig_full)
        win, out_flag = winsorizar_iqr(orig, params.winsor_iqr_mult)
        if out_flag:
            flags.append("OUTLIER_WINSOR")

        hist_real = float(np.sum(orig[-12:])) if len(orig) >= 12 else float(np.sum(orig))
        volumes_12m[cod] = hist_real
        cv = classificar_ciclo_vida(orig, params)
        if cv == CicloVida.INATIVO:
            flags.append("INATIVO")
        padrao, adi, cv2 = sintetos_boylan(orig)
        meses_venda = int(np.sum(orig > 0))
        preparadas.append(
            SerieSkuPreparada(
                sku=sku,
                codificacao=cod,
                marca=marca,
                meses_rotulo=tuple(rotulos),
                valores=win,
                valores_originais=orig,
                flags=flags,
                ciclo_vida=cv,
                padrao_sb=padrao,
                adi=adi,
                cv2=cv2,
                hist_12m=hist_real,
                hist_12m_real=hist_real,
                meses_com_venda=meses_venda,
                de_para_bloqueado="DEPARA_ERRO" in flags,
            )
        )

    abc = classificar_abc(volumes_12m)
    for s in preparadas:
        s.classe_abc = abc.get(s.codificacao, "C")

    return preparadas, ultimo_fechado
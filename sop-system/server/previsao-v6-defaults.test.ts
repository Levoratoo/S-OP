import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CAMPOS_PARAMETRO_V6,
  GRUPOS_PARAMETRO_V6,
  PREVISAO_V6_DEFAULTS,
  mergePrevisaoV6Parametros,
} from "@shared/previsaoV6Defaults";

function defaultsDoPython(): Record<string, unknown> {
  const raw = execFileSync(
    "python3",
    [
      "-c",
      "import json; from previsao_mts_v6.params import ParametrosPrevisaoV6; print(json.dumps(ParametrosPrevisaoV6().to_dict()))",
    ],
    {
      cwd: path.resolve("scripts-previsao"),
      encoding: "utf8",
      timeout: 20000,
    }
  );
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("defaults da previsão v6", () => {
  it("o objeto TS é igual ao params.py, chave a chave", () => {
    const py = defaultsDoPython();
    expect(Object.keys(PREVISAO_V6_DEFAULTS).sort()).toEqual(Object.keys(py).sort());
    expect(PREVISAO_V6_DEFAULTS).toEqual(py);
  });

  it("a tela cobre todas as chaves", () => {
    expect(CAMPOS_PARAMETRO_V6.map(c => c.key).sort()).toEqual(
      Object.keys(PREVISAO_V6_DEFAULTS).sort()
    );
    expect(GRUPOS_PARAMETRO_V6.flatMap(g => g.keys).sort()).toEqual(
      Object.keys(PREVISAO_V6_DEFAULTS).sort()
    );
  });

  it("o merge preenche chaves ausentes e preserva as gravadas", () => {
    const merged = mergePrevisaoV6Parametros({
      lag_previsao_oficial: 1,
      ratio_total_max: 2.5,
      observacao_local: "manter",
    });
    expect(merged.lag_previsao_oficial).toBe(1);
    expect(merged.ratio_total_max).toBe(2.5);
    expect(merged.observacao_local).toBe("manter");
    expect(merged.regra_item_novo).toBe("repete_realizado");
    expect(merged.margem_nivel).toBe(0.1);
    expect(merged.margem_nivel_tendencia).toBe(0.2);
    expect(merged.ratio_max_total_novo_vs_realizado).toBe(1.5);
    expect(merged.trava_item_curto).toBe("limitar");
    expect(merged.meses_min_nivel_novo).toBe(3);
  });
});
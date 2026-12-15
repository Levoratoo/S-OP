import { describe, expect, it } from "vitest";
import {
  escolherCicloDoMes,
  escolherCicloRecenteDoMes,
  colunasGradeMts,
  faixaPvVsRe,
  filtrarGradeExcecoes,
  interpretarColunaProjecao,
  mesEhExcecao,
  mesesFuturosGrade,
  skuEhExcecao,
  mesesPassadosGrade,
  periodoAnoContraAno,
  pvVsRe,
  deduplicarMtsJitoPorSku,
  resolverPrevistoMes,
  somarPrevistoHistorico,
  serieEstatisticaDeLinhas,
  skuDaPrevisaoJob,
  somaPeriodo,
  variacaoAno,
  type MesExcecao,
} from "@shared/grade-colab";

describe("grade MTS", () => {
  it("deixa uma linha por SKU e não soma a duplicata", () => {
    const linhas = [
      { id: 2, sku: "80.01.000372", planoColab: "JITO", qtde: 100 },
      { id: 1, sku: "80.01.000372", planoColab: "MTS", qtde: 100 },
      { id: 4, sku: "80.01.000809", planoColab: "MTS", qtde: 40 },
      { id: 3, sku: "80.01.000809", planoColab: "MTS", qtde: 40 },
      { id: 5, sku: "CRM-1", planoColab: "CRM", qtde: 7 },
    ];
    const antes = linhas.filter(item => item.planoColab !== "CRM").reduce((soma, item) => soma + item.qtde, 0);
    const unicos = deduplicarMtsJitoPorSku(linhas);
    const skus = unicos.filter(item => item.planoColab !== "CRM").map(item => item.sku);
    expect(skus).toEqual(["80.01.000372", "80.01.000809"]);
    expect(unicos.find(item => item.sku === "80.01.000372")?.planoColab).toBe("MTS");
    expect(unicos.find(item => item.sku === "80.01.000372")?.id).toBe(1);
    const depois = unicos.filter(item => item.planoColab !== "CRM").reduce((soma, item) => soma + item.qtde, 0);
    expect(antes).toBe(280);
    expect(depois).toBe(140);
    expect(unicos.some(item => item.planoColab === "CRM")).toBe(true);
  });

  it("soma o previsto histórico no SKU vigente e prefere a fonte oficial", () => {
    const mapa = somarPrevistoHistorico([
      { sku: "80.01.000372", chave: "2026-11", qtd: 10, fonte: "outra" },
      { sku: "80.01.000372", chave: "2026-11", qtd: 4, fonte: "seed_tml_rateado" },
      { sku: "80.01.000372", chave: "2026-11", qtd: 6, fonte: "seed_tml_rateado" },
      { sku: "80.01.000809", chave: "2026-10", qtd: 3, fonte: "legado" },
    ]);
    expect(mapa["80.01.000372"]["2026-11"]).toBe(10);
    expect(mapa["80.01.000809"]["2026-10"]).toBe(3);
  });

  it("usa o histórico quando o mês não tem foto congelada", () => {
    const celula = resolverPrevistoMes({
      sku: "80.01.000372",
      foto: null,
      historico: { porSku: { "80.01.000372": 34 } },
      ciclo: null,
      jobs: [{ jobId: 9, porSku: { "80.01.000372": 1 } }],
    });
    expect(celula).toMatchObject({ valor: 34, origem: "historico" });
  });

  it("compara janeiro até o mês do ciclo, no ano do ciclo e no anterior", () => {
    const periodo = periodoAnoContraAno(2026, 11);
    expect(periodo.rotuloAtual).toBe("jan–nov/26");
    expect(periodo.rotuloAnterior).toBe("jan–nov/25");
    expect(variacaoAno(45200, 40210).tipo).toBe("valor");
    if (variacaoAno(45200, 40210).tipo === "valor") {
      expect(variacaoAno(45200, 40210)).toMatchObject({ tipo: "valor" });
      const pct = (variacaoAno(45200, 40210) as { pct: number }).pct;
      expect(pct).toBeCloseTo((45200 / 40210 - 1) * 100, 4);
      expect(pct).toBeGreaterThan(0);
    }
    const queda = variacaoAno(80, 100);
    expect(queda.tipo).toBe("valor");
    if (queda.tipo === "valor") expect(queda.pct).toBeCloseTo(-20, 6);
    expect(variacaoAno(10, 0)).toEqual({ tipo: "novo" });
    expect(variacaoAno(0, 0)).toEqual({ tipo: "vazio" });
    expect(somaPeriodo([10, 20, 30, 99], 3)).toBe(60);
  });

  it("PV vs RE usa a foto quando existe e não inventa previsto", () => {
    expect(pvVsRe(80, 100)).toBe(80);
    expect(pvVsRe(0, null)).toBeNull();
    expect(pvVsRe(10, 0)).toBeNull();
    expect(faixaPvVsRe(100)).toBe("verde");
    expect(faixaPvVsRe(80)).toBe("amarelo");
    expect(faixaPvVsRe(40)).toBe("vermelho");
    expect(faixaPvVsRe(null)).toBe("neutro");

    const ciclo = { id: 4, anoInicio: 2026, mesInicio: 8 };
    const cobrindo = escolherCicloDoMes({ ano: 2026, mes: 11 }, [ciclo, { id: 2, anoInicio: 2025, mesInicio: 11 }]);
    expect(cobrindo?.id).toBe(4);
    expect(cobrindo?.indice).toBe(2);
    expect(escolherCicloDoMes({ ano: 2024, mes: 1 }, [ciclo])).toBeNull();
  });

  it("ordena SKU, descrição, YoY, passados e futuros", () => {
    const ids = colunasGradeMts(2026, 11).map(coluna => coluna.id);
    expect(ids.slice(0, 3)).toEqual(["sku", "descricao", "yoy"]);
    expect(ids[3]).toBe("2026-1-realizado");
    expect(ids[4]).toBe("2026-1-previsto");
    expect(ids[5]).toBe("2026-1-aderencia");
    expect(mesesPassadosGrade(2026, 11)).toHaveLength(11);
    expect(mesesFuturosGrade(2026, 11)[0]).toEqual({ ano: 2026, mes: 12 });
    const futuro = ids.filter(id => id.startsWith("2026-12-"));
    expect(futuro).toEqual(["2026-12-aa", "2026-12-prev", "2026-12-colab"]);
    expect(ids.at(-1)).toBe("total");
    expect(colunasGradeMts(2026, 12).some(coluna => coluna.grupo === "futuro" && coluna.id.startsWith("2027-1-"))).toBe(
      true
    );
  });

  it("marca exceção pela faixa e trata previsto zero", () => {
    const estoura = { realizado: 125, base: 100 };
    expect(mesEhExcecao(estoura, 20)).toBe(true);
    expect(mesEhExcecao(estoura, 30)).toBe(false);
    expect(mesEhExcecao(estoura, 50)).toBe(false);
    expect(mesEhExcecao({ realizado: 5, base: 0 }, 30)).toBe(true);
    expect(mesEhExcecao({ realizado: 0, base: 0 }, 30)).toBe(false);
    expect(mesEhExcecao({ realizado: 10, base: 8 }, 20)).toBe(true);
    expect(mesEhExcecao({ realizado: 10, base: null }, 30)).toBe(false);
    expect(
      skuEhExcecao(
        [
          { realizado: 0, base: 0 },
          { realizado: 80, base: 100 },
        ],
        30
      )
    ).toBe(false);
    expect(
      skuEhExcecao(
        [
          { realizado: 0, base: 0 },
          { realizado: 80, base: 100 },
        ],
        15
      )
    ).toBe(true);
  });

  it("escolhe a base na ordem foto, ciclo e job", () => {
    const foto = { cicloId: 4, porSku: { A: 10 } };
    const ciclo = { cicloId: 13, status: "EM_COLABORACAO", porSku: { A: 20, B: 0 } };
    const jobs = [
      { jobId: 20, porSku: { A: 30, C: 7 } },
      { jobId: 18, porSku: { A: 40, D: 5 } },
    ];
    expect(resolverPrevistoMes({ sku: "A", foto, ciclo, jobs })).toMatchObject({
      valor: 10,
      origem: "foto",
      rotulo: "Foto congelada do ciclo #4",
    });
    expect(resolverPrevistoMes({ sku: "Z", foto, ciclo, jobs })).toMatchObject({ valor: 0, origem: "foto" });
    const semFoto = resolverPrevistoMes({ sku: "A", foto: null, ciclo, jobs });
    expect(semFoto).toMatchObject({
      valor: 20,
      origem: "ciclo",
      rotulo: "Previsão do ciclo #13 (não congelado)",
    });
    expect(resolverPrevistoMes({ sku: "B", foto: null, ciclo, jobs })).toMatchObject({ valor: 0, origem: "ciclo" });
    expect(resolverPrevistoMes({ sku: "C", foto: null, ciclo, jobs })).toMatchObject({
      valor: 7,
      origem: "job",
      rotulo: "Estatística job #20",
    });
    expect(resolverPrevistoMes({ sku: "D", foto: null, ciclo: null, jobs })).toMatchObject({
      valor: 5,
      origem: "job",
      rotulo: "Estatística job #18",
    });
    expect(resolverPrevistoMes({ sku: "E", foto: null, ciclo: null, jobs })).toBeNull();
    expect(resolverPrevistoMes({ sku: "A", foto: null, ciclo: { ...ciclo, status: "APROVADO" }, jobs })?.rotulo).toBe(
      "Previsão do ciclo #13 (aprovado, sem foto)"
    );
  });

  it("o ciclo da base é o mais recente que cobre o mês, nunca o ciclo atual", () => {
    const ciclos = [
      { id: 3, anoInicio: 2025, mesInicio: 12 },
      { id: 4, anoInicio: 2025, mesInicio: 11 },
      { id: 10, anoInicio: 2026, mesInicio: 1 },
      { id: 15, anoInicio: 2026, mesInicio: 11 },
    ];
    const janeiro = escolherCicloRecenteDoMes({ ano: 2026, mes: 1 }, ciclos, 15);
    expect(janeiro?.id).toBe(4);
    expect(janeiro?.indice).toBe(1);
    expect(escolherCicloRecenteDoMes({ ano: 2026, mes: 1 }, ciclos, 4)?.id).toBe(3);
    expect(escolherCicloRecenteDoMes({ ano: 2024, mes: 1 }, ciclos, 15)).toBeNull();
  });

  it("lê a estatística do melhor modelo do job e ignora código que não é SKU", () => {
    expect(interpretarColunaProjecao("jan/2026_HOLT_WINTERS")).toEqual({ ano: 2026, mes: 1, metodo: "HOLT_WINTERS" });
    expect(interpretarColunaProjecao("jan-26_MEDIA_SIMPLES")?.ano).toBe(2026);
    expect(skuDaPrevisaoJob("80.01.000001-ADIDAS")).toBe("80.01.000001");
    expect(skuDaPrevisaoJob("MTS-Adidas-Automatica")).toBeNull();
    const serie = serieEstatisticaDeLinhas([
      {
        Codigo: "80.01.000001-ADIDAS",
        MELHOR_CENARIO: "Holt_Winters",
        "jan/2026_HOLT_WINTERS": 12,
        "jan/2026_MEDIA_SIMPLES": 99,
        "fev/2026_HOLT_WINTERS": 0,
      },
      {
        Codigo: "MTS-Adidas-Automatica",
        MELHOR_CENARIO: "ENSEMBLE",
        "jan/2026_ENSEMBLE": 500,
      },
    ]);
    expect(serie["80.01.000001"]).toEqual({ "2026-1": 12, "2026-2": 0 });
    expect(serie["MTS-ADIDAS-AUTOMATICA"]).toBeUndefined();
  });
});

describe("filtro de exceções da grade", () => {
  const linhas = [
    linha("80.01.000372", "Envelope 2017", [{ realizado: 125, base: 100 }]),
    linha("80.01.000809", "Envelope Pijama", [{ realizado: 100, base: 100 }]),
    linha("80.01.000846", "Sacola PP", [{ realizado: 10, base: null }]),
    linha("80.01.000847", "Envelope PP", [{ realizado: 5, base: 0 }]),
  ];

  it("com o filtro ligado, o N é o número de linhas exibidas", () => {
    const em30 = filtrarGradeExcecoes({
      itens: linhas,
      busca: "",
      texto: texto,
      meses: item => item.meses,
      faixaPct: 30,
      soExcecoes: true,
    });
    expect(em30.excecoes.map(item => item.sku)).toEqual(["80.01.000847"]);
    expect(em30.visiveis).toHaveLength(em30.excecoes.length);
    expect(em30.visiveis).toEqual(em30.excecoes);

    const em20 = filtrarGradeExcecoes({
      itens: linhas,
      busca: "",
      texto: texto,
      meses: item => item.meses,
      faixaPct: 20,
      soExcecoes: true,
    });
    expect(em20.visiveis.map(item => item.sku)).toEqual(["80.01.000372", "80.01.000847"]);
    expect(em20.visiveis).toHaveLength(em20.excecoes.length);
  });

  it("a busca restringe antes da exceção e o N acompanha", () => {
    const aberto = filtrarGradeExcecoes({
      itens: linhas,
      busca: "envelope",
      texto: texto,
      meses: item => item.meses,
      faixaPct: 20,
      soExcecoes: false,
    });
    expect(aberto.buscados.map(item => item.sku)).toEqual(["80.01.000372", "80.01.000809", "80.01.000847"]);
    expect(aberto.visiveis).toHaveLength(3);

    const fechado = filtrarGradeExcecoes({
      itens: linhas,
      busca: "envelope",
      texto: texto,
      meses: item => item.meses,
      faixaPct: 20,
      soExcecoes: true,
    });
    expect(fechado.visiveis.map(item => item.sku)).toEqual(["80.01.000372", "80.01.000847"]);
    expect(fechado.visiveis).toHaveLength(fechado.excecoes.length);
    expect(fechado.excecoes.every(item => item.texto.toLowerCase().includes("envelope"))).toBe(true);
  });
});

function texto(item: { sku: string; texto: string }) {
  return `${item.sku} ${item.texto}`;
}

function linha(sku: string, nome: string, meses: MesExcecao[]) {
  return { id: sku, sku, texto: nome, meses };
}

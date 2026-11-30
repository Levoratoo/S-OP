import { describe, expect, it } from "vitest";
import { ordenarProdutosDoNegocio, parearCalculosProdutos, parseCalculosDeal } from "@shared/calculo-deal";
import { CONFIG_PIPEDRIVE_PADRAO } from "@shared/pipedrive-config";
import { configPadraoParaTeste, extrairLinhasExportacao, type PacotePipedrive } from "@shared/pipedrive-crm";

describe("parser do Número do Cálculo", () => {
  it("separa vírgula, ponto e vírgula e espaço, e tira o espaço em volta da barra", () => {
    expect(parseCalculosDeal("57929/1, 57931/1").tokens).toEqual(["57929/1", "57931/1"]);
    expect(parseCalculosDeal("57929/1;57931/2").tokens).toEqual(["57929/1", "57931/2"]);
    expect(parseCalculosDeal("57929/1 57931/1").tokens).toEqual(["57929/1", "57931/1"]);
    expect(parseCalculosDeal("57929 / 1 e 57931/1").tokens).toEqual(["57929/1", "57931/1"]);
    expect(parseCalculosDeal("57929/1, 57931/1").invalido).toBe(false);
  });

  it("campo vazio não é inválido e texto sem xxxxx/x é", () => {
    expect(parseCalculosDeal("")).toEqual({ tokens: [], invalido: false, original: "" });
    expect(parseCalculosDeal("   ").invalido).toBe(false);
    expect(parseCalculosDeal("abc")).toMatchObject({ tokens: [], invalido: true, original: "abc" });
    expect(parseCalculosDeal("61888\n61889").invalido).toBe(true);
    expect(parseCalculosDeal("57929/1 abc").tokens).toEqual(["57929/1"]);
    expect(parseCalculosDeal("57929/1 abc").invalido).toBe(true);
  });
});

describe("pareamento produto a produto", () => {
  it("casa o primeiro cálculo com o primeiro produto", () => {
    const pareado = parearCalculosProdutos("57929/1, 57931/1", 2);
    expect(pareado.calculos).toEqual(["57929/1", "57931/1"]);
    expect(pareado.alertas).toEqual([]);
  });

  it("um produto e um cálculo não gera alerta", () => {
    expect(parearCalculosProdutos("57929/1", 1)).toEqual({
      calculos: ["57929/1"],
      alertas: [],
    });
  });

  it("produto sem par, cálculo sobrando, vazio e formato inválido", () => {
    const faltando = parearCalculosProdutos("57929/1", 2);
    expect(faltando.calculos).toEqual(["57929/1", null]);
    expect(faltando.alertas.map(alerta => alerta.detalhe)).toEqual(["Cálculo faltando para o produto 2"]);

    const sobra = parearCalculosProdutos("57929/1, 57931/1", 1);
    expect(sobra.calculos).toEqual(["57929/1"]);
    expect(sobra.alertas[0]?.tipo).toBe("excedente");
    expect(sobra.alertas[0]?.detalhe).toContain("57931/1");

    expect(parearCalculosProdutos("", 2)).toEqual({
      calculos: [null, null],
      alertas: [],
    });

    const invalido = parearCalculosProdutos("abc", 1);
    expect(invalido.calculos).toEqual([null]);
    expect(invalido.alertas).toEqual([{ tipo: "invalido", detalhe: "abc" }]);
  });

  it("ordena por order_nr, depois pela ordem da API e por fim pelo id do vínculo", () => {
    const ordenados = ordenarProdutosDoNegocio([
      { sku: "segundo", orderNr: 2, vinculoId: 10 },
      { sku: "sem-ordem-b", orderNr: null, vinculoId: 1 },
      { sku: "primeiro", orderNr: 1, vinculoId: 99 },
      { sku: "sem-ordem-a", orderNr: null, vinculoId: 50 },
    ]);
    expect(ordenados.map(item => item.sku)).toEqual(["primeiro", "segundo", "sem-ordem-b", "sem-ordem-a"]);

    const empate = ordenarProdutosDoNegocio([
      { sku: "b", orderNr: 1, vinculoId: 8 },
      { sku: "a", orderNr: 1, vinculoId: 3 },
    ]);
    expect(empate.map(item => item.sku)).toEqual(["a", "b"]);
  });

  it("na extração, o 1º produto recebe o 1º cálculo mesmo com id de vínculo maior", () => {
    const campo = CONFIG_PIPEDRIVE_PADRAO.campos.calculo;
    const pacote: PacotePipedrive = {
      deals: [
        {
          id: 13891,
          title: "Diamantes Lingerie",
          pipeline_id: 6,
          status: "open",
          label_ids: [3257],
          custom_fields: { [campo]: "57929/1, 57931/1" },
        },
      ],
      dealProducts: [
        { id: 90, deal_id: 13891, product_id: 2, name: "80.06.001474", order_nr: 2, item_price: 1.14, quantity: 20000 },
        { id: 10, deal_id: 13891, product_id: 1, name: "80.06.001473", order_nr: 1, item_price: 1.05, quantity: 20000 },
      ],
      products: [
        { id: 1, code: "80.06.001473", name: "Sacola automática" },
        { id: 2, code: "80.06.001474", name: "SKU genérico" },
      ],
      organizations: [],
      users: [],
      stages: [],
      pipelines: [],
      dealFields: [{ key: campo, name: "Número do Cálculo (Deal)" }],
      productFields: [],
    };
    const linhas = extrairLinhasExportacao(pacote, configPadraoParaTeste()).linhas;
    const porSku = Object.fromEntries(linhas.map(linha => [linha.codigoProduto, linha.calculo]));
    expect(porSku["80.06.001473"]).toBe("57929/1");
    expect(porSku["80.06.001474"]).toBe("57931/1");
  });
});

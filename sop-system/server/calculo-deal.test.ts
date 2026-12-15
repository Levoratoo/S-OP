import { describe, expect, it } from "vitest";
import {
  calculoDoComentario,
  ordenarProdutosDoNegocio,
  parearCalculosProdutos,
  parseCalculosDeal,
} from "@shared/calculo-deal";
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

  it("aceita orçamento sem /x e não acrescenta /1", () => {
    expect(parseCalculosDeal("52883").tokens).toEqual(["52883"]);
    expect(parseCalculosDeal("52883\n52877").tokens).toEqual(["52883", "52877"]);
    expect(parseCalculosDeal("54456, 54457").tokens).toEqual(["54456", "54457"]);
    expect(parseCalculosDeal("52883/1 52877").tokens).toEqual(["52883/1", "52877"]);
    expect(parseCalculosDeal("52883 / 2").tokens).toEqual(["52883/2"]);
    expect(parseCalculosDeal("52883-54456").tokens).toEqual(["52883", "54456"]);
    expect(parseCalculosDeal("52883, 12, 54456").tokens).toEqual(["52883", "54456"]);
    expect(parseCalculosDeal("52883, 12, 54456").invalido).toBe(false);
  });

  it("campo vazio não é inválido; texto sem número válido é", () => {
    expect(parseCalculosDeal("")).toEqual({ tokens: [], invalido: false, original: "" });
    expect(parseCalculosDeal("   ").invalido).toBe(false);
    expect(parseCalculosDeal("abc")).toMatchObject({ tokens: [], invalido: true, original: "abc" });
    expect(parseCalculosDeal("12")).toMatchObject({ tokens: [], invalido: false });
    expect(parseCalculosDeal("57929/1 abc").tokens).toEqual(["57929/1"]);
    expect(parseCalculosDeal("57929/1 abc").invalido).toBe(false);
    const misto = parseCalculosDeal("52883\n54054/1, 54456");
    expect(misto.tokens).toEqual(["52883", "54054/1", "54456"]);
    expect(misto.invalido).toBe(false);
  });

  it("aceita os 4 valores que ainda geravam formato inválido", () => {
    const comBarra = parseCalculosDeal("55006 | 55006 | 55007");
    expect(comBarra.tokens).toEqual(["55006", "55006", "55007"]);
    expect(comBarra.invalido).toBe(false);

    const dois = parseCalculosDeal("54284 | 54285");
    expect(dois.tokens).toEqual(["54284", "54285"]);
    expect(dois.invalido).toBe(false);

    const tamanhos = parseCalculosDeal("55425 - P / 55426 - M");
    expect(tamanhos.tokens).toEqual(["55425", "55426"]);
    expect(tamanhos.invalido).toBe(false);

    const opcao = parseCalculosDeal("55062/ Opção 1");
    expect(opcao.tokens).toEqual(["55062/1"]);
    expect(opcao.invalido).toBe(false);
    expect(parseCalculosDeal("55062/ Op 2").tokens).toEqual(["55062/2"]);
    expect(parseCalculosDeal("55425 - GG / 55426 - PP").tokens).toEqual(["55425", "55426"]);

    expect(parearCalculosProdutos("55006 | 55006 | 55007", 3).alertas).toEqual([]);
    expect(parearCalculosProdutos("54284 | 54285", 2).calculos).toEqual(["54284", "54285"]);
    expect(parearCalculosProdutos("55425 - P / 55426 - M", 2).calculos).toEqual(["55425", "55426"]);
    expect(parearCalculosProdutos("55062/ Opção 1", 1).calculos).toEqual(["55062/1"]);
  });

  it("não parte quantidade com milhar e só aceita cálculo inequívoco no comentário", () => {
    expect(parseCalculosDeal("16.250 à Brito").tokens).toEqual([]);
    expect(parseCalculosDeal("1.000.000").tokens).toEqual([]);
    expect(parseCalculosDeal("16.250\n55269/2").tokens).toEqual(["55269/2"]);
    expect(calculoDoComentario("16.250 à Brito")).toBe("");
    expect(calculoDoComentario("1.000.000")).toBe("");
    expect(calculoDoComentario("55187/1 ok")).toBe("55187/1");
    expect(calculoDoComentario("55187")).toBe("55187");
    expect(calculoDoComentario("250")).toBe("");
  });
});

describe("pareamento produto a produto", () => {
  it("casa o primeiro cálculo com o primeiro produto", () => {
    const pareado = parearCalculosProdutos("57929/1, 57931/1", 2);
    expect(pareado.calculos).toEqual(["57929/1", "57931/1"]);
    expect(pareado.alertas).toEqual([]);
  });

  it("no deal 168257 o 54054/1 da linha 4 fica no produto 4", () => {
    const campo = "52883\n54456\n52877\n54054/1";
    const pareado = parearCalculosProdutos(campo, 4);
    expect(pareado.calculos).toEqual(["52883", "54456", "52877", "54054/1"]);
    expect(pareado.alertas).toEqual([]);
    expect(pareado.calculos[3]).toBe("54054/1");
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

  it("na extração do 168257, o 4º produto recebe 54054/1 sem deslocar os números sem barra", () => {
    const campo = CONFIG_PIPEDRIVE_PADRAO.campos.calculo;
    const pacote: PacotePipedrive = {
      deals: [
        {
          id: 168257,
          title: "Deal 168257",
          pipeline_id: 6,
          status: "open",
          label_ids: [3257],
          custom_fields: { [campo]: "52883\n54456\n52877\n54054/1" },
        },
      ],
      dealProducts: [1, 2, 3, 4].map(ordem => ({
        id: 100 + ordem,
        deal_id: 168257,
        product_id: ordem,
        name: `80.06.00000${ordem}`,
        order_nr: ordem,
        item_price: 1,
        quantity: 10,
      })),
      products: [1, 2, 3, 4].map(ordem => ({
        id: ordem,
        code: `80.06.00000${ordem}`,
        name: `Produto ${ordem}`,
      })),
      organizations: [],
      users: [],
      stages: [],
      pipelines: [],
      dealFields: [{ key: campo, name: "Número do Cálculo (Deal)" }],
      productFields: [],
    };
    const linhas = extrairLinhasExportacao(pacote, configPadraoParaTeste()).linhas.sort((a, b) =>
      a.codigoProduto.localeCompare(b.codigoProduto)
    );
    expect(linhas.map(linha => linha.calculo)).toEqual(["52883", "54456", "52877", "54054/1"]);
  });

  it("no deal 187395 a quantidade do comentário não toma o lugar do cálculo", () => {
    const campo = CONFIG_PIPEDRIVE_PADRAO.campos.calculo;
    const pacote: PacotePipedrive = {
      deals: [
        {
          id: 187395,
          title: "Pimpolho",
          pipeline_id: 6,
          status: "open",
          label_ids: [3257],
          custom_fields: { [campo]: "55269/2" },
        },
      ],
      dealProducts: [
        {
          id: 1,
          deal_id: 187395,
          product_id: 1,
          name: "80.06.001000",
          order_nr: 1,
          item_price: 1,
          quantity: 16250,
          comments: "16.250 à Brito",
        },
      ],
      products: [{ id: 1, code: "80.06.001000", name: "Pimpolho" }],
      organizations: [],
      users: [],
      stages: [],
      pipelines: [],
      dealFields: [{ key: campo, name: "Número do Cálculo (Deal)" }],
      productFields: [],
    };
    const linhas = extrairLinhasExportacao(pacote, configPadraoParaTeste()).linhas;
    expect(linhas[0]?.calculo).toBe("55269/2");
  });
});

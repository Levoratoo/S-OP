/**
 * Número do Cálculo (Deal) do Pipedrive.
 * A chave padrão do custom field é `38adbe9b848685584d240665b6b8e6e9477bdf35`
 * (`PIPEDRIVE_FIELD_CALCULO`). O texto traz um cálculo por produto, nesta ordem.
 *
 * Ordenação dos produtos de `/deals/{id}/products`:
 * 1. `order_nr` quando o vínculo traz o campo (a API v2 também aceita `order`);
 * 2. senão a ordem em que a API devolveu a lista;
 * 3. desempate pelo id do vínculo deal-product.
 * Produto desabilitado não entra na fila.
 */

/**
 * Número de 3+ dígitos, com opção `/x` opcional.
 * `52883` fica `52883`. `52883 / 2` vira `52883/2`. O hífen não entra no token: é separador.
 */
const TOKEN_CALCULO = /\d{3,}(?:\s*\/\s*\d+)?/g;

export type ParseCalculosDeal = {
  tokens: string[];
  invalido: boolean;
  original: string;
};

function textoCampo(raw: unknown): string {
  if (raw == null) return "";
  if (typeof raw === "string" || typeof raw === "number") return String(raw);
  if (typeof raw === "object" && "value" in raw) return textoCampo((raw as { value?: unknown }).value);
  return "";
}

/** Tira os tokens na ordem. Formato inválido só quando sobra texto que não é número. */
export function parseCalculosDeal(raw: unknown): ParseCalculosDeal {
  const original = textoCampo(raw).replace(/\r/g, "").trim();
  if (!original) return { tokens: [], invalido: false, original: "" };
  const tokens = Array.from(original.matchAll(TOKEN_CALCULO), item => item[0].replace(/\s+/g, ""));
  const resto = original
    .replace(TOKEN_CALCULO, " ")
    .replace(/\s+e\s+/gi, " ")
    .replace(/[,;\n\t\-–—]+/g, " ")
    .replace(/\b\d{1,2}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { tokens, invalido: resto.length > 0, original };
}

export type ProdutoOrdenavel = {
  orderNr?: number | null;
  vinculoId: number;
};

/** `order_nr` primeiro; sem ele, a ordem da API; empate no id do vínculo. */
export function ordenarProdutosDoNegocio<T extends ProdutoOrdenavel>(itens: T[]): T[] {
  return itens
    .map((item, indiceApi) => ({ item, indiceApi }))
    .sort((a, b) => {
      const ordemA = numeroOrdem(a.item.orderNr);
      const ordemB = numeroOrdem(b.item.orderNr);
      if (ordemA != null && ordemB != null && ordemA !== ordemB) return ordemA - ordemB;
      if (ordemA != null && ordemB != null) return a.item.vinculoId - b.item.vinculoId;
      if (ordemA != null && ordemB == null) return -1;
      if (ordemA == null && ordemB != null) return 1;
      if (a.indiceApi !== b.indiceApi) return a.indiceApi - b.indiceApi;
      return a.item.vinculoId - b.item.vinculoId;
    })
    .map(entrada => entrada.item);
}

function numeroOrdem(valor: number | null | undefined): number | null {
  if (valor == null || !Number.isFinite(valor)) return null;
  return valor;
}

export type AlertaPareamento =
  | { tipo: "faltando"; detalhe: string; produto: number }
  | { tipo: "excedente"; detalhe: string }
  | { tipo: "invalido"; detalhe: string };

/**
 * cálculo[i] vai para o produto[i], sem deslocar. Campo vazio não gera alerta.
 * Texto que não é número gera alerta e, se houver tokens válidos, eles ainda são usados.
 */
export function parearCalculosProdutos(campo: unknown, quantidadeProdutos: number): {
  calculos: Array<string | null>;
  alertas: AlertaPareamento[];
} {
  const parsed = parseCalculosDeal(campo);
  const calculos: Array<string | null> = Array.from({ length: quantidadeProdutos }, () => null);
  const alertas: AlertaPareamento[] = [];
  if (!parsed.original) return { calculos, alertas };
  if (parsed.invalido) {
    alertas.push({ tipo: "invalido", detalhe: parsed.original });
  }
  if (!parsed.tokens.length) return { calculos, alertas };
  parsed.tokens.forEach((token, indice) => {
    if (indice < quantidadeProdutos) calculos[indice] = token;
  });
  for (let indice = parsed.tokens.length; indice < quantidadeProdutos; indice++) {
    alertas.push({
      tipo: "faltando",
      produto: indice + 1,
      detalhe: `Cálculo faltando para o produto ${indice + 1}`,
    });
  }
  if (parsed.tokens.length > quantidadeProdutos) {
    const sobra = parsed.tokens.slice(quantidadeProdutos);
    alertas.push({
      tipo: "excedente",
      detalhe: `Cálculos excedentes ignorados: ${sobra.join(", ")}`,
    });
  }
  return { calculos, alertas };
}

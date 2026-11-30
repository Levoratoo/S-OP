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
 * Número de 3+ dígitos solto, com opção opcional.
 * `52883` fica `52883`. `52883 / 2` vira `52883/2`. `55062/ Opção 1` vira `55062/1`.
 * `16.250` e `1.000.000` não viram token: o ponto ou a vírgula grudados em dígito
 * marcam milhar ou decimal. Barra seguida de texto (P, M, G) não é sufixo.
 */
function regexToken(): RegExp {
  const numero = "(?<![\\d.,])(\\d{3,})(?![.,]\\d)";
  return new RegExp(
    `${numero}\\s*\\/\\s*(?:op[cçÇ][aãÃ]o|op)\\s*(\\d+)|${numero}\\s*\\/\\s*(\\d+)|${numero}`,
    "gi"
  );
}

/**
 * Cálculo no comentário do vínculo: só um número de 5 dígitos ou mais,
 * sem ponto ou vírgula de milhar/decimal colados, com /N opcional.
 * `16.250 à Brito` não conta. `55187/1 ok` vira `55187/1`.
 */
export function calculoDoComentario(raw: unknown): string {
  const texto = textoCampo(raw).replace(/\r/g, "").trim();
  if (!texto) return "";
  const match = texto.match(
    /(?<![\d.,])(\d{5,})(?![.,]\d)(?:\s*\/\s*(?:(?:op[cçÇ][aãÃ]o|op)\s*)?(\d+))?/i
  );
  if (!match) return "";
  return match[2] ? `${match[1]}/${match[2]}` : match[1];
}

function normalizarToken(match: RegExpMatchArray): string {
  if (match[1] && match[2]) return `${match[1]}/${match[2]}`;
  if (match[3] && match[4]) return `${match[3]}/${match[4]}`;
  return match[5] ?? "";
}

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

/**
 * Tira os tokens na ordem. Texto descritivo (P, M, G, GG, PP, letras) não gera alerta.
 * Formato inválido só quando não há nenhum número de 3 dígitos ou mais.
 */
export function parseCalculosDeal(raw: unknown): ParseCalculosDeal {
  const original = textoCampo(raw).replace(/\r/g, "").trim();
  if (!original) return { tokens: [], invalido: false, original: "" };
  const tokens = Array.from(original.matchAll(regexToken()), normalizarToken).filter(Boolean);
  const resto = original
    .replace(regexToken(), " ")
    .replace(/\s+e\s+/gi, " ")
    .replace(/[|,;\n\t\-–—/]+/g, " ")
    .replace(/\b\d{1,2}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { tokens, invalido: tokens.length === 0 && resto.length > 0, original };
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
 * Texto descritivo é ignorado. O alerta de formato só sai quando não há número válido.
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

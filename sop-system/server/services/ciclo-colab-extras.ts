/**
 * Completa o arquivo de Colaboração Comercial (Passo a Passo):
 * PV-MTO, CRM, PVxCRM, Resumo R$, Base Ciclo, MTO Variação, RFS, AA/Prev/Real.
 */
import { and, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  getCicloComercial,
  getDb,
  listCicloComercialItens,
  monthEffectiveQty,
  sumItemMonths,
} from "../db";
import {
  carteiraPedidos,
  cicloComercialItens,
  ciclosComerciais,
  familias,
  faturamento,
  gestorMarca,
  gestores,
  marcas,
  produtos,
  type InsertCicloComercialItem,
} from "../../drizzle/schema";
import { loadDeParaMap, resolveCodigoAtual } from "./de-para-map";
import {
  apostaGenericaSemOrcamentoDeveBloquear,
  chaveAgregacaoCrm,
  isCrmSkuCodigoValido,
  precoChaveCrm,
  textoPareceSkuGenerico,
} from "@shared/crm-import-helpers";
import { ensureProdutoFromCrmImport } from "./crm-produto-auto";
import { carteiraPvAbertoWhere } from "./carteira-pv-aberto";
import {
  cicloHorizonCalendar,
  cicloHorizonIndexFromCalendar,
  cicloHorizonIsoDate,
} from "@shared/ciclo-horizon";
import {
  consolidadoQtd,
  consolidadoTipoComercial,
  consolidadoTipoLinha,
  consolidadoTp,
  consolidadoValorTotal,
  resolveConsolidadoRelatorio,
  type ConsolidadoRelatorio,
} from "@shared/consolidado-arquivo";
import { resolveProdutoFamilia } from "@shared/produto-familia";
import { resolveGestorPorMarca } from "@shared/gestor-marca-resolve";
import { precoCadastroProduto, precoUnitario4, resolveValorVendaUnitario } from "@shared/preco-unitario";
import { isCicloSomenteLeitura } from "@shared/ciclo-status";
import {
  buildCarteiraPrecoPorSkuFromEntregas,
  precoOrigemPvLabel,
  resolvePvPrecoUnitarioComOrigem,
  type PrecoOrigemPv,
} from "@shared/pv-preco-fallback";
import { buildPvMtoPivotLinesFromEntregas, pvMtoHorizonMonthLabel } from "@shared/pv-mto-pivot";
import { buildCarteiraErpSkuMetaMap, listCarteiraPvEntregas } from "./carteira-pv-entregas";
import { loadFaturamentoSkuMeta } from "./seed-from-faturamento";
import { resolveSkuDisplayMeta } from "@shared/carteira-sku-display";

const MES_KEYS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12"] as const;

function toNum(v: unknown) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "0").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function emptyMeses(): Record<(typeof MES_KEYS)[number], string> {
  return {
    m1: "0",
    m2: "0",
    m3: "0",
    m4: "0",
    m5: "0",
    m6: "0",
    m7: "0",
    m8: "0",
    m9: "0",
    m10: "0",
    m11: "0",
    m12: "0",
  };
}

/** Competência da carteira é data de calendário (mysql DATE em meia-noite UTC). */
export function competenciaYearMonth(value: unknown): { year: number; month: number } | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1 };
  }
  const s = String(value ?? "").trim();
  const iso = s.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]) };
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return { year: parsed.getUTCFullYear(), month: parsed.getUTCMonth() + 1 };
}

export async function loadProdutoMaps() {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const [rows, familyRows, managerRows, managerBrandRows, marcaRows] = await Promise.all([
    db.select().from(produtos),
    db.select({ id: familias.id, nome: familias.nome }).from(familias),
    db
      .select({ id: gestores.id, nome: gestores.nome })
      .from(gestores)
      .where(eq(gestores.ativo, true)),
    db
      .select({ marcaId: gestorMarca.marcaId, gestorId: gestorMarca.gestorId })
      .from(gestorMarca)
      .where(eq(gestorMarca.ativo, true)),
    db.select({ id: marcas.id, nome: marcas.nome }).from(marcas),
  ]);
  const byId = new Map(rows.map(p => [p.id, p]));
  const byCode = new Map<string, (typeof rows)[number]>();
  for (const p of rows) {
    if (p.codItem) byCode.set(p.codItem.trim().toUpperCase(), p);
    if (p.codigo) byCode.set(p.codigo.trim().toUpperCase(), p);
  }
  const familyById = new Map(familyRows.map(row => [row.id, row.nome]));
  const managerById = new Map(managerRows.map(row => [row.id, row.nome]));
  const managerByBrandId = new Map<number, string>();
  for (const relation of managerBrandRows) {
    const manager = managerById.get(relation.gestorId);
    if (manager) managerByBrandId.set(relation.marcaId, manager);
  }
  const gestorByMarcaNome = new Map<string, string>();
  for (const marca of marcaRows) {
    const gestor = managerByBrandId.get(marca.id);
    if (gestor && marca.nome) gestorByMarcaNome.set(normKey(marca.nome), gestor);
  }
  const dimensionsByProductId = new Map(
    rows.map(product => [
      product.id,
      {
        familia:
          (product.familiaId ? familyById.get(product.familiaId) ?? null : null) ||
          resolveProdutoFamilia(product) ||
          null,
        gestor:
          resolveGestorPorMarca(product.marca, gestorByMarcaNome) ||
          (product.marcaId ? managerByBrandId.get(product.marcaId) ?? null : null),
      },
    ])
  );
  return { byId, byCode, dimensionsByProductId };
}

export async function syncPvFromCarteira(cicloId: number, opts?: { ajusteAdmin?: boolean }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new TRPCError({ code: "NOT_FOUND", message: "Ciclo não encontrado." });

  if (ciclo.status === "CONSENSO" && !opts?.ajusteAdmin) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Ciclo em CONSENSO não recebe sync automático de PV. Ajuste só com admin.",
    });
  }
  if (isCicloSomenteLeitura(ciclo.status)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Ciclo aprovado ou congelado não recebe atualização da carteira.",
    });
  }

  const { byId, byCode, dimensionsByProductId } = await loadProdutoMaps();
  const pedidos = await db
    .select()
    .from(carteiraPedidos)
    .where(carteiraPvAbertoWhere());
  const entregasDb = await listCarteiraPvEntregas();
  const erpSkuMeta = buildCarteiraErpSkuMetaMap(entregasDb);
  const fatLookup = await loadPrecoEGestorFaturamento();
  const carteiraPrecoPorSku = buildCarteiraPrecoPorSkuFromEntregas(
    entregasDb.map(e => ({
      sku: e.sku,
      precoUnitario: toNum(e.precoUnitario),
      quantidade: toNum(e.quantidade),
      receitaBruta: toNum(e.receitaBruta),
    }))
  );

  // A aba PV MTO é a carteira de PV em aberto (pedidos Liberado + PRG), não a previsão estatística.
  await db
    .delete(cicloComercialItens)
    .where(
      and(eq(cicloComercialItens.cicloId, cicloId), eq(cicloComercialItens.planoColab, "PV_MTO"))
    );

  type PvLine = {
    pedidoCodigo: string;
    sku: string;
    descricao: string | null;
    marca: string | null;
    linha: string | null;
    tipoEstoque: "MTS" | "MTO";
    precoUnitario: number;
    precoOrigem: PrecoOrigemPv;
    receitaBruta: number;
    quantidade: number;
    familia: string | null;
    gestor: string | null;
    meses: number[];
  };
  const lines: PvLine[] = [];
  const skusSemCadastro = new Set<string>();

  let pedidosForaDoCiclo = 0;
  let pedidosNoCiclo = 0;

  const pivotFromEntregas =
    entregasDb.length > 0
      ? buildPvMtoPivotLinesFromEntregas(
          entregasDb.map(e => ({
            codigo: e.codigo,
            sku: e.sku,
            precoUnitario: toNum(e.precoUnitario),
            anoEnt: e.anoEnt,
            mesEnt: e.mesEnt,
            quantidade: toNum(e.quantidade),
            receitaBruta: toNum(e.receitaBruta),
          })),
          ciclo.anoInicio,
          ciclo.mesInicio
        )
      : [];

  let faturamentoMeta = new Map<string, { descricao: string; marca: string | null; tipoNegocio: string | null }>();

  if (pivotFromEntregas.length > 0) {
    const missing = pivotFromEntregas
      .map(p => p.sku.trim().toUpperCase())
      .filter(sku => sku && !byCode.has(sku));
    if (missing.length) faturamentoMeta = await loadFaturamentoSkuMeta([...new Set(missing)]);

    for (const pivot of pivotFromEntregas) {
      const skuKey = pivot.sku.trim().toUpperCase();
      const prod = byCode.get(skuKey);
      if (!prod) skusSemCadastro.add(pivot.sku);
      const fat = !prod ? faturamentoMeta.get(skuKey) : undefined;
      const erp = erpSkuMeta.get(skuKey);
      const display = resolveSkuDisplayMeta(prod, erp, fat ? { descricao: fat.descricao, marca: fat.marca, tipo: fat.tipoNegocio } : undefined);
      const precoRes = resolvePvPrecoUnitarioComOrigem({
        erpPreco: pivot.precoUnitario,
        receitaBruta: pivot.receitaTotal,
        quantidade: pivot.quantidadeTotal,
        sku: pivot.sku,
        cadastroPreco: prod ? precoCadastroProduto(prod) : undefined,
        carteiraPrecoPorSku,
        faturamento12mPorSku: fatLookup.precoBySku,
      });
      if (precoRes.preco <= 0 && precoRes.origem === "erp") {
        console.warn(`[pv-sync] SKU ${pivot.sku} pedido ${pivot.numPedido} sem preço após fallbacks`);
      } else if (precoRes.origem !== "erp") {
        console.info(
          `[pv-sync] ${pivot.sku} pedido ${pivot.numPedido}: preço ${precoRes.preco} (${precoOrigemPvLabel(precoRes.origem)})`
        );
      }
      pedidosNoCiclo += 1;
      lines.push({
        pedidoCodigo: pivot.numPedido,
        sku: pivot.sku,
        descricao: display.descricao,
        marca: display.marca,
        linha: prod?.linha ?? null,
        tipoEstoque: prod?.tipoEstoque === "MTO" ? "MTO" : "MTS",
        precoUnitario: precoRes.preco,
        precoOrigem: precoRes.origem,
        receitaBruta:
          precoRes.origem === "erp" || precoRes.origem === "receita_linha"
            ? pivot.receitaTotal
            : Math.round(pivot.quantidadeTotal * precoRes.preco * 100) / 100,
        quantidade: pivot.quantidadeTotal,
        familia: prod ? dimensionsByProductId.get(prod.id)?.familia ?? null : null,
        gestor: prod ? dimensionsByProductId.get(prod.id)?.gestor ?? null : null,
        meses: pivot.meses,
      });
    }
  } else {
    for (const ped of pedidos) {
      const prod = byId.get(ped.produtoId);
      if (!prod) continue;
      const sku = (prod.codItem || prod.codigo || "").trim();
      if (!sku) continue;
      const ym = competenciaYearMonth(ped.competencia);
      if (!ym) continue;
      const idx = cicloHorizonIndexFromCalendar(ciclo.anoInicio, ciclo.mesInicio, ym.year, ym.month);
      if (idx == null) {
        pedidosForaDoCiclo += 1;
        continue;
      }
      pedidosNoCiclo += 1;

      const meses = Array(12).fill(0);
      meses[idx] = toNum(ped.quantidade);
      const qtd = toNum(ped.quantidade);
      const precoRes = resolvePvPrecoUnitarioComOrigem({
        erpPreco: resolveValorVendaUnitario(precoCadastroProduto(prod), toNum(ped.receitaBruta), qtd),
        receitaBruta: toNum(ped.receitaBruta),
        quantidade: qtd,
        sku,
        cadastroPreco: precoCadastroProduto(prod),
        carteiraPrecoPorSku,
        faturamento12mPorSku: fatLookup.precoBySku,
      });
      lines.push({
        pedidoCodigo: String(ped.codigo || "").trim() || sku,
        sku,
        descricao: prod.descricao || prod.nome || null,
        marca: prod.marca,
        linha: prod.linha,
        tipoEstoque: prod.tipoEstoque === "MTO" ? "MTO" : "MTS",
        precoUnitario: precoRes.preco,
        precoOrigem: precoRes.origem,
        receitaBruta: toNum(ped.receitaBruta),
        quantidade: qtd,
        familia: dimensionsByProductId.get(prod.id)?.familia ?? null,
        gestor: dimensionsByProductId.get(prod.id)?.gestor ?? null,
        meses,
      });
    }
  }

  const itens: InsertCicloComercialItem[] = [];
  for (const line of lines) {
    const meses = emptyMeses();
    let total = 0;
    for (let i = 0; i < 12; i++) {
      const q = Math.round(line.meses[i] * 100) / 100;
      meses[MES_KEYS[i]] = String(q);
      total += q;
    }
    if (total <= 0) continue;
    itens.push({
      cicloId,
      planoColab: "PV_MTO",
      sku: line.sku,
      descricao: line.descricao,
      marca: line.marca,
      linha: line.linha,
      tipoEstoque: line.tipoEstoque,
      tipoMarcaLinha: `${line.tipoEstoque}-${line.marca || "SEM-MARCA"}-${line.linha || "SEM-LINHA"}`,
      projetar: false,
      qtdeTotalEstatistica: "0",
      valorVendaSnapshot: precoUnitario4(line.precoUnitario > 0 ? line.precoUnitario : 0),
      familiaSnapshot: line.familia,
      gestorSnapshot: line.gestor,
      crmCard: line.pedidoCodigo,
      crmTipo: line.precoOrigem !== "erp" ? `preco:${line.precoOrigem}` : null,
      ...meses,
      qtdeColaborada: String(Math.round(total * 100) / 100),
      origem: "PV",
    });
  }

  for (let i = 0; i < itens.length; i += 200) {
    await db.insert(cicloComercialItens).values(itens.slice(i, i + 200));
  }

  return {
    itensCriados: itens.length,
    pedidosLidos: pedidos.length,
    pedidosNoCiclo,
    pedidosForaDoCiclo,
    skusSemCadastro: skusSemCadastro.size,
  };
}

/** Recarrega PV MTO em todo ciclo que ainda aceita edição. */
export type PvMtoGradeRow = {
  marca: string | null;
  codItem: string;
  descricao: string | null;
  tipo: string | null;
  precoUnitario: number;
  precoOrigem?: PrecoOrigemPv | null;
  numPedido: string;
  meses: number[];
  quantidadeTotal: number;
  receitaTotal: number;
};

/** Grade pivot PV MTO (pedido × SKU × preço) a partir dos itens persistidos no ciclo. */
export async function getPvMtoPivotGrade(cicloId: number) {
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");
  const itens = await listCicloComercialItens(cicloId, "PV_MTO");
  const { byCode } = await loadProdutoMaps();
  const erpSkuMeta = buildCarteiraErpSkuMetaMap(await listCarteiraPvEntregas());

  const horizonLabels = Array.from({ length: 12 }, (_, i) =>
    pvMtoHorizonMonthLabel(ciclo.anoInicio, ciclo.mesInicio, i)
  );

  const rows: PvMtoGradeRow[] = itens
    .map(item => {
      const meses = MES_KEYS.map(k => toNum(item[k]));
      const preco = toNum(item.valorVendaSnapshot);
      const qty = meses.reduce((s, v) => s + v, 0);
      const prod = byCode.get((item.sku || "").trim().toUpperCase());
      const precoOrigemRaw = (item.crmTipo || "").trim();
      const precoOrigem = precoOrigemRaw.startsWith("preco:")
        ? (precoOrigemRaw.slice(6) as PrecoOrigemPv)
        : null;
      const erp = erpSkuMeta.get((item.sku || "").trim().toUpperCase());
      const display = resolveSkuDisplayMeta(prod, erp, null);
      return {
        marca: item.marca ?? display.marca ?? null,
        codItem: item.sku,
        descricao: item.descricao ?? display.descricao ?? null,
        tipo: display.tipo ?? prod?.tipoNegocio ?? null,
        precoUnitario: preco,
        precoOrigem,
        numPedido: String(item.crmCard || "").trim(),
        meses,
        quantidadeTotal: Math.round(qty * 100) / 100,
        receitaTotal: Math.round(qty * preco * 100) / 100,
      };
    })
    .filter(r => r.quantidadeTotal > 0)
    .sort((a, b) => {
      const ma = (a.marca || "").localeCompare(b.marca || "", "pt-BR");
      if (ma) return ma;
      const sk = a.codItem.localeCompare(b.codItem, "pt-BR");
      if (sk) return sk;
      return a.numPedido.localeCompare(b.numPedido, "pt-BR");
    });

  const monthTotals = Array(12).fill(0);
  let grandQty = 0;
  let grandRs = 0;
  for (const row of rows) {
    grandQty += row.quantidadeTotal;
    grandRs += row.receitaTotal;
    for (let i = 0; i < 12; i++) monthTotals[i] += row.meses[i];
  }

  return {
    horizonLabels,
    rows,
    monthTotals: monthTotals.map(v => Math.round(v * 100) / 100),
    grandQuantidade: Math.round(grandQty * 100) / 100,
    grandReceita: Math.round(grandRs * 100) / 100,
  };
}

export async function syncPvFromCarteiraEmCiclosAbertos() {
  const db = await getDb();
  if (!db) return [];
  const ciclos = await db
    .select({ id: ciclosComerciais.id, status: ciclosComerciais.status })
    .from(ciclosComerciais);
  const resultados: Array<{ cicloId: number; itensCriados: number; pedidosLidos: number }> = [];
  for (const ciclo of ciclos) {
    if (isCicloSomenteLeitura(ciclo.status) || ciclo.status === "CONSENSO") continue;
    const synced = await syncPvFromCarteira(ciclo.id);
    resultados.push({
      cicloId: ciclo.id,
      itensCriados: synced.itensCriados,
      pedidosLidos: synced.pedidosLidos,
    });
  }
  return resultados;
}

export type CrmImportRow = {
  sku: string;
  descricao?: string;
  marca?: string;
  card?: string;
  cliente?: string;
  gestor?: string;
  temperatura?: string;
  tipo?: string;
  orcamento?: number;
  /** Token xxxxx/x do produto. A sync do Pipedrive preenche; o Excel pode omitir. */
  calculo?: string;
  /** Layout TI: data de faturamento / competência da linha. */
  dataFaturamento?: string;
  /** Layout TI: quantidade do mês da linha. */
  qtdMes?: number;
  valorVenda?: number;
  modalidade?: string;
  tipoNegocio?: string;
  m1?: number;
  m2?: number;
  m3?: number;
  m4?: number;
  m5?: number;
  m6?: number;
  m7?: number;
  m8?: number;
  m9?: number;
  m10?: number;
  m11?: number;
  m12?: number;
};

function juntarCalculos(atual: string, novo: string | undefined): string {
  const texto = (novo || "").trim();
  if (!texto) return atual;
  const partes = atual ? atual.split(", ").filter(Boolean) : [];
  if (!partes.includes(texto)) partes.push(texto);
  return partes.join(", ").slice(0, 500);
}

function normalizeCrmTipo(raw: string): string {
  const t = raw
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  if (t.includes("APOSTA")) return "APOSTA";
  if (t.includes("OPORTUNIDADE")) return "OPORTUNIDADE";
  if (t.includes("COLABORACAO") || t.includes("COLABORA")) return "COLABORACAO";
  return t;
}

function parseCrmCompetencia(raw: string | undefined): Date | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const asNum = Number(s);
  if (Number.isFinite(asNum) && asNum > 20000 && asNum < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(asNum));
    return epoch;
  }
  const iso = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3] ?? 1));
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (br) return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type ImportCrmOptions = {
  /**
   * Pipedrive: aposta genérica sem número de cálculo entra com alerta.
   * O Excel continua bloqueando quando a opção não é passada.
   */
  permitirApostaGenericaSemOrcamento?: boolean;
  /** Devolve os itens e não grava. A sync do Pipedrive grava na própria transação. */
  somenteMontar?: boolean;
};

export async function substituirCargaCrmDoCiclo(
  runner: {
    delete: (table: typeof cicloComercialItens) => {
      where: (clause: SQL | undefined) => PromiseLike<unknown>;
    };
    insert: (table: typeof cicloComercialItens) => {
      values: (vals: InsertCicloComercialItem[]) => PromiseLike<unknown>;
    };
  },
  cicloId: number,
  itens: InsertCicloComercialItem[]
) {
  await runner
    .delete(cicloComercialItens)
    .where(
      and(
        eq(cicloComercialItens.cicloId, cicloId),
        eq(cicloComercialItens.planoColab, "CRM"),
        eq(cicloComercialItens.origem, "CRM")
      )
    );
  for (let i = 0; i < itens.length; i += 200) {
    await runner.insert(cicloComercialItens).values(itens.slice(i, i + 200));
  }
}

export async function importCrmParaCiclo(
  cicloId: number,
  rows: CrmImportRow[],
  options?: ImportCrmOptions
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");

  const { byCode, dimensionsByProductId } = await loadProdutoMaps();
  const dePara = await loadDeParaMap();

  const erros: string[] = [];
  const avisos: string[] = [];
  const skusCriados: string[] = [];

  type Agg = {
    sku: string;
    skuRaw: string;
    descricao?: string;
    marca?: string;
    card?: string;
    cliente?: string;
    gestor?: string;
    crmTipo: string;
    crmTemperatura: string;
    crmModalidade: string;
    crmTipoNegocio: string;
    orcamento: number;
    calculo: string;
    valorVenda: number;
    meses: number[];
  };
  const byKey = new Map<string, Agg>();
  let foraHorizonte = 0;

  for (const row of rows) {
    const skuRaw = (row.sku || "").trim();
    if (!skuRaw) {
      erros.push("Linha sem Produto/SKU");
      continue;
    }
    const sku = resolveCodigoAtual(skuRaw, dePara);
    if (!isCrmSkuCodigoValido(sku)) {
      avisos.push(`${skuRaw}: sem código SKU válido (NN.NN.NNNNNN); linha ignorada`);
      continue;
    }
    const crmTipo = normalizeCrmTipo(row.tipo || "");
    const crmTemperatura = (row.temperatura || "")
      .trim()
      .toUpperCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "");
    if (!["COLABORACAO", "APOSTA", "OPORTUNIDADE"].includes(crmTipo)) {
      erros.push(`${skuRaw}: tipo deve ser Colaboração, Aposta ou Oportunidade`);
      continue;
    }
    if (crmTemperatura && !["QUENTE", "MORNO", "FRIO"].includes(crmTemperatura)) {
      erros.push(`${skuRaw}: temperatura deve ser Quente, Morno ou Frio`);
      continue;
    }

    const precoInformado = toNum(row.valorVenda);
    const key = chaveAgregacaoCrm(sku, crmTipo, precoInformado);
    if (!byKey.has(key)) {
      byKey.set(key, {
        sku,
        skuRaw,
        descricao: row.descricao,
        marca: row.marca,
        card: row.card,
        cliente: row.cliente,
        gestor: row.gestor,
        crmTipo,
        crmTemperatura,
        crmModalidade: (row.modalidade || "").trim(),
        crmTipoNegocio: (row.tipoNegocio || "").trim(),
        orcamento: 0,
        calculo: "",
        valorVenda: Number(precoChaveCrm(precoInformado)),
        meses: Array(12).fill(0),
      });
    }
    const agg = byKey.get(key)!;
    agg.orcamento += toNum(row.orcamento);
    agg.calculo = juntarCalculos(agg.calculo, row.calculo);
    if (row.marca) agg.marca = row.marca;
    if (row.gestor) agg.gestor = row.gestor;
    if (row.descricao) agg.descricao = row.descricao;
    if (row.card) agg.card = row.card;
    if (row.cliente) agg.cliente = row.cliente;
    if (crmTemperatura && !agg.crmTemperatura) agg.crmTemperatura = crmTemperatura;
    if (row.modalidade?.trim()) agg.crmModalidade = row.modalidade.trim();
    if (row.tipoNegocio?.trim()) agg.crmTipoNegocio = row.tipoNegocio.trim();

    let hasMonthCols = false;
    for (let i = 0; i < 12; i++) {
      const q = toNum(row[MES_KEYS[i]]);
      if (q > 0) {
        hasMonthCols = true;
        agg.meses[i] += q;
      }
    }
    if (!hasMonthCols) {
      const qMes = toNum(row.qtdMes);
      const d = parseCrmCompetencia(row.dataFaturamento);
      if (qMes > 0 && d) {
        const idx = cicloHorizonIndexFromCalendar(
          ciclo.anoInicio,
          ciclo.mesInicio,
          d.getFullYear(),
          d.getMonth() + 1
        );
        if (idx == null) {
          foraHorizonte += 1;
          avisos.push(`${skuRaw}: data ${row.dataFaturamento} fora do horizonte do ciclo`);
        } else {
          agg.meses[idx] += qMes;
        }
      } else if (qMes > 0) {
        avisos.push(`${skuRaw}: Qtd Mês sem Data de Faturamento válida`);
      }
    }
  }

  const itens: InsertCicloComercialItem[] = [];
  for (const agg of Array.from(byKey.values())) {
    let prod = byCode.get(agg.sku.toUpperCase()) || byCode.get(agg.skuRaw.toUpperCase());
    if (!prod) {
      const ensured = await ensureProdutoFromCrmImport({
        sku: agg.sku,
        descricao: agg.descricao,
        marca: agg.marca,
        gestor: agg.gestor,
        valorVenda: agg.valorVenda,
        tipoNegocioExcel: agg.crmTipoNegocio,
      });
      if (ensured.produto) {
        prod = ensured.produto;
        byCode.set(agg.sku.toUpperCase(), prod);
        if (ensured.created) skusCriados.push(agg.sku);
      } else {
        erros.push(`SKU não cadastrado: ${agg.skuRaw}`);
        continue;
      }
    }
    const generic = textoPareceSkuGenerico(agg.sku, prod.descricao);
    if (generic && agg.crmTipo === "COLABORACAO") {
      erros.push(`${agg.sku}: colaboração não pode usar SKU genérico; classifique como Aposta`);
      continue;
    }
    if (
      apostaGenericaSemOrcamentoDeveBloquear(
        generic,
        agg.crmTipo,
        agg.orcamento,
        options?.permitirApostaGenericaSemOrcamento
      )
    ) {
      erros.push(`${agg.sku}: aposta com SKU genérico exige orçamento`);
      continue;
    }
    if (generic && agg.crmTipo === "APOSTA" && agg.orcamento <= 0) {
      avisos.push(`${agg.sku}: aposta com SKU genérico sem número de cálculo (importada com alerta)`);
    }
    const meses = emptyMeses();
    let total = 0;
    for (let i = 0; i < 12; i++) {
      const q = Math.round(agg.meses[i] * 100) / 100;
      meses[MES_KEYS[i]] = String(q);
      total += q;
    }
    if (total <= 0) {
      erros.push(`${agg.sku}: informe volume (Qtd Mês + Data ou m1–m12)`);
      continue;
    }

    itens.push({
      cicloId,
      planoColab: "CRM",
      sku: agg.sku,
      descricao: agg.descricao || prod.descricao || prod.nome || null,
      marca: (prod.marca || "").trim() || (agg.marca || "").trim() || null,
      linha: prod.linha,
      tipoEstoque: (prod.tipoEstoque || "MTS") as "MTS" | "MTO",
      tipoMarcaLinha: `${prod.tipoEstoque || "MTS"}-${prod.marca || "SEM-MARCA"}-${prod.linha || "SEM-LINHA"}`,
      projetar: false,
      qtdeTotalEstatistica: "0",
      ...meses,
      qtdeColaborada: String(Math.round(total * 100) / 100),
      valorVendaSnapshot: precoUnitario4(agg.valorVenda || precoCadastroProduto(prod)),
      familiaSnapshot: dimensionsByProductId.get(prod.id)?.familia ?? null,
      gestorSnapshot:
        agg.gestor?.trim() ||
        dimensionsByProductId.get(prod.id)?.gestor ||
        null,
      crmCard: agg.card?.trim() || null,
      crmTipo: agg.crmTipo,
      crmTemperatura: agg.crmTemperatura || null,
      crmModalidade: agg.crmModalidade || null,
      crmTipoNegocio: agg.crmTipoNegocio || null,
      crmCliente: agg.cliente?.trim() || null,
      crmOrcamento: String(agg.orcamento),
      crmCalculo: agg.calculo || null,
      origem: "CRM",
    });
  }

  const resumo = {
    itensCriados: itens.length,
    skusCriados,
    erros: erros.slice(0, 100),
    avisos: avisos.slice(0, 50),
    foraHorizonte,
    ...(options?.somenteMontar ? { itens } : {}),
  };
  if (!itens.length || options?.somenteMontar) return resumo;

  await db.transaction(async tx => {
    await substituirCargaCrmDoCiclo(tx, cicloId, itens);
  });

  return resumo;
}

export async function getPvVsCrmDetalhado(cicloId: number) {
  const itens = await listCicloComercialItens(cicloId);
  const map = new Map<
    string,
    { sku: string; marca: string | null; mes: number; pv: number; crm: number; delta: number }
  >();

  const bump = (sku: string, marca: string | null, mesIdx: number, side: "pv" | "crm", q: number) => {
    const key = `${sku}||${mesIdx}`;
    if (!map.has(key)) map.set(key, { sku, marca, mes: mesIdx + 1, pv: 0, crm: 0, delta: 0 });
    const row = map.get(key)!;
    row[side] += q;
    row.delta = row.pv - row.crm;
  };

  for (const item of itens.filter(i => i.planoColab === "PV_MTO")) {
    for (let i = 0; i < 12; i++) bump(item.sku, item.marca, i, "pv", toNum(item[MES_KEYS[i]]));
  }
  for (const item of itens.filter(i => i.planoColab === "CRM")) {
    for (let i = 0; i < 12; i++) bump(item.sku, item.marca, i, "crm", toNum(item[MES_KEYS[i]]));
  }

  const rows = Array.from(map.values())
    .filter(r => r.pv > 0 || r.crm > 0)
    .sort((a, b) => a.sku.localeCompare(b.sku) || a.mes - b.mes);

  return {
    rows,
    sobrepostos: rows.filter(r => r.pv > 0 && r.crm > 0).length,
    totalPv: rows.reduce((a, r) => a + r.pv, 0),
    totalCrm: rows.reduce((a, r) => a + r.crm, 0),
  };
}

export async function getResumoRs(cicloId: number) {
  const { byCode, dimensionsByProductId } = await loadProdutoMaps();
  const itens = await listCicloComercialItens(cicloId);
  const byPlano: Record<string, number> = {};
  const byMarca: Record<string, number> = {};
  const linhas: Array<{
    sku: string;
    marca: string | null;
    familia: string | null;
    gestor: string | null;
    planoColab: string;
    qtde: number;
    valorUnit: number;
    valorTotal: number;
  }> = [];
  const skusSemPreco = new Set<string>();

  for (const item of itens) {
    const prod = byCode.get(item.sku.toUpperCase());
    const valorUnit = toNum(item.valorVendaSnapshot ?? precoCadastroProduto(prod));
    if (valorUnit <= 0) skusSemPreco.add(item.sku);
    const qtde = sumItemMonths(item as Record<string, unknown>);
    const valorTotal = qtde * valorUnit;
    byPlano[item.planoColab] = (byPlano[item.planoColab] || 0) + valorTotal;
    const mk = item.marca || "SEM-MARCA";
    byMarca[mk] = (byMarca[mk] || 0) + valorTotal;
    linhas.push({
      sku: item.sku,
      marca: item.marca,
      familia:
        item.familiaSnapshot ??
        (prod ? dimensionsByProductId.get(prod.id)?.familia ?? null : null),
      gestor:
        item.gestorSnapshot ??
        (prod ? dimensionsByProductId.get(prod.id)?.gestor ?? null : null),
      planoColab: item.planoColab,
      qtde,
      valorUnit,
      valorTotal,
    });
  }

  return {
    totalRs: Object.values(byPlano).reduce((a, b) => a + b, 0),
    byPlano,
    byMarca,
    skusSemPreco: Array.from(skusSemPreco).sort(),
    linhas: linhas.sort((a, b) => b.valorTotal - a.valorTotal),
  };
}

export async function getBaseCicloFull(cicloId: number) {
  const ciclo = await getCicloComercial(cicloId);
  const itens = await listCicloComercialItens(cicloId);
  const anoBase = ciclo?.anoInicio ?? new Date().getFullYear();
  const mesCiclo = ciclo?.mesInicio ?? 1;
  const rows: Array<{
    ano: number;
    mes: number;
    sku: string;
    marca: string | null;
    linha: string | null;
    planoColab: string;
    tipoEstoque: string | null;
    qtd: number;
  }> = [];

  for (const item of itens) {
    for (let i = 0; i < 12; i++) {
      const qMes = toNum(item[MES_KEYS[i]]);
      if (qMes === 0) continue;
      const cal = cicloHorizonCalendar(anoBase, mesCiclo, i);
      rows.push({
        ano: cal.year,
        mes: cal.month,
        sku: item.sku,
        marca: item.marca,
        linha: item.linha,
        planoColab: item.planoColab,
        tipoEstoque: item.tipoEstoque,
        qtd: qMes,
      });
    }
  }
  return { ciclo, rows };
}

function normKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

type PrecoGestorCache = {
  at: number;
  precoBySku: Map<string, number>;
  gestorByMarca: Map<string, string>;
};

let precoGestorCache: PrecoGestorCache | null = null;
const PRECO_GESTOR_TTL_MS = 5 * 60 * 1000;

/** Preço unitário (faturamento recente) e gestor mais frequente por marca, quando o cadastro não tem. */
export async function loadPrecoEGestorFaturamento(): Promise<PrecoGestorCache> {
  if (precoGestorCache && Date.now() - precoGestorCache.at < PRECO_GESTOR_TTL_MS) {
    return precoGestorCache;
  }
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const dePara = await loadDeParaMap();
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 12);
  const sinceIso = since.toISOString().slice(0, 10);

  const [precoResult, gestorResult, precoAllResult, gestorAllResult, carteiraPrecoResult, marcaGestorRows] =
    await Promise.all([
    db.execute(sql`
      SELECT TRIM(codMaterial) AS sku, SUM(valorTotal) AS valor, SUM(qtd) AS qtd
      FROM faturamento
      WHERE tipoFaturamento = 'SAIDA'
        AND qtd > 0
        AND valorTotal <> 0
        AND dataEmissao >= ${sinceIso}
        AND codMaterial IS NOT NULL AND TRIM(codMaterial) <> ''
      GROUP BY TRIM(codMaterial)
    `),
    db.execute(sql`
      SELECT TRIM(marca) AS marca, TRIM(gestor) AS gestor, COUNT(*) AS n
      FROM faturamento
      WHERE tipoFaturamento = 'SAIDA'
        AND dataEmissao >= ${sinceIso}
        AND marca IS NOT NULL AND TRIM(marca) <> ''
        AND gestor IS NOT NULL AND TRIM(gestor) <> ''
      GROUP BY TRIM(marca), TRIM(gestor)
    `),
    db.execute(sql`
      SELECT TRIM(codMaterial) AS sku, SUM(valorTotal) AS valor, SUM(qtd) AS qtd
      FROM faturamento
      WHERE tipoFaturamento = 'SAIDA'
        AND qtd > 0
        AND valorTotal <> 0
        AND codMaterial IS NOT NULL AND TRIM(codMaterial) <> ''
      GROUP BY TRIM(codMaterial)
    `),
    db.execute(sql`
      SELECT TRIM(marca) AS marca, TRIM(gestor) AS gestor, MAX(dataEmissao) AS lastEm
      FROM faturamento
      WHERE tipoFaturamento = 'SAIDA'
        AND marca IS NOT NULL AND TRIM(marca) <> ''
        AND gestor IS NOT NULL AND TRIM(gestor) <> ''
      GROUP BY TRIM(marca), TRIM(gestor)
    `),
    db.execute(sql`
      SELECT TRIM(p.codItem) AS sku, SUM(cp.receitaBruta) AS valor, SUM(cp.quantidade) AS qtd
      FROM carteira_pedidos cp
      INNER JOIN produtos p ON p.id = cp.produtoId
      WHERE cp.quantidade > 0
        AND cp.receitaBruta <> 0
        AND p.codItem IS NOT NULL AND TRIM(p.codItem) <> ''
      GROUP BY TRIM(p.codItem)
    `),
    db
      .select({
        marcaNome: marcas.nome,
        gestorNome: gestores.nome,
      })
      .from(gestorMarca)
      .innerJoin(marcas, eq(gestorMarca.marcaId, marcas.id))
      .innerJoin(gestores, eq(gestorMarca.gestorId, gestores.id))
      .where(eq(gestorMarca.ativo, true)),
  ]);

  const priceAcc = new Map<string, { valor: number; qtd: number }>();
  for (const row of (precoResult[0] as unknown as Array<{ sku: string; valor: unknown; qtd: unknown }>) ?? []) {
    const sku = resolveCodigoAtual(String(row.sku || ""), dePara).trim().toUpperCase();
    if (!sku) continue;
    const acc = priceAcc.get(sku) ?? { valor: 0, qtd: 0 };
    acc.valor += toNum(row.valor);
    acc.qtd += toNum(row.qtd);
    priceAcc.set(sku, acc);
  }
  const precoBySku = new Map<string, number>();
  for (const [sku, acc] of priceAcc) {
    if (acc.qtd > 0) precoBySku.set(sku, Math.round((acc.valor / acc.qtd) * 10000) / 10000);
  }

  const priceAllAcc = new Map<string, { valor: number; qtd: number }>();
  for (const row of (precoAllResult[0] as unknown as Array<{ sku: string; valor: unknown; qtd: unknown }>) ?? []) {
    const sku = resolveCodigoAtual(String(row.sku || ""), dePara).trim().toUpperCase();
    if (!sku) continue;
    const acc = priceAllAcc.get(sku) ?? { valor: 0, qtd: 0 };
    acc.valor += toNum(row.valor);
    acc.qtd += toNum(row.qtd);
    priceAllAcc.set(sku, acc);
  }
  for (const [sku, acc] of priceAllAcc) {
    if (precoBySku.has(sku) || acc.qtd <= 0) continue;
    precoBySku.set(sku, Math.round((acc.valor / acc.qtd) * 10000) / 10000);
  }
  for (const row of (carteiraPrecoResult[0] as unknown as Array<{ sku: string; valor: unknown; qtd: unknown }>) ?? []) {
    const sku = String(row.sku || "").trim().toUpperCase();
    const q = toNum(row.qtd);
    const v = toNum(row.valor);
    if (!sku || precoBySku.has(sku) || q <= 0) continue;
    precoBySku.set(sku, Math.round((v / q) * 10000) / 10000);
  }

  const gestorByMarca = new Map<string, string>();
  const gestorCount = new Map<string, number>();
  for (const row of (gestorResult[0] as unknown as Array<{ marca: string; gestor: string; n: unknown }>) ?? []) {
    const key = normKey(String(row.marca || ""));
    const nome = String(row.gestor || "").trim();
    const n = toNum(row.n);
    if (!key || !nome) continue;
    if (n > (gestorCount.get(key) ?? -1)) {
      gestorCount.set(key, n);
      gestorByMarca.set(key, nome);
    }
  }
  const gestorLastEm = new Map<string, { gestor: string; last: number }>();
  for (const row of (gestorAllResult[0] as unknown as Array<{ marca: string; gestor: string; lastEm: unknown }>) ?? []) {
    const key = normKey(String(row.marca || ""));
    const nome = String(row.gestor || "").trim();
    if (!key || !nome || gestorByMarca.has(key)) continue;
    const d = new Date(String(row.lastEm));
    const t = Number.isNaN(d.getTime()) ? 0 : d.getTime();
    const prev = gestorLastEm.get(key);
    if (!prev || t > prev.last) gestorLastEm.set(key, { gestor: nome, last: t });
  }
  for (const [key, entry] of gestorLastEm) {
    if (!gestorByMarca.has(key)) gestorByMarca.set(key, entry.gestor);
  }
  for (const row of marcaGestorRows) {
    const key = normKey(row.marcaNome || "");
    const nome = (row.gestorNome || "").trim();
    if (!key || !nome || gestorByMarca.has(key)) continue;
    gestorByMarca.set(key, nome);
  }

  precoGestorCache = { at: Date.now(), precoBySku, gestorByMarca };
  return precoGestorCache;
}

function properName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .split(/(\s+|-)/)
    .map(part =>
      /^\s+$|^-$/.test(part) ? part : part.charAt(0).toLocaleUpperCase("pt-BR") + part.slice(1)
    )
    .join("");
}

export type ConsolidadoArquivoRow = {
  skuMarca: string;
  sku: string;
  descricao: string;
  linha: string;
  marca: string;
  venda: number;
  mes: string;
  qtd: number;
  valorTotal: number;
  relatorio: ConsolidadoRelatorio;
  tipoComercial: string;
  tipo: string;
  tp: string;
  gestor: string;
  familia: string;
};

/** Uma linha por SKU × mês, no layout do arquivo Consolidado (modelo padrão). */
export async function getConsolidadoArquivo(cicloId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");

  const [itens, produtoMaps, marcaRows, relRows, gestorRows, fatLookup] = await Promise.all([
    listCicloComercialItens(cicloId),
    loadProdutoMaps(),
    db.select({ id: marcas.id, nome: marcas.nome }).from(marcas),
    db
      .select({ marcaId: gestorMarca.marcaId, gestorId: gestorMarca.gestorId })
      .from(gestorMarca)
      .where(eq(gestorMarca.ativo, true)),
    db
      .select({ id: gestores.id, nome: gestores.nome })
      .from(gestores)
      .where(eq(gestores.ativo, true)),
    loadPrecoEGestorFaturamento(),
  ]);

  const gestorNome = new Map(gestorRows.map(row => [row.id, row.nome]));
  const gestorByMarcaId = new Map<number, string>();
  for (const rel of relRows) {
    const nome = gestorNome.get(rel.gestorId);
    if (nome) gestorByMarcaId.set(rel.marcaId, nome);
  }
  const gestorByMarcaNome = new Map<string, string>();
  for (const marca of marcaRows) {
    const gestor = gestorByMarcaId.get(marca.id);
    if (gestor && marca.nome) gestorByMarcaNome.set(normKey(marca.nome), gestor);
  }

  const rows: ConsolidadoArquivoRow[] = [];
  for (const item of itens) {
    const sku = (item.sku || "").trim();
    const prod = sku ? produtoMaps.byCode.get(sku.toUpperCase()) : undefined;
    const marca = (item.marca || prod?.marca || "").trim();
    const descricao = (item.descricao || prod?.descricao || prod?.nome || "").trim();
    const linha = (item.linha || prod?.linha || "").trim();
    const familia =
      (item.familiaSnapshot || "").trim() ||
      (prod ? produtoMaps.dimensionsByProductId.get(prod.id)?.familia?.trim() : "") ||
      (prod ? resolveProdutoFamilia(prod) : "") ||
      "";
    const relatorio = resolveConsolidadoRelatorio(item.planoColab);
    const tipoComercial = consolidadoTipoComercial(relatorio, prod?.tipoNegocio);
    const tp = consolidadoTp(relatorio, prod?.tipoNegocio);
    const tipo = consolidadoTipoLinha(relatorio, item.crmTipo);
    const gestorFonte =
      resolveGestorPorMarca(marca, gestorByMarcaNome) ||
      (item.gestorSnapshot || "").trim() ||
      resolveGestorPorMarca(marca, fatLookup.gestorByMarca) ||
      "";
    const gestor = gestorFonte ? properName(gestorFonte) : "";
    const vendaCadastro = precoCadastroProduto(prod);
    const vendaInformada = toNum(item.valorVendaSnapshot);
    const venda =
      vendaCadastro > 0
        ? vendaCadastro
        : vendaInformada > 0
          ? vendaInformada
          : fatLookup.precoBySku.get(sku.toUpperCase()) ?? 0;

    for (let i = 0; i < 12; i++) {
      const qtdRaw = monthEffectiveQty(item as Record<string, unknown>, i);
      const qtd = consolidadoQtd(qtdRaw);
      if (qtd <= 0) continue;
      rows.push({
        skuMarca: marca ? `${sku}-${marca}` : sku,
        sku,
        descricao,
        linha,
        marca,
        venda,
        mes: cicloHorizonIsoDate(ciclo.anoInicio, ciclo.mesInicio, i),
        qtd,
        valorTotal: consolidadoValorTotal(qtd, venda),
        relatorio,
        tipoComercial,
        tipo,
        tp,
        gestor,
        familia,
      });
    }
  }

  rows.sort(
    (a, b) => a.sku.localeCompare(b.sku) || a.mes.localeCompare(b.mes) || a.relatorio.localeCompare(b.relatorio)
  );
  return { ciclo, rows };
}

export async function getResumoProd(cicloId: number) {
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");
  const itens = await listCicloComercialItens(cicloId);
  const grouped = new Map<
    string,
    {
      ano: number;
      mes: number;
      tipoEstoque: string;
      marca: string;
      linha: string;
      planoColab: string;
      qtd: number;
    }
  >();

  for (const item of itens) {
    for (let index = 0; index < 12; index++) {
      const qtd = toNum(item[MES_KEYS[index]]);
      if (qtd === 0) continue;
      const cal = cicloHorizonCalendar(ciclo.anoInicio, ciclo.mesInicio, index);
      const ano = cal.year;
      const mes = cal.month;
      const tipoEstoque = item.tipoEstoque || "MTS";
      const marca = item.marca || "SEM-MARCA";
      const linha = item.linha || "SEM-LINHA";
      const key = [ano, mes, tipoEstoque, marca, linha, item.planoColab].join("||");
      const row = grouped.get(key) ?? {
        ano,
        mes,
        tipoEstoque,
        marca,
        linha,
        planoColab: item.planoColab,
        qtd: 0,
      };
      row.qtd += qtd;
      grouped.set(key, row);
    }
  }

  return {
    ciclo,
    rows: Array.from(grouped.values()).sort(
      (a, b) =>
        a.ano - b.ano ||
        a.mes - b.mes ||
        a.tipoEstoque.localeCompare(b.tipoEstoque) ||
        a.marca.localeCompare(b.marca) ||
        a.linha.localeCompare(b.linha)
    ),
  };
}

export async function getMtoVariacao(cicloId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");

  const now = new Date();
  const lastClosed = new Date(now.getFullYear(), now.getMonth(), 0);
  const beforeCycle = new Date(ciclo.anoInicio, ciclo.mesInicio - 1, 0);
  const referenceMonthEnd =
    beforeCycle.getTime() < lastClosed.getTime() ? beforeCycle : lastClosed;
  const referenceEnd = new Date(
    referenceMonthEnd.getFullYear(),
    referenceMonthEnd.getMonth() + 1,
    0,
    23,
    59,
    59
  );
  const anoAtual = referenceEnd.getFullYear();
  const anoAA = anoAtual - 1;
  const mesFim = referenceEnd.getMonth() + 1;
  const dePara = await loadDeParaMap();
  const itens = await listCicloComercialItens(cicloId);
  const skusCiclo = new Set(itens.map(i => i.sku.toUpperCase()));

  const fatAA = await db
    .select({
      codMaterial: faturamento.codMaterial,
      qtd: faturamento.qtd,
      marca: faturamento.marca,
    })
    .from(faturamento)
    .where(
      and(
        eq(faturamento.tipoFaturamento, "SAIDA"),
        eq(faturamento.tipoEstoque, "MTO"),
        gte(faturamento.dataEmissao, new Date(`${anoAA}-01-01`)),
        lte(
          faturamento.dataEmissao,
          new Date(anoAA, mesFim, 0, 23, 59, 59)
        )
      )
    );

  const fatYtd = await db
    .select({ codMaterial: faturamento.codMaterial })
    .from(faturamento)
    .where(
      and(
        eq(faturamento.tipoFaturamento, "SAIDA"),
        eq(faturamento.tipoEstoque, "MTO"),
        gte(faturamento.dataEmissao, new Date(`${anoAtual}-01-01`)),
        lte(faturamento.dataEmissao, referenceEnd)
      )
    );

  const skusYtd = new Set(
    fatYtd.map(r => resolveCodigoAtual((r.codMaterial || "").trim(), dePara).toUpperCase()).filter(Boolean)
  );

  const aaBySku = new Map<string, { sku: string; marca: string | null; qtdAA: number }>();
  for (const row of fatAA) {
    const sku = resolveCodigoAtual((row.codMaterial || "").trim(), dePara);
    if (!sku) continue;
    const key = sku.toUpperCase();
    if (!aaBySku.has(key)) aaBySku.set(key, { sku, marca: row.marca, qtdAA: 0 });
    aaBySku.get(key)!.qtdAA += toNum(row.qtd);
  }

  const faltantes = Array.from(aaBySku.values())
    .filter(r => !skusYtd.has(r.sku.toUpperCase()) && !skusCiclo.has(r.sku.toUpperCase()))
    .sort((a, b) => b.qtdAA - a.qtdAA);

  return { anoAA, anoAtual, mesFim, faltantes, totalSkus: faltantes.length };
}

export async function getRelatorioRfs(cicloId: number) {
  const ciclo = await getCicloComercial(cicloId);
  const itens = await listCicloComercialItens(cicloId);
  const rows = itens.map(item => {
    const meses: Record<string, number> = {};
    let total = 0;
    for (let i = 0; i < 12; i++) {
      const q = toNum(item[MES_KEYS[i]]);
      meses[`m${i + 1}`] = q;
      total += q;
    }
    return {
      sku: item.sku,
      descricao: item.descricao,
      marca: item.marca,
      linha: item.linha,
      planoColab: item.planoColab,
      tipoEstoque: item.tipoEstoque,
      projetar: item.projetar,
      ...meses,
      total,
      estatistica12m: toNum(item.qtdeTotalEstatistica),
    };
  });
  return { ciclo, rows };
}

export async function getAaPrevReal(cicloId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ciclo = await getCicloComercial(cicloId);
  if (!ciclo) throw new Error("Ciclo não encontrado");

  const itens = await listCicloComercialItens(cicloId);
  const dePara = await loadDeParaMap();
  const anoAA = ciclo.anoInicio - 1;
  const firstH = cicloHorizonCalendar(ciclo.anoInicio, ciclo.mesInicio, 0);
  const lastH = cicloHorizonCalendar(ciclo.anoInicio, ciclo.mesInicio, 11);
  const inicio = new Date(firstH.year, firstH.month - 1, 1);
  const fim = new Date(lastH.year, lastH.month, 0, 23, 59, 59);

  const fatRows = await db
    .select({
      codMaterial: faturamento.codMaterial,
      dataEmissao: faturamento.dataEmissao,
      qtd: faturamento.qtd,
      tipoFaturamento: faturamento.tipoFaturamento,
    })
    .from(faturamento);

  const aaBySku = new Map<string, number>();
  const realBySku = new Map<string, number>();
  const dAAStart = new Date(inicio);
  dAAStart.setFullYear(dAAStart.getFullYear() - 1);
  const dAAEnd = new Date(fim);
  dAAEnd.setFullYear(dAAEnd.getFullYear() - 1);

  for (const row of fatRows) {
    const sku = resolveCodigoAtual((row.codMaterial || "").trim(), dePara).toUpperCase();
    if (!sku) continue;
    const d = new Date(String(row.dataEmissao));
    if (Number.isNaN(d.getTime())) continue;
    const sign = row.tipoFaturamento === "DEVOLUCAO" ? -1 : 1;
    const q = toNum(row.qtd) * sign;
    if (d >= dAAStart && d <= dAAEnd) aaBySku.set(sku, (aaBySku.get(sku) || 0) + q);
    if (d >= inicio && d <= fim) realBySku.set(sku, (realBySku.get(sku) || 0) + q);
  }

  const rows = itens
    .filter(i => i.planoColab === "MTS" || i.planoColab === "JITO")
    .map(item => {
      const key = item.sku.toUpperCase();
      const colab = sumItemMonths(item as Record<string, unknown>);
      const prev = toNum(item.qtdeTotalEstatistica);
      const aa = aaBySku.get(key) || 0;
      const real = realBySku.get(key) || 0;
      return {
        sku: item.sku,
        marca: item.marca,
        planoColab: item.planoColab,
        aa,
        prev,
        real,
        colab,
        varAaColab: aa === 0 ? null : (colab - aa) / aa,
        varPrevReal: prev === 0 ? null : (real - prev) / prev,
      };
    });

  return { anoAA, rows };
}

export async function getSazonalidadeInvalidas() {
  const db = await getDb();
  if (!db) return [];
  const result = await db.execute(sql`
    SELECT marcaNome, SUM(percentual) as soma
    FROM sazonalidade_marca
    GROUP BY marcaNome
    HAVING ABS(SUM(percentual) - 1) > 0.02
  `);
  const rows = (result[0] as unknown) as Array<{ marcaNome: string; soma: string }>;
  return (rows || []).map(r => ({ marcaNome: r.marcaNome, soma: toNum(r.soma) }));
}

/** Realizado mensal por SKU (faturamento) para anos calendário — grade MTS. */
export async function getRealizadoAnualPorSku(anos: number[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const years = anos.filter(y => Number.isFinite(y));
  if (!years.length) return {} as Record<string, Record<number, number[]>>;

  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  const result = await db.execute(sql`
    SELECT
      UPPER(TRIM(codMaterial)) AS sku,
      YEAR(dataEmissao) AS ano,
      MONTH(dataEmissao) AS mes,
      SUM(
        CASE
          WHEN tipoFaturamento = 'DEVOLUCAO' THEN -COALESCE(qtd, 0)
          ELSE COALESCE(qtd, 0)
        END
      ) AS qtde
    FROM faturamento
    WHERE dataEmissao >= ${`${minYear}-01-01`}
      AND dataEmissao < ${`${maxYear + 1}-01-01`}
      AND codMaterial IS NOT NULL
      AND TRIM(codMaterial) <> ''
    GROUP BY UPPER(TRIM(codMaterial)), YEAR(dataEmissao), MONTH(dataEmissao)
  `);
  const rows = (result[0] as unknown) as Array<{
    sku: string;
    ano: number;
    mes: number;
    qtde: string | number;
  }>;

  const dePara = await loadDeParaMap();
  const out: Record<string, Record<number, number[]>> = {};

  for (const row of rows) {
    const sku = resolveCodigoAtual((row.sku || "").trim(), dePara).toUpperCase();
    if (!sku) continue;
    const y = Number(row.ano);
    const m = Number(row.mes);
    if (!years.includes(y) || m < 1 || m > 12) continue;
    if (!out[sku]) out[sku] = {};
    if (!out[sku][y]) out[sku][y] = Array(12).fill(0);
    out[sku][y][m - 1] += toNum(row.qtde);
  }
  return out;
}

export type CarteiraSkuRow = {
  codigo: string;
  sequencia?: number;
  competencia: string;
  sku: string;
  quantidade: string | number;
  receitaBruta?: string | number;
  faturado?: boolean;
};

export type CarteiraImportPrepared = {
  toInsert: Array<{
    codigo: string;
    sequencia: number;
    competencia: Date;
    quantidade: string;
    receitaBruta: string;
    produtoId: number;
    faturado: boolean;
  }>;
  erros: string[];
  avisos: string[];
};

/** Valida e monta linhas de carteira sem gravar (para sync transacional). */
export async function prepareImportCarteiraBySku(rows: CarteiraSkuRow[]): Promise<CarteiraImportPrepared> {
  const { byCode } = await loadProdutoMaps();
  const dePara = await loadDeParaMap();

  const toInsert: CarteiraImportPrepared["toInsert"] = [];
  const erros: string[] = [];
  const avisos: string[] = [];

  for (const row of rows) {
    const skuRaw = String(row.sku ?? "").trim();
    if (!skuRaw) {
      erros.push("Linha sem SKU");
      continue;
    }
    const resolved = resolveCodigoAtual(skuRaw, dePara) || skuRaw;
    const prod =
      byCode.get(resolved.toUpperCase()) || byCode.get(skuRaw.toUpperCase());
    if (!prod) {
      erros.push(`SKU não cadastrado: ${skuRaw}`);
      continue;
    }
    const competencia = parseCompetencia(row.competencia);
    if (!competencia) {
      erros.push(`Competência inválida (${skuRaw}): ${row.competencia}`);
      continue;
    }
    const qtd = toNum(row.quantidade);
    const receita = toNum(row.receitaBruta);
    if (qtd <= 0) {
      avisos.push(`Qtd zero ignorada: ${skuRaw}`);
      continue;
    }
    toInsert.push({
      codigo: String(row.codigo || skuRaw).trim() || skuRaw,
      sequencia: Number(row.sequencia) > 0 ? Number(row.sequencia) : 1,
      competencia,
      quantidade: String(qtd),
      receitaBruta: String(receita),
      produtoId: prod.id,
      faturado: Boolean(row.faturado),
    });
  }

  return { toInsert, erros: erros.slice(0, 50), avisos: avisos.slice(0, 50) };
}

/** Importa PV Aberto (Excel) resolvendo SKU → produtoId. */
export async function importCarteiraBySku(rows: CarteiraSkuRow[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const prepared = await prepareImportCarteiraBySku(rows);

  for (const row of prepared.toInsert) {
    await db
      .insert(carteiraPedidos)
      .values(row)
      .onDuplicateKeyUpdate({
        set: {
          competencia: row.competencia,
          quantidade: row.quantidade,
          receitaBruta: row.receitaBruta,
          produtoId: row.produtoId,
          faturado: row.faturado,
        },
      });
  }

  return {
    importados: prepared.toInsert.length,
    erros: prepared.erros,
    avisos: prepared.avisos,
  };
}

function parseCompetencia(raw: string): Date | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  // Excel serial
  const asNum = Number(s);
  if (Number.isFinite(asNum) && asNum > 20000 && asNum < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(asNum));
    return epoch;
  }
  // YYYY-MM-DD or YYYY-MM or DD/MM/YYYY
  const iso = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3] ?? 1));
  }
  const br = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) {
    return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]));
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

import { COOKIE_NAME } from "@shared/const";
import { isCicloSomenteLeitura, isCicloStatus, type CicloStatus } from "@shared/ciclo-status";
import { fecharCicloComHistorico, transicionarCiclo } from "./services/ciclo-transicao";
import { compararCiclos, getLatestSnapshot } from "./services/ciclo-snapshot";
import { diagnosticarDePara } from "./services/de-para-aggregate";
import { precoManualSincronizado, refreshPrecosProdutosAutomatico, sincronizarPrecoInput } from "./services/produto-preco-backfill";
import { cicloStatusHistorico } from "../drizzle/schema";
import { eq } from "drizzle-orm";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import path from "node:path";
import fs from "node:fs";
import * as db from "./db";
import {
  getFaturamentoYearsSyncStatus,
  startFaturamentoYearsSync,
  syncFaturamentoFromSql,
  syncFaturamentoRecent,
  startRefreshRecentBackground,
  getRefreshRecentStatus,
  testErpConnection,
} from "./services/faturamento-sql-sync";
import * as sharepoint from "./sharepoint";
import * as previsaoPythonService from "./previsaoPython";
import {
  getPrevisaoV6ParametrosDefault,
  importPrevisaoOficialHistFromRows,
  upsertPrevisaoV6Parametros,
} from "./services/previsao-v6";
import XLSX from "xlsx";
import { mesAlvoAbs, normalizeMesAlvoToIso, parsePrevistoColumnHeader } from "@shared/mes-alvo";
import { importSystemCadastros } from "./services/system-cadastros-importer";
import { gerarBasesPrevisaoPython, PrevisaoEtlUserError } from "./services/previsao-etl";
import { seedDadosMestresOperacionais } from "./services/seed-mestres";
import {
  acceptPendingClienteFromFaturamento,
  acceptPendingMarcasFromFaturamento,
  acceptPendingMarcasWithGestores,
  acceptPendingSkuFromFaturamento,
  acceptPendingSkusFromFaturamentoBatch,
  listPendingClientesFromFaturamento,
  listPendingMarcasFromFaturamento,
  listPendingSkusFromFaturamento,
  seedProdutosClientesFromFaturamento,
} from "./services/seed-from-faturamento";
import { applyGestorMarcaImportMerge } from "./services/gestor-marca-import-apply";
import { getCarteiraPvPivotGrade } from "./services/carteira-pv-pivot";
import {
  invalidateDeParaEnrichedCache,
  listDeParaCodigosComDescricoes,
} from "./services/de-para-enriched";
import {
  acceptPendingSkusWithDePara,
  suggestSkuReferencias,
  suggestSkuReferenciasBatch,
} from "./services/pending-sku-accept";
import { buscarProdutosCadastrados, exigirProdutosCadastrados } from "./services/produto-busca";
import { assertCrmExcelHeaders, assertCrmImportRows } from "./services/crm-import-validate";
import {
  clearSazonalidadeFatores,
  getSazonalidadeFatoresByProdutoId,
  importSazonalidadeFatoresBatch,
  listProdutoIdsComFatorValido,
  parseImportFatorSpreadsheetRows,
  setSazonalidadeFatores,
} from "./services/produto-sazonalidade-fator";
import { validateFatoresPercentuais } from "@shared/sku-fator-sazonalidade";
import { legacyApiDisabled } from "./legacy-api-disabled";
import { seedCapacidadeBaseline } from "./services/seed-capacidade";
import { invalidateDeParaCache } from "./services/de-para-map";
import {
  desagregarJobParaCicloComercial,
} from "./services/desagregacao";
import {
  getAaPrevReal,
  getBaseCicloFull,
  getConsolidadoArquivo,
  getMtoVariacao,
  getPvMtoPivotGrade,
  getPvVsCrmDetalhado,
  getRealizadoAnualPorSku,
  getRelatorioRfs,
  getResumoProd,
  getResumoRs,
  importCrmParaCiclo,
  syncPvFromCarteira,
} from "./services/ciclo-colab-extras";
import { getGradeMtsDados } from "./services/grade-colab-dados";
import {
  confirmarImportacaoCompraPapel,
  criarPapel,
  atualizarPapel,
  importarEstoquePapel,
  listarCompraPapel,
  preverImportacaoCompraPapel,
  salvarDecisoesCompraPapel,
} from "./services/compra-papel";
import { DECISOES_COMPRA, RISCOS_COMPRA } from "@shared/compra-papel";
import { syncCarteiraFromErp } from "./services/carteira-sql-sync";
import { syncEstatisticaIaCadastros } from "./services/sync-estatistica-ia";
import { carregarConfigPipedrive } from "@shared/pipedrive-config";
import { PipedriveClient } from "./services/pipedrive/client";
import { extrairPipedrive } from "./services/pipedrive/extract";
import { criarRepositorioPipedrive } from "./services/pipedrive/repositorio";
import {
  desfazerPipedrive,
  PipedriveSyncError,
  previaPipedrive,
  statusPipedrive,
  syncPipedrive,
} from "./services/pipedrive/sync";

function erroPipedrive(err: unknown): never {
  if (err instanceof TRPCError) throw err;
  if (err instanceof PipedriveSyncError) {
    throw new TRPCError({
      code: err.codigo === "CICLO_AUSENTE" ? "NOT_FOUND" : "PRECONDITION_FAILED",
      message: err.message,
    });
  }
  throw new TRPCError({
    code: "BAD_GATEWAY",
    message: err instanceof Error && err.message ? err.message : "Falha ao consultar o Pipedrive. Tente de novo.",
  });
}

function runtimePipedrive() {
  const config = carregarConfigPipedrive();
  const client = new PipedriveClient({
    baseUrl: config.apiBase,
    token: config.token,
    log: mensagem => console.warn(mensagem),
  });
  return {
    config,
    repo: criarRepositorioPipedrive(),
    extrair: () => extrairPipedrive(client, config),
  };
}

function usuarioAtual(user: { email?: string | null; name?: string | null } | null | undefined) {
  return user?.email || user?.name || "usuario";
}

function resolveDadosSistemaDir(explicit?: string): string {
  if (explicit?.trim()) return path.resolve(explicit.trim());
  const candidates = [
    process.env.SEED_CADASTROS_DIR,
    path.resolve(process.cwd(), "dados-sistema"),
    path.resolve(process.cwd(), "..", "dados sistema"),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0] ?? path.resolve(process.cwd(), "dados-sistema");
}

async function runGerarBasesOrThrow(input?: { dataInicio?: string; dataFim?: string }) {
  try {
    return await gerarBasesPrevisaoPython(input);
  } catch (error) {
    if (error instanceof PrevisaoEtlUserError) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: error.message,
      });
    }
    throw error;
  }
}

function erroNegocioDePara(err: unknown): TRPCError {
  if (err instanceof TRPCError) return err;
  const message = err instanceof Error && err.message ? err.message : "Não foi possível gravar o De-Para.";
  return new TRPCError({ code: "BAD_REQUEST", message });
}

export const appRouter = router({
  system: systemRouter,
  
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ==================== FAMÍLIAS ====================
  familias: router({
    list: protectedProcedure.query(() => legacyApiDisabled("Cadastro de famílias")),
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(() => legacyApiDisabled("Cadastro de famílias")),
  }),

  // ==================== SUBFAMÍLIAS ====================
  subfamilias: router({
    list: protectedProcedure
      .input(z.object({ familiaId: z.number().optional() }).optional())
      .query(() => legacyApiDisabled("Subfamílias")),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), familiaId: z.number(), ativo: z.boolean().default(true) }))
      .mutation(() => legacyApiDisabled("Subfamílias")),
    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          nome: z.string().min(1).optional(),
          familiaId: z.number().optional(),
          ativo: z.boolean().optional(),
        })
      )
      .mutation(() => legacyApiDisabled("Subfamílias")),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(() => legacyApiDisabled("Subfamílias")),
  }),

  // ==================== PRODUTOS ====================
  produtos: router({
    list: protectedProcedure.query(() => db.listProdutos()),
    buscar: protectedProcedure
      .input(
        z.object({
          query: z.string().max(120).default(""),
          limit: z.number().int().min(1).max(50).default(30),
          excluir: z.array(z.string()).max(20).optional(),
        })
      )
      .query(({ input }) =>
        buscarProdutosCadastrados({
          query: input.query,
          limit: input.limit,
          excluir: input.excluir,
        })
      ),
    backfillPrecos: protectedProcedure.mutation(() => refreshPrecosProdutosAutomatico()),
    setPrecoManual: protectedProcedure
      .input(z.object({ id: z.number(), precoUnitario: z.number().positive() }))
      .mutation(async ({ input, ctx }) => {
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Sem banco" });
        const { produtos } = await import("../drizzle/schema");
        const { eq: eqOp } = await import("drizzle-orm");
        await database
          .update(produtos)
          .set(precoManualSincronizado(input.precoUnitario))
          .where(eqOp(produtos.id, input.id));
        return { ok: true, usuario: ctx.user?.email ?? ctx.user?.name ?? "usuario" };
      }),
    
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getProdutoById(input.id)),
    
    create: protectedProcedure
      .input(z.object({
        codItem: z.string().optional(),
        descricao: z.string().optional(),
        status: z.enum(["ATIVO", "INATIVO"]).default("ATIVO"),
        statusId: z.number().optional(),
        tipoNegocio: z.string().optional(),
        tipoNegocioId: z.number().optional(),
        tipoEstoque: z.enum(["MTS", "MTO"]).default("MTS"),
        tipoEstoqueId: z.number().optional(),
        linha: z.string().optional(),
        linhaId: z.number().optional(),
        modelo: z.string().optional(),
        modeloId: z.number().optional(),
        tamanho: z.string().optional(),
        tamanhoId: z.number().optional(),
        axlxp: z.string().optional(),
        marca: z.string().optional(),
        marcaId: z.number().optional(),
        grupo: z.string().optional(),
        ramoAtuacao: z.string().optional(),
        valorVenda: z.string().optional(),
        valorCusto: z.string().optional(),
        qtdePallet: z.number().optional(),
        loteEconomicoViavel: z.number().optional(),
        fluxo: z.string().optional(),
        fluxoId: z.number().optional(),
        caminho: z.string().optional(),
        pista: z.number().optional(),
        projetarEstatistica: z.boolean().default(true),
      }))
      .mutation(({ input }) => db.createProduto(sincronizarPrecoInput(input, "manual"))),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        codItem: z.string().optional(),
        descricao: z.string().optional(),
        status: z.enum(["ATIVO", "INATIVO"]).optional(),
        statusId: z.number().optional(),
        tipoNegocio: z.string().optional(),
        tipoNegocioId: z.number().optional(),
        tipoEstoque: z.enum(["MTS", "MTO"]).optional(),
        tipoEstoqueId: z.number().optional(),
        linha: z.string().optional(),
        linhaId: z.number().optional(),
        modelo: z.string().optional(),
        modeloId: z.number().optional(),
        tamanho: z.string().optional(),
        tamanhoId: z.number().optional(),
        axlxp: z.string().optional(),
        marca: z.string().optional(),
        marcaId: z.number().optional(),
        grupo: z.string().optional(),
        ramoAtuacao: z.string().optional(),
        valorVenda: z.string().optional(),
        valorCusto: z.string().optional(),
        qtdePallet: z.number().optional(),
        loteEconomicoViavel: z.number().optional(),
        fluxo: z.string().optional(),
        fluxoId: z.number().optional(),
        caminho: z.string().optional(),
        pista: z.number().optional(),
        projetarEstatistica: z.boolean().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateProduto(id, sincronizarPrecoInput(data, "manual"));
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteProduto(input.id)),
    
    importBatch: protectedProcedure
      .input(z.array(z.object({
        codItem: z.string().optional(),
        descricao: z.string().optional(),
        status: z.enum(["ATIVO", "INATIVO"]).optional(),
        tipoNegocio: z.string().optional(),
        tipoEstoque: z.enum(["MTS", "MTO"]).optional(),
        linha: z.string().optional(),
        modelo: z.string().optional(),
        tamanho: z.string().optional(),
        axlxp: z.string().optional(),
        marca: z.string().optional(),
        grupo: z.string().optional(),
        ramoAtuacao: z.string().optional(),
        valorVenda: z.string().optional(),
        valorCusto: z.string().optional(),
        qtdePallet: z.number().optional(),
        loteEconomicoViavel: z.number().optional(),
        fluxo: z.string().optional(),
        caminho: z.string().optional(),
        pista: z.number().optional(),
      })))
      .mutation(({ input }) => db.createProdutosBatch(input)),

    /** Skus Projetar — só estes entram no script de demanda. */
    setProjetarBatch: protectedProcedure
      .input(
        z.object({
          codigos: z.array(z.string()),
          projetar: z.boolean().default(true),
          somenteEstes: z.boolean().default(false),
        })
      )
      .mutation(({ input }) => db.setProjetarEstatisticaBatch(input)),

    setProjetarByIds: protectedProcedure
      .input(
        z.object({
          productIds: z.array(z.number().int().positive()),
          projetar: z.boolean(),
        })
      )
      .mutation(({ input }) => db.setProjetarByProductIds(input)),

    idsComFatorSazonal: protectedProcedure.query(async () =>
      Array.from(await listProdutoIdsComFatorValido())
    ),

    getSazonalidadeFatores: protectedProcedure
      .input(z.object({ produtoId: z.number().int().positive() }))
      .query(({ input }) => getSazonalidadeFatoresByProdutoId(input.produtoId)),

    setSazonalidadeFatores: protectedProcedure
      .input(
        z.object({
          produtoId: z.number().int().positive(),
          fatores: z.array(z.number()).length(12),
        })
      )
      .mutation(({ input }) => setSazonalidadeFatores(input.produtoId, input.fatores)),

    clearSazonalidadeFatores: protectedProcedure
      .input(z.object({ produtoId: z.number().int().positive() }))
      .mutation(({ input }) => clearSazonalidadeFatores(input.produtoId)),

    importSazonalidadeFatores: protectedProcedure
      .input(
        z.array(
          z.object({
            sku: z.string().min(1),
            fatores: z.array(z.number()).length(12),
          })
        )
      )
      .mutation(({ input }) => importSazonalidadeFatoresBatch(input)),

    validateSazonalidadeFatores: protectedProcedure
      .input(z.object({ fatores: z.array(z.number()).length(12) }))
      .query(({ input }) => validateFatoresPercentuais(input.fatores)),
  }),

  // ==================== CLIENTES ====================
  clientes: router({
    list: protectedProcedure.query(() => db.listClientes()),
    
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getClienteById(input.id)),
  }),

  // ==================== RECURSOS ====================
  recursos: router({
    list: protectedProcedure.query(() => db.listRecursos()),
    
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getRecursoById(input.id)),
    
    create: protectedProcedure
      .input(z.object({
        tipo: z.enum(["Intermediário", "Acabamento"]).default("Intermediário"),
        tipoExecucao: z.enum(["Interno", "Externo"]).default("Interno"),
        tipoAcabamento: z.string().optional(),
        linhaProducao: z.enum(["Offset", "Flexo", "Terceiro"]).optional(),
        linhaProduto: z.string().optional(),
        grupoTrabalho: z.string().optional(),
        nome: z.string().min(1),
        velocidadeLiquida: z.number().optional(),
        ativo: z.boolean().default(true),
      }))
      .mutation(({ input }) => db.createRecurso(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        tipo: z.enum(["Intermediário", "Acabamento"]).optional(),
        tipoExecucao: z.enum(["Interno", "Externo"]).optional(),
        tipoAcabamento: z.string().optional(),
        linhaProducao: z.enum(["Offset", "Flexo", "Terceiro"]).optional(),
        linhaProduto: z.string().optional(),
        grupoTrabalho: z.string().optional(),
        nome: z.string().min(1).optional(),
        velocidadeLiquida: z.number().optional(),
        ativo: z.boolean().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateRecurso(id, data as Parameters<typeof db.updateRecurso>[1]);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteRecurso(input.id)),

    importBatch: protectedProcedure
      .input(z.array(z.object({
        tipo: z.enum(["Intermediário", "Acabamento"]).optional(),
        tipoExecucao: z.enum(["Interno", "Externo"]).optional(),
        tipoAcabamento: z.string().optional(),
        linhaProducao: z.enum(["Offset", "Flexo", "Terceiro"]).optional(),
        linhaProduto: z.string().optional(),
        grupoTrabalho: z.string().optional(),
        nome: z.string().min(1),
        velocidadeLiquida: z.number().optional(),
        ativo: z.boolean().optional(),
      })))
      .mutation(async ({ input }) => {
        const results = { created: 0, updated: 0, errors: 0 };
        for (const item of input) {
          try {
            // Buscar recurso existente pelo nome
            const existing = await db.getRecursoByNome(item.nome);
            if (existing) {
              // Atualizar recurso existente
              await db.updateRecurso(existing.id, {
                tipo: item.tipo,
                tipoExecucao: item.tipoExecucao,
                tipoAcabamento: item.tipoAcabamento,
                linhaProducao: item.linhaProducao,
                linhaProduto: item.linhaProduto,
                grupoTrabalho: item.grupoTrabalho,
                velocidadeLiquida: item.velocidadeLiquida,
                ativo: item.ativo,
              });
              results.updated++;
            } else {
              // Criar novo recurso
              await db.createRecurso({
                tipo: item.tipo || "Intermediário",
                tipoExecucao: item.tipoExecucao || "Interno",
                tipoAcabamento: item.tipoAcabamento,
                linhaProducao: item.linhaProducao,
                linhaProduto: item.linhaProduto,
                grupoTrabalho: item.grupoTrabalho,
                nome: item.nome,
                velocidadeLiquida: item.velocidadeLiquida,
                ativo: item.ativo ?? true,
              });
              results.created++;
            }
          } catch (error) {
            console.error("Erro ao importar recurso:", item.nome, error);
            results.errors++;
          }
        }
        return results;
      }),
  }),

  // ==================== DIAS ÚTEIS ====================
  diasUteis: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional() }).optional())
      .query(({ input }) => db.listDiasUteis(input?.ano)),
    
    create: protectedProcedure
      .input(z.object({
        ano: z.number(),
        mes: z.number().min(1).max(12),
        diasUteis: z.number(),
        feriados: z.number().default(0),
        tipoDias: z.enum(["seg-sex", "seg-sab", "7-dias"]).default("seg-sex"),
      }))
      .mutation(({ input }) => db.createDiaUtil(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        ano: z.number().optional(),
        mes: z.number().min(1).max(12).optional(),
        diasUteis: z.number().optional(),
        feriados: z.number().optional(),
        tipoDias: z.enum(["seg-sex", "seg-sab", "7-dias"]).optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateDiaUtil(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteDiaUtil(input.id)),
  }),

  // ==================== HIERARQUIAS ====================
  hierarquias: router({
    list: protectedProcedure.query(() => db.listHierarquias()),
    
    create: protectedProcedure
      .input(z.object({
        codigo: z.string().min(1),
        mercado: z.string().optional(),
        canalVenda: z.string().optional(),
        forcaVenda: z.string().optional(),
        zonaVenda: z.string().optional(),
        membroId: z.number().nullable().optional(),
        ativo: z.boolean().default(true),
      }))
      .mutation(({ input }) => db.createHierarquia(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        codigo: z.string().min(1).optional(),
        mercado: z.string().optional(),
        canalVenda: z.string().optional(),
        forcaVenda: z.string().optional(),
        zonaVenda: z.string().optional(),
        membroId: z.number().nullable().optional(),
        ativo: z.boolean().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateHierarquia(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteHierarquia(input.id)),
  }),

  // ==================== MEMBROS ====================
  membros: router({
    list: protectedProcedure.query(() => db.listMembros()),
    
    create: protectedProcedure
      .input(z.object({
        nome: z.string().min(1),
        funcao: z.string().optional(),
        email: z.string().email().optional(),
        areaEmpresa: z.string().optional(),
        hierarquiaId: z.number().nullable().optional(),
        ativo: z.boolean().default(true),
      }))
      .mutation(({ input }) => db.createMembro(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        nome: z.string().min(1).optional(),
        funcao: z.string().optional(),
        email: z.string().email().optional(),
        areaEmpresa: z.string().optional(),
        hierarquiaId: z.number().nullable().optional(),
        ativo: z.boolean().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateMembro(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteMembro(input.id)),
  }),

  // ==================== PARADAS ====================
  paradas: router({
    list: protectedProcedure.query(() => db.listParadas()),
    
    create: protectedProcedure
      .input(z.object({
        nome: z.string().min(1),
        programada: z.boolean().default(false),
        tempoMinutos: z.number().default(0),
      }))
      .mutation(({ input }) => db.createParada(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        nome: z.string().min(1).optional(),
        programada: z.boolean().optional(),
        tempoMinutos: z.number().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateParada(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteParada(input.id)),
  }),

  // ==================== ROTEIROS ====================
  roteiros: router({
    list: protectedProcedure
      .input(z.object({ produtoId: z.number().optional() }).optional())
      .query(({ input }) => db.listRoteiros(input?.produtoId)),
    
    create: protectedProcedure
      .input(z.object({
        produtoId: z.number(),
        sequencia: z.number(),
        atividade: z.string().min(1),
        recursoId: z.number().nullable().optional(),
        tempoOperacaoMin: z.number().default(0),
      }))
      .mutation(({ input }) => db.createRoteiro(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        produtoId: z.number().optional(),
        sequencia: z.number().optional(),
        atividade: z.string().min(1).optional(),
        recursoId: z.number().nullable().optional(),
        tempoOperacaoMin: z.number().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateRoteiro(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteRoteiro(input.id)),
  }),

  // ==================== VENDAS ====================
  vendas: router({
    list: protectedProcedure
      .input(z.object({ limit: z.number().default(100) }).optional())
      .query(({ input }) => db.listVendas(input?.limit)),
    
    create: protectedProcedure
      .input(z.object({
        nfNumero: z.string().optional(),
        sequencia: z.number().default(1),
        dataNf: z.string(),
        quantidade: z.string(),
        receitaBruta: z.string(),
        produtoId: z.number(),
        clienteId: z.number().nullable().optional(),
        membroId: z.number().nullable().optional(),
        canalVenda: z.string().optional(),
        forcaVenda: z.string().optional(),
        zonaVenda: z.string().optional(),
        codigoPedido: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { dataNf, ...rest } = input;
        return db.createVenda({ ...rest, dataNf: new Date(dataNf) });
      }),
    
    importBatch: protectedProcedure
      .input(z.array(z.object({
        nfNumero: z.string().optional(),
        sequencia: z.number().default(1),
        dataNf: z.string(),
        quantidade: z.string(),
        receitaBruta: z.string(),
        produtoId: z.number(),
        clienteId: z.number().nullable().optional(),
        membroId: z.number().nullable().optional(),
        canalVenda: z.string().optional(),
        forcaVenda: z.string().optional(),
        zonaVenda: z.string().optional(),
        codigoPedido: z.string().optional(),
      })))
      .mutation(({ input }) => {
        const data = input.map(item => ({
          ...item,
          dataNf: new Date(item.dataNf),
        }));
        return db.createVendasBatch(data);
      }),
  }),

  // ==================== CARTEIRA DE PEDIDOS ====================
  carteiraPedidos: router({
    list: protectedProcedure
      .input(
        z
          .object({
            limit: z.number().default(100),
            /** PV MTO / Carteira ERP: só pedidos em aberto (não faturados). */
            apenasPvAberto: z.boolean().default(true),
          })
          .optional()
      )
      .query(({ input }) =>
        db.listCarteiraPedidos(input?.limit ?? 100, input?.apenasPvAberto ?? true)
      ),

    create: protectedProcedure
      .input(
        z.object({
          codigo: z.string().min(1),
          sequencia: z.number().default(1),
          competencia: z.string(),
          quantidade: z.string(),
          receitaBruta: z.string(),
          produtoId: z.number(),
          clienteId: z.number().nullable().optional(),
          faturado: z.boolean().default(false),
        })
      )
      .mutation(() => legacyApiDisabled("Carteira manual")),

    update: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          codigo: z.string().optional(),
          sequencia: z.number().optional(),
          competencia: z.string().optional(),
          quantidade: z.string().optional(),
          receitaBruta: z.string().optional(),
          produtoId: z.number().optional(),
          clienteId: z.number().nullable().optional(),
          faturado: z.boolean().optional(),
        })
      )
      .mutation(() => legacyApiDisabled("Carteira manual")),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(() => legacyApiDisabled("Carteira manual")),

    /**
     * PV Aberto direto do ERP (MetricsPROD): Status Liberado + tipo PRG,
     * uma linha por pedido × SKU × mês de entrega.
     */
    syncFromErp: protectedProcedure.mutation(() => syncCarteiraFromErp()),

    pivotGrade: protectedProcedure.query(() => getCarteiraPvPivotGrade()),
  }),

  // ==================== FORECAST ====================
  forecasts: router({
    list: protectedProcedure
      .input(z.object({ limit: z.number().default(100) }).optional())
      .query(({ input }) => db.listForecasts(input?.limit)),

    create: protectedProcedure
      .input(z.object({
        codigo: z.string().optional(),
        competencia: z.string(),
        canalVenda: z.string().optional(),
        clienteId: z.number().nullable().optional(),
        receitaBruta: z.string(),
      }))
      .mutation(({ input }) => {
        const { competencia, ...rest } = input;
        return db.createForecast({ ...rest, competencia: new Date(competencia) });
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        codigo: z.string().optional(),
        competencia: z.string().optional(),
        canalVenda: z.string().optional(),
        clienteId: z.number().nullable().optional(),
        receitaBruta: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, competencia, ...rest } = input;
        return db.updateForecast(id, {
          ...rest,
          competencia: competencia ? new Date(competencia) : undefined,
        });
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteForecast(input.id)),

    importBatch: protectedProcedure
      .input(z.array(z.object({
        codigo: z.string().optional(),
        competencia: z.string(),
        canalVenda: z.string().optional(),
        clienteId: z.number().nullable().optional(),
        receitaBruta: z.string(),
      })))
      .mutation(({ input }) => {
        const data = input.map(item => ({
          ...item,
          competencia: new Date(item.competencia),
        }));
        return db.createForecastsBatch(data);
      }),
  }),

  // ==================== ORCAMENTOS ====================
  orcamentos: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional() }).optional())
      .query(({ input }) => db.listOrcamentos(input?.ano)),

    create: protectedProcedure
      .input(z.object({
        ano: z.number(),
        mes: z.number().min(1).max(12),
        familiaId: z.number().nullable().optional(),
        valorMeta: z.string(),
      }))
      .mutation(({ input }) => db.createOrcamento(input)),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        ano: z.number().optional(),
        mes: z.number().min(1).max(12).optional(),
        familiaId: z.number().nullable().optional(),
        valorMeta: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...rest } = input;
        return db.updateOrcamento(id, rest);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteOrcamento(input.id)),

    importBatch: protectedProcedure
      .input(z.array(z.object({
        ano: z.number(),
        mes: z.number().min(1).max(12),
        familiaId: z.number().nullable().optional(),
        valorMeta: z.string(),
      })))
      .mutation(({ input }) => db.createOrcamentosBatch(input)),
  }),

  // ==================== PREVISOES ====================
  previsoes: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional() }).optional())
      .query(({ input }) => db.listPrevisoes(input?.ano)),

    create: protectedProcedure
      .input(z.object({
        produtoId: z.number().nullable().optional(),
        familiaId: z.number().nullable().optional(),
        ano: z.number(),
        mes: z.number().min(1).max(12),
        valorPrevisto: z.string(),
        modeloUtilizado: z.string().optional(),
        mape: z.string().optional(),
        wmape: z.string().optional(),
      }))
      .mutation(({ input }) => db.createPrevisao(input)),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        produtoId: z.number().nullable().optional(),
        familiaId: z.number().nullable().optional(),
        ano: z.number().optional(),
        mes: z.number().min(1).max(12).optional(),
        valorPrevisto: z.string().optional(),
        modeloUtilizado: z.string().optional(),
        mape: z.string().optional(),
        wmape: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...rest } = input;
        return db.updatePrevisao(id, rest);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deletePrevisao(input.id)),

    importBatch: protectedProcedure
      .input(z.array(z.object({
        produtoId: z.number().nullable().optional(),
        familiaId: z.number().nullable().optional(),
        ano: z.number(),
        mes: z.number().min(1).max(12),
        valorPrevisto: z.string(),
        modeloUtilizado: z.string().optional(),
        mape: z.string().optional(),
        wmape: z.string().optional(),
      })))
      .mutation(({ input }) => db.createPrevisoesBatch(input)),
  }),

  // ==================== COLABORACOES ====================
  colaboracoes: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional(), ciclo: z.number().optional() }).optional())
      .query(({ input }) => db.listColaboracoes(input?.ano, input?.ciclo)),

    create: protectedProcedure
      .input(z.object({
        ano: z.number(),
        ciclo: z.number(),
        colaborador: z.enum(["COMERCIAL", "MARKETING", "PLANEJAMENTO", "FINANCEIRO"]),
        status: z.enum(["PENDENTE", "EM_ANDAMENTO", "APROVADO", "REJEITADO"]).default("PENDENTE"),
        observacoes: z.string().optional(),
      }))
      .mutation(({ input }) => db.createColaboracao(input)),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        ano: z.number().optional(),
        ciclo: z.number().optional(),
        colaborador: z.enum(["COMERCIAL", "MARKETING", "PLANEJAMENTO", "FINANCEIRO"]).optional(),
        status: z.enum(["PENDENTE", "EM_ANDAMENTO", "APROVADO", "REJEITADO"]).optional(),
        observacoes: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...rest } = input;
        return db.updateColaboracao(id, rest);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteColaboracao(input.id)),
  }),

  // ==================== CICLO COMERCIAL (MTS/JITO/PV/CRM) ====================
  cicloComercial: router({
    list: protectedProcedure.query(() => db.listCiclosComerciais()),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getCicloComercial(input.id)),

    itens: protectedProcedure
      .input(
        z.object({
          cicloId: z.number(),
          planoColab: z.enum(["MTS", "JITO", "PV_MTO", "CRM"]).optional(),
        })
      )
      .query(({ input }) => db.listCicloComercialItens(input.cicloId, input.planoColab)),

    consolidado: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => db.getCicloComercialConsolidado(input.cicloId)),

    gradeMts: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getGradeMtsDados(input.cicloId)),

    /** Realizado mensal 2025/2026 (e outros anos) para grade MTS. */
    realizadoAnual: protectedProcedure
      .input(z.object({ anos: z.array(z.number()).default([2025, 2026]) }))
      .query(({ input }) => getRealizadoAnualPorSku(input.anos)),

    updateItem: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          m1: z.string().nullable().optional(),
          m2: z.string().nullable().optional(),
          m3: z.string().nullable().optional(),
          m4: z.string().nullable().optional(),
          m5: z.string().nullable().optional(),
          m6: z.string().nullable().optional(),
          m7: z.string().nullable().optional(),
          m8: z.string().nullable().optional(),
          m9: z.string().nullable().optional(),
          m10: z.string().nullable().optional(),
          m11: z.string().nullable().optional(),
          m12: z.string().nullable().optional(),
          qtdeColaborada: z.string().optional(),
          projetar: z.boolean().optional(),
          planoColab: z.enum(["MTS", "JITO", "PV_MTO", "CRM"]).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const { id, ...rest } = input;
        return db.updateCicloComercialItem(id, rest, {
          isAdmin: ctx.user?.role === "admin",
          usuario: ctx.user?.email || ctx.user?.name || null,
        });
      }),

    updateStatus: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          status: z.enum(["ABERTO", "EM_COLABORACAO", "CONSENSO", "APROVADO", "CONGELADO"]),
          comentario: z.string().optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (!isCicloStatus(input.status)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Status inválido" });
        }
        return transicionarCiclo({
          cicloId: input.id,
          next: input.status as CicloStatus,
          usuario: ctx.user?.email || ctx.user?.name || null,
          comentario: input.comentario,
          isAdmin: ctx.user?.role === "admin",
        });
      }),

    historicoStatus: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(async ({ input }) => {
        const database = await db.getDb();
        if (!database) return [];
        return database
          .select()
          .from(cicloStatusHistorico)
          .where(eq(cicloStatusHistorico.cicloId, input.cicloId));
      }),

    snapshot: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getLatestSnapshot(input.cicloId)),

    compararCiclos: protectedProcedure
      .input(z.object({ cicloA: z.number(), cicloB: z.number() }))
      .query(({ input }) => compararCiclos(input.cicloA, input.cicloB)),

    acuracidadeSnapshot: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(async ({ input }) => {
        const { acuracidadeSnapshot } = await import("./services/ciclo-acuracidade");
        return acuracidadeSnapshot(input.cicloId);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        const ciclo = await db.getCicloComercial(input.id);
        if (ciclo?.status && isCicloSomenteLeitura(ciclo.status)) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Ciclo aprovado ou congelado não pode ser excluído.",
          });
        }
        return db.deleteCicloComercial(input.id);
      }),

    desagregarDoJob: protectedProcedure
      .input(
        z.object({
          jobId: z.number(),
          nomeCiclo: z.string().optional(),
          anoInicio: z.number().optional(),
          mesInicio: z.number().min(1).max(12).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        return desagregarJobParaCicloComercial({
          jobId: input.jobId,
          nomeCiclo: input.nomeCiclo,
          anoInicio: input.anoInicio,
          mesInicio: input.mesInicio,
          createdBy: ctx.user?.email || ctx.user?.name || "usuario",
        });
      }),

    syncPvFromCarteira: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .mutation(({ input, ctx }) =>
        syncPvFromCarteira(input.cicloId, { ajusteAdmin: ctx.user?.role === "admin" })
      ),

    pvMtoGrade: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getPvMtoPivotGrade(input.cicloId)),

    importCrm: protectedProcedure
      .input(
        z.object({
          cicloId: z.number(),
          headers: z.array(z.string()).length(15),
          rows: z.array(
            z.object({
              sku: z.string(),
              descricao: z.string().optional(),
              marca: z.string().optional(),
              card: z.string().optional(),
              cliente: z.string().optional(),
              gestor: z.string().optional(),
              temperatura: z.string().optional(),
              tipo: z.string().optional(),
              orcamento: z.number().optional(),
              dataFaturamento: z.string().optional(),
              qtdMes: z.number().optional(),
              valorVenda: z.number().optional(),
              valorTotal: z.number().optional(),
              qtdeTotal: z.number().optional(),
              modalidade: z.string().optional(),
              tipoNegocio: z.string().optional(),
              m1: z.number().optional(),
              m2: z.number().optional(),
              m3: z.number().optional(),
              m4: z.number().optional(),
              m5: z.number().optional(),
              m6: z.number().optional(),
              m7: z.number().optional(),
              m8: z.number().optional(),
              m9: z.number().optional(),
              m10: z.number().optional(),
              m11: z.number().optional(),
              m12: z.number().optional(),
            })
          ),
        })
      )
      .mutation(async ({ input, ctx }) => {
        assertCrmExcelHeaders(input.headers);
        assertCrmImportRows(input.rows);
        const ciclo = await db.getCicloComercial(input.cicloId);
        if (ciclo && isCicloSomenteLeitura(ciclo.status)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Ciclo aprovado ou congelado não aceita importação CRM." });
        }
        if (ciclo?.status === "CONSENSO" && ctx.user?.role !== "admin") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Em CONSENSO o CRM só pode ser ajustado por admin.",
          });
        }
        return importCrmParaCiclo(input.cicloId, input.rows);
      }),

    pipedriveStatus: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(async ({ input }) => {
        const runtime = runtimePipedrive();
        try {
          return await statusPipedrive({ config: runtime.config, repo: runtime.repo, cicloId: input.cicloId });
        } catch (err) {
          erroPipedrive(err);
        }
      }),

    previewPipedrive: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .mutation(async ({ input }) => {
        const runtime = runtimePipedrive();
        try {
          return await previaPipedrive({
            config: runtime.config,
            repo: runtime.repo,
            extrair: runtime.extrair,
            cicloId: input.cicloId,
          });
        } catch (err) {
          erroPipedrive(err);
        }
      }),

    syncPipedrive: protectedProcedure
      .input(z.object({ cicloId: z.number(), previewHash: z.string().min(16) }))
      .mutation(async ({ input, ctx }) => {
        const runtime = runtimePipedrive();
        try {
          return await syncPipedrive({
            config: runtime.config,
            repo: runtime.repo,
            extrair: runtime.extrair,
            cicloId: input.cicloId,
            previewHash: input.previewHash,
            usuario: usuarioAtual(ctx.user),
          });
        } catch (err) {
          erroPipedrive(err);
        }
      }),

    undoLastPipedriveSync: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const runtime = runtimePipedrive();
        try {
          return await desfazerPipedrive({
            repo: runtime.repo,
            cicloId: input.cicloId,
            usuario: usuarioAtual(ctx.user),
          });
        } catch (err) {
          erroPipedrive(err);
        }
      }),

    fecharCiclo: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const ciclo = await db.getCicloComercial(input.id);
        if (!ciclo) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Ciclo não encontrado." });
        }
        if (isCicloSomenteLeitura(ciclo.status)) {
          return { status: ciclo.status as "APROVADO" | "CONGELADO" };
        }
        const [resumoRs, itens] = await Promise.all([
          getResumoRs(input.id),
          db.listCicloComercialItens(input.id),
        ]);
        if (itens.length === 0) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "O ciclo não possui itens para fechar.",
          });
        }
        if (resumoRs.skusSemPreco.length > 0) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Existem SKUs sem preço de venda: " + resumoRs.skusSemPreco.slice(0, 20).join(", "),
          });
        }
        const crmSemTipo = itens.filter(item => item.planoColab === "CRM" && !item.crmTipo);
        if (crmSemTipo.length > 0) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Reimporte ${crmSemTipo.length} itens CRM sem classificação (Colaboração/Aposta).`,
          });
        }
        return fecharCicloComHistorico({
          cicloId: input.id,
          usuario: ctx.user?.email || ctx.user?.name || null,
          isAdmin: ctx.user?.role === "admin",
        });
      }),

    pvVsCrm: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getPvVsCrmDetalhado(input.cicloId)),

    resumoRs: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getResumoRs(input.cicloId)),

    baseCicloFull: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getBaseCicloFull(input.cicloId)),

    consolidadoArquivo: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getConsolidadoArquivo(input.cicloId)),

    resumoProd: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getResumoProd(input.cicloId)),

    mtoVariacao: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getMtoVariacao(input.cicloId)),

    relatorioRfs: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getRelatorioRfs(input.cicloId)),

    aaComparativo: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => getAaPrevReal(input.cicloId)),
  }),

  sazonalidadeMarca: router({
    list: protectedProcedure.query(() => legacyApiDisabled("Cadastro Sazonalidade Marca")),
  }),

  // ==================== CONSENSOS ====================
  consensos: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional(), ciclo: z.number().optional() }).optional())
      .query(({ input }) => db.listConsensos(input?.ano, input?.ciclo)),

    create: protectedProcedure
      .input(z.object({
        ano: z.number(),
        ciclo: z.number(),
        status: z.enum(["ABERTO", "EM_REVISAO", "APROVADO", "FECHADO"]).default("ABERTO"),
        dataAprovacao: z.string().optional(),
        observacoes: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { dataAprovacao, ...rest } = input;
        return db.createConsenso({
          ...rest,
          dataAprovacao: dataAprovacao ? new Date(dataAprovacao) : undefined,
        });
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        ano: z.number().optional(),
        ciclo: z.number().optional(),
        status: z.enum(["ABERTO", "EM_REVISAO", "APROVADO", "FECHADO"]).optional(),
        dataAprovacao: z.string().optional(),
        observacoes: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, dataAprovacao, ...rest } = input;
        return db.updateConsenso(id, {
          ...rest,
          dataAprovacao: dataAprovacao ? new Date(dataAprovacao) : undefined,
        });
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteConsenso(input.id)),
  }),

  // ==================== METAS DE PRODUCAO ====================
  metasProducao: router({
    list: protectedProcedure
      .input(z.object({ ano: z.number().optional(), recursoId: z.number().optional() }).optional())
      .query(({ input }) => db.listMetasProducao(input?.ano, input?.recursoId)),

    create: protectedProcedure
      .input(z.object({
        ano: z.number(),
        mes: z.number().min(1).max(12),
        recursoId: z.number(),
        disponibilidadeMeta: z.string().optional(),
        performanceMeta: z.string().optional(),
        qualidadeMeta: z.string().optional(),
        irogMeta: z.string().optional(),
      }))
      .mutation(({ input }) => db.createMetaProducao(input)),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        ano: z.number().optional(),
        mes: z.number().min(1).max(12).optional(),
        recursoId: z.number().optional(),
        disponibilidadeMeta: z.string().optional(),
        performanceMeta: z.string().optional(),
        qualidadeMeta: z.string().optional(),
        irogMeta: z.string().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...rest } = input;
        return db.updateMetaProducao(id, rest);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteMetaProducao(input.id)),
  }),

  // ==================== FATURAMENTO ====================
  faturamento: router({
    list: protectedProcedure
      .input(
        z
          .object({
            limit: z.number().min(1).max(5000).default(100),
            offset: z.number().min(0).default(0),
            year: z.number().int().optional(),
            month: z.number().int().min(1).max(12).optional(),
          })
          .optional(),
      )
      .query(({ input }) =>
        db.listFaturamento({
          limit: input?.limit ?? 100,
          offset: input?.offset ?? 0,
          year: input?.year,
          month: input?.month,
        }),
      ),
    
    stats: protectedProcedure
      .input(
        z
          .object({
            year: z.number().int().optional(),
            month: z.number().int().min(1).max(12).optional(),
          })
          .optional(),
      )
      .query(({ input }) => db.getFaturamentoStats({ year: input?.year, month: input?.month })),
    
    porMes: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getFaturamentoPorMes(input.ano)),

    /** Pré-check: mês fechado (anterior ao vigente) tem faturamento? */
    mesFechadoCheck: protectedProcedure.query(() => db.getFaturamentoMesFechadoCheck()),

    importBatch: protectedProcedure
      .input(z.array(z.object({ dataEmissao: z.string() })))
      .mutation(() => legacyApiDisabled("Importação manual de faturamento")),
    
    clear: protectedProcedure.mutation(() => db.clearFaturamento()),

    /** Testa conexão com MetricsPROD (SQL Server ERP). */
    testSqlConnection: protectedProcedure.query(() => testErpConnection()),

    /**
     * Sincroniza faturamento a partir da query SQL do ERP (substitui planilha).
     * Limpa a base local e recarrega os itens faturados de MetricsPROD.
     */
    syncFromSql: protectedProcedure
      .input(z.object({ clearBefore: z.boolean().default(true) }).optional())
      .mutation(({ input }) => syncFaturamentoFromSql({ clearBefore: input?.clearBefore ?? true })),

    /** Recarrega anos fechados com o mesmo mapeamento da carga de 2026, sem mexer nos demais. */
    syncYears: protectedProcedure
      .input(z.object({ years: z.array(z.number().int().min(2000).max(2100)).min(1).max(6) }))
      .mutation(({ input }) => startFaturamentoYearsSync(input.years)),

    syncYearsStatus: protectedProcedure.query(() => getFaturamentoYearsSyncStatus()),

    /**
     * Descarta CFOP fora da lista e puxa notas novas desde a última data local.
     * A tela de faturamento chama isso ao abrir.
     */
    refreshRecent: protectedProcedure
      .input(z.object({ force: z.boolean().optional() }).optional())
      .mutation(({ input }) => startRefreshRecentBackground({ force: input?.force === true })),

    refreshRecentStatus: protectedProcedure.query(() => getRefreshRecentStatus()),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteFaturamento(input.id)),
  }),

  // ==================== TABELAS AUXILIARES ====================
  statusCadastro: router({
    list: protectedProcedure.query(() => db.listStatusCadastro()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createStatusCadastro(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateStatusCadastro(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteStatusCadastro(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createStatusCadastroBatch(input)),
  }),

  tiposNegocio: router({
    list: protectedProcedure.query(() => db.listTiposNegocio()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createTipoNegocio(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateTipoNegocio(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteTipoNegocio(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createTiposNegocioBatch(input)),
  }),

  tiposEstoque: router({
    list: protectedProcedure.query(() => db.listTiposEstoque()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createTipoEstoque(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateTipoEstoque(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteTipoEstoque(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createTiposEstoqueBatch(input)),
  }),

  linhas: router({
    list: protectedProcedure.query(() => db.listLinhas()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createLinha(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateLinha(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteLinha(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createLinhasBatch(input)),
  }),

  modelos: router({
    list: protectedProcedure.query(() => db.listModelos()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createModelo(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateModelo(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteModelo(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createModelosBatch(input)),
  }),

  tamanhos: router({
    list: protectedProcedure.query(() => db.listTamanhos()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ordem: z.number().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createTamanho(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ordem: z.number().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateTamanho(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteTamanho(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), descricao: z.string().optional(), ordem: z.number().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createTamanhosBatch(input)),
  }),

  // ==================== MARCAS ====================
  marcas: router({
    list: protectedProcedure.query(() => db.listMarcas()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), grupoMarca: z.string().optional(), ramoAtuacao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createMarca(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), grupoMarca: z.string().optional(), ramoAtuacao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateMarca(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteMarca(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), grupoMarca: z.string().optional(), ramoAtuacao: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createMarcasBatch(input)),
  }),

  // ==================== GESTORES COMERCIAIS ====================
  gestores: router({
    list: protectedProcedure.query(() => db.listGestores()),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), email: z.string().optional(), telefone: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createGestor(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), email: z.string().optional(), telefone: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateGestor(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteGestor(input.id)),
    importBatch: protectedProcedure
      .input(z.array(z.object({ nome: z.string(), email: z.string().optional(), telefone: z.string().optional(), ativo: z.boolean().optional() })))
      .mutation(({ input }) => db.createGestoresBatch(input)),
  }),

  // ==================== GESTOR x MARCA ====================
  gestorMarca: router({
    list: protectedProcedure.query(() => db.listGestorMarcaComDetalhes()),
    create: protectedProcedure
      .input(z.object({ gestorId: z.number(), marcaId: z.number(), dataInicio: z.string().optional(), dataFim: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => {
        const data = {
          ...input,
          dataInicio: input.dataInicio ? new Date(input.dataInicio) : undefined,
          dataFim: input.dataFim ? new Date(input.dataFim) : undefined,
        };
        return db.createGestorMarca(data);
      }),
    update: protectedProcedure
      .input(z.object({ id: z.number(), gestorId: z.number().optional(), marcaId: z.number().optional(), dataInicio: z.string().optional(), dataFim: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => {
        const { id, dataInicio, dataFim, ...rest } = input;
        const data = {
          ...rest,
          dataInicio: dataInicio ? new Date(dataInicio) : undefined,
          dataFim: dataFim ? new Date(dataFim) : undefined,
        };
        return db.updateGestorMarca(id, data);
      }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteGestorMarca(input.id)),
    importMerge: protectedProcedure
      .input(z.array(z.object({ marca: z.string(), gestor: z.string().default("") })))
      .mutation(({ input }) => applyGestorMarcaImportMerge(input)),
  }),

  // ==================== DE-PARA DE CÓDIGOS ====================
  deParaCodigos: router({
    list: protectedProcedure.query(() => db.listDeParaCodigos()),

    listEnriched: protectedProcedure.query(() => listDeParaCodigosComDescricoes()),
    diagnostico: protectedProcedure.query(async () => {
      const rows = await db.listDeParaCodigos();
      return diagnosticarDePara(rows);
    }),
    create: protectedProcedure
      .input(z.object({ 
        skuAntigo: z.string().min(1), 
        skuNovo: z.string().min(1), 
      }))
      .mutation(async ({ input }) => {
        try {
          await exigirProdutosCadastrados([input.skuAntigo, input.skuNovo]);
          const result = await db.createDeParaCodigo(input);
          invalidateDeParaCache();
          invalidateDeParaEnrichedCache();
          return result;
        } catch (err) {
          throw erroNegocioDePara(err);
        }
      }),
    update: protectedProcedure
      .input(z.object({ 
        id: z.number(), 
        skuAntigo: z.string().optional(), 
        skuNovo: z.string().optional(), 
      }))
      .mutation(async ({ input }) => {
        try {
          const codigos = [input.skuAntigo, input.skuNovo].filter((codigo): codigo is string => Boolean(codigo));
          await exigirProdutosCadastrados(codigos);
          const { id, ...rest } = input;
          const result = await db.updateDeParaCodigo(id, rest);
          invalidateDeParaCache();
          invalidateDeParaEnrichedCache();
          return result;
        } catch (err) {
          throw erroNegocioDePara(err);
        }
      }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      const result = await db.deleteDeParaCodigo(input.id);
      invalidateDeParaCache();
      invalidateDeParaEnrichedCache();
      return result;
    }),
    importBatch: protectedProcedure
      .input(z.array(z.object({ 
        skuAntigo: z.string(), 
        skuNovo: z.string(), 
      })))
      .mutation(async ({ input }) => {
        try {
          await exigirProdutosCadastrados(input.flatMap(item => [item.skuAntigo, item.skuNovo]));
          const result = await db.createDeParaCodigosBatch(input);
          invalidateDeParaCache();
          invalidateDeParaEnrichedCache();
          return result;
        } catch (err) {
          throw erroNegocioDePara(err);
        }
      }),
    getCodigoAtual: protectedProcedure
      .input(z.object({ codigo: z.string() }))
      .query(({ input }) => db.getCodigoAtual(input.codigo)),
  }),

  // ==================== SHAREPOINT ====================
  sharepoint: router({
    getConfig: protectedProcedure.query(() => sharepoint.getSharepointConfig()),
    
    saveConfig: protectedProcedure
      .input(z.object({
        tenantId: z.string().optional(),
        clientId: z.string().optional(),
        clientSecret: z.string().optional(),
        siteUrl: z.string().optional(),
        folderPath: z.string().optional(),
        arquivoProdutos: z.string().optional(),
        arquivoFaturamento: z.string().optional(),
        arquivoClientes: z.string().optional(),
        intervaloHoras: z.number().optional(),
        ativo: z.boolean().optional(),
      }))
      .mutation(({ input }) => sharepoint.saveSharepointConfig(input)),
    
    testarConexao: protectedProcedure.mutation(() => sharepoint.testarConexaoSharepoint()),
    
    sincronizar: protectedProcedure
      .input(z.object({
        tipo: z.enum(["produtos", "faturamento", "clientes", "todos"]),
      }))
      .mutation(async ({ input, ctx }) => {
        const executadoPor = ctx.user?.name || ctx.user?.email || "usuario";
        return sharepoint.executarSincronizacao(input.tipo, executadoPor);
      }),
    
    getLogs: protectedProcedure
      .input(z.object({ limit: z.number().optional() }).optional())
      .query(({ input }) => sharepoint.getSyncLogs(input?.limit || 50)),
  }),

  // ==================== PREVISAO PYTHON ====================
  previsaoPython: router({
    list: protectedProcedure
      .input(z.object({ limit: z.number().default(20) }).optional())
      .query(({ input }) => previsaoPythonService.listPrevisaoJobs(input?.limit ?? 20)),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => previsaoPythonService.getPrevisaoJobById(input.id)),

    create: protectedProcedure
      .input(
        z.object({
          vendas: z.object({
            fileName: z.string().min(1),
            contentBase64: z.string().min(1),
          }),
          previsto: z
            .object({
              fileName: z.string().min(1),
              contentBase64: z.string().min(1),
            })
            .optional(),
          clientes: z
            .object({
              fileName: z.string().min(1),
              contentBase64: z.string().min(1),
            })
            .optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const createdBy = ctx.user?.email || ctx.user?.name || "usuario";
        const job = await previsaoPythonService.createAndQueuePrevisaoJob({
          createdBy,
          vendas: input.vendas,
          previsto: input.previsto,
          clientes: input.clientes,
        });
        return job;
      }),

    /** Atualiza o faturamento no ERP e só então gera as 3 bases e enfileira o Python. */
    createFromSistema: protectedProcedure
      .input(
        z
          .object({
            dataInicio: z.string().optional(),
            dataFim: z.string().optional(),
            scriptVersion: z.enum(["v5.2-COMPLETO", "v6-MTS"]).optional(),
          })
          .optional()
      )
      .mutation(async ({ input, ctx }) => {
        const faturamentoSync = await syncFaturamentoRecent({ force: true });
        if (!faturamentoSync.maxDepois) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Base de faturamento vazia. Carregue o histórico do ERP em Bases / Faturamento antes de gerar a previsão.",
          });
        }
        // CSV do Excel é opcional: a fonte oficial de Projetar é o cadastro no banco.
        const sourceSync = await syncEstatisticaIaCadastros({ requireFreshSources: false });
        const bases = await runGerarBasesOrThrow({
          dataInicio: input?.dataInicio,
          dataFim: input?.dataFim,
        });
        const createdBy = ctx.user?.email || ctx.user?.name || "usuario";
        const scriptVersion =
          input?.scriptVersion || previsaoPythonService.PREVISAO_SCRIPT_V52;
        const paramsV6 =
          scriptVersion === previsaoPythonService.PREVISAO_SCRIPT_V6
            ? await getPrevisaoV6ParametrosDefault()
            : null;
        const job = await previsaoPythonService.createAndQueuePrevisaoJob({
          createdBy,
          origin: "SYSTEM",
          scriptVersion,
          sourceMetadata: {
            cadastro: sourceSync.fontes,
            previstoOrigem: bases.stats.previstoOrigem,
            previsaoV6Params: paramsV6,
          },
          vendas: {
            fileName: "1- Base de Dados Vendas.xlsx",
            contentBase64: bases.vendasBase64,
          },
          previsto: bases.previstoBase64
            ? {
                fileName: "1-BasedeDadosPrevisto.xlsx",
                contentBase64: bases.previstoBase64,
              }
            : null,
          clientes: bases.clientesBase64
            ? {
                fileName: "1-BasedeDadosClientes.xlsx",
                contentBase64: bases.clientesBase64,
              }
            : null,
        });
        return { job, stats: bases.stats, sourceSync, faturamentoSync };
      }),

    /** Sincroniza Cadastros + Skus Projetar + Desconsiderar (Estatística IA → produtos). */
    syncEstatisticaIaCadastros: protectedProcedure
      .input(
        z
          .object({
            dirPath: z.string().optional(),
            requireFreshSources: z.boolean().optional(),
          })
          .optional()
      )
      .mutation(({ input }) =>
        syncEstatisticaIaCadastros({
          dir: input?.dirPath,
          requireFreshSources: input?.requireFreshSources ?? true,
        })
      ),

    gerarBasesPreview: protectedProcedure
      .input(
        z
          .object({
            dataInicio: z.string().optional(),
            dataFim: z.string().optional(),
          })
          .optional()
      )
      .mutation(async ({ input }) => {
        await syncFaturamentoRecent({ force: true });
        const bases = await runGerarBasesOrThrow({
          dataInicio: input?.dataInicio,
          dataFim: input?.dataFim,
        });
        return {
          stats: bases.stats,
          vendasBase64: bases.vendasBase64,
          previstoBase64: bases.previstoBase64,
          clientesBase64: bases.clientesBase64,
        };
      }),

    createCiclo13Upload: protectedProcedure
      .input(
        z.object({
          workbook: z.object({
            fileName: z.string().min(1),
            contentBase64: z.string().min(1),
          }),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const createdBy = ctx.user?.email || ctx.user?.name || "usuario";
        const job = await previsaoPythonService.createCiclo13UploadJob({
          createdBy,
          workbook: input.workbook,
        });
        return job;
      }),

    log: protectedProcedure
      .input(z.object({ id: z.number(), maxChars: z.number().default(40000).optional() }))
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobLog(input.id, input.maxChars ?? 40000)
      ),

    download: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => previsaoPythonService.getPrevisaoJobOutputAsBase64(input.id)),

    workbookMeta: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => previsaoPythonService.getPrevisaoJobWorkbookMeta(input.id)),

    analytics: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          monthsLimit: z.number().min(1).max(120).default(24).optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobAnalytics(input.id, input.monthsLimit ?? 24)
      ),

    executiveAnalytics: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobExecutiveAnalytics(input.id)
      ),

    customerAnalytics: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobCustomerAnalytics(input.id)
      ),

    customerDetailData: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          page: z.number().min(1).default(1).optional(),
          pageSize: z.number().min(1).max(250).default(100).optional(),
          search: z.string().default("").optional(),
          sortBy: z.string().default("").optional(),
          sortDir: z.enum(["asc", "desc"]).default("asc").optional(),
          sku: z.string().default("").optional(),
          codCliente: z.string().default("").optional(),
          comportamento: z.string().default("").optional(),
          fidelidade: z.string().default("").optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobCustomerDetailData(input.id, {
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 100,
          search: input.search ?? "",
          sortBy: input.sortBy ?? "",
          sortDir: input.sortDir ?? "asc",
          sku: input.sku ?? "",
          codCliente: input.codCliente ?? "",
          comportamento: input.comportamento ?? "",
          fidelidade: input.fidelidade ?? "",
        })
      ),

    explainability: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          limit: z.number().min(1).max(200).default(20).optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobExplainability(input.id, input.limit ?? 20)
      ),

    scenarioSnapshots: protectedProcedure
      .input(
        z.object({
          id: z.number(),
        })
      )
      .query(({ input }) => previsaoPythonService.listPrevisaoJobScenarioSnapshots(input.id)),

    createScenarioSnapshot: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          cicloRef: z.string().min(1),
          horizonteRef: z.string().optional(),
          titulo: z.string().optional(),
          observacoes: z.string().optional(),
        })
      )
      .mutation(({ input, ctx }) =>
        previsaoPythonService.createPrevisaoJobScenarioSnapshot(input.id, {
          cicloRef: input.cicloRef,
          horizonteRef: input.horizonteRef,
          titulo: input.titulo,
          observacoes: input.observacoes,
          createdBy: ctx.user?.email || ctx.user?.name || "usuario",
        })
      ),

    compareScenarioSnapshots: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          baseSnapshotId: z.number(),
          targetSnapshotId: z.number(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.comparePrevisaoJobScenarioSnapshots(
          input.id,
          input.baseSnapshotId,
          input.targetSnapshotId
        )
      ),

    cycleSummary: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          snapshotId: z.number().optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobCycleSummary(input.id, input.snapshotId)
      ),

    sheetPreview: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          sheetName: z.string().min(1),
          maxRows: z.number().default(100).optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobSheetPreview(
          input.id,
          input.sheetName,
          input.maxRows ?? 100
        )
      ),

    sheetData: protectedProcedure
      .input(
        z.object({
          id: z.number(),
          sheetName: z.string().min(1),
          page: z.number().min(1).default(1).optional(),
          pageSize: z.number().min(1).max(250).default(100).optional(),
          search: z.string().default("").optional(),
          sortBy: z.string().default("").optional(),
          sortDir: z.enum(["asc", "desc"]).default("asc").optional(),
          filters: z
            .array(
              z.object({
                column: z.string().min(1),
                value: z.string().min(1),
              })
            )
            .default([])
            .optional(),
        })
      )
      .query(({ input }) =>
        previsaoPythonService.getPrevisaoJobSheetData(input.id, input.sheetName, {
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 100,
          search: input.search ?? "",
          sortBy: input.sortBy ?? "",
          sortDir: input.sortDir ?? "asc",
          filters: input.filters ?? [],
        })
      ),

    v6ParametrosGet: protectedProcedure.query(async () => {
      const params = await getPrevisaoV6ParametrosDefault();
      return params ?? {};
    }),

    v6ParametrosSet: protectedProcedure
      .input(z.object({ valorJson: z.record(z.string(), z.unknown()) }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.user?.role !== "admin") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Somente administradores." });
        }
        await upsertPrevisaoV6Parametros(input.valorJson, ctx.user?.email || ctx.user?.name);
        return { ok: true };
      }),

    v6ImportPrevisaoOficial: protectedProcedure
      .input(
        z.object({
          fileName: z.string().min(1),
          contentBase64: z.string().min(1),
        })
      )
      .mutation(async ({ input, ctx }) => {
        if (ctx.user?.role !== "admin") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Somente administradores." });
        }
        const buf = Buffer.from(
          input.contentBase64.replace(/^data:[^;]+;base64,/, ""),
          "base64"
        );
        const wb = XLSX.read(buf, { type: "buffer" });
        const sheet = wb.Sheets[wb.SheetNames[0]!];
        const rows = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, {
          header: 1,
          defval: "",
        });
        const headerIdx = rows.findIndex(r =>
          r.some(c => String(c).toLowerCase().includes("cod"))
        );
        if (headerIdx < 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Cabeçalho não encontrado." });
        }
        const header = rows[headerIdx]!.map(c => String(c));
        const codCol = header.findIndex(h => /cod/i.test(h));
        const marcaCol = header.findIndex(h => /^marca$/i.test(h.trim()));
        const parsed: Array<{ sku: string; marca?: string; mesAlvo: string; qtd: number }> = [];
        const avisos: string[] = [];
        const dupSku = new Map<string, number>();
        const now = new Date();
        const ultimoFechadoAbs = now.getFullYear() * 12 + (now.getMonth() - 1);

        for (const row of rows.slice(headerIdx + 1)) {
          const sku = String(row[codCol] ?? "").trim();
          if (!sku) continue;
          dupSku.set(sku, (dupSku.get(sku) ?? 0) + 1);
          const marca = marcaCol >= 0 ? String(row[marcaCol] ?? "").trim() : undefined;
          for (let c = 0; c < header.length; c++) {
            const h = String(header[c] ?? "");
            const iso = parsePrevistoColumnHeader(h);
            if (!iso) continue;
            if (mesAlvoAbs(iso) > ultimoFechadoAbs) continue;
            const qtd = Number(row[c]);
            if (!Number.isFinite(qtd)) continue;
            parsed.push({ sku, marca, mesAlvo: iso, qtd });
          }
        }

        const dedup = new Map<string, { sku: string; marca?: string; mesAlvo: string; qtd: number }>();
        for (const row of parsed) {
          const k = `${row.sku}|${row.marca || ""}|${row.mesAlvo}`;
          const prev = dedup.get(k);
          if (prev) {
            prev.qtd += row.qtd;
          } else {
            dedup.set(k, { ...row });
          }
        }
        const merged = Array.from(dedup.values());
        if (merged.length < parsed.length) {
          avisos.push(`${parsed.length - merged.length} células duplicadas somadas`);
        }
        for (const [sku, n] of dupSku) {
          if (n > 1) avisos.push(`SKU ${sku} repetido ${n}× na planilha`);
        }

        await importPrevisaoOficialHistFromRows(merged, "upload_xlsx");
        return { linhas: merged.length, avisos };
      }),
  }),

  // ==================== NÍVEIS DE ACESSO ====================
  niveisAcesso: router({
    list: protectedProcedure.query(() => db.getAllNiveisAcesso()),
    
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getNivelAcessoById(input.id)),
    
    create: protectedProcedure
      .input(z.object({
        nivel: z.number(),
        nome: z.string().min(1),
        descricao: z.string().optional(),
        podeEditarCadastros: z.boolean().default(false),
        podeVerTodasMarcas: z.boolean().default(false),
        podeGerenciarUsuarios: z.boolean().default(false),
      }))
      .mutation(({ input }) => db.createNivelAcesso(input)),
    
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        nivel: z.number().optional(),
        nome: z.string().optional(),
        descricao: z.string().optional(),
        podeEditarCadastros: z.boolean().optional(),
        podeVerTodasMarcas: z.boolean().optional(),
        podeGerenciarUsuarios: z.boolean().optional(),
      }))
      .mutation(({ input }) => {
        const { id, ...data } = input;
        return db.updateNivelAcesso(id, data);
      }),
    
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(({ input }) => db.deleteNivelAcesso(input.id)),
    
    initPadrao: protectedProcedure.mutation(() => db.initNiveisAcessoPadrao()),
  }),

  // ==================== GERENCIAMENTO DE USUÁRIOS ====================
  usuarios: router({
    list: protectedProcedure.query(() => db.getAllUsers()),
    
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getUserById(input.id)),
    
    updateNivelAcesso: protectedProcedure
      .input(z.object({
        userId: z.number(),
        nivelAcesso: z.number(),
        ativo: z.boolean().optional(),
      }))
      .mutation(({ input }) => db.updateUserNivelAcesso(input.userId, input.nivelAcesso, input.ativo ?? true)),
    
    updateAtivo: protectedProcedure
      .input(z.object({
        userId: z.number(),
        ativo: z.boolean(),
      }))
      .mutation(({ input }) => db.updateUserAtivo(input.userId, input.ativo)),
    
    getMarcas: protectedProcedure
      .input(z.object({ userId: z.number() }))
      .query(({ input }) => db.getUsuarioMarcas(input.userId)),
    
    setMarcas: protectedProcedure
      .input(z.object({
        userId: z.number(),
        marcaIds: z.array(z.number()),
      }))
      .mutation(({ input }) => db.setUsuarioMarcas(input.userId, input.marcaIds)),
    
    addMarca: protectedProcedure
      .input(z.object({
        userId: z.number(),
        marcaId: z.number(),
      }))
      .mutation(({ input }) => db.addUsuarioMarca(input.userId, input.marcaId)),
    
    removeMarca: protectedProcedure
      .input(z.object({
        userId: z.number(),
        marcaId: z.number(),
      }))
      .mutation(({ input }) => db.removeUsuarioMarca(input.userId, input.marcaId)),
    
    getMarcasPermitidas: protectedProcedure
      .input(z.object({
        userId: z.number(),
        nivelAcesso: z.number(),
      }))
      .query(({ input }) => db.getMarcasPermitidas(input.userId, input.nivelAcesso)),
    
    // Retorna as marcas permitidas para o usuário logado
    minhasMarcas: protectedProcedure.query(async ({ ctx }) => {
      if (!ctx.user) return [];
      const nivelAcesso = (ctx.user as any).nivelAcesso || 1;
      return db.getMarcasPermitidas(ctx.user.id, nivelAcesso);
    }),
    
    // Criar novo usuário
    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1, "Nome é obrigatório"),
        email: z.string().email("Email inválido"),
        nivelAcesso: z.number().min(1).max(3).default(1),
      }))
      .mutation(({ input }) => db.createUser(input)),
    
    // Excluir usuário
    delete: protectedProcedure
      .input(z.object({ userId: z.number() }))
      .mutation(({ input }) => db.deleteUser(input.userId)),
    
    // Atualizar dados do usuário (nome e email)
    updateData: protectedProcedure
      .input(z.object({
        userId: z.number(),
        name: z.string().min(1).optional(),
        email: z.string().email().optional(),
      }))
      .mutation(({ input }) => {
        const { userId, ...data } = input;
        return db.updateUserData(userId, data);
      }),
  }),

  // ==================== TURNOS ====================
  turnos: router({
    list: protectedProcedure.query(() => db.listTurnos()),
    create: protectedProcedure
      .input(z.object({ 
        turnoHora: z.string().min(1), 
        horasTrabalho: z.string().default("00:00"), 
        horasRefeicao: z.string().optional().default("01:00"),
        horasTrabalhadas: z.string().optional().default("07:00"),
        diasTrabalhados: z.string().default("segunda - sexta"),
        horaExtra: z.boolean().default(false),
        ativo: z.boolean().default(true) 
      }))
      .mutation(({ input }) => db.createTurno(input)),
    update: protectedProcedure
      .input(z.object({ 
        id: z.number(), 
        turnoHora: z.string().optional(), 
        horasTrabalho: z.string().optional(), 
        horasRefeicao: z.string().optional(),
        horasTrabalhadas: z.string().optional(),
        diasTrabalhados: z.string().optional(),
        horaExtra: z.boolean().optional(),
        ativo: z.boolean().optional() 
      }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateTurno(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteTurno(input.id)),
  }),

  // ==================== RECURSOS MENSAIS ====================
  recursosMensais: router({
    listByRecurso: protectedProcedure
      .input(z.object({ recursoId: z.number(), ano: z.number() }))
      .query(({ input }) => db.listRecursosMensaisByRecurso(input.recursoId, input.ano)),
    saveConfig: protectedProcedure
      .input(z.object({ recursoId: z.number(), ano: z.number(), mes: z.number(), turnoId: z.number(), horasManutencao: z.number().optional(), horasExtras: z.number().optional(), velocidadeLiquida: z.number().optional() }))
      .mutation(({ input }) => db.saveRecursoMensal(input)),
    clearConfig: protectedProcedure
      .input(z.object({ recursoId: z.number(), ano: z.number() }))
      .mutation(({ input }) => db.clearRecursosMensais(input.recursoId, input.ano)),
  }),

  // ==================== FLUXOS ====================
  fluxos: router({
    list: protectedProcedure.query(() => db.listFluxos()),
    listComRecursos: protectedProcedure.query(() => db.getFluxosComRecursos()),
    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(({ input }) => db.getFluxoById(input.id)),
    create: protectedProcedure
      .input(z.object({ nome: z.string().min(1), descricao: z.string().optional(), ativo: z.boolean().default(true) }))
      .mutation(({ input }) => db.createFluxo(input)),
    update: protectedProcedure
      .input(z.object({ id: z.number(), nome: z.string().optional(), descricao: z.string().optional(), ativo: z.boolean().optional() }))
      .mutation(({ input }) => { const { id, ...data } = input; return db.updateFluxo(id, data); }),
    delete: protectedProcedure.input(z.object({ id: z.number() })).mutation(({ input }) => db.deleteFluxo(input.id)),
    setRecursos: protectedProcedure
      .input(z.object({ fluxoId: z.number(), recursoIds: z.array(z.number()) }))
      .mutation(({ input }) => db.setFluxoRecursos(input.fluxoId, input.recursoIds)),
    getRecursos: protectedProcedure
      .input(z.object({ fluxoId: z.number() }))
      .query(({ input }) => db.listFluxoRecursos(input.fluxoId)),
  }),

  // ==================== IMPORTACAO BASE CADASTROS ====================
  cadastrosSistema: router({
    importFromFolder: protectedProcedure
      .input(
        z
          .object({
            dirPath: z.string().optional(),
            dryRun: z.boolean().default(true),
            only: z.array(z.string()).optional(),
          })
          .optional()
      )
      .mutation(async ({ input }) => {
        const summary = await importSystemCadastros({
          dirPath: resolveDadosSistemaDir(input?.dirPath),
          dryRun: input?.dryRun ?? true,
          only: input?.only,
        });

        return summary;
      }),

    /** Carga operacional: CSVs mestres + marcas/gestores/vínculos + sazonalidade uniforme. */
    seedOperacional: protectedProcedure
      .input(
        z
          .object({
            dirPath: z.string().optional(),
            dryRun: z.boolean().default(false),
          })
          .optional()
      )
      .mutation(async ({ input }) => {
        const dirPath = resolveDadosSistemaDir(input?.dirPath);
        if (!fs.existsSync(dirPath)) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Pasta de cadastros não encontrada: ${dirPath}. Inclua "dados-sistema" no deploy.`,
          });
        }
        return seedDadosMestresOperacionais({
          dirPath,
          dryRun: input?.dryRun ?? false,
        });
      }),

    /**
     * Cria produtos e clientes a partir dos códigos distintos do faturamento local.
     * Idempotente — não duplica codItem / codigo / CNPJ já existentes.
     */
    seedFromFaturamento: protectedProcedure
      .input(z.object({ dryRun: z.boolean().default(false) }).optional())
      .mutation(({ input }) =>
        seedProdutosClientesFromFaturamento({ dryRun: input?.dryRun ?? false }),
      ),

    /** SKUs no faturamento que ainda não estão em Produtos. */
    pendingSkusFromFaturamento: protectedProcedure.query(() =>
      listPendingSkusFromFaturamento()
    ),

    acceptPendingSku: protectedProcedure
      .input(z.object({ codMaterial: z.string().min(1) }))
      .mutation(({ input }) => acceptPendingSkuFromFaturamento(input.codMaterial)),

    acceptPendingSkusBatch: protectedProcedure
      .input(
        z.object({
          codMaterials: z.array(z.string().min(1)).min(1).max(5000),
        })
      )
      .mutation(({ input }) =>
        acceptPendingSkusFromFaturamentoBatch(input.codMaterials, { skipIdentityDePara: true })
      ),

    acceptPendingSkusWithDePara: protectedProcedure
      .input(
        z.object({
          items: z
            .array(
              z.object({
                codMaterial: z.string().min(1),
                skuAntigo: z.string().nullable().optional(),
                cadastro: z
                  .object({
                    descricao: z.string().min(1).max(300),
                    marca: z.string().max(100).nullable().optional(),
                    tipoNegocio: z.string().max(20).nullable().optional(),
                    precoUnitario: z.number().min(0).nullable().optional(),
                  })
                  .nullable()
                  .optional(),
              })
            )
            .min(1)
            .max(5000),
        })
      )
      .mutation(async ({ input }) => {
        const t0 = Date.now();
        const n = input.items.length;
        const comDePara = input.items.filter(i => (i.skuAntigo ?? "").trim()).length;
        console.info(`[acceptPendingSkusWithDePara] inicio itens=${n} comDePara=${comDePara}`);
        try {
          const result = await acceptPendingSkusWithDePara(input.items);
          console.info(
            `[acceptPendingSkusWithDePara] fim itens=${n} criados=${result.criados} jaExistiam=${result.jaExistiam} ` +
              `deParaCriados=${result.deParaCriados} erros=${result.erros.length} ms=${Date.now() - t0}`
          );
          return result;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(
            `[acceptPendingSkusWithDePara] erro itens=${n} ms=${Date.now() - t0}: ${msg.slice(0, 300)}`
          );
          throw erroNegocioDePara(err);
        }
      }),

    suggestSkuReferencias: protectedProcedure
      .input(
        z.object({
          codMaterial: z.string().min(1),
          limit: z.number().min(1).max(20).optional(),
          descricao: z.string().max(300).optional(),
          marca: z.string().max(120).optional(),
        })
      )
      .query(({ input }) =>
        suggestSkuReferencias(input.codMaterial, input.limit ?? 10, {
          descricao: input.descricao,
          marca: input.marca,
        })
      ),

    suggestSkuReferenciasBatch: protectedProcedure
      .input(z.object({ codMaterials: z.array(z.string().min(1)).min(1).max(500) }))
      .mutation(({ input }) => suggestSkuReferenciasBatch(input.codMaterials)),

    /** Clientes no faturamento ainda não cadastrados. */
    pendingClientesFromFaturamento: protectedProcedure.query(() =>
      listPendingClientesFromFaturamento()
    ),

    acceptPendingCliente: protectedProcedure
      .input(z.object({ chave: z.string().min(1) }))
      .mutation(({ input }) => acceptPendingClienteFromFaturamento(input.chave)),

    /** Marcas no faturamento que ainda não estão em Marcas. */
    pendingMarcasFromFaturamento: protectedProcedure.query(() =>
      listPendingMarcasFromFaturamento()
    ),

    acceptPendingMarcas: protectedProcedure
      .input(z.object({ nomes: z.array(z.string().min(1)).optional() }).optional())
      .mutation(({ input }) => acceptPendingMarcasFromFaturamento(input?.nomes)),

    acceptPendingMarcasWithGestores: protectedProcedure
      .input(
        z.object({
          items: z
            .array(
              z.object({
                nome: z.string().min(1),
                gestorId: z.number().nullable().optional(),
              })
            )
            .min(1),
        })
      )
      .mutation(({ input }) => acceptPendingMarcasWithGestores(input.items)),

    /**
     * Baseline de capacidade: velocidade calibrada, config mensal (turno),
     * fluxos por linha e fluxoId nos produtos.
     */
    seedCapacidade: protectedProcedure
      .input(
        z
          .object({
            ano: z.number().int().optional(),
            cicloId: z.number().int().optional(),
            turnoHora: z.string().optional(),
            utilizacaoAlvo: z.number().min(0.3).max(0.95).optional(),
            dryRun: z.boolean().default(false),
            forceVelocidade: z.boolean().default(true),
          })
          .optional()
      )
      .mutation(({ input }) =>
        seedCapacidadeBaseline({
          ano: input?.ano,
          cicloId: input?.cicloId,
          turnoHora: input?.turnoHora,
          utilizacaoAlvo: input?.utilizacaoAlvo,
          dryRun: input?.dryRun ?? false,
          forceVelocidade: input?.forceVelocidade ?? true,
        })
      ),
  }),

  // ==================== DASHBOARD ====================
  dashboard: router({
    demanda: protectedProcedure.query(() => db.getDashboardDemanda()),
    
    vendasPorMes: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasPorMes(input.ano)),
    
    vendasPorMesConsolidadas: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasPorMesConsolidadas(input.ano)),
    
    vendasConsolidadasPorProduto: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasConsolidadasPorProduto(input.ano)),
    
    vendasPorMarca: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasPorMarca(input.ano)),
    
    vendasPorLinha: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasPorLinha(input.ano)),
    
    vendasPorUF: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(({ input }) => db.getVendasPorUF(input.ano)),

    acuracidade: protectedProcedure
      .input(z.object({ ano: z.number().optional() }).optional())
      .query(({ input }) => db.getIndicadoresAcuracidade(input?.ano)),
  }),

  // ==================== CÁLCULO DE CAPACIDADE ====================
  capacidade: router({
    calcular: protectedProcedure
      .input(z.object({ ano: z.number() }))
      .query(async ({ input }) => {
        // Buscar todos os dados necessários
        const recursos = await db.listRecursos();
        const recursosMensais = await db.listRecursosMensais(input.ano);
        const diasUteis = await db.listDiasUteis(input.ano);
        const turnos = await db.listTurnos();
        
        // Função para mapear diasTrabalhados do turno para tipoDias
        const getTipoDias = (diasTrabalhados: string): string => {
          if (diasTrabalhados.toLowerCase().includes('domingo')) {
            return '7-dias'; // Domingo - Domingo = 7 dias
          } else if (diasTrabalhados.toLowerCase().includes('sábado')) {
            return 'seg-sab'; // segunda - sábado = 6 dias
          } else {
            return 'seg-sex'; // segunda - sexta = 5 dias
          }
        };
        
        // Criar mapa de dias úteis por mês e tipo
        const diasUteisPorMesTipo: Record<string, number> = {};
        const diasUteisPorMes: Record<number, number> = {}; // Para exibição (usar seg-sex como padrão)
        diasUteis.forEach((d: any) => {
          const tipoDias = d.tipoDias || 'seg-sex';
          const key = `${d.mes}-${tipoDias}`;
          diasUteisPorMesTipo[key] = d.diasUteis;
          // Para exibição no header, usar seg-sex como referência
          if (tipoDias === 'seg-sex') {
            diasUteisPorMes[d.mes] = d.diasUteis;
          }
        });
        
        // Criar mapa de turnos por id
        const turnosPorId: Record<number, any> = {};
        turnos.forEach((t: any) => {
          turnosPorId[t.id] = t;
        });
        
        // Criar mapa de configurações mensais por recursoId e mês
        const configPorRecursoMes: Record<string, any> = {};
        recursosMensais.forEach((rm: any) => {
          const key = `${rm.recursoId}-${rm.mes}`;
          configPorRecursoMes[key] = rm;
        });
        
        // Calcular capacidade para cada recurso e mês
        const resultado = recursos.map((recurso: any) => {
          const capacidadeMensal: Record<number, number | null> = {};
          let capacidadeTotal = 0;
          
          for (let mes = 1; mes <= 12; mes++) {
            const key = `${recurso.id}-${mes}`;
            const config = configPorRecursoMes[key];
            
            if (config && config.turnoId) {
              const turno = turnosPorId[config.turnoId];
              if (turno) {
                // Determinar o tipo de dias baseado no turno
                const tipoDias = getTipoDias(turno.diasTrabalhados || 'segunda - sexta');
                const keyDias = `${mes}-${tipoDias}`;
                const diasUteisDoMes = diasUteisPorMesTipo[keyDias] || diasUteisPorMes[mes] || 0;
                
                // Converter horasTrabalhadas de "HH:MM" para número de horas
                const horasTrabalhadas = turno.horasTrabalhadas || "00:00";
                const [horas, minutos] = horasTrabalhadas.split(":").map(Number);
                const horasPorTurno = horas + (minutos || 0) / 60;
                
                // Extrair número de turnos do nome (ex: 2/10 = 2 turnos, 3/8 = 3 turnos)
                const turnoMatch = (turno.turnoHora || '').match(/^(\d+)\//);
                const numTurnos = turnoMatch ? parseInt(turnoMatch[1]) : 1;
                
                // Horas úteis = horas por turno × número de turnos
                const horasUteis = horasPorTurno * numTurnos;
                
                // Horas de manutenção
                const horasManutencao = parseFloat(config.horasManutencao || "0");
                
                // Horas extras
                const horasExtras = parseFloat(config.horasExtras || "0");
                
                // Velocidade líquida (do mês ou do recurso)
                const velocidadeLiquida = parseFloat(config.velocidadeLiquida || recurso.velocidadeLiquida || "0");
                
                // Cálculo: (Dias úteis × Horas úteis + Horas Extras - Horas Manutenção) × Velocidade Líquida
                const horasTotais = diasUteisDoMes * horasUteis + horasExtras;
                const horasDisponiveis = Math.max(0, horasTotais - horasManutencao);
                const capacidade = horasDisponiveis * velocidadeLiquida;
                
                capacidadeMensal[mes] = Math.round(capacidade);
                capacidadeTotal += capacidade;
              } else {
                capacidadeMensal[mes] = null;
              }
            } else {
              capacidadeMensal[mes] = null;
            }
          }
          
          return {
            recursoId: recurso.id,
            recursoNome: recurso.nome,
            linhaProducao: recurso.linhaProducao,
            linhaProduto: recurso.linhaProduto,
            tipoAcabamento: recurso.tipoAcabamento,
            grupoTrabalho: recurso.grupoTrabalho,
            tipo: recurso.tipo,
            velocidadeLiquida: parseFloat(recurso.velocidadeLiquida || "0"),
            capacidadeMensal,
            capacidadeTotal: Math.round(capacidadeTotal),
          };
        });
        
        return {
          ano: input.ano,
          diasUteisPorMes,
          recursos: resultado,
        };
      }),
  }),
  // ==================== PESQUISA GLOBAL ====================
  pesquisa: router({
    buscarRecursos: protectedProcedure
      .input(z.object({ termo: z.string().min(1) }))
      .query(async ({ input }) => {
        const recursos = await db.listRecursos();
        const termoLower = input.termo.toLowerCase();
        
        // Filtrar recursos pelo termo de busca
        const recursosFiltrados = recursos.filter((r: any) => 
          r.nome.toLowerCase().includes(termoLower)
        ).slice(0, 10); // Limitar a 10 resultados
        
        // Buscar configurações mensais para cada recurso encontrado
        const ano = new Date().getFullYear();
        const resultados = await Promise.all(
          recursosFiltrados.map(async (recurso: any) => {
            const configMensais = await db.listRecursosMensaisByRecurso(recurso.id, ano);
            const turnos = await db.listTurnos();
            const turnosPorId: Record<number, any> = {};
            turnos.forEach((t: any) => { turnosPorId[t.id] = t; });
            
            // Mapear configurações mensais com nome do turno
            const configComTurno = configMensais.map((cm: any) => ({
              ...cm,
              turnoNome: cm.turnoId ? turnosPorId[cm.turnoId]?.nome : null,
            }));
            
            return {
              id: recurso.id,
              nome: recurso.nome,
              tipo: recurso.tipo,
              tipoExecucao: recurso.tipoExecucao,
              tipoAcabamento: recurso.tipoAcabamento,
              linhaProducao: recurso.linhaProducao,
              linhaProduto: recurso.linhaProduto,
              grupoTrabalho: recurso.grupoTrabalho,
              velocidadeLiquida: parseFloat(recurso.velocidadeLiquida || "0"),
              ativo: recurso.ativo,
              configuracoesMensais: configComTurno,
            };
          })
        );
        
        return resultados;
      }),
  }),

  compraPapel: router({
    visao: protectedProcedure
      .input(z.object({ cicloId: z.number() }))
      .query(({ input }) => listarCompraPapel(input.cicloId)),
    salvar: protectedProcedure
      .input(
        z.object({
          cicloId: z.number(),
          itens: z.array(
            z.object({
              linhaId: z.string().min(1),
              papelId: z.number().nullable(),
              risco: z.enum(RISCOS_COMPRA).nullable(),
              comprar: z.enum(DECISOES_COMPRA),
              quantidade: z.number().min(0).nullable(),
              observacao: z.string().max(500),
            })
          ),
        })
      )
      .mutation(({ input, ctx }) =>
        salvarDecisoesCompraPapel({
          cicloId: input.cicloId,
          usuario: ctx.user?.email || ctx.user?.name || "usuario",
          itens: input.itens,
        })
      ),
    criarPapel: protectedProcedure
      .input(
        z.object({
          codigo: z.string().min(1),
          descricao: z.string().min(1),
          gramatura: z.string().optional(),
          formato: z.string().optional(),
          tipo: z.string().optional(),
          unidade: z.string().optional(),
        })
      )
      .mutation(({ input }) => criarPapel(input)),
    atualizarPapel: protectedProcedure
      .input(z.object({ id: z.number(), ativo: z.boolean() }))
      .mutation(({ input }) => atualizarPapel(input.id, input.ativo)),
    importarEstoque: protectedProcedure
      .input(
        z.object({
          linhas: z.array(
            z.object({
              codigo: z.string().min(1),
              quantidade: z.number().min(0),
              unidade: z.string().min(1),
              dataBase: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            })
          ),
        })
      )
      .mutation(({ input }) => importarEstoquePapel(input.linhas)),
    preverImportacao: protectedProcedure
      .input(
        z.object({
          cicloId: z.number(),
          linhas: z.array(
            z.object({
              linhaId: z.string(),
              papel: z.string(),
              risco: z.string(),
              comprar: z.string(),
              quantidade: z.string(),
              observacao: z.string(),
            })
          ),
        })
      )
      .mutation(({ input }) => preverImportacaoCompraPapel(input.cicloId, input.linhas)),
    confirmarImportacao: protectedProcedure
      .input(
        z.object({
          cicloId: z.number(),
          linhas: z.array(
            z.object({
              linhaId: z.string(),
              papel: z.string(),
              risco: z.string(),
              comprar: z.string(),
              quantidade: z.string(),
              observacao: z.string(),
            })
          ),
        })
      )
      .mutation(({ input, ctx }) =>
        confirmarImportacaoCompraPapel(input.cicloId, ctx.user?.email || ctx.user?.name || "usuario", input.linhas)
      ),
  }),
});

export type AppRouter = typeof appRouter;

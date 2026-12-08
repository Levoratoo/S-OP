/**
 * Persistência e leitura das saídas da previsão MTS v6.
 */

import { promises as fs } from "fs";
import path from "path";
import { eq } from "drizzle-orm";
import {
  previsaoOficialHist,
  previsaoV6Diagnostico,
  previsaoV6Mensal,
  previsaoV6Parametros,
  previsaoV6ResumoSku,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { mesAlvoAbs, normalizeMesAlvoToIso } from "../../shared/mes-alvo";
import { mergePrevisaoV6Parametros } from "../../shared/previsaoV6Defaults";

export const PREVISAO_V6_SCRIPT_VERSION = "v6-MTS";

export function isPrevisaoV6Job(scriptVersion: string | null | undefined) {
  return String(scriptVersion || "").trim() === PREVISAO_V6_SCRIPT_VERSION;
}

export async function getPrevisaoV6ParametrosDefault() {
  const db = await getDb();
  if (!db) return mergePrevisaoV6Parametros(null);
  const rows = await db
    .select()
    .from(previsaoV6Parametros)
    .where(eq(previsaoV6Parametros.chave, "default"))
    .limit(1);
  if (!rows[0]?.valorJson) return mergePrevisaoV6Parametros(null);
  try {
    const armazenado = JSON.parse(rows[0].valorJson) as Record<string, unknown>;
    return mergePrevisaoV6Parametros(armazenado);
  } catch {
    return mergePrevisaoV6Parametros(null);
  }
}

export async function upsertPrevisaoV6Parametros(
  valorJson: Record<string, unknown>,
  updatedBy?: string | null
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const json = JSON.stringify(valorJson);
  const existing = await db
    .select()
    .from(previsaoV6Parametros)
    .where(eq(previsaoV6Parametros.chave, "default"))
    .limit(1);
  if (existing[0]) {
    await db
      .update(previsaoV6Parametros)
      .set({ valorJson: json, updatedBy: updatedBy ?? null })
      .where(eq(previsaoV6Parametros.id, existing[0].id));
  } else {
    await db.insert(previsaoV6Parametros).values({
      chave: "default",
      valorJson: json,
      updatedBy: updatedBy ?? null,
    });
  }
}

type V6JsonPayload = {
  resumo: Array<Record<string, unknown>>;
  mensal: Array<Record<string, unknown>>;
  diagnostico: Array<Record<string, unknown>>;
};

export async function persistPrevisaoV6FromJson(jobId: number, jsonPath: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const raw = await fs.readFile(jsonPath, "utf8");
  const data = JSON.parse(raw) as V6JsonPayload;

  const resumoRows = (data.resumo || []).map(r => ({
    jobId,
    sku: String(r.sku ?? ""),
    marca: r.marca ? String(r.marca) : null,
    classeAbc: r.abc ? String(r.abc) : null,
    padraoSb: r.padrao_sb ? String(r.padrao_sb) : null,
    cicloVida: r.ciclo_vida ? String(r.ciclo_vida) : null,
    hist12m: r.hist_12m != null ? String(r.hist_12m) : null,
    prev12m: r.prev_12m != null ? String(r.prev_12m) : null,
    varPct: r.var_pct != null ? String(r.var_pct) : null,
    modelo: r.modelo ? String(r.modelo) : null,
    wmapeBacktest: r.wmape_backtest != null ? String(r.wmape_backtest) : null,
    wmapeOficial12m: r.wmape_oficial_12m != null ? String(r.wmape_oficial_12m) : null,
    vies: r.vies != null ? String(r.vies) : null,
    confianca: r.confianca ? String(r.confianca) : null,
    flags: r.flags ? String(r.flags) : null,
    motivo: r.motivo ? String(r.motivo) : null,
    fva: r.fva != null ? String(r.fva) : null,
    qtdContratual: null,
  }));

  const mensalRows = (data.mensal || []).map(m => ({
    jobId,
    sku: String(m.sku ?? ""),
    marca: m.marca ? String(m.marca) : null,
    mes: String(m.mes ?? ""),
    qtdPrevista: String(m.qtd_prevista ?? 0),
    p10: m.p10 != null ? String(m.p10) : null,
    p90: m.p90 != null ? String(m.p90) : null,
    modelo: m.modelo ? String(m.modelo) : null,
  }));

  const diagRows = (data.diagnostico || []).map(d => ({
    jobId,
    sku: String(d.sku ?? ""),
    modelo: String(d.modelo ?? ""),
    wmape: d.wmape != null ? String(d.wmape) : null,
    vies: d.vies != null ? String(d.vies) : null,
    descartado: Boolean(d.descartado),
    motivo: d.motivo ? String(d.motivo) : null,
  }));

  const chunk = 250;
  await db.transaction(async tx => {
    await tx.delete(previsaoV6Mensal).where(eq(previsaoV6Mensal.jobId, jobId));
    await tx.delete(previsaoV6ResumoSku).where(eq(previsaoV6ResumoSku.jobId, jobId));
    await tx.delete(previsaoV6Diagnostico).where(eq(previsaoV6Diagnostico.jobId, jobId));
    for (let i = 0; i < resumoRows.length; i += chunk) {
      if (resumoRows.slice(i, i + chunk).length) {
        await tx.insert(previsaoV6ResumoSku).values(resumoRows.slice(i, i + chunk));
      }
    }
    for (let i = 0; i < mensalRows.length; i += chunk) {
      if (mensalRows.slice(i, i + chunk).length) {
        await tx.insert(previsaoV6Mensal).values(mensalRows.slice(i, i + chunk));
      }
    }
    for (let i = 0; i < diagRows.length; i += chunk) {
      if (diagRows.slice(i, i + chunk).length) {
        await tx.insert(previsaoV6Diagnostico).values(diagRows.slice(i, i + chunk));
      }
    }
  });
}

function mensalSortKey(mes: string): number {
  const m = mes.trim().toLowerCase();
  const months = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const parts = m.split("-");
  if (parts.length < 2) return 0;
  const mi = months.indexOf(parts[0]!);
  const yr = parseInt(parts[1]!, 10);
  const ano = yr < 100 ? 2000 + yr : yr;
  return ano * 12 + (mi >= 0 ? mi : 0);
}

export async function loadPrevisaoV6MensalPorSku(jobId: number) {
  const db = await getDb();
  if (!db) return new Map<string, string[]>();
  const rows = await db
    .select()
    .from(previsaoV6Mensal)
    .where(eq(previsaoV6Mensal.jobId, jobId));

  const byKey = new Map<string, Array<{ mes: string; qtd: string }>>();
  for (const row of rows) {
    const sku = row.sku.trim().toUpperCase();
    const marca = (row.marca || "").trim();
    const key = marca ? `${sku}|${marca.toUpperCase()}` : sku;
    const list = byKey.get(key) ?? [];
    list.push({ mes: row.mes, qtd: String(row.qtdPrevista) });
    byKey.set(key, list);
  }
  const result = new Map<string, string[]>();
  for (const [key, list] of byKey) {
    list.sort((a, b) => mensalSortKey(a.mes) - mensalSortKey(b.mes));
    const vals = list.map(x => x.qtd);
    while (vals.length < 12) vals.push("0");
    result.set(key, vals.slice(0, 12));
    const skuOnly = key.split("|")[0]!;
    if (!result.has(skuOnly)) result.set(skuOnly, vals.slice(0, 12));
  }
  return result;
}

export async function exportPrevisaoOficialHistJson(): Promise<
  Array<{ sku: string; marca: string | null; mesAlvo: string; qtd: number }>
> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select().from(previsaoOficialHist);
  return rows.map(r => {
    const iso = normalizeMesAlvoToIso(r.mesAlvo) ?? r.mesAlvo;
    return {
      sku: r.sku,
      marca: r.marca,
      mesAlvo: iso,
      qtd: Number(r.qtdPrevista) || 0,
    };
  });
}

export async function importPrevisaoOficialHistFromRows(
  rows: Array<{ sku: string; marca?: string | null; mesAlvo: string; qtd: number }>,
  fonte = "upload_xlsx"
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (rows.length === 0) return;
  const values = rows.map(row => {
    const iso = normalizeMesAlvoToIso(row.mesAlvo) ?? row.mesAlvo.trim();
    return {
      sku: row.sku.trim(),
      marca: row.marca?.trim() || null,
      mesAlvo: iso,
      qtdPrevista: String(row.qtd),
      lag: 0,
      fonte,
    };
  });
  const chunk = 200;
  await db.transaction(async tx => {
    await tx.delete(previsaoOficialHist).where(eq(previsaoOficialHist.fonte, fonte));
    for (let i = 0; i < values.length; i += chunk) {
      const slice = values.slice(i, i + chunk);
      if (slice.length) await tx.insert(previsaoOficialHist).values(slice);
    }
  });
}

export function jsonPathForJob(workdir: string, outputFileName: string) {
  const base = path.join(workdir, outputFileName);
  return base.replace(/\.xlsx$/i, ".json");
}
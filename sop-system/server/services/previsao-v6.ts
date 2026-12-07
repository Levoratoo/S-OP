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

export const PREVISAO_V6_SCRIPT_VERSION = "v6-MTS";

export function isPrevisaoV6Job(scriptVersion: string | null | undefined) {
  return String(scriptVersion || "").trim() === PREVISAO_V6_SCRIPT_VERSION;
}

export async function getPrevisaoV6ParametrosDefault() {
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(previsaoV6Parametros)
    .where(eq(previsaoV6Parametros.chave, "default"))
    .limit(1);
  if (!rows[0]?.valorJson) return null;
  try {
    return JSON.parse(rows[0].valorJson) as Record<string, unknown>;
  } catch {
    return null;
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

  await db.delete(previsaoV6Mensal).where(eq(previsaoV6Mensal.jobId, jobId));
  await db.delete(previsaoV6ResumoSku).where(eq(previsaoV6ResumoSku.jobId, jobId));
  await db.delete(previsaoV6Diagnostico).where(eq(previsaoV6Diagnostico.jobId, jobId));

  for (const r of data.resumo || []) {
    await db.insert(previsaoV6ResumoSku).values({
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
      qtdContratual: null,
    });
  }

  for (const m of data.mensal || []) {
    await db.insert(previsaoV6Mensal).values({
      jobId,
      sku: String(m.sku ?? ""),
      marca: m.marca ? String(m.marca) : null,
      mes: String(m.mes ?? ""),
      qtdPrevista: String(m.qtd_prevista ?? 0),
      p10: m.p10 != null ? String(m.p10) : null,
      p90: m.p90 != null ? String(m.p90) : null,
      modelo: m.modelo ? String(m.modelo) : null,
    });
  }

  for (const d of data.diagnostico || []) {
    await db.insert(previsaoV6Diagnostico).values({
      jobId,
      sku: String(d.sku ?? ""),
      modelo: String(d.modelo ?? ""),
      wmape: d.wmape != null ? String(d.wmape) : null,
      vies: d.vies != null ? String(d.vies) : null,
      descartado: Boolean(d.descartado),
      motivo: d.motivo ? String(d.motivo) : null,
    });
  }
}

export async function loadPrevisaoV6MensalPorSku(jobId: number) {
  const db = await getDb();
  if (!db) return new Map<string, string[]>();
  const rows = await db
    .select()
    .from(previsaoV6Mensal)
    .where(eq(previsaoV6Mensal.jobId, jobId));

  const bySku = new Map<string, string[]>();
  for (const row of rows) {
    const key = row.sku.trim().toUpperCase();
    if (!bySku.has(key)) bySku.set(key, []);
    bySku.get(key)!.push(String(row.qtdPrevista));
  }
  const result = new Map<string, string[]>();
  for (const [sku, vals] of bySku) {
    while (vals.length < 12) vals.push("0");
    result.set(sku, vals.slice(0, 12));
  }
  return result;
}

export async function importPrevisaoOficialHistFromRows(
  rows: Array<{ sku: string; marca?: string | null; mesAlvo: string; qtd: number }>,
  fonte = "upload_xlsx"
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (rows.length === 0) return;
  await db.delete(previsaoOficialHist).where(eq(previsaoOficialHist.fonte, fonte));
  const chunk = 200;
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    await db.insert(previsaoOficialHist).values(
      slice.map(row => ({
        sku: row.sku.trim(),
        marca: row.marca?.trim() || null,
        mesAlvo: row.mesAlvo,
        qtdPrevista: String(row.qtd),
        lag: 1,
        fonte,
      }))
    );
  }
}

export function jsonPathForJob(workdir: string, outputFileName: string) {
  const base = path.join(workdir, outputFileName);
  return base.replace(/\.xlsx$/i, ".json");
}
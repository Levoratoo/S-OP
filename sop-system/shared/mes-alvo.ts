const MESES_PT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"] as const;

/** Converte cabeçalho ou valor legado para ISO AAAA-MM. */
export function normalizeMesAlvoToIso(raw: string): string | null {
  const t = (raw || "").trim();
  if (!t) return null;
  const iso = t.match(/^(\d{4})-(\d{1,2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const mo = Number(iso[2]);
    if (mo >= 1 && mo <= 12) return `${y.toString().padStart(4, "0")}-${mo.toString().padStart(2, "0")}`;
  }
  const slash = t.match(/^(\d{1,2})\s*\/\s*(\d{2,4})$/);
  if (slash) {
    const mo = Number(slash[1]);
    let yr = Number(slash[2]);
    if (yr < 100) yr += 2000;
    if (mo >= 1 && mo <= 12) return `${yr.toString().padStart(4, "0")}-${mo.toString().padStart(2, "0")}`;
  }
  const low = t.toLowerCase();
  const namedSlash = low.match(/^([a-zç]{3})\s*\/\s*(\d{2,4})$/);
  if (namedSlash) {
    const mi = MESES_PT.indexOf(namedSlash[1]!.slice(0, 3) as (typeof MESES_PT)[number]);
    if (mi >= 0) {
      let yr = Number(namedSlash[2]);
      if (yr < 100) yr += 2000;
      return `${yr.toString().padStart(4, "0")}-${String(mi + 1).padStart(2, "0")}`;
    }
  }
  const dash = low.match(/^([a-zç]{3})-(\d{2,4})$/);
  if (dash) {
    const mi = MESES_PT.indexOf(dash[1]!.slice(0, 3) as (typeof MESES_PT)[number]);
    if (mi >= 0) {
      let yr = Number(dash[2]);
      if (yr < 100) yr += 2000;
      return `${yr.toString().padStart(4, "0")}-${String(mi + 1).padStart(2, "0")}`;
    }
  }
  return null;
}

export function mesAlvoAbs(iso: string): number {
  const m = iso.match(/^(\d{4})-(\d{2})$/);
  if (!m) return 0;
  return Number(m[1]) * 12 + (Number(m[2]) - 1);
}

/** Extrai período de coluna tipo "P 12/26" ou "P jan/25". */
export function parsePrevistoColumnHeader(header: string): string | null {
  const h = header.trim();
  if (/p\s*x\s*r/i.test(h)) return null;
  if (/^or\b/i.test(h)) return null;
  const m = h.match(/^p\s*(.+)$/i);
  if (!m) return null;
  return normalizeMesAlvoToIso(m[1]!.trim());
}
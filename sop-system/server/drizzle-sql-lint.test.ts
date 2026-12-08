import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const drizzleDir = path.resolve("drizzle");

function sqlSemComentarios(raw: string) {
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
}

describe("SQL do drizzle compatível com MariaDB 10.6+ e 11.x", () => {
  const arquivos = readdirSync(drizzleDir)
    .filter(nome => nome.endsWith(".sql"))
    .sort();

  it("nenhum script usa CAST AS JSON nem o operador ->>", () => {
    const ofensas: string[] = [];
    for (const nome of arquivos) {
      const codigo = sqlSemComentarios(readFileSync(path.join(drizzleDir, nome), "utf8"));
      if (/\bAS\s+JSON\b/i.test(codigo)) ofensas.push(`${nome}: CAST AS JSON`);
      if (codigo.includes("->>")) ofensas.push(`${nome}: operador ->>`);
    }
    expect(ofensas).toEqual([]);
  });
});
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(import.meta.dirname, rel), "utf8");

describe("aceite de SKUs pendentes com De-Para", () => {
  const seed = read("services/seed-from-faturamento.ts");
  const validate = read("services/de-para-validate.ts");
  const router = read("routers.ts");
  const produtos = read("../client/src/pages/cadastros/Produtos.tsx");
  const dialog = read("../client/src/components/cadastros/PendingSkuDeParaAcceptDialog.tsx");

  it("valida e herda Projetar usando a conexão da própria transação", () => {
    expect(seed).toContain("await validateDeParaEdge(ant, cod, accPairs, tx);");
    expect(seed).toContain("await inheritProjetarFromAntigo(ant, cod, tx);");
    expect(seed).not.toMatch(/validateDeParaEdge\(ant, cod, accPairs\)/);
    expect(seed).not.toMatch(/inheritProjetarFromAntigo\(ant, cod\)/);
    // os helpers aceitam um executor e só caem na conexão global quando nenhum é passado
    expect(validate).toContain("executor?: DbExecutor");
    expect(validate.match(/const db = executor \?\? \(await getDb\(\)\);/g)?.length).toBe(2);
  });

  it("roda o lote dentro de uma única transação", () => {
    const start = seed.indexOf("async function acceptPendingSkusFromFaturamentoBatchUnlocked(");
    const body = seed.slice(start, seed.indexOf("export async function listPendingClientesFromFaturamento"));
    expect(body).toContain("await database.transaction(async tx => {");
    expect(body).toContain("atomico");
  });

  it("serializa chamadas concorrentes (cliques repetidos) para ser idempotente", () => {
    expect(seed).toContain("let acceptQueue: Promise<unknown> = Promise.resolve();");
    expect(seed).toMatch(
      /export function acceptPendingSkusFromFaturamentoBatch\([\s\S]*?acceptQueue\.then\(\(\) => acceptPendingSkusFromFaturamentoBatchUnlocked\(items, opts\)\)/
    );
  });

  it("registra início, fim e erro da mutation no servidor sem dados sensíveis", () => {
    expect(router).toContain("[acceptPendingSkusWithDePara] inicio");
    expect(router).toContain("[acceptPendingSkusWithDePara] fim");
    expect(router).toContain("[acceptPendingSkusWithDePara] erro");
  });

  it("mostra toast com contagens, fecha o modal e atualiza a lista", () => {
    expect(produtos).toContain("aceito");
    expect(produtos).toContain("De-Para criado");
    expect(produtos).toContain("setAcceptDialogSkus(null);");
    expect(produtos).toContain("utils.cadastrosSistema.pendingSkusFromFaturamento.invalidate();");
    expect(produtos).toContain("Não foi possível aceitar os SKUs");
  });

  it("desabilita o botão Confirmar enquanto salva", () => {
    expect(dialog).toContain("disabled={isPending || rows.some(row => row.loading)}");
    expect(produtos).toContain("isPending={acceptPendingSkusWithDeParaMutation.isPending}");
  });
});

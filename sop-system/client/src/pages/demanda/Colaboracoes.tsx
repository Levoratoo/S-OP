import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { normalizeMarcaNome, useAccessControl } from "@/hooks/useAccessControl";
import { trpc } from "@/lib/trpc";
import { Loader2, Plus, RefreshCw, Upload } from "lucide-react";
import { toast } from "sonner";
import { ColaboracaoArquivo } from "./ColaboracaoArquivo";
import { ColaboracaoResumos } from "./ColaboracaoResumos";
import { PvMtoPivotGrade } from "./PvMtoPivotGrade";
import { cicloHorizonCalendar } from "@shared/ciclo-horizon";
import { formatPreco4 } from "@shared/pv-preco-round";
import { isCicloSomenteLeitura } from "@shared/ciclo-status";
import { CicloLifecycleBar } from "@/components/ciclo/CicloLifecycleBar";
import { CrmExcelLayoutError, parseCrmExcel } from "./parse-crm-excel";
import { PipedriveCrmSync } from "./PipedriveCrmSync";
import { GradeMts } from "./GradeMts";
import { GradeScroll } from "@/components/grade/GradeScroll";
import { cn } from "@/lib/utils";
import { gradeCodigo, gradeDescricao, gradeDescricaoMobile, gradeDescricaoTexto } from "@/components/grade/colunas-fixas";
import { CompraPapel } from "./CompraPapel";

type PlanoColab = "MTS" | "PV_MTO" | "CRM";
type GradeAba = PlanoColab | "CONSOLIDADO";

const PLANOS: PlanoColab[] = ["MTS", "PV_MTO", "CRM"];
const PLANO_LABEL: Record<PlanoColab, string> = {
  MTS: "MTS",
  PV_MTO: "PV MTO",
  CRM: "CRM",
};
const MES_KEYS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12"] as const;
const EST_KEYS = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11", "e12"] as const;
const MESES_NOME = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];
const MESES_CURTO = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function formatNum(value: string | number | null | undefined) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "0";
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
}

/** Mês corrente = mês do ciclo; previsão m1…m12 começa no mês seguinte. */
function defaultCicloInicio(now = new Date()) {
  return { mesInicio: now.getMonth() + 1, anoInicio: now.getFullYear() };
}

export default function Colaboracoes() {
  const utils = trpc.useUtils();
  const { podeVerTodasMarcas, marcasPermitidasNomes, isGestor } = useAccessControl();
  const [cicloId, setCicloId] = useState<number | null>(null);
  const [abaGrade, setAbaGrade] = useState<GradeAba>("MTS");
  const plano: PlanoColab = abaGrade === "CONSOLIDADO" ? "MTS" : abaGrade;
  const [search, setSearch] = useState("");
  const [abaPrincipal, setAbaPrincipal] = useState<"grade" | "consolidado" | "papel">("grade");
  const [wizardOpen, setWizardOpen] = useState(false);
  const defaults = defaultCicloInicio();
  const [jobIdInput, setJobIdInput] = useState("");
  const [nomeCiclo, setNomeCiclo] = useState("");
  const [mesInicio, setMesInicio] = useState(String(defaults.mesInicio));
  const [anoInicio, setAnoInicio] = useState(String(defaults.anoInicio));

  const { data: ciclos, isLoading: loadingCiclos } = trpc.cicloComercial.list.useQuery();
  const selectedCicloId = cicloId ?? ciclos?.[0]?.id ?? null;

  const { data: ciclo } = trpc.cicloComercial.getById.useQuery(
    { id: selectedCicloId ?? 0 },
    { enabled: Boolean(selectedCicloId) }
  );

  const { data: itens, isLoading: loadingItens } = trpc.cicloComercial.itens.useQuery(
    { cicloId: selectedCicloId ?? 0, planoColab: plano },
    { enabled: Boolean(selectedCicloId) && abaGrade !== "CONSOLIDADO" }
  );

  const { data: consolidado } = trpc.cicloComercial.consolidado.useQuery(
    { cicloId: selectedCicloId ?? 0 },
    { enabled: Boolean(selectedCicloId) }
  );

  const { data: gradeMts } = trpc.cicloComercial.gradeMts.useQuery(
    { cicloId: selectedCicloId ?? 0 },
    { enabled: Boolean(selectedCicloId) && abaGrade === "MTS" }
  );

  const { data: produtosCadastro } = trpc.produtos.list.useQuery();
  const descricaoPorSku = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of produtosCadastro ?? []) {
      const text = (p.descricao || p.nome || "").trim();
      if (!text) continue;
      if (p.codItem) map.set(p.codItem.trim().toUpperCase(), text);
      if (p.codigo) map.set(p.codigo.trim().toUpperCase(), text);
    }
    return map;
  }, [produtosCadastro]);
  const descricaoDoItem = (item: { sku: string; descricao?: string | null }) => {
    const fromItem = (item.descricao || "").trim();
    if (fromItem) return fromItem;
    return descricaoPorSku.get((item.sku || "").trim().toUpperCase()) || "—";
  };
  const { data: jobs } = trpc.previsaoPython.list.useQuery({ limit: 20 });

  const fecharCicloMutation = trpc.cicloComercial.fecharCiclo.useMutation({
    onSuccess: () => {
      toast.success("Ciclo fechado.");
      utils.cicloComercial.list.invalidate();
      if (selectedCicloId) utils.cicloComercial.getById.invalidate({ id: selectedCicloId });
    },
    onError: error => {
      toast.error(error.message);
      if (error.message.includes("Compra de papel")) {
        utils.cicloComercial.list.invalidate();
        if (selectedCicloId) utils.cicloComercial.getById.invalidate({ id: selectedCicloId });
        setAbaPrincipal("papel");
      }
    },
  });

  const desagregarMutation = trpc.cicloComercial.desagregarDoJob.useMutation({
    onSuccess: result => {
      toast.success(`Ciclo #${result.cicloId} criado com ${result.itensCriados} itens.`);
      utils.cicloComercial.list.invalidate();
      setCicloId(result.cicloId);
      setWizardOpen(false);
    },
    onError: error => toast.error(error.message),
  });

  const updateItemMutation = trpc.cicloComercial.updateItem.useMutation({
    onSuccess: () => {
      utils.cicloComercial.itens.invalidate();
      utils.cicloComercial.consolidado.invalidate();
    },
    onError: error => toast.error(error.message),
  });

  const manualPvSync = useRef(false);
  const autoPvSynced = useRef<number | null>(null);
  const syncPv = trpc.cicloComercial.syncPvFromCarteira.useMutation({
    onSuccess: result => {
      utils.cicloComercial.itens.invalidate();
      utils.cicloComercial.consolidado.invalidate();
      utils.cicloComercial.pvMtoGrade.invalidate();
      if (manualPvSync.current) {
        manualPvSync.current = false;
        toast.success(
          `PV MTO atualizado da carteira: ${result.itensCriados} SKUs (${result.pedidosNoCiclo} pedidos no ciclo).`
        );
      }
    },
    onError: error => {
      manualPvSync.current = false;
      toast.error(error.message);
    },
  });

  useEffect(() => {
    if (!selectedCicloId || ciclo?.id !== selectedCicloId || isCicloSomenteLeitura(ciclo.status) || ciclo.status === "CONSENSO") return;
    if (autoPvSynced.current === selectedCicloId || syncPv.isPending) return;
    autoPvSynced.current = selectedCicloId;
    syncPv.mutate({ cicloId: selectedCicloId });
  }, [selectedCicloId, ciclo?.id, ciclo?.status, syncPv]);

  const importCrm = trpc.cicloComercial.importCrm.useMutation({
    onSuccess: result => {
      toast.success(`CRM importado: ${result.itensCriados} itens.`);
      if (result.skusCriados?.length) {
        const preview = result.skusCriados.slice(0, 8).join(", ");
        const mais =
          result.skusCriados.length > 8 ? ` (+${result.skusCriados.length - 8})` : "";
        toast.message(`Produtos criados (CRM_AUTO): ${preview}${mais}`);
      }
      if (result.foraHorizonte > 0) {
        toast.message(
          `${result.foraHorizonte} linha(s) com data fora do horizonte do ciclo (ignoradas).`
        );
      } else if (result.avisos.length) {
        toast.message(`${result.avisos.length} aviso(s) na importação`);
      }
      if (result.erros.length) toast.error(`${result.erros.length} erros — confira SKUs`);
      utils.cicloComercial.itens.invalidate();
      utils.cicloComercial.consolidado.invalidate();
    },
    onError: error => toast.error(error.message),
  });

  const handleCrmFile = async (file: File) => {
    if (!selectedCicloId) return;
    try {
    const parsed = parseCrmExcel(await file.arrayBuffer());
      if (!parsed.rows.length) {
        toast.error("Nenhuma linha com SKU no Excel.");
        return;
      }
      importCrm.mutate({ cicloId: selectedCicloId, headers: parsed.headers, rows: parsed.rows });
    } catch (error) {
      if (error instanceof CrmExcelLayoutError) {
        toast.error(error.message);
        return;
      }
      toast.error(`Falha ao ler CRM: ${String(error)}`);
    }
  };

  const successJobs = useMemo(
    () =>
      (jobs ?? []).filter(
        j =>
          j.status === "SUCCESS" &&
          !String(j.scriptVersion || "")
            .toLowerCase()
            .includes("ciclo13")
      ),
    [jobs]
  );

  const itensDaMarca = useMemo(() => {
    const list = itens ?? [];
    if (podeVerTodasMarcas) return list;
    return list.filter(item => marcasPermitidasNomes.includes(normalizeMarcaNome(item.marca)));
  }, [itens, podeVerTodasMarcas, marcasPermitidasNomes]);

  const filteredItens = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return itensDaMarca;
    return itensDaMarca.filter(item =>
      [
        item.sku,
        item.descricao,
        descricaoPorSku.get(String(item.sku || "").trim().toUpperCase()),
        item.marca,
        item.linha,
        item.tipoMarcaLinha,
      ]
        .filter(Boolean)
        .some(v => String(v).toLowerCase().includes(term))
    );
  }, [itensDaMarca, search, descricaoPorSku]);

  const marcasConsolidado = useMemo(() => {
    const entries = Object.entries(consolidado?.byMarca ?? {});
    const filtered = !podeVerTodasMarcas
      ? entries.filter(([marca]) => marcasPermitidasNomes.includes(normalizeMarcaNome(marca)))
      : entries;
    return filtered.sort((a, b) => b[1].qtde - a[1].qtde);
  }, [consolidado, podeVerTodasMarcas, marcasPermitidasNomes]);

  const handleAbrirWizard = () => {
    const latest = successJobs[0];
    setJobIdInput(latest ? String(latest.id) : "");
    const d = defaultCicloInicio();
    setMesInicio(String(d.mesInicio));
    setAnoInicio(String(d.anoInicio));
    setNomeCiclo(
      `Ciclo ${String(d.mesInicio).padStart(2, "0")}/${String(d.anoInicio).slice(-2)}`
    );
    setWizardOpen(true);
  };

  const handleCriarCiclo = () => {
    const jobId = Number(jobIdInput) || successJobs[0]?.id;
    if (!jobId) {
      toast.error("Selecione um job Python SUCCESS.");
      return;
    }
    desagregarMutation.mutate({
      jobId,
      nomeCiclo: nomeCiclo.trim() || undefined,
      mesInicio: Number(mesInicio),
      anoInicio: Number(anoInicio),
    });
  };

  const handleMonthEdit = (itemId: number, key: (typeof MES_KEYS)[number], raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") {
      updateItemMutation.mutate({ id: itemId, [key]: null });
      return;
    }
    const value = trimmed.replace(/\./g, "").replace(",", ".");
    if (Number.isNaN(Number(value))) return;
    updateItemMutation.mutate({ id: itemId, [key]: value });
  };

  const cicloMesLabel = (offset: number) => {
    if (!ciclo) return `M${offset + 1}`;
    const { year, month } = cicloHorizonCalendar(ciclo.anoInicio, ciclo.mesInicio, offset);
    return `${MESES_CURTO[month - 1]}/${String(year).slice(-2)}`;
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Colaboração Comercial</h1>
          <p className="text-muted-foreground">
            Ciclo S&OP: MTS · PV MTO · CRM · Consolidado
            {isGestor ? " · filtrado pelas suas marcas" : ""}
          </p>
        </div>
        <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
          <Button onClick={handleAbrirWizard} data-tour="page-colab-desagregar">
            <Plus className="mr-2 h-4 w-4" />
            + Adicionar ciclo
          </Button>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Novo ciclo S&OP</DialogTitle>
              <DialogDescription>
                Desagrega a Visão Executiva do job Python. O mês do ciclo é o mês corrente do
                processo; a previsão colaborável (m1…m12) começa no mês seguinte.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <div className="space-y-1">
                <Label>Job Python (SUCCESS)</Label>
                <Select value={jobIdInput || undefined} onValueChange={setJobIdInput}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione o job" />
                  </SelectTrigger>
                  <SelectContent>
                    {successJobs.map(j => (
                      <SelectItem key={j.id} value={String(j.id)}>
                        #{j.id} — {j.createdAt ? new Date(j.createdAt).toLocaleString("pt-BR") : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Nome do ciclo</Label>
                <Input value={nomeCiclo} onChange={e => setNomeCiclo(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Mês do ciclo</Label>
                  <Select value={mesInicio} onValueChange={setMesInicio}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MESES_NOME.map((nome, i) => (
                        <SelectItem key={nome} value={String(i + 1)}>
                          {nome}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Ano início</Label>
                  <Input
                    type="number"
                    value={anoInicio}
                    onChange={e => setAnoInicio(e.target.value)}
                  />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setWizardOpen(false)}>
                Cancelar
              </Button>
              <Button onClick={handleCriarCiclo} disabled={desagregarMutation.isPending}>
                {desagregarMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 h-4 w-4" />
                )}
                Criar e desagregar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Ciclo</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {loadingCiclos ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Select
                value={selectedCicloId ? String(selectedCicloId) : undefined}
                onValueChange={v => setCicloId(Number(v))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione um ciclo" />
                </SelectTrigger>
                <SelectContent>
                  {(ciclos ?? []).map(c => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      #{c.id} — {c.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {ciclo && (
              <CicloLifecycleBar
                cicloId={ciclo.id}
                status={ciclo.status}
                onCompraPapel={() => setAbaPrincipal("papel")}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Consolidado</CardTitle>
            <CardDescription>Colab vs estatística</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{formatNum(consolidado?.totalQtde)}</div>
            <div className="mt-2 space-y-1 text-sm text-muted-foreground">
              {PLANOS.map(p => {
                const qtde =
                  p === "MTS"
                    ? consolidado?.resumoPlanos?.mts
                    : p === "PV_MTO"
                      ? consolidado?.resumoPlanos?.pvMto
                      : consolidado?.resumoPlanos?.crm;
                const itensCount =
                  p === "MTS"
                    ? (consolidado?.byPlano?.MTS?.itens ?? 0) +
                      (consolidado?.byPlano?.JITO?.itens ?? 0)
                    : (consolidado?.byPlano?.[p]?.itens ?? 0);
                return (
                  <div key={p} className="flex justify-between">
                    <span>{PLANO_LABEL[p]}</span>
                    <span>
                      {formatNum(qtde)} ({itensCount} itens)
                    </span>
                  </div>
                );
              })}
              <div className="flex justify-between border-t pt-1">
                <span>Estatística</span>
                <span>{formatNum(consolidado?.totalEstatistica)}</span>
              </div>
              <div className="flex justify-between">
                <span>Gap colab−estat</span>
                <span>{formatNum(consolidado?.gapColabVsEstatistica)}</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Jobs recentes</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {(jobs ?? [])
              .filter(j => j.status === "SUCCESS")
              .slice(0, 5)
              .map(j => (
                <button
                  key={j.id}
                  type="button"
                  className="flex w-full justify-between rounded px-1 py-0.5 hover:bg-muted"
                  onClick={() => setJobIdInput(String(j.id))}
                >
                  <span>#{j.id}</span>
                  <span className="text-muted-foreground">{j.scriptVersion}</span>
                </button>
              ))}
            {(jobs ?? []).filter(j => j.status === "SUCCESS").length === 0 && (
              <p className="text-muted-foreground">Nenhum job SUCCESS ainda.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {!selectedCicloId ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            Crie um ciclo desagregando um job Python SUCCESS (Passo 2 → Passo 3).
          </CardContent>
        </Card>
      ) : (
        <Tabs value={abaPrincipal} onValueChange={v => setAbaPrincipal(v as "grade" | "consolidado" | "papel")}>
          <TabsList>
            <TabsTrigger value="grade" data-tour="page-colab-grade">
              Grade
            </TabsTrigger>
            <TabsTrigger value="consolidado" data-tour="page-colab-consolidado">
              Resumos do ciclo
            </TabsTrigger>
            {ciclo && ["CONSENSO", "APROVADO", "CONGELADO"].includes(ciclo.status) ? (
              <TabsTrigger value="papel">Compra de papel</TabsTrigger>
            ) : null}
          </TabsList>

          <TabsContent value="grade" className="mt-4">
            <Card data-tour="page-colab-grade-panel">
              <CardHeader>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <CardTitle>Grade de colaboração</CardTitle>
                    <CardDescription>
                      {abaGrade === "CONSOLIDADO"
                        ? "Arquivo consolidado do ciclo: uma linha por SKU e mês, no modelo padrão."
                        : abaGrade === "PV_MTO"
                          ? "Pivot PV MTO: uma linha por pedido × SKU × preço, com quantidades por mês de entrega (Liberado + PRG)"
                          : abaGrade === "CRM"
                            ? "Cards do comercial. Importe o Excel ou sincronize o Pipedrive para preencher a grade deste ciclo."
                            : "MTS: total 12M do script redistribuído por fator % do SKU (badge “Fator %”); sem fator, sazonalidade histórica. Colab do vendedor sobrepõe a estatística (e*)."}
                    </CardDescription>
                  </div>
                  {abaGrade === "PV_MTO" && ciclo?.status && !isCicloSomenteLeitura(ciclo.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={syncPv.isPending}
                      onClick={() => {
                        if (!selectedCicloId) return;
                        manualPvSync.current = true;
                        syncPv.mutate({ cicloId: selectedCicloId });
                      }}
                    >
                      {syncPv.isPending ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}
                      Atualizar da Carteira
                    </Button>
                  )}
                  {abaGrade !== "CONSOLIDADO" && (
                  <div className="w-64 space-y-1">
                    <Label>Buscar</Label>
                    <Input
                      placeholder="SKU, descrição, linha..."
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                    />
                  </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <Tabs value={abaGrade} onValueChange={v => setAbaGrade(v as GradeAba)}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <TabsList>
                      {PLANOS.map(p => (
                        <TabsTrigger key={p} value={p}>
                          {PLANO_LABEL[p]}
                        </TabsTrigger>
                      ))}
                      <TabsTrigger value="CONSOLIDADO">Consolidado</TabsTrigger>
                    </TabsList>
                    {abaGrade === "CRM" && selectedCicloId && ciclo ? (
                      <PipedriveCrmSync cicloId={selectedCicloId} status={ciclo.status}>
                        {!isCicloSomenteLeitura(ciclo.status) ? (
                          <Label className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-md border bg-background px-3 text-sm font-medium hover:bg-accent sm:w-auto">
                            {importCrm.isPending ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Upload className="h-4 w-4" />
                            )}
                            Importar Excel
                            <input
                              type="file"
                              accept=".xlsx,.xls,.csv"
                              className="hidden"
                              disabled={importCrm.isPending}
                              onChange={event => {
                                const file = event.target.files?.[0];
                                if (file) void handleCrmFile(file);
                                event.target.value = "";
                              }}
                            />
                          </Label>
                        ) : null}
                      </PipedriveCrmSync>
                    ) : null}
                  </div>
                  {PLANOS.map(p => (
                    <TabsContent key={p} value={p} className="mt-4">
                      {(p === "PV_MTO" ? false : loadingItens && !itens) ? (
                        <div className="flex justify-center py-8">
                          <Loader2 className="h-5 w-5 animate-spin" />
                        </div>
                      ) : p === "MTS" && ciclo ? (
                        <GradeMts
                          itens={itensDaMarca}
                          busca={search}
                          anoInicio={ciclo.anoInicio}
                          mesInicio={ciclo.mesInicio}
                          realizado={gradeMts?.realizado}
                          previsto={gradeMts?.previsto}
                          mesesComFoto={gradeMts?.mesesComFoto ?? {}}
                          ultimoFechado={gradeMts?.ultimoFechado ?? null}
                          descricaoDe={descricaoDoItem}
                          somenteLeitura={isCicloSomenteLeitura(ciclo.status)}
                          revisarExcecoes={ciclo.status === "EM_COLABORACAO" || ciclo.status === "CONSENSO"}
                          onEdit={handleMonthEdit}
                        />
                      ) : p === "PV_MTO" ? (
                        selectedCicloId ? (
                          <PvMtoPivotGrade
                            cicloId={selectedCicloId}
                            searchGlobal={search}
                            marcasPermitidas={
                              podeVerTodasMarcas ? null : marcasPermitidasNomes
                            }
                          />
                        ) : null
                      ) : (
                        <GradeScroll>
                          <table className="w-max min-w-full border-collapse text-sm">
                            <TableHeader className="sticky top-0 z-30 bg-background [&_th]:bg-background">
                              <TableRow>
                                <TableHead className={cn(gradeCodigo, "bg-background")}>SKU</TableHead>
                                <TableHead className={cn(gradeDescricao, "bg-background")}>
                                  <span className={gradeDescricaoTexto}>Descrição</span>
                                </TableHead>
                                <TableHead>Marca</TableHead>
                                <TableHead>Gestor</TableHead>
                                <TableHead className="min-w-[140px]">Modalidade</TableHead>
                                <TableHead>Tipo</TableHead>
                                <TableHead>Classif.</TableHead>
                                <TableHead>Tp</TableHead>
                                <TableHead>Cálculo</TableHead>
                                <TableHead className="text-right">R$ Venda</TableHead>
                                {MES_KEYS.map((_, i) => (
                                  <TableHead key={i}>{cicloMesLabel(i)}</TableHead>
                                ))}
                                <TableHead>Total</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {filteredItens.length === 0 ? (
                                <TableRow>
                                  <TableCell colSpan={25} className="text-center text-muted-foreground">
                                    Nenhum card CRM. Importe o Excel para preencher a grade.
                                  </TableCell>
                                </TableRow>
                              ) : (
                                filteredItens.map(item => {
                                  let total = 0;
                                  for (let i = 0; i < 12; i++) {
                                    const mRaw = item[MES_KEYS[i]];
                                    const eRaw = (item as Record<string, unknown>)[EST_KEYS[i]];
                                    const hasColab =
                                      mRaw !== null && mRaw !== undefined && String(mRaw).trim() !== "";
                                    total += hasColab ? Number(mRaw || 0) : Number(eRaw || item[MES_KEYS[i]] || 0);
                                  }
                                  return (
                                    <TableRow key={item.id}>
                                      <TableCell className={cn(gradeCodigo, "bg-background font-medium")}>
                                        <span className="block break-all text-[11px] leading-tight md:text-sm md:break-normal">{item.sku}</span>
                                        <span className={gradeDescricaoMobile} title={descricaoDoItem(item)}>
                                          {descricaoDoItem(item)}
                                        </span>
                                      </TableCell>
                                      <TableCell className={cn(gradeDescricao, "bg-background")}>
                                        <span className={gradeDescricaoTexto}>{descricaoDoItem(item)}</span>
                                      </TableCell>
                                      <TableCell>{item.marca || "—"}</TableCell>
                                      <TableCell className="max-w-[120px] truncate" title={item.gestorSnapshot || ""}>
                                        {item.gestorSnapshot || "—"}
                                      </TableCell>
                                      <TableCell className="max-w-[160px] truncate text-xs" title={(item as { crmModalidade?: string }).crmModalidade || ""}>
                                        {(item as { crmModalidade?: string }).crmModalidade || "—"}
                                      </TableCell>
                                      <TableCell className="text-xs">{(item as { crmTipoNegocio?: string }).crmTipoNegocio || "—"}</TableCell>
                                      <TableCell className="text-xs">{item.crmTipo || "—"}</TableCell>
                                      <TableCell className="text-xs">{item.crmTemperatura || "—"}</TableCell>
                                      <TableCell className="whitespace-nowrap text-xs" title={item.crmCalculo || ""}>
                                        {item.crmCalculo || "—"}
                                      </TableCell>
                                      <TableCell className="text-right tabular-nums text-xs">
                                        {Number(item.valorVendaSnapshot || 0) > 0
                                          ? formatPreco4(Number(item.valorVendaSnapshot))
                                          : "—"}
                                      </TableCell>
                                      {MES_KEYS.map(key => (
                                        <TableCell key={key} className="p-1">
                                          <Input
                                            className="h-8 w-20 px-1 text-right"
                                            defaultValue={
                                              item[key] == null || String(item[key]).trim() === ""
                                                ? ""
                                                : String(Math.round(Number(item[key] || 0)))
                                            }
                                            disabled={isCicloSomenteLeitura(ciclo?.status || "")}
                                            onBlur={e => handleMonthEdit(item.id, key, e.target.value)}
                                          />
                                        </TableCell>
                                      ))}
                                      <TableCell className="font-medium">{formatNum(total)}</TableCell>
                                    </TableRow>
                                  );
                                })
                              )}
                            </TableBody>
                          </table>
                        </GradeScroll>
                      )}
                    </TabsContent>
                  ))}
                  <TabsContent value="CONSOLIDADO" className="mt-4">
                    {selectedCicloId ? (
                      <ColaboracaoArquivo
                        cicloId={selectedCicloId}
                        cicloStatus={ciclo?.status}
                        onFecharCiclo={() => fecharCicloMutation.mutate({ id: selectedCicloId })}
                        fechando={fecharCicloMutation.isPending}
                      />
                    ) : null}
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="papel" className="mt-4">
            {selectedCicloId && ciclo ? <CompraPapel cicloId={selectedCicloId} status={ciclo.status} /> : null}
          </TabsContent>

          <TabsContent value="consolidado" className="mt-4">
            <ColaboracaoResumos
              cicloId={selectedCicloId}
              consolidado={consolidado}
              marcasConsolidado={marcasConsolidado}
              marcasSemGestor={consolidado?.marcasSemGestor}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

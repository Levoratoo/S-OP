import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import { Loader2, Save, Upload } from "lucide-react";
import { toast } from "sonner";

type ParamForm = {
  ratio_total_min: number;
  ratio_total_max: number;
  lag_previsao_oficial: number;
  meses_item_novo: number;
  meses_inativo_sem_venda: number;
  regra_item_novo: string;
  meses_min_nivel_novo: number;
  limite_correcao_vies_pct: number;
  peso_vies_selecao: number;
};

const DEFAULT_FORM: ParamForm = {
  ratio_total_min: 0.5,
  ratio_total_max: 2,
  lag_previsao_oficial: 0,
  meses_item_novo: 6,
  meses_inativo_sem_venda: 6,
  regra_item_novo: "repete_realizado",
  meses_min_nivel_novo: 3,
  limite_correcao_vies_pct: 15,
  peso_vies_selecao: 0.15,
};

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const b64 = result.includes(",") ? result.split(",")[1]! : result;
      resolve(b64);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function ParametrosPrevisao() {
  const { data, isLoading } = trpc.previsaoPython.v6ParametrosGet.useQuery();
  const setMutation = trpc.previsaoPython.v6ParametrosSet.useMutation();
  const importMutation = trpc.previsaoPython.v6ImportPrevisaoOficial.useMutation();
  const [form, setForm] = useState<ParamForm>(DEFAULT_FORM);

  useEffect(() => {
    if (!data || typeof data !== "object") return;
    setForm(prev => ({
      ...prev,
      ratio_total_min: Number(data.ratio_total_min ?? prev.ratio_total_min),
      ratio_total_max: Number(data.ratio_total_max ?? prev.ratio_total_max),
      lag_previsao_oficial: Number(data.lag_previsao_oficial ?? prev.lag_previsao_oficial),
      meses_item_novo: Number(data.meses_item_novo ?? prev.meses_item_novo),
      meses_inativo_sem_venda: Number(data.meses_inativo_sem_venda ?? prev.meses_inativo_sem_venda),
      regra_item_novo: String(data.regra_item_novo ?? prev.regra_item_novo),
      meses_min_nivel_novo: Number(data.meses_min_nivel_novo ?? prev.meses_min_nivel_novo),
      limite_correcao_vies_pct: Number(data.limite_correcao_vies_pct ?? prev.limite_correcao_vies_pct),
      peso_vies_selecao: Number(data.peso_vies_selecao ?? prev.peso_vies_selecao),
    }));
  }, [data]);

  const salvar = async () => {
    if (form.ratio_total_min <= 0 || form.ratio_total_max < form.ratio_total_min) {
      toast.error("Travas inválidas: min deve ser > 0 e max ≥ min.");
      return;
    }
    if (form.lag_previsao_oficial < 0) {
      toast.error("Lag da previsão oficial não pode ser negativo.");
      return;
    }
    const merged = { ...(data && typeof data === "object" ? data : {}), ...form };
    await setMutation.mutateAsync({ valorJson: merged });
    toast.success("Parâmetros v6 salvos.");
  };

  const onUploadOficial = async (file: File | null) => {
    if (!file) return;
    try {
      const b64 = await readAsBase64(file);
      const res = await importMutation.mutateAsync({
        fileName: file.name,
        contentBase64: b64,
      });
      const avisos = res.avisos?.length ? ` (${res.avisos.join("; ")})` : "";
      toast.success(`Importadas ${res.linhas} células P (previsto oficial).${avisos}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const numField = (key: keyof ParamForm, label: string, step = "0.01") => (
    <div className="space-y-1">
      <Label htmlFor={key}>{label}</Label>
      <Input
        id={key}
        type="number"
        step={step}
        value={form[key]}
        onChange={e => setForm(f => ({ ...f, [key]: Number(e.target.value) }))}
      />
    </div>
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <Card>
        <CardHeader>
          <CardTitle>Parâmetros — Previsão MTS v6</CardTitle>
          <CardDescription>
            Travas, lag da previsão oficial (versão final do mês; padrão 0), ciclo de vida e correção
            de viés do modelo. A v5.2 não usa estes valores.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : (
            <>
              {numField("ratio_total_min", "Trava mínima (× hist 12M)")}
              {numField("ratio_total_max", "Trava máxima (× hist 12M)")}
              {numField("lag_previsao_oficial", "Lag previsão oficial (meses)", "1")}
              {numField("meses_item_novo", "Meses SKU novo", "1")}
              {numField("meses_inativo_sem_venda", "Meses inativo sem venda", "1")}
              <div className="space-y-1">
                <Label htmlFor="regra_item_novo">Regra item novo (total 12M)</Label>
                <select
                  id="regra_item_novo"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                  value={form.regra_item_novo}
                  onChange={e => setForm(f => ({ ...f, regra_item_novo: e.target.value }))}
                >
                  <option value="repete_realizado">Repete realizado (sem ×12)</option>
                  <option value="nivel_recente">Nível recente × 12</option>
                  <option value="rampa">Rampa (6 meses)</option>
                </select>
              </div>
              {numField("meses_min_nivel_novo", "Meses com venda p/ nível recente", "1")}
              {numField("limite_correcao_vies_pct", "Limite correção viés (%)", "1")}
              {numField("peso_vies_selecao", "Peso |viés| na seleção")}
              <div className="sm:col-span-2">
                <Button onClick={() => void salvar()} disabled={setMutation.isPending}>
                  {setMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="mr-2 h-4 w-4" />
                  )}
                  Salvar parâmetros
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Previsão oficial histórica</CardTitle>
          <CardDescription>
            Planilha com colunas quantidade &quot;P m/aa&quot; (ignora P×R, OR e meses futuros).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            type="file"
            accept=".xlsx,.xls"
            onChange={e => void onUploadOficial(e.target.files?.[0] ?? null)}
          />
          {importMutation.isPending ? (
            <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
              <Upload className="h-4 w-4 animate-pulse" /> Importando…
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
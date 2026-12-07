import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { Loader2, Save, Upload } from "lucide-react";
import { toast } from "sonner";

export default function ParametrosPrevisao() {
  const { data, isLoading } = trpc.previsaoPython.v6ParametrosGet.useQuery();
  const setMutation = trpc.previsaoPython.v6ParametrosSet.useMutation();
  const importMutation = trpc.previsaoPython.v6ImportPrevisaoOficial.useMutation();
  const [jsonText, setJsonText] = useState("{}");

  useEffect(() => {
    if (data) {
      setJsonText(JSON.stringify(data, null, 2));
    }
  }, [data]);

  const salvar = async () => {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      await setMutation.mutateAsync({ valorJson: parsed });
      toast.success("Parâmetros v6 salvos.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "JSON inválido");
    }
  };

  const onUploadOficial = async (file: File | null) => {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
    try {
      const res = await importMutation.mutateAsync({
        fileName: file.name,
        contentBase64: b64,
      });
      toast.success(`Importadas ${res.linhas} células P (previsto oficial).`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <Card>
        <CardHeader>
          <CardTitle>Parâmetros — Previsão MTS v6</CardTitle>
          <CardDescription>
            Travas, lag da previsão oficial, janela de backtest e critérios de SKU novo/inativo.
            A v5.2 não usa estes valores.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : (
            <>
              <Label htmlFor="params-json">JSON (chave default)</Label>
              <Textarea
                id="params-json"
                className="min-h-[280px] font-mono text-xs"
                value={jsonText}
                onChange={e => setJsonText(e.target.value)}
              />
              <Button onClick={() => void salvar()} disabled={setMutation.isPending}>
                {setMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Save className="mr-2 h-4 w-4" />
                )}
                Salvar parâmetros
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Previsão oficial histórica</CardTitle>
          <CardDescription>
            Upload da planilha larga previsto × realizado (colunas P m/aa). Ignora OR (orçamento).
            Tratada como versão final do mês; lag padrão 1 na v6.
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
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import {
  CAMPOS_PARAMETRO_V6,
  GRUPOS_PARAMETRO_V6,
  PREVISAO_V6_DEFAULTS,
  type CampoParametroV6,
} from "@shared/previsaoV6Defaults";
import { Loader2, Save, Upload } from "lucide-react";
import { toast } from "sonner";

type FormState = Record<string, string | boolean>;

function valorDoCampo(src: Record<string, unknown>, campo: CampoParametroV6): string | boolean {
  const bruto = src[campo.key] ?? PREVISAO_V6_DEFAULTS[campo.key];
  if (campo.kind === "bool") return Boolean(bruto);
  if (campo.kind === "list" && Array.isArray(bruto)) return bruto.join(", ");
  if (bruto === null || bruto === undefined) return "";
  return String(bruto);
}

function estadoInicial(src: Record<string, unknown> | undefined): FormState {
  const base = (src ?? {}) as Record<string, unknown>;
  const out: FormState = {};
  for (const campo of CAMPOS_PARAMETRO_V6) out[campo.key] = valorDoCampo(base, campo);
  return out;
}

function lerGravado(campo: CampoParametroV6, raw: string | boolean): unknown {
  if (campo.kind === "bool") return Boolean(raw);
  const texto = String(raw).trim();
  if (campo.kind === "list") {
    return texto
      .split(",")
      .map(parte => Number(parte.trim()))
      .filter(n => Number.isFinite(n));
  }
  if (campo.kind === "text" || campo.kind === "select") return texto;
  if (texto === "" && PREVISAO_V6_DEFAULTS[campo.key] === null) return null;
  if (campo.kind === "int") return Number.parseInt(texto, 10);
  return Number(texto);
}

export default function ParametrosPrevisao() {
  const { data, isLoading } = trpc.previsaoPython.v6ParametrosGet.useQuery();
  const setMutation = trpc.previsaoPython.v6ParametrosSet.useMutation();
  const importMutation = trpc.previsaoPython.v6ImportPrevisaoOficial.useMutation();
  const [form, setForm] = useState<FormState>(() => estadoInicial(undefined));

  useEffect(() => {
    if (!data || typeof data !== "object") return;
    setForm(estadoInicial(data as Record<string, unknown>));
  }, [data]);

  const porChave = useMemo(() => {
    const mapa = new Map(CAMPOS_PARAMETRO_V6.map(campo => [campo.key, campo]));
    return mapa;
  }, []);

  const salvar = async () => {
    const ratioMin = Number(form.ratio_total_min);
    const ratioMax = Number(form.ratio_total_max);
    if (!(ratioMin > 0) || !(ratioMax >= ratioMin)) {
      toast.error("Travas inválidas: a mínima deve ser maior que 0 e a máxima maior ou igual à mínima.");
      return;
    }
    if (Number(form.lag_previsao_oficial) < 0) {
      toast.error("O lag da previsão oficial não pode ser negativo.");
      return;
    }
    const saida: Record<string, unknown> = {
      ...(data && typeof data === "object" ? data : {}),
    };
    for (const campo of CAMPOS_PARAMETRO_V6) {
      saida[campo.key] = lerGravado(campo, form[campo.key] ?? "");
    }
    await setMutation.mutateAsync({ valorJson: saida });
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

  const campoUi = (key: string) => {
    const campo = porChave.get(key as CampoParametroV6["key"]);
    if (!campo) return null;
    const valor = form[campo.key];
    return (
      <div key={campo.key} className="space-y-1">
        <Label htmlFor={campo.key}>{campo.label}</Label>
        {campo.kind === "bool" ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              id={campo.key}
              type="checkbox"
              checked={Boolean(valor)}
              onChange={e => setForm(f => ({ ...f, [campo.key]: e.target.checked }))}
            />
            Ligado
          </label>
        ) : campo.kind === "select" ? (
          <select
            id={campo.key}
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            value={String(valor ?? "")}
            onChange={e => setForm(f => ({ ...f, [campo.key]: e.target.value }))}
          >
            {(campo.options ?? []).map(op => (
              <option key={op.value} value={op.value}>
                {op.label}
              </option>
            ))}
          </select>
        ) : (
          <Input
            id={campo.key}
            type={campo.kind === "list" || campo.kind === "text" ? "text" : "number"}
            step={campo.step}
            value={valor === false ? "" : String(valor ?? "")}
            onChange={e => setForm(f => ({ ...f, [campo.key]: e.target.value }))}
          />
        )}
        <p className="text-xs text-muted-foreground">{campo.help}</p>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      {isLoading ? (
        <Loader2 className="h-6 w-6 animate-spin" />
      ) : (
        GRUPOS_PARAMETRO_V6.map(grupo => (
          <Card key={grupo.titulo}>
            <CardHeader>
              <CardTitle>{grupo.titulo}</CardTitle>
              <CardDescription>{grupo.ajuda}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">{grupo.keys.map(campoUi)}</CardContent>
          </Card>
        ))
      )}
      <Button onClick={() => void salvar()} disabled={setMutation.isPending || isLoading}>
        {setMutation.isPending ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Save className="mr-2 h-4 w-4" />
        )}
        Salvar parâmetros
      </Button>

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
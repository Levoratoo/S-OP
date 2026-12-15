import { Fragment, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { GradeScroll } from "@/components/grade/GradeScroll";
import { gradeAno, gradeCodigo, gradeDescricao, gradeDescricaoMobile, gradeDescricaoTexto } from "@/components/grade/colunas-fixas";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  chaveMes,
  colunasGradeMts,
  mesesFuturosGrade,
  mesesPassadosGrade,
  periodoAnoContraAno,
  pvVsRe,
  rotuloMesCurto,
  filtrarGradeExcecoes,
  type MesExcecao,
  somaPeriodo,
  variacaoAno,
} from "@shared/grade-colab";

const MES_KEYS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12"] as const;
const EST_KEYS = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11", "e12"] as const;

const SKU = gradeCodigo;
const DESC = gradeDescricao;
const YOY = gradeAno;

const AJUDA_EXCECAO =
  "Exceção se, em algum mês passado, |realizado ÷ previsto − 1| passar da faixa. Previsto é a foto do ciclo congelado; sem foto, o histórico importado da previsão final do mês; sem esse histórico, o ciclo ou o job que cobria o mês. Sem base, o mês fica de fora. Previsto 0 com realizado maior que 0 é exceção. Os dois em 0 não são.";

type Item = {
  id: number;
  sku: string;
  descricao?: string | null;
  estatUsouFatorSku?: boolean;
} & Record<string, unknown>;

type Realizado = Record<string, Record<number, number[]>>;
type CelulaPrevisto = { valor: number; origem: "foto" | "historico" | "ciclo" | "job"; rotulo: string };
type Previsto = Record<string, Record<string, CelulaPrevisto>>;
type MesesComFoto = Record<string, { rotulo: string }>;

function formatNum(value: number) {
  return value.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
}

function qtdAno(realizado: Realizado | undefined, sku: string, ano: number, mes: number) {
  return Number(realizado?.[sku]?.[ano]?.[mes - 1] || 0);
}

function CelulaYoy({
  atual,
  anterior,
  rotuloAtual,
  rotuloAnterior,
}: {
  atual: number;
  anterior: number;
  rotuloAtual: string;
  rotuloAnterior: string;
}) {
  const variacao = variacaoAno(atual, anterior);
  const title = `${rotuloAtual}: ${formatNum(atual)} · ${rotuloAnterior}: ${formatNum(anterior)}`;
  if (variacao.tipo === "vazio") return <span title={title}>—</span>;
  if (variacao.tipo === "novo") return <span title={title} className="font-medium text-emerald-700">Novo</span>;
  const sobe = variacao.pct >= 0;
  const texto = `${sobe ? "▲ +" : "▼ "}${variacao.pct.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  return (
    <span title={title} className={sobe ? "font-medium text-emerald-700" : "font-medium text-red-700"}>
      {texto}
    </span>
  );
}

export function GradeMts({
  itens,
  busca = "",
  anoInicio,
  mesInicio,
  realizado,
  previsto,
  mesesComFoto,
  ultimoFechado,
  descricaoDe,
  somenteLeitura,
  revisarExcecoes,
  onEdit,
}: {
  itens: Item[];
  busca?: string;
  anoInicio: number;
  mesInicio: number;
  realizado?: Realizado;
  previsto?: Previsto;
  mesesComFoto?: MesesComFoto;
  ultimoFechado?: { ano: number; mes: number } | null;
  descricaoDe: (item: Item) => string;
  somenteLeitura: boolean;
  revisarExcecoes?: boolean;
  onEdit: (itemId: number, key: (typeof MES_KEYS)[number], raw: string) => void;
}) {
  const periodo = periodoAnoContraAno(anoInicio, mesInicio);
  const passados = ultimoFechado
    ? mesesPassadosGrade(ultimoFechado.ano, ultimoFechado.mes)
    : mesesPassadosGrade(anoInicio, mesInicio);
  const futuros = mesesFuturosGrade(anoInicio, mesInicio);
  const fotos = mesesComFoto ?? {};
  const colSpan = colunasGradeMts(anoInicio, mesInicio).length;
  const [faixa, setFaixa] = useState(30);
  const [soExcecoes, setSoExcecoes] = useState(false);
  const faixaAplicada = Math.min(200, Math.max(1, Number.isFinite(faixa) ? faixa : 30));

  const baseDoMes = (sku: string, chave: string): CelulaPrevisto | null => {
    const celula = previsto?.[sku]?.[chave];
    if (celula) return celula;
    const foto = fotos[chave];
    if (!foto) return null;
    return { valor: 0, origem: "foto", rotulo: foto.rotulo };
  };
  const mesesDoItem = (sku: string): MesExcecao[] =>
    passados.map(mes => {
      const base = baseDoMes(sku, chaveMes(mes.ano, mes.mes));
      return {
        realizado: qtdAno(realizado, sku, mes.ano, mes.mes),
        base: base ? base.valor : null,
      };
    });

  const resultado = useMemo(
    () =>
      filtrarGradeExcecoes({
        itens,
        busca,
        texto: item =>
          [item.sku, item.descricao, descricaoDe(item), item.marca, item.linha, item.tipoMarcaLinha]
            .filter(Boolean)
            .join(" "),
        meses: item => mesesDoItem(String(item.sku || "").trim().toUpperCase()),
        faixaPct: faixaAplicada,
        soExcecoes,
      }),
    [itens, busca, faixaAplicada, soExcecoes, passados, realizado, previsto, fotos, descricaoDe]
  );
  const visiveis = resultado.visiveis;
  const excecoes = resultado.excecoes;
  const idsExcecao = useMemo(() => new Set(excecoes.map(item => item.id)), [excecoes]);
  const totalVisivel = useMemo(() => {
    return visiveis.reduce((soma, item) => {
      let total = 0;
      for (let index = 0; index < futuros.length; index++) {
        const raw = item[MES_KEYS[index]!];
        const vazio = raw === null || raw === undefined || String(raw).trim() === "";
        total += vazio ? Number(item[EST_KEYS[index]!] || 0) : Number(raw || 0);
      }
      return soma + total;
    }, 0);
  }, [visiveis, futuros]);

  return (
    <div className="space-y-3">
      {revisarExcecoes ? (
        <div className="flex max-w-full flex-wrap items-end gap-2">
          <Button
            type="button"
            variant={soExcecoes ? "default" : "outline"}
            aria-pressed={soExcecoes}
            className={cn(
              "h-auto whitespace-normal text-left",
              soExcecoes && "bg-orange-600 text-white hover:bg-orange-700"
            )}
            onClick={() => setSoExcecoes(atual => !atual)}
          >
            {soExcecoes
              ? `Mostrando só exceções (${excecoes.length}) · limpar`
              : `Revisar só exceções (${excecoes.length})`}
          </Button>
          <span className="text-sm text-muted-foreground">
            Exibindo {visiveis.length.toLocaleString("pt-BR")} de {resultado.buscados.length.toLocaleString("pt-BR")}
          </span>
          <label className="flex items-center gap-2 text-sm">
            Faixa
            <Input
              type="number"
              min={1}
              max={200}
              value={faixa}
              onChange={event => setFaixa(Number(event.target.value))}
              className="h-9 w-20"
              aria-label="Faixa de exceção em porcentagem"
            />
            %
          </label>
          {[20, 30, 50].map(atalho => (
            <Button key={atalho} type="button" size="sm" variant={faixa === atalho ? "secondary" : "outline"} onClick={() => setFaixa(atalho)}>
              {atalho}
            </Button>
          ))}
          <span title={AJUDA_EXCECAO} className="inline-flex h-9 w-9 items-center justify-center text-muted-foreground">
            <Info className="h-4 w-4" />
            <span className="sr-only">{AJUDA_EXCECAO}</span>
          </span>
        </div>
      ) : null}
    <GradeScroll>
      <table className="w-max min-w-full border-collapse text-sm">
        <TableHeader className="sticky top-0 z-40 bg-background shadow-sm">
          <TableRow>
            <TableHead rowSpan={2} className={cn(SKU, "bg-background")}>SKU</TableHead>
            <TableHead rowSpan={2} className={cn(DESC, "bg-background")}>
              <span className={gradeDescricaoTexto}>Descrição</span>
            </TableHead>
            <TableHead rowSpan={2} className={cn(YOY, "bg-background")} title="% do realizado de janeiro até o mês do ciclo, contra os mesmos meses do ano anterior">
              % Ano vs Ano ant.
            </TableHead>
            {passados.map(mes => (
              <TableHead key={`g-${chaveMes(mes.ano, mes.mes)}`} colSpan={3} className="border-l text-center text-xs">
                {rotuloMesCurto(mes.ano, mes.mes)}
              </TableHead>
            ))}
            {futuros.map((mes, index) => (
              <TableHead
                key={`gf-${chaveMes(mes.ano, mes.mes)}`}
                colSpan={3}
                className={`border-l text-center text-xs ${index % 2 === 0 ? "bg-sky-50" : "bg-amber-50"}`}
              >
                {rotuloMesCurto(mes.ano, mes.mes)}
              </TableHead>
            ))}
            <TableHead rowSpan={2} className="text-right">Total</TableHead>
          </TableRow>
          <TableRow>
            {passados.map(mes => (
              <Fragment key={`s-${chaveMes(mes.ano, mes.mes)}`}>
                <TableHead className="border-l text-right text-[11px]">Realizado</TableHead>
                <TableHead className="text-right text-[11px]">Previsto</TableHead>
                <TableHead className="text-right text-[11px]">PV vs RE %</TableHead>
              </Fragment>
            ))}
            {futuros.map((mes, index) => {
              const tom = index % 2 === 0 ? "bg-sky-50/80" : "bg-amber-50/80";
              const anterior = { ano: mes.ano - 1, mes: mes.mes };
              return (
                <Fragment key={`sf-${chaveMes(mes.ano, mes.mes)}`}>
                  <TableHead className={`border-l text-right text-[11px] ${tom}`}>{rotuloMesCurto(anterior.ano, anterior.mes)}</TableHead>
                  <TableHead className={`text-right text-[11px] ${tom}`}>{rotuloMesCurto(mes.ano, mes.mes)} prev</TableHead>
                  <TableHead className={`text-right text-[11px] ${tom}`}>{rotuloMesCurto(mes.ano, mes.mes)} colab</TableHead>
                </Fragment>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {visiveis.length === 0 ? (
            <TableRow>
              <TableCell colSpan={colSpan} className="text-center text-muted-foreground">
                {soExcecoes ? "Nenhuma exceção nesta faixa." : "Sem itens neste plano."}
              </TableCell>
            </TableRow>
          ) : (
            visiveis.map((item, indice) => {
              const sku = String(item.sku || "").trim().toUpperCase();
              const destaque = idsExcecao.has(item.id);
              const fundo = destaque ? "bg-amber-50" : "bg-background";
              const atual = somaPeriodo(realizado?.[sku]?.[periodo.anoAtual], periodo.mesFim);
              const anterior = somaPeriodo(realizado?.[sku]?.[periodo.anoAnterior], periodo.mesFim);
              let total = 0;
              return (
                <TableRow key={`${item.id}-${sku}-${indice}`} className="text-sm">
                  <TableCell className={cn(SKU, fundo, "font-medium")}>
                    <span className="inline-flex max-w-full flex-wrap items-center gap-1 break-all text-[11px] leading-tight md:text-sm md:break-normal">
                      {item.sku}
                      {item.estatUsouFatorSku ? (
                        <Badge variant="outline" className="px-1 py-0 text-[10px]">Fator %</Badge>
                      ) : null}
                    </span>
                    <span className={gradeDescricaoMobile} title={descricaoDe(item)}>
                      {descricaoDe(item)}
                    </span>
                  </TableCell>
                  <TableCell className={cn(DESC, fundo)}>
                    <span className={gradeDescricaoTexto}>{descricaoDe(item)}</span>
                  </TableCell>
                  <TableCell className={cn(YOY, fundo)}>
                    <CelulaYoy
                      atual={atual}
                      anterior={anterior}
                      rotuloAtual={periodo.rotuloAtual}
                      rotuloAnterior={periodo.rotuloAnterior}
                    />
                  </TableCell>
                  {passados.map(mes => {
                    const chave = chaveMes(mes.ano, mes.mes);
                    const real = qtdAno(realizado, sku, mes.ano, mes.mes);
                    const base = baseDoMes(sku, chave);
                    const prev = base ? base.valor : null;
                    const aderencia = pvVsRe(real, prev);
                    const variacao = aderencia == null ? null : aderencia - 100;
                    const cor =
                      variacao == null
                        ? "text-muted-foreground"
                        : variacao >= 0
                          ? "text-emerald-700"
                          : "text-red-700";
                    return (
                      <Fragment key={chave}>
                        <TableCell className="border-l p-1 text-right tabular-nums">{real ? formatNum(real) : "·"}</TableCell>
                        <TableCell
                          className={cn(
                            "p-1 text-right tabular-nums",
                            base && base.origem !== "foto" && "italic text-muted-foreground"
                          )}
                          title={base?.rotulo ?? "Sem previsão para este mês"}
                        >
                          {base ? formatNum(base.valor) : "—"}
                        </TableCell>
                        <TableCell className={`p-1 text-right tabular-nums ${cor}`} title="Realizado ÷ previsto − 1">
                          {variacao == null
                            ? "–"
                            : `${variacao > 0 ? "+" : ""}${variacao.toLocaleString("pt-BR", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`}
                        </TableCell>
                      </Fragment>
                    );
                  })}
                  {futuros.map((mes, index) => {
                    const tom = index % 2 === 0 ? "bg-sky-50/40" : "bg-amber-50/50";
                    const aa = qtdAno(realizado, sku, mes.ano - 1, mes.mes);
                    const est = Number(item[EST_KEYS[index]] || 0);
                    const raw = item[MES_KEYS[index]];
                    const empty = raw === null || raw === undefined || String(raw).trim() === "";
                    total += empty ? est : Number(raw || 0);
                    return (
                      <Fragment key={chaveMes(mes.ano, mes.mes)}>
                        <TableCell className={`border-l p-1 text-right tabular-nums text-muted-foreground ${tom}`}>
                          {aa ? formatNum(aa) : "·"}
                        </TableCell>
                        <TableCell className={`p-1 text-right tabular-nums ${tom}`}>{formatNum(est)}</TableCell>
                        <TableCell className={`p-0.5 ${tom}`}>
                          <Input
                            className="h-8 w-[4.5rem] px-1 text-right"
                            placeholder="—"
                            defaultValue={empty ? "" : String(Math.round(Number(raw || 0)))}
                            disabled={somenteLeitura}
                            onBlur={event => onEdit(item.id, MES_KEYS[index]!, event.target.value)}
                          />
                        </TableCell>
                      </Fragment>
                    );
                  })}
                  <TableCell className="text-right font-medium tabular-nums">{formatNum(total)}</TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
        {visiveis.length > 0 ? (
          <tfoot>
            <TableRow className="bg-muted font-medium">
              <TableCell className={cn(SKU, "bg-muted text-[10px] leading-tight")} title={soExcecoes ? `Total das ${visiveis.length} exceções` : `Total das ${visiveis.length} linhas`}>
                <span className="md:hidden">Total {visiveis.length}</span>
              </TableCell>
              <TableCell className={cn(DESC, "bg-muted text-xs")}>
                <span className={gradeDescricaoTexto}>
                  {soExcecoes ? `Total das ${visiveis.length} exceções` : `Total das ${visiveis.length} linhas`}
                </span>
              </TableCell>
              <TableCell className={cn(YOY, "bg-muted")} />
              <TableCell colSpan={colSpan - 4} />
              <TableCell className="text-right tabular-nums">{formatNum(totalVisivel)}</TableCell>
            </TableRow>
          </tfoot>
        ) : null}
      </table>
    </GradeScroll>
    </div>
  );
}

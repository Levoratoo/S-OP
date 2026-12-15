# Previsão MTS v6

Motor estatístico mensal por SKU para o S&OP Printbag. A v5.2 permanece o padrão; esta versão é selecionável na tela **Previsão de Demanda → Gerar Previsão**.

## Premissas

- Universo: todos os SKUs com `Projetar=true` (MTS e MTO) presentes na base de vendas do ETL.
- De-Para: cadeias e N:1 consolidados; **ciclo isola só os SKUs do ciclo** (`DEPARA_ERRO`), sem derrubar o mapa inteiro.
- Histórico de previsto oficial: **versão final do mês**, lag padrão **0** (parametrizável). Meses sem oficial não entram na acurácia.
- Pipeline por SKU: modelo → sazonalidade (se plano) → correção de viés do **modelo** (backtest) → **travas** (última etapa).
- Colunas `OR m/xx` da planilha oficial: ignoradas no importador.
- **Previsão contratual**: ponto de extensão (`qtd_contratual` / blend) documentado, sem implementação nesta versão.
- Primeiro mês projetado: mês seguinte ao **mês de geração** (fuso America/Sao_Paulo, ou `--mes-referencia`).
- Meses entre o último faturamento fechado e esse início são passos internos e não entram no Excel nem no banco.

## Módulos

| Módulo | Função |
|--------|--------|
| `preparo.py` | Série por SKU, outliers IQR, ciclo de vida, Syntetos-Boylan, ABC |
| `modelos.py` | Benchmarks, intermitentes, Theta, HW, SARIMA; LightGBM opcional desligado |
| `backtest.py` | Rolling origin, seleção mensal; ≥24m: NÍVEL (total 12M) + FORMA (curva) |
| `nivel_forma.py` | Nível padrão naive/média12M; desafiante só com `margem_nivel` (10%) e vitória em ≥2/3 dos cortes mensais (passo 1, até 18) |
| `travas.py` | Descarte 0,3×–3× e cap total 0,5×–2× do hist 12M |
| `ajustes.py` | Oficial, viés, itens novos, P10–P90 |
| `saida.py` | Excel ≤3 abas + JSON para o banco |

## Execução local

```bash
cd sop-system/scripts-previsao
python -m previsao_mts_v6.main \
  --arquivo "1- Base de Dados Vendas.xlsx" \
  --previsto "1-BasedeDadosPrevisto.xlsx" \
  --saida relatorio_v6.xlsx
```

## Testes

```bash
cd sop-system/scripts-previsao
python -m pytest previsao_mts_v6/tests -q
```

Fixtures em `tests/fixtures_job21_sintetico.py` reproduzem padrões do job 21 (Constance, Sonho dos Pés, Lez a Lez, Colcci) **sem dados reais**.

## Compare v5.2 × v6

```bash
python -m previsao_mts_v6.compare --v6-json ./job-N.json --v52-xlsx ./job_21_report.xlsx
```

### Holdout (treino até AAAA-MM, teste 12 meses seguintes)

```bash
python -m previsao_mts_v6.compare \
  --holdout 2025-11 \
  --vendas-xlsx "./1- Base de Dados Vendas.xlsx" \
  --oficial-xlsx "./1-BasedeDadosPrevisto.xlsx" \
  --de-para ./depara.csv \
  --params ./previsao_v6_params.json
```

Métricas (aceite): WMAPE mensal, viés, WMAPE do **total 12M portfolio**  
`Σ_sku |Σ12 prev − Σ12 real| / Σ_sku Σ12 real` (naive = **sazonal sobre a série crua**).  
O holdout corta a base no mês de treino **antes** de winsor, classes e sazonalidade.  
Também: média 12M, oficial (quando houver) e `wmape_total12_*_media_simples` (legado).

Nível naive sazonal ou média 12M usa a série crua. Depois de fixado, a forma só redistribui esse total (a correção de viés não o altera).

Desafiante de nível (theta, Holt, ensemble, shrinkage) só substitui o padrão se vencer os cortes **e** o último ano do treino, que fica fora desses cortes. Theta e Holt usam `margem_nivel_tendencia` (padrão 20%). Se o naive subpreviu os dois últimos anos de forma moderada, o total cru sobe no máximo `vies_lift_teto` (3%) antes de ser fixado.

### Itens novos (`regra_item_novo`, padrão `repete_realizado`)

| Valor | Total 12M |
|-------|-----------|
| `repete_realizado` | Soma realizada desde a 1ª venda (sem anualizar); após `meses_min_nivel_novo` meses **com venda**, usa nível×12 |
| `nivel_recente` | Nível ponderado × 12 + sazonalidade da marca |
| `rampa` | Nível × 12 × min(1, idade/`meses_rampa_novo`) |

Todos recebem flag `REVISAR_CONSENSO`. Com &lt; 6 meses desde a 1ª venda, total limitado a `ratio_max_total_novo_vs_realizado`× realizado (padrão 1,5×). Ajustável em `/admin/parametros-previsao`.

## Parâmetros

Administração → `/admin/parametros-previsao` (snapshot gravado em `inputMetadataJson` do job).
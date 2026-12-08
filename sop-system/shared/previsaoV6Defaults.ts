/**
 * Defaults validados no holdout do 6b85a12 / b2e45c5.
 * Espelho de scripts-previsao/previsao_mts_v6/params.py (ParametrosPrevisaoV6).
 */
import defaultsJson from "./previsao-v6-defaults.json";

export type PrevisaoV6Defaults = typeof defaultsJson;

export const PREVISAO_V6_DEFAULTS: PrevisaoV6Defaults = defaultsJson;

/** Banco sobrescreve só as chaves presentes. Chave ausente fica no valor validado. */
export function mergePrevisaoV6Parametros(
  armazenado: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  return { ...PREVISAO_V6_DEFAULTS, ...(armazenado ?? {}) };
}

export type CampoParametroV6 = {
  key: keyof PrevisaoV6Defaults;
  label: string;
  help: string;
  kind: "number" | "int" | "text" | "bool" | "list" | "select";
  step?: string;
  options?: { value: string; label: string }[];
};

export const GRUPOS_PARAMETRO_V6: { titulo: string; ajuda: string; keys: (keyof PrevisaoV6Defaults)[] }[] = [
  {
    titulo: "Travas",
    ajuda: "Limites do total previsto contra o histórico. A última etapa do pipeline.",
    keys: ["ratio_total_min", "ratio_total_max", "ratio_modelo_min", "ratio_modelo_max", "trava_item_curto"],
  },
  {
    titulo: "Previsão oficial e viés",
    ajuda: "Acerto da previsão oficial e correção de viés do modelo. O lag validado é 0.",
    keys: [
      "lag_previsao_oficial",
      "peso_vies_selecao",
      "peso_wmape_mensal",
      "peso_wmape_total12",
      "limite_correcao_vies_pct",
      "meses_consistencia_vies",
      "janela_vies_meses",
    ],
  },
  {
    titulo: "Itens novos e inativos",
    ajuda: "Como prever SKU com pouco histórico. O padrão validado repete o realizado, com teto de 1,5×.",
    keys: [
      "meses_item_novo",
      "meses_inativo_sem_venda",
      "regra_item_novo",
      "meses_min_nivel_novo",
      "meses_rampa_novo",
      "meses_liberar_cap_novo",
      "ratio_max_total_novo_vs_realizado",
      "peso_nivel_recente_novo",
    ],
  },
  {
    titulo: "Nível e forma",
    ajuda: "Escolha do total de 12 meses, separada da curva mensal. Margem padrão 10%; Theta e Holt, 20%.",
    keys: [
      "meses_min_nivel_total",
      "margem_nivel",
      "margem_nivel_tendencia",
      "nivel_min_cortes_backtest",
      "nivel_frac_cortes_vencer",
      "nivel_max_cortes_backtest",
      "vies_lift_min",
      "vies_lift_teto",
      "vies_lift_max_gap",
    ],
  },
  {
    titulo: "Backtest e modelos",
    ajuda: "Janela, horizontes e modelos estatísticos usados na seleção.",
    keys: [
      "backtest_meses_min",
      "backtest_meses_max",
      "horizontes_backtest",
      "meses_min_ets_sarima",
      "meses_min_sarima",
      "timeout_fit_modelo_seg",
      "n_jobs",
      "ratio_tendencia_max",
      "holt_damping",
      "meses_min_base_crescimento",
      "volume_min_base_crescimento",
      "winsor_iqr_mult",
      "usar_lightgbm",
      "blend_contratual_peso",
    ],
  },
  {
    titulo: "Confiança",
    ajuda: "Faixas de WMAPE do backtest que definem a confiança alta, média ou baixa.",
    keys: ["wmape_confianca_alta", "wmape_confianca_media"],
  },
];

export const CAMPOS_PARAMETRO_V6: CampoParametroV6[] = [
  {
    key: "ratio_total_min",
    label: "Trava mínima do total 12M",
    help: "Piso do total previsto em relação ao histórico de 12 meses (padrão 0,5×).",
    kind: "number",
    step: "0.01",
  },
  {
    key: "ratio_total_max",
    label: "Trava máxima do total 12M",
    help: "Teto do total previsto em relação ao histórico de 12 meses (padrão 2×).",
    kind: "number",
    step: "0.01",
  },
  {
    key: "ratio_modelo_min",
    label: "Descarte mínimo do modelo",
    help: "Modelo cuja saída fica abaixo desta razão do histórico é descartado antes da seleção.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "ratio_modelo_max",
    label: "Descarte máximo do modelo",
    help: "Modelo cuja saída fica acima desta razão do histórico é descartado antes da seleção.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "trava_item_curto",
    label: "Trava de série curta",
    help: "Com menos de 12 meses, limita o total a 2× o realizado bruto e marca LIMITADO.",
    kind: "select",
    options: [
      { value: "limitar", label: "Limitar a 2× o realizado bruto" },
      { value: "ignorar", label: "Não limitar pelo realizado bruto" },
    ],
  },
  {
    key: "lag_previsao_oficial",
    label: "Lag da previsão oficial",
    help: "Meses entre a versão final do previsto oficial e o realizado. O valor validado é 0.",
    kind: "int",
    step: "1",
  },
  {
    key: "peso_vies_selecao",
    label: "Peso do |viés| na seleção",
    help: "Peso do viés absoluto no escore que escolhe o modelo mensal.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "peso_wmape_mensal",
    label: "Peso do WMAPE mensal",
    help: "Peso do erro mensal no escore de seleção do modelo.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "peso_wmape_total12",
    label: "Peso do WMAPE do total 12M",
    help: "Peso do erro do total de 12 meses no escore de seleção do modelo.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "limite_correcao_vies_pct",
    label: "Limite da correção de viés (%)",
    help: "Teto da correção de viés do modelo, em pontos percentuais. Não altera o total já fixado do nível.",
    kind: "number",
    step: "1",
  },
  {
    key: "meses_consistencia_vies",
    label: "Meses de consistência do viés",
    help: "Quantos dos últimos erros precisam ter o mesmo sinal para a correção de viés valer.",
    kind: "int",
    step: "1",
  },
  {
    key: "janela_vies_meses",
    label: "Janela do viés (meses)",
    help: "Quantos erros recentes do backtest entram na checagem de sinal do viés.",
    kind: "int",
    step: "1",
  },
  {
    key: "meses_item_novo",
    label: "Meses para classificar SKU novo",
    help: "Idade desde a primeira venda abaixo deste valor classifica o SKU como novo.",
    kind: "int",
    step: "1",
  },
  {
    key: "meses_inativo_sem_venda",
    label: "Meses sem venda para inativo",
    help: "Se os últimos N meses estão zerados, o SKU é inativo e a previsão vai a zero.",
    kind: "int",
    step: "1",
  },
  {
    key: "regra_item_novo",
    label: "Regra do item novo",
    help: "Como montar o total de 12 meses de um SKU novo. O padrão validado é repetir o realizado.",
    kind: "select",
    options: [
      { value: "repete_realizado", label: "Repete o realizado (sem anualizar)" },
      { value: "nivel_recente", label: "Nível recente × 12" },
      { value: "rampa", label: "Rampa até o nível × 12" },
    ],
  },
  {
    key: "meses_min_nivel_novo",
    label: "Meses com venda para usar nível × 12",
    help: "Em “repete o realizado”, depois deste número de meses com venda passa a usar o nível × 12.",
    kind: "int",
    step: "1",
  },
  {
    key: "meses_rampa_novo",
    label: "Meses da rampa do item novo",
    help: "Na regra rampa, o fator é idade / este valor, no máximo 1.",
    kind: "int",
    step: "1",
  },
  {
    key: "meses_liberar_cap_novo",
    label: "Meses para liberar o teto do item novo",
    help: "Antes desta idade, o total do item novo não passa de N vezes o realizado parcial.",
    kind: "int",
    step: "1",
  },
  {
    key: "ratio_max_total_novo_vs_realizado",
    label: "Teto do item novo (× realizado)",
    help: "Com pouco histórico, o total previsto fica no máximo neste múltiplo do realizado parcial (padrão 1,5×).",
    kind: "number",
    step: "0.1",
  },
  {
    key: "peso_nivel_recente_novo",
    label: "Peso do nível recente do item novo",
    help: "Mistura da média dos últimos meses com venda e da média desde a primeira venda.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "meses_min_nivel_total",
    label: "Meses mínimos para separar nível e forma",
    help: "Abaixo disto o SKU usa o escore combinado. A partir disto o total 12M é escolhido à parte da curva.",
    kind: "int",
    step: "1",
  },
  {
    key: "margem_nivel",
    label: "Margem para trocar o nível",
    help: "Um desafiante só substitui naive/média 12M se o erro de total for pelo menos esta fração menor (padrão 10%).",
    kind: "number",
    step: "0.01",
  },
  {
    key: "margem_nivel_tendencia",
    label: "Margem de nível para Theta e Holt",
    help: "Margem extra, mais exigente, para modelos de tendência. O padrão validado é 20%.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "nivel_min_cortes_backtest",
    label: "Mínimo de cortes do backtest de nível",
    help: "Sem este número de origens, o nível fica no padrão (naive ou média 12M).",
    kind: "int",
    step: "1",
  },
  {
    key: "nivel_frac_cortes_vencer",
    label: "Fração de cortes que o desafiante precisa vencer",
    help: "Além da margem, o desafiante precisa ganhar em pelo menos esta fração dos cortes (padrão 2/3).",
    kind: "number",
    step: "0.01",
  },
  {
    key: "nivel_max_cortes_backtest",
    label: "Máximo de cortes do backtest de nível",
    help: "Quantas origens mensais recentes entram na escolha do total 12M.",
    kind: "int",
    step: "1",
  },
  {
    key: "vies_lift_min",
    label: "Subprevisão mínima para elevar o nível",
    help: "Só eleva o total cru se o naive ficou abaixo do realizado, nos dois últimos anos, por pelo menos esta fração.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "vies_lift_teto",
    label: "Teto da elevação do nível",
    help: "Aumento máximo do total cru quando a subprevisão é consistente. Não mexe no total depois de fixado.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "vies_lift_max_gap",
    label: "Gap máximo para elevar o nível",
    help: "Um pico isolado acima desta fração não dispara a elevação do total.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "backtest_meses_min",
    label: "Mínimo de meses no backtest mensal",
    help: "Piso da janela rolante usada para escolher o modelo da curva.",
    kind: "int",
    step: "1",
  },
  {
    key: "backtest_meses_max",
    label: "Máximo de meses no backtest mensal",
    help: "Teto da janela rolante usada para escolher o modelo da curva.",
    kind: "int",
    step: "1",
  },
  {
    key: "horizontes_backtest",
    label: "Horizontes do backtest mensal",
    help: "Horizontes, em meses, separados por vírgula. O padrão validado é 1 e 3.",
    kind: "list",
  },
  {
    key: "meses_min_ets_sarima",
    label: "Meses mínimos para Holt-Winters",
    help: "Abaixo disto o Holt-Winters sazonal não entra na disputa.",
    kind: "int",
    step: "1",
  },
  {
    key: "meses_min_sarima",
    label: "Meses mínimos para SARIMA",
    help: "Abaixo disto o SARIMA não entra na disputa.",
    kind: "int",
    step: "1",
  },
  {
    key: "timeout_fit_modelo_seg",
    label: "Tempo máximo de ajuste (segundos)",
    help: "Limite por SKU para a busca de ordem do SARIMA.",
    kind: "number",
    step: "0.1",
  },
  {
    key: "n_jobs",
    label: "Processos paralelos",
    help: "0 usa um processo por CPU disponível. 1 força um único processo.",
    kind: "int",
    step: "1",
  },
  {
    key: "ratio_tendencia_max",
    label: "Teto de modelos de tendência",
    help: "Holt, Holt-Winters e Theta são descartados se o total passar desta razão do histórico.",
    kind: "number",
    step: "0.1",
  },
  {
    key: "holt_damping",
    label: "Amortecimento do Holt",
    help: "Fator phi do Holt amortecido, entre 0,8 e 0,99.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "meses_min_base_crescimento",
    label: "Meses mínimos da base de crescimento",
    help: "Base mínima, em meses, para calcular crescimento percentual.",
    kind: "int",
    step: "1",
  },
  {
    key: "volume_min_base_crescimento",
    label: "Volume mínimo da base de crescimento",
    help: "Volume mínimo da base para o crescimento percentual ser usado.",
    kind: "number",
    step: "0.1",
  },
  {
    key: "winsor_iqr_mult",
    label: "Multiplicador IQR dos outliers",
    help: "Limites do winsor são o quartil ± este múltiplo do intervalo interquartil. O nível naive usa a série crua.",
    kind: "number",
    step: "0.1",
  },
  {
    key: "wmape_confianca_alta",
    label: "WMAPE máximo para confiança alta",
    help: "Até este WMAPE de backtest a confiança do SKU é alta.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "wmape_confianca_media",
    label: "WMAPE máximo para confiança média",
    help: "Entre a confiança alta e este valor, a confiança é média. Acima, baixa.",
    kind: "number",
    step: "0.01",
  },
  {
    key: "usar_lightgbm",
    label: "Usar LightGBM",
    help: "Modelo opcional. O holdout validado rodou com ele desligado.",
    kind: "bool",
  },
  {
    key: "blend_contratual_peso",
    label: "Peso do blend contratual",
    help: "Extensão ainda não aplicada na previsão. Vazio significa desligado.",
    kind: "number",
    step: "0.01",
  },
];

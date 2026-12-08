-- Completa os parâmetros v6 validados no holdout (6b85a12 / b2e45c5).
-- A 0024 já foi aplicada: não a edite. Cada comando é independente e idempotente.
-- JSON_MERGE_PATCH(defaults, valorJson) preserva o banco. O lag é forçado a 0.
-- Um valor null no documento gravado apaga a chave na fusão seguinte;
-- blend_contratual_peso (null) entra de novo com JSON_SET só quando a chave some.
-- MariaDB 10.6+ e 11.x. valorJson é text.

INSERT INTO `previsao_v6_parametros` (`chave`, `valorJson`, `versao`)
SELECT 'default', '{"ratio_total_min":0.5,"ratio_total_max":2.0,"ratio_modelo_min":0.3,"ratio_modelo_max":3.0,"lag_previsao_oficial":0,"peso_vies_selecao":0.15,"peso_wmape_mensal":0.5,"peso_wmape_total12":0.5,"backtest_meses_min":6,"backtest_meses_max":12,"horizontes_backtest":[1,3],"limite_correcao_vies_pct":15.0,"meses_consistencia_vies":4,"janela_vies_meses":6,"meses_item_novo":6,"meses_inativo_sem_venda":6,"regra_item_novo":"repete_realizado","meses_min_nivel_novo":3,"meses_rampa_novo":6,"meses_min_nivel_total":24,"margem_nivel":0.1,"margem_nivel_tendencia":0.2,"vies_lift_min":0.02,"vies_lift_teto":0.03,"vies_lift_max_gap":0.08,"nivel_min_cortes_backtest":6,"nivel_frac_cortes_vencer":0.6666666666666666,"nivel_max_cortes_backtest":18,"meses_liberar_cap_novo":6,"ratio_max_total_novo_vs_realizado":1.5,"trava_item_curto":"limitar","meses_min_ets_sarima":24,"meses_min_sarima":36,"timeout_fit_modelo_seg":5.0,"n_jobs":0,"ratio_tendencia_max":1.5,"holt_damping":0.98,"peso_nivel_recente_novo":0.55,"meses_min_base_crescimento":3,"volume_min_base_crescimento":1.0,"winsor_iqr_mult":1.5,"wmape_confianca_alta":0.25,"wmape_confianca_media":0.45,"usar_lightgbm":false,"blend_contratual_peso":null}', 'v6'
WHERE NOT EXISTS (
  SELECT 1 FROM `previsao_v6_parametros` WHERE `chave` = 'default'
);

UPDATE `previsao_v6_parametros`
SET `valorJson` = IF(
  JSON_CONTAINS_PATH(
    JSON_MERGE_PATCH('{"ratio_total_min":0.5,"ratio_total_max":2.0,"ratio_modelo_min":0.3,"ratio_modelo_max":3.0,"lag_previsao_oficial":0,"peso_vies_selecao":0.15,"peso_wmape_mensal":0.5,"peso_wmape_total12":0.5,"backtest_meses_min":6,"backtest_meses_max":12,"horizontes_backtest":[1,3],"limite_correcao_vies_pct":15.0,"meses_consistencia_vies":4,"janela_vies_meses":6,"meses_item_novo":6,"meses_inativo_sem_venda":6,"regra_item_novo":"repete_realizado","meses_min_nivel_novo":3,"meses_rampa_novo":6,"meses_min_nivel_total":24,"margem_nivel":0.1,"margem_nivel_tendencia":0.2,"vies_lift_min":0.02,"vies_lift_teto":0.03,"vies_lift_max_gap":0.08,"nivel_min_cortes_backtest":6,"nivel_frac_cortes_vencer":0.6666666666666666,"nivel_max_cortes_backtest":18,"meses_liberar_cap_novo":6,"ratio_max_total_novo_vs_realizado":1.5,"trava_item_curto":"limitar","meses_min_ets_sarima":24,"meses_min_sarima":36,"timeout_fit_modelo_seg":5.0,"n_jobs":0,"ratio_tendencia_max":1.5,"holt_damping":0.98,"peso_nivel_recente_novo":0.55,"meses_min_base_crescimento":3,"volume_min_base_crescimento":1.0,"winsor_iqr_mult":1.5,"wmape_confianca_alta":0.25,"wmape_confianca_media":0.45,"usar_lightgbm":false}', `valorJson`),
    'one',
    '$.blend_contratual_peso'
  ),
  JSON_SET(
    JSON_MERGE_PATCH('{"ratio_total_min":0.5,"ratio_total_max":2.0,"ratio_modelo_min":0.3,"ratio_modelo_max":3.0,"lag_previsao_oficial":0,"peso_vies_selecao":0.15,"peso_wmape_mensal":0.5,"peso_wmape_total12":0.5,"backtest_meses_min":6,"backtest_meses_max":12,"horizontes_backtest":[1,3],"limite_correcao_vies_pct":15.0,"meses_consistencia_vies":4,"janela_vies_meses":6,"meses_item_novo":6,"meses_inativo_sem_venda":6,"regra_item_novo":"repete_realizado","meses_min_nivel_novo":3,"meses_rampa_novo":6,"meses_min_nivel_total":24,"margem_nivel":0.1,"margem_nivel_tendencia":0.2,"vies_lift_min":0.02,"vies_lift_teto":0.03,"vies_lift_max_gap":0.08,"nivel_min_cortes_backtest":6,"nivel_frac_cortes_vencer":0.6666666666666666,"nivel_max_cortes_backtest":18,"meses_liberar_cap_novo":6,"ratio_max_total_novo_vs_realizado":1.5,"trava_item_curto":"limitar","meses_min_ets_sarima":24,"meses_min_sarima":36,"timeout_fit_modelo_seg":5.0,"n_jobs":0,"ratio_tendencia_max":1.5,"holt_damping":0.98,"peso_nivel_recente_novo":0.55,"meses_min_base_crescimento":3,"volume_min_base_crescimento":1.0,"winsor_iqr_mult":1.5,"wmape_confianca_alta":0.25,"wmape_confianca_media":0.45,"usar_lightgbm":false}', `valorJson`),
    '$.lag_previsao_oficial',
    0
  ),
  JSON_SET(
    JSON_SET(
      JSON_MERGE_PATCH('{"ratio_total_min":0.5,"ratio_total_max":2.0,"ratio_modelo_min":0.3,"ratio_modelo_max":3.0,"lag_previsao_oficial":0,"peso_vies_selecao":0.15,"peso_wmape_mensal":0.5,"peso_wmape_total12":0.5,"backtest_meses_min":6,"backtest_meses_max":12,"horizontes_backtest":[1,3],"limite_correcao_vies_pct":15.0,"meses_consistencia_vies":4,"janela_vies_meses":6,"meses_item_novo":6,"meses_inativo_sem_venda":6,"regra_item_novo":"repete_realizado","meses_min_nivel_novo":3,"meses_rampa_novo":6,"meses_min_nivel_total":24,"margem_nivel":0.1,"margem_nivel_tendencia":0.2,"vies_lift_min":0.02,"vies_lift_teto":0.03,"vies_lift_max_gap":0.08,"nivel_min_cortes_backtest":6,"nivel_frac_cortes_vencer":0.6666666666666666,"nivel_max_cortes_backtest":18,"meses_liberar_cap_novo":6,"ratio_max_total_novo_vs_realizado":1.5,"trava_item_curto":"limitar","meses_min_ets_sarima":24,"meses_min_sarima":36,"timeout_fit_modelo_seg":5.0,"n_jobs":0,"ratio_tendencia_max":1.5,"holt_damping":0.98,"peso_nivel_recente_novo":0.55,"meses_min_base_crescimento":3,"volume_min_base_crescimento":1.0,"winsor_iqr_mult":1.5,"wmape_confianca_alta":0.25,"wmape_confianca_media":0.45,"usar_lightgbm":false}', `valorJson`),
      '$.lag_previsao_oficial',
      0
    ),
    '$.blend_contratual_peso',
    NULL
  )
)
WHERE `chave` = 'default';

-- Previsão MTS v6 (tabelas novas — não altera v5.2)

CREATE TABLE IF NOT EXISTS `previsao_v6_parametros` (
  `id` int AUTO_INCREMENT NOT NULL,
  `chave` varchar(80) NOT NULL,
  `valorJson` text NOT NULL,
  `versao` varchar(20) NOT NULL DEFAULT 'v6',
  `updatedBy` varchar(320),
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `previsao_v6_parametros_id` PRIMARY KEY(`id`),
  CONSTRAINT `previsao_v6_parametros_chave_uniq` UNIQUE(`chave`)
);

CREATE TABLE IF NOT EXISTS `previsao_oficial_hist` (
  `id` int AUTO_INCREMENT NOT NULL,
  `sku` varchar(80) NOT NULL,
  `marca` varchar(100),
  `mesAlvo` varchar(20) NOT NULL,
  `qtdPrevista` decimal(18,4) NOT NULL DEFAULT 0,
  `lag` int NOT NULL DEFAULT 1,
  `fonte` varchar(80),
  `importedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `previsao_oficial_hist_id` PRIMARY KEY(`id`),
  CONSTRAINT `previsao_oficial_hist_sku_mes_uniq` UNIQUE(`sku`, `marca`, `mesAlvo`)
);

CREATE TABLE IF NOT EXISTS `previsao_v6_mensal` (
  `id` int AUTO_INCREMENT NOT NULL,
  `jobId` int NOT NULL,
  `sku` varchar(80) NOT NULL,
  `marca` varchar(100),
  `mes` varchar(20) NOT NULL,
  `qtdPrevista` decimal(18,4) NOT NULL,
  `p10` decimal(18,4),
  `p90` decimal(18,4),
  `modelo` varchar(60),
  CONSTRAINT `previsao_v6_mensal_id` PRIMARY KEY(`id`),
  INDEX `previsao_v6_mensal_job_idx` (`jobId`),
  INDEX `previsao_v6_mensal_sku_idx` (`sku`)
);

CREATE TABLE IF NOT EXISTS `previsao_v6_resumo_sku` (
  `id` int AUTO_INCREMENT NOT NULL,
  `jobId` int NOT NULL,
  `sku` varchar(80) NOT NULL,
  `marca` varchar(100),
  `classeAbc` varchar(2),
  `padraoSb` varchar(20),
  `cicloVida` varchar(20),
  `hist12m` decimal(18,4),
  `prev12m` decimal(18,4),
  `varPct` decimal(12,4),
  `modelo` varchar(60),
  `wmapeBacktest` decimal(12,6),
  `wmapeOficial12m` decimal(12,6),
  `vies` decimal(12,6),
  `fva` decimal(12,6),
  `confianca` varchar(10),
  `flags` varchar(500),
  `motivo` varchar(255),
  `valorOriginalJson` text,
  `qtdContratual` decimal(18,4),
  CONSTRAINT `previsao_v6_resumo_sku_id` PRIMARY KEY(`id`),
  INDEX `previsao_v6_resumo_job_idx` (`jobId`),
  UNIQUE `previsao_v6_resumo_job_sku` (`jobId`, `sku`, `marca`)
);

CREATE TABLE IF NOT EXISTS `previsao_v6_diagnostico` (
  `id` int AUTO_INCREMENT NOT NULL,
  `jobId` int NOT NULL,
  `sku` varchar(80) NOT NULL,
  `modelo` varchar(60) NOT NULL,
  `wmape` decimal(12,6),
  `vies` decimal(12,6),
  `descartado` boolean NOT NULL DEFAULT false,
  `motivo` varchar(255),
  CONSTRAINT `previsao_v6_diagnostico_id` PRIMARY KEY(`id`),
  INDEX `previsao_v6_diagnostico_job_idx` (`jobId`)
);

-- Valores padrão dos parâmetros v6
INSERT INTO `previsao_v6_parametros` (`chave`, `valorJson`, `versao`)
VALUES (
  'default',
  '{"ratio_total_min":0.5,"ratio_total_max":2.0,"ratio_modelo_min":0.3,"ratio_modelo_max":3.0,"lag_previsao_oficial":1,"backtest_meses_min":6,"backtest_meses_max":12,"limite_correcao_vies_pct":15,"meses_item_novo":6,"meses_inativo_sem_venda":6,"meses_min_ets_sarima":24,"usar_lightgbm":false}',
  'v6'
) ON DUPLICATE KEY UPDATE `valorJson` = VALUES(`valorJson`);
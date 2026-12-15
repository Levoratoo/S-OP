-- Cálculo xxxxx/x por produto. Colunas novas e nulas: não altera snapshot nem triggers.
ALTER TABLE `ciclo_comercial_itens`
  ADD COLUMN `crmCalculo` varchar(500) NULL;

ALTER TABLE `ciclo_crm_negocio`
  ADD COLUMN `calculo` varchar(120) NULL;

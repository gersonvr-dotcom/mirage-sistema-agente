-- Cotizaciones creadas desde Mirage (borradores): agrega lo que la plantilla de Excel necesita para volver a armarse desde la base.
--   cotizaciones.condiciones         JSON en texto: forma de pago, validez, notas, asesor técnico, IVA/exonerado, quién la creó
--   cotizacion_items.seccion         encabezado de sección que va antes de la línea ("PISOS", "SOBRES")
--   cotizacion_items.m2_por_caja     m² por caja o pieza (para redondear a cajas como la plantilla)
--   cotizacion_items.desperdicio_pct % de desperdicio de la línea (la plantilla usa 5%)
-- Las cotizaciones leídas de SharePoint dejan estas columnas en NULL. Seguro de correr más de una vez.
-- Producción: correr en phpMyAdmin ANTES de reiniciar la app (la BD de Plesk no es accesible desde desarrollo).
-- Local: node scripts/aplicar_sql.mjs db/migration_cotizaciones_borrador.sql

SET NAMES utf8mb4;

SET @existe := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cotizaciones' AND COLUMN_NAME = 'condiciones'
);
SET @sql := IF(@existe = 0, 'ALTER TABLE cotizaciones ADD COLUMN condiciones TEXT NULL AFTER anticipo_pct', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cotizacion_items' AND COLUMN_NAME = 'seccion'
);
SET @sql := IF(@existe = 0, 'ALTER TABLE cotizacion_items ADD COLUMN seccion VARCHAR(80) NULL AFTER orden', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cotizacion_items' AND COLUMN_NAME = 'm2_por_caja'
);
SET @sql := IF(@existe = 0, 'ALTER TABLE cotizacion_items ADD COLUMN m2_por_caja DECIMAL(10,4) NULL AFTER cantidad_final', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cotizacion_items' AND COLUMN_NAME = 'desperdicio_pct'
);
SET @sql := IF(@existe = 0, 'ALTER TABLE cotizacion_items ADD COLUMN desperdicio_pct DECIMAL(5,2) NULL AFTER m2_por_caja', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

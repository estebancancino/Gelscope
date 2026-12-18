-- Migración 002 (D-89, contrato D-88): datos del laboratorio en la especificación.
-- Todo opcional: los análisis anteriores quedan con NULL y se abren igual.
-- Fabricante, catálogo y masas por banda del marcador van dentro de marcador_escala_json (no necesitan columna).
ALTER TABLE especificacion ADD COLUMN tipo_analisis TEXT CHECK (tipo_analisis IN ('dna','protein'));
ALTER TABLE especificacion ADD COLUMN tipo_muestra TEXT CHECK (tipo_muestra IN ('pcr','adn','proteina'));
ALTER TABLE especificacion ADD COLUMN banda_buscada_json TEXT;   -- {value, unit, tolerancePct?, perLane?}
ALTER TABLE especificacion ADD COLUMN carriles_blanco_json TEXT; -- [indice, ...]

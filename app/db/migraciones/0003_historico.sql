-- =====================================================================
-- 0003: importación del histórico desde Excel (RF-13).
--
-- El cliente lleva un Excel por mes. Cada operación trae su id de la
-- planilla, pero no su hora; las filas de fecha separan los días. Al
-- importar:
--   - el archivo se identifica por su SHA-256: el mismo mes no entra dos veces;
--   - cada operación guarda el id que tenía en la planilla (id_origen);
--   - si el monto en pesos no calza con divisa × tasa, quien importa confirma
--     el redondeo y la operación queda con una nota para hacerle seguimiento.
-- =====================================================================

-- --- lote_migracion: el archivo de origen ---------------------------------

-- NULL solo en lotes anteriores a esta migración (no hay ninguno en producción)
ALTER TABLE lote_migracion ADD COLUMN archivo_sha256 TEXT
    CHECK (archivo_sha256 IS NULL OR (length(archivo_sha256) = 64 AND archivo_sha256 NOT GLOB '*[^0-9a-f]*'));

CREATE UNIQUE INDEX ux_lote_migracion_archivo ON lote_migracion (archivo_sha256) WHERE archivo_sha256 IS NOT NULL;

-- Un lote se inserta con sus totales ya contados y queda como evidencia
CREATE TRIGGER lote_migracion_no_modificar BEFORE UPDATE ON lote_migracion
BEGIN
    SELECT RAISE(ABORT, 'lote_migracion es de solo inserción');
END;
CREATE TRIGGER lote_migracion_no_borrar BEFORE DELETE ON lote_migracion
BEGIN
    SELECT RAISE(ABORT, 'lote_migracion es de solo inserción');
END;

-- --- operacion: el id que tenía en la planilla ------------------------------

ALTER TABLE operacion ADD COLUMN id_origen TEXT CHECK (id_origen IS NULL OR trim(id_origen) <> '');

-- Dentro de un lote, cada id de la planilla aparece una sola vez
CREATE UNIQUE INDEX ux_operacion_id_origen ON operacion (lote_migracion_id, id_origen) WHERE id_origen IS NOT NULL;

CREATE TRIGGER operacion_id_origen_solo_migracion BEFORE INSERT ON operacion
WHEN NEW.id_origen IS NOT NULL AND NEW.origen <> 'MIGRACION'
BEGIN
    SELECT RAISE(ABORT, 'Solo una operación importada tiene id de origen');
END;

CREATE TRIGGER operacion_id_origen_inmutable BEFORE UPDATE OF id_origen ON operacion
WHEN NEW.id_origen IS NOT OLD.id_origen
BEGIN
    SELECT RAISE(ABORT, 'El id de origen de una operación no se modifica');
END;

-- --- nota_operacion: seguimiento de una operación ---------------------------
--
-- Una operación confirmada no se modifica, así que lo que se aclara después
-- va como nota. Solo inserción: se agregan, nunca se cambian ni se borran.
--   REDONDEO    la deja la importación cuando el monto en pesos no calza con
--               divisa × tasa: cómo calzó (calce) y cuánto daba el cálculo.
--   COMENTARIO  la escribe una persona: la aclaración del seguimiento.
-- Una operación con nota REDONDEO y sin COMENTARIO está pendiente de revisar.

CREATE TABLE nota_operacion (
    id               INTEGER NOT NULL PRIMARY KEY,
    operacion_id     INTEGER NOT NULL REFERENCES operacion(id),
    tipo             TEXT    NOT NULL CHECK (tipo IN ('REDONDEO', 'COMENTARIO')),
    -- Solo REDONDEO: ver calzarTotal() en packages/shared/src/dinero.ts
    calce            TEXT    CHECK (calce IN ('REDONDEO_LEGAL', 'REDONDEO_PESO', 'DIFERENCIA')),
    monto_calculado  INTEGER CHECK (monto_calculado >= 0),   -- unidad mínima de la moneda base
    texto            TEXT    NOT NULL CHECK (trim(texto) <> ''),
    usuario_id       INTEGER NOT NULL REFERENCES usuario(id),
    creada_en        INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    CHECK ((tipo = 'REDONDEO') = (calce IS NOT NULL AND monto_calculado IS NOT NULL))
) STRICT;

CREATE INDEX ix_nota_operacion ON nota_operacion (operacion_id, creada_en);

CREATE TRIGGER nota_operacion_no_modificar BEFORE UPDATE ON nota_operacion
BEGIN
    SELECT RAISE(ABORT, 'nota_operacion es de solo inserción');
END;
CREATE TRIGGER nota_operacion_no_borrar BEFORE DELETE ON nota_operacion
BEGIN
    SELECT RAISE(ABORT, 'nota_operacion es de solo inserción');
END;

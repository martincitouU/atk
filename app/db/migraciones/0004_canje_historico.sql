-- =====================================================================
-- 0004: canjes entre dos divisas en el histórico (RF-13).
--
-- La planilla de la casa trae cambios sin pesos de por medio (entran
-- dólares, salen euros). El modelo es compra o venta de una divisa contra
-- la moneda base, así que cada canje se importa como DOS operaciones:
--   - COMPRA de la divisa que entra, por P pesos;
--   - VENTA de la divisa que sale, por los mismos P pesos.
-- P no está en el Excel: se estima con el precio de compra de esa divisa
-- ese día (o el día más cercano del archivo) y, si no hay, con el de venta
-- de la otra (ver valorarCanjes en apps/api/src/dominio/historico.ts).
--
-- canje_historico guarda la fila tal como venía, P y de dónde salió, y
-- enlaza las dos operaciones. Las operaciones no llevan id_origen (el
-- índice único no deja repetirlo en el lote): el id de la planilla vive aquí.
--
-- Desde esta migración, nota_operacion.monto_calculado va en la moneda del
-- total (lo que sale): pesos en una COMPRA, la divisa en una VENTA.
-- =====================================================================

CREATE TABLE canje_historico (
    id                   INTEGER NOT NULL PRIMARY KEY,
    lote_migracion_id    INTEGER NOT NULL REFERENCES lote_migracion(id),
    fila                 INTEGER NOT NULL CHECK (fila > 0),
    id_origen            TEXT    NOT NULL CHECK (trim(id_origen) <> ''),
    -- La fila del Excel: entra × tasa = sale (montos en unidad mínima, tasa ×10^6)
    moneda_entra         TEXT    NOT NULL REFERENCES moneda(codigo),
    monto_entra          INTEGER NOT NULL CHECK (monto_entra > 0),
    tasa_e6              INTEGER NOT NULL CHECK (tasa_e6 > 0),
    moneda_sale          TEXT    NOT NULL REFERENCES moneda(codigo),
    monto_sale           INTEGER NOT NULL CHECK (monto_sale > 0),
    -- P: los pesos de las dos partes, y de qué precios salió
    monto_base           INTEGER NOT NULL CHECK (monto_base > 0),
    fuente               TEXT    NOT NULL CHECK (trim(fuente) <> ''),
    operacion_compra_id  INTEGER NOT NULL UNIQUE REFERENCES operacion(id),
    operacion_venta_id   INTEGER NOT NULL UNIQUE REFERENCES operacion(id),
    CHECK (moneda_entra <> moneda_sale),
    CHECK (operacion_compra_id <> operacion_venta_id)
) STRICT;

-- Dentro de un lote, cada id de la planilla aparece una sola vez
CREATE UNIQUE INDEX ux_canje_historico_id_origen ON canje_historico (lote_migracion_id, id_origen);
CREATE INDEX ix_canje_historico_id_origen ON canje_historico (id_origen);

-- Las dos partes son operaciones importadas de ese mismo lote, sin id propio
CREATE TRIGGER canje_historico_partes BEFORE INSERT ON canje_historico
WHEN (SELECT count(*) FROM operacion o
      WHERE o.id IN (NEW.operacion_compra_id, NEW.operacion_venta_id)
        AND o.origen = 'MIGRACION'
        AND o.lote_migracion_id = NEW.lote_migracion_id
        AND o.id_origen IS NULL
        AND o.monto_base = NEW.monto_base
        AND ((o.id = NEW.operacion_compra_id AND o.tipo = 'COMPRA' AND o.moneda_codigo = NEW.moneda_entra AND o.monto_divisa = NEW.monto_entra)
          OR (o.id = NEW.operacion_venta_id AND o.tipo = 'VENTA' AND o.moneda_codigo = NEW.moneda_sale AND o.monto_divisa = NEW.monto_sale))) <> 2
BEGIN
    SELECT RAISE(ABORT, 'Las partes de un canje deben ser la compra y la venta importadas en su lote, por los mismos pesos');
END;

CREATE TRIGGER canje_historico_no_modificar BEFORE UPDATE ON canje_historico
BEGIN
    SELECT RAISE(ABORT, 'canje_historico es de solo inserción');
END;
CREATE TRIGGER canje_historico_no_borrar BEFORE DELETE ON canje_historico
BEGIN
    SELECT RAISE(ABORT, 'canje_historico es de solo inserción');
END;

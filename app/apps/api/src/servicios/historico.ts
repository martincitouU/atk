// Importación del histórico desde el Excel mensual (RF-13).
//
//   simularImportacion → qué entraría, qué se rechaza y por qué, totales para
//                        conciliar y redondeos por confirmar. No guarda nada.
//   importarHistorico  → lo mismo, en una transacción: lote, operaciones,
//                        canjes, notas de redondeo, rechazos y auditoría.
//
// Las operaciones importadas nacen CONFIRMADAS (origen MIGRACION) y NO
// mueven la caja: son del pasado, y sumarlas a los saldos de hoy
// descuadraría la caja. Tampoco tienen margen: no hay tasa de referencia
// histórica. Como no traen hora, quedan al inicio de su día local.
//
// Si el total no calza con monto × tasa, quien importa debe
// confirmar los redondeos y cada operación queda con una nota REDONDEO
// pendiente de seguimiento hasta que alguien escribe un COMENTARIO.
//
// Un canje entre dos divisas entra como una COMPRA y una VENTA por los
// mismos pesos (estimados, ver valorarCanjes), enlazadas en canje_historico.
// Quien importa confirma cómo se valoraron.

import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import { caja, canjeHistorico, casaMoneda, loteMigracion, loteMigracionRechazo, moneda, notaOperacion, operacion, type Operacion } from "../db/esquema.ts";
import {
  leerHistorico,
  MAPEO_POR_DEFECTO,
  textoDeNota,
  type CanjeValorado,
  type FilaExcel,
  type Lectura,
  type Mapeo,
  type OperacionLeida,
  type Rechazo,
} from "../dominio/historico.ts";
import { fechaLocal, inicioDelDia } from "../dominio/tiempo.ts";
import { auditar } from "./auditoria.ts";
import { monedaBase } from "./catalogo.ts";
import { enTransaccion, exigir, exigirRol, limpiar, type Actor, type Contexto, type Datos } from "./contexto.ts";
import { leerParametros } from "./parametros.ts";

/** El Excel ya leído (historico/excel.ts): nombre, huella y filas de la primera hoja. */
export type ArchivoHistorico = { nombre: string; sha256: string; filas: FilaExcel[] };

export type OpcionesImportacion = {
  mapeo?: Partial<Mapeo>;
  /** Caja del lote. Sin ella, la caja principal (la primera activa). */
  cajaId?: number;
  /** Quien importa vio los redondeos de la simulación y los acepta */
  confirmarRedondeos?: boolean;
  /** Quien importa vio cómo se valoró cada canje y lo acepta */
  confirmarCanjes?: boolean;
};

type TotalMoneda = {
  monedaCodigo: string;
  compras: number;
  divisaComprada: bigint;
  basePagada: bigint;
  ventas: number;
  divisaVendida: bigint;
  baseCobrada: bigint;
};

function cajaDelLote(datos: Datos, cajaId: number | undefined) {
  const fila =
    cajaId === undefined
      ? datos.select().from(caja).where(eq(caja.activa, true)).orderBy(asc(caja.id)).get()
      : datos.select().from(caja).where(eq(caja.id, cajaId)).get();
  exigir(fila, "CAJA_NO_EXISTE", cajaId === undefined ? "No hay ninguna caja activa" : `La caja ${cajaId} no existe`);
  exigir(fila.activa, "CAJA_INACTIVA", `La caja ${fila.nombre} no está activa`);
  return fila;
}

function mapeoCompleto(parcial: Partial<Mapeo> | undefined): Mapeo {
  const mapeo = { ...MAPEO_POR_DEFECTO, ...parcial };
  const columnas = [mapeo.id, mapeo.montoEntra, mapeo.monedaEntra, mapeo.tasa, mapeo.montoSale, mapeo.monedaSale];
  exigir(new Set(columnas).size === columnas.length, "MAPEO_INVALIDO", "Dos datos no pueden leerse de la misma columna");
  return mapeo;
}

/**
 * Lee el archivo y aplica las reglas que necesitan la base: el archivo ya
 * importado, ids que ya entraron ese mes en otro lote y fechas futuras.
 */
function analizar(datos: Datos, ctx: Contexto, archivo: ArchivoHistorico, opciones: OpcionesImportacion) {
  const { zonaHoraria } = leerParametros(datos);
  const base = monedaBase(datos);
  const divisas = new Map(
    datos
      .select({ codigo: moneda.codigo, decimales: moneda.decimales })
      .from(casaMoneda)
      .innerJoin(moneda, eq(moneda.codigo, casaMoneda.monedaCodigo))
      .where(eq(casaMoneda.activa, true))
      .all()
      .map((m) => [m.codigo, m.decimales]),
  );
  const mapeo = mapeoCompleto(opciones.mapeo);
  const laCaja = cajaDelLote(datos, opciones.cajaId);
  const lectura: Lectura = leerHistorico(archivo.filas, mapeo, { base, divisas });

  const yaImportado =
    datos
      .select({ id: loteMigracion.id, archivoOrigen: loteMigracion.archivoOrigen, importadoEn: loteMigracion.importadoEn })
      .from(loteMigracion)
      .where(eq(loteMigracion.archivoSha256, archivo.sha256))
      .get() ?? null;

  // Ids que ya entraron en otro lote, del mismo mes (el id se repite entre
  // meses), como operación o como canje (su id vive en canje_historico)
  const previas = new Map<string, { loteId: number; mes: string }[]>();
  const anotar = (f: { idOrigen: string | null; loteId: number | null; realizadaEn: Date }) => {
    if (f.idOrigen === null || f.loteId === null) return;
    const lista = previas.get(f.idOrigen) ?? [];
    lista.push({ loteId: f.loteId, mes: fechaLocal(f.realizadaEn, zonaHoraria).slice(0, 7) });
    previas.set(f.idOrigen, lista);
  };
  const ids = [...new Set([...lectura.operaciones, ...lectura.canjes].map((o) => o.idOrigen))];
  for (let i = 0; i < ids.length; i += 500) {
    const tramo = ids.slice(i, i + 500);
    datos
      .select({ idOrigen: operacion.idOrigen, loteId: operacion.loteMigracionId, realizadaEn: operacion.realizadaEn })
      .from(operacion)
      .where(and(eq(operacion.origen, "MIGRACION"), inArray(operacion.idOrigen, tramo)))
      .all()
      .forEach(anotar);
    datos
      .select({ idOrigen: canjeHistorico.idOrigen, loteId: canjeHistorico.loteMigracionId, realizadaEn: operacion.realizadaEn })
      .from(canjeHistorico)
      .innerJoin(operacion, eq(operacion.id, canjeHistorico.operacionCompraId))
      .where(inArray(canjeHistorico.idOrigen, tramo))
      .all()
      .forEach(anotar);
  }

  const hoy = fechaLocal(ctx.ahora(), zonaHoraria);
  const rechazos: Rechazo[] = [...lectura.rechazos];
  /** Lo que se puede importar; lo ya importado ese mes o con fecha futura, a rechazos */
  const vigentes = <T extends { fila: number; fecha: string; idOrigen: string; datos: Record<string, string | null> }>(lista: T[]): T[] =>
    lista.filter((op) => {
      const previa = previas.get(op.idOrigen)?.find((p) => p.mes === op.fecha.slice(0, 7));
      if (previa) {
        rechazos.push({ fila: op.fila, causa: `La operación ${op.idOrigen} de ${op.fecha.slice(0, 7)} ya se importó en el lote ${previa.loteId}`, datos: op.datos });
        return false;
      }
      if (op.fecha > hoy) {
        rechazos.push({ fila: op.fila, causa: `La fecha ${op.fecha} es futura`, datos: op.datos });
        return false;
      }
      return true;
    });
  const operaciones: OperacionLeida[] = vigentes(lectura.operaciones);
  const canjes: CanjeValorado[] = vigentes(lectura.canjes);
  rechazos.sort((a, b) => a.fila - b.fila);

  const totales = new Map<string, TotalMoneda>();
  for (const op of operaciones) {
    const t = totales.get(op.monedaCodigo) ?? {
      monedaCodigo: op.monedaCodigo,
      compras: 0,
      divisaComprada: 0n,
      basePagada: 0n,
      ventas: 0,
      divisaVendida: 0n,
      baseCobrada: 0n,
    };
    if (op.tipo === "COMPRA") {
      t.compras += 1;
      t.divisaComprada += op.montoDivisa;
      t.basePagada += op.montoBase;
    } else {
      t.ventas += 1;
      t.divisaVendida += op.montoDivisa;
      t.baseCobrada += op.montoBase;
    }
    totales.set(op.monedaCodigo, t);
  }

  return {
    archivo: archivo.nombre,
    caja: { id: laCaja.id, nombre: laCaja.nombre },
    mapeo,
    yaImportado,
    dias: lectura.dias,
    avisos: lectura.avisos,
    operaciones,
    porConfirmar: operaciones.filter((o) => o.calce !== "EXACTO"),
    canjes,
    rechazos,
    totales: [...totales.values()].sort((a, b) => a.monedaCodigo.localeCompare(b.monedaCodigo)),
    zonaHoraria,
    base: base.codigo,
  };
}

function resumenDe(a: ReturnType<typeof analizar>) {
  return {
    archivo: a.archivo,
    caja: a.caja,
    mapeo: a.mapeo,
    yaImportado: a.yaImportado,
    dias: a.dias,
    avisos: a.avisos,
    filasLeidas: a.operaciones.length + a.canjes.length + a.rechazos.length,
    operaciones: a.operaciones.map(({ datos: _datos, totalEscrito: _escrito, totalExacto: _exacto, ...o }) => o),
    porConfirmar: a.porConfirmar.map((o) => ({
      fila: o.fila,
      idOrigen: o.idOrigen,
      fecha: o.fecha,
      monedaCodigo: o.monedaCodigo,
      calce: o.calce,
      tipo: o.tipo,
      montoBase: o.montoBase,
      montoDivisa: o.montoDivisa,
      monedaTotal: o.monedaTotal,
      decimalesTotal: o.decimalesTotal,
      montoCalculado: o.montoCalculado,
      totalExacto: o.totalExacto,
      totalEscrito: o.totalEscrito,
    })),
    canjes: a.canjes.map(({ datos: _datos, ...c }) => c),
    rechazos: a.rechazos,
    totales: a.totales,
  };
}

/** Qué pasaría al importar el archivo, sin guardar nada (solo el administrador). */
export function simularImportacion(ctx: Contexto, actor: Actor, archivo: ArchivoHistorico, opciones: OpcionesImportacion = {}) {
  exigirRol(actor, ["ADMIN"], "Importar el histórico");
  return resumenDe(analizar(ctx.db, ctx, archivo, opciones));
}

/**
 * Importa el archivo en un solo paso: entra todo lo válido y cada fila con
 * problemas queda como rechazo con su causa, para corregirla y volver a
 * subir el archivo (lo ya importado ese mes se rechaza como repetido).
 */
export function importarHistorico(ctx: Contexto, actor: Actor, archivo: ArchivoHistorico, opciones: OpcionesImportacion = {}) {
  exigirRol(actor, ["ADMIN"], "Importar el histórico");
  return enTransaccion(ctx, (tx) => {
    const a = analizar(tx, ctx, archivo, opciones);
    exigir(
      a.yaImportado === null,
      "ARCHIVO_YA_IMPORTADO",
      `Este archivo ya se importó en el lote ${a.yaImportado?.id} (${a.yaImportado?.archivoOrigen})`,
    );
    exigir(a.operaciones.length + a.canjes.length > 0, "SIN_OPERACIONES", "El archivo no tiene ninguna operación válida para importar");
    exigir(
      a.porConfirmar.length === 0 || opciones.confirmarRedondeos === true,
      "REDONDEOS_SIN_CONFIRMAR",
      `Hay ${a.porConfirmar.length} operaciones cuyo total no calza con monto × tasa: revíselas y confirme los redondeos`,
    );
    exigir(
      a.canjes.length === 0 || opciones.confirmarCanjes === true,
      "CANJES_SIN_CONFIRMAR",
      `Hay ${a.canjes.length} canjes entre divisas valorados con precios estimados: revíselos y confirme`,
    );

    const ahora = ctx.ahora();
    const lote = tx
      .insert(loteMigracion)
      .values({
        archivoOrigen: archivo.nombre,
        archivoSha256: archivo.sha256,
        cajaId: a.caja.id,
        filasLeidas: a.operaciones.length + a.canjes.length + a.rechazos.length,
        filasImportadas: a.operaciones.length + a.canjes.length,
        filasRechazadas: a.rechazos.length,
        importadoPor: actor.id,
        importadoEn: ahora,
        observaciones: a.avisos.length > 0 ? a.avisos.join(". ") : null,
      })
      .returning()
      .get();

    const inicioDe = new Map<string, Date>();
    const alInicioDe = (fecha: string) => {
      const inicio = inicioDe.get(fecha) ?? inicioDelDia(fecha, a.zonaHoraria);
      inicioDe.set(fecha, inicio);
      return inicio;
    };
    /** Una operación importada: CONFIRMADA, sin turno y sin mover la caja. */
    const insertar = (p: {
      tipo: "COMPRA" | "VENTA";
      monedaCodigo: string;
      montoDivisa: bigint;
      tasaE6: bigint;
      montoBase: bigint;
      fecha: string;
      idOrigen: string | null;
    }) =>
      tx
        .insert(operacion)
        .values({
          cajaId: a.caja.id,
          usuarioId: actor.id,
          tipo: p.tipo,
          monedaCodigo: p.monedaCodigo,
          montoDivisa: p.montoDivisa,
          medioPago: "EFECTIVO",
          tasaAplicadaE6: p.tasaE6,
          montoBase: p.montoBase,
          // En USD, el monto es su propio equivalente; en otras divisas no hay referencia histórica
          equivalenteUsd: p.monedaCodigo === "USD" ? p.montoDivisa : null,
          estado: "CONFIRMADA",
          confirmadaPor: actor.id,
          confirmadaEn: ahora,
          origen: "MIGRACION",
          loteMigracionId: lote.id,
          realizadaEn: alInicioDe(p.fecha),
          registradaEn: ahora,
          idOrigen: p.idOrigen,
        })
        .returning()
        .get();
    /** La nota REDONDEO, si el total no calzó exacto. */
    const anotar = (operacionId: number, x: OperacionLeida | CanjeValorado) =>
      x.calce === "EXACTO"
        ? null
        : tx
            .insert(notaOperacion)
            .values({
              operacionId,
              tipo: "REDONDEO",
              calce: x.calce,
              montoCalculado: x.montoCalculado,
              texto: textoDeNota(x, a.base),
              usuarioId: actor.id,
              creadaEn: ahora,
            })
            .returning()
            .get();

    for (const op of a.operaciones) {
      const nueva = insertar(op);
      const nota = anotar(nueva.id, op);
      auditar(tx, ctx, { tabla: "operacion", registroId: nueva.id, accion: "IMPORTAR", usuarioId: actor.id, despues: { operacion: nueva, nota } });
    }

    // Cada canje: compra de lo que entra y venta de lo que sale, por los mismos pesos
    for (const c of a.canjes) {
      const compra = insertar({
        tipo: "COMPRA",
        monedaCodigo: c.monedaEntra,
        montoDivisa: c.montoEntra,
        tasaE6: c.precioCompraE6,
        montoBase: c.montoBase,
        fecha: c.fecha,
        idOrigen: null,
      });
      const venta = insertar({
        tipo: "VENTA",
        monedaCodigo: c.monedaSale,
        montoDivisa: c.montoSale,
        tasaE6: c.precioVentaE6,
        montoBase: c.montoBase,
        fecha: c.fecha,
        idOrigen: null,
      });
      // El total del canje es lo que sale: su nota va en la venta
      const nota = anotar(venta.id, c);
      const canje = tx
        .insert(canjeHistorico)
        .values({
          loteMigracionId: lote.id,
          fila: c.fila,
          idOrigen: c.idOrigen,
          monedaEntra: c.monedaEntra,
          montoEntra: c.montoEntra,
          tasaE6: c.tasaE6,
          monedaSale: c.monedaSale,
          montoSale: c.montoSale,
          montoBase: c.montoBase,
          fuente: c.fuente,
          operacionCompraId: compra.id,
          operacionVentaId: venta.id,
        })
        .returning()
        .get();
      auditar(tx, ctx, { tabla: "operacion", registroId: compra.id, accion: "IMPORTAR", usuarioId: actor.id, despues: { operacion: compra, canjeId: canje.id } });
      auditar(tx, ctx, { tabla: "operacion", registroId: venta.id, accion: "IMPORTAR", usuarioId: actor.id, despues: { operacion: venta, nota, canjeId: canje.id } });
      auditar(tx, ctx, { tabla: "canje_historico", registroId: canje.id, accion: "IMPORTAR", usuarioId: actor.id, despues: canje });
    }

    for (const r of a.rechazos) {
      tx.insert(loteMigracionRechazo).values({ loteMigracionId: lote.id, fila: r.fila, causa: r.causa, datos: r.datos }).run();
    }
    auditar(tx, ctx, {
      tabla: "lote_migracion",
      registroId: lote.id,
      accion: "IMPORTAR",
      usuarioId: actor.id,
      despues: { lote, redondeosConfirmados: a.porConfirmar.length, canjesConfirmados: a.canjes.length },
    });

    return { lote, ...resumenDe(a) };
  });
}

/** Lotes importados, del más reciente al más antiguo. */
export function listarLotes(ctx: Contexto, actor: Actor) {
  exigirRol(actor, ["ADMIN"], "Ver los lotes del histórico");
  return ctx.db.select().from(loteMigracion).orderBy(desc(loteMigracion.id)).all();
}

export function rechazosDeLote(ctx: Contexto, actor: Actor, loteId: number) {
  exigirRol(actor, ["ADMIN"], "Ver los lotes del histórico");
  const datos = ctx.db;
  const lote = datos.select().from(loteMigracion).where(eq(loteMigracion.id, loteId)).get();
  exigir(lote, "LOTE_NO_EXISTE", `El lote ${loteId} no existe`);
  return {
    lote,
    rechazos: datos.select().from(loteMigracionRechazo).where(eq(loteMigracionRechazo.loteMigracionId, loteId)).orderBy(asc(loteMigracionRechazo.fila)).all(),
  };
}

// ---------------------------------------------------------------------------
// Seguimiento: notas de una operación

export function notasDe(datos: Datos, operacionId: number) {
  return datos.select().from(notaOperacion).where(eq(notaOperacion.operacionId, operacionId)).orderBy(asc(notaOperacion.id)).all();
}

/**
 * Operaciones con una nota de redondeo y sin ningún comentario: las que
 * falta aclarar. Con su nota de redondeo.
 */
export function operacionesPorRevisar(
  ctx: Contexto,
  actor: Actor,
): (Operacion & { nota: string; calce: string | null; montoCalculado: bigint | null })[] {
  exigirRol(actor, ["SUPERVISOR", "ADMIN"], "Ver las operaciones por revisar");
  const datos = ctx.db;
  const comentadas = datos.select({ id: notaOperacion.operacionId }).from(notaOperacion).where(eq(notaOperacion.tipo, "COMENTARIO"));
  return datos
    .select({ operacion, nota: notaOperacion.texto, calce: notaOperacion.calce, montoCalculado: notaOperacion.montoCalculado })
    .from(notaOperacion)
    .innerJoin(operacion, eq(operacion.id, notaOperacion.operacionId))
    .where(and(eq(notaOperacion.tipo, "REDONDEO"), notInArray(notaOperacion.operacionId, comentadas)))
    .orderBy(asc(operacion.realizadaEn), asc(operacion.id))
    .all()
    .map(({ operacion: op, ...nota }) => ({ ...op, ...nota }));
}

/** Agrega un comentario de seguimiento a una operación (supervisor o admin). */
export function comentarOperacion(ctx: Contexto, actor: Actor, operacionId: number, texto: string) {
  exigirRol(actor, ["SUPERVISOR", "ADMIN"], "Comentar una operación");
  const limpio = limpiar(texto);
  exigir(limpio, "FALTA_COMENTARIO", "Escriba el comentario");
  return enTransaccion(ctx, (tx) => {
    const op = tx.select({ id: operacion.id }).from(operacion).where(eq(operacion.id, operacionId)).get();
    exigir(op, "OPERACION_NO_EXISTE", `La operación ${operacionId} no existe`);
    const nota = tx
      .insert(notaOperacion)
      .values({ operacionId, tipo: "COMENTARIO", texto: limpio, usuarioId: actor.id, creadaEn: ctx.ahora() })
      .returning()
      .get();
    auditar(tx, ctx, { tabla: "nota_operacion", registroId: nota.id, accion: "CREAR", usuarioId: actor.id, despues: nota });
    return nota;
  });
}

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditoria, canjeHistorico, loteMigracionRechazo, notaOperacion, operacion } from "../../src/db/esquema.ts";
import type { Celda, FilaExcel } from "../../src/dominio/historico.ts";
import {
  comentarOperacion,
  importarHistorico,
  notasDe,
  operacionesPorRevisar,
  rechazosDeLote,
  simularImportacion,
  type ArchivoHistorico,
} from "../../src/servicios/historico.ts";
import { ADMIN, CAJERO, codigoDeError, escenario, saldoDe, SUPERVISOR } from "./escenario.ts";

function archivo(nombre: string, ...filas: Celda[][]): ArchivoHistorico {
  const filasExcel: FilaExcel[] = filas.map((celdas, i) => ({
    numero: i + 1,
    celdas: Object.fromEntries(celdas.map((c, j) => [String.fromCharCode(65 + j), c])),
  }));
  // La huella solo tiene que distinguir archivos en estos tests
  const sha256 = Buffer.from(nombre.padEnd(32, "_")).toString("hex").slice(0, 64);
  return { nombre, sha256, filas: filasExcel };
}

const MARZO = archivo(
  "marzo-2025.xlsx",
  ["01-03-2025"],
  [1, 50, "USD", 950, 47500, "CLP"], // compra exacta
  [2, 50000, "CLP", "0,001", 50, "USD"], // venta exacta: $50.000 × 0,001 = US$ 50
  ["03-03-2025"],
  [3, "1,32", "USD", 950, 1250, "CLP"], // 1.254 → 1.250: redondeo legal
  [4, 10, "GBP", 1200, 12000, "CLP"], // divisa no habilitada
  ["04-03-2025"],
);

describe("RF-13: importar el histórico", () => {
  it("la simulación no guarda nada y muestra qué entraría", () => {
    const { ctx, db } = escenario();
    const simulacion = simularImportacion(ctx, ADMIN, MARZO);
    expect(simulacion).toMatchObject({
      caja: { id: 1 },
      filasLeidas: 4,
      dias: ["2025-03-01", "2025-03-03", "2025-03-04"],
      yaImportado: null,
    });
    expect(simulacion.operaciones).toHaveLength(3);
    expect(simulacion.porConfirmar).toEqual([expect.objectContaining({ idOrigen: "3", calce: "REDONDEO_LEGAL", montoCalculado: 1_254n })]);
    expect(simulacion.rechazos).toEqual([expect.objectContaining({ fila: 6, causa: expect.stringContaining("GBP") })]);
    expect(simulacion.totales).toEqual([
      { monedaCodigo: "USD", compras: 2, divisaComprada: 5_132n, basePagada: 48_750n, ventas: 1, divisaVendida: 5_000n, baseCobrada: 50_000n },
    ]);
    expect(db.select().from(operacion).where(eq(operacion.origen, "MIGRACION")).all()).toEqual([]);
  });

  it("solo el administrador importa", () => {
    const { ctx } = escenario();
    expect(codigoDeError(() => simularImportacion(ctx, SUPERVISOR, MARZO))).toBe("SIN_PERMISO");
    expect(codigoDeError(() => importarHistorico(ctx, CAJERO, MARZO, { confirmarRedondeos: true }))).toBe("SIN_PERMISO");
  });

  it("sin confirmar los redondeos no importa", () => {
    const { ctx } = escenario();
    expect(codigoDeError(() => importarHistorico(ctx, ADMIN, MARZO))).toBe("REDONDEOS_SIN_CONFIRMAR");
  });

  it("importa confirmadas, en la caja principal, al inicio de su día y sin mover la caja", () => {
    const { ctx, db } = escenario();
    const saldoAntes = saldoDe(ctx, 1, "USD");
    const { lote } = importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });

    expect(lote).toMatchObject({ cajaId: 1, filasLeidas: 4, filasImportadas: 3, filasRechazadas: 1, archivoOrigen: "marzo-2025.xlsx" });
    const ops = db.select().from(operacion).where(eq(operacion.loteMigracionId, lote.id)).all();
    expect(ops.map((o) => [o.idOrigen, o.tipo, o.estado, o.montoBase])).toEqual([
      ["1", "COMPRA", "CONFIRMADA", 47_500n],
      ["2", "VENTA", "CONFIRMADA", 50_000n],
      ["3", "COMPRA", "CONFIRMADA", 1_250n],
    ]);
    // 1 de marzo, 00:00 en Coyhaique (UTC-3)
    expect(ops[0]?.realizadaEn.toISOString()).toBe("2025-03-01T03:00:00.000Z");
    expect(ops[0]).toMatchObject({ cajaId: 1, turnoId: null, origen: "MIGRACION", equivalenteUsd: 5_000n, margenBruto: null });
    expect(saldoDe(ctx, 1, "USD")).toBe(saldoAntes);
  });

  it("deja los rechazos con su causa y la fila original", () => {
    const { ctx } = escenario();
    const { lote } = importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    expect(rechazosDeLote(ctx, ADMIN, lote.id).rechazos).toEqual([
      expect.objectContaining({ fila: 6, causa: "La divisa GBP no está habilitada en la casa", datos: expect.objectContaining({ monedaEntra: "GBP" }) }),
    ]);
  });

  it("audita el lote y cada operación", () => {
    const { ctx, db } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    const registros = db.select().from(auditoria).where(eq(auditoria.accion, "IMPORTAR")).all();
    expect(registros.map((r) => r.tabla).sort()).toEqual(["lote_migracion", "operacion", "operacion", "operacion"]);
    expect(registros.every((r) => r.usuarioId === ADMIN.id)).toBe(true);
  });

  it("el mismo archivo no se importa dos veces", () => {
    const { ctx } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    expect(simularImportacion(ctx, ADMIN, MARZO).yaImportado).toMatchObject({ archivoOrigen: "marzo-2025.xlsx" });
    expect(codigoDeError(() => importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true }))).toBe("ARCHIVO_YA_IMPORTADO");
  });

  it("al resubir el mes corregido, lo ya importado se rechaza como repetido y entra lo corregido", () => {
    const { ctx } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    const corregido = archivo("marzo-2025-corregido.xlsx", ["01-03-2025"], [1, 50, "USD", 950, 47500, "CLP"], ["03-03-2025"], [4, 10, "EUR", 1000, 10000, "CLP"]);
    const { lote, rechazos } = importarHistorico(ctx, ADMIN, corregido);
    expect(lote.filasImportadas).toBe(1);
    expect(rechazos).toEqual([expect.objectContaining({ fila: 2, causa: expect.stringContaining("ya se importó en el lote 1") })]);
  });

  it("el mismo id en otro mes no es repetido", () => {
    const { ctx } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    const abril = archivo("abril-2025.xlsx", ["01-04-2025"], [1, 50, "USD", 950, 47500, "CLP"]);
    expect(importarHistorico(ctx, ADMIN, abril).lote.filasImportadas).toBe(1);
  });

  it("rechaza operaciones con fecha futura", () => {
    const { ctx } = escenario();
    const futuro = archivo("futuro.xlsx", ["01-01-2099"], [1, 50, "USD", 950, 47500, "CLP"]);
    expect(simularImportacion(ctx, ADMIN, futuro).rechazos).toEqual([expect.objectContaining({ causa: "La fecha 2099-01-01 es futura" })]);
    expect(codigoDeError(() => importarHistorico(ctx, ADMIN, futuro))).toBe("SIN_OPERACIONES");
  });

  it("se puede elegir otra caja y otro mapeo de columnas", () => {
    const { ctx } = escenario();
    const otro = archivo("otro.xlsx", ["01-03-2025"], ["USD", 50, 950, "CLP", 47500, 9]);
    const { lote } = importarHistorico(ctx, ADMIN, otro, {
      cajaId: 2,
      mapeo: { monedaEntra: "A", montoEntra: "B", tasa: "C", monedaSale: "D", montoSale: "E", id: "F" },
    });
    expect(lote).toMatchObject({ cajaId: 2, filasImportadas: 1 });
    expect(codigoDeError(() => simularImportacion(ctx, ADMIN, otro, { mapeo: { id: "B" } }))).toBe("MAPEO_INVALIDO");
  });

  it("no deja nada a medias si algo falla", () => {
    const { ctx, db } = escenario();
    expect(codigoDeError(() => importarHistorico(ctx, ADMIN, MARZO, { cajaId: 99, confirmarRedondeos: true }))).toBe("CAJA_NO_EXISTE");
    expect(db.select().from(loteMigracionRechazo).all()).toEqual([]);
  });
});

describe("RF-13: seguimiento de los redondeos", () => {
  it("cada redondeo deja una nota y queda por revisar hasta que alguien lo comenta", () => {
    const { ctx, db } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });

    const pendientes = operacionesPorRevisar(ctx, ADMIN);
    expect(pendientes).toEqual([expect.objectContaining({ idOrigen: "3", calce: "REDONDEO_LEGAL", montoCalculado: 1_254n })]);
    expect(pendientes[0]?.nota).toBe(
      "Redondeo del efectivo (Ley 20.956). Monto × tasa da $1.254; el Excel dice $1.250; se registró $1.250.",
    );

    const id = pendientes[0]!.id;
    comentarOperacion(ctx, SUPERVISOR, id, "  Correcto: se cobró redondeado  ");
    expect(operacionesPorRevisar(ctx, ADMIN)).toEqual([]);
    expect(notasDe(db, id).map((n) => [n.tipo, n.texto])).toEqual([
      ["REDONDEO", pendientes[0]!.nota],
      ["COMENTARIO", "Correcto: se cobró redondeado"],
    ]);
  });

  it("solo supervisor o admin comentan, y el comentario no va vacío", () => {
    const { ctx, db } = escenario();
    importarHistorico(ctx, ADMIN, MARZO, { confirmarRedondeos: true });
    const id = operacionesPorRevisar(ctx, ADMIN)[0]!.id;
    expect(codigoDeError(() => comentarOperacion(ctx, CAJERO, id, "x"))).toBe("SIN_PERMISO");
    expect(codigoDeError(() => comentarOperacion(ctx, ADMIN, id, "   "))).toBe("FALTA_COMENTARIO");
    expect(codigoDeError(() => comentarOperacion(ctx, ADMIN, 9999, "x"))).toBe("OPERACION_NO_EXISTE");
  });
});

describe("RF-13: canjes entre divisas", () => {
  // US$ 100 comprados a $950 el 01-03; el 02-03, un canje de US$ 100 a € 92 y otro con fracción de centavo
  const CANJES = archivo(
    "canjes-marzo-2025.xlsx",
    ["FECHA: 01/03/2025"],
    [1, 100, "DOLAR", 950, null, "CLP"],
    ["FECHA: 02/03/2025"],
    [2, 100, "DOLAR", "0,92", null, "EURO"],
    [3, 10, "DOLAR", "1,0845", null, "EURO"],
  );

  it("la simulación muestra cada canje con P y de dónde salió", () => {
    const { ctx } = escenario();
    const { canjes, filasLeidas } = simularImportacion(ctx, ADMIN, CANJES);
    expect(filasLeidas).toBe(3);
    expect(canjes).toEqual([
      expect.objectContaining({ idOrigen: "2", montoBase: 95_000n, fuente: "compras de USD del 01-03-2025 (el día más cercano)", calce: "EXACTO" }),
      expect.objectContaining({ idOrigen: "3", montoBase: 9_500n, montoSale: 1_084n, calce: "REDONDEO_PESO" }),
    ]);
  });

  it("sin confirmar los canjes no importa", () => {
    const { ctx } = escenario();
    expect(codigoDeError(() => importarHistorico(ctx, ADMIN, CANJES))).toBe("CANJES_SIN_CONFIRMAR");
  });

  it("cada canje entra como compra + venta por los mismos pesos, enlazadas, con la nota en la venta", () => {
    const { ctx, db } = escenario();
    const saldoAntes = saldoDe(ctx, 1, "EUR");
    const { lote } = importarHistorico(ctx, ADMIN, CANJES, { confirmarCanjes: true });
    expect(lote).toMatchObject({ filasLeidas: 3, filasImportadas: 3, filasRechazadas: 0 });

    const [canje] = db.select().from(canjeHistorico).where(eq(canjeHistorico.idOrigen, "2")).all();
    expect(canje).toMatchObject({ loteMigracionId: lote.id, fila: 4, monedaEntra: "USD", montoEntra: 10_000n, tasaE6: 920_000n, monedaSale: "EUR", montoSale: 9_200n, montoBase: 95_000n });
    const compra = db.select().from(operacion).where(eq(operacion.id, canje!.operacionCompraId)).get();
    const venta = db.select().from(operacion).where(eq(operacion.id, canje!.operacionVentaId)).get();
    expect(compra).toMatchObject({ tipo: "COMPRA", monedaCodigo: "USD", montoDivisa: 10_000n, montoBase: 95_000n, tasaAplicadaE6: 950_000_000n, idOrigen: null, origen: "MIGRACION" });
    expect(venta).toMatchObject({ tipo: "VENTA", monedaCodigo: "EUR", montoDivisa: 9_200n, montoBase: 95_000n, tasaAplicadaE6: 1_032_608_696n, idOrigen: null });
    expect(venta?.realizadaEn.toISOString()).toBe("2025-03-02T03:00:00.000Z");
    expect(saldoDe(ctx, 1, "EUR")).toBe(saldoAntes);

    const otro = db.select().from(canjeHistorico).where(eq(canjeHistorico.idOrigen, "3")).get();
    const notas = db.select().from(notaOperacion).where(eq(notaOperacion.operacionId, otro!.operacionVentaId)).all();
    expect(notas).toEqual([expect.objectContaining({ tipo: "REDONDEO", calce: "REDONDEO_PESO", montoCalculado: 1_085n })]);
    expect(notas[0]?.texto).toBe("Canje USD → EUR. Redondeo a la unidad. El Excel no trae el total; monto × tasa da 10,845 EUR; se registró 10,84 EUR.");
  });

  it("audita las dos partes y el canje", () => {
    const { ctx, db } = escenario();
    importarHistorico(ctx, ADMIN, CANJES, { confirmarCanjes: true });
    const tablas = db.select().from(auditoria).where(eq(auditoria.accion, "IMPORTAR")).all().map((r) => r.tabla);
    expect(tablas.filter((t) => t === "canje_historico")).toHaveLength(2);
    expect(tablas.filter((t) => t === "operacion")).toHaveLength(5);
  });

  it("al resubir el mes, un canje ya importado se rechaza como repetido", () => {
    const { ctx } = escenario();
    importarHistorico(ctx, ADMIN, CANJES, { confirmarCanjes: true });
    const corregido = archivo("canjes-marzo-2025-v2.xlsx", ["01-03-2025"], [1, 100, "DOLAR", 950, null, "CLP"], ["02-03-2025"], [2, 100, "DOLAR", "0,92", null, "EURO"]);
    const { rechazos, canjes } = simularImportacion(ctx, ADMIN, corregido);
    expect(canjes).toEqual([]);
    expect(rechazos.map((r) => r.causa)).toEqual([
      "La operación 1 de 2025-03 ya se importó en el lote 1",
      "La operación 2 de 2025-03 ya se importó en el lote 1",
    ]);
  });
});

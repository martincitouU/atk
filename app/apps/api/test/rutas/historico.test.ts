import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { apiDePrueba } from "./api.ts";

async function excelBase64(...filas: unknown[][]): Promise<string> {
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet("Marzo");
  for (const fila of filas) hoja.addRow(fila);
  return Buffer.from(await libro.xlsx.writeBuffer()).toString("base64");
}

const MARZO = () =>
  excelBase64(
    [new Date(Date.UTC(2025, 2, 1))],
    [1, 50, "USD", 950, 47500, "CLP"],
    [2, "1,32", "USD", 950, 1250, "CLP"], // 1.254 → 1.250
    [3, 10, "GBP", 1200, 12000, "CLP"],
  );

describe("RF-13: histórico por HTTP", () => {
  it("simula, importa con los redondeos confirmados y deja la operación por revisar", async () => {
    const { pedir } = apiDePrueba();
    const cuerpo = { nombre: "marzo.xlsx", contenido: await MARZO() };

    const simulacion = await pedir("ADMIN", "POST", "/api/historico/simular", cuerpo);
    expect(simulacion.statusCode).toBe(200);
    expect(simulacion.json()).toMatchObject({
      filasLeidas: 3,
      caja: { id: 1 },
      porConfirmar: [{ idOrigen: "2", calce: "REDONDEO_LEGAL", montoBase: "1250", montoCalculado: "1254" }],
      rechazos: [{ fila: 4 }],
    });

    const sinConfirmar = await pedir("ADMIN", "POST", "/api/historico", cuerpo);
    expect(sinConfirmar.statusCode).toBe(409);
    expect(sinConfirmar.json().error.codigo).toBe("REDONDEOS_SIN_CONFIRMAR");

    const importado = await pedir("ADMIN", "POST", "/api/historico", { ...cuerpo, confirmarRedondeos: true });
    expect(importado.statusCode).toBe(201);
    const { lote } = importado.json();
    expect(lote).toMatchObject({ filasImportadas: 2, filasRechazadas: 1 });

    expect((await pedir("ADMIN", "GET", "/api/historico/lotes")).json()).toEqual([expect.objectContaining({ id: lote.id })]);
    expect((await pedir("ADMIN", "GET", `/api/historico/lotes/${lote.id}`)).json().rechazos).toEqual([
      expect.objectContaining({ fila: 4, causa: "La divisa GBP no está habilitada en la casa" }),
    ]);

    const [pendiente] = (await pedir("SUPERVISOR", "GET", "/api/operaciones/por-revisar")).json();
    expect(pendiente).toMatchObject({ idOrigen: "2", calce: "REDONDEO_LEGAL" });

    const comentario = await pedir("SUPERVISOR", "POST", `/api/operaciones/${pendiente.id}/notas`, { texto: "Cobrado redondeado" });
    expect(comentario.statusCode).toBe(201);
    expect((await pedir("CAJERO", "GET", `/api/operaciones/${pendiente.id}/notas`)).json().map((n: { tipo: string }) => n.tipo)).toEqual([
      "REDONDEO",
      "COMENTARIO",
    ]);
    expect((await pedir("SUPERVISOR", "GET", "/api/operaciones/por-revisar")).json()).toEqual([]);
  });

  it("solo el administrador importa o ve los lotes", async () => {
    const { pedir } = apiDePrueba();
    const cuerpo = { nombre: "marzo.xlsx", contenido: await MARZO() };
    expect((await pedir("SUPERVISOR", "POST", "/api/historico/simular", cuerpo)).statusCode).toBe(403);
    expect((await pedir("CAJERO", "GET", "/api/historico/lotes")).statusCode).toBe(403);
    expect((await pedir("CAJERO", "GET", "/api/operaciones/por-revisar")).statusCode).toBe(403);
  });

  it("un archivo que no es Excel o no viene en base64 da un error claro", async () => {
    const { pedir } = apiDePrueba();
    const noExcel = await pedir("ADMIN", "POST", "/api/historico/simular", { nombre: "x.csv", contenido: Buffer.from("1;2;3").toString("base64") });
    expect(noExcel.statusCode).toBe(409);
    expect(noExcel.json().error.codigo).toBe("ARCHIVO_INVALIDO");

    const noBase64 = await pedir("ADMIN", "POST", "/api/historico/simular", { nombre: "x.xlsx", contenido: "esto no es base64!" });
    expect(noBase64.statusCode).toBe(400);
  });

  it("el comentario no va vacío", async () => {
    const { pedir } = apiDePrueba();
    expect((await pedir("ADMIN", "POST", "/api/operaciones/1/notas", { texto: "  " })).statusCode).toBe(400);
  });
});

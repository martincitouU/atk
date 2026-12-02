import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { leerArchivoHistorico } from "../../src/historico/excel.ts";
import { ErrorNegocio } from "../../src/servicios/contexto.ts";

async function xlsx(llenar: (hoja: ExcelJS.Worksheet) => void): Promise<Uint8Array> {
  const libro = new ExcelJS.Workbook();
  llenar(libro.addWorksheet("Noviembre"));
  return new Uint8Array(await libro.xlsx.writeBuffer());
}

describe("RF-13: leer el .xlsx", () => {
  it("entrega cada casilla como número, texto o fecha, por letra de columna", async () => {
    const contenido = await xlsx((hoja) => {
      hoja.addRow([new Date(Date.UTC(2026, 10, 1))]);
      hoja.addRow([17, 50, "usd", 950, { formula: "B2*D2", result: 47500 }, "clp"]);
      hoja.addRow([]);
      hoja.addRow([18, { richText: [{ text: "47." }, { text: "500" }] }, "CLP", 950, 50, "USD"]);
    });
    const archivo = await leerArchivoHistorico("noviembre.xlsx", contenido);

    expect(archivo.nombre).toBe("noviembre.xlsx");
    expect(archivo.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(archivo.filas).toEqual([
      { numero: 1, celdas: { A: new Date(Date.UTC(2026, 10, 1)) } },
      { numero: 2, celdas: { A: 17, B: 50, C: "usd", D: 950, E: 47500, F: "clp" } },
      { numero: 4, celdas: { A: 18, B: "47.500", C: "CLP", D: 950, E: 50, F: "USD" } },
    ]);
  });

  it("la fila de fecha combinada (A a F) trae solo la primera casilla, y una fórmula sin resultado queda vacía", async () => {
    const contenido = await xlsx((hoja) => {
      hoja.addRow(["FECHA: 01/12/2026"]);
      hoja.mergeCells("A1:F1");
      hoja.addRow([1, 10, "EURO", 1100, { formula: "B2*D2" }, "CLP"]);
    });
    const { filas } = await leerArchivoHistorico("diciembre.xlsx", contenido);
    expect(filas).toEqual([
      { numero: 1, celdas: { A: "FECHA: 01/12/2026" } },
      { numero: 2, celdas: { A: 1, B: 10, C: "EURO", D: 1100, E: null, F: "CLP" } },
    ]);
  });

  it("la huella cambia si cambia el contenido", async () => {
    const a = await leerArchivoHistorico("a.xlsx", await xlsx((h) => h.addRow([1])));
    const b = await leerArchivoHistorico("a.xlsx", await xlsx((h) => h.addRow([2])));
    expect(a.sha256).not.toBe(b.sha256);
  });

  it("un archivo que no es Excel es un error para mostrar", async () => {
    const error = await leerArchivoHistorico("ventas.csv", new TextEncoder().encode("17;50;USD")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorNegocio);
    expect((error as ErrorNegocio).codigo).toBe("ARCHIVO_INVALIDO");
  });
});

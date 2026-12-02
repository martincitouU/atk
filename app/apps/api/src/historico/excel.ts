// Del archivo .xlsx a filas de casillas simples (dominio/historico.ts).
//
// exceljs entrega cada casilla en su forma: número, texto, fecha, texto
// con formato, fórmula (con su resultado), hipervínculo o error. Aquí todo
// queda como texto, número, fecha o vacío. Solo se lee la primera hoja.
// Una fórmula sin resultado guardado (archivo que nunca se abrió en Excel)
// queda vacía: el dominio calcula el total.

import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { ErrorNegocio } from "../servicios/contexto.ts";
import type { Celda, FilaExcel } from "../dominio/historico.ts";
import type { ArchivoHistorico } from "../servicios/historico.ts";

type ValorExcel = ExcelJS.CellValue;

function celdaDe(valor: ValorExcel): Celda {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "number" || typeof valor === "string") return valor;
  if (valor instanceof Date) return valor;
  if (typeof valor === "boolean") return valor ? "VERDADERO" : "FALSO";
  if ("richText" in valor) return valor.richText.map((t) => t.text).join("");
  // Fórmula: vale su último resultado calculado
  if ("formula" in valor || "sharedFormula" in valor) return celdaDe((valor as { result?: ValorExcel }).result ?? null);
  if ("hyperlink" in valor) return celdaDe(valor.text as ValorExcel);
  if ("error" in valor) return `#ERROR ${valor.error}`;
  return null;
}

/** Letra de una columna desde su número (1 → A, 27 → AA). */
function letra(columna: number): string {
  let texto = "";
  for (let n = columna; n > 0; n = Math.floor((n - 1) / 26)) texto = String.fromCharCode(65 + ((n - 1) % 26)) + texto;
  return texto;
}

/** Lee la primera hoja del .xlsx. Un archivo que no es Excel es un error del usuario. */
export async function leerArchivoHistorico(nombre: string, contenido: Uint8Array): Promise<ArchivoHistorico> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(contenido as unknown as ArrayBuffer);
  } catch {
    throw new ErrorNegocio("ARCHIVO_INVALIDO", `«${nombre}» no se pudo leer: debe ser un Excel .xlsx`);
  }
  const hoja = libro.worksheets[0];
  if (!hoja) throw new ErrorNegocio("ARCHIVO_INVALIDO", `«${nombre}» no tiene hojas`);

  const filas: FilaExcel[] = [];
  hoja.eachRow({ includeEmpty: false }, (fila, numero) => {
    const celdas: Record<string, Celda> = {};
    fila.eachCell({ includeEmpty: false }, (celda, columna) => {
      // En celdas combinadas (la fila «FECHA: ...» de A a F) el valor vive en
      // la primera; las otras lo repiten y harían parecer que hay montos
      if (celda.type === ExcelJS.ValueType.Merge) return;
      celdas[letra(columna)] = celdaDe(celda.value);
    });
    filas.push({ numero, celdas });
  });

  return { nombre, sha256: createHash("sha256").update(contenido).digest("hex"), filas };
}

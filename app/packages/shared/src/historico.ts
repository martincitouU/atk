// Importación del histórico desde Excel (RF-13) y seguimiento de operaciones.

import { z } from "zod";
import { id } from "./basicos.ts";

/** Hasta 7 MB de Excel: en base64 ocupa ~9,4 MB y Nginx acepta hasta 10 MB. */
export const MAXIMO_EXCEL_BYTES = 7 * 1024 * 1024;

const columna = z.string().regex(/^[A-Z]{1,2}$/, "Columna de Excel en mayúsculas, por ejemplo A");

/** En qué columna está cada dato; lo que no se indica queda como A–F. */
export const mapeoHistorico = z.strictObject({
  id: columna.optional(),
  montoEntra: columna.optional(),
  monedaEntra: columna.optional(),
  tasa: columna.optional(),
  montoSale: columna.optional(),
  monedaSale: columna.optional(),
  /** Las filas anteriores (títulos) se ignoran */
  filaInicial: z.number().int().positive().optional(),
});

export const entradaHistorico = z.strictObject({
  /** Nombre del archivo, para el lote */
  nombre: z.string().trim().min(1).max(200),
  /** El .xlsx en base64 (la API solo recibe JSON) */
  contenido: z
    .string()
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, "El archivo debe venir en base64")
    .max(Math.ceil(MAXIMO_EXCEL_BYTES / 3) * 4, "El archivo supera los 7 MB"),
  mapeo: mapeoHistorico.optional(),
  /** Sin ella, la caja principal (la primera activa) */
  cajaId: id.optional(),
  /** Quien importa vio los redondeos de la simulación y los acepta */
  confirmarRedondeos: z.boolean().optional(),
  /** Quien importa vio cómo se valoró cada canje entre divisas y lo acepta */
  confirmarCanjes: z.boolean().optional(),
});

export const entradaComentario = z.strictObject({
  texto: z.string().trim().min(1, "Escriba el comentario").max(1000),
});

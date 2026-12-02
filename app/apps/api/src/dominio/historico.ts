// Lectura del Excel mensual del histórico (RF-13), sin base de datos.
//
// Así lleva la casa su planilla (una por mes, ver registro de ejemplo):
//
//   REGISTRO DE OPERACIONES DE CAMBIO DE DIVISAS          ← título: se salta
//   FECHA: 01/12/2026                                     ← fila de fecha: abre el día
//   ID | Monto a cambiar | Moneda por recibir | ...       ← encabezado de cada día: se salta
//   1  | 10     | EURO | 1100    | =B*D | CLP             ← operación
//   3  | 150000 | CLP  | 0,00105 | =B*D | DOLAR
//   Total día: | 16 ops.                                  ← total del día: se salta
//   FECHA: 02/12/2026
//
// Las casillas de una operación son, desde el punto de vista de la casa:
// id · monto que entra · moneda que entra · tasa · monto que sale · moneda
// que sale, y siempre «sale = entra × tasa». Por eso la tasa cambia de
// sentido: pesos por unidad cuando entra divisa (10 EUR × 1.100 = $11.000) y
// divisa por peso cuando entran pesos ($150.000 × 0,00105 = US$ 157,50).
// Si entra divisa y salen pesos, la casa COMPRÓ; si entran pesos y sale
// divisa, VENDIÓ; si son dos divisas, es un CANJE (ver valorarCanjes). Las
// monedas pueden venir con nombre (DOLAR, EURO, REAL).
//
// El total («sale») suele ser una fórmula; si el archivo no guarda su
// resultado, o la casilla está vacía, se calcula entra × tasa.
//
// Cada fila termina como fecha, vacía, rótulo, operación, canje o rechazo (con su causa).
// Lo que necesita la base (ids ya importados, fechas futuras) lo revisa
// servicios/historico.ts.

import { baseExacta, calzarMonto, dividir, ESCALA, formatearMonto, leerDecimal, potencia10, redondearEfectivo, type CalceTotal } from "@atk/shared/dinero";
import type { TipoOperacion } from "@atk/shared";

/** Lo que trae una casilla del Excel, ya sin fórmulas ni formato. */
export type Celda = string | number | Date | null;

export type FilaExcel = {
  /** Número de fila en la hoja (desde 1), para el reporte de rechazos */
  numero: number;
  /** Casillas por letra de columna: { A: 17, B: 50, C: "USD", ... } */
  celdas: Record<string, Celda>;
};

/** En qué columna está cada dato. Se puede cambiar al importar (EDT 1.4.2). */
export type Mapeo = {
  id: string;
  montoEntra: string;
  monedaEntra: string;
  tasa: string;
  montoSale: string;
  monedaSale: string;
  /** Las filas anteriores (títulos) se ignoran */
  filaInicial: number;
};

export const MAPEO_POR_DEFECTO: Mapeo = {
  id: "A",
  montoEntra: "B",
  monedaEntra: "C",
  tasa: "D",
  montoSale: "E",
  monedaSale: "F",
  filaInicial: 1,
};

export type Monedas = {
  base: { codigo: string; decimales: number };
  /** Divisas habilitadas: código → decimales */
  divisas: ReadonlyMap<string, number>;
};

export type OperacionLeida = {
  fila: number;
  /** Día local "AAAA-MM-DD" de la última fila de fecha */
  fecha: string;
  idOrigen: string;
  tipo: TipoOperacion;
  monedaCodigo: string;
  montoDivisa: bigint;
  /** Precio en pesos por unidad de divisa (lo que guarda la operación) */
  tasaE6: bigint;
  montoBase: bigint;
  /** Cómo calza el total (lo que sale) con entra × tasa */
  calce: CalceTotal;
  /** Moneda del total, el lado que sale: CLP en una COMPRA, la divisa en una VENTA */
  monedaTotal: string;
  decimalesTotal: number;
  /** entra × tasa llevado a la unidad mínima, en la moneda del total */
  montoCalculado: bigint;
  /** entra × tasa sin redondear, en formato chileno («8.853,6»), para la nota */
  totalExacto: string;
  /** Lo escrito en la casilla del total («1.250», «100,1»); null si se calculó */
  totalEscrito: string | null;
  datos: Record<string, string | null>;
};

export type Rechazo = { fila: number; causa: string; datos: Record<string, string | null> };

export type Lectura = {
  /** Compras y ventas contra pesos */
  operaciones: OperacionLeida[];
  /** Canjes entre dos divisas, ya valorados en pesos */
  canjes: CanjeValorado[];
  rechazos: Rechazo[];
  /** Días en orden, según las filas de fecha */
  dias: string[];
  avisos: string[];
};

/** Error de una fila: su mensaje va tal cual al reporte de rechazos. */
class ErrorFila extends Error {}

// ---------------------------------------------------------------------------
// Casillas

/** Texto de una casilla para mostrarla en el reporte. */
export function textoDe(celda: Celda): string | null {
  if (celda === null) return null;
  if (celda instanceof Date) return fechaDeExcel(celda);
  const texto = String(celda).trim();
  return texto === "" ? null : texto;
}

const vacia = (celda: Celda) => textoDe(celda) === null;

/** Una fecha de Excel llega como medianoche UTC del día que muestra la casilla. */
function fechaDeExcel(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function fechaValida(a: number, m: number, d: number): string | null {
  if (a < 2000 || a > 2100) return null;
  const fecha = new Date(Date.UTC(a, m - 1, d));
  if (fecha.getUTCMonth() !== m - 1 || fecha.getUTCDate() !== d) return null; // 31-02 no existe
  return fecha.toISOString().slice(0, 10);
}

/**
 * La fecha de una casilla, o null si no es una fecha. Acepta casillas de
 * fecha de Excel y texto como 01-11-2026, 1/11/2026, 01.11.26 o 2026-11-01
 * (día antes que mes, como en Chile).
 */
export function leerFecha(celda: Celda): string | null {
  if (celda instanceof Date) {
    return Number.isNaN(celda.getTime()) ? null : fechaValida(celda.getUTCFullYear(), celda.getUTCMonth() + 1, celda.getUTCDate());
  }
  if (typeof celda !== "string") return null;
  // «FECHA: 01/12/2026» o «Día 01-12-2026», como en la planilla de la casa
  const texto = celda.trim().replace(/^(fecha|d[ií]a)\s*:?\s*/i, "");
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(texto);
  if (iso) return fechaValida(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const chilena = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(texto);
  if (!chilena) return null;
  const anio = chilena[3]!.length === 2 ? 2000 + Number(chilena[3]) : Number(chilena[3]);
  return fechaValida(anio, Number(chilena[2]), Number(chilena[1]));
}

/**
 * Un número de una casilla como texto decimal exacto ("47500", "950.5").
 * Una casilla numérica se toma tal cual. En una de texto se lee el formato
 * chileno: el punto separa miles y la coma, decimales ("47.500", "950,5").
 */
export function textoNumerico(celda: Celda, nombre: string): string {
  if (celda === null || celda instanceof Date) throw new ErrorFila(`Falta ${nombre}`);
  if (typeof celda === "number") {
    if (!Number.isFinite(celda)) throw new ErrorFila(`${nombre}: no es un número`);
    const texto = String(celda);
    // 1e21 o 1e-7: un número así en el histórico es un error de la planilla
    if (/e/i.test(texto)) throw new ErrorFila(`${nombre}: «${texto}» no es un monto válido`);
    return texto;
  }
  let texto = celda.trim().replace(/\s|\$/g, "");
  if (texto === "") throw new ErrorFila(`Falta ${nombre}`);
  if (texto.includes(",")) texto = texto.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(texto)) texto = texto.replace(/\./g, "");
  return texto;
}

function leerPositivo(celda: Celda, nombre: string, decimales: number): bigint {
  const texto = textoNumerico(celda, nombre);
  let valor: bigint;
  try {
    valor = leerDecimal(texto, decimales);
  } catch {
    throw new ErrorFila(
      /^-?\d+(\.\d+)?$/.test(texto)
        ? `${nombre}: «${textoDe(celda)}» tiene más de ${decimales} decimales`
        : `${nombre}: «${textoDe(celda)}» no es un número`,
    );
  }
  if (valor <= 0n) throw new ErrorFila(`${nombre} debe ser mayor que cero`);
  return valor;
}

/** Nombres con que la planilla escribe las monedas → código ISO. */
export const NOMBRES_MONEDA: Readonly<Record<string, string>> = {
  DOLAR: "USD",
  DOLARES: "USD",
  "US$": "USD",
  EURO: "EUR",
  EUROS: "EUR",
  REAL: "BRL",
  REALES: "BRL",
  "R$": "BRL",
  "PESO ARGENTINO": "ARS",
  "PESOS ARGENTINOS": "ARS",
  "AR$": "ARS",
  "PESO CHILENO": "CLP",
  "PESOS CHILENOS": "CLP",
};

/** Código de la moneda de una casilla: «dólar», «EURO» o «usd» → USD, EUR, USD. */
export function codigoMoneda(texto: string): string {
  const limpio = texto.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().replace(/\s+/g, " ").toUpperCase();
  return NOMBRES_MONEDA[limpio] ?? limpio;
}

function leerMoneda(celda: Celda, nombre: string): string {
  const texto = textoDe(celda);
  if (texto === null) throw new ErrorFila(`Falta ${nombre}`);
  return codigoMoneda(texto);
}

// ---------------------------------------------------------------------------
// Filas

/** ¿Es una fila de fecha? Una casilla con fecha y nada en las de montos. */
function fechaDeFila(fila: FilaExcel, mapeo: Mapeo): string | null {
  if (!vacia(fila.celdas[mapeo.montoEntra] ?? null) || !vacia(fila.celdas[mapeo.montoSale] ?? null)) return null;
  for (const celda of Object.values(fila.celdas)) {
    const fecha = leerFecha(celda);
    if (fecha) return fecha;
  }
  return null;
}

/** Columnas en orden: A, B... Z, AA... */
const enOrden = (a: string, b: string) => a.length - b.length || a.localeCompare(b);

/**
 * ¿Es un rótulo y no datos? El título, el encabezado que se repite cada día
 * (ningún número en la fila) y la fila «Total día:» del final del día.
 */
function esRotulo(fila: FilaExcel): boolean {
  const textos = Object.keys(fila.celdas)
    .sort(enOrden)
    .map((columna) => textoDe(fila.celdas[columna] ?? null))
    .filter((t): t is string => t !== null);
  if (textos.every((t) => !/\d/.test(t))) return true;
  return /^(sub)?total\b/i.test(textos[0] ?? "");
}

function datosDe(fila: FilaExcel, mapeo: Mapeo): Record<string, string | null> {
  const de = (columna: string) => textoDe(fila.celdas[columna] ?? null);
  return {
    id: de(mapeo.id),
    montoEntra: de(mapeo.montoEntra),
    monedaEntra: de(mapeo.monedaEntra),
    tasa: de(mapeo.tasa),
    montoSale: de(mapeo.montoSale),
    monedaSale: de(mapeo.monedaSale),
  };
}

/** Lo exacto (numerador / denominador, unidad mínima) en formato chileno, sin ceros de más. */
function exactoComoTexto(numerador: bigint, denominador: bigint, decimales: number): string {
  // denominador = 10^k: el valor tiene a lo más k decimales más que la moneda
  const extra = denominador.toString().length - 1;
  return formatearMonto(numerador, decimales + extra).replace(/,?0+$/, "");
}

/** Precio en pesos por unidad de divisa (×10^6) que sale de los dos montos. */
function precioE6(montoBase: bigint, montoDivisa: bigint, decimalesDivisa: number, decimalesBase: number): bigint {
  return dividir(montoBase * potencia10(decimalesDivisa) * ESCALA, montoDivisa * potencia10(decimalesBase), "CERCANO");
}

/** Lo que dice una fila con montos, ya calzado: entra × tasa = sale. */
type Montos = {
  idOrigen: string;
  entra: string;
  sale: string;
  decimalesEntra: number;
  decimalesSale: number;
  montoEntra: bigint;
  /** La tasa tal como está en el Excel */
  tasaE6: bigint;
  /** Lo que se registra: lo escrito o lo calculado, redondeado si hace falta */
  montoSale: bigint;
  calce: CalceTotal;
  montoCalculado: bigint;
  totalExacto: string;
  totalEscrito: string | null;
};

function leerMontos(fila: FilaExcel, mapeo: Mapeo, monedas: Monedas): Montos {
  const celda = (columna: string) => fila.celdas[columna] ?? null;
  const idOrigen = textoDe(celda(mapeo.id));
  if (idOrigen === null) throw new ErrorFila("Falta el id de la operación");

  const entra = leerMoneda(celda(mapeo.monedaEntra), "la moneda que entra");
  const sale = leerMoneda(celda(mapeo.monedaSale), "la moneda que sale");
  if (entra === sale) throw new ErrorFila(`Entra y sale la misma moneda (${entra})`);
  const base = monedas.base;
  const decimalesDe = (codigo: string) => {
    if (codigo === base.codigo) return base.decimales;
    const decimales = monedas.divisas.get(codigo);
    if (decimales === undefined) throw new ErrorFila(`La divisa ${codigo} no está habilitada en la casa`);
    return decimales;
  };
  const decimalesEntra = decimalesDe(entra);
  const decimalesSale = decimalesDe(sale);
  const salenPesos = sale === base.codigo;

  const montoEntra = leerPositivo(celda(mapeo.montoEntra), `el monto en ${entra}`, decimalesEntra);
  const tasaE6 = leerPositivo(celda(mapeo.tasa), "la tasa", 6);

  // sale = entra × tasa, exacto (en la unidad mínima de lo que sale)
  const { numerador, denominador } = baseExacta({ montoDivisa: montoEntra, decimalesDivisa: decimalesEntra, tasaE6, decimalesBase: decimalesSale });
  // Lo que sale y no es entero: pesos en efectivo, con la Ley 20.956; una
  // divisa, hacia abajo (la entrega la casa)
  const ajustar = (num: bigint, den: bigint) => (salenPesos ? redondearEfectivo(num, den, decimalesSale) : dividir(num, den, "ABAJO"));

  const celdaTotal = celda(mapeo.montoSale);
  let montoSale: bigint;
  let totalEscrito: string | null = null;
  if (vacia(celdaTotal)) {
    montoSale = ajustar(numerador, denominador);
  } else {
    // Se lee con 6 decimales de más: un total con fracción (100,1) no es un error
    const fino = leerPositivo(celdaTotal, `el monto en ${sale}`, decimalesSale + 6);
    montoSale = fino % ESCALA === 0n ? fino / ESCALA : ajustar(fino, ESCALA);
    totalEscrito = formatearMonto(fino, decimalesSale + 6).replace(/,?0+$/, "");
  }
  if (montoSale <= 0n) throw new ErrorFila(`El monto en ${sale} redondeado queda en cero`);
  const { calce, calculado } = calzarMonto({ numerador, denominador, escrito: montoSale, decimales: decimalesSale, efectivoLegal: salenPesos });
  return {
    idOrigen,
    entra,
    sale,
    decimalesEntra,
    decimalesSale,
    montoEntra,
    tasaE6,
    montoSale,
    calce,
    montoCalculado: calculado,
    totalExacto: exactoComoTexto(numerador, denominador, decimalesSale),
    totalEscrito,
  };
}

function aOperacion(m: Montos, fila: FilaExcel, mapeo: Mapeo, monedas: Monedas, fecha: string): OperacionLeida {
  // Entra divisa y salen pesos: la casa compra. Entran pesos y sale divisa: vende.
  const tipo: TipoOperacion = m.sale === monedas.base.codigo ? "COMPRA" : "VENTA";
  const compra = tipo === "COMPRA";
  const [montoDivisa, montoBase] = compra ? [m.montoEntra, m.montoSale] : [m.montoSale, m.montoEntra];
  const decimalesDivisa = compra ? m.decimalesEntra : m.decimalesSale;
  return {
    fila: fila.numero,
    fecha,
    idOrigen: m.idOrigen,
    tipo,
    monedaCodigo: compra ? m.entra : m.sale,
    montoDivisa,
    // La operación guarda el precio en pesos por unidad: en una venta, la
    // tasa del Excel es divisa por peso, y el precio sale de los montos
    tasaE6: compra ? m.tasaE6 : precioE6(montoBase, montoDivisa, decimalesDivisa, monedas.base.decimales),
    montoBase,
    calce: m.calce,
    monedaTotal: m.sale,
    decimalesTotal: m.decimalesSale,
    montoCalculado: m.montoCalculado,
    totalExacto: m.totalExacto,
    totalEscrito: m.totalEscrito,
    datos: datosDe(fila, mapeo),
  };
}

// ---------------------------------------------------------------------------
// Canjes entre dos divisas
//
// El modelo es compra o venta contra pesos, así que un canje (entran USD,
// salen EUR) se importa como COMPRA de lo que entra y VENTA de lo que sale,
// las dos por los mismos P pesos. P no está en el Excel; se estima:
//   1. lo que entra × el precio de compra de esa divisa ese día (promedio
//      ponderado de las compras con pesos del mismo archivo);
//   2. si ese día no hubo, el del día más cercano del archivo;
//   3. si no hubo compras de esa divisa en todo el archivo, lo que sale × el
//      precio de venta de la otra (ese día o el más cercano);
//   4. si tampoco, el canje se rechaza.
// P va hacia abajo (lo paga la casa en la compra). El margen del canje
// queda en la venta.

export type CanjeLeido = {
  fila: number;
  fecha: string;
  idOrigen: string;
  monedaEntra: string;
  montoEntra: bigint;
  decimalesEntra: number;
  /** La tasa del Excel: sale = entra × tasa */
  tasaE6: bigint;
  monedaSale: string;
  montoSale: bigint;
  decimalesSale: number;
  calce: CalceTotal;
  montoCalculado: bigint;
  totalExacto: string;
  totalEscrito: string | null;
  datos: Record<string, string | null>;
};

export type CanjeValorado = CanjeLeido & {
  /** P: los pesos de la compra y de la venta */
  montoBase: bigint;
  /** Precio en pesos por unidad de cada parte (×10^6) */
  precioCompraE6: bigint;
  precioVentaE6: bigint;
  /** De qué precios salió P, para mostrarlo y guardarlo: «compras de USD del 01-12-2026» */
  fuente: string;
};

function aCanje(m: Montos, fila: FilaExcel, mapeo: Mapeo, fecha: string): CanjeLeido {
  return {
    fila: fila.numero,
    fecha,
    idOrigen: m.idOrigen,
    monedaEntra: m.entra,
    montoEntra: m.montoEntra,
    decimalesEntra: m.decimalesEntra,
    tasaE6: m.tasaE6,
    monedaSale: m.sale,
    montoSale: m.montoSale,
    decimalesSale: m.decimalesSale,
    calce: m.calce,
    montoCalculado: m.montoCalculado,
    totalExacto: m.totalExacto,
    totalEscrito: m.totalEscrito,
    datos: datosDe(fila, mapeo),
  };
}

/** «2026-12-01» → «01-12-2026» */
const fechaChilena = (fecha: string) => fecha.split("-").reverse().join("-");
const distanciaEnDias = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

type Acumulado = { base: bigint; divisa: bigint };

/** Pesos y divisa de las operaciones de un tipo, por divisa y por día. */
function acumular(operaciones: readonly OperacionLeida[], tipo: TipoOperacion): Map<string, Map<string, Acumulado>> {
  const porMoneda = new Map<string, Map<string, Acumulado>>();
  for (const op of operaciones) {
    if (op.tipo !== tipo) continue;
    const porDia = porMoneda.get(op.monedaCodigo) ?? new Map<string, Acumulado>();
    const a = porDia.get(op.fecha) ?? { base: 0n, divisa: 0n };
    porDia.set(op.fecha, { base: a.base + op.montoBase, divisa: a.divisa + op.montoDivisa });
    porMoneda.set(op.monedaCodigo, porDia);
  }
  return porMoneda;
}

/** El acumulado de ese día o, si no hay, del más cercano (ante un empate, el anterior). */
function referenciaDe(acumulados: Map<string, Map<string, Acumulado>>, moneda: string, fecha: string) {
  const porDia = acumulados.get(moneda);
  if (!porDia) return null;
  let mejor: { fecha: string; acumulado: Acumulado } | null = null;
  for (const [dia, acumulado] of [...porDia].sort(([a], [b]) => a.localeCompare(b))) {
    if (mejor === null || distanciaEnDias(dia, fecha) < distanciaEnDias(mejor.fecha, fecha)) mejor = { fecha: dia, acumulado };
  }
  return mejor;
}

/**
 * Estima P de cada canje con los precios de las operaciones con pesos del
 * mismo archivo. Los que no tienen referencia quedan como rechazo.
 */
export function valorarCanjes(
  canjes: readonly CanjeLeido[],
  operaciones: readonly OperacionLeida[],
  base: Monedas["base"],
): { canjes: CanjeValorado[]; rechazos: Rechazo[] } {
  const compras = acumular(operaciones, "COMPRA");
  const ventas = acumular(operaciones, "VENTA");
  const valorados: CanjeValorado[] = [];
  const rechazos: Rechazo[] = [];
  const origen = (que: string, moneda: string, dia: string, fecha: string) =>
    `${que} de ${moneda} del ${fechaChilena(dia)}${dia === fecha ? "" : " (el día más cercano)"}`;

  for (const c of canjes) {
    let montoBase: bigint;
    let fuente: string;
    const compra = referenciaDe(compras, c.monedaEntra, c.fecha);
    const venta = compra ? null : referenciaDe(ventas, c.monedaSale, c.fecha);
    if (compra) {
      montoBase = dividir(c.montoEntra * compra.acumulado.base, compra.acumulado.divisa, "ABAJO");
      fuente = origen("compras", c.monedaEntra, compra.fecha, c.fecha);
    } else if (venta) {
      montoBase = dividir(c.montoSale * venta.acumulado.base, venta.acumulado.divisa, "ABAJO");
      fuente = origen("ventas", c.monedaSale, venta.fecha, c.fecha);
    } else {
      rechazos.push({
        fila: c.fila,
        causa: `Canje ${c.monedaEntra} → ${c.monedaSale}: no hay compras de ${c.monedaEntra} ni ventas de ${c.monedaSale} con pesos en el archivo para valorarlo`,
        datos: c.datos,
      });
      continue;
    }
    if (montoBase <= 0n) {
      rechazos.push({ fila: c.fila, causa: `Canje ${c.monedaEntra} → ${c.monedaSale}: vale menos de un peso`, datos: c.datos });
      continue;
    }
    valorados.push({
      ...c,
      montoBase,
      precioCompraE6: precioE6(montoBase, c.montoEntra, c.decimalesEntra, base.decimales),
      precioVentaE6: precioE6(montoBase, c.montoSale, c.decimalesSale, base.decimales),
      fuente,
    });
  }
  return { canjes: valorados, rechazos };
}

// ---------------------------------------------------------------------------
// Notas

const TITULO_CALCE = {
  REDONDEO_LEGAL: "Redondeo del efectivo (Ley 20.956)",
  REDONDEO_PESO: "Redondeo a la unidad",
  DIFERENCIA: "El total no calza con monto × tasa",
} as const;

/**
 * El texto de la nota REDONDEO de una operación, o de un canje (va en su
 * venta), que no calzó exacto. El total es lo que sale.
 */
export function textoDeNota(x: OperacionLeida | CanjeLeido, base: string): string {
  if (x.calce === "EXACTO") throw new Error("Una operación exacta no lleva nota de redondeo");
  const [moneda, decimales, registrado, prefijo] =
    "tipo" in x
      ? [x.monedaTotal, x.decimalesTotal, x.tipo === "COMPRA" ? x.montoBase : x.montoDivisa, ""]
      : [x.monedaSale, x.decimalesSale, x.montoSale, `Canje ${x.monedaEntra} → ${x.monedaSale}. `];
  const total = (texto: string) => (moneda === base ? `$${texto}` : `${texto} ${moneda}`);
  const calculo = `monto × tasa da ${total(x.totalExacto)}`;
  const queda = `se registró ${total(formatearMonto(registrado, decimales))}.`;
  return (
    prefijo +
    (x.totalEscrito === null
      ? `${TITULO_CALCE[x.calce]}. El Excel no trae el total; ${calculo}; ${queda}`
      : `${TITULO_CALCE[x.calce]}. ${calculo[0]!.toUpperCase()}${calculo.slice(1)}; el Excel dice ${total(x.totalEscrito)}; ${queda}`)
  );
}

/**
 * Lee las filas de una hoja: fechas, operaciones, canjes y rechazos. Una
 * fila rechazada no detiene la lectura; queda con su causa para corregirla.
 */
export function leerHistorico(filas: readonly FilaExcel[], mapeo: Mapeo, monedas: Monedas): Lectura {
  const operaciones: OperacionLeida[] = [];
  const leidos: CanjeLeido[] = [];
  const rechazos: Rechazo[] = [];
  const dias: string[] = [];
  const avisos: string[] = [];
  const filaDeId = new Map<string, number>();
  // null: todavía no hay fecha, o la última no era válida
  let fecha: string | null = null;
  let causaSinFecha = "La operación está antes de la primera fila de fecha";

  for (const fila of filas) {
    if (fila.numero < mapeo.filaInicial) continue;
    if (Object.values(fila.celdas).every(vacia)) continue;

    const nuevaFecha = fechaDeFila(fila, mapeo);
    if (nuevaFecha) {
      const anterior = dias.at(-1);
      if (anterior && nuevaFecha < anterior) {
        rechazos.push({ fila: fila.numero, causa: `La fecha ${nuevaFecha} es anterior a la del día previo (${anterior})`, datos: datosDe(fila, mapeo) });
        fecha = null;
        causaSinFecha = `La fecha de su día (fila ${fila.numero}) fue rechazada`;
      } else {
        if (nuevaFecha !== anterior) dias.push(nuevaFecha);
        fecha = nuevaFecha;
      }
      continue;
    }
    if (esRotulo(fila)) continue;

    try {
      if (fecha === null) throw new ErrorFila(causaSinFecha);
      const m = leerMontos(fila, mapeo, monedas);
      const repetida = filaDeId.get(m.idOrigen);
      if (repetida !== undefined) throw new ErrorFila(`El id ${m.idOrigen} ya aparece en la fila ${repetida}`);
      filaDeId.set(m.idOrigen, fila.numero);
      const base = monedas.base.codigo;
      if (m.entra === base || m.sale === base) operaciones.push(aOperacion(m, fila, mapeo, monedas, fecha));
      else leidos.push(aCanje(m, fila, mapeo, fecha));
    } catch (error) {
      if (!(error instanceof ErrorFila)) throw error;
      rechazos.push({ fila: fila.numero, causa: error.message, datos: datosDe(fila, mapeo) });
    }
  }

  const valorados = valorarCanjes(leidos, operaciones, monedas.base);
  rechazos.push(...valorados.rechazos);
  rechazos.sort((a, b) => a.fila - b.fila);
  const canjes = valorados.canjes;

  const calculadas = [...operaciones, ...canjes].filter((o) => o.totalEscrito === null).length;
  if (calculadas > 0) {
    avisos.push(
      calculadas === 1
        ? "1 operación no trae el total (o es una fórmula sin resultado guardado): se calculó monto × tasa"
        : `${calculadas} operaciones no traen el total (o es una fórmula sin resultado guardado): se calculó monto × tasa`,
    );
  }
  const meses = new Set([...operaciones, ...canjes].map((o) => o.fecha.slice(0, 7)));
  if (meses.size > 1) avisos.push(`El archivo tiene operaciones de más de un mes: ${[...meses].sort().join(", ")}`);
  if (dias.length === 0) avisos.push("No se encontró ninguna fila de fecha");
  return { operaciones, canjes, rechazos, dias, avisos };
}

/** Letra de columna válida: A, B... AZ. */
export const esColumna = (texto: string) => /^[A-Z]{1,2}$/.test(texto);

// Lo que responde la API (docs/api.md) y lo que ven las pantallas.
//
// Las ENTRADAS se validan con los esquemas de @atk/shared, los mismos que usa
// la API (strictObject: un campo de más es un 400). Aquí van sus tipos de
// entrada (z.input: montos como texto).
//
// Las RESPUESTAS no están tipadas en @atk/shared: van aquí. Cada esquema lee
// la respuesta tal como llega (z.input) y, donde la pantalla necesita otra
// forma, un transform la arma (z.output). Así la diferencia vive en un solo
// lugar y las pantallas no cambian si la API se ajusta.

import {
  cambiosOperacion,
  cambiosUsuario,
  entradaCliente,
  entradaGasto,
  entradaHistorico,
  entradaIngresoRetiro,
  entradaAjusteCaja,
  entradaOperacion,
  entradaPublicacion,
  entradaUsuario,
  registroCliente,
  ESTADOS_CUENTA_CLIENTE,
  ESTADOS_GASTO,
  ESTADOS_OPERACION,
  MEDIOS_PAGO,
  ROLES,
  TIPOS_DOCUMENTO,
  TIPOS_MARGEN,
  TIPOS_OPERACION,
} from "@atk/shared";
import { potencia10 } from "@atk/shared/dinero";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Piezas

/** Monto o tasa como texto de dígitos (la API nunca manda number para dinero). */
export const dinero = z.string().regex(/^-?\d+$/, "monto entero en unidad mínima");
export const aBigint = (s: string): bigint => BigInt(dinero.parse(s));
const fecha = z.string(); // ISO 8601
const nulo = <T extends z.ZodType>(t: T) => t.nullable();
const id = z.number().int();

/** Todo error de la API: { error: { codigo, mensaje, detalles? } }. */
export const ErrorApi = z.object({
  error: z.object({
    codigo: z.string(),
    mensaje: z.string(),
    detalles: z.array(z.object({ campo: z.string(), mensaje: z.string() })).optional(),
  }),
});
/** Las 4 rutas de /api/auth/* son de Better Auth: { message, code }. */
export const ErrorAuth = z.object({ code: z.string(), message: z.string().optional() });

export const MedioPago = z.enum(MEDIOS_PAGO);
export const TipoMargen = z.enum(TIPOS_MARGEN);

// ---------------------------------------------------------------------------
// Entradas (tipos de @atk/shared)

export type EntradaOperacion = z.input<typeof entradaOperacion>;
export type CambiosOperacion = z.input<typeof cambiosOperacion>;
export type EntradaCliente = z.input<typeof entradaCliente>;
export type EntradaCotizacion = z.input<typeof entradaPublicacion>;
export type EntradaGasto = z.input<typeof entradaGasto>;
export type EntradaMovimiento = z.input<typeof entradaIngresoRetiro>;
export type EntradaAjuste = z.input<typeof entradaAjusteCaja>;
export type EntradaUsuario = z.input<typeof entradaUsuario>;
export type CambiosUsuario = z.input<typeof cambiosUsuario>;
/** POST /api/auth/sign-in/email (Better Auth). */
export const EntradaSesion = z.object({ email: z.string(), password: z.string() });
export type EntradaSesion = z.infer<typeof EntradaSesion>;

// ---------------------------------------------------------------------------
// Respuestas

export const Moneda = z.object({ codigo: z.string(), nombre: z.string(), simbolo: z.string(), decimales: z.number().int() });
export const Divisa = Moneda.extend({ decimalesTasa: z.number().int(), montoMinimo: dinero });

export const FilaPizarra = z.object({
  monedaCodigo: z.string(),
  nombre: z.string(),
  simbolo: z.string(),
  decimales: z.number().int(),
  decimalesTasa: z.number().int(),
  montoMinimo: dinero,
  compraE6: nulo(dinero),
  ventaE6: nulo(dinero),
  referenciaE6: nulo(dinero),
  vigenteDesde: nulo(fecha),
  vencida: z.boolean(),
  // la regla vigente: «Actualizar pizarra» parte de ella
  tipoMargen: nulo(TipoMargen).optional(),
  margenCompraE6: nulo(dinero).optional(),
  margenVentaE6: nulo(dinero).optional(),
  // ponytail: la API no los manda; el «antes 949,00» aparece cuando los mande
  compraAnteriorE6: nulo(dinero).optional(),
  ventaAnteriorE6: nulo(dinero).optional(),
});

export const Operacion = z.object({
  id,
  tipo: z.enum(TIPOS_OPERACION),
  monedaCodigo: z.string(),
  montoDivisa: dinero,
  medioPago: MedioPago,
  tasaAplicadaE6: dinero,
  montoBase: dinero,
  margenBruto: nulo(dinero),
  estado: z.enum(ESTADOS_OPERACION),
  folioDte: nulo(z.number().int()),
  tipoDte: nulo(z.number().int()),
  clienteId: nulo(id),
  motivoReverso: nulo(z.string()),
  realizadaEn: fecha,
  registroDiferido: z.boolean(),
});

/** POST /api/operaciones/previsualizar */
export const Vista = z.object({
  tasaAplicadaE6: dinero,
  montoBase: dinero,
  margenBruto: dinero,
  equivalenteUsd: dinero,
  requiereFicha: z.boolean(),
});

export const Turno = z.object({ id, cajaId: id, estado: z.enum(["ABIERTO", "CERRADO"]), abiertoEn: fecha, cerradoEn: nulo(fecha) });
export const SaldoMoneda = z.object({ monedaCodigo: z.string(), decimales: z.number().int(), saldo: dinero });
/** GET /api/saldos?cajaId=: el saldo de cada moneda con movimientos en esa caja. */
export const SaldoCaja = SaldoMoneda.extend({ cajaId: id });
export const FilaArqueo = z.object({
  monedaCodigo: z.string(),
  decimales: z.number().int(),
  saldoSistema: dinero,
  saldoContado: dinero,
  diferencia: dinero,
});
/** POST /api/turnos/:id/cerrar */
export const Cierre = z.object({ turno: Turno, arqueo: z.array(FilaArqueo) });

/** POST /api/caja/movimientos */
export const Movimiento = z.object({
  id,
  monedaCodigo: z.string(),
  tipo: z.string(),
  monto: dinero,
  saldoPost: dinero,
  descripcion: nulo(z.string()),
  creadoEn: fecha,
});

/** POST /api/cotizaciones responde la cotización publicada; la pantalla relee la pizarra. */
export const Cotizacion = z.object({ monedaCodigo: z.string() });

export const CategoriaGasto = z.object({ id, nombre: z.string() });
export const Gasto = z.object({
  id,
  fecha: z.string(),
  categoriaId: id,
  descripcion: z.string(),
  monto: dinero,
  medioPago: MedioPago,
  estado: z.enum(ESTADOS_GASTO),
  motivoReverso: nulo(z.string()),
});

/**
 * Lo que le falta a una ficha para la UAF. Repite faltantesFicha
 * (apps/api/src/servicios/clientes.ts): la búsqueda de la API no trae
 * `faltantesUaf` y la lista los necesita.
 * ponytail: copia de una regla del servicio; se va si la búsqueda los manda.
 */
function faltantesDe(c: { nacionalidad: string | null; oficio: string | null; paisResidencia: string | null; domicilio: string | null; telefono: string | null; email: string | null }): string[] {
  const faltan: string[] = [];
  if (!c.nacionalidad) faltan.push("nacionalidad");
  if (!c.oficio) faltan.push("oficio o profesión");
  if (!c.paisResidencia) faltan.push("país de residencia");
  if (!c.domicilio) faltan.push("domicilio");
  if (!c.telefono && !c.email) faltan.push("contacto (teléfono o email)");
  return faltan;
}

/** GET /api/clientes y /api/clientes/:id (solo el detalle trae `faltantesUaf`). */
export const Cliente = z
  .object({
    id,
    tipoDocumento: z.enum(TIPOS_DOCUMENTO),
    numeroDocumento: z.string(),
    nombre: z.string(),
    nacionalidad: nulo(z.string()),
    oficio: nulo(z.string()),
    paisResidencia: nulo(z.string()),
    domicilio: nulo(z.string()),
    telefono: nulo(z.string()),
    email: nulo(z.string()),
    relacionPermanente: z.boolean(),
    categoriaId: nulo(id),
    faltantesUaf: z.array(z.string()).optional(),
  })
  .transform(({ faltantesUaf, ...c }) => ({ ...c, faltantes: faltantesUaf ?? faltantesDe(c) }));

export const Parametros = z.object({
  zonaHoraria: z.string(),
  umbralFichaClienteUsd: dinero,
  umbralRoeUsd: dinero,
  permitirSaldoNegativo: z.boolean(),
  vigenciaCotizacionMinutos: z.number().int(),
  reversoRequiereSupervisor: z.boolean(),
  folioObligatorioAlConfirmar: z.boolean(),
  sesionInactividadMinutos: z.number().int(),
});

/**
 * Billetes por moneda, en unidades enteras de la moneda. No hay tabla de
 * denominaciones: el Cierre cuenta billete por billete y envía el total.
 * ponytail: lista fija del front; se va si la API agrega la tabla.
 */
const BILLETES: Record<string, number[]> = {
  USD: [100, 50, 20, 10, 5, 1],
  ARS: [20000, 10000, 2000, 1000, 500],
  EUR: [200, 100, 50, 20, 10, 5],
  BRL: [200, 100, 50, 20, 10, 5],
  CLP: [20000, 10000, 5000, 2000, 1000],
};

/** Nombre y símbolo de la moneda base: /api/catalogo trae solo su código y decimales. */
const MONEDAS_BASE: Record<string, { nombre: string; simbolo: string }> = { CLP: { nombre: "Peso chileno", simbolo: "$" } };

/** GET /api/catalogo, pedido una vez al entrar. */
export const Catalogo = z
  .object({
    monedaBase: nulo(z.object({ codigo: z.string(), decimales: z.number().int() })),
    divisas: z.array(Divisa),
    cajas: z.array(z.object({ id, nombre: z.string() })),
    categoriasGasto: z.array(CategoriaGasto),
    parametros: Parametros,
  })
  .transform(({ monedaBase, ...c }) => {
    const base = monedaBase ?? { codigo: "CLP", decimales: 0 };
    const baseCompleta = { ...base, ...(MONEDAS_BASE[base.codigo] ?? { nombre: base.codigo, simbolo: "$" }) };
    const denominaciones = Object.fromEntries(
      [baseCompleta, ...c.divisas].map((m) => [m.codigo, (BILLETES[m.codigo] ?? []).map((b) => (BigInt(b) * potencia10(m.decimales)).toString())]),
    );
    return { ...c, monedaBase: baseCompleta, denominaciones };
  });

/** GET /api/resumen (supervisor y admin). La pantalla lo lee aplanado. */
export const Resumen = z
  .object({
    fecha: z.string(),
    saldos: z.object({ totales: z.array(SaldoMoneda) }),
    operaciones: z.object({
      confirmadas: z.number().int(),
      reversadas: z.number().int(),
      porMoneda: z.array(z.object({ monedaCodigo: z.string(), compras: z.number().int(), ventas: z.number().int(), margenBruto: dinero })),
      ultimas: z.array(Operacion),
    }),
    margen: z.object({ bruto: dinero }),
    gastos: z.object({ total: dinero }),
    borradoresPendientes: z.number().int(),
  })
  .transform((r) => ({
    fecha: r.fecha,
    saldos: r.saldos.totales,
    porMoneda: r.operaciones.porMoneda,
    confirmadas: r.operaciones.confirmadas,
    reversadas: r.operaciones.reversadas,
    margenBruto: r.margen.bruto,
    gastosTotal: r.gastos.total,
    borradoresPendientes: r.borradoresPendientes,
    ultimas: r.operaciones.ultimas,
  }));

/** GET /api/cuentas-cliente: una cuenta del portal, que se verifica en el local con el carnet. */
export const CuentaCliente = z.object({
  id,
  nombre: z.string(),
  rut: z.string(),
  estado: z.enum(ESTADOS_CUENTA_CLIENTE),
  motivoRechazo: nulo(z.string()),
  creadaEn: fecha,
});

/** GET /api/usuarios (solo ADMIN): el personal, con `tieneCuenta` (si puede iniciar sesión). */
export const Usuario = z.object({
  id,
  rut: z.string(),
  nombre: z.string(),
  email: z.string(),
  rol: z.enum(ROLES),
  sucursalId: nulo(id),
  activo: z.boolean(),
  tieneCuenta: z.boolean(),
});

/** GET /api/auditoria (solo ADMIN): quién hizo qué y cuándo, con el antes y el después. */
export const RegistroAuditoria = z.object({
  id,
  tabla: z.string(),
  registroId: z.string(),
  accion: z.string(),
  motivo: nulo(z.string()),
  datosAntes: z.unknown(),
  datosDespues: z.unknown(),
  usuarioId: nulo(id),
  registradoEn: fecha,
});

/**
 * GET /api/mi/operaciones (portal): lo que hizo el cliente, confirmado o
 * anulado, sin datos internos de la casa. `tipo` es desde la casa: VENTA es
 * que el cliente compró divisa.
 */
export const OperacionCliente = z.object({
  id,
  tipo: z.enum(TIPOS_OPERACION),
  monedaCodigo: z.string(),
  montoDivisa: dinero,
  tasaAplicadaE6: dinero,
  montoBase: dinero,
  medioPago: MedioPago,
  estado: z.enum(ESTADOS_OPERACION),
  tipoDte: nulo(z.number().int()),
  folioDte: nulo(z.number().int()),
  realizadaEn: fecha,
});

/** GET /api/mi/ficha (portal): sus datos, para que los revise. */
export const FichaCliente = z.object({
  nombre: z.string(),
  tipoDocumento: z.enum(TIPOS_DOCUMENTO),
  numeroDocumento: z.string(),
  nacionalidad: nulo(z.string()),
  oficio: nulo(z.string()),
  paisResidencia: nulo(z.string()),
  domicilio: nulo(z.string()),
  telefono: nulo(z.string()),
  email: nulo(z.string()),
});

/** POST /api/registro: la cuenta queda PENDIENTE hasta que se verifica en el local. */
export const RespuestaRegistro = z.object({ nombre: z.string(), rut: z.string(), estado: z.enum(ESTADOS_CUENTA_CLIENTE), mensaje: z.string() });

/** GET /api/yo: lo primero que se pide al cargar. */
export const Yo = z.discriminatedUnion("tipo", [
  z.object({
    tipo: z.literal("personal"),
    usuario: z.object({ id, nombre: z.string(), email: z.string(), rol: z.enum(ROLES), sucursalId: nulo(id) }),
    turnoAbierto: nulo(Turno),
  }),
  z.object({
    tipo: z.literal("cliente"),
    cuenta: z.object({ nombre: z.string(), rut: z.string(), estado: z.string(), motivoRechazo: nulo(z.string()), creadaEn: fecha }),
  }),
]);

/** Quién está y su turno: lo que usan el riel y las pantallas del personal. */
export const Sesion = z.object({ usuario: z.object({ id, nombre: z.string(), rol: z.enum(ROLES) }), turno: nulo(Turno) });

// ---------------------------------------------------------------------------
// Rutas (docs/api.md)

// ---------------------------------------------------------------------------
// Histórico (RF-13) y notas de seguimiento

export const CALCES = ["REDONDEO_LEGAL", "REDONDEO_PESO", "DIFERENCIA"] as const;
export const Calce = z.enum(CALCES);

/** Una operación leída del Excel, como la devuelve la simulación. */
export const OperacionLeida = z.object({
  fila: z.number().int(),
  fecha: z.string(),
  idOrigen: z.string(),
  tipo: z.enum(TIPOS_OPERACION),
  monedaCodigo: z.string(),
  montoDivisa: dinero,
  tasaE6: dinero,
  montoBase: dinero,
  calce: z.enum(["EXACTO", ...CALCES]),
  montoCalculado: dinero,
});

/**
 * Un total que no calza con monto × tasa. El total es lo que sale: pesos en
 * una COMPRA, la divisa en una VENTA (monedaTotal); montoCalculado va en esa
 * moneda.
 */
export const RedondeoPorConfirmar = z.object({
  fila: z.number().int(),
  idOrigen: z.string(),
  fecha: z.string(),
  monedaCodigo: z.string(),
  calce: Calce,
  tipo: z.enum(TIPOS_OPERACION),
  montoBase: dinero,
  montoDivisa: dinero,
  monedaTotal: z.string(),
  decimalesTotal: z.number().int(),
  montoCalculado: dinero,
  /** monto × tasa sin redondear, ya en formato chileno */
  totalExacto: z.string(),
  /** Lo escrito en la casilla del total, ya en formato chileno; null si el Excel no lo trae */
  totalEscrito: z.string().nullable(),
});

/**
 * Un canje entre dos divisas: entra como COMPRA de monedaEntra y VENTA de
 * monedaSale, las dos por montoBase pesos (P), estimado según `fuente`.
 */
export const CanjeHistorico = z.object({
  fila: z.number().int(),
  fecha: z.string(),
  idOrigen: z.string(),
  monedaEntra: z.string(),
  montoEntra: dinero,
  decimalesEntra: z.number().int(),
  /** La tasa del Excel: sale = entra × tasa */
  tasaE6: dinero,
  monedaSale: z.string(),
  montoSale: dinero,
  decimalesSale: z.number().int(),
  calce: z.enum(["EXACTO", ...CALCES]),
  montoCalculado: dinero,
  totalExacto: z.string(),
  totalEscrito: z.string().nullable(),
  montoBase: dinero,
  precioCompraE6: dinero,
  precioVentaE6: dinero,
  fuente: z.string(),
});

export const RechazoHistorico = z.object({
  fila: z.number().int(),
  causa: z.string(),
  datos: z.record(z.string(), z.string().nullable()).nullable(),
});

export const TotalHistorico = z.object({
  monedaCodigo: z.string(),
  compras: z.number().int(),
  divisaComprada: dinero,
  basePagada: dinero,
  ventas: z.number().int(),
  divisaVendida: dinero,
  baseCobrada: dinero,
});

export const Lote = z.object({
  id,
  archivoOrigen: z.string(),
  cajaId: id,
  filasLeidas: z.number().int(),
  filasImportadas: z.number().int(),
  filasRechazadas: z.number().int(),
  importadoPor: id,
  importadoEn: fecha,
  observaciones: nulo(z.string()),
});

/** POST /api/historico/simular: lo que entraría, sin guardar nada. */
export const SimulacionHistorico = z.object({
  archivo: z.string(),
  caja: z.object({ id, nombre: z.string() }),
  yaImportado: nulo(z.object({ id, archivoOrigen: z.string(), importadoEn: fecha })),
  dias: z.array(z.string()),
  avisos: z.array(z.string()),
  filasLeidas: z.number().int(),
  operaciones: z.array(OperacionLeida),
  porConfirmar: z.array(RedondeoPorConfirmar),
  canjes: z.array(CanjeHistorico),
  rechazos: z.array(RechazoHistorico),
  totales: z.array(TotalHistorico),
});

/** POST /api/historico: el lote y lo mismo que la simulación. */
export const ImportacionHistorico = SimulacionHistorico.extend({ lote: Lote });

/** GET /api/historico/lotes/:id */
export const LoteConRechazos = z.object({ lote: Lote, rechazos: z.array(RechazoHistorico) });

/** GET /api/operaciones/por-revisar: con su nota de redondeo. */
export const PorRevisar = Operacion.extend({
  idOrigen: nulo(z.string()),
  nota: z.string(),
  calce: nulo(Calce),
  montoCalculado: nulo(dinero),
});

/** GET /api/operaciones/:id/notas */
export const Nota = z.object({
  id,
  operacionId: id,
  tipo: z.enum(["REDONDEO", "COMENTARIO"]),
  calce: nulo(Calce),
  montoCalculado: nulo(dinero),
  texto: z.string(),
  usuarioId: id,
  creadaEn: fecha,
});

export type EntradaHistorico = z.input<typeof entradaHistorico>;
export type SimulacionHistorico = z.infer<typeof SimulacionHistorico>;
export type ImportacionHistorico = z.infer<typeof ImportacionHistorico>;
export type Lote = z.infer<typeof Lote>;
export type RechazoHistorico = z.infer<typeof RechazoHistorico>;
export type CanjeHistorico = z.infer<typeof CanjeHistorico>;
export type PorRevisar = z.infer<typeof PorRevisar>;
export type Nota = z.infer<typeof Nota>;
export type Calce = z.infer<typeof Calce>;
/** Lo que manda la API (los mocks lo arman así). */
export type SimulacionHistoricoApi = z.input<typeof SimulacionHistorico>;
export type LoteApi = z.input<typeof Lote>;
export type RechazoHistoricoApi = z.input<typeof RechazoHistorico>;
export type PorRevisarApi = z.input<typeof PorRevisar>;
export type NotaApi = z.input<typeof Nota>;

export const RUTAS = {
  yo: "/api/yo",
  entrar: "/api/auth/sign-in/email",
  salir: "/api/auth/sign-out",
  cambiarContrasena: "/api/auth/change-password",
  pizarra: "/api/pizarra",
  cotizaciones: "/api/cotizaciones",
  previsualizar: "/api/operaciones/previsualizar",
  operaciones: "/api/operaciones",
  operacion: (id: number) => `/api/operaciones/${id}`,
  confirmar: (id: number) => `/api/operaciones/${id}/confirmar`,
  reversar: (id: number) => `/api/operaciones/${id}/reversar`,
  turnos: "/api/turnos",
  cerrarTurno: (id: number) => `/api/turnos/${id}/cerrar`,
  arqueo: (id: number) => `/api/turnos/${id}/arqueo`,
  saldos: "/api/saldos",
  movimientos: "/api/caja/movimientos",
  ajustes: "/api/caja/ajustes",
  gastos: "/api/gastos",
  reversarGasto: (id: number) => `/api/gastos/${id}/reversar`,
  clientes: "/api/clientes",
  cliente: (id: number) => `/api/clientes/${id}`,
  resumen: "/api/resumen",
  cuentas: "/api/cuentas-cliente",
  usuarios: "/api/usuarios",
  usuario: (id: number) => `/api/usuarios/${id}`,
  contrasena: (id: number) => `/api/usuarios/${id}/contrasena`,
  auditoria: "/api/auditoria",
  registro: "/api/registro",
  misOperaciones: "/api/mi/operaciones",
  miFicha: "/api/mi/ficha",
  verificarCuenta: (id: number) => `/api/cuentas-cliente/${id}/verificar`,
  rechazarCuenta: (id: number) => `/api/cuentas-cliente/${id}/rechazar`,
  catalogo: "/api/catalogo",
  simularHistorico: "/api/historico/simular",
  historico: "/api/historico",
  lotes: "/api/historico/lotes",
  lote: (id: number) => `/api/historico/lotes/${id}`,
  porRevisar: "/api/operaciones/por-revisar",
  notas: (id: number) => `/api/operaciones/${id}/notas`,
} as const;

// ---------------------------------------------------------------------------
// Tipos: z.output es lo que ve la pantalla; z.input, lo que manda la API (los mocks)

export type Moneda = z.infer<typeof Moneda>;
export type Divisa = z.infer<typeof Divisa>;
export type FilaPizarra = z.infer<typeof FilaPizarra>;
export type Operacion = z.infer<typeof Operacion>;
export type Vista = z.infer<typeof Vista>;
export type Turno = z.infer<typeof Turno>;
export type SaldoMoneda = z.infer<typeof SaldoMoneda>;
export type SaldoCaja = z.infer<typeof SaldoCaja>;
export type FilaArqueo = z.infer<typeof FilaArqueo>;
export type Cierre = z.infer<typeof Cierre>;
export type Movimiento = z.infer<typeof Movimiento>;
export type CategoriaGasto = z.infer<typeof CategoriaGasto>;
export type Gasto = z.infer<typeof Gasto>;
export type Cliente = z.output<typeof Cliente>;
export type ClienteApi = z.input<typeof Cliente>;
export type Parametros = z.infer<typeof Parametros>;
export type Catalogo = z.output<typeof Catalogo>;
export type CatalogoApi = z.input<typeof Catalogo>;
export type Resumen = z.output<typeof Resumen>;
export type ResumenApi = z.input<typeof Resumen>;
export type CuentaCliente = z.infer<typeof CuentaCliente>;
export type Usuario = z.infer<typeof Usuario>;
export type RegistroAuditoria = z.infer<typeof RegistroAuditoria>;
export type Yo = z.infer<typeof Yo>;
export type CuentaDelCliente = Extract<Yo, { tipo: "cliente" }>["cuenta"];
export type OperacionCliente = z.infer<typeof OperacionCliente>;
export type FichaCliente = z.infer<typeof FichaCliente>;
export type EntradaRegistro = z.input<typeof registroCliente>;
export type Sesion = z.infer<typeof Sesion>;
export type ErrorApi = z.infer<typeof ErrorApi>;

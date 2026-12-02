import { dividir, formatearMonto, formatearTasa } from "@atk/shared/dinero";
import { MAXIMO_EXCEL_BYTES } from "@atk/shared";
import { CheckCircleIcon, DownloadSimpleIcon, FileXlsIcon, ListChecksIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ErrorNegocio } from "../api/cliente.ts";
import {
  useCatalogo,
  useComentar,
  useImportarHistorico,
  useLote,
  useLotes,
  usePorRevisar,
  useSimularHistorico,
} from "../api/consultas.ts";
import { aBigint, type Calce, type Catalogo, type EntradaHistorico, type PorRevisar, type SimulacionHistorico } from "../api/esquemas.ts";
import { Aviso } from "../componentes/Aviso.tsx";
import { useCinta } from "../componentes/Cinta.tsx";
import { Divisa } from "../componentes/Divisa.tsx";
import { Sep } from "../componentes/Sep.tsx";
import { fechaEn, hora, pesos, tasa, TIPO, ZONA_CASA } from "../comun.ts";
import "../estilos/clientes.css";
import "../estilos/admin.css";
import "../estilos/historico.css";

// El histórico (RF-13, solo ADMIN): el Excel de cada mes entra en dos pasos.
// «Revisar» lee el archivo y muestra qué entraría, qué se rechaza y los
// redondeos que hay que confirmar, sin guardar nada; «Importar» lo guarda.
// Abajo, lo que quedó por aclarar y los lotes ya importados.

/** Cómo calzó el total (lo que sale) con monto × tasa, con su chip (el color nunca va solo). */
const CALCE: Record<Calce, { texto: string; clase: string; ayuda: string }> = {
  REDONDEO_LEGAL: { texto: "Ley 20.956", clase: "ok", ayuda: "Redondeado a la decena, como manda la ley para el efectivo" },
  REDONDEO_PESO: { texto: "A la unidad", clase: "obra", ayuda: "Redondeado al peso o al centavo, no a la decena" },
  DIFERENCIA: { texto: "No calza", clase: "rev", ayuda: "El total no sale de monto × tasa" },
};

/** Un monto en la moneda del total: «$1.250» si son pesos, «157,50 USD» si es divisa. */
function enMoneda(texto: string, moneda: string, base: string | undefined): string {
  return moneda === (base ?? "CLP") ? `$${texto}` : `${texto} ${moneda}`;
}

const CAMPOS = [
  ["id", "Id"],
  ["montoEntra", "Monto que entra"],
  ["monedaEntra", "Moneda que entra"],
  ["tasa", "Tasa"],
  ["montoSale", "Monto que sale"],
  ["monedaSale", "Moneda que sale"],
] as const;

type Columnas = Record<(typeof CAMPOS)[number][0], string>;

const COLUMNAS_POR_DEFECTO: Columnas = { id: "A", montoEntra: "B", monedaEntra: "C", tasa: "D", montoSale: "E", monedaSale: "F" };
const LETRAS = "ABCDEFGHIJKL".split("");

/** "2025-03-01" → "01-03-2025", como se escribe en la planilla. */
const fechaCorta = (iso: string) => iso.split("-").reverse().join("-");

const mensajeDe = (error: unknown, otro: string) => (error instanceof ErrorNegocio ? error.message : otro);

/** El archivo en base64 (la API solo recibe JSON). */
function leerBase64(archivo: File): Promise<string> {
  return new Promise((resolver, rechazar) => {
    const lector = new FileReader();
    lector.onload = () => resolver(String(lector.result).replace(/^data:[^,]*,/, ""));
    lector.onerror = () => rechazar(new ErrorNegocio("ARCHIVO_INVALIDO", "No se pudo leer el archivo"));
    lector.readAsDataURL(archivo);
  });
}

function decimalesDe(catalogo: Catalogo | undefined, codigo: string) {
  return catalogo?.divisas.find((d) => d.codigo === codigo) ?? { decimales: 2, decimalesTasa: 2, simbolo: "" };
}

export function Historico() {
  const catalogo = useCatalogo();
  const simular = useSimularHistorico();
  const importar = useImportarHistorico();
  const entradaArchivo = useRef<HTMLInputElement>(null);
  const ids = { archivo: useId(), caja: useId(), confirmo: useId(), confirmoCanjes: useId() };

  const [archivo, setArchivo] = useState<{ nombre: string; contenido: string } | null>(null);
  const [cajaId, setCajaId] = useState<number | null>(null);
  const [columnas, setColumnas] = useState<Columnas>(COLUMNAS_POR_DEFECTO);
  const [filaInicial, setFilaInicial] = useState("1");
  const [confirmo, setConfirmo] = useState(false);
  const [confirmoCanjes, setConfirmoCanjes] = useState(false);
  const [errorArchivo, setErrorArchivo] = useState<string | null>(null);
  const [hecho, setHecho] = useState<string | null>(null);

  const revision = simular.data ?? null;
  const filaInicialValida = /^[1-9]\d{0,4}$/.test(filaInicial);

  function entrada(a = archivo): EntradaHistorico | null {
    if (!a || !filaInicialValida) return null;
    return { ...a, mapeo: { ...columnas, filaInicial: Number(filaInicial) }, ...(cajaId === null ? {} : { cajaId }) };
  }

  /** Lo que cambie del archivo, la caja o las columnas deja vieja la revisión. */
  function olvidarRevision() {
    simular.reset();
    importar.reset();
    setConfirmo(false);
    setConfirmoCanjes(false);
  }

  function revisar(a = archivo) {
    const datos = entrada(a);
    if (!datos) return;
    setHecho(null);
    importar.reset();
    setConfirmo(false);
    setConfirmoCanjes(false);
    simular.mutate(datos);
  }

  async function elegir(lista: FileList | null) {
    const elegido = lista?.[0];
    if (!elegido) return;
    olvidarRevision();
    setHecho(null);
    if (elegido.size > MAXIMO_EXCEL_BYTES) {
      setArchivo(null);
      setErrorArchivo("El archivo supera los 7 MB. Un mes de operaciones pesa mucho menos: revise que sea el Excel correcto.");
      return;
    }
    setErrorArchivo(null);
    const leido = { nombre: elegido.name, contenido: await leerBase64(elegido) };
    setArchivo(leido);
    revisar(leido);
  }

  const requiereConfirmar = (revision?.porConfirmar.length ?? 0) > 0;
  const hayCanjes = (revision?.canjes.length ?? 0) > 0;
  const puedeImportar =
    revision !== null &&
    revision.yaImportado === null &&
    revision.operaciones.length + revision.canjes.length > 0 &&
    (!requiereConfirmar || confirmo) &&
    (!hayCanjes || confirmoCanjes) &&
    !simular.isPending &&
    !importar.isPending;

  function guardar() {
    const datos = entrada();
    if (!datos || !puedeImportar) return;
    importar.mutate(
      { ...datos, confirmarRedondeos: requiereConfirmar ? true : undefined, confirmarCanjes: hayCanjes ? true : undefined },
      {
        onSuccess: (r) => {
          const rechazadas = r.lote.filasRechazadas;
          setHecho(
            `Se importaron ${r.lote.filasImportadas} ${r.lote.filasImportadas === 1 ? "fila" : "filas"} de «${r.lote.archivoOrigen}» en el lote ${r.lote.id}.` +
              (rechazadas === 1 ? " 1 fila quedó rechazada: está en el lote." : rechazadas > 1 ? ` ${rechazadas} filas quedaron rechazadas: están en el lote.` : ""),
          );
          simular.reset();
          setArchivo(null);
          setConfirmo(false);
          setConfirmoCanjes(false);
          if (entradaArchivo.current) entradaArchivo.current.value = "";
        },
      },
    );
  }

  function descartar() {
    olvidarRevision();
    setArchivo(null);
    if (entradaArchivo.current) entradaArchivo.current.value = "";
  }

  const navegar = useNavigate();
  useCinta([
    {
      nombre: "Archivo",
      comandos: [
        { id: "elegir", etiqueta: "Elegir Excel", Icono: FileXlsIcon, grande: true, alPulsar: () => entradaArchivo.current?.click() },
        {
          id: "revisar",
          etiqueta: "Revisar de nuevo",
          Icono: MagnifyingGlassIcon,
          deshabilitado: archivo === null || simular.isPending,
          alPulsar: () => revisar(),
        },
        { id: "descartar", etiqueta: "Descartar", Icono: XIcon, deshabilitado: archivo === null, alPulsar: descartar },
      ],
      nota: revision ? [revision.archivo, textoImportar(revision.operaciones.length, revision.canjes.length).replace(/^Importar /, "")] : undefined,
    },
    {
      nombre: "Importar",
      comandos: [{ id: "importar", etiqueta: "Importar", Icono: DownloadSimpleIcon, grande: true, tono: "verde", deshabilitado: !puedeImportar, alPulsar: guardar }],
    },
    {
      nombre: "Ir a",
      comandos: [{ id: "auditoria", etiqueta: "Auditoría", Icono: ListChecksIcon, grande: true, alPulsar: () => void navegar("/auditoria?accion=IMPORTAR") }],
    },
  ]);

  const cajas = catalogo.data?.cajas ?? [];

  return (
    <div className="config admin historico">
      <header className="cartel-seccion gris">
        <div className="cartel-seccion-in">
          <div className="cartel-titulo">
            <h1>Histórico</h1>
            <p>El Excel de ventas de cada mes</p>
          </div>
        </div>
      </header>

      <p className="admin-hecho" aria-live="polite">
        {hecho && (
          <>
            <CheckCircleIcon size={16} weight="bold" aria-hidden="true" />
            {hecho}
          </>
        )}
      </p>

      <section className="panel" aria-labelledby="historico-archivo">
        <header>
          <h2 id="historico-archivo">Archivo del mes</h2>
          <p className="hint">Nada se guarda hasta importar</p>
        </header>
        <form
          className="historico-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            revisar();
          }}
        >
          <fieldset className="grupo historico-archivo">
            <legend>Excel y caja</legend>
            <label htmlFor={ids.archivo}>
              Excel (.xlsx, primera hoja)
              <input
                ref={entradaArchivo}
                id={ids.archivo}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => void elegir(e.target.files)}
              />
            </label>
            <label htmlFor={ids.caja}>
              Caja del lote
              <select
                id={ids.caja}
                value={cajaId ?? ""}
                onChange={(e) => {
                  setCajaId(e.target.value ? Number(e.target.value) : null);
                  olvidarRevision();
                }}
              >
                <option value="">{cajas[0] ? `${cajas[0].nombre} (principal)` : "La principal"}</option>
                {cajas.slice(1).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>

          <details className="historico-columnas">
            <summary>Columnas del Excel</summary>
            <fieldset className="grupo">
              <legend>Dónde está cada dato</legend>
              <div className="historico-mapeo">
                {CAMPOS.map(([campo, nombre]) => (
                  <label key={campo}>
                    {nombre}
                    <select
                      value={columnas[campo]}
                      onChange={(e) => {
                        setColumnas({ ...columnas, [campo]: e.target.value });
                        olvidarRevision();
                      }}
                    >
                      {LETRAS.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <label>
                  Primera fila con datos
                  <input
                    inputMode="numeric"
                    value={filaInicial}
                    aria-invalid={!filaInicialValida || undefined}
                    onChange={(e) => {
                      setFilaInicial(e.target.value.replace(/\D/g, ""));
                      olvidarRevision();
                    }}
                  />
                </label>
              </div>
              <p className="hint">Las filas de fecha (01-03-2025) abren cada día y pueden ir en cualquier columna.</p>
            </fieldset>
          </details>

          <div className="acciones">
            <button type="submit" className="btn" disabled={archivo === null || simular.isPending || !filaInicialValida}>
              <MagnifyingGlassIcon size={18} weight="bold" aria-hidden="true" />
              {simular.isPending ? "Revisando…" : "Revisar archivo"}
            </button>
          </div>
          {errorArchivo && (
            <Aviso tono="error" rol="alert">
              <p>{errorArchivo}</p>
            </Aviso>
          )}
          {simular.isError && (
            <Aviso tono="error" rol="alert">
              <p>{mensajeDe(simular.error, "No se pudo revisar el archivo.")}</p>
            </Aviso>
          )}
        </form>
      </section>

      {simular.isPending && <div className="esqueleto historico-esqueleto" aria-hidden="true" />}

      {revision && (
        <Revision
          revision={revision}
          catalogo={catalogo.data}
          confirmo={confirmo}
          setConfirmo={setConfirmo}
          idConfirmo={ids.confirmo}
          confirmoCanjes={confirmoCanjes}
          setConfirmoCanjes={setConfirmoCanjes}
          idConfirmoCanjes={ids.confirmoCanjes}
          puedeImportar={puedeImportar}
          importando={importar.isPending}
          errorImportar={importar.isError ? mensajeDe(importar.error, "No se pudo importar el archivo.") : null}
          alImportar={guardar}
          alDescartar={descartar}
        />
      )}

      <PorRevisarPanel catalogo={catalogo.data} />
      <Lotes cajas={cajas} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// La revisión del archivo

function Revision(p: {
  revision: SimulacionHistorico;
  catalogo: Catalogo | undefined;
  confirmo: boolean;
  setConfirmo: (v: boolean) => void;
  idConfirmo: string;
  confirmoCanjes: boolean;
  setConfirmoCanjes: (v: boolean) => void;
  idConfirmoCanjes: string;
  puedeImportar: boolean;
  importando: boolean;
  errorImportar: string | null;
  alImportar: () => void;
  alDescartar: () => void;
}) {
  const r = p.revision;
  const base = p.catalogo?.monedaBase.decimales ?? 0;
  const codigoBase = p.catalogo?.monedaBase.codigo;
  const dias = r.dias.length > 0 ? `${fechaCorta(r.dias[0]!)} al ${fechaCorta(r.dias.at(-1)!)}` : "—";

  return (
    <section className="panel" aria-labelledby="historico-revision">
      <header>
        <h2 id="historico-revision">Revisión de «{r.archivo}»</h2>
        <p className="hint">
          {r.caja.nombre}
          <Sep />
          Sin guardar
        </p>
      </header>

      <dl className="historico-cifras">
        <Cifra rotulo="Filas leídas" valor={r.filasLeidas} />
        <Cifra rotulo="Operaciones" valor={r.operaciones.length} />
        <Cifra rotulo="Canjes" valor={r.canjes.length} />
        <Cifra rotulo="Por confirmar" valor={r.porConfirmar.length} />
        <Cifra rotulo="Rechazadas" valor={r.rechazos.length} />
        <Cifra rotulo="Días" valor={dias} />
      </dl>

      <div className="historico-avisos">
        {r.yaImportado && (
          <Aviso tono="error" rol="alert">
            <p>
              Este archivo ya se importó en el lote {r.yaImportado.id} («{r.yaImportado.archivoOrigen}»). Para corregir filas
              rechazadas, suba el Excel corregido: lo ya importado ese mes se rechaza como repetido.
            </p>
          </Aviso>
        )}
        {r.avisos.map((a) => (
          <Aviso key={a} tono="advertencia" rol="status">
            <p>{a}</p>
          </Aviso>
        ))}
      </div>

      <Subpanel titulo="Totales para conciliar" id="historico-totales" nota="Compárelos con los totales del Excel">
        {r.totales.length === 0 ? (
          <p className="admin-vacio">Ninguna operación válida.</p>
        ) : (
          <div className="admin-tabla">
            <table aria-labelledby="historico-totales">
              <thead>
                <tr>
                  <th scope="col">Divisa</th>
                  <th scope="col" className="r">Compras</th>
                  <th scope="col" className="r">Divisa comprada</th>
                  <th scope="col" className="r">Pesos pagados</th>
                  <th scope="col" className="r">Ventas</th>
                  <th scope="col" className="r">Divisa vendida</th>
                  <th scope="col" className="r">Pesos cobrados</th>
                </tr>
              </thead>
              <tbody>
                {r.totales.map((t) => {
                  const { decimales } = decimalesDe(p.catalogo, t.monedaCodigo);
                  return (
                    <tr key={t.monedaCodigo}>
                      <td>
                        <Divisa codigo={t.monedaCodigo} />
                      </td>
                      <td className="r num">{t.compras}</td>
                      <td className="r num">{formatearMonto(aBigint(t.divisaComprada), decimales)}</td>
                      <td className="r num">{pesos(aBigint(t.basePagada), base)}</td>
                      <td className="r num">{t.ventas}</td>
                      <td className="r num">{formatearMonto(aBigint(t.divisaVendida), decimales)}</td>
                      <td className="r num">{pesos(aBigint(t.baseCobrada), base)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Subpanel>

      {r.porConfirmar.length > 0 && (
        <Subpanel titulo="Redondeos por confirmar" id="historico-redondeos" nota="Cada uno queda con una nota para su seguimiento">
          <div className="admin-tabla">
            <table aria-labelledby="historico-redondeos">
              <thead>
                <tr>
                  <th scope="col" className="r">Fila</th>
                  <th scope="col">Id</th>
                  <th scope="col">Fecha</th>
                  <th scope="col">Divisa</th>
                  <th scope="col" className="r">El Excel dice</th>
                  <th scope="col" className="r">Monto × tasa</th>
                  <th scope="col" className="r">Se registra</th>
                  <th scope="col">Calce</th>
                </tr>
              </thead>
              <tbody>
                {r.porConfirmar.map((o) => (
                  <tr key={o.fila}>
                    <td className="r num">{o.fila}</td>
                    <td className="num">{o.idOrigen}</td>
                    <td className="num">{fechaCorta(o.fecha)}</td>
                    <td>
                      <Divisa codigo={o.monedaCodigo} />
                    </td>
                    <td className="r num">{o.totalEscrito === null ? "Sin total" : enMoneda(o.totalEscrito, o.monedaTotal, codigoBase)}</td>
                    <td className="r num">{enMoneda(o.totalExacto, o.monedaTotal, codigoBase)}</td>
                    <td className="r num">
                      {enMoneda(formatearMonto(aBigint(o.tipo === "COMPRA" ? o.montoBase : o.montoDivisa), o.decimalesTotal), o.monedaTotal, codigoBase)}
                    </td>
                    <td>
                      <ChipCalce calce={o.calce} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="historico-confirmo">
            <Aviso tono="advertencia">
              <label htmlFor={p.idConfirmo} className="historico-check">
                <input id={p.idConfirmo} type="checkbox" checked={p.confirmo} onChange={(e) => p.setConfirmo(e.target.checked)} />
                {r.porConfirmar.length === 1 ? "Revisé el redondeo y lo confirmo" : `Revisé los ${r.porConfirmar.length} redondeos y los confirmo`}
              </label>
            </Aviso>
          </div>
        </Subpanel>
      )}

      {r.canjes.length > 0 && (
        <Subpanel
          titulo="Canjes entre divisas"
          id="historico-canjes"
          nota="Cada uno entra como una compra y una venta por los mismos pesos, estimados con los precios del archivo"
        >
          <div className="admin-tabla">
            <table aria-labelledby="historico-canjes">
              <thead>
                <tr>
                  <th scope="col" className="r">Fila</th>
                  <th scope="col">Id</th>
                  <th scope="col">Fecha</th>
                  <th scope="col" className="r">Entra</th>
                  <th scope="col" className="r">Tasa</th>
                  <th scope="col" className="r">Sale</th>
                  <th scope="col" className="r">Pesos de cada parte</th>
                  <th scope="col" className="r">Compra a</th>
                  <th scope="col" className="r">Venta a</th>
                  <th scope="col">Precio tomado de</th>
                </tr>
              </thead>
              <tbody>
                {r.canjes.map((c) => (
                  <tr key={c.fila}>
                    <td className="r num">{c.fila}</td>
                    <td className="num">{c.idOrigen}</td>
                    <td className="num">{fechaCorta(c.fecha)}</td>
                    <td className="r num">
                      {formatearMonto(aBigint(c.montoEntra), c.decimalesEntra)} <Divisa codigo={c.monedaEntra} />
                    </td>
                    <td className="r num">{formatearTasa(aBigint(c.tasaE6), 0)}</td>
                    <td className="r num">
                      {formatearMonto(aBigint(c.montoSale), c.decimalesSale)} <Divisa codigo={c.monedaSale} />
                      {c.calce !== "EXACTO" && (
                        <>
                          {" "}
                          <ChipCalce calce={c.calce} />
                        </>
                      )}
                    </td>
                    <td className="r num">{pesos(aBigint(c.montoBase), base)}</td>
                    <td className="r num">{precioCorto(c.precioCompraE6)}</td>
                    <td className="r num">{precioCorto(c.precioVentaE6)}</td>
                    <td>{c.fuente}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="historico-confirmo">
            <Aviso tono="advertencia">
              <label htmlFor={p.idConfirmoCanjes} className="historico-check">
                <input id={p.idConfirmoCanjes} type="checkbox" checked={p.confirmoCanjes} onChange={(e) => p.setConfirmoCanjes(e.target.checked)} />
                {r.canjes.length === 1 ? "Revisé cómo se valoró el canje y lo confirmo" : `Revisé cómo se valoraron los ${r.canjes.length} canjes y los confirmo`}
              </label>
            </Aviso>
          </div>
        </Subpanel>
      )}

      {r.rechazos.length > 0 && (
        <Subpanel titulo="Filas rechazadas" id="historico-rechazos" nota="No entran: corríjalas en el Excel y vuelva a subirlo">
          <TablaRechazos rechazos={r.rechazos} etiqueta="historico-rechazos" />
        </Subpanel>
      )}

      <div className="historico-pie">
        {p.errorImportar && (
          <Aviso tono="error" rol="alert">
            <p>{p.errorImportar}</p>
          </Aviso>
        )}
        <div className="acciones">
          <button type="button" className="btn prim" disabled={!p.puedeImportar} onClick={p.alImportar}>
            <DownloadSimpleIcon size={18} weight="bold" aria-hidden="true" />
            {p.importando ? "Importando…" : textoImportar(r.operaciones.length, r.canjes.length)}
          </button>
          <button type="button" className="btn" onClick={p.alDescartar}>
            Descartar
          </button>
        </div>
      </div>
    </section>
  );
}

/** Un precio ×10^6 con dos decimales, solo para mostrar (se guarda completo). */
const precioCorto = (e6: string) => formatearMonto(dividir(aBigint(e6), 10_000n, "CERCANO"), 2);

function textoImportar(operaciones: number, canjes: number): string {
  const ops = `${operaciones} ${operaciones === 1 ? "operación" : "operaciones"}`;
  return canjes === 0 ? `Importar ${ops}` : `Importar ${ops} y ${canjes} ${canjes === 1 ? "canje" : "canjes"}`;
}

function Cifra({ rotulo, valor }: { rotulo: string; valor: ReactNode }) {
  return (
    <div>
      <dt>{rotulo}</dt>
      <dd className="num">{valor}</dd>
    </div>
  );
}

function Subpanel({ titulo, id, nota, children }: { titulo: string; id: string; nota?: string; children: ReactNode }) {
  return (
    <div className="historico-sub">
      <h3 id={id}>{titulo}</h3>
      {nota && <p className="hint">{nota}</p>}
      {children}
    </div>
  );
}

function ChipCalce({ calce }: { calce: Calce | null }) {
  if (calce === null) return null;
  const c = CALCE[calce];
  return (
    <span className={`est ${c.clase}`} title={c.ayuda}>
      {c.texto}
    </span>
  );
}

function TablaRechazos({ rechazos, etiqueta }: { rechazos: SimulacionHistorico["rechazos"]; etiqueta: string }) {
  return (
    <div className="admin-tabla">
      <table aria-labelledby={etiqueta}>
        <thead>
          <tr>
            <th scope="col" className="r">Fila</th>
            <th scope="col">Causa</th>
            <th scope="col">Lo que decía</th>
          </tr>
        </thead>
        <tbody>
          {rechazos.map((r) => (
            <tr key={r.fila}>
              <td className="r num">{r.fila}</td>
              <td className="historico-causa">{r.causa}</td>
              <td className="num historico-datos">
                {Object.values(r.datos ?? {})
                  .map((v) => v ?? "·")
                  .join(" / ")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lo que quedó por aclarar

function PorRevisarPanel({ catalogo }: { catalogo: Catalogo | undefined }) {
  const lista = usePorRevisar();
  const filas = lista.data ?? [];
  return (
    <section className="panel" aria-labelledby="historico-por-revisar">
      <header>
        <h2 id="historico-por-revisar">Por revisar</h2>
        <p className="hint">Redondeos importados sin comentario</p>
      </header>
      {lista.isError ? (
        <div className="clientes-estado">
          <Aviso tono="error" rol="alert">
            <p>{mensajeDe(lista.error, "No se pudo leer lo pendiente.")}</p>
          </Aviso>
        </div>
      ) : lista.isSuccess && filas.length === 0 ? (
        <p className="admin-vacio">Nada pendiente: todos los redondeos tienen su comentario.</p>
      ) : (
        <div className="admin-tabla">
          <table aria-labelledby="historico-por-revisar" aria-busy={lista.isFetching || undefined}>
            <thead>
              <tr>
                <th scope="col">Fecha</th>
                <th scope="col">Id</th>
                <th scope="col">Operación</th>
                <th scope="col" className="r">Se registró</th>
                <th scope="col" className="r">Monto × tasa</th>
                <th scope="col">Calce</th>
                <th scope="col">Comentario</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((op) => (
                <FilaPorRevisar key={op.id} op={op} catalogo={catalogo} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FilaPorRevisar({ op, catalogo }: { op: PorRevisar; catalogo: Catalogo | undefined }) {
  const comentar = useComentar();
  const [texto, setTexto] = useState("");
  const base = catalogo?.monedaBase.decimales ?? 0;
  const divisa = decimalesDe(catalogo, op.monedaCodigo);
  const venta = op.tipo === "VENTA";
  const enDivisa = (monto: bigint) => `${formatearMonto(monto, divisa.decimales)} ${op.monedaCodigo}`;
  const campo = useId();

  function enviar(e: FormEvent) {
    e.preventDefault();
    if (texto.trim() === "") return;
    comentar.mutate({ operacionId: op.id, texto: texto.trim() });
  }

  return (
    <tr>
      <td className="num">{fechaCorta(fechaEn(new Date(op.realizadaEn), ZONA_CASA))}</td>
      <td className="num">{op.idOrigen ?? `#${op.id}`}</td>
      <td>
        {TIPO[op.tipo]} <span className="num">{formatearMonto(aBigint(op.montoDivisa), divisa.decimales)}</span> <Divisa codigo={op.monedaCodigo} />
        <span className="historico-tasa num"> a {tasa(op.tasaAplicadaE6, divisa.decimalesTasa)}</span>
      </td>
      {/* El total es lo que salió: pesos en una compra, la divisa en una venta */}
      <td className="r num">{venta ? enDivisa(aBigint(op.montoDivisa)) : pesos(aBigint(op.montoBase), base)}</td>
      <td className="r num">{op.montoCalculado === null ? "—" : venta ? enDivisa(aBigint(op.montoCalculado)) : pesos(aBigint(op.montoCalculado), base)}</td>
      <td>
        <ChipCalce calce={op.calce} />
      </td>
      <td>
        <form className="historico-comentar" onSubmit={enviar}>
          <label htmlFor={campo} className="oculto">
            Comentario de la operación {op.idOrigen ?? op.id}
          </label>
          <input
            id={campo}
            value={texto}
            maxLength={1000}
            placeholder="Por qué se cobró así"
            title={op.nota}
            onChange={(e) => setTexto(e.target.value)}
          />
          <button type="submit" className="btn" disabled={texto.trim() === "" || comentar.isPending}>
            Guardar
          </button>
        </form>
        {comentar.isError && <p className="error-campo">{mensajeDe(comentar.error, "No se pudo guardar.")}</p>}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Los lotes importados

function Lotes({ cajas }: { cajas: { id: number; nombre: string }[] }) {
  const lotes = useLotes();
  const [elegido, setElegido] = useState<number | null>(null);
  const detalle = useLote(elegido);
  const lista = lotes.data ?? [];
  const nombreCaja = new Map(cajas.map((c) => [c.id, c.nombre]));

  return (
    <section className="panel" aria-labelledby="historico-lotes">
      <header>
        <h2 id="historico-lotes">Lotes importados</h2>
        <p className="hint">El más reciente arriba</p>
      </header>
      {lotes.isError ? (
        <div className="clientes-estado">
          <Aviso tono="error" rol="alert">
            <p>{mensajeDe(lotes.error, "No se pudieron leer los lotes.")}</p>
          </Aviso>
        </div>
      ) : lotes.isSuccess && lista.length === 0 ? (
        <p className="admin-vacio">Todavía no se importa ningún mes.</p>
      ) : (
        <div className="admin-tabla">
          <table aria-labelledby="historico-lotes">
            <thead>
              <tr>
                <th scope="col" className="r">Lote</th>
                <th scope="col">Archivo</th>
                <th scope="col">Caja</th>
                <th scope="col">Importado</th>
                <th scope="col" className="r">Leídas</th>
                <th scope="col" className="r">Importadas</th>
                <th scope="col" className="r">Rechazadas</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((l) => (
                <tr key={l.id} className={l.id === elegido ? "elegido" : undefined}>
                  <td className="r num">{l.id}</td>
                  <td>{l.archivoOrigen}</td>
                  <td>{nombreCaja.get(l.cajaId) ?? `Caja ${l.cajaId}`}</td>
                  <td className="admin-cuando">
                    <span className="num">{fechaCorta(fechaEn(new Date(l.importadoEn), ZONA_CASA))}</span>
                    <span>{hora(l.importadoEn, ZONA_CASA)}</span>
                  </td>
                  <td className="r num">{l.filasLeidas}</td>
                  <td className="r num">{l.filasImportadas}</td>
                  <td className="r">
                    {l.filasRechazadas === 0 ? (
                      <span className="num">0</span>
                    ) : (
                      <button
                        type="button"
                        className="enlace num"
                        aria-expanded={l.id === elegido}
                        onClick={() => setElegido(l.id === elegido ? null : l.id)}
                      >
                        {l.filasRechazadas} · {l.id === elegido ? "Ocultar" : "Ver"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {elegido !== null && detalle.data && (
        <Subpanel titulo={`Rechazos del lote ${elegido}`} id="historico-rechazos-lote">
          <TablaRechazos rechazos={detalle.data.rechazos} etiqueta="historico-rechazos-lote" />
        </Subpanel>
      )}
    </section>
  );
}

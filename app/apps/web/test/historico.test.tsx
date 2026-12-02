import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { rutas } from "../src/app.tsx";
import { estadoPrueba } from "./preparar.ts";
import { Proveedores } from "./proveedores.tsx";

function montar(entrada: string) {
  const router = createMemoryRouter(rutas, { initialEntries: [entrada] });
  render(
    <Proveedores>
      <RouterProvider router={router} />
    </Proveedores>,
  );
  return { router, u: userEvent.setup() };
}

const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const archivo = (nombre = "octubre.xlsx", contenido = "PK excel de octubre") => new File([contenido], nombre, { type: EXCEL });

describe("RF-13: Histórico (solo ADMIN)", () => {
  it("el admin ve la pestaña Histórico", async () => {
    montar("/ventanilla");
    const riel = screen.getByRole("navigation", { name: "Secciones" });
    expect(await within(riel).findByRole("link", { name: "Histórico" })).toBeInTheDocument();
  });

  it("revisa el Excel, pide confirmar los redondeos, importa y deja la operación por revisar", async () => {
    const { u } = montar("/historico");
    await u.upload(await screen.findByLabelText("Excel (.xlsx, primera hoja)"), archivo());

    const revision = await screen.findByRole("region", { name: "Revisión de «octubre.xlsx»" });
    expect(within(revision).getByText("Filas leídas").nextSibling).toHaveTextContent("5");
    expect(within(revision).getByText("01-10-2026 al 03-10-2026")).toBeInTheDocument();

    // Totales para conciliar: dos compras por $48.750 y una venta por $47.500
    const totales = within(revision).getByRole("table", { name: "Totales para conciliar" });
    expect(within(totales).getByText("$48.750")).toBeInTheDocument();
    expect(within(totales).getByText("51,32")).toBeInTheDocument();

    // El redondeo: el Excel dice $1.250 y divisa × tasa da $1.254
    const redondeos = within(revision).getByRole("table", { name: "Redondeos por confirmar" });
    expect(within(redondeos).getByText("$1.254")).toBeInTheDocument();
    expect(within(redondeos).getByText("Ley 20.956")).toBeInTheDocument();

    const rechazos = within(revision).getByRole("table", { name: "Filas rechazadas" });
    expect(within(rechazos).getByText("La divisa GBP no está habilitada en la casa")).toBeInTheDocument();

    // El canje: US$ 100 → € 92, las dos partes por $95.000
    const canjes = within(revision).getByRole("table", { name: "Canjes entre divisas" });
    expect(within(canjes).getByText("$95.000")).toBeInTheDocument();
    expect(within(canjes).getByText("compras de USD del 01-10-2026 (el día más cercano)")).toBeInTheDocument();

    // Sin confirmar los redondeos y los canjes no se importa
    const importar = within(revision).getByRole("button", { name: "Importar 3 operaciones y 1 canje" });
    expect(importar).toBeDisabled();
    await u.click(within(revision).getByLabelText("Revisé el redondeo y lo confirmo"));
    expect(importar).toBeDisabled();
    await u.click(within(revision).getByLabelText("Revisé cómo se valoró el canje y lo confirmo"));
    await u.click(importar);

    expect(await screen.findByText(/Se importaron 4 filas de «octubre.xlsx» en el lote 1\. 1 fila quedó rechazada: está en el lote/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Revisión de/ })).not.toBeInTheDocument();

    const lotes = await screen.findByRole("table", { name: "Lotes importados" });
    await u.click(await within(lotes).findByRole("button", { name: "1 · Ver" }));
    expect(await screen.findByRole("table", { name: "Rechazos del lote 1" })).toHaveTextContent("GBP");

    // Por revisar: se comenta y sale de la lista
    const pendientes = await screen.findByRole("table", { name: "Por revisar" });
    const campo = await within(pendientes).findByLabelText("Comentario de la operación 3");
    await u.type(campo, "Se cobró redondeado a la decena");
    await u.click(within(pendientes).getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Nada pendiente: todos los redondeos tienen su comentario.")).toBeInTheDocument();
    expect(estadoPrueba.historico.notas.map((n) => n.tipo)).toEqual(["REDONDEO", "COMENTARIO"]);
  });

  it("un archivo ya importado se avisa y no se puede importar de nuevo", async () => {
    const { u } = montar("/historico");
    const entrada = await screen.findByLabelText("Excel (.xlsx, primera hoja)");
    await u.upload(entrada, archivo());
    const revision = await screen.findByRole("region", { name: "Revisión de «octubre.xlsx»" });
    await u.click(within(revision).getByLabelText("Revisé el redondeo y lo confirmo"));
    await u.click(within(revision).getByLabelText("Revisé cómo se valoró el canje y lo confirmo"));
    await u.click(within(revision).getByRole("button", { name: "Importar 3 operaciones y 1 canje" }));
    await screen.findByText(/Se importaron 4 filas/);

    await u.upload(entrada, archivo("octubre-copia.xlsx"));
    const otra = await screen.findByRole("region", { name: "Revisión de «octubre-copia.xlsx»" });
    expect(within(otra).getByRole("alert")).toHaveTextContent("Este archivo ya se importó en el lote 1 («octubre.xlsx»)");
    await u.click(within(otra).getByLabelText("Revisé el redondeo y lo confirmo"));
    await u.click(within(otra).getByLabelText("Revisé cómo se valoró el canje y lo confirmo"));
    expect(within(otra).getByRole("button", { name: "Importar 3 operaciones y 1 canje" })).toBeDisabled();
  });

  it("descartar limpia la revisión sin guardar nada", async () => {
    const { u } = montar("/historico");
    await u.upload(await screen.findByLabelText("Excel (.xlsx, primera hoja)"), archivo());
    const revision = await screen.findByRole("region", { name: "Revisión de «octubre.xlsx»" });
    await u.click(within(revision).getByRole("button", { name: "Descartar" }));
    expect(screen.queryByRole("region", { name: /Revisión de/ })).not.toBeInTheDocument();
    expect(estadoPrueba.historico.lotes).toEqual([]);
  });
});

describe("RF-13: Histórico para otros roles", () => {
  it("el cajero no entra a /historico", async () => {
    if (estadoPrueba.sesion) estadoPrueba.sesion = { ...estadoPrueba.sesion, rol: "CAJERO" };
    const { router } = montar("/historico");
    await waitFor(() => expect(router.state.location.pathname).toBe("/ventanilla"));
    const riel = screen.getByRole("navigation", { name: "Secciones" });
    expect(within(riel).queryByRole("link", { name: "Histórico" })).not.toBeInTheDocument();
  });
});


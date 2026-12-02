import { describe, expect, it } from "vitest";
import { codigoMoneda, valorarCanjes, leerFecha, leerHistorico, MAPEO_POR_DEFECTO, textoDeNota, textoNumerico, type Celda, type FilaExcel } from "../../src/dominio/historico.ts";

const MONEDAS = {
  base: { codigo: "CLP", decimales: 0 },
  divisas: new Map([
    ["USD", 2],
    ["EUR", 2],
    ["ARS", 2],
  ]),
};

/** Filas desde la 1, cada una con sus casillas A, B, C... */
function hoja(...filas: Celda[][]): FilaExcel[] {
  return filas.map((celdas, i) => ({
    numero: i + 1,
    celdas: Object.fromEntries(celdas.map((c, j) => [String.fromCharCode(65 + j), c])),
  }));
}

const leer = (...filas: Celda[][]) => leerHistorico(hoja(...filas), MAPEO_POR_DEFECTO, MONEDAS);

describe("RF-13: leerFecha", () => {
  it.each([
    ["01-11-2026", "2026-11-01"],
    ["1/11/2026", "2026-11-01"],
    ["01.11.26", "2026-11-01"],
    ["2026-11-01", "2026-11-01"],
    ["FECHA: 01/12/2026", "2026-12-01"], // como la escribe la planilla de la casa
    ["Día 1-12-2026", "2026-12-01"],
    [new Date(Date.UTC(2026, 10, 1)), "2026-11-01"], // casilla de fecha de Excel
    ["31-02-2026", null], // no existe
    ["17", null],
    [17, null],
    [null, null],
  ] as const)("%s → %s", (celda, esperado) => {
    expect(leerFecha(celda)).toBe(esperado);
  });
});

describe("RF-13: textoNumerico", () => {
  it.each([
    [47500, "47500"],
    [950.5, "950.5"],
    ["47.500", "47500"], // texto chileno: punto de miles
    ["1.234.567,89", "1234567.89"],
    ["950,5", "950.5"],
    ["$ 47.500", "47500"],
    ["950.5", "950.5"], // un solo punto que no separa miles: decimal
  ] as const)("%s → %s", (celda, esperado) => {
    expect(textoNumerico(celda, "x")).toBe(esperado);
  });
});

describe("RF-13: leerHistorico", () => {
  it("lee el ejemplo del cliente: 50 USD a 950 → $47.500, una COMPRA", () => {
    const { operaciones, rechazos, dias } = leer(["01-11-2026"], [17, 50, "usd", 950, 47500, "clp"]);
    expect(rechazos).toEqual([]);
    expect(dias).toEqual(["2026-11-01"]);
    expect(operaciones).toEqual([
      expect.objectContaining({
        fila: 2,
        fecha: "2026-11-01",
        idOrigen: "17",
        tipo: "COMPRA",
        monedaCodigo: "USD",
        montoDivisa: 5_000n,
        tasaE6: 950_000_000n,
        montoBase: 47_500n,
        calce: "EXACTO",
      }),
    ]);
  });

  it("entran pesos y sale divisa: una VENTA, con la tasa en divisa por peso", () => {
    // $150.000 × 0,00105 = US$ 157,50; el precio que guarda la operación es $952,380952 por dólar
    const { operaciones } = leer(["01-11-2026"], [18, 150000, "CLP", "0,00105", "157,5", "USD"]);
    expect(operaciones[0]).toMatchObject({
      tipo: "VENTA",
      monedaCodigo: "USD",
      montoDivisa: 15_750n,
      montoBase: 150_000n,
      tasaE6: 952_380_952n,
      calce: "EXACTO",
      monedaTotal: "USD",
    });
  });

  it("la fila de fecha al cerrar el día abre el siguiente", () => {
    const { operaciones, dias } = leer(
      ["01-11-2026"],
      [1, 50, "USD", 950, 47500, "CLP"],
      ["02-11-2026"],
      [2, 10, "USD", 951, 9510, "CLP"],
      ["03-11-2026"], // la fecha del final del último día
    );
    expect(operaciones.map((o) => [o.idOrigen, o.fecha])).toEqual([
      ["1", "2026-11-01"],
      ["2", "2026-11-02"],
    ]);
    expect(dias).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
  });

  it("ignora filas vacías y las anteriores a la fila inicial", () => {
    const filas = hoja(["ID", "ENTRA", "MONEDA", "TASA", "SALE", "MONEDA"], ["01-11-2026"], [], [1, 50, "USD", 950, 47500, "CLP"]);
    const { operaciones, rechazos } = leerHistorico(filas, { ...MAPEO_POR_DEFECTO, filaInicial: 2 }, MONEDAS);
    expect(rechazos).toEqual([]);
    expect(operaciones).toHaveLength(1);
  });

  it("respeta otro mapeo de columnas", () => {
    const filas = hoja(["01-11-2026"], ["USD", 50, 950, "CLP", 47500, 9]);
    const mapeo = { id: "F", monedaEntra: "A", montoEntra: "B", tasa: "C", monedaSale: "D", montoSale: "E", filaInicial: 1 };
    expect(leerHistorico(filas, mapeo, MONEDAS).operaciones[0]).toMatchObject({ idOrigen: "9", montoDivisa: 5_000n, montoBase: 47_500n });
  });

  describe("redondeos", () => {
    it("1.254 escrito como 1.250: redondeo legal", () => {
      // US$ 1,32 × 950 = 1.254
      const { operaciones } = leer(["01-11-2026"], [1, "1,32", "USD", 950, 1250, "CLP"]);
      expect(operaciones[0]).toMatchObject({ calce: "REDONDEO_LEGAL", montoBase: 1_250n, montoCalculado: 1_254n });
    });

    it("pesos con fracción (100,1 con pesos argentinos) se guardan con el redondeo legal", () => {
      // AR$ 100 × 1,001 = $100,1
      const { operaciones } = leer(["01-11-2026"], [1, 100, "ARS", "1,001", "100,1", "CLP"]);
      expect(operaciones[0]).toMatchObject({ montoBase: 100n, calce: "REDONDEO_LEGAL", totalEscrito: "100,1" });
    });

    it("un total que no calza queda marcado, no rechazado", () => {
      const { operaciones, rechazos } = leer(["01-11-2026"], [1, 50, "USD", 950, 47000, "CLP"]);
      expect(rechazos).toEqual([]);
      expect(operaciones[0]).toMatchObject({ calce: "DIFERENCIA", montoBase: 47_000n, montoCalculado: 47_500n });
    });
  });

  describe("rechazos, con su causa", () => {
    it.each([
      ["sin id", [null, 50, "USD", 950, 47500, "CLP"], "Falta el id"],
      ["sin tasa", [1, 50, "USD", null, 47500, "CLP"], "Falta la tasa"],
      ["divisa no habilitada", [1, 50, "GBP", 1200, 60000, "CLP"], "GBP no está habilitada"],
      ["canje sin precios para valorarlo", [1, 50, "USD", 1, 50, "ARS"], "no hay compras de USD ni ventas de ARS con pesos en el archivo"],
      ["la misma moneda", [1, 50, "USD", 1, 50, "USD"], "misma moneda"],
      ["monto que no es número", [1, "cincuenta", "USD", 950, 47500, "CLP"], "no es un número"],
      ["centavos de más", [1, "50,555", "USD", 950, 48027, "CLP"], "más de 2 decimales"],
      ["pesos con fracción en una venta", [1, "1000,5", "CLP", "0,001", 1, "USD"], "más de 0 decimales"],
      ["monto cero", [1, 0, "USD", 950, 0, "CLP"], "mayor que cero"],
    ] as const)("%s", (_nombre, fila, causa) => {
      const { operaciones, rechazos } = leer(["01-11-2026"], [...fila]);
      expect(operaciones).toEqual([]);
      expect(rechazos).toEqual([expect.objectContaining({ fila: 2, causa: expect.stringContaining(causa) })]);
    });

    it("una operación antes de la primera fecha", () => {
      const { rechazos } = leer([1, 50, "USD", 950, 47500, "CLP"], ["01-11-2026"]);
      expect(rechazos[0]).toMatchObject({ fila: 1, causa: expect.stringContaining("antes de la primera fila de fecha") });
    });

    it("un id repetido: la segunda fila", () => {
      const { operaciones, rechazos } = leer(["01-11-2026"], [7, 50, "USD", 950, 47500, "CLP"], [7, 10, "USD", 950, 9500, "CLP"]);
      expect(operaciones).toHaveLength(1);
      expect(rechazos[0]).toMatchObject({ fila: 3, causa: "El id 7 ya aparece en la fila 2" });
    });

    it("una fecha que retrocede se rechaza junto con las operaciones de su día", () => {
      const { operaciones, rechazos } = leer(
        ["05-11-2026"],
        [1, 50, "USD", 950, 47500, "CLP"],
        ["04-11-2026"],
        [2, 50, "USD", 950, 47500, "CLP"],
        ["06-11-2026"],
        [3, 50, "USD", 950, 47500, "CLP"],
      );
      expect(operaciones.map((o) => o.idOrigen)).toEqual(["1", "3"]);
      expect(rechazos.map((r) => [r.fila, r.causa])).toEqual([
        [3, "La fecha 2026-11-04 es anterior a la del día previo (2026-11-05)"],
        [4, "La fecha de su día (fila 3) fue rechazada"],
      ]);
    });

    it("el reporte guarda la fila original", () => {
      const { rechazos } = leer(["01-11-2026"], [1, 50, "GBP", 1200, 60000, "CLP"]);
      expect(rechazos[0]?.datos).toEqual({ id: "1", montoEntra: "50", monedaEntra: "GBP", tasa: "1200", montoSale: "60000", monedaSale: "CLP" });
    });
  });

  describe("la planilla de la casa (registro de ejemplo)", () => {
    it("salta el título, el encabezado de cada día y la fila «Total día:»", () => {
      const { operaciones, rechazos, dias } = leer(
        ["REGISTRO DE OPERACIONES DE CAMBIO DE DIVISAS"],
        [],
        ["FECHA: 01/12/2026"],
        ["ID", "Monto a cambiar", "Moneda por recibir", "Tasa de cambio", "Monto a recibir", "Moneda a dar"],
        [1, 10, "EURO", 1100, null, "CLP"],
        ["Total día:", "1 ops."],
        [],
        ["FECHA: 02/12/2026"],
        ["ID", "Monto a cambiar", "Moneda por recibir", "Tasa de cambio", "Monto a recibir", "Moneda a dar"],
        [2, 50, "DOLAR", 950, null, "CLP"],
        ["Total día:", null],
      );
      expect(rechazos).toEqual([]);
      expect(dias).toEqual(["2026-12-01", "2026-12-02"]);
      expect(operaciones.map((o) => [o.idOrigen, o.fecha, o.monedaCodigo, o.montoBase])).toEqual([
        ["1", "2026-12-01", "EUR", 11_000n],
        ["2", "2026-12-02", "USD", 47_500n],
      ]);
    });

    it.each([
      ["DOLAR", "USD"],
      ["Dólares", "USD"],
      ["EURO", "EUR"],
      ["real", "BRL"],
      ["Pesos argentinos", "ARS"],
      ["ARS", "ARS"],
      ["clp", "CLP"],
      ["GBP", "GBP"], // sin nombre conocido: queda tal cual y se rechaza si no está habilitada
    ])("la moneda «%s» es %s", (texto, codigo) => {
      expect(codigoMoneda(texto)).toBe(codigo);
    });

    describe("sin total (fórmula sin resultado guardado): se calcula monto × tasa", () => {
      it("exacto: entra sin nada que confirmar, con un aviso", () => {
        const { operaciones, avisos } = leer(["01-12-2026"], [1, 10, "EURO", 1100, null, "CLP"], [2, 200000, "CLP", "0,000886", null, "EURO"]);
        expect(operaciones.map((o) => [o.montoDivisa, o.montoBase, o.calce, o.totalEscrito])).toEqual([
          [1_000n, 11_000n, "EXACTO", null],
          [17_720n, 200_000n, "EXACTO", null], // € 177,20
        ]);
        expect(avisos).toContain("2 operaciones no traen el total (o es una fórmula sin resultado guardado): se calculó monto × tasa");
      });

      it("pesos con fracción: Ley 20.956, por confirmar", () => {
        // AR$ 10.000 × 0,88536 = $8.853,6 → $8.850
        const { operaciones } = leer(["01-12-2026"], [1, 10000, "ARS", "0,88536", null, "CLP"]);
        expect(operaciones[0]).toMatchObject({ montoBase: 8_850n, calce: "REDONDEO_LEGAL", montoCalculado: 8_854n, totalExacto: "8.853,6" });
        expect(textoDeNota(operaciones[0]!, "CLP")).toBe(
          "Redondeo del efectivo (Ley 20.956). El Excel no trae el total; monto × tasa da $8.853,6; se registró $8.850.",
        );
      });

      it("divisa con fracción de centavo: hacia abajo (la entrega la casa), por confirmar", () => {
        // $25.001 × 0,00105 = US$ 26,25105 → US$ 26,25
        const { operaciones } = leer(["01-12-2026"], [1, 25001, "CLP", "0,00105", null, "DOLAR"]);
        expect(operaciones[0]).toMatchObject({ montoDivisa: 2_625n, calce: "REDONDEO_PESO", monedaTotal: "USD", totalExacto: "26,25105" });
        expect(textoDeNota(operaciones[0]!, "CLP")).toBe(
          "Redondeo a la unidad. El Excel no trae el total; monto × tasa da 26,25105 USD; se registró 26,25 USD.",
        );
      });
    });

    it("una venta cuyo total escrito no calza queda marcada", () => {
      const { operaciones } = leer(["01-12-2026"], [1, 150000, "CLP", "0,00105", 150, "USD"]);
      expect(operaciones[0]).toMatchObject({ calce: "DIFERENCIA", montoDivisa: 15_000n, montoCalculado: 15_750n });
      expect(textoDeNota(operaciones[0]!, "CLP")).toBe(
        "El total no calza con monto × tasa. Monto × tasa da 157,5 USD; el Excel dice 150 USD; se registró 150,00 USD.",
      );
    });
  });

  describe("canjes entre divisas: compra + venta por los mismos pesos (P)", () => {
    // Compras de USD el 01-12: US$ 100 a $950 y US$ 300 a $954 → promedio $953
    const compras: Celda[][] = [
      [1, 100, "DOLAR", 950, null, "CLP"],
      [2, 300, "DOLAR", 954, null, "CLP"],
    ];

    it("P = lo que entra × el precio de compra promedio de ese día", () => {
      const { canjes, rechazos } = leer(["01-12-2026"], ...compras, [3, 100, "DOLAR", "0,92", null, "EURO"]);
      expect(rechazos).toEqual([]);
      expect(canjes).toEqual([
        expect.objectContaining({
          idOrigen: "3",
          monedaEntra: "USD",
          montoEntra: 10_000n,
          monedaSale: "EUR",
          montoSale: 9_200n,
          montoBase: 95_300n,
          precioCompraE6: 953_000_000n,
          precioVentaE6: 1_035_869_565n, // $95.300 / € 92
          calce: "EXACTO",
          fuente: "compras de USD del 01-12-2026",
        }),
      ]);
    });

    it("sin compras ese día, el día más cercano del archivo (ante un empate, el anterior)", () => {
      // El 02-12 no hubo compras de USD; el 01 y el 03 están a un día: gana el 01
      const { canjes } = leer(
        ["01-12-2026"],
        [1, 100, "DOLAR", 950, null, "CLP"],
        ["02-12-2026"],
        [3, 10, "DOLAR", "0,92", null, "EURO"],
        ["03-12-2026"],
        [2, 100, "DOLAR", 970, null, "CLP"],
      );
      expect(canjes[0]).toMatchObject({ montoBase: 9_500n, fuente: "compras de USD del 01-12-2026 (el día más cercano)" });
    });

    it("sin compras de lo que entra, el precio de venta de lo que sale", () => {
      // Ventas de EUR: $100.000 × 0,0009 = € 90 → $1.111,11 por euro
      const { canjes } = leer(["01-12-2026"], [1, 100000, "CLP", "0,0009", null, "EURO"], [2, 100, "DOLAR", "0,92", null, "EURO"]);
      expect(canjes[0]).toMatchObject({ montoBase: 102_222n, fuente: "ventas de EUR del 01-12-2026" });
    });

    it("un total de canje con fracción de centavo va hacia abajo y queda por confirmar en su nota", () => {
      // US$ 10 × 1,0845 = € 10,845 → € 10,84
      const { canjes } = leer(["01-12-2026"], ...compras, [3, 10, "DOLAR", "1,0845", null, "EURO"]);
      expect(canjes[0]).toMatchObject({ montoSale: 1_084n, calce: "REDONDEO_PESO" });
      expect(textoDeNota(canjes[0]!, "CLP")).toBe(
        "Canje USD → EUR. Redondeo a la unidad. El Excel no trae el total; monto × tasa da 10,845 EUR; se registró 10,84 EUR.",
      );
    });

    it("un id de canje repetido con una operación se rechaza", () => {
      const { canjes, rechazos } = leer(["01-12-2026"], ...compras, [2, 100, "DOLAR", "0,92", null, "EURO"]);
      expect(canjes).toEqual([]);
      expect(rechazos[0]).toMatchObject({ fila: 4, causa: "El id 2 ya aparece en la fila 3" });
    });

    it("otros canjes no sirven de referencia: sin compras ni ventas con pesos, se rechaza", () => {
      const { canjes, rechazos } = leer(["01-12-2026"], [8, 100, "DOLAR", "0,92", null, "EURO"], [9, 92, "EURO", "1,08", null, "DOLAR"]);
      expect(canjes).toEqual([]);
      expect(rechazos.map((r) => r.fila)).toEqual([2, 3]);
      expect(valorarCanjes([], [], MONEDAS.base)).toEqual({ canjes: [], rechazos: [] });
    });
  });

  it("avisa si hay operaciones de más de un mes", () => {
    const { avisos } = leer(["30-11-2026"], [1, 50, "USD", 950, 47500, "CLP"], ["01-12-2026"], [2, 50, "USD", 950, 47500, "CLP"]);
    expect(avisos).toEqual(["El archivo tiene operaciones de más de un mes: 2026-11, 2026-12"]);
  });
});

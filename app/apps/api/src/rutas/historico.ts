// Importación del histórico (RF-13) y seguimiento de operaciones con notas.
//
// El Excel viaja en base64 dentro de un JSON: la API solo acepta JSON (es
// parte de la protección CSRF, ver http/origen.ts). Estas dos rutas admiten
// un cuerpo de hasta 10 MB, lo mismo que deja pasar Nginx.

import { entradaComentario, entradaHistorico } from "@atk/shared";
import type { FastifyInstance } from "fastify";
import { leerArchivoHistorico } from "../historico/excel.ts";
import { exigirRol, type Actor, type Contexto } from "../servicios/contexto.ts";
import {
  comentarOperacion,
  importarHistorico,
  listarLotes,
  notasDe,
  operacionesPorRevisar,
  rechazosDeLote,
  simularImportacion,
} from "../servicios/historico.ts";
import { idDe } from "./comun.ts";

const DIEZ_MB = 10 * 1024 * 1024;

/** Valida la entrada y lee el Excel. El rol se revisa antes, para no leer archivos de quien no puede importar. */
async function leerEntrada(actor: Actor, cuerpo: unknown) {
  exigirRol(actor, ["ADMIN"], "Importar el histórico");
  const { nombre, contenido, ...opciones } = entradaHistorico.parse(cuerpo);
  const archivo = await leerArchivoHistorico(nombre, Buffer.from(contenido, "base64"));
  return { archivo, opciones };
}

export function rutasHistorico(api: FastifyInstance, ctx: Contexto) {
  /** Qué entraría, qué se rechaza y los redondeos por confirmar. No guarda nada. */
  api.post("/historico/simular", { bodyLimit: DIEZ_MB }, async (request) => {
    const { archivo, opciones } = await leerEntrada(request.actor, request.body);
    return simularImportacion(ctx, request.actor, archivo, opciones);
  });

  api.post("/historico", { bodyLimit: DIEZ_MB }, async (request, reply) => {
    const { archivo, opciones } = await leerEntrada(request.actor, request.body);
    return reply.code(201).send(importarHistorico(ctx, request.actor, archivo, opciones));
  });

  api.get("/historico/lotes", (request) => listarLotes(ctx, request.actor));

  api.get("/historico/lotes/:id", (request) => rechazosDeLote(ctx, request.actor, idDe(request)));

  /** Operaciones con un redondeo sin aclarar (supervisor y admin). */
  api.get("/operaciones/por-revisar", (request) => operacionesPorRevisar(ctx, request.actor));

  api.get("/operaciones/:id/notas", (request) => notasDe(ctx.db, idDe(request)));

  api.post("/operaciones/:id/notas", (request, reply) =>
    reply.code(201).send(comentarOperacion(ctx, request.actor, idDe(request), entradaComentario.parse(request.body).texto)),
  );
}

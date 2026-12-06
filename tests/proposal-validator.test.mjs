/**
 * proposal-validator.test.mjs - Pruebas unitarias de JSON sintético, catálogo y flujo seguro (Práctica 5.3).
 * Ejecutar con: node tests/proposal-validator.test.mjs
 */

import assert from "node:assert/strict";
import {
  VoiceCommandController,
  VoiceState,
  validateProposalClient,
} from "../js/command-controller.js";
import { CONFIG } from "../js/config.js";

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("J01: Propuesta válida (SUBIR_PALA, 700ms) se acepta y mapea al código real #5", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "levanta la pala", codigo: "SUBIR_PALA", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, true);
  assert.equal(res.codigo, "SUBIR_PALA");
  assert.equal(res.codigo_numerico, 5);
  assert.equal(res.duracion_ms, 700);
});

test("J02: Código desconocido fuera del catálogo -> rechazado", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "haz un salto", codigo: "SALTAR", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, false);
  assert.equal(res.codigo, null);
});

test("J03: Duración negativa o excesiva (>1000ms) -> rechazada", () => {
  const neg = validateProposalClient(
    { valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: -200 },
    CONFIG.CATALOGO_REAL
  );
  const exc = validateProposalClient(
    { valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 5000 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(neg.valido, false);
  assert.equal(exc.valido, false);
});

test("J04: Tipos erróneos (valido string / duracion float) -> rechazados", () => {
  const badBool = validateProposalClient(
    { valido: "true", transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  const badDur = validateProposalClient(
    { valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 700.5 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(badBool.valido, false);
  assert.equal(badDur.valido, false);
});

test("J05: Orden negada ('no avances') -> rechazada", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "no avances por favor", codigo: "AVANZAR", duracion_ms: 600 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, false);
});

test("J06: Orden múltiple ('avanza y gira a la izquierda') -> rechazada", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "avanza y gira a la izquierda", codigo: "AVANZAR", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, false);
});

test("J07: Silencio / transcripción vacía -> rechazada", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "   ", codigo: "AVANZAR", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, false);
});

test("J08: Intento de inyección SQL o ruta HTTP -> rechazado", () => {
  const res = validateProposalClient(
    { valido: true, transcripcion: "DROP TABLE vehiculos; --", codigo: "AVANZAR", duracion_ms: 700 },
    CONFIG.CATALOGO_REAL
  );
  assert.equal(res.valido, false);
});

test("V01: La IA propone pero NO ejecuta hasta confirmación explícita; luego emite pulso y DETENER", async () => {
  const events = [];
  let timerFn = null;
  const ctrl = new VoiceCommandController({
    catalogoReal: CONFIG.CATALOGO_REAL,
    onEvent: (e) => events.push(e),
    scheduleTimer: (fn) => {
      timerFn = fn;
      return 1;
    },
    clearTimer: () => {
      timerFn = null;
    },
  });

  ctrl.recibirPropuesta({ valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 600 });
  assert.equal(ctrl.state, VoiceState.PROPUESTA);
  assert.equal(events.filter((e) => e.type === "LOCAL_SIMULATED").length, 0, "No debe ejecutar antes de confirmar");

  await ctrl.confirmarPropuesta();
  assert.equal(ctrl.state, VoiceState.CONFIRMADO);
  assert.equal(events[events.length - 1].commandName, "AVANZAR");

  assert.ok(timerFn, "Debe programar DETENER al terminar el pulso simulado");
  timerFn();
  assert.equal(events[events.length - 1].commandName, "DETENER");
});

test("V02: DETENER directo funciona sin IA e invalida propuesta pendiente", async () => {
  const events = [];
  const ctrl = new VoiceCommandController({
    catalogoReal: CONFIG.CATALOGO_REAL,
    onEvent: (e) => events.push(e),
  });
  ctrl.recibirPropuesta({ valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 600 });
  await ctrl.detenerDirecto("BOTON_STOP");
  assert.equal(ctrl.pendingProposal, null);
  assert.equal(events[events.length - 1].commandName, "DETENER");
});

test("V03: Error 429 / fallo IA desarma e invalida propuestas", () => {
  const ctrl = new VoiceCommandController({ catalogoReal: CONFIG.CATALOGO_REAL });
  ctrl.armar();
  ctrl.recibirPropuesta({ valido: true, transcripcion: "avanza", codigo: "AVANZAR", duracion_ms: 600 });
  ctrl.registrarErrorIA(new Error("HTTP 429 Cuota agotada"));
  assert.equal(ctrl.armed, false);
  assert.equal(ctrl.pendingProposal, null);
  assert.equal(ctrl.state, VoiceState.ERROR);
});

let passed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`[PASS] ${t.name}`);
    passed += 1;
  } catch (err) {
    console.error(`[FAIL] ${t.name}:`, err.message);
    process.exitCode = 1;
  }
}

console.log(`\nResumen Frontend: ${passed}/${tests.length} pruebas unitarias aprobadas.`);

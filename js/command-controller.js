/**
 * command-controller.js - Validación independiente de propuestas IA y máquina de estados (Práctica 5.3).
 * SIN dependencias de DOM ni red directa (reutilizable en CONTROL 4.1).
 *
 * Estados: DESARMADO | GRABANDO | INTERPRETANDO | PROPUESTA | CONFIRMADO | ERROR
 * Reglas:
 *  - La IA solo propone; NUNCA ejecuta sin confirmación explícita del usuario.
 *  - DETENER (9) es directo e independiente de la IA.
 *  - Rechaza negaciones, órdenes múltiples, ambigüedad, códigos desconocidos, duraciones fuera de 500–1000 ms e inyecciones.
 */

export const VoiceState = {
  DESARMADO: "DESARMADO",
  GRABANDO: "GRABANDO",
  INTERPRETANDO: "INTERPRETANDO",
  PROPUESTA: "PROPUESTA",
  CONFIRMADO: "CONFIRMADO",
  ERROR: "ERROR",
};

const RE_NEGACION = /\b(no|nunca|jam[aá]s|tampoco|sin|dejes de|ni)\b/i;
const RE_MULTIPLE = /\b(y\s+luego|despu[eé]s|luego|primero|segundo|tambi[eé]n|y\s+(avanza|retrocede|gira|sube|baja|enciende|apaga|det[eé]n|para))\b/i;
const RE_INYECCION = /(select\s+|drop\s+table|delete\s+from|insert\s+into|\/vehiculos\/|<script|javascript:|;\s*--)/i;

const ALIAS_MAP = {
  SUBIR_BRAZO: "SUBIR_PALA",
  BAJAR_BRAZO: "BAJAR_PALA",
  LUZ: "LUCES",
  STOP: "DETENER",
  PARAR: "DETENER",
};

/**
 * Función pura de validación defensiva del JSON de propuesta IA en el cliente.
 */
export function validateProposalClient(
  raw,
  catalogoReal,
  { minDurationMs = 500, maxDurationMs = 1000, enabledCodes = null } = {}
) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valido: false, transcripcion: "", codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "JSON de propuesta inválido." };
  }
  if (typeof raw.valido !== "boolean") {
    return { valido: false, transcripcion: String(raw.transcripcion || ""), codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Tipo inválido en 'valido'." };
  }
  if (typeof raw.transcripcion !== "string") {
    return { valido: false, transcripcion: "", codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Tipo inválido en 'transcripcion'." };
  }
  if (typeof raw.duracion_ms !== "number" || !Number.isInteger(raw.duracion_ms)) {
    return { valido: false, transcripcion: raw.transcripcion.trim(), codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Tipo inválido en 'duracion_ms' (debe ser entero)." };
  }

  const transcripcion = raw.transcripcion.trim();
  if (!transcripcion) {
    return { valido: false, transcripcion: "", codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Transcripción vacía o silencio." };
  }
  if (RE_INYECCION.test(transcripcion) || (typeof raw.codigo === "string" && RE_INYECCION.test(raw.codigo))) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Rechazado: patrón de inyección detectado." };
  }
  if (!raw.valido || typeof raw.codigo !== "string" || !raw.codigo.trim()) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: raw.motivo || "Instrucción rechazada o ambigua." };
  }
  if (RE_NEGACION.test(transcripcion)) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Rechazado: negación detectada en la frase." };
  }
  if (RE_MULTIPLE.test(transcripcion)) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: "Rechazado: solo se admite un movimiento por frase." };
  }

  const norm = raw.codigo.trim().toUpperCase();
  const canonico = ALIAS_MAP[norm] || norm;
  const codeNum = catalogoReal[canonico];
  if (!codeNum) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: `Código desconocido: '${raw.codigo}'.` };
  }
  if (enabledCodes && codeNum !== 9 && !enabledCodes.has(codeNum)) {
    return { valido: false, transcripcion, codigo: null, codigo_numerico: null, duracion_ms: 0, motivo: `Comando ${canonico} (#${codeNum}) deshabilitado en esta unidad.` };
  }

  if (canonico !== "DETENER" && (raw.duracion_ms < minDurationMs || raw.duracion_ms > maxDurationMs)) {
    return {
      valido: false,
      transcripcion,
      codigo: null,
      codigo_numerico: null,
      duracion_ms: 0,
      motivo: `Duración fuera de rango (${minDurationMs}–${maxDurationMs} ms): ${raw.duracion_ms} ms.`,
    };
  }

  return {
    valido: true,
    transcripcion,
    codigo: canonico,
    codigo_numerico: codeNum,
    duracion_ms: canonico === "DETENER" ? 0 : raw.duracion_ms,
    motivo: raw.motivo || "Propuesta válida pendiente de confirmación.",
    proveedor: raw.proveedor || "ia",
    latencia_ms: raw.latencia_ms || raw.client_latency_ms || 0,
  };
}

export class VoiceCommandController {
  constructor({
    catalogoReal = {},
    commandAdapter = null,
    onStateChange = null,
    onEvent = null,
    scheduleTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = {}) {
    this.catalogoReal = { ...catalogoReal };
    this.commandAdapter = commandAdapter;
    this.onStateChange = onStateChange;
    this.onEvent = onEvent;
    this.scheduleTimer = scheduleTimer;
    this.clearTimer = clearTimer;

    this.state = VoiceState.DESARMADO;
    this.armed = false; // false = Modo Local, true = Envío real AWS
    this.pendingProposal = null;
    this.enabledCodes = null;
    this.requestEpoch = 0;
    this.pulseTimer = null;
  }

  setEnabledCatalogCodes(codes) {
    this.enabledCodes = Array.isArray(codes) && codes.length > 0 ? new Set(codes.map(Number)) : null;
  }

  _setState(next, detail = "") {
    if (this.state !== next || detail) {
      this.state = next;
      this.onStateChange?.(next, detail);
    }
  }

  setModoLocal() {
    this._cancelPulse();
    this.armed = false;
    this.pendingProposal = null;
    this.requestEpoch += 1;
    this._setState(VoiceState.DESARMADO, "Modo LOCAL activo (sin envíos HTTP)");
  }

  armar() {
    this.armed = true;
    this.pendingProposal = null;
    this._setState(VoiceState.DESARMADO, "Envío real ARMADO (requiere confirmación de cada propuesta)");
  }

  async desarmar(motivo = "Desarmado por seguridad", intentarStopRemoto = false) {
    const estabaArmado = this.armed;
    this._cancelPulse();
    this.armed = false;
    this.pendingProposal = null;
    this.requestEpoch += 1;

    if (estabaArmado && intentarStopRemoto && this.commandAdapter) {
      try {
        await this._sendCommand(9, "DETENER", `SAFETY_STOP:${motivo}`, { forceRemote: true });
      } catch {
        // No prometer STOP físico si no hay red
      }
    }
    this._setState(VoiceState.DESARMADO, motivo);
  }

  marcarGrabando() {
    this._cancelPulse();
    this.pendingProposal = null;
    this._setState(VoiceState.GRABANDO, "Capturando audio del micrófono...");
  }

  marcarInterpretando(proveedor) {
    this.pendingProposal = null;
    this._setState(VoiceState.INTERPRETANDO, `Consultando proveedor IA (${proveedor})...`);
  }

  recibirPropuesta(rawProposal) {
    const validated = validateProposalClient(rawProposal, this.catalogoReal, {
      enabledCodes: this.enabledCodes,
    });

    if (!validated.valido) {
      this.pendingProposal = null;
      this._setState(VoiceState.DESARMADO, `Propuesta rechazada: ${validated.motivo}`);
      this.onEvent?.({ type: "PROPOSAL_REJECTED", proposal: validated });
      return validated;
    }

    this.pendingProposal = validated;
    this._setState(VoiceState.PROPUESTA, `Propuesta lista: ${validated.codigo} (#${validated.codigo_numerico})`);
    this.onEvent?.({ type: "PROPOSAL_READY", proposal: validated });
    return validated;
  }

  cancelarPropuesta(motivo = "Propuesta cancelada por usuario") {
    this.pendingProposal = null;
    this._setState(VoiceState.DESARMADO, motivo);
    this.onEvent?.({ type: "PROPOSAL_CANCELLED", message: motivo });
  }

  async confirmarPropuesta({ autoStop = true } = {}) {
    if (!this.pendingProposal || !this.pendingProposal.valido) {
      throw new Error("No hay ninguna propuesta válida vigente para confirmar.");
    }
    const prop = this.pendingProposal;
    this.pendingProposal = null;
    this._cancelPulse();

    this._setState(VoiceState.CONFIRMADO, `Confirmado: ${prop.codigo} (#${prop.codigo_numerico})`);
    await this._sendCommand(prop.codigo_numerico, prop.codigo, `IA_VOZ_${prop.proveedor.toUpperCase()}`);

    // Si es un movimiento temporizado (no DETENER) y autoStop está activo, emitir DETENER al terminar el pulso
    if (autoStop && prop.codigo_numerico !== 9 && prop.duracion_ms >= 500) {
      const epoch = this.requestEpoch;
      this.pulseTimer = this.scheduleTimer(() => {
        this.pulseTimer = null;
        if (epoch !== this.requestEpoch) return;
        this._sendCommand(9, "DETENER", "IA_FIN_PULSO_SEGURO");
      }, prop.duracion_ms);
    }
  }

  /**
   * STOP directo e independiente de la IA (nunca consulta al modelo).
   */
  async detenerDirecto(origen = "BOTON_DETENER_DIRECTO") {
    this._cancelPulse();
    this.pendingProposal = null;
    this.requestEpoch += 1;
    await this._sendCommand(9, "DETENER", origen, { forceRemote: this.armed });
    this._setState(VoiceState.DESARMADO, "Detenido directamente (sin IA)");
  }

  registrarErrorIA(err) {
    this._cancelPulse();
    this.pendingProposal = null;
    this.armed = false;
    this.requestEpoch += 1;
    this._setState(VoiceState.ERROR, err?.message || "Error en proveedor IA");
    this.onEvent?.({ type: "AI_ERROR", error: err });
  }

  _cancelPulse() {
    if (this.pulseTimer) {
      this.clearTimer(this.pulseTimer);
      this.pulseTimer = null;
    }
  }

  async _sendCommand(codeNum, codeName, origen, { forceRemote = false } = {}) {
    const shouldSendRemote = forceRemote || this.armed;
    if (!shouldSendRemote || !this.commandAdapter) {
      this.onEvent?.({
        type: "LOCAL_SIMULATED",
        code: codeNum,
        commandName: codeName,
        origen,
      });
      return;
    }

    const epochAtSend = this.requestEpoch;
    this.onEvent?.({ type: "REMOTE_REQUESTED", code: codeNum, commandName: codeName, origen });
    try {
      const response = await this.commandAdapter.sendCommand(codeNum, origen);
      if (epochAtSend !== this.requestEpoch) {
        this.onEvent?.({ type: "STALE_IGNORED", code: codeNum, commandName: codeName });
        return;
      }
      this.onEvent?.({ type: "REMOTE_ACCEPTED", code: codeNum, commandName: codeName, response });
    } catch (err) {
      if (epochAtSend !== this.requestEpoch) return;
      this.armed = false;
      this._setState(VoiceState.ERROR, err?.message || "Error REST");
      this.onEvent?.({ type: "REMOTE_ERROR", code: codeNum, commandName: codeName, error: err });
    }
  }
}

/**
 * app.js - Orquestador principal de la Práctica 5.3 (Control por Voz con IA para IoT).
 * Une AudioManager, AiClient, VoiceCommandController, ApiClient, WsClient y UI.
 */

import { CONFIG } from "./config.js?v=20261206e";
import { AudioManager } from "./audio-manager.js?v=20261206e";
import { AiClient } from "./ai-client.js?v=20261206e";
import { VoiceCommandController } from "./command-controller.js?v=20261206e";
import { ApiClient, createRestCommandAdapter } from "./api-client.js?v=20261206e";
import { WsClient, WsStatus } from "./ws-client.js?v=20261206e";
import { VoiceUiManager } from "./ui.js?v=20261206e";

const ui = new VoiceUiManager();
const api = new ApiClient();
const ws = new WsClient();
const aiClient = new AiClient({ getToken: () => api.getToken() });

let apiAvailable = false;
let wsAvailable = false;
let aiAvailable = false;
let autoArmPending = false;
let activeSpeechRec = null;
let continuousListening = false;
let continuousRestartTimer = null;
let lastContinuousCommandAt = 0;
let lastContinuousCommandKey = "";

const SpeechRecognitionCtor =
  typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

function isDirectSendEnabled() {
  return Boolean(ui.dom.chkEnvioDirecto?.checked);
}

/**
 * Emparejamiento ultra-rápido (<5 ms) para órdenes directas y claras en español.
 * Cualquier frase compleja, negación o duda se delega a Gemini/Groq en /voice/interpret.
 */
function tryFastLocalMatch(rawText) {
  const clean = String(rawText || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[¡!¿?.,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean || /\b(no|nunca|jamas|tampoco|sin|ni|y\s+luego|despues|luego)\b/.test(clean)) {
    return null;
  }

  // Prioridad máxima: si detecta una palabra de parada (incluso con ruido alrededor), detiene de inmediato
  if (/\b(detente|detener|para|parar|alto|stop|frena|quieto)\b/.test(clean)) {
    return {
      valido: true,
      transcripcion: rawText.trim(),
      codigo: "DETENER",
      duracion_ms: 0,
      motivo: "Parada rápida detectada por voz.",
      proveedor: "voz-rapida",
      latencia_ms: 4,
    };
  }

  // Buscar un único comando claro dentro de la frase (tolerante a ruido/muletillas alrededor)
  const rules = [
    [/\b(avanza|avanzar|adelante|enfrente|camina)\b/, "AVANZAR", 800],
    [/\b(retrocede|retroceder|atras|reversa)\b/, "RETROCEDER", 800],
    [/\b(izquierda)\b/, "GIRAR_IZQUIERDA", 750],
    [/\b(derecha)\b/, "GIRAR_DERECHA", 750],
    [/\b(sube|subir|arriba|levanta|levantar)\b/, "SUBIR", 800],
    [/\b(baja|bajar|abajo)\b/, "BAJAR", 800],
    [/\b(luz|luces)\b/, "LUCES", 700],
    [/\b(graba|grabar|reproduce|reproducir|secuencia|memoria)\b/, "GRABAR_SECUENCIA", 700],
  ];

  const matched = [];
  for (const [regex, codigo, duracion_ms] of rules) {
    if (regex.test(clean)) {
      matched.push({ codigo, duracion_ms });
    }
  }

  // Solo aceptar si coincidió exactamente UN comando (si hay 2+ se deja a la validación/IA rechazar orden múltiple)
  if (matched.length === 1) {
    return {
      valido: true,
      transcripcion: rawText.trim(),
      codigo: matched[0].codigo,
      duracion_ms: matched[0].duracion_ms,
      motivo: "Reconocimiento rápido directo (tolerante a ruido).",
      proveedor: "voz-rapida",
      latencia_ms: 5,
    };
  }
  return null;
}

/**
 * Revisa hasta 3 alternativas de Web Speech API para recuperar el comando aunque haya ruido de fondo.
 */
function pickBestAlternativeFromResult(result) {
  let primary = (result[0]?.transcript || "").trim();
  for (let j = 0; j < result.length; j++) {
    const cand = (result[j]?.transcript || "").trim();
    if (!cand) continue;
    const match = tryFastLocalMatch(cand);
    if (match) return { text: cand, fast: match };
  }
  return { text: primary, fast: null };
}

async function manejarPropuestaRecibida(proposal, { keepMoving = false } = {}) {
  const validated = controller.recibirPropuesta(proposal);
  if (validated.valido) {
    ui.highlightCommandCard(validated.codigo, keepMoving ? 0 : 1800);
    ui.setLiveCaption(`"${validated.transcripcion}" → ${validated.codigo} (#${validated.codigo_numerico})`);
  }
  if (validated.valido && (isDirectSendEnabled() || keepMoving)) {
    try {
      await controller.confirmarPropuesta({ autoStop: !keepMoving });
      const modoTxt = keepMoving ? "CONTINUO (hasta nuevo comando o DETENER)" : "DIRECTO";
      ui.log(modoTxt, `Ejecutado: ${validated.codigo} (#${validated.codigo_numerico}).`, "success");
    } catch (err) {
      ui.showAlert(err.message, "warning");
    }
  }
}

async function interpretarTextoRapidoOIA(text, { keepMoving = false } = {}) {
  const clean = String(text || "").trim();
  if (!clean) return;

  const fast = tryFastLocalMatch(clean);
  if (fast) {
    await manejarPropuestaRecibida(fast, { keepMoving });
    return;
  }

  const proveedor = getSelectedProvider();
  controller.marcarInterpretando(proveedor);
  try {
    const proposal = await aiClient.interpretText({ text: clean, provider: proveedor });
    await manejarPropuestaRecibida(proposal, { keepMoving });
  } catch (err) {
    controller.registrarErrorIA(err);
  }
}

function stopSpeechRecognitionIfActive() {
  if (continuousRestartTimer) {
    clearTimeout(continuousRestartTimer);
    continuousRestartTimer = null;
  }
  if (activeSpeechRec) {
    try {
      activeSpeechRec.onend = null;
      activeSpeechRec.onerror = null;
      activeSpeechRec.onresult = null;
      activeSpeechRec.abort();
    } catch {
      // ignore
    }
    activeSpeechRec = null;
  }
}

function detenerEscuchaContinua({ enviarStop = false } = {}) {
  const estabaActiva = continuousListening;
  continuousListening = false;
  stopSpeechRecognitionIfActive();
  ui.setContinuousListeningVisual(false);
  if (estabaActiva) {
    ui.log("VOZ", "Escucha continua desactivada.", "warn");
    if (enviarStop) {
      controller.detenerDirecto("FIN_ESCUCHA_CONTINUA");
    }
  }
}

function iniciarCicloEscuchaContinua() {
  if (!continuousListening || !SpeechRecognitionCtor) return;
  stopSpeechRecognitionIfActive();

  const rec = new SpeechRecognitionCtor();
  rec.lang = "es-MX";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 3;
  activeSpeechRec = rec;

  rec.onstart = () => {
    if (ui.dom.txtTranscripcion) ui.dom.txtTranscripcion.textContent = "Escucha continua activa...";
  };

  rec.onresult = (event) => {
    if (!continuousListening) return;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const { text, fast } = pickBestAlternativeFromResult(result);
      if (!text) continue;

      if (ui.dom.txtTranscripcion) ui.dom.txtTranscripcion.textContent = text;
      ui.setLiveCaption(`Escuchado: "${text}"`);

      // Disparo inmediato incluso en resultado intermedio si dice un comando claro o DETENER
      const now = performance.now();
      if (fast && (result.isFinal || fast.codigo === "DETENER")) {
        const dedupeKey = `${fast.codigo}`;
        if (dedupeKey === lastContinuousCommandKey && now - lastContinuousCommandAt < 650) {
          continue;
        }
        lastContinuousCommandKey = dedupeKey;
        lastContinuousCommandAt = now;
        manejarPropuestaRecibida(fast, { keepMoving: true });
      } else if (result.isFinal) {
        interpretarTextoRapidoOIA(text, { keepMoving: true });
      }
    }
  };

  rec.onerror = (ev) => {
    if (!continuousListening || ev.error === "aborted") return;
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
      detenerEscuchaContinua();
      ui.showAlert("Permiso de micrófono denegado para Escucha Continua.", "warning");
      return;
    }
    // Errores temporales como no-speech o network: se reinicia en onend
  };

  rec.onend = () => {
    activeSpeechRec = null;
    if (continuousListening) {
      continuousRestartTimer = setTimeout(() => {
        if (continuousListening) iniciarCicloEscuchaContinua();
      }, 220);
    }
  };

  try {
    rec.start();
  } catch {
    continuousRestartTimer = setTimeout(() => {
      if (continuousListening) iniciarCicloEscuchaContinua();
    }, 450);
  }
}

function getSelectedVehicleId() {
  return Number(ui.dom.selectVehiculo?.value || CONFIG.DEFAULT_VEHICLE_ID);
}

function getSelectedProvider() {
  return ui.dom.selectProveedor?.value || "gemini";
}

const commandAdapter = createRestCommandAdapter(api, getSelectedVehicleId);
const controller = new VoiceCommandController({
  catalogoReal: CONFIG.CATALOGO_REAL,
  commandAdapter,
  onStateChange: (state, detail) => {
    ui.setSystemState(state, controller.armed);
    if (detail) ui.log("ESTADO", `${state} · ${detail}`);
  },
  onEvent: (ev) => {
    if (ev.type === "PROPOSAL_READY") {
      ui.renderProposal(ev.proposal);
      const sufijo = isDirectSendEnabled() ? "Enviando directo..." : "Requiere confirmación.";
      ui.log("IA", `Propuesta lista: "${ev.proposal.transcripcion}" → ${ev.proposal.codigo} (#${ev.proposal.codigo_numerico}). ${sufijo}`, "info");
    } else if (ev.type === "PROPOSAL_REJECTED") {
      ui.renderProposal(ev.proposal);
      ui.log("IA", `Rechazada: ${ev.proposal.motivo}`, "warn");
    } else if (ev.type === "PROPOSAL_CANCELLED") {
      ui.renderProposal(null);
      ui.log("IA", ev.message, "warn");
    } else if (ev.type === "LOCAL_SIMULATED") {
      ui.updateHttpStatus("Simulación local", `${ev.commandName} (#${ev.code}) sin HTTP`);
      ui.log("LOCAL", `Comando simulado: ${ev.commandName} (#${ev.code}) [${ev.origen}]`, "info");
    } else if (ev.type === "REMOTE_REQUESTED") {
      ui.updateHttpStatus("Enviando POST...", `${ev.commandName} (#${ev.code})`);
      ui.log("REST", `POST /vehiculos/${getSelectedVehicleId()}/movimiento → ${ev.commandName} (#${ev.code})`, "info");
    } else if (ev.type === "REMOTE_ACCEPTED") {
      ui.updateHttpStatus("HTTP 200 OK", `${ev.response?.comando || ev.commandName} aceptado`);
      ui.log("REST", `HTTP 200 Aceptado: ${ev.response?.comando || ev.commandName} (#${ev.code})`, "success");
    } else if (ev.type === "REMOTE_ERROR") {
      ui.updateHttpStatus(`Error ${ev.error?.status || "RED"}`, ev.error?.message || "Fallo REST");
      ui.log("ERROR", `Fallo REST: ${ev.error?.message}. Sistema DESARMADO.`, "error");
      ui.showAlert(`Error HTTP: ${ev.error?.message}. Se desarmó el envío por seguridad.`, "danger");
    } else if (ev.type === "AI_ERROR") {
      ui.renderProposal(null);
      ui.log("IA-ERROR", ev.error?.message || "Error consultando IA", "error");
      ui.showAlert(ev.error?.message || "Error consultando el servicio auxiliar de IA.", "danger");
    }
  },
});

async function procesarAudioGrabado({ blob, mimeType, durationMs }) {
  if (!blob) return;
  const proveedor = getSelectedProvider();
  controller.marcarInterpretando(proveedor);
  try {
    const proposal = await aiClient.interpretAudio({ blob, mimeType, durationMs, provider: proveedor });
    await manejarPropuestaRecibida(proposal);
  } catch (err) {
    controller.registrarErrorIA(err);
  }
}

const audioManager = new AudioManager({
  waveformCanvas: ui.dom.waveformCanvas,
  onAutoStop: (data) => {
    ui.log("AUDIO", "Límite de 8 s alcanzado: enviando audio al servicio auxiliar IA...", "warn");
    procesarAudioGrabado(data);
  },
  onElapsedTick: (elapsed, max) => ui.setRecordingTimer(elapsed, max),
});

// =========================================================================
// SALUD INDEPENDIENTE: IA AUXILIAR, API AWS, RDS Y WSS
// =========================================================================
async function checkAllHealth() {
  // 1. 21 APIs AWS + Amazon RDS
  try {
    const data = await api.getHealth();
    apiAvailable = data?.api === "ok";
    const rdsStatus = data?.base_de_datos === "ok" ? "ok" : data?.base_de_datos ? "error" : "unverified";
    ui.setApiAndRdsStatus({ apiOk: apiAvailable, rdsStatus });
  } catch {
    apiAvailable = false;
    ui.setApiAndRdsStatus({ apiOk: false, rdsStatus: "unverified" });
    if (controller.armed) {
      await controller.desarmar("API AWS no disponible", false);
      ui.showAlert("API AWS no disponible: se desarmó el envío automáticamente.", "danger");
    }
  }

  // 2. Servicio auxiliar de IA (/health en puerto 8001 o proxy HTTPS)
  try {
    const iaData = await aiClient.getHealth();
    aiAvailable = iaData?.servicio === "ok";
    const provs = iaData?.proveedores_configurados || {};
    const activos = Object.entries(provs)
      .filter(([, ok]) => ok)
      .map(([k]) => k.toUpperCase())
      .join("/");
    ui.setIaStatus(aiAvailable, activos ? `IA Auxiliar: OK (${activos})` : "IA Auxiliar: Sin API Key");
  } catch {
    aiAvailable = false;
    ui.setIaStatus(false, "IA Auxiliar: No disponible");
  }
}

async function sincronizarCatalogoYVehiculos() {
  if (!api.getToken()) return;
  try {
    const unidades = await api.getMisVehiculos();
    if (Array.isArray(unidades) && unidades.length > 0) {
      const curId = getSelectedVehicleId();
      const targetId = unidades.some((u) => Number(u.id_vehiculo) === curId) ? curId : unidades[0].id_vehiculo;
      ui.setVehiclesOptions(unidades, targetId);
    }
  } catch (err) {
    ui.log("REST", `No se pudo listar Mis Vehículos: ${err.message}`, "warn");
  }
  await sincronizarCatalogoUnidad(getSelectedVehicleId());
}

async function sincronizarCatalogoUnidad(vehicleId) {
  if (!api.getToken()) return;
  try {
    const cmds = await api.getComandos(vehicleId);
    const activos = (cmds || []).filter((c) => c.activo).map((c) => Number(c.codigo));
    controller.setEnabledCatalogCodes(activos);
    if (ui.dom.txtCatalogoEstado) {
      ui.dom.txtCatalogoEstado.textContent = `Catálogo real RDS Unidad #${vehicleId}: códigos [${activos.join(", ")}]`;
    }
  } catch (err) {
    controller.setEnabledCatalogCodes(null);
    ui.log("CATÁLOGO", `Error al consultar catálogo: ${err.message}`, "warn");
  }
}

function conectarWssUnidad() {
  const token = api.getToken();
  if (!token) {
    ws.disconnect("Sin sesión");
    return;
  }
  ws.connect({ wsBaseUrl: api.getWsBaseUrl(), vehicleId: getSelectedVehicleId(), token });
}

// =========================================================================
// EVENTOS DE INTERFAZ, GRABACIÓN, CONFIRMACIÓN Y SEGURIDAD
// =========================================================================
function bindEvents() {
  ui.dom.btnEscuchaContinua?.addEventListener("click", () => {
    ui.hideAlert();
    if (continuousListening) {
      detenerEscuchaContinua({ enviarStop: true });
      return;
    }
    if (!SpeechRecognitionCtor) {
      ui.showAlert("Tu navegador no soporta Escucha Continua (usa Chrome o Edge). Puedes usar el botón Hablar.", "warning");
      return;
    }
    audioManager.cancelRecording();
    continuousListening = true;
    lastContinuousCommandKey = "";
    lastContinuousCommandAt = 0;
    ui.setContinuousListeningVisual(true);
    ui.log("VOZ", "Escucha Continua ACTIVADA: di comandos seguidos (avanza, izquierda, detente...) sin pausas.", "success");
    ui.showAlert("Escucha Continua activa: el movimiento seguirá hasta que digas 'detente' o cambies de orden.", "info");
    iniciarCicloEscuchaContinua();
  });

  ui.dom.btnGrabar?.addEventListener("click", async () => {
    if (continuousListening) detenerEscuchaContinua({ enviarStop: false });
    ui.hideAlert();
    ui.renderProposal(null);
    ui.setRecordingTimer(0, CONFIG.AUDIO.MAX_DURATION_MS);

    // Ruta ultra-rápida: Web Speech API (transcribe en tiempo real y corta automáticamente al terminar de hablar)
    if (SpeechRecognitionCtor) {
      try {
        stopSpeechRecognitionIfActive();
        const rec = new SpeechRecognitionCtor();
        rec.lang = "es-MX";
        rec.continuous = false;
        rec.interimResults = true;
        rec.maxAlternatives = 3;
        activeSpeechRec = rec;

        let finalTranscript = "";
        let handledResult = false;

        rec.onstart = () => {
          controller.marcarGrabando();
          if (ui.dom.txtTranscripcion) ui.dom.txtTranscripcion.textContent = "Escuchando...";
          ui.setLiveCaption("Escuchando... di tu comando");
          ui.log("VOZ", "Escuchando en modo rápido (se envía solo al terminar de hablar).");
        };

        rec.onresult = (event) => {
          let interim = "";
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const { text: chunk } = pickBestAlternativeFromResult(event.results[i]);
            if (event.results[i].isFinal) finalTranscript += `${chunk} `;
            else interim += chunk;
          }
          const preview = (finalTranscript || interim).trim();
          if (preview) {
            if (ui.dom.txtTranscripcion) ui.dom.txtTranscripcion.textContent = preview;
            ui.setLiveCaption(`"${preview}"`);
          }
          if (finalTranscript.trim() && !handledResult) {
            handledResult = true;
            const spoken = finalTranscript.trim();
            activeSpeechRec = null;
            interpretarTextoRapidoOIA(spoken);
          }
        };

        rec.onerror = async (ev) => {
          activeSpeechRec = null;
          if (ev.error === "aborted") return;
          if (ev.error === "no-speech") {
            controller.cancelarPropuesta("No se detectó voz. Intenta hablar más cerca del micrófono.");
            return;
          }
          ui.log("VOZ", `Reconocimiento rápido no disponible (${ev.error}), cambiando a grabación de audio...`, "warn");
          try {
            await audioManager.startRecording();
            controller.marcarGrabando();
          } catch (err) {
            ui.showAlert(`No se pudo acceder al micrófono: ${err.message}.`, "warning");
          }
        };

        rec.onend = () => {
          activeSpeechRec = null;
          if (!handledResult && controller.state === "GRABANDO") {
            const fallbackText = (ui.dom.txtTranscripcion?.textContent || "").trim();
            if (fallbackText && fallbackText !== "Escuchando..." && fallbackText !== "—") {
              handledResult = true;
              interpretarTextoRapidoOIA(fallbackText);
            } else {
              controller.cancelarPropuesta("Escucha finalizada sin texto reconocido.");
            }
          }
        };

        rec.start();
        return;
      } catch (err) {
        activeSpeechRec = null;
        ui.log("VOZ", `Fallback a grabación de audio: ${err.message}`, "warn");
      }
    }

    // Respaldo: MediaRecorder + envío de audio al servicio IA
    try {
      await audioManager.startRecording();
      controller.marcarGrabando();
      ui.log("AUDIO", "Micrófono activo (máx. 8 s / 2 MB). Pronuncia una sola instrucción en español.");
    } catch (err) {
      ui.showAlert(`No se pudo acceder al micrófono: ${err.message}. Puedes usar la entrada de texto de prueba.`, "warning");
      ui.log("AUDIO", err.message, "warn");
    }
  });

  ui.dom.btnFinalizar?.addEventListener("click", async () => {
    if (activeSpeechRec) {
      try {
        activeSpeechRec.stop();
      } catch {
        // ignore
      }
      return;
    }
    const res = await audioManager.stopRecording();
    if (!res.cancelled && res.blob) {
      await procesarAudioGrabado(res);
    }
  });

  ui.dom.btnCancelarGrabacion?.addEventListener("click", () => {
    stopSpeechRecognitionIfActive();
    audioManager.cancelRecording();
    controller.cancelarPropuesta("Grabación cancelada por usuario");
    ui.setRecordingTimer(0, CONFIG.AUDIO.MAX_DURATION_MS);
  });

  // Respaldo de entrada de texto de prueba (cuando no hay micrófono o se deniega permiso)
  ui.dom.btnEnviarTextoPrueba?.addEventListener("click", async () => {
    const text = ui.dom.inputTextoPrueba?.value.trim();
    if (!text) return;
    ui.hideAlert();
    await interpretarTextoRapidoOIA(text);
  });

  // Tarjetas visuales interactivas de comandos: al pulsarlas prueban el comando al instante
  ui.dom.voiceCmdCards?.forEach((card) => {
    card.addEventListener("click", async () => {
      const phrase = card.dataset.phrase;
      if (!phrase) return;
      ui.hideAlert();
      await interpretarTextoRapidoOIA(phrase, { keepMoving: continuousListening });
    });
  });

  ui.dom.btnConfirmarPropuesta?.addEventListener("click", async () => {
    try {
      await controller.confirmarPropuesta();
      ui.renderProposal(null);
    } catch (err) {
      ui.showAlert(err.message, "warning");
    }
  });

  ui.dom.btnRechazarPropuesta?.addEventListener("click", () => {
    controller.cancelarPropuesta("Propuesta rechazada manualmente");
  });

  // DETENER directo e independiente de la IA (botón + teclado Espacio/Esc)
  ui.dom.btnDetenerDirecto?.addEventListener("click", () => {
    detenerEscuchaContinua({ enviarStop: false });
    audioManager.cancelRecording();
    ui.renderProposal(null);
    controller.detenerDirecto("BOTON_DETENER_DIRECTO");
  });

  window.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName?.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.code === "Space" || e.code === "Escape") {
      e.preventDefault();
      detenerEscuchaContinua({ enviarStop: false });
      audioManager.cancelRecording();
      ui.renderProposal(null);
      controller.detenerDirecto(`TECLADO_${e.code.toUpperCase()}`);
    }
  });

  ui.dom.btnModoLocal?.addEventListener("click", () => {
    controller.setModoLocal();
    ui.renderProposal(null);
    ui.showAlert("Modo LOCAL activo: las confirmaciones se simulan sin enviar HTTP a AWS.", "info");
  });

  ui.dom.btnArmarEnvio?.addEventListener("click", async () => {
    if (controller.armed) {
      await controller.desarmar("Desarmado manual", apiAvailable);
      ui.renderProposal(null);
      return;
    }
    if (!api.getToken()) {
      ui.showAlert("Inicia sesión con tu cuenta de AWS antes de habilitar el envío real.", "warning");
      ui.authModal?.show();
      return;
    }
    if (!apiAvailable || !wsAvailable) {
      ui.showAlert("No se puede habilitar el envío real mientras API AWS o WSS no estén disponibles.", "danger");
      return;
    }
    controller.armar();
    ui.showAlert(`Envío real ARMADO hacia Unidad #${getSelectedVehicleId()}. Cada propuesta IA requerirá tu confirmación explícita.`, "success");
  });

  ui.dom.selectVehiculo?.addEventListener("change", async () => {
    const id = getSelectedVehicleId();
    if (controller.armed) await controller.desarmar("Cambio de vehículo", apiAvailable);
    ui.renderProposal(null);
    await sincronizarCatalogoUnidad(id);
    conectarWssUnidad();
  });

  ui.dom.btnLimpiarConsola?.addEventListener("click", () => ui.clearConsole());

  // Seguridad al ocultar página: cancelar grabación, invalidar propuestas y desarmar
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) {
      if (continuousListening) detenerEscuchaContinua({ enviarStop: false });
      if (audioManager.recording) audioManager.cancelRecording();
      if (controller.armed || controller.pendingProposal) {
        ui.renderProposal(null);
        await controller.desarmar("Pestaña oculta (seguridad)", apiAvailable);
      }
    }
  });

  // Modal de Login y configuración de URLs
  ui.dom.btnAuthModal?.addEventListener("click", async () => {
    if (api.getToken()) {
      await controller.desarmar("Cierre de sesión", apiAvailable);
      ws.disconnect("Logout");
      await api.logout();
      ui.setAuthUser(null);
      ui.log("AUTH", "Sesión cerrada y WSS desconectado.", "warn");
    } else {
      if (ui.dom.authApiUrl) ui.dom.authApiUrl.value = api.baseUrl;
      if (ui.dom.authAiUrl) ui.dom.authAiUrl.value = aiClient.baseUrl;
      ui.dom.authErrorAlert?.classList.add("d-none");
      ui.authModal?.show();
    }
  });

  ui.dom.formAuth?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const correo = ui.dom.authCorreo?.value.trim();
    const password = ui.dom.authPassword?.value;
    if (ui.dom.authApiUrl?.value.trim()) api.setBaseUrl(ui.dom.authApiUrl.value.trim());
    if (ui.dom.authAiUrl?.value.trim()) aiClient.setBaseUrl(ui.dom.authAiUrl.value.trim());

    try {
      ui.dom.authErrorAlert?.classList.add("d-none");
      const res = await api.login(correo, password);
      ui.authModal?.hide();
      ui.dom.formAuth.reset();
      ui.setAuthUser(res.usuario);
      ui.log("AUTH", `Autenticado como ${res.usuario.correo} (${res.usuario.rol}).`, "success");
      await checkAllHealth();
      await sincronizarCatalogoYVehiculos();
      conectarWssUnidad();
    } catch (err) {
      if (ui.dom.authErrorAlert) {
        ui.dom.authErrorAlert.textContent = err.message;
        ui.dom.authErrorAlert.classList.remove("d-none");
      }
      ui.log("AUTH", `Error login: ${err.message}`, "error");
    }
  });

  // Botón Probar dentro del modal de Login: inicia sesión, conecta WSS y arma envío real automáticamente
  ui.dom.btnProbarModal?.addEventListener("click", async () => {
    const btn = ui.dom.btnProbarModal;
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "Conectando...";
    ui.dom.authErrorAlert?.classList.add("d-none");

    try {
      ui.hideAlert();
      autoArmPending = true;

      const res = await api.login("cliente1@gmail.com", "Cliente123!");
      ui.setAuthUser(res.usuario);
      ui.authModal?.hide();
      ui.log("PROBAR", `Sesión rápida iniciada (${res.usuario.correo}).`, "success");

      await checkAllHealth();
      await sincronizarCatalogoYVehiculos();
      conectarWssUnidad();

      if (apiAvailable && wsAvailable) {
        autoArmPending = false;
        controller.armar();
        ui.showAlert(`Modo Probar listo: envío real ARMADO hacia Unidad #${getSelectedVehicleId()}.`, "success");
      }
    } catch (err) {
      autoArmPending = false;
      if (ui.dom.authErrorAlert) {
        ui.dom.authErrorAlert.textContent = `No se pudo entrar en modo Probar: ${err.message}`;
        ui.dom.authErrorAlert.classList.remove("d-none");
      }
      ui.showAlert(`Error en acceso rápido Probar: ${err.message}`, "danger");
      ui.log("ERROR", `Probar falló: ${err.message}`, "error");
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });

  // Eventos WSS
  ws.onStatusChange(async (status, detail) => {
    wsAvailable = status === WsStatus.ONLINE;
    ui.setWsStatus(status);
    if (detail) ui.log("WSS", `${status}: ${detail}`, status === WsStatus.ONLINE ? "success" : "warn");
    if (status === WsStatus.ONLINE && autoArmPending && apiAvailable) {
      autoArmPending = false;
      controller.armar();
      ui.showAlert(`Modo Probar listo: envío real ARMADO hacia Unidad #${getSelectedVehicleId()}.`, "success");
    }
    if (status !== WsStatus.ONLINE && controller.armed) {
      ui.renderProposal(null);
      await controller.desarmar("Desconexión WSS", apiAvailable);
      ui.showAlert("WSS desconectado: se invalidaron propuestas y se desarmó el envío.", "danger");
    }
  });

  ws.onMessage((msg) => {
    const evento = msg.evento || "EVENTO_WSS";
    const comando = msg.comando || msg.estado?.comando || "—";
    const codigo = msg.codigo ?? msg.estado?.codigo ?? "—";
    const hora = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString();
    ui.updateWsEvent(`${evento}: ${comando} (#${codigo})`, `Unidad #${msg.id_vehiculo} · ${hora} (evento ≠ físico)`);
    ui.log("WSS", `Recibido ${evento} · Unidad #${msg.id_vehiculo} · ${comando} (#${codigo})`, "success");
  });
}

async function bootstrap() {
  bindEvents();
  ui.renderProposal(null);
  ui.setSystemState(controller.state, false);
  ui.log("SISTEMA", "Aplicación IA por Voz 5.3 iniciada en modo DESARMADO / LOCAL.", "info");

  await checkAllHealth();
  setInterval(checkAllHealth, CONFIG.NETWORK.HEALTH_POLL_MS);

  const storedUser = api.getStoredUser();
  if (api.getToken() && storedUser) {
    try {
      const me = await api.getMe();
      ui.setAuthUser(me);
      await sincronizarCatalogoYVehiculos();
      conectarWssUnidad();
    } catch {
      api.clearSession();
      ui.setAuthUser(null);
    }
  }
}

bootstrap();

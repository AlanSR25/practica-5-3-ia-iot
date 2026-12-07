/**
 * ui.js - Capa de presentación segura y accesible (Práctica 5.3).
 * Todo dato remoto se renderiza exclusivamente con textContent (prevención XSS).
 */

import { VoiceState } from "./command-controller.js?v=20261206d";
import { WsStatus } from "./ws-client.js?v=20261206d";

const MAX_CONSOLE_LINES = 60;

export class VoiceUiManager {
  constructor() {
    this.dom = {
      alertFeedback: document.getElementById("alertFeedback"),
      badgeIa: document.getElementById("badgeIa"),
      badgeApi: document.getElementById("badgeApi"),
      badgeWs: document.getElementById("badgeWs"),
      badgeRds: document.getElementById("badgeRds"),
      badgeEstadoSistema: document.getElementById("badgeEstadoSistema"),
      badgeModoOperacion: document.getElementById("badgeModoOperacion"),

      voiceStage: document.getElementById("voiceStage"),
      voiceLiveCaption: document.getElementById("voiceLiveCaption"),
      waveformCanvas: document.getElementById("waveformCanvas"),
      txtGrabacionTimer: document.getElementById("txtGrabacionTimer"),
      btnGrabar: document.getElementById("btnGrabar"),
      btnEscuchaContinua: document.getElementById("btnEscuchaContinua"),
      btnFinalizar: document.getElementById("btnFinalizar"),
      btnCancelarGrabacion: document.getElementById("btnCancelarGrabacion"),
      btnDetenerDirecto: document.getElementById("btnDetenerDirecto"),

      selectProveedor: document.getElementById("selectProveedor"),
      selectVehiculo: document.getElementById("selectVehiculo"),
      btnModoLocal: document.getElementById("btnModoLocal"),
      btnArmarEnvio: document.getElementById("btnArmarEnvio"),

      cardPropuesta: document.getElementById("cardPropuesta"),
      txtTranscripcion: document.getElementById("txtTranscripcion"),
      txtPropuestaCodigo: document.getElementById("txtPropuestaCodigo"),
      txtPropuestaMotivo: document.getElementById("txtPropuestaMotivo"),
      txtPropuestaJson: document.getElementById("txtPropuestaJson"),
      btnConfirmarPropuesta: document.getElementById("btnConfirmarPropuesta"),
      btnRechazarPropuesta: document.getElementById("btnRechazarPropuesta"),
      chkEnvioDirecto: document.getElementById("chkEnvioDirecto"),

      telLatencia: document.getElementById("telLatencia"),
      telHttp: document.getElementById("telHttp"),
      telHttpMeta: document.getElementById("telHttpMeta"),
      telWs: document.getElementById("telWs"),
      telWsMeta: document.getElementById("telWsMeta"),

      inputTextoPrueba: document.getElementById("inputTextoPrueba"),
      btnEnviarTextoPrueba: document.getElementById("btnEnviarTextoPrueba"),
      txtCatalogoEstado: document.getElementById("txtCatalogoEstado"),
      consoleBox: document.getElementById("consoleBox"),
      btnLimpiarConsola: document.getElementById("btnLimpiarConsola"),

      btnAuthModal: document.getElementById("btnAuthModal"),
      btnAuthLabel: document.getElementById("btnAuthLabel"),
      btnProbarModal: document.getElementById("btnProbarModal"),
      modalAuthEl: document.getElementById("modalAuth"),
      formAuth: document.getElementById("formAuth"),
      authCorreo: document.getElementById("authCorreo"),
      authPassword: document.getElementById("authPassword"),
      authApiUrl: document.getElementById("authApiUrl"),
      authAiUrl: document.getElementById("authAiUrl"),
      authErrorAlert: document.getElementById("authErrorAlert"),
      voiceCmdCards: Array.from(document.querySelectorAll(".voice-cmd-card[data-cmd]")),
    };
    this._cmdHighlightTimer = null;

    this.authModal =
      this.dom.modalAuthEl && window.bootstrap?.Modal
        ? new window.bootstrap.Modal(this.dom.modalAuthEl)
        : null;
  }

  showAlert(message, type = "info") {
    const el = this.dom.alertFeedback;
    if (!el) return;
    el.className = `alert alert-${type} py-2 small mb-3`;
    el.textContent = message;
    el.classList.remove("d-none");
  }

  hideAlert() {
    this.dom.alertFeedback?.classList.add("d-none");
  }

  log(category, message, level = "info") {
    const box = this.dom.consoleBox;
    if (!box) return;
    const hhmmss = new Date().toTimeString().slice(0, 8);
    const line = document.createElement("div");
    line.className = "console-line";

    const colorClass =
      level === "error"
        ? "text-danger"
        : level === "warn"
        ? "text-warning"
        : level === "success"
        ? "text-success"
        : "text-info";

    const t = document.createElement("span");
    t.className = "text-secondary me-2";
    t.textContent = `[${hhmmss}]`;

    const c = document.createElement("span");
    c.className = `${colorClass} fw-bold me-2`;
    c.textContent = `[${category}]`;

    const m = document.createElement("span");
    m.className = "text-light";
    m.textContent = String(message);

    line.append(t, c, m);
    box.prepend(line);
    while (box.children.length > MAX_CONSOLE_LINES) {
      box.removeChild(box.lastElementChild);
    }
  }

  clearConsole() {
    if (this.dom.consoleBox) this.dom.consoleBox.textContent = "";
  }

  setIaStatus(ok, detail = "") {
    if (!this.dom.badgeIa) return;
    this.dom.badgeIa.className = ok ? "badge bg-success" : "badge bg-warning text-dark";
    this.dom.badgeIa.textContent = detail || (ok ? "IA Auxiliar: Disponible" : "IA Auxiliar: No disponible");
  }

  setApiAndRdsStatus({ apiOk, rdsStatus }) {
    if (this.dom.badgeApi) {
      this.dom.badgeApi.className = apiOk ? "badge bg-success" : "badge bg-danger";
      this.dom.badgeApi.textContent = apiOk ? "API AWS: Disponible" : "API AWS: No disponible";
    }
    if (this.dom.badgeRds) {
      if (rdsStatus === "ok") {
        this.dom.badgeRds.className = "badge bg-success";
        this.dom.badgeRds.textContent = "RDS: Disponible";
      } else if (rdsStatus === "error") {
        this.dom.badgeRds.className = "badge bg-danger";
        this.dom.badgeRds.textContent = "RDS: No disponible";
      } else {
        this.dom.badgeRds.className = "badge bg-secondary";
        this.dom.badgeRds.textContent = "RDS: Sin verificar";
      }
    }
  }

  setWsStatus(status) {
    if (!this.dom.badgeWs) return;
    const map = {
      [WsStatus.ONLINE]: ["badge bg-success", "WSS: Conectado"],
      [WsStatus.CONNECTING]: ["badge bg-warning text-dark", "WSS: Reconectando"],
      [WsStatus.ERROR]: ["badge bg-danger", "WSS: Error"],
      [WsStatus.DISCONNECTED]: ["badge bg-secondary", "WSS: Desconectado"],
    };
    const [cls, txt] = map[status] || map[WsStatus.DISCONNECTED];
    this.dom.badgeWs.className = cls;
    this.dom.badgeWs.textContent = txt;
  }

  setSystemState(state, armed) {
    if (this.dom.badgeEstadoSistema) {
      const map = {
        [VoiceState.DESARMADO]: "state-pill bg-secondary text-white",
        [VoiceState.GRABANDO]: "state-pill bg-danger text-white",
        [VoiceState.INTERPRETANDO]: "state-pill bg-warning text-dark",
        [VoiceState.PROPUESTA]: "state-pill bg-info text-dark",
        [VoiceState.CONFIRMADO]: "state-pill bg-success text-white",
        [VoiceState.ERROR]: "state-pill bg-danger text-white",
      };
      this.dom.badgeEstadoSistema.className = map[state] || "state-pill bg-secondary text-white";
      this.dom.badgeEstadoSistema.textContent = state;
    }

    if (this.dom.badgeModoOperacion) {
      this.dom.badgeModoOperacion.className = armed ? "badge bg-danger" : "badge bg-info text-dark";
      this.dom.badgeModoOperacion.textContent = armed ? "ENVÍO REAL ARMADO (AWS)" : "MODO LOCAL (Simulación)";
    }

    if (this.dom.btnArmarEnvio) {
      this.dom.btnArmarEnvio.className = armed
        ? "btn btn-sm btn-success w-100 fw-semibold"
        : "btn btn-sm btn-outline-success w-100 fw-semibold";
      this.dom.btnArmarEnvio.textContent = armed ? "Armado (Desarmar)" : "Habilitar Envío";
    }

    const isRecording = state === VoiceState.GRABANDO;
    const isBusy = state === VoiceState.INTERPRETANDO;
    if (this.dom.btnGrabar) this.dom.btnGrabar.disabled = isRecording || isBusy;
    if (this.dom.btnFinalizar) this.dom.btnFinalizar.disabled = !isRecording;
    if (this.dom.btnCancelarGrabacion) this.dom.btnCancelarGrabacion.disabled = !isRecording;
    if (this.dom.voiceStage && !this.dom.btnEscuchaContinua?.classList.contains("active-listening")) {
      this.dom.voiceStage.classList.toggle("listening", isRecording);
    }
  }

  setContinuousListeningVisual(active) {
    const btn = this.dom.btnEscuchaContinua;
    if (btn) {
      btn.className = active
        ? "btn btn-voice-continuous active-listening btn-touch w-100 fw-semibold"
        : "btn btn-voice-continuous btn-touch w-100 fw-semibold";
      btn.setAttribute("aria-pressed", String(active));
      btn.innerHTML = active
        ? '<i class="bi bi-broadcast me-1"></i>Escuchando... (Parar)'
        : '<i class="bi bi-broadcast me-1"></i>Escucha Continua';
    }
    if (this.dom.voiceStage) {
      this.dom.voiceStage.classList.toggle("listening", active);
    }
    this.setLiveCaption(active ? "Escucha continua activa · Di un comando..." : "Pulsa Hablar o Escucha Continua");
  }

  setLiveCaption(text) {
    if (this.dom.voiceLiveCaption) {
      this.dom.voiceLiveCaption.textContent = text || "Pulsa Hablar o Escucha Continua";
    }
  }

  highlightCommandCard(codeName, durationMs = 1800) {
    if (!this.dom.voiceCmdCards?.length) return;
    const norm = codeName === "SUBIR_PALA" ? "SUBIR" : codeName === "BAJAR_PALA" ? "BAJAR" : codeName;
    if (this._cmdHighlightTimer) {
      clearTimeout(this._cmdHighlightTimer);
      this._cmdHighlightTimer = null;
    }
    this.dom.voiceCmdCards.forEach((card) => {
      card.classList.toggle("is-active", card.dataset.cmd === norm);
    });
    if (durationMs > 0) {
      this._cmdHighlightTimer = setTimeout(() => {
        this.dom.voiceCmdCards.forEach((c) => c.classList.remove("is-active"));
      }, durationMs);
    }
  }

  setRecordingTimer(elapsedMs, maxMs) {
    if (this.dom.txtGrabacionTimer) {
      this.dom.txtGrabacionTimer.textContent = `${(elapsedMs / 1000).toFixed(1)} s / ${(maxMs / 1000).toFixed(0)} s`;
    }
  }

  renderProposal(proposal) {
    if (!proposal) {
      if (this.dom.txtTranscripcion) this.dom.txtTranscripcion.textContent = "—";
      if (this.dom.txtPropuestaCodigo) this.dom.txtPropuestaCodigo.textContent = "Sin propuesta vigente";
      if (this.dom.txtPropuestaMotivo) this.dom.txtPropuestaMotivo.textContent = "Graba una instrucción o usa el texto de prueba.";
      if (this.dom.txtPropuestaJson) this.dom.txtPropuestaJson.textContent = "{}";
      if (this.dom.btnConfirmarPropuesta) this.dom.btnConfirmarPropuesta.disabled = true;
      if (this.dom.btnRechazarPropuesta) this.dom.btnRechazarPropuesta.disabled = true;
      return;
    }

    if (this.dom.txtTranscripcion) this.dom.txtTranscripcion.textContent = proposal.transcripcion || "(vacío)";
    if (this.dom.txtPropuestaCodigo) {
      this.dom.txtPropuestaCodigo.textContent = proposal.valido
        ? `${proposal.codigo} (Código #${proposal.codigo_numerico} · ${proposal.duracion_ms} ms)`
        : "RECHAZADA (Sin comando)";
    }
    if (this.dom.txtPropuestaMotivo) this.dom.txtPropuestaMotivo.textContent = proposal.motivo || "";
    if (this.dom.txtPropuestaJson) {
      this.dom.txtPropuestaJson.textContent = JSON.stringify(
        {
          valido: proposal.valido,
          transcripcion: proposal.transcripcion,
          codigo: proposal.codigo,
          codigo_numerico: proposal.codigo_numerico,
          duracion_ms: proposal.duracion_ms,
        },
        null,
        2
      );
    }
    if (this.dom.telLatencia) {
      this.dom.telLatencia.textContent = `${proposal.latencia_ms ?? 0} ms (${proposal.proveedor || "IA"})`;
    }
    if (this.dom.btnConfirmarPropuesta) this.dom.btnConfirmarPropuesta.disabled = !proposal.valido;
    if (this.dom.btnRechazarPropuesta) this.dom.btnRechazarPropuesta.disabled = !proposal.valido;
  }

  setAuthUser(user) {
    if (!this.dom.btnAuthLabel || !this.dom.btnAuthModal) return;
    if (user) {
      this.dom.btnAuthLabel.textContent = `Salir (${user.rol})`;
      this.dom.btnAuthModal.className = "btn btn-sm btn-outline-danger";
    } else {
      this.dom.btnAuthLabel.textContent = "Configurar / Login";
      this.dom.btnAuthModal.className = "btn btn-sm btn-outline-info";
    }
  }

  setVehiclesOptions(unidades, selectedId) {
    const sel = this.dom.selectVehiculo;
    if (!sel || !Array.isArray(unidades) || unidades.length === 0) return;
    sel.textContent = "";
    unidades.forEach((u) => {
      const opt = document.createElement("option");
      opt.value = String(u.id_vehiculo);
      opt.textContent = `Unidad #${u.id_vehiculo} · ${u.nombre} (${u.estado_comercial || "Activa"})`;
      if (Number(u.id_vehiculo) === Number(selectedId)) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  updateHttpStatus(text, meta) {
    if (this.dom.telHttp) this.dom.telHttp.textContent = text;
    if (this.dom.telHttpMeta) this.dom.telHttpMeta.textContent = meta;
  }

  updateWsEvent(text, meta) {
    if (this.dom.telWs) this.dom.telWs.textContent = text;
    if (this.dom.telWsMeta) this.dom.telWsMeta.textContent = meta;
  }
}

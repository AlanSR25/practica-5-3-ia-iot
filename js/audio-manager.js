/**
 * audio-manager.js - Captura segura de audio del micrófono con MediaRecorder + Web Audio API.
 * - Comprueba isTypeSupported para elegir MIME compatible.
 * - Tope automático de 8 segundos y límite de 2 MB.
 * - Dibuja onda de audio en vivo sobre Canvas y libera siempre las pistas al finalizar/cancelar.
 */

import { CONFIG } from "./config.js?v=20261206b";

export class AudioManager {
  constructor({ waveformCanvas = null, onAutoStop = null, onElapsedTick = null } = {}) {
    this.canvas = waveformCanvas;
    this.onAutoStop = onAutoStop;
    this.onElapsedTick = onElapsedTick;

    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.recording = false;
    this.cancelled = false;
    this.mimeType = "";
    this.startedAtMs = 0;

    this.maxTimer = null;
    this.tickTimer = null;
    this.audioCtx = null;
    this.analyser = null;
    this.rafId = null;
    this._stopResolver = null;
  }

  isSupported() {
    return Boolean(
      navigator.mediaDevices &&
      navigator.mediaDevices.getUserMedia &&
      typeof MediaRecorder !== "undefined"
    );
  }

  selectSupportedMimeType() {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
      return "";
    }
    for (const mime of CONFIG.AUDIO.MIME_CANDIDATES) {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return "";
  }

  async startRecording() {
    if (!this.isSupported()) {
      throw new Error("Tu navegador no soporta grabación de audio (getUserMedia / MediaRecorder) o falta HTTPS.");
    }
    if (this.recording) return;

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
    this.mimeType = this.selectSupportedMimeType();
    this.chunks = [];
    this.cancelled = false;

    const options = this.mimeType ? { mimeType: this.mimeType } : undefined;
    this.recorder = new MediaRecorder(this.stream, options);

    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    this.recorder.onstop = () => {
      const durationMs = Math.round(performance.now() - this.startedAtMs);
      const cleanMime = (this.recorder?.mimeType || this.mimeType || "audio/webm").split(";")[0];
      const blob = this.cancelled ? null : new Blob(this.chunks, { type: cleanMime });
      const wasCancelled = this.cancelled;
      this._cleanupResources();

      if (this._stopResolver) {
        const resolve = this._stopResolver;
        this._stopResolver = null;
        resolve({ blob, mimeType: cleanMime, durationMs, cancelled: wasCancelled });
      } else if (!wasCancelled && blob) {
        this.onAutoStop?.({ blob, mimeType: cleanMime, durationMs });
      }
    };

    this.startedAtMs = performance.now();
    this.recording = true;
    this.recorder.start(200);
    this._startWaveform();

    this.tickTimer = setInterval(() => {
      const elapsed = Math.min(CONFIG.AUDIO.MAX_DURATION_MS, Math.round(performance.now() - this.startedAtMs));
      this.onElapsedTick?.(elapsed, CONFIG.AUDIO.MAX_DURATION_MS);
    }, 100);

    // Corte automático de seguridad a los 8 segundos
    this.maxTimer = setTimeout(() => {
      if (this.recording && this.recorder && this.recorder.state === "recording") {
        this.recorder.stop();
      }
    }, CONFIG.AUDIO.MAX_DURATION_MS);
  }

  async stopRecording() {
    if (!this.recording || !this.recorder) {
      return { blob: null, mimeType: "", durationMs: 0, cancelled: true };
    }
    return new Promise((resolve) => {
      this._stopResolver = resolve;
      if (this.recorder.state === "recording") {
        this.recorder.stop();
      } else {
        this._cleanupResources();
        resolve({ blob: null, mimeType: "", durationMs: 0, cancelled: true });
      }
    });
  }

  cancelRecording() {
    this.cancelled = true;
    if (this.recorder && this.recorder.state === "recording") {
      try {
        this.recorder.stop();
      } catch {
        this._cleanupResources();
      }
    } else {
      this._cleanupResources();
    }
  }

  _startWaveform() {
    if (!this.canvas || !this.stream) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.audioCtx = new AudioCtx();
    const source = this.audioCtx.createMediaStreamSource(this.stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;
    source.connect(this.analyser);

    const bufferLength = this.analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    const ctx = this.canvas.getContext("2d");

    const draw = () => {
      if (!this.recording || !this.analyser || !ctx) return;
      this.rafId = requestAnimationFrame(draw);
      this.analyser.getByteTimeDomainData(dataArray);

      const { width, height } = this.canvas;
      ctx.fillStyle = "#020617";
      ctx.fillRect(0, 0, width, height);

      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#38bdf8";
      ctx.beginPath();

      const sliceWidth = width / bufferLength;
      let x = 0;
      for (let i = 0; i < bufferLength; i++) {
        const v = dataArray[i] / 128.0;
        const y = (v * height) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.lineTo(width, height / 2);
      ctx.stroke();
    };
    draw();
  }

  _clearWaveform() {
    if (!this.canvas) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#020617";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.strokeStyle = "rgba(148,163,184,0.3)";
    ctx.beginPath();
    ctx.moveTo(0, this.canvas.height / 2);
    ctx.lineTo(this.canvas.width, this.canvas.height / 2);
    ctx.stroke();
  }

  _cleanupResources() {
    this.recording = false;
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.analyser = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      this.stream = null;
    }
    this.recorder = null;
    this.chunks = [];
    this._clearWaveform();
  }
}

/**
 * ai-client.js - Cliente modular hacia el servicio auxiliar FastAPI (/voice/interpret).
 * - Envía FormData con audio (Blob) y proveedor ("gemini" o "groq") sin fijar Content-Type manual.
 * - Maneja 429 (cuota agotada), 401, timeout y JSON inválido.
 * - Nunca contiene claves de Gemini ni Groq en el navegador.
 */

import { CONFIG } from "./config.js?v=20261206b";

const AI_URL_KEY = "ia_iot_service_url";

export class AiClient {
  constructor({ getToken = () => "" } = {}) {
    const stored = sessionStorage.getItem(AI_URL_KEY);
    if (stored && stored.includes("trycloudflare.com")) {
      sessionStorage.removeItem(AI_URL_KEY);
      this.baseUrl = CONFIG.AI_SERVICE_URL;
    } else {
      this.baseUrl = stored || CONFIG.AI_SERVICE_URL;
    }
    this.getToken = getToken;
  }

  setBaseUrl(url) {
    const clean = String(url || CONFIG.AI_SERVICE_URL).trim().replace(/\/+$/, "");
    this.baseUrl = clean;
    sessionStorage.setItem(AI_URL_KEY, clean);
  }

  async getHealth() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${this.baseUrl}${CONFIG.ENDPOINTS.AI_HEALTH}`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async interpretAudio({ blob, mimeType, durationMs, provider = "gemini" }) {
    if (!blob || blob.size === 0) {
      throw new Error("El audio grabado está vacío.");
    }
    if (blob.size > CONFIG.AUDIO.MAX_BYTES) {
      throw new Error("El audio supera el límite máximo de 2 MB.");
    }

    const ext = mimeType.includes("wav") ? "wav" : mimeType.includes("mp4") ? "m4a" : "webm";
    const formData = new FormData();
    formData.append("proveedor", provider);
    formData.append("duracion_grabacion_ms", String(durationMs || 0));
    formData.append("audio", blob, `voz.${ext}`);

    return this._postForm(formData);
  }

  async interpretText({ text, provider = "gemini" }) {
    const clean = String(text || "").trim();
    if (!clean) throw new Error("Escribe una instrucción en español para interpretar.");

    const formData = new FormData();
    formData.append("proveedor", provider);
    formData.append("texto_prueba", clean);

    return this._postForm(formData);
  }

  async _postForm(formData) {
    const token = this.getToken();
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.NETWORK.AI_TIMEOUT_MS);
    const t0 = performance.now();

    try {
      const res = await fetch(`${this.baseUrl}${CONFIG.ENDPOINTS.AI_INTERPRET}`, {
        method: "POST",
        headers, // No fijar Content-Type manualmente para que el navegador agregue boundary multipart
        body: formData,
        signal: controller.signal,
      });

      const rawText = await res.text();
      let payload = null;
      if (rawText) {
        try {
          payload = JSON.parse(rawText);
        } catch {
          throw new Error(`El servicio auxiliar devolvió una respuesta no JSON (HTTP ${res.status}).`);
        }
      }

      if (!res.ok) {
        const msg =
          res.status === 429
            ? payload?.detail || "Cuota gratuita agotada (HTTP 429). No actives pagos; espera o cambia de proveedor."
            : payload?.detail || `Error HTTP ${res.status} en servicio IA`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }

      return {
        ...payload,
        client_latency_ms: Math.round(performance.now() - t0),
      };
    } catch (err) {
      if (err.name === "AbortError") {
        const timeoutErr = new Error("Tiempo de espera agotado consultando el servicio auxiliar de IA.");
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

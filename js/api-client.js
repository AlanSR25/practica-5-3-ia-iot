/**
 * api-client.js - Cliente REST modular hacia las 21 APIs existentes en AWS (Fetch async/await).
 * Sin secretos embebidos; token JWT almacenado únicamente en sessionStorage.
 */

import { CONFIG } from "./config.js?v=20261206b";

const TOKEN_KEY = "ia_iot_jwt_token";
const USER_KEY = "ia_iot_user_info";
const API_URL_KEY = "ia_iot_api_base_url";

export class ApiClient {
  constructor() {
    const stored = sessionStorage.getItem(API_URL_KEY);
    if (stored && stored.includes("trycloudflare.com")) {
      sessionStorage.removeItem(API_URL_KEY);
      this.baseUrl = CONFIG.API_BASE_URL;
    } else {
      this.baseUrl = stored || CONFIG.API_BASE_URL;
    }
  }

  setBaseUrl(url) {
    const clean = String(url || CONFIG.API_BASE_URL).trim().replace(/\/+$/, "");
    this.baseUrl = clean;
    sessionStorage.setItem(API_URL_KEY, clean);
  }

  getWsBaseUrl() {
    return this.baseUrl.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:") + "/ws/vehiculo";
  }

  getToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  getStoredUser() {
    try {
      const raw = sessionStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  setSession(token, user) {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    if (user) sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  clearSession() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  async _request(endpoint, options = {}, { auth = true } = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.NETWORK.REQUEST_TIMEOUT_MS);

    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(options.headers || {}),
    };

    const token = this.getToken();
    if (auth && token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const res = await fetch(url, { ...options, headers, signal: controller.signal });
      const rawText = await res.text();
      let payload = null;
      if (rawText) {
        try {
          payload = JSON.parse(rawText);
        } catch {
          throw new Error(`Respuesta no JSON válida (HTTP ${res.status})`);
        }
      }
      if (!res.ok) {
        const err = new Error(payload?.detail || payload?.mensaje || `Error HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return payload;
    } catch (err) {
      if (err.name === "AbortError") {
        const timeoutErr = new Error("Timeout en petición REST");
        timeoutErr.status = 408;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async getHealth() { return this._request(CONFIG.ENDPOINTS.HEALTH, { method: "GET" }, { auth: false }); }

  async login(correo, password) {
    const res = await this._request(
      CONFIG.ENDPOINTS.LOGIN,
      { method: "POST", body: JSON.stringify({ correo, password }) },
      { auth: false }
    );
    this.setSession(res.access_token, res.usuario);
    return res;
  }

  async logout() {
    try {
      if (this.getToken()) await this._request(CONFIG.ENDPOINTS.LOGOUT, { method: "POST" });
    } finally {
      this.clearSession();
    }
  }

  async getMe() { return this._request(CONFIG.ENDPOINTS.ME, { method: "GET" }); }
  async getMisVehiculos() { return this._request(CONFIG.ENDPOINTS.MIS_VEHICULOS, { method: "GET" }); }
  async getComandos(vehicleId) { return this._request(CONFIG.ENDPOINTS.COMANDOS(vehicleId), { method: "GET" }); }

  async enviarMovimiento(vehicleId, codigoComando, origen = "IA-VOZ") {
    const numCode = Number(codigoComando);
    if (!Number.isInteger(numCode) || numCode < 1 || numCode > 9) {
      throw new Error(`Código de comando inválido: ${codigoComando}`);
    }
    return this._request(CONFIG.ENDPOINTS.MOVIMIENTO(vehicleId), {
      method: "POST",
      body: JSON.stringify({ comando: numCode, origen }),
    });
  }
}

export function createRestCommandAdapter(apiClient, getVehicleId) {
  return {
    async sendCommand(code, origen) {
      return apiClient.enviarMovimiento(Number(getVehicleId()), code, origen);
    },
  };
}

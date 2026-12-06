/**
 * ws-client.js - Cliente WebSocket WSS con reconexión exponencial limitada y filtro por vehículo.
 */

import { CONFIG } from "./config.js";

export const WsStatus = {
  DISCONNECTED: "DISCONNECTED",
  CONNECTING: "CONNECTING",
  ONLINE: "ONLINE",
  ERROR: "ERROR",
};

export class WsClient {
  constructor() {
    this.ws = null;
    this.status = WsStatus.DISCONNECTED;
    this.vehicleId = null;
    this.token = null;
    this.wsBaseUrl = CONFIG.WS_BASE_URL;
    this.manualClose = false;
    this.retryCount = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.messageHandlers = new Set();
    this.statusHandlers = new Set();
  }

  onMessage(cb) {
    this.messageHandlers.add(cb);
    return () => this.messageHandlers.delete(cb);
  }

  onStatusChange(cb) {
    this.statusHandlers.add(cb);
    cb(this.status, "");
    return () => this.statusHandlers.delete(cb);
  }

  _setStatus(newStatus, detail = "") {
    if (this.status !== newStatus || detail) {
      this.status = newStatus;
      this.statusHandlers.forEach((cb) => cb(newStatus, detail));
    }
  }

  connect({ wsBaseUrl, vehicleId, token }) {
    if (!vehicleId || !token) {
      this.disconnect("Sin vehículo o token");
      return;
    }
    this.disconnect("Cambio de suscripción");
    this.wsBaseUrl = wsBaseUrl || CONFIG.WS_BASE_URL;
    this.vehicleId = Number(vehicleId);
    this.token = token;
    this.manualClose = false;
    this.retryCount = 0;
    this._openSocket();
  }

  _openSocket() {
    if (this.manualClose || !this.vehicleId || !this.token) return;
    this._setStatus(WsStatus.CONNECTING, `Conectando a unidad #${this.vehicleId}`);
    const url = `${this.wsBaseUrl}/${this.vehicleId}?token=${encodeURIComponent(this.token)}`;
    try {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => {
        this.retryCount = 0;
        this._setStatus(WsStatus.ONLINE, `Suscrito a unidad #${this.vehicleId}`);
        this._startPing();
      };
      this.ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (!data || data.evento === "HEARTBEAT") return;
          if (data.id_vehiculo !== undefined && Number(data.id_vehiculo) !== this.vehicleId) return;
          this.messageHandlers.forEach((cb) => cb(data));
        } catch {
          // ignore
        }
      };
      this.ws.onerror = () => this._setStatus(WsStatus.ERROR, "Error en WSS");
      this.ws.onclose = (ev) => {
        this._stopPing();
        this.ws = null;
        if (this.manualClose) {
          this._setStatus(WsStatus.DISCONNECTED, "Desconectado manualmente");
          return;
        }
        if (ev.code === 4001 || ev.code === 4003) {
          this._setStatus(WsStatus.ERROR, `Rechazado por servidor (${ev.code})`);
          return;
        }
        this._setStatus(WsStatus.DISCONNECTED, `Cierre (${ev.code})`);
        this._scheduleReconnect();
      };
    } catch (err) {
      this._setStatus(WsStatus.ERROR, err?.message || "No se pudo abrir WSS");
      this._scheduleReconnect();
    }
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ tipo: "PING", ts: Date.now() }));
        } catch {
          // ignore
        }
      }
    }, CONFIG.NETWORK.WS_PING_MS);
  }

  _stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this.manualClose || this.reconnectTimer) return;
    if (this.retryCount >= CONFIG.NETWORK.WS_MAX_RETRIES) {
      this._setStatus(WsStatus.ERROR, "Límite de reconexión WSS alcanzado");
      return;
    }
    const delay = Math.min(
      CONFIG.NETWORK.WS_RECONNECT_MAX_MS,
      CONFIG.NETWORK.WS_RECONNECT_BASE_MS * Math.pow(1.8, this.retryCount)
    );
    this.retryCount += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._openSocket();
    }, delay);
  }

  disconnect(reason = "") {
    this.manualClose = true;
    this._stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close(1000, reason || "Disconnect");
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this._setStatus(WsStatus.DISCONNECTED, reason);
  }
}

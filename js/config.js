/**
 * config.js - Configuración centralizada de contratos reales AWS (21 APIs)
 * y del servicio auxiliar de IA (Práctica 5.3). Sin secretos embebidos.
 */

const DEFAULT_API_HOST = "impulsatuweb.com.mx/iot-api";

export const CONFIG = {
  // 21 APIs existentes en AWS EC2 (vía HTTPS/WSS)
  API_BASE_URL: `https://${DEFAULT_API_HOST}`,
  WS_BASE_URL: `wss://${DEFAULT_API_HOST}/ws/vehiculo`,
  SWAGGER_URL: `https://${DEFAULT_API_HOST}/docs`,
  DEFAULT_VEHICLE_ID: 2,

  // Servicio auxiliar de IA (puerto 8001 en EC2 detrás de proxy HTTPS o localhost en desarrollo)
  AI_SERVICE_URL: "https://impulsatuweb.com.mx/iot-ia",

  ENDPOINTS: {
    HEALTH: "/health",
    LOGIN: "/auth/login",
    LOGOUT: "/auth/logout",
    ME: "/auth/me",
    MIS_VEHICULOS: "/mis-vehiculos",
    COMANDOS: (id) => `/comandos/vehiculo/${id}`,
    ESTADO: (id) => `/vehiculos/${id}/estado`,
    MOVIMIENTO: (id) => `/vehiculos/${id}/movimiento`,
    AI_HEALTH: "/health",
    AI_INTERPRET: "/voice/interpret",
  },

  AUDIO: {
    MAX_DURATION_MS: 8000,
    MAX_BYTES: 2 * 1024 * 1024, // 2 MB
    MIME_CANDIDATES: [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
      "audio/ogg",
    ],
  },

  PROPOSAL: {
    MIN_DURATION_MS: 500,
    MAX_DURATION_MS: 1000,
  },

  NETWORK: {
    REQUEST_TIMEOUT_MS: 8000,
    AI_TIMEOUT_MS: 18000,
    HEALTH_POLL_MS: 10000,
    WS_PING_MS: 12000,
    WS_RECONNECT_BASE_MS: 1200,
    WS_RECONNECT_MAX_MS: 15000,
    WS_MAX_RETRIES: 6,
  },

  // Catálogo real de la grúa IoT en Amazon RDS (códigos 1..9)
  CATALOGO_REAL: {
    AVANZAR: 1,
    RETROCEDER: 2,
    GIRAR_IZQUIERDA: 3,
    GIRAR_DERECHA: 4,
    SUBIR: 5,
    BAJAR: 6,
    SUBIR_PALA: 5,
    BAJAR_PALA: 6,
    LUCES: 7,
    GRABAR_SECUENCIA: 8,
    DETENER: 9,
  },
};

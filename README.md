# Práctica 5.3 · IA para IoT (Control por Voz en Lenguaje Natural con Gemini / Groq)

**Tecnológico Nacional de México campus Pachuca**  
**Ingeniería en Sistemas Computacionales · Implementación de soluciones IoT**  
**Docente:** M.C. Víctor Manuel Pinedo Fernández  
**Alumno:** Alan Santiago Rodríguez (Matrícula: 22200767) · 2026  

---

## 1. Objetivo y Arquitectura
Aplicación web **independiente** (HTML5, CSS3, Bootstrap 5 y JavaScript ES6+ modular) + **servicio auxiliar FastAPI independiente** (puerto `8001`) que captura voz en español, solicita una propuesta JSON estructurada a **Google Gemini** o **Groq** (plan gratuito sin facturación), valida estrictamente el catálogo y la duración mediante **Pydantic**, exige **confirmación explícita del usuario** y envía el comando real a las **21 APIs existentes en AWS** (`FastAPI` + `Amazon RDS` + `WSS`).

```text
Micrófono (getUserMedia + MediaRecorder, <=8s / <=2MB)
  └─▶ GitHub Pages HTTPS (index.html + módulos ES6+)
        ├─▶ POST /voice/interpret ──▶ Servicio Auxiliar FastAPI (EC2 :8001 vía proxy HTTPS)
        │                                  └─▶ Gemini (google-genai) o Groq (Whisper + Chat JSON)
        │                                  └─▶ Validación Pydantic (solo PROPONE, nunca ejecuta)
        └─▶ Confirmación explícita del usuario
              └─▶ POST /vehiculos/{id}/movimiento ──▶ 21 APIs AWS EC2 ↔ Amazon RDS
                                                          └─▶ WSS ──▶ App + Postman (Hardware desconectado)
```

> **Límite de la Práctica 5.3:** No modifica CONTROL (4.1), 5.1 ni 5.2, no altera las 21 APIs ni RDS y **no conecta hardware físico**.

---

## 2. Árbol de Archivos

```text
practica-5-3-ia-iot/
├── index.html                      # Interfaz responsiva (micrófono, onda, propuesta JSON, confirmar, DETENER)
├── css/styles.css                  # Diseño móvil accesible, foco visible y botón DETENER directo
├── assets/icons/favicon.svg        # Favicon temático IA Voz IoT
├── js/
│   ├── config.js                   # Contratos reales AWS (21 APIs) y URL del servicio auxiliar IA
│   ├── audio-manager.js            # MediaRecorder (isTypeSupported), onda Canvas, tope 8s / 2MB
│   ├── ai-client.js                # Cliente FormData hacia /voice/interpret (maneja 429, timeout, JSON)
│   ├── command-controller.js       # Estados, validación defensiva de JSON, confirmación obligatoria, STOP sin IA
│   ├── api-client.js               # Cliente REST Fetch async/await + adaptador reutilizable (DIP)
│   ├── ws-client.js                # Cliente WSS con reconexión limitada y filtro por vehículo
│   ├── ui.js                       # Renderizado seguro con textContent (sin innerHTML en datos remotos)
│   └── app.js                      # Orquestador principal
├── backend/
│   ├── main.py                     # FastAPI auxiliar (/health, POST /voice/interpret), Bearer auth y rate limit
│   ├── providers.py                # Adaptadores intercambiables Gemini (google-genai) y Groq (Whisper+Chat)
│   ├── schemas.py                  # Validación estricta Pydantic: catálogo real, 500–1000ms, negación/múltiple/inyección
│   ├── requirements.txt            # Dependencias Python del servicio auxiliar
│   ├── .env.example                # Plantilla de variables de entorno (sin claves reales)
│   └── test_schemas.py             # 8 pruebas unitarias Pydantic
├── tests/
│   └── proposal-validator.test.mjs # 11 pruebas unitarias de JSON sintético y flujo de confirmación
├── .nojekyll
├── .gitignore
└── README.md
```

---

## 3. Tutorial de Configuración de las 2 APIs Gratuitas (Sin Facturación)

### Opción A: Google Gemini (AI Studio · Procesamiento Multimodal de Audio)
1. Entra a [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey) con tu cuenta de Google.
2. Crea una clave en un proyecto **sin facturación habilitada** (verifica en [pricing](https://ai.google.dev/gemini-api/docs/pricing) un modelo gratuito con soporte de audio y salida JSON, p. ej. `gemini-2.5-flash`).
3. Copia tu clave y guárdala únicamente en `backend/.env` en el servidor:
   ```env
   GEMINI_API_KEY=tu_clave_aqui
   GEMINI_MODEL=gemini-2.5-flash
   ```

### Opción B: Groq (Free Plan · Whisper STT + Chat JSON)
1. Entra a [https://console.groq.com/keys](https://console.groq.com/keys) en **Free Plan** (no contrates Developer).
2. Crea una API Key y verifica en la consola los modelos gratuitos disponibles (`whisper-large-v3-turbo` y un modelo de chat con soporte JSON como `llama-3.3-70b-versatile`).
3. Guárdalos en `backend/.env`:
   ```env
   GROQ_API_KEY=tu_clave_aqui
   GROQ_STT_MODEL=whisper-large-v3-turbo
   GROQ_CHAT_MODEL=llama-3.3-70b-versatile
   ```

> **Nota sobre cuotas:** Ambos planes gratuitos tienen límites de peticiones por minuto/día. Si recibes `HTTP 429`, la aplicación informa cuota agotada y desarma el control sin activar pagos.

---

## 4. Instalación y Ejecución del Servicio Auxiliar en EC2 / Local
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\activate
python -m pip install -r requirements.txt
copy .env.example .env
# Edita .env con tus claves (NUNCA subas .env a Git)
uvicorn main:app --host 127.0.0.1 --port 8001
```
* Prueba Swagger local en `http://127.0.0.1:8001/docs` y `GET /health`.
* Para exponerlo por **HTTPS** en EC2, publícalo detrás del proxy inverso o túnel TLS (`cloudflared tunnel --url http://127.0.0.1:8001`) y coloca esa URL HTTPS en el modal **Configurar / Login** del frontend.

---

## 5. Tabla de Frases en Español y Catálogo Real

| Frases Naturales | Código Canónico | Código RDS | Duración Acotada |
|---|---|---|---|
| *"Avanza"*, *"Muévete hacia adelante"* | `AVANZAR` | `1` | 500–1000 ms |
| *"Retrocede"*, *"Reversa"* | `RETROCEDER` | `2` | 500–1000 ms |
| *"Gira a la izquierda"* | `GIRAR_IZQUIERDA` | `3` | 500–1000 ms |
| *"Gira a la derecha"* | `GIRAR_DERECHA` | `4` | 500–1000 ms |
| *"Levanta la pala"*, *"Sube el brazo"* | `SUBIR_PALA` | `5` | 500–1000 ms |
| *"Baja la pala"*, *"Baja el brazo"* | `BAJAR_PALA` | `6` | 500–1000 ms |
| *"Enciende las luces"*, *"Apaga la luz"* | `LUCES` | `7` | 500–1000 ms |
| *"Grabar secuencia"* | `GRABAR_SECUENCIA` | `8` | 500–1000 ms |
| *"Detente"*, *"Para"*, *"Alto"* | `DETENER` | `9` | 0 ms (Inmediato) |
| *"No avances"*, *"Avanza y gira"*, silencio, ruido | `null` (Rechazado) | — | Sin movimiento |

---

## 6. Pruebas Unitarias (Ejecutadas y Verificadas)
```bash
node tests/proposal-validator.test.mjs   # 11/11 PASS
python backend/test_schemas.py           # 8/8 PASS
```

---

## 7. Despliegue en GitHub Pages e Integración Multimodal Futura
1. Sube este proyecto a GitHub (`practica-5-3-ia-iot`) y activa **Settings → Pages → `main` / `/ (root)`**.
2. **Integración futura en CONTROL (4.1):** Los módulos `audio-manager.js`, `ai-client.js` y `command-controller.js` se acoplan mediante adaptador al `apiService` existente en CONTROL, agregando un selector exclusivo de fuente (`Joystick` | `Visión 5.1` | `Sensores 5.2` | `Voz IA 5.3`) que emite `DETENER (9)` al cambiar de fuente.

---

## 8. Checklist de Seguridad
- [x] Claves de Gemini/Groq únicamente en `backend/.env` en el servidor (`.env` en `.gitignore`).
- [x] La IA solo **propone** JSON validado con Pydantic; nunca ejecuta comandos ni genera rutas/SQL.
- [x] Confirmación explícita obligatoria antes de enviar cada comando; `DETENER (9)` directo sin IA.
- [x] Límites estrictos: audio `<= 2 MB`, `<= 8 s`, MIME validado, rate limit por usuario y sin almacenamiento de audio.
- [x] Renderizado seguro con `textContent`, 4 indicadores independientes (IA / API / WSS / RDS) y aviso de privacidad visible.

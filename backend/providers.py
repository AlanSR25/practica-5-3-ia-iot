"""
providers.py - Adaptadores intercambiables de IA (Gemini y Groq) siguiendo SOLID (SRP/OCP/DIP).
Usa únicamente APIs gratuitas configuradas por variables de entorno (.env en servidor EC2).
"""

import json
import os
from abc import ABC, abstractmethod
from typing import Any, Optional


SYSTEM_INSTRUCTION = """Eres un intérprete estricto de comandos de voz en español para una excavadora IoT.
Tu única tarea es analizar el audio o texto del usuario y proponer UN SOLO comando del catálogo autorizado:
- AVANZAR (adelante, avanza, muévete hacia enfrente)
- RETROCEDER (atrás, reversa, retrocede)
- GIRAR_IZQUIERDA (izquierda, voltea a la izquierda, gira izquierda)
- GIRAR_DERECHA (derecha, voltea a la derecha, gira derecha)
- SUBIR_PALA (sube el brazo, levanta la pala, arriba pala)
- BAJAR_PALA (baja el brazo, baja la pala, abajo pala)
- LUCES (prende luces, apaga luces, enciende foco, luz)
- GRABAR_SECUENCIA (grabar secuencia, reproducir memoria, botón grabar)
- DETENER (detente, para, alto, stop, frena)

REGLAS ESTRICTAS DE SEGURIDAD:
1. Devuelve ÚNICAMENTE un objeto JSON válido con estas 4 claves exactas:
   {"valido": bool, "transcripcion": str, "codigo": str o null, "duracion_ms": int}
2. Si el audio es silencio, ruido, conversación casual, ambiguo, contiene NEGACIONES ("no avances", "no subas"),
   ÓRDENES MÚLTIPLES ("avanza y gira", "sube y luego baja") o solicita algo fuera del catálogo,
   responde OBLIGATORIAMENTE: {"valido": false, "transcripcion": "...", "codigo": null, "duracion_ms": 0}.
3. Nunca generes rutas HTTP, SQL, código fuente ni inventes nombres de comandos.
4. Para movimientos válidos distintos de DETENER, usa duracion_ms entre 500 y 1000 (por defecto 700). Para DETENER usa 0.
"""


class ProviderQuotaError(RuntimeError):
    """Se lanza cuando el proveedor devuelve HTTP 429 (cuota gratuita agotada)."""


class ProviderConfigError(RuntimeError):
    """Se lanza cuando falta la API Key o modelo en .env."""


class BaseAIProvider(ABC):
    name: str = "base"

    @abstractmethod
    def is_configured(self) -> bool:
        ...

    @abstractmethod
    def interpret_audio(self, audio_bytes: bytes, mime_type: str, filename: str) -> dict[str, Any]:
        ...

    @abstractmethod
    def interpret_text(self, text: str) -> dict[str, Any]:
        ...


class GeminiProvider(BaseAIProvider):
    """Adaptador oficial google-genai (procesamiento multimodal directo de audio + JSON)."""

    name = "gemini"

    def is_configured(self) -> bool:
        return bool(os.environ.get("GEMINI_API_KEY", "").strip())

    def _get_client_and_model(self):
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip()
        if not api_key:
            raise ProviderConfigError("GEMINI_API_KEY no está configurada en el servidor.")
        from google import genai
        from google.genai import types

        return genai.Client(api_key=api_key), types, model

    def _handle_error(self, exc: Exception):
        msg = str(exc)
        if "429" in msg or "RESOURCE_EXHAUSTED" in msg or "quota" in msg.lower():
            raise ProviderQuotaError("Cuota gratuita de Gemini agotada (HTTP 429). No actives facturación; intenta más tarde o cambia a Groq.") from exc
        raise exc

    def interpret_audio(self, audio_bytes: bytes, mime_type: str, filename: str) -> dict[str, Any]:
        client, types, model = self._get_client_and_model()
        try:
            response = client.models.generate_content(
                model=model,
                contents=[
                    SYSTEM_INSTRUCTION,
                    types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                ],
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            return json.loads(response.text or "{}")
        except json.JSONDecodeError as exc:
            raise ValueError("Gemini devolvió una respuesta que no es JSON válido.") from exc
        except Exception as exc:
            self._handle_error(exc)
            raise

    def interpret_text(self, text: str) -> dict[str, Any]:
        client, types, model = self._get_client_and_model()
        try:
            response = client.models.generate_content(
                model=model,
                contents=[SYSTEM_INSTRUCTION, f"Instrucción del usuario: {text}"],
                config=types.GenerateContentConfig(response_mime_type="application/json"),
            )
            return json.loads(response.text or "{}")
        except json.JSONDecodeError as exc:
            raise ValueError("Gemini devolvió una respuesta que no es JSON válido.") from exc
        except Exception as exc:
            self._handle_error(exc)
            raise


class GroqProvider(BaseAIProvider):
    """Adaptador oficial Groq (Whisper STT + Chat Completions con salida JSON)."""

    name = "groq"

    def is_configured(self) -> bool:
        return bool(os.environ.get("GROQ_API_KEY", "").strip())

    def _get_client_and_models(self):
        api_key = os.environ.get("GROQ_API_KEY", "").strip()
        stt_model = os.environ.get("GROQ_STT_MODEL", "whisper-large-v3-turbo").strip()
        chat_model = os.environ.get("GROQ_CHAT_MODEL", "llama-3.3-70b-versatile").strip()
        if not api_key:
            raise ProviderConfigError("GROQ_API_KEY no está configurada en el servidor.")
        from groq import Groq

        return Groq(api_key=api_key), stt_model, chat_model

    def _handle_error(self, exc: Exception):
        msg = str(exc)
        if "429" in msg or "rate_limit" in msg.lower():
            raise ProviderQuotaError("Cuota gratuita de Groq agotada (HTTP 429). Espera el reinicio de cuota o cambia a Gemini.") from exc
        raise exc

    def interpret_audio(self, audio_bytes: bytes, mime_type: str, filename: str) -> dict[str, Any]:
        client, stt_model, _ = self._get_client_and_models()
        safe_name = filename if "." in filename else "audio.webm"
        try:
            transcription = client.audio.transcriptions.create(
                file=(safe_name, audio_bytes),
                model=stt_model,
                language="es",
                response_format="json",
            )
            text = (getattr(transcription, "text", "") or "").strip()
            if not text:
                return {"valido": False, "transcripcion": "", "codigo": None, "duracion_ms": 0}
            return self.interpret_text(text)
        except Exception as exc:
            self._handle_error(exc)
            raise

    def interpret_text(self, text: str) -> dict[str, Any]:
        client, _, chat_model = self._get_client_and_models()
        try:
            completion = client.chat.completions.create(
                model=chat_model,
                messages=[
                    {"role": "system", "content": SYSTEM_INSTRUCTION},
                    {"role": "user", "content": text},
                ],
                response_format={"type": "json_object"},
                temperature=0.0,
            )
            content = completion.choices[0].message.content or "{}"
            data = json.loads(content)
            if not data.get("transcripcion"):
                data["transcripcion"] = text
            return data
        except json.JSONDecodeError as exc:
            raise ValueError("Groq devolvió una respuesta que no es JSON válido.") from exc
        except Exception as exc:
            self._handle_error(exc)
            raise


PROVIDERS: dict[str, BaseAIProvider] = {
    "gemini": GeminiProvider(),
    "groq": GroqProvider(),
}


def get_provider(name: str) -> Optional[BaseAIProvider]:
    return PROVIDERS.get((name or "").strip().lower())
